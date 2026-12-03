import { z } from 'zod';
import { AssetGroupModeSchema, MediaSourcePolicySchema } from './library.js';
import { VideoFontIdSchema } from './fonts.js';

export const PACKAGING_TEMPLATE_IDS = [
  'editorial-clean',
  'knowledge-slides',
  'commerce-hook',
  'info-showcase',
  'cinema-minimal',
  'paper-whiteboard'
] as const;

export const PackagingTemplateIdSchema = z.enum(PACKAGING_TEMPLATE_IDS);
export type PackagingTemplateId = z.infer<typeof PackagingTemplateIdSchema>;

export const CaptionStyleSchema = z.enum(['commerce-bold', 'opinion-clean', 'brand-minimal', 'info-card']);
export type CaptionStyle = z.infer<typeof CaptionStyleSchema>;

export const CaptionPositionSchema = z.enum(['bottom', 'lower-middle', 'center', 'top']);
export type CaptionPosition = z.infer<typeof CaptionPositionSchema>;

export const CaptionSizeSchema = z.enum(['compact', 'standard', 'large']);
export type CaptionSize = z.infer<typeof CaptionSizeSchema>;

export const AspectRatioSchema = z.enum(['9:16', '16:9', '1:1']);
export type AspectRatio = z.infer<typeof AspectRatioSchema>;

export interface PackagingTemplateDefinition {
  id: PackagingTemplateId;
  name: string;
  englishName: string;
  summary: string;
  accent: string;
  surface: string;
  defaultCaptionStyle: CaptionStyle;
  prefersKnowledgeSlides: boolean;
  chrome: {
    hookBanner: boolean;
    cornerBadge: boolean;
    progressBar: boolean;
    progressPosition: 'top' | 'bottom';
  };
}

export const PACKAGING_TEMPLATES: readonly PackagingTemplateDefinition[] = [
  {
    id: 'editorial-clean',
    name: '观点口播',
    englishName: 'Editorial Clean',
    summary: '克制黑底荧光绿点缀，细线进度条与高可读字幕，适合观点与干货讲解。',
    accent: '#d9ff69',
    surface: '#111318',
    defaultCaptionStyle: 'opinion-clean',
    prefersKnowledgeSlides: false,
    chrome: { hookBanner: false, cornerBadge: true, progressBar: true, progressPosition: 'top' }
  },
  {
    id: 'knowledge-slides',
    name: '知识科普',
    englishName: 'Knowledge Slides',
    summary: '精致动态文字排版与结构化信息图（指标、要点、对比、SVG 流程），零素材也能出大片。',
    accent: '#6ce5ff',
    surface: '#0b1018',
    defaultCaptionStyle: 'info-card',
    prefersKnowledgeSlides: true,
    chrome: { hookBanner: false, cornerBadge: true, progressBar: true, progressPosition: 'top' }
  },
  {
    id: 'commerce-hook',
    name: '电商卖点',
    englishName: 'Commerce Hook',
    summary: '开篇强 Hook 标题条、右上卖点角标与醒目暖金高亮，适合好物种草与带货。',
    accent: '#ffd15c',
    surface: '#17120c',
    defaultCaptionStyle: 'commerce-bold',
    prefersKnowledgeSlides: false,
    chrome: { hookBanner: true, cornerBadge: true, progressBar: true, progressPosition: 'top' }
  },
  {
    id: 'info-showcase',
    name: '产品演示',
    englishName: 'Info Showcase',
    summary: '规整圆角画框、柔和翡翠绿指标角标与信息卡排版，适合软件演示与功能拆解。',
    accent: '#78f5b2',
    surface: '#0d1514',
    defaultCaptionStyle: 'info-card',
    prefersKnowledgeSlides: false,
    chrome: { hookBanner: true, cornerBadge: true, progressBar: true, progressPosition: 'bottom' }
  },
  {
    id: 'cinema-minimal',
    name: '电影叙事',
    englishName: 'Cinema Minimal',
    summary: '极简留白与柔和暗角，低干扰居中字幕与舒缓节奏，适合故事与品牌片。',
    accent: '#f0e2c8',
    surface: '#0a0a0c',
    defaultCaptionStyle: 'brand-minimal',
    prefersKnowledgeSlides: false,
    chrome: { hookBanner: false, cornerBadge: false, progressBar: false, progressPosition: 'bottom' }
  },
  {
    id: 'paper-whiteboard',
    name: '手绘白板',
    englishName: 'Paper Whiteboard',
    summary: '温暖米白纸感底色 + SVG 手绘描边边框与墨绿排版，适合轻科普、读书笔记与拆解讲解。',
    accent: '#2f7a57',
    surface: '#f6f1e4',
    defaultCaptionStyle: 'opinion-clean',
    prefersKnowledgeSlides: false,
    chrome: { hookBanner: false, cornerBadge: true, progressBar: true, progressPosition: 'top' }
  }
] as const;

