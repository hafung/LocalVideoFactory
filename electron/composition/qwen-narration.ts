import { narrationTail, type TranscribeSpeech } from './continuation.js';
import type { QwenEngine } from '../engine.js';
import type { EditPlan } from '../../shared/edit-plan.js';
import { stripWordListMarkers } from '../../shared/prosody.js';
import { parseMarkedText } from '../../shared/markup.js';
import type { SynthesisRequest } from '../../shared/types.js';
import type { NarrationChunks, NarrationSynthesizer, NarrationVoiceOptions, SegmentSynthesisInput } from './narration.js';

const chinesePresets = new Set(['vivian', 'serena', 'uncle_fu', 'dylan']);
// Bound the time until the first result and the size of an ASR alignment job.
// The 431-character regression script fits in one generation.
const maxGroupCharacters = 440;

// Read paired decimal pressure values as two values, without inferring a range.
// Keep case-sensitive prefixes distinct (mPa is not MPa).
function spokenListText(text: string): string {
  const decimal = (value: string) => value.replace(/[-−]/gu, '负').replace(/\+/gu, '正')
    .replace(/\./gu, '点').replace(/\d/gu, digit => '零一二三四五六七八九'[Number(digit)]);
  return text
    .replace(/\b[A-Z]{2,6}-[A-Z]\b/gu, code => code.replace('-', '').split('').join(' '))
    .replace(/(?<![\d.])([-+−]?\d\.\d+)\/([-+−]?\d\.\d+)\s*M[Pp]a\b/gu,
      (_, first, second) => decimal(first) + '、' + decimal(second) + '兆帕')
    .replace(/(?<=\p{Script=Han})\/(?=\p{Script=Han}{1,8}[：:])/gu, '、');
}

export class QwenNarrationSynthesizer implements NarrationSynthesizer {
  constructor(private readonly engine: QwenEngine, private readonly voicePaths: ReadonlyMap<string, string> = new Map(),
    private readonly transcribe?: TranscribeSpeech) {}

  async continuation(previous: { file: string; text: string; spokenText?: string }, signal?: AbortSignal) {
    if (!this.transcribe) return;
    try {
      const tail = await narrationTail(previous, this.transcribe, signal);
      if (tail && previous.spokenText) tail.text = spokenListText(tail.text);
      return tail;
    } catch (error) {
      signal?.throwIfAborted();
      if (error instanceof Error && error.name === 'AbortError') throw error;
      // An unavailable recognizer must not prevent independent synthesis.
      return undefined;
    }
  }

  groupChunks(plan: EditPlan, voice: NarrationVoiceOptions): NarrationChunks | undefined {
    const { voiceId, chunks } = plan.narration;
    if (!chunks || voice.language !== 'Chinese' || voice.instruct ||
        !chinesePresets.has(voiceId) || this.voicePaths.has(voiceId)) return;
    // Pause tags can specify the same durations as automatic breaks.
    if (parseMarkedText(plan.input.script).some(segment => segment.kind === 'pause')) return;

    const script = plan.input.script;
    const list = stripWordListMarkers(script) !== script || /^[ ]*\t+\S/mu.test(script);
    const groups: NarrationChunks = [];
    for (const original of chunks) {
      // A list heading on a line of its own needs a spoken boundary even
      // when the 160-character planner happens to end a chunk there.
      const chunk = { ...original, sceneIds: [...original.sceneIds] };
      if (list) {
        chunk.text = chunk.text.split(/\r?\n/u).map(line => line.trim()).filter(Boolean)
          .map(line => /[。！？!?；;：:，,、.]$/u.test(line) ? line : line + '。').join('');
      }
      const previous = groups.at(-1);
      // Keep paragraph breaks when punctuation alone wouldn't mark the end.
      // Do not concatenate fragments of a hard-split sentence or Latin words.
      if (previous && !chunk.pauseBeforeMs && /[。！？!?；;][”’」』）]*$/u.test(previous.text) &&
          /\p{Script=Han}/u.test(previous.text) && /\p{Script=Han}/u.test(chunk.text) &&
          Array.from(previous.text + chunk.text).length <= maxGroupCharacters) {
        previous.text += chunk.text;
        previous.sceneIds.push(...chunk.sceneIds);
        previous.pauseAfterMs = chunk.pauseAfterMs;
      } else {
        groups.push(chunk);
      }
    }
    if (list) {
      for (const group of groups) group.spokenText = spokenListText(group.text);
    }
    return groups;
  }

  async synthesize(input: SegmentSynthesisInput): Promise<void> {
    if (input.signal?.aborted) throw new DOMException('旁白生成已取消', 'AbortError');
    const onAbort = () => this.engine.cancel();
    input.signal?.addEventListener('abort', onAbort, { once: true });
    try {
      const request: SynthesisRequest = {
        text: input.text,
        outputPath: input.outputPath,
        outputFormat: 'wav',
        language: input.language as SynthesisRequest['language'],
        speaker: this.voicePaths.has(input.voiceId) ? undefined : input.voiceId,
        voicePath: this.voicePaths.get(input.voiceId),
        temperature: input.temperature,
        topK: input.topK,
        topP: input.topP,
        seed: input.seed,
        threads: 4,
        precision: input.precision,
        automaticProsody: false,
        instruct: input.instruct
      };
      await this.engine.synthesize(request, () => undefined, input.continuation);
    } finally {
      input.signal?.removeEventListener('abort', onAbort);
    }
  }
}
