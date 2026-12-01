import { describe, expect, it } from 'vitest';
import { SearchAssetsRequestSchema, type MediaAsset } from '../../shared/library.js';
import { LibraryDatabase } from './database.js';
import { searchAssets } from './search.js';

function asset(id: string, overrides: Partial<MediaAsset> = {}): MediaAsset {
  return {
    id, filePath: `/media/${id}.mp4`, fingerprint: (id.endsWith('a') ? 'a' : 'b').repeat(64), type: 'video',
    name: `${id}.mp4`, durationMs: 5000, width: 1080, height: 1920, fps: 30, hasAudio: true,
    tags: ['电商', '产品'], autoTags: [], manualTags: ['电商', '产品'], transcript: '', license: { status: 'user-owned', source: 'test' },
    createdAt: '2026-09-15T00:00:00.000Z', ...overrides
  };
}

describe('asset library search', () => {
  it('persists metadata in SQLite/FTS5 and applies repeat and license penalties', () => {
    const database = new LibraryDatabase(':memory:');
    database.upsert(asset('asset-a'));
    database.upsert(asset('asset-b', { width: 1920, height: 1080, license: { status: 'unknown', source: 'legacy' } }));
    const results = searchAssets(database, SearchAssetsRequestSchema.parse({
      query: '电商', orientation: 'portrait', avoidAssetIds: ['asset-b'], minDurationMs: 2000
    }));
    expect(results[0].asset.id).toBe('asset-a');
    expect(results[0].reasons).toContain('画幅匹配');
    expect(database.byId('asset-a')?.tags).toEqual(['电商', '产品']);
    database.close();
  });

  it('deduplicates by fingerprint', () => {
    const database = new LibraryDatabase(':memory:');
    database.upsert(asset('asset-a'));
    expect(database.byFingerprint(asset('asset-a').fingerprint)?.id).toBe('asset-a');
    database.close();
  });

  it('keeps automatic and manual tag provenance and updates the search index after edits and removal', () => {
    const database = new LibraryDatabase(':memory:');
    const first = asset('asset-a', { tags: ['office', '品牌'], autoTags: ['office'], manualTags: ['品牌'] });
    database.upsert(first);
    expect(searchAssets(database, SearchAssetsRequestSchema.parse({ query: '办公室' }))[0].asset.id).toBe(first.id);
    expect(database.byId(first.id)?.manualTags).toEqual(['品牌']);
    database.upsert({ ...first, tags: ['forest'], autoTags: ['forest'], manualTags: [] });
    expect(searchAssets(database, SearchAssetsRequestSchema.parse({ query: '办公室' }))).toEqual([]);
    database.remove(first.id);
    expect(database.fullText('forest')).toEqual([]);
    database.close();
  });

  it('matches compound Chinese tags across subword queries, LLM phrases, and v2-to-v3 FTS migrations', () => {
    const database = new LibraryDatabase(':memory:');
    database.upsert(asset('fur-clip', {
      filePath: 'D:\\Users\\admin\\Download\\KF2537\\clip1.mp4',
      name: 'clip1.mp4',
      tags: ['kf2537', '视频', '竖屏', '人工皮草'],
      autoTags: ['kf2537', '视频', '竖屏'],
      manualTags: ['人工皮草']
    }));
    expect(searchAssets(database, SearchAssetsRequestSchema.parse({ query: '皮草' }))[0]?.asset.id).toBe('fur-clip');
    expect(searchAssets(database, SearchAssetsRequestSchema.parse({ query: '人工 制作 成品' }))[0]?.asset.id).toBe('fur-clip');
    expect(searchAssets(database, SearchAssetsRequestSchema.parse({ query: '皮草大衣展示' }))[0]?.asset.id).toBe('fur-clip');
    expect(searchAssets(database, SearchAssetsRequestSchema.parse({ query: '人工皮草' }))[0]?.asset.id).toBe('fur-clip');

    // Simulate a legacy v2 index without Chinese segmentation, then verify migration rebuilds it.
    database.sqlite.exec("DELETE FROM asset_fts; INSERT INTO asset_fts(asset_id,name,tags,transcript) VALUES('fur-clip','clip1.mp4','kf2537 视频 竖屏 人工皮草',''); PRAGMA user_version=2;");
    expect(database.fullText('"皮草"')).toEqual([]);
    (database as unknown as { migrate(): void }).migrate();
    expect(searchAssets(database, SearchAssetsRequestSchema.parse({ query: '皮草' }))[0]?.asset.id).toBe('fur-clip');
    database.close();
  });

  it('manages asset groups, hydrates groupIds, filters search by group or ungrouped, and deletes groups non-destructively', () => {
    const database = new LibraryDatabase(':memory:');
    database.upsert(asset('asset-a', { tags: ['产品', '咖啡'] }));
    database.upsert(asset('asset-b', { tags: ['产品', '夜景'] }));
    database.upsert(asset('asset-c', { fingerprint: 'c'.repeat(64), type: 'audio', name: 'bgm.mp3', width: undefined, height: undefined, tags: ['音频'] }));

    const group = database.createOrGetGroup({ name: '咖啡实拍', sourceDir: '/footage/coffee' });
    expect(database.createOrGetGroup({ name: '咖啡实拍', sourceDir: '/footage/coffee' }).id).toBe(group.id);
    const sameNameDifferentDir = database.createOrGetGroup({ name: '咖啡实拍', sourceDir: '/other/coffee' });
    expect(sameNameDifferentDir.name).toBe('咖啡实拍 (2)');

    const updated = database.addAssetsToGroup(group.id, ['asset-a', 'asset-c']);
    expect(updated.assetCount).toBe(2);
    expect(updated.visualCount).toBe(1);
    expect(database.byId('asset-a')?.groupIds).toEqual([group.id]);
    expect(database.byId('asset-b')?.groupIds).toBeUndefined();

    expect(searchAssets(database, SearchAssetsRequestSchema.parse({ query: '产品', groupId: group.id })).map(item => item.asset.id)).toEqual(['asset-a']);
    expect(searchAssets(database, SearchAssetsRequestSchema.parse({ query: '产品', ungrouped: true })).map(item => item.asset.id)).toEqual(['asset-b']);
    expect(searchAssets(database, SearchAssetsRequestSchema.parse({ query: '', groupId: group.id, types: ['video', 'image', 'audio'] })).map(item => item.asset.id).sort()).toEqual(['asset-a', 'asset-c']);

    const renamed = database.renameGroup(group.id, '2026冬季咖啡');
    expect(renamed.name).toBe('2026冬季咖啡');

    database.removeAssetsFromGroup(group.id, ['asset-c']);
    expect(database.groupById(group.id)?.assetCount).toBe(1);

    // Deleting a group must preserve the underlying assets.
    database.deleteGroup(group.id);
    expect(database.groupById(group.id)).toBeUndefined();
    expect(database.byId('asset-a')?.id).toBe('asset-a');
    expect(database.byId('asset-a')?.groupIds).toBeUndefined();

    // Deleting an asset cascades out of group membership cleanly.
    database.addAssetsToGroup(sameNameDifferentDir.id, ['asset-b']);
    database.remove('asset-b');
    expect(database.groupById(sameNameDifferentDir.id)?.assetCount).toBe(0);
    database.close();
  });
});
