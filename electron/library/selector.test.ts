import { describe, expect, it, vi } from 'vitest';
import { createDraftEditPlan } from '../../shared/edit-plan.js';
import type { MediaAsset } from '../../shared/library.js';
import { planDraft } from '../composition/planner.js';
import { resolveEditPlan } from '../composition/resolver.js';
import { LibraryDatabase } from './database.js';
import { selectBroll, fillShortLocalVideos, fillMatchedLocalImages, selectSemanticBroll, selectCompositionMedia } from './selector.js';
import { SemanticReranker } from './semantic.js';

it('keeps two short related sentences on one continuous B-roll shot', () => {
  const database = new LibraryDatabase(':memory:');
  for (const id of ['a', 'b']) database.upsert({
    id, filePath: `/media/${id}.mp4`, fingerprint: id.repeat(64), type: 'video', name: `产品-${id}.mp4`,
    durationMs: 5000, width: 1080, height: 1920, fps: 30, hasAudio: false, tags: ['产品'], autoTags: [], manualTags: ['产品'], transcript: '',
    license: { status: 'licensed', source: 'test' }, createdAt: '2026-09-15T00:00:00.000Z'
  } satisfies MediaAsset);
  const draft = createDraftEditPlan({ id: 'select', script: '产品第一句。产品第二句。', voiceId: 'vivian', keywords: () => ['产品'] });
  const plan = resolveEditPlan(draft, { narration: {
    audioPath: '/narration.wav', durationMs: 2400,
    segments: [
      { id: 'scene-001', text: '产品第一句。', startMs: 0, endMs: 1200, audioPath: '/one.wav' },
      { id: 'scene-002', text: '产品第二句。', startMs: 1200, endMs: 2400, audioPath: '/two.wav' }
    ]
  }});
  const selected = selectBroll(plan, database);
  expect(selected.scenes.map(scene => scene.visual.assetId)).toEqual(['a', 'a']);
  expect(selected.scenes.map(scene => scene.visual.sourceInMs)).toEqual([0, 1200]);
  database.close();
});

it('uses distinct nonoverlapping ranges when the library has only one long video', () => {
  const database = new LibraryDatabase(':memory:');
  database.upsert({
    id: 'only', filePath: '/media/only.mp4', fingerprint: 'c'.repeat(64), type: 'video', name: '城市夜景.mp4',
    durationMs: 9000, width: 1920, height: 1080, fps: 30, hasAudio: false,
    tags: ['城市', '夜景'], autoTags: ['城市', '夜景'], manualTags: [], transcript: '',
    license: { status: 'licensed', source: 'pexels' }, createdAt: '2026-09-15T00:00:00.000Z'
  });
  const draft = createDraftEditPlan({ id: 'one-video', script: '你好。城市夜景。', visualBrief: '城市夜景',
    storyKeywords: ['城市', '夜景'], voiceId: 'vivian', keywords: text => text.includes('你好') ? ['你好'] : ['城市'] });
  const plan = resolveEditPlan(draft, { narration: { audioPath: '/narration.wav', durationMs: 4000,
    segments: [
      { id: 'scene-001', text: '你好。', startMs: 0, endMs: 2000, audioPath: '/one.wav' },
      { id: 'scene-002', text: '城市夜景。', startMs: 2000, endMs: 4000, audioPath: '/two.wav' }
    ] } });
  const selected = selectBroll(plan, database);
  expect(selected.scenes.map(scene => scene.visual.assetId)).toEqual(['only', 'only']);
  expect(selected.scenes.map(scene => scene.visual.sourceInMs)).toEqual([0, 2000]);
  database.close();
});

