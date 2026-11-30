import { EditPlanSchema, type EditPlan, type Scene } from '../../shared/edit-plan.js';
import { SearchAssetsRequestSchema } from '../../shared/library.js';
import type { LibraryDatabase } from './database.js';
import { searchAssets } from './search.js';
import { isOriginalSourceAsset, sceneSearchContext, sceneSearchIntent, semanticSceneQuery } from './scene-candidates.js';
import type { SemanticReranker } from './semantic.js';

export function selectBroll(plan: EditPlan, database: LibraryDatabase, now = new Date(), options: { avoidAssetIds?: string[]; videoOnly?: boolean } = {}): EditPlan {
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
        query: sceneSearchIntent(plan, scene).query, orientation: scene.visual.intent.orientation,
        types, avoidAssetIds: scene.visual.intent.avoidAssetIds,
        minDurationMs: duration, limit: 100
      }), sceneSearchContext(plan, scenes.slice(index, end + 1))).sort((left, right) => Number(left.asset.type === 'image') - Number(right.asset.type === 'image') ||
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
export function fillShortLocalVideos(plan: EditPlan, database: LibraryDatabase, options: { avoidAssetIds?: string[] } = {}): EditPlan {
  const used = new Map<string, Array<{ start: number; end: number }>>();
  const remember = (id: string, start: number, end: number) => used.set(id, [...(used.get(id) ?? []), { start, end }]);
  for (const scene of plan.scenes) if (scene.visual.assetId && scene.visual.type !== 'kinetic-text') {
    const start = scene.visual.sourceInMs ?? 0;
    remember(scene.visual.assetId, start, scene.visual.sourceOutMs ?? start + scene.endMs - scene.startMs);
  }
  const scenes: Scene[] = []; let changed = false;
  for (const scene of plan.scenes) {
    if (scene.visual.type !== 'kinetic-text') { scenes.push(scene); continue; }
    const candidates = searchAssets(database, SearchAssetsRequestSchema.parse({ query: sceneSearchIntent(plan, scene).query,
      orientation: scene.visual.intent.orientation, types: ['video'], avoidAssetIds: scene.visual.intent.avoidAssetIds,
      minDurationMs: 500, limit: 100 }), sceneSearchContext(plan, scene))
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
export function fillMatchedLocalImages(plan: EditPlan, database: LibraryDatabase, options: { avoidAssetIds?: string[]; now?: Date } = {}): EditPlan {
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
      avoidAssetIds: scene.visual.intent.avoidAssetIds, minDurationMs: 0, limit: 100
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
  options: { avoidAssetIds?: string[]; videoOnly?: boolean; minScore?: number; signal?: AbortSignal; now?: Date } = {}
): Promise<EditPlan> {
  if (plan.status !== 'resolved') throw new Error('只有 resolved EditPlan 可以选择素材');
  if (!plan.scenes.some(scene => scene.visual.type === 'kinetic-text')) return plan;
  const used = new Map<string, Array<{ start: number; end: number }>>();
  const remember = (id: string, start: number, end: number) => used.set(id, [...(used.get(id) ?? []), { start, end }]);
  for (const scene of plan.scenes) if (scene.visual.assetId && scene.visual.type !== 'kinetic-text') {
    const start = scene.visual.sourceInMs ?? 0;
    remember(scene.visual.assetId, start, scene.visual.sourceOutMs ?? start + scene.endMs - scene.startMs);
  }
  const eligible = database.list(10000).filter(asset =>
    asset.license.status !== 'unknown' &&
    !isOriginalSourceAsset(plan, asset) &&
    ((asset.type === 'video' && (asset.durationMs ?? 0) >= 500) || (!options.videoOnly && asset.type === 'image'))
  );
  if (!eligible.length) return plan;
  const minScore = options.minScore ?? 0.48;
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
    const matched = eligible.filter(asset =>
      preferred.includes(asset.type as 'video' | 'image') &&
      !scene.visual.intent.avoidAssetIds.includes(asset.id) &&
      (scores.get(asset.id) ?? -1) >= minScore
    );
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
