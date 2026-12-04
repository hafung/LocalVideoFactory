import { execFile } from 'node:child_process';
import { copyFile, readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export const REQUIRED_VC_DLLS = ['vcruntime140.dll', 'vcruntime140_1.dll', 'msvcp140.dll'];
export const JIEBA_VC_DLLS = ['vcruntime140.dll', 'vcruntime140_1.dll'];
export const OPTIONAL_VC_DLLS = ['concrt140.dll'];
export const REQUIRED_UNPACKED_NATIVE_ADDONS = [
  'jieba.win32-x64-msvc.node',
  'koffi.node',
  'sherpa-onnx.node'
];

async function isNonEmptyFile(filePath) {
  try {
    const info = await stat(filePath);
    return info.isFile() && info.size > 0;
  } catch {
    return false;
  }
}

async function isDirectory(dirPath) {
  try {
    return (await stat(dirPath)).isDirectory();
  } catch {
    return false;
  }
}

async function resolveDirectoryFilesMap(dirPath) {
  try {
    const entries = await readdir(dirPath, { withFileTypes: true });
    const map = new Map();
    for (const entry of entries) {
      if (entry.isFile()) map.set(entry.name.toLowerCase(), path.join(dirPath, entry.name));
    }
    return map;
  } catch {
    return null;
  }
}

function compareDescVersion(a, b) {
  const partsA = a.split('.').map(part => Number.parseInt(part, 10));
  const partsB = b.split('.').map(part => Number.parseInt(part, 10));
  const length = Math.max(partsA.length, partsB.length);
  for (let i = 0; i < length; i++) {
    const numA = Number.isNaN(partsA[i]) ? -1 : partsA[i];
    const numB = Number.isNaN(partsB[i]) ? -1 : partsB[i];
    if (numA !== numB) return numB - numA;
  }
  return b.localeCompare(a);
}

async function collectCrtDirsFromRedistBase(redistBase) {
  const results = [];
  if (!(await isDirectory(redistBase))) return results;
  // Direct x64\Microsoft.VC14*.CRT under VCToolsRedistDir
  const directX64 = path.join(redistBase, 'x64');
  if (await isDirectory(directX64)) {
    const subdirs = (await readdir(directX64, { withFileTypes: true }))
      .filter(entry => entry.isDirectory() && /^microsoft\.vc14\d*\.crt$/iu.test(entry.name))
      .map(entry => entry.name)
      .sort(compareDescVersion);
    for (const sub of subdirs) results.push(path.join(directX64, sub));
  }
  // Versioned subdirs under VC\Redist\MSVC\<version>\x64\Microsoft.VC14*.CRT
  const versionDirs = (await readdir(redistBase, { withFileTypes: true }))
    .filter(entry => entry.isDirectory() && /^\d+(?:\.\d+)+$/u.test(entry.name))
    .map(entry => entry.name)
    .sort(compareDescVersion);
  for (const version of versionDirs) {
    const x64Dir = path.join(redistBase, version, 'x64');
    if (!(await isDirectory(x64Dir))) continue;
    const subdirs = (await readdir(x64Dir, { withFileTypes: true }))
      .filter(entry => entry.isDirectory() && /^microsoft\.vc14\d*\.crt$/iu.test(entry.name))
      .map(entry => entry.name)
      .sort(compareDescVersion);
    for (const sub of subdirs) results.push(path.join(x64Dir, sub));
  }
  return results;
}

async function collectVisualStudioCandidates() {
  const candidates = [];
  const vsBases = [];

  const programFilesX86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
  const vswhere = path.join(programFilesX86, 'Microsoft Visual Studio', 'Installer', 'vswhere.exe');
  if (await isNonEmptyFile(vswhere)) {
    try {
      const { stdout } = await execFileAsync(vswhere, ['-latest', '-products', '*', '-property', 'installationPath'], {
        windowsHide: true,
        timeout: 10_000
      });
      const installPath = stdout.trim();
      if (installPath) vsBases.push(installPath);
    } catch {
      // Ignore vswhere errors and fall through to static search paths.
    }
  }

  for (const root of [process.env.ProgramFiles || 'C:\\Program Files', programFilesX86]) {
    const vsRoot = path.join(root, 'Microsoft Visual Studio');
    if (!(await isDirectory(vsRoot))) continue;
    const years = (await readdir(vsRoot, { withFileTypes: true }))
      .filter(entry => entry.isDirectory())
      .map(entry => entry.name)
      .sort(compareDescVersion);
    for (const year of years) {
      const yearDir = path.join(vsRoot, year);
      const editions = (await readdir(yearDir, { withFileTypes: true }))
        .filter(entry => entry.isDirectory())
        .map(entry => entry.name);
      for (const edition of editions) {
        vsBases.push(path.join(yearDir, edition));
      }
    }
  }

  const seen = new Set();
  for (const base of vsBases) {
    const normalized = base.toLowerCase();
    if (seen.has(normalized)) continue;
    seen.add(normalized);
    candidates.push(...(await collectCrtDirsFromRedistBase(path.join(base, 'VC', 'Redist', 'MSVC'))));
  }
  return candidates;
}

/**
 * Locate a directory containing x64 Microsoft Visual C++ Redistributable DLLs.
 * Prefers official MSVC Redist directories and falls back to System32.
 */
export async function findVcRuntimeDir(options = {}) {
  const candidates = [];
  const explicitDir = options.overrideDir ?? process.env.VOXWEAVE_VC_REDIST_DIR;
  if (explicitDir) candidates.push(explicitDir);

  if (options.searchDirs) {
    candidates.push(...options.searchDirs);
  } else {
    if (process.env.VCToolsRedistDir) {
      candidates.push(...(await collectCrtDirsFromRedistBase(process.env.VCToolsRedistDir)));
    }
    candidates.push(...(await collectVisualStudioCandidates()));
    const systemRoot = process.env.SystemRoot || 'C:\\Windows';
    candidates.push(path.join(systemRoot, 'System32'));
  }

  for (const dir of candidates) {
    const files = await resolveDirectoryFilesMap(dir);
    if (!files) continue;
    const hasAllRequired = REQUIRED_VC_DLLS.every(dll => files.has(dll.toLowerCase()));
    if (!hasAllRequired) continue;
    const resolved = {};
    for (const dll of [...REQUIRED_VC_DLLS, ...OPTIONAL_VC_DLLS]) {
      const match = files.get(dll.toLowerCase());
      if (match && (await isNonEmptyFile(match))) resolved[dll] = match;
    }
    if (REQUIRED_VC_DLLS.every(dll => Boolean(resolved[dll]))) {
      return { directory: dir, files: resolved };
    }
  }

  throw new Error(
    `Unable to locate Microsoft VC++ Redistributable x64 DLLs (${REQUIRED_VC_DLLS.join(', ')}). ` +
      'Install Visual C++ 2015-2022 Redistributable (x64) or set VOXWEAVE_VC_REDIST_DIR.'
  );
}

export async function findUnpackedFile(unpackedRoot, targetFilename) {
  if (!(await isDirectory(unpackedRoot))) return null;
  const targetLower = targetFilename.toLowerCase();
  const queue = [unpackedRoot];
  while (queue.length > 0) {
    const current = queue.shift();
    let entries;
    try {
      entries = await readdir(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const fullPath = path.join(current, entry.name);
      if (entry.isDirectory()) {
        queue.push(fullPath);
      } else if (entry.isFile() && entry.name.toLowerCase() === targetLower) {
        if (await isNonEmptyFile(fullPath)) return fullPath;
      }
    }
  }
  return null;
}

async function copyDllSet(sourceFiles, targetDir, dllNames) {
  for (const dll of dllNames) {
    const src = sourceFiles[dll];
    if (!src) continue;
    await copyFile(src, path.join(targetDir, dll));
  }
}

/**
 * Verify that the packaged Windows app directory contains unpacked native addons
 * and all required app-local VC++ runtime DLLs.
 */
export async function verifyPackagedWindowsApp(appOutDir) {
  const errors = [];
  const executable = path.join(appOutDir, 'FrameSkiff.exe');
  if (!(await isNonEmptyFile(executable))) errors.push('Missing executable: FrameSkiff.exe');

  const asar = path.join(appOutDir, 'resources', 'app.asar');
  if (!(await isNonEmptyFile(asar))) errors.push('Missing archive: resources/app.asar');

  const unpackedRoot = path.join(appOutDir, 'resources', 'app.asar.unpacked');
  const foundAddons = {};
  for (const addon of REQUIRED_UNPACKED_NATIVE_ADDONS) {
    const located = await findUnpackedFile(unpackedRoot, addon);
    if (!located) {
      errors.push(`Missing unpacked native addon under resources/app.asar.unpacked: ${addon}`);
    } else {
      foundAddons[addon] = located;
    }
  }

  for (const dll of REQUIRED_VC_DLLS) {
    if (!(await isNonEmptyFile(path.join(appOutDir, dll)))) {
      errors.push(`Missing app-root VC++ runtime DLL: ${dll}`);
    }
  }

  const jiebaAddon = foundAddons['jieba.win32-x64-msvc.node'];
  if (jiebaAddon) {
    const jiebaDir = path.dirname(jiebaAddon);
    for (const dll of JIEBA_VC_DLLS) {
      if (!(await isNonEmptyFile(path.join(jiebaDir, dll)))) {
        errors.push(`Missing VC++ runtime DLL next to jieba.win32-x64-msvc.node: ${dll}`);
      }
    }
  }

  const semanticRuntimeDir = path.join(appOutDir, 'resources', 'semantic', 'runtime');
  if (await isDirectory(semanticRuntimeDir)) {
    for (const dll of REQUIRED_VC_DLLS) {
      if (!(await isNonEmptyFile(path.join(semanticRuntimeDir, dll)))) {
        errors.push(`Missing semantic runtime VC++ DLL: resources/semantic/runtime/${dll}`);
      }
    }
  }

  if (errors.length > 0) {
    throw new Error(`Packaged Windows verification failed (${errors.length} issue(s)):\n  - ${errors.join('\n  - ')}`);
  }

  return {
    appOutDir,
    addons: foundAddons
  };
}

/**
 * Copy x64 VC++ Redistributable DLLs into app root, jieba native addon directory,
 * and semantic llama.cpp runtime directory, then verify the packaged output.
 */
export async function bundleWindowsRuntimeAndVerify(appOutDir, options = {}) {
  const unpackedRoot = path.join(appOutDir, 'resources', 'app.asar.unpacked');
  const jiebaAddon = await findUnpackedFile(unpackedRoot, 'jieba.win32-x64-msvc.node');
  if (!jiebaAddon) {
    throw new Error(
      `Missing unpacked native addon jieba.win32-x64-msvc.node under ${unpackedRoot}. ` +
        'Ensure @node-rs/jieba-win32-x64-msvc is installed and included in build.asarUnpack.'
    );
  }

  const runtime = await findVcRuntimeDir(options);
  const allDlls = [...REQUIRED_VC_DLLS, ...OPTIONAL_VC_DLLS.filter(dll => Boolean(runtime.files[dll]))];

  // 1. Next to FrameSkiff.exe (app root)
  await copyDllSet(runtime.files, appOutDir, allDlls);

  // 2. Next to jieba.win32-x64-msvc.node (priority #1 for LoadLibraryExW LOAD_WITH_ALTERED_SEARCH_PATH)
  await copyDllSet(runtime.files, path.dirname(jiebaAddon), JIEBA_VC_DLLS);

  // 3. Next to llama-server.exe (separate process whose app dir is resources/semantic/runtime)
  const semanticRuntimeDir = path.join(appOutDir, 'resources', 'semantic', 'runtime');
  if (await isDirectory(semanticRuntimeDir)) {
    await copyDllSet(runtime.files, semanticRuntimeDir, allDlls);
  }

  const verified = await verifyPackagedWindowsApp(appOutDir);
  return {
    runtimeSourceDir: runtime.directory,
    bundledDlls: allDlls,
    addons: verified.addons
  };
}

export async function smokeTestPackagedNativeBindings(appOutDir) {
  const exe = path.join(appOutDir, 'FrameSkiff.exe');
  const script = [
    "const { Jieba } = require(process.env.VOXWEAVE_SMOKE_ASAR + '/node_modules/@node-rs/jieba');",
    "const { dict } = require(process.env.VOXWEAVE_SMOKE_ASAR + '/node_modules/@node-rs/jieba/dict.js');",
    "const words = Jieba.withDict(dict).cut('帧舟视频工作台', true);",
    "if (!words.includes('视频')) throw new Error('Unexpected jieba output: ' + JSON.stringify(words));",
    "console.log('Packaged jieba OK:', words.join('/'));"
  ].join(' ');
  const { stdout } = await execFileAsync(exe, ['-e', script], {
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '1',
      VOXWEAVE_SMOKE_ASAR: path.join(appOutDir, 'resources', 'app.asar')
    },
    windowsHide: true,
    timeout: 30_000
  });
  const output = stdout.trim();
  if (!output.includes('Packaged jieba OK:')) {
    throw new Error(`Unexpected packaged jieba smoke output: ${output}`);
  }
  return output;
}

export default async function afterPack(context) {
  if (context?.electronPlatformName && context.electronPlatformName !== 'win32') return;
  const result = await bundleWindowsRuntimeAndVerify(context.appOutDir);
  console.log(
    `[afterPack] Bundled VC++ runtime (${result.bundledDlls.join(', ')}) from ${result.runtimeSourceDir} and verified native addons.`
  );
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const verifyOnly = args.includes('--verify-only');
  const smokeNative = args.includes('--smoke-native');
  const targetDir = args.find(arg => !arg.startsWith('--'));
  if (!targetDir) {
    console.error('Usage: node scripts/after-pack-windows.mjs [--verify-only] [--smoke-native] <win-unpacked-dir>');
    process.exit(1);
  }
  const resolvedTarget = path.resolve(targetDir);
  if (smokeNative) {
    const output = await smokeTestPackagedNativeBindings(resolvedTarget);
    console.log(output);
  } else if (verifyOnly) {
    const verified = await verifyPackagedWindowsApp(resolvedTarget);
    console.log(`Packaged Windows app verified: ${Object.keys(verified.addons).join(', ')} + VC++ runtime DLLs.`);
  } else {
    const result = await bundleWindowsRuntimeAndVerify(resolvedTarget);
    console.log(
      `Bundled VC++ runtime (${result.bundledDlls.join(', ')}) from ${result.runtimeSourceDir} and verified packaged app.`
    );
  }
}