it('does not replay the imported original video after its timeline ends', () => {
  const database = new LibraryDatabase(':memory:');
  database.upsert({
    id: 'source-asset', filePath: '/media/source.mp4', fingerprint: 'd'.repeat(64), type: 'video', name: '城市夜景.mp4',
    durationMs: 1700, width: 1920, height: 1080, fps: 30, hasAudio: false,
    tags: ['城市'], autoTags: ['城市'], manualTags: [], transcript: '',
    license: { status: 'user-owned', source: 'user-import' }, createdAt: '2026-09-15T00:00:00.000Z'
  });
  const draft = createDraftEditPlan({ id: 'source-fallback', script: '城市夜景。欢迎来到城市。',
    sourceVideoPath: '/media/source.mp4', voiceId: 'vivian', keywords: () => ['城市'] });
  const plan = resolveEditPlan(draft, { sourceMetadata: { durationMs: 1700, hasAudio: false },
    narration: { audioPath: '/narration.wav', durationMs: 3000,
      segments: [
        { id: 'scene-001', text: '城市夜景。', startMs: 0, endMs: 1200, audioPath: '/one.wav' },
        { id: 'scene-002', text: '欢迎来到城市。', startMs: 1200, endMs: 3000, audioPath: '/two.wav' }
      ] } });
  const selected = selectBroll(plan, database);
  expect(selected.scenes.map(scene => scene.visual.type)).toEqual(['source', 'source', 'kinetic-text']);
  expect(selected.scenes.at(-1)?.startMs).toBe(1700);
  database.close();
});

it('uses a shorter local video before a long gap falls back to online still images', () => {
  const database = new LibraryDatabase(':memory:');
  database.upsert({ id: 'short', filePath: '/short.mp4', fingerprint: 'e'.repeat(64), type: 'video', name: '产品',
    durationMs: 3000, width: 1080, height: 1920, hasAudio: false, tags: ['产品'], autoTags: [], manualTags: [], transcript: '',
    license: { status: 'licensed', source: 'test' }, createdAt: '2026-10-21T00:00:00.000Z' });
  const draft = createDraftEditPlan({ id: 'short-local', script: '产品展示。', voiceId: 'vivian', keywords: () => ['产品'] });
  const plan = resolveEditPlan(draft, { narration: { audioPath: '/voice.wav', durationMs: 5000,
    segments: [{ id: 'scene-001', text: '产品展示。', startMs: 0, endMs: 5000 }] } });
  const result = fillShortLocalVideos(selectBroll(plan, database), database);
  expect(result.scenes.map(scene => [scene.visual.type, scene.endMs - scene.startMs])).toEqual([['video', 3000], ['kinetic-text', 2000]]);
  expect(fillShortLocalVideos(result, database)).toBe(result);
  database.close();
});

it('prefers an equally relevant asset that was not used in the previous video', () => {
  const database = new LibraryDatabase(':memory:');
  for (const id of ['a', 'b']) database.upsert({ id, filePath: `/${id}.mp4`, fingerprint: id.repeat(64), type: 'video', name: '产品',
    durationMs: 5000, width: 1080, height: 1920, hasAudio: false, tags: ['产品'], autoTags: [], manualTags: [], transcript: '',
    license: { status: 'licensed', source: 'test' }, createdAt: '2026-10-21T00:00:00.000Z' });
  const draft = createDraftEditPlan({ id: 'recent', script: '产品展示。', voiceId: 'vivian', keywords: () => ['产品'] });
  const plan = resolveEditPlan(draft, { narration: { audioPath: '/voice.wav', durationMs: 2000,
    segments: [{ id: 'scene-001', text: '产品展示。', startMs: 0, endMs: 2000 }] } });
  expect(selectBroll(plan, database, undefined, { avoidAssetIds: ['a'] }).scenes[0].visual.assetId).toBe('b');
  database.close();
});

it('matches local media tagged with a compound Chinese manual tag in both rule and LLM scene modes', () => {
  const database = new LibraryDatabase(':memory:');
  database.upsert({
    id: 'fur-video', filePath: 'D:\\Users\\admin\\Download\\KF2537\\clip1.mp4', fingerprint: 'f'.repeat(64),
    type: 'video', name: 'clip1.mp4', durationMs: 6000, width: 1080, height: 1920, fps: 30, hasAudio: false,
    tags: ['kf2537', '视频', '竖屏', '人工皮草'], autoTags: ['kf2537', '视频', '竖屏'], manualTags: ['人工皮草'],
    transcript: '', license: { status: 'user-owned', source: 'user-import' }, createdAt: '2026-11-30T00:00:00.000Z'
  });
  const draft = planDraft({ script: '人工皮草的制作过程，以及成品展示。', voiceId: 'vivian' });
  const resolvedRule = resolveEditPlan(draft, { narration: { audioPath: '/voice.wav', durationMs: 4000,
    segments: [{ id: draft.scenes[0].id, text: draft.scenes[0].script, startMs: 0, endMs: 4000 }] } });
  expect(selectBroll(resolvedRule, database).scenes[0].visual.assetId).toBe('fur-video');

  // Even if the local LLM planner replaces keywords with unrelated B-roll phrasing, the manual tag still matches.
  const llmDraft = {
    ...draft,
    scenes: draft.scenes.map(scene => ({
      ...scene,
      visual: {
        ...scene.visual,
        intent: { ...scene.visual.intent, planningSource: 'llm' as const, keywords: ['纺织车间', '缝纫机特写', '人造毛料'], searchQuery: 'textile factory sewing' }
      }
    }))
  };
  const resolvedLlm = resolveEditPlan(llmDraft, { narration: { audioPath: '/voice.wav', durationMs: 4000,
    segments: [{ id: llmDraft.scenes[0].id, text: llmDraft.scenes[0].script, startMs: 0, endMs: 4000 }] } });
  expect(selectBroll(resolvedLlm, database).scenes[0].visual.assetId).toBe('fur-video');
  database.close();
});

