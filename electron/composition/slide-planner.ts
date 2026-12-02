import { EditPlanSchema, type EditPlan, type Scene } from '../../shared/edit-plan.js';
import {
  deriveKnowledgeSlide,
  KnowledgeSlideLayoutSchema,
  KnowledgeSlideSchema,
  type KnowledgeSlide
} from '../../shared/templates.js';
import type { ContentModel } from './scene-planner.js';

export const SLIDE_PLANNER_SYSTEM_PROMPT = [
  '你是知识科普短视频的动态图文编排导演。根据每段旁白原文，为每个分镜提炼结构化信息卡片内容。',
  '严禁编造原文不存在的数字、事实或结论；所有文字必须简洁精炼、适合大字视觉呈现。',
  '从以下 6 种版式中为每个分镜选出最合适的一种，相邻分镜尽量变换版式避免单调：',
  '- title-card：开篇或章节主题（kicker, title, subtitle）',
  '- big-stat：旁白含明确数字/比例/耗时/指标时使用（kicker, stat, unit, title, subtitle）',
  '- bullet-list：含 2~4 条并列要点或卖点（kicker, title, items）',
  '- comparison：含正反对比、过去vs现在、误区vs真相（kicker, title, compare:{left:{label,detail},right:{label,detail}}）',
  '- process-steps：含步骤、顺序或因果流程（kicker, title, steps:[{label,detail}]）',
  '- quote-callout：核心观点、金句或概念定义（kicker, title, highlight, tags）',
  '严格只返回 JSON：{"slides":[{"id":"原分镜ID","layout":"...","kicker":"...","title":"..."}]}。'
].join('\n');

function cleanString(value: unknown, maxChars: number): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.replace(/\s+/gu, ' ').trim();
  if (!trimmed) return undefined;
  const chars = Array.from(trimmed);
  return chars.length <= maxChars ? trimmed : `${chars.slice(0, Math.max(1, maxChars - 1)).join('')}…`;
}

function cleanStringArray(value: unknown, maxItems: number, maxChars: number): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const items = value
    .map(item => cleanString(item, maxChars))
    .filter((item): item is string => Boolean(item))
    .slice(0, maxItems);
  return items.length ? items : undefined;
}

function sanitizeSlideRow(row: Record<string, unknown>, fallback: KnowledgeSlide): KnowledgeSlide {
  const layoutParsed = KnowledgeSlideLayoutSchema.safeParse(row.layout);
  let layout = layoutParsed.success ? layoutParsed.data : fallback.layout;
  const title = cleanString(row.title, 76) ?? fallback.title;
  const kicker = cleanString(row.kicker, 26) ?? fallback.kicker;
  const subtitle = cleanString(row.subtitle, 116);
  const highlight = cleanString(row.highlight, 30);
  const stat = cleanString(row.stat, 22);
  const unit = cleanString(row.unit, 22);
  const items = cleanStringArray(row.items, 4, 56);
  const tags = cleanStringArray(row.tags, 4, 16);

  let compare: KnowledgeSlide['compare'];
  if (row.compare && typeof row.compare === 'object') {
    const cmp = row.compare as { left?: Record<string, unknown>; right?: Record<string, unknown> };
    const leftLabel = cleanString(cmp.left?.label, 22);
    const leftDetail = cleanString(cmp.left?.detail, 76);
    const rightLabel = cleanString(cmp.right?.label, 22);
    const rightDetail = cleanString(cmp.right?.detail, 76);
    if (leftLabel && leftDetail && rightLabel && rightDetail) {
      compare = {
        left: { label: leftLabel, detail: leftDetail },
        right: { label: rightLabel, detail: rightDetail }
      };
    }
  }

  let steps: KnowledgeSlide['steps'];
  if (Array.isArray(row.steps)) {
    const parsedSteps = row.steps
      .map(item => {
        if (!item || typeof item !== 'object') return undefined;
        const step = item as Record<string, unknown>;
        const label = cleanString(step.label, 26);
        if (!label) return undefined;
        const detail = cleanString(step.detail, 60);
        return detail ? { label, detail } : { label };
      })
      .filter((step): step is NonNullable<typeof step> => Boolean(step))
      .slice(0, 4);
    if (parsedSteps.length >= 2) steps = parsedSteps;
  }

  // Enforce layout-specific structural integrity; degrade gracefully instead of breaking rendering.
  if (layout === 'big-stat' && !stat) layout = fallback.layout === 'big-stat' ? 'big-stat' : 'quote-callout';
  if (layout === 'bullet-list' && (!items || items.length < 2)) layout = 'quote-callout';
  if (layout === 'comparison' && !compare) layout = 'quote-callout';
  if (layout === 'process-steps' && (!steps || steps.length < 2)) layout = 'quote-callout';

  const candidate: KnowledgeSlide = {
    layout,
    ...(kicker ? { kicker } : {}),
    title,
    ...(subtitle ? { subtitle } : {}),
    ...(highlight ? { highlight } : {}),
    ...(layout === 'big-stat' ? { stat: stat ?? fallback.stat, ...(unit ? { unit } : {}) } : {}),
    ...(layout === 'bullet-list' && items ? { items } : {}),
    ...(layout === 'comparison' && compare ? { compare } : {}),
    ...(layout === 'process-steps' && steps ? { steps } : {}),
    ...(tags ? { tags } : {}),
    source: 'llm'
  };
  const checked = KnowledgeSlideSchema.safeParse(candidate);
  return checked.success ? checked.data : fallback;
}

