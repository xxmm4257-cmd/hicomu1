import crypto from 'node:crypto'
import { id } from './ids'
import { p } from './paths'
import { readJson, withLock, writeJsonAtomic } from './store'
import { findUser } from './users'
import {
  listNotifications,
  markNotificationsRead,
  type NotificationView,
} from './notifications'
import type { User } from './types'

export type StayTargetType = 'post' | 'home' | 'plugin'
export type EchoEventKind = 'note' | 'deep_stay' | 'revisit' | 'late_night' | 'star_echo'

export interface StayTotalRecord {
  target_type: StayTargetType
  target_id: string
  owner_user_id: string
  total_stay_seconds: number
  updated_at: number
}

export interface StayVisitStateRecord {
  visitor_user_id: string
  target_type: StayTargetType
  target_id: string
  last_valid_visit_at: number
  last_deep_stay_on: string | null
  last_revisit_on: string | null
  last_late_night_on: string | null
  /** Last session id that already emitted a stay echo for this target (max 1 per session). */
  last_emitted_session_id?: string | null
}

export interface EchoEventRecord {
  id: string
  recipient_user_id: string
  kind: EchoEventKind
  target_type: StayTargetType
  target_id: string
  target_title: string
  target_href?: string
  excerpt?: string
  is_anonymous: boolean
  /** Server-only; stripped on projection whenever `is_anonymous` or stay-type event. */
  actor_user_id: string | null
  release_at: number
  read_at: number | null
  created_at: number
}

/** Public-safe view returned to Notification Center (strictly stripped of sensitive fields). */
export interface EchoEventView {
  id: string
  kind: EchoEventKind
  targetType: StayTargetType
  targetId: string
  targetTitle: string
  targetHref?: string
  excerpt?: string
  isAnonymous: boolean
  /** Only populated for non-anonymous `note` events. Never present on stay events or anonymous notes. */
  actorName?: string
  actorAvatarColor?: string
  actorAvatarImage?: string | null
  /** Legacy blog interaction sub-type when mapped from BlogNotification. */
  noteSubKind?: 'blog_comment' | 'blog_like' | 'paper_note'
  spaceName?: string
  /** Restrained human-readable message for stay / star_echo events. */
  message?: string
  /** Blurred time label (e.g. "昨晚深夜", "前几天", "最近") — never exact HH:mm for stay events. */
  fuzzyTime: string
  readAt: number | null
  /** Sorting timestamp (release_at for echo events, createdAt for legacy notes). */
  sortAt: number
}

interface StayTotalsFile {
  version: 1
  totals: Record<string, StayTotalRecord>
}

interface StayVisitStatesFile {
  version: 1
  states: Record<string, StayVisitStateRecord>
  /** Daily per-target cap counters keyed by `${day}:${kind}:${target_type}:${target_id}`. */
  dailyTargetCounts?: Record<string, number>
}

interface EchoEventsFile {
  version: 1
  items: EchoEventRecord[]
}

const MAX_ECHO_EVENTS = 200
const MIN_COMPANION_SECONDS = 60 // 1 minute
const REVISIT_GAP_MS = 24 * 60 * 60 * 1000
const RELEASE_MIN_MS = 6 * 60 * 60 * 1000
const RELEASE_MAX_MS = 12 * 60 * 60 * 1000
const STAR_ECHO_COOLDOWN_MS = 3 * 24 * 60 * 60 * 1000 // at most 1 star echo per 3 days per recipient
const STAR_ECHO_SAME_STAR_COOLDOWN_MS = 7 * 24 * 60 * 60 * 1000 // same star at most once per 7 days
const USERNAME_RE = /^[a-zA-Z0-9._-]+$/

function assertUsername(username: string): string {
  if (!username || !USERNAME_RE.test(username) || username === '.' || username === '..') {
    throw new Error('invalid_username')
  }
  return username
}

function isDebugInstant(): boolean {
  return process.env.STAY_DEBUG_INSTANT_RELEASE === '1'
}

