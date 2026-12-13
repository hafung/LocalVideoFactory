import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { mkdir, copyFile, link, access, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  defaultTalkFraming,
  talkCanvas,
  talkCaptionMargins,
  talkDuration,
  talkTimeline,
  type TalkOverlay,
  type TalkProject
} from '../../shared/talking-head.js';
import { deriveKnowledgeSlide, type KnowledgeSlide } from '../../shared/templates.js';
import { talkCaptionStates, talkOutputCaptions } from './captions.js';
import { escapeHtml, type FontResolver } from '../renderers/template-compiler.js';
import type { PreparedComposition } from '../renderers/renderer.js';
import { defaultResolvedVideoFont } from '../../shared/fonts.js';

const require = createRequire(import.meta.url);
const sec = (time: number) => (time / 1000).toFixed(3);
export interface TalkAsset { filePath: string; type: 'image' | 'video' | 'audio'; durationMs?: number }
export type TalkAssetResolver = (id: string) => TalkAsset;

let cachedTalkRuntime: string | undefined;

async function loadTalkRuntime(): Promise<string> {
  if (cachedTalkRuntime) return cachedTalkRuntime;
  let runtime = await readFile(require.resolve('@hyperframes/core/runtime'), 'utf8');
  const floor = 'Math.max(1,k||1,A??0)';
  if (runtime.split(floor).length !== 2) throw new Error('渲染运行库已变化，请更新口播时长适配');
  cachedTalkRuntime = runtime.replace(floor, 'Math.max(1/30,k||1/30,A??0)');
  return cachedTalkRuntime;
}

async function materialize(source: string, target: string): Promise<void> {
  try { await access(target); return; } catch { /* New workspace. */ }
  // All source files are immutable derived assets, never user input files.
  try { await link(source, target); } catch { await copyFile(source, target); }
}

/** Snapshot an external library overlay once per file stamp into media/overlay-cache/, then hardlink into previews. */
async function materializeOverlay(directory: string, assetId: string, sourcePath: string, extension: string, target: string): Promise<void> {
  const info = await stat(sourcePath).catch(() => undefined);
  if (!info?.isFile()) {
    await copyFile(sourcePath, target);
    return;
  }
  const cacheDir = path.join(directory, 'media', 'overlay-cache');
  await mkdir(cacheDir, { recursive: true });
  const key = createHash('sha256').update(`${assetId}:${info.size}:${info.mtimeMs}`).digest('hex').slice(0, 20);
  const snapshot = path.join(cacheDir, `ov-${key}${extension}`);
  try {
    await access(snapshot);
  } catch {
    await copyFile(sourcePath, snapshot);
  }
  await materialize(snapshot, target);
}

function graphic(overlay: TalkOverlay, startMs: number, endMs: number, id: string): string {
  const whiteboard = overlay.type === 'whiteboard';
  const scaleStyle = overlay.layout === 'pip' && overlay.scale ? ` style="width:${overlay.scale}%"` : '';
  return `<div id="${id}" class="graphic ${whiteboard ? 'whiteboard' : 'callout'} ${overlay.layout} ${overlay.position}"${scaleStyle} data-animate-start="${sec(startMs)}" data-animate-duration="${sec(endMs - startMs)}">${whiteboard ? '<svg class="sketch" viewBox="0 0 500 280" preserveAspectRatio="none" aria-hidden="true"><path pathLength="1" d="M14 14 Q250 3 486 14 L480 266 Q260 277 14 264 Z"/><path pathLength="1" d="M58 224 Q250 214 438 225"/></svg>' : ''}<p>${escapeHtml(overlay.text)}</p></div>`;
}

interface TalkSlideBlock {
  startMs: number;
  endMs: number;
  text: string;
}

function buildTalkSlideBlocks(project: TalkProject, durationMs: number, outputCaptions: ReturnType<typeof talkOutputCaptions>): TalkSlideBlock[] {
  const cues = outputCaptions.filter(cue => cue.text.trim());
  if (!cues.length) {
    return [{ startMs: 0, endMs: durationMs, text: project.source.name.replace(/\.[^.]+$/u, '') || '核心讲解' }];
  }
  const blocks: TalkSlideBlock[] = [];
  for (const cue of cues) {
    const cleanText = cue.text.replace(/\|/gu, '').trim();
    if (!cleanText) continue;
    const prev = blocks.at(-1);
    const combinedLen = prev ? Array.from(prev.text + cleanText).length : 0;
    if (prev && (cue.endMs - prev.startMs <= 5200) && combinedLen <= 42 && (prev.endMs - prev.startMs) < 2800) {
      prev.endMs = cue.endMs;
      prev.text = `${prev.text}，${cleanText}`;
    } else {
      blocks.push({ startMs: cue.startMs, endMs: cue.endMs, text: cleanText });
    }
  }
  if (!blocks.length) {
    return [{ startMs: 0, endMs: durationMs, text: project.source.name.replace(/\.[^.]+$/u, '') || '核心讲解' }];
  }
  // Ensure continuous full-timeline coverage with zero blank flashes between cues.
  blocks[0].startMs = 0;
  for (let i = 0; i < blocks.length - 1; i++) {
    blocks[i].endMs = Math.max(blocks[i].startMs + 1, blocks[i + 1].startMs);
  }
  blocks[blocks.length - 1].endMs = Math.max(blocks[blocks.length - 1].startMs + 1, durationMs);
  return blocks;
}

