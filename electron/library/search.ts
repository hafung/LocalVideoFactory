import type { MediaAsset, SearchAssetsRequest } from '../../shared/library.js';
import type { LibraryDatabase } from './database.js';
import { expandKeywords } from '../../shared/keywords.js';
import { tokenizeSearchText } from '../composition/segmenter.js';

export interface RankedAsset { asset: MediaAsset; score: number; reasons: string[] }

export interface SearchAssetsOptions {
  sceneText?: string;
  storyText?: string;
}

const ignoredDirectTags = new Set([
  '视频', '图片', '音频', '横屏', '竖屏', '方形', '高清',
  '你好', '您好', '大家好', '嗨', '欢迎', '谢谢', '感谢', '再见', '好的', '是的', '我们', '你们', '他们', '今天', '现在'
]);

// Generic Chinese modifiers & cinematography/framing terms that cause cross-domain false positives
// when split out of compound words or matched via VLM descriptions (e.g. "人工智能"/"人物特写"/"室内办公"
// matching an unrelated "人工皮草" clip whose vision description mentions "室内/人物/特写/展示").
const weakQueryTerms = new Set([
  '人工', '自动', '高级', '超级', '极简', '经典', '通用', '标准', '基础',
  '日常', '现代', '传统', '新款', '简单', '快速', '实用', '最新', '热门', '官方', '免费', '专业',
  '特写', '全景', '中景', '近景', '远景', '镜头', '画面', '视频', '图片', '素材',
  '室内', '室外', '背景', '展示', '人物', '场景', '光线', '灯光', '细节', '质感',
  '风格', '氛围', '高清', '竖屏', '横屏', '方形', '简洁', '清晰', '真实', '自然',
  'people', 'person', 'video', 'image', 'indoor', 'closeup', 'close', 'shot', 'scene', 'background'
]);

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
}

function matchesDirectTag(haystack: string, tag: string): boolean {
  if (!haystack) return false;
  if (/[\u3400-\u9fff]/u.test(tag)) return haystack.includes(tag);
  return new RegExp(`(?:^|[^a-z0-9])${escapeRegExp(tag)}(?:$|[^a-z0-9])`, 'u').test(haystack);
}

function meaningfulTags(rawTags: string[], filterWeak = false): string[] {
  return rawTags
    .map(tag => tag.trim().toLowerCase())
    .filter(tag => Array.from(tag).length >= 2 && !ignoredDirectTags.has(tag) && (!filterWeak || !weakQueryTerms.has(tag)));
}

function directTagMatch(
  asset: MediaAsset,
  queryNorm: string,
  sceneNorm: string,
  storyNorm: string,
  queryTerms: Set<string>,
  isAutoSceneSearch: boolean
): { bonus: number; reason?: string } {
  const manual = meaningfulTags(asset.manualTags, isAutoSceneSearch);
  if (manual.length) {
    if (sceneNorm && manual.some(tag => matchesDirectTag(sceneNorm, tag))) return { bonus: 8, reason: '分镜人工标签匹配' };
    if (queryNorm && manual.some(tag => queryTerms.has(tag) || (!isAutoSceneSearch && matchesDirectTag(queryNorm, tag)))) return { bonus: 6, reason: '人工标签匹配' };
    if (storyNorm && manual.some(tag => matchesDirectTag(storyNorm, tag))) return { bonus: 4, reason: '主题人工标签匹配' };
    if (manual.some(tag => queryTerms.has(tag))) return { bonus: 3, reason: '人工标签匹配' };
  }
  const visual = meaningfulTags(asset.visualTags ?? [], true);
  if (visual.length) {
    if (sceneNorm && visual.some(tag => matchesDirectTag(sceneNorm, tag))) return { bonus: 6, reason: 'AI 识图分镜匹配' };
    if (queryNorm && visual.some(tag => queryTerms.has(tag) || (!isAutoSceneSearch && matchesDirectTag(queryNorm, tag)))) return { bonus: 4.5, reason: 'AI 识图匹配' };
    if (storyNorm && visual.some(tag => matchesDirectTag(storyNorm, tag))) return { bonus: 2.5, reason: 'AI 识图主题匹配' };
    if (visual.some(tag => queryTerms.has(tag))) return { bonus: 2, reason: 'AI 识图匹配' };
  }
  return { bonus: 0 };
}

function orientationOf(asset: MediaAsset): SearchAssetsRequest['orientation'] | undefined {
  if (!asset.width || !asset.height) return undefined;
  const ratio = asset.width / asset.height;
  if (ratio > 1.15) return 'landscape';
  if (ratio < 0.87) return 'portrait';
  return 'square';
}

