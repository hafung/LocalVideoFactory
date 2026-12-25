import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createDraftEditPlan, EditPlanSchema } from '../../shared/edit-plan.js';
import { TimelineDocumentSchema } from '../../shared/cli-contract.js';
import { resolveEditPlan } from '../composition/resolver.js';
import { compileFixedTemplate } from '../renderers/template-compiler.js';
import { inspectCliEnvironment, loadDeclarativeTemplatePack } from './runtime.js';
import { runNarrate } from './narrate.js';
import { scaffoldCustomWorkspace } from './scaffold.js';
import { applyHybridEnhancements } from './hybrid.js';
import { validateTarget } from './validate.js';
import { inlineLocalWorkspaceAssets } from './render.js';
import { runBatch } from './batch.js';

const temporary: string[] = [];
afterEach(async () => Promise.all(temporary.splice(0).map(item => rm(item, { recursive: true, force: true }))));

function wav(durationSec = 2): Buffer {
  const byteRate = 48_000; // 24kHz * 16-bit mono
  const dataSize = Math.round(byteRate * durationSec);
  const output = Buffer.alloc(44 + dataSize);
  output.write('RIFF');
  output.writeUInt32LE(output.length - 8, 4);
  output.write('WAVE', 8);
  output.write('fmt ', 12);
  output.writeUInt32LE(16, 16);
  output.writeUInt16LE(1, 20);
  output.writeUInt16LE(1, 22);
  output.writeUInt32LE(24_000, 24);
  output.writeUInt32LE(byteRate, 28);
  output.writeUInt16LE(2, 32);
  output.writeUInt16LE(16, 34);
  output.write('data', 36);
  output.writeUInt32LE(dataSize, 40);
  return output;
}

