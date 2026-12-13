import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rename, rm, stat, statfs, writeFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { pipeline } from 'node:stream/promises';
import { setTimeout as delay } from 'node:timers/promises';
import path from 'node:path';
import {
  modelGroup,
  ModelDownloadsSchema,
  type ModelDownloadMirror,
  type ModelSetupStatus
} from '../shared/model-downloads.js';
import { CLONE_TTS_MODEL, DEFAULT_TTS_MODEL } from './tts-model.js';

type CustomMirrors = Partial<Record<'hf-mirror' | 'modelscope', string>>;
type Descriptor = { path: string; sha256: string; size?: number; mirrors?: CustomMirrors };
type Verified = { sha256: string; size: number; mtimeMs: number };

const MANAGED_MODEL_DIRS = ['models', 'semantic', 'scene-planner', '.downloads'] as const;

export interface LocalModelSources {
  roots: readonly string[];
  narrationModelDir?: string;
  embeddingModelPath?: string;
  sceneModelPath?: string;
}

export interface MigrationProgress {
  completedFiles: number;
  totalFiles: number;
  copiedBytes: number;
  totalBytes: number;
}

export interface MigrationPlanResult {
  migratedFiles: number;
  migratedBytes: number;
  cleanupOld: () => Promise<string[]>;
}

function rewriteHfMirror(url: string): string | undefined {
  try {
    const parsed = new URL(url);
    if (parsed.hostname === 'huggingface.co') {
      parsed.hostname = 'hf-mirror.com';
      return parsed.href;
    }
  } catch { /* ignore invalid URLs */ }
  return undefined;
}

function rewriteModelScope(url: string): string | undefined {
  try {
    const parsed = new URL(url);
    if (parsed.hostname !== 'huggingface.co') return undefined;
    // https://huggingface.co/<owner>/<repo>/resolve/<rev>/<file...>
    const match = /^\/([^/]+)\/([^/]+)\/resolve\/[^/]+\/(.+)$/u.exec(parsed.pathname);
    if (!match) return undefined;
    const [, owner, repo, filePath] = match;
    return `https://www.modelscope.cn/models/${owner}/${repo}/resolve/master/${filePath}`;
  } catch { /* ignore invalid URLs */ }
  return undefined;
}

export function resolveDownloadUrls(
  url: string,
  mirror: ModelDownloadMirror = 'official',
  customMirrors?: CustomMirrors
): string[] {
  const candidates: string[] = [];
  const push = (value?: string) => {
    if (value && !candidates.includes(value)) candidates.push(value);
  };
  if (mirror === 'modelscope') {
    push(customMirrors?.modelscope ?? rewriteModelScope(url));
    push(customMirrors?.['hf-mirror'] ?? rewriteHfMirror(url));
    push(url);
  } else if (mirror === 'hf-mirror') {
    push(customMirrors?.['hf-mirror'] ?? rewriteHfMirror(url));
    push(url);
  } else {
    push(url);
  }
  return candidates;
}

function localModelFiles(relative: string, sources: LocalModelSources): Set<string> {
  const files = new Set(sources.roots.map(root => path.resolve(root, relative)));
  const narrationPrefix = `models/${DEFAULT_TTS_MODEL}/`;
  const sharedTokenizerPrefix = 'models/qwen3-tts-tokenizer/';
  if (sources.narrationModelDir && relative.startsWith(narrationPrefix)) {
    files.add(path.resolve(sources.narrationModelDir, relative.slice(narrationPrefix.length)));
  }
  if (relative.startsWith(sharedTokenizerPrefix)) {
    const filename = relative.slice(sharedTokenizerPrefix.length);
    for (const root of sources.roots) {
      files.add(path.resolve(root, 'models', DEFAULT_TTS_MODEL, 'speech_tokenizer', filename));
      files.add(path.resolve(root, 'models', CLONE_TTS_MODEL, 'speech_tokenizer', filename));
    }
    if (sources.narrationModelDir) files.add(path.resolve(sources.narrationModelDir, 'speech_tokenizer', filename));
  }
  if (sources.embeddingModelPath && relative === 'semantic/model/Qwen3-Embedding-0.6B-Q8_0.gguf') {
    files.add(path.resolve(sources.embeddingModelPath));
  }
  if (sources.sceneModelPath && relative === 'scene-planner/model/Qwen3.5-4B-Q4_K_M.gguf') {
    files.add(path.resolve(sources.sceneModelPath));
  }
  if (sources.sceneModelPath && relative === 'scene-planner/model/mmproj-F16.gguf') {
    files.add(path.resolve(path.dirname(sources.sceneModelPath), 'mmproj-F16.gguf'));
  }
  return files;
}

