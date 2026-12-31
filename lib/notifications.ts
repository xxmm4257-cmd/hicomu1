import { loadCommunities } from './communities'
import { loadContent } from './content'
import { id } from './ids'
import { p } from './paths'
import { readJson, withLock, writeJsonAtomic } from './store'
import { findUser } from './users'
import type { Content, User } from './types'

export type NotificationKind = 'blog_like' | 'blog_comment'

export interface BlogNotification {
  id: string
  kind: NotificationKind
  recipient: string
  actor: string
  spaceId: string
  spaceKind?: 'community' | 'home'
  spaceSlug: string
  spaceName: string
  postId: string
  postTitle: string
  commentId?: string
  commentExcerpt?: string
  createdAt: number
  readAt: number | null
}

export interface NotificationView extends BlogNotification {
  actorName: string
  actorAvatarColor: string
  actorAvatarImage: string | null
  href: string
}

interface NotificationFile {
  version: 1
  backfilledAt?: number
  items: BlogNotification[]
}

const MAX_NOTIFICATIONS = 200
const USERNAME_RE = /^[a-zA-Z0-9._-]+$/

function fileOf(username: string): string {
  if (!username || !USERNAME_RE.test(username) || username === '.' || username === '..') {
    throw new Error('invalid_username')
  }
  return p.userNotifications(username)
}

async function load(username: string): Promise<NotificationFile> {
  const raw = await readJson<unknown>(fileOf(username), { version: 1, items: [] })
  if (typeof raw !== 'object' || raw === null) return { version: 1, items: [] }
  const backfilledAtRaw = (raw as { backfilledAt?: unknown }).backfilledAt
  const backfilledAt = typeof backfilledAtRaw === 'number' && Number.isFinite(backfilledAtRaw) ? backfilledAtRaw : undefined
  const items = (raw as { items?: unknown }).items
  if (!Array.isArray(items)) return { version: 1, ...(backfilledAt ? { backfilledAt } : {}), items: [] }
  const clean = items.filter(
    (item): item is BlogNotification =>
      typeof item === 'object' &&
      item !== null &&
      typeof (item as BlogNotification).id === 'string' &&
      ((item as BlogNotification).kind === 'blog_like' || (item as BlogNotification).kind === 'blog_comment') &&
      typeof (item as BlogNotification).actor === 'string' &&
      typeof (item as BlogNotification).postId === 'string' &&
      typeof (item as BlogNotification).spaceSlug === 'string' &&
      typeof (item as BlogNotification).createdAt === 'number',
  )
  clean.sort((a, b) => b.createdAt - a.createdAt)
  return { version: 1, ...(backfilledAt ? { backfilledAt } : {}), items: clean.slice(0, MAX_NOTIFICATIONS) }
}

async function save(username: string, store: NotificationFile): Promise<void> {
  const trimmed: NotificationFile = {
    version: 1,
    ...(store.backfilledAt ? { backfilledAt: store.backfilledAt } : {}),
    items: [...store.items].sort((a, b) => b.createdAt - a.createdAt).slice(0, MAX_NOTIFICATIONS),
  }
  await writeJsonAtomic(fileOf(username), trimmed)
}

/**
 * One-time lazy backfill of historical blog comments and likes that happened before
 * notifications.json existed for this user. Backfilled entries are marked read so old
 * history appears in 通知中心 without flooding unread badges.
 */
