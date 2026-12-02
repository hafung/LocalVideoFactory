import { describe, expect, it } from 'vitest';
import {
  CreationPresetSchema,
  deriveCornerBadge,
  deriveHookTitle,
  deriveKnowledgeSlide,
  PACKAGING_TEMPLATES,
  resolvePackagingTemplate,
  SaveCreationPresetInputSchema
} from './templates.js';

describe('packaging templates and structured knowledge slides', () => {
  it('resolves all 6 built-in packaging templates and maps legacy IDs cleanly', () => {
    expect(PACKAGING_TEMPLATES).toHaveLength(6);
    expect(resolvePackagingTemplate('knowledge-slides').prefersKnowledgeSlides).toBe(true);
    expect(resolvePackagingTemplate('paper-whiteboard').surface).toBe('#f6f1e4');
    expect(resolvePackagingTemplate('commerce-hook').chrome.hookBanner).toBe(true);
    expect(resolvePackagingTemplate('cinema-minimal').chrome.progressBar).toBe(false);
    expect(resolvePackagingTemplate('voxweave-auto-v1', 'commerce-bold').id).toBe('commerce-hook');
    expect(resolvePackagingTemplate('voxweave-auto-v1', 'opinion-clean').id).toBe('editorial-clean');
    expect(resolvePackagingTemplate(undefined, 'brand-minimal').id).toBe('cinema-minimal');
  });

  it('derives all 6 knowledge slide layouts deterministically from Chinese narration', () => {
    const title = deriveKnowledgeSlide('为什么大多数短视频没人看？今天三分钟讲透底层逻辑。', {
      index: 0, totalScenes: 6, keywords: ['短视频', '底层逻辑']
    });
    expect(title.layout).toBe('title-card');
    expect(title.title).toContain('为什么大多数短视频没人看');

    const compare = deriveKnowledgeSlide('问题不是产品不好，而是表达没有抓住前3秒注意力。', {
      index: 1, totalScenes: 6, keywords: ['表达']
    });
    expect(compare.layout).toBe('comparison');
    expect(compare.compare?.left.detail).toContain('产品不好');
    expect(compare.compare?.right.detail).toContain('表达');

    const steps = deriveKnowledgeSlide('先整理核心观点，再生成配音对齐字幕，最后一键导出成片。', {
      index: 2, totalScenes: 6, keywords: ['流程']
    });
    expect(steps.layout).toBe('process-steps');
    expect(steps.steps).toHaveLength(3);

    const stat = deriveKnowledgeSlide('四宫格拼图识图可以把视觉 token 降低 8 倍，纯 CPU 几秒完成。', {
      index: 3, totalScenes: 6, keywords: ['四宫格']
    });
    expect(stat.layout).toBe('big-stat');
    expect(stat.stat).toBe('8');
    expect(stat.unit).toBe('倍');

    const bullets = deriveKnowledgeSlide('三大优势：本地离线隐私安全；无需独显轻快运行；字幕自动高亮对齐。', {
      index: 4, totalScenes: 6, keywords: ['三大优势']
    });
    expect(bullets.layout).toBe('bullet-list');
    expect(bullets.items?.length).toBeGreaterThanOrEqual(2);

    const quote = deriveKnowledgeSlide('好工具应当把复杂留在底层，把顺滑留给创作者。', {
      index: 5, totalScenes: 6, keywords: ['创作者'], storyKeywords: ['帧舟']
    });
    expect(quote.layout).toBe('quote-callout');
    expect(quote.tags).toContain('创作者');
  });

  it('derives concise hook title and corner badge from script and keywords', () => {
    expect(deriveHookTitle('本地离线也能自动成片，无需显卡。')).toBe('本地离线也能自动成片');
    expect(deriveCornerBadge(['知识科普', '效率'], '观点口播')).toBe('知识科普');
    expect(deriveCornerBadge([], '电商卖点')).toBe('电商卖点');
  });

  it('validates creation preset schemas strictly', () => {
    const input = SaveCreationPresetInputSchema.parse({
      name: '我的科普口播模板',
      templateId: 'knowledge-slides',
      aspectRatio: '16:9',
      voiceId: 'vivian',
      playbackRate: 1.25,
      captionStyle: 'info-card',
      captionHighlight: 'phrase',
      captionPosition: 'top',
      captionSize: 'large',
      bgmVolume: 0.12,
      bgmDucking: true,
      mediaSourcePolicy: 'local-only'
    });
    const saved = CreationPresetSchema.parse({
      ...input,
      id: 'preset-1',
      createdAt: '2026-12-02T00:00:00.000Z',
      updatedAt: '2026-12-02T00:00:00.000Z'
    });
    expect(saved.templateId).toBe('knowledge-slides');
    expect(() => SaveCreationPresetInputSchema.parse({ ...input, name: '   ' })).toThrow();
  });
});
