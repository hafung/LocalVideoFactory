import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LibraryDatabase } from './database.js';
import { AssetImporter, scanMediaFolder } from './importer.js';

const temporary: string[] = [];
afterEach(async () => Promise.all(temporary.splice(0).map(item => rm(item, { recursive: true, force: true }))));

describe('AssetImporter', () => {
  it('indexes a file once and generates derived metadata without copying original media', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'voxweave-library-')); temporary.push(root);
    const file = path.join(root, '商品 展示.mp4'); await writeFile(file, 'fake-media');
    const database = new LibraryDatabase(path.join(root, 'library.sqlite'));
    const probe = { probe: vi.fn(async () => ({ durationMs: 3200, width: 1080, height: 1920, fps: 30, hasAudio: true })) };
    const thumbnailer = { create: vi.fn(async (_input: string, output: string) => writeFile(output, 'jpg')) };
    const importer = new AssetImporter(database, probe, path.join(root, 'derived'), thumbnailer);
    const first = await importer.import({ filePath: file, tags: ['电商'], license: { status: 'user-owned', source: 'user-import' } });
    const second = await importer.import({ filePath: file, tags: ['ignored'], license: { status: 'user-owned', source: 'user-import' } });
    expect(second.id).toBe(first.id);
    expect(first.filePath).toBe(file);
    expect(first.tags).toEqual(expect.arrayContaining(['电商', '商品', '展示']));
    expect(thumbnailer.create).toHaveBeenCalledTimes(1);
    database.close();
  });

  it('scans folders recursively, skips hidden and unsupported files, auto-groups assets, and syncs incremental additions', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'voxweave-folder-')); temporary.push(root);
    const folder = path.join(root, '咖啡机实拍');
    const sub = path.join(folder, '特写');
    const hidden = path.join(folder, '.hidden');
    await mkdir(sub, { recursive: true });
    await mkdir(hidden, { recursive: true });
    const clip1 = path.join(folder, 'IMG_001.mp4');
    const clip2 = path.join(sub, 'IMG_002.jpg');
    await writeFile(clip1, 'video-one');
    await writeFile(clip2, 'image-two');
    await writeFile(path.join(folder, 'notes.txt'), 'ignore-me');
    await writeFile(path.join(hidden, 'secret.mp4'), 'hidden-video');

    const scanned = await scanMediaFolder(folder);
    expect(scanned.files).toEqual([clip1, clip2]);
    expect(scanned.skippedCount).toBe(1);
    expect(scanned.truncated).toBe(false);

    const database = new LibraryDatabase(path.join(root, 'library.sqlite'));
    const probe = {
      probe: vi.fn(async (file: string) => file.endsWith('.jpg')
        ? { width: 1080, height: 1920, hasAudio: false }
        : { durationMs: 4000, width: 1080, height: 1920, fps: 30, hasAudio: false })
    };
    const importer = new AssetImporter(database, probe, path.join(root, 'derived'));

    // Pre-import clip1 individually so folder import must link the existing asset without duplicating it.
    const preImported = await importer.import({ filePath: clip1, tags: [], license: { status: 'user-owned', source: 'user-import' } });
    const first = await importer.importFolder(folder);
    expect(first.group.name).toBe('咖啡机实拍');
    expect(first.group.assetCount).toBe(2);
    expect(first.group.visualCount).toBe(2);
    expect(first.addedCount).toBe(1);
    expect(first.existingCount).toBe(1);
    expect(first.assets.map(asset => asset.id)).toContain(preImported.id);
    expect(database.byId(preImported.id)?.groupIds).toEqual([first.group.id]);

    // Add a new clip and re-import the same folder -> reuses group and adds only the new file.
    const clip3 = path.join(folder, 'IMG_003.mp4');
    await writeFile(clip3, 'video-three');
    const synced = await importer.importFolder(folder, { groupId: first.group.id });
    expect(synced.group.id).toBe(first.group.id);
    expect(synced.group.assetCount).toBe(3);
    expect(synced.addedCount).toBe(1);
    expect(synced.existingCount).toBe(2);

    // Empty folder without existing group throws a friendly message without creating an orphan group.
    const emptyFolder = path.join(root, '空文件夹');
    await mkdir(emptyFolder, { recursive: true });
    await writeFile(path.join(emptyFolder, 'readme.txt'), 'no media');
    await expect(importer.importFolder(emptyFolder)).rejects.toThrow(/没有可导入/);
    expect(database.listGroups()).toHaveLength(1);

    // Pre-existing vision cache by SHA-256 fingerprint hydrates automatically on re-import.
    const targetFingerprint = database.byId(preImported.id)!.fingerprint;
    database.saveVisionCache({
      fingerprint: targetFingerprint,
      description: '咖啡机蒸汽棒打发细腻奶泡特写。',
      tags: ['咖啡机', '奶泡特写'],
      modelId: 'test-vlm'
    });
    database.remove(preImported.id);
    const reimported = await importer.import({ filePath: clip1, tags: [], license: { status: 'user-owned', source: 'user-import' } });
    expect(reimported.visualDescription).toBe('咖啡机蒸汽棒打发细腻奶泡特写。');
    expect(reimported.visualTags).toEqual(['咖啡机', '奶泡特写']);
    expect(reimported.tags).toEqual(expect.arrayContaining(['咖啡机', '奶泡特写']));

    // Overwriting an existing file on disk (same filePath, new bytes/hash) updates the asset in-place without UNIQUE constraint failure.
    const withManualTag = database.upsert({ ...reimported, manualTags: ['保留人工标签'], tags: [...reimported.tags, '保留人工标签'] });
    await writeFile(clip1, 'video-one-edited-new-content');
    const updated = await importer.import({ filePath: clip1, tags: [], license: { status: 'user-owned', source: 'user-import' } });
    expect(updated.id).toBe(withManualTag.id);
    expect(updated.fingerprint).not.toBe(withManualTag.fingerprint);
    expect(updated.manualTags).toContain('保留人工标签');
    expect(database.hasFilePath(clip1)).toBe(true);
    database.close();
  });
});