async function ensureBackfilled(username: string): Promise<NotificationFile> {
  const initial = await load(username)
  if (initial.backfilledAt) return initial

  const file = fileOf(username)
  return withLock(file, async () => {
    const store = await load(username)
    if (store.backfilledAt) return store

    const now = Date.now()
    const existingCommentIds = new Set(
      store.items.filter((i) => i.kind === 'blog_comment' && i.commentId).map((i) => i.commentId!),
    )
    const existingLikeKeys = new Set(
      store.items.filter((i) => i.kind === 'blog_like').map((i) => `${i.actor}:${i.postId}`),
    )

    const communities = await loadCommunities()
    for (const community of communities) {
      if (community.hiddenAt) continue
      const [rows, social] = await Promise.all([
        loadContent(community.id, 'blog'),
        readJson<{ likes?: Record<string, unknown> }>(p.spaceBlogSocial(community.id), {}),
      ])
      const myPosts = new Map<string, Content>()
      for (const row of rows) {
        if (!row.parentId && !row.hiddenAt && row.authorUsername === username) {
          myPosts.set(row.id, row)
        }
      }
      if (myPosts.size === 0) continue

      for (const row of rows) {
        if (!row.parentId || row.hiddenAt || !row.authorUsername || row.authorUsername === username) continue
        const post = myPosts.get(row.parentId)
        if (!post || existingCommentIds.has(row.id)) continue
        existingCommentIds.add(row.id)
        store.items.push({
          id: id(),
          kind: 'blog_comment',
          recipient: username,
          actor: row.authorUsername,
          spaceId: community.id,
          spaceSlug: community.slug,
          spaceName: community.name,
          postId: post.id,
          postTitle: post.title ?? '无标题文章',
          commentId: row.id,
          commentExcerpt: row.body.replace(/\s+/g, ' ').trim().slice(0, 100),
          createdAt: row.createdAt,
          readAt: now,
        })
      }

      const likes = social?.likes
      if (likes && typeof likes === 'object') {
        for (const [postId, users] of Object.entries(likes)) {
          const post = myPosts.get(postId)
          if (!post || !Array.isArray(users)) continue
          for (const actor of users) {
            if (typeof actor !== 'string' || !actor || actor === username) continue
            const key = `${actor}:${postId}`
            if (existingLikeKeys.has(key)) continue
            existingLikeKeys.add(key)
            store.items.push({
              id: id(),
              kind: 'blog_like',
              recipient: username,
              actor,
              spaceId: community.id,
              spaceSlug: community.slug,
              spaceName: community.name,
              postId: post.id,
              postTitle: post.title ?? '无标题文章',
              createdAt: post.editedAt ?? post.createdAt,
              readAt: now,
            })
          }
        }
      }
    }

    store.backfilledAt = now
    await save(username, store)
    return load(username)
  })
}

export function notificationHref(
  item: Pick<BlogNotification, 'kind' | 'spaceKind' | 'spaceSlug' | 'postId' | 'commentId'>,
): string {
  const prefix = item.spaceKind === 'home' ? '/h' : '/c'
  const base = `${prefix}/${encodeURIComponent(item.spaceSlug)}/blog/${encodeURIComponent(item.postId)}`
  if (item.kind === 'blog_comment' && item.commentId) {
    return `${base}#comment-${encodeURIComponent(item.commentId)}`
  }
  return base
}

export function formatNotificationPreview(
  item: Pick<NotificationView, 'kind' | 'actorName' | 'postTitle' | 'commentExcerpt'>,
): string {
  const title = item.postTitle || '无标题文章'
  if (item.kind === 'blog_like') {
    return `${item.actorName} 赞了《${title}》`
  }
  const excerpt = item.commentExcerpt ? `：${item.commentExcerpt}` : ''
  return `${item.actorName} 评论了《${title}》${excerpt}`
}

async function resolveActor(
  actor: string,
  cache: Map<string, User | null>,
): Promise<{ actorName: string; actorAvatarColor: string; actorAvatarImage: string | null }> {
  let user = cache.get(actor)
  if (user === undefined) {
    user = await findUser(actor)
    cache.set(actor, user)
  }
  return {
    actorName: user?.displayName ?? actor,
    actorAvatarColor: user?.avatarColor ?? '#64748b',
    actorAvatarImage: user?.avatarImage ?? null,
  }
}

