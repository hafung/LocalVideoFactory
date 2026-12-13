import { mkdir, readdir, readFile, writeFile, rename, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { TalkHighlightsSchema, TalkProjectSchema, type TalkHighlights, type TalkProject } from '../../shared/talking-head.js';

async function dirSizeBytes(dirPath: string): Promise<number> {
  let total = 0;
  let entries;
  try { entries = await readdir(dirPath, { withFileTypes: true }); }
  catch { return 0; }
  for (const entry of entries) {
    const full = path.join(dirPath, entry.name);
    if (entry.isDirectory()) total += await dirSizeBytes(full);
    else if (entry.isFile()) {
      const info = await stat(full).catch(() => undefined);
      if (info) total += info.size;
    }
  }
  return total;
}

export class TalkProjectStore {
  constructor(readonly root: string) {}
  directory(id: string): string { return path.join(this.root, z.string().uuid().parse(id)); }
  async read(id: string): Promise<TalkProject> {
    return TalkProjectSchema.parse(JSON.parse(await readFile(path.join(this.directory(id), 'project.json'), 'utf8')));
  }
  async readHighlights(id: string): Promise<TalkHighlights> {
    try { return TalkHighlightsSchema.parse(JSON.parse(await readFile(path.join(this.directory(id), 'highlights.json'), 'utf8'))); }
    catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return { version: 1, goal: '', items: [] };
      throw error;
    }
  }
  async saveHighlights(id: string, input: TalkHighlights): Promise<TalkHighlights> {
    const value = TalkHighlightsSchema.parse(input);
    const directory = this.directory(id);
    const temporary = path.join(directory, `.highlights-${randomUUID()}.tmp`);
    try {
      await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`);
      await rename(temporary, path.join(directory, 'highlights.json'));
      return value;
    } finally { await rm(temporary, { force: true }); }
  }
  async save(input: TalkProject): Promise<void> {
    const project = TalkProjectSchema.parse(input);
    const directory = this.directory(project.id);
    const revisions = path.join(directory, 'revisions');
    const currentFile = path.join(directory, 'project.json');
    const json = `${JSON.stringify(project, null, 2)}\n`;
    let current: TalkProject | undefined;
    try { current = await this.read(project.id); }
    catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error;
    }
    if (current?.revision === project.revision && JSON.stringify(current) === JSON.stringify(project)) return;
    if (project.revision !== (current?.revision ?? 0) + 1) throw new Error('口播工程修订号冲突');

    // IPC serializes writes to each project. Only project.json advances the committed
    // revision. If its rename fails, the next save may replace the unfinished revision.
    await mkdir(revisions, { recursive: true });
    const id = randomUUID();
    const temporaryRevision = path.join(revisions, `.${id}.tmp`);
    const temporaryCurrent = path.join(directory, `.project-${id}.tmp`);
    try {
      await writeFile(temporaryRevision, json);
      await writeFile(temporaryCurrent, json);
      await rename(temporaryRevision, path.join(revisions, `${project.revision}.json`));
      await rename(temporaryCurrent, currentFile);
      // Keep only the latest 12 revision snapshots to prevent unbounded JSON bloat.
      const revFiles = await readdir(revisions).catch(() => []);
      const numeric = revFiles
        .filter(name => /^\d+\.json$/u.test(name))
        .sort((a, b) => Number(b.slice(0, -5)) - Number(a.slice(0, -5)));
      if (numeric.length > 12) {
        await Promise.allSettled(numeric.slice(12).map(name => rm(path.join(revisions, name), { force: true })));
      }
    } finally {
      await Promise.allSettled([temporaryRevision, temporaryCurrent].map(file => rm(file, { force: true })));
    }
  }

  async clearTempCache(activeProjectId?: string, keepPreviewFolder?: string): Promise<{ freedBytes: number; removedDirs: number }> {
    let entries;
    try { entries = await readdir(this.root, { withFileTypes: true }); }
    catch { return { freedBytes: 0, removedDirs: 0 }; }
    let freedBytes = 0;
    let removedDirs = 0;
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const projectDir = path.join(this.root, entry.name);
      const isActive = activeProjectId === entry.name;
      for (const tempFolder of ['exports', 'publish-video']) {
        const target = path.join(projectDir, tempFolder);
        const size = await dirSizeBytes(target);
        if (size > 0) {
          await rm(target, { recursive: true, force: true });
          freedBytes += size;
          removedDirs++;
        }
      }
      const previewRoot = path.join(projectDir, 'preview');
      const previewEntries = await readdir(previewRoot, { withFileTypes: true }).catch(() => []);
      for (const sub of previewEntries) {
        if (!sub.isDirectory()) continue;
        if (isActive && keepPreviewFolder && sub.name === keepPreviewFolder) continue;
        const target = path.join(previewRoot, sub.name);
        const size = await dirSizeBytes(target);
        await rm(target, { recursive: true, force: true });
        freedBytes += size;
        removedDirs++;
      }
      // Clean stale cached mixed WAVs (keep the newest 1 for the active project).
      const mediaDir = path.join(projectDir, 'media');
      const mediaFiles = await readdir(mediaDir, { withFileTypes: true }).catch(() => []);
      const mixFiles: Array<{ name: string; full: string; mtimeMs: number; size: number }> = [];
      for (const file of mediaFiles) {
        if (!file.isFile() || !/^mix-[\da-f]+\.wav$/iu.test(file.name)) continue;
        const full = path.join(mediaDir, file.name);
        const info = await stat(full).catch(() => undefined);
        if (info) mixFiles.push({ name: file.name, full, mtimeMs: info.mtimeMs, size: info.size });
      }
      mixFiles.sort((a, b) => b.mtimeMs - a.mtimeMs);
      const dropMix = isActive ? mixFiles.slice(1) : mixFiles;
      for (const item of dropMix) {
        await rm(item.full, { force: true }).catch(() => undefined);
        freedBytes += item.size;
      }
      // Clean old revision snapshots beyond the latest 3.
      const revDir = path.join(projectDir, 'revisions');
      const revFiles = (await readdir(revDir).catch(() => []))
        .filter(name => /^\d+\.json$/u.test(name))
        .sort((a, b) => Number(b.slice(0, -5)) - Number(a.slice(0, -5)));
      for (const old of revFiles.slice(3)) {
        const full = path.join(revDir, old);
        const info = await stat(full).catch(() => undefined);
        await rm(full, { force: true }).catch(() => undefined);
        if (info) freedBytes += info.size;
      }
    }
    return { freedBytes, removedDirs };
  }
}
