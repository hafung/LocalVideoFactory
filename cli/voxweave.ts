#!/usr/bin/env node
import { Command } from 'commander';
import { existsSync } from 'node:fs';
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createDemoPlan } from '../electron/composition/demo.js';
import { buildTimelineDocument } from '../shared/cli-contract.js';
import { QwenEngine } from '../electron/engine.js';
import {
  emitCliResult,
  inspectCliEnvironment,
  resolveCliEnvironment,
  type CliEnvironment
} from '../electron/cli/runtime.js';
import { readScriptInput, runNarrate } from '../electron/cli/narrate.js';
import { scaffoldCustomWorkspace, type ScaffoldPreset } from '../electron/cli/scaffold.js';
import { applyHybridEnhancements, loadHybridPatchFile } from '../electron/cli/hybrid.js';
import { validateTarget } from '../electron/cli/validate.js';
import { captureSnapshots } from '../electron/cli/snapshot.js';
import { runRender } from '../electron/cli/render.js';
import { runBatch } from '../electron/cli/batch.js';
import type { CustomHtmlScene, CaptionHighlight } from '../shared/edit-plan.js';
import type { AspectRatio, CaptionPosition, CaptionSize, CaptionStyle, PackagingTemplateId } from '../shared/templates.js';
import type { VideoFontId } from '../shared/fonts.js';
import type { PublishingPlatform } from '../shared/publishing.js';
import { AUDIO_FORMATS, LANGUAGES, type AudioFormat, type Language, type SynthesisRequest } from '../shared/types.js';

const CLI_VERSION = '0.7.2';

function collectValues(value: string, previous: string[] = []): string[] {
  return [...previous, value];
}

function envFromFlags(options: {
  engine?: string;
  model?: string;
  ffmpeg?: string;
  ffprobe?: string;
  chrome?: string;
  sensevoice?: string;
}): Partial<CliEnvironment> {
  return {
    ...(options.engine ? { enginePath: options.engine } : {}),
    ...(options.model ? { modelDir: options.model } : {}),
    ...(options.ffmpeg ? { ffmpegPath: options.ffmpeg } : {}),
    ...(options.ffprobe ? { ffprobePath: options.ffprobe } : {}),
    ...(options.chrome ? { chromePath: options.chrome } : {}),
    ...(options.sensevoice ? { senseVoiceDir: options.sensevoice } : {})
  };
}

function externalTtsFromFlags(options: {
  externalTtsUrl?: string;
  externalTtsKey?: string;
  externalTtsModel?: string;
  externalTtsVoice?: string;
  externalTtsSpeed?: string;
}) {
  if (!options.externalTtsUrl) return undefined;
  return {
    baseUrl: options.externalTtsUrl,
    apiKey: options.externalTtsKey ?? process.env.VOXWEAVE_EXTERNAL_TTS_KEY,
    model: options.externalTtsModel ?? 'qwen3-tts',
    voice: options.externalTtsVoice ?? 'default',
    ...(options.externalTtsSpeed !== undefined ? { speed: Number(options.externalTtsSpeed) } : {})
  };
}

function parseKeyValuePairs(entries: string[] = []): Record<string, string> | undefined {
  if (!entries.length) return undefined;
  const out: Record<string, string> = {};
  for (const entry of entries) {
    const idx = entry.indexOf('=');
    if (idx <= 0 || idx === entry.length - 1) {
      throw new Error(`资源参数格式应为 key=path，收到：${entry}`);
    }
    out[entry.slice(0, idx).trim()] = path.resolve(entry.slice(idx + 1).trim());
  }
  return out;
}

const program = new Command();
program
  .name('frameskiff')
  .description('帧舟 FrameSkiff · Agent-First 本地视频创作、Code-to-Video 与批量生产 CLI')
  .version(CLI_VERSION);

