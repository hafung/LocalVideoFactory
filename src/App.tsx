import '@hyperframes/player';
import './library.css';
import { LibraryPanel } from './LibraryPanel';
import { OnlineSourceSettings } from './OnlineMedia';
import { ModelProgress } from './ModelProgress';
import { Modal } from './Modal';
import { ScenePicker } from './ScenePicker';
import { SlideEditorModal } from './SlideEditorModal';
import { SeamlessPreviewPlayer } from './SeamlessPreviewPlayer';
import { PublishPanel } from './PublishPanel';
import type { HyperframesPlayer } from '@hyperframes/player';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity, Bookmark, Check, ChevronDown, Download, Film, Folder, FolderOpen, FolderPlus, Image,
  Pencil, Play, Plus, RefreshCw, Settings2, Sparkles, Square, Trash2, Upload, Video, WandSparkles, X
} from 'lucide-react';
import { estimateDuration } from '../shared/markup';
import type { EditPlan, CaptionCue } from '../shared/edit-plan';
import {
  deriveKnowledgeSlide,
  PACKAGING_TEMPLATES,
  resolvePackagingTemplate,
  type CaptionPosition,
  type CaptionSize,
  type CreationPreset,
  type KnowledgeSlide,
  type KnowledgeSlideLayout,
  type PackagingTemplateId
} from '../shared/templates';
import type { AssetGroup, AssetGroupMode, MediaAsset, MediaSourcePolicy } from '../shared/library';
import type { VideoFontItem } from '../shared/fonts';
import type { SceneChoice } from '../shared/scene-candidates';
import type {
  CompositionProgressEvent, EngineStatus, ExportProgress, ExternalLlmStatus,
  ExternalTtsStatus, GenerateCompositionRequest, ProjectSummary, VoiceProfile, WorkspaceCacheInfo
} from '../shared/types';
import type { ModelDownloadMirror, ModelSetupStatus, ModelStorageInfo, OptionalModel, OptionalModelStatus } from '../shared/model-downloads';
import type { PublishDraft } from '../shared/publishing';

const api = () => window.voxweave;
const starterScript = '产品很好，却一直卖不出去？问题也许不在产品，而在表达。让帧舟把文案、旁白和画面编成一条完整视频。';
function captionAnnotation(cue: CaptionCue): string {
  if (cue.manualGrouping) return cue.manualGrouping;
  const boundaries = new Set(cue.highlightUnits?.slice(1).map(unit => unit.startChar));
  return Array.from(cue.text).map((char, index) => `${boundaries.has(index) ? '|' : ''}${char}`).join('');
}
const voices = [
  { id: 'vivian', name: 'Vivian', note: '中文女声 · 清晰自然' },
  { id: 'serena', name: 'Serena', note: '中文女声 · 沉稳温暖' },
  { id: 'uncle_fu', name: 'Uncle Fu', note: '中文男声 · 沉稳' },
  { id: 'dylan', name: 'Dylan', note: '中文男声 · 活力' },
  { id: 'ryan', name: 'Ryan', note: '英文男声 · 叙事感' },
  { id: 'aiden', name: 'Aiden', note: '英文男声' },
  { id: 'eric', name: 'Eric', note: '英文男声' },
  { id: 'ono_anna', name: 'Ono Anna', note: '日语女声' },
  { id: 'sohee', name: 'Sohee', note: '韩语女声' }
];
const voiceLanguages: Record<string, GenerateCompositionRequest['language']> = {
  ryan: 'English', aiden: 'English', eric: 'English', ono_anna: 'Japanese', sohee: 'Korean'
};
const stages: Array<{ phase: CompositionProgressEvent['phase']; label: string }> = [
  { phase: 'drafting', label: '分镜' }, { phase: 'narrating', label: '旁白' },
  { phase: 'aligning', label: '字幕' }, { phase: 'resolving', label: '时间轴' },
  { phase: 'selecting', label: '素材' }, { phase: 'compiling', label: '预览' }
];

type Preview = NonNullable<CompositionProgressEvent['preview']>;
const modelSizes: Record<OptionalModel, string> = { scene: '3.4 GB', search: '640 MB', clone: '3.9 GB' };
const mirrorOptions: Array<{ value: ModelDownloadMirror; label: string }> = [
  { value: 'official', label: '官方源（HuggingFace / GitHub）' },
  { value: 'hf-mirror', label: 'HF-Mirror 国内镜像（hf-mirror.com）' },
  { value: 'modelscope', label: '魔搭社区 ModelScope（modelscope.cn，国内推荐）' }
];
function formatStorageSize(bytes?: number): string {
  if (bytes === undefined) return '未知';
  if (bytes >= 1_000_000_000) return `${(bytes / 1_000_000_000).toFixed(2)} GB`;
  if (bytes >= 1_000_000) return `${(bytes / 1_000_000).toFixed(0)} MB`;
  if (bytes >= 1_000) return `${(bytes / 1_000).toFixed(0)} KB`;
  return `${bytes} B`;
}

