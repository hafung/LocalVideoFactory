import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, Download, ExternalLink, Folder, FolderOpen, FolderPlus, Pencil, RefreshCw, Search, Sparkles, Square, Tags, Trash2, WandSparkles } from 'lucide-react';
import { isOnlineSource, onlineSourceInfo, PIXABAY_VIDEO_PAGE, type AssetGroup, type MediaAsset, type OnlineSearchResult, type VisionTaggingProgress, type VisionTagRequest } from '../shared/library';
import { OnlineCredits, OnlineSourceBanner, onlineOperation, useOnlineSources } from './OnlineMedia';
import { MusicPanel } from './MusicPanel';

const api = () => window.voxweave!;
const messageOf = (error: unknown) => error instanceof Error ? error.message : String(error);
const splitTags = (value: string) => [...new Set(value.split(/[,，、\n]/u).map(tag => tag.trim()).filter(Boolean))];
const assetTypeLabels: Record<MediaAsset['type'], string> = { video: '视频', image: '图片', audio: '音频' };

type TagEditorLocation = 'card' | 'preview';

export function LibraryPanel({ changed, initialType, initialTab = 'local', useBgm, onOnlineSettings, activeGroupId, onUseGroup }: {
  changed: () => Promise<void>; initialType?: MediaAsset['type']; initialTab?: 'local' | 'online';
  useBgm?: (asset: MediaAsset) => void; onOnlineSettings: () => void;
  activeGroupId?: string; onUseGroup?: (groupId: string) => void;
}) {
  const [tab, setTab] = useState<'local' | 'online' | 'music'>(initialTab);
  const [query, setQuery] = useState('');
  const [type, setType] = useState<'' | MediaAsset['type']>(initialType ?? '');
  const [assets, setAssets] = useState<MediaAsset[]>([]);
  const [groups, setGroups] = useState<AssetGroup[]>([]);
  const [groupFilter, setGroupFilter] = useState<'all' | 'ungrouped' | string>('all');
  const [renamingGroupId, setRenamingGroupId] = useState<string>();
  const [renameDraft, setRenameDraft] = useState('');
  const [confirmDeleteGroupId, setConfirmDeleteGroupId] = useState<string>();
  const [assignGroupId, setAssignGroupId] = useState<string>('__new__');
  const [newGroupName, setNewGroupName] = useState('');
  const [selected, setSelected] = useState<string[]>([]);
  const [batchTags, setBatchTags] = useState('');
  const [tagEditor, setTagEditor] = useState<{ id: string; location: TagEditorLocation }>();
  const tagEditorTrigger = useRef<HTMLButtonElement>(null);
  const [busy, setBusy] = useState('');
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [visionProgress, setVisionProgress] = useState<VisionTaggingProgress>();
  const [visionNeedsConfig, setVisionNeedsConfig] = useState(false);
  const [revision, setRevision] = useState(0);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [previewId, setPreviewId] = useState<string>();
  const preview = assets.find(asset => asset.id === previewId);
  const groupById = useMemo(() => new Map(groups.map(group => [group.id, group])), [groups]);
  const activeGroup = groupFilter !== 'all' && groupFilter !== 'ungrouped' ? groupById.get(groupFilter) : undefined;
  const { sources } = useOnlineSources(tab === 'online');
  const [onlineType, setOnlineType] = useState<'video' | 'image'>('video');
  const [orientation, setOrientation] = useState<'' | 'portrait' | 'landscape' | 'square'>('');
  const [result, setResult] = useState<OnlineSearchResult>();
  const [onlinePreviewId, setOnlinePreviewId] = useState<string>();
  const [downloaded, setDownloaded] = useState<string[]>([]);
  const onlineController = useRef<AbortController>(undefined);
  const onlinePreview = result?.items.find(item => item.id === onlinePreviewId);

  useEffect(() => () => onlineController.current?.abort(), []);
  useEffect(() => {
    const desktop = api();
    if (!desktop?.visionTaggingStatus) return;
    let mounted = true;
    void desktop.visionTaggingStatus().then(status => {
      if (mounted && (status.running || status.message)) setVisionProgress(status);
    }).catch(() => undefined);
    const unsubscribe = desktop.onVisionTaggingProgress?.(next => {
      if (!mounted) return;
      setVisionProgress(next);
      if (next.lastAssetId || !next.running) {
        setRevision(value => value + 1);
        if (!next.running) void changed().catch(() => undefined);
      }
    });
    return () => { mounted = false; unsubscribe?.(); };
  }, [changed]);
  useEffect(() => {
    let active = true;
    void api().listAssetGroups?.().then(items => {
      if (!active || !items) return;
      setGroups(items);
      if (groupFilter !== 'all' && groupFilter !== 'ungrouped' && !items.some(group => group.id === groupFilter)) {
        setGroupFilter('all');
      }
      setAssignGroupId(current => {
        if (current === '__new__') return items.length ? items[0].id : '__new__';
        return items.some(group => group.id === current) ? current : (items[0]?.id ?? '__new__');
      });
    }).catch(() => undefined);
    return () => { active = false; };
  }, [revision]);
  useEffect(() => {
    let active = true;
    const filter = groupFilter === 'ungrouped'
      ? { ungrouped: true }
      : groupFilter !== 'all'
        ? { groupId: groupFilter }
        : undefined;
    const timer = setTimeout(() => {
      const request = filter
        ? api().searchAssets(query, type || undefined, filter)
        : api().searchAssets(query, type || undefined);
      void request.then(items => {
        if (active) setAssets(items);
      }).catch(error => { if (active) setError(messageOf(error)); });
    }, 180);
    return () => { active = false; clearTimeout(timer); };
  }, [query, type, groupFilter, revision]);
  async function run(label: string, action: () => Promise<void>) {
    setBusy(label); setError(''); setNotice('');
    try { await action(); } catch (error) { setError(messageOf(error)); }
    finally { setBusy(''); }
  }
  async function refresh() { setRevision(value => value + 1); await changed(); }
  async function importMedia(kind?: MediaAsset['type']) {
    await run('正在导入素材…', async () => {
      const report = await api().importAssets(kind);
      if (report.assets.length) {
        if (tab === 'online') { setTab('local'); setType(kind ?? ''); setQuery(''); selectAssets([]); }
        await refresh();
        setNotice(`已导入 ${report.assets.length} 个素材${report.errors.length ? `，${report.errors.length} 个失败` : ''}`);
      }
      if (report.errors.length) setError(report.errors.map(item => `${item.name}：${item.message}`).join('\n'));
    });
  }
  async function importFolder(syncGroupId?: string) {
    await run(syncGroupId ? '正在同步文件夹素材…' : '正在扫描并导入文件夹…', async () => {
      const report = await api().importAssetFolder?.(syncGroupId ? { groupId: syncGroupId } : undefined);
      if (!report) return;
      if (tab === 'online') { setTab('local'); setType(''); setQuery(''); }
      selectAssets([]);
      setGroupFilter(report.group.id);
      await refresh();
      const parts = [
        report.addedCount ? `新增 ${report.addedCount} 个` : '',
        report.existingCount ? `关联已有 ${report.existingCount} 个` : '',
        report.errors.length ? `${report.errors.length} 个失败` : '',
        report.truncated ? '已达单次 1000 个上限' : ''
      ].filter(Boolean);
      setNotice(`素材组「${report.group.name}」已更新${parts.length ? `：${parts.join('，')}` : '（无新增媒体）'}`);
      if (report.errors.length) setError(report.errors.map(item => `${item.name}：${item.message}`).join('\n'));
    });
  }
  async function saveGroupRename(groupId: string) {
    const nextName = renameDraft.trim();
    if (!nextName || busy) return;
    await run('正在重命名素材组…', async () => {
      await api().renameAssetGroup?.({ id: groupId, name: nextName });
      setRenamingGroupId(undefined);
      setRenameDraft('');
      await refresh();
      setNotice(`已重命名为「${nextName}」`);
    });
  }
  async function removeGroup(groupId: string) {
    await run('正在删除素材组…', async () => {
      await api().deleteAssetGroup?.(groupId);
      setConfirmDeleteGroupId(undefined);
      if (groupFilter === groupId) setGroupFilter('all');
      await refresh();
      setNotice('已删除素材组（原有素材均保留在素材库中）');
    });
  }
  async function assignSelectedToGroup() {
    if (busy || !selected.length) return;
    if (assignGroupId === '__new__') {
      const name = newGroupName.trim();
      if (!name) return;
      await run('正在创建素材组…', async () => {
        const group = await api().createAssetGroup?.({ name, assetIds: selected });
        setNewGroupName('');
        if (group) setAssignGroupId(group.id);
        await refresh();
        setNotice(`已创建素材组「${name}」并归入 ${selected.length} 条素材`);
      });
      return;
    }
    await run('正在归入素材组…', async () => {
      const group = await api().updateAssetGroupMembers?.({ groupId: assignGroupId, assetIds: selected, mode: 'add' });
      await refresh();
      setNotice(`已将 ${selected.length} 条素材归入「${group?.name ?? '素材组'}」`);
    });
  }
  async function removeSelectedFromCurrentGroup() {
    if (busy || !selected.length || !activeGroup) return;
    await run('正在移出当前分组…', async () => {
      await api().updateAssetGroupMembers?.({ groupId: activeGroup.id, assetIds: selected, mode: 'remove' });
      selectAssets([]);
      await refresh();
      setNotice(`已从「${activeGroup.name}」移出所选素材（素材仍保留在素材库中）`);
    });
  }
  async function startVisionTagging(request: VisionTagRequest) {
    if (!api().visionTagAssets) return;
    setError(''); setNotice(''); setVisionNeedsConfig(false);
    try {
      const status = await api().visionTagAssets(request);
      setVisionProgress(status);
      if (!status.running && status.message) {
        setNotice(status.message);
        await refresh();
      }
    } catch (err) {
      const msg = messageOf(err);
      setError(msg);
      if (msg.includes('创作设置')) setVisionNeedsConfig(true);
    }
  }
  const visionRunning = Boolean(visionProgress?.running);
  const visibleVisuals = assets.filter(asset => asset.type === 'video' || asset.type === 'image');
  const unanalyzedVisibleCount = visibleVisuals.filter(asset => !asset.visionAnalyzedAt).length;
  const selectedVisualIds = selected.filter(id => {
    const item = assets.find(asset => asset.id === id);
    return item?.type === 'video' || item?.type === 'image';
  });
  async function runOnline(label: string, action: (signal: AbortSignal) => Promise<void>) {
    const controller = new AbortController();
    onlineController.current = controller;
    await run(label, async () => {
      try { await action(controller.signal); }
      catch (error) {
        if (!controller.signal.aborted) throw error;
        setNotice('已取消');
      }
      finally { onlineController.current = undefined; }
    });
  }
  async function searchOnline(nextPage = 1) {
    if (nextPage > 100) return;
    await runOnline('搜索中…', async signal => {
      const found = await onlineOperation(signal, id => api().searchOnlineMedia(id,
        { query, types: [onlineType], page: nextPage, orientation: orientation || undefined }));
      signal.throwIfAborted();
      setResult(found);
      setOnlinePreviewId(undefined);
      if (!found.items.length) setNotice(found.notice ?? '没有找到素材，试试更具体的中英文关键词。');
    });
  }
  function selectAssets(ids: string[]) {
    setSelected(ids);
    setBatchTags('');
    setConfirmRemove(false);
  }
  function showPreview(id?: string) {
    if (tagEditor?.location === 'preview') setTagEditor(undefined);
    setPreviewId(id);
  }
  function switchTab(value: typeof tab) {
    if (value === tab) return;
    setTagEditor(undefined);
    setTab(value);
  }
  function renderTagEditor(asset: MediaAsset, location: TagEditorLocation) {
    const editing = tagEditor?.id === asset.id && tagEditor.location === location;
    function close() {
      const trigger = tagEditorTrigger.current;
      setTagEditor(undefined);
      requestAnimationFrame(() => trigger?.focus());
    }
    return <>
      <button type="button" className="asset-edit-tags" hidden={editing} disabled={!!busy}
        aria-label={`编辑标签 · ${asset.name}`} onClick={event => {
          tagEditorTrigger.current = event.currentTarget;
          setTagEditor({ id: asset.id, location });
        }}><Tags size={16} aria-hidden="true"/> 编辑标签</button>
      {editing && <ManualTagEditor key={asset.id} tags={asset.manualTags} busy={!!busy} onCancel={close}
        onSave={tags => void run('正在保存标签…', async () => {
          await api().updateAssetTags([asset.id], tags, 'replace');
          await refresh();
          close();
          setNotice('已保存人工标签');
        })}/>}
    </>;
  }
  function appendBatchTags() {
    const tags = splitTags(batchTags);
    if (busy || selected.length < 2 || !tags.length) return;
    void run('正在追加标签…', async () => {
      await api().updateAssetTags(selected, tags, 'append');
      setBatchTags('');
      await refresh();
      setNotice(`已给 ${selected.length} 条素材追加标签`);
    });
  }

  return <div className="library-panel">
    <div className="library-topbar">
      <div className="library-tabs" role="group" aria-label="素材来源">
        <button aria-pressed={tab === 'local'} disabled={!!busy} onClick={() => switchTab('local')}>本地素材</button>
        <button aria-pressed={tab === 'online'} disabled={!!busy} onClick={() => switchTab('online')}>在线素材</button>
        <button aria-pressed={tab === 'music'} disabled={!!busy} onClick={() => switchTab('music')}>免费音乐</button>
      </div>
      <div className={`library-feedback ${busy ? 'is-busy' : ''}`} aria-live="polite">
        {busy && <span className="library-spinner" aria-hidden="true"/>}
        <span>{busy || notice}</span>
      </div>
    </div>
    {error && <div className="library-error" role="alert">
      <span>{error}</span>
      {visionNeedsConfig && <button type="button" className="text-action" onClick={onOnlineSettings}>打开创作设置</button>}
    </div>}
    {tab === 'local' ? <>
      <div className="library-toolbar">
        <label className="library-search"><Search size={16} aria-hidden="true"/><input aria-label="搜索本地素材" placeholder="搜索名称、标签（支持中英文）" value={query} onChange={event => { setQuery(event.target.value); selectAssets([]); setTagEditor(undefined); }}/></label>
        <select aria-label="素材类型" value={type} onChange={event => { setType(event.target.value as typeof type); selectAssets([]); setTagEditor(undefined); }}><option value="">全部类型</option><option value="video">视频</option><option value="image">图片</option><option value="audio">音频</option></select>
        {Boolean(api().importAssetFolder) && <button disabled={!!busy} onClick={() => void importFolder()}><FolderPlus size={15} aria-hidden="true"/> 导入文件夹</button>}
        <button className="library-primary-btn" disabled={!!busy} onClick={() => void importMedia(type || undefined)}><FolderOpen size={15} aria-hidden="true"/> 批量导入</button>
      </div>
      {groups.length > 0 && <div className="library-groups" role="group" aria-label="素材组筛选">
        <button type="button" className="library-group-pill" aria-pressed={groupFilter === 'all'} disabled={!!busy}
          onClick={() => { setGroupFilter('all'); selectAssets([]); setConfirmDeleteGroupId(undefined); setRenamingGroupId(undefined); }}>全部素材</button>
        <button type="button" className="library-group-pill" aria-pressed={groupFilter === 'ungrouped'} disabled={!!busy}
          onClick={() => { setGroupFilter('ungrouped'); selectAssets([]); setConfirmDeleteGroupId(undefined); setRenamingGroupId(undefined); }}>未分组</button>
        {groups.map(group => <button type="button" key={group.id} className="library-group-pill" aria-pressed={groupFilter === group.id}
          disabled={!!busy} title={group.sourceDir ?? group.name}
          onClick={() => { setGroupFilter(group.id); selectAssets([]); setConfirmDeleteGroupId(undefined); setRenamingGroupId(undefined); }}>
          <Folder size={13} aria-hidden="true"/><span>{group.name}</span><em>{group.assetCount}</em>
        </button>)}
      </div>}
      {activeGroup && <div className="library-group-bar">
        {renamingGroupId === activeGroup.id ? <form className="library-group-rename" onKeyDown={event => {
          if (event.key !== 'Escape' || event.nativeEvent.isComposing) return;
          event.stopPropagation();
          setRenamingGroupId(undefined);
        }} onSubmit={event => { event.preventDefault(); void saveGroupRename(activeGroup.id); }}>
          <input autoFocus maxLength={80} value={renameDraft} disabled={!!busy} aria-label="素材组名称"
            onChange={event => setRenameDraft(event.target.value)} placeholder="输入新的素材组名称"/>
          <button type="submit" className="library-primary-btn" disabled={!!busy || !renameDraft.trim()}>保存</button>
          <button type="button" disabled={!!busy} onClick={() => setRenamingGroupId(undefined)}>取消</button>
        </form> : <>
          <div className="library-group-info">
            <strong title={activeGroup.sourceDir ?? activeGroup.name}>{activeGroup.name}</strong>
            <span>{activeGroup.assetCount} 个素材 · {activeGroup.visualCount} 个可用画面</span>
          </div>
          <div className="library-group-actions">
            {Boolean(api().visionTagAssets) && activeGroup.visualCount > 0 && <button type="button" className="library-vision-btn"
              disabled={!!busy || visionRunning}
              onClick={() => void startVisionTagging({ groupId: activeGroup.id, force: unanalyzedVisibleCount === 0 })}>
              <Sparkles size={13} aria-hidden="true"/> {unanalyzedVisibleCount > 0 ? `AI 识图（${unanalyzedVisibleCount} 待识别）` : '重新 AI 识图'}
            </button>}
            {onUseGroup && <button type="button" className={activeGroupId === activeGroup.id ? 'library-group-active-btn' : undefined}
              disabled={!!busy || activeGroupId === activeGroup.id}
              onClick={() => { onUseGroup(activeGroup.id); setNotice(`已将「${activeGroup.name}」设为当前成片素材组`); }}>
              <Check size={13} aria-hidden="true"/> {activeGroupId === activeGroup.id ? '当前成片已选用' : '用于当前成片'}
            </button>}
            {activeGroup.sourceDir && <button type="button" disabled={!!busy} onClick={() => void importFolder(activeGroup.id)}>
              <RefreshCw size={13} aria-hidden="true"/> 同步文件夹
            </button>}
            <button type="button" disabled={!!busy} onClick={() => { setRenamingGroupId(activeGroup.id); setRenameDraft(activeGroup.name); setConfirmDeleteGroupId(undefined); }}>
              <Pencil size={13} aria-hidden="true"/> 重命名
            </button>
            <button type="button" className="library-danger-btn" disabled={!!busy} onClick={() => setConfirmDeleteGroupId(activeGroup.id)}>
              <Trash2 size={13} aria-hidden="true"/> 删除分组
            </button>
          </div>
        </>}
        {confirmDeleteGroupId === activeGroup.id && <div className="library-confirm">
          <span>删除素材组「{activeGroup.name}」？仅移除分组标签，所有素材与本地原文件都会保留。</span>
          <button type="button" className="library-danger-btn" disabled={!!busy} onClick={() => void removeGroup(activeGroup.id)}>确认删除</button>
          <button type="button" disabled={!!busy} onClick={() => setConfirmDeleteGroupId(undefined)}>取消</button>
        </div>}
      </div>}
      <p className="library-hint">自动标签来自文件名、目录、媒体属性与中英文词库；支持按文件夹导入成组，并通过 AI 识图自动生成画面描述与标签（按文件指纹永久缓存）。</p>
      {visionProgress?.running && <div className="library-vision-progress" role="status" aria-live="polite">
        <div className="library-vision-progress-head">
          <span className="library-spinner" aria-hidden="true"/>
          <span>{visionProgress.message}</span>
          <button type="button" onClick={() => void api().cancelVisionTagging?.()}><Square size={11} fill="currentColor" aria-hidden="true"/> 暂停</button>
        </div>
        <div className="library-vision-track"><span style={{ width: `${Math.max(4, Math.round((visionProgress.completed / Math.max(1, visionProgress.total)) * 100))}%` }}/></div>
        {visionProgress.lastError && <small className="library-vision-warn">最近跳过：{visionProgress.lastError}</small>}
      </div>}
      <div className="library-selection"><label><input type="checkbox" disabled={!!busy || !assets.length}
        checked={assets.length > 0 && assets.every(asset => selected.includes(asset.id))}
        onChange={event => selectAssets(event.target.checked ? assets.map(asset => asset.id) : [])}/> 选择当前结果</label>
        <span>已选 {selected.length} · 显示 {assets.length}{assets.length === 100 ? '（请用关键词缩小范围）' : ''}</span></div>
      {preview && <div className="asset-preview">
        <div><b>{preview.name}</b><button type="button" onClick={() => showPreview()}>关闭预览</button></div>
        {preview.type === 'image' ? <img src={`voxweave-library://${preview.id}/media`} alt={preview.name}/>
          : preview.type === 'video' ? <video src={`voxweave-library://${preview.id}/media`} controls/>
          : <audio src={`voxweave-library://${preview.id}/media`} controls/>}
        {preview.visualDescription && <p className="asset-preview-vision"><strong>AI 画面理解：</strong>{preview.visualDescription}</p>}
        <p>自动标签：{preview.autoTags.join('、') || '暂无'}<br/>人工标签：{preview.manualTags.join('、') || '暂无'}</p>
        <div className="asset-preview-actions">
          {renderTagEditor(preview, 'preview')}
          {Boolean(api().visionTagAssets) && (preview.type === 'video' || preview.type === 'image') && <button type="button" className="library-vision-btn" disabled={!!busy || visionRunning}
            onClick={() => void startVisionTagging({ ids: [preview.id], force: Boolean(preview.visionAnalyzedAt) })}>
            <Sparkles size={14} aria-hidden="true"/> {preview.visionAnalyzedAt ? '重新 AI 识图' : 'AI 识图'}
          </button>}
        </div>
      </div>}
      <div className="asset-grid">{assets.map(asset => <article className="asset-card" key={asset.id}>
        <div className="asset-media">
          <label className="asset-select"><input type="checkbox" disabled={!!busy} checked={selected.includes(asset.id)}
            onChange={event => selectAssets(event.target.checked ? [...selected, asset.id] : selected.filter(id => id !== asset.id))}/> <span>选择</span></label>
          <button type="button" className="asset-thumbnail" onClick={() => showPreview(asset.id)} aria-label={`预览 ${asset.name}`}>
            {asset.thumbnailPath ? <img loading="lazy" src={`voxweave-library://${asset.id}/thumbnail`} alt=""/> : <span className="asset-thumbnail-fallback">{asset.type === 'audio' ? '音频 · 点击试听' : '点击预览'}</span>}
          </button>
          <span className="asset-media-badge">{assetTypeLabels[asset.type]}{asset.durationMs ? ` · ${(asset.durationMs / 1000).toFixed(1)}s` : ''}</span>
        </div>
        <div className="asset-body">
          <b title={asset.name}>{asset.name}</b>
          <small className="asset-meta">
            {[
              asset.width ? `${asset.width} × ${asset.height}` : '',
              isOnlineSource(asset.license.source) ? onlineSourceInfo[asset.license.source].name : asset.license.source === 'openverse' ? `Openverse · ${asset.license.author}` : '用户导入',
              ...(groupFilter === 'all' && asset.groupIds?.length
                ? [asset.groupIds.map(id => groupById.get(id)?.name).filter(Boolean).slice(0, 2).join(' / ')]
                : [])
            ].filter(Boolean).join(' · ')}
          </small>
          {asset.visualDescription && <p className="asset-vision-desc" title={asset.visualDescription}>{asset.visualDescription}</p>}
          {(() => {
            const orderedTags = [...new Set([
              ...asset.manualTags,
              ...(asset.visualTags ?? []),
              ...asset.tags
            ])];
            const visibleTags = orderedTags.slice(0, 6);
            const hiddenTags = orderedTags.slice(6);
            return <div className="asset-tags">
              {visibleTags.map(tag => <span key={tag} className={asset.manualTags.includes(tag) ? 'asset-tag-manual' : asset.visualTags?.includes(tag) ? 'asset-tag-vision' : undefined}>{tag}</span>)}
              {hiddenTags.length > 0 && <span className="asset-tag-more" title={`其余 ${hiddenTags.length} 个标签：${hiddenTags.join('、')}`}>+{hiddenTags.length}</span>}
            </div>;
          })()}
          {asset.license.source === 'openverse' && <details className="music-credits"><summary>许可与署名</summary><p>{asset.license.note}</p>
            {asset.license.licenseUrl && <button type="button" className="asset-link-btn" onClick={() => run('打开许可…', () => api().openSource(asset.license.licenseUrl!))}>查看许可</button>}
          </details>}
          {isOnlineSource(asset.license.source) && <OnlineCredits license={asset.license}/>}
          {asset.additionalLicenses?.map((license, index) => <OnlineCredits key={index} license={license}/>)}
          <div className="asset-card-footer">
            {renderTagEditor(asset, 'card')}
            {asset.type === 'audio' && useBgm && <button type="button" className="asset-use-bgm" disabled={!!busy} onClick={() => useBgm(asset)}>用作配乐</button>}
            {asset.license.sourceUrl && !isOnlineSource(asset.license.source) && <button type="button" className="asset-link-btn" onClick={() => run('打开来源…', () => api().openSource(asset.license.sourceUrl!))}><ExternalLink size={13} aria-hidden="true"/> 来源</button>}
          </div>
        </div>
      </article>)}</div>
      {!assets.length && <p className="library-empty">{type === 'audio' ? <>还没有匹配的音频。点击「批量导入」添加本地 BGM，或<button onClick={() => setTab('music')}>搜索免费音乐</button>。</> : '还没有匹配的素材。导入本地视频、图片或 BGM，或者切换到在线素材搜索。'}</p>}
      {selected.length > 0 && <div className="library-selection-actions" role="region" aria-label="已选素材批量操作">
        <div className="library-dock-head">
          <span>已选择 <b>{selected.length}</b> 条素材</span>
          <div className="library-dock-actions">
            {Boolean(api().visionTagAssets) && selectedVisualIds.length > 0 && <button type="button" className="library-vision-btn" disabled={!!busy || visionRunning}
              onClick={() => void startVisionTagging({ ids: selectedVisualIds })}>
              <Sparkles size={14} aria-hidden="true"/> AI 识图（{selectedVisualIds.length}）
            </button>}
            <button disabled={!!busy} onClick={() => run('生成自动标签…', async () => { await api().autoTagAssets(selected); await refresh(); setNotice('自动标签已更新，人工标签保留'); })}><WandSparkles size={14} aria-hidden="true"/> 重新自动标记</button>
            <button className="library-danger-btn" disabled={!!busy} onClick={() => setConfirmRemove(true)}><Trash2 size={14} aria-hidden="true"/> 移出素材库</button>
            <button type="button" className="text-action" disabled={!!busy} onClick={() => selectAssets([])}>取消选择</button>
          </div>
        </div>
        {(selected.length > 1 || Boolean(api().createAssetGroup)) && <div className="library-dock-forms">
          {selected.length > 1 && <form className="library-batch-tags" onSubmit={event => {
            event.preventDefault();
            appendBatchTags();
          }}>
            <label>批量追加标签<input value={batchTags} disabled={!!busy} maxLength={1000}
              onChange={event => setBatchTags(event.target.value)} placeholder="用逗号分隔，例如：城市，夜景"/></label>
            <button type="submit" disabled={!!busy || !splitTags(batchTags).length}>为 {selected.length} 条追加</button>
          </form>}
          {Boolean(api().createAssetGroup) && <form className="library-batch-group" onSubmit={event => {
            event.preventDefault();
            void assignSelectedToGroup();
          }}>
            <label>归入素材组
              <select aria-label="选择目标素材组" value={assignGroupId} disabled={!!busy} onChange={event => setAssignGroupId(event.target.value)}>
                {groups.map(group => <option key={group.id} value={group.id}>{group.name}</option>)}
                <option value="__new__">+ 新建素材组…</option>
              </select>
            </label>
            {assignGroupId === '__new__' && <input value={newGroupName} maxLength={80} disabled={!!busy} aria-label="新素材组名称"
              onChange={event => setNewGroupName(event.target.value)} placeholder="输入新素材组名称，例如：产品实拍"/>}
            <button type="submit" disabled={!!busy || (assignGroupId === '__new__' && !newGroupName.trim())}>
              {assignGroupId === '__new__' ? `新建并归入 ${selected.length} 条` : `归入 ${selected.length} 条`}
            </button>
            {activeGroup && <button type="button" disabled={!!busy} onClick={() => void removeSelectedFromCurrentGroup()}>移出当前分组</button>}
          </form>}
        </div>}
        {confirmRemove && <div className="library-confirm"><span>移出 {selected.length} 个索引？原文件保留，引用这些素材的工程后续可能无法重新生成。</span><button className="library-danger-btn" disabled={!!busy} onClick={() => run('移出素材…', async () => {
          await api().removeAssets(selected);
          selectAssets([]);
          if (previewId && selected.includes(previewId)) showPreview();
          if (tagEditor && selected.includes(tagEditor.id)) setTagEditor(undefined);
          await refresh();
        })}>确认移出</button><button onClick={() => setConfirmRemove(false)}>取消</button></div>}
      </div>}
    </> : tab === 'online' ? <>
      <OnlineSourceBanner source={result?.source} sources={sources} types={[onlineType]} onSettings={onOnlineSettings}/>
      <form className="library-toolbar" onSubmit={event => { event.preventDefault(); if (!busy && query.trim()) void searchOnline(); }}>
        <label className="library-search"><Search size={16} aria-hidden="true"/><input aria-label="搜索在线素材" placeholder="如：城市、办公室、海边" maxLength={150}
          disabled={!!busy} value={query} onChange={event => { setQuery(event.target.value); setResult(undefined); }}/></label>
        <select aria-label="联网素材类型" disabled={!!busy} value={onlineType} onChange={event => { setOnlineType(event.target.value as typeof onlineType); setResult(undefined); }}>
          <option value="video">视频</option><option value="image">图片</option>
        </select>
        <select aria-label="联网素材画幅" disabled={!!busy} value={orientation} onChange={event => { setOrientation(event.target.value as typeof orientation); setResult(undefined); }}>
          <option value="">全部画幅</option><option value="portrait">竖屏</option><option value="landscape">横屏</option><option value="square">方形</option>
        </select>
        <button className="library-primary-btn" type="submit" disabled={!!busy || !query.trim()}>搜索</button>
        {busy && onlineController.current && <button type="button" onClick={() => onlineController.current?.abort()}>取消</button>}
      </form>
      <details className="online-alternatives">
        <summary>从网页下载后导入</summary>
        <div className="library-toolbar">
          <button disabled={!!busy} onClick={() => run('打开 Pixabay…', () => api().openSource(PIXABAY_VIDEO_PAGE))}>去 Pixabay 找素材 <ExternalLink size={14} aria-hidden="true"/></button>
          <button disabled={!!busy} onClick={() => void importMedia()}><FolderOpen size={15} aria-hidden="true"/> 导入已下载的素材</button>
        </div>
      </details>
      {result?.query && result.query !== query && <p className="library-hint">实际搜索词：{result.query}</p>}
      {onlinePreview && <div className="asset-preview">
        <div><b>{onlinePreview.name}</b><button onClick={() => setOnlinePreviewId(undefined)}>关闭预览</button></div>
        {onlinePreview.type === 'image' ? <img src={onlinePreview.previewUrl} alt={onlinePreview.name}/>
          : <video key={onlinePreview.id} src={onlinePreview.previewUrl} controls preload="metadata"/>}
        <OnlineCredits license={onlinePreview.license}/>
      </div>}
      <div className="asset-grid">{result?.items.map(item => <article className="asset-card" key={item.id}>
        <div className="asset-media">
          <button type="button" className="asset-thumbnail" aria-label={`预览 ${item.name}`} onClick={() => setOnlinePreviewId(item.id)}>
            <img loading="lazy" src={item.thumbnailUrl} alt=""/>
          </button>
          <span className="asset-media-badge">{item.type === 'video' ? '视频' : '图片'}{item.durationMs ? ` · ${(item.durationMs / 1000).toFixed(1)}s` : ''}</span>
        </div>
        <div className="asset-body">
          <b title={item.name}>{item.name}</b>
          <small className="asset-meta">{item.width} × {item.height}</small>
          <OnlineCredits license={item.license}/>
          <div className="asset-card-footer">
            <button type="button" className={`asset-download-btn ${downloaded.includes(item.id) ? 'is-downloaded' : ''}`} disabled={!!busy || downloaded.includes(item.id)} onClick={() => runOnline('正在下载素材…', async signal => {
              const found = await onlineOperation(signal, id => api().downloadOnlineMedia(id, item.id));
              signal.throwIfAborted();
              if ('alternatives' in found) {
                if (found.alternatives.items.length) {
                  setResult(found.alternatives);
                  setOnlinePreviewId(undefined);
                }
                setNotice(`${found.alternatives.notice ?? ''}${found.alternatives.items.length ? '。请选择其他素材。' : '。'}`);
                return;
              }
              setDownloaded(ids => [...ids, item.id]); await refresh(); setNotice('已下载到本地素材库');
            })}>{downloaded.includes(item.id) ? <Check size={14} aria-hidden="true"/> : <Download size={14} aria-hidden="true"/>}{downloaded.includes(item.id) ? '已入库' : '下载入库'}</button>
          </div>
        </div>
      </article>)}</div>
      {!!result?.items.length && <div className="library-toolbar">
        <button disabled={!!busy || result.page <= 1} onClick={() => searchOnline(result.page - 1)}>上一页</button>
        <span>第 {result.page} 页</span><button disabled={!!busy || !result.hasMore || result.page >= 100} onClick={() => searchOnline(result.page + 1)}>下一页</button>
      </div>}
    </> : <MusicPanel changed={refresh} useBgm={useBgm}/>}
  </div>;
}

function ManualTagEditor({ tags, busy, onSave, onCancel }: {
  tags: string[]; busy: boolean; onSave: (tags: string[]) => void; onCancel: () => void;
}) {
  const [draft, setDraft] = useState(tags.join('，'));
  const nextTags = splitTags(draft);
  const dirty = nextTags.length !== tags.length || nextTags.some((tag, index) => tag !== tags[index]);
  return <form className="asset-tag-editor" onKeyDown={event => {
    if (event.key !== 'Escape' || event.nativeEvent.isComposing) return;
    event.stopPropagation();
    if (!busy) onCancel();
  }} onSubmit={event => {
    event.preventDefault();
    if (dirty && !busy) onSave(nextTags);
  }}>
    <label>人工标签<input autoFocus disabled={busy} value={draft} maxLength={1000}
      onChange={event => setDraft(event.target.value)} placeholder="用逗号分隔，例如：城市，夜景"/></label>
    <div className="asset-tag-actions">
      <button type="submit" disabled={!dirty || busy}>保存标签</button>
      <button type="button" disabled={busy} onClick={onCancel}>取消</button>
    </div>
  </form>;
}
