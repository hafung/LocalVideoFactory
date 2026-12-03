import { EditPlanSchema, type EditPlan, type Scene } from '../../shared/edit-plan.js';
import { SearchAssetsRequestSchema, type AssetGroupMode, type MediaSourcePolicy } from '../../shared/library.js';
import { resolvePackagingTemplate } from '../../shared/templates.js';
import { fillOnlineMedia, type AutomaticMediaProvider } from './automatic-media.js';
import type { LibraryDatabase } from './database.js';
import { searchAssets } from './search.js';
import { isOriginalSourceAsset, sceneSearchContext, sceneSearchIntent, semanticSceneQuery } from './scene-candidates.js';
import type { SemanticReranker } from './semantic.js';

export function selectBroll(plan: EditPlan, database: LibraryDatabase, now = new Date(), options: {
  avoidAssetIds?: string[]; videoOnly?: boolean; groupId?: string; allowUnmatched?: boolean;
} = {}): EditPlan {
  if (plan.status !== 'resolved') throw new Error('只有 resolved EditPlan 可以选择素材');
  const used = new Map<string, Array<{ start: number; end: number }>>();
  const remember = (id: string, start: number, end: number) => used.set(id, [...(used.get(id) ?? []), { start, end }]);
  for (const scene of plan.scenes) if (scene.visual.type !== 'kinetic-text' && scene.visual.assetId) {
    remember(scene.visual.assetId, scene.visual.sourceInMs ?? 0, scene.visual.sourceOutMs ?? (scene.visual.sourceInMs ?? 0) + scene.endMs - scene.startMs);
  }
  const freeStart = (id: string, duration: number, assetDuration?: number): number | undefined => {
    if (!assetDuration || assetDuration < duration) return undefined;
    let start = 0;
    for (const range of [...(used.get(id) ?? [])].sort((left, right) => left.start - right.start)) {
      if (start + duration <= range.start) return start;
      if (start < range.end) start = range.end;
    }
    return start + duration <= assetDuration ? start : undefined;
  };
  let changed = false;
  const scenes = [...plan.scenes];
  for (let index = 0; index < scenes.length; index++) {
    const scene = scenes[index];
    if (scene.visual.type !== 'kinetic-text') {
      continue;
    }
    const preferred = scene.visual.intent.preferredTypes.filter(type => type === 'video' || (!options.videoOnly && type === 'image'));
    if (!preferred.length) continue;
    let last = index;
    const groupWords = new Set(scene.visual.intent.keywords.filter(word => word.length > 1 && !['你好', '您好', '大家好'].includes(word)));
    while (last + 1 < scenes.length && last - index < 2) {
      const next = scenes[last + 1];
      const nextWords = next.visual.intent.keywords.filter(word => word.length > 1 && !['你好', '您好', '大家好'].includes(word));
      if (next.visual.type !== 'kinetic-text' || next.endMs - scene.startMs > 5000 ||
        scenes[last].endMs !== next.startMs ||
        (groupWords.size > 0 && nextWords.length > 0 && !nextWords.some(word => groupWords.has(word)))) break;
      last++;
      nextWords.forEach(word => groupWords.add(word));
    }
    let result: ReturnType<typeof searchAssets>[number] | undefined;
    let chosenLast = index;
    for (let end = last; end >= index; end--) {
      const duration = scenes[end].endMs - scene.startMs;
      const types = preferred.filter(type => type !== 'image' || duration <= 2000);
      if (!types.length) continue;
      const candidates = searchAssets(database, SearchAssetsRequestSchema.parse({
        query: options.allowUnmatched ? '' : sceneSearchIntent(plan, scene).query,
        orientation: scene.visual.intent.orientation,
        types, avoidAssetIds: scene.visual.intent.avoidAssetIds,
        groupId: options.groupId,
        minDurationMs: duration, limit: 100
      }), options.allowUnmatched ? {} : sceneSearchContext(plan, scenes.slice(index, end + 1))).sort((left, right) => Number(left.asset.type === 'image') - Number(right.asset.type === 'image') ||
        (right.score - (options.avoidAssetIds?.includes(right.asset.id) ? 1.5 : 0) - (used.has(right.asset.id) ? 3 : 0)) -
        (left.score - (options.avoidAssetIds?.includes(left.asset.id) ? 1.5 : 0) - (used.has(left.asset.id) ? 3 : 0)))
        .filter(candidate => !isOriginalSourceAsset(plan, candidate.asset) && candidate.asset.license.status !== 'unknown' &&
        !scene.visual.intent.avoidAssetIds.includes(candidate.asset.id) &&
        (candidate.asset.type === 'image' ? !used.has(candidate.asset.id) :
          freeStart(candidate.asset.id, duration, candidate.asset.durationMs) !== undefined));
      result = candidates[0];
      if (result) { chosenLast = end; break; }
    }
    if (!result) continue;
    changed = true;
    const duration = scenes[chosenLast].endMs - scene.startMs;
    const sourceInMs = result.asset.type === 'video' ? freeStart(result.asset.id, duration, result.asset.durationMs)! : undefined;
    remember(result.asset.id, sourceInMs ?? 0, (sourceInMs ?? 0) + duration);
    for (let selected = index; selected <= chosenLast; selected++) {
      const item = scenes[selected];
      scenes[selected] = {
        ...item,
        visual: {
          ...item.visual, type: result.asset.type as 'video' | 'image', assetId: result.asset.id,
          sourceInMs: result.asset.type === 'video' ? sourceInMs! + item.startMs - scene.startMs : undefined,
          sourceOutMs: result.asset.type === 'video' ? sourceInMs! + item.endMs - scene.startMs : undefined,
          motion: result.asset.type === 'image' ? 'slow-zoom-in' as const : 'none' as const
        }
      };
    }
    index = chosenLast;
  }
  if (!changed) return plan;
  return EditPlanSchema.parse({ ...plan, revision: plan.revision + 1, updatedAt: now.toISOString(), scenes });
}

