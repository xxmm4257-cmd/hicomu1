import crypto from 'node:crypto'
import { createAnonThreads } from './anon-dm'
import { getOnlineUsernames, markUserOnline, resetOnlinePresenceForTests } from './online-presence'
import { p } from './paths'
import { readJson, withLock, writeJsonAtomic } from './store'
import { normalizeUserTag, sanitizeUserTags, USER_TAGS_MAX } from './user-tags'
import { findUser, updateProfile } from './users'
import type { AnonThreadDetail, User } from './types'
import {
  TEMP_DIM_THRESHOLD_MS,
  TEMP_LEAVE_GRACE_MS,
  TEMP_MAX_MESSAGES,
  TEMP_MSG_COOLDOWN_MS,
  TEMP_MSG_MAX_LEN,
  TEMP_SILENCE_TIMEOUT_MS,
  TEMP_TAG_POOL_MAX,
  TEMP_WORN_TAGS_MAX,
  type TempChannelSnapshot,
  type TempGlowLamp,
  type TempGlowLevel,
  type TempGlowSummary,
  type TempMessageView,
  type TempParticipantView,
} from './temp-channel-shared'

export {
  TEMP_DIM_THRESHOLD_MS,
  TEMP_LEAVE_GRACE_MS,
  TEMP_MAX_MESSAGES,
  TEMP_MSG_COOLDOWN_MS,
  TEMP_MSG_MAX_LEN,
  TEMP_SILENCE_TIMEOUT_MS,
  TEMP_TAG_POOL_MAX,
  TEMP_WORN_TAGS_MAX,
  type TempChannelSnapshot,
  type TempGlowLamp,
  type TempGlowLevel,
  type TempGlowSummary,
  type TempMessageView,
  type TempParticipantView,
}

export type TempChannelEvent =
  | { type: 'presence' }
  | { type: 'message'; message: InternalTempMessage }
  | { type: 'extinguished'; roundId: string; emberTags: string[] }

interface TempTagEntry {
  text: string
  createdAt: number
  lastUsedAt: number
  useCount: number
}

interface TempChannelPersist {
  version: 1
  emberTags: string[]
  lastExtinguishedAt: number | null
  tags: TempTagEntry[]
}

interface InternalParticipant {
  ephemeralId: string
  username: string
  alias: string
  hue: number
  tags: string[]
  joinedAt: number
  lastSeenAt: number
  activeStreams: number
  lastMessageSentAt: number
  newTagTimestamps: number[]
}

interface InternalTempMessage {
  id: string
  ephemeralId: string
  username: string
  alias: string
  hue: number
  tags: string[]
  body: string
  createdAt: number
}

interface TempChannelRound {
  roundId: string
  startedAt: number
  lastMessageAt: number | null
  messages: InternalTempMessage[]
  participants: Map<string, InternalParticipant>
  byEphemeralId: Map<string, string>
  usedTags: Map<string, number>
}

interface TempChannelRuntime {
  round: TempChannelRound
  listeners: Set<(event: TempChannelEvent) => void>
  cleanupTimer: ReturnType<typeof setInterval> | null
}

const ALIAS_PREFIX = [
  '雾蓝',
  '微光',
  '夜航',
  '窗边',
  '晚风',
  '浅海',
  '松影',
  '月色',
  '星尘',
  '潮汐',
  '白露',
  '灯影',
]

const ALIAS_SUFFIX = [
  '过客',
  '听风',
  '灯火',
  '旅人',
  '折纸',
  '回声',
  '云雀',
  '书签',
  '浮光',
  '栖鸟',
  '星船',
  '留白',
]

const LAMP_HUES = [212, 198, 224, 38, 174]

function newRound(now = Date.now()): TempChannelRound {
  return {
    roundId: `r-${crypto.randomBytes(6).toString('hex')}`,
    startedAt: now,
    lastMessageAt: null,
    messages: [],
    participants: new Map(),
    byEphemeralId: new Map(),
    usedTags: new Map(),
  }
}

