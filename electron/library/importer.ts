import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { access, mkdir, readdir, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { expandKeywords } from '../../shared/keywords.js';
import { ImportAssetRequestSchema, MediaAssetSchema, type FolderImportReport, type ImportAssetRequest, type MediaAsset } from '../../shared/library.js';
import type { MediaProbe } from '../media/probe.js';
import type { LibraryDatabase } from './database.js';
import { automaticTags, cleanAutomaticTags } from './tags.js';

const execFileAsync = promisify(execFile);
const extensions = {
  video: new Set(['.mp4', '.mov', '.mkv', '.webm', '.avi', '.m4v']),
  image: new Set(['.jpg', '.jpeg', '.png', '.webp', '.avif', '.gif']),
  audio: new Set(['.wav', '.flac', '.mp3', '.ogg', '.opus', '.m4a', '.aac'])
};

export function isSupportedMediaFile(file: string, allowedTypes?: MediaAsset['type'][]): boolean {
  const extension = path.extname(file).toLowerCase();
  const types = allowedTypes?.length ? allowedTypes : (['video', 'image', 'audio'] as const);
  return types.some(type => extensions[type].has(extension));
}

export async function scanMediaFolder(folderPath: string, options: {
  maxDepth?: number; maxFiles?: number; types?: MediaAsset['type'][];
} = {}): Promise<{ files: string[]; skippedCount: number; truncated: boolean }> {
  const maxDepth = options.maxDepth ?? 6;
  const maxFiles = options.maxFiles ?? 1000;
  const root = path.resolve(folderPath);
  const info = await stat(root);
  if (!info.isDirectory()) throw new Error('请选择有效的素材文件夹');

  const files: string[] = [];
  let skippedCount = 0;
  let truncated = false;

  async function walk(directory: string, depth: number): Promise<void> {
    if (truncated) return;
    const entries = await readdir(directory, { withFileTypes: true });
    entries.sort((left, right) => left.name.localeCompare(right.name));
    for (const entry of entries) {
      if (entry.name.startsWith('.') || entry.isSymbolicLink()) continue;
      const fullPath = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        if (depth < maxDepth) await walk(fullPath, depth + 1);
        continue;
      }
      if (!entry.isFile()) continue;
      if (!isSupportedMediaFile(fullPath, options.types)) {
        skippedCount++;
        continue;
      }
      if (files.length >= maxFiles) {
        truncated = true;
        return;
      }
      files.push(fullPath);
    }
  }

  await walk(root, 0);
  return { files, skippedCount, truncated };
}

async function fingerprint(file: string, signal?: AbortSignal): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file, { signal })) hash.update(chunk as Buffer);
  return hash.digest('hex');
}

function mediaType(file: string): MediaAsset['type'] {
  const extension = path.extname(file).toLowerCase();
  for (const [type, values] of Object.entries(extensions)) if (values.has(extension)) return type as MediaAsset['type'];
  throw new Error(`不支持的素材格式：${extension || '无扩展名'}`);
}

export interface Thumbnailer { create(input: string, output: string, type: MediaAsset['type']): Promise<void> }

export class FfmpegThumbnailer implements Thumbnailer {
  constructor(private readonly ffmpegPath: string) {}
  async create(input: string, output: string, type: MediaAsset['type']): Promise<void> {
    if (type === 'audio') return;
    const seek = type === 'video' ? ['-ss', '0.3'] : [];
    await execFileAsync(this.ffmpegPath, ['-y', '-hide_banner', '-loglevel', 'error', ...seek, '-i', input,
      '-frames:v', '1', '-vf', "scale='min(640,iw)':-2", output], { windowsHide: true, maxBuffer: 4 * 1024 * 1024 });
  }
}

export class AssetImporter {
  constructor(
    private readonly database: LibraryDatabase,
    private readonly probe: MediaProbe,
    private readonly derivedDir: string,
    private readonly thumbnailer?: Thumbnailer
  ) {}

