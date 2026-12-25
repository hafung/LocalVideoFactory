import { existsSync } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_TTS_MODEL, narrationModelPath } from '../tts-model.js';
import { PACKAGING_TEMPLATES } from '../../shared/templates.js';
import { BUILTIN_FONT_PRESETS } from '../../shared/fonts.js';
import { DeclarativeTemplatePackSchema, type DeclarativeTemplatePack } from '../../shared/cli-contract.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export const PRESET_VOICES = [
  { id: 'vivian', name: 'Vivian（中文女声 · 清晰干练）', language: 'Chinese' },
  { id: 'serena', name: 'Serena（中文女声 · 温润亲和）', language: 'Chinese' },
  { id: 'uncle_fu', name: 'Uncle Fu（中文男声 · 沉稳厚重）', language: 'Chinese' },
  { id: 'dylan', name: 'Dylan（中文男声 · 青年自然）', language: 'Chinese' },
  { id: 'eric', name: 'Eric（英文男声）', language: 'English' },
  { id: 'ryan', name: 'Ryan（英文男声）', language: 'English' },
  { id: 'aiden', name: 'Aiden（英文男声）', language: 'English' },
  { id: 'ono_anna', name: 'Ono Anna（日文女声）', language: 'Japanese' },
  { id: 'sohee', name: 'Sohee（韩文女声）', language: 'Korean' }
] as const;

export interface CliEnvironment {
  repoRoot: string;
  resourceRoot: string;
  modelRoot: string;
  userDataDir: string;
  enginePath?: string;
  modelDir?: string;
  ffmpegPath?: string;
  ffprobePath?: string;
  chromePath?: string;
  senseVoiceDir?: string;
  skillDir?: string;
  systemTtsPath?: string;
}

export interface CliDoctorReport {
  version: string;
  platform: NodeJS.Platform;
  arch: string;
  nodeVersion: string;
  paths: CliEnvironment;
  capabilities: {
    localTts: boolean;
    systemTts: boolean;
    senseVoiceAlignment: boolean;
    ffmpeg: boolean;
    headlessBrowser: boolean;
    canNarrateLocal: boolean;
    canNarrateSystem: boolean;
    canSnapshot: boolean;
    canRender: boolean;
    skillBundled: boolean;
  };
  voices: typeof PRESET_VOICES;
  templates: Array<{ id: string; name: string; englishName: string; summary: string }>;
  fonts: Array<{ id: string; name: string; description: string }>;
}

function findRepoRoot(): string {
  // Works both from source (electron/cli) and compiled (dist-electron/electron/cli).
  const candidates = [
    path.resolve(__dirname, '..', '..'),
    path.resolve(__dirname, '..', '..', '..'),
    process.cwd()
  ];
  for (const candidate of candidates) {
    if (existsSync(path.join(candidate, 'package.json'))) return candidate;
  }
  return process.cwd();
}

function findOnPath(commands: string[]): string | undefined {
  const finder = process.platform === 'win32' ? 'where' : 'which';
  for (const command of commands) {
    try {
      const output = execFileSync(finder, [command], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
        windowsHide: true
      }).trim();
      const first = output.split(/\r?\n/u).map(line => line.trim()).find(Boolean);
      if (first && existsSync(first)) return first;
    } catch { /* try next candidate */ }
  }
  return undefined;
}

function firstExisting(candidates: Array<string | undefined>): string | undefined {
  for (const candidate of candidates) {
    if (candidate && existsSync(candidate)) return path.resolve(candidate);
  }
  return undefined;
}

function macOsBrowserCandidates(): string[] {
  const home = os.homedir();
  return [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
    '/Applications/Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary',
    path.join(home, 'Applications', 'Google Chrome.app', 'Contents', 'MacOS', 'Google Chrome'),
    path.join(home, 'Applications', 'Chromium.app', 'Contents', 'MacOS', 'Chromium')
  ];
}

