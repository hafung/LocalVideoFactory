import { contextBridge, ipcRenderer } from 'electron';
import type { CompositionProgressEvent, ProgressEvent, SynthesisRequest, VoxWeaveApi } from '../shared/types.js';

const api: VoxWeaveApi = {
  talkingHead: {
    status: () => ipcRenderer.invoke('talk:status'),
    create: input => ipcRenderer.invoke('talk:create', input),
    cancel: id => ipcRenderer.invoke('talk:cancel', id),
    resume: () => ipcRenderer.invoke('talk:resume'),
    update: (id, input) => ipcRenderer.invoke('talk:update', id, input),
    polish: (id, input) => ipcRenderer.invoke('talk:polish', id, input),
    cancelPolish: id => ipcRenderer.invoke('talk:cancel-polish', id),
    auditionVoice: (id, input) => ipcRenderer.invoke('talk:audition-voice', id, input),
    export: (id, kind, options) => ipcRenderer.invoke('talk:export', id, kind, options),
    highlights: id => ipcRenderer.invoke('talk:highlights', id),
    findHighlights: (id, input) => ipcRenderer.invoke('talk:find-highlights', id, input),
    cancelHighlights: id => ipcRenderer.invoke('talk:cancel-highlights', id),
    saveHighlight: (id, revision, input) => ipcRenderer.invoke('talk:save-highlight', id, revision, input),
    removeHighlight: (id, revision, highlightId) => ipcRenderer.invoke('talk:remove-highlight', id, revision, highlightId),
    cancelExport: id => ipcRenderer.invoke('talk:cancel-export', id),
    onProgress: listener => {
      const handler = (_event: Electron.IpcRendererEvent, value: import('../shared/talking-head.js').TalkProgress) => listener(value);
      ipcRenderer.on('talk:progress', handler);
      return () => ipcRenderer.removeListener('talk:progress', handler);
    },
    onExportProgress: listener => {
      const handler = (_event: Electron.IpcRendererEvent, value: import('../shared/talking-head.js').TalkExportProgress) => listener(value);
      ipcRenderer.on('talk:export-progress', handler);
      return () => ipcRenderer.removeListener('talk:export-progress', handler);
    }
  },
  modelSetupStatus: () => ipcRenderer.invoke('models:status'),
  startModelSetup: () => ipcRenderer.invoke('models:start'),
  retryModelSetup: () => ipcRenderer.invoke('models:retry'),
  importLocalModels: () => ipcRenderer.invoke('models:import'),
  modelStorageInfo: () => ipcRenderer.invoke('models:storage-info'),
  setModelDownloadMirror: mirror => ipcRenderer.invoke('models:set-mirror', mirror),
  chooseModelStorage: () => ipcRenderer.invoke('models:choose-storage'),
  openModelStorage: () => ipcRenderer.invoke('models:open-storage'),
  onModelSetupProgress: listener => {
    const handler = (_event: Electron.IpcRendererEvent, status: import('../shared/model-downloads.js').ModelSetupStatus) => listener(status);
    ipcRenderer.on('models:progress', handler);
    return () => ipcRenderer.removeListener('models:progress', handler);
  },
  optionalModelStatus: () => ipcRenderer.invoke('models:optional-status'),
  prepareOptionalModel: group => ipcRenderer.invoke('models:prepare-optional', group),
  onOptionalModelProgress: listener => {
    const handler = (_event: Electron.IpcRendererEvent, ...args: Parameters<typeof listener>) => listener(...args);
    ipcRenderer.on('models:optional-progress', handler);
    return () => ipcRenderer.removeListener('models:optional-progress', handler);
  },
  externalTtsStatus: () => ipcRenderer.invoke('tts:external-status'),
  configureExternalTts: config => ipcRenderer.invoke('tts:external-configure', config),
  testExternalTts: config => ipcRenderer.invoke('tts:external-test', config),
  externalLlmStatus: () => ipcRenderer.invoke('llm:external-status'),
  configureExternalLlm: config => ipcRenderer.invoke('llm:external-configure', config),
  testExternalLlm: config => ipcRenderer.invoke('llm:external-test', config),
  getStatus: () => ipcRenderer.invoke('engine:status'),
  configure: config => ipcRenderer.invoke('engine:configure', config),
  semanticStatus: () => ipcRenderer.invoke('semantic:status'),
  configureSemantic: config => ipcRenderer.invoke('semantic:configure', config),
  sceneModelStatus: () => ipcRenderer.invoke('scene-model:status'),
  configureSceneModel: modelPath => ipcRenderer.invoke('scene-model:configure', modelPath),
  chooseFile: kind => ipcRenderer.invoke('dialog:choose-file', kind),
  listVoices: () => ipcRenderer.invoke('voice:list'),
  cloneVoice: input => ipcRenderer.invoke('voice:clone', input),
  chooseOutput: (defaultName, format) => ipcRenderer.invoke('dialog:choose-output', defaultName, format),
  createDraftPlan: request => ipcRenderer.invoke('composition:create-draft', request),
  generateComposition: request => ipcRenderer.invoke('composition:generate', request),
  cancelComposition: jobId => ipcRenderer.invoke('composition:cancel', jobId),
  updateCaptions: (projectId, settings) => ipcRenderer.invoke('composition:captions', projectId, settings),
  updateTemplate: (projectId, settings) => ipcRenderer.invoke('composition:template', projectId, settings),
  listFonts: () => ipcRenderer.invoke('fonts:list'),
  downloadFont: fontId => ipcRenderer.invoke('fonts:download', fontId),
  importFont: () => ipcRenderer.invoke('fonts:import'),
  removeFont: fontId => ipcRenderer.invoke('fonts:remove', fontId),
  listCreationPresets: () => ipcRenderer.invoke('presets:list'),
  saveCreationPreset: input => ipcRenderer.invoke('presets:save', input),
  deleteCreationPreset: id => ipcRenderer.invoke('presets:delete', id),
  openDemoProject: () => ipcRenderer.invoke('composition:open-demo'),
  resumeLastProject: () => ipcRenderer.invoke('composition:resume-last'),
  listProjects: () => ipcRenderer.invoke('composition:list-projects'),
  openProject: projectId => ipcRenderer.invoke('composition:open-project', projectId),
  deleteProject: projectId => ipcRenderer.invoke('composition:delete-project', projectId),
  newProject: () => ipcRenderer.invoke('composition:new-project'),
  updateScene: (projectId, sceneId, patch) => ipcRenderer.invoke('composition:update-scene', projectId, sceneId, patch),
  workspaceCacheInfo: () => ipcRenderer.invoke('storage:cache-info'),
  clearWorkspaceCache: scope => ipcRenderer.invoke('storage:clear-cache', scope),
  listSceneCandidates: (projectId, sceneId, query, throughSceneId) => ipcRenderer.invoke('composition:scene-candidates', projectId, sceneId, query, throughSceneId),
  replaceScene: (projectId, sceneId, choice) => ipcRenderer.invoke('composition:replace-scene', projectId, sceneId, choice),
  importAssets: type => ipcRenderer.invoke('library:import', type),
  importAssetFolder: options => ipcRenderer.invoke('library:import-folder', options),
  importAsset: filePath => ipcRenderer.invoke('library:import-file', filePath),
  listAssets: () => ipcRenderer.invoke('library:list'),
  listAssetGroups: () => ipcRenderer.invoke('library:groups-list'),
  createAssetGroup: input => ipcRenderer.invoke('library:group-create', input),
  renameAssetGroup: input => ipcRenderer.invoke('library:group-rename', input),
  deleteAssetGroup: id => ipcRenderer.invoke('library:group-delete', id),
  updateAssetGroupMembers: input => ipcRenderer.invoke('library:group-members', input),
  searchAssets: (query, type, filter) => ipcRenderer.invoke('library:search', query, type, filter),
  updateAssetTags: (ids, tags, mode) => ipcRenderer.invoke('library:tags', { ids, tags, mode }),
  autoTagAssets: ids => ipcRenderer.invoke('library:auto-tags', ids),
  visionTagAssets: request => ipcRenderer.invoke('library:vision-tag', request),
  cancelVisionTagging: () => ipcRenderer.invoke('library:vision-cancel'),
  visionTaggingStatus: () => ipcRenderer.invoke('library:vision-status'),
  onVisionTaggingProgress: listener => {
    const handler = (_event: Electron.IpcRendererEvent, progress: import('../shared/library.js').VisionTaggingProgress) => listener(progress);
    ipcRenderer.on('library:vision-progress', handler);
    return () => ipcRenderer.removeListener('library:vision-progress', handler);
  },
  removeAssets: ids => ipcRenderer.invoke('library:remove', ids),
  onlineSourceStatus: () => ipcRenderer.invoke('online:status'),
  configureOnlineSource: value => ipcRenderer.invoke('online:configure', value),
  searchOnlineMedia: (id, request) => ipcRenderer.invoke('online:search', id, request),
  downloadOnlineMedia: (id, itemId) => ipcRenderer.invoke('online:download', id, itemId),
  cancelOnlineMedia: id => ipcRenderer.invoke('online:cancel', id),
  searchMusic: request => ipcRenderer.invoke('music:search', request),
  downloadMusic: id => ipcRenderer.invoke('music:download', id),
  openSource: url => ipcRenderer.invoke('library:open-source', url),
  updateAudio: (projectId, settings) => ipcRenderer.invoke('composition:audio', projectId, settings),
  exportVideo: (projectId, publish) => ipcRenderer.invoke('composition:export', projectId, publish),
  suggestPublishCopy: request => ipcRenderer.invoke('publishing:suggest-copy', request),
  exportArtifact: (projectId, kind) => ipcRenderer.invoke('composition:export-artifact', projectId, kind),
  cancelExport: jobId => ipcRenderer.invoke('composition:cancel-export', jobId),
  onExportProgress: listener => {
    const handler = (_event: Electron.IpcRendererEvent, payload: import('../shared/types.js').ExportProgress) => listener(payload);
    ipcRenderer.on('composition:export-progress', handler);
    return () => ipcRenderer.removeListener('composition:export-progress', handler);
  },
  synthesize: request => ipcRenderer.invoke('engine:synthesize', request),
  cancel: jobId => ipcRenderer.invoke('engine:cancel', jobId),
  reveal: path => ipcRenderer.invoke('shell:reveal', path),
  openPath: path => ipcRenderer.invoke('shell:open', path),
  onProgress: listener => {
    const handler = (_event: Electron.IpcRendererEvent, payload: ProgressEvent & { jobId: string }) => listener(payload);
    ipcRenderer.on('engine:progress', handler);
    return () => ipcRenderer.removeListener('engine:progress', handler);
  },
  onCompositionProgress: listener => {
    const handler = (_event: Electron.IpcRendererEvent, payload: CompositionProgressEvent) => listener(payload);
    ipcRenderer.on('composition:progress', handler);
    return () => ipcRenderer.removeListener('composition:progress', handler);
  }
};

contextBridge.exposeInMainWorld('voxweave', api);
