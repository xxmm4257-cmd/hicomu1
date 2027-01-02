import crypto from 'node:crypto'
import { id } from './ids'
import { p } from './paths'
import { appendJsonl, readJson, readJsonl, withLock, writeJsonAtomic, writeJsonlAtomic } from './store'
import { MESSAGE_RECALL_WINDOW_MS } from './chat'
import { getMembership, listHomes, loadMembers } from './communities'
import { listContacts } from './contacts'
import { areFriends, createFriendFromReveal, quoteExcerpt } from './dm'
import { loadAllPrefs } from './prefs'
import { findUser, loadUsers } from './users'
import type {
  AnonAlias,
  AnonMessage,
  AnonMessageView,
  AnonThreadDetail,
  AnonThreadRecord,
  AnonThreadView,
  Space,
  User,
} from './types'

type AnonIndexFile = { threads: AnonThreadRecord[] }

export const ANON_BODY_MAX = 2000
export const ANON_BATCH_MAX = 20
export const ANON_ACTIVE_WINDOW_MS = 7 * 24 * 60 * 60 * 1000
const ANON_ID_RE = /^[a-f0-9]{16,32}$/i

export const ANON_STARTERS: readonly string[] = [
  '这节信息课你在摸鱼还是赶作业？',
  '最近单曲循环最多的一首歌是什么？',
  '如果现在可以瞬移去一个地方，你想去哪？',
  '今天遇到一件最小但让你心情变好的事是什么？',
  '分享一个最近让你突然上头的小兴趣吧。',
  '晚上睡不着的时候，你通常都在想些什么？',
  '最近读过或看过哪部作品，觉得特别值得推荐？',
]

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

const ALIAS_COLORS = [
  '#5b84b1',
  '#b67f4d',
  '#5c8f78',
  '#8c6fa8',
  '#b06c7a',
  '#4e8a9c',
  '#8e7c58',
  '#6878a8',
]

function makeAlias(): AnonAlias {
  const adj = ALIAS_ADJ[crypto.randomInt(ALIAS_ADJ.length)]
  const noun = ALIAS_NOUN[crypto.randomInt(ALIAS_NOUN.length)]
  const color = ALIAS_COLORS[crypto.randomInt(ALIAS_COLORS.length)]
  const code = crypto.randomInt(1000, 10000)
  return { name: `${adj}${noun} #${code}`, color }
}

function randomThreadId(): string {
  return crypto.randomBytes(10).toString('hex')
}

function assertThreadId(threadId: string): void {
  if (!ANON_ID_RE.test(threadId)) throw new Error('not_found')
}

async function loadIndex(): Promise<AnonThreadRecord[]> {
  return (await readJson<AnonIndexFile>(p.anonDmIndex(), { threads: [] })).threads
}

async function saveIndex(threads: AnonThreadRecord[]): Promise<void> {
  await writeJsonAtomic(p.anonDmIndex(), { threads })
}

function roleOf(thread: AnonThreadRecord, viewer: string): 'a' | 'b' | null {
  if (thread.a === viewer) return 'a'
  if (thread.b === viewer) return 'b'
  return null
}

function unreadFor(thread: AnonThreadRecord, viewer: string, role: 'a' | 'b'): number {
  const since = thread.readAt?.[viewer] ?? 0
  if (thread.lastFromRole && thread.lastFromRole !== role && thread.lastMessageAt > since) {
    return 1
  }
  return 0
}

