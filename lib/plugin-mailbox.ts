import crypto from 'node:crypto'
import { p } from './paths'
import { readJson, withLock, writeJsonAtomic } from './store'
import { loadUsers } from './users'

/**
 * Server-side isolated anonymous mailbox for community plugins.
 *
 * Privacy invariants enforced strictly on the server:
 *   - Every thread is scoped to a `(spaceId, pluginId)` pair and two real participants (`a`, `b`).
 *   - Callers can ONLY list, read, reply, recall, or hide threads where `viewer === a || viewer === b`.
 *   - Responses NEVER include the peer's real `username`, `displayName`, or `avatarColor` —
 *     only randomly generated anonymous aliases (`aliasA` / `aliasB`).
 *   - Random recipient selection runs on the server (always excluding the sender), so the
 *     client never learns who was picked.
 */

export const MAILBOX_BODY_MAX = 2000
export const MAILBOX_BATCH_MAX = 50
export const MAILBOX_THREADS_MAX = 2000
export const MAILBOX_MESSAGES_PER_THREAD_MAX = 500
export const MAILBOX_CUSTOM_PAPERS_MAX = 12

const SPACE_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const PLUGIN_ID_RE = /^cp-[a-f0-9]{12}$/
const HEX_COLOR_RE = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i

const ALLOWED_BORDERS = new Set(['none', 'solid', 'dashed', 'double', 'frame'] as const)
const ALLOWED_FONTS = new Set(['sans', 'serif', 'hand', 'mono'] as const)

const ALIAS_ADJ = [
  '折纸',
  '夜行',
  '风铃',
  '云端',
  '青柠',
  '雾蓝',
  '落日',
  '星尘',
  '松果',
  '琥珀',
  '潮汐',
  '晚风',
  '白露',
  '浮游',
  '银杏',
  '初雪',
]
const ALIAS_NOUN = [
  '信差',
  '猫头鹰',
  '纸鹤',
  '灯塔',
  '旅人',
  '邮票',
  '漂流瓶',
  '书签',
  '回声',
  '狐狸',
  '海鸥',
  '萤火',
  '琴键',
  '雪人',
  '鲸鱼',
  '微风',
]
const ALIAS_EMOJI = ['']

export interface MailboxAlias {
  name: string
  emoji: string
}

export interface MailboxPaper {
  id: string
  name: string
  bg1: string
  bg2?: string
  grad?: boolean
  ink: string
  border: 'none' | 'solid' | 'dashed' | 'double' | 'frame'
  ruled?: boolean
  font: 'sans' | 'serif' | 'hand' | 'mono'
  stamp?: string
}

export interface MailboxMessageRecord {
  id: string
  fromRole: 'a' | 'b'
  body: string
  paper?: MailboxPaper
  at: number
  recalled?: boolean
}

export interface MailboxThreadRecord {
  id: string
  /** Real sender username (NEVER returned to client). */
  a: string
  /** Real recipient username (NEVER returned to client). */
  b: string
  aliasA: MailboxAlias
  aliasB: MailboxAlias
  readA: number
  readB: number
  createdAt: number
  updatedAt: number
  hiddenBy: string[]
  messages: MailboxMessageRecord[]
}

interface MailboxFile {
  version: 1
  threads: MailboxThreadRecord[]
  /** Per-user private custom stationery presets keyed by username. */
  papersByUser: Record<string, MailboxPaper[]>
}

export interface MailboxMessageView {
  id: string
  from: 'me' | 'peer'
  body: string
  paper?: MailboxPaper
  at: number
  recalled: boolean
}

export interface MailboxThreadSummary {
  id: string
  role: 'a' | 'b'
  peerAlias: MailboxAlias
  selfAlias: MailboxAlias
  peerTags: string[]
  selfTags: string[]
  unread: boolean
  createdAt: number
  updatedAt: number
  messageCount: number
  lastMessage: MailboxMessageView | null
}

export interface MailboxThreadDetail extends MailboxThreadSummary {
  messages: MailboxMessageView[]
}