/** Last resort: short video clips or individual images may fill the remaining gaps. */
export function splitUnfilledScenes(plan: EditPlan): EditPlan {
  let changed = false;
  const scenes = plan.scenes.flatMap(scene => {
    const duration = scene.endMs - scene.startMs;
    if (scene.visual.type !== 'kinetic-text' || duration <= 2000) return [scene];
    changed = true;
    const count = Math.ceil(duration / 2000);
    return Array.from({ length: count }, (_, index) => {
      const startMs = scene.startMs + Math.round(duration * index / count);
      const endMs = scene.startMs + Math.round(duration * (index + 1) / count);
      return { ...scene, id: `${scene.id}-fill-${index + 1}`, originSceneId: scene.originSceneId ?? scene.id, startMs, endMs,
        visual: { ...scene.visual, intent: { ...scene.visual.intent, minDurationMs: endMs - startMs } } };
    });
  });
  return changed ? EditPlanSchema.parse({ ...plan, scenes, revision: plan.revision + 1, updatedAt: new Date().toISOString() }) : plan;
}

/** Use shorter local video takes before online fallback can fill a gap with still images. */
export function fillShortLocalVideos(plan: EditPlan, database: LibraryDatabase, options: {
  avoidAssetIds?: string[]; groupId?: string; allowUnmatched?: boolean;
} = {}): EditPlan {
  const used = new Map<string, Array<{ start: number; end: number }>>();
  const remember = (id: string, start: number, end: number) => used.set(id, [...(used.get(id) ?? []), { start, end }]);
  for (const scene of plan.scenes) if (scene.visual.assetId && scene.visual.type !== 'kinetic-text') {
    const start = scene.visual.sourceInMs ?? 0;
    remember(scene.visual.assetId, start, scene.visual.sourceOutMs ?? start + scene.endMs - scene.startMs);
  }
  const scenes: Scene[] = []; let changed = false;
  for (const scene of plan.scenes) {
    if (scene.visual.type !== 'kinetic-text') { scenes.push(scene); continue; }
    const candidates = searchAssets(database, SearchAssetsRequestSchema.parse({
      query: options.allowUnmatched ? '' : sceneSearchIntent(plan, scene).query,
      orientation: scene.visual.intent.orientation, types: ['video'], avoidAssetIds: scene.visual.intent.avoidAssetIds,
      groupId: options.groupId, minDurationMs: 500, limit: 100
    }), options.allowUnmatched ? {} : sceneSearchContext(plan, scene))
      .filter(({ asset }) => asset.durationMs && asset.license.status !== 'unknown' && !isOriginalSourceAsset(plan, asset));
    let cursor = scene.startMs; let piece = 0;
    while (cursor < scene.endMs) {
      const choices = candidates.flatMap(({ asset, score }) => {
        let start = 0; const free: Array<{ start: number; end: number }> = [];
        for (const range of [...(used.get(asset.id) ?? [])].sort((a, b) => a.start - b.start)) {
          if (range.start > start) free.push({ start, end: range.start }); start = Math.max(start, range.end);
        }
        if (start < asset.durationMs!) free.push({ start, end: asset.durationMs! });
        return free.map(range => ({ asset, start: range.start, length: Math.min(scene.endMs - cursor, range.end - range.start),
          score: score - (options.avoidAssetIds?.includes(asset.id) ? 1.5 : 0) - (used.has(asset.id) ? 3 : 0) }))
          .filter(choice => choice.length >= Math.min(1000, scene.endMs - cursor));
      }).sort((a, b) => b.score - a.score || b.length - a.length);
      const choice = choices[0]; if (!choice) break;
      scenes.push({ ...scene, id: `${scene.id}-local-${++piece}`, startMs: cursor, endMs: cursor + choice.length,
        originSceneId: scene.originSceneId ?? scene.id, visual: { ...scene.visual, type: 'video', assetId: choice.asset.id,
          sourceInMs: choice.start, sourceOutMs: choice.start + choice.length, motion: 'none', sourceMatch: undefined,
          intent: { ...scene.visual.intent, minDurationMs: choice.length } } });
      remember(choice.asset.id, choice.start, choice.start + choice.length); cursor += choice.length; changed = true;
    }
    if (cursor < scene.endMs) scenes.push({ ...scene, id: piece ? `${scene.id}-local-unfilled` : scene.id, startMs: cursor,
      visual: { ...scene.visual, intent: { ...scene.visual.intent, minDurationMs: scene.endMs - cursor } } });
  }
  return changed ? EditPlanSchema.parse({ ...plan, scenes, revision: plan.revision + 1, updatedAt: new Date().toISOString() }) : plan;
}