function projectThread(
  thread: AnonThreadRecord,
  viewer: string,
  role: 'a' | 'b',
  userByName: Map<string, User>,
  homeByOwner: Map<string, Space>,
): AnonThreadView {
  const peerUsername = role === 'a' ? thread.b : thread.a
  const selfUser = userByName.get(viewer) ?? null
  const peerUser = userByName.get(peerUsername) ?? null
  const revealed = thread.revealedAt !== null

  const peerTagRevealed = revealed || (role === 'a' ? thread.tagRevealB === 'revealed' : thread.tagRevealA === 'revealed')
  const selfTagRevealed = revealed || (role === 'a' ? thread.tagRevealA === 'revealed' : thread.tagRevealB === 'revealed')
  const selfRequestedPeerTags = !peerTagRevealed && (role === 'a' ? thread.tagRequestByA : thread.tagRequestByB)
  const peerRequestedSelfTags = !selfTagRevealed && (role === 'a' ? thread.tagRequestByB : thread.tagRequestByA)

  let friendRequestState: AnonThreadView['friendRequestState'] = 'none'
  if (revealed) {
    friendRequestState = 'revealed'
  } else if (thread.friendRequestBy === role) {
    friendRequestState = 'sent'
  } else if (thread.friendRequestBy && thread.friendRequestBy !== role) {
    friendRequestState = 'received'
  }

  const peerHome = homeByOwner.get(peerUsername)
  const revealedPeer =
    revealed && peerUser
      ? {
          username: peerUser.username,
          displayName: peerUser.displayName,
          avatarColor: peerUser.avatarColor,
          avatarImage: peerUser.avatarImage ?? null,
          homeSlug: peerHome?.slug ?? peerUser.username,
          dmThreadId: thread.revealedDmThreadId ?? '',
        }
      : null

  return {
    id: thread.id,
    role,
    source: thread.source,
    peerAlias: role === 'a' ? thread.aliasB : thread.aliasA,
    selfAlias: role === 'a' ? thread.aliasA : thread.aliasB,
    peerTags: peerTagRevealed ? (Array.isArray(peerUser?.tags) ? peerUser.tags : []) : null,
    peerTagRevealed,
    selfTags: Array.isArray(selfUser?.tags) ? selfUser.tags : [],
    selfTagRevealed,
    selfRequestedPeerTags,
    peerRequestedSelfTags,
    friendRequestState,
    revealedAt: thread.revealedAt,
    revealedPeer,
    unread: unreadFor(thread, viewer, role),
    createdAt: thread.createdAt,
    lastMessageAt: thread.lastMessageAt,
    lastBody: thread.lastBody ?? '',
    lastFrom: thread.lastFromRole ? (thread.lastFromRole === role ? 'me' : 'peer') : '',
  }
}

function projectMessage(message: AnonMessage, role: 'a' | 'b'): AnonMessageView {
  return {
    id: message.id,
    from: message.fromRole === role ? 'me' : 'peer',
    body: message.recalledAt ? '' : message.body,
    ts: message.ts,
    ...(message.recalledAt ? { recalledAt: message.recalledAt } : {}),
  }
}

function validateBody(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed) throw new Error('empty_message')
  if ([...trimmed].length > ANON_BODY_MAX) throw new Error('message_too_long')
  return trimmed
}

/**
 * Create one or more brand-new anonymous DM threads from a single letter.
 *
 * Always creates independent `anon:<randomId>` threads — even when the two users are
 * already friends or already share a real DM conversation — so anonymous conversations
 * stay completely separated from real-identity DMs.
 *
 * - `random`: restricts recipients to users active within the last 7 days
 *   (`now - lastSeenAt <= ANON_ACTIVE_WINDOW_MS`) who haven't opted out via
 *   `allowAnonLetters`. Supports `count` (1..ANON_BATCH_MAX) sampled without replacement.
 * - `pick`: sends to 1..ANON_BATCH_MAX selected contacts (friends or co-members of a
 *   shared community), skipping anyone who opted out of anonymous letters.
 * - `friend` / `doorstep`: targeted single-recipient modes.
 */
