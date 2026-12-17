import { spawn, type ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { access, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDraftEditPlan } from '../shared/edit-plan.js';
import { DEFAULT_NARRATION_SEED } from '../shared/prosody.js';
import type { SynthesisRequest } from '../shared/types.js';
import { NarrationService } from './composition/narration.js';
import { QwenNarrationSynthesizer } from './composition/qwen-narration.js';
import { WavMediaProbe } from './media/probe.js';
import { QwenEngine } from './engine.js';

vi.mock('node:child_process', async importOriginal => ({
  ...await importOriginal<typeof import('node:child_process')>(), spawn: vi.fn()
}));

let root: string;
let engine: QwenEngine;
let request: SynthesisRequest;

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'voxweave-engine-'));
  await writeFile(path.join(root, 'engine.exe'), '');
  await writeFile(path.join(root, 'model.safetensors'), '');
  await writeFile(path.join(root, 'config.json'), JSON.stringify({
    tts_model_type: 'custom_voice', talker_config: { hidden_size: 2048 }
  }));
  engine = new QwenEngine({ enginePath: path.join(root, 'engine.exe'), modelDir: root });
  request = { text: '第一段。\n\n第二段。', outputPath: path.join(root, 'output.wav'),
    language: 'Chinese', speaker: 'vivian', temperature: .5, topK: 50, topP: 1, threads: 4, precision: 'int8' };
  vi.mocked(spawn).mockReset();
  vi.mocked(spawn).mockImplementation((_command, args) => {
    const child = new EventEmitter();
    queueMicrotask(async () => {
      // Produce a short PCM clip so the public synthesis path also composes it.
      const wav = Buffer.alloc(44 + 4800);
      wav.write('RIFF'); wav.writeUInt32LE(wav.length - 8, 4); wav.write('WAVE', 8);
      wav.write('fmt ', 12); wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20);
      wav.writeUInt16LE(1, 22); wav.writeUInt32LE(24000, 24); wav.writeUInt32LE(48000, 28);
      wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34);
      wav.write('data', 36); wav.writeUInt32LE(4800, 40);
      await writeFile(args![args!.indexOf('-o') + 1], wav);
      child.emit('exit', 0);
    });
    return child as ChildProcess;
  });
});
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

const argument = (args: readonly string[], flag: string) => args[args.indexOf(flag) + 1];

