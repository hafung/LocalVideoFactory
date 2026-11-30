import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect, it } from 'vitest';
import { isStreamableMedia, mediaMimeType, streamMediaFile } from './stream.js';

it('detects streamable video and audio files and excludes non-media assets', () => {
  expect(isStreamableMedia('/tmp/visual-1.mp4')).toBe(true);
  expect(isStreamableMedia('/tmp/narration.wav')).toBe(true);
  expect(mediaMimeType('/tmp/clip.webm')).toBe('video/webm');
  expect(mediaMimeType('/tmp/bgm.mp3')).toBe('audio/mpeg');
  expect(isStreamableMedia('/tmp/index.html')).toBe(false);
  expect(isStreamableMedia('/tmp/thumb.jpg')).toBe(false);
});

it('serves HTTP 206 byte ranges and Accept-Ranges for video and audio replay/seeking', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'voxweave-media-stream-'));
  try {
    const file = path.join(dir, 'visual-1.mp4');
    await writeFile(file, 'abcdefghij');

    const openEnded = await streamMediaFile(pathToFileURL(file),
      new Request('voxweave-preview://test/assets/visual-1.mp4', { headers: { Range: 'bytes=0-' } }));
    expect(openEnded.status).toBe(206);
    expect(openEnded.headers.get('accept-ranges')).toBe('bytes');
    expect(openEnded.headers.get('content-type')).toBe('video/mp4');
    expect(openEnded.headers.get('content-range')).toBe('bytes 0-9/10');
    expect(await openEnded.text()).toBe('abcdefghij');

    const full = await streamMediaFile(file, new Request('voxweave-preview://test/assets/visual-1.mp4'));
    expect(full.status).toBe(200);
    expect(full.headers.get('accept-ranges')).toBe('bytes');
    expect(full.headers.get('content-length')).toBe('10');
    expect(await full.text()).toBe('abcdefghij');

    const head = await streamMediaFile(file, new Request('voxweave-preview://test/assets/visual-1.mp4', { method: 'HEAD' }));
    expect(head.status).toBe(200);
    expect(head.body).toBeNull();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
