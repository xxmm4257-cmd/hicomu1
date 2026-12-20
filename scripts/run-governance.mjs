#!/usr/bin/env node
/**
 * Automated governance runner (zero dependencies, cron-friendly).
 *
 * Runs:
 *   - `sync-sqlite.mjs`      (always, unless --only is specified)
 *   - `audit-orphans.mjs`    (always, unless --only is specified)
 *   - `cleanup-orphans.mjs`  (when --cleanup is passed; moves files to data/.trash/)
 *
 * Appends structured JSONL records to `data/governance.jsonl` (auto-trimmed to the
 * latest 200 entries) so the site owner can inspect logs directly in `/me/settings/site`.
 * Uses a lockfile (`data/.governance.lock`) to prevent overlapping cron runs.
 *
 * Usage:
 *   node scripts/run-governance.mjs
 *   node scripts/run-governance.mjs --cleanup
 *   node scripts/run-governance.mjs --cleanup --grace-hours 24
 *   HICOMU_DATA_DIR=/root/hicomu/data node scripts/run-governance.mjs
 */

import { execFile } from 'node:child_process'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)
const SCRIPTS_DIR = path.dirname(fileURLToPath(import.meta.url))
const DATA_DIR = process.env.HICOMU_DATA_DIR
  ? path.resolve(process.env.HICOMU_DATA_DIR)
  : path.resolve(process.cwd(), 'data')
const LOG_FILE = path.join(DATA_DIR, 'governance.jsonl')
const LOCK_FILE = path.join(DATA_DIR, '.governance.lock')
const MAX_LOG_ENTRIES = 200
const MAX_OUTPUT_CHARS = 8000
const LOCK_STALE_MS = 30 * 60 * 1000

function parseArgs(argv) {
  const opts = {
    cleanup: false,
    graceHours: 24,
  }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--cleanup') opts.cleanup = true
    else if (arg === '--grace-hours') {
      const n = Number(argv[++i])
      if (!Number.isFinite(n) || n < 0) throw new Error('--grace-hours must be a non-negative number')
      opts.graceHours = n
    } else if (arg === '--help' || arg === '-h') {
      console.log('Usage: node scripts/run-governance.mjs [--cleanup] [--grace-hours 24]')
      process.exit(0)
    } else {
      throw new Error(`Unknown argument: ${arg}`)
    }
  }
  return opts
}

async function acquireLock() {
  await fs.mkdir(DATA_DIR, { recursive: true })
  try {
    const st = await fs.stat(LOCK_FILE)
    if (Date.now() - st.mtimeMs > LOCK_STALE_MS) {
      await fs.unlink(LOCK_FILE).catch(() => {})
    }
  } catch {
    // lock does not exist yet
  }
  try {
    const handle = await fs.open(LOCK_FILE, 'wx')
    await handle.writeFile(JSON.stringify({ pid: process.pid, startedAt: Date.now() }), 'utf8')
    await handle.close()
    return true
  } catch (err) {
    if (err && err.code === 'EEXIST') return false
    throw err
  }
}

async function releaseLock() {
  await fs.unlink(LOCK_FILE).catch(() => {})
}

async function appendLog(entry) {
  await fs.mkdir(DATA_DIR, { recursive: true })
  let lines = []
  try {
    const raw = await fs.readFile(LOG_FILE, 'utf8')
    lines = raw.split('\n').filter(Boolean)
  } catch (err) {
    if (!err || err.code !== 'ENOENT') throw err
  }
  lines.push(JSON.stringify(entry))
  if (lines.length > MAX_LOG_ENTRIES) {
    lines = lines.slice(lines.length - MAX_LOG_ENTRIES)
  }
  const tmp = `${LOG_FILE}.${process.pid}.${Date.now()}.tmp`
  await fs.writeFile(tmp, lines.join('\n') + '\n', 'utf8')
  await fs.rename(tmp, LOG_FILE)
}

function summarize(output) {
  const firstLines = output
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(0, 3)
  return firstLines.join(' · ').slice(0, 220)
}

async function runStep(task, scriptName, args = []) {
  const startedAt = Date.now()
  const scriptPath = path.join(SCRIPTS_DIR, scriptName)
  const env = { ...process.env, HICOMU_DATA_DIR: DATA_DIR }
  try {
    const { stdout, stderr } = await execFileAsync(process.execPath, [scriptPath, ...args], {
      env,
      maxBuffer: 4 * 1024 * 1024,
      timeout: 5 * 60 * 1000,
    })
    const combined = [stdout, stderr].filter(Boolean).join('\n').trim()
    const entry = {
      ts: startedAt,
      task,
      ok: true,
      durationMs: Date.now() - startedAt,
      summary: summarize(combined) || '执行成功',
      output: combined.slice(0, MAX_OUTPUT_CHARS),
    }
    await appendLog(entry)
    console.log(`[OK] ${task} (${entry.durationMs}ms): ${entry.summary}`)
    return true
  } catch (err) {
    const combined = [err?.stdout, err?.stderr, err?.message].filter(Boolean).join('\n').trim()
    const entry = {
      ts: startedAt,
      task,
      ok: false,
      durationMs: Date.now() - startedAt,
      summary: summarize(combined) || '执行失败',
      output: combined.slice(0, MAX_OUTPUT_CHARS),
    }
    await appendLog(entry)
    console.error(`[FAIL] ${task} (${entry.durationMs}ms): ${entry.summary}`)
    return false
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2))
  const locked = await acquireLock()
  if (!locked) {
    console.log('[SKIP] Another governance run is already in progress.')
    return
  }

  let allOk = true
  try {
    if (!(await runStep('sync-sqlite', 'sync-sqlite.mjs'))) allOk = false
    if (!(await runStep('audit-orphans', 'audit-orphans.mjs'))) allOk = false
    if (opts.cleanup) {
      if (
        !(await runStep('cleanup-orphans', 'cleanup-orphans.mjs', [
          '--media',
          '--grace-hours',
          String(opts.graceHours),
          '--apply',
        ]))
      ) {
        allOk = false
      }
    }
  } finally {
    await releaseLock()
  }

  if (!allOk) process.exit(1)
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
