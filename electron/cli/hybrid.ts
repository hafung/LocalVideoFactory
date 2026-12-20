import { existsSync } from 'node:fs';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  EditPlanSchema,
  type CustomHtmlScene,
  type EditPlan
} from '../../shared/edit-plan.js';
import {
  HybridScenePatchFileSchema,
  type HybridScenePatchFile
} from '../../shared/cli-contract.js';
import { compileFixedTemplate, type AssetPathResolver } from '../renderers/template-compiler.js';
import { VideoFontStore } from '../fonts.js';
import { FallbackMediaProbe, FfprobeMediaProbe, type MediaProbe } from '../media/probe.js';
import { loadDeclarativeTemplatePack, resolveCliEnvironment, type CliEnvironment } from './runtime.js';

const VIDEO_EXTS = new Set(['.mp4', '.mov', '.mkv', '.webm', '.avi', '.m4v']);
const IMAGE_EXTS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.bmp']);

export interface LocalMediaCandidate {
  id: string;
  filePath: string;
  type: 'video' | 'image';
  name: string;
  tokens: string[];
  durationMs?: number;
  width?: number;
  height?: number;
}

export interface HybridInjectOptions {
  planPath: string;
  /** Scene patches to inject (custom HTML/CSS/GSAP scenes). */
  patches?: HybridScenePatchFile['scenes'];
  /** Optional local folder of B-roll videos/images to match onto remaining non-custom scenes. */
  mediaDir?: string;
  /** Optional declarative template pack directory or template.json. */
  templatePackPath?: string;
  /** Base directory for resolving relative paths inside patches (defaults to plan directory). */
  patchBaseDir?: string;
  /** Compile preview workspace immediately after updating plan (default true). */
  compilePreview?: boolean;
  previewDir?: string;
  probe?: MediaProbe;
  env?: Partial<CliEnvironment>;
}

export interface HybridInjectResult {
  planPath: string;
  assetMapPath?: string;
  previewWorkspace?: string;
  injectedSceneIds: string[];
  matchedMediaScenes: number;
  plan: EditPlan;
}

export async function createAssetResolverFromMap(baseDir: string, plan: EditPlan): Promise<AssetPathResolver> {
  const mapPath = path.join(baseDir, 'asset-map.json');
  let mapping: Record<string, string> = {};
  if (existsSync(mapPath)) {
    try {
      const parsed = JSON.parse(await readFile(mapPath, 'utf8'));
      if (parsed && typeof parsed === 'object') mapping = parsed as Record<string, string>;
    } catch { /* ignore malformed map */ }
  }
  return (assetId: string) => {
    if (assetId === 'source-video' && plan.input.sourceVideoPath) return plan.input.sourceVideoPath;
    if (mapping[assetId]) return mapping[assetId];
    if (path.isAbsolute(assetId) && existsSync(assetId)) return assetId;
    const relative = path.resolve(baseDir, assetId);
    if (existsSync(relative)) return relative;
    throw new Error(`无法解析素材 ${assetId}（可在 asset-map.json 中映射或使用本地文件路径）`);
  };
}

async function scanLocalMedia(dir: string, probe: MediaProbe): Promise<LocalMediaCandidate[]> {
  const results: LocalMediaCandidate[] = [];
  async function walk(current: string, depth: number): Promise<void> {
    if (depth > 4) return;
    const entries = await readdir(current, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue;
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        await walk(full, depth + 1);
        continue;
      }
      if (!entry.isFile()) continue;
      const ext = path.extname(entry.name).toLowerCase();
      const type = VIDEO_EXTS.has(ext) ? 'video' : IMAGE_EXTS.has(ext) ? 'image' : undefined;
      if (!type) continue;
      const rel = path.relative(dir, full);
      const rawTokens = rel
        .replace(/\.[^.]+$/u, '')
        .toLowerCase()
        .split(/[\s/\\._-]+/u)
        .filter(token => token.length >= 2);
      const meta = await probe.probe(full).catch(() => undefined);
      results.push({
        id: `local-${String(results.length + 1).padStart(3, '0')}`,
        filePath: full,
        type,
        name: entry.name,
        tokens: rawTokens,
        durationMs: meta?.durationMs,
        width: meta?.width,
        height: meta?.height
      });
    }
  }
  await walk(path.resolve(dir), 0);
  return results;
}