/** Use explicitly matched local images (held <= 2s each) before online stock can preempt them. */
export function fillMatchedLocalImages(plan: EditPlan, database: LibraryDatabase, options: {
  avoidAssetIds?: string[]; groupId?: string; now?: Date;
} = {}): EditPlan {
  if (plan.status !== 'resolved') throw new Error('只有 resolved EditPlan 可以选择素材');
  const used = new Set<string>();
  for (const scene of plan.scenes) if (scene.visual.type === 'image' && scene.visual.assetId) used.add(scene.visual.assetId);
  const scenes: Scene[] = [];
  let changed = false;
  for (const scene of plan.scenes) {
    if (scene.visual.type !== 'kinetic-text' || !scene.visual.intent.preferredTypes.includes('image')) {
      scenes.push(scene);
      continue;
    }
    const intent = sceneSearchIntent(plan, scene);
    const candidates = searchAssets(database, SearchAssetsRequestSchema.parse({
      query: intent.query, orientation: scene.visual.intent.orientation, types: ['image'],
      avoidAssetIds: scene.visual.intent.avoidAssetIds, groupId: options.groupId, minDurationMs: 0, limit: 100
    }), sceneSearchContext(plan, scene))
      .filter(({ asset, reasons }) => (Boolean(intent.query) || reasons.some(reason => reason.includes('人工标签匹配'))) &&
        asset.license.status !== 'unknown' && !scene.visual.intent.avoidAssetIds.includes(asset.id))
      .sort((left, right) => (right.score - (options.avoidAssetIds?.includes(right.asset.id) ? 1.5 : 0)) -
        (left.score - (options.avoidAssetIds?.includes(left.asset.id) ? 1.5 : 0)));
    const total = scene.endMs - scene.startMs;
    const slotCount = Math.ceil(total / 2000);
    const slotDuration = Math.round(total / slotCount);
    let cursor = scene.startMs;
    const pieces: Scene[] = [];
    while (cursor < scene.endMs) {
      const choice = candidates.find(({ asset }) => !used.has(asset.id));
      if (!choice) break;
      const remaining = scene.endMs - cursor;
      const length = remaining <= 2000 ? remaining : Math.min(2000, slotDuration);
      pieces.push({
        ...scene, startMs: cursor, endMs: cursor + length, originSceneId: scene.originSceneId ?? scene.id,
        visual: {
          ...scene.visual, type: 'image', assetId: choice.asset.id, sourceInMs: undefined, sourceOutMs: undefined,
          motion: 'slow-zoom-in', sourceMatch: undefined, intent: { ...scene.visual.intent, minDurationMs: length }
        }
      });
      used.add(choice.asset.id);
      cursor += length;
    }
    if (!pieces.length) { scenes.push(scene); continue; }
    changed = true;
    for (const [index, piece] of pieces.entries()) {
      scenes.push({ ...piece, id: pieces.length === 1 && cursor === scene.endMs ? scene.id : `${scene.id}-local-img-${index + 1}` });
    }
    if (cursor < scene.endMs) {
      scenes.push({
        ...scene, id: `${scene.id}-local-img-unfilled`, startMs: cursor,
        visual: { ...scene.visual, intent: { ...scene.visual.intent, minDurationMs: scene.endMs - cursor } }
      });
    }
  }
  return changed ? EditPlanSchema.parse({ ...plan, scenes, revision: plan.revision + 1, updatedAt: (options.now ?? new Date()).toISOString() }) : plan;
}