const TEMPLATE_MAP = new Map<string, PackagingTemplateDefinition>(
  PACKAGING_TEMPLATES.map(item => [item.id, item])
);

export function isPackagingTemplateId(id: string): id is PackagingTemplateId {
  return TEMPLATE_MAP.has(id);
}

export function resolvePackagingTemplate(
  id: string | undefined,
  fallbackCaptionStyle?: CaptionStyle
): PackagingTemplateDefinition {
  if (id && TEMPLATE_MAP.has(id)) return TEMPLATE_MAP.get(id)!;
  if (fallbackCaptionStyle === 'commerce-bold') return TEMPLATE_MAP.get('commerce-hook')!;
  if (fallbackCaptionStyle === 'brand-minimal') return TEMPLATE_MAP.get('cinema-minimal')!;
  if (fallbackCaptionStyle === 'info-card') return TEMPLATE_MAP.get('info-showcase')!;
  return TEMPLATE_MAP.get('editorial-clean')!;
}

export const KNOWLEDGE_SLIDE_LAYOUTS = [
  'title-card',
  'big-stat',
  'bullet-list',
  'comparison',
  'process-steps',
  'quote-callout'
] as const;

export const KnowledgeSlideLayoutSchema = z.enum(KNOWLEDGE_SLIDE_LAYOUTS);
export type KnowledgeSlideLayout = z.infer<typeof KnowledgeSlideLayoutSchema>;

export const SlideCompareSideSchema = z.object({
  label: z.string().trim().min(1).max(24),
  detail: z.string().trim().min(1).max(80)
}).strict();

export const SlideStepSchema = z.object({
  label: z.string().trim().min(1).max(28),
  detail: z.string().trim().max(64).optional()
}).strict();

export const KnowledgeSlideSchema = z.object({
  layout: KnowledgeSlideLayoutSchema,
  kicker: z.string().trim().max(28).optional(),
  title: z.string().trim().min(1).max(80),
  subtitle: z.string().trim().max(120).optional(),
  highlight: z.string().trim().max(32).optional(),
  stat: z.string().trim().max(24).optional(),
  unit: z.string().trim().max(24).optional(),
  items: z.array(z.string().trim().min(1).max(60)).max(4).optional(),
  compare: z.object({
    left: SlideCompareSideSchema,
    right: SlideCompareSideSchema
  }).strict().optional(),
  steps: z.array(SlideStepSchema).max(4).optional(),
  tags: z.array(z.string().trim().min(1).max(18)).max(4).optional(),
  source: z.enum(['rule', 'llm']).optional()
}).strict();

export type KnowledgeSlide = z.infer<typeof KnowledgeSlideSchema>;

export const CreationPresetSchema = z.object({
  id: z.string().min(1).max(80),
  name: z.string().trim().min(1).max(40),
  templateId: PackagingTemplateIdSchema,
  aspectRatio: AspectRatioSchema,
  voiceId: z.string().min(1).max(160),
  playbackRate: z.number().min(0.25).max(4).default(1),
  captionStyle: CaptionStyleSchema,
  captionHighlight: z.enum(['none', 'word', 'phrase']),
  captionPosition: CaptionPositionSchema.default('bottom'),
  captionSize: CaptionSizeSchema.default('standard'),
  fontId: VideoFontIdSchema.optional(),
  bgmAssetId: z.string().min(1).max(160).optional(),
  bgmVolume: z.number().min(0).max(2).default(0.15),
  bgmDucking: z.boolean().default(true),
  mediaSourcePolicy: MediaSourcePolicySchema.default('prefer-local'),
  assetGroupId: z.string().min(1).max(160).optional(),
  assetGroupMode: AssetGroupModeSchema.optional(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime()
}).strict();

export type CreationPreset = z.infer<typeof CreationPresetSchema>;

export const SaveCreationPresetInputSchema = CreationPresetSchema.omit({
  id: true,
  createdAt: true,
  updatedAt: true
}).extend({
  id: z.string().min(1).max(80).optional()
}).strict();

export type SaveCreationPresetInput = z.infer<typeof SaveCreationPresetInputSchema>;

function trimPunctuation(value: string): string {
  return value.replace(/^[\s，,。\.、；;：:！？!?—\-·•]+|[\s，,。\.、；;：:！？!?—\-·•]+$/gu, '').trim();
}

function truncateChars(value: string, maxChars: number): string {
  const chars = Array.from(value.trim());
  if (chars.length <= maxChars) return chars.join('');
  return `${chars.slice(0, Math.max(1, maxChars - 1)).join('')}…`;
}

function splitClauses(script: string): string[] {
  return script
    .split(/[，,。\.；;！？!?\n]+/u)
    .map(trimPunctuation)
    .filter(Boolean);
}

function splitExplicitListItems(script: string): string[] {
  const byBreak = script
    .split(/[；;、\n]|(?:第[一二三四五1-5][步点条个]?[:：]?)|(?:[1-4][\.、\)）])/u)
    .map(trimPunctuation)
    .filter(item => Array.from(item).length >= 2);
  return byBreak.length >= 2 ? byBreak.slice(0, 4) : [];
}