export function parseKnowledgeSlides(
  payload: unknown,
  scenes: Scene[],
  storyKeywords: string[] = []
): Map<string, KnowledgeSlide> {
  const rows = payload && typeof payload === 'object' && Array.isArray((payload as { slides?: unknown }).slides)
    ? (payload as { slides: unknown[] }).slides
    : [];
  const byId = new Map(scenes.map((scene, index) => [scene.id, { scene, index }]));
  const result = new Map<string, KnowledgeSlide>();
  for (const item of rows) {
    if (!item || typeof item !== 'object') continue;
    const row = item as Record<string, unknown>;
    if (typeof row.id !== 'string' || result.has(row.id)) continue;
    const match = byId.get(row.id);
    if (!match) continue;
    const fallback = deriveKnowledgeSlide(match.scene.script, {
      index: match.index,
      totalScenes: scenes.length,
      keywords: match.scene.visual.intent.keywords,
      storyKeywords
    });
    result.set(row.id, sanitizeSlideRow(row, fallback));
  }
  return result;
}

export function applyKnowledgeSlides(
  plan: EditPlan,
  plannedSlides: Map<string, KnowledgeSlide> = new Map()
): EditPlan {
  const totalScenes = plan.scenes.length;
  const scenes = plan.scenes.map((scene, index) => {
    const existing = plannedSlides.get(scene.id)
      ?? (scene.originSceneId ? plannedSlides.get(scene.originSceneId) : undefined)
      ?? scene.visual.slide;
    const slide = existing ?? deriveKnowledgeSlide(scene.script, {
      index,
      totalScenes,
      keywords: scene.visual.intent.keywords,
      storyKeywords: plan.input.storyKeywords
    });
    return {
      ...scene,
      visual: {
        ...scene.visual,
        slide
      }
    };
  });
  return EditPlanSchema.parse({
    ...plan,
    scenes
  });
}

export async function planKnowledgeSlides(
  plan: EditPlan,
  model?: ContentModel,
  signal?: AbortSignal
): Promise<Map<string, KnowledgeSlide>> {
  const result = new Map<string, KnowledgeSlide>();
  if (!model) return result;
  const batches: Scene[][] = [];
  for (const scene of plan.scenes) {
    let batch = batches.at(-1);
    if (!batch || batch.length >= 6 || batch.reduce((sum, item) => sum + item.script.length, 0) + scene.script.length > 1800) {
      batch = [];
      batches.push(batch);
    }
    batch.push(scene);
  }
  for (const batch of batches) {
    signal?.throwIfAborted();
    const payload = await model.json(
      SLIDE_PLANNER_SYSTEM_PROMPT,
      {
        storyContext: plan.input.script.slice(0, 800),
        totalScenes: plan.scenes.length,
        scenes: batch.map(scene => ({
          id: scene.id,
          narration: scene.script.slice(0, 600),
          keywords: scene.visual.intent.keywords.slice(0, 6)
        }))
      },
      signal,
      undefined,
      Math.min(2048, 320 + batch.length * 220)
    );
    for (const [id, slide] of parseKnowledgeSlides(payload, batch, plan.input.storyKeywords)) {
      result.set(id, slide);
    }
  }
  return result;
}