function makeEphemeralAlias(existingAliases: Set<string>): string {
  for (let i = 0; i < 12; i++) {
    const a = ALIAS_PREFIX[crypto.randomInt(ALIAS_PREFIX.length)]
    const b = ALIAS_SUFFIX[crypto.randomInt(ALIAS_SUFFIX.length)]
    const candidate = `${a}${b}`
    if (!existingAliases.has(candidate)) return candidate
  }
  const a = ALIAS_PREFIX[crypto.randomInt(ALIAS_PREFIX.length)]
  const b = ALIAS_SUFFIX[crypto.randomInt(ALIAS_SUFFIX.length)]
  return `${a}${b} #${crypto.randomInt(10, 99)}`
}

function silenceTimeoutMs(): number {
  const envVal = Number(process.env.HICOMU_TEMP_SILENCE_MS)
  if (Number.isFinite(envVal) && envVal >= 5_000) return envVal
  return TEMP_SILENCE_TIMEOUT_MS
}

function getRuntime(): TempChannelRuntime {
  const g = globalThis as typeof globalThis & { __hicomuTempChannel?: TempChannelRuntime }
  if (!g.__hicomuTempChannel) {
    g.__hicomuTempChannel = {
      round: newRound(),
      listeners: new Set(),
      cleanupTimer: null,
    }
    // Lightweight periodic sweep so silence extinguishes even if nobody sends a new request.
    const timer = setInterval(() => {
      void extinguishIfSilent(Date.now())
    }, 30_000)
    if (typeof timer.unref === 'function') timer.unref()
    g.__hicomuTempChannel.cleanupTimer = timer
  }
  return g.__hicomuTempChannel
}

/** Test helper: clears in-memory round state cleanly between test cases. */
export function resetTempChannelForTests(now = Date.now()): void {
  const rt = getRuntime()
  rt.round = newRound(now)
  rt.listeners.clear()
  resetOnlinePresenceForTests()
}

function broadcast(event: TempChannelEvent): void {
  const rt = getRuntime()
  for (const fn of rt.listeners) {
    try {
      fn(event)
    } catch {
      // Ignore dead listener errors; stream cancel removes them.
    }
  }
}

async function readPersist(): Promise<TempChannelPersist> {
  const raw = await readJson<TempChannelPersist>(p.tempChannel(), {
    version: 1,
    emberTags: [],
    lastExtinguishedAt: null,
    tags: [],
  })
  return {
    version: 1,
    emberTags: Array.isArray(raw.emberTags)
      ? raw.emberTags.filter((t): t is string => typeof t === 'string').slice(0, 2)
      : [],
    lastExtinguishedAt: typeof raw.lastExtinguishedAt === 'number' ? raw.lastExtinguishedAt : null,
    tags: Array.isArray(raw.tags) ? raw.tags : [],
  }
}

function pruneStaleParticipants(now: number): boolean {
  const { round } = getRuntime()
  let changed = false
  for (const [username, part] of round.participants.entries()) {
    if (part.activeStreams <= 0 && now - part.lastSeenAt > TEMP_LEAVE_GRACE_MS) {
      round.participants.delete(username)
      round.byEphemeralId.delete(part.ephemeralId)
      changed = true
    }
  }
  return changed
}

function pickEmberTagsFromRound(round: TempChannelRound): string[] {
  const entries = [...round.usedTags.entries()].filter(([tag]) => Boolean(tag.trim()))
  if (entries.length === 0) return []
  entries.sort((a, b) => b[1] - a[1])
  // Take top up to 4 candidates and sample 1–2 so embers feel organic.
  const top = entries.slice(0, 4).map(([tag]) => tag)
  if (top.length <= 2) return top
  const count = 2
  const chosen: string[] = []
  const pool = top.slice()
  while (chosen.length < count && pool.length > 0) {
    const idx = crypto.randomInt(pool.length)
    chosen.push(pool.splice(idx, 1)[0])
  }
  return chosen
}

/**
 * Checks whether the current round has been silent for >= TEMP_SILENCE_TIMEOUT_MS since
 * its last message. If so, extracts 1–2 ember tags into `data/temp-channel.json`, wipes
 * all messages and ephemeral identities in memory, starts a fresh round, and notifies
 * connected SSE clients.
 */
