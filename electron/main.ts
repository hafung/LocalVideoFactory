import { app, BrowserWindow, dialog, ipcMain, nativeImage, net, protocol, shell, safeStorage, type WebContents } from 'electron';
import Store from 'electron-store';
import path from 'node:path';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, readdir, readFile, writeFile, rm, rename, stat } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { z } from 'zod';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { exportAss, exportSrt } from './composition/subtitle-export.js';
import { QwenEngine, type EngineConfig } from './engine.js';
import { createDemoPlan } from './composition/demo.js';
import { planDraft } from './composition/planner.js';
import { directorySizeBytes, EditPlanStore } from './composition/project-store.js';
import { NarrationService } from './composition/narration.js';
import { QwenNarrationSynthesizer } from './composition/qwen-narration.js';
import { ExternalTtsNarrationSynthesizer, normalizeExternalTtsBaseUrl, testExternalTtsConnection } from './composition/external-tts.js';
import { ExternalLlmClient, normalizeExternalLlmBaseUrl, testExternalLlmConnection } from './composition/external-llm.js';
import { resolveEditPlan } from './composition/resolver.js';
import { LocalLlamaScenePlanner, type ContentModel, type SceneSearchIntent } from './composition/scene-planner.js';
import { FallbackMediaProbe, FfprobeMediaProbe } from './media/probe.js';
import { HyperframesPreviewRenderer } from './renderers/hyperframes.js';
import { PreviewRegistry } from './renderers/preview-registry.js';
import { LibraryDatabase } from './library/database.js';
import { AssetImporter, FfmpegThumbnailer } from './library/importer.js';
import { NoReplacementAssetError, applySceneChoice, replaceSceneAsset } from './library/replace-scene.js';
import { listSceneCandidates } from './library/scene-candidates.js';
import { LocalLlamaEmbedder, SemanticReranker } from './library/semantic.js';
import { selectCompositionMedia } from './library/selector.js';
import { VisionTaggingQueue, type VisionModelHandle } from './library/vision-tagger.js';
import { alignNarration } from './alignment/narration.js';
import { CLONE_TTS_MODEL, DEFAULT_TTS_MODEL, TTS_SETUP_VERSION, describeTtsModel, narrationModelPath, resetTtsDevelopmentData } from './tts-model.js';
import { getDirectoryUsage, getFreeSpace, migrateModelDirectory, ModelDownloader, type LocalModelSources } from './model-downloads.js';
import {
  MODEL_DOWNLOAD_MIRRORS,
  modelGroup,
  ModelDownloadsSchema,
  OPTIONAL_MODELS,
  type ModelDownloadMirror,
  type ModelStorageInfo,
  type OptionalModel,
  type OptionalModelStatus
} from '../shared/model-downloads.js';
import { CANVASES, orientationFor, DraftPlanRequestSchema, EditPlanSchema, type EditPlan } from '../shared/edit-plan.js';
import { CaptionHighlightSchema } from '../shared/edit-plan.js';
import {
  AspectRatioSchema,
  CaptionPositionSchema,
  CaptionSizeSchema,
  CaptionStyleSchema,
  CreationPresetSchema,
  KnowledgeSlideSchema,
  PackagingTemplateIdSchema,
  resolvePackagingTemplate,
  SaveCreationPresetInputSchema,
  type CreationPreset
} from '../shared/templates.js';
import { updateCaptionHighlight } from './composition/caption-editing.js';
import { applyKnowledgeSlides, planKnowledgeSlides } from './composition/slide-planner.js';
import {
  AssetSearchFilterSchema, AssetTypeSchema, CreateAssetGroupSchema, ImportAssetRequestSchema,
  RenameAssetGroupSchema, SearchAssetsRequestSchema, UpdateAssetGroupMembersSchema, UpdateTagsSchema,
  VisionTagRequestSchema, type ImportReport
} from '../shared/library.js';
import { isOnlineSource, type CoverrTier } from '../shared/library.js';
import { searchAssets } from './library/search.js';
import { refreshedAutomaticTags } from './library/tags.js';
import { OnlineMediaService } from './library/online/service.js';
import { OnlineMediaCache } from './library/online/cache.js';
import { registerOnlineMedia } from './library/online/ipc.js';
import { httpsUrl } from './library/online/adapter.js';
import { OpenverseClient, assertMusicUrl, musicLicense } from './library/openverse.js';
import { analyzeSource } from './composition/source-edits.js';
import { resolveSceneModelPaths } from './composition/scene-model.js';
import { analyzeSourceContent, matchSourceContent, SOURCE_CONTENT_VERSION, type SourceContentPlan } from './composition/source-content.js';
import { createSenseVoiceSession, type SenseVoiceProcessResult } from './alignment/sensevoice-process.js';
import { registerTalkingHead } from './talking-head/ipc.js';
import { VideoFontStore } from './fonts.js';
import { VideoFontIdSchema } from '../shared/fonts.js';
import { isStreamableMedia, streamMediaFile } from './media/stream.js';
import { cachedPublishVideo, publishDestination, suggestPublishCopy, writePublishBundle } from './publishing.js';
import { PublishCopyRequestSchema, PublishDraftSchema } from '../shared/publishing.js';
import { LANGUAGES, type AudioFormat, type CompositionProgressEvent, type GenerateCompositionRequest, type SynthesisRequest, type VoiceProfile } from '../shared/types.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const devServerUrl = process.env.VITE_DEV_SERVER_URL;
const isDev = Boolean(devServerUrl);
if ((process.env.VOXWEAVE_COMPOSITION_SMOKE_RESULT || process.env.VOXWEAVE_SMOKE_TEST === '1') && process.env.VOXWEAVE_TEST_USER_DATA) {
  app.setPath('userData', path.resolve(process.env.VOXWEAVE_TEST_USER_DATA));
}

interface Settings extends EngineConfig {
  lastProjectId?: string; voiceProfiles?: VoiceProfile[];
  pexelsKeyEncrypted?: string; pixabayKeyEncrypted?: string; coverrKeyEncrypted?: string; coverrTier?: CoverrTier;
  wikimediaAutomatic?: boolean;
  semanticEnginePath?: string; semanticModelPath?: string; semanticEnabled?: boolean;
  modelResourcesDir?: string;
  modelStorageDir?: string;
  modelDownloadMirror?: ModelDownloadMirror;
  modelSetupConfirmed?: boolean;
  externalTts?: {
    enabled: boolean;
    baseUrl: string;
    model: string;
    voice: string;
    speed?: number;
  };
  externalTtsKeyEncrypted?: string;
  externalLlm?: {
    enabled: boolean;
    baseUrl: string;
    model: string;
    visionModel?: string;
    visionEnabled: boolean;
    autoTagOnFolderImport?: boolean;
  };
  externalLlmKeyEncrypted?: string;
  sceneModelPath?: string; sceneModelEnabled?: boolean;
  recentVisualAssetIds?: string[];
  creationPresets?: CreationPreset[];
  ttsSetupVersion?: string;
}
const settings = new Store<Settings>({ name: 'settings', defaults: {} });
const audioJobs = new Map<string, QwenEngine>();
const compositionJobs = new Map<string, { controller: AbortController; engine: QwenEngine; planner: ContentModel; visionModel?: ContentModel }>();
const previews = new PreviewRegistry();
const lastCompositionPreview = new Map<string, string>();
const allowedShellPaths = new Set<string>();
const projectLocks = new Set<string>();
const exportJobs = new Map<string, { renderer: HyperframesPreviewRenderer; controller: AbortController }>();
let publishDraftJob: AbortController | undefined;
let modelDownloader: ModelDownloader | undefined;
let modelCatalog: string | undefined;
const downloadableModels = new Set<OptionalModel>();
const optionalDownloads = new Map<OptionalModel, ModelDownloader>();
const bundledModelStatus = { state: 'bundled' as const, message: '使用内置模型', completedFiles: 0, totalFiles: 0, downloadedBytes: 0 };
const modelRequest: typeof fetch = (input, options) => net.fetch(input instanceof URL ? input.href : input, options);

function broadcast(channel: string, ...args: unknown[]): void {
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) window.webContents.send(channel, ...args);
  }
}

function defaultModelStorageDir(): string {
  return path.join(app.getPath('userData'), 'model-resources');
}

function configuredModelStorageDir(): string {
  const custom = settings.get('modelStorageDir')?.trim();
  return custom ? path.resolve(custom) : defaultModelStorageDir();
}

function configuredMirror(): ModelDownloadMirror {
  const value = settings.get('modelDownloadMirror');
  return value && (MODEL_DOWNLOAD_MIRRORS as readonly string[]).includes(value) ? value : 'official';
}

function externalTtsApiKey(): string | undefined {
  const encrypted = settings.get('externalTtsKeyEncrypted');
  if (!encrypted) return undefined;
  try {
    if (safeStorage.isEncryptionAvailable()) {
      return safeStorage.decryptString(Buffer.from(encrypted, 'base64'));
    }
  } catch { /* unreadable encrypted secret */ }
  return undefined;
}

function configuredExternalTts() {
  const stored = settings.get('externalTts');
  return {
    enabled: Boolean(stored?.enabled && stored?.baseUrl?.trim()),
    baseUrl: stored?.baseUrl ?? 'http://127.0.0.1:8080/v1',
    model: stored?.model ?? 'qwen3-tts',
    voice: stored?.voice ?? 'default',
    speed: stored?.speed,
    hasApiKey: Boolean(settings.get('externalTtsKeyEncrypted'))
  };
}

function externalLlmApiKey(): string | undefined {
  const encrypted = settings.get('externalLlmKeyEncrypted');
  if (!encrypted) return undefined;
  try {
    if (safeStorage.isEncryptionAvailable()) {
      return safeStorage.decryptString(Buffer.from(encrypted, 'base64'));
    }
  } catch { /* unreadable encrypted secret */ }
  return undefined;
}

function configuredExternalLlm() {
  const stored = settings.get('externalLlm');
  return {
    enabled: Boolean(stored?.enabled && stored?.baseUrl?.trim() && stored?.model?.trim()),
    baseUrl: stored?.baseUrl ?? 'http://127.0.0.1:11434/v1',
    model: stored?.model ?? 'qwen2.5vl:7b',
    visionModel: stored?.visionModel ?? '',
    visionEnabled: stored?.visionEnabled !== false,
    autoTagOnFolderImport: Boolean(stored?.autoTagOnFolderImport),
    hasApiKey: Boolean(settings.get('externalLlmKeyEncrypted'))
  };
}

function createExternalLlmClient(): ExternalLlmClient | undefined {
  const llm = configuredExternalLlm();
  if (!llm.enabled) return undefined;
  return new ExternalLlmClient({
    baseUrl: llm.baseUrl,
    apiKey: externalLlmApiKey(),
    model: llm.model,
    visionModel: llm.visionModel || undefined,
    visionEnabled: llm.visionEnabled,
    request: modelRequest
  });
}

function createTextContentModel(): { model: ContentModel; external: boolean } | undefined {
  const external = createExternalLlmClient();
  if (external) return { model: external, external: true };
  const paths = sceneModelPaths();
  if (paths.enginePath && paths.modelPath) {
    return { model: new LocalLlamaScenePlanner(() => paths), external: false };
  }
  return undefined;
}

function createVisionModelHandle(): VisionModelHandle | undefined {
  const external = createExternalLlmClient();
  if (external?.canUseVision) {
    return { model: external, modelId: external.modelIdentity, concurrency: 2 };
  }
  const paths = sceneModelPaths();
  if (paths.enginePath && paths.modelPath && paths.projectorPath) {
    return {
      model: new LocalLlamaScenePlanner(() => paths),
      modelId: `local:${path.basename(paths.modelPath)}`,
      concurrency: 1
    };
  }
  return undefined;
}

function createBasicModelDownloader(catalog: string): ModelDownloader {
  let lastMessage = '';
  return new ModelDownloader(catalog, configuredModelStorageDir(), status => {
    if (cliMode && status.message !== lastMessage) { console.error(status.message); lastMessage = status.message; }
    broadcast('models:progress', status);
  }, modelRequest, localModelSources, 'basic', configuredMirror);
}

function initializeModelDownloader(): void {
  const catalog = path.join(resourceRoot(), 'model-downloads.json');
  if (!app.isPackaged || !existsSync(catalog)) return;
  modelCatalog = catalog;
  try {
    const files = ModelDownloadsSchema.parse(JSON.parse(readFileSync(catalog, 'utf8'))).files;
    for (const group of OPTIONAL_MODELS) {
      if (files.some(file => modelGroup(file.path) === group)) downloadableModels.add(group);
    }
  } catch { /* The basic model download reports a malformed catalog. */ }
  modelDownloader = createBasicModelDownloader(catalog);
  app.on('before-quit', () => {
    modelDownloader?.cancel();
    for (const downloader of optionalDownloads.values()) downloader.cancel();
  });
}

async function readModelStorageInfo(): Promise<ModelStorageInfo> {
  const root = modelRoot();
  const [usedBytes, freeBytes] = await Promise.all([getDirectoryUsage(root), getFreeSpace(root)]);
  return {
    root,
    defaultRoot: defaultModelStorageDir(),
    mirror: configuredMirror(),
    usedBytes,
    freeBytes,
    canChange: Boolean(modelDownloader)
  };
}

function modelRoot(): string { return modelDownloader?.root ?? resourceRoot(); }
function requireModelsReady(): void {
  if (modelDownloader && modelDownloader.status.state !== 'ready') throw new Error(modelDownloader.status.message);
}
let waitingToQuit = false;
app.on('before-quit', event => {
  publishDraftJob?.abort();
  if (!exportJobs.size) return;
  event.preventDefault();
  if (waitingToQuit) return;
  waitingToQuit = true;
  for (const [id, job] of exportJobs) { job.controller.abort(); void job.renderer.cancel(id); }
  const deadline = Date.now() + 6000;
  const timer = setInterval(() => {
    if (!exportJobs.size || Date.now() >= deadline) { clearInterval(timer); app.quit(); }
  }, 100);
});

