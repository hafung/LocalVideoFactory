import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import type { RecognizedToken } from './align-text.js';

const execFileAsync = promisify(execFile);
const WorkerResultSchema = z.object({
  tokens: z.array(z.object({
    text: z.string(), startMs: z.number().nonnegative(),
    endMs: z.number().positive().optional(), confidence: z.number().min(0).max(1).optional()
  }).strict()),
  speechEndMs: z.number().positive().optional(),
  speechSegments: z.array(z.object({ startMs: z.number().nonnegative(), endMs: z.number().positive() }).strict()).optional()
}).strict();

export interface SenseVoiceProcessResult {
  tokens: RecognizedToken[];
  speechEndMs?: number;
  speechSegments?: Array<{ startMs: number; endMs: number }>;
}

const ADJACENT_WORKER_PATH = fileURLToPath(new URL('./sensevoice-worker.js', import.meta.url));
const FALLBACK_WORKER_PATH = path.resolve(path.dirname(ADJACENT_WORKER_PATH), '..', '..', 'dist-electron', 'electron', 'alignment', 'sensevoice-worker.js');
const DEFAULT_WORKER_PATH = existsSync(ADJACENT_WORKER_PATH) ? ADJACENT_WORKER_PATH : FALLBACK_WORKER_PATH;