async function hash(file: string, signal?: AbortSignal): Promise<string> {
  const digest = createHash('sha256');
  for await (const chunk of createReadStream(file, { signal })) digest.update(chunk);
  return digest.digest('hex');
}

function isManagedEntry(name: string): boolean {
  if ((MANAGED_MODEL_DIRS as readonly string[]).includes(name)) return true;
  return /^\.verified(?:-[a-z0-9_-]+)?\.json$/u.test(name);
}

async function collectFiles(directory: string, relativePrefix = ''): Promise<Array<{ relative: string; size: number }>> {
  const entries = await readdir(directory, { withFileTypes: true }).catch(() => []);
  const files: Array<{ relative: string; size: number }> = [];
  for (const entry of entries) {
    const rel = relativePrefix ? path.join(relativePrefix, entry.name) : entry.name;
    const abs = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      files.push(...await collectFiles(abs, rel));
    } else if (entry.isFile()) {
      const info = await stat(abs).catch(() => undefined);
      if (info?.isFile()) files.push({ relative: rel, size: info.size });
    }
  }
  return files;
}

async function collectManagedFiles(root: string): Promise<{ files: Array<{ relative: string; size: number }>; topEntries: string[] }> {
  const entries = await readdir(root, { withFileTypes: true }).catch(() => []);
  const files: Array<{ relative: string; size: number }> = [];
  const topEntries: string[] = [];
  for (const entry of entries) {
    if (!isManagedEntry(entry.name)) continue;
    topEntries.push(entry.name);
    const abs = path.join(root, entry.name);
    if (entry.isDirectory()) {
      files.push(...await collectFiles(abs, entry.name));
    } else if (entry.isFile()) {
      const info = await stat(abs).catch(() => undefined);
      if (info?.isFile()) files.push({ relative: entry.name, size: info.size });
    }
  }
  return { files, topEntries };
}

export async function getDirectoryUsage(root: string): Promise<number> {
  const { files } = await collectManagedFiles(root);
  return files.reduce((sum, file) => sum + file.size, 0);
}

export async function getFreeSpace(targetPath: string): Promise<number | undefined> {
  let current = path.resolve(targetPath);
  for (let depth = 0; depth < 32; depth++) {
    try {
      const info = await statfs(current);
      return Number(info.bavail) * Number(info.bsize);
    } catch {
      const parent = path.dirname(current);
      if (parent === current) return undefined;
      current = parent;
    }
  }
  return undefined;
}

function isNestedPath(parent: string, child: string): boolean {
  const normalizedParent = process.platform === 'win32' ? path.resolve(parent).toLowerCase() : path.resolve(parent);
  const normalizedChild = process.platform === 'win32' ? path.resolve(child).toLowerCase() : path.resolve(child);
  if (normalizedParent === normalizedChild) return true;
  const rel = path.relative(normalizedParent, normalizedChild);
  return Boolean(rel) && !rel.startsWith('..') && !path.isAbsolute(rel);
}

