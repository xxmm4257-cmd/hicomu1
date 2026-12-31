import crypto from 'node:crypto'
import { id } from './ids'
import { p } from './paths'
import { readJson, withLock, writeJsonAtomic } from './store'
import { addStarEchoEvent } from './stay'

export const STAR_MAX_LEN = 120
const MAX_STARS_STORED = 500

export interface StarRecord {
  id: string
  body: string
  /** Server-only; `null` for built-in seed stars. NEVER exposed to pickers. */
  author_user_id: string | null
  picked_count: number
  last_echo_on?: string | null
  created_at: number
}

export interface StarView {
  id: string
  body: string
  mine: boolean
  canErase: boolean
  createdAt: number
}

interface StarsFile {
  version: 1
  items: StarRecord[]
}

function dayKey(ts: number): string {
  const d = new Date(ts)
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

function projectStar(
  record: StarRecord,
  viewerUsername: string,
  isSiteAdmin: boolean,
): StarView {
  const mine = Boolean(record.author_user_id && record.author_user_id === viewerUsername)
  return {
    id: record.id,
    body: record.body,
    mine,
    canErase: Boolean(mine || isSiteAdmin),
    createdAt: record.created_at,
  }
}

async function loadStars(): Promise<StarsFile> {
  const raw = await readJson<StarsFile>(p.stars(), { version: 1, items: [] })
  return { version: 1, items: Array.isArray(raw.items) ? raw.items : [] }
}

export async function listStarsForFlip(
  viewerUsername: string | null,
): Promise<Array<{ id: string; body: string }>> {
  const store = await loadStars()
  return store.items
    .filter((item) => !viewerUsername || item.author_user_id !== viewerUsername)
    .slice(0, 60)
    .map((item) => ({ id: item.id, body: item.body }))
}

export async function getStarBoxOverview(input: {
  viewerUsername: string
  isSiteAdmin: boolean
}): Promise<{ boxCount: number; myStars: StarView[] }> {
  const store = await loadStars()
  const myStars = store.items
    .filter((item) => item.author_user_id === input.viewerUsername)
    .sort((a, b) => b.created_at - a.created_at)
    .map((item) => projectStar(item, input.viewerUsername, input.isSiteAdmin))
  return { boxCount: store.items.length, myStars }
}

/**
 * Shakes one random star out of the box (never picking the viewer's own star).
 * When a user-folded star is picked, schedules a delayed `star_echo` (max 1 per star per day).
 */
export async function shakeStar(input: {
  viewerUsername: string
  isSiteAdmin: boolean
  excludeIds?: string[]
  now?: number
}): Promise<{ star: StarView | null; boxCount: number; cycled: boolean }> {
  const now = input.now ?? Date.now()
  const today = dayKey(now)

  const file = p.stars()
  let pickedRecord: StarRecord | null = null
  let shouldEmitEcho = false
  let boxCount = 0
  let cycled = false

  await withLock(file, async () => {
    const store = await readJson<StarsFile>(file, { version: 1, items: [] })
    const items = Array.isArray(store.items) ? [...store.items] : []
    boxCount = items.length

    const others = items.filter((item) => item.author_user_id !== input.viewerUsername)
    if (others.length === 0) return

    const excluded = new Set((input.excludeIds ?? []).filter(Boolean))
    let fresh = others.filter((item) => !excluded.has(item.id))
    if (fresh.length === 0) {
      fresh = others
      cycled = excluded.size > 0
    }

    const chosen = fresh[crypto.randomInt(fresh.length)]
    chosen.picked_count = (chosen.picked_count ?? 0) + 1
    if (chosen.author_user_id && chosen.last_echo_on !== today) {
      chosen.last_echo_on = today
      shouldEmitEcho = true
    }
    pickedRecord = { ...chosen }
    await writeJsonAtomic(file, { version: 1, items })
  })

  if (pickedRecord && shouldEmitEcho) {
    const rec = pickedRecord as StarRecord
    if (rec.author_user_id) {
      await addStarEchoEvent({
        recipientUserId: rec.author_user_id,
        starId: rec.id,
        now,
      }).catch(() => {})
    }
  }

  return {
    star: pickedRecord ? projectStar(pickedRecord, input.viewerUsername, input.isSiteAdmin) : null,
    boxCount,
    cycled,
  }
}

export async function foldStar(input: {
  authorUsername: string
  isSiteAdmin: boolean
  body: string
  now?: number
}): Promise<{ star: StarView; boxCount: number }> {
  const cleaned = input.body.replace(/\r\n/g, '\n').trim()
  if (!cleaned) throw new Error('empty_body')
  if ([...cleaned].length > STAR_MAX_LEN) throw new Error('body_too_long')

  const now = input.now ?? Date.now()

  const record: StarRecord = {
    id: id(),
    body: cleaned,
    author_user_id: input.authorUsername,
    picked_count: 0,
    created_at: now,
  }

  const file = p.stars()
  let boxCount = 0
  await withLock(file, async () => {
    const store = await readJson<StarsFile>(file, { version: 1, items: [] })
    const items = [record, ...(Array.isArray(store.items) ? store.items : [])].slice(
      0,
      MAX_STARS_STORED,
    )
    boxCount = items.length
    await writeJsonAtomic(file, { version: 1, items })
  })

  return {
    star: projectStar(record, input.authorUsername, input.isSiteAdmin),
    boxCount,
  }
}

export async function eraseStar(input: {
  id: string
  actorUsername: string
  isSiteAdmin: boolean
}): Promise<{ ok: true }> {
  const file = p.stars()
  return withLock(file, async () => {
    const store = await readJson<StarsFile>(file, { version: 1, items: [] })
    const items = Array.isArray(store.items) ? store.items : []
    const found = items.find((item) => item.id === input.id)
    if (!found) throw new Error('not_found')
    const canDelete =
      input.isSiteAdmin || (found.author_user_id !== null && found.author_user_id === input.actorUsername)
    if (!canDelete) throw new Error('forbidden')
    await writeJsonAtomic(file, {
      version: 1,
      items: items.filter((item) => item.id !== input.id),
    })
    return { ok: true as const }
  })
}