  async import(inputValue: ImportAssetRequest, online?: {
    name: string; signal: AbortSignal; type: MediaAsset['type']; minDurationMs: number;
  }, extraAutoTags?: string[]): Promise<MediaAsset> {
    const input = ImportAssetRequestSchema.parse(inputValue);
    const resolvedPath = path.resolve(input.filePath);
    await access(resolvedPath);
    const hash = await fingerprint(resolvedPath, online?.signal);
    const validate = (type: MediaAsset['type'], durationMs?: number) => {
      online?.signal.throwIfAborted();
      if (online && (type !== online.type || (type === 'video' && (durationMs ?? 0) < Math.max(1, online.minDurationMs))))
        throw new Error('素材类型或时长不符');
    };
    const reuse = (asset: MediaAsset) => {
      if (!online) return asset;
      validate(asset.type, asset.durationMs);
      const licenses = [asset.license, ...(asset.additionalLicenses ?? [])];
      if (licenses.some(license => JSON.stringify(license) === JSON.stringify(input.license))) return asset;
      if (asset.license.status === 'unknown') return this.database.upsert({ ...asset, license: input.license, additionalLicenses: licenses });
      return this.database.upsert({ ...asset, additionalLicenses: [...(asset.additionalLicenses ?? []), input.license] });
    };
    const existing = this.database.byFingerprint(hash);
    if (existing) return reuse(existing);
    // Handle re-importing an edited/replaced file at the same filePath without hitting UNIQUE(file_path).
    const samePathExisting = this.database.byFilePath(resolvedPath);
    const type = mediaType(resolvedPath);
    const metadata = await this.probe.probe(resolvedPath);
    validate(type, metadata.durationMs);
    const id = samePathExisting?.id ?? randomUUID();
    await mkdir(this.derivedDir, { recursive: true });
    const thumbnailPath = type === 'audio' || !this.thumbnailer ? undefined : path.join(this.derivedDir, `${id}.jpg`);
    let saved = false;
    try {
      if (thumbnailPath) await this.thumbnailer!.create(resolvedPath, thumbnailPath, type);
      online?.signal.throwIfAborted();
      const duplicate = this.database.byFingerprint(hash);
      if (duplicate) return reuse(duplicate);
      const name = online?.name || path.basename(resolvedPath);
      const generated = automaticTags({ ...metadata, filePath: resolvedPath, name: online?.name, type, transcript: '', license: input.license });
      const cachedVision = type === 'audio' ? undefined : this.database.visionByFingerprint(hash);
      const autoTags = [...new Set([
        ...(online ? [...generated, ...input.tags] : generated),
        ...(extraAutoTags ?? []),
        ...(cachedVision?.tags ?? [])
      ])].slice(0, 100);
      const manualTags = online
        ? (samePathExisting?.manualTags ?? [])
        : [...new Set([...(samePathExisting?.manualTags ?? []), ...input.tags])];
      const asset = this.database.upsert(MediaAssetSchema.parse({
        id, filePath: resolvedPath, fingerprint: hash, type, name, durationMs: metadata.durationMs,
        width: metadata.width, height: metadata.height, fps: metadata.fps, hasAudio: metadata.hasAudio, thumbnailPath,
        tags: [...new Set([...manualTags, ...autoTags])], autoTags, manualTags,
        ...(cachedVision ? {
          visualDescription: cachedVision.description,
          visualTags: cachedVision.tags,
          visionAnalyzedAt: cachedVision.analyzedAt
        } : {}),
        transcript: samePathExisting?.transcript ?? '',
        license: samePathExisting && !online ? samePathExisting.license : input.license,
        createdAt: samePathExisting?.createdAt ?? new Date().toISOString()
      }));
      saved = true;
      return asset;
    } finally {
      if (!saved && thumbnailPath && thumbnailPath !== samePathExisting?.thumbnailPath) {
        await rm(thumbnailPath, { force: true }).catch(() => undefined);
      }
    }
  }

  async importFolder(folderPath: string, options: {
    groupId?: string; types?: MediaAsset['type'][]; maxDepth?: number; maxFiles?: number;
  } = {}): Promise<FolderImportReport> {
    const resolvedDir = path.resolve(folderPath);
    const scanned = await scanMediaFolder(resolvedDir, {
      maxDepth: options.maxDepth, maxFiles: options.maxFiles, types: options.types
    });
    if (!scanned.files.length && !options.groupId) {
      throw new Error('所选文件夹中没有可导入的视频、图片或音频文件');
    }
    const existingGroup = options.groupId ? this.database.groupById(options.groupId) : undefined;
    if (options.groupId && !existingGroup) throw new Error('素材组不存在');
    const folderName = path.basename(resolvedDir) || '未命名素材组';
    const group = existingGroup ?? this.database.createOrGetGroup({ name: folderName, sourceDir: resolvedDir });
    const folderTags = cleanAutomaticTags(expandKeywords(group.name));
    const knownIds = this.database.listAllIds();
    const slotResults: Array<{ asset?: MediaAsset; isNew?: boolean; error?: { name: string; message: string } }> = new Array(scanned.files.length);

    // Process up to 4 files concurrently for faster hashing/probing/thumbnailing while preserving output order.
    let cursor = 0;
    const workerCount = Math.max(1, Math.min(4, scanned.files.length));
    await Promise.all(Array.from({ length: workerCount }, async () => {
      while (cursor < scanned.files.length) {
        const index = cursor++;
        const filePath = scanned.files[index];
        try {
          const asset = await this.import(ImportAssetRequestSchema.parse({ filePath }), undefined, folderTags);
          slotResults[index] = { asset, isNew: !knownIds.has(asset.id) };
        } catch (error) {
          slotResults[index] = { error: { name: path.basename(filePath), message: error instanceof Error ? error.message : String(error) } };
        }
      }
    }));

    const assets: MediaAsset[] = [];
    const errors: Array<{ name: string; message: string }> = [];
    let addedCount = 0;
    let existingCount = 0;
    const seenInBatch = new Set<string>();
    for (const slot of slotResults) {
      if (!slot) continue;
      if (slot.error) { errors.push(slot.error); continue; }
      if (!slot.asset) continue;
      if (slot.isNew && !seenInBatch.has(slot.asset.id)) {
        seenInBatch.add(slot.asset.id);
        addedCount++;
      } else {
        existingCount++;
      }
      assets.push(slot.asset);
    }

    const updatedGroup = this.database.addAssetsToGroup(group.id, assets.map(asset => asset.id));
    const refreshed = this.database.byIds(assets.map(asset => asset.id));
    return {
      group: updatedGroup,
      assets: assets.map(asset => refreshed.get(asset.id) ?? asset),
      addedCount,
      existingCount,
      skippedCount: scanned.skippedCount,
      truncated: scanned.truncated,
      errors
    };
  }
}
