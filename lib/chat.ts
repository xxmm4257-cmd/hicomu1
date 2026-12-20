import { promises as fs } from 'node:fs'
import { id } from './ids'
import { p } from './paths'
import { appendJsonl, readJson, readJsonCached, readJsonl, withLock, writeJsonAtomic, writeJsonlAtomic } from './store'
import { getMembership, loadMembers } from './communities'
import { quoteExcerpt, QUOTE_EXCERPT_MAX } from './dm'
import { isCommunityMediaUrl, MAX_CHAT_IMAGES, normaliseChatMedia } from './media-url'
import type { ChatPluginCard, DMMessage, MessageRef } from './types'

type ChatMessage = DMMessage

const MAX_BODY = 4000
const DEFAULT_LIMIT = 100
/** Refuse an @ list big enough to be a spam vector rather than a conversation. */
const MAX_MENTIONS = 20
export const MESSAGE_RECALL_WINDOW_MS = 5 * 60 * 1000

type ReadMarks = { readAt: Record<string, number> }

/** The room is append-only; a stat check keeps the 3-second poll from re-parsing it. */
const chatCache = new Map<string, { size: number; mtimeMs: number; messages: ChatMessage[] }>()

async function loadChatMessages(spaceId: string): Promise<ChatMessage[]> {
  const file = p.chatMessages(spaceId)
  let stat: Awaited<ReturnType<typeof fs.stat>> | null = null
  try {
    stat = await fs.stat(file)
    const hit = chatCache.get(file)
    if (hit && hit.size === stat.size && hit.mtimeMs === stat.mtimeMs) return hit.messages
  } catch {
    // Missing file → readJsonl returns [].
  }
  const messages = await readJsonl<ChatMessage>(file)
  if (stat) chatCache.set(file, { size: stat.size, mtimeMs: stat.mtimeMs, messages })
  return messages
}

function readMarksPath(spaceId: string): string {
  return `${p.chatMessages(spaceId)}.read.json`
}

/**
 * Pull @usernames out of the body.
 *
 * Matching is deliberately conservative: a mention must look like a real username
 * (`@name` where name is the same charset the account rules allow). Anything else is
 * left alone, so `email@host` and `@` in prose never become notifications. Only members
 * of THIS community count — mentioning a stranger must not create a message they can
 * never open.
 */
export function extractMentions(body: string, memberUsernames: Set<string>): string[] {
  const found = new Set<string>()
  for (const match of body.matchAll(/@([a-z0-9_]{3,24})/g)) {
    const name = match[1]
    if (memberUsernames.has(name)) found.add(name)
    if (found.size >= MAX_MENTIONS) break
  }
  return [...found]
}

export async function sendChatMessage(input: {
  spaceId: string
  username: string
  body: string
  /** Wire form: unknown, because it comes straight from JSON. Validated below. */
  media?: unknown
  quote?: MessageRef
  card?: ChatPluginCard
}): Promise<ChatMessage> {
  const body = input.body.trim()
  const media = normaliseChatMedia(input.media)
  if (media === null) throw new Error('invalid_media')
  if (media.length > MAX_CHAT_IMAGES) throw new Error('too_many_media')
  // Only this community's own upload route may be referenced. Without this check a
  // crafted message could point an <img> at another community's media or a foreign host.
  if (media.some((url) => !isCommunityMediaUrl(url, input.spaceId))) {
    throw new Error('invalid_media')
  }
  if (!body && media.length === 0 && !input.card) throw new Error('empty_message')
  if (body.length > MAX_BODY) throw new Error('message_too_long')
  if (input.quote && input.quote.excerpt.length > QUOTE_EXCERPT_MAX) throw new Error('quote_too_long')

  const membership = await getMembership(input.spaceId, input.username)
  if (!membership) throw new Error('not_a_member')

  const members = new Set((await loadMembers(input.spaceId)).map((member) => member.username))
  const mentions = extractMentions(body, members)

  const message: ChatMessage = { id: id(), from: input.username, body, ts: Date.now() }
  if (media.length > 0) message.media = media
  if (input.quote) message.quote = input.quote
  if (input.card && input.card.title.trim()) {
    message.card = {
      pluginId: input.card.pluginId,
      title: input.card.title.trim().slice(0, 80),
      summary: input.card.summary.trim().slice(0, 300),
    }
  }
  if (mentions.length > 0) message.mentions = mentions

  await appendJsonl(p.chatMessages(input.spaceId), message)
  return message
}

/**
 * Recall one's own group chat message within 5 minutes of sending.
 * Clears body, media, quote, card and mentions so recalled content is removed from storage.
 */
export async function recallChatMessage(input: {
  spaceId: string
  username: string
  messageId: string
  now?: number
}): Promise<ChatMessage> {
  const membership = await getMembership(input.spaceId, input.username)
  if (!membership) throw new Error('not_a_member')
  const now = input.now ?? Date.now()
  const file = p.chatMessages(input.spaceId)

  return withLock(file, async () => {
    const messages = await readJsonl<ChatMessage>(file)
    const index = messages.findIndex((m) => m.id === input.messageId)
    if (index === -1) throw new Error('message_not_found')
    const target = messages[index]
    if (target.from !== input.username) throw new Error('forbidden')
    if (target.recalledAt) return target
    if (now - target.ts > MESSAGE_RECALL_WINDOW_MS) throw new Error('recall_expired')

    const recalled: ChatMessage = {
      id: target.id,
      from: target.from,
      body: '',
      ts: target.ts,
      recalledAt: now,
      ...(target.legacyFrom ? { legacyFrom: target.legacyFrom } : {}),
    }
    messages[index] = recalled
    await writeJsonlAtomic(file, messages)
    chatCache.delete(file)
    return recalled
  })
}

