import { describe, expect, it, vi } from 'vitest';
import { createDraftEditPlan } from '../../shared/edit-plan.js';
import type { ContentModel } from './scene-planner.js';
import { applyKnowledgeSlides, parseKnowledgeSlides, planKnowledgeSlides } from './slide-planner.js';

describe('knowledge slide planner', () => {
  it('parses valid LLM slides and degrades incomplete layout fields gracefully', () => {
    const plan = createDraftEditPlan({
      id: 'slides-parse',
      script: '第一句讲主题。第二句讲对比。第三句讲错误清单。',
      voiceId: 'vivian',
      templateId: 'knowledge-slides'
    });
    const parsed = parseKnowledgeSlides({
      slides: [
        {
          id: plan.scenes[0].id,
          layout: 'title-card',
          kicker: 'AI 视频',
          title: '本地知识科普生产线',
          subtitle: '零素材也能输出精致动效'
        },
        {
          id: plan.scenes[1].id,
          layout: 'comparison',
          title: '效率对比',
          compare: {
            left: { label: '手工剪辑', detail: '逐帧打轴耗时两小时' },
            right: { label: '帧舟生成', detail: '旁白对齐三分钟出片' }
          }
        },
        {
          // Invalid bullet-list (<2 items) should safely degrade to quote-callout instead of failing
          id: plan.scenes[2].id,
          layout: 'bullet-list',
          title: '只有一条要点',
          items: ['单条要点']
        }
      ]
    }, plan.scenes);

    expect(parsed.get(plan.scenes[0].id)?.layout).toBe('title-card');
    expect(parsed.get(plan.scenes[0].id)?.source).toBe('llm');
    expect(parsed.get(plan.scenes[1].id)?.layout).toBe('comparison');
    expect(parsed.get(plan.scenes[1].id)?.compare?.right.label).toBe('帧舟生成');
    expect(parsed.get(plan.scenes[2].id)?.layout).toBe('quote-callout');
  });

  it('plans slides with ContentModel and fills missing scenes via rule fallback', async () => {
    const plan = createDraftEditPlan({
      id: 'slides-model',
      script: '开篇提出问题。然后给出 95% 的核心数据。',
      voiceId: 'vivian',
      templateId: 'knowledge-slides'
    });
    const model: ContentModel = {
      enableVision: vi.fn(),
      disableVision: vi.fn(),
      dispose: vi.fn(),
      plan: vi.fn(),
      json: vi.fn(async () => ({
        slides: [
          {
            id: plan.scenes[0].id,
            layout: 'title-card',
            title: '核心问题拆解',
            kicker: '开篇'
          }
        ]
      }))
    };

    const llmSlides = await planKnowledgeSlides(plan, model);
    expect(llmSlides.size).toBe(1);
    const updated = applyKnowledgeSlides(plan, llmSlides);
    expect(updated.scenes[0].visual.slide?.source).toBe('llm');
    expect(updated.scenes[0].visual.slide?.title).toBe('核心问题拆解');
    expect(updated.scenes[1].visual.slide?.source).toBe('rule');
    expect(updated.scenes[1].visual.slide?.layout).toBe('big-stat');
    expect(updated.scenes[1].visual.slide?.stat).toBe('95%');
  });
});
