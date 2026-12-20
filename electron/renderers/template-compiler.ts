import { createRequire } from 'node:module';
import { access, copyFile, link, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { CustomHtmlScene, EditPlan, Scene } from '../../shared/edit-plan.js';
import type { DeclarativeTemplatePack } from '../../shared/cli-contract.js';
import { captionStates } from '../../shared/caption-highlights.js';
import {
  deriveCornerBadge,
  deriveHookTitle,
  deriveKnowledgeSlide,
  resolvePackagingTemplate,
  type KnowledgeSlide,
  type PackagingTemplateDefinition
} from '../../shared/templates.js';
import { assertResolvedPlan, type PreparedComposition } from './renderer.js';
import { defaultResolvedVideoFont, type ResolvedVideoFont } from '../../shared/fonts.js';

const require = createRequire(import.meta.url);

let cachedPatchedRuntime: string | undefined;

async function materializeAsset(source: string, target: string): Promise<void> {
  try { await access(target); return; } catch { /* Target not yet created. */ }
  try { await link(source, target); }
  catch { await copyFile(source, target); }
}

async function loadPatchedRuntime(runtimeSource: string): Promise<string> {
  if (cachedPatchedRuntime) return cachedPatchedRuntime;
  cachedPatchedRuntime = patchRuntimeDuration(await readFile(runtimeSource, 'utf8'));
  return cachedPatchedRuntime;
}

export type AssetPathResolver = (assetId: string) => Promise<string> | string;
export type FontResolver = (fontId?: string) => ResolvedVideoFont;

export interface CompileTemplateOptions {
  baseDir?: string;
  templatePack?: DeclarativeTemplatePack;
}

export async function prepareRuntimeFiles(workspace: string): Promise<void> {
  await mkdir(workspace, { recursive: true });
  const runtimeSource = require.resolve('@hyperframes/core/runtime');
  const gsapSource = require.resolve('gsap/dist/gsap.min.js');
  await Promise.all([
    loadPatchedRuntime(runtimeSource).then(runtime => writeFile(path.join(workspace, 'hyperframe.runtime.iife.js'), runtime)),
    materializeAsset(gsapSource, path.join(workspace, 'gsap.min.js'))
  ]);
}

function safeJsonForScript(value: unknown): string {
  return JSON.stringify(value).replace(/<\//gu, '<\\/');
}

function safeAssetKey(key: string): string {
  return key.replace(/[^a-zA-Z0-9_-]+/gu, '-').replace(/^-+|-+$/gu, '').slice(0, 40) || 'asset';
}

function extractDocumentParts(rawHtml: string): { html: string; css: string; script: string } {
  const isFullDoc = /<!doctype|<html\b|<body\b/iu.test(rawHtml);
  if (!isFullDoc) return { html: rawHtml, css: '', script: '' };
  const styles: string[] = [];
  const scripts: string[] = [];
  const withoutStyles = rawHtml.replace(/<style\b[^>]*>([\s\S]*?)<\/style>/giu, (_, body: string) => {
    if (body.trim()) styles.push(body.trim());
    return '';
  });
  const bodyMatch = withoutStyles.match(/<body\b[^>]*>([\s\S]*?)<\/body>/iu);
  const bodyContent = (bodyMatch ? bodyMatch[1] : withoutStyles).replace(/<script\b([^>]*)>([\s\S]*?)<\/script>/giu, (_, attrs: string, body: string) => {
    if (!/\bsrc\s*=/iu.test(attrs) && body.trim()) scripts.push(body.trim());
    return '';
  });
  return { html: bodyContent.trim(), css: styles.join('\n'), script: scripts.join('\n') };
}

function applyTemplatePack(
  base: PackagingTemplateDefinition,
  pack?: DeclarativeTemplatePack
): PackagingTemplateDefinition {
  if (!pack) return base;
  return {
    ...base,
    name: pack.name || base.name,
    accent: pack.accent ?? base.accent,
    surface: pack.surface ?? base.surface,
    defaultCaptionStyle: pack.captionStyle ?? base.defaultCaptionStyle,
    chrome: {
      hookBanner: pack.chrome?.hookBanner ?? base.chrome.hookBanner,
      cornerBadge: pack.chrome?.cornerBadge ?? base.chrome.cornerBadge,
      progressBar: pack.chrome?.progressBar ?? base.chrome.progressBar,
      progressPosition: pack.chrome?.progressPosition ?? base.chrome.progressPosition
    }
  };
}

interface CompiledCustomScene {
  index: number;
  sceneId: string;
  startSec: number;
  endSec: number;
  durationSec: number;
  markup: string;
  css: string;
  script?: string;
  hideCaptions: boolean;
  hideChrome: boolean;
  sceneData: {
    id: string;
    index: number;
    startSec: number;
    endSec: number;
    durationSec: number;
    script: string;
    keywords: string[];
    width: number;
    height: number;
    cues: Array<{
      id: string;
      text: string;
      startSec: number;
      endSec: number;
      localStartSec: number;
      localEndSec: number;
      words: Array<{
        text: string;
        startSec: number;
        endSec: number;
        localStartSec: number;
        localEndSec: number;
      }>;
    }>;
  };
}

async function resolveCustomHtmlScene(
  scene: Scene,
  index: number,
  plan: EditPlan,
  workspace: string,
  baseDir: string,
  rate: number
): Promise<CompiledCustomScene> {
  const custom: CustomHtmlScene | undefined = scene.visual.customHtml;
  if (!custom) throw new Error(`自定义分镜 ${scene.id} 缺少 customHtml 配置`);
  let rawHtml = custom.html ?? '';
  if (!rawHtml && custom.htmlFile) {
    const filePath = path.isAbsolute(custom.htmlFile) ? custom.htmlFile : path.resolve(baseDir, custom.htmlFile);
    rawHtml = await readFile(filePath, 'utf8');
  }
  const extracted = extractDocumentParts(rawHtml);
  let html = extracted.html;
  let css = [extracted.css, custom.css ?? ''].filter(Boolean).join('\n');
  let script = [extracted.script, custom.script ?? ''].filter(Boolean).join('\n').trim() || undefined;

  if (custom.assets) {
    const replacements = new Map<string, string>();
    const tasks: Promise<unknown>[] = [];
    for (const [key, rawAssetPath] of Object.entries(custom.assets)) {
      const resolved = path.isAbsolute(rawAssetPath) ? rawAssetPath : path.resolve(baseDir, rawAssetPath);
      const relative = `assets/custom-${index}-${safeAssetKey(key)}${safeExtension(resolved)}`;
      tasks.push(materializeAsset(resolved, path.join(workspace, relative)));
      replacements.set(`{{asset:${key}}}`, `./${relative}`);
    }
    await Promise.all(tasks);
    for (const [token, relPath] of replacements) {
      html = html.split(token).join(relPath);
      css = css.split(token).join(relPath);
      if (script) script = script.split(token).join(relPath);
    }
  }

  const startSec = Number(seconds(scene.startMs / rate));
  const durationSec = Number(seconds((scene.endMs - scene.startMs) / rate));
  const endSec = Number(seconds(scene.endMs / rate));
  const sceneCues = plan.captions
    .filter(cue => cue.endMs > scene.startMs && cue.startMs < scene.endMs)
    .map(cue => {
      const cueStart = Number(seconds(cue.startMs / rate));
      const cueEnd = Number(seconds(cue.endMs / rate));
      return {
        id: cue.id,
        text: cue.text,
        startSec: cueStart,
        endSec: cueEnd,
        localStartSec: Math.max(0, Number((cueStart - startSec).toFixed(3))),
        localEndSec: Math.max(0, Number((cueEnd - startSec).toFixed(3))),
        words: cue.tokens.map(token => {
          const wStart = Number(seconds(token.startMs / rate));
          const wEnd = Number(seconds(token.endMs / rate));
          return {
            text: token.text,
            startSec: wStart,
            endSec: wEnd,
            localStartSec: Math.max(0, Number((wStart - startSec).toFixed(3))),
            localEndSec: Math.max(0, Number((wEnd - startSec).toFixed(3)))
          };
        })
      };
    });

  return {
    index,
    sceneId: scene.id,
    startSec,
    endSec,
    durationSec,
    markup: `<section id="custom-scene-${index}" class="custom-scene" data-scene-id="${escapeHtml(scene.id)}" data-animate-start="${seconds(scene.startMs / rate)}" data-animate-duration="${seconds((scene.endMs - scene.startMs) / rate)}">${html}</section>`,
    css,
    script,
    hideCaptions: Boolean(custom.hideCaptions),
    hideChrome: Boolean(custom.hideChrome),
    sceneData: {
      id: scene.id,
      index,
      startSec,
      endSec,
      durationSec,
      script: scene.script,
      keywords: scene.visual.intent.keywords,
      width: plan.canvas.width,
      height: plan.canvas.height,
      cues: sceneCues
    }
  };
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, character => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[character]!);
}

function seconds(milliseconds: number): string {
  return (milliseconds / 1000).toFixed(3).replace(/0+$/u, '').replace(/\.$/u, '');
}

function safeExtension(file: string): string {
  const extension = path.extname(file).toLowerCase();
  return /^\.[a-z0-9]{1,8}$/u.test(extension) ? extension : '.bin';
}

/** @hyperframes/core 0.8.38 advertises every finite timeline as at least one
 * second. That leaves sub-second compositions blank after their real end.
 * Keep its transport contract but use our 30-fps minimum of one frame. */
function patchRuntimeDuration(runtime: string): string {
  const floor = 'Math.max(1,k||1,A??0)';
  if (runtime.split(floor).length !== 2) throw new Error('渲染运行库已变化，请更新短视频时长适配');
  return runtime.replace(floor, 'Math.max(1/30,k||1/30,A??0)');
}

function cueMarkup(plan: EditPlan): string {
  const rate = plan.output.playbackRate;
  const pos = plan.template.captionPosition ?? 'bottom';
  const size = plan.template.captionSize ?? 'standard';
  let captionIndex = 0;
  return plan.captions.flatMap(cue => {
    const chars = Array.from(cue.text);
    let cursor = 0;
    const ranges = cue.highlightUnits ?? cue.tokens.map(token => {
      const startChar = cursor; cursor += Array.from(token.text).length;
      return { startChar, endChar: cursor };
    });
    const boundaries = [...new Set([0, chars.length, ...ranges.flatMap(range => [range.startChar, range.endChar])])].sort((a, b) => a - b);
    return captionStates(cue, plan.template.captionHighlight).map(active => {
      const words = boundaries.slice(0, -1).map((start, index) => {
        const end = boundaries[index + 1];
        const selected = active.startChar !== undefined && start >= active.startChar && end <= active.endChar!;
        return `<span${selected ? ' class="active"' : ''}>${escapeHtml(chars.slice(start, end).join(''))}</span>`;
      }).join('');
      const id = `caption-${captionIndex++}`;
      return `<div id="${id}" class="caption ${escapeHtml(plan.template.captionStyle)} pos-${escapeHtml(pos)} size-${escapeHtml(size)}" data-animate-start="${seconds(active.startMs / rate)}" data-animate-duration="${seconds((active.endMs - active.startMs) / rate)}" aria-label="${escapeHtml(cue.text)}">${words}</div>`;
    });
  }).join('\n');
}

function highlightTitleMarkup(title: string, highlight?: string): string {
  if (!highlight) return escapeHtml(title);
  const index = title.indexOf(highlight);
  if (index < 0) return escapeHtml(title);
  return `${escapeHtml(title.slice(0, index))}<mark class="slide-mark">${escapeHtml(highlight)}</mark>${escapeHtml(title.slice(index + highlight.length))}`;
}

function knowledgeSlideMarkup(
  slide: KnowledgeSlide,
  startMs: number,
  durationMs: number,
  index: number,
  totalScenes: number,
  portrait: boolean
): string {
  const stepCode = `${String(index + 1).padStart(2, '0')} / ${String(Math.max(1, totalScenes)).padStart(2, '0')}`;
  const kicker = slide.kicker ? `<div class="slide-kicker" data-reveal="0"><span class="kicker-dot"></span><span>${escapeHtml(slide.kicker)}</span></div>` : '';
  const tags = slide.tags?.length
    ? `<div class="slide-tags" data-reveal="3">${slide.tags.map(tag => `<span class="slide-tag"># ${escapeHtml(tag)}</span>`).join('')}</div>`
    : '';
  let body = '';

  if (slide.layout === 'title-card') {
    body = `
      ${kicker}
      <h2 class="slide-hero" data-reveal="1">${highlightTitleMarkup(slide.title, slide.highlight)}</h2>
      <div class="slide-rule" data-grow-x="1"></div>
      ${slide.subtitle ? `<p class="slide-sub" data-reveal="2">${escapeHtml(slide.subtitle)}</p>` : ''}
      ${tags}
    `;
  } else if (slide.layout === 'big-stat') {
    body = `
      ${kicker}
      <div class="stat-lockup" data-reveal="1">
        <span class="stat-value">${escapeHtml(slide.stat ?? '')}</span>
        ${slide.unit ? `<span class="stat-unit">${escapeHtml(slide.unit)}</span>` : ''}
      </div>
      <div class="slide-rule" data-grow-x="1"></div>
      <h2 class="slide-heading" data-reveal="2">${escapeHtml(slide.title)}</h2>
      ${slide.subtitle ? `<p class="slide-sub" data-reveal="3">${escapeHtml(slide.subtitle)}</p>` : ''}
    `;
  } else if (slide.layout === 'bullet-list' && slide.items?.length) {
    const items = slide.items.map((item, idx) => `
      <li class="bullet-card" data-step-reveal="${idx}">
        <span class="bullet-index">${String(idx + 1).padStart(2, '0')}</span>
        <span class="bullet-copy">${escapeHtml(item)}</span>
      </li>`).join('');
    body = `
      ${kicker}
      <h2 class="slide-heading" data-reveal="1">${escapeHtml(slide.title)}</h2>
      <ol class="bullet-grid">${items}</ol>
    `;
  } else if (slide.layout === 'comparison' && slide.compare) {
    body = `
      ${kicker}
      <h2 class="slide-heading" data-reveal="1">${escapeHtml(slide.title)}</h2>
      <div class="compare-grid">
        <div class="compare-card is-left" data-step-reveal="0">
          <div class="compare-label"><span class="compare-badge">A</span>${escapeHtml(slide.compare.left.label)}</div>
          <p class="compare-detail">${escapeHtml(slide.compare.left.detail)}</p>
        </div>
        <div class="compare-vs" data-reveal="2">VS</div>
        <div class="compare-card is-right" data-step-reveal="1">
          <div class="compare-label"><span class="compare-badge">B</span>${escapeHtml(slide.compare.right.label)}</div>
          <p class="compare-detail">${escapeHtml(slide.compare.right.detail)}</p>
        </div>
      </div>
    `;
  } else if (slide.layout === 'process-steps' && slide.steps?.length) {
    const count = slide.steps.length;
    const connector = portrait
      ? `<svg class="steps-rail is-vertical" viewBox="0 0 24 400" preserveAspectRatio="none" aria-hidden="true"><path class="slide-draw" pathLength="1" d="M12 18 L12 382"/></svg>`
      : `<svg class="steps-rail is-horizontal" viewBox="0 0 800 24" preserveAspectRatio="none" aria-hidden="true"><path class="slide-draw" pathLength="1" d="M24 12 L776 12"/></svg>`;
    const nodes = slide.steps.map((step, idx) => `
      <div class="step-node" data-step-reveal="${idx}">
        <span class="step-circle">${String(idx + 1).padStart(2, '0')}</span>
        <div class="step-body">
          <strong>${escapeHtml(step.label)}</strong>
          ${step.detail ? `<p>${escapeHtml(step.detail)}</p>` : ''}
        </div>
      </div>`).join('');
    body = `
      ${kicker}
      <h2 class="slide-heading" data-reveal="1">${escapeHtml(slide.title)}</h2>
      <div class="steps-wrap count-${count}">${connector}<div class="steps-list">${nodes}</div></div>
    `;
  } else {
    body = `
      ${kicker}
      <div class="quote-frame" data-reveal="1">
        <span class="quote-bar" data-grow-y="1"></span>
        <h2 class="quote-text">${highlightTitleMarkup(slide.title, slide.highlight)}</h2>
      </div>
      ${slide.subtitle ? `<p class="slide-sub" data-reveal="2">${escapeHtml(slide.subtitle)}</p>` : ''}
      ${tags}
    `;
  }

  return `<div id="kinetic-${index}" class="kinetic slide-deck layout-${escapeHtml(slide.layout)}" data-animate-start="${seconds(startMs)}" data-animate-duration="${seconds(durationMs)}" data-slide-layout="${escapeHtml(slide.layout)}"><div class="kinetic-grid"></div><div class="slide-orb"></div><div class="slide-surface"><div class="slide-meta"><span>KNOWLEDGE DECK</span><span>${stepCode}</span></div><div class="slide-inner">${body}</div></div></div>`;
}

function kineticMarkup(
  scene: Scene,
  startMs: number,
  durationMs: number,
  index: number,
  totalScenes: number,
  plan: EditPlan,
  template: PackagingTemplateDefinition
): string {
  const portrait = plan.canvas.height > plan.canvas.width;
  if (template.id === 'knowledge-slides' || scene.visual.slide) {
    const slide = scene.visual.slide ?? deriveKnowledgeSlide(scene.script, {
      index,
      totalScenes,
      keywords: scene.visual.intent.keywords,
      storyKeywords: plan.input.storyKeywords
    });
    return knowledgeSlideMarkup(slide, startMs, durationMs, index, totalScenes, portrait);
  }
  if (template.id === 'paper-whiteboard') {
    const stepCode = `${String(index + 1).padStart(2, '0')} / ${String(Math.max(1, totalScenes)).padStart(2, '0')}`;
    const kicker = scene.visual.intent.keywords[0] ?? plan.input.storyKeywords[0] ?? '手绘笔记';
    return `<div id="kinetic-${index}" class="kinetic tpl-paper-whiteboard" data-animate-start="${seconds(startMs)}" data-animate-duration="${seconds(durationMs)}"><div class="kinetic-grid"></div><div class="wb-sheet"><svg class="wb-sketch" viewBox="0 0 800 520" preserveAspectRatio="none" aria-hidden="true"><path class="slide-draw" pathLength="1" d="M22 24 Q400 10 778 26 L772 496 Q390 508 24 492 Z"/><path class="slide-draw wb-underline" pathLength="1" d="M120 432 Q400 416 680 434"/></svg><div class="wb-head" data-reveal="0"><span class="wb-tag">${escapeHtml(kicker)}</span><span class="wb-step">${stepCode}</span></div><p class="wb-body" data-reveal="1">${escapeHtml(scene.script)}</p></div></div>`;
  }
  const kicker = scene.visual.intent.keywords[0] ?? plan.input.storyKeywords[0];
  const kickerHtml = kicker && template.id !== 'cinema-minimal'
    ? `<span class="kinetic-kicker" data-reveal="0">${escapeHtml(kicker)}</span>`
    : '';
  return `<div id="kinetic-${index}" class="kinetic tpl-${escapeHtml(template.id)}" data-animate-start="${seconds(startMs)}" data-animate-duration="${seconds(durationMs)}"><div class="kinetic-grid"></div><div class="kinetic-card">${kickerHtml}<p data-reveal="1">${escapeHtml(scene.script)}</p><span class="kinetic-accent" data-grow-x="1"></span></div></div>`;
}

function chromeMarkup(plan: EditPlan, template: PackagingTemplateDefinition, durationSeconds: string): string {
  const rate = plan.output.playbackRate;
  const totalSec = Number(durationSeconds);
  const parts: string[] = [];
  if (template.chrome.progressBar) {
    parts.push(`<div class="chrome-progress pos-${template.chrome.progressPosition}"><span class="chrome-progress-fill" data-progress-bar="1"></span></div>`);
  }
  if (template.chrome.cornerBadge) {
    const badge = deriveCornerBadge(plan.input.storyKeywords, template.name);
    parts.push(`<div class="chrome-badge tpl-${escapeHtml(template.id)}" data-chrome-in="0.1"><span class="chrome-badge-dot"></span><span>${escapeHtml(badge)}</span></div>`);
  }
  if (template.chrome.hookBanner && plan.scenes.length > 0) {
    const firstSceneSec = (plan.scenes[0].endMs - plan.scenes[0].startMs) / 1000 / rate;
    const hookDuration = Math.max(0.6, Math.min(totalSec, Math.max(2.4, Math.min(3.8, firstSceneSec + 0.6))));
    const hookTitle = deriveHookTitle(plan.input.script, plan.scenes[0].script);
    parts.push(`<div class="chrome-hook tpl-${escapeHtml(template.id)}" data-hook-duration="${hookDuration.toFixed(3)}"><span class="hook-eyebrow">${escapeHtml(template.id === 'commerce-hook' ? '核心亮点' : '重点拆解')}</span><strong>${escapeHtml(hookTitle)}</strong></div>`);
  }
  return parts.join('\n');
}

function compositionCss(
  plan: EditPlan,
  template: PackagingTemplateDefinition,
  font: ResolvedVideoFont,
  fontAssetRel?: string
): string {
  const portrait = plan.canvas.height > plan.canvas.width;
  const square = plan.canvas.height === plan.canvas.width;
  const accent = template.accent;
  const surface = template.surface;
  const mediaInset = template.id === 'info-showcase'
    ? (portrait ? '120px 44px 250px' : '74px 72px 136px')
    : template.id === 'knowledge-slides' || template.id === 'paper-whiteboard'
      ? (portrait ? '130px 48px 250px' : '80px 80px 140px')
      : '0';
  const mediaRadius = template.id === 'info-showcase' || template.id === 'knowledge-slides' || template.id === 'paper-whiteboard' ? '26px' : '0';
  const captionScale = plan.template.captionSize === 'compact' ? 0.82 : plan.template.captionSize === 'large' ? 1.22 : 1;
  const baseCaptionPx = Math.round((portrait ? 66 : 52) * captionScale);
  const slideCaptionPx = Math.round((portrait ? 48 : 38) * captionScale);
  const fontFaceCss = fontAssetRel
    ? `@font-face{font-family:"VoxVideoFont";src:url("./${escapeHtml(fontAssetRel)}") format("${font.fontFormat ?? 'truetype'}");font-weight:100 900;font-display:block}`
    : '';
  return `
    ${fontFaceCss}
    :root{--accent:${accent};--surface:${surface}}
    *{box-sizing:border-box}html,body{margin:0;width:100%;height:100%;overflow:hidden;background:${escapeHtml(surface)}}
    body{font-family:${font.cssFontFamily};color:${template.id === 'paper-whiteboard' ? '#1e2520' : '#fff'}}
    #stage{position:relative;width:${plan.canvas.width}px;height:${plan.canvas.height}px;overflow:hidden;background:${escapeHtml(surface)}}
    #stage>.clip,#stage>[data-composition-id]{position:absolute;inset:0}
    .visual{width:100%;height:100%;object-fit:cover;transform-origin:center center}
    .visual[data-motion]{will-change:transform}
    .visual.contain{object-fit:contain}
    #stage.tpl-info-showcase .visual,#stage.tpl-knowledge-slides .visual,#stage.tpl-paper-whiteboard .visual{inset:${mediaInset};width:calc(100% - ${mediaInset === '0' ? '0px' : portrait ? '88px' : '144px'});height:calc(100% - ${mediaInset === '0' ? '0px' : portrait ? '370px' : '210px'});border-radius:${mediaRadius};border:1px solid rgba(255,255,255,.12);box-shadow:0 24px 70px rgba(0,0,0,.48)}
    #stage.tpl-knowledge-slides .visual,#stage.tpl-paper-whiteboard .visual{width:calc(100% - ${portrait ? '96px' : '160px'});height:calc(100% - ${portrait ? '380px' : '220px'})}
    #stage.tpl-paper-whiteboard .visual{border:3px solid #2a3a30;box-shadow:10px 12px 0 rgba(42,58,48,.16)}
    .shade{position:absolute;inset:0;background:linear-gradient(180deg,rgba(5,8,11,.12) 0%,rgba(5,8,11,.02) 38%,rgba(5,8,11,.78) 100%);pointer-events:none;z-index:2}
    #stage.tpl-cinema-minimal .shade{background:radial-gradient(circle at 50% 45%,transparent 48%,rgba(0,0,0,.58) 100%),linear-gradient(180deg,rgba(0,0,0,.28) 0%,transparent 24%,transparent 68%,rgba(0,0,0,.72) 100%)}
    #stage.tpl-knowledge-slides .shade{background:linear-gradient(180deg,transparent 65%,rgba(6,10,16,.58) 100%)}
    #stage.tpl-paper-whiteboard .shade{background:linear-gradient(180deg,transparent 72%,rgba(246,241,232,.78) 100%)}
    .kinetic,.caption,.custom-scene{position:absolute;inset:0;visibility:hidden;opacity:0}
    #kinetic-layer{z-index:2}#custom-layer{z-index:2;position:absolute;inset:0}#chrome-layer{z-index:3;pointer-events:none}#caption-layer{z-index:4;pointer-events:none}
    .custom-scene{overflow:hidden}
    .kinetic{display:grid;place-items:center;padding:${portrait ? 96 : 68}px;background:radial-gradient(circle at 76% 22%,color-mix(in srgb,var(--accent) 18%,transparent),transparent 34%),linear-gradient(150deg,#151923,${escapeHtml(surface)})}
    .kinetic-grid{position:absolute;inset:0;opacity:.16;background-image:linear-gradient(rgba(255,255,255,.08) 1px,transparent 1px),linear-gradient(90deg,rgba(255,255,255,.08) 1px,transparent 1px);background-size:64px 64px}
    .kinetic-card{position:relative;display:flex;flex-direction:column;align-items:center;gap:${portrait ? 28 : 22}px;max-width:min(86%,1240px);text-align:center}
    .kinetic-kicker{display:inline-flex;align-items:center;padding:10px 22px;border-radius:999px;border:1px solid color-mix(in srgb,var(--accent) 45%,transparent);background:color-mix(in srgb,var(--accent) 12%,#0d1016);color:var(--accent);font-size:${portrait ? 28 : 22}px;font-weight:750;letter-spacing:.06em}
    .kinetic p{position:relative;margin:0;text-align:center;font-size:${portrait ? 86 : 70}px;line-height:1.28;font-weight:850;letter-spacing:-.025em;text-wrap:balance;text-shadow:0 8px 32px rgba(0,0,0,.4)}
    .kinetic-accent{display:block;width:${portrait ? 160 : 130}px;height:6px;border-radius:999px;background:var(--accent);transform-origin:left center}
    .kinetic.tpl-commerce-hook{background:radial-gradient(circle at 80% 18%,rgba(255,209,92,.22),transparent 34%),linear-gradient(155deg,#21170c,#0e0b08)}
    .kinetic.tpl-cinema-minimal{background:radial-gradient(circle at 50% 35%,rgba(240,226,200,.08),transparent 46%),#09090b}
    .kinetic.tpl-cinema-minimal .kinetic-grid{opacity:.04}
    .kinetic.tpl-cinema-minimal p{font-weight:650;letter-spacing:.02em;color:#f7f2e8}
    .kinetic.tpl-cinema-minimal .kinetic-accent{height:2px;opacity:.65}

    /* Paper Whiteboard template (warm paper + SVG hand-drawn strokes, pure CPU friendly) */
    .kinetic.tpl-paper-whiteboard{display:flex;align-items:center;justify-content:center;padding:${portrait ? '138px 56px 260px' : '90px 104px 156px'};background:radial-gradient(circle at 80% 18%,rgba(47,122,87,.09),transparent 36%),#f6f1e4}
    .kinetic.tpl-paper-whiteboard .kinetic-grid{opacity:.42;background-image:radial-gradient(rgba(42,58,48,.16) 1.5px,transparent 1.5px);background-size:36px 36px}
    .wb-sheet{position:relative;width:100%;max-width:${portrait ? '940px' : '1480px'};min-height:${portrait ? '58%' : '68%'};padding:${portrait ? '68px 58px 86px' : '58px 72px 76px'};display:flex;flex-direction:column;justify-content:center;gap:28px;background:#fffdf7;border-radius:16px;box-shadow:12px 14px 0 rgba(42,58,48,.11)}
    .wb-sketch{position:absolute;inset:0;width:100%;height:100%;fill:none;stroke:#2f7a57;stroke-width:4.5;stroke-linecap:round;stroke-linejoin:round;pointer-events:none}
    .wb-underline{stroke:#e06238;stroke-width:6}
    .wb-head{position:relative;display:flex;align-items:center;justify-content:space-between;gap:16px}
    .wb-tag{display:inline-flex;align-items:center;padding:8px 20px;border-radius:999px;background:rgba(47,122,87,.12);border:2px solid rgba(47,122,87,.45);color:#20573d;font-size:${portrait ? 26 : 21}px;font-weight:800}
    .wb-step{font-size:${portrait ? 24 : 19}px;font-weight:750;letter-spacing:.1em;color:rgba(30,37,32,.48)}
    .wb-body{position:relative;margin:0;text-align:left !important;color:#1d2621;font-size:${portrait ? 68 : 54}px !important;line-height:1.36 !important;font-weight:820 !important;text-shadow:none !important;text-wrap:balance}
    #stage.tpl-paper-whiteboard .chrome-progress{background:rgba(30,37,32,.1)}
    #stage.tpl-paper-whiteboard .chrome-badge{background:rgba(255,253,247,.94);border:2px solid rgba(47,122,87,.4);color:#1d2621}

    /* Knowledge Slides (CPU-friendly pure vector / CSS / SVG motion graphics) */
    .kinetic.slide-deck{display:flex;align-items:center;justify-content:center;padding:${portrait ? '138px 64px 270px' : square ? '100px 68px 180px' : '92px 116px 158px'};background:radial-gradient(circle at 82% 16%,rgba(108,229,255,.16),transparent 34%),radial-gradient(circle at 14% 84%,rgba(123,245,184,.12),transparent 36%),linear-gradient(155deg,#0f1724 0%,#080c13 100%)}
    .kinetic.slide-deck .kinetic-grid{opacity:.22;background-image:radial-gradient(rgba(255,255,255,.16) 1.5px,transparent 1.5px);background-size:38px 38px}
    .slide-orb{position:absolute;right:-120px;top:-120px;width:440px;height:440px;border-radius:50%;border:1px solid rgba(108,229,255,.12);pointer-events:none}
    .slide-surface{position:relative;width:100%;max-width:${portrait ? '960px' : '1520px'};min-height:${portrait ? '64%' : '72%'};display:flex;flex-direction:column;justify-content:space-between;padding:${portrait ? '54px 50px' : '46px 56px'};border-radius:34px;border:1px solid rgba(255,255,255,.1);background:linear-gradient(180deg,rgba(20,28,42,.92) 0%,rgba(12,17,27,.95) 100%);box-shadow:0 28px 80px rgba(0,0,0,.44)}
    .slide-meta{display:flex;justify-content:space-between;align-items:center;font-size:${portrait ? 22 : 18}px;font-weight:700;letter-spacing:.14em;color:rgba(218,233,248,.52);padding-bottom:20px;border-bottom:1px solid rgba(255,255,255,.08)}
    .slide-inner{flex:1;display:flex;flex-direction:column;justify-content:center;gap:${portrait ? 30 : 24}px;padding-top:26px}
    .slide-kicker{display:inline-flex;align-items:center;gap:12px;align-self:flex-start;padding:10px 22px;border-radius:999px;background:rgba(108,229,255,.12);border:1px solid rgba(108,229,255,.32);color:#8eedff;font-size:${portrait ? 26 : 21}px;font-weight:750;letter-spacing:.04em}
    .kicker-dot{width:10px;height:10px;border-radius:50%;background:#6ce5ff}
    .slide-hero{margin:0;font-size:${portrait ? 82 : 68}px;line-height:1.2;font-weight:850;letter-spacing:-.025em;color:#f6fbff;text-wrap:balance}
    .slide-heading{margin:0;font-size:${portrait ? 58 : 48}px;line-height:1.24;font-weight:800;letter-spacing:-.02em;color:#f4f9ff;text-wrap:balance}
    .slide-sub{margin:0;font-size:${portrait ? 36 : 29}px;line-height:1.5;font-weight:500;color:rgba(222,235,248,.78);text-wrap:pretty}
    .slide-mark{background:linear-gradient(180deg,transparent 56%,rgba(108,229,255,.28) 56%);color:#d9ff69;padding:0 6px;border-radius:6px}
    .slide-rule{width:${portrait ? 220 : 190}px;height:6px;border-radius:999px;background:linear-gradient(90deg,#6ce5ff,#d9ff69);transform-origin:left center}
    .slide-tags{display:flex;flex-wrap:wrap;gap:14px;margin-top:4px}
    .slide-tag{padding:10px 20px;border-radius:12px;background:rgba(255,255,255,.06);border:1px solid rgba(255,255,255,.1);color:rgba(232,244,255,.86);font-size:${portrait ? 25 : 20}px;font-weight:650}

    .stat-lockup{display:flex;align-items:baseline;gap:18px;flex-wrap:wrap}
    .stat-value{font-size:${portrait ? 156 : 136}px;line-height:1;font-weight:900;letter-spacing:-.04em;font-variant-numeric:tabular-nums;color:#d9ff69}
    .stat-unit{font-size:${portrait ? 52 : 44}px;font-weight:800;color:#6ce5ff}

    .bullet-grid{list-style:none;margin:0;padding:0;display:grid;gap:${portrait ? 20 : 16}px}
    .bullet-card{display:flex;align-items:center;gap:22px;padding:${portrait ? '24px 28px' : '20px 26px'};border-radius:20px;background:rgba(255,255,255,.05);border:1px solid rgba(108,229,255,.18)}
    .bullet-index{flex:none;display:grid;place-items:center;width:${portrait ? 56 : 48}px;height:${portrait ? 56 : 48}px;border-radius:14px;background:rgba(108,229,255,.16);color:#8eedff;font-size:${portrait ? 26 : 22}px;font-weight:850;font-variant-numeric:tabular-nums}
    .bullet-copy{font-size:${portrait ? 36 : 30}px;line-height:1.38;font-weight:700;color:#f3f8ff}

    .compare-grid{display:grid;grid-template-columns:${portrait ? '1fr' : '1fr auto 1fr'};align-items:center;gap:${portrait ? 20 : 26}px}
    .compare-card{padding:${portrait ? '30px 30px' : '32px 32px'};border-radius:24px;display:flex;flex-direction:column;gap:16px}
    .compare-card.is-left{background:rgba(255,255,255,.04);border:1px solid rgba(255,255,255,.12)}
    .compare-card.is-right{background:linear-gradient(160deg,rgba(108,229,255,.14),rgba(217,255,105,.1));border:1px solid rgba(217,255,105,.42)}
    .compare-label{display:flex;align-items:center;gap:12px;font-size:${portrait ? 28 : 23}px;font-weight:800;color:rgba(224,236,248,.82)}
    .compare-card.is-right .compare-label{color:#d9ff69}
    .compare-badge{display:inline-grid;place-items:center;width:36px;height:36px;border-radius:10px;background:rgba(255,255,255,.1);font-size:20px}
    .compare-card.is-right .compare-badge{background:rgba(217,255,105,.22);color:#d9ff69}
    .compare-detail{margin:0;font-size:${portrait ? 38 : 32}px;line-height:1.38;font-weight:750;color:#f7fbff;text-align:left;text-shadow:none}
    .compare-vs{display:grid;place-items:center;justify-self:center;width:${portrait ? 68 : 62}px;height:${portrait ? 68 : 62}px;border-radius:50%;background:#131d2d;border:1px solid rgba(108,229,255,.36);color:#6ce5ff;font-size:24px;font-weight:900;letter-spacing:.05em}

    .steps-wrap{position:relative;padding:${portrait ? '6px 0 6px 10px' : '24px 0 0'}}
    .steps-rail{position:absolute;pointer-events:none;fill:none;stroke:#6ce5ff;stroke-width:4;stroke-linecap:round;opacity:.7}
    .steps-rail.is-vertical{left:36px;top:24px;width:24px;height:calc(100% - 48px)}
    .steps-rail.is-horizontal{left:48px;top:52px;width:calc(100% - 96px);height:24px}
    .steps-list{position:relative;display:grid;gap:${portrait ? 24 : 22}px;grid-template-columns:${portrait ? '1fr' : 'repeat(auto-fit,minmax(0,1fr))'}}
    .step-node{display:flex;flex-direction:${portrait ? 'row' : 'column'};align-items:${portrait ? 'center' : 'flex-start'};gap:${portrait ? 24 : 18}px;padding:${portrait ? '20px 24px' : '24px 22px'};border-radius:22px;background:rgba(255,255,255,.045);border:1px solid rgba(255,255,255,.1)}
    .step-circle{flex:none;display:grid;place-items:center;width:${portrait ? 60 : 54}px;height:${portrait ? 60 : 54}px;border-radius:50%;background:#0f2433;border:2px solid #6ce5ff;color:#d9ff69;font-size:${portrait ? 26 : 22}px;font-weight:900;font-variant-numeric:tabular-nums}
    .step-body{display:flex;flex-direction:column;gap:8px}
    .step-body strong{font-size:${portrait ? 34 : 28}px;line-height:1.25;color:#fff}
    .step-body p{margin:0;font-size:${portrait ? 28 : 22}px;line-height:1.4;font-weight:500;color:rgba(220,235,248,.76);text-align:left;text-shadow:none}

    .quote-frame{display:flex;align-items:stretch;gap:28px;padding:12px 0}
    .quote-bar{flex:none;width:10px;border-radius:999px;background:linear-gradient(180deg,#d9ff69,#6ce5ff);transform-origin:top center}
    .quote-text{margin:0;font-size:${portrait ? 64 : 54}px;line-height:1.34;font-weight:820;color:#f6fbff;text-wrap:balance}

    /* Warm paper styling when a structured slide card is used in Paper Whiteboard */
    #stage.tpl-paper-whiteboard .slide-deck{background:radial-gradient(circle at 80% 18%,rgba(47,122,87,.09),transparent 36%),#f6f1e4;color:#1d2621}
    #stage.tpl-paper-whiteboard .slide-deck .kinetic-grid{opacity:.42;background-image:radial-gradient(rgba(42,58,48,.16) 1.5px,transparent 1.5px)}
    #stage.tpl-paper-whiteboard .slide-surface{background:#fffdf7;border:2px solid rgba(47,122,87,.35);box-shadow:12px 14px 0 rgba(42,58,48,.11)}
    #stage.tpl-paper-whiteboard .slide-meta{color:rgba(30,37,32,.48);border-bottom-color:rgba(30,37,32,.1)}
    #stage.tpl-paper-whiteboard .slide-kicker{background:rgba(47,122,87,.12);border-color:rgba(47,122,87,.4);color:#20573d}
    #stage.tpl-paper-whiteboard .kicker-dot{background:#2f7a57}
    #stage.tpl-paper-whiteboard .slide-hero,#stage.tpl-paper-whiteboard .slide-heading,#stage.tpl-paper-whiteboard .quote-text,#stage.tpl-paper-whiteboard .bullet-copy,#stage.tpl-paper-whiteboard .compare-detail,#stage.tpl-paper-whiteboard .step-body strong{color:#1d2621}
    #stage.tpl-paper-whiteboard .slide-sub,#stage.tpl-paper-whiteboard .step-body p{color:rgba(30,37,32,.72)}
    #stage.tpl-paper-whiteboard .slide-mark{background:linear-gradient(180deg,transparent 56%,rgba(224,98,56,.24) 56%);color:#20573d}
    #stage.tpl-paper-whiteboard .slide-rule,#stage.tpl-paper-whiteboard .quote-bar{background:linear-gradient(90deg,#2f7a57,#e06238)}
    #stage.tpl-paper-whiteboard .stat-value{color:#2f7a57}#stage.tpl-paper-whiteboard .stat-unit{color:#d9532f}
    #stage.tpl-paper-whiteboard .bullet-card,#stage.tpl-paper-whiteboard .compare-card,#stage.tpl-paper-whiteboard .step-node,#stage.tpl-paper-whiteboard .slide-tag{background:#f8f4ea;border-color:rgba(47,122,87,.22);color:#1d2621}
    #stage.tpl-paper-whiteboard .compare-card.is-right{background:rgba(47,122,87,.1);border-color:rgba(47,122,87,.45)}
    #stage.tpl-paper-whiteboard .compare-label,#stage.tpl-paper-whiteboard .bullet-index{color:#20573d}
    #stage.tpl-paper-whiteboard .bullet-index{background:rgba(47,122,87,.14)}
    #stage.tpl-paper-whiteboard .steps-rail{stroke:#2f7a57}#stage.tpl-paper-whiteboard .step-circle{background:#fffdf7;border-color:#2f7a57;color:#20573d}
    #stage.tpl-paper-whiteboard .compare-vs{background:#fffdf7;border-color:rgba(47,122,87,.4);color:#20573d}

    /* Packaging chrome (progress bar, corner badge, opening hook banner) */
    .chrome-progress{position:absolute;left:0;right:0;height:${portrait ? 7 : 5}px;background:rgba(255,255,255,.12);overflow:hidden}
    .chrome-progress.pos-top{top:0}.chrome-progress.pos-bottom{bottom:0}
    .chrome-progress-fill{display:block;width:100%;height:100%;background:var(--accent);transform-origin:left center;transform:scaleX(0)}
    .chrome-badge{position:absolute;top:${portrait ? 48 : 34}px;${template.id === 'commerce-hook' ? `right:${portrait ? 44 : 48}px` : `left:${portrait ? 44 : 48}px`};display:inline-flex;align-items:center;gap:12px;padding:${portrait ? '12px 24px' : '10px 20px'};border-radius:999px;background:rgba(12,14,19,.82);border:1px solid color-mix(in srgb,var(--accent) 42%,rgba(255,255,255,.12));color:#f4f7f2;font-size:${portrait ? 26 : 20}px;font-weight:750;letter-spacing:.03em;opacity:0}
    .chrome-badge-dot{width:10px;height:10px;border-radius:50%;background:var(--accent)}
    .chrome-hook{position:absolute;top:${portrait ? 124 : 96}px;left:${portrait ? 44 : 56}px;max-width:${portrait ? 'calc(100% - 88px)' : '64%'};display:flex;flex-direction:column;gap:8px;padding:${portrait ? '22px 28px' : '18px 26px'};border-radius:20px;background:rgba(14,15,19,.88);border-left:8px solid var(--accent);box-shadow:0 18px 44px rgba(0,0,0,.44);opacity:0;visibility:hidden}
    .hook-eyebrow{font-size:${portrait ? 22 : 18}px;font-weight:800;letter-spacing:.1em;color:var(--accent)}
    .chrome-hook strong{font-size:${portrait ? 44 : 34}px;line-height:1.26;font-weight:850;color:#fff}

    /* Captions */
    .caption{display:flex;align-items:flex-end;justify-content:center;gap:.12em;padding:0 ${portrait ? 72 : 110}px ${portrait ? 190 : 92}px;font-size:${baseCaptionPx}px;line-height:1.35;font-weight:800;text-align:center;text-shadow:0 3px 5px #000,0 0 18px #000;white-space:pre-wrap}
    .caption span{display:inline-block}.caption span.active{color:var(--accent);transform:scale(1.09)}
    .caption.brand-minimal{align-items:center;padding-bottom:0;font-weight:650;letter-spacing:.02em}.caption.info-card{justify-content:flex-start;text-align:left}.caption.commerce-bold span.active{color:#ffe26d}
    .caption.pos-bottom{align-items:flex-end;padding-top:0;padding-bottom:${portrait ? 190 : 92}px}
    .caption.pos-lower-middle{align-items:flex-end;padding-top:0;padding-bottom:${portrait ? 440 : 185}px}
    .caption.pos-center{align-items:center;padding-top:0;padding-bottom:0}
    .caption.pos-top{align-items:flex-start;padding-top:${portrait ? 136 : 86}px;padding-bottom:0}
    #stage.tpl-knowledge-slides .caption{font-size:${slideCaptionPx}px;font-weight:750;justify-content:center;text-align:center}
    #stage.tpl-knowledge-slides .caption.pos-bottom{padding-bottom:${portrait ? 124 : 56}px}
    #stage.tpl-knowledge-slides .caption.pos-lower-middle{padding-bottom:${portrait ? 340 : 140}px}
    #stage.tpl-paper-whiteboard .caption{color:#1d2621;text-shadow:0 2px 0 rgba(255,253,247,.96),0 0 16px rgba(255,253,247,.96)}
    #stage.tpl-paper-whiteboard .caption span.active{color:#d9532f}
    @media(prefers-reduced-motion:reduce){.caption span.active{transform:none}}
  `;
}

export async function compileFixedTemplate(
  plan: EditPlan,
  workspace: string,
  resolveAsset: AssetPathResolver = assetId => {
    if (assetId === 'source-video' && plan.input.sourceVideoPath) return plan.input.sourceVideoPath;
    throw new Error(`无法解析素材 ${assetId}`);
  },
  resolveFont: FontResolver = defaultResolvedVideoFont,
  options: CompileTemplateOptions = {}
): Promise<PreparedComposition> {
  assertResolvedPlan(plan);
  const pack = options.templatePack;
  const baseTemplate = resolvePackagingTemplate(pack?.baseTemplate ?? plan.template.id, pack?.captionStyle ?? plan.template.captionStyle);
  const template = applyTemplatePack(baseTemplate, pack);
  const effectivePlan: EditPlan = pack ? {
    ...plan,
    template: {
      ...plan.template,
      captionStyle: pack.captionStyle ?? plan.template.captionStyle,
      captionPosition: pack.captionPosition ?? plan.template.captionPosition,
      captionSize: pack.captionSize ?? plan.template.captionSize,
      fontId: pack.fontId ?? plan.template.fontId
    }
  } : plan;
  const font = resolveFont(effectivePlan.template.fontId);
  const rate = effectivePlan.output.playbackRate;
  const baseDir = options.baseDir ?? process.cwd();
  const assetsDir = path.join(workspace, 'assets');
  await mkdir(assetsDir, { recursive: true });

  let fontAssetRel: string | undefined;
  const fontCopyTasks: Promise<unknown>[] = [];
  if (font.fontFilePath) {
    const ext = safeExtension(font.fontFilePath);
    fontAssetRel = `assets/video-font${ext}`;
    fontCopyTasks.push(materializeAsset(font.fontFilePath, path.join(workspace, fontAssetRel)));
  }

  let packCss = pack?.css ?? '';
  if (pack?.cssFile) {
    const cssPath = path.isAbsolute(pack.cssFile) ? pack.cssFile : path.resolve(baseDir, pack.cssFile);
    packCss = [await readFile(cssPath, 'utf8'), packCss].filter(Boolean).join('\n');
  }

  const baseTasks: Promise<unknown>[] = [
    prepareRuntimeFiles(workspace),
    materializeAsset(effectivePlan.narration.audioPath!, path.join(assetsDir, `narration${safeExtension(effectivePlan.narration.audioPath!)}`)),
    ...fontCopyTasks
  ];

  const copied = new Map<string, string>();
  const visualMaterializeTasks: Promise<unknown>[] = [];
  const visuals: string[] = [];
  const kinetics: string[] = [];
  const customScenes: CompiledCustomScene[] = [];
  for (let index = 0; index < effectivePlan.scenes.length; index++) {
    const scene = effectivePlan.scenes[index];
    const duration = scene.endMs - scene.startMs;
    if (scene.visual.type === 'custom-html') {
      customScenes.push(await resolveCustomHtmlScene(scene, index, effectivePlan, workspace, baseDir, rate));
      continue;
    }
    if (scene.visual.type === 'kinetic-text') {
      kinetics.push(kineticMarkup(scene, scene.startMs / rate, duration / rate, index, effectivePlan.scenes.length, effectivePlan, template));
      continue;
    }
    let last = index;
    while (last + 1 < effectivePlan.scenes.length) {
      const previous = effectivePlan.scenes[last];
      const next = effectivePlan.scenes[last + 1];
      if (next.startMs !== previous.endMs || next.visual.type !== scene.visual.type ||
        next.visual.assetId !== scene.visual.assetId || next.visual.fit !== scene.visual.fit ||
        next.visual.motion !== scene.visual.motion) break;
      if (scene.visual.type !== 'image' && (next.visual.sourceInMs ?? 0) !==
        (previous.visual.sourceOutMs ?? (previous.visual.sourceInMs ?? 0) + previous.endMs - previous.startMs)) break;
      last++;
    }
    const assetId = scene.visual.assetId;
    if (!assetId) throw new Error(`分镜 ${scene.id} 缺少素材 ID`);
    let relative = copied.get(assetId);
    if (!relative) {
      const source = await resolveAsset(assetId);
      relative = `assets/visual-${copied.size + 1}${safeExtension(source)}`;
      visualMaterializeTasks.push(materializeAsset(source, path.join(workspace, relative)));
      copied.set(assetId, relative);
    }
    const tag = scene.visual.type === 'image' ? 'img' : 'video';
    const mediaStart = scene.visual.sourceInMs ? ` data-media-start="${seconds(scene.visual.sourceInMs)}"` : '';
    const mediaAttributes = tag === 'video' ? ` muted playsinline data-playback-rate="${rate}"` : '';
    const motionAttr = scene.visual.motion && scene.visual.motion !== 'none' ? ` data-motion="${escapeHtml(scene.visual.motion)}"` : '';
    visuals.push(`<${tag} id="visual-${index}" class="clip visual ${scene.visual.fit}" src="./${escapeHtml(relative)}" preload="auto" data-start="${seconds(scene.startMs / rate)}" data-duration="${seconds((effectivePlan.scenes[last].endMs - scene.startMs) / rate)}"${mediaStart}${motionAttr} data-track-index="1"${mediaAttributes}></${tag}>`);
    index = last;
  }
  await Promise.all([...baseTasks, ...visualMaterializeTasks]);

  const durationSeconds = seconds(effectivePlan.narration.durationMs! / rate);
  const narrationName = `narration${safeExtension(effectivePlan.narration.audioPath!)}`;
  const chrome = chromeMarkup(effectivePlan, template, durationSeconds);
  const customCss = [packCss, ...customScenes.map(item => item.css)].filter(Boolean).join('\n');
  const customLayerMarkup = customScenes.length
    ? `\n<div id="custom-layer" data-composition-id="voxweave-custom" data-start="0" data-track-index="2">${customScenes.map(item => item.markup).join('\n')}</div>`
    : '';
  const mergeWindows = (items: Array<{ start: number; end: number }>) => {
    const sorted = [...items].sort((a, b) => a.start - b.start);
    const merged: Array<{ start: number; end: number }> = [];
    for (const item of sorted) {
      const prev = merged.at(-1);
      if (prev && item.start <= prev.end + 0.002) prev.end = Math.max(prev.end, item.end);
      else merged.push({ ...item });
    }
    return merged;
  };
  const hideCaptionWindows = mergeWindows(customScenes.filter(item => item.hideCaptions).map(item => ({ start: item.startSec, end: item.endSec })));
  const hideChromeWindows = mergeWindows(customScenes.filter(item => item.hideChrome).map(item => ({ start: item.startSec, end: item.endSec })));
  const customScriptBlocks = customScenes.length
    ? `window.__voxweaveScenes=${safeJsonForScript(Object.fromEntries(customScenes.map(item => [item.sceneId, item.sceneData])))};
function customScenesTimeline(duration){const tl=gsap.timeline({paused:true});const builders={${customScenes.map(item => `${JSON.stringify(item.sceneId)}:function(tl,root,scene,gsap){${item.script ? item.script.replace(/<\/script/giu, '<\\/script') : ''}}`).join(',')}};for(const el of document.querySelectorAll("#custom-layer>.custom-scene")){const id=el.dataset.sceneId;const start=Number(el.dataset.animateStart)||0;const length=Number(el.dataset.animateDuration)||0;const scene=window.__voxweaveScenes[id];tl.set(el,{autoAlpha:0},0);tl.fromTo(el,{autoAlpha:1},{autoAlpha:1,duration:length,immediateRender:false,ease:"none"},start);const sub=gsap.timeline();const fn=builders[id];if(fn&&scene){fn(sub,el,scene,gsap)}const reveals=el.querySelectorAll("[data-reveal]");for(const item of reveals){const order=Number(item.dataset.reveal)||0;const offset=Math.min(length*0.35,order*0.09);const dur=Math.max(0.16,Math.min(0.42,length*0.32));sub.fromTo(item,{autoAlpha:0,y:20},{autoAlpha:1,y:0,duration:dur,ease:"power2.out",immediateRender:false},offset)}for(const path of el.querySelectorAll(".slide-draw")){sub.fromTo(path,{strokeDasharray:1,strokeDashoffset:1},{strokeDashoffset:0,duration:Math.min(0.75,length*0.5),ease:"power2.out",immediateRender:false},0.12)}sub.set({},{},length);tl.add(sub,start);tl.set(el,{autoAlpha:0},start+length)}const hc=${safeJsonForScript(hideCaptionWindows)};if(hc.length){tl.set("#caption-layer",{autoAlpha:1},0);for(const w of hc){tl.set("#caption-layer",{autoAlpha:0},w.start);if(w.end<duration)tl.set("#caption-layer",{autoAlpha:1},w.end)}}const hr=${safeJsonForScript(hideChromeWindows)};if(hr.length){tl.set("#chrome-layer",{autoAlpha:1},0);for(const w of hr){tl.set("#chrome-layer",{autoAlpha:0},w.start);if(w.end<duration)tl.set("#chrome-layer",{autoAlpha:1},w.end)}}tl.set({},{},duration);return tl}
window.__timelines["voxweave-custom"]=customScenesTimeline(${durationSeconds});`
    : '';

  const html = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'self'; media-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:">
<style>${compositionCss(effectivePlan, template, font, fontAssetRel)}${customCss ? `\n${customCss}` : ''}</style><script src="./gsap.min.js"></script><script>window.__timelines=window.__timelines||{};</script></head>
<body><main id="stage" class="tpl-${escapeHtml(template.id)}" data-template="${escapeHtml(template.id)}" data-composition-id="voxweave-root" data-start="0" data-duration="${durationSeconds}" data-width="${effectivePlan.canvas.width}" data-height="${effectivePlan.canvas.height}">
${visuals.join('\n')}
<div id="kinetic-layer" data-composition-id="voxweave-kinetics" data-start="0" data-track-index="2">${kinetics.join('\n')}</div>${customLayerMarkup}
<div class="shade"></div>
<div id="chrome-layer" data-composition-id="voxweave-chrome" data-start="0" data-track-index="3">${chrome}</div>
<div id="caption-layer" data-composition-id="voxweave-captions" data-start="0" data-track-index="4" data-timeline-role="captions">${cueMarkup(effectivePlan)}</div>
<audio id="narration" class="clip" src="./assets/${narrationName}" preload="auto" data-start="0" data-duration="${durationSeconds}" data-track-index="5"></audio>
</main><script>
function timedLayer(selector,duration){const tl=gsap.timeline({paused:true});for(const el of document.querySelectorAll(selector)){const start=Number(el.dataset.animateStart);const length=Number(el.dataset.animateDuration);tl.set(el,{autoAlpha:0},0);tl.fromTo(el,{autoAlpha:1},{autoAlpha:1,duration:length,immediateRender:false,ease:"none"},start);const reveals=el.querySelectorAll("[data-reveal]");for(const item of reveals){const order=Number(item.dataset.reveal)||0;const offset=Math.min(length*0.35,order*0.09);const dur=Math.max(0.16,Math.min(0.42,length*0.32));tl.fromTo(item,{autoAlpha:0,y:20},{autoAlpha:1,y:0,duration:dur,ease:"power2.out",immediateRender:false},start+offset)}const stepItems=el.querySelectorAll("[data-step-reveal]");if(stepItems.length){const span=Math.max(0.2,length*0.58);const stepGap=stepItems.length>1?Math.min(0.48,span/stepItems.length):0;const dur=Math.max(0.18,Math.min(0.4,length*0.28));stepItems.forEach((item,idx)=>{const at=start+0.12+idx*stepGap;tl.fromTo(item,{autoAlpha:0,y:22,scale:.98},{autoAlpha:1,y:0,scale:1,duration:dur,ease:"power2.out",immediateRender:false},Math.min(start+Math.max(0,length-dur),at))})}for(const bar of el.querySelectorAll("[data-grow-x]")){tl.fromTo(bar,{scaleX:0},{scaleX:1,duration:Math.min(0.5,length*0.35),ease:"power2.out",immediateRender:false},start+0.08)}for(const bar of el.querySelectorAll("[data-grow-y]")){tl.fromTo(bar,{scaleY:0},{scaleY:1,duration:Math.min(0.5,length*0.35),ease:"power2.out",immediateRender:false},start+0.08)}for(const path of el.querySelectorAll(".slide-draw")){tl.fromTo(path,{strokeDasharray:1,strokeDashoffset:1},{strokeDashoffset:0,duration:Math.min(0.75,length*0.5),ease:"power2.out",immediateRender:false},start+0.14)}tl.set(el,{autoAlpha:0},start+length)}tl.set({}, {}, duration);return tl}
function chromeTimeline(duration){const tl=gsap.timeline({paused:true});const bar=document.querySelector("[data-progress-bar]");if(bar){tl.fromTo(bar,{scaleX:0},{scaleX:1,duration:duration,ease:"none"},0)}for(const badge of document.querySelectorAll("[data-chrome-in]")){tl.fromTo(badge,{autoAlpha:0,y:-10},{autoAlpha:1,y:0,duration:Math.min(0.4,duration*0.2)},0.05)}for(const hook of document.querySelectorAll("[data-hook-duration]")){const hDur=Math.min(duration,Number(hook.dataset.hookDuration)||2.8);const enter=Math.min(0.36,hDur*0.25);const exit=Math.min(0.3,hDur*0.2);tl.set(hook,{autoAlpha:0,y:-24},0);tl.to(hook,{autoAlpha:1,y:0,duration:enter,ease:"power2.out"},0.06);tl.to(hook,{autoAlpha:0,y:-16,duration:exit,ease:"power2.in"},Math.max(enter+0.08,hDur-exit))}tl.set({}, {}, duration);return tl}
function rootTimeline(duration){const tl=gsap.timeline({paused:true});for(const clip of document.querySelectorAll(".visual[data-motion]")){const start=Number(clip.dataset.start)||0;const dur=Number(clip.dataset.duration)||0;const kind=clip.dataset.motion;if(dur<=0.05)continue;const imm=start<=0.01;if(kind==="slow-zoom-in")tl.fromTo(clip,{scale:1,xPercent:0},{scale:1.18,xPercent:0,duration:dur,ease:"none",immediateRender:imm},start);else if(kind==="slow-zoom-out")tl.fromTo(clip,{scale:1.18,xPercent:0},{scale:1,xPercent:0,duration:dur,ease:"none",immediateRender:imm},start);else if(kind==="pan-left")tl.fromTo(clip,{scale:1.18,xPercent:5},{scale:1.18,xPercent:-5,duration:dur,ease:"none",immediateRender:imm},start);else if(kind==="pan-right")tl.fromTo(clip,{scale:1.18,xPercent:-5},{scale:1.18,xPercent:5,duration:dur,ease:"none",immediateRender:imm},start)}tl.set({}, {}, duration);return tl}
window.__timelines["voxweave-kinetics"]=timedLayer("#kinetic-layer>[data-animate-start]",${durationSeconds});
window.__timelines["voxweave-chrome"]=chromeTimeline(${durationSeconds});
window.__timelines["voxweave-captions"]=timedLayer("#caption-layer>[data-animate-start]",${durationSeconds});
window.__timelines["voxweave-root"]=rootTimeline(${durationSeconds});${customScriptBlocks ? `\n${customScriptBlocks}` : ''}</script>
<script src="./hyperframe.runtime.iife.js"></script><script>window.addEventListener("load",function(){if(window.parent===window)return;var d=Number("${durationSeconds}")||0;if(d<=0)return;setTimeout(function(){window.parent.postMessage({source:"hf-preview",type:"ready"},"*");window.parent.postMessage({source:"hf-preview",type:"timeline",durationSeconds:d,durationInFrames:Math.max(1,Math.ceil(d*30)),compositionWidth:${effectivePlan.canvas.width},compositionHeight:${effectivePlan.canvas.height}},"*");},20);});</script></body></html>`;
  const entryPath = path.join(workspace, 'index.html');
  await writeFile(entryPath, html, 'utf8');
  await writeFile(path.join(workspace, 'composition.json'), `${JSON.stringify({
    planId: effectivePlan.id, revision: effectivePlan.revision, template: { ...effectivePlan.template, resolvedId: template.id, ...(pack ? { packId: pack.id } : {}) }, durationMs: Math.round(effectivePlan.narration.durationMs! / rate)
  }, null, 2)}\n`, 'utf8');
  return { entryUrl: entryPath, workspace, durationMs: Math.round(effectivePlan.narration.durationMs! / rate) };
}

export { escapeHtml };
