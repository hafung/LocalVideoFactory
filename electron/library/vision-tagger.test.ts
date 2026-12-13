import { describe, expect, it, vi } from 'vitest';
import { SearchAssetsRequestSchema, type MediaAsset, type VisionTaggingProgress } from '../../shared/library.js';
import type { ContentModel } from '../composition/scene-planner.js';
import { LibraryDatabase } from './database.js';
import { searchAssets } from './search.js';
import { computeCollageTimestamps, parseVisionTagResponse, VisionTaggingQueue } from './vision-tagger.js';

function makeAsset(id: string, overrides: Partial<MediaAsset> = {}): MediaAsset {
  return {
    id,
    filePath: `/media/${id}.mp4`,
    fingerprint: id.slice(-1).repeat(64),
    type: 'video',
    name: `${id}.mp4`,
    durationMs: 6000,
    width: 1080,
    height: 1920,
    fps: 30,
    hasAudio: false,
    tags: ['视频', '竖屏'],
    autoTags: ['视频', '竖屏'],
    manualTags: [],
    transcript: '',
    license: { status: 'user-owned', source: 'user-import' },
    createdAt: '2026-12-01T00:00:00.000Z',
    ...overrides
  };
}

function mockModel(jsonImpl: ContentModel['json']): ContentModel {
  return {
    plan: vi.fn(async () => new Map()),
    enableVision: vi.fn(),
    disableVision: vi.fn(),
    json: vi.fn(jsonImpl),
    dispose: vi.fn()
  };
}