function dayKey(ts: number): string {
  const d = new Date(ts)
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

function totalKey(targetType: StayTargetType, targetId: string): string {
  return `${targetType}:${targetId}`
}

function visitStateKey(visitorUserId: string, targetType: StayTargetType, targetId: string): string {
  return `${visitorUserId}:${targetType}:${targetId}`
}

/**
 * Converts cumulative companion seconds into a gentle, non-KPI fuzzy phrase.
 * Returns `null` below the 1-minute (60s) threshold.
 */
export function formatFuzzyStayDuration(totalSeconds: number): string | null {
  if (!Number.isFinite(totalSeconds) || totalSeconds < MIN_COMPANION_SECONDS) return null
  if (totalSeconds < 180) return '一小会儿'
  if (totalSeconds < 600) return '几分钟'
  if (totalSeconds < 1800) return '十几分钟'
  if (totalSeconds < 3600) return '半个多小时'
  if (totalSeconds < 7200) return '一个多小时'
  if (totalSeconds < 10800) return '两个多小时'
  const hours = Math.max(3, Math.round(totalSeconds / 3600))
  return `约 ${hours} 个小时`
}

/**
 * Formats a blurred time label for echo events (never exact HH:mm for stay events).
 */
export function formatFuzzyEchoTime(createdAt: number, now: number, kind: EchoEventKind): string {
  const diff = Math.max(0, now - createdAt)
  const day = 24 * 60 * 60 * 1000
  if (kind === 'late_night') {
    if (diff < 36 * 60 * 60 * 1000) return '昨晚深夜'
    if (diff < 3 * day) return '前几天深夜'
    return '前阵子深夜'
  }
  if (diff < day) return '最近'
  if (diff < 4 * day) return '前几天'
  if (diff < 15 * day) return '前阵子'
  return '之前'
}

export function formatStayEchoMessage(
  kind: EchoEventKind,
  targetType: StayTargetType,
  targetTitle: string,
  fuzzyTime: string,
): string {
  const label =
    targetType === 'home'
      ? targetTitle || '你的家'
      : `《${targetTitle || (targetType === 'plugin' ? '你的小工具' : '你的文章')}》`
  if (kind === 'late_night') {
    return `${fuzzyTime}，有人在${label}里安静待了一会儿。`
  }
  if (kind === 'revisit') {
    return `有人隔了一阵子，又回来翻了一遍${label}。`
  }
  if (kind === 'deep_stay') {
    return `${fuzzyTime}，有人在${label}里安静待了很久。`
  }
  if (kind === 'star_echo') {
    return '你之前折的那颗星星，前阵子被人捡到了。'
  }
  return `有人在${label}留下了一张纸条。`
}

function isStayKind(kind: EchoEventKind): boolean {
  return kind === 'deep_stay' || kind === 'revisit' || kind === 'late_night'
}

function randomReleaseDelayMs(): number {
  if (isDebugInstant()) return 0
  const span = RELEASE_MAX_MS - RELEASE_MIN_MS
  return RELEASE_MIN_MS + crypto.randomInt(span + 1)
}

async function appendEchoEvent(record: EchoEventRecord): Promise<void> {
  const username = assertUsername(record.recipient_user_id)
  const file = p.userEchoEvents(username)
  await withLock(file, async () => {
    const store = await readJson<EchoEventsFile>(file, { version: 1, items: [] })
    const items = Array.isArray(store.items) ? [...store.items] : []
    items.unshift(record)
    items.sort((a, b) => b.release_at - a.release_at)
    await writeJsonAtomic(file, {
      version: 1,
      items: items.slice(0, MAX_ECHO_EVENTS),
    } satisfies EchoEventsFile)
  })
}

/**
 * Dual-track stay heartbeat handler (logged-in non-author visitors only):
 * 1. Increments aggregate `stay_totals` (no raw visit stream).
 * 2. Updates server-only `stay_visit_states` keyed by `(visitor_user_id, target_type, target_id)`
 *    & conditionally enqueues at most 1 delayed `echo_events` record per session
 *    (`deep_stay` > `revisit` > `late_night`).
 */
export async function recordStayHeartbeat(input: {
  visitorUserId: string
  ownerUserId: string
  targetType: StayTargetType
  targetId: string
  targetTitle: string
  deltaSeconds: number
  sessionSeconds: number
  sessionId?: string
  localHour: number
  now?: number
}): Promise<{ recorded: boolean; emittedKind: EchoEventKind | null }> {
  if (!input.ownerUserId || !input.targetId || !input.visitorUserId) {
    return { recorded: false, emittedKind: null }
  }
  // Never track the author visiting their own post / home / plugin.
  if (input.visitorUserId === input.ownerUserId) {
    return { recorded: false, emittedKind: null }
  }

  const delta = Math.min(60, Math.max(1, Math.floor(input.deltaSeconds)))
  const sessionSeconds = Math.min(1800, Math.max(delta, Math.floor(input.sessionSeconds)))
  const localHour = Math.min(23, Math.max(0, Math.floor(input.localHour)))
  const now = input.now ?? Date.now()
  const today = dayKey(now)
  const debug = isDebugInstant()

  // Track 1: Aggregate companion seconds only.
  const totalsFile = p.stayTotals()
  await withLock(totalsFile, async () => {
    const store = await readJson<StayTotalsFile>(totalsFile, { version: 1, totals: {} })
    const totals = store.totals && typeof store.totals === 'object' ? { ...store.totals } : {}
    const key = totalKey(input.targetType, input.targetId)
    const existing = totals[key]
    totals[key] = {
      target_type: input.targetType,
      target_id: input.targetId,
      owner_user_id: input.ownerUserId,
      total_stay_seconds: (existing?.total_stay_seconds ?? 0) + delta,
      updated_at: now,
    }
    await writeJsonAtomic(totalsFile, { version: 1, totals } satisfies StayTotalsFile)
  })

  // Track 2: Server-only anti-spam state + conditional echo event (max 1 per session).
  const deepThreshold = debug ? 15 : 120
  const revisitThreshold = debug ? 10 : 30
  const lateNightThreshold = debug ? 12 : 45
  const isLateNightHour = localHour >= 23 || localHour < 5

  const statesFile = p.stayVisitStates()
  let emittedKind: EchoEventKind | null = null

  await withLock(statesFile, async () => {
    const store = await readJson<StayVisitStatesFile>(statesFile, {
      version: 1,
      states: {},
      dailyTargetCounts: {},
    })
    const states = store.states && typeof store.states === 'object' ? { ...store.states } : {}
    const dailyTargetCounts =
      store.dailyTargetCounts && typeof store.dailyTargetCounts === 'object'
        ? { ...store.dailyTargetCounts }
        : {}

    // Prune stale daily counters from earlier days to keep the file compact.
    for (const k of Object.keys(dailyTargetCounts)) {
      if (!k.startsWith(`${today}:`)) delete dailyTargetCounts[k]
    }

    const sKey = visitStateKey(input.visitorUserId, input.targetType, input.targetId)
    const prev = states[sKey]
    const sessionId = input.sessionId?.trim() || null
    const alreadyEmittedThisSession = Boolean(
      sessionId && prev?.last_emitted_session_id === sessionId,
    )

    const deepTargetCapKey = `${today}:deep_stay:${input.targetType}:${input.targetId}`
    const revisitTargetCapKey = `${today}:revisit:${input.targetType}:${input.targetId}`
    const lateTargetCapKey = `${today}:late_night:${input.targetType}:${input.targetId}`

    if (!alreadyEmittedThisSession) {
      // Priority 1: deep_stay (>= 120s, target <= 1/day, visitor <= 1/day)
      if (
        sessionSeconds >= deepThreshold &&
        prev?.last_deep_stay_on !== today &&
        (dailyTargetCounts[deepTargetCapKey] ?? 0) < 1
      ) {
        emittedKind = 'deep_stay'
        dailyTargetCounts[deepTargetCapKey] = (dailyTargetCounts[deepTargetCapKey] ?? 0) + 1
      }
      // Priority 2: revisit (>= 24h since last_valid_visit_at && sessionSeconds >= 30s, target <= 1/day)
      else if (
        prev &&
        now - prev.last_valid_visit_at >= REVISIT_GAP_MS &&
        sessionSeconds >= revisitThreshold &&
        prev.last_revisit_on !== today &&
        (dailyTargetCounts[revisitTargetCapKey] ?? 0) < 1
      ) {
        emittedKind = 'revisit'
        dailyTargetCounts[revisitTargetCapKey] = (dailyTargetCounts[revisitTargetCapKey] ?? 0) + 1
      }
      // Priority 3: late_night (23:00..05:00 && sessionSeconds >= 45s, target <= 1/day)
      else if (
        isLateNightHour &&
        sessionSeconds >= lateNightThreshold &&
        prev?.last_late_night_on !== today &&
        (dailyTargetCounts[lateTargetCapKey] ?? 0) < 1
      ) {
        emittedKind = 'late_night'
        dailyTargetCounts[lateTargetCapKey] = (dailyTargetCounts[lateTargetCapKey] ?? 0) + 1
      }
    }

    // Update last_valid_visit_at once session reaches >= 10s (valid visit).
    // Note: keep prior last_valid_visit_at intact until after revisit check above.
    const nextLastValid =
      sessionSeconds >= 10 ? now : (prev?.last_valid_visit_at ?? 0)

    states[sKey] = {
      visitor_user_id: input.visitorUserId,
      target_type: input.targetType,
      target_id: input.targetId,
      last_valid_visit_at: nextLastValid,
      last_deep_stay_on: emittedKind === 'deep_stay' ? today : (prev?.last_deep_stay_on ?? null),
      last_revisit_on: emittedKind === 'revisit' ? today : (prev?.last_revisit_on ?? null),
      last_late_night_on: emittedKind === 'late_night' ? today : (prev?.last_late_night_on ?? null),
      last_emitted_session_id: emittedKind
        ? (sessionId ?? `emitted-${now}`)
        : (prev?.last_emitted_session_id ?? null),
    }

    await writeJsonAtomic(statesFile, {
      version: 1,
      states,
      dailyTargetCounts,
    } satisfies StayVisitStatesFile)
  })

  if (emittedKind) {
    const releaseAt = now + randomReleaseDelayMs()
    await appendEchoEvent({
      id: id(),
      recipient_user_id: input.ownerUserId,
      kind: emittedKind,
      target_type: input.targetType,
      target_id: input.targetId,
      target_title: input.targetTitle.trim().slice(0, 120),
      is_anonymous: true,
      actor_user_id: null,
      release_at: releaseAt,
      read_at: null,
      created_at: now,
    })
  }

  return { recorded: true, emittedKind }
}

/**
 * Records a `note` echo event (e.g. anonymous blog comment or margin annotation).
 * Released immediately; when `isAnonymous === true`, `actor_user_id` is stored as null
 * and projected as "一张未署名的纸条".
 */
export async function addNoteEchoEvent(input: {
  recipientUserId: string
  actorUserId: string
  isAnonymous: boolean
  targetType: StayTargetType
  targetId: string
  targetTitle: string
  targetHref?: string
  excerpt?: string
  now?: number
}): Promise<EchoEventRecord | null> {
  if (!input.recipientUserId || !input.actorUserId || input.recipientUserId === input.actorUserId) {
    return null
  }
  const now = input.now ?? Date.now()
  const cleanExcerpt = input.excerpt
    ? input.excerpt.replace(/\s+/g, ' ').trim().slice(0, 80)
    : undefined
  const record: EchoEventRecord = {
    id: id(),
    recipient_user_id: input.recipientUserId,
    kind: 'note',
    target_type: input.targetType,
    target_id: input.targetId,
    target_title: input.targetTitle.trim().slice(0, 120) || '无标题文章',
    ...(input.targetHref ? { target_href: input.targetHref } : {}),
    ...(cleanExcerpt ? { excerpt: cleanExcerpt } : {}),
    is_anonymous: Boolean(input.isAnonymous),
    actor_user_id: input.isAnonymous ? null : input.actorUserId,
    release_at: now,
    read_at: null,
    created_at: now,
  }
  await appendEchoEvent(record)
  return record
}

/**
 * Schedules a delayed `star_echo` event (6-12h delay, or instant in debug mode)
 * when someone shakes out and reads a user-folded star. Strictly strips picker identity.
 * Throttled so star echoes stay quiet and never stack repeatedly:
 * - Skip if an unread `star_echo` already exists for the recipient.
 * - At most 1 `star_echo` per 3 days per recipient.
 * - At most 1 `star_echo` per 7 days for the same star.
 */
export async function addStarEchoEvent(input: {
  recipientUserId: string
  starId: string
  now?: number
}): Promise<EchoEventRecord | null> {
  if (!input.recipientUserId || !input.starId) return null
  const username = assertUsername(input.recipientUserId)
  const now = input.now ?? Date.now()
  const file = p.userEchoEvents(username)

  let created: EchoEventRecord | null = null
  await withLock(file, async () => {
    const store = await readJson<EchoEventsFile>(file, { version: 1, items: [] })
    const items = Array.isArray(store.items) ? [...store.items] : []

    const suppressed = items.some((item) => {
      if (item.kind !== 'star_echo') return false
      if (item.read_at === null) return true
      const age = now - item.created_at
      if (age >= 0 && age < STAR_ECHO_COOLDOWN_MS) return true
      if (item.target_id === input.starId && age >= 0 && age < STAR_ECHO_SAME_STAR_COOLDOWN_MS) {
        return true
      }
      return false
    })
    if (suppressed) return

    const record: EchoEventRecord = {
      id: id(),
      recipient_user_id: username,
      kind: 'star_echo',
      target_type: 'home',
      target_id: input.starId,
      target_title: '折星星',
      is_anonymous: true,
      actor_user_id: null,
      release_at: now + randomReleaseDelayMs(),
      read_at: null,
      created_at: now,
    }
    items.unshift(record)
    items.sort((a, b) => b.release_at - a.release_at)
    await writeJsonAtomic(file, {
      version: 1,
      items: items.slice(0, MAX_ECHO_EVENTS),
    } satisfies EchoEventsFile)
    created = record
  })

  return created
}

/** Sums aggregate companion seconds across all targets owned by `ownerUserId`. */
export async function getOwnerTotalStaySeconds(ownerUserId: string): Promise<number> {
  const store = await readJson<StayTotalsFile>(p.stayTotals(), { version: 1, totals: {} })
  let sum = 0
  for (const row of Object.values(store.totals ?? {})) {
    if (row.owner_user_id === ownerUserId && Number.isFinite(row.total_stay_seconds)) {
      sum += row.total_stay_seconds
    }
  }
  return sum
}

/**
 * Lists released echo events (`release_at <= now`) merged with legacy blog notifications,
 * strictly stripping actor identity on all stay events and anonymous notes.
 */
export async function listEchoFeed(
  username: string,
  now = Date.now(),
): Promise<{
  events: EchoEventView[]
  unreadCount: number
  companionText: string | null
}> {
  const safeUser = assertUsername(username)
  const [echoFile, legacyNotes, totalSeconds] = await Promise.all([
    readJson<EchoEventsFile>(p.userEchoEvents(safeUser), { version: 1, items: [] }),
    listNotifications(safeUser),
    getOwnerTotalStaySeconds(safeUser),
  ])

  const userCache = new Map<string, User | null>()
  const releasedEchoes = (echoFile.items ?? []).filter((e) => e.release_at <= now)

  const out: EchoEventView[] = []

  for (const item of releasedEchoes) {
    const fuzzyTime = formatFuzzyEchoTime(item.created_at, now, item.kind)
    const stripActor = item.is_anonymous || isStayKind(item.kind) || item.kind === 'star_echo'

    if (stripActor) {
      out.push({
        id: item.id,
        kind: item.kind,
        targetType: item.target_type,
        targetId: item.target_id,
        targetTitle: item.target_title,
        ...(item.kind === 'note' && item.target_href ? { targetHref: item.target_href } : {}),
        ...(item.kind === 'note' && item.excerpt ? { excerpt: item.excerpt } : {}),
        isAnonymous: true,
        ...(item.kind === 'note' ? { noteSubKind: 'paper_note' } : {}),
        message:
          item.kind === 'note'
            ? undefined
            : formatStayEchoMessage(item.kind, item.target_type, item.target_title, fuzzyTime),
        fuzzyTime,
        readAt: item.read_at,
        sortAt: item.release_at,
      })
    } else {
      let actor: User | null | undefined = item.actor_user_id
        ? userCache.get(item.actor_user_id)
        : null
      if (item.actor_user_id && actor === undefined) {
        actor = await findUser(item.actor_user_id)
        userCache.set(item.actor_user_id, actor)
      }
      out.push({
        id: item.id,
        kind: item.kind,
        targetType: item.target_type,
        targetId: item.target_id,
        targetTitle: item.target_title,
        ...(item.target_href ? { targetHref: item.target_href } : {}),
        ...(item.excerpt ? { excerpt: item.excerpt } : {}),
        isAnonymous: false,
        actorName: actor?.displayName ?? '读者',
        actorAvatarColor: actor?.avatarColor ?? '#64748b',
        actorAvatarImage: actor?.avatarImage ?? null,
        noteSubKind: 'paper_note',
        fuzzyTime,
        readAt: item.read_at,
        sortAt: item.release_at,
      })
    }
  }

  for (const n of legacyNotes as NotificationView[]) {
    out.push({
      id: n.id,
      kind: 'note',
      targetType: 'post',
      targetId: n.postId,
      targetTitle: n.postTitle || '无标题文章',
      targetHref: n.href,
      ...(n.commentExcerpt ? { excerpt: n.commentExcerpt } : {}),
      isAnonymous: false,
      actorName: n.actorName,
      actorAvatarColor: n.actorAvatarColor,
      actorAvatarImage: n.actorAvatarImage,
      noteSubKind: n.kind,
      spaceName: n.spaceName,
      fuzzyTime: formatFuzzyEchoTime(n.createdAt, now, 'note'),
      readAt: n.readAt,
      sortAt: n.createdAt,
    })
  }

  out.sort((a, b) => b.sortAt - a.sortAt)

  // Collapse identical quiet echo notifications (e.g. historical repeated star_echo or stay echoes
  // with the same message and fuzzy time bucket) so the feed stays calm and never repeats lines.
  const deduped: EchoEventView[] = []
  const seenQuietKeys = new Set<string>()
  for (const item of out) {
    if (item.kind === 'star_echo' || isStayKind(item.kind)) {
      const quietKey = `${item.kind}|${item.message ?? ''}|${item.fuzzyTime}`
      if (seenQuietKeys.has(quietKey)) continue
      seenQuietKeys.add(quietKey)
    }
    deduped.push(item)
  }

  const unreadCount = deduped.reduce((sum, item) => (item.readAt === null ? sum + 1 : sum), 0)
  const durationPhrase = formatFuzzyStayDuration(totalSeconds)
  const companionText = durationPhrase
    ? `这段时间，你的文字和角落一共陪人待了${durationPhrase}。`
    : null

  return { events: deduped, unreadCount, companionText }
}

/** Marks both released echo events and legacy notifications as read. */
export async function markAllEchoesRead(username: string, ids?: string[], now = Date.now()): Promise<number> {
  const safeUser = assertUsername(username)
  const targetIds = ids && ids.length > 0 ? new Set(ids) : null

  const file = p.userEchoEvents(safeUser)
  const echoUnread = await withLock(file, async () => {
    const store = await readJson<EchoEventsFile>(file, { version: 1, items: [] })
    let changed = false
    for (const item of store.items ?? []) {
      if (item.read_at !== null || item.release_at > now) continue
      if (targetIds && !targetIds.has(item.id)) continue
      item.read_at = now
      changed = true
    }
    if (changed) {
      await writeJsonAtomic(file, store)
    }
    return (store.items ?? []).reduce(
      (sum, item) => (item.read_at === null && item.release_at <= now ? sum + 1 : sum),
      0,
    )
  })

  const legacyUnread = await markNotificationsRead(safeUser, ids)
  return echoUnread + legacyUnread
}

/** Lightweight summary for the `/messages` inbox list (only counts released events). */
export async function getEchoInboxSummary(
  username: string,
  now = Date.now(),
): Promise<{ unread: number; latestPreview: string; latestAt: number }> {
  const { events, unreadCount } = await listEchoFeed(username, now)
  const first = events[0]
  if (!first) {
    return { unread: 0, latestPreview: '暂时很安静', latestAt: 0 }
  }
  let preview = first.message || ''
  if (first.kind === 'note') {
    if (first.isAnonymous) {
      preview = first.excerpt ? `一张未署名的纸条：${first.excerpt}` : '一张未署名的纸条'
    } else if (first.noteSubKind === 'blog_like') {
      preview = `${first.actorName ?? '读者'} 赞了《${first.targetTitle}》`
    } else if (first.noteSubKind === 'blog_comment') {
      preview = `${first.actorName ?? '读者'} 评论了《${first.targetTitle}》`
    } else {
      preview = first.excerpt
        ? `${first.actorName ?? '读者'} 留了张纸条：${first.excerpt}`
        : `${first.actorName ?? '读者'} 留了张纸条`
    }
  }
  return { unread: unreadCount, latestPreview: preview, latestAt: first.sortAt }
}
