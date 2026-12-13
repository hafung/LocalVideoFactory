import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { verifySenseVoiceResources } from './sensevoice.js';
import { createSenseVoiceSession } from './sensevoice-process.js';

const temporary: string[] = [];
afterEach(async () => Promise.all(temporary.splice(0).map(item => rm(item, { recursive: true, force: true }))));

describe('SenseVoice resource closure', () => {
  it('rejects a manifest whose required model files are missing', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'voxweave-sensevoice-')); temporary.push(root);
    await writeFile(path.join(root, 'manifest.json'), JSON.stringify({
      version: 'test', source: 'https://example.com/model', license: 'Apache-2.0',
      files: { model: { path: 'model.onnx' }, tokens: { path: 'tokens.txt' }, sileroVad: { path: 'silero.onnx' } }
    }));
    await expect(verifySenseVoiceResources(root)).rejects.toThrow();
  });

  it('accepts a complete pinned manifest', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'voxweave-sensevoice-')); temporary.push(root);
    await Promise.all(['model.onnx', 'tokens.txt', 'silero.onnx'].map(file => writeFile(path.join(root, file), file)));
    await writeFile(path.join(root, 'manifest.json'), JSON.stringify({
      version: 'test-v1', source: 'https://example.com/model', license: 'Apache-2.0',
      files: { model: { path: 'model.onnx' }, tokens: { path: 'tokens.txt' }, sileroVad: { path: 'silero.onnx' } }
    }));
    expect(await verifySenseVoiceResources(root)).toMatchObject({ version: 'test-v1' });
  });

  it('reuses a single persistent SenseVoice worker process across multiple transcription calls', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'voxweave-sensevoice-session-')); temporary.push(root);
    const mockWorker = path.join(root, 'mock-worker.mjs');
    await writeFile(mockWorker, `
      let count = 0;
      process.on('message', msg => {
        if (msg.shutdown) process.exit(0);
        count++;
        process.send({
          id: msg.id,
          result: {
            tokens: [{ text: 'pid-' + process.pid + '-call-' + count, startMs: 0, endMs: 500 }],
            speechSegments: [{ startMs: 0, endMs: 500 }],
            speechEndMs: 500
          }
        });
      });
      process.send({ ready: true });
    `, 'utf8');

    const session = createSenseVoiceSession(root, process.execPath, mockWorker);
    try {
      const first = await session.transcribe('/fake-1.wav', undefined, true);
      const second = await session.transcribe('/fake-2.wav', undefined, true);
      const pid1 = first.tokens[0].text.split('-call-')[0];
      const pid2 = second.tokens[0].text.split('-call-')[0];
      expect(pid1).toBe(pid2);
      expect(first.tokens[0].text).toContain('-call-1');
      expect(second.tokens[0].text).toContain('-call-2');
    } finally {
      session.close();
    }
  });
});