function scoreAsset(asset: MediaAsset, request: SearchAssetsRequest, fullTextScore: number, directBonus = 0, directReason?: string): RankedAsset {
  let score = fullTextScore + directBonus;
  const reasons: string[] = [];
  if (directReason) reasons.push(directReason);
  if (request.orientation && orientationOf(asset) === request.orientation) { score += 3; reasons.push('画幅匹配'); }
  else if (request.orientation && orientationOf(asset)) { score -= 1.5; reasons.push('需要裁切'); }
  if (asset.width && asset.height && Math.max(asset.width, asset.height) >= 1080) { score += 1; reasons.push('高清素材'); }
  if (asset.durationMs && asset.durationMs >= request.minDurationMs) { score += 1.5; reasons.push('时长充足'); }
  if (request.avoidAssetIds.includes(asset.id)) { score -= 100; reasons.push('重复惩罚'); }
  if (asset.license.status === 'unknown') { score -= 25; reasons.push('授权未知'); }
  else { score += 1; reasons.push('授权可追踪'); }
  return { asset, score, reasons };
}

export function searchAssets(database: LibraryDatabase, request: SearchAssetsRequest, options: SearchAssetsOptions = {}): RankedAsset[] {
  const rawChunks = new Set(
    request.query
      .toLowerCase()
      .split(/[\s_,，。、;；:：!！?？()（）【】[\]「」"'·\-./\\]+/u)
      .map(chunk => chunk.trim())
      .filter(Boolean)
  );
  const isAutoSceneSearch = Boolean(options.sceneText || options.storyText);
  const segmented = tokenizeSearchText(request.query);
  const terms = [...new Set([...expandKeywords(request.query), ...segmented, ...expandKeywords(segmented.join(' '))])];
  const cleanedTerms = terms
    .map(term => term.replace(/["'*():]/gu, ' ').trim())
    .filter(term => {
      if (!term) return false;
      const lower = term.toLowerCase();
      if (!weakQueryTerms.has(lower)) return true;
      // Only allow generic terms when explicitly searched standalone in manual library search.
      return !isAutoSceneSearch && rawChunks.has(lower);
    });
  const expression = cleanedTerms.map(term => `"${term}"`).join(' OR ');
  const queryNorm = request.query.trim().toLowerCase();
  const sceneNorm = options.sceneText?.trim().toLowerCase() ?? '';
  const storyNorm = options.storyText?.trim().toLowerCase() ?? '';
  const queryTermSet = new Set(cleanedTerms.map(term => term.toLowerCase()));
  const groupIds = request.groupId ? database.groupAssetIds(request.groupId) : undefined;
  if (groupIds && groupIds.size === 0) return [];
  const matchesGroup = (asset: MediaAsset) =>
    (groupIds ? groupIds.has(asset.id) : true) &&
    (request.ungrouped ? !(asset.groupIds?.length) : true);

  const listAll = (limit: number) => request.groupId
    ? database.listByGroup(request.groupId, limit)
    : request.ungrouped
      ? database.listUngrouped(limit)
      : database.list(limit);

  const fullText = expression
    ? database.fullText(expression, request.groupId || request.ungrouped ? Math.max(request.limit * 4, 1000) : request.limit * 4)
        .filter(({ asset }) => matchesGroup(asset))
    : listAll(request.limit * 4).map(asset => ({ asset, bm25: 0 }));

  const merged = new Map<string, { asset: MediaAsset; bm25: number }>(fullText.map(item => [item.asset.id, item]));
  if (expression && (queryNorm || sceneNorm || storyNorm)) {
    for (const asset of listAll(10000)) {
      if (merged.has(asset.id) || (!asset.manualTags.length && !asset.visualTags?.length)) continue;
      if (directTagMatch(asset, queryNorm, sceneNorm, storyNorm, queryTermSet, isAutoSceneSearch).bonus > 0) {
        merged.set(asset.id, { asset, bm25: 0 });
      }
    }
  }

  return [...merged.values()]
    .filter(({ asset }) => matchesGroup(asset))
    .filter(({ asset }) => request.types.includes(asset.type))
    .filter(({ asset }) => !asset.durationMs || asset.durationMs >= request.minDurationMs || asset.type === 'image')
    .map(({ asset, bm25 }) => {
      const direct = directTagMatch(asset, queryNorm, sceneNorm, storyNorm, queryTermSet, isAutoSceneSearch);
      return scoreAsset(asset, request, bm25 === 0 ? 0 : Math.min(8, Math.max(0, -bm25)), direct.bonus, direct.reason);
    })
    .sort((left, right) => right.score - left.score || left.asset.id.localeCompare(right.asset.id))
    .slice(0, request.limit);
}
