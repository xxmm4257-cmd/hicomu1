#!/usr/bin/env node
/**
 * Read-only audit for orphan / unreferenced data and high-load plugin spaces.
 *
 * Usage:
 *   node scripts/audit-orphans.mjs
 *   HICOMU_DATA_DIR=/root/hicomu/data node scripts/audit-orphans.mjs
 *   node scripts/audit-orphans.mjs --json
 *
 * Never modifies or deletes any file.
 */

import { promises as fs } from 'node:fs'
import path from 'node:path'

const DATA_DIR = process.env.HICOMU_DATA_DIR ?? path.join(process.cwd(), 'data')
const JSON_MODE = process.argv.includes('--json')
const CUSTOM_PLUGIN_RE = /^cp-[a-f0-9]{12}$/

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

async function dirSize(target) {
  let total = 0
  let stat
  try {
    stat = await fs.lstat(target)
  } catch {
    return 0
  }
  if (!stat.isDirectory()) return stat.size
  const entries = await listDir(target)
  for (const entry of entries) {
    total += await dirSize(path.join(target, entry.name))
  }
  return total
}

function fmtBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

async function collectSpaceTextCorpus(spaceDir, spaceIndexText) {
  const chunks = [spaceIndexText]
  const directFiles = [
    'manifest.json',
    'chat.jsonl',
    'programs.json',
    'program-data.json',
    'program-shared.json',
  ]
  for (const name of directFiles) {
    try {
      chunks.push(await fs.readFile(path.join(spaceDir, name), 'utf8'))
    } catch {
      // optional file
    }
  }
  for (const sub of ['content', 'plugin-data']) {
    const subDir = path.join(spaceDir, sub)
    for (const entry of await listDir(subDir)) {
      if (!entry.isFile()) continue
      try {
        chunks.push(await fs.readFile(path.join(subDir, entry.name), 'utf8'))
      } catch {
        // ignore unreadable
      }
    }
  }
  return chunks.join('\n')
}

