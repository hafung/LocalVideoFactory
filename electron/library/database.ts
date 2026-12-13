import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { AssetGroupSchema, MediaAssetSchema, type AssetGroup, type MediaAsset } from '../../shared/library.js';
import { indexSearchText } from '../composition/segmenter.js';

interface AssetRow {
  id: string; file_path: string; fingerprint: string; type: string; name: string;
  duration_ms: number | null; width: number | null; height: number | null; fps: number | null;
  has_audio: number; thumbnail_path: string | null; tags_json: string; transcript: string;
  license_json: string; created_at: string; metadata_json: string;
}

interface AssetGroupRow {
  id: string; name: string; source_dir: string | null;
  asset_count: number; visual_count: number | null;
  created_at: string; updated_at: string;
}

export interface CachedVisionRecord {
  fingerprint: string;
  description: string;
  tags: string[];
  modelId: string;
  analyzedAt: string;
}

function fromRow(row: AssetRow, groupIds?: string[]): MediaAsset {
  const parsedTags = JSON.parse(row.tags_json) as string[];
  return MediaAssetSchema.parse({
    id: row.id, filePath: row.file_path, fingerprint: row.fingerprint, type: row.type, name: row.name,
    durationMs: row.duration_ms ?? undefined, width: row.width ?? undefined, height: row.height ?? undefined,
    fps: row.fps ?? undefined, hasAudio: Boolean(row.has_audio), thumbnailPath: row.thumbnail_path ?? undefined,
    tags: parsedTags, transcript: row.transcript, license: JSON.parse(row.license_json), createdAt: row.created_at,
    manualTags: parsedTags, ...JSON.parse(row.metadata_json || '{}'),
    ...(groupIds && groupIds.length ? { groupIds } : {})
  });
}

function fromGroupRow(row: AssetGroupRow): AssetGroup {
  return AssetGroupSchema.parse({
    id: row.id,
    name: row.name,
    sourceDir: row.source_dir ?? undefined,
    assetCount: Number(row.asset_count ?? 0),
    visualCount: Number(row.visual_count ?? 0),
    createdAt: row.created_at,
    updatedAt: row.updated_at
  });
}