function assertIds(spaceId: string, pluginId: string): string {
  if (!SPACE_ID_RE.test(spaceId)) throw new Error('invalid_space_id')
  if (!PLUGIN_ID_RE.test(pluginId)) throw new Error('invalid_plugin_id')
  return p.spacePluginMailbox(spaceId, pluginId)
}

function randomId(bytes = 8): string {
  return crypto.randomBytes(bytes).toString('hex')
}

function makeAlias(): MailboxAlias {
  const adj = ALIAS_ADJ[crypto.randomInt(ALIAS_ADJ.length)]
  const noun = ALIAS_NOUN[crypto.randomInt(ALIAS_NOUN.length)]
  const emoji = ALIAS_EMOJI[crypto.randomInt(ALIAS_EMOJI.length)]
  const code = crypto.randomInt(1000, 10000)
  return { name: `${adj}${noun} #${code}`, emoji }
}

export function sanitizePaper(raw: unknown): MailboxPaper | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const r = raw as Record<string, unknown>
  const id = typeof r.id === 'string' && r.id.trim() ? r.id.trim().slice(0, 32) : `p_${randomId(4)}`
  const name = typeof r.name === 'string' && r.name.trim() ? r.name.trim().slice(0, 20) : '自定义信纸'
  const bg1 = typeof r.bg1 === 'string' && HEX_COLOR_RE.test(r.bg1.trim()) ? r.bg1.trim() : '#fffdf8'
  const bg2 = typeof r.bg2 === 'string' && HEX_COLOR_RE.test(r.bg2.trim()) ? r.bg2.trim() : bg1
  const ink = typeof r.ink === 'string' && HEX_COLOR_RE.test(r.ink.trim()) ? r.ink.trim() : '#27272a'
  const borderRaw = typeof r.border === 'string' ? r.border : 'none'
  const border = (ALLOWED_BORDERS.has(borderRaw as MailboxPaper['border'])
    ? borderRaw
    : 'none') as MailboxPaper['border']
  const fontRaw = typeof r.font === 'string' ? r.font : 'sans'
  const font = (ALLOWED_FONTS.has(fontRaw as MailboxPaper['font'])
    ? fontRaw
    : 'sans') as MailboxPaper['font']
  const stamp =
    typeof r.stamp === 'string' && r.stamp.trim() ? [...r.stamp.trim()].slice(0, 2).join('') : '笺'
  return {
    id,
    name,
    bg1,
    bg2,
    grad: Boolean(r.grad),
    ink,
    border,
    ruled: Boolean(r.ruled),
    font,
    stamp,
  }
}

function normalizeFile(raw: unknown): MailboxFile {
  const empty: MailboxFile = { version: 1, threads: [], papersByUser: Object.create(null) }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return empty
  const obj = raw as Record<string, unknown>
  const threads = Array.isArray(obj.threads) ? (obj.threads as MailboxThreadRecord[]) : []
  const papersByUser: Record<string, MailboxPaper[]> = Object.create(null)
  if (obj.papersByUser && typeof obj.papersByUser === 'object' && !Array.isArray(obj.papersByUser)) {
    for (const [u, list] of Object.entries(obj.papersByUser as Record<string, unknown>)) {
      if (u === '__proto__' || u === 'constructor' || u === 'prototype') continue
      if (Array.isArray(list)) {
        const clean = list
          .map((item) => sanitizePaper(item))
          .filter((item): item is MailboxPaper => Boolean(item))
          .slice(0, MAILBOX_CUSTOM_PAPERS_MAX)
        papersByUser[u] = clean
      }
    }
  }
  return { version: 1, threads, papersByUser }
}

async function load(file: string): Promise<MailboxFile> {
  return normalizeFile(await readJson<unknown>(file, { version: 1, threads: [], papersByUser: {} }))
}

async function save(file: string, data: MailboxFile): Promise<void> {
  await writeJsonAtomic(file, data)
}

function viewerRole(t: MailboxThreadRecord, viewer: string): 'a' | 'b' | null {
  if (t.a === viewer) return 'a'
  if (t.b === viewer) return 'b'
  return null
}