// 1. doctor
program
  .command('doctor')
  .description('检查本机引擎、模型、无头浏览器、FFmpeg、内置音色与模板状态')
  .option('--engine <path>', '指定 qwen_tts 路径')
  .option('--model <dir>', '指定 TTS 模型目录')
  .option('--ffmpeg <path>', '指定 ffmpeg 路径')
  .option('--ffprobe <path>', '指定 ffprobe 路径')
  .option('--chrome <path>', '指定 chrome-headless-shell / Chromium 路径')
  .option('--sensevoice <dir>', '指定 SenseVoice 模型目录')
  .option('--json', '输出机器可读 JSON')
  .action(async options => {
    const report = await inspectCliEnvironment(CLI_VERSION, envFromFlags(options));
    const lines = [
      `FrameSkiff CLI v${report.version} (${report.platform}/${report.arch}, Node ${report.nodeVersion})`,
      `  Local TTS:      ${report.capabilities.localTts ? 'OK' : 'MISSING'} (${report.paths.enginePath ?? 'n/a'})`,
      `  System TTS:     ${report.capabilities.systemTts ? 'OK' : 'N/A'} (${report.paths.systemTtsPath ?? 'n/a'})`,
      `  SenseVoice ASR: ${report.capabilities.senseVoiceAlignment ? 'OK' : 'MISSING'} (${report.paths.senseVoiceDir ?? 'n/a'})`,
      `  FFmpeg/FFprobe: ${report.capabilities.ffmpeg ? 'OK' : 'MISSING'} (${report.paths.ffmpegPath ?? 'n/a'})`,
      `  Headless Chrome:${report.capabilities.headlessBrowser ? 'OK' : 'MISSING'} (${report.paths.chromePath ?? 'n/a'})`,
      `  Bundled Skill:  ${report.capabilities.skillBundled ? 'OK' : 'MISSING'} (${report.paths.skillDir ?? 'n/a'})`,
      `  Capabilities:   narrateLocal=${report.capabilities.canNarrateLocal} narrateSystem=${report.capabilities.canNarrateSystem} snapshot=${report.capabilities.canSnapshot} render=${report.capabilities.canRender}`
    ];
    emitCliResult(report, { json: options.json, text: lines.join('\n') });
  });

program
  .command('demo')
  .description('创建内置示例工程和时间轴，无需下载模型。请选择新目录。')
  .requiredOption('-o, --output <dir>', '新工程目录')
  .option('--json', '输出机器可读 JSON')
  .action(async options => {
    const outDir = path.resolve(options.output);
    await mkdir(path.dirname(outDir), { recursive: true });
    await mkdir(outDir); // Never overwrite an existing project.
    const plan = await createDemoPlan(resolveCliEnvironment().resourceRoot, outDir);
    const timeline = buildTimelineDocument(plan, {
      language: 'Chinese', alignmentSource: 'estimated', audioPath: './artifacts/narration.wav'
    });
    const editPlanPath = path.join(outDir, 'edit-plan.json');
    const timelinePath = path.join(outDir, 'timeline.json');
    await writeFile(editPlanPath, JSON.stringify(plan, null, 2));
    await writeFile(timelinePath, JSON.stringify(timeline, null, 2));
    emitCliResult({ editPlanPath, timelinePath }, { json: options.json, text: [editPlanPath, timelinePath].join('\n') });
  });

