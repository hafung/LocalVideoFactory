import { z } from 'zod';
import {
  CaptionHighlightSchema,
  CustomHtmlSceneSchema,
  type EditPlan
} from './edit-plan.js';
import {
  AspectRatioSchema,
  CaptionPositionSchema,
  CaptionSizeSchema,
  CaptionStyleSchema,
  PackagingTemplateIdSchema
} from './templates.js';
import { VideoFontIdSchema } from './fonts.js';
import { PublishingPlatformSchema } from './publishing.js';

export const CLI_CONTRACT_VERSION = 1 as const;

const milliseconds = z.number().int().nonnegative();
const nonEmptyPath = z.string().trim().min(1);

export const TimelineWordSchema = z.object({
  text: z.string().min(1),
  startMs: milliseconds,
  endMs: milliseconds,
  startSec: z.number().nonnegative(),
  endSec: z.number().nonnegative(),
  source: z.enum(['aligned', 'estimated'])
}).strict();
export type TimelineWord = z.infer<typeof TimelineWordSchema>;

export const TimelineHighlightSchema = z.object({
  text: z.string().min(1),
  startMs: milliseconds,
  endMs: milliseconds,
  startSec: z.number().nonnegative(),
  endSec: z.number().nonnegative(),
  timingSource: z.enum(['acoustic-derived', 'estimated'])
}).strict();
export type TimelineHighlight = z.infer<typeof TimelineHighlightSchema>;

export const TimelineCueSchema = z.object({
  id: z.string().min(1),
  sceneId: z.string().min(1).optional(),
  text: z.string().min(1),
  startMs: milliseconds,
  endMs: milliseconds,
  startSec: z.number().nonnegative(),
  endSec: z.number().nonnegative(),
  words: z.array(TimelineWordSchema),
  highlights: z.array(TimelineHighlightSchema).optional()
}).strict();
export type TimelineCue = z.infer<typeof TimelineCueSchema>;

export const TimelineSceneSchema = z.object({
  id: z.string().min(1),
  index: z.number().int().nonnegative(),
  startMs: milliseconds,
  endMs: milliseconds,
  durationMs: z.number().int().positive(),
  startSec: z.number().nonnegative(),
  endSec: z.number().nonnegative(),
  durationSec: z.number().positive(),
  script: z.string().min(1),
  keywords: z.array(z.string()),
  visualType: z.enum(['source', 'video', 'image', 'kinetic-text', 'custom-html']),
  cues: z.array(TimelineCueSchema)
}).strict();
export type TimelineScene = z.infer<typeof TimelineSceneSchema>;

export const TimelineBeatSchema = z.object({
  timeMs: milliseconds,
  timeSec: z.number().nonnegative(),
  kind: z.enum(['scene-start', 'pause', 'cue-start']),
  label: z.string().min(1),
  sceneId: z.string().min(1).optional()
}).strict();
export type TimelineBeat = z.infer<typeof TimelineBeatSchema>;

export const TimelineDocumentSchema = z.object({
  schemaVersion: z.literal(CLI_CONTRACT_VERSION),
  projectId: z.string().min(1),
  createdAt: z.string().datetime(),
  script: z.string().min(1),
  voiceId: z.string().min(1),
  language: z.string().min(1),
  alignmentSource: z.enum(['sensevoice', 'estimated']),
  audioPath: nonEmptyPath,
  durationMs: z.number().int().positive(),
  durationSec: z.number().positive(),
  canvas: z.object({
    width: z.number().int().positive(),
    height: z.number().int().positive(),
    fps: z.number().positive().max(120)
  }).strict(),
  scenes: z.array(TimelineSceneSchema).min(1),
  cues: z.array(TimelineCueSchema),
  beats: z.array(TimelineBeatSchema)
}).strict();
export type TimelineDocument = z.infer<typeof TimelineDocumentSchema>;