describe('M4 CLI, Hybrid Custom HTML Scenes & Code-to-Video workflow', () => {
  it('compiles hybrid custom-html scenes (inline, full htmlFile, assets, hideCaptions/Chrome) and template packs', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'voxweave-hybrid-compile-'));
    temporary.push(root);
    const narrationPath = path.join(root, 'narration.wav');
    const logoPath = path.join(root, 'brand-logo.png');
    const htmlFilePath = path.join(root, 'scene2-full.html');
    const packDir = path.join(root, 'brand-pack');
    await mkdir(packDir, { recursive: true });
    await writeFile(narrationPath, wav(4));
    await writeFile(logoPath, Buffer.from('fake-png-bytes'));
    await writeFile(
      htmlFilePath,
      `<!doctype html><html><head><style>.hero-doc{color:#56e3ff}</style></head>
      <body><div class="hero-doc"><img src="{{asset:logo}}"><h1>Full Doc Scene</h1></div>
      <script>tl.fromTo(root.querySelector('h1'),{autoAlpha:0},{autoAlpha:1,duration:0.4},0.1);</script></body></html>`,
      'utf8'
    );
    await writeFile(path.join(packDir, 'style.css'), '.custom-pack-marker{letter-spacing:0.04em}', 'utf8');
    await writeFile(
      path.join(packDir, 'template.json'),
      JSON.stringify({
        schemaVersion: 1,
        id: 'cyber-brand',
        name: '科技品牌包',
        baseTemplate: 'editorial-clean',
        accent: '#56e3ff',
        surface: '#070b14',
        chrome: { hookBanner: true, cornerBadge: true, progressBar: true, progressPosition: 'top' },
        cssFile: './style.css'
      }),
      'utf8'
    );

    const draft = createDraftEditPlan({
      id: 'hybrid-test',
      script: '第一句开场爆点。第二句深度展示。',
      voiceId: 'vivian',
      aspectRatio: '9:16'
    });
    const resolved = resolveEditPlan(draft, {
      narration: {
        audioPath: narrationPath,
        durationMs: 4000,
        segments: [
          { id: 'scene-001', text: '第一句开场爆点。', startMs: 0, endMs: 2000, audioPath: narrationPath },
          { id: 'scene-002', text: '第二句深度展示。', startMs: 2000, endMs: 4000, audioPath: narrationPath }
        ]
      }
    });

    const hybridPlan = EditPlanSchema.parse({
      ...resolved,
      scenes: [
        {
          ...resolved.scenes[0],
          visual: {
            ...resolved.scenes[0].visual,
            type: 'custom-html',
            customHtml: {
              html: '<div class="stat-slam" data-reveal="0">10x</div>',
              css: '.stat-slam{font-size:140px}',
              script: 'tl.fromTo(root.querySelector(".stat-slam"),{scale:0.8},{scale:1,duration:0.4},0.05);',
              hideCaptions: true,
              hideChrome: true
            }
          }
        },
        {
          ...resolved.scenes[1],
          visual: {
            ...resolved.scenes[1].visual,
            type: 'custom-html',
            customHtml: {
              htmlFile: './scene2-full.html',
              assets: { logo: './brand-logo.png' }
            }
          }
        }
      ]
    });

    const loadedPack = await loadDeclarativeTemplatePack(packDir);
    const previewDir = path.join(root, 'preview');
    const compiled = await compileFixedTemplate(hybridPlan, previewDir, undefined, undefined, {
      baseDir: root,
      templatePack: loadedPack.pack
    });
    const html = await readFile(compiled.entryUrl, 'utf8');

    expect(html).toContain('id="custom-layer"');
    expect(html).toContain('data-composition-id="voxweave-custom"');
    expect(html).toContain('window.__timelines["voxweave-custom"]');
    expect(html).toContain('window.__voxweaveScenes=');
    expect(html).toContain('class="stat-slam"');
    expect(html).toContain('Full Doc Scene');
    expect(html).toContain('./assets/custom-1-logo.png');
    expect(existsSync(path.join(previewDir, 'assets', 'custom-1-logo.png'))).toBe(true);
    expect(html).toContain('.custom-pack-marker');
    expect(html).toContain('--accent:#56e3ff');
    expect(html).toContain('tl.set("#caption-layer",{autoAlpha:0},w.start)');
    expect(html).toContain('tl.set("#chrome-layer",{autoAlpha:0},w.start)');
  });

  it('runs narrate -> scaffold -> validate end-to-end with existing audio', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'voxweave-narrate-scaffold-'));
    temporary.push(root);
    const inputAudio = path.join(root, 'voice.wav');
    await writeFile(inputAudio, wav(4));

    const jobDir = path.join(root, 'job');
    const narrate = await runNarrate({
      script: '三秒看懂代码生成视频。时间轴精准到毫秒。',
      outDir: jobDir,
      existingAudioPath: inputAudio,
      skipAlignment: true,
      aspectRatio: '16:9',
      env: { userDataDir: path.join(root, 'userdata') }
    });

    expect(existsSync(narrate.audioPath)).toBe(true);
    expect(existsSync(narrate.timelinePath)).toBe(true);
    expect(existsSync(narrate.editPlanPath)).toBe(true);
    expect(existsSync(narrate.srtPath)).toBe(true);
    expect(existsSync(narrate.assPath)).toBe(true);

    const parsedTimeline = TimelineDocumentSchema.parse(JSON.parse(await readFile(narrate.timelinePath, 'utf8')));
    expect(parsedTimeline.durationMs).toBe(4000);
    expect(parsedTimeline.canvas).toEqual({ width: 1920, height: 1080, fps: 30 });
    expect(parsedTimeline.scenes.length).toBeGreaterThanOrEqual(2);
    expect(parsedTimeline.cues.length).toBeGreaterThanOrEqual(1);
    expect(parsedTimeline.cues[0].words.length).toBeGreaterThan(0);

    const studioDir = path.join(root, 'studio');
    const scaffolded = await scaffoldCustomWorkspace({
      outDir: studioDir,
      timelinePath: narrate.timelinePath,
      preset: 'tech-showcase',
      title: 'FrameSkiff Demo'
    });

    expect(existsSync(scaffolded.indexPath)).toBe(true);
    expect(existsSync(path.join(studioDir, 'hyperframe.runtime.iife.js'))).toBe(true);
    expect(existsSync(path.join(studioDir, 'gsap.min.js'))).toBe(true);
    expect(existsSync(path.join(studioDir, 'assets', 'narration.wav'))).toBe(true);

    const validation = await validateTarget({ target: studioDir, runtimeCheck: false });
    expect(validation.ok).toBe(true);
    expect(validation.errors).toEqual([]);
    expect(validation.width).toBe(1920);
    expect(validation.height).toBe(1080);
    expect(validation.hasAudio).toBe(true);

    const inlined = await inlineLocalWorkspaceAssets(await readFile(scaffolded.indexPath, 'utf8'), studioDir);
    expect(inlined).toContain('data-inlined-from="./styles.css"');
    expect(inlined).toContain('data-inlined-from="./scene.js"');
    expect(inlined).toContain('src="./gsap.min.js"');
    expect(inlined).toContain('src="./hyperframe.runtime.iife.js"');
  });

  it('injects hybrid custom scenes and matches local media directory onto remaining scenes', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'voxweave-inject-'));
    temporary.push(root);
    const inputAudio = path.join(root, 'voice.wav');
    const mediaDir = path.join(root, 'clips');
    await mkdir(mediaDir, { recursive: true });
    await writeFile(inputAudio, wav(6));
    await writeFile(path.join(mediaDir, 'product-demo.jpg'), Buffer.from('jpg-1'));
    await writeFile(path.join(mediaDir, 'studio-setup.png'), Buffer.from('png-2'));

    const jobDir = path.join(root, 'job');
    const narrate = await runNarrate({
      script: '开场炸裂动效。展示真实产品画面。最后总结收尾。',
      outDir: jobDir,
      existingAudioPath: inputAudio,
      skipAlignment: true,
      env: { userDataDir: path.join(root, 'userdata') }
    });

    const injected = await applyHybridEnhancements({
      planPath: narrate.editPlanPath,
      patches: [{
        scene: 0,
        customHtml: {
          html: '<div class="hero-card"><h1>BOOM</h1></div>',
          hideCaptions: true
        }
      }],
      mediaDir,
      compilePreview: true
    });

    expect(injected.injectedSceneIds).toEqual([narrate.plan.scenes[0].id]);
    expect(injected.matchedMediaScenes).toBeGreaterThanOrEqual(1);
    expect(injected.plan.scenes[0].visual.type).toBe('custom-html');
    expect(injected.plan.scenes[1].visual.type).toBe('image');
    expect(injected.previewWorkspace).toBeDefined();

    const previewHtml = await readFile(path.join(injected.previewWorkspace!, 'index.html'), 'utf8');
    expect(previewHtml).toContain('class="hero-card"');
    expect(previewHtml).toContain('<img id="visual-');

    const planValidation = await validateTarget({ target: narrate.editPlanPath });
    expect(planValidation.ok).toBe(true);
  });

  it('detects missing assets and path traversal during workspace validation', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'voxweave-validate-bad-'));
    temporary.push(root);
    await writeFile(
      path.join(root, 'index.html'),
      `<!doctype html><html><body><main data-composition-id="bad" data-duration="5" data-width="1080" data-height="1920">
        <img src="./assets/missing.png"><script src="../escape.js"></script>
      </main></body></html>`,
      'utf8'
    );
    const report = await validateTarget({ target: root });
    expect(report.ok).toBe(false);
    expect(report.errors.some(err => err.includes('missing.png'))).toBe(true);
    expect(report.errors.some(err => err.includes('../escape.js'))).toBe(true);
  });

  it('runs batch manifest with hybrid scenes and isolates per-job failures', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'voxweave-batch-'));
    temporary.push(root);
    const audio = path.join(root, 'voice.wav');
    await writeFile(audio, wav(3));
    const manifestPath = path.join(root, 'batch.json');
    await writeFile(
      manifestPath,
      JSON.stringify({
        schemaVersion: 1,
        defaults: { aspectRatio: '9:16', skipRender: true },
        jobs: [
          {
            id: 'angle-a',
            script: '切入点一：速度极快。本地离线运行。',
            audioPath: './voice.wav',
            customScenes: [{ scene: 0, customHtml: { html: '<div>Angle A Hook</div>' } }]
          },
          {
            id: 'angle-broken',
            scriptFile: './does-not-exist.txt',
            audioPath: './voice.wav'
          },
          {
            id: 'angle-b',
            script: '切入点二：隐私完全本地。',
            audioPath: './voice.wav'
          }
        ]
      }),
      'utf8'
    );

    const outDir = path.join(root, 'batch-out');
    const report = await runBatch({
      manifestPath,
      outDir,
      skipAlignment: true,
      env: { userDataDir: path.join(root, 'userdata') }
    });

    expect(report.total).toBe(3);
    expect(report.succeeded).toBe(2);
    expect(report.failed).toBe(1);
    expect(report.results[0].ok).toBe(true);
    expect(report.results[0].injectedScenes).toBe(1);
    expect(report.results[1].ok).toBe(false);
    expect(report.results[2].ok).toBe(true);
    expect(existsSync(path.join(outDir, 'batch-report.json'))).toBe(true);
  });

  it('reports bundled frameskiff-video skill and environment metadata in doctor', async () => {
    const doctor = await inspectCliEnvironment('0.7.0');
    expect(doctor.capabilities.skillBundled).toBe(true);
    expect(doctor.paths.skillDir).toBeDefined();
    expect(existsSync(path.join(doctor.paths.skillDir!, 'SKILL.md'))).toBe(true);
    expect(doctor.voices.length).toBeGreaterThanOrEqual(4);
    expect(doctor.templates.length).toBeGreaterThanOrEqual(6);
  });

  it('rejects --system-tts cleanly when macOS say binary is unavailable', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'voxweave-systts-'));
    temporary.push(root);
    await expect(runNarrate({
      script: '测试系统语音提示。',
      outDir: path.join(root, 'job'),
      systemTts: true,
      skipAlignment: true,
      env: { systemTtsPath: '', userDataDir: path.join(root, 'userdata') }
    })).rejects.toThrow(/macOS/u);
  });
});