// 2. tts (legacy compatible)
program
  .command('tts')
  .description('Qwen3-TTS 单条语音合成（兼容旧版顶层参数）')
  .requiredOption('-t, --text <text>', '普通文案，自动处理朗读节奏与段落停顿')
  .requiredOption('-o, --output <wav>', '输出音频路径')
  .option('--engine <path>', 'qwen_tts.exe 或 WSL 内 qwen_tts 路径', process.env.VOXWEAVE_ENGINE)
  .option('-m, --model <dir>', '模型目录', process.env.VOXWEAVE_MODEL)
  .option('-l, --language <name>', `语言：${LANGUAGES.join(', ')}`, 'Auto')
  .option('-s, --speaker <name>', '内置音色名称')
  .option('--voice <file>', '.qvoice 克隆音色文件')
  .option('--ref-audio <wav>', '用于即时音色克隆的参考 WAV')
  .option('--ref-text <text>', '参考音频原文（预留元数据）')
  .option('--temperature <number>', '采样温度', '0.5')
  .option('--top-k <number>', 'Top-k', '50')
  .option('--top-p <number>', 'Top-p', '1.0')
  .option('--seed <number>', '随机种子')
  .option('-j, --threads <number>', '线程数', String(Math.min(4, os.cpus().length)))
  .option('--precision <mode>', 'bf16 | int8 | int4', 'int8')
  .option('--no-automatic-prosody', '关闭自动朗读处理，用于对照试听')
  .option('-f, --format <format>', 'wav | flac | mp3 | opus | m4a（默认根据扩展名判断）')
  .option('--ffmpeg <path>', 'ffmpeg.exe 路径', process.env.VOXWEAVE_FFMPEG)
  .option('--json', '输出机器可读 JSON')
  .action(async options => {
    const env = resolveCliEnvironment(envFromFlags(options));
    const enginePath = options.engine ?? env.enginePath;
    const modelDir = options.model ?? env.modelDir;
    const ffmpegPath = options.ffmpeg ?? env.ffmpegPath;
    if (options.format && !AUDIO_FORMATS.includes(options.format as AudioFormat)) program.error(`format 必须是 ${AUDIO_FORMATS.join(', ')}`);
    if (!enginePath || !modelDir) program.error('必须通过 --engine/--model 或 VOXWEAVE_ENGINE/VOXWEAVE_MODEL 配置引擎与模型');
    if (!LANGUAGES.includes(options.language as Language)) program.error(`不支持的语言：${options.language}`);
    if (!['bf16', 'int8', 'int4'].includes(options.precision)) program.error('precision 必须是 bf16、int8 或 int4');
    const voicePath = options.voice && path.resolve(options.voice);
    const request: SynthesisRequest = {
      text: options.text,
      outputPath: path.resolve(options.output),
      outputFormat: options.format,
      modelDir: path.resolve(modelDir),
      language: options.language,
      speaker: options.speaker,
      voicePath,
      referenceAudio: options.refAudio && path.resolve(options.refAudio),
      referenceText: options.refText,
      temperature: Number(options.temperature),
      topK: Number(options.topK),
      topP: Number(options.topP),
      seed: options.seed === undefined ? undefined : Number(options.seed),
      threads: Number(options.threads),
      precision: options.precision,
      automaticProsody: options.automaticProsody
    };
    const engine = new QwenEngine({ enginePath, modelDir: path.resolve(modelDir), ffmpegPath });
    await engine.synthesize(request, event => {
      if (event.progress !== undefined) process.stderr.write(`\r${Math.round(event.progress * 100)}% ${event.message.padEnd(36)}`);
      else process.stderr.write(`\n${event.message}`);
    });
    process.stderr.write('\n');
    emitCliResult({ outputPath: request.outputPath }, { json: options.json, text: request.outputPath });
  });