describe('automatic narration engine requests', () => {
  const voice = { language: 'Chinese', temperature: .5, topK: 50, topP: 1,
    precision: 'int8' as const, engineVersion: 'test', modelVersion: 'test' };

  it('reads a long Chinese script in one take, preserving punctuation, scene order and cache identity', async () => {
    const script = '等等！这台咖啡机真的值得买吗？' + '在相同条件下，我们记录了每次萃取的时间。'.repeat(18)
      + '\n\n哎呀，你以为这样就结束了吗？';
    const plan = createDraftEditPlan({ id: 'long', script, voiceId: 'vivian' });
    const original = structuredClone(plan.narration.chunks!);
    expect(original.length).toBeGreaterThanOrEqual(3);
    const service = new NarrationService({ cacheDir: path.join(root, 'cache'),
      synthesizer: new QwenNarrationSynthesizer(engine), probe: new WavMediaProbe(), voice });
    const result = await service.generate(plan, path.join(root, 'first'));
    await service.generate(plan, path.join(root, 'second'));
    expect(spawn).toHaveBeenCalledTimes(1);
    const args = vi.mocked(spawn).mock.calls[0][1]!;
    expect(argument(args, '-s')).toBe('vivian');
    expect(args).not.toContain('--instruct');
    expect(argument(args, '--seed')).toBe(String(DEFAULT_NARRATION_SEED));
    expect(argument(args, '--text')).toBe(script.replace('\n\n', ''));
    expect(result.segments[0].sceneIds).toEqual(plan.scenes.map(scene => scene.id));
    expect(plan.narration.chunks).toEqual(original);
  });

  it.each(['vivian', 'serena', 'uncle_fu', 'dylan'])('bounds %s takes and retains pauses between groups', voiceId => {
    const sentence = '文'.repeat(139) + '。';
    const plan = createDraftEditPlan({ id: 'bounded', script: Array(4).fill(sentence).join('\n\n'), voiceId });
    const groups = new QwenNarrationSynthesizer(engine).groupChunks(plan, voice)!;
    expect(groups.map(group => group.text)).toEqual([sentence.repeat(3), sentence]);
    expect(groups.map(group => group.pauseAfterMs)).toEqual([420, 0]);
    expect(groups.flatMap(group => group.sceneIds)).toEqual(plan.scenes.map(scene => scene.id));
  });

  it('respects explicit breaks, unfinished paragraphs, clones and other languages', () => {
    const draft = (script: string, voiceId = 'vivian') => createDraftEditPlan({ id: 'test', script, voiceId });
    const qwen = new QwenNarrationSynthesizer(engine);
    expect(qwen.groupChunks(draft('上半段。收尾[pause:420ms]下一段。'), voice)).toBeUndefined();
    expect(qwen.groupChunks(draft('第一句。[pause:220ms]第二句。'), voice)).toBeUndefined();
    expect(qwen.groupChunks(draft('标题\n\n正文。'), voice)).toHaveLength(2);
    const plan = draft('第一句。\n\n第二句。');
    expect(qwen.groupChunks(plan, { ...voice, language: 'English' })).toBeUndefined();
    expect(qwen.groupChunks(plan, { ...voice, instruct: 'Speak warmly.' })).toBeUndefined();
    expect(qwen.groupChunks(draft(plan.input.script, 'ryan'), voice)).toBeUndefined();
    const clone = new QwenNarrationSynthesizer(engine, new Map([['vivian', 'clone.qvoice']]));
    expect(clone.groupChunks(plan, voice)).toBeUndefined();
  });

  it('reads copied list headings with their items without changing the visible specifications', async () => {
    const script = '设备介绍\n\uF06C特点\n\uF0D8测试：-0.1/0.3Mpa；\n' + '这是一个完整的测试项目；\n'.repeat(18)
      + '\t使用说明\n\uF0D8最后一项。';
    const plan = createDraftEditPlan({ id: 'list', script, voiceId: 'vivian' });
    expect(plan.narration.chunks!.length).toBeGreaterThan(1);
    const groups = new QwenNarrationSynthesizer(engine).groupChunks(plan, voice)!;
    expect(groups).toHaveLength(1);
    expect(groups[0].text).toContain('设备介绍。特点。测试：-0.1/0.3Mpa；');
    expect(groups[0].spokenText).toContain('测试：负零点一、零点三兆帕；');
    expect(groups[0].text).toContain('使用说明。最后一项。');
    expect(plan.scenes.map(scene => scene.script).join('')).not.toMatch(/[\uF06C\uF0D8]/u);
    expect(plan.input.script).toBe(script);
  });

  it('passes the actual previous WAV to the next call, including after a first-group cache hit', async () => {
    const qwen = new QwenNarrationSynthesizer(engine);
    const continuation = vi.spyOn(qwen, 'continuation').mockImplementation(async previous =>
      ({ text: previous.text, audio: await readFile(previous.file) }));
    const first = '甲'.repeat(139) + '。';
    const plan = createDraftEditPlan({ id: 'carry', script: first.repeat(3) + '乙'.repeat(99) + '。', voiceId: 'vivian' });
    const service = new NarrationService({ cacheDir: path.join(root, 'cache'), synthesizer: qwen,
      probe: new WavMediaProbe(), voice });
    await service.generate(plan, path.join(root, 'one'));
    await service.generate(plan, path.join(root, 'two'));
    expect(continuation).toHaveBeenCalledTimes(2);
    expect(spawn).toHaveBeenCalledTimes(2);
    const [a, b] = vi.mocked(spawn).mock.calls.map(([, args]) => args!);
    expect(a).not.toContain('--emo-ref');
    expect(argument(b, '--emo-ref-text')).toBe(first.repeat(3));
    expect(argument(b, '--text')).toBe('乙'.repeat(99) + '。');
    expect(argument(b, '-s')).toBe('vivian');
    expect(b).not.toContain('--ref-audio');
    await expect(access(argument(b, '--emo-ref'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('uses the same seed and speaker across paragraphs without imposing a style instruction', async () => {
    await engine.synthesize(request, () => undefined);
    expect(spawn).toHaveBeenCalledTimes(2);
    for (const [, args] of vi.mocked(spawn).mock.calls) {
      expect(argument(args!, '--seed')).toBe(String(DEFAULT_NARRATION_SEED));
      expect(args).not.toContain('--instruct');
      expect(argument(args!, '-s')).toBe('vivian');
    }
  });

  it('preserves explicit seed and style overrides', async () => {
    await engine.synthesize({ ...request, seed: 7, instruct: 'Speak warmly.' }, () => undefined);
    for (const [, args] of vi.mocked(spawn).mock.calls) {
      expect(argument(args!, '--seed')).toBe('7');
      expect(argument(args!, '--instruct')).toBe('Speak warmly.');
    }
  });

  it('keeps the raw synthesis opt-out free of automatic style and seed defaults', async () => {
    await engine.synthesize({ ...request, automaticProsody: false }, () => undefined);
    expect(spawn).toHaveBeenCalledTimes(1);
    const args = vi.mocked(spawn).mock.calls[0][1]!;
    expect(args).not.toContain('--seed');
    expect(args).not.toContain('--instruct');
  });
});