function isUnreadFor(t: MailboxThreadRecord, role: 'a' | 'b'): boolean {
  const otherRole = role === 'a' ? 'b' : 'a'
  const lastRead = role === 'a' ? t.readA : t.readB
  for (let i = t.messages.length - 1; i >= 0; i--) {
    const m = t.messages[i]
    if (m.fromRole === otherRole && !m.recalled) {
      return m.at > lastRead
    }
  }
  return false
}

function projectMessage(m: MailboxMessageRecord, role: 'a' | 'b'): MailboxMessageView {
  return {
    id: m.id,
    from: m.fromRole === role ? 'me' : 'peer',
    body: m.recalled ? '' : m.body,
    paper: m.paper,
    at: m.at,
    recalled: Boolean(m.recalled),
  }
}

async function loadUserTagsMap(): Promise<Map<string, string[]>> {
  const users = await loadUsers()
  const map = new Map<string, string[]>()
  for (const user of users) {
    if (Array.isArray(user.tags) && user.tags.length > 0) {
      map.set(user.username, user.tags)
    }
  }
  return map
}

function projectSummary(
  t: MailboxThreadRecord,
  role: 'a' | 'b',
  tagsByUser: Map<string, string[]>,
): MailboxThreadSummary {
  const last = t.messages.length > 0 ? projectMessage(t.messages[t.messages.length - 1], role) : null
  const peerUsername = role === 'a' ? t.b : t.a
  const selfUsername = role === 'a' ? t.a : t.b
  return {
    id: t.id,
    role,
    peerAlias: role === 'a' ? t.aliasB : t.aliasA,
    selfAlias: role === 'a' ? t.aliasA : t.aliasB,
    peerTags: tagsByUser.get(peerUsername) ?? [],
    selfTags: tagsByUser.get(selfUsername) ?? [],
    unread: isUnreadFor(t, role),
    createdAt: t.createdAt,
    updatedAt: t.updatedAt,
    messageCount: t.messages.length,
    lastMessage: last,
  }
}

function projectDetail(
  t: MailboxThreadRecord,
  role: 'a' | 'b',
  tagsByUser: Map<string, string[]>,
): MailboxThreadDetail {
  return {
    ...projectSummary(t, role, tagsByUser),
    messages: t.messages.map((m) => projectMessage(m, role)),
  }
}

function validateBody(body: unknown): string {
  if (typeof body !== 'string') throw new Error('empty_body')
  const trimmed = body.trim()
  if (!trimmed) throw new Error('empty_body')
  if ([...trimmed].length > MAILBOX_BODY_MAX) throw new Error('body_too_long')
  return trimmed
}

export async function sendAnonymousLetters(input: {
  spaceId: string
  pluginId: string
  sender: string
  mode: 'random1' | 'randomN' | 'pick'
  to?: string[]
  count?: number
  body: string
  paper?: unknown
  communityMemberUsernames: string[]
}): Promise<{ ok: true; count: number; threadIds: string[] }> {
  const file = assertIds(input.spaceId, input.pluginId)
  const body = validateBody(input.body)
  const paper = sanitizePaper(input.paper)

  const eligible = [...new Set(input.communityMemberUsernames.filter((u) => u && u !== input.sender))]
  if (eligible.length === 0) throw new Error('no_recipients')

  let targets: string[] = []
  if (input.mode === 'random1') {
    targets = [eligible[crypto.randomInt(eligible.length)]]
  } else if (input.mode === 'randomN') {
    const requested = Math.max(1, Math.min(MAILBOX_BATCH_MAX, Math.floor(input.count ?? 2)))
    const limit = Math.min(requested, eligible.length)
    const pool = eligible.slice()
    for (let i = pool.length - 1; i > 0; i--) {
      const j = crypto.randomInt(i + 1)
      const tmp = pool[i]
      pool[i] = pool[j]
      pool[j] = tmp
    }
    targets = pool.slice(0, limit)
  } else if (input.mode === 'pick') {
    const memberSet = new Set(eligible)
    const raw = Array.isArray(input.to) ? input.to : []
    targets = [...new Set(raw.filter((u) => typeof u === 'string' && memberSet.has(u)))]
    if (targets.length === 0) throw new Error('no_recipients')
    if (targets.length > MAILBOX_BATCH_MAX) throw new Error('too_many_recipients')
  } else {
    throw new Error('invalid_mode')
  }

  return withLock(file, async () => {
    const data = await load(file)
    const now = Date.now()
    const createdIds: string[] = []
    for (const recipient of targets) {
      const id = randomId(8)
      const thread: MailboxThreadRecord = {
        id,
        a: input.sender,
        b: recipient,
        aliasA: makeAlias(),
        aliasB: makeAlias(),
        readA: now,
        readB: 0,
        createdAt: now,
        updatedAt: now,
        hiddenBy: [],
        messages: [
          {
            id: randomId(6),
            fromRole: 'a',
            body,
            ...(paper ? { paper } : {}),
            at: now,
            recalled: false,
          },
        ],
      }
      data.threads.push(thread)
      createdIds.push(id)
    }
    if (data.threads.length > MAILBOX_THREADS_MAX) {
      data.threads.sort((x, y) => x.updatedAt - y.updatedAt)
      data.threads = data.threads.slice(data.threads.length - MAILBOX_THREADS_MAX)
    }
    await save(file, data)
    return { ok: true as const, count: createdIds.length, threadIds: createdIds }
  })
}

