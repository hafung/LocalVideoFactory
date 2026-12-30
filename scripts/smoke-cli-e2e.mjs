#!/usr/bin/env node
/**
 * Cross-platform end-to-end CLI smoke test (macOS / Linux / Windows).
 * Exercises the full Agent-First Code-to-Video & Hybrid Mode pipeline:
 *   doctor -> narrate -> scaffold -> validate --runtime -> snapshot -> render
 *   + hybrid inject -> snapshot -> render
 *
 * Requires built `dist-electron/` plus system/bundled FFmpeg and Chrome/Chromium.
 */
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { copyFile, mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const cliEntry = path.join(repoRoot, 'dist-electron', 'cli', 'voxweave.js');

function parseArgs(argv) {
  const args = { artifactsDir: undefined, keepTemp: false, testSystemTts: false };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--artifacts-dir' && argv[i + 1]) {
      args.artifactsDir = path.resolve(argv[++i]);
    } else if (argv[i] === '--keep-temp') {
      args.keepTemp = true;
    } else if (argv[i] === '--test-system-tts') {
      args.testSystemTts = true;
    }
  }
  return args;
}

function createToneWav(durationSec = 2.6, sampleRate = 24_000, freqHz = 330) {
  const samples = Math.round(sampleRate * durationSec);
  const dataSize = samples * 2;
  const buf = Buffer.alloc(44 + dataSize);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(buf.length - 8, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(dataSize, 40);
  for (let i = 0; i < samples; i++) {
    const fade = Math.min(1, i / 1200, (samples - i) / 1200);
    const val = Math.round(Math.sin((2 * Math.PI * freqHz * i) / sampleRate) * 6000 * fade);
    buf.writeInt16LE(val, 44 + i * 2);
  }
  return buf;
}

async function runCliJson(args) {
  try {
    const { stdout, stderr } = await execFileAsync(process.execPath, [cliEntry, ...args], {
      cwd: repoRoot,
      maxBuffer: 20 * 1024 * 1024,
      timeout: 180_000
    });
    if (stderr.trim()) process.stderr.write(stderr);
    return JSON.parse(stdout);
  } catch (error) {
    if (error && typeof error === 'object') {
      if (error.stdout) process.stderr.write(`[smoke:cli stdout]\n${error.stdout}\n`);
      if (error.stderr) process.stderr.write(`[smoke:cli stderr]\n${error.stderr}\n`);
    }
    throw error;
  }
}

function assert(condition, message) {
  if (!condition) throw new Error(`CLI E2E Smoke Assertion Failed: ${message}`);
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (!existsSync(cliEntry)) {
    throw new Error(`Missing compiled CLI entry (${cliEntry}). Run "pnpm build" first.`);
  }

  const tempRoot = await mkdtemp(path.join(os.tmpdir(), 'frameskiff-cli-e2e-'));
  console.log(`[smoke:cli] workspace: ${tempRoot}`);

  try {
    // 1. Doctor check
    const doctor = await runCliJson(['doctor', '--json']);
    console.log(`[smoke:cli] doctor platform=${doctor.platform}/${doctor.arch} ffmpeg=${doctor.capabilities.ffmpeg} chrome=${doctor.capabilities.headlessBrowser} systemTts=${doctor.capabilities.systemTts}`);
    assert(doctor.capabilities.ffmpeg, 'FFmpeg/FFprobe must be available');
    assert(doctor.capabilities.headlessBrowser, 'Headless Chrome/Chromium must be available');
    assert(doctor.capabilities.canSnapshot, 'canSnapshot must be true');
    assert(doctor.capabilities.canRender, 'canRender must be true');
    assert(doctor.capabilities.skillBundled, 'skillBundled must be true');

    // 2. Skill install test
    const skillDest = path.join(tempRoot, 'installed-skill', 'frameskiff-video');
    const skillRes = await runCliJson(['skill', '--install', skillDest, '--json']);
    assert(existsSync(path.join(skillRes.installedDir, 'SKILL.md')), 'Installed SKILL.md must exist');

    const demo = await runCliJson(['demo', '-o', path.join(tempRoot, 'demo'), '--json']);
    assert(existsSync(demo.editPlanPath) && existsSync(demo.timelinePath), 'demo must produce a plan and timeline');
    const demoSnap = await runCliJson(['snapshot', demo.editPlanPath, '--scale', '0.25', '--json']);
    assert(demoSnap.ok && demoSnap.frames.length === 3, 'the bundled demo must work before downloading models');

    // 3. Narrate (using tone WAV fixture so CI works without 4.8GB model weights)
    const audioFixture = path.join(tempRoot, 'narration-fixture.wav');
    await writeFile(audioFixture, createToneWav(2.6));
    const jobDir = path.join(tempRoot, 'job');
    const narrate = await runCliJson([
      'narrate',
      '--script', '帧舟跨平台 CLI 启动成功。代码驱动视频，毫秒级精准同步。',
      '--audio', audioFixture,
      '--skip-alignment',
      '--aspect', '16:9',
      '-o', jobDir,
      '--json'
    ]);
    assert(existsSync(narrate.timelinePath), 'timeline.json must exist');
    assert(existsSync(narrate.editPlanPath), 'edit-plan.json must exist');
    assert(narrate.sceneCount >= 2, `Expected >= 2 scenes, got ${narrate.sceneCount}`);
    console.log(`[smoke:cli] narrate ok: ${narrate.durationSec}s, ${narrate.sceneCount} scenes`);

    // 3b. Optional macOS built-in --system-tts check
    if (options.testSystemTts && doctor.capabilities.systemTts) {
      const sysJobDir = path.join(tempRoot, 'job-system-tts');
      const sysNarrate = await runCliJson([
        'narrate',
        '--script', 'FrameSkiff macOS CLI smoke test.',
        '--system-tts',
        '--skip-alignment',
        '--aspect', '16:9',
        '-o', sysJobDir,
        '--json'
      ]);
      assert(existsSync(sysNarrate.audioPath) && sysNarrate.durationMs >= 500, 'macOS --system-tts must produce valid audio');
      console.log(`[smoke:cli] macOS --system-tts ok: ${sysNarrate.durationSec}s`);
    }

    // 4. Pure Code-to-Video: scaffold -> validate --runtime -> snapshot -> render
    const studioDir = path.join(tempRoot, 'studio');
    const scaffold = await runCliJson([
      'scaffold',
      '--timeline', narrate.timelinePath,
      '--preset', 'tech-showcase',
      '--title', 'FrameSkiff Cross-Platform E2E',
      '-o', studioDir,
      '--json'
    ]);
    assert(existsSync(scaffold.indexPath), 'studio index.html must exist');

    const validation = await runCliJson(['validate', studioDir, '--runtime', '--json']);
    assert(validation.ok, `Runtime validation failed: ${validation.errors.join('; ')}`);
    assert(Object.keys(validation.timelines ?? {}).length > 0, 'window.__timelines must be populated');
    console.log(`[smoke:cli] validate --runtime ok: timelines=${Object.keys(validation.timelines).join(',')}`);

    const snap = await runCliJson(['snapshot', studioDir, '--scale', '0.5', '--json']);
    assert(snap.ok, `Snapshot failed: pageErrors=${snap.pageErrors.join('; ')} consoleErrors=${snap.consoleErrors.join('; ')}`);
    assert(snap.frames.length >= 2, 'Snapshot must capture >= 2 frames');
    assert(snap.contactSheetPath && existsSync(snap.contactSheetPath), 'contact-sheet.png must exist');
    console.log(`[smoke:cli] snapshot ok: ${snap.frames.length} frames + contact-sheet.png`);

    const customMp4 = path.join(tempRoot, 'custom-code-to-video.mp4');
    const rendered = await runCliJson([
      'render',
      studioDir,
      '-o', customMp4,
      '--fps', '24',
      '--quality', 'draft',
      '--json'
    ]);
    const customStat = await stat(rendered.outputPath);
    assert(customStat.size > 10_000, `Rendered MP4 too small: ${customStat.size} bytes`);
    console.log(`[smoke:cli] custom render ok: ${rendered.outputPath} (${(customStat.size / 1024).toFixed(1)} KB, ${(rendered.durationMs / 1000).toFixed(2)}s)`);

    // 5. Hybrid Mode: inject custom-html hero scene -> snapshot -> render
    const heroHtml = path.join(tempRoot, 'hero-scene.html');
    await writeFile(
      heroHtml,
      `<!doctype html><html><head><style>
        .hero-box{width:100%;height:100%;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:24px;background:radial-gradient(circle at 70% 25%,rgba(86,227,255,.22),#070b14 60%);color:#f4f9ff}
        .hero-pill{padding:10px 24px;border-radius:999px;border:1px solid #56e3ff;color:#56e3ff;font-size:24px;font-weight:800;letter-spacing:.12em}
        .hero-num{font-size:132px;font-weight:900;color:#d9ff69;line-height:1}
      </style></head><body>
        <div class="hero-box">
          <div class="hero-pill" data-reveal="0">HYBRID CUSTOM SCENE</div>
          <div class="hero-num">90%</div>
        </div>
        <script>
          const c = { v: 0 };
          const num = root.querySelector('.hero-num');
          tl.to(c, { v: 90, duration: Math.min(0.8, scene.durationSec * 0.6), ease: 'power2.out', onUpdate: () => { num.textContent = Math.round(c.v) + '%'; } }, 0.08);
        </script>
      </body></html>`,
      'utf8'
    );

    const injected = await runCliJson([
      'inject',
      narrate.editPlanPath,
      '--scene', '0',
      '--html', heroHtml,
      '--hide-captions',
      '--json'
    ]);
    assert(injected.injectedSceneIds.length === 1, 'Expected 1 injected scene');

    const hybridSnap = await runCliJson(['snapshot', narrate.editPlanPath, '--scale', '0.5', '--json']);
    assert(hybridSnap.ok && hybridSnap.contactSheetPath && existsSync(hybridSnap.contactSheetPath), 'Hybrid snapshot must succeed');
    console.log(`[smoke:cli] hybrid snapshot ok: ${hybridSnap.frames.length} frames`);

    const hybridMp4 = path.join(tempRoot, 'hybrid-custom-scene.mp4');
    const hybridRender = await runCliJson([
      'render',
      narrate.editPlanPath,
      '-o', hybridMp4,
      '--fps', '24',
      '--quality', 'draft',
      '--subtitles',
      '--json'
    ]);
    const hybridStat = await stat(hybridRender.outputPath);
    assert(hybridStat.size > 10_000, `Hybrid MP4 too small: ${hybridStat.size} bytes`);
    assert(hybridRender.srtPath && existsSync(hybridRender.srtPath), 'Hybrid SRT export must exist');
    console.log(`[smoke:cli] hybrid render ok: ${hybridRender.outputPath} (${(hybridStat.size / 1024).toFixed(1)} KB)`);

    if (options.artifactsDir) {
      await mkdir(options.artifactsDir, { recursive: true });
      await Promise.all([
        copyFile(snap.contactSheetPath, path.join(options.artifactsDir, 'custom-contact-sheet.png')),
        copyFile(customMp4, path.join(options.artifactsDir, 'custom-code-to-video.mp4')),
        copyFile(hybridSnap.contactSheetPath, path.join(options.artifactsDir, 'hybrid-contact-sheet.png')),
        copyFile(hybridMp4, path.join(options.artifactsDir, 'hybrid-custom-scene.mp4'))
      ]);
      console.log(`[smoke:cli] saved artifacts to ${options.artifactsDir}`);
    }

    console.log('[smoke:cli] ALL E2E CHECKS PASSED!');
  } finally {
    if (!options.keepTemp) {
      await rm(tempRoot, { recursive: true, force: true }).catch(() => undefined);
    }
  }
}

main().catch(error => {
  console.error(`[smoke:cli] FAILED: ${error instanceof Error ? error.stack ?? error.message : error}`);
  process.exit(1);
});