function scoreCandidate(
  candidate: LocalMediaCandidate,
  keywords: string[],
  orientation: 'portrait' | 'landscape' | 'square',
  durationMs: number,
  usageCount: number,
  previousAssetId?: string
): number {
  let score = candidate.type === 'video' ? 12 : 6;
  const hay = `${candidate.name.toLowerCase()} ${candidate.tokens.join(' ')}`;
  for (const kw of keywords) {
    const clean = kw.trim().toLowerCase();
    if (clean && hay.includes(clean)) score += 18;
  }
  if (candidate.width && candidate.height) {
    const ratio = candidate.width / candidate.height;
    const matchOrientation =
      (orientation === 'portrait' && ratio < 0.95)
      || (orientation === 'landscape' && ratio > 1.05)
      || (orientation === 'square' && ratio >= 0.85 && ratio <= 1.15);
    if (matchOrientation) score += 8;
  }
  if (candidate.type === 'video' && candidate.durationMs && candidate.durationMs >= durationMs) {
    score += 6;
  }
  if (candidate.id === previousAssetId) score -= 25;
  score -= usageCount * 10;
  return score;
}

function resolveTargetSceneIndex(plan: EditPlan, selector: string | number): number {
  if (typeof selector === 'number') {
    if (selector < 0 || selector >= plan.scenes.length) {
      throw new Error(`分镜索引越界：${selector}（共 ${plan.scenes.length} 个分镜，有效范围 0..${plan.scenes.length - 1}）`);
    }
    return selector;
  }
  const byId = plan.scenes.findIndex(scene => scene.id === selector);
  if (byId >= 0) return byId;
  if (/^\d+$/u.test(selector)) {
    const numeric = Number(selector);
    if (numeric >= 0 && numeric < plan.scenes.length) return numeric;
  }
  throw new Error(`找不到目标分镜：${selector}（可用 ID：${plan.scenes.map(s => s.id).join(', ')}）`);
}

function absolutizeCustomScene(scene: CustomHtmlScene, baseDir: string): CustomHtmlScene {
  const next: CustomHtmlScene = { ...scene };
  if (next.htmlFile && !path.isAbsolute(next.htmlFile)) {
    next.htmlFile = path.resolve(baseDir, next.htmlFile);
  }
  if (next.assets) {
    const absAssets: Record<string, string> = {};
    for (const [k, v] of Object.entries(next.assets)) {
      absAssets[k] = path.isAbsolute(v) ? v : path.resolve(baseDir, v);
    }
    next.assets = absAssets;
  }
  return next;
}

