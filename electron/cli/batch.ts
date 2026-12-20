import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  BatchManifestSchema,
  type BatchJob,
  type BatchManifest
} from '../../shared/cli-contract.js';
import type { Language } from '../../shared/types.js';
import type { NarrationSynthesizer } from '../composition/narration.js';
import type { MediaProbe } from '../media/probe.js';
import type { CliEnvironment } from './runtime.js';
import { readScriptInput, runNarrate } from './narrate.js';
import { applyHybridEnhancements } from './hybrid.js';
import { runRender } from './render.js';

export interface BatchJobResult {
  id: string;
  ok: boolean;
  jobDir: string;
  timelinePath?: string;
  editPlanPath?: string;
  outputPath?: string;
  publishBundleVideoPath?: string;
  durationMs?: number;
  injectedScenes?: number;
  matchedMediaScenes?: number;
  error?: string;
}

export interface BatchRunReport {
  manifestPath: string;
  outDir: string;
  total: number;
  succeeded: number;
  failed: number;
  startedAt: string;
  finishedAt: string;
  results: BatchJobResult[];
}

export interface BatchRunOptions {
  manifestPath: string;
  outDir: string;
  skipRender?: boolean;
  externalTts?: {
    baseUrl: string;
    apiKey?: string;
    model: string;
    voice: string;
    speed?: number;
  };
  skipAlignment?: boolean;
  synthesizer?: NarrationSynthesizer;
  probe?: MediaProbe;
  env?: Partial<CliEnvironment>;
  onLog?: (message: string) => void;
}

function resolveMaybeRelative(baseDir: string, value?: string): string | undefined {
  if (!value) return undefined;
  return path.isAbsolute(value) ? value : path.resolve(baseDir, value);
}

export async function runBatch(options: BatchRunOptions): Promise<BatchRunReport> {
  const manifestPath = path.resolve(options.manifestPath);
  const manifestDir = path.dirname(manifestPath);
  const outDir = path.resolve(options.outDir);
  const log = options.onLog ?? (() => undefined);
  await mkdir(outDir, { recursive: true });

  const raw = JSON.parse(await readFile(manifestPath, 'utf8'));
  const manifest: BatchManifest = BatchManifestSchema.parse(raw);
  const defaults = manifest.defaults;
  const startedAt = new Date().toISOString();
  const results: BatchJobResult[] = [];

  for (let i = 0; i < manifest.jobs.length; i++) {
    const job: BatchJob = manifest.jobs[i];
    const jobDir = path.join(outDir, job.id);
    log(`[${i + 1}/${manifest.jobs.length}] 开始处理批量任务：${job.id}`);
    try {
      await mkdir(jobDir, { recursive: true });
      const script = await readScriptInput({
        script: job.script,
        scriptFile: resolveMaybeRelative(manifestDir, job.scriptFile)
      });

      const narrateResult = await runNarrate({
        script,
        outDir: jobDir,
        voiceId: job.voiceId ?? defaults?.voiceId ?? 'vivian',
        language: (job.language ?? defaults?.language ?? 'Auto') as Language,
        aspectRatio: job.aspectRatio ?? defaults?.aspectRatio ?? '9:16',
        templateId: job.templateId ?? defaults?.templateId ?? 'editorial-clean',
        captionStyle: job.captionStyle ?? defaults?.captionStyle,
        captionHighlight: job.captionHighlight ?? defaults?.captionHighlight,
        captionPosition: job.captionPosition ?? defaults?.captionPosition,
        captionSize: job.captionSize ?? defaults?.captionSize,
        fontId: job.fontId ?? defaults?.fontId,
        visualBrief: job.visualBrief,
        sourceVideoPath: resolveMaybeRelative(manifestDir, job.sourceVideoPath),
        existingAudioPath: resolveMaybeRelative(manifestDir, job.audioPath),
        externalTts: options.externalTts,
        skipAlignment: options.skipAlignment,
        synthesizer: options.synthesizer,
        probe: options.probe,
        env: options.env,
        onLog: msg => log(`  [${job.id}] ${msg}`)
      });

      const mediaDir = resolveMaybeRelative(manifestDir, job.mediaDir ?? defaults?.mediaDir);
      const templatePackPath = resolveMaybeRelative(manifestDir, job.templatePack ?? defaults?.templatePack);
      let injectedScenes = 0;
      let matchedMediaScenes = 0;

      if (job.customScenes?.length || mediaDir || templatePackPath) {
        const hybrid = await applyHybridEnhancements({
          planPath: narrateResult.editPlanPath,
          patches: job.customScenes,
          mediaDir,
          templatePackPath,
          patchBaseDir: manifestDir,
          compilePreview: true,
          probe: options.probe,
          env: options.env
        });
        injectedScenes = hybrid.injectedSceneIds.length;
        matchedMediaScenes = hybrid.matchedMediaScenes;
      }

      const skipRender = options.skipRender ?? job.skipRender ?? defaults?.skipRender ?? false;
      let outputPath: string | undefined;
      let publishBundleVideoPath: string | undefined;
      let durationMs = narrateResult.durationMs;

      if (!skipRender) {
        const targetMp4 = path.join(jobDir, `${job.id}.mp4`);
        const publishOpts = job.publish ?? defaults?.publish;
        const rendered = await runRender({
          target: narrateResult.editPlanPath,
          outputPath: targetMp4,
          fps: job.fps ?? defaults?.fps ?? 30,
          quality: job.quality ?? defaults?.quality ?? 'standard',
          bgmPath: resolveMaybeRelative(manifestDir, job.bgmPath ?? defaults?.bgmPath),
          bgmVolume: job.bgmVolume ?? defaults?.bgmVolume ?? 0.13,
          bgmDucking: job.bgmDucking ?? defaults?.bgmDucking ?? true,
          playbackRate: job.playbackRate ?? defaults?.playbackRate ?? 1,
          templatePackPath,
          exportSubtitles: true,
          publish: publishOpts
            ? {
              ...publishOpts,
              title: publishOpts.title ?? job.title,
              coverTitle: publishOpts.coverTitle ?? job.title
            }
            : undefined,
          publishDir: jobDir,
          env: options.env,
          onLog: msg => log(`  [${job.id}] ${msg}`)
        });
        outputPath = rendered.outputPath;
        publishBundleVideoPath = rendered.publishBundleVideoPath;
        durationMs = rendered.durationMs;
      }

      results.push({
        id: job.id,
        ok: true,
        jobDir,
        timelinePath: narrateResult.timelinePath,
        editPlanPath: narrateResult.editPlanPath,
        ...(outputPath ? { outputPath } : {}),
        ...(publishBundleVideoPath ? { publishBundleVideoPath } : {}),
        durationMs,
        injectedScenes,
        matchedMediaScenes
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      log(`  [${job.id}] 失败：${message}`);
      results.push({
        id: job.id,
        ok: false,
        jobDir,
        error: message
      });
    }
  }

  const finishedAt = new Date().toISOString();
  const succeeded = results.filter(item => item.ok).length;
  const report: BatchRunReport = {
    manifestPath,
    outDir,
    total: results.length,
    succeeded,
    failed: results.length - succeeded,
    startedAt,
    finishedAt,
    results
  };
  await writeFile(path.join(outDir, 'batch-report.json'), `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  return report;
}