describe('vision-tagger (M2 2x2 collage & permanent SQLite cache)', () => {
  it('computes 4 spread timestamps for standard clips and 1 frame for ultra-short clips', () => {
    expect(computeCollageTimestamps(8000)).toEqual([960, 2960, 5040, 7040]);
    expect(computeCollageTimestamps(800)).toHaveLength(1);
    expect(computeCollageTimestamps(undefined)).toEqual([300]);
  });

  it('parses and cleans vision JSON responses while filtering noisy tags', () => {
    const parsed = parseVisionTagResponse({
      description: '特写镜头，手指轻抚黑色皮草大衣领口，展示细腻光泽。',
      tags: ['特写，皮草大衣', '四宫格', '视频', '手感柔和', '特写', 'a']
    });
    expect(parsed.description).toContain('黑色皮草大衣');
    expect(parsed.tags).toEqual(['特写', '皮草大衣', '手感柔和']);
  });

  it('tags visual assets asynchronously, caches permanently by fingerprint, and boosts search', async () => {
    const database = new LibraryDatabase(':memory:');
    database.upsert(makeAsset('clip-a', { fingerprint: 'a'.repeat(64), manualTags: ['新款'] }));
    database.upsert(makeAsset('clip-b', { fingerprint: 'b'.repeat(64), type: 'audio', name: 'bgm.mp3', width: undefined, height: undefined }));
    const group = database.createOrGetGroup({ name: '皮草实拍' });
    database.addAssetsToGroup(group.id, ['clip-a', 'clip-b']);

    const model = mockModel(async () => ({
      description: '近景特写，模特展示黑色人工皮草袖口，灯光柔和。',
      tags: ['特写', '黑色皮草', '模特展示']
    }));
    const events: VisionTaggingProgress[] = [];
    const queue = new VisionTaggingQueue({
      database,
      ffmpegPath: () => undefined,
      createModel: () => ({ model, modelId: 'external:qwen-vl-plus', concurrency: 1 }),
      onProgress: event => events.push(event),
      imageBuilder: async () => 'data:image/jpeg;base64,MOCK'
    });

    queue.enqueue({ groupId: group.id });
    await queue.waitIdle();

    expect(model.json).toHaveBeenCalledTimes(1);
    expect(model.dispose).toHaveBeenCalledTimes(1);
    const updated = database.byId('clip-a')!;
    expect(updated.visualDescription).toContain('黑色人工皮草袖口');
    expect(updated.visualTags).toEqual(['特写', '黑色皮草', '模特展示']);
    expect(updated.manualTags).toEqual(['新款']);
    expect(updated.tags).toEqual(expect.arrayContaining(['新款', '黑色皮草', '模特展示']));
    expect(events.at(-1)?.running).toBe(false);

    // Search immediately hits both visual tags AND Chinese phrases from visualDescription.
    const byTag = searchAssets(database, SearchAssetsRequestSchema.parse({ query: '黑色皮草' }));
    expect(byTag[0]?.asset.id).toBe('clip-a');
    expect(byTag[0]?.reasons).toContain('AI 识图匹配');
    const byDesc = searchAssets(database, SearchAssetsRequestSchema.parse({ query: '灯光柔和' }));
    expect(byDesc[0]?.asset.id).toBe('clip-a');

    // Re-running without force hits SQLite fingerprint cache with ZERO model calls.
    const secondModel = mockModel(async () => { throw new Error('should not call model'); });
    const secondQueue = new VisionTaggingQueue({
      database,
      ffmpegPath: () => undefined,
      createModel: () => ({ model: secondModel, modelId: 'external:qwen-vl-plus', concurrency: 1 }),
      onProgress: () => {},
      imageBuilder: async () => 'data:image/jpeg;base64,MOCK'
    });
    const status = secondQueue.enqueue({ groupId: group.id });
    expect(status.running).toBe(false);
    expect(status.cached).toBe(1);
    expect(secondModel.json).not.toHaveBeenCalled();

    // Removing the asset and re-inserting keeps fingerprint cache intact.
    database.remove('clip-a');
    expect(database.visionByFingerprint('a'.repeat(64))?.tags).toEqual(['特写', '黑色皮草', '模特展示']);
    database.close();
  });

  it('throws a clear message when no VLM model is configured and supports graceful cancellation', async () => {
    const database = new LibraryDatabase(':memory:');
    database.upsert(makeAsset('clip-1', { fingerprint: '1'.repeat(64) }));
    database.upsert(makeAsset('clip-2', { fingerprint: '2'.repeat(64) }));

    const unconfigured = new VisionTaggingQueue({
      database,
      ffmpegPath: () => undefined,
      createModel: () => undefined,
      onProgress: () => {}
    });
    expect(() => unconfigured.enqueue({ ids: ['clip-1'] })).toThrow(/创作设置/);

    let cancelTrigger: (() => void) | undefined;
    const slowModel = mockModel(async (_sys, _data, signal) => {
      await new Promise((_resolve, reject) => {
        if (signal?.aborted) { reject(signal.reason); return; }
        signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
        queueMicrotask(() => cancelTrigger?.());
      });
      return {};
    });
    const cancellable = new VisionTaggingQueue({
      database,
      ffmpegPath: () => undefined,
      createModel: () => ({ model: slowModel, modelId: 'local:test', concurrency: 1 }),
      onProgress: () => {},
      imageBuilder: async () => 'data:image/jpeg;base64,MOCK'
    });
    cancelTrigger = () => cancellable.cancel();
    cancellable.enqueue({ ids: ['clip-1', 'clip-2'] });
    await cancellable.waitIdle();
    expect(cancellable.status().running).toBe(false);
    expect(slowModel.dispose).toHaveBeenCalled();

    // Immediately re-enqueueing while an in-flight model call is cancelling must NOT drop the newly queued asset.
    let firstAborted = false;
    let modelCalls = 0;
    const raceQueue = new VisionTaggingQueue({
      database,
      ffmpegPath: () => undefined,
      createModel: () => {
        const idx = ++modelCalls;
        return {
          model: mockModel(async (_sys, _data, signal) => {
            if (idx === 1) {
              await new Promise((_resolve, reject) => {
                signal?.addEventListener('abort', () => { firstAborted = true; reject(signal.reason); }, { once: true });
                queueMicrotask(() => {
                  raceQueue.cancel();
                  raceQueue.enqueue({ ids: ['clip-2'] });
                });
              });
              return {};
            }
            return { description: '重新排队后成功识别的画面。', tags: ['重排成功'] };
          }),
          modelId: `test-vlm-${idx}`,
          concurrency: 1
        };
      },
      onProgress: () => {},
      imageBuilder: async () => 'data:image/jpeg;base64,MOCK'
    });
    raceQueue.enqueue({ ids: ['clip-1'] });
    await raceQueue.waitIdle();
    // Wait for the chained second loop if it started during microtask.
    await raceQueue.waitIdle();
    expect(firstAborted).toBe(true);
    expect(database.byId('clip-2')?.visualDescription).toBe('重新排队后成功识别的画面。');
    expect(database.byId('clip-2')?.visualTags).toEqual(['重排成功']);
    database.close();
  });
});