export function resolveCliEnvironment(
  overrides: Partial<CliEnvironment> = {},
  platform: NodeJS.Platform = process.platform
): CliEnvironment {
  const repoRoot = overrides.repoRoot ?? findRepoRoot();
  const packagedResources = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
  const resourceRoot = path.resolve(
    overrides.resourceRoot
    ?? process.env.VOXWEAVE_RESOURCE_ROOT
    ?? (packagedResources && existsSync(path.join(packagedResources, 'ffmpeg')) ? packagedResources : path.join(repoRoot, 'resources'))
  );
  const modelRoot = path.resolve(
    overrides.modelRoot
    ?? process.env.VOXWEAVE_MODEL_ROOT
    ?? resourceRoot
  );
  const userDataDir = path.resolve(
    overrides.userDataDir
    ?? process.env.VOXWEAVE_USER_DATA
    ?? path.join(os.tmpdir(), 'frameskiff-cli')
  );

  const isWin = platform === 'win32';
  const isMac = platform === 'darwin';

  const enginePath = firstExisting([
    overrides.enginePath,
    process.env.VOXWEAVE_ENGINE,
    path.join(resourceRoot, 'engine', isWin ? 'qwen_tts.exe' : 'qwen_tts')
  ]);

  const resolvedModel = narrationModelPath(modelRoot, undefined, overrides.modelDir ?? process.env.VOXWEAVE_MODEL);
  const modelDir = firstExisting([
    overrides.modelDir,
    process.env.VOXWEAVE_MODEL,
    resolvedModel,
    path.join(resourceRoot, 'models', DEFAULT_TTS_MODEL)
  ]);

  const ffmpegPath = firstExisting([
    overrides.ffmpegPath,
    process.env.VOXWEAVE_FFMPEG,
    path.join(resourceRoot, 'ffmpeg', isWin ? 'ffmpeg.exe' : 'ffmpeg'),
    ...(isMac ? ['/opt/homebrew/bin/ffmpeg', '/usr/local/bin/ffmpeg'] : [])
  ]) ?? findOnPath(isWin ? ['ffmpeg.exe', 'ffmpeg'] : ['ffmpeg']);

  const ffprobePath = firstExisting([
    overrides.ffprobePath,
    process.env.VOXWEAVE_FFPROBE,
    path.join(resourceRoot, 'ffmpeg', isWin ? 'ffprobe.exe' : 'ffprobe'),
    ...(isMac ? ['/opt/homebrew/bin/ffprobe', '/usr/local/bin/ffprobe'] : [])
  ]) ?? findOnPath(isWin ? ['ffprobe.exe', 'ffprobe'] : ['ffprobe']);

  const chromePath = firstExisting([
    overrides.chromePath,
    process.env.VOXWEAVE_CHROME,
    ...(isWin ? [
      path.join(resourceRoot, 'browser', 'chrome-headless-shell-win64', 'chrome-headless-shell.exe')
    ] : isMac ? [
      path.join(resourceRoot, 'browser', 'chrome-headless-shell-mac-arm64', 'chrome-headless-shell'),
      path.join(resourceRoot, 'browser', 'chrome-headless-shell-mac-x64', 'chrome-headless-shell'),
      ...macOsBrowserCandidates()
    ] : [
      path.join(resourceRoot, 'browser', 'chrome-headless-shell-linux64', 'chrome-headless-shell'),
      '/usr/bin/chromium',
      '/usr/bin/chromium-browser',
      '/usr/bin/google-chrome',
      '/usr/bin/google-chrome-stable'
    ])
  ]) ?? findOnPath(
    isWin
      ? ['chrome-headless-shell.exe', 'chrome.exe', 'msedge.exe']
      : ['chrome-headless-shell', 'chromium', 'chromium-browser', 'google-chrome', 'google-chrome-stable']
  );

  const senseVoiceDir = firstExisting([
    overrides.senseVoiceDir,
    process.env.VOXWEAVE_SENSEVOICE,
    path.join(modelRoot, 'models', 'sensevoice-small'),
    path.join(resourceRoot, 'models', 'sensevoice-small')
  ]);

  const skillDir = firstExisting([
    overrides.skillDir,
    path.join(resourceRoot, 'skills', 'frameskiff-video'),
    path.join(repoRoot, 'skills', 'frameskiff-video')
  ]);

  const systemTtsPath = overrides.systemTtsPath === ''
    ? undefined
    : firstExisting([
      overrides.systemTtsPath,
      ...(isMac ? ['/usr/bin/say'] : [])
    ]);

  return {
    repoRoot,
    resourceRoot,
    modelRoot,
    userDataDir,
    enginePath,
    modelDir,
    ffmpegPath,
    ffprobePath,
    chromePath,
    senseVoiceDir,
    skillDir,
    systemTtsPath
  };
}

export async function inspectCliEnvironment(version: string, overrides: Partial<CliEnvironment> = {}): Promise<CliDoctorReport> {
  const paths = resolveCliEnvironment(overrides);
  const hasModelWeights = Boolean(paths.modelDir && existsSync(path.join(paths.modelDir, 'config.json')));
  const localTts = Boolean(paths.enginePath && hasModelWeights);
  const systemTts = Boolean(paths.systemTtsPath && paths.ffmpegPath);
  const senseVoiceAlignment = Boolean(paths.senseVoiceDir && existsSync(path.join(paths.senseVoiceDir, 'tokens.txt')));
  const ffmpeg = Boolean(paths.ffmpegPath && paths.ffprobePath);
  const headlessBrowser = Boolean(paths.chromePath);

  return {
    version,
    platform: process.platform,
    arch: process.arch,
    nodeVersion: process.version,
    paths,
    capabilities: {
      localTts,
      systemTts,
      senseVoiceAlignment,
      ffmpeg,
      headlessBrowser,
      canNarrateLocal: localTts,
      canNarrateSystem: systemTts,
      canSnapshot: headlessBrowser,
      canRender: headlessBrowser && ffmpeg,
      skillBundled: Boolean(paths.skillDir && existsSync(path.join(paths.skillDir, 'SKILL.md')))
    },
    voices: PRESET_VOICES,
    templates: PACKAGING_TEMPLATES.map(item => ({
      id: item.id,
      name: item.name,
      englishName: item.englishName,
      summary: item.summary
    })),
    fonts: BUILTIN_FONT_PRESETS.map(item => ({
      id: item.id,
      name: item.name,
      description: item.description
    }))
  };
}

export async function loadDeclarativeTemplatePack(packPath: string): Promise<{ pack: DeclarativeTemplatePack; baseDir: string }> {
  const resolved = path.resolve(packPath);
  const info = await stat(resolved);
  const manifestPath = info.isDirectory() ? path.join(resolved, 'template.json') : resolved;
  const baseDir = path.dirname(manifestPath);
  const raw = JSON.parse(await readFile(manifestPath, 'utf8'));
  const parsed = DeclarativeTemplatePackSchema.parse(raw);
  const pack: DeclarativeTemplatePack = parsed.cssFile && !path.isAbsolute(parsed.cssFile)
    ? { ...parsed, cssFile: path.resolve(baseDir, parsed.cssFile) }
    : parsed;
  return { pack, baseDir };
}

export function emitCliResult(payload: unknown, options: { json?: boolean; text?: string } = {}): void {
  if (options.json) {
    process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
    return;
  }
  if (options.text) {
    process.stdout.write(`${options.text.trimEnd()}\n`);
    return;
  }
  process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
}
