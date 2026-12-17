import { readFile } from 'node:fs/promises';
import { decodeWav, encodeWav } from '../../shared/wav.js';
import { spokenCharacterCount } from '../../shared/prosody.js';
import { alignTextTokens } from '../alignment/align-text.js';
import type { SenseVoiceProcessResult } from '../alignment/sensevoice-process.js';

export interface SpeechContinuation { audio: Buffer; text: string }
export type TranscribeSpeech = (file: string, signal?: AbortSignal) => Promise<SenseVoiceProcessResult>;

// The acoustic prompt must describe exactly its own audio, not the target
// passage. Prefer a final sentence; accept a clause for long sentences.
export async function narrationTail(
  previous: { file: string; text: string }, transcribe: TranscribeSpeech, signal?: AbortSignal
): Promise<SpeechContinuation | undefined> {
  const audio = await readFile(previous.file, { signal });
  const wav = decodeWav(audio);
  if (wav.sampleRate !== 24000 || wav.channels !== 1 || wav.bitsPerSample !== 16) return;
  const duration = wav.data.length / 48;
  if (duration < 3000 || !/\p{Script=Han}/u.test(previous.text)) return;
  const result = await transcribe(previous.file, signal);
  signal?.throwIfAborted();
  const end = Math.min(duration, result.speechEndMs ?? duration);
  const tokens = alignTextTokens(previous.text, result.tokens, 0, end);
  const reliable = (offset: number) => {
    const tail = tokens.slice(offset);
    return tail.length >= 6 && tail.filter(token => token.source === 'aligned').length >= tail.length * .8
      && tail.slice(-3).some(token => token.source === 'aligned');
  };
  if (duration <= 12000 && reliable(0)) return { audio, text: previous.text };

  for (const boundary of [/[。！？!?；;]/gu, /[，,：:]/gu]) {
    for (const match of previous.text.matchAll(boundary)) {
      const pos = match.index! + 1;
      const offset = spokenCharacterCount(previous.text.slice(0, pos));
      const first = tokens[offset];
      if (!first || first.source !== 'aligned') continue;
      const start = Math.max(0, Math.round(first.startMs) - 60);
      if (duration - start > 12000 || end - start < 3000 || !reliable(offset)) continue;
      return { audio: encodeWav({ ...wav, data: wav.data.subarray(start * 48) }), text: previous.text.slice(pos).trim() };
    }
  }
}
