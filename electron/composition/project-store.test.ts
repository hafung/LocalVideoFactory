import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createDraftEditPlan } from '../../shared/edit-plan.js';
import { EditPlanStore } from './project-store.js';

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map(directory => rm(directory, { recursive: true, force: true })));
});

describe('EditPlanStore', () => {
  it('atomically persists the current plan and an immutable revision', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'voxweave-plan-store-'));
    temporaryDirectories.push(root);
    const store = new EditPlanStore(root);
    const plan = createDraftEditPlan({ id: 'project-1', script: '生成一个可以恢复的工程。', voiceId: 'vivian' });

    const currentPath = await store.save(plan);
    expect(await store.read('project-1')).toEqual(plan);
    expect(JSON.parse(await readFile(path.join(root, 'project-1', 'revisions', '0001.json'), 'utf8'))).toEqual(plan);
    expect(currentPath).toBe(path.join(root, 'project-1', 'edit-plan.json'));
  });

  it('rejects unsafe project ids', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'voxweave-plan-store-'));
    temporaryDirectories.push(root);
    const store = new EditPlanStore(root);
    const plan = createDraftEditPlan({ id: '../escape', script: '不能逃出项目目录。', voiceId: 'vivian' });
    await expect(store.save(plan)).rejects.toThrow(/工程 ID/);
  });

  it('lists, deletes, and cleans temporary previews while preserving the active preview', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'voxweave-plan-history-'));
    temporaryDirectories.push(root);
    const store = new EditPlanStore(root);
    const older = createDraftEditPlan({ id: 'proj-old', script: '旧工程内容。', voiceId: 'vivian', now: new Date('2026-12-01T10:00:00.000Z') });
    const newer = createDraftEditPlan({ id: 'proj-new', script: '新工程标题。补充说明。', voiceId: 'vivian', templateId: 'knowledge-slides', now: new Date('2026-12-02T10:00:00.000Z') });
    await store.save(older);
    await store.save(newer);

    await mkdir(path.join(root, 'proj-new', 'preview', 'r1'), { recursive: true });
    await mkdir(path.join(root, 'proj-new', 'preview', 'r0'), { recursive: true });
    await mkdir(path.join(root, 'proj-new', 'exports', 'job-1'), { recursive: true });
    await writeFile(path.join(root, 'proj-new', 'preview', 'r1', 'index.html'), 'keep');
    await writeFile(path.join(root, 'proj-new', 'preview', 'r0', 'index.html'), 'stale preview data');
    await writeFile(path.join(root, 'proj-new', 'exports', 'job-1', 'temp.mp4'), 'stale export');

    const listed = await store.list();
    expect(listed.map(item => item.id)).toEqual(['proj-new', 'proj-old']);
    expect(listed[0].title).toBe('新工程标题');
    expect(listed[0].templateId).toBe('knowledge-slides');

    const cleaned = await store.clearTempPreviews({ id: 'proj-new', revision: 1 });
    expect(cleaned.freedBytes).toBeGreaterThan(0);
    expect(await readFile(path.join(root, 'proj-new', 'preview', 'r1', 'index.html'), 'utf8')).toBe('keep');

    // Even when export bumps revision (e.g. to 5) without creating preview/r5, clearTempPreviews preserves the latest existing preview/r1.
    await mkdir(path.join(root, 'proj-new', 'preview', 'r0'), { recursive: true });
    await writeFile(path.join(root, 'proj-new', 'preview', 'r0', 'index.html'), 'older');
    await store.clearTempPreviews({ id: 'proj-new', revision: 5 });
    expect(await readFile(path.join(root, 'proj-new', 'preview', 'r1', 'index.html'), 'utf8')).toBe('keep');

    await store.delete('proj-old');
    expect((await store.list()).map(item => item.id)).toEqual(['proj-new']);

    const cleared = await store.clearAll();
    expect(cleared.removedProjects).toBe(1);
    expect(await store.list()).toEqual([]);
  });
});
