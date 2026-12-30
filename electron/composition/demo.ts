import { copyFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { createDraftEditPlan, EditPlanSchema, type EditPlan } from '../../shared/edit-plan.js';
import type { KnowledgeSlide } from '../../shared/templates.js';
import { estimateCaptionCues } from './captions.js';
import { resolveEditPlan } from './resolver.js';

// The first 15.4 seconds of docs/demos/frameskiff-script.mp4. The phrase boundaries
// follow the recorded pauses. Word times inside a phrase are estimates.
const phrases: [string, number, number][] = [
  ['打开帧舟', 110, 930], ['输入一段想讲的文案', 1150, 2860],
  ['选择音色和竖屏画幅', 3460, 5700], ['就可以开始生成', 6050, 7530],
  ['帧舟在本机生成旁白', 8390, 10430], ['按声音对齐字幕', 10820, 12250],
  ['并给每段内容安排画面', 12650, 15020]
];

const slides: KnowledgeSlide[] = [
  { layout: 'title-card', kicker: 'FRAMESKIFF   /   01', title: '从一句话开始', subtitle: '写下你想讲的故事' },
  { layout: 'bullet-list', kicker: '创作设置   /   02', title: '确定声音与画幅', items: ['旁白音色 · Vivian', '视频画幅 · 9:16', '生成第一版预览'] },
  { layout: 'process-steps', kicker: '本地制作   /   03', title: '画面跟着声音走', steps: [
    { label: '合成旁白', detail: '确定每句话的时长' },
    { label: '对齐字幕', detail: '跟随语音高亮' },
    { label: '编排画面', detail: '逐段切换分镜' }
  ] }
];

export async function createDemoPlan(resourceRoot: string, projectDir: string): Promise<EditPlan> {
  const draft = createDraftEditPlan({
    id: path.basename(projectDir), voiceId: 'vivian', aspectRatio: '9:16', templateId: 'knowledge-slides',
    mediaSourcePolicy: 'local-only', captionHighlight: 'phrase',
    script: '打开帧舟，输入一段想讲的文案。选择音色和竖屏画幅，就可以开始生成。帧舟在本机生成旁白，按声音对齐字幕，并给每段内容安排画面。'
  });
  const audioPath = path.join(projectDir, 'artifacts', 'narration.wav');
  await mkdir(path.dirname(audioPath), { recursive: true });
  await copyFile(path.join(resourceRoot, 'demo', 'narration.wav'), audioPath);
  const cuts = [0, 3180, 8000, 15400];
  const plan = resolveEditPlan(draft, { narration: {
    audioPath, durationMs: cuts.at(-1)!,
    segments: draft.scenes.map(({ id, script }, i) => ({ id, text: script, startMs: cuts[i], endMs: cuts[i + 1] })),
    captions: estimateCaptionCues(phrases.map(([text, startMs, endMs], i) => ({ id: 'line-' + i, text, startMs, endMs })), 'phrase')
  } });
  return EditPlanSchema.parse({ ...plan, scenes: plan.scenes.map((scene, i) => ({
    ...scene, visual: { ...scene.visual, slide: slides[i] }
  })) });
}