export const DeclarativeTemplatePackSchema = z.object({
  schemaVersion: z.literal(CLI_CONTRACT_VERSION).default(CLI_CONTRACT_VERSION),
  id: z.string().trim().min(1).max(80),
  name: z.string().trim().min(1).max(80),
  baseTemplate: PackagingTemplateIdSchema.default('editorial-clean'),
  accent: z.string().regex(/^#[0-9a-fA-F]{6}$/u).optional(),
  surface: z.string().regex(/^#[0-9a-fA-F]{6}$/u).optional(),
  captionStyle: CaptionStyleSchema.optional(),
  captionPosition: CaptionPositionSchema.optional(),
  captionSize: CaptionSizeSchema.optional(),
  fontId: VideoFontIdSchema.optional(),
  chrome: z.object({
    hookBanner: z.boolean().optional(),
    cornerBadge: z.boolean().optional(),
    progressBar: z.boolean().optional(),
    progressPosition: z.enum(['top', 'bottom']).optional()
  }).strict().optional(),
  cssFile: nonEmptyPath.optional(),
  css: z.string().max(100_000).optional()
}).strict();
export type DeclarativeTemplatePack = z.infer<typeof DeclarativeTemplatePackSchema>;

export const CustomWorkspaceManifestSchema = z.object({
  schemaVersion: z.literal(CLI_CONTRACT_VERSION),
  mode: z.enum(['custom', 'hybrid']),
  preset: z.string().min(1).optional(),
  createdAt: z.string().datetime(),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  fps: z.number().positive().max(120).default(30),
  durationMs: z.number().int().positive(),
  audioPath: nonEmptyPath.optional(),
  timelinePath: nonEmptyPath.optional(),
  editPlanPath: nonEmptyPath.optional(),
  bgm: z.object({
    path: nonEmptyPath,
    volume: z.number().min(0).max(2).default(0.13),
    ducking: z.boolean().default(true)
  }).strict().optional(),
  narrationVolume: z.number().min(0).max(2).default(1),
  playbackRate: z.number().min(0.25).max(4).default(1)
}).strict();
export type CustomWorkspaceManifest = z.infer<typeof CustomWorkspaceManifestSchema>;

export const HybridScenePatchItemSchema = z.object({
  scene: z.union([z.string().min(1), z.number().int().nonnegative()]),
  customHtml: CustomHtmlSceneSchema
}).strict();

export const HybridScenePatchFileSchema = z.object({
  schemaVersion: z.literal(CLI_CONTRACT_VERSION).default(CLI_CONTRACT_VERSION),
  scenes: z.array(HybridScenePatchItemSchema).min(1)
}).strict();
export type HybridScenePatchFile = z.infer<typeof HybridScenePatchFileSchema>;

export const BatchPublishOptionsSchema = z.object({
  platform: PublishingPlatformSchema.default('douyin'),
  coverTitle: z.string().max(120).optional(),
  title: z.string().max(120).optional(),
  description: z.string().max(2000).optional(),
  tags: z.string().max(300).optional(),
  frameMs: milliseconds.optional()
}).strict();
export type BatchPublishOptions = z.infer<typeof BatchPublishOptionsSchema>;

export const BatchJobDefaultsSchema = z.object({
  voiceId: z.string().min(1).default('vivian'),
  language: z.string().min(1).default('Auto'),
  aspectRatio: AspectRatioSchema.default('9:16'),
  templateId: PackagingTemplateIdSchema.default('editorial-clean'),
  templatePack: nonEmptyPath.optional(),
  captionStyle: CaptionStyleSchema.optional(),
  captionHighlight: CaptionHighlightSchema.optional(),
  captionPosition: CaptionPositionSchema.optional(),
  captionSize: CaptionSizeSchema.optional(),
  fontId: VideoFontIdSchema.optional(),
  mediaDir: nonEmptyPath.optional(),
  bgmPath: nonEmptyPath.optional(),
  bgmVolume: z.number().min(0).max(2).default(0.13),
  bgmDucking: z.boolean().default(true),
  playbackRate: z.number().min(0.25).max(4).default(1),
  fps: z.number().int().min(12).max(60).default(30),
  quality: z.enum(['draft', 'standard', 'high']).default('standard'),
  skipRender: z.boolean().default(false),
  publish: BatchPublishOptionsSchema.optional()
}).strict();

export const BatchJobSchema = z.object({
  id: z.string().trim().min(1).max(80).regex(/^[a-zA-Z0-9._-]+$/u, '任务 ID 仅允许字母、数字、点、下划线和连字符'),
  title: z.string().trim().max(120).optional(),
  script: z.string().trim().min(1).max(8000).optional(),
  scriptFile: nonEmptyPath.optional(),
  audioPath: nonEmptyPath.optional(),
  visualBrief: z.string().trim().max(300).optional(),
  sourceVideoPath: nonEmptyPath.optional(),
  voiceId: z.string().min(1).optional(),
  language: z.string().min(1).optional(),
  aspectRatio: AspectRatioSchema.optional(),
  templateId: PackagingTemplateIdSchema.optional(),
  templatePack: nonEmptyPath.optional(),
  captionStyle: CaptionStyleSchema.optional(),
  captionHighlight: CaptionHighlightSchema.optional(),
  captionPosition: CaptionPositionSchema.optional(),
  captionSize: CaptionSizeSchema.optional(),
  fontId: VideoFontIdSchema.optional(),
  mediaDir: nonEmptyPath.optional(),
  bgmPath: nonEmptyPath.optional(),
  bgmVolume: z.number().min(0).max(2).optional(),
  bgmDucking: z.boolean().optional(),
  playbackRate: z.number().min(0.25).max(4).optional(),
  fps: z.number().int().min(12).max(60).optional(),
  quality: z.enum(['draft', 'standard', 'high']).optional(),
  customScenes: z.array(HybridScenePatchItemSchema).optional(),
  skipRender: z.boolean().optional(),
  publish: BatchPublishOptionsSchema.optional()
}).strict().refine(job => Boolean(job.script || job.scriptFile), {
  message: '每个批量任务必须提供 script 或 scriptFile'
});
export type BatchJob = z.infer<typeof BatchJobSchema>;

export const BatchManifestSchema = z.object({
  schemaVersion: z.literal(CLI_CONTRACT_VERSION).default(CLI_CONTRACT_VERSION),
  defaults: BatchJobDefaultsSchema.optional(),
  jobs: z.array(BatchJobSchema).min(1).max(200)
}).strict();
export type BatchManifest = z.infer<typeof BatchManifestSchema>;

function roundSec(ms: number): number {
  return Math.round(ms) / 1000;
}

/** Build an Agent-friendly timeline.json document directly from a resolved EditPlan. */
export function buildTimelineDocument(
  plan: EditPlan,
  options: { language: string; alignmentSource: 'sensevoice' | 'estimated'; audioPath?: string }
): TimelineDocument {
  if (!plan.narration.durationMs) {
    throw new Error('生成 timeline.json 需要已解析时长的 EditPlan');
  }
  const audioPath = options.audioPath ?? plan.narration.audioPath;
  if (!audioPath) {
    throw new Error('生成 timeline.json 需要有效的旁白音频路径');
  }

  const allCues: TimelineCue[] = plan.captions.map(cue => {
    const midpoint = Math.round((cue.startMs + cue.endMs) / 2);
    const ownerScene = plan.scenes.find(scene => midpoint >= scene.startMs && midpoint < scene.endMs)
      ?? plan.scenes.find(scene => cue.startMs >= scene.startMs && cue.startMs < scene.endMs)
      ?? plan.scenes.at(-1);
    return {
      id: cue.id,
      ...(ownerScene ? { sceneId: ownerScene.id } : {}),
      text: cue.text,
      startMs: cue.startMs,
      endMs: cue.endMs,
      startSec: roundSec(cue.startMs),
      endSec: roundSec(cue.endMs),
      words: cue.tokens.map(token => ({
        text: token.text,
        startMs: token.startMs,
        endMs: token.endMs,
        startSec: roundSec(token.startMs),
        endSec: roundSec(token.endMs),
        source: token.source
      })),
      ...(cue.highlightUnits?.length ? {
        highlights: cue.highlightUnits.map(unit => ({
          text: unit.text,
          startMs: unit.startMs,
          endMs: unit.endMs,
          startSec: roundSec(unit.startMs),
          endSec: roundSec(unit.endMs),
          timingSource: unit.timingSource
        }))
      } : {})
    };
  });

  const scenes: TimelineScene[] = plan.scenes.map((scene, index) => ({
    id: scene.id,
    index,
    startMs: scene.startMs,
    endMs: scene.endMs,
    durationMs: scene.endMs - scene.startMs,
    startSec: roundSec(scene.startMs),
    endSec: roundSec(scene.endMs),
    durationSec: roundSec(scene.endMs - scene.startMs),
    script: scene.script,
    keywords: scene.visual.intent.keywords,
    visualType: scene.visual.type,
    cues: allCues.filter(cue => cue.sceneId === scene.id)
  }));

  const beats: TimelineBeat[] = [];
  for (const scene of scenes) {
    beats.push({
      timeMs: scene.startMs,
      timeSec: scene.startSec,
      kind: 'scene-start',
      label: `Scene ${scene.index + 1}: ${scene.script.slice(0, 24)}`,
      sceneId: scene.id
    });
  }
  for (let i = 1; i < allCues.length; i++) {
    const gap = allCues[i].startMs - allCues[i - 1].endMs;
    if (gap >= 240) {
      const pauseTime = Math.round((allCues[i - 1].endMs + allCues[i].startMs) / 2);
      beats.push({
        timeMs: pauseTime,
        timeSec: roundSec(pauseTime),
        kind: 'pause',
        label: `Pause ${gap}ms`,
        sceneId: allCues[i].sceneId
      });
    }
  }
  beats.sort((a, b) => a.timeMs - b.timeMs);

  return TimelineDocumentSchema.parse({
    schemaVersion: CLI_CONTRACT_VERSION,
    projectId: plan.id,
    createdAt: plan.updatedAt,
    script: plan.input.script,
    voiceId: plan.narration.voiceId,
    language: options.language,
    alignmentSource: options.alignmentSource,
    audioPath,
    durationMs: plan.narration.durationMs,
    durationSec: roundSec(plan.narration.durationMs),
    canvas: {
      width: plan.canvas.width,
      height: plan.canvas.height,
      fps: plan.canvas.fps
    },
    scenes,
    cues: allCues,
    beats
  });
}