it('fills matched local images in <=2s slots while leaving unmatched scenes intact for online video fallback', () => {
  const database = new LibraryDatabase(':memory:');
  for (const [index, id] of ['img-1', 'img-2', 'img-3'].entries()) {
    database.upsert({
      id, filePath: `/fur/${id}.jpg`, fingerprint: String(index + 1).repeat(64),
      type: 'image', name: `${id}.jpg`, width: 1080, height: 1920, hasAudio: false,
      tags: ['图片', '竖屏', '人工皮草'], autoTags: ['图片', '竖屏'], manualTags: ['人工皮草'],
      transcript: '', license: { status: 'user-owned', source: 'user-import' }, createdAt: '2026-11-30T00:00:00.000Z'
    });
  }
  const draft = planDraft({ script: '人工皮草的制作过程，以及成品展示。', voiceId: 'vivian' });
  const resolved = resolveEditPlan(draft, { narration: { audioPath: '/voice.wav', durationMs: 4500,
    segments: [{ id: draft.scenes[0].id, text: draft.scenes[0].script, startMs: 0, endMs: 4500 }] } });
  const filled = fillMatchedLocalImages(resolved, database);
  expect(filled.scenes.map(scene => scene.visual.type)).toEqual(['image', 'image', 'image']);
  expect(filled.scenes.every(scene => scene.endMs - scene.startMs <= 2000)).toBe(true);
  expect(new Set(filled.scenes.map(scene => scene.visual.assetId)).size).toBe(3);

  const unrelatedDraft = planDraft({ script: '太空火箭发射升空。', voiceId: 'vivian' });
  const unrelatedResolved = resolveEditPlan(unrelatedDraft, { narration: { audioPath: '/voice.wav', durationMs: 4500,
    segments: [{ id: unrelatedDraft.scenes[0].id, text: unrelatedDraft.scenes[0].script, startMs: 0, endMs: 4500 }] } });
  const untouched = fillMatchedLocalImages(unrelatedResolved, database);
  expect(untouched).toBe(unrelatedResolved);
  expect(untouched.scenes).toHaveLength(1);
  database.close();
});

it('uses semantic reranker fallback for synonym-tagged local videos above threshold', async () => {
  const database = new LibraryDatabase(':memory:');
  database.upsert({
    id: 'synonym-fur', filePath: '/media/coat.mp4', fingerprint: '9'.repeat(64),
    type: 'video', name: 'coat.mp4', durationMs: 5000, width: 1080, height: 1920, fps: 30, hasAudio: false,
    tags: ['视频', '貂绒大衣'], autoTags: ['视频'], manualTags: ['貂绒大衣'],
    transcript: '', license: { status: 'user-owned', source: 'user-import' }, createdAt: '2026-11-30T00:00:00.000Z'
  });
  database.upsert({
    id: 'unrelated', filePath: '/media/beach.mp4', fingerprint: '8'.repeat(64),
    type: 'video', name: 'beach.mp4', durationMs: 5000, width: 1080, height: 1920, fps: 30, hasAudio: false,
    tags: ['视频', '沙滩'], autoTags: ['视频'], manualTags: ['沙滩'],
    transcript: '', license: { status: 'user-owned', source: 'user-import' }, createdAt: '2026-11-30T00:00:00.000Z'
  });
  const draft = planDraft({ script: '人工皮草的制作过程，以及成品展示。', voiceId: 'vivian' });
  const resolved = resolveEditPlan(draft, { narration: { audioPath: '/voice.wav', durationMs: 3000,
    segments: [{ id: draft.scenes[0].id, text: draft.scenes[0].script, startMs: 0, endMs: 3000 }] } });
  expect(selectBroll(resolved, database).scenes[0].visual.type).toBe('kinetic-text');

  const embed = vi.fn(async (texts: string[]) => texts.map(text =>
    text.includes('Query:') ? [1, 0] : text.includes('貂绒大衣') ? [0.9, 0.43] : [0.1, 0.99]
  ));
  const matched = await selectSemanticBroll(resolved, database, new SemanticReranker({ embed }), { videoOnly: true });
  expect(matched.scenes[0].visual.assetId).toBe('synonym-fur');
  database.close();
});