export async function createAnonThreads(input: {
  from: string
  mode: 'random' | 'doorstep' | 'friend' | 'pick' | 'temp_channel'
  body: string
  revealMyTags?: boolean
  /** Number of distinct recipients when `mode === 'random'` (1..ANON_BATCH_MAX). */
  count?: number
  /** Optional community id when `mode === 'random'` (must be a community `from` belongs to). */
  communitySpaceId?: string | null
  /** Target username when `mode === 'doorstep'`, `'friend'`, or `'temp_channel'`. */
  targetUsername?: string | null
  /** Target usernames when `mode === 'pick'` (friends or shared-community members). */
  targetUsernames?: string[] | null
  /** Optional explicit aliases (e.g. carried over from the ephemeral temp channel for continuity). */
  aliasA?: AnonAlias
  aliasB?: AnonAlias
  now?: number
}): Promise<AnonThreadDetail[]> {
  const body = validateBody(input.body)
  const now = input.now ?? Date.now()
  const sender = await findUser(input.from)
  if (!sender) throw new Error('user_not_found')

  const [allUsers, allPrefs] = await Promise.all([loadUsers(), loadAllPrefs()])
  const userByName = new Map(allUsers.map((u) => [u.username, u] as const))
  let recipientUsernames: string[] = []
  let originSpaceId: string | null = null

  if (input.mode === 'doorstep' || input.mode === 'friend' || input.mode === 'temp_channel') {
    const targetName = input.targetUsername?.trim() ?? ''
    if (!targetName) throw new Error('user_not_found')
    if (targetName === input.from) throw new Error('cannot_dm_self')
    const target = userByName.get(targetName)
    if (!target) throw new Error('user_not_found')
    if (input.mode === 'friend' && !(await areFriends(input.from, target.username))) {
      throw new Error('not_friends')
    }
    if (allPrefs[target.username]?.allowAnonLetters === false) {
      throw new Error('anon_disabled')
    }
    recipientUsernames = [target.username]
  } else if (input.mode === 'pick') {
    const rawList = Array.isArray(input.targetUsernames) ? input.targetUsernames : []
    const unique = [
      ...new Set(
        rawList
          .filter((u): u is string => typeof u === 'string')
          .map((u) => u.trim())
          .filter((u) => u.length > 0 && u !== input.from),
      ),
    ]
    if (unique.length === 0) throw new Error('no_recipients')
    if (unique.length > ANON_BATCH_MAX) throw new Error('too_many_recipients')

    const contacts = await listContacts(input.from)
    const allowedContacts = new Set<string>([
      ...contacts.friends.map((u) => u.username),
      ...contacts.communityMembers.map((u) => u.username),
    ])
    for (const targetName of unique) {
      if (!userByName.has(targetName) || !allowedContacts.has(targetName)) {
        throw new Error('forbidden_recipient')
      }
    }
    const enabled = unique.filter((u) => allPrefs[u]?.allowAnonLetters !== false)
    if (enabled.length === 0) throw new Error('anon_disabled')
    recipientUsernames = enabled
  } else {
    let allowedMembers: Set<string> | null = null
    if (input.communitySpaceId) {
      const membership = await getMembership(input.communitySpaceId, input.from)
      if (!membership) throw new Error('forbidden_community')
      const members = await loadMembers(input.communitySpaceId)
      allowedMembers = new Set(members.map((m) => m.username))
      originSpaceId = input.communitySpaceId
    }

    const cutoff = now - ANON_ACTIVE_WINDOW_MS
    const eligible = allUsers.filter((u) => {
      if (u.username === input.from) return false
      if (allowedMembers && !allowedMembers.has(u.username)) return false
      if (allPrefs[u.username]?.allowAnonLetters === false) return false
      return typeof u.lastSeenAt === 'number' && u.lastSeenAt >= cutoff
    })
    if (eligible.length === 0) throw new Error('no_active_recipients')

    const requestedRaw = typeof input.count === 'number' && Number.isFinite(input.count) ? Math.floor(input.count) : 1
    const requested = Math.max(1, Math.min(ANON_BATCH_MAX, requestedRaw))
    const limit = Math.min(requested, eligible.length)
    const pool = eligible.slice()
    for (let i = pool.length - 1; i > 0; i--) {
      const j = crypto.randomInt(i + 1)
      const tmp = pool[i]
      pool[i] = pool[j]
      pool[j] = tmp
    }
    recipientUsernames = pool.slice(0, limit).map((u) => u.username)
  }

  const preview = quoteExcerpt(body)
  const created: Array<{ record: AnonThreadRecord; firstMessage: AnonMessage }> = recipientUsernames.map(
    (recipientUsername) => {
      const threadId = randomThreadId()
      const firstMessage: AnonMessage = {
        id: id(),
        fromRole: 'a',
        body,
        ts: now,
      }
      const record: AnonThreadRecord = {
        id: threadId,
        a: input.from,
        b: recipientUsername,
        aliasA: input.aliasA ?? makeAlias(),
        aliasB: input.aliasB ?? makeAlias(),
        source: input.mode,
        originSpaceId,
        tagRevealA: input.revealMyTags ? 'revealed' : 'hidden',
        tagRevealB: 'hidden',
        tagRequestByA: false,
        tagRequestByB: false,
        friendRequestBy: null,
        revealedAt: null,
        revealedDmThreadId: null,
        readAt: { [input.from]: now },
        hiddenBy: [],
        createdAt: now,
        lastMessageAt: now,
        lastBody: preview,
        lastFromRole: 'a',
      }
      return { record, firstMessage }
    },
  )

  await withLock(p.anonDmIndex(), async () => {
    const threads = await loadIndex()
    for (const entry of created) {
      threads.push(entry.record)
    }
    await saveIndex(threads)
  })
  await Promise.all(
    created.map((entry) => appendJsonl(p.anonDmThread(entry.record.id), entry.firstMessage)),
  )

  const homes = await listHomes()
  const homeByOwner = new Map(homes.map((h) => [h.ownerUsername, h] as const))
  return created.map((entry) => ({
    ...projectThread(entry.record, input.from, 'a', userByName, homeByOwner),
    messages: [projectMessage(entry.firstMessage, 'a')],
  }))
}