export async function addNotification(input: {
  kind: NotificationKind
  recipient: string
  actor: string
  spaceId: string
  spaceKind?: 'community' | 'home'
  spaceSlug: string
  spaceName: string
  postId: string
  postTitle: string
  commentId?: string
  commentExcerpt?: string
  createdAt?: number
}): Promise<BlogNotification | null> {
  if (!input.recipient || !input.actor || input.recipient === input.actor) return null
  const file = fileOf(input.recipient)
  return withLock(file, async () => {
    const store = await load(input.recipient)
    const now = input.createdAt ?? Date.now()

    // Collapse repeated unread likes from the same actor on the same post.
    if (input.kind === 'blog_like') {
      const existing = store.items.find(
        (item) =>
          item.kind === 'blog_like' &&
          item.actor === input.actor &&
          item.postId === input.postId &&
          item.readAt === null,
      )
      if (existing) {
        existing.createdAt = now
        existing.postTitle = input.postTitle
        existing.spaceSlug = input.spaceSlug
        existing.spaceName = input.spaceName
        await save(input.recipient, store)
        return existing
      }
    }

    const entry: BlogNotification = {
      id: id(),
      kind: input.kind,
      recipient: input.recipient,
      actor: input.actor,
      spaceId: input.spaceId,
      ...(input.spaceKind ? { spaceKind: input.spaceKind } : {}),
      spaceSlug: input.spaceSlug,
      spaceName: input.spaceName,
      postId: input.postId,
      postTitle: input.postTitle,
      ...(input.commentId ? { commentId: input.commentId } : {}),
      ...(input.commentExcerpt ? { commentExcerpt: input.commentExcerpt } : {}),
      createdAt: now,
      readAt: null,
    }
    store.items.unshift(entry)
    await save(input.recipient, store)
    return entry
  })
}

export async function removeUnreadLikeNotification(input: {
  recipient: string
  actor: string
  postId: string
}): Promise<void> {
  if (!input.recipient || !input.actor || input.recipient === input.actor) return
  const file = fileOf(input.recipient)
  await withLock(file, async () => {
    const store = await load(input.recipient)
    const next = store.items.filter(
      (item) =>
        !(
          item.kind === 'blog_like' &&
          item.actor === input.actor &&
          item.postId === input.postId &&
          item.readAt === null
        ),
    )
    if (next.length !== store.items.length) {
      store.items = next
      await save(input.recipient, store)
    }
  })
}

export async function listNotifications(username: string): Promise<NotificationView[]> {
  const store = await ensureBackfilled(username)
  const cache = new Map<string, User | null>()
  const out: NotificationView[] = []
  for (const item of store.items) {
    const actor = await resolveActor(item.actor, cache)
    out.push({
      ...item,
      ...actor,
      href: notificationHref(item),
    })
  }
  return out
}

export async function getNotificationSummary(username: string): Promise<{
  unread: number
  latest: NotificationView | null
}> {
  const store = await ensureBackfilled(username)
  const unread = store.items.reduce((sum, item) => (item.readAt === null ? sum + 1 : sum), 0)
  const first = store.items[0]
  if (!first) return { unread, latest: null }
  const actor = await resolveActor(first.actor, new Map())
  return {
    unread,
    latest: {
      ...first,
      ...actor,
      href: notificationHref(first),
    },
  }
}

export async function markNotificationsRead(username: string, ids?: string[]): Promise<number> {
  const file = fileOf(username)
  return withLock(file, async () => {
    const store = await load(username)
    const targetIds = ids && ids.length > 0 ? new Set(ids) : null
    const now = Date.now()
    let changed = false
    for (const item of store.items) {
      if (item.readAt !== null) continue
      if (targetIds && !targetIds.has(item.id)) continue
      item.readAt = now
      changed = true
    }
    if (changed) {
      await save(username, store)
    }
    return store.items.reduce((sum, item) => (item.readAt === null ? sum + 1 : sum), 0)
  })
}