// 3. narrate
program
  .command('narrate')
  .description('生成旁白音频 + 词级毫秒时间轴 timeline.json + edit-plan.json + SRT/ASS')
  .option('-t, --script <text>', '视频旁白文案')
  .option('--script-file <path>', '从 UTF-8 文本文件读取文案')
  .option('-o, --out-dir <dir>', '输出目录', './frameskiff-job')
  .option('-v, --voice <id>', '内置音色 ID（如 vivian / serena / uncle_fu / dylan）', 'vivian')
  .option('--voice-file <path>', '.qvoice 克隆音色文件')
  .option('-l, --language <name>', `语言：${LANGUAGES.join(', ')}`, 'Auto')
  .option('--aspect <ratio>', '画幅：9:16 | 16:9 | 1:1', '9:16')
  .option('--template <id>', '包装模板 ID（如 editorial-clean / knowledge-slides / commerce-hook / info-showcase / cinema-minimal / paper-whiteboard）', 'editorial-clean')
  .option('--caption-style <style>', '字幕样式：commerce-bold | opinion-clean | brand-minimal | info-card')
  .option('--caption-highlight <mode>', '逐词高亮：phrase | word | none')
  .option('--caption-position <pos>', '字幕位置：bottom | lower-middle | center | top')
  .option('--caption-size <size>', '字幕字号：compact | standard | large')
  .option('--font <id>', '内置视频字体 ID')
  .option('--brief <text>', '画面视觉意图提示')
  .option('--source-video <path>', '可选原视频路径')
  .option('--audio <path>', '使用已有旁白音频文件，跳过 TTS 直接对齐并生成 timeline.json')
  .option('--system-tts', 'macOS 快捷模式：使用系统内置 say 语音（免下载模型）')
  .option('--system-tts-voice <name>', 'macOS say 音色名（如 Tingting / Mei-Jia / Samantha）')
  .option('--system-tts-rate <wpm>', 'macOS say 语速（词/分钟，如 195）')
  .option('--external-tts-url <url>', '外部 OpenAI 兼容 TTS Base URL')
  .option('--external-tts-key <key>', '外部 TTS API Key（或使用 VOXWEAVE_EXTERNAL_TTS_KEY）')
  .option('--external-tts-model <model>', '外部 TTS 模型名', 'qwen3-tts')
  .option('--external-tts-voice <voice>', '外部 TTS 音色名', 'default')
  .option('--external-tts-speed <num>', '外部 TTS 语速倍率')
  .option('--temperature <num>', '采样温度', '0.5')
  .option('--precision <mode>', 'bf16 | int8 | int4', 'int8')
  .option('--seed <num>', '随机种子')
  .option('--skip-alignment', '跳过 SenseVoice 对齐，直接按语速估算词级时间轴')
  .option('--engine <path>', '指定 qwen_tts 路径')
  .option('--model <dir>', '指定 TTS 模型目录')
  .option('--ffmpeg <path>', '指定 ffmpeg 路径')
  .option('--ffprobe <path>', '指定 ffprobe 路径')
  .option('--sensevoice <dir>', '指定 SenseVoice 模型目录')
  .option('--json', '输出机器可读 JSON')
  .action(async options => {
    const script = await readScriptInput({ script: options.script, scriptFile: options.scriptFile });
    const result = await runNarrate({
      script,
      outDir: options.outDir,
      voiceId: options.voice,
      voiceFile: options.voiceFile,
      language: options.language as Language,
      aspectRatio: options.aspect as AspectRatio,
      templateId: options.template as PackagingTemplateId,
      captionStyle: options.captionStyle as CaptionStyle | undefined,
      captionHighlight: options.captionHighlight as CaptionHighlight | undefined,
      captionPosition: options.captionPosition as CaptionPosition | undefined,
      captionSize: options.captionSize as CaptionSize | undefined,
      fontId: options.font as VideoFontId | undefined,
      visualBrief: options.brief,
      sourceVideoPath: options.sourceVideo,
      existingAudioPath: options.audio,
      systemTts: Boolean(options.systemTts),
      systemTtsVoice: options.systemTtsVoice,
      systemTtsRate: options.systemTtsRate !== undefined ? Number(options.systemTtsRate) : undefined,
      externalTts: externalTtsFromFlags(options),
      temperature: Number(options.temperature),
      precision: options.precision,
      seed: options.seed !== undefined ? Number(options.seed) : undefined,
      skipAlignment: Boolean(options.skipAlignment),
      env: envFromFlags(options),
      onLog: msg => process.stderr.write(`[narrate] ${msg}\n`)
    });
    const summary = {
      outDir: result.outDir,
      audioPath: result.audioPath,
      timelinePath: result.timelinePath,
      editPlanPath: result.editPlanPath,
      srtPath: result.srtPath,
      assPath: result.assPath,
      durationMs: result.durationMs,
      durationSec: Number((result.durationMs / 1000).toFixed(3)),
      sceneCount: result.timeline.scenes.length,
      cueCount: result.timeline.cues.length,
      alignmentSource: result.alignmentSource,
      warnings: result.warnings
    };
    emitCliResult(summary, {
      json: options.json,
      text: [
        `旁白与时间轴已生成：${result.outDir}`,
        `  音频：${result.audioPath} (${summary.durationSec}s)`,
        `  时间轴：${result.timelinePath} (${summary.sceneCount} 分镜 / ${summary.cueCount} 字幕 / ${result.alignmentSource})`,
        `  工程：${result.editPlanPath}`
      ].join('\n')
    });
  });