const llmPresets = [
  { label: 'Ollama 本地', baseUrl: 'http://127.0.0.1:11434/v1', model: 'qwen2.5vl:7b', visionModel: '', visionEnabled: true },
  { label: 'LM Studio', baseUrl: 'http://127.0.0.1:1234/v1', model: 'qwen2.5-vl-7b-instruct', visionModel: '', visionEnabled: true },
  { label: '通义千问 VL', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen-vl-plus', visionModel: '', visionEnabled: true },
  { label: 'DeepSeek Flash', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-flash', visionModel: '', visionEnabled: true }
] as const;

const slideLayoutLabels: Record<KnowledgeSlideLayout, string> = {
  'title-card': '主题卡',
  'big-stat': '指标卡',
  'bullet-list': '要点清单',
  comparison: '对比卡',
  'process-steps': '步骤流程',
  'quote-callout': '金句卡'
};

export type WorkspaceDialog = 'settings' | 'library' | 'audio' | 'online' | 'projects';

export function App({ active, dialog, openDialog, assets, assetGroups = [], refreshAssets, fonts = [], refreshFonts }: {
  active: boolean; dialog?: WorkspaceDialog; openDialog: (dialog?: WorkspaceDialog) => void;
  assets: MediaAsset[]; assetGroups?: AssetGroup[]; refreshAssets: () => Promise<void>;
  fonts?: VideoFontItem[]; refreshFonts?: () => Promise<void>;
}) {
  const [script, setScript] = useState(starterScript);
  const [resuming, setResuming] = useState(true);
  const [demoBusy, setDemoBusy] = useState(false);
  const [demoError, setDemoError] = useState('');
  const [voiceId, setVoiceId] = useState('vivian');
  const [clonedVoices, setClonedVoices] = useState<VoiceProfile[]>([]);
  const [cloneOpen, setCloneOpen] = useState(false);
  const [cloneName, setCloneName] = useState('');
  const [cloneReference, setCloneReference] = useState('');
  const [cloneBusy, setCloneBusy] = useState(false);
  const [cloneError, setCloneError] = useState('');
  const [sourceError, setSourceError] = useState('');
  const [aspectRatio, setAspectRatio] = useState<NonNullable<GenerateCompositionRequest['aspectRatio']>>('9:16');
  const [templateId, setTemplateId] = useState<PackagingTemplateId>('editorial-clean');
  const [templateBusy, setTemplateBusy] = useState(false);
  const [templateError, setTemplateError] = useState('');
  const [creationPresets, setCreationPresets] = useState<CreationPreset[]>([]);
  const [activePresetId, setActivePresetId] = useState('');
  const [presetSaveOpen, setPresetSaveOpen] = useState(false);
  const [presetNameDraft, setPresetNameDraft] = useState('');
  const [presetBusy, setPresetBusy] = useState(false);
  const [presetError, setPresetError] = useState('');
  const [captionStyle, setCaptionStyle] = useState<NonNullable<GenerateCompositionRequest['captionStyle']>>('opinion-clean');
  const [captionHighlight, setCaptionHighlight] = useState<NonNullable<GenerateCompositionRequest['captionHighlight']>>('word');
  const [captionPosition, setCaptionPosition] = useState<CaptionPosition>('bottom');
  const [captionSize, setCaptionSize] = useState<CaptionSize>('standard');
  const [fontId, setFontId] = useState('default');
  const [fontBusyId, setFontBusyId] = useState<string>();
  const [fontError, setFontError] = useState('');
  const [fontNotice, setFontNotice] = useState('');
  const [captionBusy, setCaptionBusy] = useState(false);
  const [captionEditor, setCaptionEditor] = useState(false);
  const [captionEdits, setCaptionEdits] = useState<Record<string, string>>({});
  const [captionError, setCaptionError] = useState('');
  const [sourceVideoPath, setSourceVideoPath] = useState<string>();
  const [mediaSourcePolicy, setMediaSourcePolicy] = useState<MediaSourcePolicy>(() => {
    try { return localStorage.getItem('voxweave-media-source-policy') === 'local-only' ? 'local-only' : 'prefer-local'; }
    catch { return 'prefer-local'; }
  });
  const [assetGroupId, setAssetGroupId] = useState('');
  const [assetGroupMode, setAssetGroupMode] = useState<AssetGroupMode>('prefer');
  const [folderImportBusy, setFolderImportBusy] = useState(false);
  const [folderImportError, setFolderImportError] = useState('');
  const [sourceMenuOpen, setSourceMenuOpen] = useState(false);
  const sourcePickerRef = useRef<HTMLDivElement>(null);
  const [moreOpen, setMoreOpen] = useState(false);
  const settingsOpen = dialog === 'settings';
  const projectsOpen = dialog === 'projects';
  const libraryView = settingsOpen || projectsOpen ? undefined : dialog;
  const [projectsList, setProjectsList] = useState<ProjectSummary[]>([]);
  const [projectsBusy, setProjectsBusy] = useState(false);
  const [projectsError, setProjectsError] = useState('');
  const [cacheInfo, setCacheInfo] = useState<WorkspaceCacheInfo>();
  const [cacheBusy, setCacheBusy] = useState(false);
  const [cacheNotice, setCacheNotice] = useState('');
  const [cacheError, setCacheError] = useState('');
  const [confirmClearHistory, setConfirmClearHistory] = useState(false);
  const [exportProgress, setExportProgress] = useState<ExportProgress>();
  const [exportJob, setExportJob] = useState<string>();
  const [exportPending, setExportPending] = useState(false);
  const [bgmAsset, setBgmAsset] = useState('');
  const [bgmVolume, setBgmVolume] = useState(.15);
  const [bgmDucking, setBgmDucking] = useState(true);
  const [bgmBusy, setBgmBusy] = useState(false);
  const [generatePending, setGeneratePending] = useState(false);
  const [playbackRate, setPlaybackRate] = useState(1);
  const [narrationVolume, setNarrationVolume] = useState(1);
  const [originalEnabled, setOriginalEnabled] = useState(false);
  const [originalVolume, setOriginalVolume] = useState(.35);
  const [originalDucking, setOriginalDucking] = useState(true);
  const [status, setStatus] = useState<EngineStatus>({ state: 'missing', backend: 'none', message: '正在检测本地引擎…' });
  const [modelSetup, setModelSetup] = useState<ModelSetupStatus>();
  const [setupDismissed, setSetupDismissed] = useState(false);
  const [setupRequested, setSetupRequested] = useState(false);
  const [optionalModels, setOptionalModels] = useState<OptionalModelStatus>();
  const [optionalRequests, setOptionalRequests] = useState<Partial<Record<OptionalModel, boolean>>>({});
  const [optionalErrors, setOptionalErrors] = useState<Partial<Record<OptionalModel, string>>>({});
  const [modelImportPending, setModelImportPending] = useState(false);
  const [modelImportError, setModelImportError] = useState('');
  const [modelImportNotice, setModelImportNotice] = useState('');
  const [modelStorage, setModelStorage] = useState<ModelStorageInfo>();
  const [storageBusy, setStorageBusy] = useState(false);
  const [storageNotice, setStorageNotice] = useState('');
  const [storageError, setStorageError] = useState('');
  const [externalTts, setExternalTts] = useState<ExternalTtsStatus>();
  const [extEnabled, setExtEnabled] = useState(false);
  const [extBaseUrl, setExtBaseUrl] = useState('http://127.0.0.1:8080/v1');
  const [extModel, setExtModel] = useState('qwen3-tts');
  const [extVoice, setExtVoice] = useState('default');
  const [extApiKey, setExtApiKey] = useState('');
  const [extClearKey, setExtClearKey] = useState(false);
  const [extBusy, setExtBusy] = useState(false);
  const [extNotice, setExtNotice] = useState('');
  const [extError, setExtError] = useState('');
  const [extVoices, setExtVoices] = useState<string[]>([]);
  const [extModels, setExtModels] = useState<string[]>([]);
  const [externalLlm, setExternalLlm] = useState<ExternalLlmStatus>();
  const [llmEnabled, setLlmEnabled] = useState(false);
  const [llmBaseUrl, setLlmBaseUrl] = useState('http://127.0.0.1:11434/v1');
  const [llmModel, setLlmModel] = useState('qwen2.5vl:7b');
  const [llmVisionModel, setLlmVisionModel] = useState('');
  const [llmVisionEnabled, setLlmVisionEnabled] = useState(true);
  const [llmAutoTag, setLlmAutoTag] = useState(false);
  const [llmApiKey, setLlmApiKey] = useState('');
  const [llmClearKey, setLlmClearKey] = useState(false);
  const [llmBusy, setLlmBusy] = useState(false);
  const [llmNotice, setLlmNotice] = useState('');
  const [llmError, setLlmError] = useState('');
  const [llmModels, setLlmModels] = useState<string[]>([]);
  const [enginePath, setEnginePath] = useState('');
  const [modelDir, setModelDir] = useState('');
  const [engineNotice, setEngineNotice] = useState('');
  const [semanticEnginePath, setSemanticEnginePath] = useState('');
  const [semanticModelPath, setSemanticModelPath] = useState('');
  const [semanticConfigured, setSemanticConfigured] = useState(false);
  const [sceneModelPath, setSceneModelPath] = useState('');
  const [sceneConfigured, setSceneConfigured] = useState(false);
  const [sourceAnalysisReady, setSourceAnalysisReady] = useState(false);
  const [sceneModelNotice, setSceneModelNotice] = useState('');
  const [semanticNotice, setSemanticNotice] = useState('');
  const [jobId, setJobId] = useState<string>();
  const jobRef = useRef<string | undefined>(undefined);
  const [projectId, setProjectId] = useState<string>();
  const [progress, setProgress] = useState<CompositionProgressEvent>();
  const [plan, setPlan] = useState<EditPlan>();
  const [preview, setPreview] = useState<Preview>();
  const [previewError, setPreviewError] = useState<string>();
  const [replacingScene, setReplacingScene] = useState<string>();
  const [candidateSceneId, setCandidateSceneId] = useState<string>();
  const [editingSlideSceneId, setEditingSlideSceneId] = useState<string>();
  const playerRef = useRef<HyperframesPlayer | null>(null);
  const previewQueueRef = useRef<Promise<unknown>>(Promise.resolve());
  const finishedExport = useRef<string | undefined>(undefined);

  async function refreshModelSettings() {
    const desktop = api();
    if (!desktop) return;
    await Promise.all([
      desktop.optionalModelStatus?.().then(setOptionalModels),
      desktop.modelStorageInfo?.().then(setModelStorage),
      desktop.externalTtsStatus?.().then(result => {
        setExternalTts(result);
        setExtEnabled(result.enabled);
        setExtBaseUrl(result.baseUrl);
        setExtModel(result.model);
        setExtVoice(result.voice);
      }),
      desktop.externalLlmStatus?.().then(result => {
        setExternalLlm(result);
        setLlmEnabled(result.enabled);
        setLlmBaseUrl(result.baseUrl);
        setLlmModel(result.model);
        setLlmVisionModel(result.visionModel);
        setLlmVisionEnabled(result.visionEnabled);
        setLlmAutoTag(result.autoTagOnFolderImport);
      }),
      desktop.semanticStatus?.().then(result => {
        setSemanticEnginePath(result.enginePath); setSemanticModelPath(result.modelPath); setSemanticConfigured(result.configured);
      }),
      desktop.sceneModelStatus?.().then(result => {
        setSceneModelPath(result.modelPath); setSceneConfigured(result.configured); setSourceAnalysisReady(result.canAnalyzeSource);
      }),
      desktop.workspaceCacheInfo?.().then(setCacheInfo)
    ]);
  }

  async function refreshProjects() {
    const list = await api()?.listProjects?.();
    if (list) setProjectsList(list);
  }

  useEffect(() => {
    const desktop = api();
    if (!desktop?.modelSetupStatus) return;
    let mounted = true;
    let receivedProgress = false;
    const update = (value: ModelSetupStatus) => {
      if (!mounted) return;
      setModelSetup(value);
      if (value.state === 'ready') {
        setSetupRequested(false);
        setSetupDismissed(true);
        void desktop.modelStorageInfo?.().then(setModelStorage).catch(() => undefined);
        void desktop.getStatus().then(result => {
          if (!mounted) return;
          setStatus(result);
          setEnginePath(previous => previous || result.enginePath || '');
          setModelDir(previous => previous || result.modelDir || '');
        }).catch(() => undefined);
      }
    };
    const unsubscribe = desktop.onModelSetupProgress(value => { receivedProgress = true; update(value); });
    const unsubscribeOptional = desktop.onOptionalModelProgress?.((group, progress) => {
      setOptionalModels(current => current && { ...current, [group]: { ...current[group], progress } });
    });
    void desktop.modelSetupStatus().then(value => { if (!receivedProgress) update(value); }).catch(() => undefined);
    return () => { mounted = false; unsubscribe(); unsubscribeOptional?.(); };
  }, []);
  useEffect(() => {
    if (!sourceMenuOpen) return;
    const onPointerDown = (event: MouseEvent) => {
      if (!sourcePickerRef.current?.contains(event.target as Node)) setSourceMenuOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setSourceMenuOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [sourceMenuOpen]);

  useEffect(() => {
    if (settingsOpen) { setCacheNotice(''); setCacheError(''); setConfirmClearHistory(false); void refreshModelSettings().catch(() => undefined); }
  }, [settingsOpen]);
  useEffect(() => {
    if (projectsOpen) { setProjectsError(''); setConfirmClearHistory(false); void refreshProjects().catch(() => undefined); }
  }, [projectsOpen]);

  useEffect(() => api()?.onExportProgress(event => {
    setExportProgress(event);
    if (['complete', 'error', 'cancelled'].includes(event.phase)) {
      finishedExport.current = event.jobId; setExportJob(undefined); setExportPending(false);
    }
  }), []);
  useEffect(() => {
    if (!plan) return;
    setBgmAsset(plan.bgm.enabled ? plan.bgm.assetId ?? '' : '');
    setBgmVolume(plan.bgm.volume); setBgmDucking(plan.bgm.ducking);
    setNarrationVolume(plan.audio.narrationVolume); setOriginalEnabled(plan.audio.originalEnabled);
    setOriginalVolume(plan.audio.originalVolume); setOriginalDucking(plan.audio.originalDucking);
    setPlaybackRate(plan.output.playbackRate);
  }, [plan?.id]);

  useEffect(() => {
    const desktop = api();
    if (!desktop) { setResuming(false); return; }
    let receivedCompositionProgress = false;
    void desktop.getStatus().then(result => {
      setStatus(result); setEnginePath(result.enginePath ?? ''); setModelDir(result.modelDir ?? '');
    });
    void refreshModelSettings().catch(() => undefined);
    void desktop.listVoices().then(setClonedVoices);
    void desktop.listCreationPresets?.().then(setCreationPresets).catch(() => undefined);
    let mounted = true;
    void desktop.resumeLastProject().then(last => {
      if (mounted && last && !receivedCompositionProgress) applyLoadedProject(last);
    }).catch(() => undefined).finally(() => { if (mounted) setResuming(false); });
    const unsubscribe = desktop.onCompositionProgress(event => {
      receivedCompositionProgress = true;
      if (jobRef.current && event.jobId !== jobRef.current) return;
      setProgress(event);
      if (event.plan) setPlan(event.plan);
      if (event.preview) { setPreview(event.preview); setPreviewError(undefined); }
      if (event.phase === 'complete') void refreshAssets().catch(() => undefined);
      if (event.phase === 'complete' || event.phase === 'error' || event.phase === 'cancelled') {
        jobRef.current = undefined; setJobId(undefined);
      }
    });
    return () => { mounted = false; unsubscribe(); };
  }, []);

  const estimatedSeconds = useMemo(() => estimateDuration(script), [script]);
  // Only heavy blocking jobs lock all three columns; lightweight template/caption/audio updates serialize silently without dimming the UI.
  const working = demoBusy || Boolean(jobId) || exportPending || Boolean(exportJob) || generatePending;
  const activeTemplate = resolvePackagingTemplate(templateId, captionStyle);
  const planTemplateId = plan ? resolvePackagingTemplate(plan.template.id, plan.template.captionStyle).id : undefined;
  const usingExternalTts = Boolean(externalTts?.enabled);
  const usingExternalLlm = Boolean(externalLlm?.enabled);
  const usingExternalVision = Boolean(externalLlm?.enabled && (externalLlm.visionEnabled || externalLlm.visionModel));
  const modelsPending = !!modelSetup && !['ready', 'bundled'].includes(modelSetup.state);
  const modelsBlocked = modelsPending && !usingExternalTts;
  const modelSetupLabel = modelSetup?.state === 'error' ? '模型准备失败' : modelSetup?.state === 'setup' ? '待下载基础模型' : '正在准备模型';
  const showSetup = modelsPending && !usingExternalTts && !dialog && !candidateSceneId && !cloneOpen &&
    (setupRequested || (active && !resuming && !plan && !setupDismissed && (modelSetup.state !== 'checking' || modelSetup.activity === 'importing')));
  useEffect(() => {
    if (showSetup && !modelStorage) void api()?.modelStorageInfo?.().then(setModelStorage).catch(() => undefined);
  }, [showSetup, modelStorage]);
  const selectedGroup = assetGroupId ? assetGroups.find(group => group.id === assetGroupId) : undefined;
  const mediaPolicyDirty = !!plan && (
    mediaSourcePolicy !== (plan.input.mediaSourcePolicy ?? 'prefer-local') ||
    (selectedGroup?.id ?? '') !== (plan.input.assetGroupId ?? '') ||
    (Boolean(selectedGroup) && assetGroupMode !== (plan.input.assetGroupMode ?? 'prefer'))
  );
  const audioDirty = !!plan && (bgmAsset !== (plan.bgm.enabled ? plan.bgm.assetId ?? '' : '') || bgmVolume !== plan.bgm.volume || bgmDucking !== plan.bgm.ducking ||
    narrationVolume !== plan.audio.narrationVolume || originalEnabled !== plan.audio.originalEnabled ||
    originalVolume !== plan.audio.originalVolume || originalDucking !== plan.audio.originalDucking);
  const isDemo = plan?.id.startsWith('demo-') ?? false;
  const aspectDirty = !!plan && aspectRatio !== (plan.canvas.width === plan.canvas.height ? '1:1' : plan.canvas.width > plan.canvas.height ? '16:9' : '9:16');
  const templateDirty = !!plan && (
    (isDemo && aspectDirty) ||
    templateId !== planTemplateId ||
    captionStyle !== plan.template.captionStyle ||
    captionPosition !== (plan.template.captionPosition ?? 'bottom') ||
    captionSize !== (plan.template.captionSize ?? 'standard') ||
    fontId !== (plan.template.fontId ?? 'default')
  );
  const contentDirty = !plan || script.trim() !== plan.input.script ||
    voiceId !== plan.narration.voiceId || sourceVideoPath !== plan.input.sourceVideoPath ||
    (!isDemo && aspectDirty);
  const compositionDirty = contentDirty || captionHighlight !== (plan?.template.captionHighlight ?? 'word') || mediaPolicyDirty;
  const needsGeneration = compositionDirty || audioDirty || templateDirty || !preview;
  const canRefresh = !!plan && !!preview && !contentDirty && !mediaPolicyDirty && needsGeneration;
  const canOpenDemo = !!api()?.openDemoProject && !resuming && !working && !projectsBusy && !cacheBusy &&
    !templateBusy && !captionBusy && !bgmBusy && !replacingScene && !storageBusy && !modelImportPending;
  const moreSummary = [
    activeTemplate.name,
    selectedGroup ? `素材组: ${selectedGroup.name}` : '',
    mediaSourcePolicy === 'local-only' ? '仅本地' : '',
    plan && preview ? '音轨' : ''
  ].filter(Boolean).join(' · ');
  const mediaPoolHint = selectedGroup
    ? assetGroupMode === 'only'
      ? mediaSourcePolicy === 'local-only'
        ? `全程仅使用「${selectedGroup.name}」内素材，不混入其他素材且不联网补画面。`
        : `本地仅使用「${selectedGroup.name}」，不足时联网补充画面。`
      : mediaSourcePolicy === 'local-only'
        ? `优先使用「${selectedGroup.name}」，不足时补充其余本地素材，不联网。`
        : `优先使用「${selectedGroup.name}」，不足时依次补充其余本地与在线素材。`
    : mediaSourcePolicy === 'local-only'
      ? '仅使用本地素材库，不会联网请求在线图库；无匹配时以动态文字补齐。'
      : '默认优先匹配本地素材库，不足时自动在线补充画面。';
  function updateMediaSourcePolicy(next: MediaSourcePolicy) {
    setMediaSourcePolicy(next);
    try { localStorage.setItem('voxweave-media-source-policy', next); } catch { /* Storage may be disabled. */ }
  }
  async function importFolderPool(clearSourceVideo = false) {
    setFolderImportBusy(true); setFolderImportError('');
    try {
      const report = await api()?.importAssetFolder?.();
      if (!report) return;
      await refreshAssets();
      setAssetGroupId(report.group.id);
      if (clearSourceVideo) { setSourceVideoPath(undefined); setOriginalEnabled(false); }
      setSourceMenuOpen(false);
    } catch (error) {
      setFolderImportError(error instanceof Error ? error.message : String(error));
    } finally { setFolderImportBusy(false); }
  }
  const audioSettings = () => ({
    bgm: { enabled: !!bgmAsset, assetId: bgmAsset || undefined, volume: bgmVolume, ducking: bgmDucking },
    audio: { narrationVolume, originalEnabled: !!sourceVideoPath && originalEnabled, originalVolume, originalDucking }
  });
  const assetById = useMemo(() => new Map(assets.map(asset => [asset.id, asset])), [assets]);
  const sourceAsset = sourceVideoPath ? assets.find(asset => asset.filePath === sourceVideoPath) : undefined;
  const activeStage = stages.findIndex(stage => stage.phase === progress?.phase);
  const originalVideoDurationMs = plan?.input.sourceVideoPath
    ? assets.find(asset => asset.filePath === plan.input.sourceVideoPath)?.durationMs ??
      Math.max(0, ...plan.scenes.filter(scene => scene.visual.type === 'source').map(scene => scene.visual.sourceOutMs ?? 0))
    : 0;
  const candidateStartIndex = plan?.scenes.findIndex(scene => scene.id === candidateSceneId) ?? -1;
  const compositionRate = plan?.output.playbackRate ?? 1;
  const compositionSeconds = (milliseconds: number) => (milliseconds / compositionRate / 1000).toFixed(1);

  async function generate() {
    const desktop = api();
    if (!desktop) {
      setProgress({ jobId: 'browser', phase: 'error', progress: 0, message: '请在帧舟桌面应用中运行。', recoverable: true });
      return;
    }
    if (canRefresh && plan) {
      if (captionHighlight !== (plan.template.captionHighlight ?? 'word')) await applyCaptions();
      if (audioDirty) await applyAudio();
      if (templateDirty) await applyTemplate(templateId, captionStyle, captionPosition, captionSize, fontId);
      return;
    }
    if (modelsBlocked) { setSetupRequested(true); return; }
    if (!usingExternalTts && status.state === 'missing') { openDialog('settings'); return; }
    setGeneratePending(true);
    setPreviewError(undefined);
    setExportProgress(undefined);
    setProgress({ jobId: 'pending', phase: 'drafting', progress: 0.01, message: '正在创建本地工程…' });
    try {
      const result = await desktop.generateComposition({
        script, voiceId, aspectRatio, templateId, captionStyle, captionHighlight, captionPosition, captionSize, fontId, sourceVideoPath,
        mediaSourcePolicy,
        assetGroupId: selectedGroup?.id,
        assetGroupMode: selectedGroup ? assetGroupMode : undefined,
        language: voiceLanguages[voiceId] ?? 'Chinese', precision: 'int8', ...audioSettings(), playbackRate
      });
      jobRef.current = result.jobId; setJobId(result.jobId); setProjectId(result.projectId);
    } catch (error) {
      setProgress({ jobId: 'failed', phase: 'error', progress: 0, message: error instanceof Error ? error.message : String(error), recoverable: true });
    } finally { setGeneratePending(false); }
  }

  function selectFormTemplate(nextId: PackagingTemplateId) {
    const next = resolvePackagingTemplate(nextId);
    setTemplateId(next.id);
    setCaptionStyle(next.defaultCaptionStyle);
    setTemplateError('');
  }

  function enqueuePreviewMutation<T>(task: () => Promise<T>): Promise<T> {
    const chained = previewQueueRef.current.catch(() => undefined).then(task);
    previewQueueRef.current = chained;
    return chained;
  }

  async function applyTemplate(
    nextId: PackagingTemplateId,
    nextCaptionStyle?: GenerateCompositionRequest['captionStyle'],
    nextCaptionPosition: CaptionPosition = captionPosition,
    nextCaptionSize: CaptionSize = captionSize,
    nextFontId: string = fontId
  ) {
    const next = resolvePackagingTemplate(nextId);
    const chosenCaption = nextCaptionStyle ?? next.defaultCaptionStyle;
    setTemplateId(next.id);
    setCaptionStyle(chosenCaption);
    setCaptionPosition(nextCaptionPosition);
    setCaptionSize(nextCaptionSize);
    setFontId(nextFontId);
    setTemplateError('');
    const targetPlanId = plan?.id;
    if (!targetPlanId || !api()?.updateTemplate) return;
    setTemplateBusy(true);
    try {
      await enqueuePreviewMutation(async () => {
        const result = await api()!.updateTemplate(targetPlanId, {
          templateId: next.id,
          ...(isDemo && aspectDirty ? { aspectRatio } : {}),
          captionStyle: chosenCaption,
          captionPosition: nextCaptionPosition,
          captionSize: nextCaptionSize,
          fontId: nextFontId
        });
        setPlan(result.plan);
        setPreview(result.preview);
        setPreviewError(undefined);
        setExportProgress(undefined);
      });
    } catch (error) {
      setTemplateError(error instanceof Error ? error.message : String(error));
    } finally {
      setTemplateBusy(false);
    }
  }

  async function downloadOflFont(id: string) {
    const desktop = api();
    if (!desktop?.downloadFont || fontBusyId) return;
    setFontBusyId(id); setFontError(''); setFontNotice('');
    try {
      await desktop.downloadFont(id);
      await refreshFonts?.();
      setFontNotice('免费商用字体已安装，可在成片字体中直接选用。');
    } catch (error) {
      setFontError(error instanceof Error ? error.message : String(error));
    } finally {
      setFontBusyId(undefined);
    }
  }

  async function importCustomFont() {
    const desktop = api();
    if (!desktop?.importFont || fontBusyId) return;
    setFontBusyId('import'); setFontError(''); setFontNotice('');
    try {
      const imported = await desktop.importFont();
      if (imported) {
        await refreshFonts?.();
        setFontId(imported.font.id);
        setFontNotice(`已导入本地字体「${imported.font.name}」。`);
      }
    } catch (error) {
      setFontError(error instanceof Error ? error.message : String(error));
    } finally {
      setFontBusyId(undefined);
    }
  }

  async function removeFontItem(id: string) {
    const desktop = api();
    if (!desktop?.removeFont || fontBusyId) return;
    setFontBusyId(id); setFontError(''); setFontNotice('');
    try {
      await desktop.removeFont(id);
      await refreshFonts?.();
      if (fontId === id) setFontId('default');
      setFontNotice('字体已移除。');
    } catch (error) {
      setFontError(error instanceof Error ? error.message : String(error));
    } finally {
      setFontBusyId(undefined);
    }
  }

  function applyCreationPreset(id: string) {
    setActivePresetId(id);
    setPresetError('');
    const preset = creationPresets.find(item => item.id === id);
    if (!preset) return;
    setTemplateId(preset.templateId);
    setAspectRatio(preset.aspectRatio);
    setVoiceId(preset.voiceId);
    setPlaybackRate(preset.playbackRate);
    setCaptionStyle(preset.captionStyle);
    setCaptionHighlight(preset.captionHighlight);
    setCaptionPosition(preset.captionPosition ?? 'bottom');
    setCaptionSize(preset.captionSize ?? 'standard');
    setFontId(preset.fontId ?? 'default');
    setBgmAsset(preset.bgmAssetId && assets.some(asset => asset.id === preset.bgmAssetId) ? preset.bgmAssetId : '');
    setBgmVolume(preset.bgmVolume);
    setBgmDucking(preset.bgmDucking);
    updateMediaSourcePolicy(preset.mediaSourcePolicy);
    if (preset.assetGroupId && assetGroups.some(group => group.id === preset.assetGroupId)) {
      setAssetGroupId(preset.assetGroupId);
      setAssetGroupMode(preset.assetGroupMode ?? 'prefer');
    } else {
      setAssetGroupId('');
    }
  }

  async function saveCreationPreset() {
    const desktop = api();
    const trimmed = presetNameDraft.trim();
    if (!desktop?.saveCreationPreset || !trimmed) return;
    setPresetBusy(true);
    setPresetError('');
    try {
      const saved = await desktop.saveCreationPreset({
        name: trimmed,
        templateId,
        aspectRatio,
        voiceId,
        playbackRate,
        captionStyle,
        captionHighlight,
        captionPosition,
        captionSize,
        fontId,
        bgmAssetId: bgmAsset || undefined,
        bgmVolume,
        bgmDucking,
        mediaSourcePolicy,
        assetGroupId: selectedGroup?.id,
        assetGroupMode: selectedGroup ? assetGroupMode : undefined
      });
      setCreationPresets(current => [saved, ...current.filter(item => item.id !== saved.id)]);
      setActivePresetId(saved.id);
      setPresetNameDraft('');
      setPresetSaveOpen(false);
    } catch (error) {
      setPresetError(error instanceof Error ? error.message : String(error));
    } finally {
      setPresetBusy(false);
    }
  }

  async function deleteCreationPreset(id: string) {
    const desktop = api();
    if (!desktop?.deleteCreationPreset || !id) return;
    setPresetBusy(true);
    setPresetError('');
    try {
      await desktop.deleteCreationPreset(id);
      setCreationPresets(current => current.filter(item => item.id !== id));
      if (activePresetId === id) setActivePresetId('');
    } catch (error) {
      setPresetError(error instanceof Error ? error.message : String(error));
    } finally {
      setPresetBusy(false);
    }
  }

  async function applyCaptions(edits?: Array<{ cueId: string; text: string }>) {
    const targetPlanId = plan?.id;
    if (!targetPlanId || !api()) return;
    setCaptionBusy(true); setCaptionError('');
    try {
      await enqueuePreviewMutation(async () => {
        const result = await api()!.updateCaptions(targetPlanId, { mode: edits ? 'phrase' : captionHighlight, edits });
        setPlan(result.plan); setPreview(result.preview); setCaptionHighlight(result.plan.template.captionHighlight ?? 'word');
        setCaptionEditor(false); setCaptionEdits({});
      });
    } catch (error) { setCaptionError(error instanceof Error ? error.message : String(error)); }
    finally { setCaptionBusy(false); }
  }

  async function chooseSource() {
    const selected = await api()?.chooseFile('video');
    if (!selected) return;
    try {
      const imported = await api()!.importAsset(selected);
      setSourceVideoPath(imported.filePath); setSourceError('');
      if (imported.hasAudio === false) setOriginalEnabled(false);
      await refreshAssets();
    } catch (error) { setSourceError(error instanceof Error ? error.message : String(error)); }
  }

  async function createClone() {
    if (!cloneName.trim() || !cloneReference) return;
    setCloneBusy(true); setCloneError('');
    try {
      const profile = await api()!.cloneVoice({ name: cloneName.trim(), referenceAudioPath: cloneReference });
      setClonedVoices(items => [...items, profile]); setVoiceId(profile.id); setCloneOpen(false);
      setCloneName(''); setCloneReference('');
    } catch (error) { setCloneError(error instanceof Error ? error.message : String(error)); }
    finally { setCloneBusy(false); }
  }

  async function applyAudio(rate = playbackRate) {
    if (!projectId) return;
    setPlaybackRate(rate);
    setBgmBusy(true);
    try {
      const targetId = projectId;
      const settings = { ...audioSettings(), playbackRate: rate };
      await enqueuePreviewMutation(async () => {
        const result = await api()!.updateAudio(targetId, settings);
        setPlan(result.plan); setPreview(result.preview); setPreviewError(undefined); setExportProgress(undefined);
      });
    } catch (error) { setPreviewError(error instanceof Error ? error.message : String(error)); }
    finally { setBgmBusy(false); }
  }
  async function exportVideo(draft?: PublishDraft) {
    if (!projectId || needsGeneration) return;
    setExportPending(true); setExportProgress(undefined);
    try {
      await previewQueueRef.current.catch(() => undefined);
      const result = await api()!.exportVideo(projectId, draft);
      if (result && result.jobId !== finishedExport.current) setExportJob(result.jobId);
    }
    catch (error) { setExportProgress({ jobId: '', phase: 'error', progress: 0, message: error instanceof Error ? error.message : String(error) }); }
    finally { setExportPending(false); }
  }

  async function exportArtifact(kind: 'narration-mp3' | 'mixed-mp3' | 'srt' | 'ass') {
    if (!projectId) return;
    setExportPending(true); setExportProgress(undefined);
    try {
      await previewQueueRef.current.catch(() => undefined);
      const result = await api()!.exportArtifact(projectId, kind);
      if (result) setExportProgress({ jobId: '', phase: 'complete', progress: 1, message: '文件已导出', outputPath: result.outputPath });
    } catch (error) { setExportProgress({ jobId: '', phase: 'error', progress: 0, message: error instanceof Error ? error.message : String(error) }); }
    finally { setExportPending(false); }
  }

  async function replaceScene(sceneId: string, choice: SceneChoice) {
    if (!projectId) return;
    setReplacingScene(sceneId);
    try {
      const result = await api()!.replaceScene(projectId, sceneId, choice);
      if (result.status === 'unavailable') throw new Error(result.message);
      setPlan(result.plan);
      setPreview(result.preview);
      setPreviewError(undefined);
      setExportProgress(undefined);
      setCandidateSceneId(undefined);
    } finally { setReplacingScene(undefined); }
  }

  async function updateSceneMotion(sceneId: string, motion: EditPlan['scenes'][number]['visual']['motion']) {
    if (!projectId || !api()?.updateScene) return;
    setReplacingScene(sceneId);
    try {
      const result = await api()!.updateScene(projectId, sceneId, { motion });
      setPlan(result.plan);
      setPreview(result.preview);
      setPreviewError(undefined);
      setExportProgress(undefined);
    } catch (error) {
      setPreviewError(error instanceof Error ? error.message : String(error));
    } finally {
      setReplacingScene(undefined);
    }
  }

  async function saveSceneSlide(sceneId: string, slide: KnowledgeSlide) {
    if (!projectId || !api()?.updateScene) return;
    setReplacingScene(sceneId);
    try {
      const result = await api()!.updateScene(projectId, sceneId, { slide });
      setPlan(result.plan);
      setPreview(result.preview);
      setPreviewError(undefined);
      setExportProgress(undefined);
      setEditingSlideSceneId(undefined);
    } finally {
      setReplacingScene(undefined);
    }
  }

  function applyLoadedProject(loaded: { plan: EditPlan; preview?: Preview }) {
    setPlan(loaded.plan);
    setProjectId(loaded.plan.id);
    setScript(loaded.plan.input.script);
    setAspectRatio(`${loaded.plan.canvas.width === loaded.plan.canvas.height ? '1:1' : loaded.plan.canvas.width > loaded.plan.canvas.height ? '16:9' : '9:16'}`);
    setTemplateId(resolvePackagingTemplate(loaded.plan.template.id, loaded.plan.template.captionStyle).id);
    setCaptionStyle(loaded.plan.template.captionStyle);
    setCaptionHighlight(loaded.plan.template.captionHighlight ?? 'word');
    setCaptionPosition(loaded.plan.template.captionPosition ?? 'bottom');
    setCaptionSize(loaded.plan.template.captionSize ?? 'standard');
    setFontId(loaded.plan.template.fontId ?? 'default');
    setSourceVideoPath(loaded.plan.input.sourceVideoPath);
    setVoiceId(loaded.plan.narration.voiceId);
    if (loaded.plan.input.mediaSourcePolicy) setMediaSourcePolicy(loaded.plan.input.mediaSourcePolicy);
    setAssetGroupId(loaded.plan.input.assetGroupId ?? '');
    setAssetGroupMode(loaded.plan.input.assetGroupMode ?? 'prefer');
    setPreview(loaded.preview);
    setPreviewError(undefined);
    setProgress(undefined);
    setExportProgress(undefined);
  }

  async function openDemo() {
    const desktop = api();
    if (!desktop || !canOpenDemo) return;
    const unsaved = plan ? needsGeneration : (script.trim() && script !== starterScript) || sourceVideoPath;
    if (unsaved && !window.confirm('打开示例会替换当前未保存的输入。继续吗？')) return;
    setDemoBusy(true);
    setDemoError('');
    try {
      const loaded = await desktop.openDemoProject();
      applyLoadedProject(loaded);
      closeSetup();
      openDialog();
    } catch (error) {
      setDemoError(error instanceof Error ? error.message : String(error));
    } finally { setDemoBusy(false); }
  }

  async function openHistoryProject(id: string) {
    if (!api()?.openProject) return;
    setProjectsBusy(true); setProjectsError('');
    try {
      const loaded = await api()!.openProject(id);
      applyLoadedProject(loaded);
      openDialog();
    } catch (error) {
      setProjectsError(error instanceof Error ? error.message : String(error));
    } finally { setProjectsBusy(false); }
  }

  async function deleteHistoryProject(id: string) {
    if (!api()?.deleteProject) return;
    setProjectsBusy(true); setProjectsError('');
    try {
      await api()!.deleteProject(id);
      if (projectId === id) {
        setPlan(undefined); setProjectId(undefined); setPreview(undefined); setProgress(undefined); setExportProgress(undefined);
      }
      await refreshProjects();
    } catch (error) {
      setProjectsError(error instanceof Error ? error.message : String(error));
    } finally { setProjectsBusy(false); }
  }

  async function startNewProject() {
    await api()?.newProject?.().catch(() => undefined);
    setPlan(undefined); setProjectId(undefined); setPreview(undefined); setProgress(undefined);
    setExportProgress(undefined); setPreviewError(undefined);
    setScript('');
    setSourceVideoPath(undefined); setOriginalEnabled(false);
    openDialog();
  }

  async function clearWorkspaceCache(scope: 'temp' | 'history') {
    if (!api()?.clearWorkspaceCache) return;
    setCacheBusy(true); setCacheError(''); setCacheNotice(''); setProjectsError('');
    try {
      const result = await api()!.clearWorkspaceCache(scope);
      setCacheNotice(`${result.message}${result.freedBytes > 0 ? `（释放 ${formatStorageSize(result.freedBytes)}）` : ''}`);
      setConfirmClearHistory(false);
      if (scope === 'history') {
        setPlan(undefined); setProjectId(undefined); setPreview(undefined); setProgress(undefined); setExportProgress(undefined);
      }
      await Promise.all([
        api()?.workspaceCacheInfo?.().then(setCacheInfo),
        refreshProjects()
      ]);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      setCacheError(msg); setProjectsError(msg);
    } finally { setCacheBusy(false); }
  }

  async function configure() {
    setEngineNotice('');
    try {
      const next = await api()?.configure({ enginePath, modelDir });
      if (next) { setStatus(next); setEngineNotice(next.message); }
    } catch (error) { setEngineNotice(error instanceof Error ? error.message : String(error)); }
  }

  async function importLocalModels() {
    setModelImportPending(true);
    setModelImportError('');
    setModelImportNotice('');
    try {
      if (await api()?.importLocalModels() && !modelsPending) setModelImportNotice('已选好文件夹。准备其他功能时，会先复用这里的模型。');
    }
    catch (error) { setModelImportError(error instanceof Error ? error.message : String(error)); }
    finally { setModelImportPending(false); }
  }

  async function configureSemantic(enginePath = semanticEnginePath, modelPath = semanticModelPath) {
    setSemanticNotice('');
    try {
      const result = await api()!.configureSemantic({ enginePath, modelPath });
      setSemanticEnginePath(result.enginePath); setSemanticModelPath(result.modelPath);
      setSemanticConfigured(result.configured);
      void api()?.optionalModelStatus?.().then(setOptionalModels).catch(() => undefined);
      setSemanticNotice(result.configured ? '已启用按意思搜索。' : '已切换到关键词搜索。');
    } catch (error) { setSemanticNotice(error instanceof Error ? error.message : String(error)); }
  }

  async function configureSceneModel(modelPath = sceneModelPath) {
    setSceneModelNotice('');
    try {
      const result = await api()!.configureSceneModel(modelPath);
      setSceneModelPath(result.modelPath);
      setSceneConfigured(result.configured);
      setSourceAnalysisReady(result.canAnalyzeSource);
      void api()?.optionalModelStatus?.().then(setOptionalModels).catch(() => undefined);
      setSceneModelNotice(result.configured ? '已启用智能分镜。' : '已切换到关键词匹配。');
    } catch (error) { setSceneModelNotice(error instanceof Error ? error.message : String(error)); }
  }

  async function prepareOptionalModel(group: OptionalModel) {
    const desktop = api();
    if (!desktop?.prepareOptionalModel) return;
    setOptionalRequests(current => ({ ...current, [group]: true }));
    setOptionalErrors(current => ({ ...current, [group]: undefined }));
    if (group === 'scene') setSceneModelNotice('');
    if (group === 'search') setSemanticNotice('');
    try {
      await desktop.prepareOptionalModel(group);
      await refreshModelSettings();
    } catch (error) {
      setOptionalErrors(current => ({ ...current, [group]: error instanceof Error ? error.message : String(error) }));
    } finally {
      setOptionalRequests(current => ({ ...current, [group]: false }));
    }
  }

  function optionalModelAction(group: OptionalModel, enabled: boolean) {
    const model = optionalModels?.[group];
    if (!model) return null;
    const progress = model.progress;
    const pending = optionalRequests[group];
    if (progress && ['checking', 'downloading'].includes(progress.state)) return <ModelProgress status={progress}/>;
    const failure = !model.installed && progress?.state === 'error';
    return <>
      {failure && <ModelProgress status={progress}/>}
      {optionalErrors[group] && !failure && <p className="field-error" role="alert">{optionalErrors[group]}</p>}
      {!enabled && (model.downloadable || model.installed) && <div className="model-actions">
        <button className="secondary-button" disabled={pending} onClick={() => void prepareOptionalModel(group)}>
          {!pending && !model.installed && <Download size={15}/>}
          {pending ? '正在准备…' : model.installed ? '启用' : failure ? '重试下载' : `${group === 'clone' ? '下载' : '下载并启用'} · ${modelSizes[group]}`}
        </button>
      </div>}
    </>;
  }

  function closeSetup() { setSetupDismissed(true); setSetupRequested(false); }
  function startBasicModels() { setModelImportError(''); setStorageError(''); void api()?.startModelSetup(); }
  function retryBasicModels() { setModelImportError(''); setStorageError(''); void api()?.retryModelSetup(); }
  function openOnlineLibrary() {
    closeSetup(); setCandidateSceneId(undefined); openDialog('online');
  }
  async function changeMirror(mirror: ModelDownloadMirror) {
    setStorageError(''); setStorageNotice('');
    try {
      const info = await api()?.setModelDownloadMirror(mirror);
      if (info) {
        setModelStorage(info);
        const label = mirrorOptions.find(option => option.value === mirror)?.label ?? mirror;
        setStorageNotice(modelSetup?.state === 'downloading'
          ? `已切换下载源为：${label}，当前下载将自动切换线路续传。`
          : `已切换下载源为：${label}`);
      }
    } catch (error) { setStorageError(error instanceof Error ? error.message : String(error)); }
  }
  async function chooseModelStorage() {
    setStorageBusy(true); setStorageError(''); setStorageNotice('');
    try {
      const result = await api()?.chooseModelStorage();
      if (!result) return;
      setModelStorage(result.storage);
      if (result.changed) {
        await refreshModelSettings();
        const latest = await api()?.getStatus();
        if (latest) setStatus(latest);
        const summary = result.migratedFiles > 0
          ? `已迁移 ${result.migratedFiles} 个文件（${formatStorageSize(result.migratedBytes)}）到新目录。`
          : '已更新模型保存位置。';
        setStorageNotice(result.warning ? `${summary} ${result.warning}` : summary);
      }
    } catch (error) {
      setStorageError(error instanceof Error ? error.message : String(error));
    } finally { setStorageBusy(false); }
  }
  async function saveExternalTts(overrideEnabled?: boolean) {
    setExtBusy(true); setExtError(''); setExtNotice('');
    try {
      const saved = await api()?.configureExternalTts({
        enabled: overrideEnabled ?? extEnabled,
        baseUrl: extBaseUrl,
        model: extModel,
        voice: extVoice,
        apiKey: extApiKey || undefined,
        clearApiKey: extClearKey || undefined
      });
      if (saved) {
        setExternalTts(saved);
        setExtEnabled(saved.enabled);
        setExtBaseUrl(saved.baseUrl);
        setExtModel(saved.model);
        setExtVoice(saved.voice);
        setExtApiKey('');
        setExtClearKey(false);
        const latest = await api()?.getStatus();
        if (latest) setStatus(latest);
        setExtNotice(saved.enabled ? '已启用外部 TTS API，旁白将通过该接口合成。' : '已关闭外部 TTS API，恢复使用内置旁白模型。');
      }
    } catch (error) {
      setExtError(error instanceof Error ? error.message : String(error));
    } finally { setExtBusy(false); }
  }
  async function testExternalTts() {
    setExtBusy(true); setExtError(''); setExtNotice('');
    try {
      const result = await api()?.testExternalTts({
        enabled: true,
        baseUrl: extBaseUrl,
        model: extModel,
        voice: extVoice,
        apiKey: extApiKey || undefined,
        clearApiKey: extClearKey || undefined
      });
      if (result) {
        setExtModels(result.models);
        setExtVoices(result.voices);
        if (result.models.length && !result.models.includes(extModel)) setExtModel(result.models[0]);
        if (result.voices.length && !result.voices.includes(extVoice)) setExtVoice(result.voices[0]);
        setExtNotice(result.message);
      }
    } catch (error) {
      setExtError(error instanceof Error ? error.message : String(error));
    } finally { setExtBusy(false); }
  }
  async function saveExternalLlm(overrideEnabled?: boolean) {
    setLlmBusy(true); setLlmError(''); setLlmNotice('');
    try {
      const saved = await api()?.configureExternalLlm?.({
        enabled: overrideEnabled ?? llmEnabled,
        baseUrl: llmBaseUrl,
        model: llmModel,
        visionModel: llmVisionModel,
        visionEnabled: llmVisionEnabled,
        autoTagOnFolderImport: llmAutoTag,
        apiKey: llmApiKey || undefined,
        clearApiKey: llmClearKey || undefined
      });
      if (saved) {
        setExternalLlm(saved);
        setLlmEnabled(saved.enabled);
        setLlmBaseUrl(saved.baseUrl);
        setLlmModel(saved.model);
        setLlmVisionModel(saved.visionModel);
        setLlmVisionEnabled(saved.visionEnabled);
        setLlmAutoTag(saved.autoTagOnFolderImport);
        setLlmApiKey('');
        setLlmClearKey(false);
        await refreshModelSettings();
        setLlmNotice(saved.enabled
          ? `已启用外部 LLM / VLM API（${saved.model}${saved.visionEnabled || saved.visionModel ? ' · 含 AI 识图' : ' · 仅文本'}）。`
          : '已关闭外部 LLM / VLM API，恢复使用本地模型配置。');
      }
    } catch (error) {
      setLlmError(error instanceof Error ? error.message : String(error));
    } finally { setLlmBusy(false); }
  }
  async function testExternalLlm() {
    setLlmBusy(true); setLlmError(''); setLlmNotice('');
    try {
      const result = await api()?.testExternalLlm?.({
        enabled: true,
        baseUrl: llmBaseUrl,
        model: llmModel,
        visionModel: llmVisionModel,
        visionEnabled: llmVisionEnabled,
        apiKey: llmApiKey || undefined,
        clearApiKey: llmClearKey || undefined
      });
      if (result) {
        setLlmModels(result.models);
        if (result.models.length && !llmModel.trim()) setLlmModel(result.models[0]);
        setLlmNotice(result.message);
      }
    } catch (error) {
      setLlmError(error instanceof Error ? error.message : String(error));
    } finally { setLlmBusy(false); }
  }

  return <div className="app-shell">
    {isDemo && <section className="model-setup demo-hint" aria-label="示例工程">
      <b>示例工程</b>
      <span>{modelsBlocked && contentDirty ? '文案、音色或原片已更改。恢复示例内容可继续免模型编辑，重新配音需准备模型或接入外部 TTS。'
        : '试试切换包装模板、编辑图文，再导出 MP4。示例使用预录旁白。'}</span>
      {modelsBlocked && contentDirty && plan && <button className="text-action" disabled={working} onClick={() => {
        setScript(plan.input.script); setVoiceId(plan.narration.voiceId); setSourceVideoPath(plan.input.sourceVideoPath);
      }}>恢复示例内容</button>}
      <button className="text-action" disabled={working} onClick={() => openDialog('projects')}>历史工程</button>
    </section>}
    {modelsBlocked && !isDemo && <section className="model-setup" aria-label="准备创作模型">
      <span>{modelSetup.state === 'error' ? '配音和字幕准备失败'
        : modelSetup.state === 'setup' ? '尚未下载基础模型，请先选择保存位置与国内下载源，或在创作设置接入外部本地 TTS。'
        : '正在准备配音和字幕，你可以先写文案。'}</span>
      <button className="text-action" onClick={() => setSetupRequested(true)}>{modelSetup.state === 'setup' ? '设置并下载' : '查看进度'}</button>
    </section>}

    <main className={`creator-layout ${plan ? 'has-storyboard' : ''}`}>
      <section className="create-pane" aria-labelledby="create-title">
        <div className="pane-heading"><span>AUTO COMPOSITION</span><h1 id="create-title">一段文案，自动成为一条片。</h1><p>旁白是真实时钟。字幕、画面和素材会跟着声音重新排好。</p></div>

        <label className="script-field">
          <span>视频文案</span>
          <textarea value={script} maxLength={8000} onChange={event => setScript(event.target.value)} placeholder="输入推广文案或观点内容…" disabled={working}/>
          <small><b>约 {estimatedSeconds || '—'} 秒</b>{script.length.toLocaleString()} / 8,000</small>
        </label>

        <div className="source-picker-wrap" ref={sourcePickerRef}>
          <div className="source-card">
            <div className="source-copy">
              <span className="source-icon">{sourceVideoPath ? <Video size={18}/> : selectedGroup ? <Folder size={18}/> : <FolderOpen size={18}/>}</span>
              <div>
                <b title={sourceVideoPath ?? selectedGroup?.name}>
                  {sourceVideoPath ? `长原片 · ${sourceVideoPath.split(/[\\/]/u).at(-1)}`
                    : selectedGroup ? `素材组 · ${selectedGroup.name}`
                    : '画面素材'}
                </b>
                <small>
                  {sourceVideoPath
                    ? `智能选段 · 可留原声${selectedGroup ? ` · 补画面优先「${selectedGroup.name}」` : ''}`
                    : selectedGroup
                      ? `${selectedGroup.visualCount} 个可用画面 · ${assetGroupMode === 'only' ? '仅使用该组' : '优先使用该组'}`
                      : '可选；不添加也会从素材库自动配画面'}
                </small>
              </div>
            </div>
            <div className="source-card-actions">
              {selectedGroup && !sourceVideoPath && <button type="button" className="source-mode-pill" disabled={working}
                title="点击切换素材组使用方式"
                onClick={() => setAssetGroupMode(mode => mode === 'only' ? 'prefer' : 'only')}>
                {assetGroupMode === 'only' ? '仅用该组' : '优先该组'}
              </button>}
              {(sourceVideoPath || selectedGroup) ? <>
                <button type="button" className="source-change-btn" aria-expanded={sourceMenuOpen} aria-label="更换画面素材"
                  disabled={working || folderImportBusy} onClick={() => setSourceMenuOpen(open => !open)}>更换</button>
                <button type="button" className="source-clear-btn" aria-label={sourceVideoPath ? '移除长原片' : '清除已选素材组'}
                  disabled={working} onClick={() => {
                    if (sourceVideoPath) { setSourceVideoPath(undefined); setOriginalEnabled(false); }
                    else setAssetGroupId('');
                    setSourceMenuOpen(false);
                  }}><X size={15}/></button>
              </> : <button type="button" className="secondary-button" aria-expanded={sourceMenuOpen}
                disabled={working || folderImportBusy} onClick={() => setSourceMenuOpen(open => !open)}>
                <Upload size={14}/> {folderImportBusy ? '导入中…' : '选择素材'} <ChevronDown size={13}/>
              </button>}
            </div>
          </div>
          {sourceMenuOpen && <div className="source-popover" role="menu" aria-label="选择画面素材来源">
            <div className="source-popover-section">
              <span>实拍素材池 · 多段混剪</span>
              {Boolean(api()?.importAssetFolder) && <button type="button" role="menuitem" className="source-popover-item" disabled={folderImportBusy}
                onClick={() => void importFolderPool(true)}>
                <FolderPlus size={15}/>
                <div><b>导入实拍文件夹（自动成组）</b><small>递归扫描视频与图片，自动建立素材组</small></div>
              </button>}
              {assetGroups.length > 0 && <div className="source-popover-groups">
                {assetGroups.map(group => <button type="button" role="menuitem" key={group.id}
                  className={`source-popover-item ${selectedGroup?.id === group.id && !sourceVideoPath ? 'is-active' : ''}`}
                  onClick={() => {
                    setAssetGroupId(group.id);
                    setSourceVideoPath(undefined);
                    setOriginalEnabled(false);
                    setSourceMenuOpen(false);
                  }}>
                  <Folder size={14}/>
                  <div><b>{group.name}</b><small>{group.visualCount} 个可用画面</small></div>
                  {selectedGroup?.id === group.id && !sourceVideoPath && <Check size={14} className="source-popover-check"/>}
                </button>)}
              </div>}
            </div>
            <div className="source-popover-divider"/>
            <div className="source-popover-section">
              <span>单条长原片 · 智能选段</span>
              <button type="button" role="menuitem" className="source-popover-item" onClick={() => {
                setSourceMenuOpen(false);
                void chooseSource();
              }}>
                <Video size={15}/>
                <div><b>选择单条长视频…</b><small>从完整录屏或产品演示长片中挑片段，支持保留原声</small></div>
              </button>
            </div>
          </div>}
        </div>
        {sourceError && <p className="field-error" role="alert">长原片入库失败：{sourceError}</p>}
        {folderImportError && !moreOpen && <p className="field-error" role="alert">{folderImportError}</p>}
        {sourceVideoPath && <div className="source-model-prompt">
          <p className="candidate-message">{sourceAnalysisReady ? '应用会根据旁白，从原片画面和原声中挑选合适片段。' : '想从原片里自动挑片段？启用智能选段。'}</p>
          {!sourceAnalysisReady && (optionalModels?.scene.downloadable || optionalModels?.scene.installed
            ? optionalModelAction('scene', false)
            : <button className="text-action" onClick={() => openDialog('settings')}>查看创作设置</button>)}
        </div>}

        <button className="more-toggle" aria-expanded={moreOpen} onClick={() => setMoreOpen(value => !value)}><Settings2 size={15}/> 更多设置{moreSummary ? ` · ${moreSummary}` : ''} <ChevronDown size={15}/></button>
        {moreOpen && <div className="settings-grid">
          <div className="template-picker-card">
            <div className="template-picker-head">
              <b>成片视觉包装模板</b>
              <span>{activeTemplate.englishName}</span>
            </div>
            <div className="template-pill-row" role="radiogroup" aria-label="成片视觉包装模板">
              {PACKAGING_TEMPLATES.map(item => <button key={item.id} type="button" role="radio"
                aria-checked={templateId === item.id}
                className={`template-pill ${templateId === item.id ? 'is-active' : ''}`}
                disabled={working}
                title={item.summary}
                onClick={() => selectFormTemplate(item.id)}>
                <span className="template-dot" style={{ background: item.accent }}/>
                <span>{item.name}</span>
              </button>)}
            </div>
          </div>

          <div className="preset-bar-card">
            <div className="preset-bar-head">
              <b><Bookmark size={13}/> 我的创作预设</b>
              <button type="button" className="text-action" disabled={working || presetBusy}
                onClick={() => { setPresetSaveOpen(open => !open); setPresetError(''); }}>
                {presetSaveOpen ? '取消' : '保存当前配置'}
              </button>
            </div>
            <div className="preset-bar-row">
              <select aria-label="选择我的创作预设" disabled={working || presetBusy} value={activePresetId}
                onChange={event => applyCreationPreset(event.target.value)}>
                <option value="">{creationPresets.length ? '选择已保存的创作预设…' : '暂无已保存预设'}</option>
                {creationPresets.map(preset => <option key={preset.id} value={preset.id}>
                  {preset.name} · {resolvePackagingTemplate(preset.templateId, preset.captionStyle).name} ({preset.aspectRatio})
                </option>)}
              </select>
              {activePresetId && <button type="button" className="preset-delete-btn" title="删除该预设" aria-label="删除该预设"
                disabled={working || presetBusy} onClick={() => void deleteCreationPreset(activePresetId)}>
                <Trash2 size={14}/>
              </button>}
            </div>
            {presetSaveOpen && <div className="preset-save-row">
              <input value={presetNameDraft} maxLength={40} disabled={presetBusy}
                placeholder="输入预设名称，如：我的科普模板"
                onChange={event => setPresetNameDraft(event.target.value)}
                onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); void saveCreationPreset(); } }}/>
              <button type="button" className="preset-save-btn" disabled={presetBusy || !presetNameDraft.trim()}
                onClick={() => void saveCreationPreset()}>{presetBusy ? '保存中…' : '保存'}</button>
            </div>}
            {presetError && <p className="field-error" role="alert">{presetError}</p>}
          </div>

          <label><span>音色</span>{usingExternalTts ? (
            <div className="external-voice-note">
              <span>外部 TTS：{externalTts?.model} · {externalTts?.voice}</span>
              <button type="button" className="text-action" onClick={() => openDialog('settings')}>去修改</button>
            </div>
          ) : <>
            <select disabled={working} value={voiceId} onChange={event => setVoiceId(event.target.value)}>
              <optgroup label="内置音色">{voices.map(voice => <option key={voice.id} value={voice.id}>{voice.name} · {voice.note}</option>)}</optgroup>
              {!!clonedVoices.length && <optgroup label="我的克隆音色">{clonedVoices.map(voice => <option key={voice.id} value={voice.id}>{voice.name}</option>)}</optgroup>}
            </select>
            <button type="button" className="text-action" disabled={modelsPending} onClick={() => setCloneOpen(true)}>克隆新音色</button>
          </>}</label>
          <label><span>画幅</span><select disabled={working} value={aspectRatio} onChange={event => setAspectRatio(event.target.value as typeof aspectRatio)}><option>9:16</option><option>16:9</option><option>1:1</option></select></label>
          <label><span>字幕风格</span><select disabled={working} value={captionStyle} onChange={event => setCaptionStyle(event.target.value as typeof captionStyle)}><option value="commerce-bold">电商强调</option><option value="opinion-clean">观点口播</option><option value="brand-minimal">品牌极简</option><option value="info-card">信息卡片</option></select></label>
          <label><span>字幕高亮</span><select aria-label="字幕高亮粒度" disabled={working} value={captionHighlight} onChange={event => setCaptionHighlight(event.target.value as typeof captionHighlight)}><option value="none">无动态高亮</option><option value="word">按词高亮</option><option value="phrase">按短语高亮</option></select></label>
          <label><span>字幕位置</span><select aria-label="字幕位置" disabled={working} value={captionPosition} onChange={event => {
            const next = event.target.value as CaptionPosition;
            setCaptionPosition(next);
            if (plan && preview && !compositionDirty) void applyTemplate(templateId, captionStyle, next, captionSize);
          }}><option value="bottom">底部安全区</option><option value="lower-middle">中下（避开底部声明）</option><option value="center">画面居中</option><option value="top">顶部安全区</option></select></label>
          <label><span>字幕字号</span><select aria-label="字幕字号" disabled={working} value={captionSize} onChange={event => {
            const next = event.target.value as CaptionSize;
            setCaptionSize(next);
            if (plan && preview && !compositionDirty) void applyTemplate(templateId, captionStyle, captionPosition, next, fontId);
          }}><option value="compact">紧凑（小）</option><option value="standard">标准</option><option value="large">醒目（大）</option></select></label>
          <label className="font-picker-field">
            <span className="font-picker-head">成片字体 <button type="button" className="text-action" disabled={working} onClick={() => openDialog('settings')}>字体库</button></span>
            <select aria-label="成片字体" disabled={working} value={fontId} onChange={event => {
              const next = event.target.value;
              setFontId(next);
              if (plan && preview && !compositionDirty) void applyTemplate(templateId, captionStyle, captionPosition, captionSize, next);
            }}>
              <optgroup label="风格字族预设">
                {fonts.filter(item => item.category === 'preset').map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
              </optgroup>
              {fonts.some(item => item.category === 'ofl' && item.installed) && (
                <optgroup label="已下载免费商用字体">
                  {fonts.filter(item => item.category === 'ofl' && item.installed).map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
                </optgroup>
              )}
              {fonts.some(item => item.category === 'custom') && (
                <optgroup label="本地自定义字体">
                  {fonts.filter(item => item.category === 'custom').map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
                </optgroup>
              )}
              {fonts.length === 0 && <option value="default">现代黑体（默认）</option>}
            </select>
          </label>
          <div className="media-pool-controls">
            <div className="media-pool-header">
              <b>素材池与来源</b>
              {Boolean(api()?.importAssetFolder) && <button type="button" className="text-action" disabled={working || folderImportBusy} onClick={() => void importFolderPool()}>
                <FolderPlus size={13}/> {folderImportBusy ? '正在导入…' : '导入文件夹'}
              </button>}
            </div>
            <div className={`media-pool-grid ${assetGroups.length === 0 ? 'is-single' : ''}`}>
              {assetGroups.length > 0 && <label>
                <span>指定素材组</span>
                <select aria-label="指定素材组" disabled={working || folderImportBusy} value={selectedGroup?.id ?? ''}
                  onChange={event => { setAssetGroupId(event.target.value); setFolderImportError(''); }}>
                  <option value="">全部本地素材（默认）</option>
                  {assetGroups.map(group => <option key={group.id} value={group.id}>{group.name}（{group.visualCount} 个画面）</option>)}
                </select>
              </label>}
              <label>
                <span>素材来源策略</span>
                <select aria-label="素材来源策略" disabled={working} value={mediaSourcePolicy}
                  onChange={event => updateMediaSourcePolicy(event.target.value as MediaSourcePolicy)}>
                  <option value="prefer-local">优先本地，不足时在线补充</option>
                  <option value="local-only">仅使用本地素材</option>
                </select>
              </label>
            </div>
            {selectedGroup && <div className="media-pool-mode" role="group" aria-label="素材组使用方式">
              <button type="button" aria-pressed={assetGroupMode === 'prefer'} disabled={working} onClick={() => setAssetGroupMode('prefer')}>优先使用该组</button>
              <button type="button" aria-pressed={assetGroupMode === 'only'} disabled={working} onClick={() => setAssetGroupMode('only')}>仅使用该组</button>
            </div>}
            <small className="media-pool-hint">{mediaPoolHint}</small>
            {folderImportError && <p className="field-error" role="alert">{folderImportError}</p>}
          </div>
          {plan && preview && <div className="bgm-controls">
            <b>音轨</b>
            <label>旁白音量 {Math.round(narrationVolume * 100)}%<input type="range" min="0" max="2" step="0.01" value={narrationVolume} disabled={working} onChange={event => setNarrationVolume(Number(event.target.value))}/></label>
            {plan.input.sourceVideoPath && <>
              <label><input type="checkbox" checked={originalEnabled} disabled={working || sourceAsset?.hasAudio === false} onChange={event => setOriginalEnabled(event.target.checked)}/> 保留原视频声音</label>
              {sourceAsset?.hasAudio === false ? <small>原视频没有音轨。</small> : <small>原声随选中的原片段剪辑；更换画面时保留这条原声音轨。</small>}
              {originalEnabled && <><label>原声音量 {Math.round(originalVolume * 100)}%<input type="range" min="0" max="2" step="0.01" value={originalVolume} disabled={working} onChange={event => setOriginalVolume(Number(event.target.value))}/></label><label><input type="checkbox" checked={originalDucking} disabled={working} onChange={event => setOriginalDucking(event.target.checked)}/> 旁白说话时降低原声音量</label></>}
            </>}
            <label>背景音乐<select disabled={working} value={bgmAsset} onChange={event => setBgmAsset(event.target.value)}><option value="">不添加配乐</option>{assets.filter(asset => asset.type === 'audio').map(asset => <option key={asset.id} value={asset.id}>{asset.name}</option>)}</select><button onClick={() => openDialog('audio')}>导入 BGM</button></label>
            {!assets.some(asset => asset.type === 'audio') && <small>素材库中还没有音频，导入 BGM 后即可选择配乐。</small>}
            {bgmAsset && <><label>配乐音量 {Math.round(bgmVolume * 100)}%<input type="range" min="0" max="2" step="0.01" value={bgmVolume} disabled={working} onChange={event => setBgmVolume(Number(event.target.value))}/></label><label><input type="checkbox" checked={bgmDucking} disabled={working} onChange={event => setBgmDucking(event.target.checked)}/> 旁白说话时降低配乐音量</label></>}
          </div>}
        </div>}

        <div className="primary-row">
          {jobId && <button className="cancel-button" onClick={() => api()?.cancelComposition(jobId)}><Square size={14} fill="currentColor"/> 取消生成</button>}
          <button className={`generate-button ${needsGeneration ? 'needs-generation' : 'up-to-date'}`} disabled={working || !script.trim() || (isDemo && !needsGeneration)} onClick={() => void generate()}><WandSparkles size={18}/>{demoBusy ? '正在打开示例…' : canRefresh ? '更新预览' : isDemo && !needsGeneration ? '示例已就绪' : modelsBlocked ? modelSetupLabel : jobId || generatePending ? '正在自动成片…' : exportJob || exportPending ? '正在导出…' : progress?.phase === 'error' || progress?.phase === 'cancelled' ? '重新生成' : '生成视频'}</button>
        </div>
      </section>

      <section className="preview-pane" aria-labelledby="preview-title">
        <div className="preview-heading"><div><span>PREVIEW</span><h2 id="preview-title">成片预览</h2></div>{plan && <span className="revision">R{plan.revision} · {plan.scenes.length} 个分镜</span>}</div>
        <div className={`preview-stage ${preview ? 'ready' : ''}`} style={preview ? { aspectRatio: `${preview.width}/${preview.height}` } : undefined}>
          {preview ? <SeamlessPreviewPlayer
              src={preview.entryUrl}
              projectId={plan?.id}
              width={preview.width}
              height={preview.height}
              playerRef={playerRef}
              onReady={() => setPreviewError(undefined)}
              onError={setPreviewError}
            />
            : <div className="empty-preview"><span><Film size={29}/></span><h3>{working ? '正在编织画面' : '等待第一条成片'}</h3><p>{working ? '旁白生成后，画面与字幕会出现在这里。' : '输入文案即可开始；不添加素材也会自动配画面。'}</p>
              {!plan && api()?.openDemoProject && <button className="demo-open" disabled={!canOpenDemo} onClick={() => void openDemo()}>
                <Play size={14}/> {demoBusy ? '正在打开…' : '体验免模型示例'}
              </button>}
            </div>}
        </div>
        {demoError && !showSetup && !projectsOpen && <p role="alert" className="field-error">{demoError}</p>}
        {previewError && <div className="preview-error" role="alert"><span>{previewError}</span><button onClick={() => setPreview(value => value ? { ...value, entryUrl: `${value.entryUrl}?retry=${Date.now()}` } : value)}><RefreshCw size={14}/> 重试加载</button></div>}

        {progress && <div className={`job-status ${progress.phase}`} role="status" aria-live="polite">
          <div className="status-line"><span className="status-symbol">{working ? <Activity size={18}/> : progress.phase === 'complete' ? <Check size={18}/> : progress.phase === 'error' ? <X size={18}/> : <Sparkles size={18}/>}</span><div><b>{progress.message}</b><small>{Math.round(progress.progress * 100)}% · 工程会随阶段自动保存</small></div></div>
          <div className="progress-track"><span style={{ width: `${Math.max(2, progress.progress * 100)}%` }}/></div>
          <ol className="stage-list">{stages.map((stage, index) => <li key={stage.phase} className={index < activeStage || progress.phase === 'complete' ? 'done' : index === activeStage ? 'active' : ''}>{stage.label}</li>)}</ol>
        </div>}

        {plan && preview && <div className="preview-template-bar" aria-label="成片包装模板无损切换">
          <div className="preview-template-head">
            <span>包装模板</span>
            <div className="preview-template-right">
              {(templateBusy || bgmBusy) && <small>同步预览…</small>}
              <label className="preview-speed-inline" title="预览与导出同步使用相同倍速">
                <span>倍速</span>
                <select aria-label="成片倍速" value={playbackRate} disabled={working || !!replacingScene || compositionDirty} onChange={event => void applyAudio(Number(event.target.value))}>
                  {[.25, .5, .75, 1, 1.1, 1.15, 1.25, 1.5, 2, 3, 4].map(rate => <option key={rate} value={rate}>{rate}×</option>)}
                </select>
                <small>{((preview.durationMs) / 1000).toFixed(1)}s</small>
              </label>
            </div>
          </div>
          <div className="template-pill-row">
            {PACKAGING_TEMPLATES.map(item => <button key={item.id} type="button"
              className={`template-pill ${templateId === item.id ? 'is-active' : ''}`}
              disabled={working || !!replacingScene}
              title={item.summary}
              onClick={() => void applyTemplate(item.id)}>
              <span className="template-dot" style={{ background: item.accent }}/>
              <span>{item.name}</span>
            </button>)}
          </div>
          {templateError && <p className="field-error" role="alert">{templateError}</p>}
        </div>}
        {plan?.warnings?.length ? <div className="candidate-message" role="status">{plan.warnings.map((warning, i) => <p key={i}>{warning}</p>)}</div> : null}
        {plan && preview && <div className="export-controls">
          <div className="caption-controls"><span>字幕高亮：{captionHighlight === 'phrase' ? '按短语' : captionHighlight === 'word' ? '按词' : '关闭'}</span>
            <button disabled={working || !!replacingScene || contentDirty} onClick={() => void applyCaptions()}>更新字幕高亮</button>
            <button disabled={working || !!replacingScene || contentDirty} onClick={() => { setCaptionEditor(true); setCaptionError(''); setCaptionEdits({}); }}>编辑字幕分组</button>
          </div>
          {captionError && !captionEditor && <p className="field-error" role="alert">{captionError}</p>}
          <div className="export-actions" role="group" aria-label="导出文件">
            <button className="export-primary" disabled={working || !!replacingScene || needsGeneration} onClick={() => void exportVideo()}>{exportJob ? '正在导出…' : '导出 MP4'}</button>
            <button aria-label="导出旁白 MP3" title="导出旁白 MP3" disabled={working || !!replacingScene || compositionDirty} onClick={() => void exportArtifact('narration-mp3')}>旁白 MP3</button>
            <button aria-label="导出混音 MP3" title="导出混音 MP3" disabled={working || !!replacingScene || needsGeneration} onClick={() => void exportArtifact('mixed-mp3')}>混音 MP3</button>
            <button aria-label="导出 SRT" title="导出 SRT" disabled={working || !!replacingScene || compositionDirty} onClick={() => void exportArtifact('srt')}>SRT</button>
            <button aria-label="导出 ASS" title="导出 ASS" disabled={working || !!replacingScene || compositionDirty} onClick={() => void exportArtifact('ass')}>ASS</button>
          </div>
          {(exportJob || exportProgress) && <div className="export-progress">
            <div className="export-progress-header">
              {exportProgress && <span role={exportProgress.phase === 'error' ? 'alert' : 'status'}>{exportProgress.message}</span>}
              {exportJob && <button onClick={() => api()?.cancelExport(exportJob)}>取消导出</button>}
              {exportProgress?.outputPath && <button onClick={() => api()?.reveal(exportProgress.outputPath!)}>打开成品所在文件夹</button>}
            </div>
            {exportJob && <progress max="1" value={exportProgress?.progress}/>}
          </div>}
          <PublishPanel key={plan.id} title={plan.scenes[0]?.script} evidence={plan.captions.map(cue => cue.text).join('\n') || plan.input.script}
            durationMs={preview.durationMs} width={preview.width} height={preview.height} disabled={working || !!replacingScene || needsGeneration}
            playhead={() => playerRef.current?.currentTime} applyAspect={setAspectRatio} onExport={draft => void exportVideo(draft)}/>
          {needsGeneration && <small>设置已修改，点击高亮的“生成视频”更新成片。</small>}
        </div>}
      </section>
      {plan && <aside className="storyboard" aria-label="分镜列表">
        <div className="storyboard-title"><span>分镜卡片</span></div>
        <div className="scene-list">{plan.scenes.map((scene, index) => {
          const boundAsset = scene.visual.assetId ? assetById.get(scene.visual.assetId) : undefined;
          return <article key={scene.id} className="scene-card">
            <span className="scene-number">{String(index + 1).padStart(2, '0')}</span>
            <span className={`scene-type ${boundAsset?.thumbnailPath ? 'has-thumb' : ''}`}>
              {boundAsset?.thumbnailPath
                ? <img className="scene-thumb" loading="lazy" src={`voxweave-library://${boundAsset.id}/thumbnail`} alt=""/>
                : scene.visual.type === 'kinetic-text' || scene.visual.type === 'custom-html' ? <Sparkles size={14}/> : scene.visual.type === 'image' ? <Image size={14}/> : <Video size={14}/>}
            </span>
            <div><b>{scene.script}</b><small>成片 {compositionSeconds(scene.startMs)}–{compositionSeconds(scene.endMs)} 秒 · {scene.visual.type === 'source' ? `原视频 ${((scene.visual.sourceInMs ?? 0) / 1000).toFixed(1)}–${((scene.visual.sourceOutMs ?? 0) / 1000).toFixed(1)} 秒` : scene.visual.type === 'custom-html' ? '自定义 HTML 动效' : scene.visual.type === 'kinetic-text' && originalVideoDurationMs && scene.startMs >= originalVideoDurationMs ? '原视频结束后的补画面' : scene.visual.type === 'kinetic-text' && scene.visual.slide ? `知识图文 · ${slideLayoutLabels[scene.visual.slide.layout]}` : scene.visual.type === 'kinetic-text' ? '动态文字' : scene.visual.type}{index > 0 && scene.visual.assetId && scene.visual.assetId === plan.scenes[index - 1].visual.assetId &&
              (scene.visual.type === 'image' || scene.visual.sourceInMs === plan.scenes[index - 1].visual.sourceOutMs) ? ' · 延续上一画面' : ''}</small>{scene.visual.type === 'source' && scene.visual.sourceMatch && <small title={scene.visual.sourceMatch.reason}>选段依据：{scene.visual.sourceMatch.reason}</small>}</div>
            <div className="scene-card-actions">
              <button onClick={() => setCandidateSceneId(scene.id)} disabled={working || Boolean(replacingScene)}><RefreshCw size={13}/> 换画面</button>
              <button
                onClick={() => setEditingSlideSceneId(scene.id)}
                disabled={working || Boolean(replacingScene)}
                title={scene.visual.type === 'kinetic-text' ? '编辑本句的结构化图文卡片排版与内容' : '将本句切换为结构化图文卡片并编辑'}
              >
                <Pencil size={13}/> {scene.visual.type === 'kinetic-text' ? '编辑图文' : '改为图文卡'}
              </button>
              {scene.visual.type !== 'kinetic-text' && scene.visual.type !== 'custom-html' && <select aria-label="分镜运镜" className="scene-motion-select"
                value={scene.visual.motion} disabled={working || Boolean(replacingScene)}
                onChange={event => void updateSceneMotion(scene.id, event.target.value as EditPlan['scenes'][number]['visual']['motion'])}>
                <option value="none">无运镜</option>
                <option value="slow-zoom-in">缓慢推进</option>
                <option value="slow-zoom-out">缓慢拉远</option>
                <option value="pan-left">缓慢左移</option>
                <option value="pan-right">缓慢右移</option>
              </select>}
            </div>
          </article>;
        })}</div>
      </aside>}
    </main>

    {captionEditor && plan && <Modal title="编辑字幕分组" subtitle="用 | 分隔一起高亮的文字，例如：只要|三个步骤。保存后使用短语高亮。" close={() => { if (!captionBusy) setCaptionEditor(false); }} wide>
      <div className="caption-editor">{plan.captions.map(cue => <label key={cue.id}>
        <span>{compositionSeconds(cue.startMs)}–{compositionSeconds(cue.endMs)} 秒</span>
        <textarea rows={2} disabled={captionBusy || cue.text.includes('|')} value={captionEdits[cue.id] ?? captionAnnotation(cue)}
          onChange={event => setCaptionEdits(current => ({ ...current, [cue.id]: event.target.value }))}/>
        {cue.text.includes('|') && <small>这条字幕含 |，使用自动分组。</small>}
      </label>)}</div>
      {captionError && <p className="field-error" role="alert">{captionError}</p>}
      <button className="modal-primary" disabled={captionBusy} onClick={() => void applyCaptions(plan.captions.filter(cue => !cue.text.includes('|')).map(cue => ({ cueId: cue.id, text: captionEdits[cue.id] ?? captionAnnotation(cue) })))}>{captionBusy ? '正在更新字幕…' : '保存分组并更新预览'}</button>
    </Modal>}

    {candidateSceneId && plan && projectId && candidateStartIndex >= 0 && <ScenePicker key={`${projectId}-${candidateSceneId}`}
      projectId={projectId} scenes={plan.scenes.slice(candidateStartIndex, candidateStartIndex + 10)}
      playbackRate={compositionRate} onClose={() => setCandidateSceneId(undefined)}
      onOpenOnlineSettings={() => { setCandidateSceneId(undefined); openDialog('settings'); }} onAssetsChanged={refreshAssets}
      onApply={choice => replaceScene(candidateSceneId, choice)}/>}

    {editingSlideSceneId && plan && (() => {
      const idx = plan.scenes.findIndex(scene => scene.id === editingSlideSceneId);
      if (idx < 0) return null;
      const target = plan.scenes[idx];
      const autoSlide = () => deriveKnowledgeSlide(target.script, {
        index: idx,
        totalScenes: plan.scenes.length,
        keywords: target.visual.intent.keywords,
        storyKeywords: plan.input.storyKeywords
      });
      return <SlideEditorModal
        key={`${plan.id}-${target.id}-${plan.revision}`}
        sceneNumber={idx + 1}
        script={target.script}
        initialSlide={target.visual.slide ?? autoSlide()}
        autoSlide={autoSlide}
        busy={replacingScene === target.id}
        onClose={() => setEditingSlideSceneId(undefined)}
        onSave={slide => saveSceneSlide(target.id, slide)}
      />;
    })()}

    {cloneOpen && <Modal title="克隆音色" subtitle="用一段参考录音制作自己的旁白音色。" close={() => !cloneBusy && setCloneOpen(false)}>
      {optionalModels && !optionalModels.clone.installed ? <div className="settings-form">
        <p>{optionalModels.clone.downloadable ? '首次使用需准备音色克隆，下载完成后就可以选择录音。' : '当前版本缺少音色克隆所需的模型。'}</p>
        {optionalModelAction('clone', false)}
      </div> : <div className="settings-form">
        <label className="clone-field">音色名称<input value={cloneName} maxLength={60} onChange={event => setCloneName(event.target.value)} placeholder="例如：我的旁白"/></label>
        <label className="clone-field">参考音频<div><input readOnly value={cloneReference} placeholder="建议 5–20 秒清晰单人语音"/><button onClick={async () => { const selected = await api()?.chooseFile('audio'); if (selected) setCloneReference(selected); }}>选择音频</button></div></label>
        {cloneError && <p className="field-error" role="alert">{cloneError}</p>}
        <button className="modal-primary" disabled={cloneBusy || !cloneName.trim() || !cloneReference} onClick={createClone}>{cloneBusy ? '正在克隆…' : '创建并使用音色'}</button>
      </div>}
    </Modal>}

    {projectsOpen && <Modal title="历史工程" subtitle="切换既往成片、新建空白工程或清理历史缓存。" close={() => openDialog()} wide>
      <div className="projects-drawer">
        <div className="projects-toolbar">
          <button type="button" className="modal-primary" disabled={working || projectsBusy} onClick={() => void startNewProject()}>
            <Plus size={14}/> 新建空白工程
          </button>
          <button type="button" className="secondary-button" disabled={!canOpenDemo} onClick={() => void openDemo()}>
            <Play size={14}/> {demoBusy ? '正在打开…' : '打开免模型示例'}
          </button>
          {projectsList.length > 0 && !confirmClearHistory && <button type="button" className="secondary-button" disabled={working || projectsBusy || cacheBusy}
            onClick={() => setConfirmClearHistory(true)}>
            <Trash2 size={14}/> 清空全部历史
          </button>}
        </div>
        {demoError && <p role="alert" className="field-error">{demoError}</p>}
        {confirmClearHistory && <div className="projects-confirm">
          <span>清空全部 {projectsList.length} 个历史工程与渲染缓存？本地素材库与已导出成品不受影响。</span>
          <div>
            <button type="button" className="preset-delete-btn is-text" disabled={cacheBusy} onClick={() => void clearWorkspaceCache('history')}>确认清空</button>
            <button type="button" className="secondary-button" disabled={cacheBusy} onClick={() => setConfirmClearHistory(false)}>取消</button>
          </div>
        </div>}
        {projectsError && <p className="field-error" role="alert">{projectsError}</p>}
        {cacheNotice && <p role="status">{cacheNotice}</p>}
        {projectsList.length === 0 ? <p className="projects-empty">暂无历史工程。生成新视频后会自动保存在这里。</p>
          : <div className="projects-list">{projectsList.map(item => <article key={item.id} className={`project-row ${item.id === projectId ? 'is-current' : ''}`}>
            <div className="project-row-main">
              <b>{item.title}{item.id === projectId && <em>当前</em>}</b>
              <small>
                {resolvePackagingTemplate(item.templateId).name} · {item.aspectRatio} · {item.sceneCount} 个分镜 · R{item.revision} · {formatStorageSize(item.sizeBytes)} · {new Date(item.updatedAt).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })}
              </small>
            </div>
            <div className="project-row-actions">
              <button type="button" className="secondary-button" disabled={working || projectsBusy || item.id === projectId}
                onClick={() => void openHistoryProject(item.id)}>{item.id === projectId ? '已打开' : '打开'}</button>
              <button type="button" className="preset-delete-btn" title="删除工程" aria-label={`删除工程 ${item.title}`}
                disabled={working || projectsBusy} onClick={() => void deleteHistoryProject(item.id)}>
                <Trash2 size={14}/>
              </button>
            </div>
          </article>)}</div>}
      </div>
    </Modal>}

    {libraryView && <Modal title="素材库" subtitle={libraryView === 'audio' ? '导入音频后，回到背景音乐下拉框选择配乐' : '整理画面、图片与声音，两种创作模式都可以使用。'} close={() => openDialog()} wide workspace>
      <LibraryPanel initialTab={libraryView === 'online' ? 'online' : undefined} initialType={libraryView === 'audio' ? 'audio' : undefined} changed={refreshAssets} onOnlineSettings={() => openDialog('settings')}
        activeGroupId={active ? selectedGroup?.id : undefined}
        onUseGroup={active && !working ? groupId => { setAssetGroupId(groupId); setMoreOpen(true); } : undefined}
        useBgm={active && plan && preview && !working ? asset => { setBgmAsset(asset.id); openDialog(); } : undefined}/>
    </Modal>}

    {showSetup && <Modal title={modelSetup.state === 'setup' && !plan ? '欢迎使用帧舟' : '准备配音和字幕'} subtitle="本地配音和字幕模型约 4.8 GB，可选择存储位置和下载源。" close={closeSetup} closeDisabled={demoBusy} className="creation-settings setup-modal" workspace>
      <div className="settings-form">
        {!plan && api()?.openDemoProject && <div className="demo-invite">
          <div><b>先试剪一条 15 秒短片</b><small>自带旁白和字幕，可改图文、换模板、导出 MP4。</small></div>
          <button type="button" className="demo-open" disabled={!canOpenDemo} onClick={() => void openDemo()}>
            <Play size={14}/> {demoBusy ? '正在打开…' : '免下载体验'}
          </button>
        </div>}
        {demoError && <p className="field-error" role="alert">{demoError}</p>}
        <ModelProgress status={modelSetup}/>
        {modelStorage && <div className="storage-card">
          <div className="storage-row">
            <div>
              <b>模型保存位置</b>
              <small title={modelStorage.root}>{modelStorage.root}</small>
              <small>已占用 {formatStorageSize(modelStorage.usedBytes)}{modelStorage.freeBytes !== undefined ? ` · 当前盘可用 ${formatStorageSize(modelStorage.freeBytes)}` : ''}</small>
            </div>
            {modelStorage.canChange && <button className="secondary-button" disabled={storageBusy || working} onClick={() => void chooseModelStorage()}>
              <FolderOpen size={15}/> {storageBusy ? '正在迁移…' : modelStorage.usedBytes > 0 ? '一键迁移' : '更改位置'}
            </button>}
          </div>
          <label className="mirror-field">
            <span>下载源（网络慢可切换国内镜像）</span>
            <select value={modelStorage.mirror} disabled={storageBusy} onChange={event => void changeMirror(event.target.value as ModelDownloadMirror)}>
              {mirrorOptions.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
            </select>
          </label>
        </div>}
        {storageNotice && <p role="status">{storageNotice}</p>}
        {storageError && <p className="field-error" role="alert">{storageError}</p>}
        {modelImportError && <p className="field-error" role="alert">{modelImportError}</p>}
        <div className="model-actions">
          {modelSetup.state === 'setup' && <button className="modal-primary" disabled={modelImportPending || storageBusy} onClick={startBasicModels}><Download size={15}/> 开始下载</button>}
          {modelSetup.state === 'error' && <button className="modal-primary" disabled={modelImportPending || storageBusy} onClick={retryBasicModels}><RefreshCw size={15}/> 重试下载</button>}
          <button className={modelSetup.state === 'setup' || modelSetup.state === 'error' ? 'secondary-button' : 'modal-primary'} onClick={closeSetup}>{modelSetup.state === 'setup' ? '稍后再说' : modelSetup.state === 'error' ? '返回创作' : '后台继续'}</button>
          <button className="secondary-button" disabled={modelImportPending || storageBusy} onClick={() => void importLocalModels()}><FolderOpen size={15}/> 导入已有模型</button>
        </div>
        <p>老旧设备或显存有限？可在 <button className="text-action" onClick={() => { closeSetup(); openDialog('settings'); }}>创作设置</button> 接入 AudioCpp-Desktop / qwentts.cpp 等本地 TTS API，无需下载 4.5 GB 旁白模型。</p>
        <p>缺画面时，可在素材库用 <button className="text-action" onClick={openOnlineLibrary}>在线素材</button> 补充。</p>
      </div>
    </Modal>}

    {settingsOpen && <Modal title="创作设置" subtitle="配音、字幕和智能选段都在本机处理。" close={() => openDialog()} className="creation-settings" workspace>
      <div className="settings-form">
        <div className="settings-section-title">本地 AI 能力</div>
        <div className="feature-grid">
          <Feature title="自动配音和字幕" description="把文案读成旁白，让字幕跟着声音走。"
            status={usingExternalTts ? '使用外部 TTS API' : modelsPending ? modelSetupLabel : status.state === 'idle' ? '已就绪' : '待配置'} ready={usingExternalTts || (!modelsPending && status.state === 'idle')}>
            {modelsPending && !usingExternalTts && <div className="model-actions">
              <button className="secondary-button" onClick={() => { openDialog(); setSetupRequested(true); }}>{modelSetup.state === 'setup' ? '选择位置并下载' : '查看进度'}</button>
            </div>}
          </Feature>
          <Feature title="智能分镜、原片选段与 AI 识图" description="根据文案规划画面、理解长原片片段，并为实拍素材自动生成画面描述与标签。"
            status={usingExternalVision ? '外部 VLM 已启用' : usingExternalLlm ? '外部 LLM（仅文本）' : sourceAnalysisReady ? '已启用' : sceneConfigured ? '仅文案分镜' : optionalModels?.scene.installed ? '已关闭' : '可选'} ready={usingExternalLlm || sourceAnalysisReady}>
            {!usingExternalVision && optionalModelAction('scene', sourceAnalysisReady)}
          </Feature>
          <Feature title="按意思找本地素材" description="自动选素材和换画面时，搜「上班路上」也能找到标着「通勤」的片段。"
            status={semanticConfigured ? '已启用' : optionalModels?.search.installed ? '已关闭' : '可选'} ready={semanticConfigured}>
            {optionalModelAction('search', semanticConfigured)}
          </Feature>
          <Feature title="克隆自己的声音" description="用一段参考录音制作专属旁白音色。"
            status={optionalModels?.clone.installed ? '已就绪' : '可选'} ready={optionalModels?.clone.installed}>
            {optionalModelAction('clone', Boolean(optionalModels?.clone.installed))}
          </Feature>
        </div>

        <div className="settings-section-title">存储与外部引擎</div>
        {modelStorage && <Feature title="模型存储与国内下载源" description="可自定义非系统盘保存位置、一键迁移已有模型，并切换 HF-Mirror 或魔搭社区加速下载。"
          status={modelStorage.mirror === 'modelscope' ? '魔搭镜像' : modelStorage.mirror === 'hf-mirror' ? 'HF-Mirror' : '官方源'} ready>
          <div className="storage-card">
            <div className="storage-row">
              <div>
                <b>当前模型目录</b>
                <small className="storage-path" title={modelStorage.root}>{modelStorage.root}</small>
                <small>已占用 {formatStorageSize(modelStorage.usedBytes)}{modelStorage.freeBytes !== undefined ? ` · 当前盘可用 ${formatStorageSize(modelStorage.freeBytes)}` : ''}</small>
              </div>
            </div>
            <label className="mirror-field">
              <span>下载源选择</span>
              <select value={modelStorage.mirror} disabled={storageBusy} onChange={event => void changeMirror(event.target.value as ModelDownloadMirror)}>
                {mirrorOptions.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
              </select>
            </label>
            <div className="model-actions">
              {modelStorage.canChange && <button className="secondary-button" disabled={storageBusy || working} onClick={() => void chooseModelStorage()}>
                <FolderOpen size={15}/> {storageBusy ? '正在迁移模型…' : modelStorage.usedBytes > 0 ? '更改位置 / 一键迁移' : '自定义下载位置'}
              </button>}
              <button className="secondary-button" disabled={storageBusy} onClick={() => void api()?.openModelStorage()}>打开模型目录</button>
              {modelSetup && modelSetup.state !== 'bundled' && <button className="text-action" disabled={modelImportPending || storageBusy} onClick={() => void importLocalModels()}>导入已有模型</button>}
            </div>
            {storageNotice && <p role="status">{storageNotice}</p>}
            {storageError && <p className="field-error" role="alert">{storageError}</p>}
            {modelImportError && <p className="field-error" role="alert">{modelImportError}</p>}
            {modelImportNotice && <p role="status">{modelImportNotice}</p>}
          </div>
        </Feature>}
        {cacheInfo && <Feature title="历史工程与临时缓存清理" description="清理过往预览副本、导出临时目录与历史工程（不影响本地素材库、模型与已导出的成品文件）。"
          status={`${cacheInfo.projectCount} 个工程 · ${formatStorageSize(cacheInfo.totalBytes)}`} ready>
          <div className="storage-card">
            <div className="storage-row">
              <div>
                <b>工作区存储占用</b>
                <small>文案工程 {formatStorageSize(cacheInfo.projectsBytes)} · 临时分析/旁白缓存 {formatStorageSize(cacheInfo.cacheBytes)} · 口播工程 {formatStorageSize(cacheInfo.talkProjectsBytes)}</small>
              </div>
            </div>
            <div className="model-actions">
              <button type="button" className="secondary-button" disabled={cacheBusy || working} onClick={() => void clearWorkspaceCache('temp')}>
                {cacheBusy ? '正在清理…' : '一键清理临时缓存'}
              </button>
              {!confirmClearHistory ? <button type="button" className="secondary-button" disabled={cacheBusy || working || cacheInfo.projectCount === 0}
                onClick={() => setConfirmClearHistory(true)}>
                <Trash2 size={14}/> 清空全部历史工程
              </button> : <>
                <button type="button" className="preset-delete-btn is-text" disabled={cacheBusy || working} onClick={() => void clearWorkspaceCache('history')}>确认清空历史</button>
                <button type="button" className="secondary-button" disabled={cacheBusy} onClick={() => setConfirmClearHistory(false)}>取消</button>
              </>}
            </div>
            {cacheNotice && <p role="status">{cacheNotice}</p>}
            {cacheError && <p className="field-error" role="alert">{cacheError}</p>}
          </div>
        </Feature>}
        <Feature title="成片字体库（免费商用 OFL + 本地导入）" description="文案成片与口播精剪共用。不膨胀安装包，可按需一键下载免费商用开源中文字体，或导入本机 TTF / OTF / WOFF2。"
          status={`已装 ${fonts.filter(item => item.category !== 'preset' && item.installed).length} 款`} ready={fonts.some(item => item.category !== 'preset' && item.installed)}>
          <div className="font-manager">
            <div className="font-manager-list">
              {fonts.filter(item => item.category === 'ofl').map(item => (
                <div key={item.id} className="font-manager-row">
                  <div className="font-manager-info">
                    <b>{item.name} <em>{item.sizeHint}</em></b>
                    <small>{item.description}</small>
                  </div>
                  <div className="font-manager-actions">
                    {item.installed ? (
                      <>
                        <span className="font-installed-tag">已安装</span>
                        <button type="button" className="secondary-button" disabled={Boolean(fontBusyId)} onClick={() => void removeFontItem(item.id)}>卸载</button>
                      </>
                    ) : (
                      <button type="button" className="modal-primary" disabled={Boolean(fontBusyId)} onClick={() => void downloadOflFont(item.id)}>
                        {fontBusyId === item.id ? '正在下载…' : '一键下载'}
                      </button>
                    )}
                  </div>
                </div>
              ))}
              {fonts.filter(item => item.category === 'custom').map(item => (
                <div key={item.id} className="font-manager-row is-custom">
                  <div className="font-manager-info">
                    <b>{item.name} <em>本地</em></b>
                    <small>{item.description}</small>
                  </div>
                  <div className="font-manager-actions">
                    <button type="button" className="secondary-button" disabled={Boolean(fontBusyId)} onClick={() => void removeFontItem(item.id)}>删除</button>
                  </div>
                </div>
              ))}
            </div>
            <div className="model-actions">
              <button type="button" className="secondary-button" disabled={Boolean(fontBusyId)} onClick={() => void importCustomFont()}>
                {fontBusyId === 'import' ? '正在导入…' : '导入本地字体（TTF / OTF / WOFF2）'}
              </button>
            </div>
            {fontNotice && <p role="status">{fontNotice}</p>}
            {fontError && <p className="field-error" role="alert">{fontError}</p>}
          </div>
        </Feature>
        <Feature title="本地 / 外部 TTS API（轻量设备推荐）" description="兼容 AudioCpp-Desktop、qwentts.cpp（tts-server）等 OpenAI /v1/audio/speech 接口。CPU 或 2–4 GB 显存设备可流畅运行，启用后无需下载 4.5 GB 内置旁白模型。"
          status={usingExternalTts ? '已启用' : '可选'} ready={usingExternalTts}>
          <div className="external-tts-form">
            <label className="inline-toggle">
              <input type="checkbox" checked={extEnabled} disabled={extBusy} onChange={event => {
                const checked = event.target.checked;
                setExtEnabled(checked);
                if (!checked && usingExternalTts) void saveExternalTts(false);
              }}/>
              <span>启用外部 OpenAI 兼容 TTS API 替代内置配音</span>
            </label>
            {(extEnabled || usingExternalTts) && <>
              <div className="external-tts-grid">
                <label><span>API 地址</span><input value={extBaseUrl} disabled={extBusy} onChange={event => setExtBaseUrl(event.target.value)} placeholder="http://127.0.0.1:8080/v1"/></label>
                <label><span>模型 ID</span><input list="ext-tts-models" value={extModel} disabled={extBusy} onChange={event => setExtModel(event.target.value)} placeholder="qwen3-tts"/>
                  <datalist id="ext-tts-models">{extModels.map(item => <option key={item} value={item}/>)}</datalist>
                </label>
                <label><span>音色名称</span><input list="ext-tts-voices" value={extVoice} disabled={extBusy} onChange={event => setExtVoice(event.target.value)} placeholder="default"/>
                  <datalist id="ext-tts-voices">{extVoices.map(item => <option key={item} value={item}/>)}</datalist>
                </label>
                <label><span>API Key（本地服务留空）</span><input type="password" value={extApiKey} disabled={extBusy} onChange={event => { setExtApiKey(event.target.value); setExtClearKey(false); }} placeholder={externalTts?.hasApiKey ? '已保存，留空保持不变' : '可选'}/></label>
              </div>
              {externalTts?.hasApiKey && <label className="inline-toggle">
                <input type="checkbox" checked={extClearKey} disabled={extBusy} onChange={event => setExtClearKey(event.target.checked)}/>
                <span>清除已保存的 API Key</span>
              </label>}
              <div className="model-actions">
                <button className="secondary-button" disabled={extBusy || !extBaseUrl.trim()} onClick={() => void testExternalTts()}>测试连接并获取音色</button>
                <button className="modal-primary" disabled={extBusy} onClick={() => void saveExternalTts()}>保存 TTS 配置</button>
              </div>
            </>}
            {extNotice && <p role="status">{extNotice}</p>}
            {extError && <p className="field-error" role="alert">{extError}</p>}
          </div>
        </Feature>
        <Feature title="外部 OpenAI 兼容 LLM / VLM API（分镜与 AI 识图加速）" description="兼容 Ollama、LM Studio、通义千问 VL、DeepSeek 等 /v1/chat/completions 接口。老旧 CPU 也能秒级跑通智能分镜、发布文案与实拍素材四宫格 AI 识图。"
          status={usingExternalVision ? '已启用 · 含识图' : usingExternalLlm ? '已启用 · 仅文本' : '可选'} ready={usingExternalLlm}>
          <div className="external-tts-form">
            <label className="inline-toggle">
              <input type="checkbox" checked={llmEnabled} disabled={llmBusy} onChange={event => {
                const checked = event.target.checked;
                setLlmEnabled(checked);
                if (!checked && usingExternalLlm) void saveExternalLlm(false);
              }}/>
              <span>启用外部 OpenAI 兼容 LLM / VLM API</span>
            </label>
            {(llmEnabled || usingExternalLlm) && <>
              <div className="llm-presets" role="group" aria-label="常用接口快捷填充">
                {llmPresets.map(preset => <button type="button" key={preset.label} className="llm-preset-pill" disabled={llmBusy}
                  onClick={() => {
                    setLlmBaseUrl(preset.baseUrl);
                    setLlmModel(preset.model);
                    setLlmVisionModel(preset.visionModel);
                    setLlmVisionEnabled(preset.visionEnabled);
                    setLlmNotice(''); setLlmError('');
                  }}>{preset.label}</button>)}
              </div>
              <div className="external-tts-grid">
                <label><span>API 地址</span><input value={llmBaseUrl} disabled={llmBusy} onChange={event => setLlmBaseUrl(event.target.value)} placeholder="http://127.0.0.1:11434/v1"/></label>
                <label><span>主模型 ID</span><input list="ext-llm-models" value={llmModel} disabled={llmBusy} onChange={event => setLlmModel(event.target.value)} placeholder="qwen2.5vl:7b"/>
                  <datalist id="ext-llm-models">{llmModels.map(item => <option key={item} value={item}/>)}</datalist>
                </label>
                <label><span>识图模型 ID（可选，留空同主模型）</span><input list="ext-llm-models" value={llmVisionModel} disabled={llmBusy} onChange={event => setLlmVisionModel(event.target.value)} placeholder="例如 qwen-vl-plus"/></label>
                <label><span>API Key（本地服务留空）</span><input type="password" value={llmApiKey} disabled={llmBusy} onChange={event => { setLlmApiKey(event.target.value); setLlmClearKey(false); }} placeholder={externalLlm?.hasApiKey ? '已保存，留空保持不变' : '可选'}/></label>
              </div>
              <label className="inline-toggle">
                <input type="checkbox" checked={llmVisionEnabled} disabled={llmBusy} onChange={event => setLlmVisionEnabled(event.target.checked)}/>
                <span>开启多模态识图（用于素材库 AI 识图与长原片理解）</span>
              </label>
              <label className="inline-toggle">
                <input type="checkbox" checked={llmAutoTag} disabled={llmBusy} onChange={event => setLlmAutoTag(event.target.checked)}/>
                <span>导入实拍文件夹后自动在后台执行 AI 识图（结果按文件指纹永久缓存）</span>
              </label>
              {externalLlm?.hasApiKey && <label className="inline-toggle">
                <input type="checkbox" checked={llmClearKey} disabled={llmBusy} onChange={event => setLlmClearKey(event.target.checked)}/>
                <span>清除已保存的 API Key</span>
              </label>}
              <div className="model-actions">
                <button className="secondary-button" disabled={llmBusy || !llmBaseUrl.trim()} onClick={() => void testExternalLlm()}>测试连接并获取模型</button>
                <button className="modal-primary" disabled={llmBusy || !llmBaseUrl.trim() || !llmModel.trim()} onClick={() => void saveExternalLlm()}>保存 LLM 配置</button>
              </div>
            </>}
            {llmNotice && <p role="status">{llmNotice}</p>}
            {llmError && <p className="field-error" role="alert">{llmError}</p>}
          </div>
        </Feature>

        <div className="settings-section-title">在线素材来源</div>
        <Feature title="在线补画面" description="本地素材不足时，按下方顺序搜索符合条件的在线来源。"
          status="支持无 Key 搜索" ready>
          <OnlineSourceSettings/>
        </Feature>
        <details className="advanced-settings">
          <summary>高级设置 · 手动指定模型</summary>
          <div className="settings-form">
            <PathField label="旁白引擎文件" value={enginePath} placeholder="qwen_tts.exe 或 WSL 可执行文件" choose={async () => { const selected = await api()?.chooseFile('engine'); if (selected) setEnginePath(selected); }}/>
            <PathField label="旁白模型目录" value={modelDir} placeholder="qwen3-tts-1.7b-customvoice" choose={async () => { const selected = await api()?.chooseFile('model'); if (selected) setModelDir(selected); }}/>
            <p role="status">{engineNotice || (modelsPending ? modelSetupLabel : status.message)}</p>
            <div className="model-actions"><button className="secondary-button" onClick={configure}>保存并检测旁白</button></div>
            <PathField label="分镜模型文件" value={sceneModelPath} placeholder="选择本地 .gguf 模型文件" choose={async () => { const selected = await api()?.chooseFile('scene-model'); if (selected) setSceneModelPath(selected); }}/>
            {sceneModelNotice && <p role="status">{sceneModelNotice}</p>}
            <div className="model-actions">
              <button className="secondary-button" disabled={!sceneModelPath || working || optionalRequests.scene} onClick={() => void configureSceneModel()}>保存分镜模型</button>
              {sceneConfigured && <button className="text-action" disabled={working || optionalRequests.scene} onClick={() => void configureSceneModel('')}>关闭智能分镜</button>}
            </div>
            <PathField label="本地搜索运行程序" value={semanticEnginePath} placeholder="选择 llama-server.exe" choose={async () => { const selected = await api()?.chooseFile('semantic-engine'); if (selected) setSemanticEnginePath(selected); }}/>
            <PathField label="本地搜索模型文件" value={semanticModelPath} placeholder="选择本地 .gguf 模型文件" choose={async () => { const selected = await api()?.chooseFile('semantic-model'); if (selected) setSemanticModelPath(selected); }}/>
            {semanticNotice && <p role="status">{semanticNotice}</p>}
            <div className="model-actions">
              <button className="secondary-button" disabled={!semanticEnginePath || !semanticModelPath || optionalRequests.search} onClick={() => void configureSemantic()}>保存搜索模型</button>
              {semanticConfigured && <button className="text-action" disabled={optionalRequests.search} onClick={() => void configureSemantic('', '')}>切回关键词搜索</button>}
            </div>
          </div>
        </details>
      </div>
    </Modal>}
  </div>;
}

function Feature({ title, description, status, ready, children }: {
  title: string; description: string; status: string; ready?: boolean; children?: React.ReactNode;
}) {
  return <section className="creation-feature">
    <header><h3>{title}</h3><span className={ready ? 'feature-ready' : undefined}>{status}</span></header>
    <p>{description}</p>
    {children}
  </section>;
}

function PathField({ label, value, placeholder, choose }: { label: string; value: string; placeholder: string; choose: () => void }) {
  return <label className="path-field"><span>{label}</span><div><input readOnly value={value} placeholder={placeholder}/><button onClick={choose}><FolderOpen size={15}/> 浏览</button></div></label>;
}
