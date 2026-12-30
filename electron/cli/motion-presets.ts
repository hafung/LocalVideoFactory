import path from 'node:path';
import type { TimelineDocument, TimelineScene } from '../../shared/cli-contract.js';
import type { ScaffoldPreset } from './scaffold.js';

const escapeText = (text: string) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
const pad = (n: number) => String(n).padStart(2, '0');
const repeat = (count: number, item: (i: number) => string) => Array.from({ length: count }, (_, i) => item(i)).join('');

function graphic(preset: ScaffoldPreset, scene: TimelineScene, image?: string) {
  if (preset === 'tech-showcase') {
    const content = image
      ? `<img class="focus" alt="" src="./assets/${encodeURIComponent(path.basename(image))}">`
      : `<div class="sequencer">
          ${repeat(3, i => `<div class="track reveal">${repeat(4, j => `<i style="flex:${1 + (i + j * 2) % 4}"></i>`)}</div>`)}
          <div class="signal">${repeat(64, i => `<i style="height:${Math.round(12 + 84 * Math.abs(Math.sin(i * .51) * Math.cos(i * .13)))}%"></i>`)}</div>
          <div class="playhead"></div>
         </div>`;
    return `<div class="window"><div class="bar"><i></i><i></i><i></i><b>PREVIEW &nbsp; / &nbsp; ${pad(scene.index + 1)}</b></div>${content}</div>`;
  }
  if (preset === 'data-story') {
    // Only draw a percentage if the script actually supplies one. Otherwise visualise time.
    const match = /(?:^|[^\d.,+−-])(\d{1,3}(?:\.\d{1,2})?)\s*[%％]/u.exec(scene.script);
    const percent = match && Number(match[1]) <= 100 ? match[1] : undefined;
    const value = percent ?? scene.durationSec.toFixed(1);
    const ratio = percent ? Number(percent) / 100 : 1;
    return `<div class="dial">
      <svg viewBox="0 0 400 400" fill="none">
        <circle cx="200" cy="200" r="177" stroke="#ffffff19" stroke-width="20"/>
        <circle cx="200" cy="200" r="149" stroke="#ffffff65" stroke-width="6" pathLength="100" stroke-dasharray=".12 .88"/>
        <circle class="arc" cx="200" cy="200" r="177" stroke="currentColor" stroke-width="20"
          transform="rotate(-90 200 200)" pathLength="1000" stroke-dasharray="1000" data-ratio="${ratio}" data-progress="${!percent}" />
      </svg>
      <div class="measure"><b>${value}<small>${percent ? '%' : 's'}</small></b>${percent ? 'PERCENT' : 'SCENE TIME'}</div>
    </div>`;
  }
  return `<div class="folio">
    <div class="print">${repeat(9, i => `<i class="reveal" style="--i:${i}"></i>`)}</div>
    <b>${pad(scene.index + 1)}</b>
  </div>`;
}

export function motionMarkup(preset: ScaffoldPreset, timeline: TimelineDocument, assets: string[]) {
  if (preset === 'blank') return '';
  const images = assets.filter(asset => /\.(png|jpe?g|webp|avif)$/iu.test(asset));
  return timeline.scenes.map((scene, i) => {
    const parts = scene.script.split(/(?<=[，。！？；!?]|[,.] )\s*/u).map(s => s.trim()).filter(Boolean);
    const title = (parts.shift() ?? scene.script).replace(/[，,。；;]$/u, '');
    const subtitle = parts.join(' ').replace(/。$/u, '');
    return `<section class="plate" data-scene="${i}">
      <div class="copy">
        <div class="index"><i></i> ${pad(i + 1)} &nbsp; / &nbsp; ${pad(timeline.scenes.length)}</div>
        <h1>${escapeText(title)}</h1>
        ${subtitle ? `<p>${escapeText(subtitle)}</p>` : ''}
      </div>
      <div class="art">${graphic(preset, scene, images.length ? images[i % images.length] : undefined)}</div>
    </section>`;
  }).join('\n');
}

