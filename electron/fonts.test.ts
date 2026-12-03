import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { isValidFontBuffer, VideoFontStore } from './fonts.js';

function fakeTtfBuffer(tag = 'test'): Buffer {
  const buf = Buffer.alloc(64);
  buf[0] = 0x00; buf[1] = 0x01; buf[2] = 0x00; buf[3] = 0x00;
  buf.write(tag, 8, 'ascii');
  return buf;
}

describe('VideoFontStore', () => {
  it('validates font magic bytes and rejects HTML error pages', () => {
    expect(isValidFontBuffer(fakeTtfBuffer())).toBe(true);
    expect(isValidFontBuffer(Buffer.from('OTTO0123456789abcdef'))).toBe(true);
    expect(isValidFontBuffer(Buffer.from('<html>404 Not Found</html>'))).toBe(false);
  });

  it('imports a local TTF font, resolves it with file path, and removes it cleanly', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'voxweave-fonts-'));
    try {
      const sample = path.join(dir, 'MyBrand_Heavy.ttf');
      await writeFile(sample, fakeTtfBuffer('brand'));
      const store = new VideoFontStore(path.join(dir, 'store'));

      const { font, list } = await store.importLocal(sample);
      expect(font.category).toBe('custom');
      expect(font.name).toBe('MyBrand Heavy');
      expect(list.some(item => item.id === font.id)).toBe(true);

      const resolved = store.resolveSync(font.id);
      expect(resolved.fontFilePath).toBeTruthy();
      expect(resolved.fontFormat).toBe('truetype');
      expect(resolved.cssFontFamily).toContain('VoxVideoFont');

      const afterRemove = await store.remove(font.id);
      expect(afterRemove.some(item => item.id === font.id)).toBe(false);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('downloads an OFL font via fetcher and upgrades its companion preset automatically', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'voxweave-fonts-ofl-'));
    try {
      const store = new VideoFontStore(path.join(dir, 'store'));
      const mockFetch = (async () => new Response(new Uint8Array(fakeTtfBuffer('wenkai')), { status: 200 })) as unknown as typeof fetch;

      const list = await store.downloadOfl('lxgw-wenkai', mockFetch);
      expect(list.find(item => item.id === 'lxgw-wenkai')?.installed).toBe(true);

      // The built-in 'handwriting' preset automatically upgrades to the downloaded LXGW WenKai font
      const resolvedPreset = store.resolveSync('handwriting');
      expect(resolvedPreset.fontFilePath).toContain('LXGWWenKai-Bold.ttf');
      expect(resolvedPreset.assFontName).toBe('LXGW WenKai');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