export async function extinguishIfSilent(now = Date.now()): Promise<boolean> {
  const rt = getRuntime()
  const { round } = rt
  const timeout = silenceTimeoutMs()

  const pruned = pruneStaleParticipants(now)

  if (round.messages.length > 0 && round.lastMessageAt !== null && now - round.lastMessageAt >= timeout) {
    const emberTags = pickEmberTagsFromRound(round)
    const file = p.tempChannel()
    await withLock(file, async () => {
      const store = await readPersist()
      if (emberTags.length > 0) {
        store.emberTags = emberTags
      }
      store.lastExtinguishedAt = now
      await writeJsonAtomic(file, store)
    })

    // Wipe messages and ephemeral identities completely; re-seat still-connected streams with fresh identities.
    const stillConnected: Array<{ username: string; activeStreams: number; tags: string[] }> = []
    for (const part of round.participants.values()) {
      if (part.activeStreams > 0) {
        stillConnected.push({
          username: part.username,
          activeStreams: part.activeStreams,
          tags: part.tags.slice(0, TEMP_WORN_TAGS_MAX),
        })
      }
    }

    const fresh = newRound(now)
    const usedAliases = new Set<string>()
    for (const conn of stillConnected) {
      const ephemeralId = `tc-${crypto.randomBytes(4).toString('hex')}`
      const alias = makeEphemeralAlias(usedAliases)
      usedAliases.add(alias)
      const hue = LAMP_HUES[crypto.randomInt(LAMP_HUES.length)]
      fresh.participants.set(conn.username, {
        ephemeralId,
        username: conn.username,
        alias,
        hue,
        tags: conn.tags,
        joinedAt: now,
        lastSeenAt: now,
        activeStreams: conn.activeStreams,
        lastMessageSentAt: 0,
        newTagTimestamps: [],
      })
      fresh.byEphemeralId.set(ephemeralId, conn.username)
      for (const t of conn.tags) {
        fresh.usedTags.set(t, (fresh.usedTags.get(t) ?? 0) + 1)
      }
    }

    rt.round = fresh
    broadcast({ type: 'extinguished', roundId: fresh.roundId, emberTags })
    return true
  }

  if (pruned) {
    broadcast({ type: 'presence' })
  }
  return false
}

function activeParticipantsOf(round: TempChannelRound, now: number): InternalParticipant[] {
  const list: InternalParticipant[] = []
  for (const part of round.participants.values()) {
    if (part.activeStreams > 0 || now - part.lastSeenAt <= TEMP_LEAVE_GRACE_MS) {
      list.push(part)
    }
  }
  return list
}

function isDimming(round: TempChannelRound, now: number): boolean {
  if (round.messages.length === 0 || round.lastMessageAt === null) return false
  const timeout = silenceTimeoutMs()
  const dimAt = Math.min(TEMP_DIM_THRESHOLD_MS, Math.floor(timeout * 0.66))
  return now - round.lastMessageAt >= dimAt
}

function ensureParticipant(user: Pick<User, 'username' | 'tags'>, now: number): InternalParticipant {
  const { round } = getRuntime()
  const existing = round.participants.get(user.username)
  if (existing) {
    existing.lastSeenAt = now
    return existing
  }

  const usedAliases = new Set([...round.participants.values()].map((p) => p.alias))
  const ephemeralId = `tc-${crypto.randomBytes(4).toString('hex')}`
  const alias = makeEphemeralAlias(usedAliases)
  const hue = LAMP_HUES[crypto.randomInt(LAMP_HUES.length)]

  // Automatically inherit the user's own personal tags (up to 2) so established users have zero friction.
  const initialTags = Array.isArray(user.tags)
    ? sanitizeUserTags(user.tags).slice(0, TEMP_WORN_TAGS_MAX)
    : []

  const participant: InternalParticipant = {
    ephemeralId,
    username: user.username,
    alias,
    hue,
    tags: initialTags,
    joinedAt: now,
    lastSeenAt: now,
    activeStreams: 0,
    lastMessageSentAt: 0,
    newTagTimestamps: [],
  }
  round.participants.set(user.username, participant)
  round.byEphemeralId.set(ephemeralId, user.username)
  for (const tag of initialTags) {
    round.usedTags.set(tag, (round.usedTags.get(tag) ?? 0) + 1)
  }
  return participant
}