/** Semantic fallback for unfilled scenes when a local embedding model is configured. */
export async function selectSemanticBroll(
  plan: EditPlan,
  database: LibraryDatabase,
  semantic: SemanticReranker,
  options: { avoidAssetIds?: string[]; videoOnly?: boolean; groupId?: string; minScore?: number; signal?: AbortSignal; now?: Date } = {}
): Promise<EditPlan> {
  if (plan.status !== 'resolved') throw new Error('只有 resolved EditPlan 可以选择素材');
  if (!plan.scenes.some(scene => scene.visual.type === 'kinetic-text')) return plan;
  const used = new Map<string, Array<{ start: number; end: number }>>();
  const remember = (id: string, start: number, end: number) => used.set(id, [...(used.get(id) ?? []), { start, end }]);
  for (const scene of plan.scenes) if (scene.visual.assetId && scene.visual.type !== 'kinetic-text') {
    const start = scene.visual.sourceInMs ?? 0;
    remember(scene.visual.assetId, start, scene.visual.sourceOutMs ?? start + scene.endMs - scene.startMs);
  }
  const sourcePool = options.groupId ? database.listByGroup(options.groupId, 10000) : database.list(10000);
  const eligible = sourcePool.filter(asset =>
    asset.license.status !== 'unknown' &&
    !isOriginalSourceAsset(plan, asset) &&
    ((asset.type === 'video' && (asset.durationMs ?? 0) >= 500) || (!options.videoOnly && asset.type === 'image'))
  );
  if (!eligible.length) return plan;
  const minScore = options.minScore ?? 0.62;
  const scriptIsLatin = /[a-z]{3,}/iu.test(plan.input.script) && (plan.input.script.match(/[\u3400-\u9fff]/gu)?.length ?? 0) < 4;
  const crossLingualThreshold = options.minScore ?? 0.54;
  const scenes: Scene[] = [];
  let changed = false;
  for (let sceneIndex = 0; sceneIndex < plan.scenes.length; sceneIndex++) {
    const scene = plan.scenes[sceneIndex];
    options.signal?.throwIfAborted();
    if (scene.visual.type !== 'kinetic-text') { scenes.push(scene); continue; }
    const preferred = scene.visual.intent.preferredTypes.filter(type => type === 'video' || (!options.videoOnly && type === 'image'));
    if (!preferred.length) { scenes.push(scene); continue; }
    const query = semanticSceneQuery(plan, scene, sceneSearchIntent(plan, scene));
    let scores: Map<string, number>;
    try { scores = await semantic.rank(query, eligible); }
    catch {
      options.signal?.throwIfAborted();
      return changed ? EditPlanSchema.parse({ ...plan, scenes: [...scenes, ...plan.scenes.slice(sceneIndex)], revision: plan.revision + 1, updatedAt: (options.now ?? new Date()).toISOString() }) : plan;
    }
    options.signal?.throwIfAborted();
    const matched = eligible.filter(asset => {
      if (!preferred.includes(asset.type as 'video' | 'image') || scene.visual.intent.avoidAssetIds.includes(asset.id)) return false;
      const assetHasChinese = /[\u3400-\u9fff]/u.test([...asset.manualTags, ...(asset.visualTags ?? []), asset.name].join(''));
      const threshold = scriptIsLatin && assetHasChinese ? crossLingualThreshold : minScore;
      return (scores.get(asset.id) ?? -1) >= threshold;
    });
    if (!matched.length) { scenes.push(scene); continue; }
    let cursor = scene.startMs;
    const pieces: Scene[] = [];
    if (preferred.includes('video')) {
      const videos = matched.filter(asset => asset.type === 'video' && asset.durationMs);
      while (cursor < scene.endMs && videos.length) {
        const choices = videos.flatMap(asset => {
          let start = 0; const free: Array<{ start: number; end: number }> = [];
          for (const range of [...(used.get(asset.id) ?? [])].sort((a, b) => a.start - b.start)) {
            if (range.start > start) free.push({ start, end: range.start });
            start = Math.max(start, range.end);
          }
          if (start < asset.durationMs!) free.push({ start, end: asset.durationMs! });
          const baseScore = (scores.get(asset.id) ?? 0) + (asset.manualTags.length ? 0.04 : 0) -
            (options.avoidAssetIds?.includes(asset.id) ? 0.08 : 0) - (used.has(asset.id) ? 0.15 : 0);
          return free.map(range => ({ asset, start: range.start, length: Math.min(scene.endMs - cursor, range.end - range.start), score: baseScore }))
            .filter(choice => choice.length >= Math.min(1000, scene.endMs - cursor));
        }).sort((a, b) => b.score - a.score || b.length - a.length);
        const choice = choices[0];
        if (!choice) break;
        pieces.push({
          ...scene, startMs: cursor, endMs: cursor + choice.length, originSceneId: scene.originSceneId ?? scene.id,
          visual: {
            ...scene.visual, type: 'video', assetId: choice.asset.id, sourceInMs: choice.start,
            sourceOutMs: choice.start + choice.length, motion: 'none', sourceMatch: undefined,
            intent: { ...scene.visual.intent, minDurationMs: choice.length }
          }
        });
        remember(choice.asset.id, choice.start, choice.start + choice.length);
        cursor += choice.length;
      }
    }
    if (!options.videoOnly && preferred.includes('image') && cursor < scene.endMs) {
      const images = matched.filter(asset => asset.type === 'image')
        .sort((left, right) =>
          ((scores.get(right.id) ?? 0) + (right.manualTags.length ? 0.04 : 0) - (options.avoidAssetIds?.includes(right.id) ? 0.08 : 0)) -
          ((scores.get(left.id) ?? 0) + (left.manualTags.length ? 0.04 : 0) - (options.avoidAssetIds?.includes(left.id) ? 0.08 : 0)));
      const remainingTotal = scene.endMs - cursor;
      const slotCount = Math.ceil(remainingTotal / 2000);
      const slotDuration = Math.round(remainingTotal / slotCount);
      while (cursor < scene.endMs) {
        const asset = images.find(item => !used.has(item.id));
        if (!asset) break;
        const remaining = scene.endMs - cursor;
        const length = remaining <= 2000 ? remaining : Math.min(2000, slotDuration);
        pieces.push({
          ...scene, startMs: cursor, endMs: cursor + length, originSceneId: scene.originSceneId ?? scene.id,
          visual: {
            ...scene.visual, type: 'image', assetId: asset.id, sourceInMs: undefined, sourceOutMs: undefined,
            motion: 'slow-zoom-in', sourceMatch: undefined, intent: { ...scene.visual.intent, minDurationMs: length }
          }
        });
        remember(asset.id, 0, length);
        cursor += length;
      }
    }
    if (!pieces.length) { scenes.push(scene); continue; }
    changed = true;
    for (const [index, piece] of pieces.entries()) {
      scenes.push({ ...piece, id: pieces.length === 1 && cursor === scene.endMs ? scene.id : `${scene.id}-semantic-${index + 1}` });
    }
    if (cursor < scene.endMs) {
      scenes.push({
        ...scene, id: `${scene.id}-semantic-unfilled`, startMs: cursor,
        visual: { ...scene.visual, intent: { ...scene.visual.intent, minDurationMs: scene.endMs - cursor } }
      });
    }
  }
  return changed ? EditPlanSchema.parse({ ...plan, scenes, revision: plan.revision + 1, updatedAt: (options.now ?? new Date()).toISOString() }) : plan;
}