export async function migrateModelDirectory(
  sourceDir: string,
  targetDir: string,
  onProgress?: (progress: MigrationProgress) => void
): Promise<MigrationPlanResult> {
  const resolvedSource = path.resolve(sourceDir);
  const resolvedTarget = path.resolve(targetDir);
  if (isNestedPath(resolvedSource, resolvedTarget) || isNestedPath(resolvedTarget, resolvedSource)) {
    throw new Error('目标文件夹不能与当前模型目录相同或互相包含。');
  }
  await mkdir(resolvedTarget, { recursive: true });
  // Verify target directory is writable before copying large files.
  const probeFile = path.join(resolvedTarget, `.voxweave-write-check-${randomUUID()}`);
  try {
    await writeFile(probeFile, 'ok');
  } catch (error) {
    throw new Error(`目标文件夹不可写入：${error instanceof Error ? error.message : String(error)}`, { cause: error });
  } finally {
    await rm(probeFile, { force: true }).catch(() => undefined);
  }

  const { files, topEntries } = await collectManagedFiles(resolvedSource);
  if (!files.length) {
    return { migratedFiles: 0, migratedBytes: 0, cleanupOld: async () => [] };
  }

  const totalBytes = files.reduce((sum, file) => sum + file.size, 0);
  const freeBytes = await getFreeSpace(resolvedTarget);
  const safetyBuffer = 64 * 1024 * 1024;
  if (freeBytes !== undefined && freeBytes < totalBytes + safetyBuffer) {
    const needGb = ((totalBytes + safetyBuffer) / 1_000_000_000).toFixed(1);
    const haveGb = (freeBytes / 1_000_000_000).toFixed(1);
    throw new Error(`目标磁盘空间不足：迁移需要约 ${needGb} GB，当前可用 ${haveGb} GB。`);
  }

  let completedFiles = 0;
  let copiedBytes = 0;
  onProgress?.({ completedFiles, totalFiles: files.length, copiedBytes, totalBytes });

  for (const file of files) {
    const src = path.join(resolvedSource, file.relative);
    const dst = path.join(resolvedTarget, file.relative);
    await mkdir(path.dirname(dst), { recursive: true });
    const temporary = `${dst}.migrate-${randomUUID()}`;
    try {
      await pipeline(createReadStream(src), createWriteStream(temporary, { flags: 'wx' }));
      const copied = await stat(temporary);
      if (copied.size !== file.size) throw new Error(`迁移校验失败，文件大小不一致：${file.relative}`);
      await rename(temporary, dst);
    } catch (error) {
      await rm(temporary, { force: true }).catch(() => undefined);
      throw error;
    }
    completedFiles += 1;
    copiedBytes += file.size;
    onProgress?.({ completedFiles, totalFiles: files.length, copiedBytes, totalBytes });
  }

  const cleanupOld = async (): Promise<string[]> => {
    const failed: string[] = [];
    for (const entry of topEntries) {
      try {
        await rm(path.join(resolvedSource, entry), { recursive: true, force: true });
      } catch {
        failed.push(entry);
      }
    }
    return failed;
  };

  return { migratedFiles: files.length, migratedBytes: totalBytes, cleanupOld };
}

class NonRetryableMirrorError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'NonRetryableMirrorError';
  }
}