function projectParticipant(part: InternalParticipant, viewerUsername: string): TempParticipantView {
  return {
    ephemeralId: part.ephemeralId,
    alias: part.alias,
    hue: part.hue,
    tags: part.tags.slice(0, TEMP_WORN_TAGS_MAX),
    isSelf: part.username === viewerUsername,
  }
}

export function projectTempMessage(msg: InternalTempMessage, viewerUsername: string): TempMessageView {
  return {
    id: msg.id,
    ephemeralId: msg.ephemeralId,
    alias: msg.alias,
    hue: msg.hue,
    tags: msg.tags,
    body: msg.body,
    createdAt: msg.createdAt,
    isSelf: msg.username === viewerUsername,
  }
}

function buildUnifiedLamps(round: TempChannelRound, now: number): {
  level: TempGlowLevel
  lamps: TempGlowLamp[]
} {
  const onlineSet = getOnlineUsernames(now)
  const activeParts = activeParticipantsOf(round, now)
  for (const part of activeParts) {
    onlineSet.add(part.username)
  }
  const totalOnline = onlineSet.size

  let level: TempGlowLevel = 'ember'
  if (totalOnline === 0) level = 'ember'
  else if (totalOnline === 1) level = 'soft'
  else if (totalOnline <= 3) level = 'warm'
  else level = 'alive'

  // 1 dim lamp when nobody is online; otherwise 1 bright lamp per online person (capped at 6).
  const lampCount = totalOnline === 0 ? 1 : Math.min(6, totalOnline)
  const lamps: TempGlowLamp[] = []
  for (let i = 0; i < lampCount; i++) {
    const sourceHue = activeParts[i]?.hue ?? LAMP_HUES[i % LAMP_HUES.length]
    const baseBrightness = totalOnline === 0 ? 0.28 : 0.88
    const variance = i % 2 === 0 ? 0 : -0.08
    lamps.push({
      id: `lamp-${i}`,
      hue: sourceHue,
      brightness: Number(Math.max(0.26, Math.min(1, baseBrightness + variance)).toFixed(2)),
      durationSec: Number((4.4 + i * 0.7).toFixed(2)),
      delaySec: Number((i * 0.85).toFixed(2)),
    })
  }
  return { level, lamps }
}

/**
 * Returns the number-free glowing lamp visual summary shared by Explore, Messages inbox,
 * and inside the Temp Channel. Reflects unified site-wide online presence so lamp counts
 * never drop or dim when stepping inside the channel.
 */
export async function getTempChannelGlow(now = Date.now()): Promise<TempGlowSummary> {
  await extinguishIfSilent(now)
  const { round } = getRuntime()
  const persist = await readPersist()
  const hasActiveTalk = round.messages.length > 0
  const dimming = isDimming(round, now)
  const { level, lamps } = buildUnifiedLamps(round, now)

  const activeTags = hasActiveTalk ? [...round.usedTags.keys()].slice(0, 2) : []
  const emberTags = activeTags.length > 0 ? activeTags : persist.emberTags.slice(0, 2)

  return {
    level,
    lamps,
    emberTags,
    hasActiveTalk,
    dimming,
  }
}

export async function buildTempChannelSnapshot(
  user: Pick<User, 'username' | 'tags'>,
  now = Date.now(),
): Promise<TempChannelSnapshot> {
  await extinguishIfSilent(now)
  markUserOnline(user.username, now)
  const { round } = getRuntime()
  const self = ensureParticipant(user, now)
  const persist = await readPersist()
  const active = activeParticipantsOf(round, now)
  const { lamps } = buildUnifiedLamps(round, now)

  return {
    roundId: round.roundId,
    self: projectParticipant(self, user.username),
    participants: active.map((part) => projectParticipant(part, user.username)),
    messages: round.messages.map((m) => projectTempMessage(m, user.username)),
    emberTags: persist.emberTags.slice(0, 2),
    lamps,
    dimming: isDimming(round, now),
    lastMessageAt: round.lastMessageAt,
  }
}

/**
 * Joins the SSE stream for the ephemeral channel. Returns initial snapshot, an event
 * subscription, and a cleanup callback that triggers a grace-period leave broadcast.
 */
