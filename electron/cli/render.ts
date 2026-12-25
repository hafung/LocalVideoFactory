import { existsSync } from 'node:fs';
import { cp, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { EditPlanSchema, type EditPlan } from '../../shared/edit-plan.js';
import {
  CustomWorkspaceManifestSchema,
  type BatchPublishOptions,
  type CustomWorkspaceManifest
} from '../../shared/cli-contract.js';
import { PublishDraftSchema } from '../../shared/publishing.js';
import { HyperframesPreviewRenderer, type RendererTools } from '../renderers/hyperframes.js';
import { compileFixedTemplate, prepareRuntimeFiles } from '../renderers/template-compiler.js';
import { VideoFontStore } from '../fonts.js';
import { exportAss, exportSrt } from '../composition/subtitle-export.js';
import { mixNarration } from '../media/mix.js';
import { writePublishBundle } from '../publishing.js';
import { loadDeclarativeTemplatePack, resolveCliEnvironment, type CliEnvironment } from './runtime.js';
import { parseHtmlMetadata, validateTarget } from './validate.js';
import { createAssetResolverFromMap } from './hybrid.js';

export interface RenderCliOptions {
  target: string;
  outputPath: string;
  fps?: number;
  quality?: 'draft' | 'standard' | 'high';
  bgmPath?: string;
  bgmVolume?: number;
  bgmDucking?: boolean;
  narrationVolume?: number;
  playbackRate?: number;
  templatePackPath?: string;
  exportSubtitles?: boolean;
  publish?: BatchPublishOptions;
  publishDir?: string;
  env?: Partial<CliEnvironment>;
  onLog?: (message: string) => void;
}

export interface RenderCliResult {
  mode: 'custom' | 'edit-plan';
  outputPath: string;
  durationMs: number;
  fps: number;
  quality: 'draft' | 'standard' | 'high';
  srtPath?: string;
  assPath?: string;
  publishBundleVideoPath?: string;
  publishSummary?: string;
}

function requireRendererTools(env: ReturnType<typeof resolveCliEnvironment>): RendererTools {
  const missing: string[] = [];
  if (!env.chromePath) missing.push('chrome-headless-shell / Chromium (--chrome 或 VOXWEAVE_CHROME)');
  if (!env.ffmpegPath) missing.push('ffmpeg (--ffmpeg 或 VOXWEAVE_FFMPEG)');
  if (!env.ffprobePath) missing.push('ffprobe (--ffprobe 或 VOXWEAVE_FFPROBE)');
  if (missing.length) {
    throw new Error(`渲染 MP4 缺少运行依赖：${missing.join('、')}`);
  }
  return {
    chromePath: env.chromePath!,
    ffmpegPath: env.ffmpegPath!,
    ffprobePath: env.ffprobePath!
  };
}

async function detectTargetMode(target: string): Promise<{ mode: 'custom' | 'edit-plan'; resolvedPath: string }> {
  const resolved = path.resolve(target);
  const info = await stat(resolved);
  if (info.isFile()) {
    if (resolved.toLowerCase().endsWith('.json')) {
      const parsed = JSON.parse(await readFile(resolved, 'utf8'));
      if (parsed && typeof parsed === 'object' && 'mode' in parsed && 'durationMs' in parsed && !('scenes' in parsed)) {
        return { mode: 'custom', resolvedPath: path.dirname(resolved) };
      }
      return { mode: 'edit-plan', resolvedPath: resolved };
    }
    return { mode: 'custom', resolvedPath: path.dirname(resolved) };
  }
  const indexPath = path.join(resolved, 'index.html');
  const planPath = path.join(resolved, 'edit-plan.json');
  const projectPath = path.join(resolved, 'project.json');
  if (existsSync(projectPath) && existsSync(indexPath)) {
    return { mode: 'custom', resolvedPath: resolved };
  }
  if (existsSync(planPath) && !existsSync(indexPath)) {
    return { mode: 'edit-plan', resolvedPath: planPath };
  }
  if (existsSync(indexPath)) {
    return { mode: 'custom', resolvedPath: resolved };
  }
  if (existsSync(planPath)) {
    return { mode: 'edit-plan', resolvedPath: planPath };
  }
  throw new Error(`目标目录既不包含 index.html 也不包含 edit-plan.json：${resolved}`);
}

const PRESERVED_EXTERNAL_SCRIPTS = new Set(['gsap.min.js', 'hyperframe.runtime.iife.js']);

/** Inline local stylesheet links and local JS scripts into staging index.html
 *  so HyperFrames' compiledDir file server always has complete styles and timelines. */
export async function inlineLocalWorkspaceAssets(html: string, workspaceDir: string): Promise<string> {
  let result = html;

  const linkRegex = /<link\b[^>]*rel=["']stylesheet["'][^>]*href=["']([^"']+)["'][^>]*>|<link\b[^>]*href=["']([^"']+)["'][^>]*rel=["']stylesheet["'][^>]*>/giu;
  const linkMatches = [...result.matchAll(linkRegex)];
  for (const match of linkMatches) {
    const rawHref = (match[1] ?? match[2] ?? '').trim();
    if (!rawHref || /^https?:\/\//iu.test(rawHref) || rawHref.startsWith('data:')) continue;
    const cleanHref = rawHref.split(/[?#]/u)[0];
    const resolved = path.resolve(workspaceDir, cleanHref);
    const rel = path.relative(workspaceDir, resolved);
    if (rel.startsWith('..') || path.isAbsolute(rel) || !existsSync(resolved)) continue;
    const css = await readFile(resolved, 'utf8');
    result = result.replace(match[0], `<style data-inlined-from="${cleanHref}">\n${css}\n</style>`);
  }

  const scriptRegex = /<script\b([^>]*)\bsrc=["']([^"']+)["']([^>]*)>\s*<\/script>/giu;
  const scriptMatches = [...result.matchAll(scriptRegex)];
  for (const match of scriptMatches) {
    const rawSrc = (match[2] ?? '').trim();
    if (!rawSrc || /^https?:\/\//iu.test(rawSrc) || rawSrc.startsWith('data:')) continue;
    const cleanSrc = rawSrc.split(/[?#]/u)[0];
    if (PRESERVED_EXTERNAL_SCRIPTS.has(path.basename(cleanSrc))) continue;
    const resolved = path.resolve(workspaceDir, cleanSrc);
    const rel = path.relative(workspaceDir, resolved);
    if (rel.startsWith('..') || path.isAbsolute(rel) || !existsSync(resolved)) continue;
    const js = (await readFile(resolved, 'utf8')).replace(/<\/script/giu, '<\\/script');
    const attrs = `${match[1] ?? ''} ${match[3] ?? ''}`.trim();
    const typeMatch = attrs.match(/\btype=["']([^"']+)["']/iu);
    const typeAttr = typeMatch ? ` type="${typeMatch[1]}"` : '';
    result = result.replace(match[0], `<script${typeAttr} data-inlined-from="${cleanSrc}">\n${js}\n</script>`);
  }

  return result;
}

export async function runRender(options: RenderCliOptions): Promise<RenderCliResult> {
  const env = resolveCliEnvironment(options.env);
  const tools = requireRendererTools(env);
  const log = options.onLog ?? (() => undefined);
  const outputPath = path.resolve(options.outputPath);
  const fps = options.fps ?? 30;
  const quality = options.quality ?? 'standard';
  await mkdir(path.dirname(outputPath), { recursive: true });

  const detected = await detectTargetMode(options.target);
  const stagingRoot = await mkdtemp(path.join(os.tmpdir(), 'frameskiff-render-'));

  try {
    let durationMs: number;
    let expectAudio = true;
    let renderWorkspace: string;
    let srtPath: string | undefined;
    let assPath: string | undefined;
    let defaultPublishText = '';

    if (detected.mode === 'edit-plan') {
      const planPath = detected.resolvedPath;
      const planDir = path.dirname(planPath);
      const rawPlan = JSON.parse(await readFile(planPath, 'utf8'));
      const basePlan = EditPlanSchema.parse(rawPlan);
      const bgmPath = options.bgmPath ? path.resolve(options.bgmPath) : undefined;
      const plan: EditPlan = EditPlanSchema.parse({
        ...basePlan,
        bgm: bgmPath
          ? {
            enabled: true,
            assetId: bgmPath,
            volume: options.bgmVolume ?? basePlan.bgm.volume,
            ducking: options.bgmDucking ?? basePlan.bgm.ducking
          }
          : basePlan.bgm,
        audio: {
          ...basePlan.audio,
          narrationVolume: options.narrationVolume ?? basePlan.audio.narrationVolume
        },
        output: {
          ...basePlan.output,
          playbackRate: options.playbackRate ?? basePlan.output.playbackRate
        }
      });

      const resolveAsset = await createAssetResolverFromMap(planDir, plan);
      const fonts = new VideoFontStore(path.join(env.userDataDir, 'fonts'));
      await fonts.ensureLoaded();
      const renderer = new HyperframesPreviewRenderer(resolveAsset, tools, id => fonts.resolveSync(id));
      const packLoaded = options.templatePackPath ? await loadDeclarativeTemplatePack(options.templatePackPath) : undefined;
      const compiledDir = path.join(stagingRoot, 'composition');
      log('正在编译 EditPlan（含混合自定义分镜与音频混音）…');
      const mixedAudio = await renderer.prepareAudio(plan, compiledDir);
      const compiled = await compileFixedTemplate(
        { ...plan, narration: { ...plan.narration, audioPath: mixedAudio } },
        compiledDir,
        resolveAsset,
        id => fonts.resolveSync(id),
        {
          baseDir: planDir,
          templatePack: packLoaded?.pack
        }
      );
      renderWorkspace = compiled.workspace;
      durationMs = compiled.durationMs;
      expectAudio = true;
      defaultPublishText = plan.input.script;

      if (options.exportSubtitles) {
        const stem = outputPath.replace(/\.mp4$/iu, '');
        srtPath = `${stem}.srt`;
        assPath = `${stem}.ass`;
        await Promise.all([
          writeFile(srtPath, exportSrt(plan), 'utf8'),
          writeFile(assPath, exportAss(plan), 'utf8')
        ]);
      }

      const result = await renderer.render(
        {
          jobId: randomUUID(),
          composition: { entryUrl: path.join(renderWorkspace, 'index.html'), workspace: renderWorkspace, durationMs },
          outputPath,
          fps,
          quality,
          expectAudio
        },
        event => log(`${Math.round(event.progress * 100)}% ${event.message}`)
      );
      durationMs = result.durationMs;
    } else {
      const sourceWorkspace = detected.resolvedPath;
      const validation = await validateTarget({ target: sourceWorkspace, runtimeCheck: false, env: options.env });
      if (!validation.ok) {
        throw new Error(`工作区校验失败：\n- ${validation.errors.join('\n- ')}`);
      }

      const stagingWorkspace = path.join(stagingRoot, 'workspace');
      await cp(sourceWorkspace, stagingWorkspace, {
        recursive: true,
        filter: src => path.basename(src) !== 'snapshots'
      });
      await prepareRuntimeFiles(stagingWorkspace);

      let manifest: CustomWorkspaceManifest | undefined;
      const manifestPath = path.join(stagingWorkspace, 'project.json');
      if (existsSync(manifestPath)) {
        manifest = CustomWorkspaceManifestSchema.parse(JSON.parse(await readFile(manifestPath, 'utf8')));
      }

      const indexPath = path.join(stagingWorkspace, 'index.html');
      let html = await inlineLocalWorkspaceAssets(await readFile(indexPath, 'utf8'), stagingWorkspace);
      const meta = parseHtmlMetadata(html);
      durationMs = manifest?.durationMs ?? (meta.durationSec ? Math.round(meta.durationSec * 1000) : 0);
      if (!durationMs) throw new Error('无法确定合成时长（请检查 data-duration 或 project.json）');
      expectAudio = meta.hasAudio;

      const bgmPath = options.bgmPath
        ? path.resolve(options.bgmPath)
        : manifest?.bgm?.path
          ? (path.isAbsolute(manifest.bgm.path) ? manifest.bgm.path : path.resolve(sourceWorkspace, manifest.bgm.path))
          : undefined;
      const narrationVolume = options.narrationVolume ?? manifest?.narrationVolume ?? 1;
      const playbackRate = options.playbackRate ?? manifest?.playbackRate ?? 1;

      if (expectAudio && meta.audioSrc && (bgmPath || narrationVolume !== 1 || playbackRate !== 1)) {
        const audioAbs = path.resolve(stagingWorkspace, meta.audioSrc);
        if (existsSync(audioAbs)) {
          const mixedPath = path.join(stagingWorkspace, 'assets', 'narration-mixed.wav');
          await mkdir(path.dirname(mixedPath), { recursive: true });
          log('正在混音旁白与背景音乐…');
          await mixNarration(tools.ffmpegPath, audioAbs, mixedPath, durationMs, {
            narrationVolume,
            playbackRate,
            bgm: bgmPath
              ? {
                path: bgmPath,
                volume: options.bgmVolume ?? manifest?.bgm?.volume ?? 0.13,
                ducking: options.bgmDucking ?? manifest?.bgm?.ducking ?? true
              }
              : undefined
          });
          html = html.replace(meta.audioSrc, './assets/narration-mixed.wav');
          if (playbackRate !== 1) {
            durationMs = Math.round(durationMs / playbackRate);
            const scaledSec = (durationMs / 1000).toFixed(3).replace(/0+$/u, '').replace(/\.$/u, '');
            html = html.replace(/data-duration=["'][0-9.]+["']/giu, `data-duration="${scaledSec}"`);
            const rateHook = `<script>(function(){var r=${playbackRate};for(var k in (window.__timelines||{})){var t=window.__timelines[k];if(t&&typeof t.timeScale==='function')t.timeScale(r);}})();</script>`;
            html = html.includes('hyperframe.runtime.iife.js')
              ? html.replace(/<script\s+src=["']\.\/hyperframe\.runtime\.iife\.js["']>/iu, `${rateHook}\n  $&`)
              : `${html}\n${rateHook}`;
          }
        }
      }
      await writeFile(indexPath, html, 'utf8');

      renderWorkspace = stagingWorkspace;
      const renderer = new HyperframesPreviewRenderer(undefined, tools);
      const result = await renderer.render(
        {
          jobId: randomUUID(),
          composition: { entryUrl: indexPath, workspace: renderWorkspace, durationMs },
          outputPath,
          fps,
          quality,
          expectAudio
        },
        event => log(`${Math.round(event.progress * 100)}% ${event.message}`)
      );
      durationMs = result.durationMs;
    }

    let publishBundleVideoPath: string | undefined;
    let publishSummary: string | undefined;
    if (options.publish) {
      const pubDir = path.resolve(options.publishDir ?? path.dirname(outputPath));
      await mkdir(pubDir, { recursive: true });
      const titleFallback = defaultPublishText.split(/[。！？!?\r\n]/u)[0]?.slice(0, 40) || path.basename(outputPath, '.mp4');
      const draft = PublishDraftSchema.parse({
        platform: options.publish.platform ?? 'douyin',
        frameMs: options.publish.frameMs ?? Math.min(1200, Math.round(durationMs * 0.25)),
        coverTitle: options.publish.coverTitle ?? titleFallback,
        title: options.publish.title ?? titleFallback,
        description: options.publish.description ?? defaultPublishText.slice(0, 200),
        tags: options.publish.tags ?? ''
      });
      log('正在生成发布包（MP4 + 封面.jpg + 发布文案.txt）…');
      const bundle = await writePublishBundle(pubDir, outputPath, draft, tools);
      publishBundleVideoPath = bundle.outputPath;
      publishSummary = bundle.summary;
    }

    return {
      mode: detected.mode,
      outputPath,
      durationMs,
      fps,
      quality,
      ...(srtPath ? { srtPath } : {}),
      ...(assPath ? { assPath } : {}),
      ...(publishBundleVideoPath ? { publishBundleVideoPath } : {}),
      ...(publishSummary ? { publishSummary } : {})
    };
  } finally {
    await rm(stagingRoot, { recursive: true, force: true }).catch(() => undefined);
  }
}
