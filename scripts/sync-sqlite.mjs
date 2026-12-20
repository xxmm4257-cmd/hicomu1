#!/usr/bin/env node
/**
 * Sync existing JSON/JSONL + media metadata into a local SQLite index (`data/hicomu.db`).
 *
 * Uses Node.js built-in `node:sqlite` (zero external dependencies).
 * Strictly read-only with respect to your existing JSON and media files; only writes `hicomu.db`.
 *
 * Usage:
 *   node scripts/sync-sqlite.mjs
 *   HICOMU_DATA_DIR=/root/hicomu/data node scripts/sync-sqlite.mjs
 */

import { promises as fs } from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'

const DATA_DIR = process.env.HICOMU_DATA_DIR
  ? path.resolve(process.env.HICOMU_DATA_DIR)
  : path.resolve(process.cwd(), 'data')
const DB_PATH = path.join(DATA_DIR, 'hicomu.db')
const CUSTOM_PLUGIN_RE = /^cp-[a-f0-9]{12}$/

const SCHEMA_SQL = `
PRAGMA foreign_keys = ON;
PRAGMA journal_mode = WAL;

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

async function readJson(file, fallback) {
  try {
    return JSON.parse(await fs.readFile(file, 'utf8'))
  } catch (err) {
    if (err && err.code === 'ENOENT') return fallback
    throw err
  }
}

async function listDir(dir) {
  try {
    return await fs.readdir(dir, { withFileTypes: true })
  } catch (err) {
    if (err && err.code === 'ENOENT') return []
    throw err
  }
}

function fmtBytes(bytes) {
  if (!bytes) return '0 B'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

function latestApprovedVersion(record) {
  const versions = Array.isArray(record?.versions) ? record.versions : []
  let best = null
  for (const v of versions) {
    if (v?.status !== 'approved') continue
    const at = v.reviewedAt ?? v.submittedAt ?? 0
    const bestAt = best ? (best.reviewedAt ?? best.submittedAt ?? 0) : -1
    if (!best || at >= bestAt) best = v
  }
  return best?.version ?? null
}

async function collectSpaceTextSources(spaceDir, space) {
  const sources = [['space_index', space.id, JSON.stringify(space)]]
  for (const name of ['manifest.json', 'chat.jsonl', 'programs.json', 'program-data.json', 'program-shared.json']) {
    try {
      const text = await fs.readFile(path.join(spaceDir, name), 'utf8')
      sources.push([name.replace(/\..+$/, ''), space.id, text])
    } catch {
      // optional
    }
  }
  for (const sub of ['content', 'plugin-data']) {
    const subDir = path.join(spaceDir, sub)
    for (const entry of await listDir(subDir)) {
      if (!entry.isFile()) continue
      try {
        const text = await fs.readFile(path.join(subDir, entry.name), 'utf8')
        sources.push([sub, entry.name, text])
      } catch {
        // ignore
      }
    }
  }
  return sources
}

async function main() {
  await fs.mkdir(DATA_DIR, { recursive: true })
  const db = new DatabaseSync(DB_PATH)
  db.exec(SCHEMA_SQL)

  const usersRaw = await readJson(path.join(DATA_DIR, 'users.json'), { users: [] })
  const users = Array.isArray(usersRaw) ? usersRaw : Array.isArray(usersRaw?.users) ? usersRaw.users : []
  const userSet = new Set(users.map((u) => u.username))

  const spacesRaw = await readJson(path.join(DATA_DIR, 'spaces.json'), { spaces: [] })
  const spaces = Array.isArray(spacesRaw) ? spacesRaw : Array.isArray(spacesRaw?.spaces) ? spacesRaw.spaces : []
  const spaceSet = new Set(spaces.map((s) => s.id))

  const registryRaw = await readJson(path.join(DATA_DIR, 'plugins', 'registry.json'), { plugins: {} })
  const pluginEntries = Object.values(registryRaw?.plugins ?? {})

  // Full refresh inside a single transaction (atomically safe & fast).
  db.exec('BEGIN IMMEDIATE;')
  try {
    db.exec(`
      DELETE FROM media_refs;
      DELETE FROM media_assets;
      DELETE FROM personal_plugin_mounts;
      DELETE FROM space_plugin_installs;
      DELETE FROM plugin_versions;
      DELETE FROM plugins;
      DELETE FROM spaces;
      DELETE FROM users;
    `)

    const insUser = db.prepare(
      'INSERT INTO users (username, display_name, site_role, created_at) VALUES (?, ?, ?, ?)',
    )
    for (const u of users) {
      insUser.run(u.username, u.displayName ?? u.username, u.siteRole ?? 'user', u.createdAt ?? 0)
    }

    const insSpace = db.prepare(
      'INSERT INTO spaces (id, kind, slug, name, owner_username, visibility, created_at, hidden_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    )
    for (const s of spaces) {
      const owner = s.ownerUsername && userSet.has(s.ownerUsername) ? s.ownerUsername : null
      insSpace.run(s.id, s.kind, s.slug, s.name, owner, s.visibility, s.createdAt ?? 0, s.hiddenAt ?? null)
    }

    const insPlugin = db.prepare(
      'INSERT INTO plugins (id, origin_space_id, author_username, name, publish_tier, latest_approved_version, delisted_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    )
    const insVersion = db.prepare(
      'INSERT INTO plugin_versions (plugin_id, version, status, site_approved, submitted_at, reviewed_at) VALUES (?, ?, ?, ?, ?, ?)',
    )
    for (const rec of pluginEntries) {
      const origin = rec.originSpaceId && spaceSet.has(rec.originSpaceId) ? rec.originSpaceId : null
      const author = rec.authorUsername && userSet.has(rec.authorUsername) ? rec.authorUsername : null
      insPlugin.run(
        rec.id,
        origin,
        author,
        rec.manifest?.name ?? rec.id,
        rec.publishTier ?? 'site',
        latestApprovedVersion(rec),
        rec.delistedAt ?? null,
        rec.createdAt ?? 0,
      )
      for (const v of Array.isArray(rec.versions) ? rec.versions : []) {
        insVersion.run(
          rec.id,
          v.version,
          v.status,
          v.siteApproved === false ? 0 : 1,
          v.submittedAt ?? 0,
          v.reviewedAt ?? null,
        )
      }
    }

    const insInstall = db.prepare(
      'INSERT OR REPLACE INTO space_plugin_installs (space_id, plugin_id, installed_version, auto_update, enabled, mounted_surfaces) VALUES (?, ?, ?, ?, ?, ?)',
    )
    const insMedia = db.prepare(
      'INSERT INTO media_assets (id, space_id, filename, rel_path, size_bytes, mtime_ms) VALUES (?, ?, ?, ?, ?, ?)',
    )
    const insRef = db.prepare(
      'INSERT OR IGNORE INTO media_refs (media_id, ref_type, ref_id) VALUES (?, ?, ?)',
    )

    for (const s of spaces) {
      const spaceDir = path.join(DATA_DIR, 'spaces', s.id)
      const manifest = await readJson(path.join(spaceDir, 'manifest.json'), { plugins: [] })
      const portal = manifest?.portal
      for (const inst of Array.isArray(manifest?.plugins) ? manifest.plugins : []) {
        if (!inst?.id) continue
        const surfaces = []
        if (portal?.modules?.some((m) => m.pluginId === inst.id)) surfaces.push('module')
        if (portal?.backdrop?.pluginId === inst.id && portal.backdrop.enabled) surfaces.push('backdrop')
        if (portal?.overlays?.some((o) => o.pluginId === inst.id && o.enabled)) surfaces.push('overlay')
        if (portal?.skin?.pluginId === inst.id) surfaces.push('skin')
        insInstall.run(
          s.id,
          inst.id,
          inst.version ?? '0.0.0',
          inst.autoUpdate === true ? 1 : 0,
          inst.enabled ? 1 : 0,
          JSON.stringify(surfaces),
        )
      }

      // Index space media + references
      const mediaDir = path.join(spaceDir, 'media')
      const mediaFiles = (await listDir(mediaDir)).filter((e) => e.isFile())
      if (mediaFiles.length > 0) {
        const sources = await collectSpaceTextSources(spaceDir, s)
        for (const entry of mediaFiles) {
          const full = path.join(mediaDir, entry.name)
          const st = await fs.stat(full)
          const relPath = path.join('spaces', s.id, 'media', entry.name)
          const mediaId = `${s.id}:${entry.name}`
          insMedia.run(mediaId, s.id, entry.name, relPath, st.size, Math.round(st.mtimeMs))
          for (const [refType, refId, text] of sources) {
            if (text.includes(entry.name)) {
              insRef.run(mediaId, refType, refId)
            }
          }
        }
      }
    }

    const insPersonalMount = db.prepare(
      'INSERT INTO personal_plugin_mounts (id, username, surface, plugin_id, enabled) VALUES (?, ?, ?, ?, ?)',
    )
    for (const u of users) {
      const cfg = await readJson(path.join(DATA_DIR, 'personal', u.username, 'plugins.json'), {})
      for (const tab of Array.isArray(cfg.tabs) ? cfg.tabs : []) {
        if (!tab?.pluginId) continue
        insPersonalMount.run(`${u.username}:tab:${tab.id ?? tab.pluginId}`, u.username, 'tab', tab.pluginId, tab.enabled === false ? 0 : 1)
      }
      for (const dock of Array.isArray(cfg.docks) ? cfg.docks : []) {
        if (!dock?.pluginId) continue
        insPersonalMount.run(`${u.username}:dock:${dock.id ?? dock.pluginId}`, u.username, 'dock', dock.pluginId, dock.enabled === false ? 0 : 1)
      }
      if (cfg.backdrop?.pluginId) {
        insPersonalMount.run(`${u.username}:backdrop:${cfg.backdrop.pluginId}`, u.username, 'backdrop', cfg.backdrop.pluginId, cfg.backdrop.enabled === false ? 0 : 1)
      }
      if (cfg.skin?.pluginId) {
        insPersonalMount.run(`${u.username}:skin:${cfg.skin.pluginId}`, u.username, 'skin', cfg.skin.pluginId, 1)
      }
    }

    db.exec('COMMIT;')
  } catch (err) {
    db.exec('ROLLBACK;')
    throw err
  }

  // Print operational SQL queries right away so the value of SQLite is immediately visible.
  console.log(`已同步 SQLite 索引: ${DB_PATH}`)
  const counts = db.prepare(`
    SELECT
      (SELECT COUNT(*) FROM users) AS users,
      (SELECT COUNT(*) FROM spaces) AS spaces,
      (SELECT COUNT(*) FROM plugins) AS plugins,
      (SELECT COUNT(*) FROM space_plugin_installs) AS installs,
      (SELECT COUNT(*) FROM media_assets) AS media,
      (SELECT COUNT(*) FROM media_assets m WHERE NOT EXISTS (SELECT 1 FROM media_refs r WHERE r.media_id = m.id)) AS orphan_media,
      (SELECT COALESCE(SUM(size_bytes), 0) FROM media_assets m WHERE NOT EXISTS (SELECT 1 FROM media_refs r WHERE r.media_id = m.id)) AS orphan_bytes
  `).get()
  console.log(
    `统计: ${counts.users} 用户 · ${counts.spaces} 空间 · ${counts.plugins} 插件 · ${counts.installs} 条安装 · ${counts.media} 个媒体 · ${counts.orphan_media} 个未引用媒体 (${fmtBytes(counts.orphan_bytes)})`,
  )

  console.log('')
  console.log('Top 高插件负载空间 (SQL 聚合):')
  const heavy = db.prepare(`
    SELECT s.kind, s.name, COUNT(*) AS cnt
    FROM space_plugin_installs i
    JOIN spaces s ON s.id = i.space_id
    WHERE i.enabled = 1 AND i.plugin_id LIKE 'cp-%'
    GROUP BY s.id
    ORDER BY cnt DESC
    LIMIT 5
  `).all()
  for (const row of heavy) {
    console.log(`  - [${row.kind}] ${row.name}: ${row.cnt} 个已启用自定义插件`)
  }

  const outdated = db.prepare(`
    SELECT s.kind, s.name AS space_name, p.name AS plugin_name, i.installed_version, p.latest_approved_version
    FROM space_plugin_installs i
    JOIN spaces s ON s.id = i.space_id
    JOIN plugins p ON p.id = i.plugin_id
    WHERE i.auto_update = 0
      AND p.latest_approved_version IS NOT NULL
      AND i.installed_version != p.latest_approved_version
    LIMIT 10
  `).all()
  console.log('')
  console.log(`仍锁定在旧版本的插件安装 (${outdated.length} 条示例):`)
  for (const row of outdated) {
    console.log(`  - [${row.kind}] ${row.space_name} · ${row.plugin_name}: v${row.installed_version} -> 最新 v${row.latest_approved_version}`)
  }

  db.close()
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