export async function connectTempChannelStream(
  user: Pick<User, 'username' | 'tags'>,
  onEvent: (event: TempChannelEvent) => void,
  now = Date.now(),
): Promise<{ snapshot: TempChannelSnapshot; disconnect: () => void }> {
  await extinguishIfSilent(now)
  const rt = getRuntime()
  const self = ensureParticipant(user, now)
  self.activeStreams += 1
  self.lastSeenAt = now

  rt.listeners.add(onEvent)
  const snapshot = await buildTempChannelSnapshot(user, now)
  broadcast({ type: 'presence' })

  let closed = false
  const disconnect = () => {
    if (closed) return
    closed = true
    rt.listeners.delete(onEvent)
    const current = rt.round.participants.get(user.username)
    if (current) {
      current.activeStreams = Math.max(0, current.activeStreams - 1)
      current.lastSeenAt = Date.now()
      if (current.activeStreams === 0) {
        const timer = setTimeout(() => {
          if (pruneStaleParticipants(Date.now())) {
            broadcast({ type: 'presence' })
          }
        }, TEMP_LEAVE_GRACE_MS + 500)
        if (typeof timer.unref === 'function') timer.unref()
      }
    }
  }

  return { snapshot, disconnect }
}

/** Sends a short ephemeral message to the current round. Never persisted to disk. */
export async function postTempMessage(input: {
  user: Pick<User, 'username' | 'tags'>
  body: string
  now?: number
}): Promise<{ roundId: string; message: TempMessageView }> {
  const now = input.now ?? Date.now()
  await extinguishIfSilent(now)

  const cleaned = input.body.replace(/\r\n?/g, '\n').trim()
  if (!cleaned) throw new Error('empty_message')
  if ([...cleaned].length > TEMP_MSG_MAX_LEN) throw new Error('message_too_long')

  const { round } = getRuntime()
  const self = ensureParticipant(input.user, now)

  if (self.lastMessageSentAt > 0 && now - self.lastMessageSentAt < TEMP_MSG_COOLDOWN_MS) {
    throw new Error('rate_limited')
  }
  self.lastMessageSentAt = now
  self.lastSeenAt = now

  const msg: InternalTempMessage = {
    id: `tm-${crypto.randomBytes(6).toString('hex')}`,
    ephemeralId: self.ephemeralId,
    username: self.username,
    alias: self.alias,
    hue: self.hue,
    tags: self.tags.slice(0, TEMP_WORN_TAGS_MAX),
    body: cleaned,
    createdAt: now,
  }

  round.messages.push(msg)
  if (round.messages.length > TEMP_MAX_MESSAGES) {
    round.messages = round.messages.slice(-TEMP_MAX_MESSAGES)
  }
  round.lastMessageAt = now
  for (const tag of self.tags) {
    round.usedTags.set(tag, (round.usedTags.get(tag) ?? 0) + 1)
  }

  broadcast({ type: 'message', message: msg })

  return {
    roundId: round.roundId,
    message: projectTempMessage(msg, input.user.username),
  }
}

/**
 * Sets the participant's worn tags (0..2) in the current round.
 * Any newly created tag is immediately added to the public pool (`data/temp-channel.json`),
 * and when `saveToProfile` is true, also appended to the user's own `user.tags` (up to 8).
 */