function normalizeDir(dir: string): string {
  const resolved = path.resolve(dir);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

export class LibraryDatabase {
  readonly sqlite: DatabaseSync;
  private mutationVersion = 0;
  private taggedCache?: { version: number; assets: MediaAsset[] };

  constructor(file: string) {
    mkdirSync(path.dirname(file), { recursive: true });
    this.sqlite = new DatabaseSync(file);
    this.sqlite.exec('PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;');
    this.migrate();
  }

  private migrate(): void {
    this.sqlite.exec(`
      CREATE TABLE IF NOT EXISTS assets (
        id TEXT PRIMARY KEY, file_path TEXT NOT NULL UNIQUE, fingerprint TEXT NOT NULL UNIQUE,
        type TEXT NOT NULL, name TEXT NOT NULL, duration_ms INTEGER, width INTEGER, height INTEGER,
        fps REAL, has_audio INTEGER NOT NULL, thumbnail_path TEXT, tags_json TEXT NOT NULL,
        transcript TEXT NOT NULL DEFAULT '', license_json TEXT NOT NULL, created_at TEXT NOT NULL
      );
      CREATE VIRTUAL TABLE IF NOT EXISTS asset_fts USING fts5(asset_id UNINDEXED, name, tags, transcript, tokenize='unicode61');
      CREATE INDEX IF NOT EXISTS assets_type_idx ON assets(type);
    `);
    const columns = this.sqlite.prepare('PRAGMA table_info(assets)').all() as Array<{ name: string }>;
    if (!columns.some(column => column.name === 'metadata_json')) {
      this.sqlite.exec("ALTER TABLE assets ADD COLUMN metadata_json TEXT NOT NULL DEFAULT '{}'; PRAGMA user_version=2;");
    }
    const version = (this.sqlite.prepare('PRAGMA user_version').get() as { user_version: number } | undefined)?.user_version ?? 0;
    if (version < 3) {
      this.sqlite.exec('BEGIN IMMEDIATE');
      try {
        this.sqlite.exec('DELETE FROM asset_fts');
        const rows = this.sqlite.prepare('SELECT id, name, tags_json, transcript FROM assets').all() as Array<{
          id: string; name: string; tags_json: string; transcript: string;
        }>;
        const insert = this.sqlite.prepare('INSERT INTO asset_fts(asset_id,name,tags,transcript) VALUES(?,?,?,?)');
        for (const row of rows) {
          const tags = JSON.parse(row.tags_json) as string[];
          insert.run(row.id, indexSearchText(row.name), indexSearchText(tags.join(' ')), indexSearchText(row.transcript));
        }
        this.sqlite.exec('PRAGMA user_version=3; COMMIT;');
      } catch (error) {
        this.sqlite.exec('ROLLBACK');
        throw error;
      }
    }
    const postV3 = (this.sqlite.prepare('PRAGMA user_version').get() as { user_version: number } | undefined)?.user_version ?? 0;
    if (postV3 < 4) {
      this.sqlite.exec(`
        CREATE TABLE IF NOT EXISTS asset_groups (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          source_dir TEXT UNIQUE,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS asset_group_members (
          group_id TEXT NOT NULL REFERENCES asset_groups(id) ON DELETE CASCADE,
          asset_id TEXT NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
          added_at TEXT NOT NULL,
          PRIMARY KEY (group_id, asset_id)
        );
        CREATE INDEX IF NOT EXISTS asset_group_members_asset_idx ON asset_group_members(asset_id);
        PRAGMA user_version=4;
      `);
    }
    const postV4 = (this.sqlite.prepare('PRAGMA user_version').get() as { user_version: number } | undefined)?.user_version ?? 0;
    if (postV4 < 5) {
      this.sqlite.exec(`
        CREATE TABLE IF NOT EXISTS asset_vision_cache (
          fingerprint TEXT PRIMARY KEY,
          description TEXT NOT NULL,
          tags_json TEXT NOT NULL,
          model_id TEXT NOT NULL,
          analyzed_at TEXT NOT NULL
        );
        PRAGMA user_version=5;
      `);
    }
  }

  private groupMapFor(assetIds: string[]): Map<string, string[]> {
    const map = new Map<string, string[]>();
    if (!assetIds.length) return map;
    const unique = [...new Set(assetIds)];
    for (let offset = 0; offset < unique.length; offset += 500) {
      const batch = unique.slice(offset, offset + 500);
      const placeholders = batch.map(() => '?').join(',');
      const rows = this.sqlite.prepare(
        `SELECT asset_id, group_id FROM asset_group_members WHERE asset_id IN (${placeholders}) ORDER BY added_at ASC`
      ).all(...batch) as Array<{ asset_id: string; group_id: string }>;
      for (const row of rows) {
        const list = map.get(row.asset_id);
        if (list) list.push(row.group_id);
        else map.set(row.asset_id, [row.group_id]);
      }
    }
    return map;
  }

  private hydrateRows(rows: AssetRow[]): MediaAsset[] {
    if (!rows.length) return [];
    const groups = this.groupMapFor(rows.map(row => row.id));
    return rows.map(row => fromRow(row, groups.get(row.id)));
  }

  private uniqueGroupName(base: string, excludeId?: string): string {
    const trimmed = base.trim().slice(0, 80) || '未命名素材组';
    const existing = new Set(
      (this.sqlite.prepare('SELECT id, name FROM asset_groups').all() as Array<{ id: string; name: string }>)
        .filter(row => row.id !== excludeId)
        .map(row => row.name.toLowerCase())
    );
    if (!existing.has(trimmed.toLowerCase())) return trimmed;
    for (let index = 2; index < 1000; index++) {
      const suffix = ` (${index})`;
      const candidate = `${trimmed.slice(0, Math.max(1, 80 - suffix.length))}${suffix}`;
      if (!existing.has(candidate.toLowerCase())) return candidate;
    }
    return `${trimmed.slice(0, 72)}-${randomUUID().slice(0, 7)}`;
  }

  createOrGetGroup(input: { name: string; sourceDir?: string; now?: Date }): AssetGroup {
    const timestamp = (input.now ?? new Date()).toISOString();
    if (input.sourceDir) {
      const resolved = path.resolve(input.sourceDir);
      const normalized = normalizeDir(resolved);
      const rows = this.sqlite.prepare('SELECT id, source_dir FROM asset_groups WHERE source_dir IS NOT NULL')
        .all() as Array<{ id: string; source_dir: string }>;
      const match = rows.find(row => normalizeDir(row.source_dir) === normalized);
      if (match) {
        this.sqlite.prepare('UPDATE asset_groups SET updated_at=? WHERE id=?').run(timestamp, match.id);
        return this.groupById(match.id)!;
      }
      const id = randomUUID();
      const name = this.uniqueGroupName(input.name);
      this.sqlite.prepare('INSERT INTO asset_groups (id, name, source_dir, created_at, updated_at) VALUES (?,?,?,?,?)')
        .run(id, name, resolved, timestamp, timestamp);
      return this.groupById(id)!;
    }
    const id = randomUUID();
    const name = this.uniqueGroupName(input.name);
    this.sqlite.prepare('INSERT INTO asset_groups (id, name, source_dir, created_at, updated_at) VALUES (?,?,?,?,?)')
      .run(id, name, null, timestamp, timestamp);
    return this.groupById(id)!;
  }

  listGroups(): AssetGroup[] {
    const rows = this.sqlite.prepare(`
      SELECT
        g.id, g.name, g.source_dir, g.created_at, g.updated_at,
        COUNT(m.asset_id) AS asset_count,
        COALESCE(SUM(CASE WHEN a.type IN ('video', 'image') THEN 1 ELSE 0 END), 0) AS visual_count
      FROM asset_groups g
      LEFT JOIN asset_group_members m ON m.group_id = g.id
      LEFT JOIN assets a ON a.id = m.asset_id
      GROUP BY g.id
      ORDER BY g.updated_at DESC, g.name ASC
    `).all() as unknown as AssetGroupRow[];
    return rows.map(fromGroupRow);
  }

  groupById(id: string): AssetGroup | undefined {
    const row = this.sqlite.prepare(`
      SELECT
        g.id, g.name, g.source_dir, g.created_at, g.updated_at,
        COUNT(m.asset_id) AS asset_count,
        COALESCE(SUM(CASE WHEN a.type IN ('video', 'image') THEN 1 ELSE 0 END), 0) AS visual_count
      FROM asset_groups g
      LEFT JOIN asset_group_members m ON m.group_id = g.id
      LEFT JOIN assets a ON a.id = m.asset_id
      WHERE g.id = ?
      GROUP BY g.id
    `).get(id) as AssetGroupRow | undefined;
    return row ? fromGroupRow(row) : undefined;
  }

  renameGroup(id: string, name: string, now = new Date()): AssetGroup {
    if (!this.groupById(id)) throw new Error('素材组不存在');
    const trimmed = name.trim();
    if (!trimmed) throw new Error('素材组名称不能为空');
    const finalName = trimmed.slice(0, 80);
    this.sqlite.prepare('UPDATE asset_groups SET name=?, updated_at=? WHERE id=?')
      .run(finalName, now.toISOString(), id);
    return this.groupById(id)!;
  }

  deleteGroup(id: string): void {
    this.sqlite.prepare('DELETE FROM asset_groups WHERE id=?').run(id);
    this.mutationVersion++;
  }

  addAssetsToGroup(groupId: string, assetIds: string[], now = new Date()): AssetGroup {
    if (!this.groupById(groupId)) throw new Error('素材组不存在');
    if (!assetIds.length) return this.groupById(groupId)!;
    const timestamp = now.toISOString();
    this.sqlite.exec('BEGIN IMMEDIATE');
    try {
      const exists = this.sqlite.prepare('SELECT 1 FROM assets WHERE id=?');
      const insert = this.sqlite.prepare('INSERT OR IGNORE INTO asset_group_members (group_id, asset_id, added_at) VALUES (?,?,?)');
      for (const assetId of assetIds) {
        if (exists.get(assetId)) insert.run(groupId, assetId, timestamp);
      }
      this.sqlite.prepare('UPDATE asset_groups SET updated_at=? WHERE id=?').run(timestamp, groupId);
      this.sqlite.exec('COMMIT');
      this.mutationVersion++;
    } catch (error) {
      this.sqlite.exec('ROLLBACK');
      throw error;
    }
    return this.groupById(groupId)!;
  }

  removeAssetsFromGroup(groupId: string, assetIds: string[], now = new Date()): AssetGroup {
    if (!this.groupById(groupId)) throw new Error('素材组不存在');
    if (!assetIds.length) return this.groupById(groupId)!;
    const timestamp = now.toISOString();
    this.sqlite.exec('BEGIN IMMEDIATE');
    try {
      const remove = this.sqlite.prepare('DELETE FROM asset_group_members WHERE group_id=? AND asset_id=?');
      for (const assetId of assetIds) remove.run(groupId, assetId);
      this.sqlite.prepare('UPDATE asset_groups SET updated_at=? WHERE id=?').run(timestamp, groupId);
      this.sqlite.exec('COMMIT');
      this.mutationVersion++;
    } catch (error) {
      this.sqlite.exec('ROLLBACK');
      throw error;
    }
    return this.groupById(groupId)!;
  }

  groupAssetIds(groupId: string): Set<string> {
    const rows = this.sqlite.prepare('SELECT asset_id FROM asset_group_members WHERE group_id=?')
      .all(groupId) as Array<{ asset_id: string }>;
    return new Set(rows.map(row => row.asset_id));
  }

  listByGroup(groupId: string, limit = 10000): MediaAsset[] {
    const rows = this.sqlite.prepare(`
      SELECT assets.* FROM assets
      JOIN asset_group_members ON asset_group_members.asset_id = assets.id
      WHERE asset_group_members.group_id = ?
      ORDER BY assets.created_at DESC LIMIT ?
    `).all(groupId, limit) as unknown as AssetRow[];
    return this.hydrateRows(rows);
  }

  listUngrouped(limit = 10000): MediaAsset[] {
    const rows = this.sqlite.prepare(`
      SELECT assets.* FROM assets
      WHERE NOT EXISTS (SELECT 1 FROM asset_group_members WHERE asset_group_members.asset_id = assets.id)
      ORDER BY assets.created_at DESC LIMIT ?
    `).all(limit) as unknown as AssetRow[];
    return this.hydrateRows(rows);
  }

  upsert(assetInput: MediaAsset): MediaAsset {
    const asset = MediaAssetSchema.parse(assetInput);
    this.sqlite.exec('BEGIN IMMEDIATE');
    try {
      this.sqlite.prepare(`INSERT INTO assets
        (id,file_path,fingerprint,type,name,duration_ms,width,height,fps,has_audio,thumbnail_path,tags_json,transcript,license_json,created_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT(id) DO UPDATE SET file_path=excluded.file_path,fingerprint=excluded.fingerprint,type=excluded.type,
        name=excluded.name,duration_ms=excluded.duration_ms,width=excluded.width,height=excluded.height,fps=excluded.fps,
        has_audio=excluded.has_audio,thumbnail_path=excluded.thumbnail_path,tags_json=excluded.tags_json,
        transcript=excluded.transcript,license_json=excluded.license_json`).run(
        asset.id, asset.filePath, asset.fingerprint, asset.type, asset.name, asset.durationMs ?? null,
        asset.width ?? null, asset.height ?? null, asset.fps ?? null, asset.hasAudio ? 1 : 0,
        asset.thumbnailPath ?? null, JSON.stringify(asset.tags), asset.transcript,
        JSON.stringify(asset.license), asset.createdAt
      );
      this.sqlite.prepare('UPDATE assets SET metadata_json=? WHERE id=?').run(
        JSON.stringify({
          autoTags: asset.autoTags,
          manualTags: asset.manualTags,
          additionalLicenses: asset.additionalLicenses,
          visualDescription: asset.visualDescription,
          visualTags: asset.visualTags,
          visionAnalyzedAt: asset.visionAnalyzedAt
        }), asset.id);
      this.sqlite.prepare('DELETE FROM asset_fts WHERE asset_id=?').run(asset.id);
      this.sqlite.prepare('INSERT INTO asset_fts(asset_id,name,tags,transcript) VALUES(?,?,?,?)')
        .run(
          asset.id,
          indexSearchText(asset.name),
          indexSearchText(asset.tags.join(' ')),
          indexSearchText([asset.transcript, asset.visualDescription].filter(Boolean).join(' '))
        );
      this.sqlite.exec('COMMIT');
      this.mutationVersion++;
      return asset;
    } catch (error) {
      this.sqlite.exec('ROLLBACK');
      throw error;
    }
  }

  byId(id: string): MediaAsset | undefined {
    const row = this.sqlite.prepare('SELECT * FROM assets WHERE id=?').get(id) as AssetRow | undefined;
    return row ? this.hydrateRows([row])[0] : undefined;
  }

  byIds(ids: string[]): Map<string, MediaAsset> {
    const result = new Map<string, MediaAsset>();
    if (!ids.length) return result;
    const unique = [...new Set(ids)];
    const rows: AssetRow[] = [];
    for (let offset = 0; offset < unique.length; offset += 500) {
      const batch = unique.slice(offset, offset + 500);
      const placeholders = batch.map(() => '?').join(',');
      rows.push(...(this.sqlite.prepare(`SELECT * FROM assets WHERE id IN (${placeholders})`).all(...batch) as unknown as AssetRow[]));
    }
    for (const asset of this.hydrateRows(rows)) result.set(asset.id, asset);
    return result;
  }

  byFingerprint(fingerprint: string): MediaAsset | undefined {
    const row = this.sqlite.prepare('SELECT * FROM assets WHERE fingerprint=?').get(fingerprint) as AssetRow | undefined;
    return row ? this.hydrateRows([row])[0] : undefined;
  }

  byFilePath(filePath: string): MediaAsset | undefined {
    const resolved = path.resolve(filePath);
    const exact = this.sqlite.prepare('SELECT * FROM assets WHERE file_path=?').get(resolved) as AssetRow | undefined;
    if (exact) return this.hydrateRows([exact])[0];
    if (process.platform === 'win32') {
      const nocase = this.sqlite.prepare('SELECT * FROM assets WHERE file_path=? COLLATE NOCASE').get(resolved) as AssetRow | undefined;
      if (nocase) return this.hydrateRows([nocase])[0];
    }
    return undefined;
  }

  hasFilePath(filePath: string): boolean {
    const resolved = path.resolve(filePath);
    if (this.sqlite.prepare('SELECT 1 FROM assets WHERE file_path=?').get(resolved)) return true;
    if (process.platform === 'win32') {
      return Boolean(this.sqlite.prepare('SELECT 1 FROM assets WHERE file_path=? COLLATE NOCASE').get(resolved));
    }
    return false;
  }

  listAllIds(): Set<string> {
    const rows = this.sqlite.prepare('SELECT id FROM assets').all() as Array<{ id: string }>;
    return new Set(rows.map(row => row.id));
  }

  /**
   * Cached view of assets having manualTags or visualTags for fast direct-tag matching across
   * repeated scene searches without re-hydrating the full library on every query.
   */
  listTaggedAssets(): MediaAsset[] {
    if (this.taggedCache && this.taggedCache.version === this.mutationVersion) {
      return this.taggedCache.assets;
    }
    const assets = this.list(10000).filter(asset => asset.manualTags.length > 0 || (asset.visualTags?.length ?? 0) > 0);
    this.taggedCache = { version: this.mutationVersion, assets };
    return assets;
  }

  list(limit = 100): MediaAsset[] {
    return this.hydrateRows(this.sqlite.prepare('SELECT * FROM assets ORDER BY created_at DESC LIMIT ?').all(limit) as unknown as AssetRow[]);
  }

  remove(id: string): void {
    this.sqlite.exec('BEGIN IMMEDIATE');
    try {
      this.sqlite.prepare('DELETE FROM asset_fts WHERE asset_id=?').run(id);
      this.sqlite.prepare('DELETE FROM assets WHERE id=?').run(id);
      this.sqlite.exec('COMMIT');
      this.mutationVersion++;
    } catch (error) { this.sqlite.exec('ROLLBACK'); throw error; }
  }

  fullText(query: string, limit = 100): Array<{ asset: MediaAsset; bm25: number }> {
    const rows = this.sqlite.prepare(`SELECT assets.*, bm25(asset_fts) AS rank FROM asset_fts
      JOIN assets ON assets.id=asset_fts.asset_id WHERE asset_fts MATCH ? ORDER BY rank LIMIT ?`)
      .all(query, limit) as unknown as Array<AssetRow & { rank: number }>;
    const hydrated = this.hydrateRows(rows);
    return rows.map((row, index) => ({ asset: hydrated[index], bm25: row.rank }));
  }

  visionByFingerprint(fingerprint: string): CachedVisionRecord | undefined {
    const row = this.sqlite.prepare(
      'SELECT fingerprint, description, tags_json, model_id, analyzed_at FROM asset_vision_cache WHERE fingerprint=?'
    ).get(fingerprint) as {
      fingerprint: string; description: string; tags_json: string; model_id: string; analyzed_at: string;
    } | undefined;
    if (!row) return undefined;
    return {
      fingerprint: row.fingerprint,
      description: row.description,
      tags: JSON.parse(row.tags_json) as string[],
      modelId: row.model_id,
      analyzedAt: row.analyzed_at
    };
  }

  saveVisionCache(input: {
    fingerprint: string; description: string; tags: string[]; modelId: string; analyzedAt?: string;
  }): CachedVisionRecord {
    const analyzedAt = input.analyzedAt ?? new Date().toISOString();
    const tags = [...new Set(input.tags.map(tag => tag.trim()).filter(Boolean))].slice(0, 20);
    const description = input.description.trim().slice(0, 600);
    this.sqlite.prepare(`
      INSERT INTO asset_vision_cache (fingerprint, description, tags_json, model_id, analyzed_at)
      VALUES (?,?,?,?,?)
      ON CONFLICT(fingerprint) DO UPDATE SET
        description=excluded.description,
        tags_json=excluded.tags_json,
        model_id=excluded.model_id,
        analyzed_at=excluded.analyzed_at
    `).run(input.fingerprint, description, JSON.stringify(tags), input.modelId, analyzedAt);
    return { fingerprint: input.fingerprint, description, tags, modelId: input.modelId, analyzedAt };
  }

  applyVisionToAsset(assetId: string, analysis: {
    description: string; tags: string[]; modelId: string; analyzedAt?: string;
  }): MediaAsset | undefined {
    const existing = this.byId(assetId);
    if (!existing) return undefined;
    const saved = this.saveVisionCache({ fingerprint: existing.fingerprint, ...analysis });
    const previousVisual = new Set(existing.visualTags ?? []);
    const baseAuto = existing.autoTags.filter(tag => !previousVisual.has(tag));
    const autoTags = [...new Set([...baseAuto, ...saved.tags])].slice(0, 100);
    const tags = [...new Set([...autoTags, ...existing.manualTags])];
    return this.upsert({
      ...existing,
      autoTags,
      tags,
      visualDescription: saved.description,
      visualTags: saved.tags,
      visionAnalyzedAt: saved.analyzedAt
    });
  }

  close(): void { this.sqlite.close(); }
}
