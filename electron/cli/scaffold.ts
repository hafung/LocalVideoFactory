import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { prepareRuntimeFiles } from '../renderers/template-compiler.js';
import {
  CLI_CONTRACT_VERSION,
  CustomWorkspaceManifestSchema,
  TimelineDocumentSchema,
  type CustomWorkspaceManifest,
  type TimelineDocument
} from '../../shared/cli-contract.js';
import type { AspectRatio } from '../../shared/templates.js';
import { createStandaloneTimeline } from './narrate.js';

export type ScaffoldPreset = 'editorial-motion' | 'tech-showcase' | 'data-story' | 'blank';

export interface ScaffoldOptions {
  outDir: string;
  timelinePath?: string;
  audioPath?: string;
  durationSec?: number;
  aspectRatio?: AspectRatio;
  fps?: number;
  preset?: ScaffoldPreset;
  title?: string;
  captionsOverlay?: boolean;
  assets?: string[];
}

export interface ScaffoldResult {
  workspace: string;
  indexPath: string;
  stylesPath: string;
  sceneScriptPath: string;
  manifestPath: string;
  timelinePath: string;
  audioPath?: string;
  width: number;
  height: number;
  durationMs: number;
  preset: ScaffoldPreset;
}

const ASPECT_DIMENSIONS: Record<AspectRatio, { width: number; height: number }> = {
  '9:16': { width: 1080, height: 1920 },
  '16:9': { width: 1920, height: 1080 },
  '1:1': { width: 1080, height: 1080 }
};

