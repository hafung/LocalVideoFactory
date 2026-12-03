import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { copyFile, mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { inflateRawSync } from 'node:zlib';
import { z } from 'zod';
import {
  BUILTIN_FONT_PRESETS,
  DOWNLOADABLE_OFL_FONTS,
  defaultResolvedVideoFont,
  fontFormatFromPath,
  type ResolvedVideoFont,
  type VideoFontItem
} from '../shared/fonts.js';

const CustomFontRecordSchema = z.object({
  id: z.string().min(1).max(120),
  name: z.string().min(1).max(80),
  filename: z.string().min(1).max(200),
  createdAt: z.string()
}).strict();

const CustomFontIndexSchema = z.object({
  version: z.literal(1),
  items: z.array(CustomFontRecordSchema).max(60)
}).strict();

type CustomFontRecord = z.infer<typeof CustomFontRecordSchema>;

const ALLOWED_FONT_EXTENSIONS = new Set(['.ttf', '.otf', '.woff2']);
const MAX_FONT_BYTES = 60 * 1024 * 1024;

export function isValidFontBuffer(buffer: Buffer): boolean {
  if (buffer.length < 16) return false;
  const sig = buffer.subarray(0, 4);
  // TrueType (00 01 00 00 or 'true'), OpenType ('OTTO'), TrueType collection ('ttcf'), WOFF2 ('wOF2')
  if (sig[0] === 0x00 && sig[1] === 0x01 && sig[2] === 0x00 && sig[3] === 0x00) return true;
  const ascii = sig.toString('ascii');
  return ascii === 'OTTO' || ascii === 'true' || ascii === 'wOF2' || ascii === 'ttcf';
}

/** Minimal zero-dependency single-entry ZIP extractor for official OFL release archives. */
export function extractFileFromZip(zip: Buffer, targetSuffix: string): Buffer | undefined {
  // Locate End of Central Directory (PK\x05\x06)
  const minOffset = Math.max(0, zip.length - 65557);
  let eocd = -1;
  for (let i = zip.length - 22; i >= minOffset; i--) {
    if (zip.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) return undefined;
  const cdOffset = zip.readUInt32LE(eocd + 16);
  const cdEntries = zip.readUInt16LE(eocd + 10);
  let cursor = cdOffset;
  const suffixLower = targetSuffix.toLowerCase();

  for (let n = 0; n < cdEntries && cursor + 46 <= zip.length; n++) {
    if (zip.readUInt32LE(cursor) !== 0x02014b50) break;
    const method = zip.readUInt16LE(cursor + 10);
    const compressedSize = zip.readUInt32LE(cursor + 20);
    const nameLen = zip.readUInt16LE(cursor + 28);
    const extraLen = zip.readUInt16LE(cursor + 30);
    const commentLen = zip.readUInt16LE(cursor + 32);
    const localHeaderOffset = zip.readUInt32LE(cursor + 42);
    const entryName = zip.subarray(cursor + 46, cursor + 46 + nameLen).toString('utf8');
    cursor += 46 + nameLen + extraLen + commentLen;

    if (!entryName.toLowerCase().endsWith(suffixLower)) continue;
    if (localHeaderOffset + 30 > zip.length || zip.readUInt32LE(localHeaderOffset) !== 0x04034b50) continue;
    const localNameLen = zip.readUInt16LE(localHeaderOffset + 26);
    const localExtraLen = zip.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    const slice = zip.subarray(dataStart, dataStart + compressedSize);
    if (method === 0) return Buffer.from(slice);
    if (method === 8) return inflateRawSync(slice);
  }
  return undefined;
}

export class VideoFontStore {
  private customCache: CustomFontRecord[] = [];
  private loaded = false;

  constructor(private readonly rootDir: string) {}

  private indexPath(): string {
    return path.join(this.rootDir, 'custom-fonts.json');
  }

  private oflPath(filename: string): string {
    return path.join(this.rootDir, 'ofl', filename);
  }

  private customPath(filename: string): string {
    return path.join(this.rootDir, 'custom', filename);
  }

  async ensureLoaded(): Promise<void> {
    if (this.loaded) return;
    this.loaded = true;
    try {
      const raw = JSON.parse(await readFile(this.indexPath(), 'utf8'));
      const parsed = CustomFontIndexSchema.safeParse(raw);
      if (parsed.success) {
        this.customCache = parsed.data.items.filter(item => existsSync(this.customPath(item.filename)));
      }
    } catch {
      this.customCache = [];
    }
  }

  private async saveCustomIndex(): Promise<void> {
    await mkdir(this.rootDir, { recursive: true });
    const tmp = `${this.indexPath()}.tmp`;
    await writeFile(tmp, JSON.stringify({ version: 1, items: this.customCache }, null, 2));
    await rename(tmp, this.indexPath());
  }

  async list(): Promise<VideoFontItem[]> {
    await this.ensureLoaded();
    const presets: VideoFontItem[] = BUILTIN_FONT_PRESETS.map(item => ({
      id: item.id,
      name: item.name,
      category: 'preset',
      description: item.description,
      license: '系统字族预设',
      installed: true
    }));
    const ofls: VideoFontItem[] = DOWNLOADABLE_OFL_FONTS.map(item => ({
      id: item.id,
      name: item.name,
      category: 'ofl',
      description: item.description,
      license: item.license,
      sizeHint: item.sizeHint,
      installed: existsSync(this.oflPath(item.filename))
    }));
    const customs: VideoFontItem[] = this.customCache
      .filter(item => existsSync(this.customPath(item.filename)))
      .map(item => ({
        id: item.id,
        name: item.name,
        category: 'custom',
        description: `本地自定义字体（${path.extname(item.filename).slice(1).toUpperCase()}）`,
        license: '用户本地字体',
        installed: true
      }));
    return [...presets, ...ofls, ...customs];
  }

  resolveSync(fontId?: string): ResolvedVideoFont {
    const id = fontId?.trim() || 'default';

    // 1. Custom imported font
    const custom = this.customCache.find(item => item.id === id);
    if (custom) {
      const filePath = this.customPath(custom.filename);
      if (existsSync(filePath)) {
        return {
          id: custom.id,
          cssFontFamily: `"VoxVideoFont","HarmonyOS Sans SC","Microsoft YaHei UI",sans-serif`,
          assFontName: custom.name,
          fontFilePath: filePath,
          fontFormat: fontFormatFromPath(filePath)
        };
      }
    }

    // 2. Directly selected downloadable OFL font
    const ofl = DOWNLOADABLE_OFL_FONTS.find(item => item.id === id);
    if (ofl) {
      const filePath = this.oflPath(ofl.filename);
      if (existsSync(filePath)) {
        return {
          id: ofl.id,
          cssFontFamily: `"VoxVideoFont","${ofl.assFontName}","Microsoft YaHei UI",sans-serif`,
          assFontName: ofl.assFontName,
          fontFilePath: filePath,
          fontFormat: fontFormatFromPath(filePath)
        };
      }
      return defaultResolvedVideoFont('default');
    }

    // 3. Built-in preset (auto-upgrades to installed companion OFL font if present)
    const preset = BUILTIN_FONT_PRESETS.find(item => item.id === id) ?? BUILTIN_FONT_PRESETS[0];
    if (preset.companionOflId) {
      const companion = DOWNLOADABLE_OFL_FONTS.find(item => item.id === preset.companionOflId);
      if (companion) {
        const companionPath = this.oflPath(companion.filename);
        if (existsSync(companionPath)) {
          return {
            id: preset.id,
            cssFontFamily: `"VoxVideoFont",${preset.cssFallback}`,
            assFontName: companion.assFontName,
            fontFilePath: companionPath,
            fontFormat: fontFormatFromPath(companionPath),
            weight: preset.weight
          };
        }
      }
    }
    return defaultResolvedVideoFont(preset.id);
  }

  async downloadOfl(fontId: string, fetcher: typeof fetch = fetch): Promise<VideoFontItem[]> {
    await this.ensureLoaded();
    const spec = DOWNLOADABLE_OFL_FONTS.find(item => item.id === fontId);
    if (!spec) throw new Error('未找到指定的开源字体');
    const target = this.oflPath(spec.filename);
    await mkdir(path.dirname(target), { recursive: true });

    let lastError: unknown;
    for (const url of spec.urls) {
      try {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 90_000);
        try {
          const response = await fetcher(url, {
            signal: controller.signal,
            headers: { 'User-Agent': 'FrameSkiff/0.4' }
          });
          if (!response.ok) throw new Error(`HTTP ${response.status}`);
          const raw = Buffer.from(await response.arrayBuffer());
          if (raw.length > MAX_FONT_BYTES) throw new Error('字体文件体积超出限制');
          const fontBytes = spec.zipEntryPattern ? extractFileFromZip(raw, spec.zipEntryPattern) : raw;
          if (!fontBytes || !isValidFontBuffer(fontBytes)) {
            throw new Error('下载结果不是有效的字体文件');
          }
          const tmp = `${target}.tmp`;
          await writeFile(tmp, fontBytes);
          await rename(tmp, target);
          return this.list();
        } finally {
          clearTimeout(timeout);
        }
      } catch (error) {
        lastError = error;
      }
    }
    throw new Error(`字体下载失败（可改用“导入本地字体”）：${lastError instanceof Error ? lastError.message : String(lastError)}`);
  }

  async importLocal(sourcePath: string): Promise<{ font: VideoFontItem; list: VideoFontItem[] }> {
    await this.ensureLoaded();
    const ext = path.extname(sourcePath).toLowerCase();
    if (!ALLOWED_FONT_EXTENSIONS.has(ext)) {
      throw new Error('仅支持导入 .ttf、.otf 或 .woff2 格式字体');
    }
    const info = await stat(sourcePath);
    if (!info.isFile() || info.size === 0 || info.size > MAX_FONT_BYTES) {
      throw new Error('字体文件为空或超过 60 MB 限制');
    }
    const bytes = await readFile(sourcePath);
    if (!isValidFontBuffer(bytes)) {
      throw new Error('文件不是有效的 TTF / OTF / WOFF2 字体');
    }
    const hash = createHash('sha256').update(bytes).digest('hex').slice(0, 12);
    const id = `custom-${hash}`;
    const filename = `${id}${ext}`;
    const target = this.customPath(filename);
    await mkdir(path.dirname(target), { recursive: true });
    await copyFile(sourcePath, target);

    const cleanName = path.basename(sourcePath, ext).replace(/[_-]+/gu, ' ').trim().slice(0, 60) || '自定义字体';
    const existing = this.customCache.find(item => item.id === id);
    if (!existing) {
      this.customCache.push({ id, name: cleanName, filename, createdAt: new Date().toISOString() });
      await this.saveCustomIndex();
    }
    const list = await this.list();
    const font = list.find(item => item.id === id)!;
    return { font, list };
  }

  async remove(fontId: string): Promise<VideoFontItem[]> {
    await this.ensureLoaded();
    const ofl = DOWNLOADABLE_OFL_FONTS.find(item => item.id === fontId);
    if (ofl) {
      await rm(this.oflPath(ofl.filename), { force: true });
      return this.list();
    }
    const index = this.customCache.findIndex(item => item.id === fontId);
    if (index >= 0) {
      const [removed] = this.customCache.splice(index, 1);
      await rm(this.customPath(removed.filename), { force: true });
      await this.saveCustomIndex();
    }
    return this.list();
  }
}