/** Single-thread convenience wrapper around `createAnonThreads`. */
export async function createAnonThread(input: {
  from: string
  mode: 'random' | 'doorstep' | 'friend'
  body: string
  revealMyTags?: boolean
  /** Optional community id when `mode === 'random'` (must be a community `from` belongs to). */
  communitySpaceId?: string | null
  /** Target username when `mode === 'doorstep'` or `mode === 'friend'`. */
  targetUsername?: string | null
  now?: number
}): Promise<AnonThreadDetail> {
  const [thread] = await createAnonThreads(input)
  return thread
}

export async function listAnonThreads(viewer: string): Promise<AnonThreadView[]> {
  const [threads, users, homes] = await Promise.all([loadIndex(), loadUsers(), listHomes()])
  const userByName = new Map(users.map((u) => [u.username, u] as const))
  const homeByOwner = new Map(homes.map((h) => [h.ownerUsername, h] as const))
  const out: AnonThreadView[] = []

  for (const thread of threads) {
    const role = roleOf(thread, viewer)
    if (!role) continue
    if (Array.isArray(thread.hiddenBy) && thread.hiddenBy.includes(viewer)) continue
    out.push(projectThread(thread, viewer, role, userByName, homeByOwner))
  }

  out.sort((left, right) => right.lastMessageAt - left.lastMessageAt)
  return out
}

export async function getAnonThread(input: {
  threadId: string
  viewer: string
  markRead?: boolean
  now?: number
}): Promise<AnonThreadDetail> {
  assertThreadId(input.threadId)
  const now = input.now ?? Date.now()

  let record: AnonThreadRecord | undefined
  if (input.markRead) {
    record = await withLock(p.anonDmIndex(), async () => {
      const threads = await loadIndex()
      const found = threads.find((t) => t.id === input.threadId)
      if (!found || !roleOf(found, input.viewer)) return undefined
      const prevRead = found.readAt?.[input.viewer] ?? 0
      const nextRead = Math.max(now, found.lastMessageAt)
      if (nextRead > prevRead) {
        found.readAt = { ...(found.readAt ?? {}), [input.viewer]: nextRead }
        await saveIndex(threads)
      }
      return found
    })
  } else {
    const threads = await loadIndex()
    record = threads.find((t) => t.id === input.threadId)
  }

  if (!record) throw new Error('not_found')
  const role = roleOf(record, input.viewer)
  if (!role) throw new Error('not_found')

  const [messages, users, homes] = await Promise.all([
    readJsonl<AnonMessage>(p.anonDmThread(record.id)),
    loadUsers(),
    listHomes(),
  ])
  const userByName = new Map(users.map((u) => [u.username, u] as const))
  const homeByOwner = new Map(homes.map((h) => [h.ownerUsername, h] as const))

  return {
    ...projectThread(record, input.viewer, role, userByName, homeByOwner),
    messages: messages.map((m) => projectMessage(m, role)),
  }
}

export async function sendAnonMessage(input: {
  threadId: string
  viewer: string
  body: string
  now?: number
}): Promise<{ message: AnonMessageView; thread: AnonThreadView }> {
  assertThreadId(input.threadId)
  const body = validateBody(input.body)
  const now = input.now ?? Date.now()
  const preview = quoteExcerpt(body)

  const updated = await withLock(p.anonDmIndex(), async () => {
    const threads = await loadIndex()
    const thread = threads.find((t) => t.id === input.threadId)
    if (!thread) throw new Error('not_found')
    const role = roleOf(thread, input.viewer)
    if (!role) throw new Error('not_found')

    const msg: AnonMessage = { id: id(), fromRole: role, body, ts: now }
    thread.lastMessageAt = now
    thread.lastBody = preview
    thread.lastFromRole = role
    thread.readAt = { ...(thread.readAt ?? {}), [input.viewer]: now }
    // Re-surface for both sides if either previously hid the thread.
    thread.hiddenBy = []
    await saveIndex(threads)
    await appendJsonl(p.anonDmThread(thread.id), msg)
    return { thread, role, msg }
  })

  const [users, homes] = await Promise.all([loadUsers(), listHomes()])
  const userByName = new Map(users.map((u) => [u.username, u] as const))
  const homeByOwner = new Map(homes.map((h) => [h.ownerUsername, h] as const))
  return {
    message: projectMessage(updated.msg, updated.role),
    thread: projectThread(updated.thread, input.viewer, updated.role, userByName, homeByOwner),
  }
}

