import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { expect, it } from 'vitest';
import { TalkProjectStore } from './store.js';
import { talkFixture } from './fixtures.test-support.js';
import { updateTalkProject } from './editing.js';

it('saves isolated revisions and rejects conflicting writes or path traversal', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'voxweave-talk-store-'));
  try {
    const store = new TalkProjectStore(root), project = talkFixture();
    await store.save(project);
    await store.save(project);
    const corrected = updateTalkProject(project, { revision: 1, edits: [{ cueId: 'first', text: '改过的字幕' }] });
    // The process may have stopped after writing the revision but before publishing it.
    await writeFile(path.join(root, project.id, 'revisions', '2.json'), '{"interrupted":true}');
    await store.save(corrected);
    expect((await store.read(project.id)).cues[0].text).toBe('改过的字幕');
    expect(JSON.parse(await readFile(path.join(root, project.id, 'revisions', '1.json'), 'utf8')).cues[0].text).toBe('声织很好。');
    await expect(store.save({ ...corrected, cues: project.cues })).rejects.toThrow('修订号冲突');
    await expect(store.save(project)).rejects.toThrow('修订号冲突');
    expect(() => store.directory('../projects')).toThrow();
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('clears stale talking-head previews, exports, and mixes while preserving the active preview', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'voxweave-talk-cache-'));
  try {
    const store = new TalkProjectStore(root), project = talkFixture();
    await store.save(project);
    const dir = store.directory(project.id);
    await mkdir(path.join(dir, 'preview', 'r2-keep'), { recursive: true });
    await mkdir(path.join(dir, 'preview', 'r1-stale'), { recursive: true });
    await mkdir(path.join(dir, 'exports', 'job-1'), { recursive: true });
    await mkdir(path.join(dir, 'media'), { recursive: true });
    await writeFile(path.join(dir, 'preview', 'r2-keep', 'index.html'), 'active');
    await writeFile(path.join(dir, 'preview', 'r1-stale', 'index.html'), 'stale-preview');
    await writeFile(path.join(dir, 'exports', 'job-1', 'temp.mp4'), 'stale-export');
    await writeFile(path.join(dir, 'media', 'mix-aaaa1111.wav'), 'old-mix-wav-bytes');
    await new Promise(resolve => setTimeout(resolve, 25));
    await writeFile(path.join(dir, 'media', 'mix-bbbb2222.wav'), 'new-mix');

    const res = await store.clearTempCache(project.id, 'r2-keep');
    expect(res.freedBytes).toBeGreaterThan(0);
    expect(await readFile(path.join(dir, 'preview', 'r2-keep', 'index.html'), 'utf8')).toBe('active');
    expect(await readFile(path.join(dir, 'media', 'mix-bbbb2222.wav'), 'utf8')).toBe('new-mix');
    await expect(readFile(path.join(dir, 'preview', 'r1-stale', 'index.html'), 'utf8')).rejects.toThrow();
    await expect(readFile(path.join(dir, 'media', 'mix-aaaa1111.wav'), 'utf8')).rejects.toThrow();
  } finally { await rm(root, { recursive: true, force: true }); }
});