// 4. scaffold
program
  .command('scaffold')
  .description('初始化可自由编写 HTML/CSS/SVG/GSAP 的 Code-to-Video 创意工作区')
  .requiredOption('-o, --out-dir <dir>', '创意工作区目录')
  .option('--timeline <path>', '由 narrate 生成的 timeline.json 路径')
  .option('--audio <path>', '可选旁白音频文件')
  .option('--duration <sec>', '无 timeline.json 时的视频时长（秒）', '8')
  .option('--aspect <ratio>', '画幅：9:16 | 16:9 | 1:1')
  .option('--fps <num>', '帧率', '30')
  .option('--preset <name>', '起始画布风格：editorial-motion | tech-showcase | data-story | blank', 'editorial-motion')
  .option('--title <text>', '作品标题')
  .option('--no-captions', '禁用自动词级字幕叠层')
  .option('--asset <file>', '复制到 assets/ 目录的本地图片/视频/字体（可重复传入）', collectValues, [])
  .option('--json', '输出机器可读 JSON')
  .action(async options => {
    const result = await scaffoldCustomWorkspace({
      outDir: options.outDir,
      timelinePath: options.timeline,
      audioPath: options.audio,
      durationSec: options.timeline ? undefined : Number(options.duration),
      aspectRatio: options.aspect as AspectRatio | undefined,
      fps: Number(options.fps),
      preset: options.preset as ScaffoldPreset,
      title: options.title,
      captionsOverlay: options.captions,
      assets: options.asset
    });
    emitCliResult(result, {
      json: options.json,
      text: [
        `Code-to-Video 创意工作区已就绪：${result.workspace}`,
        `  入口：${result.indexPath} (${result.width}×${result.height} · ${(result.durationMs / 1000).toFixed(2)}s)`,
        `  样式与动效：${result.stylesPath} · ${result.sceneScriptPath}`,
        `  下一步：编辑 scene.js / styles.css / index.html 后运行 frameskiff snapshot ${result.workspace}`
      ].join('\n')
    });
  });

// 5. inject (Hybrid Mode)
program
  .command('inject <planJson>')
  .description('混合模式：向 edit-plan.json 局部注入自定义 HTML/CSS/GSAP 高光分镜并匹配本地素材目录')
  .option('--scene <idOrIndex>', '目标分镜 ID（如 scene-001）或索引（如 0）')
  .option('--html <fileOrHtml>', '自定义 HTML 文件路径或内联 HTML 字符串')
  .option('--css <file>', '可选附加 CSS 文件路径')
  .option('--js <file>', '可选附加 GSAP 动画脚本文件路径（接收 tl, root, scene, gsap）')
  .option('--hide-captions', '该自定义分镜期间隐藏默认字幕层')
  .option('--hide-chrome', '该自定义分镜期间隐藏默认包装角标/进度条')
  .option('--asset <key=path>', '自定义分镜资源映射（HTML 中用 {{asset:key}} 引用，可重复）', collectValues, [])
  .option('--patch <patchJson>', '批量注入配置文件（JSON，支持同时注入多个自定义分镜）')
  .option('--media-dir <dir>', '将本地实拍视频/图片目录自动匹配到其余普通分镜')
  .option('--template-pack <path>', '可选声明式本地模板包目录或 template.json')
  .option('--preview-dir <dir>', '指定编译预览输出目录')
  .option('--no-preview', '只更新 edit-plan.json，不编译预览')
  .option('--ffprobe <path>', '指定 ffprobe 路径')
  .option('--json', '输出机器可读 JSON')
  .action(async (planJson, options) => {
    const patches: Array<{ scene: string | number; customHtml: CustomHtmlScene }> = [];
    let patchBaseDir = process.cwd();

    if (options.patch) {
      const loaded = await loadHybridPatchFile(options.patch);
      patches.push(...loaded.patch.scenes);
      patchBaseDir = loaded.baseDir;
    }

    if (options.scene !== undefined) {
      if (!options.html) {
        program.error('使用 --scene 时必须同时提供 --html <文件或内联HTML>');
      }
      const htmlValue = String(options.html);
      const isFile = existsSync(path.resolve(htmlValue));
      const cssContent = options.css ? await readFile(path.resolve(options.css), 'utf8') : undefined;
      const jsContent = options.js ? await readFile(path.resolve(options.js), 'utf8') : undefined;
      const assets = parseKeyValuePairs(options.asset);
      patches.push({
        scene: /^\d+$/u.test(options.scene) ? Number(options.scene) : options.scene,
        customHtml: {
          ...(isFile ? { htmlFile: path.resolve(htmlValue) } : { html: htmlValue }),
          ...(cssContent ? { css: cssContent } : {}),
          ...(jsContent ? { script: jsContent } : {}),
          ...(options.hideCaptions ? { hideCaptions: true } : {}),
          ...(options.hideChrome ? { hideChrome: true } : {}),
          ...(assets ? { assets } : {})
        }
      });
    }

    if (!patches.length && !options.mediaDir && !options.templatePack) {
      program.error('请至少指定 --scene/--html、--patch、--media-dir 或 --template-pack 之一');
    }

    const result = await applyHybridEnhancements({
      planPath: planJson,
      patches,
      mediaDir: options.mediaDir,
      templatePackPath: options.templatePack,
      patchBaseDir,
      compilePreview: options.preview,
      previewDir: options.previewDir,
      env: envFromFlags(options)
    });

    const summary = {
      planPath: result.planPath,
      revision: result.plan.revision,
      injectedSceneIds: result.injectedSceneIds,
      matchedMediaScenes: result.matchedMediaScenes,
      assetMapPath: result.assetMapPath,
      previewWorkspace: result.previewWorkspace
    };
    emitCliResult(summary, {
      json: options.json,
      text: [
        `混合分镜更新完成：${result.planPath} (rev ${result.plan.revision})`,
        `  注入自定义分镜：${result.injectedSceneIds.length ? result.injectedSceneIds.join(', ') : '无'}`,
        `  本地素材匹配分镜：${result.matchedMediaScenes}`,
        ...(result.previewWorkspace ? [`  预览目录：${result.previewWorkspace}`] : [])
      ].join('\n')
    });
  });

