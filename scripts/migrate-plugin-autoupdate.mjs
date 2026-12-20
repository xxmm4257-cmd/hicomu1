#!/usr/bin/env node
/**
 * One-time migration: add `autoUpdate: true` to custom plugin installs (`cp-*`)
 * in specified or all legacy Space manifests (`data/spaces/<id>/manifest.json`).
 *
 * Safety guarantees:
 *   - Only touches custom plugin installs (`/^cp-[a-f0-9]{12}$/`).
 *   - Only sets `autoUpdate: true` when `install.autoUpdate === undefined`
 *     (never overrides an explicit `autoUpdate: false`).
 *   - Idempotent: re-running makes zero changes.
 *   - Leaves a `manifest.json.pre-autoupdate` backup beside each modified manifest
 *     (unless `--no-backup` is passed).
 *   - Uses atomic temp-file + rename writes.
 *
 * Recommended: run with `--dry-run` first, and stop the server before applying
 * (external scripts do not share the Node server's in-process `withLock`).
 *
 * Usage:
 *   node scripts/migrate-plugin-autoupdate.mjs --all --dry-run
 *   node scripts/migrate-plugin-autoupdate.mjs --all
 *   node scripts/migrate-plugin-autoupdate.mjs --space <idOrSlug> [--space <idOrSlug2>] [--dry-run]
 *   node scripts/migrate-plugin-autoupdate.mjs --all --only-kind community --dry-run
 *   HICOMU_DATA_DIR=/root/hicomu/data node scripts/migrate-plugin-autoupdate.mjs --all --dry-run
 */

import { promises as fs } from 'node:fs'
import path from 'node:path'

const CUSTOM_PLUGIN_RE = /^cp-[a-f0-9]{12}$/
const DATA_DIR = process.env.HICOMU_DATA_DIR
  ? path.resolve(process.env.HICOMU_DATA_DIR)
  : path.resolve(process.cwd(), 'data')

function parseArgs(argv) {
  const opts = {
    all: false,
    dryRun: false,
    json: false,
    backup: true,
    onlyKind: null,
    targets: [],
  }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--all') opts.all = true
    else if (arg === '--dry-run') opts.dryRun = true
    else if (arg === '--json') opts.json = true
    else if (arg === '--no-backup') opts.backup = false
    else if (arg === '--space') {
      const value = argv[++i]
      if (!value) throw new Error('Missing value for --space')
      opts.targets.push(value)
    } else if (arg.startsWith('--space=')) {
      const value = arg.slice('--space='.length)
      if (!value) throw new Error('Missing value for --space=')
      opts.targets.push(value)
    } else if (arg === '--only-kind') {
      const value = argv[++i]
      if (value !== 'community' && value !== 'home') {
        throw new Error('--only-kind must be "community" or "home"')
      }
      opts.onlyKind = value
    } else if (arg.startsWith('--only-kind=')) {
      const value = arg.slice('--only-kind='.length)
      if (value !== 'community' && value !== 'home') {
        throw new Error('--only-kind must be "community" or "home"')
      }
      opts.onlyKind = value
    } else if (arg === '--help' || arg === '-h') {
      console.log(
        [
          'Usage:',
          '  node scripts/migrate-plugin-autoupdate.mjs --all [--dry-run] [--only-kind community|home] [--no-backup] [--json]',
          '  node scripts/migrate-plugin-autoupdate.mjs --space <idOrSlug> [--space <idOrSlug2>] [--dry-run] [--no-backup] [--json]',
          '',
          'Env:',
          '  HICOMU_DATA_DIR   Target data directory (default: ./data)',
        ].join('\n'),
      )
      process.exit(0)
    } else {
      throw new Error(`Unknown argument: ${arg}`)
    }
  }
  if (!opts.all && opts.targets.length === 0) {
    throw new Error('Specify either --all or one or more --space <idOrSlug> arguments (use --help for usage).')
  }
  return opts
}

async function exists(target) {
  try {
    await fs.access(target)
    return true
  } catch {
    return false
  }
}

async function readJson(file, fallback) {
  try {
    return JSON.parse(await fs.readFile(file, 'utf8'))
  } catch (err) {
    if (err && err.code === 'ENOENT') return fallback
    throw err
  }
}