export async function recallAnonMessage(input: {
  threadId: string
  viewer: string
  messageId: string
  now?: number
}): Promise<AnonThreadDetail> {
  assertThreadId(input.threadId)
  const now = input.now ?? Date.now()
  const threads = await loadIndex()
  const existing = threads.find((t) => t.id === input.threadId)
  if (!existing) throw new Error('not_found')
  const role = roleOf(existing, input.viewer)
  if (!role) throw new Error('not_found')

  const file = p.anonDmThread(input.threadId)
  const recallResult = await withLock(file, async () => {
    const messages = await readJsonl<AnonMessage>(file)
    const idx = messages.findIndex((m) => m.id === input.messageId)
    if (idx === -1) throw new Error('message_not_found')
    const target = messages[idx]
    if (target.fromRole !== role) throw new Error('forbidden')
    if (target.recalledAt) return { isLast: false, ts: target.ts }
    if (now - target.ts > MESSAGE_RECALL_WINDOW_MS) throw new Error('recall_expired')

    messages[idx] = { ...target, body: '', recalledAt: now }
    await writeJsonlAtomic(file, messages)
    return { isLast: idx === messages.length - 1, ts: target.ts }
  })

  if (recallResult.isLast) {
    await withLock(p.anonDmIndex(), async () => {
      const list = await loadIndex()
      const found = list.find((t) => t.id === input.threadId)
      if (found && found.lastMessageAt === recallResult.ts) {
        found.lastBody = '撤回了一条匿名消息'
        await saveIndex(list)
      }
    })
  }

  return getAnonThread({ threadId: input.threadId, viewer: input.viewer })
}

export async function setAnonTagReveal(input: {
  threadId: string
  viewer: string
  revealed: boolean
}): Promise<AnonThreadDetail> {
  assertThreadId(input.threadId)
  await withLock(p.anonDmIndex(), async () => {
    const threads = await loadIndex()
    const thread = threads.find((t) => t.id === input.threadId)
    if (!thread) throw new Error('not_found')
    const role = roleOf(thread, input.viewer)
    if (!role) throw new Error('not_found')

    if (role === 'a') {
      thread.tagRevealA = input.revealed ? 'revealed' : 'hidden'
      if (input.revealed) thread.tagRequestByB = false
    } else {
      thread.tagRevealB = input.revealed ? 'revealed' : 'hidden'
      if (input.revealed) thread.tagRequestByA = false
    }
    await saveIndex(threads)
  })
  return getAnonThread({ threadId: input.threadId, viewer: input.viewer })
}

export async function requestAnonTagReveal(input: {
  threadId: string
  viewer: string
}): Promise<AnonThreadDetail> {
  assertThreadId(input.threadId)
  await withLock(p.anonDmIndex(), async () => {
    const threads = await loadIndex()
    const thread = threads.find((t) => t.id === input.threadId)
    if (!thread) throw new Error('not_found')
    const role = roleOf(thread, input.viewer)
    if (!role) throw new Error('not_found')
    if (thread.revealedAt !== null) return

    if (role === 'a' && thread.tagRevealB !== 'revealed') {
      thread.tagRequestByA = true
    } else if (role === 'b' && thread.tagRevealA !== 'revealed') {
      thread.tagRequestByB = true
    }
    await saveIndex(threads)
  })
  return getAnonThread({ threadId: input.threadId, viewer: input.viewer })
}

