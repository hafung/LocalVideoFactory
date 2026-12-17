import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const option = (name, fallback) => {
  const index = process.argv.indexOf(name);
  return index < 0 ? fallback : process.argv[index + 1];
};
const root = path.resolve(import.meta.dirname, '..');
const load = file => import(pathToFileURL(path.join(root, 'dist-electron', file)).href);
const { QwenEngine } = await load('electron/engine.js');
const { NarrationService } = await load('electron/composition/narration.js');
const { QwenNarrationSynthesizer } = await load('electron/composition/qwen-narration.js');
const { decodeWav, encodeWav } = await load('shared/wav.js');
const { WavMediaProbe } = await load('electron/media/probe.js');
const { createDraftEditPlan } = await load('shared/edit-plan.js');
const { DEFAULT_NARRATION_SEED, spokenCharacterCount, stripWordListMarkers } = await load('shared/prosody.js');
const { alignNarration, senseVoiceNarrationTranscriber } = await load('electron/alignment/narration.js');
const { describeTtsModel } = await load('electron/tts-model.js');
const resources = path.resolve(option('--resources', path.join(root, 'resources')));
const output = path.resolve(option('--output', path.join(root, '.windows-smoke', 'narration-consistency')));
const textFile = option('--text-file');
const script = textFile ? await readFile(textFile, 'utf8')
  : [
    '等等，先别急着下单！这台咖啡机真的值得买吗？我们今天就把它拆开，从最容易忽略的地方开始看。',
    '根据测试记录，在相同的水温和研磨条件下，连续三次萃取的时间相差不到两秒，出液量也比较稳定。',
    '哎呀，你以为这样就结束了吗？才没有呢！等你把旁边这个小盖子打开，就知道为什么要多留一步了。'
  ].join('\n\n');
const voices = option('--voices', 'vivian').split(',');
const modes = option('--modes', 'before,after').split(',');
assert.ok(modes.length && modes.every(mode => ['legacy', 'before', 'after'].includes(mode)), 'Expected --modes legacy,before,after');
const modelDir = path.join(resources, 'models', 'qwen3-tts-1.7b-customvoice');
const model = await describeTtsModel(modelDir);
const probe = new WavMediaProbe();
const engine = new QwenEngine({ enginePath: path.join(resources, 'engine', 'qwen_tts.exe'), modelDir,
  ffmpegPath: path.join(resources, 'ffmpeg', 'ffmpeg.exe') });
// Rough pitch diagnostic for Vivian's 24 kHz mono output. Compare segment
// medians, not individual tones. This cannot identify a speaker or rate quality.
function medianPitchHz(wav) {
  assert.ok(wav.sampleRate === 24000 && wav.channels === 1 && wav.bitsPerSample === 16);
  const pcm = new Int16Array(wav.data.buffer, wav.data.byteOffset, wav.data.length / 2);
  const pitches = [];
  // 30 ms windows every 20 ms. Prefer the first strong autocorrelation peak
  // over its multiples, ignoring quiet or weakly periodic frames.
  for (let start = 0; start + 1200 < pcm.length; start += 480) {
    let energy = 0;
    for (let i = start; i < start + 720; i += 3) energy += pcm[i] ** 2;
    if (energy < 240 * 300 ** 2) continue;
    let best = .61, period = 0;
    for (let lag = 55; lag <= 222; lag++) {
      let product = 0, delayedEnergy = 0;
      for (let i = start; i < start + 720; i += 3) {
        product += pcm[i] * pcm[i + lag];
        delayedEnergy += pcm[i + lag] ** 2;
      }
      const score = product / Math.sqrt(energy * delayedEnergy) - lag * .00065;
      if (score > best) { best = score; period = lag; }
    }
    if (period) pitches.push(Math.round(wav.sampleRate / period));
  }
  return pitches.sort((a, b) => a - b)[Math.floor(pitches.length / 2)] ?? null;
}

// Optional because the Base speaker encoder adds a model load per segment.
// Compare both adjacent transitions and later segments against the first one.
async function speakerSimilarities(segments, temp) {
  const profile = path.join(temp, 'speaker.qvoice');
  const cosine = (a, b) => a.reduce((sum, x, i) => sum + x * b[i], 0) / (Math.hypot(...a) * Math.hypot(...b));
  const scores = [];
  let first, previous;
  for (const segment of segments) {
    await engine.createVoiceProfile(segment.audioPath, path.join(resources, 'models', 'qwen3-tts-1.7b-base'), profile);
    const bytes = await readFile(profile);
    const vector = Array.from({ length: 2048 }, (_, i) => bytes.readFloatLE(12 + i * 4));
    if (previous) scores.push({ id: segment.id, startMs: segment.startMs,
      vsFirst: cosine(first, vector), vsPrevious: cosine(previous, vector) });
    first ??= vector;
    previous = vector;
  }
  return scores;
}

