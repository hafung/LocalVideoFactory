import '@hyperframes/player';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { HyperframesPlayer } from '@hyperframes/player';
import {
  Check,
  Film,
  FolderOpen,
  ImagePlus,
  Loader2,
  Play,
  RefreshCw,
  RotateCcw,
  Scissors,
  SlidersHorizontal,
  Sparkles,
  Square,
  Trash2,
  Undo2,
  Upload,
  Wand2,
  X
} from 'lucide-react';
import { TalkVoiceEnhancement } from './TalkVoiceEnhancement';
import { TalkHighlightsPanel } from './TalkHighlightsPanel';
import { TalkFramingPanel } from './TalkFramingPanel';
import { PublishPanel } from './PublishPanel';
import { SeamlessPreviewPlayer } from './SeamlessPreviewPlayer';
import {
  defaultTalkFraming,
  mergeTalkRanges,
  talkDuration,
  talkTimeAt,
  talkTimeline,
  type TalkCut,
  type TalkCutKind,
  type TalkPolishMode,
  type TalkProject,
  type TalkResult,
  type TalkProgress,
  type TalkUpdate,
  type TalkExportProgress,
  type TalkOverlay,
  type TalkCaptionSettings
} from '../shared/talking-head';
import type { MediaAsset } from '../shared/library';
import type { VideoFontItem } from '../shared/fonts';
import type { PublishDraft } from '../shared/publishing';

const desktop = () => window.voxweave;
const api = () => desktop()?.talkingHead;
const messageOf = (error: unknown) => error instanceof Error ? error.message : String(error);
const seconds = (time: number) => `${(time / 1000).toFixed(2)} 秒`;
const clock = (ms: number) => {
  const totalSec = Math.max(0, ms / 1000);
  const mins = Math.floor(totalSec / 60);
  const secs = (totalSec % 60).toFixed(1).padStart(4, '0');
  return mins > 0 ? `${mins}:${secs}` : `${secs}s`;
};
const nonLexicalOnly = /^[\p{P}\p{S}\s]+$/u;
const strengthNames: Record<TalkProject['strength'], string> = { light: '轻度', natural: '自然', tight: '紧凑' };
const revealNames = { sentence: '整句出现', character: '逐字出现', phrase: '逐词组出现' };
const polishModes: Array<{ id: TalkPolishMode; title: string; desc: string; recommended?: boolean }> = [
  { id: 'smooth', title: '顺畅自然', desc: '只去卡壳重说和多余口头语，保留完整表达' },
  { id: 'concise', title: '干货精简', desc: '删啰嗦铺垫与重复表述，节奏更紧凑', recommended: true },
  { id: 'highlight', title: '极致浓缩', desc: '只保留核心观点与关键论据，大幅提速' }
];
const cutKindMeta: Record<TalkCutKind, { label: string; short: string; tone: string }> = {
  pause: { label: '长停顿', short: '停顿', tone: 'pause' },
  filler: { label: '口头语', short: '口头语', tone: 'filler' },
  restart: { label: '卡壳重说', short: '重说', tone: 'restart' },
  redundant: { label: '啰嗦重复', short: '啰嗦', tone: 'redundant' },
  offtopic: { label: '铺垫偏题', short: '铺垫', tone: 'offtopic' },
  manual: { label: '手动剪除', short: '已剪除', tone: 'manual' }
};
const formatSavedDuration = (ms: number) => ms >= 60_000
  ? `${Math.floor(ms / 60_000)} 分 ${((ms % 60_000) / 1000).toFixed(1)} 秒`
  : `${(ms / 1000).toFixed(1)} 秒`;
const overlayTypeLabels: Record<TalkOverlay['type'], string> = {
  callout: '重点卡片',
  whiteboard: '手绘图解',
  image: '图片贴图',
  video: 'B-roll 视频'
};
const overlayCorners: Array<{ id: TalkOverlay['position']; label: string }> = [
  { id: 'top-left', label: '左上' },
  { id: 'top-right', label: '右上' },
  { id: 'bottom-left', label: '左下' },
  { id: 'bottom-right', label: '右下' }
];

