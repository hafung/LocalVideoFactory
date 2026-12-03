import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createDraftEditPlan } from '../../shared/edit-plan.js';
import { resolveEditPlan } from '../composition/resolver.js';
import { compileFixedTemplate, escapeHtml } from './template-compiler.js';

const temporary: string[] = [];
afterEach(async () => Promise.all(temporary.splice(0).map(item => rm(item, { recursive: true, force: true }))));

function wav(): Buffer {
  const output = Buffer.alloc(44 + 48_000);
  output.write('RIFF'); output.writeUInt32LE(output.length - 8, 4); output.write('WAVE', 8);
  output.write('fmt ', 12); output.writeUInt32LE(16, 16); output.writeUInt16LE(1, 20);
  output.writeUInt16LE(1, 22); output.writeUInt32LE(24_000, 24); output.writeUInt32LE(48_000, 28);
  output.writeUInt16LE(2, 32); output.writeUInt16LE(16, 34); output.write('data', 36);
  output.writeUInt32LE(48_000, 40); return output;
}

describe('fixed composition compiler', () => {
  it('escapes all user text and emits local-only runtime assets', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'voxweave-template-')); temporary.push(root);
    const narrationPath = path.join(root, 'narration.wav'); await writeFile(narrationPath, wav());
    const draft = createDraftEditPlan({ id: 'template', script: '<img src=x onerror=alert(1)>。', voiceId: 'vivian' });
    const plan = resolveEditPlan(draft, { narration: {
      audioPath: narrationPath, durationMs: 1000,
      segments: [{ id: 'scene-001', text: draft.scenes[0].script, startMs: 0, endMs: 1000, audioPath: narrationPath }]
    }});
    const prepared = await compileFixedTemplate(plan, path.join(root, 'preview'));
    const html = await readFile(prepared.entryUrl, 'utf8');
    expect(html).not.toContain('<img src=x onerror=alert(1)>');
    expect(html).toContain('&lt;img');
    expect(html).not.toMatch(/https?:\/\//u);
    expect(html).toContain("default-src 'self'");
    expect(html).not.toContain('#stage>[data-start]{position:absolute;inset:0;opacity:0}');
    expect(html).toContain('data-composition-id="voxweave-kinetics"');
    expect(html).toContain('data-composition-id="voxweave-captions"');
    expect(html).toContain('data-timeline-role="captions"');
    expect(html).toContain('timedLayer("#kinetic-layer>[data-animate-start]"');
    expect(html).toContain('tl.fromTo(el,{autoAlpha:1}');
    expect(html).toContain('class="clip" src="./assets/narration.wav"');
  });

  it('keeps source offsets while scaling visuals, captions and composition duration at 2x', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'voxweave-speed-')); temporary.push(root);
    const audioPath = path.join(root, 'voice.wav'); await writeFile(audioPath, wav());
    const videoPath = path.join(root, 'source.mp4'); await writeFile(videoPath, 'video');
    const draft = createDraftEditPlan({ id: 'speed', script: '测试倍速。', voiceId: 'vivian', sourceVideoPath: videoPath });
    const plan = resolveEditPlan(draft, { sourceMetadata: { durationMs: 5000, hasAudio: true }, narration: {
      audioPath, durationMs: 4000, segments: [{ id: 'scene-001', text: '测试倍速。', startMs: 0, endMs: 4000, audioPath }]
    }});
    plan.output.playbackRate = 2;
    plan.scenes[0].visual.sourceInMs = 1000; plan.scenes[0].visual.sourceOutMs = 5000;
    const prepared = await compileFixedTemplate(plan, path.join(root, 'preview'));
    const html = await readFile(prepared.entryUrl, 'utf8');
    expect(prepared.durationMs).toBe(2000);
    expect(html).toContain('data-playback-rate="2"');
    expect(html).toContain('data-duration="2"');
    expect(html).toContain('data-media-start="1"');
    expect(html).toContain('data-animate-duration="1"');
    expect(html).toContain('data-animate-start="1"');
  });

  it('escapes HTML-significant characters' , () => {
    expect(escapeHtml(`<script>"x" & 'y'</script>`)).toBe('&lt;script&gt;&quot;x&quot; &amp; &#39;y&#39;&lt;/script&gt;');
  });

  it('renders adjacent narration sentences on one continuous video clip', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'voxweave-shared-shot-')); temporary.push(root);
    const narrationPath = path.join(root, 'narration.wav'); await writeFile(narrationPath, wav());
    const videoPath = path.join(root, 'city.mp4'); await writeFile(videoPath, 'video fixture');
    const draft = createDraftEditPlan({ id: 'shared-shot', script: '你好。城市夜景。', voiceId: 'vivian' });
    const resolved = resolveEditPlan(draft, { narration: { audioPath: narrationPath, durationMs: 4000,
      segments: [
        { id: 'scene-001', text: '你好。', startMs: 0, endMs: 2000, audioPath: narrationPath },
        { id: 'scene-002', text: '城市夜景。', startMs: 2000, endMs: 4000, audioPath: narrationPath }
      ] } });
    const plan = { ...resolved, scenes: resolved.scenes.map((scene, index) => ({ ...scene, visual: {
      ...scene.visual, type: 'video' as const, assetId: 'city', sourceInMs: index * 2000,
      sourceOutMs: (index + 1) * 2000, motion: 'none' as const
    } })) };
    const prepared = await compileFixedTemplate(plan, path.join(root, 'preview'), () => videoPath);
    const html = await readFile(prepared.entryUrl, 'utf8');
    expect(html.match(/<video /gu)).toHaveLength(1);
    expect(html).toContain('data-duration="4"');
    expect(html).toContain('data-composition-id="voxweave-captions"');
  });

  it('compiles knowledge-slides with all 6 structured layouts and CPU-friendly CSS (no backdrop-filter)', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'voxweave-knowledge-')); temporary.push(root);
    const narrationPath = path.join(root, 'narration.wav'); await writeFile(narrationPath, wav());
    const script = [
      '今天讲本地知识科普视频。',
      '效率提升 10 倍，省下大量剪辑时间。',
      '三大优势：本地离线隐私安全；无独显流畅运行；词级字幕精准对齐。',
      '问题不是没素材，而是缺少结构化排版。',
      '先写好文案，再自动配音对齐，最后导出高清成片。',
      '把复杂留给底层引擎，把丝滑留给创作者。'
    ].join('');
    const draft = createDraftEditPlan({
      id: 'knowledge-deck',
      script,
      voiceId: 'vivian',
      templateId: 'knowledge-slides',
      aspectRatio: '16:9'
    });
    const resolved = resolveEditPlan(draft, {
      narration: {
        audioPath: narrationPath,
        durationMs: 12000,
        segments: draft.scenes.map((scene, index) => ({
          id: scene.id,
          text: scene.script,
          startMs: index * 2000,
          endMs: (index + 1) * 2000,
          audioPath: narrationPath
        }))
      }
    });
    const prepared = await compileFixedTemplate(resolved, path.join(root, 'preview'));
    const html = await readFile(prepared.entryUrl, 'utf8');
    expect(html).toContain('data-template="knowledge-slides"');
    expect(html).toContain('data-slide-layout="title-card"');
    expect(html).toContain('data-slide-layout="big-stat"');
    expect(html).toContain('data-slide-layout="bullet-list"');
    expect(html).toContain('data-slide-layout="comparison"');
    expect(html).toContain('data-slide-layout="process-steps"');
    expect(html).toContain('data-slide-layout="quote-callout"');
    expect(html).toContain('class="slide-draw" pathLength="1"');
    expect(html).toContain('data-step-reveal=');
    expect(html).not.toContain('backdrop-filter');
  });

  it('compiles commerce-hook and cinema-minimal with distinct packaging chrome', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'voxweave-packaging-')); temporary.push(root);
    const narrationPath = path.join(root, 'narration.wav'); await writeFile(narrationPath, wav());
    const draft = createDraftEditPlan({
      id: 'packaging',
      script: '三秒看懂核心卖点，今天直接安排。',
      voiceId: 'vivian',
      templateId: 'commerce-hook',
      storyKeywords: ['核心卖点']
    });
    const resolved = resolveEditPlan(draft, {
      narration: {
        audioPath: narrationPath,
        durationMs: 3000,
        segments: [{ id: draft.scenes[0].id, text: draft.scenes[0].script, startMs: 0, endMs: 3000, audioPath: narrationPath }]
      }
    });
    const commerce = await compileFixedTemplate(resolved, path.join(root, 'commerce'));
    const commerceHtml = await readFile(commerce.entryUrl, 'utf8');
    expect(commerceHtml).toContain('data-template="commerce-hook"');
    expect(commerceHtml).toContain('chrome-hook');
    expect(commerceHtml).toContain('chrome-badge');
    expect(commerceHtml).toContain('data-progress-bar="1"');
    expect(commerceHtml).toContain('window.__timelines["voxweave-chrome"]');

    const cinema = await compileFixedTemplate(
      { ...resolved, template: { ...resolved.template, id: 'cinema-minimal', captionStyle: 'brand-minimal' } },
      path.join(root, 'cinema')
    );
    const cinemaHtml = await readFile(cinema.entryUrl, 'utf8');
    expect(cinemaHtml).toContain('data-template="cinema-minimal"');
    expect(cinemaHtml).not.toContain('class="chrome-hook');
    expect(cinemaHtml).not.toContain('data-progress-bar="1"');

    const whiteboard = await compileFixedTemplate(
      {
        ...resolved,
        template: {
          ...resolved.template,
          id: 'paper-whiteboard',
          captionStyle: 'opinion-clean',
          captionPosition: 'top',
          captionSize: 'large'
        }
      },
      path.join(root, 'whiteboard')
    );
    const wbHtml = await readFile(whiteboard.entryUrl, 'utf8');
    expect(wbHtml).toContain('data-template="paper-whiteboard"');
    expect(wbHtml).toContain('wb-sketch');
    expect(wbHtml).toContain('class="slide-draw"');
    expect(wbHtml).toContain('pos-top size-large');
  });

  it('binds visible Ken Burns camera motion on video clips directly to the root timeline', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'voxweave-motion-')); temporary.push(root);
    const narrationPath = path.join(root, 'narration.wav'); await writeFile(narrationPath, wav());
    const videoPath = path.join(root, 'clip.mp4'); await writeFile(videoPath, 'video');
    const draft = createDraftEditPlan({ id: 'motion', script: '运镜测试。', voiceId: 'vivian' });
    const resolved = resolveEditPlan(draft, {
      narration: {
        audioPath: narrationPath,
        durationMs: 3000,
        segments: [{ id: 'scene-001', text: '运镜测试。', startMs: 0, endMs: 3000, audioPath: narrationPath }]
      }
    });
    const plan = {
      ...resolved,
      scenes: [{
        ...resolved.scenes[0],
        visual: { ...resolved.scenes[0].visual, type: 'video' as const, assetId: 'clip', sourceInMs: 0, sourceOutMs: 3000, motion: 'slow-zoom-out' as const }
      }]
    };
    const prepared = await compileFixedTemplate(plan, path.join(root, 'preview'), () => videoPath);
    const html = await readFile(prepared.entryUrl, 'utf8');
    expect(html).toContain('data-motion="slow-zoom-out"');
    expect(html).toContain('window.__timelines["voxweave-root"]=rootTimeline(');
    expect(html).toContain('{scale:1.18,xPercent:0},{scale:1,xPercent:0');
  });
});