const legacyInstruction = 'Read the text naturally and expressively. Let its meaning guide your emotion, emphasis, speaking pace, and pauses. Keep the expression appropriate and restrained, with clear pronunciation. Read every word as written; do not add words or read these instructions aloud.';
await mkdir(output, { recursive: true });
const measurements = [];
for (const voiceId of voices) {
  for (const mode of modes) {
    const workspace = path.join(output, voiceId, mode);
    const cacheDir = await mkdtemp(path.join(output, '.cache-'));
    // Previously every newline started a separate engine process. Blank lines
    // reproduce that grouping with the current planner, including its pauses.
    const plan = createDraftEditPlan({ id: `${voiceId}-${mode}`, voiceId,
      script: mode === 'legacy' ? script.replace(/\r?\n+/gu, '\n\n') : script });
    const voice = { language: 'Chinese', temperature: .5, topK: 50, topP: 1,
      seed: DEFAULT_NARRATION_SEED, precision: 'int8', engineVersion: 'qwen3-tts-c-v0.2.1',
      modelVersion: model.identity, instruct: mode === 'legacy' ? legacyInstruction
        : mode !== 'after' ? undefined
        : option('--instruct') === 'none' ? undefined : option('--instruct') };
    const transcribe = senseVoiceNarrationTranscriber(path.join(resources, 'models', 'sensevoice-small'));
    const qwen = new QwenNarrationSynthesizer(engine, undefined, transcribe);
    const synthesizer = mode === 'after' ? qwen : { synthesize: input => qwen.synthesize(input) };
    const start = performance.now();
    let narration, synthesisMs;
    try {
      narration = await new NarrationService({ cacheDir, probe, voice, synthesizer }).generate(plan, workspace, undefined,
        event => console.log(`${voiceId}/${mode}: ${event.message}`));
      synthesisMs = Math.round(performance.now() - start);
    } finally { await rm(cacheDir, { recursive: true, force: true }); }
    const warnings = [];
    const aligned = await alignNarration(narration, plan.scenes,
      transcribe,
      undefined, message => warnings.push(message));
    const tokens = aligned.captions.flatMap(cue => cue.tokens);
    const lexical = text => text.replace(/[\p{P}\p{S}\s]/gu, '');
    assert.equal(lexical(tokens.map(token => token.text).join('')), lexical(stripWordListMarkers(script)));
    const alignedRatio = tokens.filter(token => token.source === 'aligned').length / Math.max(1, tokens.length);
    const scenes = plan.scenes.map(scene => {
      const timing = aligned.sceneTimings.find(item => item.id === scene.id);
      return { text: scene.script, ...timing,
        charactersPerSecond: timing ? Number((spokenCharacterCount(scene.script) * 1000 / (timing.endMs - timing.startMs)).toFixed(2)) : undefined };
    });
    // Compare the same original text ranges even when one engine request
    // covers several of them. Never infer a boundary from character counts.
    const segmentPitchHz = [];
    let speakerCosines;
    const scoreSpeakers = process.argv.includes('--speaker-scores');
    if (voiceId === 'vivian' || scoreSpeakers) {
      const wav = decodeWav(await readFile(narration.audioPath));
      const starts = new Map(aligned.sceneTimings.map(scene => [scene.id, scene.startMs]));
      const groups = plan.narration.chunks;
      const temp = await mkdtemp(path.join(output, '.scores-'));
      try {
        const clips = [];
        for (const [i, group] of groups.entries()) {
          const startMs = starts.get(group.sceneIds[0]);
          const endMs = i + 1 < groups.length ? starts.get(groups[i + 1].sceneIds[0]) : narration.durationMs;
          assert.ok(startMs !== undefined && endMs > startMs, 'Missing alignment for ' + group.id);
          const offset = ms => Math.round(ms * wav.sampleRate / 1000) * wav.channels * wav.bitsPerSample / 8;
          const clip = { ...wav, data: wav.data.subarray(offset(startMs), offset(endMs)) };
          if (voiceId === 'vivian') segmentPitchHz.push(medianPitchHz(clip));
          if (scoreSpeakers) {
            const audioPath = path.join(temp, group.id + '.wav');
            await writeFile(audioPath, encodeWav(clip));
            clips.push({ id: group.id, startMs, audioPath });
          }
        }
        if (scoreSpeakers) speakerCosines = await speakerSimilarities(clips, temp);
      } finally { await rm(temp, { recursive: true, force: true }); }
    }
    const measurement = { voiceId, mode, segmentPitchHz, seed: voice.seed, instruct: voice.instruct,
      synthesisMs, speakerCosines, durationMs: narration.durationMs, synthesisGroups: narration.segments.length,
      audioPath: narration.audioPath, alignedRatio, warnings, scenes };
    measurements.push(measurement);
    await writeFile(path.join(workspace, 'report.json'), JSON.stringify({ ...measurement, narration: aligned }, null, 2));
    // Save each result before assertions so failed recognition remains inspectable.
    await writeFile(path.join(output, 'report.json'), JSON.stringify({ script, model: model.identity, measurements }, null, 2));
    assert.ok(alignedRatio >= .8, `Insufficient acoustic alignment for ${voiceId}/${mode}: ${alignedRatio}`);
    console.log(JSON.stringify(measurement));
  }
}
console.log(`Comparison audio and timing reports: ${output}`);