function renderTalkSlide(slide: KnowledgeSlide, startMs: number, endMs: number, index: number, total: number, portrait: boolean): string {
  const stepCode = `${String(index + 1).padStart(2, '0')} / ${String(Math.max(1, total)).padStart(2, '0')}`;
  const kicker = slide.kicker ? `<div class="ts-kicker" data-reveal="0"><span class="ts-dot"></span><span>${escapeHtml(slide.kicker)}</span></div>` : '';
  let body = '';
  if (slide.layout === 'title-card') {
    body = `${kicker}<h2 class="ts-hero" data-reveal="1">${escapeHtml(slide.title)}</h2><div class="ts-rule" data-grow-x="1"></div>${slide.subtitle ? `<p class="ts-sub" data-reveal="2">${escapeHtml(slide.subtitle)}</p>` : ''}`;
  } else if (slide.layout === 'big-stat') {
    body = `${kicker}<div class="ts-stat" data-reveal="1"><span class="ts-stat-val">${escapeHtml(slide.stat ?? '')}</span>${slide.unit ? `<span class="ts-stat-unit">${escapeHtml(slide.unit)}</span>` : ''}</div><div class="ts-rule" data-grow-x="1"></div><h2 class="ts-head" data-reveal="2">${escapeHtml(slide.title)}</h2>`;
  } else if (slide.layout === 'bullet-list' && slide.items?.length) {
    const items = slide.items.map((item, idx) => `<li class="ts-bullet" data-step-reveal="${idx}"><span class="ts-idx">${String(idx + 1).padStart(2, '0')}</span><span>${escapeHtml(item)}</span></li>`).join('');
    body = `${kicker}<h2 class="ts-head" data-reveal="1">${escapeHtml(slide.title)}</h2><ol class="ts-bullets">${items}</ol>`;
  } else if (slide.layout === 'comparison' && slide.compare) {
    body = `${kicker}<h2 class="ts-head" data-reveal="1">${escapeHtml(slide.title)}</h2><div class="ts-compare"><div class="ts-cmp-card" data-step-reveal="0"><b>${escapeHtml(slide.compare.left.label)}</b><p>${escapeHtml(slide.compare.left.detail)}</p></div><div class="ts-cmp-card is-accent" data-step-reveal="1"><b>${escapeHtml(slide.compare.right.label)}</b><p>${escapeHtml(slide.compare.right.detail)}</p></div></div>`;
  } else if (slide.layout === 'process-steps' && slide.steps?.length) {
    const rail = portrait
      ? '<svg class="ts-rail is-v" viewBox="0 0 24 400" preserveAspectRatio="none" aria-hidden="true"><path class="slide-draw" pathLength="1" d="M12 18 L12 382"/></svg>'
      : '<svg class="ts-rail is-h" viewBox="0 0 800 24" preserveAspectRatio="none" aria-hidden="true"><path class="slide-draw" pathLength="1" d="M24 12 L776 12"/></svg>';
    const nodes = slide.steps.map((step, idx) => `<div class="ts-step" data-step-reveal="${idx}"><span class="ts-step-num">${String(idx + 1).padStart(2, '0')}</span><div><strong>${escapeHtml(step.label)}</strong>${step.detail ? `<p>${escapeHtml(step.detail)}</p>` : ''}</div></div>`).join('');
    body = `${kicker}<h2 class="ts-head" data-reveal="1">${escapeHtml(slide.title)}</h2><div class="ts-steps">${rail}<div class="ts-steps-list">${nodes}</div></div>`;
  } else {
    body = `${kicker}<div class="ts-quote" data-reveal="1"><span class="ts-quote-bar" data-grow-y="1"></span><h2 class="ts-quote-text">${escapeHtml(slide.title)}</h2></div>`;
  }
  return `<div id="talk-slide-${index}" class="talk-slide layout-${escapeHtml(slide.layout)}" data-slide-layout="${escapeHtml(slide.layout)}" data-animate-start="${sec(startMs)}" data-animate-duration="${sec(endMs - startMs)}"><div class="ts-grid"></div><div class="ts-card"><div class="ts-meta"><span>EXPLAINER DECK</span><span>${stepCode}</span></div><div class="ts-inner">${body}</div></div></div>`;
}

