import { createHash } from 'node:crypto'
import { id } from './ids'
import { p } from './paths'
import { appendJsonl, readJson, readJsonl, withLock, writeJsonAtomic, writeJsonlAtomic } from './store'
import { MESSAGE_RECALL_WINDOW_MS } from './chat'
import { hcMemberUsernames, loadCommunities, loadMembers } from './communities'
import { isThreadMediaUrl, MAX_CHAT_IMAGES, normaliseChatMedia } from './media-url'
import { findUser } from './users'
import type { DMMessage, DMRelation, DMThread, MessageRef } from './types'

type IndexFile = { threads: DMThread[] }
type RelationsFile = { relations: DMRelation[] }

const MAX_BODY = 4000

export function pairKey(a: string, b: string): string {
  return [a, b].sort().join('|')
}

function threadId(a: string, b: string): string {
  return createHash('sha256').update(pairKey(a, b)).digest('hex').slice(0, 32)
}

async function loadIndex(): Promise<DMThread[]> {
  return (await readJson<IndexFile>(p.dmIndex(), { threads: [] })).threads
}

async function saveIndex(threads: DMThread[]): Promise<void> {
  await writeJsonAtomic(p.dmIndex(), { threads })
}

async function loadRelations(): Promise<DMRelation[]> {
  return (await readJson<RelationsFile>(p.dmRelations(), { relations: [] })).relations
}

async function saveRelations(relations: DMRelation[]): Promise<void> {
  await writeJsonAtomic(p.dmRelations(), { relations })
}

/**
 * Friends are explicit DM relations, plus one site-scoped default: everyone in the HC
 * community is mutual private friends. Other communities keep the relation-only model.
 */
export async function areFriends(a: string, b: string): Promise<boolean> {
  if ((await loadRelations()).some((relation) => relation.pair === pairKey(a, b))) return true
  const hcMembers = await hcMemberUsernames()
  return hcMembers.has(a) && hcMembers.has(b)
}

export async function listFriendUsernames(username: string): Promise<string[]> {
  const friends = new Set<string>()
  for (const relation of await loadRelations()) {
    const [a, b] = relation.pair.split('|')
    if (a !== username && b !== username) continue
    friends.add(a === username ? b : a)
  }
  const hcMembers = await hcMemberUsernames()
  if (hcMembers.has(username)) {
    for (const name of hcMembers) if (name !== username) friends.add(name)
  }
  return [...friends]
}

export async function sharedCommunities(a: string, b: string): Promise<string[]> {
  const communities = (await loadCommunities()).filter((community) => !community.hiddenAt)
  const shared: string[] = []
  for (const community of communities) {
    const members = await loadMembers(community.id)
    if (members.some((member) => member.username === a) && members.some((member) => member.username === b)) {
      shared.push(community.id)
    }
  }
  return shared
}

/** Records a DM relation. Requires a current shared community unless one already exists. */
async function createRelation(from: string, to: string, originSpaceId?: string): Promise<void> {
  const pair = pairKey(from, to)
  const key = p.dmRelations()
  if ((await loadRelations()).some((relation) => relation.pair === pair)) return
  // Read shared communities outside the relations lock: `loadMembers` takes its own lock key,
  // and holding two keys is not needed for a read-only scan.
  const shared = await sharedCommunities(from, to)
  if (shared.length === 0) throw new Error('dm_not_allowed')
  const origin = originSpaceId && shared.includes(originSpaceId) ? originSpaceId : shared[0]
  await withLock(key, async () => {
    const relations = await loadRelations()
    if (relations.some((relation) => relation.pair === pair)) return
    relations.push({ pair, originSpaceId: origin, createdAt: Date.now() })
    await saveRelations(relations)
  })
}

/** Explicit "add friend": creates the relation without requiring a message. */
export async function addFriend(a: string, b: string, originSpaceId?: string): Promise<void> {
  if (a === b) throw new Error('cannot_dm_self')
  const [from, to] = [await findUser(a), await findUser(b)]
  if (!from || !to) throw new Error('user_not_found')
  if (await areFriends(a, b)) return
  await createRelation(a, b, originSpaceId)
}

/**
 * Controlled cross-community friend creation invoked ONLY after both sides explicitly
 * accept a friend reveal inside an anonymous DM thread. Also opens (or locates) their
 * real DM thread so they can continue in a separate real-identity conversation.
 */