function safeJsonInline(value: unknown): string {
  return JSON.stringify(value, null, 2).replace(/<\//gu, '<\\/');
}

function starterCss(preset: ScaffoldPreset, width: number, height: number): string {
  const portrait = height > width;
  const palettes: Record<ScaffoldPreset, { bg: string; surface: string; accent: string; accent2: string; ink: string }> = {
    'editorial-motion': { bg: '#090b10', surface: '#121622', accent: '#d9ff69', accent2: '#6ce5ff', ink: '#f5f8ff' },
    'tech-showcase': { bg: '#060911', surface: '#0e1628', accent: '#56e3ff', accent2: '#a87bff', ink: '#eff7ff' },
    'data-story': { bg: '#0b1017', surface: '#131d2c', accent: '#7cf5b4', accent2: '#ffd166', ink: '#f4f9ff' },
    blank: { bg: '#0a0b0e', surface: '#14161c', accent: '#d9ff69', accent2: '#6ce5ff', ink: '#ffffff' }
  };
  const palette = palettes[preset];
  return `:root {
  --bg: ${palette.bg};
  --surface: ${palette.surface};
  --accent: ${palette.accent};
  --accent-2: ${palette.accent2};
  --ink: ${palette.ink};
  --muted: rgba(235, 244, 255, 0.68);
  --safe-top: ${portrait ? '150px' : '72px'};
  --safe-bottom: ${portrait ? '280px' : '148px'};
  --safe-side: ${portrait ? '72px' : '96px'};
}

* { box-sizing: border-box; }
html, body {
  margin: 0;
  width: 100%;
  height: 100%;
  overflow: hidden;
  background: var(--bg);
  color: var(--ink);
  font-family: "Noto Sans SC", "PingFang SC", "Microsoft YaHei", system-ui, sans-serif;
}

#stage {
  position: relative;
  width: ${width}px;
  height: ${height}px;
  overflow: hidden;
  background:
    radial-gradient(circle at 82% 16%, color-mix(in srgb, var(--accent) 16%, transparent), transparent 36%),
    radial-gradient(circle at 14% 84%, color-mix(in srgb, var(--accent-2) 14%, transparent), transparent 38%),
    var(--bg);
}

.bg-grid {
  position: absolute;
  inset: 0;
  opacity: 0.18;
  background-image:
    linear-gradient(rgba(255, 255, 255, 0.08) 1px, transparent 1px),
    linear-gradient(90deg, rgba(255, 255, 255, 0.08) 1px, transparent 1px);
  background-size: 64px 64px;
}

#scene-layer {
  position: absolute;
  inset: 0;
  z-index: 2;
}

.scene-card {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: ${portrait ? '32px' : '24px'};
  padding: var(--safe-top) var(--safe-side) var(--safe-bottom);
  visibility: hidden;
  opacity: 0;
}

.scene-eyebrow {
  display: inline-flex;
  align-items: center;
  gap: 12px;
  align-self: flex-start;
  padding: 10px 22px;
  border-radius: 999px;
  border: 1px solid color-mix(in srgb, var(--accent) 42%, transparent);
  background: color-mix(in srgb, var(--accent) 12%, var(--surface));
  color: var(--accent);
  font-size: ${portrait ? '26px' : '20px'};
  font-weight: 800;
  letter-spacing: 0.08em;
}

.scene-title {
  margin: 0;
  font-size: ${portrait ? '78px' : '64px'};
  line-height: 1.22;
  font-weight: 900;
  letter-spacing: -0.025em;
  text-wrap: balance;
}

.scene-rule {
  width: ${portrait ? '200px' : '180px'};
  height: 6px;
  border-radius: 999px;
  background: linear-gradient(90deg, var(--accent), var(--accent-2));
  transform-origin: left center;
}

.scene-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 14px;
}

.scene-tag {
  padding: 10px 20px;
  border-radius: 12px;
  background: rgba(255, 255, 255, 0.06);
  border: 1px solid rgba(255, 255, 255, 0.12);
  color: var(--muted);
  font-size: ${portrait ? '25px' : '20px'};
  font-weight: 650;
}

.progress-rail {
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  height: ${portrait ? '8px' : '6px'};
  background: rgba(255, 255, 255, 0.1);
  z-index: 4;
}

.progress-fill {
  display: block;
  width: 100%;
  height: 100%;
  background: var(--accent);
  transform-origin: left center;
  transform: scaleX(0);
}

#caption-layer {
  position: absolute;
  inset: 0;
  z-index: 5;
  pointer-events: none;
}

.caption-line {
  position: absolute;
  left: var(--safe-side);
  right: var(--safe-side);
  bottom: ${portrait ? '150px' : '58px'};
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: 0.08em;
  font-size: ${portrait ? '52px' : '40px'};
  line-height: 1.32;
  font-weight: 850;
  text-align: center;
  text-shadow: 0 4px 16px rgba(0, 0, 0, 0.85);
  visibility: hidden;
  opacity: 0;
}

.caption-line span.active {
  color: var(--accent);
  transform: scale(1.08);
}
`;
}

function starterScript(preset: ScaffoldPreset, captionsOverlay: boolean): string {
  return `/* FrameSkiff Code-to-Video Choreography
 *
 * Golden rules for deterministic 30/60fps rendering:
 * 1. Drive ALL animation with GSAP timelines registered in window.__timelines.
 * 2. Never rely on setInterval / requestAnimationFrame / CSS animation clocks for timed reveals.
 * 3. Use VOXWEAVE.atScene(i) and VOXWEAVE.atWord("keyword") to sync visuals to exact speech timings.
 * 4. Keep rendering CPU-friendly: prefer transform, opacity, clip-path, and SVG strokeDashoffset.
 */

(function () {
  const timelineData = window.__VOXWEAVE_TIMELINE__;
  const durationSec = timelineData.durationSec;

  const VOXWEAVE = {
    timeline: timelineData,
    durationSec,
    atScene(index) {
      return timelineData.scenes[index] || timelineData.scenes[0];
    },
    atWord(keyword, sceneIndex) {
      const target = String(keyword || '').trim();
      const scenes = sceneIndex !== undefined ? [timelineData.scenes[sceneIndex]].filter(Boolean) : timelineData.scenes;
      for (const scene of scenes) {
        for (const cue of scene.cues || []) {
          for (const word of cue.words || []) {
            if (word.text.includes(target)) return word.startSec;
          }
          if (cue.text.includes(target)) return cue.startSec;
        }
      }
      return scenes[0]?.startSec ?? 0;
    }
  };
  window.VOXWEAVE = VOXWEAVE;

  const sceneLayer = document.getElementById('scene-layer');
  const mainTl = gsap.timeline({ paused: true });

  // Progress bar across full duration
  const progressFill = document.querySelector('.progress-fill');
  if (progressFill) {
    mainTl.fromTo(progressFill, { scaleX: 0 }, { scaleX: 1, duration: durationSec, ease: 'none' }, 0);
  }

  ${preset === 'blank' ? `// Blank canvas preset: build your custom scenes inside #scene-layer and schedule animations on mainTl.
  const intro = document.createElement('section');
  intro.className = 'scene-card';
  intro.innerHTML = '<div class="scene-eyebrow">CUSTOM CANVAS</div><h1 class="scene-title">Edit index.html, styles.css &amp; scene.js</h1><div class="scene-rule"></div>';
  sceneLayer.appendChild(intro);
  mainTl.set(intro, { autoAlpha: 1 }, 0);
  mainTl.fromTo(intro.querySelector('.scene-title'), { autoAlpha: 0, y: 28 }, { autoAlpha: 1, y: 0, duration: 0.55, ease: 'power3.out' }, 0.08);
  mainTl.fromTo(intro.querySelector('.scene-rule'), { scaleX: 0 }, { scaleX: 1, duration: 0.5, ease: 'power2.out' }, 0.2);` : `// Starter scene choreography auto-generated from timeline.json.
  // Replace or upgrade each scene block with bespoke SVG diagrams, charts, code mockups, or kinetic layouts!
  for (const scene of timelineData.scenes) {
    const section = document.createElement('section');
    section.className = 'scene-card';
    section.dataset.sceneId = scene.id;
    const step = String(scene.index + 1).padStart(2, '0') + ' / ' + String(timelineData.scenes.length).padStart(2, '0');
    const tags = (scene.keywords || []).slice(0, 3).map(k => '<span class="scene-tag"># ' + k.replace(/</g, '&lt;') + '</span>').join('');
    section.innerHTML = [
      '<div class="scene-eyebrow"><span>SCENE ' + step + '</span></div>',
      '<h1 class="scene-title">' + scene.script.replace(/</g, '&lt;') + '</h1>',
      '<div class="scene-rule"></div>',
      tags ? '<div class="scene-tags">' + tags + '</div>' : ''
    ].join('');
    sceneLayer.appendChild(section);

    const s = scene.startSec;
    const d = scene.durationSec;
    mainTl.set(section, { autoAlpha: 0 }, 0);
    mainTl.set(section, { autoAlpha: 1 }, s);
    mainTl.fromTo(section.querySelector('.scene-eyebrow'), { autoAlpha: 0, y: 16 }, { autoAlpha: 1, y: 0, duration: Math.min(0.32, d * 0.25), ease: 'power2.out', immediateRender: false }, s + 0.02);
    mainTl.fromTo(section.querySelector('.scene-title'), { autoAlpha: 0, y: 30 }, { autoAlpha: 1, y: 0, duration: Math.min(0.45, d * 0.35), ease: 'power3.out', immediateRender: false }, s + 0.08);
    mainTl.fromTo(section.querySelector('.scene-rule'), { scaleX: 0 }, { scaleX: 1, duration: Math.min(0.45, d * 0.35), ease: 'power2.out', immediateRender: false }, s + 0.16);
    const tagNodes = section.querySelectorAll('.scene-tag');
    if (tagNodes.length) {
      mainTl.fromTo(tagNodes, { autoAlpha: 0, y: 16 }, { autoAlpha: 1, y: 0, stagger: 0.07, duration: 0.28, ease: 'power2.out', immediateRender: false }, s + 0.22);
    }
    mainTl.set(section, { autoAlpha: 0 }, s + d);
  }`}

  mainTl.set({}, {}, durationSec);
  window.__timelines = window.__timelines || {};
  window.__timelines['voxweave-main'] = mainTl;

  ${captionsOverlay ? `// Optional word-synced caption overlay driven directly by timeline.json
  const captionLayer = document.getElementById('caption-layer');
  const captionTl = gsap.timeline({ paused: true });
  for (const cue of timelineData.cues || []) {
    const words = cue.words && cue.words.length ? cue.words : [{ text: cue.text, startSec: cue.startSec, endSec: cue.endSec }];
    const line = document.createElement('div');
    line.className = 'caption-line';
    const spans = words.map(word => {
      const span = document.createElement('span');
      span.textContent = word.text;
      line.appendChild(span);
      return { span, word };
    });
    captionLayer.appendChild(line);
    captionTl.set(line, { autoAlpha: 0 }, 0);
    captionTl.set(line, { autoAlpha: 1 }, cue.startSec);
    for (const item of spans) {
      captionTl.set(item.span, { attr: { class: 'active' } }, item.word.startSec);
      captionTl.set(item.span, { attr: { class: '' } }, item.word.endSec);
    }
    captionTl.set(line, { autoAlpha: 0 }, cue.endSec);
  }
  captionTl.set({}, {}, durationSec);
  window.__timelines['voxweave-captions'] = captionTl;` : `// Captions overlay disabled by scaffold option; build custom captions or enable in scene.js.`}
})();
`;
}

export async function scaffoldCustomWorkspace(options: ScaffoldOptions): Promise<ScaffoldResult> {
  const workspace = path.resolve(options.outDir);
  const assetsDir = path.join(workspace, 'assets');
  const preset: ScaffoldPreset = options.preset ?? 'editorial-motion';
  await mkdir(assetsDir, { recursive: true });
  await prepareRuntimeFiles(workspace);

  let timeline: TimelineDocument;
  let sourceAudioPath: string | undefined = options.audioPath ? path.resolve(options.audioPath) : undefined;

  if (options.timelinePath) {
    const raw = JSON.parse(await readFile(path.resolve(options.timelinePath), 'utf8'));
    timeline = TimelineDocumentSchema.parse(raw);
    if (!sourceAudioPath && timeline.audioPath && timeline.audioPath !== 'silent') {
      sourceAudioPath = path.isAbsolute(timeline.audioPath)
        ? timeline.audioPath
        : path.resolve(path.dirname(path.resolve(options.timelinePath)), timeline.audioPath);
    }
  } else {
    const dims = ASPECT_DIMENSIONS[options.aspectRatio ?? '9:16'];
    timeline = createStandaloneTimeline({
      durationSec: options.durationSec ?? 8,
      width: dims.width,
      height: dims.height,
      fps: options.fps ?? 30,
      audioPath: sourceAudioPath,
      script: options.title
    });
  }

  const width = options.aspectRatio ? ASPECT_DIMENSIONS[options.aspectRatio].width : timeline.canvas.width;
  const height = options.aspectRatio ? ASPECT_DIMENSIONS[options.aspectRatio].height : timeline.canvas.height;
  const fps = options.fps ?? timeline.canvas.fps ?? 30;
  const durationMs = timeline.durationMs;
  const durationSec = Number((durationMs / 1000).toFixed(3));

  let relativeAudio: string | undefined;
  let workspaceAudioPath: string | undefined;
  if (sourceAudioPath) {
    const ext = path.extname(sourceAudioPath).toLowerCase() || '.wav';
    relativeAudio = `assets/narration${ext}`;
    workspaceAudioPath = path.join(workspace, relativeAudio);
    if (path.resolve(sourceAudioPath) !== path.resolve(workspaceAudioPath)) {
      await copyFile(sourceAudioPath, workspaceAudioPath);
    }
  }

  if (options.assets?.length) {
    for (const file of options.assets) {
      const resolved = path.resolve(file);
      const target = path.join(assetsDir, path.basename(resolved));
      if (path.resolve(resolved) !== path.resolve(target)) {
        await copyFile(resolved, target);
      }
    }
  }

  const normalizedTimeline: TimelineDocument = {
    ...timeline,
    canvas: { width, height, fps },
    ...(relativeAudio ? { audioPath: `./${relativeAudio}` } : {})
  };

  const timelinePath = path.join(workspace, 'timeline.json');
  const stylesPath = path.join(workspace, 'styles.css');
  const sceneScriptPath = path.join(workspace, 'scene.js');
  const indexPath = path.join(workspace, 'index.html');
  const manifestPath = path.join(workspace, 'project.json');
  const captionsOverlay = options.captionsOverlay ?? normalizedTimeline.cues.length > 0;

  const audioTag = relativeAudio
    ? `\n    <audio id="narration" class="clip" src="./${relativeAudio}" preload="auto" data-start="0" data-duration="${durationSec}" data-track-index="5"></audio>`
    : '';

  const captionLayerTag = captionsOverlay
    ? `<div id="caption-layer" data-composition-id="voxweave-captions" data-start="0" data-track-index="4" data-timeline-role="captions"></div>`
    : `<div id="caption-layer"></div>`;

  const html = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <meta http-equiv="Content-Security-Policy" content="default-src 'self'; media-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:">
  <title>${(options.title ?? 'FrameSkiff Code-to-Video').replace(/</gu, '&lt;')}</title>
  <link rel="stylesheet" href="./styles.css">
  <script src="./gsap.min.js"></script>
  <script>window.__timelines = window.__timelines || {};</script>
</head>
<body>
  <main id="stage" data-composition-id="voxweave-main" data-start="0" data-duration="${durationSec}" data-width="${width}" data-height="${height}">
    <div class="bg-grid" aria-hidden="true"></div>
    <div class="progress-rail" aria-hidden="true"><span class="progress-fill"></span></div>
    <div id="scene-layer"></div>
    ${captionLayerTag}${audioTag}
  </main>
  <script>window.__VOXWEAVE_TIMELINE__ = ${safeJsonInline(normalizedTimeline)};</script>
  <script src="./scene.js"></script>
  <script src="./hyperframe.runtime.iife.js"></script>
</body>
</html>
`;

  const manifest: CustomWorkspaceManifest = CustomWorkspaceManifestSchema.parse({
    schemaVersion: CLI_CONTRACT_VERSION,
    mode: 'custom',
    preset,
    createdAt: new Date().toISOString(),
    width,
    height,
    fps,
    durationMs,
    ...(relativeAudio ? { audioPath: relativeAudio } : {}),
    timelinePath: 'timeline.json',
    narrationVolume: 1,
    playbackRate: 1
  });

  await Promise.all([
    writeFile(timelinePath, `${JSON.stringify(normalizedTimeline, null, 2)}\n`, 'utf8'),
    writeFile(stylesPath, starterCss(preset, width, height), 'utf8'),
    writeFile(sceneScriptPath, starterScript(preset, captionsOverlay), 'utf8'),
    writeFile(indexPath, html, 'utf8'),
    writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')
  ]);

  return {
    workspace,
    indexPath,
    stylesPath,
    sceneScriptPath,
    manifestPath,
    timelinePath,
    audioPath: workspaceAudioPath,
    width,
    height,
    durationMs,
    preset
  };
}