async function downloadSingleUrl(
  url: string,
  target: string,
  signal: AbortSignal,
  progress: (bytes: number, total?: number) => void,
  descriptor?: Descriptor,
  request: typeof fetch = fetch,
  verifying?: () => void,
  maxAttempts = 3
): Promise<void> {
  await mkdir(path.dirname(target), { recursive: true });
  const partial = `${target}.part`;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    signal.throwIfAborted();
    const timeout = new AbortController();
    let timer = setTimeout(() => timeout.abort(new Error('模型下载超时')), 120_000);
    const touch = () => { clearTimeout(timer); timer = setTimeout(() => timeout.abort(new Error('模型下载超时')), 120_000); };
    try {
      let offset = await stat(partial).then(info => info.size).catch(() => 0);
      if (descriptor?.size === offset) {
        verifying?.();
        if (await hash(partial, signal) === descriptor.sha256) { await rename(partial, target); return; }
        await rm(partial, { force: true });
        offset = 0;
      }
      const response = await request(url, {
        signal: AbortSignal.any([signal, timeout.signal]),
        headers: offset ? { Range: `bytes=${offset}-`, 'Accept-Encoding': 'identity' } : { 'Accept-Encoding': 'identity' }
      });
      if (response.status === 416) {
        await response.body?.cancel();
        if (descriptor && await hash(partial, signal) === descriptor.sha256) { await rename(partial, target); return; }
        await rm(partial, { force: true });
        throw new Error('下载断点已失效，重新下载');
      }
      if (!response.ok || !response.body) {
        await response.body?.cancel();
        const message = `模型下载失败（HTTP ${response.status}）`;
        if ([401, 403, 404, 410].includes(response.status)) throw new NonRetryableMirrorError(message);
        throw new Error(message);
      }
      if (response.status === 206) {
        const range = /^bytes (\d+)-(\d+)\/(\d+)$/u.exec(response.headers.get('content-range') ?? '');
        if (!range || Number(range[1]) !== offset) { await response.body.cancel(); throw new Error('服务器返回了错误的下载断点'); }
        if (Number(range[2]) + 1 !== Number(range[3])) { await response.body.cancel(); throw new Error('服务器没有返回完整的剩余文件'); }
      } else offset = 0; // Servers that ignore Range must replace, never append.
      const length = Number(response.headers.get('content-length'));
      const total = length > 0 ? offset + length : descriptor?.size;
      let bytes = offset;
      progress(bytes, total);
      const body = response.body;
      async function* chunks() {
        const reader = body.getReader();
        try {
          while (true) {
            const chunk = await reader.read();
            if (chunk.done) break;
            touch(); bytes += chunk.value.length; progress(bytes, total); yield chunk.value;
          }
        } finally { await reader.cancel().catch(() => undefined); reader.releaseLock(); }
      }
      await pipeline(chunks(), createWriteStream(partial, { flags: offset ? 'a' : 'w' }),
        { signal: AbortSignal.any([signal, timeout.signal]) });
      if ((total && bytes !== total) || (descriptor?.size && bytes !== descriptor.size)) throw new Error('模型文件下载不完整');
      if (descriptor) {
        verifying?.();
        if (await hash(partial, signal) !== descriptor.sha256) {
          await rm(partial, { force: true });
          throw new NonRetryableMirrorError(`模型 SHA-256 校验失败：${descriptor.path}`);
        }
      }
      await rename(partial, target);
      return;
    } catch (error) {
      signal.throwIfAborted();
      if (error instanceof NonRetryableMirrorError || attempt === maxAttempts - 1) throw error;
      await delay(500 * (attempt + 1), undefined, { signal });
    } finally { clearTimeout(timer); }
  }
}

// Keep incomplete downloads outside the installed application, so upgrades and
// restarting the app can reuse them without administrator privileges.
export async function downloadFile(
  url: string | readonly string[],
  target: string,
  signal: AbortSignal,
  progress: (bytes: number, total?: number) => void,
  descriptor?: Descriptor,
  request: typeof fetch = fetch,
  verifying?: () => void
): Promise<void> {
  const candidates = Array.isArray(url) ? [...url] : [url];
  let lastError: unknown;
  for (const [index, candidate] of candidates.entries()) {
    const isLast = index === candidates.length - 1;
    try {
      await downloadSingleUrl(candidate, target, signal, progress, descriptor, request, verifying, isLast ? 3 : 2);
      return;
    } catch (error) {
      signal.throwIfAborted();
      lastError = error;
      if (!isLast) {
        // Clear any mismatched partial bytes when switching mirrors.
        if (error instanceof NonRetryableMirrorError) {
          await rm(`${target}.part`, { force: true }).catch(() => undefined);
        }
        continue;
      }
    }
  }
  throw lastError;
}