export async function createFriendFromReveal(
  a: string,
  b: string,
): Promise<{ threadId: string }> {
  if (a === b) throw new Error('cannot_dm_self')
  const [from, to] = [await findUser(a), await findUser(b)]
  if (!from || !to) throw new Error('user_not_found')

  const pair = pairKey(a, b)
  if (!(await areFriends(a, b))) {
    await withLock(p.dmRelations(), async () => {
      const relations = await loadRelations()
      if (relations.some((relation) => relation.pair === pair)) return
      relations.push({ pair, originSpaceId: 'anon-reveal', createdAt: Date.now() })
      await saveRelations(relations)
    })
  }
  return openDM({ from: a, to: b })
}

/**
 * Open (create if needed) a DM thread without writing a first message.
 *
 * "New chat" means "I want to talk to this person", not "here is a sentence". Sending a
 * forced first message made creating a conversation feel like sending mail. The thread
 * appears in the inbox with an empty preview as soon as it exists, and the composer is
 * the place the first message gets typed.
 *
 * Idempotent: an existing thread — empty or full — returns its id unchanged. Permission
 * is the same as `sendDM`: an existing relation, or at least one shared community.
 */
export async function openDM(input: {
  from: string
  to: string
  originSpaceId?: string
}): Promise<{ threadId: string }> {
  if (input.from === input.to) throw new Error('cannot_dm_self')
  const [from, to] = [await findUser(input.from), await findUser(input.to)]
  if (!from || !to) throw new Error('user_not_found')
  if (!(await areFriends(input.from, input.to))) {
    await createRelation(input.from, input.to, input.originSpaceId)
  }
  const tid = threadId(input.from, input.to)
  const now = Date.now()
  await withLock(p.dmIndex(), async () => {
    const threads = await loadIndex()
    if (threads.some((thread) => thread.id === tid)) return
    const [a, b] = pairKey(input.from, input.to).split('|')
    threads.push({ id: tid, a, b, createdAt: now, lastMessageAt: now })
    await saveIndex(threads)
  })
  return { threadId: tid }
}

/** A quote excerpt is capped so quoting can never double a message's stored size. */
export const QUOTE_EXCERPT_MAX = 120

export function quoteExcerpt(body: string): string {
  const flat = body.replace(/\s+/g, ' ').trim()
  return flat.length > QUOTE_EXCERPT_MAX ? `${flat.slice(0, QUOTE_EXCERPT_MAX - 1)}…` : flat
}

export async function sendDM(input: {
  from: string
  to: string
  body: string
  /** Wire form: unknown, because it comes straight from JSON. Validated below. */
  media?: unknown
  originSpaceId?: string
  quote?: MessageRef
}): Promise<DMMessage> {
  const body = input.body.trim()
  const media = normaliseChatMedia(input.media)
  if (media === null) throw new Error('invalid_media')
  if (media.length > MAX_CHAT_IMAGES) throw new Error('too_many_media')
  if (!body && media.length === 0) throw new Error('empty_message')
  if (body.length > MAX_BODY) throw new Error('message_too_long')
  if (input.from === input.to) throw new Error('cannot_dm_self')
  if (input.quote && input.quote.excerpt.length > QUOTE_EXCERPT_MAX) {
    throw new Error('quote_too_long')
  }
  const [from, to] = [await findUser(input.from), await findUser(input.to)]
  if (!from || !to) throw new Error('user_not_found')

  const tid = threadId(input.from, input.to)
  // A DM may only reference its OWN thread's media. The URL is checked against the
  // deterministic thread id, so a crafted body cannot pull in another conversation.
  if (media.some((url) => !isThreadMediaUrl(url, tid))) throw new Error('invalid_media')

  if (!(await areFriends(input.from, input.to))) {
    await createRelation(input.from, input.to, input.originSpaceId)
  }
  const now = Date.now()
  const message: DMMessage = { id: id(), from: input.from, body, ts: now }
  if (media.length > 0) message.media = media
  if (input.quote) message.quote = input.quote
  // An image-only message still needs a useful preview in the inbox.
  const preview = body ? quoteExcerpt(body) : '[图片]'

  await withLock(p.dmIndex(), async () => {
    const threads = await loadIndex()
    const existing = threads.find((thread) => thread.id === tid)
    if (existing) {
      existing.lastMessageAt = now
      // Preview is denormalised into the index so the message list never opens a
      // thread file just to show one line.
      existing.lastBody = preview
      existing.lastFrom = input.from
    } else {
      threads.push({
        id: tid,
        a: pairKey(input.from, input.to).split('|')[0],
        b: pairKey(input.from, input.to).split('|')[1],
        createdAt: now,
        lastMessageAt: now,
        lastBody: preview,
        lastFrom: input.from,
      })
    }
    await saveIndex(threads)
  })
  await appendJsonl(p.dmThread(tid), message)
  return message
}