// 6. validate
program
  .command('validate <target>')
  .description('校验自定义创意工作区或 edit-plan.json（资源完整性、元数据与可选无头运行时检查）')
  .option('--runtime', '启动无头浏览器执行 JS 运行时与 window.__timelines 校验')
  .option('--chrome <path>', '指定无头浏览器路径')
  .option('--json', '输出机器可读 JSON')
  .action(async (target, options) => {
    const report = await validateTarget({
      target,
      runtimeCheck: Boolean(options.runtime),
      env: envFromFlags(options)
    });
    const lines = [
      `${report.ok ? 'PASS' : 'FAIL'} · ${report.targetType} (${report.targetPath})`,
      ...(report.width && report.height ? [`  画布：${report.width}×${report.height} · 时长：${((report.durationMs ?? 0) / 1000).toFixed(2)}s · 音轨：${report.hasAudio ? '有' : '无'}`] : []),
      ...(report.timelines ? [`  时间轴：${Object.entries(report.timelines).map(([k, v]) => `${k}(${v}s)`).join(', ')}`] : []),
      ...report.errors.map(err => `  [ERROR] ${err}`),
      ...report.warnings.map(warn => `  [WARN]  ${warn}`)
    ];
    emitCliResult(report, { json: options.json, text: lines.join('\n') });
    if (!report.ok) process.exitCode = 1;
  });

// 7. snapshot (Visual Self-Review!)
program
  .command('snapshot <target>')
  .description('按时间点截取高清关键帧 PNG 与分镜接触表 contact-sheet.png，供 AI 视觉审片自检')
  .option('-o, --out-dir <dir>', '截图输出目录（默认 <workspace>/snapshots）')
  .option('--at <seconds>', '逗号分隔的采样秒数（例如 0.3,2.5,5.8）')
  .option('--every <sec>', '每隔 N 秒均匀截一帧')
  .option('--max-frames <n>', '自动模式最大采样帧数', '12')
  .option('--scale <factor>', '截图缩放比例（0.25..1，如 0.5 更快审片）', '1')
  .option('--no-contact-sheet', '不生成 contact-sheet.png 拼图')
  .option('--template-pack <path>', '目标为 edit-plan.json 时的声明式模板包')
  .option('--chrome <path>', '指定无头浏览器路径')
  .option('--json', '输出机器可读 JSON')
  .action(async (target, options) => {
    const timestampsSec = options.at
      ? String(options.at).split(',').map(v => Number(v.trim())).filter(n => Number.isFinite(n) && n >= 0)
      : undefined;
    const report = await captureSnapshots({
      target,
      outDir: options.outDir,
      timestampsSec,
      everySec: options.every !== undefined ? Number(options.every) : undefined,
      maxFrames: Number(options.maxFrames),
      scale: Number(options.scale),
      contactSheet: options.contactSheet,
      templatePackPath: options.templatePack,
      env: envFromFlags(options),
      onLog: msg => process.stderr.write(`[snapshot] ${msg}\n`)
    });
    const overflowCount = report.frames.reduce((sum, f) => sum + f.overflowWarnings.length, 0);
    const lines = [
      `关键帧采样完成：${report.frames.length} 帧 (${report.width}×${report.height} · ${report.durationSec.toFixed(2)}s)`,
      ...(report.contactSheetPath ? [`  接触表：${report.contactSheetPath}`] : []),
      ...report.frames.map(f => `  - ${f.label}: ${f.path}${f.overflowWarnings.length ? ` [⚠ ${f.overflowWarnings.join('; ')}]` : ''}`),
      ...(report.pageErrors.length ? [`  页面异常：${report.pageErrors.join(' | ')}`] : []),
      ...(report.consoleErrors.length ? [`  控制台错误：${report.consoleErrors.join(' | ')}`] : []),
      `  排版溢出告警：${overflowCount}`
    ];
    emitCliResult(report, { json: options.json, text: lines.join('\n') });
    if (!report.ok) process.exitCode = 1;
  });