function splitSubItems(script: string): string[] {
  const explicit = splitExplicitListItems(script);
  if (explicit.length >= 2) return explicit;
  const clauses = splitClauses(script).filter(item => Array.from(item).length >= 2);
  return clauses.slice(0, 4);
}

function extractComparison(script: string): { left: { label: string; detail: string }; right: { label: string; detail: string } } | null {
  const patterns: Array<{ regex: RegExp; leftLabel: string; rightLabel: string }> = [
    { regex: /不是([^，,。；;！？!?]+)[，,、]?\s*而是([^。！？!?]+)/u, leftLabel: '常见误区', rightLabel: '真正关键' },
    { regex: /与其([^，,。；;！？!?]+)[，,、]?\s*不如([^。！？!?]+)/u, leftLabel: '传统做法', rightLabel: '更优方案' },
    { regex: /(?:以前|过去|传统)([^，,。；;！？!?]+)[，,、；;]?\s*(?:现在|如今|而现在|现在只要|如今只需)([^。！？!?]+)/u, leftLabel: '过去', rightLabel: '现在' },
    { regex: /([^，,。；;！？!?]{2,26})\s*(?:vs|VS|对比|而不是)\s*([^。！？!?]{2,26})/u, leftLabel: '对比项 A', rightLabel: '对比项 B' }
  ];
  for (const { regex, leftLabel, rightLabel } of patterns) {
    const match = script.match(regex);
    if (match?.[1] && match?.[2]) {
      const leftDetail = truncateChars(trimPunctuation(match[1]), 42);
      const rightDetail = truncateChars(trimPunctuation(match[2]), 42);
      if (leftDetail && rightDetail) {
        return {
          left: { label: leftLabel, detail: leftDetail },
          right: { label: rightLabel, detail: rightDetail }
        };
      }
    }
  }
  return null;
}

function extractSteps(script: string): Array<{ label: string; detail?: string }> | null {
  const sequential = script.match(/(?:先|首先)([^，,。；;]+)[，,；;]?\s*(?:再|然后|接着)([^，,。；;]+)(?:[，,；;]?\s*(?:最后|最终|就能|即可)([^。！？!?]+))?/u);
  if (sequential?.[1] && sequential?.[2]) {
    const raw = [sequential[1], sequential[2], sequential[3]].filter((part): part is string => Boolean(part && trimPunctuation(part)));
    return raw.map((part, index) => ({
      label: `步骤 ${index + 1}`,
      detail: truncateChars(trimPunctuation(part), 32)
    }));
  }
  const arrowParts = script.split(/(?:->|→|⇒)/u).map(trimPunctuation).filter(Boolean);
  if (arrowParts.length >= 2) {
    return arrowParts.slice(0, 4).map(part => ({
      label: truncateChars(part, 16),
      detail: Array.from(part).length > 16 ? truncateChars(part, 36) : undefined
    }));
  }
  if (/(?:三步|四步|两步|步骤|流程|顺序)/u.test(script)) {
    const items = splitSubItems(script);
    if (items.length >= 2) {
      return items.slice(0, 4).map((part, index) => ({
        label: `0${index + 1}`,
        detail: truncateChars(part, 32)
      }));
    }
  }
  return null;
}

function extractBigStat(script: string): { stat: string; unit?: string } | null {
  const match = script.match(/(?<![A-Za-z0-9])(\d+(?:\.\d+)?)\s*(%|倍|万|亿|秒|分钟|小时|天|年|MB|GB|KB|元|块|折|次|项|条|个|帧|FPS|K)(?![A-Za-z])/iu);
  if (!match?.[1]) return null;
  const stat = match[1];
  const unit = match[2]?.trim();
  if (!unit) return null;
  return { stat: unit === '%' ? `${stat}%` : stat, unit: unit === '%' ? undefined : unit };
}