/** Recall one's own DM message within 5 minutes of sending. */
export async function recallDMMessage(input: {
  threadId: string
  username: string
  messageId: string
  now?: number
}): Promise<DMMessage> {
  const thread = (await loadIndex()).find((item) => item.id === input.threadId)
  if (!thread || (thread.a !== input.username && thread.b !== input.username)) {
    throw new Error('forbidden')
  }
  const now = input.now ?? Date.now()
  const file = p.dmThread(input.threadId)

  const result = await withLock(file, async () => {
    const messages = await readJsonl<DMMessage>(file)
    const index = messages.findIndex((m) => m.id === input.messageId)
    if (index === -1) throw new Error('message_not_found')
    const target = messages[index]
    if (target.from !== input.username) throw new Error('forbidden')
    if (target.recalledAt) return { recalled: target, isLast: false }
    if (now - target.ts > MESSAGE_RECALL_WINDOW_MS) throw new Error('recall_expired')

    const recalled: DMMessage = {
      id: target.id,
      from: target.from,
      body: '',
      ts: target.ts,
      recalledAt: now,
    }
    messages[index] = recalled
    await writeJsonlAtomic(file, messages)
    return { recalled, isLast: index === messages.length - 1 }
  })

  if (result.isLast) {
    await withLock(p.dmIndex(), async () => {
      const threads = await loadIndex()
      const existing = threads.find((item) => item.id === input.threadId)
      if (existing && existing.lastMessageAt === result.recalled.ts) {
        existing.lastBody = '撤回了一条消息'
        await saveIndex(threads)
      }
    })
  }

  return result.recalled
}

/**
 * Mark a thread read for one side. Stored on the thread itself so the unread count needs
 * no extra file per user.
 */
export async function markThreadRead(threadId: string, viewer: string, now = Date.now()): Promise<void> {
  await withLock(p.dmIndex(), async () => {
    const threads = await loadIndex()
    const thread = threads.find((item) => item.id === threadId)
    if (!thread || (thread.a !== viewer && thread.b !== viewer)) throw new Error('forbidden')
    thread.readAt = { ...(thread.readAt ?? {}), [viewer]: now }
    await saveIndex(threads)
  })
}

/** Mark everything up to one message as read, in a single write. See lib/chat.ts. */
export async function markThreadReadUpTo(
  threadId: string,
  viewer: string,
  messageId: string,
): Promise<number> {
  const messages = await listDMMessages(threadId, viewer)
  const target = messages.find((message) => message.id === messageId)
  if (!target) throw new Error('message_not_found')
  await withLock(p.dmIndex(), async () => {
    const threads = await loadIndex()
    const thread = threads.find((item) => item.id === threadId)
    if (!thread || (thread.a !== viewer && thread.b !== viewer)) throw new Error('forbidden')
    thread.readAt = { ...(thread.readAt ?? {}), [viewer]: Math.max(thread.readAt?.[viewer] ?? 0, target.ts) }
    await saveIndex(threads)
  })
  return target.ts
}

export async function listThreads(username: string): Promise<DMThread[]> {
  return (await loadIndex())
    .filter((thread) => thread.a === username || thread.b === username)
    .sort((left, right) => right.lastMessageAt - left.lastMessageAt)
}

export async function listDMMessages(threadId: string, viewer: string): Promise<DMMessage[]> {
  const thread = (await loadIndex()).find((item) => item.id === threadId)
  if (!thread || (thread.a !== viewer && thread.b !== viewer)) throw new Error('forbidden')
  return readJsonl<DMMessage>(p.dmThread(threadId))
}

/** Same backward paging as `listChatMessagesPage`, with the participant check. */
export async function listDMMessagesPage(input: {
  threadId: string
  viewer: string
  limit?: number
  beforeMessageId?: string | null
}): Promise<{ messages: DMMessage[]; hasMore: boolean }> {
  const limit = input.limit && input.limit > 0 ? Math.min(input.limit, 100) : 100
  const thread = (await loadIndex()).find((item) => item.id === input.threadId)
  if (!thread || (thread.a !== input.viewer && thread.b !== input.viewer)) {
    throw new Error('forbidden')
  }
  const messages = await readJsonl<DMMessage>(p.dmThread(input.threadId))

  let end = messages.length
  if (input.beforeMessageId) {
    const index = messages.findIndex((message) => message.id === input.beforeMessageId)
    if (index === -1) throw new Error('message_not_found')
    end = index
  }
  const start = Math.max(0, end - limit)
  return { messages: messages.slice(start, end), hasMore: start > 0 }
}