// 8. render
program
  .command('render <target>')
  .description('将 Code-to-Video 创意工作区或 edit-plan.json（含混合自定义分镜）导出为标准 MP4')
  .requiredOption('-o, --output <mp4>', '输出 MP4 路径')
  .option('--fps <num>', '导出帧率（12..60）', '30')
  .option('--quality <level>', '编码质量：draft | standard | high', 'standard')
  .option('--bgm <audio>', '背景音乐文件路径（自动循环裁剪与混音）')
  .option('--bgm-volume <num>', 'BGM 音量倍率（0..2）', '0.13')
  .option('--no-bgm-ducking', '关闭人声闪避')
  .option('--narration-volume <num>', '旁白音量倍率（0..2）', '1')
  .option('--rate <num>', '成片倍速（0.25..4）', '1')
  .option('--template-pack <path>', '声明式本地模板包（仅 edit-plan 模式）')
  .option('--subtitles', '同时在 MP4 同目录导出 SRT/ASS 字幕（仅 edit-plan 模式）')
  .option('--publish-platform <platform>', '顺带导出发布包：douyin | xiaohongshu | bilibili | wechat')
  .option('--cover-title <text>', '发布包封面标题')
  .option('--publish-title <text>', '发布包文案标题')
  .option('--publish-desc <text>', '发布包正文简介')
  .option('--publish-tags <text>', '发布包话题标签（空格分隔）')
  .option('--cover-frame-ms <ms>', '封面抽帧时间（毫秒）')
  .option('--publish-dir <dir>', '发布包输出目录（默认与 MP4 同目录）')
  .option('--chrome <path>', '指定无头浏览器路径')
  .option('--ffmpeg <path>', '指定 ffmpeg 路径')
  .option('--ffprobe <path>', '指定 ffprobe 路径')
  .option('--json', '输出机器可读 JSON')
  .action(async (target, options) => {
    const result = await runRender({
      target,
      outputPath: options.output,
      fps: Number(options.fps),
      quality: options.quality,
      bgmPath: options.bgm,
      bgmVolume: options.bgm ? Number(options.bgmVolume) : undefined,
      bgmDucking: options.bgmDucking,
      narrationVolume: Number(options.narrationVolume),
      playbackRate: Number(options.rate),
      templatePackPath: options.templatePack,
      exportSubtitles: Boolean(options.subtitles),
      publish: options.publishPlatform
        ? {
          platform: options.publishPlatform as PublishingPlatform,
          coverTitle: options.coverTitle,
          title: options.publishTitle,
          description: options.publishDesc,
          tags: options.publishTags,
          frameMs: options.coverFrameMs !== undefined ? Number(options.coverFrameMs) : undefined
        }
        : undefined,
      publishDir: options.publishDir,
      env: envFromFlags(options),
      onLog: msg => process.stderr.write(`[render] ${msg}\n`)
    });
    emitCliResult(result, {
      json: options.json,
      text: [
        `MP4 导出完成：${result.outputPath}`,
        `  模式：${result.mode} · 时长：${(result.durationMs / 1000).toFixed(2)}s · ${result.fps}fps (${result.quality})`,
        ...(result.publishBundleVideoPath ? [`  发布包：${result.publishBundleVideoPath} (${result.publishSummary ?? ''})`] : [])
      ].join('\n')
    });
  });

