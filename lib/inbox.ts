import { listCommunitiesForUser } from './communities'
import { listThreads } from './dm'
import { listAnonThreads } from './anon-dm'
import { lastChatMessage, unreadCount, unreadMentions } from './chat'
import { getChatPrefs } from './chat-prefs'
import { formatNotificationPreview, getNotificationSummary } from './notifications'
import { loadUsers } from './users'

/**
 * The unified message list.
 *
 * The product decision (2026-11-29): a community's group chat is a conversation, so it
 * belongs in 消息 next to the DMs, while the community page keeps its own entry point.
 * Both surfaces read from here so the two can never disagree about unread counts.
 *
 * A "conversation" is one of two things and the id says which:
 *   · `dm:<threadId>`      — a private thread
 *   · `group:<spaceId>` — a community group chat
 * Sharing one id space is what lets pin/mute be a single list of strings rather than
 * two parallel lists that drift apart.
 */
export type Conversation =
  | {
      kind: 'dm'
      id: string
      threadId: string
      peer: string
      peerName: string
      title: string
      /** The peer's global identity, used by every avatar surface. */
      avatarColor: string
      avatarImage: string | null
      lastBody: string
      lastFrom: string
      lastAt: number
      unread: number
      pinned: boolean
      muted: boolean
    }
  | {
      kind: 'group'
      id: string
      spaceId: string
      slug: string
      title: string
      /** Communities use their theme colour; they have no uploaded image (yet). */
      avatarColor: string
      avatarImage: string | null
      lastBody: string
      lastFrom: string
      /** Display name of the last speaker; falls back to lastFrom when unresolved. */
      lastFromName?: string
      lastAt: number
      unread: number
      mentions: number
      pinned: boolean
      muted: boolean
    }
  | {
      kind: 'anon'
      id: string
      anonId: string
      title: string
      avatarColor: string
      avatarImage: string | null
      /** Non-null only when peer revealed their tags (or after mutual reveal). */
      peerTags: string[] | null
      revealed: boolean
      hasPendingRequest: boolean
      lastBody: string
      lastFrom: string
      lastAt: number
      unread: number
      pinned: boolean
      muted: boolean
    }
  | {
      kind: 'notifications'
      id: 'notifications'
      title: string
      avatarColor: string
      avatarImage: string | null
      lastBody: string
      lastFrom: string
      lastAt: number
      unread: number
      pinned: boolean
      muted: boolean
    }

export function dmConversationId(threadId: string): string {
  return `dm:${threadId}`
}

export function anonConversationId(anonId: string): string {
  return `anon:${anonId}`
}

export function groupConversationId(spaceId: string): string {
  return `group:${spaceId}`
}

/** Pinned first, then most recent. Ordering lives here so both surfaces agree. */
export function sortConversations(list: Conversation[]): Conversation[] {
  return [...list].sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1
    return b.lastAt - a.lastAt
  })
}

export async function listInbox(username: string): Promise<Conversation[]> {
  const [threads, anonThreads, communities, prefs, notifSummary, usersList] = await Promise.all([
    listThreads(username),
    listAnonThreads(username),
    listCommunitiesForUser(username),
    getChatPrefs(username),
    getNotificationSummary(username),
    loadUsers(),
  ])
  const userByName = new Map(usersList.map((u) => [u.username, u] as const))
  const pinned = new Set(prefs.pinned)
  const muted = new Set(prefs.muted)

  const out: Conversation[] = [
    {
      kind: 'notifications',
      id: 'notifications',
      title: '通知中心',
      avatarColor: '#f59e0b',
      avatarImage: null,
      lastBody: notifSummary.latest ? formatNotificationPreview(notifSummary.latest) : '暂无博客互动通知',
      lastFrom: '',
      lastAt: notifSummary.latest?.createdAt ?? 0,
      unread: notifSummary.unread,
      pinned: pinned.has('notifications'),
      muted: muted.has('notifications'),
    },
  ]

  for (const thread of threads) {
    const peer = thread.a === username ? thread.b : thread.a
    const peerUser = userByName.get(peer) ?? null
    const id = dmConversationId(thread.id)
    // Unread is derived: messages after my read mark, not written by me. Counting here
    // (rather than storing a counter) means it can never drift out of sync.
    const since = thread.readAt?.[username] ?? 0
    const unread = thread.lastFrom && thread.lastFrom !== username && thread.lastMessageAt > since ? 1 : 0
    out.push({
      kind: 'dm',
      id,
      threadId: thread.id,
      peer,
      peerName: peerUser?.displayName ?? peer,
      title: peerUser?.displayName ?? peer,
      avatarColor: peerUser?.avatarColor ?? '#64748b',
      avatarImage: peerUser?.avatarImage ?? null,
      lastBody: thread.lastBody ?? '',
      lastFrom: thread.lastFrom ?? '',
      lastAt: thread.lastMessageAt,
      unread,
      pinned: pinned.has(id),
      muted: muted.has(id),
    })
  }

  for (const anon of anonThreads) {
    const id = anonConversationId(anon.id)
    const revealed = Boolean(anon.revealedPeer)
    out.push({
      kind: 'anon',
      id,
      anonId: anon.id,
      title: anon.revealedPeer ? anon.revealedPeer.displayName : anon.peerAlias.name,
      avatarColor: anon.revealedPeer ? anon.revealedPeer.avatarColor : anon.peerAlias.color,
      avatarImage: anon.revealedPeer ? anon.revealedPeer.avatarImage : null,
      peerTags: anon.peerTags,
      revealed,
      hasPendingRequest: anon.peerRequestedSelfTags || anon.friendRequestState === 'received',
      lastBody: anon.lastBody,
      lastFrom: anon.lastFrom === 'me' ? username : anon.peerAlias.name,
      lastAt: anon.lastMessageAt,
      unread: anon.unread,
      pinned: pinned.has(id),
      muted: muted.has(id),
    })
  }

  const groupRows = await Promise.all(
    communities.map(async (community): Promise<Conversation> => {
      const id = groupConversationId(community.id)
      const [unread, mentions, last] = await Promise.all([
        unreadCount({ spaceId: community.id, username }),
        unreadMentions({ spaceId: community.id, username }),
        lastChatMessage(community.id),
      ])
      const lastUser = last ? userByName.get(last.from) ?? null : null
      return {
        kind: 'group',
        id,
        spaceId: community.id,
        slug: community.slug,
        title: community.name,
        avatarColor: community.theme.primary,
        avatarImage: community.avatarImage ?? null,
        // An image-only message has no text; the list still needs a preview.
        lastBody: last ? last.body || (last.media?.length ? '[图片]' : '') : '',
        lastFrom: last?.from ?? '',
        lastFromName: lastUser?.displayName,
        lastAt: last?.ts ?? 0,
        unread,
        mentions,
        pinned: pinned.has(id),
        muted: muted.has(id),
      }
    }),
  )
  out.push(...groupRows)

  return sortConversations(out)
}