export interface CompositionMediaDeps {
  database: LibraryDatabase;
  semantic?: SemanticReranker;
  online?: AutomaticMediaProvider;
}

export interface CompositionMediaOptions {
  avoidAssetIds?: string[];
  mediaSourcePolicy?: MediaSourcePolicy;
  assetGroupId?: string;
  assetGroupMode?: AssetGroupMode;
  signal?: AbortSignal;
  progress?: (progress: number, message: string) => void;
  onUpdate?: (plan: EditPlan) => Promise<unknown> | void;
  now?: Date;
}

function appendWarning(plan: EditPlan, warning: string, now?: Date): EditPlan {
  const existing = plan.warnings ?? [];
  if (existing.includes(warning)) return plan;
  return EditPlanSchema.parse({
    ...plan,
    revision: plan.revision + 1,
    updatedAt: (now ?? new Date()).toISOString(),
    warnings: [...existing, warning].slice(0, 30)
  });
}

function hasUnfilled(plan: EditPlan): boolean {
  return plan.scenes.some(scene => scene.visual.type === 'kinetic-text');
}

/** Merge contiguous unfilled kinetic-text shards that came from the same sentence so storyboard cards stay 1-to-1 with narration sentences. */
export function mergeAdjacentKineticScenes(plan: EditPlan, now?: Date): EditPlan {
  if (plan.scenes.length <= 1) return plan;
  const merged: Scene[] = [];
  let changed = false;
  for (const scene of plan.scenes) {
    const prev = merged.at(-1);
    const sameOrigin = prev
      && prev.visual.type === 'kinetic-text'
      && scene.visual.type === 'kinetic-text'
      && prev.endMs === scene.startMs
      && prev.script === scene.script
      && (prev.originSceneId ?? prev.id) === (scene.originSceneId ?? scene.id);
    if (sameOrigin) {
      changed = true;
      const combinedDuration = scene.endMs - prev.startMs;
      merged[merged.length - 1] = {
        ...prev,
        id: prev.originSceneId ?? prev.id,
        endMs: scene.endMs,
        visual: {
          ...prev.visual,
          intent: { ...prev.visual.intent, minDurationMs: combinedDuration }
        }
      };
    } else {
      merged.push(scene);
    }
  }
  if (!changed) return plan;
  return EditPlanSchema.parse({
    ...plan,
    revision: plan.revision + 1,
    updatedAt: (now ?? new Date()).toISOString(),
    scenes: merged
  });
}

