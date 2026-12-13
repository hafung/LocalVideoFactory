import { describe, expect, it } from 'vitest';
import { talkDuration, talkTimeline, type TalkCue } from '../../shared/talking-head.js';
import { talkFixture } from './fixtures.test-support.js';
import { isCueCut, updateTalkProject } from './editing.js';
import { polishTalkProject } from './polish.js';

function makeCue(id: string, text: string, startMs: number, endMs: number): TalkCue {
  return {
    id,
    startMs,
    endMs,
    originalText: text,
    text,
    tokens: [{ text, startMs, endMs, timingSource: 'recognized' }]
  };
}

function richTalkProject() {
  const cues: TalkCue[] = [
    makeCue('cue-1', '哈喽大家好今天天气真不错。', 200, 2000),
    makeCue('cue-2', '今天我们来聊聊，啊不对，', 2400, 3800),
    makeCue('cue-3', '今天我们来聊聊怎么用本地模型剪口播。', 4200, 6500),
    makeCue('cue-4', '其实说白了就是用本地模型剪口播。', 7000, 9000),
    makeCue('cue-5', '第一步先导入视频自动去停顿。', 9500, 12000)
  ];
  return talkFixture({
    source: { name: 'demo.mp4', originalPath: '/demo.mp4', durationMs: 12500, width: 1080, height: 1920 },
    cues,
    speech: cues.map(cue => ({ startMs: cue.startMs, endMs: cue.endMs })),
    silence: [
      { startMs: 0, endMs: 180 },
      { startMs: 2050, endMs: 2350 },
      { startMs: 3850, endMs: 4150 },
      { startMs: 6550, endMs: 6950 },
      { startMs: 9050, endMs: 9450 },
      { startMs: 12050, endMs: 12500 }
    ],
    cuts: [
      { id: 'pause-0', startMs: 6600, endMs: 6900, kind: 'pause', reason: '自动长停顿', applied: true, decided: false },
      { id: 'filler-kept', startMs: 9600, endMs: 9800, kind: 'filler', reason: '疑似口头语「嗯」', applied: false, decided: false },
      { id: 'filler-meaningful', startMs: 5000, endMs: 5200, kind: 'filler', reason: '疑似口头语「嗯」', applied: false, decided: false }
    ]
  });
}

