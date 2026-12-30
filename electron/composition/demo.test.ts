import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { createDemoPlan } from './demo.js';
import { EditPlanStore } from './project-store.js';
import { updateCaptionHighlight } from './caption-editing.js';
import { compileFixedTemplate } from '../renderers/template-compiler.js';

it('opens an isolated demo with editable captions and a complete local preview', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'frameskiff-demo-'));
  try {
    const store = new EditPlanStore(root);
    const plan = await createDemoPlan(path.resolve('resources'), path.join(root, 'demo-first'));
    expect(plan.input.mediaSourcePolicy).toBe('local-only');
    expect(plan.scenes.map(s => s.visual.slide?.layout)).toEqual(['title-card', 'bullet-list', 'process-steps']);
    expect(plan.captions.map(c => c.text).join('')).toBe(plan.input.script.replace(/[，。]/gu, ''));
    expect(plan.narration.durationMs).toBe(15400);
    const audio = await readFile(plan.narration.audioPath!);
    expect(audio.equals(await readFile('resources/demo/narration.wav'))).toBe(true);
    expect(audio.readUInt32LE(audio.indexOf('data') + 4) / audio.readUInt32LE(28)).toBe(15.4);
    await store.save(plan);
    const changed = updateCaptionHighlight(plan, 'phrase', [{ cueId: plan.captions[0].id, text: '打开|帧舟' }]);
    await store.save(changed);
    const other = await createDemoPlan(path.resolve('resources'), path.join(root, 'demo-next'));
    expect(other.narration.audioPath).not.toBe(plan.narration.audioPath);
    expect(other.captions[0].manualGrouping).toBeUndefined();
    expect((await store.read(plan.id)).captions[0].manualGrouping).toBe('打开|帧舟');
    const workspace = path.join(root, 'preview');
    await compileFixedTemplate(changed, workspace);
    expect(await readFile(path.join(workspace, 'index.html'), 'utf8')).toContain('画面跟着声音走');
  } finally { await rm(root, { recursive: true, force: true }); }
});