export async function alignWithSenseVoiceProcess(
  resources: string,
  audioPath: string,
  executable = process.execPath,
  workerPath = DEFAULT_WORKER_PATH,
  signal?: AbortSignal,
  sourceMode = false
): Promise<SenseVoiceProcessResult> {
  const temp = await mkdtemp(path.join(os.tmpdir(), 'voxweave-sensevoice-'));
  const resultPath = path.join(temp, 'result.json');
  try {
    await execFileAsync(executable, [workerPath, '--resources', resources, '--audio', audioPath, '--result', resultPath, ...(sourceMode ? ['--source'] : [])], {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
      windowsHide: true,
      signal,
      timeout: 180_000,
      maxBuffer: 4 * 1024 * 1024
    });
    return WorkerResultSchema.parse(JSON.parse(await readFile(resultPath, 'utf8')));
  } catch (error) {
    if (signal?.aborted) throw new DOMException('字幕对齐已取消', 'AbortError');
    const detail = error && typeof error === 'object' && 'stderr' in error ? String(error.stderr).trim() : '';
    throw new Error(`SenseVoice 隔离进程失败${detail ? `：${detail}` : ''}`, { cause: error });
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}

interface WorkerResponse {
  ready?: boolean;
  id?: string;
  result?: unknown;
  error?: string;
}

/**
 * Persistent isolated SenseVoice worker session.
 * Verifies ONNX weights and loads OfflineRecognizer ONCE per job instead of per 28s chunk,
 * preserving full process isolation for native sherpa-onnx teardown safety on Windows.
 */
export class SenseVoiceWorkerSession {
  private child?: ChildProcess;
  private readyPromise?: Promise<void>;
  private stderr = '';
  private closed = false;
  private readonly inflight = new Map<string, { resolve: (value: SenseVoiceProcessResult) => void; reject: (error: Error) => void }>();

  constructor(
    private readonly resources: string,
    private readonly executable = process.execPath,
    private readonly workerPath = DEFAULT_WORKER_PATH,
    private readonly timeoutMs = 180_000
  ) {}

  private ensureStarted(signal?: AbortSignal): Promise<void> {
    if (this.closed) return Promise.reject(new Error('SenseVoice 会话已关闭'));
    if (this.readyPromise && this.child && this.child.exitCode === null && !this.child.killed) {
      return this.readyPromise;
    }
    this.stderr = '';
    const child = spawn(this.executable, [this.workerPath, '--resources', this.resources, '--serve'], {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
      windowsHide: true,
      stdio: ['ignore', 'ignore', 'pipe', 'ipc']
    });
    this.child = child;
    child.stderr?.on('data', chunk => {
      this.stderr = (this.stderr + String(chunk)).slice(-8000);
    });

    this.readyPromise = new Promise<void>((resolve, reject) => {
      let settled = false;
      const cleanupStart = () => {
        signal?.removeEventListener('abort', onAbort);
        clearTimeout(timer);
      };
      const failStart = (err: Error) => {
        if (settled) return;
        settled = true;
        cleanupStart();
        reject(err);
      };
      const onAbort = () => {
        this.killChild();
        failStart(new DOMException('字幕对齐已取消', 'AbortError') as unknown as Error);
      };
      const timer = setTimeout(() => {
        this.killChild();
        failStart(new Error('SenseVoice 隔离进程启动超时'));
      }, 60_000);
      signal?.addEventListener('abort', onAbort, { once: true });

      child.on('message', (raw: unknown) => {
        const msg = (raw && typeof raw === 'object' ? raw : {}) as WorkerResponse;
        if (msg.ready) {
          if (!settled) {
            settled = true;
            cleanupStart();
            resolve();
          }
          return;
        }
        if (!msg.id) return;
        const entry = this.inflight.get(msg.id);
        if (!entry) return;
        this.inflight.delete(msg.id);
        if (msg.error) {
          entry.reject(new Error(`SenseVoice 隔离进程失败：${msg.error}`));
        } else {
          try {
            entry.resolve(WorkerResultSchema.parse(msg.result));
          } catch (error) {
            entry.reject(new Error(`SenseVoice 返回格式无效：${error instanceof Error ? error.message : String(error)}`));
          }
        }
      });

      child.once('error', error => {
        const wrapped = new Error(`SenseVoice 隔离进程失败：${error.message}`, { cause: error });
        failStart(wrapped);
        this.rejectAll(wrapped);
      });

      child.once('exit', code => {
        if (this.child === child) {
          this.child = undefined;
          this.readyPromise = undefined;
        }
        const detail = this.stderr.trim();
        const err = new Error(`SenseVoice 隔离进程异常退出（代码 ${code ?? 'unknown'}）${detail ? `：${detail}` : ''}`);
        failStart(err);
        this.rejectAll(err);
      });
    });

    return this.readyPromise;
  }

  private rejectAll(error: Error): void {
    for (const entry of this.inflight.values()) entry.reject(error);
    this.inflight.clear();
  }

  private killChild(): void {
    const child = this.child;
    this.child = undefined;
    this.readyPromise = undefined;
    if (!child || child.exitCode !== null || child.killed) return;
    try { child.kill(); } catch { /* Already exited. */ }
  }

  async transcribe(audioPath: string, signal?: AbortSignal, sourceMode = false): Promise<SenseVoiceProcessResult> {
    if (signal?.aborted) throw new DOMException('字幕对齐已取消', 'AbortError');
    await this.ensureStarted(signal);
    if (signal?.aborted) throw new DOMException('字幕对齐已取消', 'AbortError');
    const child = this.child;
    if (!child || !child.connected) throw new Error('SenseVoice 隔离进程未连接');

    const id = randomUUID();
    return new Promise<SenseVoiceProcessResult>((resolve, reject) => {
      const cleanup = () => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
      };
      const onAbort = () => {
        this.inflight.delete(id);
        cleanup();
        this.killChild();
        reject(new DOMException('字幕对齐已取消', 'AbortError'));
      };
      const timer = setTimeout(() => {
        this.inflight.delete(id);
        cleanup();
        this.killChild();
        reject(new Error('SenseVoice 识别超时'));
      }, this.timeoutMs);

      signal?.addEventListener('abort', onAbort, { once: true });
      this.inflight.set(id, {
        resolve: value => { cleanup(); resolve(value); },
        reject: error => { cleanup(); reject(error); }
      });

      try {
        child.send({ id, audioPath, sourceMode });
      } catch (error) {
        this.inflight.delete(id);
        cleanup();
        reject(new Error(`向 SenseVoice 进程发送任务失败：${error instanceof Error ? error.message : String(error)}`));
      }
    });
  }

  close(): void {
    this.closed = true;
    const child = this.child;
    this.child = undefined;
    this.readyPromise = undefined;
    if (!child || child.exitCode !== null || child.killed) return;
    try {
      if (child.connected) child.send({ shutdown: true });
      else child.kill();
    } catch {
      try { child.kill(); } catch { /* Already exited. */ }
    }
    const forceTimer = setTimeout(() => {
      if (child.exitCode === null && !child.killed) {
        try { child.kill(); } catch { /* Already exited. */ }
      }
    }, 2000);
    forceTimer.unref();
  }
}

export function createSenseVoiceSession(
  resources: string,
  executable = process.execPath,
  workerPath = DEFAULT_WORKER_PATH
): SenseVoiceWorkerSession {
  return new SenseVoiceWorkerSession(resources, executable, workerPath);
}