export async function compileTalkTemplate(project: TalkProject, directory: string, workspace: string,
  audioPath: string, resolveAsset: TalkAssetResolver, resolveFont: FontResolver = defaultResolvedVideoFont): Promise<PreparedComposition> {
  const spans = talkTimeline(project), rate = project.playbackRate ?? 1;
  const rawDurationMs = talkDuration(project), durationMs = Math.round(rawDurationMs / rate);
  if (durationMs < 34) throw new Error('口播成片至少需要保留一帧画面');
  const assets = path.join(workspace, 'assets'); await mkdir(assets, { recursive: true });
  const font = resolveFont(project.captions.fontId);
  let fontAssetRel: string | undefined;
  const fontCopyTasks: Promise<unknown>[] = [];
  if (font.fontFilePath) {
    const ext = path.extname(font.fontFilePath).toLowerCase();
    const safeExt = /^\.[a-z0-9]{1,8}$/u.test(ext) ? ext : '.ttf';
    fontAssetRel = `assets/video-font${safeExt}`;
    fontCopyTasks.push(materialize(font.fontFilePath, path.join(workspace, fontAssetRel)));
  }
  const runtime = await loadTalkRuntime();
  await Promise.all([
    writeFile(path.join(workspace, 'hyperframe.runtime.iife.js'), runtime),
    materialize(require.resolve('gsap/dist/gsap.min.js'), path.join(workspace, 'gsap.min.js')),
    materialize(path.join(directory, 'media', 'source.mp4'), path.join(assets, 'source.mp4')),
    materialize(audioPath, path.join(assets, 'voice.wav')),
    ...fontCopyTasks
  ]);

  const { width, height } = talkCanvas(project);
  const portrait = height > width;
  const framing = project.framing ?? defaultTalkFraming;
  const presenter = framing.presenter?.enabled ? framing.presenter : undefined;
  const crop = framing.aspect !== 'source' && framing.layout === 'crop';
  const rateAttr = rate === 1 ? '' : ` data-playback-rate="${rate}"`;

  const base = spans.map((span, index) => `<video id="source-${index}" class="clip base${presenter ? ' presenter-pip' : ''}" src="./assets/source.mp4" muted playsinline preload="auto"${rateAttr} data-start="${sec(span.outputStartMs / rate)}" data-duration="${sec((span.outputEndMs - span.outputStartMs) / rate)}" data-media-start="${sec(span.startMs)}" data-track-index="${presenter ? 4 : 1}"></video>`).join('\n');

  // Compute output captions ONCE even when both presenter slides and caption layer are enabled.
  const outputCaptions = (presenter || project.captions.enabled) ? talkOutputCaptions(project) : [];
  const slideBlocks = presenter ? buildTalkSlideBlocks(project, rawDurationMs, outputCaptions) : [];
  const slidesMarkup = presenter
    ? slideBlocks.map((block, index) => renderTalkSlide(
        deriveKnowledgeSlide(block.text, { index, totalScenes: slideBlocks.length }),
        block.startMs / rate,
        block.endMs / rate,
        index,
        slideBlocks.length,
        portrait
      )).join('\n')
    : '';

  const overlays: string[] = [], copied = new Map<string, string>();
  const overlayTasks: Promise<unknown>[] = [];
  let overlayIndex = 0;
  for (const overlay of project.overlays.filter(overlay => overlay.enabled)) {
    const cue = project.cues.find(cue => cue.id === overlay.cueId)!;
    let asset: TalkAsset | undefined, relative: string | undefined;
    if (overlay.assetId) {
      asset = resolveAsset(overlay.assetId);
      if (asset.type !== overlay.type) throw new Error('增强素材类型不匹配');
      relative = copied.get(overlay.assetId);
      if (!relative) {
        const extension = path.extname(asset.filePath).toLowerCase();
        if (!/^\.[a-z0-9]{1,8}$/u.test(extension)) throw new Error('增强素材扩展名无效');
        relative = `overlay-${copied.size + 1}${extension}`;
        overlayTasks.push(materializeOverlay(directory, overlay.assetId, asset.filePath, extension, path.join(assets, relative)));
        copied.set(overlay.assetId, relative);
      }
    }
    for (const span of spans) {
      const startMs = Math.max(span.startMs, cue.startMs), endMs = Math.min(span.endMs, cue.endMs);
      if (endMs <= startMs) continue;
      const shift = span.outputStartMs - span.startMs;
      const id = `overlay-${overlayIndex++}`;
      if (!asset) overlays.push(graphic(overlay, (startMs + shift) / rate, (endMs + shift) / rate, id));
      else {
        const mediaStart = overlay.sourceInMs + startMs - cue.startMs;
        const length = asset.type === 'video' ? Math.min(endMs - startMs, (asset.durationMs ?? 0) - mediaStart) : endMs - startMs;
        if (length <= 0) continue;
        const tag = asset.type === 'video' ? 'video' : 'img';
        const scaleStyle = overlay.layout === 'pip' && overlay.scale ? ` style="width:${overlay.scale}%"` : '';
        overlays.push(`<${tag} id="${id}" class="clip media-overlay ${overlay.layout} ${overlay.position}"${scaleStyle} src="./assets/${escapeHtml(relative!)}" data-start="${sec((startMs + shift) / rate)}" data-duration="${sec(length / rate)}" data-track-index="2"${tag === 'video' ? ` muted playsinline${rateAttr} data-media-start="${sec(mediaStart)}"` : ''}></${tag}>`);
      }
    }
  }
  if (overlayTasks.length) await Promise.all(overlayTasks);
  const captionEntries = project.captions.enabled ? outputCaptions.flatMap(cue => talkCaptionStates(cue, project.captions).map((state, index) => {
    const chars = Array.from(cue.text), boundaries = [...new Set([0, chars.length, state.visibleEnd,
      state.activeStart ?? 0, state.activeEnd ?? 0])].sort((a, b) => a - b);
    const text = boundaries.slice(0, -1).map((start, index) => {
      const end = boundaries[index + 1], visible = start < state.visibleEnd;
      const active = visible && state.activeStart !== undefined && start >= state.activeStart && end <= state.activeEnd!;
      return `<span class="${visible ? active ? 'active' : '' : 'unrevealed'}">${escapeHtml(chars.slice(start, end).join(''))}</span>`;
    }).join('');
    return `<div class="caption ${project.captions.position} effect-${project.captions.highlight}" id="caption-${escapeHtml(cue.id)}-${index}" data-animate-start="${sec(state.startMs / rate)}" data-animate-duration="${sec((state.endMs - state.startMs) / rate)}"><p>${text}</p></div>`;
  })).join('\n') : '';
  const margin = talkCaptionMargins(width, height);
  const sizeScale = project.captions.size === 'compact' ? 0.82 : project.captions.size === 'large' ? 1.2 : 1;
  const size = Math.round(width * (portrait ? .055 : .036) * sizeScale);
  const pipSize = presenter?.size ?? 28;
  const pipCorner = presenter?.corner ?? 'bottom-right';
  const pipShape = presenter?.shape ?? 'rounded';
  const pipTheme = presenter?.theme ?? 'midnight';
  const pipInsetX = portrait ? '4.5%' : '3.5%';
  const pipInsetY = portrait ? '6%' : '5.5%';
  const pipPosCss = pipCorner === 'top-right'
    ? `top:${pipInsetY};right:${pipInsetX};bottom:auto;left:auto`
    : pipCorner === 'top-left'
      ? `top:${pipInsetY};left:${pipInsetX};bottom:auto;right:auto`
      : pipCorner === 'bottom-left'
        ? `bottom:${portrait ? '14%' : '9%'};left:${pipInsetX};top:auto;right:auto`
        : `bottom:${portrait ? '14%' : '9%'};right:${pipInsetX};top:auto;left:auto`;

  const fontFaceCss = fontAssetRel
    ? `@font-face{font-family:"VoxVideoFont";src:url("./${escapeHtml(fontAssetRel)}") format("${font.fontFormat ?? 'truetype'}");font-weight:100 900;font-display:block}`
    : '';
  const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'self'; media-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'unsafe-inline'; img-src 'self' data:">
<style>
${fontFaceCss}
*{box-sizing:border-box}html,body{margin:0;width:100%;height:100%;overflow:hidden;background:#08090b}body{font-family:${font.cssFontFamily};color:#fff}#stage{position:relative;width:${width}px;height:${height}px;overflow:hidden;background:#080c13}
.base{position:absolute;inset:0;width:100%;height:100%;object-fit:${crop ? 'cover' : 'contain'};object-position:${crop ? `${framing.x}% ${framing.y}%` : 'center'};z-index:1}
.base.presenter-pip{${pipPosCss};width:${pipSize}%;height:auto;aspect-ratio:${pipShape === 'circle' ? '1 / 1' : portrait ? '3 / 4' : '16 / 10'};object-fit:cover;object-position:${framing.x}% ${framing.y}%;border-radius:${pipShape === 'circle' ? '50%' : `${Math.round(width * .02)}px`};border:3px solid rgba(108,229,255,.55);box-shadow:0 16px 42px rgba(0,0,0,.55);z-index:4}
#slide-layer,#overlay-layer,#caption-layer{position:absolute;inset:0;pointer-events:none}#slide-layer{z-index:1}#overlay-layer{z-index:2}#caption-layer{z-index:5}.caption,.graphic,.talk-slide{visibility:hidden;opacity:0}
.talk-progress{position:absolute;top:0;left:0;right:0;height:${portrait ? 6 : 4}px;background:rgba(255,255,255,.1);z-index:6;pointer-events:none}.talk-progress span{display:block;width:100%;height:100%;background:linear-gradient(90deg,#6ce5ff,#d9ff69);transform-origin:left center;transform:scaleX(0)}
.talk-slide{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;padding:${portrait ? '110px 52px 260px' : '72px 86px 136px'};background:radial-gradient(circle at 82% 16%,rgba(108,229,255,.16),transparent 34%),radial-gradient(circle at 14% 84%,rgba(123,245,184,.12),transparent 36%),linear-gradient(155deg,#0f1724 0%,#080c13 100%)}
.ts-grid{position:absolute;inset:0;opacity:.22;background-image:radial-gradient(rgba(255,255,255,.16) 1.5px,transparent 1.5px);background-size:36px 36px}
.ts-card{position:relative;width:100%;max-width:${portrait ? '960px' : '1520px'};min-height:${portrait ? '62%' : '72%'};display:flex;flex-direction:column;justify-content:space-between;padding:${portrait ? '46px 44px' : '42px 52px'};border-radius:30px;border:1px solid rgba(255,255,255,.1);background:linear-gradient(180deg,rgba(20,28,42,.92) 0%,rgba(12,17,27,.95) 100%);box-shadow:0 24px 68px rgba(0,0,0,.42)}
.ts-meta{display:flex;justify-content:space-between;font-size:${portrait ? 20 : 17}px;font-weight:700;letter-spacing:.14em;color:rgba(218,233,248,.5);padding-bottom:16px;border-bottom:1px solid rgba(255,255,255,.08)}
.ts-inner{flex:1;display:flex;flex-direction:column;justify-content:center;gap:${portrait ? 24 : 20}px;padding-top:20px;padding-right:${!portrait && presenter && pipCorner.endsWith('right') ? `${Math.min(28, Math.round(pipSize * 0.72))}%` : '0'};padding-left:${!portrait && presenter && pipCorner.endsWith('left') ? `${Math.min(28, Math.round(pipSize * 0.72))}%` : '0'}}
.ts-kicker{display:inline-flex;align-items:center;gap:10px;align-self:flex-start;padding:8px 20px;border-radius:999px;background:rgba(108,229,255,.12);border:1px solid rgba(108,229,255,.32);color:#8eedff;font-size:${portrait ? 24 : 19}px;font-weight:750}
.ts-dot{width:9px;height:9px;border-radius:50%;background:#6ce5ff}
.ts-hero{margin:0;font-size:${portrait ? 72 : 58}px;line-height:1.22;font-weight:850;color:#f6fbff;text-wrap:balance}
.ts-head{margin:0;font-size:${portrait ? 52 : 44}px;line-height:1.26;font-weight:800;color:#f4f9ff;text-wrap:balance}
.ts-sub{margin:0;font-size:${portrait ? 32 : 26}px;line-height:1.48;color:rgba(222,235,248,.78)}
.ts-rule{width:${portrait ? 190 : 160}px;height:6px;border-radius:999px;background:linear-gradient(90deg,#6ce5ff,#d9ff69);transform-origin:left center}
.ts-stat{display:flex;align-items:baseline;gap:14px;flex-wrap:wrap}.ts-stat-val{font-size:${portrait ? 136 : 120}px;line-height:1;font-weight:900;color:#d9ff69;font-variant-numeric:tabular-nums}.ts-stat-unit{font-size:${portrait ? 46 : 40}px;font-weight:800;color:#6ce5ff}
.ts-bullets{list-style:none;margin:0;padding:0;display:grid;gap:16px}.ts-bullet{display:flex;align-items:center;gap:18px;padding:18px 22px;border-radius:18px;background:rgba(255,255,255,.05);border:1px solid rgba(108,229,255,.18);font-size:${portrait ? 32 : 27}px;font-weight:700;color:#f3f8ff}
.ts-idx{flex:none;display:grid;place-items:center;width:46px;height:46px;border-radius:12px;background:rgba(108,229,255,.16);color:#8eedff;font-size:22px;font-weight:850}
.ts-compare{display:grid;grid-template-columns:${portrait ? '1fr' : '1fr 1fr'};gap:18px}.ts-cmp-card{padding:24px;border-radius:20px;background:rgba(255,255,255,.04);border:1px solid rgba(255,255,255,.12);display:grid;gap:10px}.ts-cmp-card.is-accent{background:linear-gradient(160deg,rgba(108,229,255,.14),rgba(217,255,105,.1));border-color:rgba(217,255,105,.4)}.ts-cmp-card b{font-size:${portrait ? 26 : 22}px;color:#d9ff69}.ts-cmp-card p{margin:0;font-size:${portrait ? 34 : 28}px;font-weight:700;color:#fff}
.ts-steps{position:relative}.ts-rail{position:absolute;pointer-events:none;fill:none;stroke:#6ce5ff;stroke-width:4;stroke-linecap:round;opacity:.7}.ts-rail.is-v{left:30px;top:24px;width:24px;height:calc(100% - 48px)}.ts-rail.is-h{left:40px;top:44px;width:calc(100% - 80px);height:24px}.ts-steps-list{position:relative;display:grid;gap:18px;grid-template-columns:${portrait ? '1fr' : 'repeat(auto-fit,minmax(0,1fr))'}}.ts-step{display:flex;flex-direction:${portrait ? 'row' : 'column'};align-items:${portrait ? 'center' : 'flex-start'};gap:16px;padding:18px 20px;border-radius:18px;background:rgba(255,255,255,.045);border:1px solid rgba(255,255,255,.1)}.ts-step-num{flex:none;display:grid;place-items:center;width:48px;height:48px;border-radius:50%;background:#0f2433;border:2px solid #6ce5ff;color:#d9ff69;font-size:21px;font-weight:900}.ts-step strong{font-size:${portrait ? 30 : 25}px}.ts-step p{margin:4px 0 0;font-size:${portrait ? 24 : 20}px;color:rgba(220,235,248,.76)}
.ts-quote{display:flex;align-items:stretch;gap:22px}.ts-quote-bar{flex:none;width:9px;border-radius:999px;background:linear-gradient(180deg,#d9ff69,#6ce5ff);transform-origin:top center}.ts-quote-text{margin:0;font-size:${portrait ? 56 : 46}px;line-height:1.34;font-weight:820;color:#f6fbff;text-wrap:balance}

/* Presenter theme overrides: obsidian & warm whiteboard */
#stage.presenter-theme-obsidian .talk-slide{background:radial-gradient(circle at 80% 18%,rgba(217,255,105,.12),transparent 34%),#0b0c10}
#stage.presenter-theme-obsidian .ts-card{background:linear-gradient(180deg,#161820,#101116);border-color:rgba(255,255,255,.1)}
#stage.presenter-theme-obsidian .ts-kicker{background:rgba(217,255,105,.12);border-color:rgba(217,255,105,.38);color:#e2ff8c}
#stage.presenter-theme-obsidian .ts-dot,#stage.presenter-theme-obsidian .ts-rule{background:#d9ff69}
#stage.presenter-theme-obsidian .base.presenter-pip{border-color:rgba(217,255,105,.65)}
#stage.presenter-theme-whiteboard .talk-slide{background:radial-gradient(circle at 82% 18%,rgba(47,122,87,.09),transparent 34%),#f6f1e4;color:#1d2621}
#stage.presenter-theme-whiteboard .ts-grid{opacity:.42;background-image:radial-gradient(rgba(42,58,48,.16) 1.5px,transparent 1.5px)}
#stage.presenter-theme-whiteboard .ts-card{background:#fffdf7;border:2px solid rgba(47,122,87,.35);box-shadow:12px 14px 0 rgba(42,58,48,.11)}
#stage.presenter-theme-whiteboard .ts-meta{color:rgba(30,37,32,.48);border-bottom-color:rgba(30,37,32,.1)}
#stage.presenter-theme-whiteboard .ts-kicker{background:rgba(47,122,87,.12);border-color:rgba(47,122,87,.4);color:#20573d}
#stage.presenter-theme-whiteboard .ts-dot{background:#2f7a57}
#stage.presenter-theme-whiteboard .ts-hero,#stage.presenter-theme-whiteboard .ts-head,#stage.presenter-theme-whiteboard .ts-quote-text,#stage.presenter-theme-whiteboard .ts-bullet,#stage.presenter-theme-whiteboard .ts-cmp-card p,#stage.presenter-theme-whiteboard .ts-step strong{color:#1d2621}
#stage.presenter-theme-whiteboard .ts-sub,#stage.presenter-theme-whiteboard .ts-step p{color:rgba(30,37,32,.72)}
#stage.presenter-theme-whiteboard .ts-rule{background:linear-gradient(90deg,#2f7a57,#e06238)}
#stage.presenter-theme-whiteboard .ts-stat-val{color:#2f7a57}#stage.presenter-theme-whiteboard .ts-stat-unit{color:#d9532f}
#stage.presenter-theme-whiteboard .ts-bullet,#stage.presenter-theme-whiteboard .ts-cmp-card,#stage.presenter-theme-whiteboard .ts-step{background:#f8f4ea;border-color:rgba(47,122,87,.22)}
#stage.presenter-theme-whiteboard .ts-cmp-card.is-accent{background:rgba(47,122,87,.1);border-color:rgba(47,122,87,.45)}
#stage.presenter-theme-whiteboard .ts-cmp-card b,#stage.presenter-theme-whiteboard .ts-idx{color:#20573d;background:rgba(47,122,87,.14)}
#stage.presenter-theme-whiteboard .ts-cmp-card b{background:none}
#stage.presenter-theme-whiteboard .ts-rail{stroke:#2f7a57}#stage.presenter-theme-whiteboard .ts-step-num{background:#fffdf7;border-color:#2f7a57;color:#20573d}
#stage.presenter-theme-whiteboard .ts-quote-bar{background:linear-gradient(180deg,#2f7a57,#e06238)}
#stage.presenter-theme-whiteboard .base.presenter-pip{border-color:#2f7a57;box-shadow:8px 10px 0 rgba(42,58,48,.16)}
#stage.presenter-theme-whiteboard .talk-progress{background:rgba(30,37,32,.1)}#stage.presenter-theme-whiteboard .talk-progress span{background:#2f7a57}
#stage.presenter-theme-whiteboard .caption{color:#1d2621;text-shadow:0 2px 0 rgba(255,253,247,.96),0 0 16px rgba(255,253,247,.96)}
#stage.presenter-theme-whiteboard .caption .active{color:#d9532f}

.caption{position:absolute;inset:0;display:flex;justify-content:center;align-items:flex-end;padding:0 ${margin.right}% ${margin.bottom}% ${margin.left}%;font-size:${size}px;line-height:1.4;font-weight:800;text-align:center;text-shadow:0 2px 6px #000,0 0 12px #000}.caption.lower-middle{align-items:flex-end;padding:0 ${margin.right}% ${portrait ? 24 : 16}% ${margin.left}%}.caption.center{align-items:center;padding:0 ${margin.right}% 0 ${margin.left}%}.caption.top{align-items:flex-start;padding:${margin.top}% ${margin.right}% 0 ${margin.left}%}.caption p{margin:0;white-space:pre-wrap;overflow-wrap:anywhere}.caption span{display:inline}.caption .unrevealed{visibility:hidden}.caption .active{color:#d9ff69}.effect-box .active{background:#253b2be6;border-radius:.15em;box-shadow:0 0 0 .08em #253b2be6}.effect-scale .active{display:inline-block;transform:scale(1.08)}
#stage.presenter-mode .caption.bottom{padding-bottom:${portrait ? '6%' : '4%'};font-size:${Math.round(size * 0.8)}px}
#stage.presenter-mode .caption.lower-middle{padding-bottom:${portrait ? '20%' : '13%'};font-size:${Math.round(size * 0.8)}px}
#stage.presenter-mode .caption.center,#stage.presenter-mode .caption.top{font-size:${Math.round(size * 0.8)}px}
.media-overlay,.graphic{position:absolute}.media-overlay{object-fit:contain;background:#101113}.cover{inset:0;width:100%;height:100%}.pip{width:40%;height:30%;border-radius:${Math.round(width * .015)}px;overflow:hidden;box-shadow:0 8px 32px #0005}.top-right.pip{top:15%;right:5%}.top-left.pip{top:15%;left:5%}.bottom-right.pip{bottom:18%;right:5%}.bottom-left.pip{bottom:18%;left:5%}.graphic{display:grid;place-items:center;padding:5%;text-align:center}.graphic p{position:relative;margin:0;white-space:pre-wrap;overflow-wrap:anywhere;font-size:${Math.round(width * .037)}px;line-height:1.5;font-weight:750}.graphic.cover p{max-width:78%;font-size:${Math.round(width * .055)}px}.callout{background:#141c20ed;color:#d9ff69;border:2px solid #d9ff6960}.whiteboard{background:#fff9ed;color:#26302a}.sketch{position:absolute;inset:5%;width:90%;height:90%;fill:none;stroke:#345c42;stroke-width:3;stroke-linecap:round;stroke-linejoin:round}.whiteboard p{padding-bottom:8%}
</style><script src="./gsap.min.js"></script><script>window.__timelines={};</script></head><body>
<main id="stage" class="${presenter ? `presenter-mode presenter-${escapeHtml(pipCorner)} presenter-${escapeHtml(pipShape)} presenter-theme-${escapeHtml(pipTheme)}` : ''}" data-composition-id="talk-root" data-start="0" data-duration="${sec(durationMs)}" data-width="${width}" data-height="${height}">
${presenter ? `<div id="slide-layer" data-composition-id="talk-slides" data-start="0" data-track-index="1">${slidesMarkup}</div><div class="talk-progress"><span data-talk-progress="1"></span></div>` : ''}
${base}
<div id="overlay-layer" data-composition-id="talk-overlays" data-start="0" data-track-index="2">${overlays.join('\n')}</div>
<div id="caption-layer" data-composition-id="talk-captions" data-start="0" data-track-index="3" data-timeline-role="captions">${captionEntries}</div>
<audio id="voice" class="clip" src="./assets/voice.wav" preload="auto" data-start="0" data-duration="${sec(durationMs)}" data-track-index="5"></audio>
</main><script>
function timedLayer(selector){const tl=gsap.timeline({paused:true});for(const el of document.querySelectorAll(selector)){const start=Number(el.dataset.animateStart),length=Number(el.dataset.animateDuration);tl.set(el,{autoAlpha:0},0);tl.fromTo(el,{autoAlpha:1},{autoAlpha:1,duration:length,immediateRender:false,ease:"none"},start);for(const item of el.querySelectorAll("[data-reveal]")){const order=Number(item.dataset.reveal)||0;const off=Math.min(length*0.3,order*0.09);const dur=Math.max(0.16,Math.min(0.4,length*0.3));tl.fromTo(item,{autoAlpha:0,y:18},{autoAlpha:1,y:0,duration:dur,ease:"power2.out",immediateRender:false},start+off)}const steps=el.querySelectorAll("[data-step-reveal]");if(steps.length){const span=Math.max(0.2,length*0.56);const gap=steps.length>1?Math.min(0.45,span/steps.length):0;const dur=Math.max(0.18,Math.min(0.38,length*0.28));steps.forEach((item,idx)=>{const at=start+0.12+idx*gap;tl.fromTo(item,{autoAlpha:0,y:20},{autoAlpha:1,y:0,duration:dur,ease:"power2.out",immediateRender:false},Math.min(start+Math.max(0,length-dur),at))})}for(const bar of el.querySelectorAll("[data-grow-x]")){tl.fromTo(bar,{scaleX:0},{scaleX:1,duration:Math.min(0.45,length*0.35),ease:"power2.out",immediateRender:false},start+0.08)}for(const bar of el.querySelectorAll("[data-grow-y]")){tl.fromTo(bar,{scaleY:0},{scaleY:1,duration:Math.min(0.45,length*0.35),ease:"power2.out",immediateRender:false},start+0.08)}for(const p of el.querySelectorAll(".sketch path,.slide-draw")){tl.fromTo(p,{strokeDasharray:1,strokeDashoffset:1},{strokeDashoffset:0,duration:Math.min(.7,length),ease:"none",immediateRender:false},start)}tl.set(el,{autoAlpha:0},start+length)}tl.set({}, {}, ${sec(durationMs)});return tl}
${presenter ? `const slideTl=timedLayer(".talk-slide[data-animate-start]");const pBar=document.querySelector("[data-talk-progress]");if(pBar){slideTl.fromTo(pBar,{scaleX:0},{scaleX:1,duration:${sec(durationMs)},ease:"none"},0)}window.__timelines["talk-slides"]=slideTl;` : ''}
window.__timelines["talk-overlays"]=timedLayer(".graphic[data-animate-start]");window.__timelines["talk-captions"]=timedLayer(".caption[data-animate-start]");const tl=gsap.timeline({paused:true});tl.set({}, {}, ${sec(durationMs)});window.__timelines["talk-root"]=tl;
</script><script src="./hyperframe.runtime.iife.js"></script><script>window.addEventListener("load",function(){if(window.parent===window)return;var d=Number("${sec(durationMs)}")||0;if(d<=0)return;setTimeout(function(){window.parent.postMessage({source:"hf-preview",type:"ready"},"*");window.parent.postMessage({source:"hf-preview",type:"timeline",durationSeconds:d,durationInFrames:Math.max(1,Math.ceil(d*30)),compositionWidth:${width},compositionHeight:${height}},"*");},20);});</script></body></html>`;
  const entryUrl = path.join(workspace, 'index.html');
  await writeFile(entryUrl, html);
  return { entryUrl, workspace, durationMs };
}
