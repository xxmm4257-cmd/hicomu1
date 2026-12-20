import { existsSync } from 'node:fs'
import { p } from './paths'
import { getSqliteDb, sqliteDbPath } from './sqlite'
import { readJsonl } from './store'

export interface GovernanceLogEntry {
  ts: number
  task: string
  ok: boolean
  durationMs: number
  summary: string
  output: string
}

export interface GovernanceSnapshot {
  logs: GovernanceLogEntry[]
  dbStats: {
    users: number
    spaces: number
    plugins: number
    installs: number
    media: number
    orphanMedia: number
    orphanBytes: number
  } | null
}

export async function listGovernanceLogs(limit = 50): Promise<GovernanceLogEntry[]> {
  const rows = await readJsonl<Partial<GovernanceLogEntry>>(p.governanceLog())
  const valid: GovernanceLogEntry[] = []
  for (const row of rows) {
    if (!row || typeof row.ts !== 'number' || typeof row.task !== 'string') continue
    valid.push({
      ts: row.ts,
      task: row.task,
      ok: row.ok === true,
      durationMs: typeof row.durationMs === 'number' ? row.durationMs : 0,
      summary: typeof row.summary === 'string' ? row.summary : '',
      output: typeof row.output === 'string' ? row.output : '',
    })
  }
  valid.sort((a, b) => b.ts - a.ts)
  return valid.slice(0, Math.max(1, Math.min(200, limit)))
}

export async function getGovernanceSnapshot(limit = 50): Promise<GovernanceSnapshot> {
  const logs = await listGovernanceLogs(limit)
  let dbStats: GovernanceSnapshot['dbStats'] = null
  if (existsSync(sqliteDbPath())) {
    try {
      const db = getSqliteDb()
      const row = db
        .prepare(
          `SELECT
            (SELECT COUNT(*) FROM users) AS users,
            (SELECT COUNT(*) FROM spaces) AS spaces,
            (SELECT COUNT(*) FROM plugins) AS plugins,
            (SELECT COUNT(*) FROM space_plugin_installs) AS installs,
            (SELECT COUNT(*) FROM media_assets) AS media,
            (SELECT COUNT(*) FROM media_assets m WHERE NOT EXISTS (SELECT 1 FROM media_refs r WHERE r.media_id = m.id)) AS orphanMedia,
            (SELECT COALESCE(SUM(size_bytes), 0) FROM media_assets m WHERE NOT EXISTS (SELECT 1 FROM media_refs r WHERE r.media_id = m.id)) AS orphanBytes`,
        )
        .get() as Record<string, number>
      dbStats = {
        users: Number(row.users ?? 0),
        spaces: Number(row.spaces ?? 0),
        plugins: Number(row.plugins ?? 0),
        installs: Number(row.installs ?? 0),
        media: Number(row.media ?? 0),
        orphanMedia: Number(row.orphanMedia ?? 0),
        orphanBytes: Number(row.orphanBytes ?? 0),
      }
    } catch {
      dbStats = null
    }
  }
  return { logs, dbStats }
}
