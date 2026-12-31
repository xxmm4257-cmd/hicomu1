import crypto from 'node:crypto'
import { p } from './paths'
import { readJson, withLock, writeJsonAtomic } from './store'

export type HandFontKey = 'wenkai' | 'brush' | 'casual'

export const HAND_FONTS: readonly HandFontKey[] = ['wenkai', 'brush', 'casual']
export const GUESTBOOK_MAX_LEN = 120
export const GUESTBOOK_VISIBLE_LIMIT = 20
export const GUESTBOOK_STORE_LIMIT = 200
export const GUESTBOOK_COOLDOWN_MS = 20_000

interface GuestbookEntryRecord {
  id: string
  seq: number
  body: string
  font: HandFontKey
  createdAt: number
  /** Server-side only for author erase permission & anti-spam; NEVER returned to clients. */
  authorUsername: string
}

interface GuestbookFile {
  nextSeq: number
  entries: GuestbookEntryRecord[]
  lastPostByUser?: Record<string, number>
}

export interface GuestbookEntryView {
  id: string
  seq: number
  body: string
  font: HandFontKey
  createdAt: number
  canErase: boolean
}

function emptyFile(): GuestbookFile {
  return { nextSeq: 1, entries: [], lastPostByUser: {} }
}

export function normalizeHandFont(raw: unknown): HandFontKey {
  if (raw === 'wenkai' || raw === 'brush' || raw === 'casual') return raw
  return HAND_FONTS[crypto.randomInt(HAND_FONTS.length)]
}

function projectEntry(
  record: GuestbookEntryRecord,
  viewerUsername: string | null,
  isSiteAdmin: boolean,
): GuestbookEntryView {
  return {
    id: record.id,
    seq: record.seq,
    body: record.body,
    font: record.font,
    createdAt: record.createdAt,
    canErase: Boolean(isSiteAdmin || (viewerUsername && record.authorUsername === viewerUsername)),
  }
}

export async function listGuestbookEntries(input?: {
  viewerUsername?: string | null
  isSiteAdmin?: boolean
  limit?: number
}): Promise<{ entries: GuestbookEntryView[]; totalCount: number }> {
  const data = await readJson<GuestbookFile>(p.exploreGuestbook(), emptyFile())
  const limit = Math.max(1, Math.min(GUESTBOOK_VISIBLE_LIMIT, input?.limit ?? GUESTBOOK_VISIBLE_LIMIT))
  const viewer = input?.viewerUsername ?? null
  const admin = Boolean(input?.isSiteAdmin)
  const sorted = [...(data.entries ?? [])]
    .sort((a, b) => b.createdAt - a.createdAt || b.seq - a.seq)
    .slice(0, limit)
    .map((entry) => projectEntry(entry, viewer, admin))
  return {
    entries: sorted,
    totalCount: Math.max(0, (data.nextSeq ?? 1) - 1),
  }
}

export async function addGuestbookEntry(input: {
  username: string
  body: string
  font?: unknown
  isSiteAdmin?: boolean
  now?: number
}): Promise<GuestbookEntryView> {
  const cleaned = input.body.replace(/\r\n?/g, '\n').trim()
  if (!cleaned) throw new Error('empty_body')
  if ([...cleaned].length > GUESTBOOK_MAX_LEN) throw new Error('body_too_long')

  const now = input.now ?? Date.now()
  const font = normalizeHandFont(input.font)

  return withLock(p.exploreGuestbook(), async () => {
    const data = await readJson<GuestbookFile>(p.exploreGuestbook(), emptyFile())
    const lastByMe = data.lastPostByUser?.[input.username] ?? 0
    if (now - lastByMe < GUESTBOOK_COOLDOWN_MS) throw new Error('rate_limited')

    const seq = Math.max(1, data.nextSeq ?? 1)
    const entry: GuestbookEntryRecord = {
      id: crypto.randomBytes(8).toString('hex'),
      seq,
      body: cleaned,
      font,
      createdAt: now,
      authorUsername: input.username,
    }
    const nextHistory: Record<string, number> = {}
    for (const [u, ts] of Object.entries(data.lastPostByUser ?? {})) {
      if (now - ts < 60 * 60 * 1000) nextHistory[u] = ts
    }
    nextHistory[input.username] = now

    const entries = [...(data.entries ?? []), entry]
    const trimmed =
      entries.length > GUESTBOOK_STORE_LIMIT
        ? entries.slice(entries.length - GUESTBOOK_STORE_LIMIT)
        : entries

    await writeJsonAtomic(p.exploreGuestbook(), {
      nextSeq: seq + 1,
      entries: trimmed,
      lastPostByUser: nextHistory,
    } satisfies GuestbookFile)

    return projectEntry(entry, input.username, Boolean(input.isSiteAdmin))
  })
}

export async function eraseGuestbookEntry(input: {
  id: string
  actorUsername: string
  isSiteAdmin: boolean
}): Promise<{ ok: true }> {
  return withLock(p.exploreGuestbook(), async () => {
    const data = await readJson<GuestbookFile>(p.exploreGuestbook(), emptyFile())
    const found = (data.entries ?? []).find((entry) => entry.id === input.id)
    if (!found) throw new Error('not_found')
    if (!input.isSiteAdmin && found.authorUsername !== input.actorUsername) {
      throw new Error('forbidden')
    }
    const nextEntries = data.entries.filter((entry) => entry.id !== input.id)
    await writeJsonAtomic(p.exploreGuestbook(), {
      ...data,
      entries: nextEntries,
    })
    return { ok: true as const }
  })
}