export class ModelDownloader {
  status: ModelSetupStatus = { state: 'checking', message: '正在检查本地模型…', completedFiles: 0, totalFiles: 0, downloadedBytes: 0 };
  private running?: Promise<void>;
  private controller = new AbortController();
  private verified: Record<string, Verified> = {};
  private lastPublished = 0;
  private readonly verifiedPath: string;
  constructor(
    private catalogPath: string,
    readonly root: string,
    private publish: (status: ModelSetupStatus) => void,
    private request: typeof fetch = fetch,
    private localSources: () => LocalModelSources = () => ({ roots: [] }),
    private group?: ReturnType<typeof modelGroup>,
    private getMirror: () => ModelDownloadMirror = () => 'official'
  ) {
    this.verifiedPath = path.join(root, group && group !== 'basic' ? `.verified-${group}.json` : '.verified.json');
  }

  /**
   * Read-only check to determine whether this model group is already fully
   * installed in `root`. Does not create files or start network requests.
   */
  async inspect(): Promise<boolean> {
    if (this.running) return this.status.state === 'ready';
    this.update({ state: 'checking', message: '正在检查本地模型…', activity: undefined, completedFiles: 0, downloadedBytes: 0, totalBytes: undefined });
    try {
      const catalog = ModelDownloadsSchema.parse(JSON.parse(await readFile(this.catalogPath, 'utf8')));
      const includes = (file: { path: string }) => !this.group || modelGroup(file.path) === this.group;
      const files = catalog.files.filter(includes);
      const archives = catalog.archives.map(archive => ({ ...archive, files: archive.files.filter(includes) }))
        .filter(archive => archive.files.length > 0);
      const allFiles: Descriptor[] = [...files, ...archives.flatMap(archive => archive.files)];
      if (!allFiles.length) throw new Error('安装包缺少这项功能的下载清单');
      this.verified = await readFile(this.verifiedPath, 'utf8').then(data => {
        const parsed: unknown = JSON.parse(data);
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, Verified> : {};
      }).catch(() => ({}));
      const signal = new AbortController().signal;
      let completedFiles = 0;
      for (const file of allFiles) {
        if (await this.valid(file, signal)) completedFiles += 1;
      }
      if (completedFiles === allFiles.length) {
        for (const manifest of catalog.manifests.filter(includes)) {
          const manifestPath = path.join(this.root, manifest.path);
          if (!await stat(manifestPath).catch(() => undefined)) {
            await mkdir(path.dirname(manifestPath), { recursive: true });
            await writeFile(manifestPath, JSON.stringify(manifest.data, null, 2) + '\n');
          }
        }
        this.update({ state: 'ready', activity: undefined, message: '模型已就绪，可离线创作。', completedFiles, totalFiles: allFiles.length, downloadedBytes: 0, totalBytes: undefined });
        return true;
      }
      this.update({
        state: 'setup',
        activity: undefined,
        message: '请选择模型保存位置和下载源，然后开始下载基础模型。',
        completedFiles,
        totalFiles: allFiles.length,
        downloadedBytes: 0,
        totalBytes: undefined
      });
      return false;
    } catch (error) {
      this.update({ state: 'error', message: `${error instanceof Error ? error.message : String(error)}。请检查安装文件后重试。` });
      return false;
    }
  }