/**
 * One page of the room, newest last.
 *
 * `beforeMessageId` pages BACKWARD into history: pass the oldest message currently on
 * screen and get the `limit` messages immediately before it. `hasMore` says whether
 * anything older still exists, which is what the client's "load earlier" trigger needs.
 */
export async function listChatMessagesPage(input: {
  spaceId: string
  username: string
  limit?: number
  beforeMessageId?: string | null
}): Promise<{ messages: ChatMessage[]; hasMore: boolean }> {
  const membership = await getMembership(input.spaceId, input.username)
  if (!membership) throw new Error('not_a_member')
  const limit =
    input.limit && input.limit > 0 ? Math.min(input.limit, DEFAULT_LIMIT) : DEFAULT_LIMIT
  const messages = await loadChatMessages(input.spaceId)

  let end = messages.length
  if (input.beforeMessageId) {
    const index = messages.findIndex((message) => message.id === input.beforeMessageId)
    if (index === -1) throw new Error('message_not_found')
    end = index
  }
  const start = Math.max(0, end - limit)
  return { messages: messages.slice(start, end), hasMore: start > 0 }
}

/** The newest page, as an array. Kept for callers that do not paginate. */
export async function listChatMessages(input: {
  spaceId: string
  username: string
  limit?: number
}): Promise<ChatMessage[]> {
  return (await listChatMessagesPage(input)).messages
}

/**
 * The timestamp this member last read up to. 0 means they have never read the room.
 *
 * The chat page passes this to the client: without the boundary, the client cannot tell
 * "the first unread" from "the first message", and every jump/count is a guess.
 */
export async function chatReadAt(input: {
  spaceId: string
  username: string
}): Promise<number> {
  const marks = await readJsonCached<ReadMarks>(readMarksPath(input.spaceId), { readAt: {} })
  return marks.readAt[input.username] ?? 0
}

/**
 * Unread count for one member of one community.
 *
 * Derived from the read mark rather than kept as a counter: a counter needs decrementing
 * on every path (read, delete, mute, leave) and one missed path makes it permanently
 * wrong, whereas a timestamp cannot drift.
 */
export async function unreadCount(input: {
  spaceId: string
  username: string
}): Promise<number> {
  const membership = await getMembership(input.spaceId, input.username)
  if (!membership) return 0
  const messages = await loadChatMessages(input.spaceId)
  const marks = await readJsonCached<ReadMarks>(readMarksPath(input.spaceId), { readAt: {} })
  const since = marks.readAt[input.username] ?? 0
  let count = 0
  for (const message of messages) {
    if (message.ts > since && message.from !== input.username) count += 1
  }
  return count
}

export async function markChatRead(input: {
  spaceId: string
  username: string
  now?: number
}): Promise<void> {
  const membership = await getMembership(input.spaceId, input.username)
  if (!membership) throw new Error('not_a_member')
  const file = readMarksPath(input.spaceId)
  await withLock(file, async () => {
    const marks = await readJson<ReadMarks>(file, { readAt: {} })
    marks.readAt[input.username] = input.now ?? Date.now()
    await writeJsonAtomic(file, marks)
  })
}

/**
 * Mark everything up to a target message as read, in ONE write.
 *
 * This is what "I jumped to the @ / to the first unread" means: a single deliberate
 * action, not one acknowledgement per message. The mark is the target's timestamp,
 * so messages that arrive later stay unread — which is exactly what the down-counter
 * needs to show.
 *
 * Returns the timestamp actually stored, so the caller can render from it immediately
 * instead of waiting for the next SSE round-trip.
 */
export async function markChatReadUpTo(input: {
  spaceId: string
  username: string
  messageId: string
}): Promise<number> {
  const membership = await getMembership(input.spaceId, input.username)
  if (!membership) throw new Error('not_a_member')
  const messages = await loadChatMessages(input.spaceId)
  const target = messages.find((message) => message.id === input.messageId)
  if (!target) throw new Error('message_not_found')
  const file = readMarksPath(input.spaceId)
  await withLock(file, async () => {
    const marks = await readJson<ReadMarks>(file, { readAt: {} })
    // A read mark may only advance: jumping back to older history must not resurrect
    // unread badges for messages already seen.
    marks.readAt[input.username] = Math.max(marks.readAt[input.username] ?? 0, target.ts)
    await writeJsonAtomic(file, marks)
  })
  return target.ts
}

/**
 * Newest message in the room, for the inbox preview line.
 *
 * Reads the tail of the file rather than denormalising a preview into the community
 * record: group chat already lives in one append-only JSONL, so the last line IS the
 * answer and there is no second copy to keep in sync.
 */
export async function lastChatMessage(spaceId: string): Promise<ChatMessage | null> {
  const messages = await loadChatMessages(spaceId)
  return messages.length > 0 ? messages[messages.length - 1] : null
}

/** Messages that @-mentioned this user since they last read the room. */
export async function unreadMentions(input: {
  spaceId: string
  username: string
}): Promise<number> {
  const membership = await getMembership(input.spaceId, input.username)
  if (!membership) return 0
  const messages = await loadChatMessages(input.spaceId)
  const marks = await readJsonCached<ReadMarks>(readMarksPath(input.spaceId), { readAt: {} })
  const since = marks.readAt[input.username] ?? 0
  return messages.filter(
    (message) => message.ts > since && message.mentions?.includes(input.username),
  ).length
}
