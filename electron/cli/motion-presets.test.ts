import { expect, it } from 'vitest';
import { motionMarkup, motionScript } from './motion-presets.js';
import { createStandaloneTimeline } from './narrate.js';

const timeline = (script: string) => createStandaloneTimeline({ script, width: 1080, height: 1920, fps: 30, durationSec: 8 });
it('draws only percentages supported by the script and otherwise shows scene duration', () => {
  const dial = (script: string) => motionMarkup('data-story', timeline(script), []);
  expect(dial('完成率为 65.5％')).toContain('data-ratio="0.655"');
  for (const script of ['新版本', '增长 130%', '增长 -3%']) {
    expect(dial(script)).toContain('SCENE TIME');
  }
});
it('uses local image assets in order and keeps user text inert', () => {
  const doc = timeline('<script>alert(1)</script>');
  const tech = motionMarkup('tech-showcase', doc, ['voice.wav', 'images/shot 1.png']);
  expect(tech).toContain('assets/shot%201.png');
  expect(tech).not.toContain('<script>');
  expect(motionMarkup('tech-showcase', doc, [])).toContain('class="sequencer"');
  expect(motionMarkup('editorial-motion', doc, [])).toContain('class="folio"');
  expect(motionMarkup('blank', doc, [])).toBe('');
  expect(() => new Function(motionScript)).not.toThrow();
});