export interface DeriveKnowledgeSlideOptions {
  index: number;
  totalScenes: number;
  keywords?: string[];
  storyKeywords?: string[];
}

/**
 * Deterministic, CPU-zero-cost structured slide derivation from scene narration.
 * Guarantees varied, balanced, non-overflowing layouts even when offline or without an LLM.
 */
export function deriveKnowledgeSlide(script: string, options: DeriveKnowledgeSlideOptions): KnowledgeSlide {
  const clean = trimPunctuation(script) || script.trim();
  const clauses = splitClauses(clean);
  const keywords = (options.keywords ?? []).map(trimPunctuation).filter(Boolean);
  const storyKeywords = (options.storyKeywords ?? []).map(trimPunctuation).filter(Boolean);
  const primaryKicker = truncateChars(keywords[0] || storyKeywords[0] || `要点 ${String(options.index + 1).padStart(2, '0')}`, 18);
  const stepTag = `${String(options.index + 1).padStart(2, '0')} / ${String(Math.max(1, options.totalScenes)).padStart(2, '0')}`;

  if (options.index === 0) {
    const title = truncateChars(clauses[0] || clean, 28);
    const subtitle = clauses.length > 1 ? truncateChars(clauses.slice(1).join(' · '), 64) : undefined;
    return {
      layout: 'title-card',
      kicker: primaryKicker,
      title,
      subtitle,
      highlight: keywords[0] ? truncateChars(keywords[0], 18) : undefined,
      tags: keywords.slice(0, 3).map(item => truncateChars(item, 14)),
      source: 'rule'
    };
  }

  const comparison = extractComparison(clean);
  if (comparison) {
    return {
      layout: 'comparison',
      kicker: `结构对比 · ${stepTag}`,
      title: truncateChars(clauses[0] || primaryKicker, 26),
      compare: comparison,
      source: 'rule'
    };
  }

  const steps = extractSteps(clean);
  if (steps && steps.length >= 2) {
    return {
      layout: 'process-steps',
      kicker: `拆解步骤 · ${stepTag}`,
      title: truncateChars(clauses[0] || primaryKicker, 26),
      steps,
      source: 'rule'
    };
  }

  const stat = extractBigStat(clean);
  if (stat) {
    return {
      layout: 'big-stat',
      kicker: `关键指标 · ${stepTag}`,
      stat: truncateChars(stat.stat, 16),
      unit: stat.unit ? truncateChars(stat.unit, 12) : undefined,
      title: truncateChars(clauses[0] || clean, 30),
      subtitle: clauses.length > 1 ? truncateChars(clauses.slice(1).join('，'), 64) : undefined,
      source: 'rule'
    };
  }

  const explicitItems = splitExplicitListItems(clean);
  const items = explicitItems.length >= 2 ? explicitItems : splitSubItems(clean);
  const isClosingScene = options.totalScenes >= 3 && options.index === options.totalScenes - 1;
  if (explicitItems.length >= 2 || (!isClosingScene && items.length >= 3)) {
    const lead = clauses.length >= 3 && Array.from(clauses[0]).length <= 16 ? clauses[0] : primaryKicker;
    const bullets = (lead === clauses[0] ? items.slice(1) : items).slice(0, 4).map(item => truncateChars(item, 36));
    if (bullets.length >= 2) {
      return {
        layout: 'bullet-list',
        kicker: `核心拆解 · ${stepTag}`,
        title: truncateChars(lead, 24),
        items: bullets,
        source: 'rule'
      };
    }
  }

  const tags = [...new Set([...keywords, ...storyKeywords])].slice(0, 3).map(tag => truncateChars(tag, 14));
  return {
    layout: 'quote-callout',
    kicker: `${primaryKicker} · ${stepTag}`,
    title: truncateChars(clean, 54),
    highlight: keywords[0] ? truncateChars(keywords[0], 18) : undefined,
    tags: tags.length ? tags : undefined,
    source: 'rule'
  };
}

export function deriveHookTitle(script: string, firstSceneScript?: string): string {
  const firstClause = splitClauses(firstSceneScript || script)[0] || trimPunctuation(script);
  return truncateChars(firstClause || '核心要点', 22);
}

export function deriveCornerBadge(storyKeywords: string[], fallbackTitle: string): string {
  const keyword = storyKeywords.map(trimPunctuation).find(item => Array.from(item).length >= 2);
  return truncateChars(keyword || fallbackTitle, 12);
}
