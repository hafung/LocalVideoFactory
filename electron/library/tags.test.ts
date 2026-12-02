import { describe, expect, it } from 'vitest';
import { MediaAssetSchema } from '../../shared/library.js';
import { automaticTags, refreshedAutomaticTags } from './tags.js';

describe('retagging downloaded media', () => {
  it.each(['pexels', 'openverse'])('preserves %s provider tags and omits generated filenames', source => {
    const asset = MediaAssetSchema.parse({ id: 'music',
      filePath: '/downloads/openverse-0b2b8bcb-35f4-4a8e-852b-92a50f7c91e8.mp3', fingerprint: 'a'.repeat(64),
      name: 'Piano music', type: 'audio', hasAudio: true, tags: [], autoTags: ['ambient', 'relaxing', source, '12345'],
      license: { source, status: 'licensed' }, createdAt: '2026-10-28T00:00:00.000Z' });
    const tags = refreshedAutomaticTags(asset);
    expect(tags).toEqual(expect.arrayContaining(['钢琴', '音频', 'ambient', 'relaxing']));
    expect(tags).not.toContain(source);
    expect(tags).not.toContain('12345');
    expect(tags.join(' ')).not.toContain('0b2b8bcb');
  });

  it('filters meaningless camera/folder codes like kf2537 and IMG2026 while keeping semantic folder names', () => {
    const noisy = automaticTags({
      filePath: 'D:/素材/kf2537/IMG_20261202.mp4',
      type: 'video',
      width: 1080,
      height: 1920,
      durationMs: 4000,
      transcript: ''
    });
    expect(noisy).not.toContain('kf2537');
    expect(noisy).not.toContain('img');
    expect(noisy).not.toContain('20261202');
    expect(noisy).toEqual(expect.arrayContaining(['视频', '竖屏', '高清']));

    const semantic = automaticTags({
      filePath: 'D:/咖啡拉花/手冲特写.mp4',
      type: 'video',
      width: 1920,
      height: 1080,
      durationMs: 4000,
      transcript: ''
    });
    expect(semantic).toEqual(expect.arrayContaining(['咖啡拉花', '手冲特写', '咖啡', 'coffee', '视频', '横屏', '高清']));
  });
});