async function main() {
  const usersRaw = await readJson(path.join(DATA_DIR, 'users.json'), { users: [] })
  const users = Array.isArray(usersRaw)
    ? usersRaw
    : Array.isArray(usersRaw?.users)
      ? usersRaw.users
      : []
  const userSet = new Set(users.map((u) => u?.username).filter(Boolean))

  const spacesRaw = await readJson(path.join(DATA_DIR, 'spaces.json'), { spaces: [] })
  const spaces = Array.isArray(spacesRaw)
    ? spacesRaw
    : Array.isArray(spacesRaw?.spaces)
      ? spacesRaw.spaces
      : []
  const spaceById = new Map(spaces.map((s) => [s.id, s]))

  const registryRaw = await readJson(path.join(DATA_DIR, 'plugins', 'registry.json'), { plugins: {} })
  const pluginRegistry = registryRaw && typeof registryRaw.plugins === 'object' ? registryRaw.plugins : {}

  const report = {
    dataDir: DATA_DIR,
    summary: {
      users: userSet.size,
      spaces: spaces.length,
      registeredPlugins: Object.keys(pluginRegistry).length,
      reclaimableBytes: 0,
    },
    orphanSpaceDirs: [],
    orphanPersonalDirs: [],
    orphanPersonalPluginMounts: [],
    orphanPersonalPluginData: [],
    orphanSpacePluginData: [],
    delistedOrMissingInstalls: [],
    unreferencedMedia: [],
    heavyPluginSpaces: [],
  }

  // 1. Audit data/spaces/*
  const spacesDir = path.join(DATA_DIR, 'spaces')
  for (const entry of await listDir(spacesDir)) {
    if (!entry.isDirectory()) continue
    const spaceId = entry.name
    const fullDir = path.join(spacesDir, spaceId)
    const space = spaceById.get(spaceId)

    if (!space) {
      const bytes = await dirSize(fullDir)
      report.orphanSpaceDirs.push({ spaceId, bytes })
      report.summary.reclaimableBytes += bytes
      continue
    }

    const manifest = await readJson(path.join(fullDir, 'manifest.json'), { plugins: [] })
    const installs = Array.isArray(manifest.plugins) ? manifest.plugins : []
    const installedIds = new Set(installs.map((p) => p?.id).filter(Boolean))

    // Check enabled custom plugins count & delisted installs
    let enabledCustom = 0
    for (const inst of installs) {
      if (!inst?.id || !CUSTOM_PLUGIN_RE.test(inst.id)) continue
      const rec = pluginRegistry[inst.id]
      if (!rec || rec.delistedAt) {
        report.delistedOrMissingInstalls.push({
          spaceId,
          spaceName: space.name,
          spaceKind: space.kind,
          pluginId: inst.id,
          enabled: Boolean(inst.enabled),
          reason: !rec ? 'missing_from_registry' : 'delisted',
        })
      } else if (inst.enabled) {
        enabledCustom += 1
      }
    }

    if (enabledCustom > 3) {
      report.heavyPluginSpaces.push({
        spaceId,
        spaceName: space.name,
        spaceKind: space.kind,
        enabledCustomPlugins: enabledCustom,
      })
    }

    // Check plugin-data & plugin-mailbox files not matching installed plugins
    for (const sub of ['plugin-data', 'plugin-mailbox']) {
      const subDir = path.join(fullDir, sub)
      for (const file of await listDir(subDir)) {
        if (!file.isFile() || !file.name.endsWith('.json')) continue
        const pluginId = file.name.slice(0, -'.json'.length)
        const rec = pluginRegistry[pluginId]
        const orphaned = !installedIds.has(pluginId) || !rec || Boolean(rec.delistedAt)
        if (orphaned) {
          const bytes = await dirSize(path.join(subDir, file.name))
          report.orphanSpacePluginData.push({
            spaceId,
            spaceName: space.name,
            spaceKind: space.kind,
            bucket: sub,
            pluginId,
            bytes,
            reason: !installedIds.has(pluginId)
              ? 'not_installed_in_space'
              : !rec
                ? 'missing_from_registry'
                : 'delisted',
          })
          report.summary.reclaimableBytes += bytes
        }
      }
    }

    // Check unreferenced media files inside spaces/<id>/media/
    const mediaDir = path.join(fullDir, 'media')
    const mediaEntries = (await listDir(mediaDir)).filter((e) => e.isFile())
    if (mediaEntries.length > 0) {
      const corpus = await collectSpaceTextCorpus(fullDir, JSON.stringify(space))
      let orphanCount = 0
      let orphanBytes = 0
      for (const file of mediaEntries) {
        if (!corpus.includes(file.name)) {
          const bytes = await dirSize(path.join(mediaDir, file.name))
          orphanCount += 1
          orphanBytes += bytes
        }
      }
      if (orphanCount > 0) {
        report.unreferencedMedia.push({
          spaceId,
          spaceName: space.name,
          spaceKind: space.kind,
          fileCount: orphanCount,
          bytes: orphanBytes,
        })
        report.summary.reclaimableBytes += orphanBytes
      }
    }
  }

  // 2. Audit data/personal/*
  const personalDir = path.join(DATA_DIR, 'personal')
  for (const entry of await listDir(personalDir)) {
    if (!entry.isDirectory()) continue
    const username = entry.name
    const userDir = path.join(personalDir, username)
    if (!userSet.has(username)) {
      const bytes = await dirSize(userDir)
      report.orphanPersonalDirs.push({ username, bytes })
      report.summary.reclaimableBytes += bytes
      continue
    }

    const personalPlugins = await readJson(path.join(userDir, 'plugins.json'), {})
    const mountedIds = new Set()
    const checkMount = (surface, pluginId) => {
      if (!pluginId) return
      mountedIds.add(pluginId)
      const rec = pluginRegistry[pluginId]
      if (!rec || rec.delistedAt) {
        report.orphanPersonalPluginMounts.push({
          username,
          surface,
          pluginId,
          reason: !rec ? 'missing_from_registry' : 'delisted',
        })
      }
    }
    if (Array.isArray(personalPlugins.tabs)) {
      for (const tab of personalPlugins.tabs) checkMount('tab', tab?.pluginId)
    }
    if (Array.isArray(personalPlugins.docks)) {
      for (const dock of personalPlugins.docks) checkMount('dock', dock?.pluginId)
    }
    if (personalPlugins.backdrop?.pluginId) checkMount('backdrop', personalPlugins.backdrop.pluginId)
    if (personalPlugins.skin?.pluginId) checkMount('skin', personalPlugins.skin.pluginId)

    const pDataDir = path.join(userDir, 'plugin-data')
    for (const file of await listDir(pDataDir)) {
      if (!file.isFile() || !file.name.endsWith('.json')) continue
      const pluginId = file.name.slice(0, -'.json'.length)
      const rec = pluginRegistry[pluginId]
      if (!mountedIds.has(pluginId) || !rec || rec.delistedAt) {
        const bytes = await dirSize(path.join(pDataDir, file.name))
        report.orphanPersonalPluginData.push({
          username,
          pluginId,
          bytes,
          reason: !mountedIds.has(pluginId)
            ? 'not_mounted_in_personal_plugins'
            : !rec
              ? 'missing_from_registry'
              : 'delisted',
        })
        report.summary.reclaimableBytes += bytes
      }
    }
  }

  report.heavyPluginSpaces.sort((a, b) => b.enabledCustomPlugins - a.enabledCustomPlugins)
  report.unreferencedMedia.sort((a, b) => b.bytes - a.bytes)

  if (JSON_MODE) {
    console.log(JSON.stringify(report, null, 2))
    return
  }

  console.log(`HiComu 只读孤儿数据与插件负载盘点`)
  console.log(`数据目录: ${report.dataDir}`)
  console.log(
    `概览: ${report.summary.users} 用户 · ${report.summary.spaces} 空间 · ${report.summary.registeredPlugins} 注册插件 · 预计可回收 ${fmtBytes(report.summary.reclaimableBytes)}`,
  )
  console.log('')

  console.log(`1. 高插件负载空间 (已启用自定义插件 > 3): ${report.heavyPluginSpaces.length}`)
  for (const s of report.heavyPluginSpaces) {
    console.log(`   - [${s.spaceKind}] ${s.spaceName} (${s.spaceId}): ${s.enabledCustomPlugins} 个已启用自定义插件`)
  }

  console.log(`2. 无主空间目录 (不在 spaces.json 中): ${report.orphanSpaceDirs.length}`)
  for (const d of report.orphanSpaceDirs) {
    console.log(`   - ${d.spaceId} (${fmtBytes(d.bytes)})`)
  }

  console.log(`3. 无主个人目录 (不在 users.json 中): ${report.orphanPersonalDirs.length}`)
  for (const d of report.orphanPersonalDirs) {
    console.log(`   - ${d.username} (${fmtBytes(d.bytes)})`)
  }

  console.log(`4. 个人页失效插件挂载: ${report.orphanPersonalPluginMounts.length}`)
  for (const m of report.orphanPersonalPluginMounts) {
    console.log(`   - @${m.username} [${m.surface}] ${m.pluginId} (${m.reason})`)
  }

  console.log(`5. 个人页无主插件数据: ${report.orphanPersonalPluginData.length}`)
  for (const d of report.orphanPersonalPluginData) {
    console.log(`   - @${d.username} ${d.pluginId} (${fmtBytes(d.bytes)}, ${d.reason})`)
  }

  console.log(`6. 空间内已下架/缺失插件残留安装: ${report.delistedOrMissingInstalls.length}`)
  for (const d of report.delistedOrMissingInstalls) {
    console.log(`   - [${d.spaceKind}] ${d.spaceName} ${d.pluginId} (enabled=${d.enabled}, ${d.reason})`)
  }

  console.log(`7. 空间无主插件数据/信箱文件: ${report.orphanSpacePluginData.length}`)
  for (const d of report.orphanSpacePluginData) {
    console.log(`   - [${d.spaceKind}] ${d.spaceName} ${d.bucket}/${d.pluginId}.json (${fmtBytes(d.bytes)}, ${d.reason})`)
  }

  console.log(`8. 空间未引用媒体文件: ${report.unreferencedMedia.length} 个空间`)
  for (const m of report.unreferencedMedia) {
    console.log(`   - [${m.spaceKind}] ${m.spaceName} (${m.spaceId}): ${m.fileCount} 个文件, ${fmtBytes(m.bytes)}`)
  }
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