export function TalkingHead({ active, assets, fonts, dialogOpen, openLibrary, openAudioLibrary, openSettings }: {
  active: boolean; assets: MediaAsset[]; fonts: VideoFontItem[]; dialogOpen: boolean; openLibrary: () => void; openAudioLibrary: () => void; openSettings: () => void;
}) {
  const [result, setResult] = useState<TalkResult>();
  const project = result?.project;
  const [status, setStatus] = useState({ ready: false, message: '正在检测口播资源…' });
  const [sourcePath, setSourcePath] = useState('');
  const [strength, setStrength] = useState<TalkProject['strength']>('natural');
  const [job, setJob] = useState<string>();
  const [progress, setProgress] = useState<TalkProgress>();
  const [busy, setBusy] = useState(false);
  const [autoSaving, setAutoSaving] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [exportJob, setExportJob] = useState<string>();
  const [exportProgress, setExportProgress] = useState<TalkExportProgress>();
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [captionFilter, setCaptionFilter] = useState<'all' | 'removed' | 'overlays'>('all');
  const [polishOpen, setPolishOpen] = useState(false);
  const [polishMode, setPolishMode] = useState<TalkPolishMode>('concise');
  const [polishGoal, setPolishGoal] = useState('');
  const [polishBusy, setPolishBusy] = useState(false);
  const [polishError, setPolishError] = useState('');
  const [aiEngineInfo, setAiEngineInfo] = useState<{ kind: 'external' | 'local' | 'none'; label: string }>({ kind: 'none', label: '检测模型…' });
  const [cutsModalOpen, setCutsModalOpen] = useState(false);
  const [cutsFilter, setCutsFilter] = useState<'all' | 'pause' | 'content'>('all');
  const [highlightsOpen, setHighlightsOpen] = useState(false);
  const [highlightBusy, setHighlightBusy] = useState(false);
  const [manualStart, setManualStart] = useState('0');
  const [manualEnd, setManualEnd] = useState('');
  const [sourcePreview, setSourcePreview] = useState<{ startMs: number; endMs: number; label: string }>();
  const [overlayModalCueId, setOverlayModalCueId] = useState<string>();
  const [overlayType, setOverlayType] = useState<TalkOverlay['type']>('callout');
  const [overlayText, setOverlayText] = useState('');
  const [overlayAsset, setOverlayAsset] = useState('');
  const [overlayLayout, setOverlayLayout] = useState<TalkOverlay['layout']>('pip');
  const [overlayPosition, setOverlayPosition] = useState<TalkOverlay['position']>('top-right');
  const [overlayScale, setOverlayScale] = useState(40);
  const [cueQuery, setCueQuery] = useState('');
  const [voiceVolumeDraft, setVoiceVolumeDraft] = useState(1);
  const [optimistic, setOptimistic] = useState<{
    captions?: TalkCaptionSettings;
    framing?: TalkProject['framing'];
    playbackRate?: number;
    audio?: TalkProject['audio'];
  }>({});

  const playerRef = useRef<HyperframesPlayer | null>(null);
  const sourceRef = useRef<HTMLVideoElement>(null);
  const jobRef = useRef<string | undefined>(undefined);
  const exportRef = useRef<string | undefined>(undefined);
  const generationReceived = useRef(false);
  const finishedJobs = useRef(new Set<string>());
  const finishedExports = useRef(new Set<string>());
  const resumeRequest = useRef<Promise<TalkResult | null> | undefined>(undefined);
  const projectRef = useRef<TalkProject | undefined>(undefined);
  const optimisticRef = useRef(optimistic);
  const draftsRef = useRef<Record<string, string>>({});
  const debounceTimerRef = useRef<number | undefined>(undefined);
  const inFlightRef = useRef(false);
  const queuedCountRef = useRef(0);
  const activeMutationRef = useRef<Promise<unknown>>(Promise.resolve());
  const pendingFlushRef = useRef(false);

  projectRef.current = project;
  optimisticRef.current = optimistic;
  draftsRef.current = drafts;

  const heavyBusy = Boolean(job) || Boolean(exportJob) || highlightBusy || polishBusy;
  const pending = heavyBusy || busy;
  const displayCaptions = optimistic.captions ?? project?.captions;
  const displayAudio = optimistic.audio ?? project?.audio;
  const framing = optimistic.framing ?? project?.framing ?? defaultTalkFraming;
  const displayPlaybackRate = optimistic.playbackRate ?? project?.playbackRate ?? 1;

  const accept = useCallback((next: TalkResult, clearDrafts = true) => {
    setResult(next);
    projectRef.current = next.project;
    if (queuedCountRef.current <= 1) {
      setOptimistic({});
      optimisticRef.current = {};
      setStrength(next.project.strength);
      setVoiceVolumeDraft(next.project.audio.voiceVolume);
    }
    if (clearDrafts) {
      setDrafts({});
      draftsRef.current = {};
    }
  }, []);

  async function refreshStatus() {
    try { setStatus(await api()?.status() ?? { ready: false, message: '请在帧舟桌面应用中使用口播精剪。' }); }
    catch (err) { setStatus({ ready: false, message: messageOf(err) }); }
  }

  const flushDrafts = useCallback(async (): Promise<boolean> => {
    if (debounceTimerRef.current) {
      window.clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = undefined;
    }
    const talk = api();
    const currentProject = projectRef.current;
    const entries = Object.entries(draftsRef.current);
    if (!talk || !currentProject || entries.length === 0) return true;
    if (inFlightRef.current || jobRef.current || exportRef.current) {
      pendingFlushRef.current = true;
      return false;
    }

    const snapshot: Record<string, string> = Object.fromEntries(entries);
    const edits = entries.map(([cueId, text]) => ({ cueId, text }));
    inFlightRef.current = true;
    pendingFlushRef.current = false;
    setAutoSaving(true);
    setError('');
    const runFlush = (async () => {
      try {
        const next = await talk.update(currentProject.id, { revision: currentProject.revision, edits });
        accept(next, false);
        setDrafts(previous => {
          const remaining: Record<string, string> = {};
          for (const [id, value] of Object.entries(previous)) {
            if (snapshot[id] !== value) remaining[id] = value;
          }
          draftsRef.current = remaining;
          return remaining;
        });
        return true;
      } catch (err) {
        setError(messageOf(err));
        return false;
      } finally {
        inFlightRef.current = false;
        setAutoSaving(false);
        if (pendingFlushRef.current || Object.keys(draftsRef.current).length > 0) {
          pendingFlushRef.current = false;
          debounceTimerRef.current = window.setTimeout(() => { void flushDrafts(); }, 300);
        }
      }
    })();
    activeMutationRef.current = runFlush;
    return runFlush;
  }, [accept]);

  function scheduleCueEdit(cueId: string, originalCueText: string, nextText: string) {
    setDrafts(previous => {
      const next = { ...previous };
      if (nextText === originalCueText) delete next[cueId];
      else next[cueId] = nextText;
      draftsRef.current = next;
      return next;
    });
    if (debounceTimerRef.current) window.clearTimeout(debounceTimerRef.current);
    debounceTimerRef.current = window.setTimeout(() => { void flushDrafts(); }, 650);
  }

  useEffect(() => () => {
    if (debounceTimerRef.current) window.clearTimeout(debounceTimerRef.current);
  }, []);

  useEffect(() => {
    const talk = api();
    if (!talk) { void refreshStatus(); return; }
    let mounted = true;
    void refreshStatus();
    const unsubscribe = talk.onProgress(event => {
      generationReceived.current = true;
      if (jobRef.current && jobRef.current !== event.jobId) return;
      setProgress(event);
      if (event.result) { accept(event.result); setSourcePath(''); setNotice('口播已就绪：长停顿已自动处理，可用右侧「AI 精剪」进一步去啰嗦与口误。'); }
      if (['complete', 'cancelled', 'error'].includes(event.phase)) {
        finishedJobs.current.add(event.jobId);
        jobRef.current = undefined; setJob(undefined); setBusy(false);
        if (event.phase === 'error') setError(event.message);
      }
    });
    const unsubscribeExport = talk.onExportProgress(event => {
      if (exportRef.current && exportRef.current !== event.jobId) return;
      setExportProgress(event);
      if (['complete', 'cancelled', 'error'].includes(event.phase)) {
        finishedExports.current.add(event.jobId);
        exportRef.current = undefined; setExportJob(undefined); setBusy(false);
      }
    });
    setBusy(true);
    resumeRequest.current ??= talk.resume();
    void resumeRequest.current.then(last => { if (mounted && last && !generationReceived.current) accept(last); })
      .catch(err => { if (mounted) setError(`口播工程恢复失败：${messageOf(err)}`); })
      .finally(() => { if (mounted) setBusy(false); });
    return () => { mounted = false; unsubscribe(); unsubscribeExport(); };
  }, [accept]);

  useEffect(() => {
    if (!active) return;
    void refreshStatus();
  }, [active]);
  useEffect(() => {
    if (!active || (!polishOpen && dialogOpen)) return;
    let mounted = true;
    const bridge = desktop();
    if (!bridge?.externalLlmStatus && !bridge?.sceneModelStatus) return;
    void Promise.all([
      bridge.externalLlmStatus?.().catch(() => undefined),
      bridge.sceneModelStatus?.().catch(() => undefined)
    ]).then(([external, local]) => {
      if (!mounted) return;
      if (external?.enabled && external.model?.trim()) {
        setAiEngineInfo({ kind: 'external', label: `外部 LLM · ${external.model.trim()}` });
      } else if (local?.configured) {
        const name = local.modelPath ? local.modelPath.split(/[\\/]/u).at(-1)?.replace(/\.gguf$/iu, '') : '本地模型';
        setAiEngineInfo({ kind: 'local', label: `本地模型 · ${name || 'Qwen'}` });
      } else {
        setAiEngineInfo({ kind: 'none', label: '未配置 LLM 模型' });
      }
    });
    return () => { mounted = false; };
  }, [active, polishOpen, dialogOpen]);
  useEffect(() => desktop()?.onModelSetupProgress?.(value => {
    if (value.state === 'ready' || value.state === 'error') void refreshStatus();
  }), []);
  useEffect(() => {
    if (!active) { playerRef.current?.pause(); sourceRef.current?.pause(); }
  }, [active]);
  useEffect(() => {
    const video = sourceRef.current;
    if (!video || !sourcePreview) return;
    const seek = () => { video.currentTime = sourcePreview.startMs / 1000; };
    if (video.readyState >= 1) seek(); else video.addEventListener('loadedmetadata', seek, { once: true });
    return () => video.removeEventListener('loadedmetadata', seek);
  }, [sourcePreview, result?.preview.sourceUrl]);

  useEffect(() => {
    if (!active || dialogOpen || (!sourcePreview && !overlayModalCueId && !highlightsOpen && !cutsModalOpen && !polishOpen)) return;
    const keydown = (event: KeyboardEvent) => {
      if (event.isComposing || event.key !== 'Escape') return;
      if (sourcePreview) { sourceRef.current?.pause(); setSourcePreview(undefined); return; }
      if (overlayModalCueId && !busy) { setOverlayModalCueId(undefined); return; }
      if (cutsModalOpen && !busy) { setCutsModalOpen(false); return; }
      if (highlightsOpen && !highlightBusy) { setHighlightsOpen(false); return; }
      if (polishOpen && !polishBusy) { setPolishOpen(false); }
    };
    document.addEventListener('keydown', keydown);
    return () => document.removeEventListener('keydown', keydown);
  }, [active, dialogOpen, sourcePreview, overlayModalCueId, cutsModalOpen, highlightsOpen, polishOpen, busy, highlightBusy, polishBusy]);

  async function chooseSource() {
    setError('');
    try { const file = await desktop()?.chooseFile('video'); if (file) setSourcePath(file); }
    catch (err) { setError(messageOf(err)); }
  }

  async function create() {
    if (!api() || !sourcePath) return;
    setBusy(true); setError(''); setNotice(''); setExportProgress(undefined); generationReceived.current = false;
    try {
      const next = await api()!.create({ sourcePath, strength });
      if (!finishedJobs.current.has(next.jobId)) {
        jobRef.current = next.jobId; setJob(next.jobId);
      }
    } catch (err) { setError(messageOf(err)); setBusy(false); }
  }

  function update(change: Omit<TalkUpdate, 'revision'>, saveDrafts = true): Promise<boolean> {
    if (!projectRef.current || !api() || heavyBusy) return Promise.resolve(false);
    if (debounceTimerRef.current) {
      window.clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = undefined;
    }
    queuedCountRef.current++;
    setBusy(true);
    setError('');
    setNotice('');

    const runUpdate = activeMutationRef.current.catch(() => undefined).then(async () => {
      if (!projectRef.current || jobRef.current || exportRef.current) return false;
      inFlightRef.current = true;
      try {
        const current = projectRef.current;
        const snapshot = saveDrafts ? { ...draftsRef.current } : {};
        const edits = Object.entries(snapshot).map(([cueId, text]) => ({ cueId, text }));
        const next = await api()!.update(current.id, {
          revision: current.revision,
          ...(edits.length ? { edits } : {}),
          ...change
        });
        accept(next, false);
        if (saveDrafts && edits.length) {
          setDrafts(previous => {
            const remaining: Record<string, string> = {};
            for (const [id, value] of Object.entries(previous)) {
              if (snapshot[id] !== value) remaining[id] = value;
            }
            draftsRef.current = remaining;
            return remaining;
          });
        }
        return true;
      } catch (err) {
        setError(messageOf(err));
        setOptimistic({});
        optimisticRef.current = {};
        return false;
      } finally {
        inFlightRef.current = false;
        queuedCountRef.current = Math.max(0, queuedCountRef.current - 1);
        if (queuedCountRef.current === 0) {
          setBusy(false);
          if (Object.keys(draftsRef.current).length > 0) {
            debounceTimerRef.current = window.setTimeout(() => { void flushDrafts(); }, 300);
          }
        }
      }
    });
    activeMutationRef.current = runUpdate;
    return runUpdate;
  }

  function patchCaptions(partial: Partial<TalkCaptionSettings>) {
    const base = optimisticRef.current.captions ?? projectRef.current?.captions;
    if (!base) return;
    const next: TalkCaptionSettings = { ...base, ...partial };
    setOptimistic(cur => ({ ...cur, captions: next }));
    optimisticRef.current = { ...optimisticRef.current, captions: next };
    void update({ captions: next });
  }

  function patchAudio(partial: Partial<TalkProject['audio']>, saveDrafts = true) {
    const base = optimisticRef.current.audio ?? projectRef.current?.audio;
    if (!base) return;
    const next: TalkProject['audio'] = { ...base, ...partial };
    setOptimistic(cur => ({ ...cur, audio: next }));
    optimisticRef.current = { ...optimisticRef.current, audio: next };
    void update({ audio: next }, saveDrafts);
  }

  function patchFraming(next: TalkProject['framing']) {
    if (!next) return;
    setOptimistic(cur => ({ ...cur, framing: next }));
    optimisticRef.current = { ...optimisticRef.current, framing: next };
    void update({ framing: next }, false);
  }

  function patchPlaybackRate(rate: number) {
    setOptimistic(cur => ({ ...cur, playbackRate: rate }));
    optimisticRef.current = { ...optimisticRef.current, playbackRate: rate };
    void update({ playbackRate: rate }, false);
  }

  async function exportFile(kind: 'mp4' | 'srt' | 'ass' | 'publish', highlightId?: string, draft?: PublishDraft): Promise<boolean> {
    if (!projectRef.current || !api() || heavyBusy) return false;
    await activeMutationRef.current.catch(() => undefined);
    if (Object.keys(draftsRef.current).length > 0) {
      const saved = await flushDrafts();
      if (!saved) return false;
    }
    const current = projectRef.current;
    if (!current) return false;
    setBusy(true); setError(''); setExportProgress(undefined);
    try {
      const next = await api()!.export(current.id, kind, { revision: current.revision, highlightId, draft });
      if (next && !finishedExports.current.has(next.jobId)) { exportRef.current = next.jobId; setExportJob(next.jobId); }
      return Boolean(next);
    } catch (err) { setError(messageOf(err)); return false; }
    finally { setBusy(false); }
  }

  function applyAspect(aspect: '9:16' | '16:9') {
    patchFraming({ ...framing, aspect, layout: 'fit' });
  }

  function inspect(startMs: number, endMs: number, label: string) {
    playerRef.current?.pause();
    setSourcePreview({
      startMs: Math.max(0, startMs - 600),
      endMs: Math.min(project?.source.durationMs ?? endMs + 600, endMs + 600),
      label
    });
    setManualStart((startMs / 1000).toFixed(3));
    setManualEnd((endMs / 1000).toFixed(3));
  }

  function openOverlayModal(cueId: string) {
    const existing = project?.overlays.find(overlay => overlay.cueId === cueId);
    const cue = project?.cues.find(item => item.id === cueId);
    setOverlayModalCueId(cueId);
    setOverlayType(existing?.type ?? 'callout');
    setOverlayText(existing?.text ?? (drafts[cueId] ?? cue?.text ?? '').replace(/\|/gu, ''));
    setOverlayAsset(existing?.assetId ?? '');
    setOverlayLayout(existing?.layout ?? 'pip');
    setOverlayPosition(existing?.position ?? 'top-right');
    setOverlayScale(existing?.scale ?? 40);
  }

  async function saveOverlayModal() {
    if (!project || !overlayModalCueId) return;
    const existing = project.overlays.find(overlay => overlay.cueId === overlayModalCueId);
    const overlay: TalkOverlay = {
      id: existing?.id ?? crypto.randomUUID(),
      cueId: overlayModalCueId,
      type: overlayType,
      text: overlayText.trim(),
      assetId: ['image', 'video'].includes(overlayType) ? overlayAsset || undefined : undefined,
      layout: overlayLayout,
      position: overlayPosition,
      ...(overlayLayout === 'pip' ? { scale: overlayScale } : {}),
      sourceInMs: 0,
      enabled: true
    };
    const ok = await update({ overlays: [...project.overlays.filter(item => item.cueId !== overlayModalCueId), overlay] });
    if (ok) setOverlayModalCueId(undefined);
  }

  async function removeOverlay(cueId: string) {
    if (!project) return;
    const ok = await update({ overlays: project.overlays.filter(item => item.cueId !== cueId) });
    if (ok && overlayModalCueId === cueId) setOverlayModalCueId(undefined);
  }

  async function toggleOverlayEnabled(overlayId: string) {
    if (!project) return;
    await update({
      overlays: project.overlays.map(item => item.id === overlayId ? { ...item, enabled: !item.enabled } : item)
    });
  }

  async function runAiPolish() {
    if (!projectRef.current || !api()?.polish || heavyBusy) return;
    await activeMutationRef.current.catch(() => undefined);
    if (Object.keys(draftsRef.current).length > 0) {
      const saved = await flushDrafts();
      if (!saved) return;
    }
    const current = projectRef.current;
    if (!current) return;
    setPolishBusy(true); setPolishError(''); setError(''); setNotice('');
    try {
      const polished = await api()!.polish(current.id, {
        revision: current.revision,
        mode: polishMode,
        goal: polishGoal.trim()
      });
      accept(polished, false);
      setPolishOpen(false);
      if (polished.summary.totalAiCuts > 0) {
        const parts: string[] = [];
        if (polished.summary.addedCuts > 0) parts.push(`精简 ${polished.summary.addedCuts} 句`);
        if (polished.summary.appliedFillers > 0) parts.push(`清理 ${polished.summary.appliedFillers} 处口头语`);
        setNotice(`AI 精剪完成：${parts.join('、')}，共省下 ${formatSavedDuration(polished.summary.removedMs)}；任意句子均可一键恢复。`);
      } else {
        setNotice('当前口播已经很紧凑，AI 没有发现需要删减的啰嗦或口误。');
      }
    } catch (err) {
      setPolishError(messageOf(err));
    } finally {
      setPolishBusy(false);
    }
  }

  async function clearAiPolish() {
    if (!projectRef.current || heavyBusy) return;
    const ok = await update({ clearAiPolish: true }, false);
    if (ok) setNotice('已撤销 AI 精剪，保留原有的停顿处理、字幕修改与画面增强。');
  }

  function handleStrengthSelect(nextStrength: TalkProject['strength']) {
    setStrength(nextStrength);
    if (project && !sourcePath && nextStrength !== project.strength) {
      void update({ strength: nextStrength }, false);
    }
  }

  const dirty = Object.keys(drafts).length > 0;
  const timeline = useMemo(() => (project ? talkTimeline(project) : []), [project]);
  const removed = useMemo(() => (project ? project.source.durationMs - talkDuration(project) : 0), [project]);
  const overlayByCue = useMemo(() => new Map((project?.overlays ?? []).map(overlay => [overlay.cueId, overlay])), [project]);
  const cueCutById = useMemo(() => {
    const map = new Map<string, TalkCut>();
    if (!project) return map;
    const directByCue = new Map<string, TalkCut>();
    const appliedNonPause = project.cuts.filter(cut => cut.applied && cut.kind !== 'pause');
    for (const cut of appliedNonPause) {
      if (cut.cueId) directByCue.set(cut.cueId, cut);
    }
    const mergedRanges = mergeTalkRanges(appliedNonPause);
    for (const cue of project.cues) {
      const direct = directByCue.get(cue.id);
      if (direct) { map.set(cue.id, direct); continue; }
      const cueLen = cue.endMs - cue.startMs;
      if (cueLen <= 0 || mergedRanges.length === 0) continue;
      let covered = 0;
      for (const range of mergedRanges) {
        const overlap = Math.min(cue.endMs, range.endMs) - Math.max(cue.startMs, range.startMs);
        if (overlap > 0) covered += overlap;
      }
      if (covered / cueLen >= 0.85) {
        const match = appliedNonPause.find(cut => cut.startMs < cue.endMs && cut.endMs > cue.startMs);
        if (match) map.set(cue.id, match);
      }
    }
    return map;
  }, [project]);
  const publishEvidence = useMemo(() => {
    if (!project) return '';
    return project.cues
      .filter(cue => !cueCutById.has(cue.id))
      .map(cue => (cue.text || cue.originalText).replace(/\|/gu, ''))
      .join('\n');
  }, [project, cueCutById]);

  const lexicalCues = useMemo(() => (project?.cues ?? []).filter(cue => {
    const raw = cue.originalText.trim();
    const cur = (drafts[cue.id] ?? cue.text).trim();
    return !(nonLexicalOnly.test(raw) && raw === cur && !overlayByCue.has(cue.id));
  }), [project, drafts, overlayByCue]);
  const removedCueCount = useMemo(() => lexicalCues.filter(cue => cueCutById.has(cue.id)).length, [lexicalCues, cueCutById]);
  const activeFilter = (captionFilter === 'removed' && removedCueCount === 0) || (captionFilter === 'overlays' && (project?.overlays.length ?? 0) === 0)
    ? 'all'
    : captionFilter;
  const visibleCues = useMemo(() => lexicalCues.filter(cue => {
    if (activeFilter === 'overlays' && !overlayByCue.has(cue.id)) return false;
    if (activeFilter === 'removed' && !cueCutById.has(cue.id)) return false;
    if (cueQuery && !`${cue.originalText}${drafts[cue.id] ?? cue.text}`.includes(cueQuery)) return false;
    return true;
  }), [lexicalCues, activeFilter, overlayByCue, cueCutById, cueQuery, drafts]);
  const displayedCues = visibleCues.slice(0, 250);
  const pauseCutList = (project?.cuts ?? []).filter(cut => cut.kind === 'pause');
  const activePauseCount = pauseCutList.filter(cut => cut.applied).length;
  const undecidedFillerCount = (project?.cuts ?? []).filter(cut => cut.kind === 'filler' && !cut.applied && !cut.decided).length;
  const aiActiveCuts = (project?.cuts ?? []).filter(cut => cut.origin === 'ai' && cut.applied);
  const aiBreakdown = {
    restart: aiActiveCuts.filter(cut => cut.kind === 'restart').length,
    redundant: aiActiveCuts.filter(cut => cut.kind === 'redundant').length,
    offtopic: aiActiveCuts.filter(cut => cut.kind === 'offtopic').length,
    filler: aiActiveCuts.filter(cut => cut.kind === 'filler').length
  };
  const hasAiCuts = (project?.cuts ?? []).some(cut => cut.origin === 'ai');
  const modalCuts = (project?.cuts ?? []).filter(cut => {
    if (cutsFilter === 'pause') return cut.kind === 'pause';
    if (cutsFilter === 'content') return cut.kind !== 'pause';
    return true;
  });
  const modalCue = overlayModalCueId ? project?.cues.find(item => item.id === overlayModalCueId) : undefined;
  const modalExistingOverlay = overlayModalCueId ? overlayByCue.get(overlayModalCueId) : undefined;

  return <div className="talk-app app-shell">
    <main className="talk-layout">
      <section className="talk-controls" aria-label="口播导入与设置">
        <div className="pane-heading">
          <span>TALKING HEAD</span>
          <h1>保留你的表达，<br/>剪出自然节奏。</h1>
          <p>导入真人口播，自动处理停顿，AI 精剪啰嗦与口误，实时改字幕与配画面。</p>
        </div>

        <div className="talk-import">
          <Scissors size={24}/>
          <b>{sourcePath ? sourcePath.split(/[\\/]/u).at(-1) : '导入带原声的口播视频'}</b>
          <div className="talk-actions">
            <button className="secondary-button" disabled={heavyBusy} onClick={() => void chooseSource()}>
              <Upload size={14}/> {sourcePath ? '更换视频' : '选择视频'}
            </button>
            {sourcePath && project && (
              <button type="button" className="talk-ghost-btn" disabled={heavyBusy} onClick={() => setSourcePath('')}>取消</button>
            )}
          </div>
        </div>

        <div className="talk-field talk-strength-field">
          <div className="talk-strength-head">
            <span>自动去停顿</span>
            <small>{project && !sourcePath ? '点击即时生效' : '导入时自动缩短长静音'}</small>
          </div>
          <div className="talk-seg talk-strength-seg" role="group" aria-label="去停顿强度">
            {(Object.entries(strengthNames) as Array<[TalkProject['strength'], string]>).map(([value, label]) => (
              <button
                key={value}
                type="button"
                disabled={heavyBusy}
                aria-pressed={strength === value}
                onClick={() => handleStrengthSelect(value)}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        <button className="generate-button" disabled={heavyBusy || !sourcePath || !status.ready} onClick={() => void create()}>
          <Scissors size={17}/> {job ? '正在整理口播…' : '开始口播精剪'}
        </button>

        <p className={`talk-status ${status.ready ? 'ready' : ''}`} role="status">{status.message}</p>
        {!status.ready && <div className="talk-actions">
          <button disabled={heavyBusy} onClick={() => void refreshStatus()}><RefreshCw size={14}/> 检测资源</button>
          <button disabled={heavyBusy} onClick={() => void desktop()?.retryModelSetup()}>重试资源下载</button>
        </div>}

        {progress && <div className="talk-progress" role="status">
          <span>{progress.message}</span>
          {!['complete', 'error', 'cancelled'].includes(progress.phase) && <progress value={progress.progress} max="1"/>}
        </div>}
        {job && <button className="secondary-button" onClick={() => void api()?.cancel(job)}><Square size={13}/> 取消处理</button>}

        {project && displayCaptions && displayAudio && <>
          <div className="talk-divider"/>
          <details className="talk-section-box" open>
            <summary>字幕样式</summary>
            <div className="talk-caption-grid">
              <label className="talk-field">
                <span>出现方式</span>
                <select aria-label="口播字幕出现方式" disabled={heavyBusy} value={displayCaptions.reveal}
                  onChange={event => patchCaptions({ reveal: event.target.value as TalkCaptionSettings['reveal'] })}>
                  {Object.entries(revealNames).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                </select>
              </label>
              <label className="talk-field">
                <span>重点强调</span>
                <select aria-label="口播字幕强调" disabled={heavyBusy} value={displayCaptions.highlight}
                  onChange={event => patchCaptions({ highlight: event.target.value as TalkCaptionSettings['highlight'] })}>
                  <option value="none">无</option>
                  <option value="color">当前字词变色</option>
                  <option value="box">底框高亮</option>
                  <option value="scale">轻微放大</option>
                </select>
              </label>
              <label className="talk-field">
                <span>位置</span>
                <select aria-label="口播字幕位置" disabled={heavyBusy} value={displayCaptions.position}
                  onChange={event => patchCaptions({ position: event.target.value as TalkCaptionSettings['position'] })}>
                  <option value="bottom">底部安全区</option>
                  <option value="lower-middle">中下（避开底部声明）</option>
                  <option value="center">画面居中</option>
                  <option value="top">顶部安全区</option>
                </select>
              </label>
              <label className="talk-field">
                <span>字号</span>
                <select aria-label="口播字幕字号" disabled={heavyBusy} value={displayCaptions.size ?? 'standard'}
                  onChange={event => patchCaptions({ size: event.target.value as TalkCaptionSettings['size'] })}>
                  <option value="compact">紧凑（小）</option>
                  <option value="standard">标准</option>
                  <option value="large">醒目（大）</option>
                </select>
              </label>
            </div>
            <label className="talk-field">
              <span>成片字体</span>
              <div className="talk-asset-row">
                <select aria-label="口播成片字体" disabled={heavyBusy} value={displayCaptions.fontId ?? 'default'}
                  onChange={event => patchCaptions({ fontId: event.target.value })}>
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
                <button type="button" disabled={heavyBusy} onClick={openSettings}>字体库</button>
              </div>
            </label>
            <label className="talk-check">
              <input type="checkbox" checked={displayCaptions.enabled} disabled={heavyBusy}
                onChange={event => patchCaptions({ enabled: event.target.checked })}/>
              显示视频字幕
            </label>
          </details>

          <details className="talk-section-box talk-audio">
            <summary>原声与配乐</summary>
            <TalkVoiceEnhancement key={project.id} project={project} disabled={heavyBusy} playerRef={playerRef}
              canAudition={active && !sourcePreview && !overlayModalCueId && !highlightsOpen && !cutsModalOpen && !dialogOpen}
              apply={voiceEnhancement => patchAudio({ voiceEnhancement }, false)}/>
            <label className="talk-field">
              <span>原声音量 {Math.round(voiceVolumeDraft * 100)}%</span>
              <input aria-label="口播原声音量" type="range" min="0" max="2" step="0.05" disabled={heavyBusy}
                value={voiceVolumeDraft}
                onChange={event => setVoiceVolumeDraft(Number(event.target.value))}
                onPointerUp={event => { const value = Number(event.currentTarget.value); if (value !== displayAudio.voiceVolume) patchAudio({ voiceVolume: value }); }}
                onKeyUp={event => { if (event.key.startsWith('Arrow')) patchAudio({ voiceVolume: Number(event.currentTarget.value) }); }}/>
            </label>
            <label className="talk-field">
              <span>背景音乐</span>
              <div className="talk-asset-row">
                <select aria-label="口播背景音乐" value={displayAudio.bgmAssetId ?? ''} disabled={heavyBusy}
                  onChange={event => patchAudio({ bgmAssetId: event.target.value || undefined })}>
                  <option value="">不添加配乐</option>
                  {displayAudio.bgmAssetId && !assets.some(asset => asset.id === displayAudio.bgmAssetId && asset.type === 'audio' && asset.license.status !== 'unknown') &&
                    <option value={displayAudio.bgmAssetId} disabled>原配乐不可用</option>}
                  {assets.filter(asset => asset.type === 'audio' && asset.license.status !== 'unknown').map(asset => <option key={asset.id} value={asset.id}>{asset.name}</option>)}
                </select>
                <button type="button" disabled={heavyBusy} onClick={openAudioLibrary}>导入 BGM</button>
              </div>
            </label>
            {displayAudio.bgmAssetId && <>
              <label className="talk-field">
                <span>配乐音量</span>
                <select disabled={heavyBusy} value={displayAudio.bgmVolume}
                  onChange={event => patchAudio({ bgmVolume: Number(event.target.value) })}>
                  {[.05, .1, .12, .15, .2, .3, .5].map(value => <option key={value} value={value}>{Math.round(value * 100)}%</option>)}
                </select>
              </label>
              <label className="talk-check">
                <input type="checkbox" checked={displayAudio.ducking} disabled={heavyBusy}
                  onChange={event => patchAudio({ ducking: event.target.checked })}/>
                说话时自动降低配乐
              </label>
            </>}
          </details>
        </>}
      </section>

      <section className="talk-preview" aria-label="口播成片预览">
        <div className="talk-section-title">
          <h2>成片预览</h2>
          {project && (
            <small className="talk-duration-stat">
              {removed > 100 ? `已精简 ${formatSavedDuration(removed)} · ` : ''}成片 {clock(result?.preview.durationMs ?? talkDuration(project))}
            </small>
          )}
        </div>

        <div className={`talk-stage ${result ? 'has-video' : ''}`} style={result ? {
          aspectRatio: `${result.preview.width}/${result.preview.height}`,
          width: `min(100%, ${56 * result.preview.width / result.preview.height}vh)`
        } : undefined}>
          {result
            ? <SeamlessPreviewPlayer
                src={result.preview.entryUrl}
                projectId={project?.id}
                width={result.preview.width}
                height={result.preview.height}
                playerRef={playerRef}
                onError={setError}
              />
            : <div className="talk-empty"><Film size={40}/><h3>从你录好的口播开始</h3><p>自然停顿、原声和你的表达，<br/>都由你决定如何保留。</p></div>}
        </div>

        {project && result && <>
          <TalkFramingPanel
            framing={framing}
            playbackRate={displayPlaybackRate}
            disabled={heavyBusy}
            apply={patchFraming}
            onPlaybackRateChange={patchPlaybackRate}
          />

          <p className="talk-metadata">{project.source.name} · {result.preview.width} × {result.preview.height}</p>

          <div className="talk-actions">
            <button className="talk-primary" disabled={heavyBusy} onClick={() => void exportFile('mp4')}>
              <Film size={15}/> 导出 MP4
            </button>
            <button disabled={heavyBusy} onClick={() => void exportFile('srt')}>SRT</button>
            <button disabled={heavyBusy} onClick={() => void exportFile('ass')}>动态 ASS</button>
            <button
              disabled={heavyBusy}
              title="从长口播中提取多段 30–90 秒高光短片单独导出（不改动当前主成片）"
              onClick={() => setHighlightsOpen(true)}
            >
              <Sparkles size={14}/> AI 切片
            </button>
          </div>

          <PublishPanel key={project.id} title={project.source.name.replace(/\.[^.]+$/u, '')}
            evidence={publishEvidence}
            durationMs={result.preview.durationMs} width={result.preview.width} height={result.preview.height}
            disabled={heavyBusy} playhead={() => playerRef.current?.currentTime} applyAspect={applyAspect}
            onExport={draft => void exportFile('publish', undefined, draft)}/>
        </>}

        {exportProgress && <div className="talk-progress" role="status">
          <span>{exportProgress.message}</span>
          {!['complete', 'error', 'cancelled'].includes(exportProgress.phase) && <progress max="1" value={exportProgress.progress}/>}
          {exportProgress.outputPath && <button onClick={() => void desktop()?.reveal(exportProgress.outputPath!)}><FolderOpen size={14}/> 查看导出文件</button>}
        </div>}
        {exportJob && <button className="secondary-button" onClick={() => void api()?.cancelExport(exportJob)}>取消导出</button>}
        {notice && <p className="talk-notice" role="status">{notice}</p>}
        {error && <p className="talk-error" role="alert">{error}</p>}
        {result?.preview.warnings?.map(warning => <p className="talk-hint" role="status" key={warning}>{warning}</p>)}
        {project && project.warnings.length > 0 && (
          <details className="talk-analysis-note"><summary>识别与剪辑说明</summary>{project.warnings.map((warning, index) => <p key={index}>{warning}</p>)}</details>
        )}
      </section>

      <section className="talk-editor" aria-label="口播文稿与精剪">
        <div className="talk-editor-head">
          <div className="talk-editor-titlebar">
            <div className="talk-editor-title">
              <h2>口播文稿</h2>
              {project && (
                <span className="talk-editor-count">
                  {lexicalCues.length} 句{removedCueCount > 0 ? ` · 已剪 ${removedCueCount}` : ''}
                </span>
              )}
              {project && (
                <span className={`talk-sync-state ${autoSaving || busy ? 'is-busy' : dirty ? 'is-dirty' : ''}`} role="status">
                  {autoSaving || busy ? <><Loader2 size={11} className="talk-spin"/> 同步中</> : dirty ? '待同步' : <><Check size={11}/> 已同步</>}
                </span>
              )}
            </div>

            {project && (
              <button
                type="button"
                className={`talk-ai-trigger ${polishOpen || polishBusy ? 'is-active' : ''}`}
                disabled={!!job || !!exportJob || highlightBusy}
                aria-expanded={polishOpen}
                title="用 AI 按内容价值删去啰嗦、重说与多余口头语，让整条口播更紧凑"
                onClick={() => { setPolishOpen(open => !open); setPolishError(''); }}
              >
                {polishBusy
                  ? <><Loader2 size={13} className="talk-spin"/> 精剪中…</>
                  : <><Wand2 size={13}/> AI 精剪</>}
              </button>
            )}
          </div>

          {project && polishOpen && (
            <div className="talk-polish-panel" role="region" aria-label="AI 文案精剪设置">
              <div className="talk-polish-head">
                <div>
                  <div className="talk-polish-title-row">
                    <strong>AI 文案精剪</strong>
                    <button
                      type="button"
                      className={`talk-model-pill is-${aiEngineInfo.kind}`}
                      disabled={polishBusy}
                      title="点击前往「创作设置」切换外部 LLM API 或本地模型"
                      onClick={openSettings}
                    >
                      {aiEngineInfo.label}
                    </button>
                  </div>
                  <span>分析逐字稿内容价值，自动贴合静音边界剪除废话与口误</span>
                </div>
                <div className="talk-polish-head-actions">
                  <button type="button" className="talk-link-btn" disabled={polishBusy} onClick={openSettings}>切换模型</button>
                  <button type="button" className="talk-icon-close" aria-label="收起 AI 精剪" disabled={polishBusy} onClick={() => setPolishOpen(false)}>
                    <X size={14}/>
                  </button>
                </div>
              </div>

              <div className="talk-polish-modes" role="radiogroup" aria-label="AI 精剪强度">
                {polishModes.map(item => (
                  <button
                    key={item.id}
                    type="button"
                    role="radio"
                    aria-checked={polishMode === item.id}
                    disabled={polishBusy}
                    className={`talk-polish-mode ${polishMode === item.id ? 'is-selected' : ''}`}
                    onClick={() => setPolishMode(item.id)}
                  >
                    <div className="talk-polish-mode-top">
                      <b>{item.title}</b>
                      {item.recommended && <em>推荐</em>}
                    </div>
                    <span>{item.desc}</span>
                  </button>
                ))}
              </div>

              <input
                aria-label="精剪补充要求"
                className="talk-polish-goal"
                type="text"
                maxLength={240}
                disabled={polishBusy}
                value={polishGoal}
                placeholder="补充要求（可选），例如：删掉开场寒暄，只留实操干货"
                onChange={event => setPolishGoal(event.target.value)}
                onKeyDown={event => { if (event.key === 'Enter' && !pending) void runAiPolish(); }}
              />

              <div className="talk-polish-footer">
                {polishBusy ? (
                  <>
                    <span className="talk-polish-running"><Loader2 size={13} className="talk-spin"/> 正在阅读逐字稿并校准静音切点…</span>
                    <button type="button" className="talk-ghost-btn" onClick={() => void api()?.cancelPolish(project.id)}>取消</button>
                  </>
                ) : (
                  <>
                    <span className="talk-polish-tip">非破坏性剪辑，完成后每句均可试听或一键恢复</span>
                    <button type="button" className="talk-primary" disabled={pending || autoSaving} onClick={() => void runAiPolish()}>
                      <Sparkles size={13}/> 开始 AI 精剪
                    </button>
                  </>
                )}
              </div>

              {polishError && (
                <div className="talk-polish-error" role="alert">
                  <span>{polishError}</span>
                  {polishError.includes('创作设置') && (
                    <button type="button" onClick={openSettings}>去配置外部 LLM</button>
                  )}
                </div>
              )}
            </div>
          )}

          {project && !polishOpen && hasAiCuts && (
            <div className="talk-polish-banner" role="status">
              <div className="talk-polish-banner-info">
                <Sparkles size={13}/>
                <span>
                  {aiActiveCuts.length > 0 ? `AI 精剪生效 · ${aiActiveCuts.length} 处` : 'AI 精剪记录已全部恢复'}
                </span>
                <div className="talk-polish-chips">
                  {aiBreakdown.restart > 0 && <em className="tone-restart">重说 {aiBreakdown.restart}</em>}
                  {aiBreakdown.redundant > 0 && <em className="tone-redundant">啰嗦 {aiBreakdown.redundant}</em>}
                  {aiBreakdown.offtopic > 0 && <em className="tone-offtopic">铺垫 {aiBreakdown.offtopic}</em>}
                  {aiBreakdown.filler > 0 && <em className="tone-filler">口头语 {aiBreakdown.filler}</em>}
                </div>
              </div>
              <div className="talk-polish-banner-actions">
                <button type="button" disabled={heavyBusy} onClick={() => setPolishOpen(true)}>重选强度</button>
                <button type="button" disabled={heavyBusy} onClick={() => void clearAiPolish()}>撤销精剪</button>
              </div>
            </div>
          )}

          {project && (
            <div className="talk-editor-toolbar">
              <input
                aria-label="搜索口播字幕"
                placeholder="搜索文稿…（支持 | 分词组）"
                value={cueQuery}
                onChange={event => setCueQuery(event.target.value)}
              />
              <div className="talk-filter-group" role="group" aria-label="文稿筛选">
                <button
                  type="button"
                  className={`talk-filter-pill ${activeFilter === 'all' ? 'is-active' : ''}`}
                  onClick={() => setCaptionFilter('all')}
                >
                  全部
                </button>
                {removedCueCount > 0 && (
                  <button
                    type="button"
                    className={`talk-filter-pill is-cut-filter ${activeFilter === 'removed' ? 'is-active' : ''}`}
                    onClick={() => setCaptionFilter(mode => mode === 'removed' ? 'all' : 'removed')}
                  >
                    已剪 {removedCueCount}
                  </button>
                )}
                {project.overlays.length > 0 && (
                  <button
                    type="button"
                    className={`talk-filter-pill ${activeFilter === 'overlays' ? 'is-active' : ''}`}
                    onClick={() => setCaptionFilter(mode => mode === 'overlays' ? 'all' : 'overlays')}
                  >
                    画面 {project.overlays.length}
                  </button>
                )}
              </div>
            </div>
          )}
        </div>

        <div className="talk-editor-body">
          {!project ? (
            <div className="talk-editor-empty">
              <Wand2 size={26}/>
              <h3>像改文档一样精剪口播</h3>
              <p>导入视频并完成识别后，可在这里一键 <b>AI 精剪</b> 删掉啰嗦与口误，逐句修改字幕、点击剪除或恢复任意句子，并为重点补画面。</p>
            </div>
          ) : (
            <>
              <div className="talk-cue-list">
                {displayedCues.map(cue => {
                  const cueCut = cueCutById.get(cue.id);
                  const fullyRemoved = Boolean(cueCut);
                  const cutMeta = cueCut ? cutKindMeta[cueCut.kind] : undefined;
                  const value = drafts[cue.id] ?? cue.text;
                  const modified = value !== cue.originalText;
                  const overlay = overlayByCue.get(cue.id);
                  const rows = value.includes('\n') ? Math.min(4, value.split('\n').length) : value.length > 26 ? 2 : 1;

                  return (
                    <article
                      className={`talk-cue-row ${fullyRemoved ? `is-removed tone-${cutMeta?.tone ?? 'manual'}` : ''} ${overlay?.enabled && !fullyRemoved ? 'has-overlay' : ''}`}
                      key={cue.id}
                    >
                      <div className="talk-cue-meta">
                        <div className="talk-cue-left">
                          <button
                            type="button"
                            className="talk-cue-play"
                            disabled={heavyBusy}
                            title="点击试听原句声音"
                            onClick={() => inspect(cue.startMs, cue.endMs, fullyRemoved ? '已剪原句试听' : '原句试听')}
                          >
                            <Play size={10} fill="currentColor"/>
                            <span>{fullyRemoved ? `原片 ${clock(cue.startMs)}` : clock(talkTimeAt(timeline, cue.startMs))}</span>
                          </button>
                          {fullyRemoved && cutMeta && (
                            <span className={`talk-cut-tag tone-${cutMeta.tone}`}>{cutMeta.short}</span>
                          )}
                        </div>

                        <div className="talk-cue-tools">
                          {fullyRemoved ? (
                            <button
                              type="button"
                              className="talk-cue-restore"
                              disabled={heavyBusy}
                              title="恢复这一句的音视频"
                              onClick={() => void update({ cueToggle: { cueId: cue.id, removed: false } }, false)}
                            >
                              <Undo2 size={11}/> 恢复
                            </button>
                          ) : (
                            <>
                              {modified && (
                                <button
                                  type="button"
                                  className="talk-cue-mini"
                                  disabled={heavyBusy}
                                  title={`还原识别原文：${cue.originalText}`}
                                  onClick={() => scheduleCueEdit(cue.id, cue.text, cue.originalText)}
                                >
                                  <RotateCcw size={11}/> 还原
                                </button>
                              )}
                              {overlay ? (
                                <button
                                  type="button"
                                  className={`talk-overlay-chip ${overlay.enabled ? '' : 'is-off'}`}
                                  disabled={heavyBusy}
                                  title="编辑或移除这句话的增强画面"
                                  onClick={() => openOverlayModal(cue.id)}
                                >
                                  <ImagePlus size={11}/> {overlayTypeLabels[overlay.type]}
                                </button>
                              ) : (
                                <button
                                  type="button"
                                  className="talk-cue-add-visual"
                                  disabled={heavyBusy}
                                  title="为这句话叠加重点卡片、手绘图解或 B-roll"
                                  onClick={() => openOverlayModal(cue.id)}
                                >
                                  <ImagePlus size={11}/> 补画面
                                </button>
                              )}
                              <button
                                type="button"
                                className="talk-cue-cut-btn"
                                disabled={heavyBusy}
                                title="剪除这句话的音视频（可随时恢复）"
                                onClick={() => void update({ cueToggle: { cueId: cue.id, removed: true } })}
                              >
                                <Scissors size={11}/> 剪除
                              </button>
                            </>
                          )}
                        </div>
                      </div>

                      {fullyRemoved ? (
                        <div className="talk-cue-removed-body">
                          <p className="talk-cue-strikethrough">{value.replace(/\|/gu, '')}</p>
                          {cueCut?.origin === 'ai' && cueCut.reason && (
                            <small className="talk-cue-reason">{cueCut.reason}</small>
                          )}
                        </div>
                      ) : (
                        <textarea
                          aria-label={`字幕 ${cue.id}`}
                          className="talk-cue-input"
                          value={value}
                          disabled={!!job || !!exportJob || polishBusy}
                          maxLength={2000}
                          rows={rows}
                          placeholder="留空可隐藏本句字幕"
                          onChange={event => scheduleCueEdit(cue.id, cue.text, event.target.value)}
                          onBlur={() => { if (Object.keys(draftsRef.current).length > 0) void flushDrafts(); }}
                        />
                      )}
                    </article>
                  );
                })}
              </div>
              {displayedCues.length === 0 && (
                <p className="talk-hint talk-empty-filter">
                  {captionFilter === 'overlays' ? '还没有添加过画面增强。'
                    : captionFilter === 'removed' ? '目前没有已剪除的句子。'
                    : '没有匹配的字幕。'}
                </p>
              )}
              {visibleCues.length > 250 && <p className="talk-hint">当前显示前 250 条，请用顶部搜索框定位其余字幕。</p>}
            </>
          )}
        </div>

        {project && (
          <footer className="talk-editor-footer">
            <span className="talk-footer-meta">
              自动停顿 {activePauseCount} 处
              {undecidedFillerCount > 0 ? ` · ${undecidedFillerCount} 处口头语待定` : ''}
            </span>
            <button
              type="button"
              className="talk-footer-btn"
              disabled={heavyBusy}
              onClick={() => setCutsModalOpen(true)}
            >
              <SlidersHorizontal size={12}/> 气口与剪辑明细
            </button>
          </footer>
        )}
      </section>
    </main>

    {overlayModalCueId && project && modalCue && (
      <div className="talk-dialog-backdrop" onMouseDown={event => { if (event.currentTarget === event.target && !pending) setOverlayModalCueId(undefined); }}>
        <section className="talk-dialog talk-overlay-dialog" role="dialog" aria-modal="true" aria-labelledby="talk-overlay-title">
          <header>
            <div>
              <h2 id="talk-overlay-title">{modalExistingOverlay ? '编辑本句增强画面' : '为本句补画面'}</h2>
              <p>「{(drafts[modalCue.id] ?? modalCue.text).replace(/\|/gu, '').slice(0, 48)}」</p>
            </div>
            <button aria-label="关闭画面编辑" disabled={pending} onClick={() => setOverlayModalCueId(undefined)}><X size={18}/></button>
          </header>

          <div className="talk-overlay-form">
            <div className="talk-pill-group" role="group" aria-label="增强类型">
              {(['callout', 'whiteboard', 'image', 'video'] as const).map(kind => (
                <button
                  key={kind}
                  type="button"
                  aria-pressed={overlayType === kind}
                  disabled={pending}
                  onClick={() => setOverlayType(kind)}
                >
                  {overlayTypeLabels[kind]}
                </button>
              ))}
            </div>

            {['callout', 'whiteboard'].includes(overlayType) ? (
              <label className="talk-field">
                <span>卡片 / 图解文字</span>
                <textarea
                  aria-label="图解文字"
                  maxLength={300}
                  rows={3}
                  value={overlayText}
                  disabled={pending}
                  onChange={event => setOverlayText(event.target.value)}
                  placeholder="输入要强调的要点，可换行…"
                />
              </label>
            ) : (
              <label className="talk-field">
                <span>选择本地素材</span>
                <div className="talk-asset-row">
                  <select aria-label="口播增强素材" disabled={pending} value={overlayAsset} onChange={event => setOverlayAsset(event.target.value)}>
                    <option value="">选择{overlayType === 'image' ? '图片' : '视频'}素材</option>
                    {assets.filter(asset => asset.type === overlayType).map(asset => <option key={asset.id} value={asset.id}>{asset.name}</option>)}
                  </select>
                  <button type="button" disabled={pending} onClick={openLibrary}>素材库</button>
                </div>
              </label>
            )}

            <div className="talk-overlay-layout-row">
              <div className="talk-pill-group" role="group" aria-label="显示方式">
                <button type="button" aria-pressed={overlayLayout === 'pip'} disabled={pending} onClick={() => setOverlayLayout('pip')}>角落浮层</button>
                <button type="button" aria-pressed={overlayLayout === 'cover'} disabled={pending} onClick={() => setOverlayLayout('cover')}>全屏覆盖</button>
              </div>

              {overlayLayout === 'pip' && (
                <div className="talk-pill-group" role="group" aria-label="停靠位置">
                  {overlayCorners.map(corner => (
                    <button key={corner.id} type="button" aria-pressed={overlayPosition === corner.id} disabled={pending} onClick={() => setOverlayPosition(corner.id)}>
                      {corner.label}
                    </button>
                  ))}
                </div>
              )}
            </div>

            {overlayLayout === 'pip' && (
              <label className="talk-field">
                <span>浮层大小 {overlayScale}%</span>
                <input aria-label="浮层卡片大小" type="range" min="22" max="58" value={overlayScale} disabled={pending}
                  onChange={event => setOverlayScale(Number(event.target.value))}/>
              </label>
            )}

            <div className="talk-overlay-footer">
              <div className="talk-actions">
                {modalExistingOverlay && (
                  <>
                    <button type="button" disabled={pending} onClick={() => void toggleOverlayEnabled(modalExistingOverlay.id)}>
                      {modalExistingOverlay.enabled ? '暂时隐藏' : '重新启用'}
                    </button>
                    <button type="button" className="talk-danger-btn" disabled={pending} onClick={() => void removeOverlay(modalCue.id)}>
                      <Trash2 size={13}/> 删除画面
                    </button>
                  </>
                )}
              </div>
              <button
                type="button"
                className="talk-primary"
                disabled={pending || (['callout', 'whiteboard'].includes(overlayType) ? !overlayText.trim() : !overlayAsset)}
                onClick={() => void saveOverlayModal()}
              >
                保存并刷新预览
              </button>
            </div>
          </div>
        </section>
      </div>
    )}

    {cutsModalOpen && project && (
      <div className="talk-dialog-backdrop" onMouseDown={event => { if (event.currentTarget === event.target && !busy) setCutsModalOpen(false); }}>
        <section className="talk-dialog talk-cuts-dialog" role="dialog" aria-modal="true" aria-labelledby="talk-cuts-title">
          <header>
            <div>
              <h2 id="talk-cuts-title">气口与剪辑明细</h2>
              <p>长停顿已按左侧强度自动处理；如个别切点需要微调，可在这里试听、恢复或按秒精修。</p>
            </div>
            <button aria-label="关闭剪辑明细" disabled={busy} onClick={() => setCutsModalOpen(false)}><X size={18}/></button>
          </header>

          <div className="talk-cuts-filter-bar">
            <div className="talk-seg" role="group" aria-label="剪辑明细筛选">
              <button type="button" aria-pressed={cutsFilter === 'all'} onClick={() => setCutsFilter('all')}>
                全部 ({project.cuts.length})
              </button>
              <button type="button" aria-pressed={cutsFilter === 'content'} onClick={() => setCutsFilter('content')}>
                内容与口头语 ({project.cuts.length - pauseCutList.length})
              </button>
              <button type="button" aria-pressed={cutsFilter === 'pause'} onClick={() => setCutsFilter('pause')}>
                自动停顿 ({pauseCutList.length})
              </button>
            </div>
            {hasAiCuts && (
              <button type="button" className="talk-ghost-btn" disabled={pending} onClick={() => void clearAiPolish()}>
                <Undo2 size={12}/> 撤销全部 AI 精剪
              </button>
            )}
          </div>

          <div className="talk-cuts-pane">
            {modalCuts.length > 0 ? (
              <div className="talk-cut-list">
                {modalCuts.map(cut => {
                  const meta = cutKindMeta[cut.kind];
                  return (
                    <article className={`talk-cut ${cut.applied ? 'applied' : ''}`} key={cut.id}>
                      <div>
                        <div className="talk-cut-head">
                          <span className={`talk-cut-tag tone-${meta.tone}`}>{meta.label}</span>
                          {cut.origin === 'ai' && <em className="talk-ai-pill">AI</em>}
                        </div>
                        <span>{cut.applied ? '已剪除' : cut.decided ? '已保留' : '待定'}</span>
                      </div>
                      <small>{(cut.startMs / 1000).toFixed(2)}–{(cut.endMs / 1000).toFixed(2)} 秒 · {seconds(cut.endMs - cut.startMs)}</small>
                      <p>{cut.reason}</p>
                      <div className="talk-actions">
                        <button disabled={pending} onClick={() => inspect(cut.startMs, cut.endMs, cut.reason)}><Play size={12}/> 试听</button>
                        <button disabled={pending} onClick={() => void update({ cutDecisions: [{ cutId: cut.id, applied: !cut.applied }] }, false)}>
                          {cut.applied ? '恢复这段' : '剪除这段'}
                        </button>
                        {!cut.applied && !cut.decided && (
                          <button disabled={pending} onClick={() => void update({ cutDecisions: [{ cutId: cut.id, applied: false }] }, false)}>保留这段</button>
                        )}
                      </div>
                    </article>
                  );
                })}
              </div>
            ) : (
              <p className="talk-hint">当前分类下没有剪辑记录。</p>
            )}

            <details className="talk-section-box talk-manual-box">
              <summary>手动按秒数剪除（精确微调）</summary>
              <div className="talk-manual-inputs">
                <label>起点（秒）
                  <input aria-label="手动剪辑起点" type="number" min="0" step="0.01" value={manualStart} disabled={pending}
                    onChange={event => setManualStart(event.target.value)}/>
                </label>
                <label>终点（秒）
                  <input aria-label="手动剪辑终点" type="number" min="0" step="0.01" value={manualEnd} disabled={pending}
                    onChange={event => setManualEnd(event.target.value)}/>
                </label>
              </div>
              <div className="talk-actions">
                <button disabled={pending || !manualEnd || Number(manualEnd) <= Number(manualStart)}
                  onClick={() => inspect(Number(manualStart) * 1000, Number(manualEnd) * 1000, '手动剪辑试听')}>
                  <Play size={13}/> 试听附近
                </button>
                <button disabled={pending || !manualEnd || Number(manualEnd) <= Number(manualStart)}
                  onClick={() => void update({ manualCut: { startMs: Math.round(Number(manualStart) * 1000), endMs: Math.round(Number(manualEnd) * 1000) } }, false)}>
                  <Scissors size={13}/> 剪除这段
                </button>
              </div>
            </details>
          </div>
        </section>
      </div>
    )}

    {highlightsOpen && project && result && (
      <div className="talk-dialog-backdrop" onMouseDown={event => { if (event.currentTarget === event.target && !highlightBusy) setHighlightsOpen(false); }}>
        <section className="talk-dialog talk-highlights-dialog" role="dialog" aria-modal="true" aria-labelledby="talk-highlights-title">
          <header>
            <div>
              <h2 id="talk-highlights-title">AI 精彩切片</h2>
              <p>基于当前已精剪的口播，按发布目的提取多个 30–90 秒高光短片并单独导出。</p>
            </div>
            <button aria-label="关闭精彩切片" disabled={highlightBusy} onClick={() => setHighlightsOpen(false)}><X size={18}/></button>
          </header>
          <TalkHighlightsPanel
            key={project.id}
            project={project}
            width={result.preview.width}
            height={result.preview.height}
            disabled={pending}
            onBusy={setHighlightBusy}
            audition={(start, end, title) => inspect(start, end, title)}
            exportClip={(id, draft) => exportFile(draft ? 'publish' : 'mp4', id, draft)}
            applyAspect={applyAspect}
          />
        </section>
      </div>
    )}

    {sourcePreview && result && (
      <div className="talk-dialog-backdrop" onMouseDown={event => { if (event.currentTarget === event.target) { sourceRef.current?.pause(); setSourcePreview(undefined); } }}>
        <section className="talk-dialog" role="dialog" aria-modal="true" aria-labelledby="talk-source-title">
          <header>
            <div><h2 id="talk-source-title">原片试听</h2><p>{sourcePreview.label}</p></div>
            <button aria-label="关闭原片试听" onClick={() => { sourceRef.current?.pause(); setSourcePreview(undefined); }}><X size={18}/></button>
          </header>
          <video ref={sourceRef} src={result.preview.sourceUrl} controls onPlay={() => playerRef.current?.pause()}
            onTimeUpdate={event => { if (event.currentTarget.currentTime * 1000 >= sourcePreview.endMs) event.currentTarget.pause(); }}/>
          <p>原片 {(sourcePreview.startMs / 1000).toFixed(2)}–{(sourcePreview.endMs / 1000).toFixed(2)} 秒，包含切点前后语音。</p>
          <button onClick={() => { if (sourceRef.current) { sourceRef.current.currentTime = sourcePreview.startMs / 1000; void sourceRef.current.play().catch(err => setError(messageOf(err))); } }}>
            <Play size={14}/> 重听这段
          </button>
        </section>
      </div>
    )}
  </div>;
}