export async function updateTempParticipantTags(input: {
  user: Pick<User, 'username' | 'tags'>
  tags: unknown
  saveToProfile?: boolean
  now?: number
}): Promise<{ self: TempParticipantView; profileTags: string[] }> {
  const now = input.now ?? Date.now()
  await extinguishIfSilent(now)

  if (!Array.isArray(input.tags)) throw new Error('invalid_tags')
  const normalized: string[] = []
  const seen = new Set<string>()
  for (const raw of input.tags) {
    if (typeof raw !== 'string') throw new Error('invalid_tags')
    const t = normalizeUserTag(raw)
    if (!t) continue
    const key = t.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    normalized.push(t)
    if (normalized.length >= TEMP_WORN_TAGS_MAX) break
  }

  const { round } = getRuntime()
  const self = ensureParticipant(input.user, now)
  self.lastSeenAt = now

  // Persist into public tag pool (rate-limit brand-new tags per user to prevent pool spam).
  const file = p.tempChannel()
  await withLock(file, async () => {
    const store = await readPersist()
    const byKey = new Map<string, TempTagEntry>()
    for (const entry of store.tags) {
      if (typeof entry?.text !== 'string') continue
      const norm = normalizeUserTag(entry.text)
      if (!norm) continue
      byKey.set(norm.toLowerCase(), {
        text: norm,
        createdAt: entry.createdAt ?? now,
        lastUsedAt: entry.lastUsedAt ?? now,
        useCount: entry.useCount ?? 1,
      })
    }

    for (const tag of normalized) {
      const key = tag.toLowerCase()
      const existing = byKey.get(key)
      if (existing) {
        existing.lastUsedAt = now
        existing.useCount += 1
      } else {
        byKey.set(key, {
          text: tag,
          createdAt: now,
          lastUsedAt: now,
          useCount: 1,
        })
      }
    }

    const sorted = [...byKey.values()]
      .sort((a, b) => b.lastUsedAt - a.lastUsedAt || b.useCount - a.useCount)
      .slice(0, TEMP_TAG_POOL_MAX)

    store.tags = sorted
    await writeJsonAtomic(file, store)
  })

  self.tags = normalized
  for (const tag of normalized) {
    round.usedTags.set(tag, (round.usedTags.get(tag) ?? 0) + 1)
  }

  let profileTags = Array.isArray(input.user.tags) ? sanitizeUserTags(input.user.tags) : []
  if (input.saveToProfile && normalized.length > 0) {
    const freshUser = await findUser(input.user.username)
    const currentProfileTags = Array.isArray(freshUser?.tags) ? sanitizeUserTags(freshUser.tags) : []
    const existingKeys = new Set(currentProfileTags.map((t) => t.toLowerCase()))
    const merged = [...currentProfileTags]
    for (const tag of normalized) {
      if (merged.length >= USER_TAGS_MAX) break
      if (!existingKeys.has(tag.toLowerCase())) {
        existingKeys.add(tag.toLowerCase())
        merged.push(tag)
      }
    }
    if (merged.length !== currentProfileTags.length) {
      const updated = await updateProfile(input.user.username, { tags: merged })
      profileTags = updated.tags ?? merged
    } else {
      profileTags = currentProfileTags
    }
  }

  broadcast({ type: 'presence' })

  return {
    self: projectParticipant(self, input.user.username),
    profileTags,
  }
}

/**
 * Sends an anonymous letter from inside the ephemeral channel to another participant
 * identified strictly by `(roundId, targetEphemeralId)`.
 * - Fails if the round has already extinguished (no retroactive identity lookup).
 * - Requires the sender to be a participant in the same round.
 * - Delegates to `createAnonThreads` (respects `allowAnonLetters`, prevents self-DM).
 */
export async function sendTempChannelLetter(input: {
  fromUsername: string
  roundId: string
  targetEphemeralId: string
  body: string
  revealMyTags?: boolean
  now?: number
}): Promise<AnonThreadDetail> {
  const now = input.now ?? Date.now()
  await extinguishIfSilent(now)

  const { round } = getRuntime()
  if (!input.roundId || input.roundId !== round.roundId) {
    throw new Error('round_extinguished')
  }
  const senderPart = round.participants.get(input.fromUsername)
  if (!senderPart) {
    throw new Error('not_in_channel')
  }

  const targetUsername = round.byEphemeralId.get(input.targetEphemeralId)
  if (!targetUsername) {
    throw new Error('participant_gone')
  }
  if (targetUsername === input.fromUsername) {
    throw new Error('cannot_dm_self')
  }
  const targetPart = round.participants.get(targetUsername)

  const threads = await createAnonThreads({
    from: input.fromUsername,
    mode: 'temp_channel',
    targetUsername,
    body: input.body,
    revealMyTags: input.revealMyTags === true,
    aliasA: { name: senderPart.alias, color: `hsl(${senderPart.hue} 44% 48%)` },
    ...(targetPart
      ? { aliasB: { name: targetPart.alias, color: `hsl(${targetPart.hue} 44% 48%)` } }
      : {}),
    now,
  })
  return threads[0]
}