// 9. batch
program
  .command('batch <manifestJson>')
  .description('按 batch.json 批量生产多条不同切入点短视频（支持混合自定义分镜、素材目录与发布包）')
  .option('-o, --out-dir <dir>', '批量产出根目录', './frameskiff-batch')
  .option('--skip-render', '仅生成旁白、时间轴、edit-plan 与预览，跳过 MP4 渲染')
  .option('--skip-alignment', '跳过 SenseVoice 字幕对齐')
  .option('--external-tts-url <url>', '外部 OpenAI 兼容 TTS Base URL')
  .option('--external-tts-key <key>', '外部 TTS API Key')
  .option('--external-tts-model <model>', '外部 TTS 模型名', 'qwen3-tts')
  .option('--external-tts-voice <voice>', '外部 TTS 音色名', 'default')
  .option('--engine <path>', '指定 qwen_tts 路径')
  .option('--model <dir>', '指定 TTS 模型目录')
  .option('--ffmpeg <path>', '指定 ffmpeg 路径')
  .option('--ffprobe <path>', '指定 ffprobe 路径')
  .option('--chrome <path>', '指定无头浏览器路径')
  .option('--sensevoice <dir>', '指定 SenseVoice 模型目录')
  .option('--json', '输出机器可读 JSON')
  .action(async (manifestJson, options) => {
    const report = await runBatch({
      manifestPath: manifestJson,
      outDir: options.outDir,
      skipRender: options.skipRender ? true : undefined,
      skipAlignment: Boolean(options.skipAlignment),
      externalTts: externalTtsFromFlags(options),
      env: envFromFlags(options),
      onLog: msg => process.stderr.write(`[batch] ${msg}\n`)
    });
    emitCliResult(report, {
      json: options.json,
      text: [
        `批量任务完成：成功 ${report.succeeded}/${report.total}，失败 ${report.failed}`,
        `  汇总报告：${path.join(report.outDir, 'batch-report.json')}`
      ].join('\n')
    });
    if (report.failed > 0) process.exitCode = 1;
  });

// 10. skill
program
  .command('skill')
  .description('查看或安装内置的 FrameSkiff Code-to-Video Agent Skill（适配 Claude Code / Codex / Cursor / Antigravity 等）')
  .option('--install <dir>', '将 frameskiff-video Skill 目录复制到指定路径（例如 .claude/skills/frameskiff-video）')
  .option('--print', '打印 SKILL.md 完整内容到 stdout')
  .option('--json', '输出 Skill 路径与文件列表 JSON')
  .action(async options => {
    const env = resolveCliEnvironment();
    const skillDir = env.skillDir;
    if (!skillDir || !existsSync(path.join(skillDir, 'SKILL.md'))) {
      program.error('未找到内置 frameskiff-video Skill 目录');
      return;
    }
    if (options.install) {
      const targetDir = path.resolve(options.install);
      await mkdir(path.dirname(targetDir), { recursive: true });
      await cp(skillDir, targetDir, { recursive: true });
      emitCliResult({ sourceDir: skillDir, installedDir: targetDir }, {
        json: options.json,
        text: `已安装 FrameSkiff Code-to-Video Skill 到：${targetDir}`
      });
      return;
    }
    if (options.print) {
      process.stdout.write(await readFile(path.join(skillDir, 'SKILL.md'), 'utf8'));
      return;
    }
    emitCliResult({
      skillDir,
      skillFile: path.join(skillDir, 'SKILL.md'),
      referencesDir: path.join(skillDir, 'references')
    }, {
      json: options.json,
      text: [
        `内置 Skill 路径：${skillDir}`,
        `  安装到项目或 Agent 目录：frameskiff skill --install .claude/skills/frameskiff-video`,
        `  查看内容：frameskiff skill --print`
      ].join('\n')
    });
  });

// Backwards-compatible invocation: `voxweave -t "文案" -o out.wav` routes to `tts`.
const rawArgs = process.argv.slice(process.versions.electron && !process.defaultApp ? 1 : 2);
const knownCommands = new Set(program.commands.map(cmd => cmd.name()));
const firstArg = rawArgs[0];
const argv = firstArg && !knownCommands.has(firstArg) && (rawArgs.includes('-t') || rawArgs.includes('--text'))
  ? ['tts', ...rawArgs]
  : rawArgs;

program.parseAsync(argv, { from: 'user' })
  .catch(error => {
    console.error(`frameskiff: ${error instanceof Error ? error.message : error}`);
    process.exitCode = 1;
  })
  .finally(() => {
    if (process.versions.electron) process.exit(process.exitCode ?? 0);
  });