protocol.registerSchemesAsPrivileged([{
  scheme: 'voxweave-preview',
  privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true }
}, { scheme: 'voxweave-library', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } },
{ scheme: 'voxweave-online', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } }]);

const GenerateCompositionRequestSchema = DraftPlanRequestSchema.extend({
  language: z.enum(LANGUAGES).optional(),
  temperature: z.number().min(0.1).max(1.2).optional(),
  precision: z.enum(['bf16', 'int8', 'int4']).optional(),
  bgm: EditPlanSchema.shape.bgm.optional(),
  audio: EditPlanSchema.shape.audio.optional(),
  playbackRate: z.number().min(.25).max(4).optional()
}).strict();

function resourceRoot(): string {
  return process.env.VOXWEAVE_RESOURCE_ROOT
    ? path.resolve(process.env.VOXWEAVE_RESOURCE_ROOT)
    : app.isPackaged ? process.resourcesPath : path.resolve(__dirname, '..', '..', 'resources');
}

function localModelSources(): LocalModelSources {
  const narrationModelDir = process.env.VOXWEAVE_MODEL ?? settings.get('modelDir');
  const embeddingModelPath = settings.get('semanticModelPath');
  const roots = [settings.get('modelResourcesDir'), resourceRoot()].filter((root): root is string => Boolean(root));
  if (narrationModelDir) {
    const models = path.dirname(narrationModelDir);
    if (path.basename(models).toLowerCase() === 'models') roots.push(path.dirname(models));
  }
  if (embeddingModelPath) {
    const model = path.dirname(embeddingModelPath);
    const semantic = path.dirname(model);
    if (path.basename(model).toLowerCase() === 'model' && path.basename(semantic).toLowerCase() === 'semantic') {
      roots.push(path.dirname(semantic));
    }
  }
  return { roots, narrationModelDir, embeddingModelPath,
    sceneModelPath: process.env.VOXWEAVE_SCENE_MODEL || settings.get('sceneModelPath') };
}

function configuredPaths() {
  const root = resourceRoot();
  const bundledFfmpeg = path.join(root, 'ffmpeg', 'ffmpeg.exe');
  const bundledFfprobe = path.join(root, 'ffmpeg', 'ffprobe.exe');
  return {
    enginePath: process.env.VOXWEAVE_ENGINE ?? settings.get('enginePath') ?? path.join(root, 'engine', 'qwen_tts.exe'),
    modelDir: narrationModelPath(modelRoot(), settings.get('modelDir'), process.env.VOXWEAVE_MODEL),
    ffmpegPath: existsSync(bundledFfmpeg) ? bundledFfmpeg : process.env.VOXWEAVE_FFMPEG,
    ffprobePath: existsSync(bundledFfprobe) ? bundledFfprobe : process.env.VOXWEAVE_FFPROBE
  };
}

function semanticPaths(includeDisabled = false): { enginePath?: string; modelPath?: string } {
  if (!includeDisabled && settings.get('semanticEnabled') === false) return {};
  const root = path.join(resourceRoot(), 'semantic');
  const engineOverride = settings.get('semanticEnginePath');
  const modelOverride = settings.get('semanticModelPath');
  const enginePath = engineOverride && existsSync(engineOverride) ? engineOverride : path.join(root, 'runtime', 'llama-server.exe');
  const modelPath = modelOverride && existsSync(modelOverride) ? modelOverride : path.join(modelRoot(), 'semantic', 'model', 'Qwen3-Embedding-0.6B-Q8_0.gguf');
  return existsSync(enginePath) && existsSync(modelPath) ? { enginePath, modelPath } : {};
}

function sceneModelPaths(includeDisabled = false) {
  return resolveSceneModelPaths(resourceRoot(), modelRoot(), process.env.VOXWEAVE_SCENE_MODEL || settings.get('sceneModelPath'),
    !includeDisabled && settings.get('sceneModelEnabled') === false, settings.get('semanticEnginePath'));
}

function cloneModelReady(): boolean {
  const directory = path.join(modelRoot(), 'models', CLONE_TTS_MODEL);
  return ['config.json', 'model.safetensors'].every(name => existsSync(path.join(directory, name))) &&
    (!modelDownloader || existsSync(path.join(directory, 'manifest.json')));
}

function optionalModelStatus(): OptionalModelStatus {
  const entry = (group: OptionalModel, installed: boolean) => ({
    installed, downloadable: downloadableModels.has(group), progress: optionalDownloads.get(group)?.status
  });
  return {
    scene: entry('scene', Boolean(sceneModelPaths(true).projectorPath)),
    search: entry('search', Boolean(semanticPaths(true).modelPath)),
    clone: entry('clone', cloneModelReady())
  };
}

async function prepareOptionalModel(group: OptionalModel): Promise<void> {
  let downloader = optionalDownloads.get(group);
  if (downloader?.active || !optionalModelStatus()[group].installed) {
    if (!modelCatalog || !downloadableModels.has(group)) throw new Error('当前版本没有这项功能的下载资源。');
    let lastMessage = '';
    downloader ??= new ModelDownloader(modelCatalog, modelRoot(), status => {
      if (cliMode) {
        if (lastMessage !== status.message) console.error(status.message);
        lastMessage = status.message;
      }
      else broadcast('models:optional-progress', group, status);
    }, modelRequest, localModelSources, group, configuredMirror);
    optionalDownloads.set(group, downloader);
    await downloader.start();
    if (downloader.status.state !== 'ready') throw new Error(downloader.status.message);
  }
  if (group === 'scene') {
    if (downloader?.status.state === 'ready' && !sceneModelPaths(true).projectorPath) settings.delete('sceneModelPath');
    settings.set('sceneModelEnabled', true);
  }
  if (group === 'search') settings.set('semanticEnabled', true);
}

function configuredEngine(overrideModelDir?: string): QwenEngine {
  const { enginePath, modelDir, ffmpegPath } = configuredPaths();
  return new QwenEngine({ enginePath, modelDir: overrideModelDir ?? modelDir, ffmpegPath });
}

function rendererTools() {
  const paths = configuredPaths();
  return paths.ffmpegPath && paths.ffprobePath ? {
    ffmpegPath: paths.ffmpegPath, ffprobePath: paths.ffprobePath,
    chromePath: process.env.VOXWEAVE_CHROME ?? path.join(resourceRoot(), 'browser', 'chrome-headless-shell-win64', 'chrome-headless-shell.exe')
  } : undefined;
}

function sendComposition(sender: WebContents, event: CompositionProgressEvent): void {
  if (!sender.isDestroyed()) sender.send('composition:progress', event);
}

async function runCompositionSmoke(window: BrowserWindow, resultPath: string): Promise<void> {
  let voiceId = 'vivian';
  let clonedVoice: VoiceProfile | undefined;
  if (process.env.VOXWEAVE_COMPOSITION_SMOKE_CLONE_REFERENCE) {
    clonedVoice = await window.webContents.executeJavaScript(`window.voxweave.cloneVoice(${JSON.stringify({
      name: '1.7B clone smoke', referenceAudioPath: process.env.VOXWEAVE_COMPOSITION_SMOKE_CLONE_REFERENCE
    })})`, true) as VoiceProfile;
    voiceId = clonedVoice.id;
  }
  const request = JSON.stringify({
    script: process.env.VOXWEAVE_COMPOSITION_SMOKE_SCRIPT ?? '你好。', sourceVideoPath: process.env.VOXWEAVE_COMPOSITION_SMOKE_SOURCE, voiceId, aspectRatio: '9:16', captionStyle: 'commerce-bold',
    language: 'Chinese', precision: 'int8', playbackRate: Number(process.env.VOXWEAVE_COMPOSITION_SMOKE_RATE ?? 1)
  });
  const result = await window.webContents.executeJavaScript(`new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('composition/player smoke timed out')), 300000);
    let stopped = false;
    const finish = (callback, value) => {
      if (stopped) return;
      stopped = true;
      clearTimeout(timeout);
      unsubscribe();
      callback(value);
    };
    const waitForPlayer = (event) => {
      const started = Date.now();
      const poll = () => {
        const error = document.querySelector('.preview-error')?.textContent?.trim();
        if (error) return finish(reject, new Error(error));
        const player = [...document.querySelectorAll('hyperframes-player')].find(el => el.getAttribute('src') === event.preview.entryUrl);
        if (player?.ready && player.getAttribute('src') === event.preview.entryUrl) {
          const observedDuration = player.duration;
          player.muted = true;
          player.seek(Math.min(0.25, observedDuration / 2));
          player.play();
          setTimeout(() => {
            player.pause();
            const settleStarted = Date.now();
            const settle = () => {
              const currentPlayer = [...document.querySelectorAll('hyperframes-player')].find(el => el.getAttribute('src') === event.preview.entryUrl);
              if ((!currentPlayer?.ready || !currentPlayer.isConnected) && Date.now() - settleStarted < 5000) return setTimeout(settle, 100);
              if (!currentPlayer) return finish(reject, new Error('HyperFrames Player was removed during playback'));
              currentPlayer.seek(Math.min(0.25, observedDuration / 2));
              setTimeout(() => finish(resolve, {
                projectId: event.plan?.id,
                revision: event.plan?.revision,
                status: event.plan?.status,
                selectedVisuals: event.plan?.scenes?.map(scene => scene.visual),
                warnings: event.plan?.warnings ?? [],
                captionText: event.plan?.captions?.map(cue => cue.text).join(''),
                captionTokens: event.plan?.captions?.flatMap(cue => cue.tokens).length ?? 0,
                alignedTokens: event.plan?.captions?.flatMap(cue => cue.tokens).filter(token => token.source === 'aligned').length ?? 0,
                previewUrl: event.preview?.entryUrl,
                durationMs: event.preview?.durationMs,
                playerReadyObserved: true,
                playerReadyAfterPlayback: currentPlayer.ready,
                playerDurationSeconds: observedDuration,
                playerCurrentTimeSeconds: currentPlayer.currentTime,
                playerScenes: currentPlayer.scenes?.length ?? 0,
                playerWasReplaced: currentPlayer !== player,
                playerBounds: (() => { const rect = currentPlayer.getBoundingClientRect(); return { x: rect.x, y: rect.y, width: rect.width, height: rect.height }; })()
              }), 250);
            };
            settle();
          }, 350);
          return;
        }
        if (Date.now() - started > 20000) return finish(reject, new Error('HyperFrames Player did not become ready'));
        setTimeout(poll, 100);
      };
      poll();
    };
    const unsubscribe = window.voxweave.onCompositionProgress(event => {
      if (event.phase === 'error' || event.phase === 'cancelled') finish(reject, new Error(event.message));
      else if (event.phase === 'complete' && event.preview) waitForPlayer(event);
    });
    if (${process.env.VOXWEAVE_DEMO_SMOKE === '1'}) {
      (async () => {
        const waitFor = async selector => {
          for (let i = 0; i < 400; i++) {
            const element = document.querySelector(selector);
            if (element) return element;
            await new Promise(done => setTimeout(done, 75));
          }
          throw new Error('Demo UI timeout: ' + selector);
        };
        (await waitFor('.setup-modal .demo-open:enabled')).click();
        await waitFor('.demo-hint');
        (await waitFor('.template-pill:last-child:enabled')).click();
        await waitFor('.template-pill:last-child.is-active');
        await waitFor('.export-primary:enabled');
        const state = await window.voxweave.resumeLastProject();
        if (state?.plan.template.id !== 'paper-whiteboard' || (await window.voxweave.modelSetupStatus()).state !== 'setup') {
          throw new Error('Demo must allow a template change without a model download');
        }
        waitForPlayer(state);
      })().catch(error => finish(reject, error));
    } else window.voxweave.generateComposition(${request}).catch(error => finish(reject, error));
  })`, true) as Record<string, unknown>;
  const previewFrames = await Promise.all(window.webContents.mainFrame.framesInSubtree
    .filter(frame => frame !== window.webContents.mainFrame)
    .map(async frame => ({
      url: frame.url,
      state: await frame.executeJavaScript(`({
        readyState: document.readyState,
        timelineKeys: Object.keys(window.__timelines || {}),
        timelines: Object.fromEntries(Object.entries(window.__timelines || {}).map(([key, timeline]) => [key, {duration: timeline.duration(), time: timeline.time(), paused: timeline.paused()}])),
        timedElements: [...document.querySelectorAll('[data-animate-start]')].map(element => ({id: element.id, display: getComputedStyle(element).display, visibility: getComputedStyle(element).visibility, opacity: getComputedStyle(element).opacity})),
        compositions: [...document.querySelectorAll('[data-composition-id]')].map(element => ({id: element.id, compositionId: element.dataset.compositionId, visibility: getComputedStyle(element).visibility, opacity: getComputedStyle(element).opacity}))
      })`, true)
    })));
  const screenshotPath = process.env.VOXWEAVE_COMPOSITION_SMOKE_SCREENSHOT ?? `${resultPath}.png`;
  await new Promise(resolve => setTimeout(resolve, 250));
  const playerBounds = result.playerBounds as { x: number; y: number; width: number; height: number };
  const previewScreenshot = await window.webContents.capturePage({
    x: Math.floor(playerBounds.x), y: Math.floor(playerBounds.y),
    width: Math.max(1, Math.floor(playerBounds.width)), height: Math.max(1, Math.floor(playerBounds.height * 0.85))
  });
  const previewBitmap = previewScreenshot.toBitmap();
  const previewPixels = previewBitmap.length / 4;
  let nonDarkPixels = 0;
  for (let index = 0; index < previewBitmap.length; index += 4) {
    if (previewBitmap[index] > 110 || previewBitmap[index + 1] > 110 || previewBitmap[index + 2] > 110) nonDarkPixels += 1;
  }
  const previewNonDarkPixelRatio = previewPixels ? nonDarkPixels / previewPixels : 0;
  const screenshot = await window.webContents.capturePage();
  await mkdir(path.dirname(screenshotPath), { recursive: true });
  await writeFile(screenshotPath, screenshot.toPNG());
  const libraryManagerVerified = await window.webContents.executeJavaScript(`new Promise((resolve, reject) => {
    document.querySelector('.library-button[aria-label="素材库"]')?.click();
    const start = Date.now();
    const poll = () => {
      const panel = document.querySelector('.library-panel');
      if (panel && panel.textContent.includes('批量导入') && panel.textContent.includes('在线素材')) {
        document.querySelector('[role="dialog"] button[aria-label="关闭"]')?.click(); resolve(true); return;
      }
      if (Date.now() - start > 5000) { reject(new Error('Library manager was not opened')); return; }
      setTimeout(poll, 50);
    }; poll();
  })`, true);
  let artifactResults: unknown;
  if (process.env.VOXWEAVE_ARTIFACT_SMOKE_DIR) {
    artifactResults = await window.webContents.executeJavaScript(`(async () => {
      const outputs = [];
      for (const kind of ['narration-mp3', 'mixed-mp3', 'srt', 'ass']) outputs.push({ kind, ...await window.voxweave.exportArtifact(${JSON.stringify(result.projectId)}, kind) });
      return outputs;
    })()`, true);
  }
  let exportResult: unknown;
  if (process.env.VOXWEAVE_EXPORT_SMOKE_OUTPUT) {
    exportResult = await window.webContents.executeJavaScript(`new Promise((resolve, reject) => {
      const timer = setTimeout(() => { unsubscribe(); reject(new Error('MP4 export smoke timed out')); }, 180000);
      const unsubscribe = window.voxweave.onExportProgress(event => {
        if (event.phase === 'complete' || event.phase === 'error' || event.phase === 'cancelled') {
          clearTimeout(timer); unsubscribe();
          if (event.phase === 'complete') resolve(event); else reject(new Error(event.message));
        }
      });
      window.voxweave.exportVideo(${JSON.stringify(result.projectId)}).catch(error => { clearTimeout(timer); unsubscribe(); reject(error); });
    })`, true);
  }
  await mkdir(path.dirname(resultPath), { recursive: true });
  await writeFile(resultPath, `${JSON.stringify({
    ok: true, platform: process.platform, arch: process.arch,
    electron: process.versions.electron, chrome: process.versions.chrome,
    screenshotPath, previewFrames, previewNonDarkPixelRatio, libraryManagerVerified, exportResult, artifactResults, clonedVoice, ...result
  }, null, 2)}\n`, 'utf8');
}