export async function listAnonymousThreads(input: {
  spaceId: string
  pluginId: string
  viewer: string
  box?: 'inbox' | 'sent' | 'all'
}): Promise<{ threads: MailboxThreadSummary[]; unreadCount: number }> {
  const file = assertIds(input.spaceId, input.pluginId)
  const [data, tagsByUser] = await Promise.all([load(file), loadUserTagsMap()])
  const box = input.box ?? 'all'

  let unreadCount = 0
  const matched: MailboxThreadSummary[] = []

  for (const t of data.threads) {
    const role = viewerRole(t, input.viewer)
    if (!role) continue
    if (Array.isArray(t.hiddenBy) && t.hiddenBy.includes(input.viewer)) continue

    if (isUnreadFor(t, role)) unreadCount += 1

    const include =
      box === 'all'
        ? true
        : box === 'sent'
          ? role === 'a'
          : role === 'b' || t.messages.some((m) => m.fromRole !== role)
    if (include) {
      matched.push(projectSummary(t, role, tagsByUser))
    }
  }

  matched.sort((x, y) => y.updatedAt - x.updatedAt)
  return { threads: matched, unreadCount }
}

export async function getAnonymousUnreadCount(input: {
  spaceId: string
  pluginId: string
  viewer: string
}): Promise<number> {
  const file = assertIds(input.spaceId, input.pluginId)
  const data = await load(file)
  let unreadCount = 0
  for (const t of data.threads) {
    const role = viewerRole(t, input.viewer)
    if (!role) continue
    if (Array.isArray(t.hiddenBy) && t.hiddenBy.includes(input.viewer)) continue
    if (isUnreadFor(t, role)) unreadCount += 1
  }
  return unreadCount
}

export async function getAnonymousThread(input: {
  spaceId: string
  pluginId: string
  viewer: string
  threadId: string
  markRead?: boolean
}): Promise<MailboxThreadDetail> {
  const file = assertIds(input.spaceId, input.pluginId)
  if (!input.markRead) {
    const [data, tagsByUser] = await Promise.all([load(file), loadUserTagsMap()])
    const thread = data.threads.find((t) => t.id === input.threadId)
    if (!thread) throw new Error('not_found')
    const role = viewerRole(thread, input.viewer)
    if (!role) throw new Error('not_found')
    return projectDetail(thread, role, tagsByUser)
  }

  return withLock(file, async () => {
    const [data, tagsByUser] = await Promise.all([load(file), loadUserTagsMap()])
    const thread = data.threads.find((t) => t.id === input.threadId)
    if (!thread) throw new Error('not_found')
    const role = viewerRole(thread, input.viewer)
    if (!role) throw new Error('not_found')

    const now = Date.now()
    let changed = false
    if (role === 'a' && thread.readA < thread.updatedAt) {
      thread.readA = Math.max(now, thread.updatedAt)
      changed = true
    } else if (role === 'b' && thread.readB < thread.updatedAt) {
      thread.readB = Math.max(now, thread.updatedAt)
      changed = true
    }
    if (changed) await save(file, data)
    return projectDetail(thread, role, tagsByUser)
  })
}

