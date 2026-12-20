import { existsSync } from 'node:fs';
import { mkdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import puppeteer from 'puppeteer-core';
import { EditPlanSchema } from '../../shared/edit-plan.js';
import { TimelineDocumentSchema } from '../../shared/cli-contract.js';
import { compileFixedTemplate, escapeHtml, prepareRuntimeFiles } from '../renderers/template-compiler.js';
import { VideoFontStore } from '../fonts.js';
import { loadDeclarativeTemplatePack, resolveCliEnvironment, type CliEnvironment } from './runtime.js';
import { parseHtmlMetadata, startWorkspaceServer } from './validate.js';
import { createAssetResolverFromMap } from './hybrid.js';

export interface SnapshotFrameAudit {
  index: number;
  timeSec: number;
  path: string;
  label: string;
  sceneId?: string;
  visibleElements: number;
  overflowWarnings: string[];
}

export interface SnapshotReport {
  ok: boolean;
  workspace: string;
  outDir: string;
  width: number;
  height: number;
  durationSec: number;
  contactSheetPath?: string;
  frames: SnapshotFrameAudit[];
  consoleErrors: string[];
  pageErrors: string[];
}

export interface SnapshotOptions {
  target: string;
  outDir?: string;
  /** Explicit timestamps in seconds. */
  timestampsSec?: number[];
  /** Sample every N seconds across the video. */
  everySec?: number;
  /** Auto-sample midpoints of scenes + opening/closing (default when neither timestampsSec nor everySec is given). */
  auto?: boolean;
  /** Max frames to capture in auto mode (default 12). */
  maxFrames?: number;
  /** Viewport scale factor for faster AI inspection (default 1, e.g. 0.5 for half-res). */
  scale?: number;
  /** Build a labeled storyboard contact-sheet.png (default true when frames.length > 1). */
  contactSheet?: boolean;
  templatePackPath?: string;
  env?: Partial<CliEnvironment>;
  onLog?: (message: string) => void;
}

interface SamplePoint {
  timeSec: number;
  label: string;
  sceneId?: string;
}

async function resolveSamplePoints(
  workspace: string,
  durationSec: number,
  options: SnapshotOptions
): Promise<SamplePoint[]> {
  const clamp = (sec: number) => Math.max(0, Math.min(Math.max(0.01, durationSec - 0.04), Number(sec.toFixed(3))));
  if (options.timestampsSec?.length) {
    return options.timestampsSec.map((sec, idx) => ({
      timeSec: clamp(sec),
      label: `#${String(idx + 1).padStart(2, '0')} · ${clamp(sec).toFixed(2)}s`
    }));
  }
  if (options.everySec && options.everySec > 0) {
    const points: SamplePoint[] = [];
    const max = options.maxFrames ?? 24;
    for (let t = 0.25; t < durationSec && points.length < max; t += options.everySec) {
      const clamped = clamp(t);
      points.push({ timeSec: clamped, label: `#${String(points.length + 1).padStart(2, '0')} · ${clamped.toFixed(2)}s` });
    }
    if (!points.length) points.push({ timeSec: clamp(durationSec * 0.5), label: `#01 · ${clamp(durationSec * 0.5).toFixed(2)}s` });
    return points;
  }

  const maxFrames = Math.max(1, options.maxFrames ?? 12);
  const timelineCandidates = [
    path.join(workspace, 'timeline.json'),
    path.join(path.dirname(workspace), 'timeline.json')
  ];
  for (const timelinePath of timelineCandidates) {
    if (!existsSync(timelinePath)) continue;
    try {
      const timeline = TimelineDocumentSchema.parse(JSON.parse(await readFile(timelinePath, 'utf8')));
      const scenes = timeline.scenes;
      if (scenes.length > 0) {
        const step = Math.max(1, Math.ceil(scenes.length / maxFrames));
        const points: SamplePoint[] = [];
        for (let i = 0; i < scenes.length && points.length < maxFrames; i += step) {
          const scene = scenes[i];
          const mid = clamp(scene.startSec + scene.durationSec * 0.48);
          points.push({
            timeSec: mid,
            sceneId: scene.id,
            label: `S${String(scene.index + 1).padStart(2, '0')} · ${mid.toFixed(2)}s`
          });
        }
        return points;
      }
    } catch { /* try next candidate */ }
  }

  const planCandidate = path.join(path.dirname(workspace), 'edit-plan.json');
  if (existsSync(planCandidate)) {
    try {
      const plan = EditPlanSchema.parse(JSON.parse(await readFile(planCandidate, 'utf8')));
      const rate = plan.output.playbackRate || 1;
      const step = Math.max(1, Math.ceil(plan.scenes.length / maxFrames));
      const points: SamplePoint[] = [];
      for (let i = 0; i < plan.scenes.length && points.length < maxFrames; i += step) {
        const scene = plan.scenes[i];
        const mid = clamp(((scene.startMs + (scene.endMs - scene.startMs) * 0.48) / 1000) / rate);
        points.push({
          timeSec: mid,
          sceneId: scene.id,
          label: `S${String(i + 1).padStart(2, '0')} · ${mid.toFixed(2)}s`
        });
      }
      if (points.length) return points;
    } catch { /* fall through to even sampling */ }
  }

  const count = Math.min(maxFrames, Math.max(3, Math.min(6, Math.ceil(durationSec / 2.5))));
  const points: SamplePoint[] = [];
  for (let i = 0; i < count; i++) {
    const ratio = count === 1 ? 0.5 : (i + 0.5) / count;
    const t = clamp(durationSec * ratio);
    points.push({ timeSec: t, label: `#${String(i + 1).padStart(2, '0')} · ${t.toFixed(2)}s` });
  }
  return points;
}

async function resolveSnapshotWorkspace(
  target: string,
  env: ReturnType<typeof resolveCliEnvironment>,
  templatePackPath?: string
): Promise<string> {
  const resolved = path.resolve(target);
  const info = await stat(resolved);
  if (info.isFile() && resolved.toLowerCase().endsWith('.json')) {
    const raw = JSON.parse(await readFile(resolved, 'utf8'));
    const plan = EditPlanSchema.parse(raw);
    const baseDir = path.dirname(resolved);
    const previewDir = path.join(baseDir, 'preview');
    const fonts = new VideoFontStore(path.join(env.userDataDir, 'fonts'));
    await fonts.ensureLoaded();
    const packLoaded = templatePackPath ? await loadDeclarativeTemplatePack(templatePackPath) : undefined;
    const resolveAsset = await createAssetResolverFromMap(baseDir, plan);
    await compileFixedTemplate(plan, previewDir, resolveAsset, id => fonts.resolveSync(id), {
      baseDir,
      templatePack: packLoaded?.pack
    });
    return previewDir;
  }
  const workspace = info.isDirectory() ? resolved : path.dirname(resolved);
  if (!existsSync(path.join(workspace, 'hyperframe.runtime.iife.js')) || !existsSync(path.join(workspace, 'gsap.min.js'))) {
    await prepareRuntimeFiles(workspace);
  }
  return workspace;
}

export async function captureSnapshots(options: SnapshotOptions): Promise<SnapshotReport> {
  const env = resolveCliEnvironment(options.env);
  if (!env.chromePath) {
    throw new Error('未找到无头浏览器（chrome-headless-shell / Chromium），请通过 --chrome 或 VOXWEAVE_CHROME 指定');
  }
  const log = options.onLog ?? (() => undefined);
  const workspace = await resolveSnapshotWorkspace(options.target, env, options.templatePackPath);
  const indexPath = path.join(workspace, 'index.html');
  if (!existsSync(indexPath)) {
    throw new Error(`工作区缺少 index.html：${workspace}`);
  }

  const html = await readFile(indexPath, 'utf8');
  const meta = parseHtmlMetadata(html);
  const width = meta.width ?? 1080;
  const height = meta.height ?? 1920;
  const durationSec = meta.durationSec ?? 5;
  const scale = Math.max(0.25, Math.min(1, options.scale ?? 1));
  const outDir = path.resolve(options.outDir ?? path.join(workspace, 'snapshots'));
  await mkdir(outDir, { recursive: true });

  const points = await resolveSamplePoints(workspace, durationSec, options);
  const server = await startWorkspaceServer(workspace);
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  const frames: SnapshotFrameAudit[] = [];

  const browser = await puppeteer.launch({
    executablePath: env.chromePath,
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu', '--autoplay-policy=no-user-gesture-required'],
    timeout: 30_000
  });

  try {
    const page = await browser.newPage();
    await page.setViewport({ width, height, deviceScaleFactor: scale });
    page.on('pageerror', error => pageErrors.push(error instanceof Error ? error.message : String(error)));
    page.on('console', message => {
      if (message.type() === 'error') consoleErrors.push(message.text());
    });

    await page.goto(`${server.url}/index.html`, { waitUntil: 'networkidle0', timeout: 25_000 });
    await page.evaluate(async () => {
      await document.fonts.ready;
      const imgs = [...document.images].filter(img => !img.complete);
      await Promise.all(imgs.map(img => img.decode().catch(() => undefined)));
    });

    for (let i = 0; i < points.length; i++) {
      const point = points[i];
      log(`截帧 ${i + 1}/${points.length} @ ${point.timeSec.toFixed(2)}s`);

      const audit = await page.evaluate(async (timeSec: number, stageWidth: number, stageHeight: number) => {
        const timelines = (window as unknown as {
          __timelines?: Record<string, { pause?: (t?: number, suppressEvents?: boolean) => void; time?: (t: number) => void }>;
        }).__timelines ?? {};
        for (const tl of Object.values(timelines)) {
          if (typeof tl?.pause === 'function') tl.pause(timeSec, false);
          else if (typeof tl?.time === 'function') tl.time(timeSec);
        }

        const videos = [...document.querySelectorAll('video')];
        for (const video of videos) {
          const start = Number(video.dataset.start ?? 0);
          const dur = Number(video.dataset.duration ?? 0);
          const mediaStart = Number(video.dataset.mediaStart ?? 0);
          const playbackRate = Number(video.dataset.playbackRate ?? 1) || 1;
          const active = timeSec >= start && (!dur || timeSec < start + dur);
          video.style.visibility = active ? 'visible' : 'hidden';
          video.style.opacity = active ? '1' : '0';
          if (active) {
            const targetTime = Math.max(0, mediaStart + (timeSec - start) * playbackRate);
            if (Math.abs(video.currentTime - targetTime) > 0.04) {
              await new Promise<void>(resolve => {
                const done = () => { video.removeEventListener('seeked', done); resolve(); };
                video.addEventListener('seeked', done, { once: true });
                setTimeout(done, 450);
                try { video.currentTime = targetTime; } catch { done(); }
              });
            }
          }
        }

        const images = [...document.querySelectorAll('img.visual')];
        for (const img of images) {
          const start = Number((img as HTMLElement).dataset.start ?? 0);
          const dur = Number((img as HTMLElement).dataset.duration ?? 0);
          const active = timeSec >= start && (!dur || timeSec < start + dur);
          (img as HTMLElement).style.visibility = active ? 'visible' : 'hidden';
          (img as HTMLElement).style.opacity = active ? '1' : '0';
        }

        await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));

        const overflowWarnings: string[] = [];
        let visibleElements = 0;
        const stage = document.getElementById('stage') ?? document.body;
        const nodes = stage.querySelectorAll('h1,h2,h3,p,li,span,div,section,svg,img,video');
        for (const node of nodes) {
          const el = node as HTMLElement;
          const style = window.getComputedStyle(el);
          if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) < 0.05) continue;
          const rect = el.getBoundingClientRect();
          if (rect.width < 2 || rect.height < 2) continue;
          visibleElements++;
          const hasDirectText = [...el.childNodes].some(child => child.nodeType === Node.TEXT_NODE && child.textContent?.trim());
          if (hasDirectText) {
            if (rect.left < -8 || rect.right > stageWidth + 8 || rect.top < -8 || rect.bottom > stageHeight + 8) {
              const snippet = (el.textContent ?? '').trim().slice(0, 24);
              overflowWarnings.push(`文本越出画布边界：「${snippet}」`);
            } else if ((style.overflow === 'hidden' || style.overflowY === 'hidden') && el.scrollHeight > el.clientHeight + 6) {
              const snippet = (el.textContent ?? '').trim().slice(0, 24);
              overflowWarnings.push(`文本疑似垂直截断：「${snippet}」`);
            }
          }
        }
        return { visibleElements, overflowWarnings: [...new Set(overflowWarnings)].slice(0, 8) };
      }, point.timeSec, width, height);

      const fileName = `frame-${String(i + 1).padStart(3, '0')}-${point.timeSec.toFixed(2)}s.png`;
      const framePath = path.join(outDir, fileName);
      await page.screenshot({ path: framePath as `${string}.png`, type: 'png' });
      frames.push({
        index: i + 1,
        timeSec: point.timeSec,
        path: framePath,
        label: point.label,
        ...(point.sceneId ? { sceneId: point.sceneId } : {}),
        visibleElements: audit.visibleElements,
        overflowWarnings: audit.overflowWarnings
      });
    }

    let contactSheetPath: string | undefined;
    const shouldBuildSheet = options.contactSheet ?? frames.length > 1;
    if (shouldBuildSheet && frames.length > 0) {
      const sheetPage = await browser.newPage();
      try {
        const cols = width > height ? Math.min(3, frames.length) : Math.min(4, frames.length);
        const rows = Math.ceil(frames.length / cols);
        const cellW = width > height ? 480 : 320;
        const cellH = Math.round(cellW * (height / width));
        const headerH = 56;
        const labelH = 38;
        const gap = 20;
        const pad = 28;
        const sheetW = pad * 2 + cols * cellW + (cols - 1) * gap;
        const sheetH = pad * 2 + headerH + rows * (cellH + labelH) + (rows - 1) * gap;

        const cards = await Promise.all(frames.map(async frame => {
          const b64 = (await readFile(frame.path)).toString('base64');
          const badge = frame.overflowWarnings.length
            ? `<span class="warn">⚠ ${frame.overflowWarnings.length}</span>`
            : `<span class="ok">OK</span>`;
          return `<figure class="card"><img src="data:image/png;base64,${b64}"><figcaption><span>${escapeHtml(frame.label)}</span>${badge}</figcaption></figure>`;
        }));

        await sheetPage.setViewport({ width: sheetW, height: sheetH, deviceScaleFactor: 1 });
        await sheetPage.setContent(`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><style>
          *{box-sizing:border-box}body{margin:0;padding:${pad}px;background:#0c0f14;color:#eef4ff;font-family:"Noto Sans SC","Microsoft YaHei",system-ui,sans-serif}
          header{height:${headerH}px;display:flex;align-items:center;justify-content:space-between;padding-bottom:16px}
          header strong{font-size:20px;letter-spacing:.03em;color:#d9ff69}
          header span{font-size:14px;color:rgba(230,240,255,.65)}
          .grid{display:grid;grid-template-columns:repeat(${cols},${cellW}px);gap:${gap}px}
          .card{margin:0;background:#151a24;border:1px solid rgba(255,255,255,.12);border-radius:12px;overflow:hidden}
          .card img{display:block;width:${cellW}px;height:${cellH}px;object-fit:contain;background:#000}
          figcaption{height:${labelH}px;padding:0 12px;display:flex;align-items:center;justify-content:space-between;font-size:13px;font-weight:700;color:#dbe7f8}
          .ok{color:#86f7b0;font-size:12px}.warn{color:#ffd166;font-size:12px}
        </style><header><strong>FrameSkiff Storyboard Snapshot</strong><span>${width}×${height} · ${durationSec.toFixed(2)}s · ${frames.length} frames</span></header><div class="grid">${cards.join('')}</div></html>`);
        await sheetPage.evaluate(async () => {
          await Promise.all([...document.images].map(img => img.decode().catch(() => undefined)));
        });
        contactSheetPath = path.join(outDir, 'contact-sheet.png');
        await sheetPage.screenshot({ path: contactSheetPath as `${string}.png`, type: 'png' });
      } finally {
        await sheetPage.close();
      }
    }

    return {
      ok: pageErrors.length === 0 && consoleErrors.length === 0,
      workspace,
      outDir,
      width,
      height,
      durationSec,
      ...(contactSheetPath ? { contactSheetPath } : {}),
      frames,
      consoleErrors,
      pageErrors
    };
  } finally {
    await browser.close();
    await server.close();
  }
}