describe('selectCompositionMedia (M1 asset groups & offline source policy)', () => {
  function makeVideo(id: string, fingerprintChar: string, tags: string[], durationMs = 4000): MediaAsset {
    return {
      id, filePath: `/media/${id}.mp4`, fingerprint: fingerprintChar.repeat(64),
      type: 'video', name: `${id}.mp4`, durationMs, width: 1080, height: 1920, fps: 30, hasAudio: false,
      tags, autoTags: tags, manualTags: [], transcript: '',
      license: { status: 'user-owned', source: 'user-import' }, createdAt: '2026-12-01T00:00:00.000Z'
    };
  }

  function makePlan(options: {
    script?: string;
    segments: Array<{ id: string; text: string; startMs: number; endMs: number }>;
    mediaSourcePolicy?: 'prefer-local' | 'local-only';
    assetGroupId?: string;
    assetGroupMode?: 'prefer' | 'only';
  }) {
    const draft = createDraftEditPlan({
      id: 'm1-policy',
      script: options.script ?? options.segments.map(s => s.text).join(''),
      voiceId: 'vivian',
      mediaSourcePolicy: options.mediaSourcePolicy,
      assetGroupId: options.assetGroupId,
      assetGroupMode: options.assetGroupMode,
      keywords: text => text.includes('咖啡') ? ['咖啡'] : text.includes('海边') ? ['海边'] : ['特写']
    });
    const durationMs = options.segments.at(-1)!.endMs;
    return resolveEditPlan(draft, { narration: { audioPath: '/voice.wav', durationMs, segments: options.segments } });
  }

  it('never invokes online media when mediaSourcePolicy is local-only', async () => {
    const database = new LibraryDatabase(':memory:');
    const online = { acquire: vi.fn(async () => ({ asset: undefined })) };
    const plan = makePlan({
      segments: [{ id: 'scene-001', text: '宇宙飞船启航。', startMs: 0, endMs: 2500 }],
      mediaSourcePolicy: 'local-only'
    });
    const result = await selectCompositionMedia(plan, { database, online });
    expect(online.acquire).not.toHaveBeenCalled();
    expect(result.scenes[0].visual.type).toBe('kinetic-text');
    expect(result.warnings?.some(warning => warning.includes('仅使用本地素材'))).toBe(true);
    database.close();
  });

  it('uses unlabelled real-shot clips inside a selected group and strictly isolates when group mode is only', async () => {
    const database = new LibraryDatabase(':memory:');
    database.upsert(makeVideo('shot-1', '1', ['视频', '竖屏'], 3000));
    database.upsert(makeVideo('other-matching', '2', ['视频', '竖屏', '咖啡'], 5000));
    const group = database.createOrGetGroup({ name: '实拍组' });
    database.addAssetsToGroup(group.id, ['shot-1']);

    const online = { acquire: vi.fn(async () => ({ asset: undefined })) };
    const plan = makePlan({
      segments: [
        { id: 'scene-001', text: '咖啡萃取过程。', startMs: 0, endMs: 3000 },
        { id: 'scene-002', text: '咖啡拉花展示。', startMs: 3000, endMs: 6000 }
      ],
      mediaSourcePolicy: 'local-only',
      assetGroupId: group.id,
      assetGroupMode: 'only'
    });
    const result = await selectCompositionMedia(plan, { database, online });
    expect(online.acquire).not.toHaveBeenCalled();
    expect(result.scenes[0].visual.assetId).toBe('shot-1');
    // Must NOT leak 'other-matching' from outside the group.
    expect(result.scenes.every(scene => scene.visual.assetId !== 'other-matching')).toBe(true);
    expect(result.scenes.some(scene => scene.visual.type === 'kinetic-text')).toBe(true);
    expect(result.warnings?.some(warning => warning.includes('仅使用素材组「实拍组」'))).toBe(true);
    database.close();
  });

  it('prefers the selected group first and falls back to other local assets when group mode is prefer', async () => {
    const database = new LibraryDatabase(':memory:');
    database.upsert(makeVideo('group-clip', '3', ['视频', '竖屏'], 2500));
    database.upsert(makeVideo('global-coffee', '4', ['视频', '竖屏', '咖啡'], 4000));
    const group = database.createOrGetGroup({ name: '首轮实拍' });
    database.addAssetsToGroup(group.id, ['group-clip']);

    const online = { acquire: vi.fn(async () => ({ asset: undefined })) };
    const plan = makePlan({
      segments: [
        { id: 'scene-001', text: '咖啡豆研磨。', startMs: 0, endMs: 2500 },
        { id: 'scene-002', text: '咖啡香气四溢。', startMs: 2500, endMs: 5000 }
      ],
      mediaSourcePolicy: 'local-only',
      assetGroupId: group.id,
      assetGroupMode: 'prefer'
    });
    const result = await selectCompositionMedia(plan, { database, online });
    expect(online.acquire).not.toHaveBeenCalled();
    expect(result.scenes.map(scene => scene.visual.assetId)).toEqual(['group-clip', 'global-coffee']);
    database.close();
  });

  it('supplements online when prefer-local is active and local group footage runs out', async () => {
    const database = new LibraryDatabase(':memory:');
    database.upsert(makeVideo('group-only-clip', '5', ['视频', '竖屏'], 2000));
    const onlineClip = database.upsert({
      ...makeVideo('online-clip', '6', ['视频', '竖屏'], 3000),
      license: { status: 'licensed', source: 'pexels', sourceUrl: 'https://www.pexels.com/video/6/' }
    });
    const group = database.createOrGetGroup({ name: '短素材组' });
    database.addAssetsToGroup(group.id, ['group-only-clip']);

    const online = {
      acquire: vi.fn(async () => ({ asset: onlineClip }))
    };
    const plan = makePlan({
      segments: [
        { id: 'scene-001', text: '海边日出。', startMs: 0, endMs: 2000 },
        { id: 'scene-002', text: '海边微风。', startMs: 2000, endMs: 4500 }
      ],
      mediaSourcePolicy: 'prefer-local',
      assetGroupId: group.id,
      assetGroupMode: 'only'
    });
    const result = await selectCompositionMedia(plan, { database, online });
    expect(online.acquire).toHaveBeenCalled();
    expect(result.scenes.map(scene => scene.visual.assetId)).toEqual(['group-only-clip', 'online-clip']);
    database.close();
  });

  it('degrades gracefully with a warning if the configured asset group was deleted', async () => {
    const database = new LibraryDatabase(':memory:');
    database.upsert(makeVideo('fallback-local', '7', ['视频', '竖屏', '咖啡'], 4000));
    const plan = makePlan({
      segments: [{ id: 'scene-001', text: '咖啡风味。', startMs: 0, endMs: 2500 }],
      mediaSourcePolicy: 'local-only',
      assetGroupId: 'missing-group-id',
      assetGroupMode: 'only'
    });
    const result = await selectCompositionMedia(plan, { database });
    expect(result.scenes[0].visual.assetId).toBe('fallback-local');
    expect(result.warnings?.some(warning => warning.includes('素材组已不存在'))).toBe(true);
    database.close();
  });

  it('preserves structured kinetic slides for pure-script knowledge-slides template', async () => {
    const database = new LibraryDatabase(':memory:');
    database.upsert(makeVideo('local-clip', '8', ['视频', '竖屏', '咖啡'], 5000));
    const base = makePlan({
      segments: [{ id: 'scene-001', text: '咖啡风味。', startMs: 0, endMs: 2500 }],
      mediaSourcePolicy: 'prefer-local'
    });
    const knowledgePlan = {
      ...base,
      template: { ...base.template, id: 'knowledge-slides' }
    };
    const result = await selectCompositionMedia(knowledgePlan, { database });
    expect(result.scenes[0].visual.type).toBe('kinetic-text');
    expect(result.scenes[0].visual.assetId).toBeUndefined();
    database.close();
  });

  it('does not falsely match 人工皮草 when LLM scene keywords contain 人工智能 or generic framing terms', async () => {
    const database = new LibraryDatabase(':memory:');
    database.upsert({
      ...makeVideo('fur-clip', '9', ['kf2537', '视频', '竖屏', '高清', '人工', '皮草', '制作', '成品'], 6000),
      autoTags: ['kf2537', '视频', '竖屏', '高清'],
      manualTags: ['人工', '皮草', '制作', '成品'],
      visualDescription: '人物在室内展示白色人工皮草大衣特写镜头',
      visualTags: ['室内', '人物', '特写', '展示', '人工皮草']
    });
    const draft = planDraft({
      script: 'AI时代，最值得Vibe Coding的是什么你知道吗？语音输入法。',
      voiceId: 'vivian',
      mediaSourcePolicy: 'local-only'
    });
    const withLlmKeywords = {
      ...draft,
      scenes: draft.scenes.map(scene => ({
        ...scene,
        visual: {
          ...scene.visual,
          intent: {
            ...scene.visual.intent,
            planningSource: 'llm' as const,
            keywords: ['人工智能', '人物特写', '室内办公', '语音输入法', '隐私保护'],
            searchQuery: 'ai voice typing indoor closeup'
          }
        }
      }))
    };
    const resolved = resolveEditPlan(withLlmKeywords, {
      narration: {
        audioPath: '/voice.wav',
        durationMs: 9000,
        segments: withLlmKeywords.scenes.map((scene, index) => ({
          id: scene.id,
          text: scene.script,
          startMs: index * 4500,
          endMs: (index + 1) * 4500
        }))
      }
    });
    // Even with a noisy semantic model returning ~0.55 cosine for unrelated Chinese pairs, do not match.
    const noisySemantic = new SemanticReranker({
      embed: vi.fn(async (texts: string[]) => texts.map((_, idx) => idx === 0 ? [1, 0] : [0.55, 0.835]))
    });
    const result = await selectCompositionMedia(resolved, { database, semantic: noisySemantic });
    expect(result.scenes.every(scene => scene.visual.assetId !== 'fur-clip')).toBe(true);
    expect(result.scenes.every(scene => scene.visual.type === 'kinetic-text')).toBe(true);
    database.close();
  });

  it('merges adjacent unfilled kinetic-text shards from the same long sentence into one card', async () => {
    const database = new LibraryDatabase(':memory:');
    const draft = planDraft({
      script: '我自己开发了一个Windows native语音输入法，资源占用极小，开源可直接下载，开箱即用！',
      voiceId: 'vivian',
      mediaSourcePolicy: 'local-only'
    });
    const resolved = resolveEditPlan(draft, {
      narration: {
        audioPath: '/voice.wav',
        durationMs: 11000,
        segments: [{ id: draft.scenes[0].id, text: draft.scenes[0].script, startMs: 0, endMs: 11000 }]
      }
    });
    expect(resolved.scenes.length).toBeGreaterThan(1);
    const result = await selectCompositionMedia(resolved, { database });
    expect(result.scenes).toHaveLength(1);
    expect(result.scenes[0].startMs).toBe(0);
    expect(result.scenes[0].endMs).toBe(11000);
    expect(result.scenes[0].visual.type).toBe('kinetic-text');
    database.close();
  });

  it('matches an English faux-fur outerwear script to local clips with Chinese tags like 人工/皮草/制作/成品', async () => {
    const database = new LibraryDatabase(':memory:');
    database.upsert({
      ...makeVideo('fur-clip', 'c', ['视频', '竖屏', '高清'], 20000),
      name: 'kf2537.mp4',
      manualTags: ['人工', '皮草', '制作', '成品'],
      tags: ['视频', '竖屏', '高清', '人工', '皮草', '制作', '成品']
    });
    const draft = planDraft({
      script: 'What makes the seams on a faux fur coat almost disappear? As we stitch the panels together, the coat is ready for its last inspection.',
      voiceId: 'vivian',
      mediaSourcePolicy: 'local-only'
    });
    const resolved = resolveEditPlan(draft, {
      narration: {
        audioPath: '/voice.wav',
        durationMs: 6000,
        segments: draft.scenes.map((scene, index) => ({
          id: scene.id,
          text: scene.script,
          startMs: index * 3000,
          endMs: (index + 1) * 3000
        }))
      }
    });
    const result = await selectCompositionMedia(resolved, { database });
    expect(result.scenes.every(scene => scene.visual.assetId === 'fur-clip')).toBe(true);
    database.close();
  });
});
