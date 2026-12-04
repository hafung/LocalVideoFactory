import { mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  bundleWindowsRuntimeAndVerify,
  findVcRuntimeDir,
  REQUIRED_VC_DLLS,
  verifyPackagedWindowsApp
} from './after-pack-windows.mjs';

const temporaryDirs: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryDirs.splice(0).map(dir => rm(dir, { recursive: true, force: true })));
});

async function createFakePackagedApp() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'frameskiff-afterpack-'));
  temporaryDirs.push(root);
  const appOutDir = path.join(root, 'win-unpacked');
  const redistDir = path.join(root, 'vc-redist');

  const files = [
    path.join(appOutDir, 'FrameSkiff.exe'),
    path.join(appOutDir, 'resources', 'app.asar'),
    path.join(appOutDir, 'resources', 'app.asar.unpacked', 'node_modules', '@node-rs', 'jieba-win32-x64-msvc', 'jieba.win32-x64-msvc.node'),
    path.join(appOutDir, 'resources', 'app.asar.unpacked', 'node_modules', '@koromix', 'koffi-win32-x64', 'win32_x64', 'koffi.node'),
    path.join(appOutDir, 'resources', 'app.asar.unpacked', 'node_modules', 'sherpa-onnx-win-x64', 'sherpa-onnx.node'),
    path.join(appOutDir, 'resources', 'semantic', 'runtime', 'llama-server.exe')
  ];
  for (const file of files) {
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, 'fixture-binary');
  }

  await mkdir(redistDir, { recursive: true });
  for (const dll of [...REQUIRED_VC_DLLS, 'concrt140.dll']) {
    await writeFile(path.join(redistDir, dll.toUpperCase()), `dll:${dll}`);
  }
  return { appOutDir, redistDir };
}

describe('after-pack-windows', () => {
  it('bundles VC++ runtime DLLs into app root, jieba addon dir, and semantic runtime dir', async () => {
    const { appOutDir, redistDir } = await createFakePackagedApp();
    const result = await bundleWindowsRuntimeAndVerify(appOutDir, { overrideDir: redistDir });

    expect(result.runtimeSourceDir).toBe(redistDir);
    expect(result.bundledDlls).toEqual(['vcruntime140.dll', 'vcruntime140_1.dll', 'msvcp140.dll', 'concrt140.dll']);

    for (const dll of ['vcruntime140.dll', 'vcruntime140_1.dll', 'msvcp140.dll', 'concrt140.dll']) {
      expect((await stat(path.join(appOutDir, dll))).isFile()).toBe(true);
      expect((await stat(path.join(appOutDir, 'resources', 'semantic', 'runtime', dll))).isFile()).toBe(true);
    }

    const jiebaDir = path.join(appOutDir, 'resources', 'app.asar.unpacked', 'node_modules', '@node-rs', 'jieba-win32-x64-msvc');
    expect((await stat(path.join(jiebaDir, 'vcruntime140.dll'))).isFile()).toBe(true);
    expect((await stat(path.join(jiebaDir, 'vcruntime140_1.dll'))).isFile()).toBe(true);

    const verified = await verifyPackagedWindowsApp(appOutDir);
    expect(verified.addons['jieba.win32-x64-msvc.node']).toContain('jieba.win32-x64-msvc.node');
  });

  it('fails verification when jieba native addon is missing from app.asar.unpacked', async () => {
    const { appOutDir, redistDir } = await createFakePackagedApp();
    await rm(
      path.join(appOutDir, 'resources', 'app.asar.unpacked', 'node_modules', '@node-rs', 'jieba-win32-x64-msvc', 'jieba.win32-x64-msvc.node')
    );

    await expect(bundleWindowsRuntimeAndVerify(appOutDir, { overrideDir: redistDir })).rejects.toThrow(
      /jieba\.win32-x64-msvc\.node/u
    );
  });

  it('fails when VC++ runtime DLLs cannot be located', async () => {
    const emptyDir = await mkdtemp(path.join(os.tmpdir(), 'frameskiff-empty-vc-'));
    temporaryDirs.push(emptyDir);
    await expect(findVcRuntimeDir({ searchDirs: [emptyDir] })).rejects.toThrow(/vcruntime140\.dll/u);
  });
});
