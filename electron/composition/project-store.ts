import { randomUUID } from 'node:crypto';
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { EditPlanSchema, type EditPlan } from '../../shared/edit-plan.js';
import type { ProjectSummary } from '../../shared/types.js';

function safeProjectId(id: string): string {
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(id)) throw new Error('无效的工程 ID');
  return id;
}

export async function directorySizeBytes(dir: string): Promise<number> {
  let total = 0;
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return 0;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      total += await directorySizeBytes(full);
    } else if (entry.isFile()) {
      const info = await stat(full).catch(() => undefined);
      total += info?.size ?? 0;
    }
  }
  return total;
}

function aspectRatioOf(canvas: EditPlan['canvas']): ProjectSummary['aspectRatio'] {
  if (canvas.width === canvas.height) return '1:1';
  return canvas.width > canvas.height ? '16:9' : '9:16';
}

function summarizeTitle(script: string): string {
  const firstLine = script.trim().split(/[\r\n。！？!?]+/u).find(part => part.trim())?.trim() || script.trim();
  const chars = Array.from(firstLine);
  return chars.length <= 28 ? firstLine : `${chars.slice(0, 27).join('')}…`;
}

export class EditPlanStore {
  constructor(private readonly root: string) {}

  async save(input: EditPlan): Promise<string> {
    const plan = EditPlanSchema.parse(input);
    const projectDir = path.join(this.root, safeProjectId(plan.id));
    const revisionsDir = path.join(projectDir, 'revisions');
    await mkdir(revisionsDir, { recursive: true });

    const json = `${JSON.stringify(plan, null, 2)}\n`;
    const revisionPath = path.join(revisionsDir, `${String(plan.revision).padStart(4, '0')}.json`);
    const currentPath = path.join(projectDir, 'edit-plan.json');
    const temporaryPath = path.join(projectDir, `.edit-plan.${process.pid}.${randomUUID()}.tmp`);

    try {
      await writeFile(revisionPath, json, { encoding: 'utf8', flag: 'wx' });
    } catch (error) {
      const code = error instanceof Error && 'code' in error ? error.code : undefined;
      if (code !== 'EEXIST') throw error;
      const existing = await readFile(revisionPath, 'utf8');
      if (existing !== json) throw new Error(`工程修订版 ${plan.revision} 已存在且内容不同`);
    }

    try {
      await writeFile(temporaryPath, json, 'utf8');
      await rename(temporaryPath, currentPath);
    } finally {
      await rm(temporaryPath, { force: true });
    }
    return currentPath;
  }

  async read(id: string): Promise<EditPlan> {
    const file = path.join(this.root, safeProjectId(id), 'edit-plan.json');
    const json: unknown = JSON.parse(await readFile(file, 'utf8'));
    return EditPlanSchema.parse(json);
  }

  async list(): Promise<ProjectSummary[]> {
    let entries;
    try {
      entries = await readdir(this.root, { withFileTypes: true });
    } catch {
      return [];
    }
    const items: ProjectSummary[] = [];
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(entry.name)) continue;
      try {
        const plan = await this.read(entry.name);
        const sizeBytes = await directorySizeBytes(path.join(this.root, entry.name));
        items.push({
          id: plan.id,
          title: summarizeTitle(plan.input.script),
          script: plan.input.script,
          templateId: plan.template.id,
          aspectRatio: aspectRatioOf(plan.canvas),
          sceneCount: plan.scenes.length,
          status: plan.status,
          revision: plan.revision,
          updatedAt: plan.updatedAt,
          sizeBytes
        });
      } catch {
        // Ignore partial or unreadable legacy directories.
      }
    }
    return items.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  async delete(id: string): Promise<number> {
    const dir = path.join(this.root, safeProjectId(id));
    const size = await directorySizeBytes(dir);
    await rm(dir, { recursive: true, force: true });
    return size;
  }

  async clearTempPreviews(activeProject?: { id: string; revision: number }): Promise<{ freedBytes: number; removedDirs: number }> {
    let entries;
    try {
      entries = await readdir(this.root, { withFileTypes: true });
    } catch {
      return { freedBytes: 0, removedDirs: 0 };
    }
    let freedBytes = 0;
    let removedDirs = 0;
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const projectDir = path.join(this.root, entry.name);
      for (const tempFolder of ['exports', 'publish-video']) {
        const target = path.join(projectDir, tempFolder);
        const size = await directorySizeBytes(target);
        if (size > 0) {
          await rm(target, { recursive: true, force: true });
          freedBytes += size;
          removedDirs++;
        }
      }
      const previewRoot = path.join(projectDir, 'preview');
      const previewEntries = await readdir(previewRoot, { withFileTypes: true }).catch(() => []);
      let keepName: string | undefined;
      if (activeProject && activeProject.id === entry.name) {
        const exact = `r${activeProject.revision}`;
        if (previewEntries.some(sub => sub.isDirectory() && sub.name === exact)) {
          keepName = exact;
        } else {
          // After MP4 export bumps revision without rebuilding preview, preserve the latest existing preview dir.
          const latest = previewEntries
            .filter(sub => sub.isDirectory() && /^r\d+$/u.test(sub.name))
            .sort((a, b) => Number(b.name.slice(1)) - Number(a.name.slice(1)))[0];
          keepName = latest?.name;
        }
      }
      for (const sub of previewEntries) {
        if (!sub.isDirectory() || sub.name === keepName) continue;
        const target = path.join(previewRoot, sub.name);
        const size = await directorySizeBytes(target);
        await rm(target, { recursive: true, force: true });
        freedBytes += size;
        removedDirs++;
      }
    }
    return { freedBytes, removedDirs };
  }

  async clearAll(keepProjectId?: string): Promise<{ freedBytes: number; removedProjects: number }> {
    let entries;
    try {
      entries = await readdir(this.root, { withFileTypes: true });
    } catch {
      return { freedBytes: 0, removedProjects: 0 };
    }
    let freedBytes = 0;
    let removedProjects = 0;
    for (const entry of entries) {
      if (!entry.isDirectory() || (keepProjectId && entry.name === keepProjectId)) continue;
      const target = path.join(this.root, entry.name);
      const size = await directorySizeBytes(target);
      await rm(target, { recursive: true, force: true });
      freedBytes += size;
      removedProjects++;
    }
    return { freedBytes, removedProjects };
  }
}
