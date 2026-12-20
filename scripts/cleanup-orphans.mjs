#!/usr/bin/env node
/**
 * Safe orphan data cleanup script (default: DRY RUN, moves deleted files to `data/.trash/`).
 *
 * Cleans:
 *   1. Orphan personal plugin-data (`data/personal/<user>/plugin-data/<pluginId>.json`)
 *   2. Orphan space plugin-data & plugin-mailbox (`data/spaces/<id>/plugin-{data,mailbox}/<pluginId>.json`)
 *   3. Optional (`--media`): unreferenced files in `data/spaces/<id>/media/` older than `--grace-hours` (default 24h)
 *
 * Safety:
 *   - Default mode is dry-run (no files touched). Pass `--apply` to execute.
 *   - By default moves files into `data/.trash/<timestamp>/` so you can restore anything.
 *     Pass `--hard-delete` only if you want permanent deletion.
 *
 * Usage:
 *   node scripts/cleanup-orphans.mjs
 *   node scripts/cleanup-orphans.mjs --media
 *   node scripts/cleanup-orphans.mjs --apply
 *   node scripts/cleanup-orphans.mjs --media --grace-hours 24 --apply
 */

import { promises as fs } from 'node:fs'
import path from 'node:path'

const DATA_DIR = process.env.HICOMU_DATA_DIR
  ? path.resolve(process.env.HICOMU_DATA_DIR)
  : path.resolve(process.cwd(), 'data')

function parseArgs(argv) {
  const opts = {
    apply: false,
    includeMedia: false,
    hardDelete: false,
    graceHours: 24,
  }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--apply') opts.apply = true
    else if (arg === '--media') opts.includeMedia = true
    else if (arg === '--hard-delete') opts.hardDelete = true
    else if (arg === '--grace-hours') {
      const n = Number(argv[++i])
      if (!Number.isFinite(n) || n < 0) throw new Error('--grace-hours must be a non-negative number')
      opts.graceHours = n
    } else if (arg === '--help' || arg === '-h') {
      console.log('Usage: node scripts/cleanup-orphans.mjs [--media] [--grace-hours 24] [--hard-delete] [--apply]')
      process.exit(0)
    } else {
      throw new Error(`Unknown argument: ${arg}`)
    }
  }
  return opts
}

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
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

async function collectSpaceTextCorpus(spaceDir, space) {
  const chunks = [JSON.stringify(space)]
  for (const name of ['manifest.json', 'chat.jsonl', 'programs.json', 'program-data.json', 'program-shared.json']) {
    try {
      chunks.push(await fs.readFile(path.join(spaceDir, name), 'utf8'))
    } catch {
      // optional
    }
  }
  for (const sub of ['content', 'plugin-data']) {
    const subDir = path.join(spaceDir, sub)
    for (const entry of await listDir(subDir)) {
      if (!entry.isFile()) continue
      try {
        chunks.push(await fs.readFile(path.join(subDir, entry.name), 'utf8'))
      } catch {
        // ignore
      }
    }
  }
  return chunks.join('\n')
}