async function writeJsonAtomic(file, value) {
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`
  await fs.writeFile(tmp, JSON.stringify(value, null, 2), 'utf8')
  await fs.rename(tmp, file)
}

async function main() {
  const opts = parseArgs(process.argv.slice(2))
  const spacesRaw = await readJson(path.join(DATA_DIR, 'spaces.json'), { spaces: [] })
  const spaces = Array.isArray(spacesRaw)
    ? spacesRaw
    : Array.isArray(spacesRaw?.spaces)
      ? spacesRaw.spaces
      : []

  let selected
  const unmatchedTargets = []
  if (opts.all) {
    selected = spaces
  } else {
    const matchedIds = new Set()
    for (const target of opts.targets) {
      const hits = spaces.filter((s) => s.id === target || s.slug === target)
      if (hits.length === 0) unmatchedTargets.push(target)
      for (const s of hits) matchedIds.add(s.id)
    }
    selected = spaces.filter((s) => matchedIds.has(s.id))
  }

  if (opts.onlyKind) {
    selected = selected.filter((s) => s.kind === opts.onlyKind)
  }

  const report = {
    dataDir: DATA_DIR,
    dryRun: opts.dryRun,
    backup: opts.backup,
    unmatchedTargets,
    scannedSpaces: selected.length,
    updatedSpaces: 0,
    updatedInstalls: 0,
    skippedExplicitFalse: 0,
    alreadyEnabled: 0,
    changes: [],
  }

  for (const space of selected) {
    const manifestPath = path.join(DATA_DIR, 'spaces', space.id, 'manifest.json')
    if (!(await exists(manifestPath))) continue

    const manifest = await readJson(manifestPath, null)
    if (!manifest || !Array.isArray(manifest.plugins)) continue

    const updatedPlugins = []
    for (const install of manifest.plugins) {
      if (!install || typeof install.id !== 'string' || !CUSTOM_PLUGIN_RE.test(install.id)) continue
      if (install.autoUpdate === true) {
        report.alreadyEnabled += 1
        continue
      }
      if (install.autoUpdate === false) {
        report.skippedExplicitFalse += 1
        continue
      }
      // Missing/undefined `autoUpdate`: opt this legacy install into auto-update.
      install.autoUpdate = true
      updatedPlugins.push({ id: install.id, version: install.version, enabled: Boolean(install.enabled) })
    }

    if (updatedPlugins.length === 0) continue

    report.updatedSpaces += 1
    report.updatedInstalls += updatedPlugins.length
    report.changes.push({
      spaceId: space.id,
      slug: space.slug,
      name: space.name,
      kind: space.kind,
      plugins: updatedPlugins,
    })

    if (!opts.dryRun) {
      if (opts.backup) {
        const backupPath = `${manifestPath}.pre-autoupdate`
        if (!(await exists(backupPath))) {
          await fs.copyFile(manifestPath, backupPath)
        }
      }
      await writeJsonAtomic(manifestPath, manifest)
    }
  }

  if (opts.json) {
    console.log(JSON.stringify(report, null, 2))
    return
  }

  console.log(
    `HiComu 插件 autoUpdate 迁移${opts.dryRun ? ' (DRY RUN，未写入任何文件)' : ''}`,
  )
  console.log(`数据目录: ${report.dataDir}`)
  console.log(
    `扫描空间: ${report.scannedSpaces} · 需更新空间: ${report.updatedSpaces} · 需更新安装记录: ${report.updatedInstalls} · 已开启: ${report.alreadyEnabled} · 保留显式 false: ${report.skippedExplicitFalse}`,
  )
  if (report.unmatchedTargets.length > 0) {
    console.log(`未匹配到的 --space 参数: ${report.unmatchedTargets.join(', ')}`)
  }
  console.log('')

  for (const item of report.changes) {
    console.log(
      `- [${item.kind}] ${item.name} (${item.slug} / ${item.spaceId}): +${item.plugins.length} 个插件`,
    )
    for (const p of item.plugins) {
      console.log(`    · ${p.id} (v${p.version}, enabled=${p.enabled})`)
    }
  }
  if (report.updatedSpaces === 0) {
    console.log('没有需要更新的存量自定义插件记录。')
  }
}

main().catch((err) => {
  console.error(err.message || err)
  process.exit(1)
})