export async function replyAnonymousThread(input: {
  spaceId: string
  pluginId: string
  viewer: string
  threadId: string
  body: string
  paper?: unknown
}): Promise<MailboxThreadDetail> {
  const file = assertIds(input.spaceId, input.pluginId)
  const body = validateBody(input.body)
  const paper = sanitizePaper(input.paper)

  return withLock(file, async () => {
    const data = await load(file)
    const thread = data.threads.find((t) => t.id === input.threadId)
    if (!thread) throw new Error('not_found')
    const role = viewerRole(thread, input.viewer)
    if (!role) throw new Error('not_found')
    if (thread.messages.length >= MAILBOX_MESSAGES_PER_THREAD_MAX) {
      throw new Error('thread_full')
    }

    const now = Date.now()
    thread.messages.push({
      id: randomId(6),
      fromRole: role,
      body,
      ...(paper ? { paper } : {}),
      at: now,
      recalled: false,
    })
    thread.updatedAt = now
    if (role === 'a') thread.readA = now
    else thread.readB = now

    // Reveal the thread again for the peer if they previously hid it.
    const peerUsername = role === 'a' ? thread.b : thread.a
    thread.hiddenBy = (thread.hiddenBy ?? []).filter((u) => u !== peerUsername && u !== input.viewer)

    await save(file, data)
    const tagsByUser = await loadUserTagsMap()
    return projectDetail(thread, role, tagsByUser)
  })
}

export async function recallAnonymousMessage(input: {
  spaceId: string
  pluginId: string
  viewer: string
  threadId: string
  messageId: string
}): Promise<MailboxThreadDetail> {
  const file = assertIds(input.spaceId, input.pluginId)

  return withLock(file, async () => {
    const data = await load(file)
    const thread = data.threads.find((t) => t.id === input.threadId)
    if (!thread) throw new Error('not_found')
    const role = viewerRole(thread, input.viewer)
    if (!role) throw new Error('not_found')

    const msg = thread.messages.find((m) => m.id === input.messageId)
    if (!msg) throw new Error('not_found')
    if (msg.fromRole !== role) throw new Error('forbidden_recall')

    if (!msg.recalled) {
      msg.recalled = true
      msg.body = ''
      thread.updatedAt = Date.now()
      await save(file, data)
    }
    const tagsByUser = await loadUserTagsMap()
    return projectDetail(thread, role, tagsByUser)
  })
}

export async function hideAnonymousThread(input: {
  spaceId: string
  pluginId: string
  viewer: string
  threadId: string
}): Promise<{ ok: true }> {
  const file = assertIds(input.spaceId, input.pluginId)

  return withLock(file, async () => {
    const data = await load(file)
    const thread = data.threads.find((t) => t.id === input.threadId)
    if (!thread) throw new Error('not_found')
    const role = viewerRole(thread, input.viewer)
    if (!role) throw new Error('not_found')

    if (!Array.isArray(thread.hiddenBy)) thread.hiddenBy = []
    if (!thread.hiddenBy.includes(input.viewer)) {
      thread.hiddenBy.push(input.viewer)
      await save(file, data)
    }
    return { ok: true as const }
  })
}

export async function getCustomPapers(input: {
  spaceId: string
  pluginId: string
  viewer: string
}): Promise<MailboxPaper[]> {
  const file = assertIds(input.spaceId, input.pluginId)
  const data = await load(file)
  return data.papersByUser[input.viewer] ?? []
}

export async function saveCustomPapers(input: {
  spaceId: string
  pluginId: string
  viewer: string
  papers: unknown[]
}): Promise<MailboxPaper[]> {
  const file = assertIds(input.spaceId, input.pluginId)
  const clean = (Array.isArray(input.papers) ? input.papers : [])
    .map((item) => sanitizePaper(item))
    .filter((item): item is MailboxPaper => Boolean(item))
    .slice(0, MAILBOX_CUSTOM_PAPERS_MAX)

  return withLock(file, async () => {
    const data = await load(file)
    data.papersByUser[input.viewer] = clean
    await save(file, data)
    return clean
  })
}