async function main() {
  const opts = parseArgs(process.argv.slice(2))
  const usersRaw = await readJson(path.join(DATA_DIR, 'users.json'), { users: [] })
  const users = Array.isArray(usersRaw) ? usersRaw : Array.isArray(usersRaw?.users) ? usersRaw.users : []
  const spacesRaw = await readJson(path.join(DATA_DIR, 'spaces.json'), { spaces: [] })
  const spaces = Array.isArray(spacesRaw) ? spacesRaw : Array.isArray(spacesRaw?.spaces) ? spacesRaw.spaces : []
  const registryRaw = await readJson(path.join(DATA_DIR, 'plugins', 'registry.json'), { plugins: {} })
  const pluginRegistry = registryRaw && typeof registryRaw.plugins === 'object' ? registryRaw.plugins : {}

  const candidates = []
  const graceCutoff = Date.now() - opts.graceHours * 3600 * 1000

  // 1. Orphan personal plugin-data
  for (const user of users) {
    const userDir = path.join(DATA_DIR, 'personal', user.username)
    const cfg = await readJson(path.join(userDir, 'plugins.json'), {})
    const mounted = new Set()
    for (const t of Array.isArray(cfg.tabs) ? cfg.tabs : []) if (t?.pluginId) mounted.add(t.pluginId)
    for (const d of Array.isArray(cfg.docks) ? cfg.docks : []) if (d?.pluginId) mounted.add(d.pluginId)
    if (cfg.backdrop?.pluginId) mounted.add(cfg.backdrop.pluginId)
    if (cfg.skin?.pluginId) mounted.add(cfg.skin.pluginId)

    const pDataDir = path.join(userDir, 'plugin-data')
    for (const entry of await listDir(pDataDir)) {
      if (!entry.isFile() || !entry.name.endsWith('.json')) continue
      const pluginId = entry.name.slice(0, -'.json'.length)
      const rec = pluginRegistry[pluginId]
      if (!mounted.has(pluginId) || !rec || rec.delistedAt) {
        const full = path.join(pDataDir, entry.name)
        const st = await fs.stat(full)
        candidates.push({
          kind: 'personal-plugin-data',
          file: full,
          rel: path.relative(DATA_DIR, full),
          bytes: st.size,
          reason: !mounted.has(pluginId) ? 'not_mounted' : !rec ? 'missing_plugin' : 'delisted',
        })
      }
    }
  }

  // 2. Orphan space plugin-data / plugin-mailbox & optional unreferenced media
  for (const space of spaces) {
    const spaceDir = path.join(DATA_DIR, 'spaces', space.id)
    const manifest = await readJson(path.join(spaceDir, 'manifest.json'), { plugins: [] })
    const installed = new Set((Array.isArray(manifest.plugins) ? manifest.plugins : []).map((i) => i?.id).filter(Boolean))

    for (const sub of ['plugin-data', 'plugin-mailbox']) {
      const subDir = path.join(spaceDir, sub)
      for (const entry of await listDir(subDir)) {
        if (!entry.isFile() || !entry.name.endsWith('.json')) continue
        const pluginId = entry.name.slice(0, -'.json'.length)
        const rec = pluginRegistry[pluginId]
        if (!installed.has(pluginId) || !rec || rec.delistedAt) {
          const full = path.join(subDir, entry.name)
          const st = await fs.stat(full)
          candidates.push({
            kind: `space-${sub}`,
            file: full,
            rel: path.relative(DATA_DIR, full),
            bytes: st.size,
            reason: !installed.has(pluginId) ? 'not_installed' : !rec ? 'missing_plugin' : 'delisted',
          })
        }
      }
    }

    if (opts.includeMedia) {
      const mediaDir = path.join(spaceDir, 'media')
      const mediaFiles = (await listDir(mediaDir)).filter((e) => e.isFile())
      if (mediaFiles.length > 0) {
        const corpus = await collectSpaceTextCorpus(spaceDir, space)
        for (const entry of mediaFiles) {
          if (corpus.includes(entry.name)) continue
          const full = path.join(mediaDir, entry.name)
          const st = await fs.stat(full)
          if (st.mtimeMs > graceCutoff) continue
          candidates.push({
            kind: 'unreferenced-media',
            file: full,
            rel: path.relative(DATA_DIR, full),
            bytes: st.size,
            reason: `unreferenced_older_than_${opts.graceHours}h`,
          })
        }
      }
    }
  }

  const totalBytes = candidates.reduce((sum, c) => sum + c.bytes, 0)
  console.log(
    `HiComu 孤儿数据清理${opts.apply ? (opts.hardDelete ? ' (彻底删除)' : ' (移至回收站 data/.trash/)') : ' (DRY RUN，未执行删除)'}`,
  )
  console.log(`待处理: ${candidates.length} 个文件 · 共 ${fmtBytes(totalBytes)}`)

  for (const c of candidates) {
    console.log(`  - [${c.kind}] ${c.rel} (${fmtBytes(c.bytes)}, ${c.reason})`)
  }

  if (!opts.apply || candidates.length === 0) return

  const trashRoot = path.join(DATA_DIR, '.trash', String(Date.now()))
  for (const c of candidates) {
    if (opts.hardDelete) {
      await fs.unlink(c.file)
    } else {
      const dest = path.join(trashRoot, c.rel)
      await fs.mkdir(path.dirname(dest), { recursive: true })
      await fs.rename(c.file, dest)
    }
  }
  console.log(
    opts.hardDelete
      ? `已永久删除 ${candidates.length} 个文件。`
      : `已移动 ${candidates.length} 个文件到 ${trashRoot}（确认无误后可手动删除）。`,
  )
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