function createWindow(): void {
  if (process.platform === 'win32') app.setAppUserModelId('studio.voxweave.app');
  const icon = nativeImage.createFromPath(path.join(app.getAppPath(), 'build', 'icon.png'));
  const splash = new BrowserWindow({
    width: 430, height: 270, frame: false, resizable: false, show: false,
    alwaysOnTop: true, center: true, skipTaskbar: true, backgroundColor: '#0c0d10',
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true }
  });
  const splashHtml = `<!doctype html><html><head><meta charset="utf-8"><style>
    *{box-sizing:border-box}html,body{margin:0;width:100%;height:100%;overflow:hidden}
    body{font-family:"Segoe UI","Microsoft YaHei UI",sans-serif;color:#f4f4f2;background:radial-gradient(circle at 50% 25%,#202817 0,#11140f 35%,#0c0d10 72%);display:grid;place-items:center}
    .shell{text-align:center;transform:translateY(-3px)}.logo{display:block;width:74px;height:74px;margin:0 auto 19px}
    h1{font-size:20px;letter-spacing:.04em;margin:0 0 6px}h1 span{color:#b3b9ad;font-size:13px;font-weight:500;margin-left:5px}p{margin:0;color:#858990;font-size:11px}
    .loader{width:178px;height:3px;margin:22px auto 0;background:#24272b;border-radius:5px;overflow:hidden}.loader:after{content:"";display:block;width:45%;height:100%;border-radius:5px;background:#d9ff69;animation:load 1.25s ease-in-out infinite}
    @keyframes load{0%{transform:translateX(-105%)}100%{transform:translateX(325%)}}
  </style></head><body><div class="shell"><img class="logo" src="${icon.toDataURL()}" alt=""><h1>帧舟 <span>FrameSkiff</span></h1><p>正在启动创作工作台…</p><div class="loader"></div></div></body></html>`;
  void splash.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(splashHtml)}`);
  splash.once('ready-to-show', () => splash.show());
  const splashStarted = Date.now();
  const window = new BrowserWindow({
    width: 1480, height: 920, minWidth: 960, minHeight: 680,
    backgroundColor: '#0c0d10', titleBarStyle: 'hidden', icon,
    titleBarOverlay: { color: '#101115', symbolColor: '#92959d', height: 41 }, show: false,
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true }
  });
  window.once('ready-to-show', () => {
    setTimeout(() => {
      if (!splash.isDestroyed()) splash.close();
      window.show(); window.focus();
    }, Math.max(0, 650 - (Date.now() - splashStarted)));
    const compositionSmokeResult = process.env.VOXWEAVE_COMPOSITION_SMOKE_RESULT;
    const smokeResult = process.env.VOXWEAVE_SMOKE_RESULT;
    if (compositionSmokeResult) {
      void runCompositionSmoke(window, compositionSmokeResult).then(() => {
        setTimeout(() => app.quit(), 350);
      }).catch(async error => {
        await mkdir(path.dirname(compositionSmokeResult), { recursive: true });
        await writeFile(compositionSmokeResult, `${JSON.stringify({
          ok: false, message: error instanceof Error ? error.message : String(error)
        }, null, 2)}\n`, 'utf8');
        console.error('Windows composition smoke failed', error);
        app.exit(1);
      });
    } else if (process.env.VOXWEAVE_SMOKE_TEST === '1' && smokeResult) {
      void (async () => {
        await mkdir(path.dirname(smokeResult), { recursive: true });
        await writeFile(smokeResult, `${JSON.stringify({
          ok: true,
          platform: process.platform,
          arch: process.arch,
          electron: process.versions.electron,
          chrome: process.versions.chrome,
          loadedUrl: window.webContents.getURL()
        }, null, 2)}\n`, 'utf8');
        setTimeout(() => app.quit(), 350);
      })().catch(error => {
        console.error('Windows smoke marker failed', error);
        app.exit(1);
      });
    }
  });
  window.on('closed', () => { if (!splash.isDestroyed()) splash.close(); });
  if (devServerUrl) void window.loadURL(devServerUrl);
  else void window.loadFile(path.join(__dirname, '..', '..', 'dist', 'index.html'));
}

const cliMode = process.argv.includes('--cli');
if (cliMode) {
  process.argv.splice(process.argv.indexOf('--cli'), 1);
  void app.whenReady().then(async () => {
    initializeModelDownloader();
    const cliArgs = process.argv.slice(process.defaultApp ? 2 : 1);
    const subcommand = cliArgs[0]?.startsWith('-') ? undefined : cliArgs[0];
    const helpOnly = cliArgs.some(value => ['--help', '-h', '--version', '-V'].includes(value));
    const skipsLocalTts = cliArgs.includes('--audio') || cliArgs.includes('--external-tts-url') || cliArgs.includes('--system-tts')
      || cliArgs.some(arg => arg.startsWith('--audio=') || arg.startsWith('--external-tts-url='));
    const needsLocalModels = !helpOnly && !skipsLocalTts
      && (!subcommand || subcommand === 'tts' || subcommand === 'narrate' || subcommand === 'batch');
    if (modelDownloader && needsLocalModels) {
      await modelDownloader.start();
      requireModelsReady();
      if (cliArgs.some(value => value === '--ref-audio' || value.startsWith('--ref-audio='))) await prepareOptionalModel('clone');
    }
    process.env.VOXWEAVE_RESOURCE_ROOT ??= resourceRoot();
    process.env.VOXWEAVE_MODEL_ROOT ??= modelRoot();
    process.env.VOXWEAVE_USER_DATA ??= app.getPath('userData');
    process.env.VOXWEAVE_ENGINE ??= path.join(resourceRoot(), 'engine', 'qwen_tts.exe');
    process.env.VOXWEAVE_MODEL ??= path.join(modelRoot(), 'models', DEFAULT_TTS_MODEL);
    process.env.VOXWEAVE_FFMPEG ??= path.join(resourceRoot(), 'ffmpeg', 'ffmpeg.exe');
    process.env.VOXWEAVE_FFPROBE ??= path.join(resourceRoot(), 'ffmpeg', 'ffprobe.exe');
    process.env.VOXWEAVE_CHROME ??= path.join(resourceRoot(), 'browser', 'chrome-headless-shell-win64', 'chrome-headless-shell.exe');
    process.env.VOXWEAVE_SENSEVOICE ??= path.join(modelRoot(), 'models', 'sensevoice-small');
    await import('../cli/voxweave.js');
  }).catch(error => { console.error(error); app.exit(1); });
} else app.whenReady().then(async () => {
  initializeModelDownloader();
  if (await resetTtsDevelopmentData(app.getPath('userData'), settings.get('ttsSetupVersion'))) {
    settings.set('voiceProfiles', []);
    settings.delete('modelDir');
    settings.delete('lastProjectId');
    settings.set('ttsSetupVersion', TTS_SETUP_VERSION);
  }
  const projectsRoot = path.join(app.getPath('userData'), 'projects');
  const editPlans = new EditPlanStore(projectsRoot);
  const library = new LibraryDatabase(path.join(app.getPath('userData'), 'library', 'assets.sqlite'));
  const semanticEmbedder = new LocalLlamaEmbedder(semanticPaths);
  const semanticReranker = new SemanticReranker(semanticEmbedder);
  const visionQueue = new VisionTaggingQueue({
    database: library,
    ffmpegPath: () => configuredPaths().ffmpegPath,
    createModel: createVisionModelHandle,
    onProgress: progress => broadcast('library:vision-progress', progress)
  });
  app.on('before-quit', () => {
    visionQueue.dispose();
    semanticEmbedder.dispose();
    for (const job of compositionJobs.values()) {
      job.controller.abort();
      job.engine.cancel();
      job.planner.dispose();
      job.visionModel?.dispose();
    }
  });
  const deferOnlineTagRefresh = () => {
    setTimeout(() => {
      try {
        for (const asset of library.list(10000)) {
          if (!isOnlineSource(asset.license.source) && asset.license.source !== 'openverse') continue;
          const autoTags = refreshedAutomaticTags(asset);
          if (JSON.stringify(autoTags) !== JSON.stringify(asset.autoTags)) {
            library.upsert({ ...asset, autoTags, tags: [...new Set([...autoTags, ...asset.manualTags])] });
          }
        }
      } catch { /* Non-fatal background tag refresh. */ }
    }, 1500);
  };
  const probePath = configuredPaths().ffprobePath;
  const mediaProbe = new FallbackMediaProbe(probePath ? new FfprobeMediaProbe(probePath) : undefined);
  const projectIdSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/u);
  const idsSchema = z.array(z.string().min(1)).min(1).max(500);
  const makeImporter = () => new AssetImporter(library, mediaProbe, path.join(app.getPath('userData'), 'library', 'derived'),
    configuredPaths().ffmpegPath ? new FfmpegThumbnailer(configuredPaths().ffmpegPath!) : undefined);
  const onlineKeyFields = { pexels: 'pexelsKeyEncrypted', pixabay: 'pixabayKeyEncrypted', coverr: 'coverrKeyEncrypted' } as const;
  const online = new OnlineMediaService({
    credentials(source) {
      if (source === 'wikimedia') return { key: '', automatic: settings.get('wikimediaAutomatic') === true };
      const encrypted = settings.get(onlineKeyFields[source]);
      const tier = source === 'coverr' ? settings.get('coverrTier') : undefined;
      if (source === 'pexels' && process.env.PEXELS_API_KEY?.trim()) {
        return { key: process.env.PEXELS_API_KEY.trim(), storedKey: Boolean(encrypted) };
      }
      if (!encrypted) return { key: '', tier };
      try {
        if (safeStorage.isEncryptionAvailable()) {
          const key = safeStorage.decryptString(Buffer.from(encrypted, 'base64'));
          return { key, tier, storedKey: true };
        }
      } catch { /* Unreadable credentials are reported without details. */ }
      return { key: '', tier, storedKey: true, unavailable: true };
    },
    persistence: new OnlineMediaCache(library.sqlite),
    directory: path.join(app.getPath('userData'), 'library', 'downloads'),
    fetch: (input, init) => net.fetch(input instanceof URL ? input.href : input, init),
    importMedia(item, filePath, minDurationMs, signal) {
      return makeImporter().import({ filePath, tags: item.tags, license: item.license },
        { name: item.name, type: item.type, minDurationMs, signal });
    }
  });
  registerOnlineMedia(online, ({ source, key, tier, automatic }) => {
    if (source === 'wikimedia') {
      if (automatic !== undefined) settings.set('wikimediaAutomatic', automatic);
      return;
    }
    const field = onlineKeyFields[source];
    if (key !== undefined) {
      try {
        if (!key) settings.delete(field);
        else {
          if (!safeStorage.isEncryptionAvailable() || (process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text'))
            throw new Error();
          settings.set(field, safeStorage.encryptString(key).toString('base64'));
        }
      } catch { throw new Error('无法更新本机加密存储'); }
    }
    if (source === 'coverr' && tier) settings.set('coverrTier', tier);
  });
  const fonts = new VideoFontStore(path.join(app.getPath('userData'), 'fonts'));
  void fonts.ensureLoaded();
  const resolveFont = (fontId?: string) => fonts.resolveSync(fontId);
  const music = new OpenverseClient((input, init) => net.fetch(input instanceof Request ? input : String(input), init));
  const makeRenderer = (plan: EditPlan) => new HyperframesPreviewRenderer(assetId => {
    if (assetId === 'source-video' && plan.input.sourceVideoPath) return plan.input.sourceVideoPath;
    const asset = library.byId(assetId);
    if (!asset) throw new Error(`素材 ${assetId} 不存在`);
    return asset.filePath;
  }, rendererTools(), resolveFont);
  const pruneCompositionPreviews = async (projectId: string, keepFolder: string) => {
    const previous = lastCompositionPreview.get(projectId);
    lastCompositionPreview.set(projectId, keepFolder);
    const previewRoot = path.join(projectsRoot, projectId, 'preview');
    const entries = await readdir(previewRoot, { withFileTypes: true }).catch(() => []);
    await Promise.allSettled(
      entries
        .filter(entry => entry.isDirectory() && /^r\d+$/u.test(entry.name) && entry.name !== keepFolder && entry.name !== previous)
        .map(entry => {
          previews.unregister(`${projectId}-${entry.name.slice(1)}`);
          return rm(path.join(previewRoot, entry.name), { recursive: true, force: true });
        })
    );
  };
  const preparePreview = async (plan: EditPlan, options: { reuseExisting?: boolean } = {}) => {
    const folder = `r${plan.revision}`;
    const workspace = path.join(projectsRoot, plan.id, 'preview', folder);
    const rate = plan.output.playbackRate ?? 1;
    let durationMs = Math.round((plan.narration.durationMs ?? 0) / rate);
    const existingIndex = options.reuseExisting ? await stat(path.join(workspace, 'index.html')).catch(() => undefined) : undefined;
    if (!existingIndex?.isFile()) {
      const prepared = await makeRenderer(plan).prepare(plan, workspace);
      durationMs = prepared.durationMs;
    }
    const entryUrl = previews.register(`${plan.id}-${plan.revision}`, workspace);
    void pruneCompositionPreviews(plan.id, folder);
    return { plan, preview: { entryUrl, durationMs, width: plan.canvas.width, height: plan.canvas.height } };
  };

  protocol.handle('voxweave-library', async request => {
    const url = new URL(request.url);
    const asset = library.byId(url.hostname);
    const file = url.pathname === '/thumbnail' ? asset?.thumbnailPath : url.pathname === '/media' ? asset?.filePath : undefined;
    if (!file) return new Response('素材不存在', { status: 404 });
    if (url.pathname === '/media' && isStreamableMedia(file)) {
      try { return await streamMediaFile(file, request); }
      catch { return new Response('素材不存在', { status: 404 }); }
    }
    return net.fetch(pathToFileURL(file).href, { headers: request.headers });
  });

  protocol.handle('voxweave-preview', async request => {
    try {
      const file = previews.resolve(request.url);
      // Serve all preview video/audio assets with HTTP 206 byte ranges so Chromium can seek and replay reliably.
      if (isStreamableMedia(file)) return await streamMediaFile(file, request);
      return net.fetch(file.href);
    }
    catch (error) { return new Response(error instanceof Error ? error.message : String(error), { status: 404 }); }
  });

  const talkingHead = registerTalkingHead({
    userData: app.getPath('userData'), previews, library,
    mediaTools: () => {
      const paths = configuredPaths();
      return paths.ffmpegPath && paths.ffprobePath ? { ffmpegPath: paths.ffmpegPath, ffprobePath: paths.ffprobePath,
        senseVoiceRoot: path.join(modelRoot(), 'models', 'sensevoice-small') } : undefined;
    },
    rendererTools, sceneModelPaths,
    createContentModel: () => createTextContentModel()?.model,
    resolveFont,
    allowOutput: file => allowedShellPaths.add(path.resolve(file))
  });

  ipcMain.handle('fonts:list', () => fonts.list());
  ipcMain.handle('fonts:download', (_event, fontIdValue: unknown) => {
    const fontId = VideoFontIdSchema.parse(fontIdValue);
    return fonts.downloadOfl(fontId, (input, init) => net.fetch(input instanceof Request ? input : String(input), init));
  });
  ipcMain.handle('fonts:import', async () => {
    const picked = await dialog.showOpenDialog({
      title: '选择本地字体文件（TTF / OTF / WOFF2）',
      properties: ['openFile'],
      filters: [{ name: '字体文件', extensions: ['ttf', 'otf', 'woff2'] }]
    });
    if (picked.canceled || !picked.filePaths[0]) return null;
    return fonts.importLocal(picked.filePaths[0]);
  });
  ipcMain.handle('fonts:remove', (_event, fontIdValue: unknown) => fonts.remove(VideoFontIdSchema.parse(fontIdValue)));

  ipcMain.handle('publishing:suggest-copy', async (_event, value: unknown) => {
    const request = PublishCopyRequestSchema.parse(value);
    if (publishDraftJob) throw new Error('发布文案正在起草，请稍候');
    const created = createTextContentModel();
    if (!created) throw new Error('请在创作设置中启用外部 LLM API 或本地分镜模型，或手动填写文案');
    const controller = new AbortController();
    const model = created.model;
    publishDraftJob = controller;
    try { return await suggestPublishCopy(request, (prompt, data) => model.json(prompt, data, controller.signal, undefined, 900)); }
    finally { model.dispose(); publishDraftJob = undefined; }
  });

  ipcMain.handle('models:status', () => modelDownloader?.status ?? bundledModelStatus);
  ipcMain.handle('models:start', () => {
    settings.set('modelSetupConfirmed', true);
    if (modelDownloader) void modelDownloader.start();
  });
  ipcMain.handle('models:retry', () => {
    settings.set('modelSetupConfirmed', true);
    if (modelDownloader) void modelDownloader.start();
  });
  ipcMain.handle('models:storage-info', () => readModelStorageInfo());
  ipcMain.handle('models:set-mirror', async (_event, value: unknown) => {
    const mirror = z.enum(MODEL_DOWNLOAD_MIRRORS).parse(value);
    settings.set('modelDownloadMirror', mirror);
    if (modelDownloader && (modelDownloader.active || modelDownloader.status.state === 'error')) {
      void modelDownloader.restart();
    }
    for (const downloader of optionalDownloads.values()) {
      if (downloader.active) void downloader.restart();
    }
    return readModelStorageInfo();
  });
  ipcMain.handle('models:open-storage', async () => {
    const root = modelRoot();
    await mkdir(root, { recursive: true });
    await shell.openPath(root);
  });
  ipcMain.handle('models:choose-storage', async event => {
    if (!modelDownloader || !modelCatalog) {
      return { changed: false, migratedFiles: 0, migratedBytes: 0, storage: await readModelStorageInfo() };
    }
    if (compositionJobs.size || exportJobs.size || projectLocks.size || talkingHead.hasActiveJobs()) {
      throw new Error('请等待当前生成、口播处理或导出任务完成后再更改模型存储位置。');
    }
    const window = BrowserWindow.fromWebContents(event.sender);
    const options = {
      properties: ['openDirectory' as const, 'createDirectory' as const],
      title: '选择模型保存文件夹（建议选择空间充裕的非系统盘目录）',
      defaultPath: configuredModelStorageDir()
    };
    const result = window ? await dialog.showOpenDialog(window, options) : await dialog.showOpenDialog(options);
    const selected = result.filePaths[0];
    if (result.canceled || !selected) {
      return { changed: false, migratedFiles: 0, migratedBytes: 0, storage: await readModelStorageInfo() };
    }
    const target = path.resolve(selected);
    const oldRoot = modelDownloader.root;
    const sameRoot = process.platform === 'win32'
      ? path.resolve(oldRoot).toLowerCase() === target.toLowerCase()
      : path.resolve(oldRoot) === target;
    if (sameRoot) {
      return { changed: false, migratedFiles: 0, migratedBytes: 0, storage: await readModelStorageInfo() };
    }
    const wasActive = modelDownloader.active;
    await modelDownloader.stop();
    await Promise.all([...optionalDownloads.values()].map(downloader => downloader.stop()));
    semanticEmbedder.dispose();
    semanticReranker.clear();

    let migration: Awaited<ReturnType<typeof migrateModelDirectory>>;
    try {
      migration = await migrateModelDirectory(oldRoot, target);
    } catch (error) {
      if (wasActive) void modelDownloader.start();
      else await modelDownloader.inspect();
      throw error;
    }
    settings.set('modelStorageDir', target);
    optionalDownloads.clear();
    modelDownloader = createBasicModelDownloader(modelCatalog);

    const failedCleanup = await migration.cleanupOld();
    const warning = failedCleanup.length
      ? '模型已迁移到新位置，原目录中个别被系统占用的残留文件可在重启应用后手动删除。'
      : undefined;

    const ready = await modelDownloader.inspect();
    if (!ready && (wasActive || settings.get('modelSetupConfirmed'))) {
      void modelDownloader.start();
    }
    return {
      changed: true,
      migratedFiles: migration.migratedFiles,
      migratedBytes: migration.migratedBytes,
      warning,
      storage: await readModelStorageInfo()
    };
  });
  ipcMain.handle('models:optional-status', () => optionalModelStatus());
  ipcMain.handle('models:prepare-optional', (_event, value: unknown) => prepareOptionalModel(z.enum(OPTIONAL_MODELS).parse(value)));
  ipcMain.handle('models:import', async event => {
    const downloader = modelDownloader;
    if (!downloader) return false;
    const window = BrowserWindow.fromWebContents(event.sender);
    const options = { properties: ['openDirectory' as const], title: '选择包含模型的 resources 文件夹',
      defaultPath: settings.get('modelResourcesDir') ?? resourceRoot() };
    const result = window ? await dialog.showOpenDialog(window, options) : await dialog.showOpenDialog(options);
    const selected = result.filePaths[0];
    if (result.canceled || !selected) return false;
    const root = path.basename(selected).toLowerCase() === 'models' ? path.dirname(selected) : selected;
    const candidates = [root, path.join(root, 'resources')];
    const directories = await Promise.all(candidates.map(async candidate => {
      const entries = await Promise.all(['models', 'semantic', 'scene-planner'].map(name => stat(path.join(candidate, name)).catch(() => undefined)));
      return entries.some(entry => entry?.isDirectory());
    }));
    const source = candidates[directories.indexOf(true)];
    if (!source) throw new Error('请选择以前下载模型时使用的 resources 文件夹。');
    settings.set('modelResourcesDir', source);
    settings.set('modelSetupConfirmed', true);
    if (downloader.status.state !== 'ready') void downloader.restart();
    return true;
  });
  const ExternalTtsSchema = z.object({
    enabled: z.boolean(),
    baseUrl: z.string().max(500),
    model: z.string().trim().max(200),
    voice: z.string().trim().max(200),
    apiKey: z.string().max(500).optional(),
    clearApiKey: z.boolean().optional(),
    speed: z.number().min(0.5).max(2).optional()
  }).strict();
  ipcMain.handle('tts:external-status', () => configuredExternalTts());
  ipcMain.handle('tts:external-configure', (_event, value: unknown) => {
    const input = ExternalTtsSchema.parse(value);
    const normalizedUrl = input.enabled || input.baseUrl.trim() ? normalizeExternalTtsBaseUrl(input.baseUrl) : '';
    settings.set('externalTts', {
      enabled: input.enabled,
      baseUrl: normalizedUrl || 'http://127.0.0.1:8080/v1',
      model: input.model || 'qwen3-tts',
      voice: input.voice || 'default',
      speed: input.speed
    });
    if (input.clearApiKey) {
      settings.delete('externalTtsKeyEncrypted');
    } else if (input.apiKey !== undefined && input.apiKey.trim()) {
      if (!safeStorage.isEncryptionAvailable() || (process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text')) {
        throw new Error('无法更新本机加密存储');
      }
      settings.set('externalTtsKeyEncrypted', safeStorage.encryptString(input.apiKey.trim()).toString('base64'));
    }
    return configuredExternalTts();
  });
  ipcMain.handle('tts:external-test', async (_event, value: unknown) => {
    const input = ExternalTtsSchema.parse(value);
    const apiKey = input.clearApiKey ? undefined : (input.apiKey?.trim() || externalTtsApiKey());
    return testExternalTtsConnection({
      baseUrl: input.baseUrl,
      apiKey,
      model: input.model || 'qwen3-tts',
      voice: input.voice || 'default',
      speed: input.speed,
      request: modelRequest
    });
  });
  const ExternalLlmSchema = z.object({
    enabled: z.boolean(),
    baseUrl: z.string().max(500),
    model: z.string().trim().max(200),
    visionModel: z.string().trim().max(200).optional(),
    visionEnabled: z.boolean(),
    autoTagOnFolderImport: z.boolean().optional(),
    apiKey: z.string().max(500).optional(),
    clearApiKey: z.boolean().optional()
  }).strict();
  ipcMain.handle('llm:external-status', () => configuredExternalLlm());
  ipcMain.handle('llm:external-configure', (_event, value: unknown) => {
    const input = ExternalLlmSchema.parse(value);
    const normalizedUrl = input.enabled || input.baseUrl.trim() ? normalizeExternalLlmBaseUrl(input.baseUrl) : '';
    settings.set('externalLlm', {
      enabled: input.enabled,
      baseUrl: normalizedUrl || 'http://127.0.0.1:11434/v1',
      model: input.model || 'qwen2.5vl:7b',
      visionModel: input.visionModel || '',
      visionEnabled: input.visionEnabled,
      autoTagOnFolderImport: input.autoTagOnFolderImport ?? Boolean(settings.get('externalLlm')?.autoTagOnFolderImport)
    });
    if (input.clearApiKey) {
      settings.delete('externalLlmKeyEncrypted');
    } else if (input.apiKey !== undefined && input.apiKey.trim()) {
      if (!safeStorage.isEncryptionAvailable() || (process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text')) {
        throw new Error('无法更新本机加密存储');
      }
      settings.set('externalLlmKeyEncrypted', safeStorage.encryptString(input.apiKey.trim()).toString('base64'));
    }
    return configuredExternalLlm();
  });
  ipcMain.handle('llm:external-test', async (_event, value: unknown) => {
    const input = ExternalLlmSchema.parse(value);
    const apiKey = input.clearApiKey ? undefined : (input.apiKey?.trim() || externalLlmApiKey());
    return testExternalLlmConnection({
      baseUrl: input.baseUrl,
      apiKey,
      model: input.model,
      visionModel: input.visionModel,
      visionEnabled: input.visionEnabled,
      request: modelRequest
    });
  });
  ipcMain.handle('engine:status', () => {
    const external = configuredExternalTts();
    if (external.enabled) {
      return {
        state: 'idle' as const,
        backend: 'external' as const,
        message: `外部 TTS API 已启用（${external.model} · ${external.voice}）`
      };
    }
    return modelDownloader && modelDownloader.status.state !== 'ready'
      ? { state: 'missing', backend: 'native', message: modelDownloader.status.message }
      : configuredEngine().status();
  });
  ipcMain.handle('voice:list', () => settings.get('voiceProfiles') ?? []);
  ipcMain.handle('voice:clone', async (_event, value: unknown) => {
    requireModelsReady();
    const input = z.object({ name: z.string().trim().min(1).max(60), referenceAudioPath: z.string().min(1) }).strict().parse(value);
    if (modelDownloader && !cloneModelReady()) await prepareOptionalModel('clone');
    const id = randomUUID();
    const profile: VoiceProfile = { id, name: input.name, kind: 'clone',
      path: path.join(app.getPath('userData'), 'voices', `${id}.qvoice`), createdAt: new Date().toISOString() };
    await configuredEngine().createVoiceProfile(input.referenceAudioPath,
      path.join(modelRoot(), 'models', CLONE_TTS_MODEL), profile.path!);
    settings.set('voiceProfiles', [...(settings.get('voiceProfiles') ?? []), profile]);
    return profile;
  });
  ipcMain.handle('engine:configure', async (_event, value: unknown) => {
    const config = z.object({ enginePath: z.string().optional(), modelDir: z.string().optional() }).strict().parse(value);
    const modelDirChanged = config.modelDir !== undefined && config.modelDir !== settings.get('modelDir');
    if (config.enginePath !== undefined) settings.set('enginePath', config.enginePath);
    if (config.modelDir !== undefined) settings.set('modelDir', config.modelDir);
    if (config.modelDir && modelDownloader && modelDownloader.status.state !== 'ready' &&
      (modelDirChanged || modelDownloader.status.state === 'error')) void modelDownloader.restart();
    return configuredEngine().status();
  });
  ipcMain.handle('semantic:status', () => ({
    enginePath: semanticPaths().enginePath ?? settings.get('semanticEnginePath') ?? '',
    modelPath: semanticPaths().modelPath ?? settings.get('semanticModelPath') ?? '',
    configured: Boolean(semanticPaths().enginePath && semanticPaths().modelPath)
  }));
  ipcMain.handle('semantic:configure', (_event, value: unknown) => {
    const config = z.object({ enginePath: z.string().trim().max(1000), modelPath: z.string().trim().max(1000) }).strict().parse(value);
    if ((config.enginePath || config.modelPath) && (!existsSync(config.enginePath) || !existsSync(config.modelPath))) {
      throw new Error('找不到 llama-server 或 embedding 模型文件');
    }
    semanticEmbedder.dispose();
    semanticReranker.clear();
    settings.set('semanticEnginePath', config.enginePath);
    settings.set('semanticModelPath', config.modelPath);
    settings.set('semanticEnabled', Boolean(config.enginePath && config.modelPath));
    return { ...config, configured: Boolean(config.enginePath && config.modelPath) };
  });
  ipcMain.handle('scene-model:status', () => {
    const { modelPath, projectorPath } = sceneModelPaths();
    const external = configuredExternalLlm();
    return {
      modelPath: modelPath ?? '',
      configured: Boolean(external.enabled || modelPath),
      canAnalyzeSource: Boolean((external.enabled && (external.visionEnabled || external.visionModel)) || projectorPath)
    };
  });
  ipcMain.handle('scene-model:configure', (_event, value: unknown) => {
    if (compositionJobs.size) throw new Error('请等待当前生成完成后再更改内容模型');
    const modelPath = z.string().trim().max(1000).parse(value);
    if (modelPath && (!existsSync(modelPath) || path.extname(modelPath).toLowerCase() !== '.gguf')) throw new Error('请选择有效的 GGUF 文本模型文件');
    if (modelPath) settings.set('sceneModelPath', modelPath); else settings.delete('sceneModelPath');
    settings.set('sceneModelEnabled', Boolean(modelPath));
    const paths = sceneModelPaths();
    const external = configuredExternalLlm();
    return {
      modelPath: paths.modelPath ?? '',
      configured: Boolean(external.enabled || paths.modelPath),
      canAnalyzeSource: Boolean((external.enabled && (external.visionEnabled || external.visionModel)) || paths.projectorPath)
    };
  });
  ipcMain.handle('dialog:choose-file', async (_event, value: unknown) => {
    const kind = z.enum(['audio', 'video', 'engine', 'model', 'semantic-engine', 'semantic-model', 'scene-model']).parse(value);
    if (kind === 'model') {
      const result = await dialog.showOpenDialog({ properties: ['openDirectory'], title: '选择 Qwen3-TTS 模型目录' });
      return result.canceled ? null : result.filePaths[0];
    }
    const filters = kind === 'audio'
      ? [{ name: '音频', extensions: ['wav', 'flac', 'mp3', 'ogg', 'opus', 'm4a', 'aac'] }]
      : kind === 'video'
        ? [{ name: '视频', extensions: ['mp4', 'mov', 'mkv', 'webm', 'avi', 'm4v'] }]
        : kind === 'semantic-model' || kind === 'scene-model' ? [{ name: 'GGUF 模型', extensions: ['gguf'] }]
        : kind === 'semantic-engine' ? [{ name: 'llama-server', extensions: ['exe', 'bin', '*'] }]
        : [{ name: 'Qwen3-TTS 引擎', extensions: ['exe', 'bin', '*'] }];
    const result = await dialog.showOpenDialog({ properties: ['openFile'], filters, title: kind === 'audio' ? '选择参考音频' : kind === 'video' ? '选择原始视频' : kind === 'scene-model' ? '选择文案分镜 GGUF 模型' : kind === 'semantic-model' ? '选择 embedding GGUF 模型' : kind === 'semantic-engine' ? '选择 llama-server 可执行文件' : '选择 qwen_tts 引擎' });
    return result.canceled ? null : result.filePaths[0];
  });
  ipcMain.handle('dialog:choose-output', async (_event, defaultName: string, format: AudioFormat = 'wav') => {
    const labels: Record<AudioFormat, string> = { wav: 'WAV 无损音频', flac: 'FLAC 无损音频', mp3: 'MP3 音频', opus: 'Ogg Opus 音频', m4a: 'M4A / AAC 音频' };
    const result = await dialog.showSaveDialog({ defaultPath: path.basename(defaultName), filters: [{ name: labels[format], extensions: [format === 'opus' ? 'ogg' : format] }] });
    if (!result.canceled && result.filePath) allowedShellPaths.add(path.resolve(result.filePath));
    return result.canceled ? null : result.filePath;
  });
  ipcMain.handle('composition:create-draft', async (_event, request: unknown) => {
    const plan = planDraft(request); await editPlans.save(plan); settings.set('lastProjectId', plan.id); return plan;
  });
  ipcMain.handle('composition:generate', (event, input: unknown) => {
    const externalTts = configuredExternalTts();
    if (!externalTts.enabled) requireModelsReady();
    const request = GenerateCompositionRequestSchema.parse(input) as GenerateCompositionRequest;
    const voiceProfile = externalTts.enabled ? undefined : (settings.get('voiceProfiles') ?? []).find(profile => profile.id === request.voiceId);
    if (voiceProfile && (!voiceProfile.path || !existsSync(voiceProfile.path))) throw new Error('克隆音色文件不存在，请重新克隆');
    const { language: _language, temperature: _temperature, precision: _precision, bgm, audio, playbackRate, ...draftRequest } = request;
    const draft = planDraft(draftRequest);
    let plan = EditPlanSchema.parse({ ...draft, bgm: bgm ?? draft.bgm,
      audio: audio ?? draft.audio, output: { ...draft.output, playbackRate: playbackRate ?? 1 } });
    if (plan.bgm.enabled) {
      const asset = plan.bgm.assetId && library.byId(plan.bgm.assetId);
      if (!asset || asset.type !== 'audio' || asset.license.status === 'unknown') throw new Error('请选择授权明确的音频素材');
    }
    const jobId = randomUUID();
    const controller = new AbortController();
    const modelDir = configuredPaths().modelDir;
    const engine = configuredEngine(modelDir);
    const sceneModels = sceneModelPaths();
    const externalLlm = createExternalLlmClient();
    const scenePlanner: ContentModel = externalLlm ?? new LocalLlamaScenePlanner(() => sceneModels);
    const hasScenePlanner = Boolean(externalLlm || sceneModels.modelPath);
    const sourceVisionHandle = createVisionModelHandle();
    const sourceVisionModel = sourceVisionHandle?.model;
    if (!externalLlm && visionQueue.status().running) {
      // Free local llama-server memory before running local composition models.
      visionQueue.cancel();
    }
    compositionJobs.set(jobId, { controller, engine, planner: scenePlanner, visionModel: sourceVisionModel });
    const projectDir = path.join(projectsRoot, plan.id);
    let sceneIntents = new Map<string, SceneSearchIntent>();
    const emit = (phase: CompositionProgressEvent['phase'], progress: number, message: string, extra: Partial<CompositionProgressEvent> = {}) =>
      sendComposition(event.sender, { jobId, phase, progress, message, ...extra });
    void (async () => {
      await editPlans.save(plan);
      emit('drafting', 0.04, '工程草稿已保存');
      const sourceMetadata = plan.input.sourceVideoPath ? await mediaProbe.probe(plan.input.sourceVideoPath) : undefined;
      if (plan.input.sourceVideoPath) emit('drafting', .04, '正在检测原片镜头和黑场…');
      const sourceAnalysis = plan.input.sourceVideoPath && sourceMetadata?.durationMs
        ? await analyzeSource(plan.input.sourceVideoPath, sourceMetadata.durationMs, configuredPaths().ffmpegPath, controller.signal) : undefined;
      let sourceContent: SourceContentPlan | undefined;
      if (plan.input.sourceVideoPath) {
        // Missing analysis never silently falls back to a blind temporal montage.
        sourceContent = { index: { version: SOURCE_CONTENT_VERSION, candidates: [], speech: [], speechReliable: false, warnings: [] }, matches: {} };
      }
      const targetTemplate = resolvePackagingTemplate(plan.template.id, plan.template.captionStyle);
      const pureKnowledgeSlides = targetTemplate.prefersKnowledgeSlides && !plan.input.sourceVideoPath && !plan.input.assetGroupId;
      if (pureKnowledgeSlides) {
        if (hasScenePlanner) {
          emit('drafting', 0.045, externalLlm ? '正在通过外部 LLM 提炼知识科普动态图文版式…' : '正在提炼知识科普动态图文版式…');
          try {
            const plannedSlides = await planKnowledgeSlides(plan, scenePlanner, controller.signal);
            plan = applyKnowledgeSlides(plan, plannedSlides);
            plan = EditPlanSchema.parse({ ...plan, revision: plan.revision + 1, updatedAt: new Date().toISOString() });
            await editPlans.save(plan);
            emit('drafting', 0.05, `已为 ${plan.scenes.length} 个分镜编排知识科普图文版式`, { plan });
          } catch (error) {
            if (controller.signal.aborted) throw error;
            const warning = `图文编排模型暂不可用，已使用结构化规则版式：${error instanceof Error ? error.message : String(error)}`.slice(0, 500);
            plan = applyKnowledgeSlides(plan);
            plan = EditPlanSchema.parse({ ...plan, revision: plan.revision + 1, updatedAt: new Date().toISOString(), warnings: [warning] });
            await editPlans.save(plan);
            emit('drafting', 0.05, warning);
          }
        } else {
          plan = applyKnowledgeSlides(plan);
          plan = EditPlanSchema.parse({ ...plan, revision: plan.revision + 1, updatedAt: new Date().toISOString() });
          await editPlans.save(plan);
        }
      } else if (hasScenePlanner) {
        emit('drafting', 0.045, externalLlm ? '正在通过外部 LLM 理解文案并规划分镜…' : '正在理解文案并规划分镜画面…');
        try {
          sceneIntents = await scenePlanner.plan(plan, controller.signal);
          if (sceneIntents.size) {
            const scenes = plan.scenes.map(scene => {
              const intent = sceneIntents.get(scene.id);
              return intent ? { ...scene, visual: { ...scene.visual,
                intent: { ...scene.visual.intent, keywords: intent.keywords.slice(0, 12), searchQuery: intent.pexelsQuery, planningSource: 'llm' } } } : scene;
            });
            plan = EditPlanSchema.parse({ ...plan, revision: plan.revision + 1, updatedAt: new Date().toISOString(), scenes });
            if (sceneIntents.size < plan.scenes.length) plan = EditPlanSchema.parse({ ...plan, warnings: ['部分分镜使用文案关键词规则。'] });
            await editPlans.save(plan);
            emit('drafting', 0.05, `已为 ${sceneIntents.size} 个分镜生成画面意图`, { plan });
          }
        } catch (error) {
          if (controller.signal.aborted) throw error;
          const warning = `分镜模型暂不可用，已使用关键词规则：${error instanceof Error ? error.message : String(error)}`.slice(0, 500);
          plan = EditPlanSchema.parse({ ...plan, revision: plan.revision + 1, warnings: [warning] });
          await editPlans.save(plan);
          emit('drafting', 0.05, warning);
        }
      } else {
        plan = EditPlanSchema.parse({ ...plan, revision: plan.revision + 1, warnings: ['未启用或未找到文案分镜模型，当前按文案关键词匹配画面。'] });
        await editPlans.save(plan);
      }
      try {
        if (plan.input.sourceVideoPath && sourceMetadata?.durationMs && sourceAnalysis) {
          if (sourceAnalysis.warning) plan = EditPlanSchema.parse({ ...plan, warnings: [...(plan.warnings ?? []), sourceAnalysis.warning].slice(0, 30) });
          const ffmpeg = configuredPaths().ffmpegPath;
          if (!ffmpeg || !sourceVisionModel) throw new Error('缺少本地内容模型、外部 VLM 或视频处理工具');
          emit('drafting', .05, '正在分析原视频内容与语句边界…');
          const usingExternalVision = Boolean(externalLlm?.canUseVision);
          let modelIdentity: string;
          if (usingExternalVision) {
            modelIdentity = externalLlm!.modelIdentity;
          } else {
            const manifest = await readFile(path.join(resourceRoot(), 'scene-planner', 'manifest.json'), 'utf8')
              .catch(() => readFile(path.join(modelRoot(), 'scene-planner', 'manifest.json'), 'utf8').catch(() => 'custom'));
            const modelStats = await Promise.all([sceneModels.modelPath, sceneModels.projectorPath].map(async file => {
              const info = file ? await stat(file) : undefined; return [file, info?.size, info?.mtimeMs];
            }));
            modelIdentity = `${JSON.stringify(modelStats)}:${manifest}`;
          }
          scenePlanner.dispose(); // Release local text weights before the isolated ASR worker loads its model.
          const sourceAsrSession = createSenseVoiceSession(path.join(modelRoot(), 'models', 'sensevoice-small'));
          let index;
          try {
            index = await analyzeSourceContent({ file: plan.input.sourceVideoPath!, metadata: sourceMetadata,
              ranges: sourceAnalysis.ranges, ffmpeg, cacheDir: path.join(app.getPath('userData'), 'cache', 'source-content'),
              modelIdentity, model: sourceVisionModel,
              transcribe: (wav, signal) => sourceAsrSession.transcribe(wav, signal, true),
              signal: controller.signal, progress: message => emit('drafting', .05, message) });
          } finally { sourceAsrSession.close(); }
          sourceContent = { index, matches: {} };
          sourceContent = await matchSourceContent(plan, index, sourceVisionModel, controller.signal, message => emit('drafting', .05, message));
          plan = EditPlanSchema.parse({ ...plan, revision: plan.revision + 1, updatedAt: new Date().toISOString(),
            warnings: [...(plan.warnings ?? []), ...sourceContent.index.warnings].slice(0, 30) });
          await mkdir(path.join(projectDir, 'artifacts'), { recursive: true });
          await writeFile(path.join(projectDir, 'artifacts', 'source-content.json'), JSON.stringify(sourceContent, null, 2), 'utf8');
          await editPlans.save(plan);
        }
      } catch (error) {
        controller.signal.throwIfAborted();
        const warning = `原片内容选段未完成，未确认匹配的时长将补充其他素材：${error instanceof Error ? error.message : String(error)}`.slice(0, 500);
        plan = EditPlanSchema.parse({ ...plan, revision: plan.revision + 1, updatedAt: new Date().toISOString(),
          warnings: [...(plan.warnings ?? []), warning].slice(0, 30) });
        await editPlans.save(plan);
      } finally { scenePlanner.dispose(); sourceVisionModel?.dispose(); }
      const narrationAsrSession = createSenseVoiceSession(path.join(modelRoot(), 'models', 'sensevoice-small'));
      const transcripts = new Map<string, SenseVoiceProcessResult>();
      const transcribe = async (file: string, signal?: AbortSignal) => {
        signal?.throwIfAborted();
        const known = transcripts.get(file);
        if (known) return known;
        const result = await narrationAsrSession.transcribe(file, signal, false);
        transcripts.set(file, result);
        return result;
      };
      let narrationSynthesizer: import('./composition/narration.js').NarrationSynthesizer;
      let engineVersion: string;
      let modelVersion: string;
      if (externalTts.enabled) {
        narrationSynthesizer = new ExternalTtsNarrationSynthesizer({
          baseUrl: externalTts.baseUrl,
          apiKey: externalTtsApiKey(),
          model: externalTts.model,
          voice: externalTts.voice,
          speed: externalTts.speed,
          ffmpegPath: configuredPaths().ffmpegPath,
          request: modelRequest
        });
        engineVersion = 'external-openai-tts-v1';
        modelVersion = `${externalTts.baseUrl}:${externalTts.model}:${externalTts.voice}:${externalTts.speed ?? 1}`;
      } else {
        const model = await describeTtsModel(modelDir);
        const voiceFingerprint = voiceProfile?.path ? createHash('sha256').update(await readFile(voiceProfile.path)).digest('hex') : 'preset';
        narrationSynthesizer = new QwenNarrationSynthesizer(engine, voiceProfile?.path ? new Map([[voiceProfile.id, voiceProfile.path]]) : undefined, transcribe);
        engineVersion = 'qwen3-tts-c-v0.2.1';
        modelVersion = `${model.identity}:${voiceFingerprint}`;
      }
      let alignedNarration;
      try {
        const narration = await new NarrationService({
          cacheDir: path.join(app.getPath('userData'), 'cache', 'narration'),
          synthesizer: narrationSynthesizer, probe: mediaProbe,
          voice: {
            language: request.language ?? 'Chinese', temperature: request.temperature ?? 0.5,
            topK: 50, topP: 1, precision: request.precision ?? 'int8',
            engineVersion, modelVersion
          }
        }).generate(plan, path.join(projectDir, 'artifacts'), controller.signal, progress =>
          emit('narrating', 0.05 + progress.progress * 0.55, progress.message));
        emit('aligning', 0.63, '正在按最终旁白对齐字幕和分镜…');
        alignedNarration = await alignNarration(narration, plan.scenes, transcribe, controller.signal,
          message => emit('aligning', 0.69, `该段字幕使用语音区间估时：${message}`), plan.template.captionHighlight);
      } finally { narrationAsrSession.close(); }
      emit('resolving', 0.74, '正在按真实旁白时长解析分镜…');
      let resolved = resolveEditPlan(plan, { narration: alignedNarration, sourceMetadata, sourceRanges: sourceAnalysis?.ranges, sourceContent });
      if (sourceContent) {
        const retainedMs = resolved.scenes.filter(scene => scene.visual.type === 'source').reduce((sum, scene) => sum + scene.endMs - scene.startMs, 0);
        if (retainedMs < alignedNarration.durationMs) resolved = EditPlanSchema.parse({ ...resolved,
          warnings: [...(resolved.warnings ?? []), retainedMs
            ? `原片按内容匹配保留 ${(retainedMs / 1000).toFixed(1)} 秒，其余时长将补充素材。`
            : '未找到能安全匹配旁白的原片段，将使用补充素材。'].slice(0, 30) });
      }
      await editPlans.save(resolved);
      emit('selecting', 0.78, '正在从本地素材库选择画面…');
      const recentVisuals = settings.get('recentVisualAssetIds') ?? [];
      const semantic = semanticPaths().enginePath ? semanticReranker : undefined;
      resolved = await selectCompositionMedia(resolved, { database: library, semantic, online }, {
        avoidAssetIds: recentVisuals,
        mediaSourcePolicy: resolved.input.mediaSourcePolicy,
        assetGroupId: resolved.input.assetGroupId,
        assetGroupMode: resolved.input.assetGroupMode,
        signal: controller.signal,
        progress: (fraction, message) => emit('selecting', fraction, message),
        onUpdate: next => editPlans.save(next)
      });
      controller.signal.throwIfAborted();
      emit('compiling', 0.88, '正在编译固定模板预览…');
      const previewWorkspace = path.join(projectDir, 'preview', `r${resolved.revision}`);
      await mkdir(previewWorkspace, { recursive: true });
      const renderer = makeRenderer(resolved);
      const prepared = await renderer.prepare(resolved, previewWorkspace);
      controller.signal.throwIfAborted();
      const entryUrl = previews.register(`${resolved.id}-${resolved.revision}`, previewWorkspace);
      void pruneCompositionPreviews(resolved.id, `r${resolved.revision}`);
      settings.set('lastProjectId', resolved.id);
      const usedVisualAssets = resolved.scenes.flatMap(scene => scene.visual.assetId ? [scene.visual.assetId] : []);
      settings.set('recentVisualAssetIds', [...new Set([...usedVisualAssets, ...(settings.get('recentVisualAssetIds') ?? [])])].slice(0, 30));
      emit('complete', 1, '自动成片预览已就绪', {
        plan: resolved,
        preview: { entryUrl, durationMs: prepared.durationMs, width: resolved.canvas.width, height: resolved.canvas.height }
      });
    })().catch(async error => {
      const cancelled = controller.signal.aborted || (error instanceof Error && error.name === 'AbortError');
      const message = error instanceof Error ? error.message : String(error);
      let failedPlan: EditPlan | undefined;
      if (!cancelled) {
        try {
          const current = await editPlans.read(plan.id);
          failedPlan = EditPlanSchema.parse({
            ...current, revision: current.revision + 1, updatedAt: new Date().toISOString(), status: 'error',
            error: { code: 'COMPOSITION_FAILED', message }
          });
          await editPlans.save(failedPlan);
        } catch { /* The last valid revision remains recoverable. */ }
      }
      emit(cancelled ? 'cancelled' : 'error', 0, cancelled ? '生成已取消，工程草稿已保留' : message, { recoverable: true, plan: failedPlan });
    }).finally(() => { scenePlanner.dispose(); sourceVisionModel?.dispose(); compositionJobs.delete(jobId); });
    return { jobId, projectId: plan.id };
  });
  ipcMain.handle('composition:cancel', (_event, value: unknown) => {
    const jobId = z.string().uuid().parse(value);
    const job = compositionJobs.get(jobId);
    job?.controller.abort();
    job?.engine.cancel();
    job?.planner.dispose();
    job?.visionModel?.dispose();
  });
  ipcMain.handle('composition:open-demo', async () => {
    if (projectLocks.size || compositionJobs.size || exportJobs.size) throw new Error('请等待当前任务完成后打开示例');
    const id = 'demo-' + randomUUID();
    projectLocks.add(id);
    try {
      const plan = await createDemoPlan(resourceRoot(), path.join(projectsRoot, id));
      const result = await preparePreview(plan);
      await editPlans.save(plan);
      settings.set('lastProjectId', id);
      return result;
    } catch (error) {
      await editPlans.delete(id).catch(() => undefined);
      throw error;
    } finally { projectLocks.delete(id); }
  });
  ipcMain.handle('composition:resume-last', async () => {
    const projectId = settings.get('lastProjectId');
    if (!projectId) return null;
    let plan: EditPlan;
    try { plan = await editPlans.read(projectId); } catch { settings.delete('lastProjectId'); return null; }
    if (projectLocks.has(projectId)) return { plan };
    if (!['resolved', 'complete', 'rendering'].includes(plan.status)) return { plan };
    projectLocks.add(projectId);
    try {
      if (plan.status === 'rendering') {
        const recovered = EditPlanSchema.parse({ ...plan, status: 'resolved', revision: plan.revision + 1, updatedAt: new Date().toISOString() });
        await editPlans.save(recovered);
        return await preparePreview(recovered);
      }
      if (plan.output.outputPath) allowedShellPaths.add(path.resolve(plan.output.outputPath));
      return await preparePreview(plan, { reuseExisting: true });
    } finally { projectLocks.delete(projectId); }
  });
  ipcMain.handle('composition:list-projects', () => editPlans.list());
  ipcMain.handle('composition:open-project', async (_event, idValue: unknown) => {
    const projectId = projectIdSchema.parse(idValue);
    const plan = await editPlans.read(projectId);
    settings.set('lastProjectId', projectId);
    if (projectLocks.has(projectId) || !['resolved', 'complete', 'rendering'].includes(plan.status)) return { plan };
    projectLocks.add(projectId);
    try {
      if (plan.status === 'rendering') {
        const recovered = EditPlanSchema.parse({ ...plan, status: 'resolved', revision: plan.revision + 1, updatedAt: new Date().toISOString() });
        await editPlans.save(recovered);
        return await preparePreview(recovered);
      }
      if (plan.output.outputPath) allowedShellPaths.add(path.resolve(plan.output.outputPath));
      return await preparePreview(plan, { reuseExisting: true });
    } finally { projectLocks.delete(projectId); }
  });
  ipcMain.handle('composition:delete-project', async (_event, idValue: unknown) => {
    const projectId = projectIdSchema.parse(idValue);
    if (projectLocks.has(projectId) || compositionJobs.size || exportJobs.size) throw new Error('请等待当前任务完成后删除工程');
    await editPlans.delete(projectId);
    if (settings.get('lastProjectId') === projectId) settings.delete('lastProjectId');
  });
  ipcMain.handle('composition:new-project', () => {
    settings.delete('lastProjectId');
  });
  ipcMain.handle('composition:update-scene', async (_event, projectIdValue: unknown, sceneIdValue: unknown, patchValue: unknown) => {
    const projectId = projectIdSchema.parse(projectIdValue);
    const sceneId = z.string().min(1).max(160).parse(sceneIdValue);
    const patch = z.object({
      motion: z.enum(['none', 'slow-zoom-in', 'slow-zoom-out', 'pan-left', 'pan-right']).optional(),
      transition: z.enum(['cut', 'crossfade', 'dip-to-black']).optional(),
      slide: KnowledgeSlideSchema.optional()
    }).strict().parse(patchValue);
    if (projectLocks.has(projectId)) throw new Error('工程正在处理，请稍后再试');
    projectLocks.add(projectId);
    try {
      const plan = await editPlans.read(projectId);
      if (!['resolved', 'complete'].includes(plan.status)) throw new Error('请先生成预览');
      if (!plan.scenes.some(scene => scene.id === sceneId)) throw new Error('分镜不存在');
      const scenes = plan.scenes.map(scene => scene.id !== sceneId ? scene : {
        ...scene,
        ...(patch.transition ? { transition: patch.transition } : {}),
        visual: patch.slide
          ? {
              type: 'kinetic-text' as const,
              fit: scene.visual.fit,
              motion: 'none' as const,
              slide: patch.slide,
              intent: scene.visual.intent
            }
          : {
              ...scene.visual,
              ...(patch.motion ? { motion: patch.motion } : {})
            }
      });
      const updated = EditPlanSchema.parse({
        ...plan,
        status: 'resolved',
        revision: plan.revision + 1,
        updatedAt: new Date().toISOString(),
        scenes,
        output: { ...plan.output, outputPath: undefined }
      });
      const result = await preparePreview(updated);
      await editPlans.save(updated);
      return result;
    } finally { projectLocks.delete(projectId); }
  });
  ipcMain.handle('storage:cache-info', async () => {
    const cacheDir = path.join(app.getPath('userData'), 'cache');
    const talkProjectsDir = path.join(app.getPath('userData'), 'talking-head-projects');
    const [projects, cacheBytes, talkProjectsBytes] = await Promise.all([
      editPlans.list(),
      directorySizeBytes(cacheDir),
      directorySizeBytes(talkProjectsDir)
    ]);
    const projectsBytes = projects.reduce((sum, item) => sum + item.sizeBytes, 0);
    return {
      projectCount: projects.length,
      projectsBytes,
      cacheBytes,
      talkProjectsBytes,
      totalBytes: projectsBytes + cacheBytes + talkProjectsBytes
    };
  });
  ipcMain.handle('storage:clear-cache', async (_event, scopeValue: unknown) => {
    const scope = z.enum(['temp', 'history']).parse(scopeValue);
    if (projectLocks.size || compositionJobs.size || exportJobs.size || talkingHead.hasActiveJobs()) {
      throw new Error('请等待当前生成、口播处理或导出任务完成后再清理缓存');
    }
    const cacheDir = path.join(app.getPath('userData'), 'cache');
    if (scope === 'temp') {
      const lastId = settings.get('lastProjectId');
      let activeProject: { id: string; revision: number } | undefined;
      if (lastId) {
        try {
          const current = await editPlans.read(lastId);
          activeProject = { id: current.id, revision: current.revision };
        } catch { /* No active project to keep. */ }
      }
      const [previewRes, talkRes, cacheBytes] = await Promise.all([
        editPlans.clearTempPreviews(activeProject),
        talkingHead.clearTempCache(),
        directorySizeBytes(cacheDir)
      ]);
      await rm(cacheDir, { recursive: true, force: true });
      const freedBytes = previewRes.freedBytes + talkRes.freedBytes + cacheBytes;
      return {
        scope,
        freedBytes,
        removedProjects: 0,
        message: freedBytes > 0 ? '已清理临时预览、口播混音与分析缓存（当前工程与素材库已保留）。' : '当前没有可清理的临时缓存。'
      };
    }
    const [projectsRes, talkRes, cacheBytes] = await Promise.all([
      editPlans.clearAll(),
      talkingHead.clearTempCache(),
      directorySizeBytes(cacheDir)
    ]);
    await rm(cacheDir, { recursive: true, force: true });
    settings.delete('lastProjectId');
    const freedBytes = projectsRes.freedBytes + talkRes.freedBytes + cacheBytes;
    return {
      scope,
      freedBytes,
      removedProjects: projectsRes.removedProjects,
      message: projectsRes.removedProjects > 0 || freedBytes > 0
        ? `已清理 ${projectsRes.removedProjects} 个历史工程与缓存文件，下次启动将进入空白工作台。`
        : '当前没有可清理的历史工程。'
    };
  });
  ipcMain.handle('composition:scene-candidates', async (_event, projectIdValue: unknown, sceneIdValue: unknown, queryValue: unknown, throughSceneIdValue: unknown) => {
    const projectId = projectIdSchema.parse(projectIdValue);
    const sceneId = z.string().min(1).max(160).parse(sceneIdValue);
    const query = z.string().trim().max(150).default('').parse(queryValue);
    const throughSceneId = z.string().min(1).max(160).optional().parse(throughSceneIdValue);
    const plan = await editPlans.read(projectId);
    return listSceneCandidates(plan, sceneId, library, { query, throughSceneId, ffmpegPath: configuredPaths().ffmpegPath,
      semantic: semanticPaths().enginePath ? semanticReranker : undefined });
  });
  ipcMain.handle('composition:replace-scene', async (_event, projectIdValue: unknown, sceneIdValue: unknown, choiceValue: unknown) => {
    const projectId = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/u).parse(projectIdValue);
    const sceneId = z.string().min(1).max(160).parse(sceneIdValue);
    if (projectLocks.has(projectId)) throw new Error('工程正在导出或更新，请稍后再试');
    projectLocks.add(projectId);
    try {
    const plan = await editPlans.read(projectId);
    let updated: EditPlan;
    try {
      const resolved = { ...plan, status: plan.status === 'complete' ? 'resolved' as const : plan.status };
      const choice = choiceValue === undefined ? undefined : z.discriminatedUnion('type', [
        z.object({ type: z.literal('asset'), assetId: z.string().min(1).max(160), sourceInMs: z.number().int().nonnegative().optional(), throughSceneId: z.string().min(1).max(160).optional() }).strict(),
        z.object({ type: z.literal('kinetic-text'), throughSceneId: z.string().min(1).max(160).optional() }).strict()
      ]).parse(choiceValue);
      updated = choice ? applySceneChoice(resolved, sceneId, choice, library) : replaceSceneAsset(resolved, sceneId, library);
    } catch (error) {
      if (error instanceof NoReplacementAssetError) return { status: 'unavailable' as const, message: error.message };
      throw error;
    }
    updated.output.outputPath = undefined;
    const result = await preparePreview(updated); await editPlans.save(updated);
    return { status: 'replaced' as const, ...result };
    } finally { projectLocks.delete(projectId); }
  });
  ipcMain.handle('library:import', async (_event, value: unknown) => {
    const type = AssetTypeSchema.optional().parse(value);
    const mediaFilters = {
      video: { name: '视频', extensions: ['mp4', 'mov', 'mkv', 'webm', 'avi', 'm4v'] },
      image: { name: '图片', extensions: ['jpg', 'jpeg', 'png', 'webp', 'avif', 'gif'] },
      audio: { name: '音频', extensions: ['wav', 'flac', 'mp3', 'm4a', 'ogg', 'opus', 'aac'] }
    };
    const filter = type ? mediaFilters[type] : { name: '媒体素材', extensions: Object.values(mediaFilters).flatMap(item => item.extensions) };
    const result = await dialog.showOpenDialog({ properties: ['openFile', 'multiSelections'], title: type === 'audio' ? '导入本地 BGM / 音频' : '导入本地素材', filters: [filter] });
    const report: ImportReport = { assets: [], errors: [] };
    if (result.canceled) return report;
    const importer = makeImporter();
    for (const filePath of result.filePaths) {
      try { report.assets.push(await importer.import(ImportAssetRequestSchema.parse({ filePath }))); }
      catch (error) { report.errors.push({ name: path.basename(filePath), message: error instanceof Error ? error.message : String(error) }); }
    }
    return report;
  });
  ipcMain.handle('library:import-folder', async (event, value: unknown) => {
    const options = z.object({ groupId: z.string().min(1).optional() }).strict().optional().parse(value);
    const maybeAutoVision = (groupId: string, count: number) => {
      if (count > 0 && configuredExternalLlm().autoTagOnFolderImport && createVisionModelHandle()) {
        try { visionQueue.enqueue({ groupId }); } catch { /* Best-effort background auto-tagging. */ }
      }
    };
    if (options?.groupId) {
      const group = library.groupById(options.groupId);
      if (!group?.sourceDir) throw new Error('该素材组没有关联的本地文件夹');
      const report = await makeImporter().importFolder(group.sourceDir, { groupId: group.id });
      maybeAutoVision(report.group.id, report.assets.length);
      return report;
    }
    const window = BrowserWindow.fromWebContents(event.sender);
    const dialogOptions = { properties: ['openDirectory' as const], title: '选择要导入的素材文件夹（自动按文件夹成组）' };
    const result = window ? await dialog.showOpenDialog(window, dialogOptions) : await dialog.showOpenDialog(dialogOptions);
    const selected = result.filePaths[0];
    if (result.canceled || !selected) return null;
    const report = await makeImporter().importFolder(selected);
    maybeAutoVision(report.group.id, report.assets.length);
    return report;
  });
  ipcMain.handle('library:import-file', (_event, value: unknown) =>
    makeImporter().import(ImportAssetRequestSchema.parse({ filePath: z.string().min(1).parse(value) })));
  ipcMain.handle('library:list', () => library.list(10000));
  ipcMain.handle('library:groups-list', () => library.listGroups());
  ipcMain.handle('library:group-create', (_event, value: unknown) => {
    const request = CreateAssetGroupSchema.parse(value);
    const group = library.createOrGetGroup({ name: request.name });
    return request.assetIds?.length ? library.addAssetsToGroup(group.id, request.assetIds) : group;
  });
  ipcMain.handle('library:group-rename', (_event, value: unknown) => {
    const request = RenameAssetGroupSchema.parse(value);
    return library.renameGroup(request.id, request.name);
  });
  ipcMain.handle('library:group-delete', (_event, value: unknown) => {
    library.deleteGroup(z.string().min(1).parse(value));
  });
  ipcMain.handle('library:group-members', (_event, value: unknown) => {
    const request = UpdateAssetGroupMembersSchema.parse(value);
    return request.mode === 'add'
      ? library.addAssetsToGroup(request.groupId, request.assetIds)
      : library.removeAssetsFromGroup(request.groupId, request.assetIds);
  });
  ipcMain.handle('library:search', (_event, query: unknown, type: unknown, filterValue: unknown) => {
    const filter = AssetSearchFilterSchema.optional().parse(filterValue);
    return searchAssets(library, SearchAssetsRequestSchema.parse({
      query,
      types: type ? [type] : ['video', 'image', 'audio'],
      groupId: filter?.groupId,
      ungrouped: filter?.ungrouped,
      limit: 100
    })).map(result => result.asset);
  });
  ipcMain.handle('library:tags', (_event, value: unknown) => {
    const request = UpdateTagsSchema.parse(value);
    for (const id of request.ids) {
      const asset = library.byId(id); if (!asset) continue;
      const manualTags = [...new Set([...(request.mode === 'append' ? asset.manualTags : []), ...request.tags])];
      library.upsert({ ...asset, manualTags, tags: [...new Set([...asset.autoTags, ...manualTags])] });
    }
  });
  ipcMain.handle('library:auto-tags', (_event, values: unknown) => {
    for (const id of idsSchema.parse(values)) {
      const asset = library.byId(id); if (!asset) continue;
      const autoTags = refreshedAutomaticTags(asset);
      library.upsert({ ...asset, autoTags, tags: [...new Set([...autoTags, ...asset.manualTags])] });
    }
  });
  ipcMain.handle('library:vision-tag', (_event, value: unknown) => {
    const request = VisionTagRequestSchema.parse(value ?? {});
    return visionQueue.enqueue(request);
  });
  ipcMain.handle('library:vision-cancel', () => {
    visionQueue.cancel();
  });
  ipcMain.handle('library:vision-status', () => visionQueue.status());
  ipcMain.handle('library:remove', (_event, values: unknown) => {
    if (projectLocks.size || compositionJobs.size) throw new Error('请等待当前任务完成后移除素材');
    for (const id of idsSchema.parse(values)) library.remove(id);
  });
  ipcMain.handle('music:search', (_event, value) => music.search(value));
  ipcMain.handle('music:download', async (_event, value: unknown) => {
    const { item, filePath } = await music.download(z.string().uuid().parse(value), path.join(app.getPath('userData'), 'library', 'downloads'));
    try {
      if (!(await mediaProbe.probe(filePath)).hasAudio) throw new Error('下载的文件没有可用音频');
      const asset = await makeImporter().import({ filePath, tags: item.tags, license: musicLicense(item) });
      if (asset.filePath !== filePath) { await rm(filePath, { force: true }); return asset; }
      const autoTags = [...new Set([...asset.autoTags, ...item.tags])];
      return library.upsert({ ...asset, name: item.name, autoTags, manualTags: [], tags: autoTags });
    } catch (error) { await rm(filePath, { force: true }); throw error; }
  });
  ipcMain.handle('library:open-source', (_event, value: unknown) => {
    const url = z.string().url().parse(value);
    const onlineHosts = ['pexels.com', 'www.pexels.com', 'pixabay.com', 'www.pixabay.com',
      'coverr.co', 'www.coverr.co', 'commons.wikimedia.org', 'creativecommons.org', 'www.creativecommons.org'];
    if (!httpsUrl(url, onlineHosts)) assertMusicUrl(url, 'page');
    return shell.openExternal(url);
  });
  ipcMain.handle('composition:captions', async (_event, idValue: unknown, value: unknown) => {
    const id = projectIdSchema.parse(idValue);
    if (projectLocks.has(id)) throw new Error('工程正在处理，请稍后再试');
    projectLocks.add(id);
    try {
      const plan = await editPlans.read(id);
      if (!['resolved', 'complete'].includes(plan.status)) throw new Error('请先生成预览');
      const settings = z.object({ mode: CaptionHighlightSchema, edits: z.array(z.object({
        cueId: z.string().min(1).max(160), text: z.string().min(1).max(10000)
      }).strict()).max(8000).optional() }).strict().parse(value);
      const updated = updateCaptionHighlight(plan, settings.mode, settings.edits);
      const result = await preparePreview(updated);
      await editPlans.save(updated);
      return result;
    } finally { projectLocks.delete(id); }
  });
  ipcMain.handle('composition:template', async (_event, idValue: unknown, value: unknown) => {
    const id = projectIdSchema.parse(idValue);
    if (projectLocks.has(id)) throw new Error('工程正在处理，请稍后再试');
    projectLocks.add(id);
    try {
      const plan = await editPlans.read(id);
      if (!['resolved', 'complete'].includes(plan.status)) throw new Error('请先生成预览');
      const input = z.object({
        templateId: PackagingTemplateIdSchema,
        aspectRatio: AspectRatioSchema.optional(),
        captionStyle: CaptionStyleSchema.optional(),
        captionPosition: CaptionPositionSchema.optional(),
        captionSize: CaptionSizeSchema.optional(),
        fontId: VideoFontIdSchema.optional()
      }).strict().parse(value);
      const target = resolvePackagingTemplate(input.templateId);
      const aspect = input.aspectRatio;
      if (aspect && !id.startsWith('demo-')) throw new Error('仅内置示例支持直接更改画幅');
      let candidate = EditPlanSchema.parse({
        ...plan,
        ...(aspect ? {
          canvas: { ...plan.canvas, ...CANVASES[aspect] },
          scenes: plan.scenes.map(scene => ({ ...scene, visual: { ...scene.visual,
            intent: { ...scene.visual.intent, orientation: orientationFor(aspect) }
          } }))
        } : {}),
        status: 'resolved',
        revision: plan.revision + 1,
        updatedAt: new Date().toISOString(),
        template: {
          ...plan.template,
          id: target.id,
          captionStyle: input.captionStyle ?? target.defaultCaptionStyle,
          ...(input.captionPosition ? { captionPosition: input.captionPosition } : {}),
          ...(input.captionSize ? { captionSize: input.captionSize } : {}),
          ...(input.fontId ? { fontId: input.fontId } : {})
        },
        output: { ...plan.output, outputPath: undefined }
      });
      if (target.prefersKnowledgeSlides && candidate.scenes.some(scene => !scene.visual.slide)) {
        candidate = applyKnowledgeSlides(candidate);
      }
      const result = await preparePreview(candidate);
      await editPlans.save(candidate);
      return result;
    } finally { projectLocks.delete(id); }
  });
  ipcMain.handle('presets:list', () => {
    const raw = settings.get('creationPresets') ?? [];
    const valid: CreationPreset[] = [];
    for (const item of raw) {
      const parsed = CreationPresetSchema.safeParse(item);
      if (parsed.success) valid.push(parsed.data);
    }
    return valid.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  });
  ipcMain.handle('presets:save', (_event, value: unknown) => {
    const input = SaveCreationPresetInputSchema.parse(value);
    const existing = (settings.get('creationPresets') ?? [])
      .map(item => CreationPresetSchema.safeParse(item))
      .filter(parsed => parsed.success)
      .map(parsed => parsed.data);
    const now = new Date().toISOString();
    const match = input.id ? existing.find(item => item.id === input.id) : undefined;
    const saved: CreationPreset = CreationPresetSchema.parse({
      ...input,
      id: match?.id ?? input.id ?? randomUUID(),
      createdAt: match?.createdAt ?? now,
      updatedAt: now
    });
    const next = [saved, ...existing.filter(item => item.id !== saved.id)].slice(0, 50);
    settings.set('creationPresets', next);
    return saved;
  });
  ipcMain.handle('presets:delete', (_event, value: unknown) => {
    const id = z.string().min(1).max(80).parse(value);
    const existing = settings.get('creationPresets') ?? [];
    settings.set('creationPresets', existing.filter(item => item.id !== id));
  });
  ipcMain.handle('composition:audio', async (_event, idValue: unknown, value: unknown) => {
    const id = projectIdSchema.parse(idValue);
    if (projectLocks.has(id)) throw new Error('工程正在处理，请稍后再试');
    projectLocks.add(id);
    try {
      const plan = await editPlans.read(id);
      if (!['resolved', 'complete'].includes(plan.status)) throw new Error('请先生成预览');
      const settings = z.object({ bgm: EditPlanSchema.shape.bgm, audio: EditPlanSchema.shape.audio,
        playbackRate: z.number().min(.25).max(4).optional() }).strict().parse(value);
      const candidate = EditPlanSchema.parse({ ...plan, bgm: settings.bgm, audio: { ...settings.audio, originalSegments: plan.audio.originalSegments }, status: 'resolved', revision: plan.revision + 1,
        updatedAt: new Date().toISOString(), output: { ...plan.output, playbackRate: settings.playbackRate ?? plan.output.playbackRate, outputPath: undefined } });
      if (candidate.bgm.enabled) {
        const asset = candidate.bgm.assetId && library.byId(candidate.bgm.assetId);
        if (!asset || asset.type !== 'audio' || asset.license.status === 'unknown') throw new Error('请选择授权明确的音频素材');
      }
      const result = await preparePreview(candidate);
      await editPlans.save(candidate);
      return result;
    } finally { projectLocks.delete(id); }
  });
  ipcMain.handle('composition:export', async (event, idValue: unknown, draftValue: unknown) => {
    const id = projectIdSchema.parse(idValue), draft = PublishDraftSchema.optional().parse(draftValue);
    if (projectLocks.has(id) || exportJobs.size) throw new Error('已有导出或工程更新任务，请稍后再试');
    projectLocks.add(id);
    try {
      const plan = await editPlans.read(id);
      if (!['resolved', 'complete'].includes(plan.status)) throw new Error('请先生成可播放预览');
      let bundleParent: string | undefined;
      if (draft) {
        const choice = await dialog.showOpenDialog({ title: '选择发布包保存位置', properties: ['openDirectory', 'createDirectory'] });
        if (choice.canceled || !choice.filePaths[0]) { projectLocks.delete(id); return null; }
        bundleParent = await publishDestination(choice.filePaths[0], app.getPath('userData'));
      }
      const result = bundleParent ? { canceled: false, filePath: bundleParent }
        : process.env.VOXWEAVE_COMPOSITION_SMOKE_RESULT && process.env.VOXWEAVE_EXPORT_SMOKE_OUTPUT
        ? { canceled: false, filePath: process.env.VOXWEAVE_EXPORT_SMOKE_OUTPUT }
        : await dialog.showSaveDialog({ title: '导出 MP4', defaultPath: '帧舟成片.mp4', filters: [{ name: 'MP4 视频', extensions: ['mp4'] }] });
      if (result.canceled || !result.filePath) { projectLocks.delete(id); return null; }
      const outputPath = result.filePath;
      const sourcePaths = [plan.narration.audioPath, plan.input.sourceVideoPath].filter(Boolean);
      if (sourcePaths.some(file => path.resolve(file!).toLowerCase() === path.resolve(outputPath).toLowerCase()) || library.hasFilePath(outputPath)) {
        throw new Error('导出路径不能覆盖原始素材');
      }
      const jobId = randomUUID(); const renderer = makeRenderer(plan);
      const controller = new AbortController();
      exportJobs.set(jobId, { renderer, controller });
      const emit = (payload: Omit<import('../shared/types.js').ExportProgress, 'jobId'>) => {
        if (!event.sender.isDestroyed()) event.sender.send('composition:export-progress', { ...payload, jobId });
      };
      const workspace = path.join(projectsRoot, id, 'exports', jobId);
      async function render(renderPlan: EditPlan, file: string) {
        const composition = await renderer.prepare(renderPlan, workspace);
        controller.signal.throwIfAborted();
        const cancellation = setInterval(() => { if (controller.signal.aborted) void renderer.cancel(jobId); }, 50);
        try {
          await renderer.render({ jobId, composition, outputPath: file }, progress => { if (progress.phase !== 'complete') emit(progress); });
        } finally { clearInterval(cancellation); }
      }
      void (async () => {
        emit({ phase: 'preparing', progress: 0, message: '正在准备画面、字幕和混音…' });
        if (draft && bundleParent) {
          const tools = rendererTools();
          if (!tools) throw new Error('导出发布包需要离线渲染浏览器及 FFmpeg');
          const video = await cachedPublishVideo(path.join(projectsRoot, id, 'publish-video'), plan.revision, file => render(plan, file));
          emit({ phase: 'encoding', progress: .98, message: '正在制作封面并打包…' });
          const bundle = await writePublishBundle(bundleParent, video, draft, tools, controller.signal);
          allowedShellPaths.add(path.resolve(bundle.outputPath));
          emit({ phase: 'complete', progress: 1, message: `发布包已导出 · ${bundle.summary}`, outputPath: bundle.outputPath });
          return;
        }
        const rendering = EditPlanSchema.parse({ ...plan, revision: plan.revision + 1, status: 'rendering', updatedAt: new Date().toISOString() });
        await editPlans.save(rendering);
        try {
          await render(rendering, outputPath);
          await editPlans.save(EditPlanSchema.parse({ ...rendering, revision: rendering.revision + 1, status: 'complete',
            updatedAt: new Date().toISOString(), output: { ...plan.output, outputPath } }));
          allowedShellPaths.add(path.resolve(outputPath));
          emit({ phase: 'complete', progress: 1, message: 'MP4 已导出', outputPath });
        } catch (error) {
          await editPlans.save(EditPlanSchema.parse({ ...plan, revision: rendering.revision + 1, status: 'resolved', updatedAt: new Date().toISOString() }));
          throw error;
        }
      })().catch(error => emit({ phase: controller.signal.aborted ? 'cancelled' : 'error', progress: 0,
        message: controller.signal.aborted ? '导出已取消' : error instanceof Error ? error.message : String(error) }))
        .finally(async () => {
          await rm(workspace, { recursive: true, force: true }).catch(() => undefined);
          exportJobs.delete(jobId); projectLocks.delete(id);
        });
      return { jobId };
    } catch (error) { projectLocks.delete(id); throw error; }
  });
  ipcMain.handle('composition:export-artifact', async (_event, idValue: unknown, kindValue: unknown) => {
    const id = projectIdSchema.parse(idValue);
    const kind = z.enum(['narration-mp3', 'mixed-mp3', 'srt', 'ass']).parse(kindValue);
    if (projectLocks.has(id)) throw new Error('工程正在处理，请稍后再试');
    projectLocks.add(id);
    let temporary: string | undefined;
    try {
      const plan = await editPlans.read(id);
      if (!['resolved', 'complete'].includes(plan.status)) throw new Error('请先生成旁白和字幕');
      const audio = kind.endsWith('mp3');
      const extension = audio ? 'mp3' : kind;
      const name = kind === 'narration-mp3' ? '旁白' : kind === 'mixed-mp3' ? '混合音轨' : '字幕';
      const smokeDirectory = process.env.VOXWEAVE_COMPOSITION_SMOKE_RESULT && process.env.VOXWEAVE_ARTIFACT_SMOKE_DIR;
      if (smokeDirectory) await mkdir(smokeDirectory, { recursive: true });
      const result = smokeDirectory ? { canceled: false, filePath: path.join(smokeDirectory, `${kind}.${extension}`) }
        : await dialog.showSaveDialog({ title: `导出${name}`, defaultPath: `帧舟${name}.${extension}`,
        filters: [{ name: extension.toUpperCase(), extensions: [extension] }] });
      if (result.canceled || !result.filePath) return null;
      const outputPath = result.filePath;
      const sourcePaths = [plan.narration.audioPath, plan.input.sourceVideoPath].filter(Boolean);
      if (sourcePaths.some(file => path.resolve(file!).toLowerCase() === path.resolve(outputPath).toLowerCase()) || library.hasFilePath(outputPath)) {
        throw new Error('导出路径不能覆盖原始素材');
      }
      temporary = path.join(path.dirname(outputPath), `.voxweave-${randomUUID()}.${extension}`);
      if (audio) {
        const ffmpeg = configuredPaths().ffmpegPath;
        if (!ffmpeg) throw new Error('导出 MP3 需要内置 FFmpeg');
        const workspace = path.join(projectsRoot, id, 'audio-exports', randomUUID());
        try {
          const input = kind === 'mixed-mp3' ? await makeRenderer(plan).prepareAudio(plan, workspace) : plan.narration.audioPath!;
          const rate = plan.output.playbackRate;
          const tempo = rate < .5 ? `atempo=0.5,atempo=${rate / .5}` : rate > 2 ? `atempo=2,atempo=${rate / 2}` : `atempo=${rate}`;
          await promisify(execFile)(ffmpeg, ['-y', '-hide_banner', '-loglevel', 'error', '-i', input, '-vn',
            ...(kind === 'narration-mp3' && rate !== 1 ? ['-af', tempo] : []), '-c:a', 'libmp3lame', '-b:a', '192k', temporary],
            { windowsHide: true, maxBuffer: 4 * 1024 * 1024 });
        } finally { await rm(workspace, { recursive: true, force: true }); }
      } else await writeFile(temporary, kind === 'srt' ? exportSrt(plan) : exportAss(plan, resolveFont(plan.template.fontId).assFontName), 'utf8');
      await rename(temporary, outputPath);
      allowedShellPaths.add(path.resolve(outputPath));
      return { outputPath };
    } finally {
      if (temporary) await rm(temporary, { force: true });
      projectLocks.delete(id);
    }
  });
  ipcMain.handle('composition:cancel-export', async (_event, value: unknown) => {
    const id = z.string().uuid().parse(value); const job = exportJobs.get(id);
    if (job) { job.controller.abort(); await job.renderer.cancel(id); }
  });
  ipcMain.handle('engine:synthesize', async (event, request: SynthesisRequest) => {
    requireModelsReady();
    if (modelDownloader && request.referenceAudio && !request.voicePath) await prepareOptionalModel('clone');
    const jobId = randomUUID(); const engine = configuredEngine(); audioJobs.set(jobId, engine);
    void engine.synthesize(request, progress => { if (!event.sender.isDestroyed()) event.sender.send('engine:progress', { ...progress, jobId }); })
      .catch(error => { if (!event.sender.isDestroyed()) event.sender.send('engine:progress', { jobId, phase: 'error', message: error instanceof Error ? error.message : String(error) }); })
      .finally(() => audioJobs.delete(jobId));
    return { jobId };
  });
  ipcMain.handle('engine:cancel', (_event, jobId: string) => { audioJobs.get(jobId)?.cancel(); audioJobs.delete(jobId); });
  ipcMain.handle('shell:reveal', (_event, target: string) => {
    const resolved = path.resolve(target); if (!allowedShellPaths.has(resolved)) throw new Error('未授权的文件路径'); shell.showItemInFolder(resolved);
  });
  ipcMain.handle('shell:open', async (_event, target: string) => {
    const resolved = path.resolve(target); if (!allowedShellPaths.has(resolved)) throw new Error('未授权的文件路径'); await shell.openPath(resolved);
  });
  createWindow();
  deferOnlineTagRefresh();
  if (modelDownloader) {
    const automated = Boolean(process.env.VOXWEAVE_COMPOSITION_SMOKE_RESULT || process.env.VOXWEAVE_SMOKE_TEST === '1');
    if (automated && process.env.VOXWEAVE_DEMO_SMOKE !== '1') {
      void modelDownloader.start();
    } else {
      void modelDownloader.inspect().then(ready => {
        if (!ready && settings.get('modelSetupConfirmed')) void modelDownloader?.start();
      });
    }
  }
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});

if (!cliMode) app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