  start(): Promise<void> {
    if (this.running) return this.running;
    this.controller = new AbortController();
    this.update({ state: 'checking', message: '正在检查本地模型…', activity: undefined, completedFiles: 0, downloadedBytes: 0, totalBytes: undefined });
    this.running = this.prepare().catch(error => {
      if (!this.controller.signal.aborted) this.update({ state: 'error', message: `${error instanceof Error ? error.message : String(error)}。请检查网络和磁盘空间后重试。` });
    }).finally(() => { this.running = undefined; });
    return this.running;
  }
  async restart(): Promise<void> {
    if (this.running) {
      this.controller.abort();
      await this.running;
    }
    await this.start();
  }
  async stop(): Promise<void> {
    if (this.running) {
      this.controller.abort();
      await this.running;
    }
  }
  get active(): boolean { return !!this.running; }
  cancel(): void { this.controller.abort(); }
  private update(value: Partial<ModelSetupStatus>): void {
    this.status = { ...this.status, ...value };
    if (!('state' in value) && !('message' in value) && Date.now() - this.lastPublished < 250) return;
    this.lastPublished = Date.now(); this.publish({ ...this.status });
  }
  private async valid(file: Descriptor, signal: AbortSignal): Promise<boolean> {
    const target = path.join(this.root, file.path);
    const info = await stat(target).catch(() => undefined);
    if (!info?.isFile() || !info.size || (file.size && info.size !== file.size)) return false;
    const previous = this.verified[file.path];
    if (previous?.sha256 === file.sha256 && previous.size === info.size && previous.mtimeMs === info.mtimeMs) return true;
    return await hash(target, signal) === file.sha256;
  }
  private async importLocal(file: Descriptor, sources: LocalModelSources, signal: AbortSignal): Promise<boolean> {
    const target = path.resolve(this.root, file.path);
    const samePath = (a: string, b: string) => process.platform === 'win32'
      ? path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase()
      : path.resolve(a) === path.resolve(b);
    for (const source of localModelFiles(file.path, sources)) {
      signal.throwIfAborted();
      if (samePath(source, target)) continue;
      const info = await stat(source).catch(() => undefined);
      if (!info?.isFile() || !info.size || (file.size && info.size !== file.size)) continue;
      this.update({ activity: 'importing', message: `正在导入并校验 ${file.path}…` });
      await mkdir(path.dirname(target), { recursive: true });
      const temporary = `${target}.import-${randomUUID()}`;
      const digest = createHash('sha256');
      try {
        await pipeline(createReadStream(source), async function* (chunks: AsyncIterable<Buffer>) {
          for await (const chunk of chunks) {
            digest.update(chunk);
            yield chunk;
          }
        }, createWriteStream(temporary, { flags: 'wx' }), { signal });
        if (digest.digest('hex') !== file.sha256) continue;
        signal.throwIfAborted();
        await rename(temporary, target);
        await rm(`${target}.part`, { force: true });
        return true;
      } finally {
        await rm(temporary, { force: true });
      }
    }
    return false;
  }
  private async missingFiles<T extends Descriptor>(files: readonly T[], sources: LocalModelSources, signal: AbortSignal): Promise<T[]> {
    const missing: T[] = [];
    for (const file of files) {
      signal.throwIfAborted();
      if (await this.valid(file, signal) || await this.importLocal(file, sources, signal)) await this.record(file);
      else missing.push(file);
    }
    return missing;
  }
  private async record(file: Descriptor): Promise<void> {
    const info = await stat(path.join(this.root, file.path));
    this.verified[file.path] = { sha256: file.sha256, size: info.size, mtimeMs: info.mtimeMs };
    await writeFile(this.verifiedPath, JSON.stringify(this.verified));
    this.update({ completedFiles: this.status.completedFiles + 1, downloadedBytes: 0, totalBytes: undefined });
  }
  private async prepare(): Promise<void> {
    const catalog = ModelDownloadsSchema.parse(JSON.parse(await readFile(this.catalogPath, 'utf8')));
    const includes = (file: { path: string }) => !this.group || modelGroup(file.path) === this.group;
    const files = catalog.files.filter(includes);
    const archives = catalog.archives.map(archive => ({ ...archive, files: archive.files.filter(includes) }))
      .filter(archive => archive.files.length > 0);
    if (!files.length && !archives.length) throw new Error('安装包缺少这项功能的下载清单');
    await mkdir(this.root, { recursive: true });
    this.verified = await readFile(this.verifiedPath, 'utf8').then(data => {
      const parsed: unknown = JSON.parse(data);
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, Verified> : {};
    }).catch(() => ({}));
    this.update({ totalFiles: files.length + archives.reduce((sum, archive) => sum + archive.files.length, 0) });
    const signal = this.controller.signal;
    const sources = this.localSources();
    const missingFiles = await this.missingFiles(files, sources, signal);
    const missingArchives = [];
    for (const archive of archives) {
      const archiveMissing = await this.missingFiles(archive.files, sources, signal);
      if (archiveMissing.length) missingArchives.push({ ...archive, files: archiveMissing });
    }
    for (const file of missingFiles) {
      signal.throwIfAborted();
      const message = `正在下载 ${file.path.split('/').slice(-2).join('/')}…`;
      this.update({ state: 'downloading', activity: undefined, message, downloadedBytes: 0, totalBytes: file.size });
      try {
        const urls = resolveDownloadUrls(file.url, this.getMirror(), file.mirrors);
        await downloadFile(urls, path.join(this.root, file.path), signal,
          (downloadedBytes, totalBytes) => this.update({ activity: undefined, downloadedBytes, totalBytes }), file, this.request,
          () => this.update({ activity: 'verifying', message: `正在校验 ${file.path.split('/').at(-1)}…` }));
      } catch (error) {
        throw new Error(`${file.path}：${error instanceof Error ? error.message : String(error)}`, { cause: error });
      }
      await this.record(file);
    }
    for (const archive of missingArchives) {
      signal.throwIfAborted();
      try {
        const target = path.join(this.root, '.downloads', archive.path);
        this.update({ state: 'downloading', activity: undefined, message: '正在下载 SenseVoice 字幕模型…', downloadedBytes: 0, totalBytes: undefined });
        if (!await stat(target).catch(() => undefined)) {
          const urls = resolveDownloadUrls(archive.url, this.getMirror(), archive.mirrors);
          await downloadFile(urls, target, signal,
            (downloadedBytes, totalBytes) => this.update({ downloadedBytes, totalBytes }), undefined, this.request);
        }
        const temporary = await mkdtemp(path.join(this.root, '.extract-'));
        let extractedOk = false;
        try {
          this.update({ activity: 'extracting', message: '正在解压并校验 SenseVoice 字幕模型…' });
          await promisify(execFile)(process.platform === 'win32' ? 'tar.exe' : 'tar',
            ['-xf', target, '-C', temporary, ...archive.files.map(file => file.member)], { windowsHide: true, signal });
          for (const file of archive.files) {
            const extracted = path.join(temporary, file.member);
            if (await hash(extracted, signal) !== file.sha256) throw new Error(`SenseVoice SHA-256 校验失败：${file.path}`);
          }
          for (const file of archive.files) {
            await mkdir(path.dirname(path.join(this.root, file.path)), { recursive: true });
            await rename(path.join(temporary, file.member), path.join(this.root, file.path));
          }
          extractedOk = true;
        } finally {
          await rm(temporary, { recursive: true, force: true });
          if (extractedOk) await rm(target, { force: true });
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (message.includes('bzip2')) {
          throw new Error(`${archive.path}：系统自带 tar.exe 缺少 bzip2 解压组件，请升级到新版帧舟或手动导入模型（原始错误：${message}）`, { cause: error });
        }
        throw new Error(`${archive.path}：${message}`, { cause: error });
      }
      for (const file of archive.files) await this.record(file);
    }
    signal.throwIfAborted();
    for (const manifest of catalog.manifests.filter(includes)) {
      await mkdir(path.dirname(path.join(this.root, manifest.path)), { recursive: true });
      await writeFile(path.join(this.root, manifest.path), JSON.stringify(manifest.data, null, 2) + '\n');
    }
    this.update({ state: 'ready', activity: undefined, message: '模型已就绪，可离线创作。' });
  }
}
