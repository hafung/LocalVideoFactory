import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { decodeWav, encodeWav } from '../../shared/wav.js';
import { narrationTail } from './continuation.js';
import { narrationCacheKey } from './narration.js';

let root: string;
let file: string;
const text = '这是前半段的录音。这里开始下一句话。';
const tokens = Array.from(text.replaceAll('。', ''), (text, i) => ({ text, startMs: i * 1000 }));
beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'narration-tail-'));
  file = path.join(root, 'source.wav');
  await writeFile(file, encodeWav({ data: Buffer.alloc(16000 * 48, 1), channels: 1, sampleRate: 24000, bitsPerSample: 16 }));
});
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

describe('narration continuation', () => {
  it('extracts matching audio and text from the previous segment and fingerprints both', async () => {
    const tail = await narrationTail({ text, file }, async () => ({ tokens }));
    expect(tail?.text).toBe('这里开始下一句话。');
    expect(decodeWav(tail!.audio).data.length).toBe(8060 * 48);
    const voice = { language: 'Chinese', temperature: .5, topK: 50, topP: 1,
      precision: 'int8' as const, engineVersion: 'test', modelVersion: 'test' };
    const key = narrationCacheKey('继续。', 'vivian', voice, tail);
    expect(key).not.toBe(narrationCacheKey('继续。', 'vivian', voice));
    expect(key).not.toBe(narrationCacheKey('继续。', 'vivian', voice, { ...tail!, text: '另一句话。' }));
    expect(key).not.toBe(narrationCacheKey('继续。', 'vivian', voice, { ...tail!, audio: Buffer.from('different') }));
  });

  it('does not pair a guessed transcript with a clip or swallow cancellation', async () => {
    expect(await narrationTail({ text, file }, async () => ({ tokens: tokens.slice(0, 8) }))).toBeUndefined();
    const transcribe = vi.fn();
    await expect(narrationTail({ text, file }, transcribe, AbortSignal.abort())).rejects.toMatchObject({ name: 'AbortError' });
    expect(transcribe).not.toHaveBeenCalled();
  });
});