export async function dismissAnonTagRequest(input: {
  threadId: string
  viewer: string
}): Promise<AnonThreadDetail> {
  assertThreadId(input.threadId)
  await withLock(p.anonDmIndex(), async () => {
    const threads = await loadIndex()
    const thread = threads.find((t) => t.id === input.threadId)
    if (!thread) throw new Error('not_found')
    const role = roleOf(thread, input.viewer)
    if (!role) throw new Error('not_found')

    if (role === 'a') thread.tagRequestByB = false
    else thread.tagRequestByA = false
    await saveIndex(threads)
  })
  return getAnonThread({ threadId: input.threadId, viewer: input.viewer })
}

export async function requestAnonFriend(input: {
  threadId: string
  viewer: string
  now?: number
}): Promise<AnonThreadDetail> {
  assertThreadId(input.threadId)
  const now = input.now ?? Date.now()

  const pairToReveal = await withLock<[string, string] | null>(p.anonDmIndex(), async () => {
    const threads = await loadIndex()
    const thread = threads.find((t) => t.id === input.threadId)
    if (!thread) throw new Error('not_found')
    const role = roleOf(thread, input.viewer)
    if (!role) throw new Error('not_found')
    if (thread.revealedAt !== null) return null

    let revealedPair: [string, string] | null = null
    // If the other side already sent a friend request, requesting back completes the reveal.
    if (thread.friendRequestBy && thread.friendRequestBy !== role) {
      thread.friendRequestBy = null
      thread.revealedAt = now
      thread.tagRevealA = 'revealed'
      thread.tagRevealB = 'revealed'
      thread.tagRequestByA = false
      thread.tagRequestByB = false
      revealedPair = [thread.a, thread.b]
    } else {
      thread.friendRequestBy = role
    }
    await saveIndex(threads)
    return revealedPair
  })

  if (pairToReveal) {
    const [u1, u2] = pairToReveal
    const { threadId: dmThreadId } = await createFriendFromReveal(u1, u2)
    await withLock(p.anonDmIndex(), async () => {
      const threads = await loadIndex()
      const thread = threads.find((t) => t.id === input.threadId)
      if (thread) {
        thread.revealedDmThreadId = dmThreadId
        await saveIndex(threads)
      }
    })
  }

  return getAnonThread({ threadId: input.threadId, viewer: input.viewer })
}

export async function respondAnonFriend(input: {
  threadId: string
  viewer: string
  accept: boolean
  now?: number
}): Promise<AnonThreadDetail> {
  assertThreadId(input.threadId)
  const now = input.now ?? Date.now()

  const pairToReveal = await withLock<[string, string] | null>(p.anonDmIndex(), async () => {
    const threads = await loadIndex()
    const thread = threads.find((t) => t.id === input.threadId)
    if (!thread) throw new Error('not_found')
    const role = roleOf(thread, input.viewer)
    if (!role) throw new Error('not_found')
    if (thread.revealedAt !== null) return null
    if (!thread.friendRequestBy || thread.friendRequestBy === role) return null

    let revealedPair: [string, string] | null = null
    thread.friendRequestBy = null
    if (input.accept) {
      thread.revealedAt = now
      thread.tagRevealA = 'revealed'
      thread.tagRevealB = 'revealed'
      thread.tagRequestByA = false
      thread.tagRequestByB = false
      revealedPair = [thread.a, thread.b]
    }
    await saveIndex(threads)
    return revealedPair
  })

  if (pairToReveal) {
    const [u1, u2] = pairToReveal
    const { threadId: dmThreadId } = await createFriendFromReveal(u1, u2)
    await withLock(p.anonDmIndex(), async () => {
      const threads = await loadIndex()
      const thread = threads.find((t) => t.id === input.threadId)
      if (thread) {
        thread.revealedDmThreadId = dmThreadId
        await saveIndex(threads)
      }
    })
  }

  return getAnonThread({ threadId: input.threadId, viewer: input.viewer })
}

export async function hideAnonThread(input: {
  threadId: string
  viewer: string
}): Promise<{ ok: true }> {
  assertThreadId(input.threadId)
  await withLock(p.anonDmIndex(), async () => {
    const threads = await loadIndex()
    const thread = threads.find((t) => t.id === input.threadId)
    if (!thread) throw new Error('not_found')
    const role = roleOf(thread, input.viewer)
    if (!role) throw new Error('not_found')
    const hidden = new Set(thread.hiddenBy ?? [])
    hidden.add(input.viewer)
    thread.hiddenBy = [...hidden]
    await saveIndex(threads)
  })
  return { ok: true }
}
