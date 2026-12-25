import { copyFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { planDraft } from '../composition/planner.js';
import { NarrationService, type NarrationArtifact, type NarrationSynthesizer, type SegmentSynthesisInput } from '../composition/narration.js';
import { QwenNarrationSynthesizer } from '../composition/qwen-narration.js';
import { ExternalTtsNarrationSynthesizer } from '../composition/external-tts.js';
import { resolveEditPlan } from '../composition/resolver.js';
import { exportAss, exportSrt } from '../composition/subtitle-export.js';
import { alignNarration } from '../alignment/narration.js';
import { createSenseVoiceSession } from '../alignment/sensevoice-process.js';
import { QwenEngine } from '../engine.js';
import { FallbackMediaProbe, FfprobeMediaProbe, type MediaProbe } from '../media/probe.js';
import { describeTtsModel } from '../tts-model.js';
import {
  buildTimelineDocument,
  type TimelineDocument
} from '../../shared/cli-contract.js';
import type { CaptionHighlight, EditPlan } from '../../shared/edit-plan.js';
import type { AspectRatio, CaptionPosition, CaptionSize, CaptionStyle, PackagingTemplateId } from '../../shared/templates.js';
import type { VideoFontId } from '../../shared/fonts.js';
import type { Language } from '../../shared/types.js';
import { resolveCliEnvironment, type CliEnvironment } from './runtime.js';

export interface NarrateOptions {
  script: string;
  outDir: string;
  voiceId?: string;
  voiceFile?: string;
  language?: Language;
  aspectRatio?: AspectRatio;
  templateId?: PackagingTemplateId;
  captionStyle?: CaptionStyle;
  captionHighlight?: CaptionHighlight;
  captionPosition?: CaptionPosition;
  captionSize?: CaptionSize;
  fontId?: VideoFontId;
  visualBrief?: string;
  sourceVideoPath?: string;
  temperature?: number;
  precision?: 'bf16' | 'int8' | 'int4';
  seed?: number;
  threads?: number;
  /** Skip TTS and align/package an existing audio file instead. */
  existingAudioPath?: string;
  /** Use macOS built-in `/usr/bin/say` + FFmpeg for zero-download speech synthesis. */
  systemTts?: boolean;
  /** Optional macOS `say` voice name (e.g. Tingting / Mei-Jia / Samantha) and speaking rate (wpm). */
  systemTtsVoice?: string;
  systemTtsRate?: number;
  /** Use an OpenAI-compatible external TTS endpoint instead of local Qwen3-TTS. */
  externalTts?: {
    baseUrl: string;
    apiKey?: string;
    model: string;
    voice: string;
    speed?: number;
  };
  /** Skip SenseVoice alignment even if installed (faster deterministic estimation). */
  skipAlignment?: boolean;
  /** Optional dependency injection hooks for testing. */
  synthesizer?: NarrationSynthesizer;
  probe?: MediaProbe;
  env?: Partial<CliEnvironment>;
  signal?: AbortSignal;
  onLog?: (message: string) => void;
}

export interface NarrateResult {
  outDir: string;
  audioPath: string;
  timelinePath: string;
  editPlanPath: string;
  srtPath: string;
  assPath: string;
  durationMs: number;
  alignmentSource: 'sensevoice' | 'estimated';
  warnings: string[];
  timeline: TimelineDocument;
  plan: EditPlan;
}

const execFileAsync = promisify(execFile);

export class MacOsSaySynthesizer implements NarrationSynthesizer {
  constructor(
    private readonly sayPath: string,
    private readonly ffmpegPath: string,
    private readonly voice?: string,
    private readonly rate?: number
  ) {}

  async synthesize(input: SegmentSynthesisInput): Promise<void> {
    const tempAiff = `${input.outputPath}.${randomUUID()}.aiff`;
    const sayArgs: string[] = [];
    if (this.voice) sayArgs.push('-v', this.voice);
    if (this.rate && Number.isFinite(this.rate)) sayArgs.push('-r', String(Math.round(this.rate)));
    sayArgs.push('-o', tempAiff, input.text);
    try {
      await execFileAsync(this.sayPath, sayArgs, { signal: input.signal, timeout: 60_000 });
      await execFileAsync(
        this.ffmpegPath,
        ['-nostdin', '-hide_banner', '-loglevel', 'error', '-y', '-i', tempAiff, '-ac', '1', '-ar', '24000', '-c:a', 'pcm_s16le', input.outputPath],
        { signal: input.signal, timeout: 60_000 }
      );
    } finally {
      await rm(tempAiff, { force: true }).catch(() => undefined);
    }
  }
}

function createProbe(env: CliEnvironment, override?: MediaProbe): MediaProbe {
  if (override) return override;
  if (env.ffprobePath) return new FallbackMediaProbe(new FfprobeMediaProbe(env.ffprobePath));
  return new FallbackMediaProbe(undefined);
}

export async function runNarrate(options: NarrateOptions): Promise<NarrateResult> {
  const env = resolveCliEnvironment(options.env);
  const outDir = path.resolve(options.outDir);
  const log = options.onLog ?? (() => undefined);
  await mkdir(outDir, { recursive: true });

  const voiceId = options.voiceId ?? (options.externalTts?.voice || 'vivian');
  const language: Language = options.language ?? 'Auto';
  const draft = planDraft({
    script: options.script,
    voiceId,
    aspectRatio: options.aspectRatio ?? '9:16',
    templateId: options.templateId ?? 'editorial-clean',
    ...(options.captionStyle ? { captionStyle: options.captionStyle } : {}),
    ...(options.captionHighlight ? { captionHighlight: options.captionHighlight } : {}),
    ...(options.captionPosition ? { captionPosition: options.captionPosition } : {}),
    ...(options.captionSize ? { captionSize: options.captionSize } : {}),
    ...(options.fontId ? { fontId: options.fontId } : {}),
    ...(options.visualBrief ? { visualBrief: options.visualBrief } : {}),
    ...(options.sourceVideoPath ? { sourceVideoPath: path.resolve(options.sourceVideoPath) } : {})
  });

  const probe = createProbe(env, options.probe);
  const warnings: string[] = [];
  const senseVoiceSession = !options.skipAlignment && env.senseVoiceDir
    ? createSenseVoiceSession(env.senseVoiceDir)
    : undefined;
  let narration: NarrationArtifact;
  let alignmentSource: 'sensevoice' | 'estimated' = 'estimated';

  try {
  if (options.existingAudioPath) {
    const srcAudio = path.resolve(options.existingAudioPath);
    const ext = path.extname(srcAudio).toLowerCase() || '.wav';
    const destAudio = path.join(outDir, `narration${ext}`);
    if (path.resolve(srcAudio) !== path.resolve(destAudio)) {
      await copyFile(srcAudio, destAudio);
    }
    const meta = await probe.probe(destAudio);
    if (!meta.durationMs || meta.durationMs <= 0) {
      throw new Error(`无法读取音频时长：${srcAudio}`);
    }
    log(`使用已有音频（${(meta.durationMs / 1000).toFixed(2)}s），跳过 TTS 合成`);
    narration = {
      audioPath: destAudio,
      durationMs: meta.durationMs,
      segments: [{
        id: 'speech-001',
        text: draft.scenes.map(scene => scene.script).join(''),
        startMs: 0,
        endMs: meta.durationMs,
        audioPath: destAudio,
        sceneIds: draft.scenes.map(scene => scene.id),
        speechStartMs: 0,
        speechEndMs: meta.durationMs
      }]
    };
  } else {
    let synthesizer = options.synthesizer;
    let engineVersion = 'cli';
    let modelVersion = 'default';

    if (!synthesizer && options.systemTts) {
      if (!env.systemTtsPath) {
        throw new Error('--system-tts 目前仅支持 macOS（需要系统内置 /usr/bin/say）');
      }
      if (!env.ffmpegPath) {
        throw new Error('使用 --system-tts 需要 FFmpeg（macOS 请运行 brew install ffmpeg）');
      }
      synthesizer = new MacOsSaySynthesizer(env.systemTtsPath, env.ffmpegPath, options.systemTtsVoice, options.systemTtsRate);
      engineVersion = 'macos-say';
      modelVersion = options.systemTtsVoice || 'default';
    } else if (!synthesizer && options.externalTts) {
      synthesizer = new ExternalTtsNarrationSynthesizer({
        baseUrl: options.externalTts.baseUrl,
        apiKey: options.externalTts.apiKey,
        model: options.externalTts.model,
        voice: options.externalTts.voice,
        speed: options.externalTts.speed,
        ffmpegPath: env.ffmpegPath
      });
      engineVersion = `external:${options.externalTts.baseUrl}`;
      modelVersion = `${options.externalTts.model}:${options.externalTts.voice}`;
    } else if (!synthesizer) {
      if (!env.enginePath || !env.modelDir) {
        const hint = env.systemTtsPath
          ? 'macOS 可直接使用 --system-tts（系统免费语音）、--external-tts-url（外部 TTS API）或 --audio（已有录音）'
          : '请通过 --engine/--model 配置本地 Qwen3-TTS，或使用 --external-tts-url / --audio';
        throw new Error(`未找到本地 Qwen3-TTS 引擎或模型目录，${hint}`);
      }
      const engine = new QwenEngine({
        enginePath: env.enginePath,
        modelDir: env.modelDir,
        ffmpegPath: env.ffmpegPath
      });
      const voiceMap = new Map<string, string>();
      if (options.voiceFile) voiceMap.set(voiceId, path.resolve(options.voiceFile));
      synthesizer = new QwenNarrationSynthesizer(
        engine,
        voiceMap,
        senseVoiceSession ? (file, signal) => senseVoiceSession.transcribe(file, signal) : undefined
      );
      engineVersion = path.basename(env.enginePath);
      modelVersion = (await describeTtsModel(env.modelDir)).identity;
    }

    const cacheDir = path.join(env.userDataDir, 'narration-cache');
    const service = new NarrationService({
      cacheDir,
      synthesizer,
      probe,
      voice: {
        language,
        temperature: options.temperature ?? 0.5,
        topK: 50,
        topP: 1,
        seed: options.seed,
        precision: options.precision ?? 'int8',
        engineVersion,
        modelVersion
      }
    });
    narration = await service.generate(draft, outDir, options.signal, event => {
      log(`${Math.round(event.progress * 100)}% ${event.message}`);
    });
  }

  if (senseVoiceSession) {
    let hadFallback = false;
    log('正在使用 SenseVoice 执行词级时间轴对齐…');
    narration = await alignNarration(
      narration,
      draft.scenes,
      (file, signal) => senseVoiceSession.transcribe(file, signal),
      options.signal,
      message => {
        hadFallback = true;
        warnings.push(`字幕对齐回退：${message}`);
      },
      draft.template.captionHighlight
    );
    const hasAlignedToken = narration.captions?.some(cue => cue.tokens.some(token => token.source === 'aligned'));
    alignmentSource = hasAlignedToken && !hadFallback ? 'sensevoice' : (hasAlignedToken ? 'sensevoice' : 'estimated');
  } else if (!options.skipAlignment) {
    warnings.push('未检测到本地 SenseVoice 模型，已使用语速估算生成词级时间轴');
  }
  } finally {
    senseVoiceSession?.close();
  }

  let sourceMetadata;
  if (draft.input.sourceVideoPath) {
    try {
      sourceMetadata = await probe.probe(draft.input.sourceVideoPath);
    } catch (error) {
      warnings.push(`原视频探测失败：${error instanceof Error ? error.message : String(error)}`);
    }
  }

  const resolved = resolveEditPlan(draft, { narration, sourceMetadata });
  const finalPlan: EditPlan = warnings.length ? { ...resolved, warnings: [...(resolved.warnings ?? []), ...warnings].slice(0, 30) } : resolved;

  // Ensure a stable narration copy exists directly at outDir/narration.<ext>
  const finalAudioExt = path.extname(finalPlan.narration.audioPath!).toLowerCase() || '.wav';
  const topLevelAudio = path.join(outDir, `narration${finalAudioExt}`);
  if (path.resolve(finalPlan.narration.audioPath!) !== path.resolve(topLevelAudio)) {
    await copyFile(finalPlan.narration.audioPath!, topLevelAudio);
  }
  const planWithStableAudio: EditPlan = {
    ...finalPlan,
    narration: { ...finalPlan.narration, audioPath: topLevelAudio }
  };

  const timeline = buildTimelineDocument(planWithStableAudio, {
    language,
    alignmentSource,
    audioPath: topLevelAudio
  });

  const timelinePath = path.join(outDir, 'timeline.json');
  const editPlanPath = path.join(outDir, 'edit-plan.json');
  const srtPath = path.join(outDir, 'captions.srt');
  const assPath = path.join(outDir, 'captions.ass');

  await Promise.all([
    writeFile(timelinePath, `${JSON.stringify(timeline, null, 2)}\n`, 'utf8'),
    writeFile(editPlanPath, `${JSON.stringify(planWithStableAudio, null, 2)}\n`, 'utf8'),
    writeFile(srtPath, exportSrt(planWithStableAudio), 'utf8'),
    writeFile(assPath, exportAss(planWithStableAudio), 'utf8')
  ]);

  return {
    outDir,
    audioPath: topLevelAudio,
    timelinePath,
    editPlanPath,
    srtPath,
    assPath,
    durationMs: timeline.durationMs,
    alignmentSource,
    warnings,
    timeline,
    plan: planWithStableAudio
  };
}

export async function readScriptInput(options: { script?: string; scriptFile?: string }): Promise<string> {
  if (options.scriptFile) {
    const content = (await readFile(path.resolve(options.scriptFile), 'utf8')).replace(/^\uFEFF/u, '').trim();
    if (!content) throw new Error(`文案文件为空：${options.scriptFile}`);
    return content;
  }
  const text = options.script?.trim();
  if (!text) throw new Error('请通过 --script 或 --script-file 提供文案');
  return text;
}

export function createStandaloneTimeline(input: {
  durationSec: number;
  width: number;
  height: number;
  fps: number;
  audioPath?: string;
  script?: string;
}): TimelineDocument {
  const durationMs = Math.max(500, Math.round(input.durationSec * 1000));
  const script = input.script?.trim() || '自定义动态图形视频';
  return {
    schemaVersion: 1,
    projectId: randomUUID(),
    createdAt: new Date().toISOString(),
    script,
    voiceId: 'none',
    language: 'Auto',
    alignmentSource: 'estimated',
    audioPath: input.audioPath ?? 'silent',
    durationMs,
    durationSec: durationMs / 1000,
    canvas: { width: input.width, height: input.height, fps: input.fps },
    scenes: [{
      id: 'scene-001',
      index: 0,
      startMs: 0,
      endMs: durationMs,
      durationMs,
      startSec: 0,
      endSec: durationMs / 1000,
      durationSec: durationMs / 1000,
      script,
      keywords: [],
      visualType: 'custom-html',
      cues: []
    }],
    cues: [],
    beats: [{ timeMs: 0, timeSec: 0, kind: 'scene-start', label: 'Scene 1', sceneId: 'scene-001' }]
  };
}