describe('AI talking-head script polish and per-cue editing', () => {
  it('cuts AI-selected cues, ignores unknown IDs, fuses adjacent cuts seamlessly, and allows single-cue restore', async () => {
    const project = richTalkProject();
    const { project: polished, summary } = await polishTalkProject(
      project,
      { mode: 'concise', goal: '保留干货步骤' },
      async (system, data) => {
        expect(system).toContain('干货精简');
        expect((data as { instruction?: string }).instruction).toBe('保留干货步骤');
        return {
          cuts: [
            { cueId: 'cue-1', kind: 'offtopic', reason: '开场寒暄与主题无关' },
            { cueId: 'cue-2', kind: 'restart', reason: '卡壳重说，下一句更完整' },
            { cueId: 'cue-4', kind: 'redundant', reason: '与上一句意思重复' },
            { cueId: 'cue-ghost', kind: 'redundant', reason: '不存在的 ID 应被忽略' }
          ],
          applyFillers: ['filler-kept', 'filler-unknown']
        };
      },
      new AbortController().signal
    );

    expect(summary.addedCuts).toBe(3);
    expect(summary.appliedFillers).toBe(1);
    expect(summary.totalAiCuts).toBe(4);
    expect(summary.removedMs).toBeGreaterThan(4000);

    // Adjacent removed cues cue-1 and cue-2 must touch seamlessly at the gap midpoint (2200ms).
    const cut1 = polished.cuts.find(cut => cut.cueId === 'cue-1')!;
    const cut2 = polished.cuts.find(cut => cut.cueId === 'cue-2')!;
    expect(cut1.endMs).toBe(cut2.startMs);
    expect(cut1.origin).toBe('ai');
    expect(cut2.kind).toBe('restart');

    // Only filler-kept was promoted by AI; filler-meaningful remains unapplied.
    expect(polished.cuts.find(cut => cut.id === 'filler-kept')).toMatchObject({ applied: true, origin: 'ai' });
    expect(polished.cuts.find(cut => cut.id === 'filler-meaningful')).toMatchObject({ applied: false });

    // Restoring ONLY cue-2 leaves cue-1 and cue-4 cut, and brings cue-2 back cleanly.
    const restoredOne = updateTalkProject(polished, { revision: polished.revision, cueToggle: { cueId: 'cue-2', removed: false } });
    expect(isCueCut(restoredOne, restoredOne.cues[0])).toBe(true);
    expect(isCueCut(restoredOne, restoredOne.cues[1])).toBe(false);
    expect(isCueCut(restoredOne, restoredOne.cues[3])).toBe(true);
    expect(talkDuration(restoredOne)).toBeGreaterThan(talkDuration(polished));
  });

  it('never deletes all active cues even if the model marks every cue for removal', async () => {
    const project = richTalkProject();
    const { project: polished } = await polishTalkProject(
      project,
      { mode: 'highlight' },
      async () => ({
        cuts: project.cues.map(cue => ({ cueId: cue.id, kind: 'redundant', reason: '全删测试' }))
      }),
      new AbortController().signal
    );

    const remainingCues = polished.cues.filter(cue => !isCueCut(polished, cue));
    expect(remainingCues.length).toBeGreaterThanOrEqual(1);
    expect(talkDuration(polished)).toBeGreaterThanOrEqual(1000);
    expect(talkTimeline(polished).length).toBeGreaterThanOrEqual(1);
  });

  it('replaces previous AI cuts on re-run while preserving pause and manual cuts, and supports clean AI undo', async () => {
    const base = richTalkProject();
    const withManual = updateTalkProject(base, { revision: 1, cueToggle: { cueId: 'cue-4', removed: true } });
    expect(isCueCut(withManual, withManual.cues[3])).toBe(true);

    const firstPass = await polishTalkProject(
      withManual,
      { mode: 'concise' },
      async () => ({
        cuts: [{ cueId: 'cue-1', kind: 'offtopic', reason: '开场寒暄' }],
        applyFillers: ['filler-kept']
      }),
      new AbortController().signal
    );
    expect(isCueCut(firstPass.project, firstPass.project.cues[0])).toBe(true);
    expect(isCueCut(firstPass.project, firstPass.project.cues[3])).toBe(true);

    // Re-running in smooth mode replaces cue-1 AI cut with cue-2 AI cut, keeping manual cue-4 and pause-0 intact.
    const secondPass = await polishTalkProject(
      firstPass.project,
      { mode: 'smooth' },
      async () => ({
        cuts: [{ cueId: 'cue-2', kind: 'restart', reason: '口误重说' }],
        applyFillers: []
      }),
      new AbortController().signal
    );
    expect(isCueCut(secondPass.project, secondPass.project.cues[0])).toBe(false);
    expect(isCueCut(secondPass.project, secondPass.project.cues[1])).toBe(true);
    expect(isCueCut(secondPass.project, secondPass.project.cues[3])).toBe(true);
    expect(secondPass.project.cuts.find(cut => cut.id === 'pause-0')?.applied).toBe(true);
    expect(secondPass.project.cuts.find(cut => cut.id === 'filler-kept')?.applied).toBe(false);

    // Undoing AI polish removes AI cue cuts while keeping manual and pause cuts.
    const undone = updateTalkProject(secondPass.project, { revision: secondPass.project.revision, clearAiPolish: true });
    expect(isCueCut(undone, undone.cues[1])).toBe(false);
    expect(isCueCut(undone, undone.cues[3])).toBe(true);
    expect(undone.cuts.some(cut => cut.origin === 'ai')).toBe(false);
    expect(undone.cuts.find(cut => cut.id === 'pause-0')?.applied).toBe(true);
  });

  it('re-applies an existing restored cue cut without duplicating cut entries', () => {
    const base = richTalkProject();
    const cutOnce = updateTalkProject(base, { revision: 1, cueToggle: { cueId: 'cue-1', removed: true } });
    const countAfterCut = cutOnce.cuts.length;
    const restored = updateTalkProject(cutOnce, { revision: 2, cueToggle: { cueId: 'cue-1', removed: false } });
    const cutAgain = updateTalkProject(restored, { revision: 3, cueToggle: { cueId: 'cue-1', removed: true } });
    expect(cutAgain.cuts.length).toBe(countAfterCut);
    expect(isCueCut(cutAgain, cutAgain.cues[0])).toBe(true);
  });
});