export function motionStyles(width: number, height: number) {
  const stacked = height >= width;
  const square = height === width;
  return `
.plate {
  position: absolute; inset: var(--safe-top) var(--safe-side) var(--safe-bottom);
  display: grid; align-items: center; gap: 5%; visibility: hidden;
  ${stacked ? 'grid-template-rows: 1fr 1fr;' : 'grid-template-columns: 1fr 1fr;'}
}
.copy { min-width: 0; overflow-wrap: anywhere; text-wrap: balance; }
.index, .bar, .measure { font: 700 ${square ? 18 : 24}px monospace; letter-spacing: .1em; }
.index { display: flex; align-items: center; gap: 20px; color: var(--accent); }
.index i { width: 70px; height: 6px; background: currentColor; }
.plate h1 { margin: .38em 0 0; font-size: ${square ? 64 : 96}px; line-height: 1.16; letter-spacing: -.045em; }
.plate p { margin: .72em 0 0; font-size: ${square ? 36 : 49}px; line-height: 1.42; color: var(--muted); }
.art { display: grid; place-items: center; ${stacked ? 'grid-row: 1;' : ''} }
.art > div { position: relative; width: ${square ? '324px' : '630px'}; aspect-ratio: 1; }
#stage.editorial-motion { color: var(--ink); background: #f2efe5; --ink: #171a1f; --accent: #d73e22; --muted: #49463e; }
.editorial-motion .bg-grid { background: repeating-linear-gradient(90deg,#141b281a 0 1px,transparent 1px 96px); }
.editorial-motion .caption-line { text-shadow: none; }
.folio { isolation: isolate; display: grid; place-items: center; }
.folio b { font: 900 ${square ? 144 : 290}px/1 Arial,sans-serif; color: #fff7e7; letter-spacing: -.09em; padding-right: .09em; }
.print { position: absolute; inset: 0; z-index: -1; }
.print i { position: absolute; inset: 4% 33%; border-radius: 50%; background: var(--accent); transform: rotate(calc(var(--i) * 20deg)); }
.plate:nth-child(even) .print i { border-radius: 20%; background: #294fc0; }
.art .window { width: ${square ? '500px' : '100%'}; aspect-ratio: 16/10; border-radius: 30px; overflow: hidden;
  background: #101b32; border: 2px solid #7eb9ff55; box-shadow: 0 36px 110px #396aff42; }
.bar { height: 13%; display: flex; gap: 10px; align-items: center; padding: 0 5%; background: #ffffff0b; font-size: ${square ? 13 : 18}px; }
.bar i { width: 12px; height: 12px; border-radius: 50%; background: var(--accent); }
.bar i + i { opacity: .4; }
.bar b { margin-left: auto; color: #9db6dc; }
.focus { display: block; width: 100%; height: 87%; object-fit: contain; }
.sequencer { position: absolute; inset: 22% 7% 9%; display: grid; grid-template-rows: 1fr 1fr 1fr 1.6fr; gap: 5%; }
.track, .signal { display: flex; gap: 1.5%; }
.track i { border-radius: 8px; background: linear-gradient(135deg,#4776e6,#7aaaff); }
.track:nth-child(2) i { background: linear-gradient(135deg,#7254ce,#ce9efc); }
.track:nth-child(3) i { background: linear-gradient(135deg,#1f889f,#63faff); }
.signal { align-items: center; gap: .65%; }
.signal i { background: #61e4cb; flex: 1; }
.playhead { position: absolute; width: 4px; top: -5%; bottom: -4%; background: white; box-shadow: 0 0 14px #fff; }
.playhead:before { content: ''; position: absolute; top: 0; left: -10px; border: 12px solid transparent; border-top-color: white; }
.dial { color: var(--accent); }
.dial svg { width: 100%; }
.measure { position: absolute; inset: 0; display: grid; place-content: center; gap: .6em; text-align: center; color: var(--muted); }
.measure b { color: var(--ink); font: 750 ${square ? 53 : 106}px/1 Arial,sans-serif; letter-spacing: -.05em; }
.measure small { color: var(--accent); font-size: .52em; }
`;
}

// Written into scene.js so users can edit animation timing without rebuilding FrameSkiff.
export const motionScript = `
  for (const plate of sceneLayer.querySelectorAll('.plate')) {
    const scene = timelineData.scenes[Number(plate.dataset.scene)];
    const start = scene.startSec, length = scene.durationSec;
    const intro = Math.min(.62, length * .4);
    const copy = plate.querySelector('.copy');
    const maxHeight = plate.clientHeight * (timelineData.canvas.height >= timelineData.canvas.width ? .47 : .96);
    for (let size = 1; copy.scrollHeight > maxHeight && size > .3; size -= .05) {
      for (const el of copy.querySelectorAll('h1,p')) el.style.fontSize = parseFloat(getComputedStyle(el).fontSize) * .91 + 'px';
    }
    mainTl.set(plate, {autoAlpha: 1}, start);
    mainTl.from(copy.children, {opacity: .05, y: 32, duration: intro * .68, stagger: intro * .12, ease: 'power3.out'}, start);
    const reveal = plate.querySelectorAll('.reveal');
    if (reveal.length) mainTl.from(reveal, {scaleX: 0, duration: intro, stagger: intro * .06, ease: 'power3.out'}, start);
    const print = plate.querySelector('.print');
    if (print) mainTl.to(print, {rotation: 42, duration: length, ease: 'none'}, start);
    const playhead = plate.querySelector('.playhead');
    if (playhead) mainTl.fromTo(playhead, {left: '0%'}, {left: '99%', duration: length, ease: 'none'}, start);
    const focus = plate.querySelector('.focus');
    if (focus) mainTl.fromTo(focus, {scale: .93}, {scale: 1, duration: length, ease: 'power2.out'}, start);
    const arc = plate.querySelector('.arc');
    if (arc) mainTl.fromTo(arc, {attr: {'stroke-dashoffset': 1000}}, {attr: {'stroke-dashoffset': 1000 * (1 - Number(arc.dataset.ratio))},
      duration: arc.dataset.progress === 'true' ? length : intro, ease: 'none'}, start);
    mainTl.set(plate, {autoAlpha: 0}, scene.endSec);
  }`;
