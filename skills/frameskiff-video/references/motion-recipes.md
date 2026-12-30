# Motion Design Recipes (GSAP + SVG + Pure CSS, Deterministic & CPU-Friendly)

All snippets below are 100% deterministic under FrameSkiff headless frame capture (no `requestAnimationFrame` loops, no CSS animation clocks, no heavy `backdrop-filter`).

## 1. Word-Synced Impact Reveal (Custom Mode `scene.js`)
Hit an element right when the speaker pronounces a keyword:
```js
const s0 = VOXWEAVE.atScene(0);
const hitSec = VOXWEAVE.atWord('十倍', 0); // exact SenseVoice timestamp

mainTl.set(sceneEl, { autoAlpha: 1 }, s0.startSec);
mainTl.fromTo(headline, { autoAlpha: 0, y: 36, clipPath: 'inset(0 0 100% 0)' },
  { autoAlpha: 1, y: 0, clipPath: 'inset(0 0 0% 0)', duration: 0.48, ease: 'power3.out' }, s0.startSec + 0.05);
mainTl.fromTo(statBadge, { scale: 0.72, autoAlpha: 0 },
  { scale: 1, autoAlpha: 1, duration: 0.36, ease: 'back.out(1.8)' }, hitSec);
```

## 2. Animated Numeric Counter (Deterministic)
Never use `setInterval`! Tween a plain JS object on the GSAP timeline:
```js
const counter = { value: 0 };
const numEl = root.querySelector('.big-number');
tl.to(counter, {
  value: 10,
  duration: 0.85,
  ease: 'power2.out',
  onUpdate: () => { numEl.textContent = counter.value.toFixed(1) + 'x'; }
}, 0.15);
```

## 3. SVG Architecture / Flowchart Path Draw
Give every `<path>` `pathLength="1"` in SVG markup:
```html
<svg viewBox="0 0 800 320" class="diagram">
  <path class="connector" pathLength="1" d="M 110 160 C 260 160, 260 80, 400 80 S 540 160, 690 160"
        fill="none" stroke="#6ce5ff" stroke-width="5" stroke-linecap="round"/>
</svg>
```
Animate cleanly with GSAP:
```js
tl.fromTo(root.querySelectorAll('.connector'),
  { strokeDasharray: 1, strokeDashoffset: 1 },
  { strokeDashoffset: 0, duration: 0.9, stagger: 0.18, ease: 'power2.inOut' }, 0.15);
```

## 4. Terminal / Code Block Line-by-Line Reveal
```html
<div class="terminal">
  <div class="term-bar"><i></i><i></i><i></i><span>frameskiff-cli</span></div>
  <pre class="term-line">$ frameskiff narrate --script-file script.txt -o ./job</pre>
  <pre class="term-line accent">✓ timeline.json (18.4s · 42 aligned words)</pre>
  <pre class="term-line">$ frameskiff snapshot ./studio --json</pre>
  <pre class="term-line accent">✓ contact-sheet.png ready for visual audit</pre>
</div>
```
```js
tl.fromTo(root.querySelectorAll('.term-line'),
  { autoAlpha: 0, x: -18 },
  { autoAlpha: 1, x: 0, duration: 0.28, stagger: 0.32, ease: 'power2.out' }, 0.15);
```

## 5. Hybrid Mode Custom Scene (`customHtml.script`)
In Hybrid Mode (`frameskiff inject`), your script runs inside `function(tl, root, scene, gsap)`:
- `tl` starts at `0` and spans `scene.durationSec` (already mounted on `window.__timelines["voxweave-custom"]` at `scene.startSec`).
- `root` is your scene's `<section>` container.
- `scene.cues` contains `localStartSec`, `localEndSec`, and `words[].localStartSec`!
```js
// Example hero.js for `frameskiff inject edit-plan.json --scene scene-001 --html hero.html --js hero.js`
const findLocalWord = (kw) => {
  for (const cue of scene.cues || []) {
    for (const w of cue.words || []) {
      if (w.text.includes(kw)) return w.localStartSec;
    }
  }
  return 0.25;
};

tl.fromTo(root.querySelector('.hero-kicker'), { autoAlpha: 0, y: 14 }, { autoAlpha: 1, y: 0, duration: 0.3, ease: 'power2.out' }, 0.05);
tl.fromTo(root.querySelector('.hero-title'), { autoAlpha: 0, y: 28 }, { autoAlpha: 1, y: 0, duration: 0.45, ease: 'power3.out' }, 0.12);
tl.fromTo(root.querySelector('.hero-accent-card'), { autoAlpha: 0, scale: 0.9 }, { autoAlpha: 1, scale: 1, duration: 0.4, ease: 'back.out(1.6)' }, findLocalWord('核心'));
```

## 6. Visual Polish Checklist (Before Final Render)
- **Contrast**: Body text ≥ `#E6F0FF` on dark `#090B10`–`#141925`, or `#1B231E` on warm paper `#F7F2E6`.
- **Scale**: On 1080×1920 vertical video, main headlines should be `68px–96px`, secondary labels `28px–40px`, captions `48px–62px`. Never use `14px–18px` body text!
- **Rhythm**: Alternate layouts across consecutive scenes (e.g., Hero → Big Stat → Diagram → Split Compare → Terminal → CTA) so viewers feel editorial craft rather than a slideshow loop.