export async function applyHybridEnhancements(options: HybridInjectOptions): Promise<HybridInjectResult> {
  const planPath = path.resolve(options.planPath);
  const planDir = path.dirname(planPath);
  const patchBaseDir = options.patchBaseDir ? path.resolve(options.patchBaseDir) : planDir;
  const rawPlan = JSON.parse(await readFile(planPath, 'utf8'));
  const plan = EditPlanSchema.parse(rawPlan);

  const scenes = plan.scenes.map(scene => ({ ...scene, visual: { ...scene.visual } }));
  const injectedSceneIds: string[] = [];

  for (const patch of options.patches ?? []) {
    const idx = resolveTargetSceneIndex(plan, patch.scene);
    const customHtml = absolutizeCustomScene(patch.customHtml, patchBaseDir);
    scenes[idx] = {
      ...scenes[idx],
      visual: {
        ...scenes[idx].visual,
        type: 'custom-html',
        assetId: undefined,
        sourceInMs: undefined,
        sourceOutMs: undefined,
        customHtml
      }
    };
    injectedSceneIds.push(scenes[idx].id);
  }

  let matchedMediaScenes = 0;
  let assetMapPath: string | undefined;
  const existingMapPath = path.join(planDir, 'asset-map.json');
  const assetMap: Record<string, string> = existsSync(existingMapPath)
    ? JSON.parse(await readFile(existingMapPath, 'utf8'))
    : {};

  if (options.mediaDir) {
    const env = resolveCliEnvironment(options.env);
    const probe = options.probe ?? (env.ffprobePath ? new FallbackMediaProbe(new FfprobeMediaProbe(env.ffprobePath)) : new FallbackMediaProbe(undefined));
    const candidates = await scanLocalMedia(options.mediaDir, probe);
    if (candidates.length > 0) {
      const usage = new Map<string, number>();
      let previousAssetId: string | undefined;
      for (let i = 0; i < scenes.length; i++) {
        const scene = scenes[i];
        if (scene.visual.type === 'custom-html' || scene.visual.type === 'source') continue;
        const durationMs = scene.endMs - scene.startMs;
        const ranked = [...candidates].sort((a, b) =>
          scoreCandidate(b, scene.visual.intent.keywords, scene.visual.intent.orientation, durationMs, usage.get(b.id) ?? 0, previousAssetId)
          - scoreCandidate(a, scene.visual.intent.keywords, scene.visual.intent.orientation, durationMs, usage.get(a.id) ?? 0, previousAssetId)
        );
        const chosen = ranked[0];
        if (!chosen) continue;
        assetMap[chosen.id] = chosen.filePath;
        usage.set(chosen.id, (usage.get(chosen.id) ?? 0) + 1);
        previousAssetId = chosen.id;
        scenes[i] = {
          ...scene,
          visual: {
            ...scene.visual,
            type: chosen.type,
            assetId: chosen.id,
            sourceInMs: chosen.type === 'video' ? 0 : undefined,
            sourceOutMs: chosen.type === 'video' && chosen.durationMs
              ? Math.min(chosen.durationMs, durationMs)
              : undefined,
            motion: chosen.type === 'image' ? 'slow-zoom-in' : 'none'
          }
        };
        matchedMediaScenes++;
      }
      assetMapPath = existingMapPath;
      await writeFile(assetMapPath, `${JSON.stringify(assetMap, null, 2)}\n`, 'utf8');
    }
  }

  const updated = EditPlanSchema.parse({
    ...plan,
    revision: plan.revision + 1,
    updatedAt: new Date().toISOString(),
    scenes
  });
  await writeFile(planPath, `${JSON.stringify(updated, null, 2)}\n`, 'utf8');

  let previewWorkspace: string | undefined;
  if (options.compilePreview !== false && ['resolved', 'rendering', 'complete'].includes(updated.status)) {
    const env = resolveCliEnvironment(options.env);
    const fonts = new VideoFontStore(path.join(env.userDataDir, 'fonts'));
    await fonts.ensureLoaded();
    const targetPreview = path.resolve(options.previewDir ?? path.join(planDir, 'preview'));
    const packLoaded = options.templatePackPath ? await loadDeclarativeTemplatePack(options.templatePackPath) : undefined;
    const resolveAsset = await createAssetResolverFromMap(planDir, updated);
    await compileFixedTemplate(updated, targetPreview, resolveAsset, id => fonts.resolveSync(id), {
      baseDir: planDir,
      templatePack: packLoaded?.pack
    });
    previewWorkspace = targetPreview;
  }

  return {
    planPath,
    ...(assetMapPath ? { assetMapPath } : {}),
    ...(previewWorkspace ? { previewWorkspace } : {}),
    injectedSceneIds,
    matchedMediaScenes,
    plan: updated
  };
}

export async function loadHybridPatchFile(filePath: string): Promise<{ patch: HybridScenePatchFile; baseDir: string }> {
  const resolved = path.resolve(filePath);
  const raw = JSON.parse(await readFile(resolved, 'utf8'));
  return { patch: HybridScenePatchFileSchema.parse(raw), baseDir: path.dirname(resolved) };
}
