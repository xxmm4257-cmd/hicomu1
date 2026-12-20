import { mkdirSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { dataDir } from './paths'

/**
 * Zero-dependency SQLite catalog powered by Node's built-in `node:sqlite`.
 *
 * Uses the same relational schema concepts as PostgreSQL (primary keys, foreign keys,
 * `ON DELETE CASCADE`, indexes, and media reference tracking) inside a single local file
 * (`data/hicomu.db`) with zero extra memory daemon or cloud cost.
 */

export const SQLITE_SCHEMA_SQL = `
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS users (
  username TEXT PRIMARY KEY,
  display_name TEXT NOT NULL,
  site_role TEXT NOT NULL DEFAULT 'user',
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS spaces (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('community', 'home', 'explore')),
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  owner_username TEXT,
  visibility TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  hidden_at INTEGER,
  FOREIGN KEY (owner_username) REFERENCES users(username) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS plugins (
  id TEXT PRIMARY KEY,
  origin_space_id TEXT,
  author_username TEXT,
  name TEXT NOT NULL,
  publish_tier TEXT NOT NULL DEFAULT 'site',
  latest_approved_version TEXT,
  delisted_at INTEGER,
  created_at INTEGER NOT NULL,
  FOREIGN KEY (origin_space_id) REFERENCES spaces(id) ON DELETE SET NULL,
  FOREIGN KEY (author_username) REFERENCES users(username) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS plugin_versions (
  plugin_id TEXT NOT NULL,
  version TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'approved', 'rejected')),
  site_approved INTEGER NOT NULL DEFAULT 1,
  submitted_at INTEGER NOT NULL,
  reviewed_at INTEGER,
  PRIMARY KEY (plugin_id, version),
  FOREIGN KEY (plugin_id) REFERENCES plugins(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS space_plugin_installs (
  space_id TEXT NOT NULL,
  plugin_id TEXT NOT NULL,
  installed_version TEXT NOT NULL,
  auto_update INTEGER NOT NULL DEFAULT 0,
  enabled INTEGER NOT NULL DEFAULT 1,
  mounted_surfaces TEXT NOT NULL DEFAULT '[]',
  PRIMARY KEY (space_id, plugin_id),
  FOREIGN KEY (space_id) REFERENCES spaces(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS personal_plugin_mounts (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL,
  surface TEXT NOT NULL CHECK (surface IN ('tab', 'dock', 'backdrop', 'skin')),
  plugin_id TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  FOREIGN KEY (username) REFERENCES users(username) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS media_assets (
  id TEXT PRIMARY KEY,
  space_id TEXT,
  filename TEXT NOT NULL,
  rel_path TEXT NOT NULL UNIQUE,
  size_bytes INTEGER NOT NULL,
  mtime_ms INTEGER NOT NULL,
  FOREIGN KEY (space_id) REFERENCES spaces(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS media_refs (
  media_id TEXT NOT NULL,
  ref_type TEXT NOT NULL,
  ref_id TEXT NOT NULL,
  PRIMARY KEY (media_id, ref_type, ref_id),
  FOREIGN KEY (media_id) REFERENCES media_assets(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_spaces_kind ON spaces(kind);
CREATE INDEX IF NOT EXISTS idx_installs_enabled ON space_plugin_installs(space_id, enabled);
CREATE INDEX IF NOT EXISTS idx_media_space ON media_assets(space_id);
CREATE INDEX IF NOT EXISTS idx_media_refs_media ON media_refs(media_id);
`

export function sqliteDbPath(): string {
  return path.join(dataDir(), 'hicomu.db')
}

export function openSqliteDb(filePath = sqliteDbPath()): DatabaseSync {
  mkdirSync(path.dirname(filePath), { recursive: true })
  const db = new DatabaseSync(filePath)
  db.exec('PRAGMA journal_mode = WAL;')
  db.exec('PRAGMA foreign_keys = ON;')
  db.exec(SQLITE_SCHEMA_SQL)
  return db
}

let cachedPath = ''
let cachedDb: DatabaseSync | null = null

/** Process-local SQLite handle keyed by current `HICOMU_DATA_DIR`. */
export function getSqliteDb(): DatabaseSync {
  const target = sqliteDbPath()
  if (cachedDb && cachedPath === target) return cachedDb
  if (cachedDb) {
    try {
      cachedDb.close()
    } catch {
      // ignore close error on dir switch
    }
  }
  cachedDb = openSqliteDb(target)
  cachedPath = target
  return cachedDb
}

/** Upsert a live media upload record into SQLite `media_assets`. */
export function recordMediaAsset(input: {
  spaceId: string
  filename: string
  sizeBytes: number
  mtimeMs?: number
  spaceMeta?: { kind: 'community' | 'home' | 'explore'; slug: string; name: string; visibility: string; createdAt: number }
}): void {
  const db = getSqliteDb()
  if (input.spaceMeta) {
    db.prepare(
      `INSERT OR IGNORE INTO spaces (id, kind, slug, name, visibility, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    ).run(
      input.spaceId,
      input.spaceMeta.kind,
      input.spaceMeta.slug,
      input.spaceMeta.name,
      input.spaceMeta.visibility,
      input.spaceMeta.createdAt,
    )
  }
  const mediaId = `${input.spaceId}:${input.filename}`
  const relPath = path.join('spaces', input.spaceId, 'media', input.filename)
  db.prepare(
    `INSERT OR REPLACE INTO media_assets (id, space_id, filename, rel_path, size_bytes, mtime_ms)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(mediaId, input.spaceId, input.filename, relPath, input.sizeBytes, Math.round(input.mtimeMs ?? Date.now()))
}