/**
 * Unified local + group pool + semantic + online media selection pipeline.
 * Honors user media source policy ('prefer-local' | 'local-only') and optional project asset group ('prefer' | 'only').
 */
export async function selectCompositionMedia(
  initialPlan: EditPlan,
  deps: CompositionMediaDeps,
  options: CompositionMediaOptions = {}
): Promise<EditPlan> {
  const { database, semantic, online } = deps;
  const avoidAssetIds = options.avoidAssetIds ?? [];
  const policy: MediaSourcePolicy = options.mediaSourcePolicy ?? initialPlan.input.mediaSourcePolicy ?? 'prefer-local';
  const requestedGroupId = options.assetGroupId ?? initialPlan.input.assetGroupId;
  const groupMode: AssetGroupMode = options.assetGroupMode ?? initialPlan.input.assetGroupMode ?? 'prefer';
  const signal = options.signal ?? new AbortController().signal;
  const progress = options.progress ?? (() => {});
  const now = options.now;

  // Knowledge Slides pure-script mode intentionally keeps structured motion-graphics slides
  // unless the user explicitly attached a source video or an asset group.
  const template = resolvePackagingTemplate(initialPlan.template.id, initialPlan.template.captionStyle);
  if (template.prefersKnowledgeSlides && !initialPlan.input.sourceVideoPath && !requestedGroupId) {
    progress(0.84, '知识科普模板将保留结构化动态图文分镜…');
    return initialPlan;
  }

  let resolved = initialPlan;
  const commit = async (next: EditPlan) => {
    if (next !== resolved) {
      resolved = next;
      await options.onUpdate?.(resolved);
    }
  };

  const group = requestedGroupId ? database.groupById(requestedGroupId) : undefined;
  if (requestedGroupId && !group) {
    await commit(appendWarning(resolved, '指定的素材组已不存在，已按全部本地素材继续选片。', now));
  }
  const activeGroupId = group?.id;
  const restrictLocalToGroup = Boolean(activeGroupId && groupMode === 'only');
  if (group && restrictLocalToGroup && group.visualCount === 0) {
    await commit(appendWarning(resolved, `素材组「${group.name}」暂无可用视频或图片。`, now));
  }

  const runMatchedLocal = async (current: EditPlan, groupId?: string): Promise<EditPlan> => {
    let next = fillShortLocalVideos(
      selectBroll(current, database, now, { avoidAssetIds, videoOnly: true, groupId }),
      database,
      { avoidAssetIds, groupId }
    );
    if (semantic && hasUnfilled(next)) {
      progress(0.785, groupId && group ? `正在按语义检索素材组「${group.name}」…` : '正在按语义检索本地视频素材…');
      next = await selectSemanticBroll(next, database, semantic, { avoidAssetIds, videoOnly: true, groupId, signal, now });
    }
    return fillMatchedLocalImages(next, database, { avoidAssetIds, groupId, now });
  };

  // 1. Selected asset group: matched clips first, then remaining unused real-shot clips in that group.
  if (activeGroupId && group && hasUnfilled(resolved)) {
    progress(0.78, `正在从素材组「${group.name}」选择画面…`);
    let groupSelected = await runMatchedLocal(resolved, activeGroupId);
    if (hasUnfilled(groupSelected)) {
      groupSelected = fillShortLocalVideos(
        selectBroll(groupSelected, database, now, { avoidAssetIds, videoOnly: true, groupId: activeGroupId, allowUnmatched: true }),
        database,
        { avoidAssetIds, groupId: activeGroupId, allowUnmatched: true }
      );
    }
    if (hasUnfilled(groupSelected)) {
      groupSelected = selectBroll(groupSelected, database, now, { avoidAssetIds, videoOnly: false, groupId: activeGroupId, allowUnmatched: true });
    }
    await commit(groupSelected);
  }

  // 2. Global local library pass (unless restricted strictly to the selected group).
  if (!restrictLocalToGroup && hasUnfilled(resolved)) {
    progress(0.78, activeGroupId ? '素材组已尽量使用，正在从其余本地素材库补充…' : '正在从本地素材库选择画面…');
    await commit(await runMatchedLocal(resolved));
  }

  const selectedUrls = () => resolved.scenes.flatMap(scene => {
    const asset = scene.visual.assetId ? database.byId(scene.visual.assetId) : undefined;
    return asset ? [asset.license, ...(asset.additionalLicenses ?? [])].flatMap(license => license.sourceUrl ? [license.sourceUrl] : []) : [];
  });

  // 3. Online video fallback (only when policy allows online supplementation).
  if (policy !== 'local-only' && online && hasUnfilled(resolved)) {
    progress(0.80, '正在为本地素材不足的分镜搜索在线画面…');
    const onlineSelected = await fillOnlineMedia(
      resolved,
      online,
      signal,
      (fraction, message) => progress(0.80 + 0.04 * fraction, message),
      selectedUrls(),
      { types: ['video'] }
    );
    await commit(onlineSelected);
  }

  // 4. Split remaining long gaps and fill with short local videos or still images.
  if (hasUnfilled(resolved)) {
    const beforeFilledCount = resolved.scenes.filter(scene => scene.visual.type !== 'kinetic-text').length;
    let filled = splitUnfilledScenes(resolved);
    if (activeGroupId) {
      filled = selectBroll(filled, database, now, { avoidAssetIds, groupId: activeGroupId, allowUnmatched: true });
    }
    if (!restrictLocalToGroup && hasUnfilled(filled)) {
      filled = selectBroll(filled, database, now, { avoidAssetIds });
      if (semantic && hasUnfilled(filled)) {
        filled = await selectSemanticBroll(filled, database, semantic, { avoidAssetIds, signal, now });
      }
    }
    const afterFilledCount = filled.scenes.filter(scene => scene.visual.type !== 'kinetic-text').length;
    if (afterFilledCount > beforeFilledCount) {
      await commit(filled);
    }
  }

  // 5. Online image fallback (only when policy allows online supplementation).
  if (policy !== 'local-only' && online && hasUnfilled(resolved)) {
    const images = await fillOnlineMedia(
      resolved,
      online,
      signal,
      (fraction, message) => progress(0.84 + 0.02 * fraction, message),
      selectedUrls(),
      { types: ['image'] }
    );
    await commit(images);
  }

  // Collapse any contiguous unfilled kinetic-text shards back into single sentence cards.
  if (hasUnfilled(resolved)) {
    await commit(mergeAdjacentKineticScenes(resolved, now));
  }

  // 6. Contextual warning when scenes remain kinetic-text.
  if (hasUnfilled(resolved)) {
    const warning = policy === 'local-only' && restrictLocalToGroup && group
      ? `当前仅使用素材组「${group.name}」（不联网），部分分镜素材不足，已使用动态文字补齐。`
      : policy === 'local-only'
        ? '当前为「仅使用本地素材」模式，部分分镜未匹配到本地画面，已使用动态文字补齐。'
        : '部分画面未找到可用素材，已使用动态文字补齐。';
    await commit(appendWarning(resolved, warning, now));
  }

  return resolved;
}
