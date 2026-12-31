import { promises as fs } from 'node:fs'
import { getMembership } from './communities'
import { id } from './ids'
import { p } from './paths'
import { appendJsonl, readJsonl } from './store'
import { canViewContent, clampContentVisibility } from './visibility'
import { appendCommunityAudit } from './audit'
import { findUser } from './users'
import type {
  Space,
  Content,
  ContentView,
  ContentVisibility,
  DriftBottleMode,
  Membership,
  PluginManifest,
  User,
} from './types'

type ContentEvent =
  | { type: 'create'; item: Content }
  | {
      type: 'update'
      id: string
      body?: string
      title?: string
      format?: 'plain' | 'markdown'
      category?: string
      /** Author may widen/narrow their own post (author ↔ members ↔ public). */
      visibility?: ContentVisibility
      /** Author may toggle signed vs unnamed ("署名 / 佚名") on blogs. */
      anonymous?: boolean
      at: number
    }
  /** Moderator feature toggle (currently the Q&A shelf). No author identity is stored. */
  | { type: 'feature'; id: string; at: number; by: string | null }
  | { type: 'unfeature'; id: string; at: number; by: string | null }
  // `by` is never read by the reducer. It is nulled whenever recording the hider would
  // narrow down the author of an anonymous post (see hideContent).
  | { type: 'hide'; id: string; at: number; by: string | null }
  | { type: 'unhide'; id: string; at: number; by: string | null }
  /** Author may toss/update a blog post's drift-bottle participation. */
  | { type: 'drift_bottle'; id: string; mode: DriftBottleMode; at: number }
  /** A shared blog's edit propagates to every space where it is published. */
  | {
      type: 'sync'
      id: string
      at: number
      title?: string
      body?: string
      media?: string[]
      mediaMap?: Record<string, string>
      category?: string
      visibility?: ContentVisibility
      anonymous?: boolean
    }

const MAX_BODY_LENGTH = 100_000
const MAX_TITLE_LENGTH = 120
const MAX_MEDIA = 9
const DEFAULT_LIST_LIMIT = 30

function fileOf(spaceId: string, pluginId: string): string {
  return p.spaceContent(spaceId, pluginId)
}

function assertSameCommunity(community: Space, item: Content): void {
  if (item.spaceId !== community.id) throw new Error('community_mismatch')
}

/** Append-only JSONL is re-read by every home/list request; keep a stat-checked parse. */
const contentCache = new Map<string, { size: number; mtimeMs: number; items: Content[] }>()

export async function loadContent(spaceId: string, pluginId: string): Promise<Content[]> {
  const file = fileOf(spaceId, pluginId)
  let stat: Awaited<ReturnType<typeof fs.stat>> | null = null
  try {
    stat = await fs.stat(file)
    const hit = contentCache.get(file)
    if (hit && hit.size === stat.size && hit.mtimeMs === stat.mtimeMs) return [...hit.items]
  } catch {
    // Missing file: readJsonl returns [] below.
  }
  const events = await readJsonl<ContentEvent>(file)
  const byId = new Map<string, Content>()
  for (const event of events) {
    if (event.type === 'create') {
      byId.set(event.item.id, { ...event.item })
    } else if (event.type === 'update') {
      const item = byId.get(event.id)
      if (item) {
        if (typeof event.body === 'string') item.body = event.body
        if (typeof event.title === 'string') item.title = event.title
        if (event.format === 'markdown' || event.format === 'plain') item.format = event.format
        if (typeof event.category === 'string') item.category = event.category
        if (event.visibility === 'author' || event.visibility === 'members' || event.visibility === 'public') {
          item.visibility = event.visibility
        }
        if (typeof event.anonymous === 'boolean') {
          item.anonymous = event.anonymous
        }
        item.editedAt = event.at
      }
    } else if (event.type === 'feature') {
      const item = byId.get(event.id)
      if (item) item.featuredAt = event.at
    } else if (event.type === 'unfeature') {
      const item = byId.get(event.id)
      if (item) item.featuredAt = null
    } else if (event.type === 'hide') {
      const item = byId.get(event.id)
      if (item) {
        item.hiddenAt = event.at
        item.hiddenBy = event.by
      }
    } else if (event.type === 'unhide') {
      const item = byId.get(event.id)
      if (item) {
        item.hiddenAt = null
        item.hiddenBy = null
      }
    } else if (event.type === 'drift_bottle') {
      const item = byId.get(event.id)
      if (item && (event.mode === 'none' || event.mode === 'named' || event.mode === 'anonymous')) {
        item.driftBottle = event.mode
      }
    } else if (event.type === 'sync') {
      const item = byId.get(event.id)
      if (item) {
        if (typeof event.title === 'string') item.title = event.title
        if (typeof event.body === 'string') item.body = event.body
        if (Array.isArray(event.media)) item.media = event.media
        if (event.mediaMap) item.mediaMap = event.mediaMap
        if (typeof event.category === 'string') item.category = event.category
        if (event.visibility === 'author' || event.visibility === 'members' || event.visibility === 'public') {
          item.visibility = event.visibility
        }
        if (typeof event.anonymous === 'boolean') {
          item.anonymous = event.anonymous
        }
        item.editedAt = event.at
      }
    }
  }
  const items = [...byId.values()].sort((a, b) => b.createdAt - a.createdAt)
  if (stat) contentCache.set(file, { size: stat.size, mtimeMs: stat.mtimeMs, items })
  return [...items]
}

export function canModerate(community: Space, membership: Membership | null): boolean {
  return (
    membership !== null &&
    membership.spaceId === community.id &&
    (membership.role === 'owner' || membership.role === 'admin')
  )
}

/**
 * Moderation is a Space rule, not a membership rule. A home has no member table, so its
 * owner is the only moderator — otherwise the owner could hide a post but never restore
 * it (that action is moderator-only by design).
 */
export function canModerateSpace(
  space: Space,
  viewer: User,
  membership: Membership | null,
): boolean {
  if (space.kind === 'home') return viewer.username === space.ownerUsername
  return canModerate(space, membership)
}

function normalizeBody(raw: string, format?: 'plain' | 'markdown'): string {
  if (format === 'markdown') {
    // Keep leading horizontal whitespace on the first non-empty line for paragraph indentation,
    // while still stripping leading blank lines and trailing whitespace.
    return raw.replace(/^(?:[ \t\u3000]*\r?\n)+/, '').replace(/\s+$/, '')
  }
  return raw.trim()
}

export async function createContent(input: {
  community: Space
  plugin: PluginManifest
  author: User
  body: string
  media: string[]
  anonymous: boolean
  visibility: ContentVisibility
  title?: string
  format?: 'plain' | 'markdown'
  /** Plugin-owned category key; wrappers validate against their own table. */
  category?: string
  /** Q&A answers only; the plugin wrapper checks that the parent exists. */
  parentId?: string | null
  /** Optional preset choices (2–4) for Q&A light polls. */
  pollOptions?: string[]
  /** Republishing the same blog elsewhere: all copies share one original id. */
  originalId?: string
}): Promise<Content> {
  const body = normalizeBody(input.body, input.format)
  if (!body) throw new Error('empty_content')
  if (Buffer.byteLength(body, 'utf8') > MAX_BODY_LENGTH) throw new Error('content_too_long')
  // The write gate belongs to the kernel: a home is written only by its owner. Routes
  // also check this, but the invariant should not depend on every future caller.
  const allowHomeVisitor =
    input.plugin.kind === 'community' && input.plugin.permissions.includes('visitor.write')
  if (
    input.community.kind === 'home' &&
    input.author.username !== input.community.ownerUsername &&
    !allowHomeVisitor
  ) {
    throw new Error('forbidden')
  }
  let title: string | undefined
  if (input.title !== undefined) {
    if (typeof input.title !== 'string') throw new Error('invalid_title')
    title = input.title.trim()
    if (!title) throw new Error('empty_title')
    if ([...title].length > MAX_TITLE_LENGTH) throw new Error('title_too_long')
  }
  const format = input.format === 'markdown' ? 'markdown' : input.format === 'plain' ? 'plain' : undefined
  let category: string | undefined
  if (input.category !== undefined) {
    if (typeof input.category !== 'string') throw new Error('invalid_category')
    category = input.category.trim().slice(0, 40)
    if (!category) throw new Error('invalid_category')
  }
  const parentId = input.parentId ?? null
  if (parentId !== null && (typeof parentId !== 'string' || !parentId)) throw new Error('invalid_parent')
  let pollOptions: string[] | undefined
  if (input.pollOptions !== undefined && input.pollOptions.length > 0) {
    if (input.plugin.id !== 'qa' || parentId !== null || !Array.isArray(input.pollOptions)) {
      throw new Error('invalid_poll_options')
    }
    const clean = input.pollOptions
      .filter((opt): opt is string => typeof opt === 'string')
      .map((opt) => opt.replace(/\s+/g, ' ').trim())
      .filter((opt) => opt.length > 0)
    if (clean.length < 2 || clean.length > 4 || clean.some((opt) => [...opt].length > 40)) {
      throw new Error('invalid_poll_options')
    }
    pollOptions = clean
  }
  if (input.anonymous && !input.plugin.supportsAnonymous) throw new Error('anonymous_not_supported')
  if (!Array.isArray(input.media) || input.media.some((entry) => typeof entry !== 'string')) {
    throw new Error('invalid_media')
  }
  if (input.media.length > MAX_MEDIA) throw new Error('too_many_media')
  const clamped = clampContentVisibility(input.community, input.plugin, input.visibility)
  // Anonymous feed stays members-only. Community blogs and Q&A explicitly support
  // public anonymous publishing ("佚名公开" / "匿名公开提问"); authors retain backend ownership.
  const allowAnonymousPublic =
    (input.plugin.id === 'blog' || input.plugin.id === 'qa') && input.community.kind === 'community'
  const visibility: ContentVisibility =
    input.anonymous && clamped === 'public' && !allowAnonymousPublic ? 'members' : clamped
  const item: Content = {
    id: id(),
    spaceId: input.community.id,
    pluginId: input.plugin.id,
    authorUsername: input.author.username,
    anonymous: input.anonymous,
    visibility,
    body,
    media: input.media,
    createdAt: Date.now(),
    editedAt: null,
    hiddenAt: null,
    ...(title ? { title } : {}),
    ...(format ? { format } : {}),
    ...(category ? { category } : {}),
    ...(parentId ? { parentId } : {}),
    ...(pollOptions ? { pollOptions } : {}),
    ...(input.originalId ? { originalId: input.originalId } : {}),
  }
  await appendJsonl(fileOf(input.community.id, input.plugin.id), { type: 'create', item } satisfies ContentEvent)
  return item
}

export async function updateContent(input: {
  community: Space
  item: Content
  actor: User
  body: string
  title?: string
  format?: 'plain' | 'markdown'
  category?: string
  /** The enabled plugin manifest, needed to clamp a visibility ceiling. */
  plugin?: PluginManifest
  /**
   * The author may change their own post's audience. This used to be creation-only,
   * which left an author-only post unable to become visible again.
   */
  visibility?: ContentVisibility
  /** Author may switch between signed and unnamed ("署名 / 佚名") on community blogs. */
  anonymous?: boolean
}): Promise<Content> {
  assertSameCommunity(input.community, input.item)
  // Authorship is what grants edit rights — an anonymised record still belongs to its author.
  if (input.item.authorUsername !== input.actor.username) throw new Error('forbidden')
  const format = input.format === 'markdown' ? 'markdown' : input.format === 'plain' ? 'plain' : undefined
  const body = normalizeBody(input.body, format ?? input.item.format)
  if (!body) throw new Error('empty_content')
  if (Buffer.byteLength(body, 'utf8') > MAX_BODY_LENGTH) throw new Error('content_too_long')
  let title: string | undefined
  if (input.title !== undefined) {
    title = input.title.trim()
    if (!title) throw new Error('empty_title')
    if ([...title].length > MAX_TITLE_LENGTH) throw new Error('title_too_long')
  }
  let category: string | undefined
  if (input.category !== undefined) {
    if (typeof input.category !== 'string') throw new Error('invalid_category')
    category = input.category.trim().slice(0, 40)
    if (!category) throw new Error('invalid_category')
  }
  const nextAnonymous =
    typeof input.anonymous === 'boolean' &&
    input.item.pluginId === 'blog' &&
    input.community.kind === 'community'
      ? input.anonymous
      : undefined
  const effectiveAnonymous = nextAnonymous ?? input.item.anonymous
  const allowAnonymousPublic =
    (input.item.pluginId === 'blog' || input.item.pluginId === 'qa') && input.community.kind === 'community'
  let visibility: ContentVisibility | undefined
  if (input.visibility !== undefined) {
    if (
      input.visibility !== 'author' &&
      input.visibility !== 'members' &&
      input.visibility !== 'public'
    ) {
      throw new Error('invalid_visibility')
    }
    // Same ceiling as creation: the space/plugin may not allow public.
    const clamped = input.plugin
      ? clampContentVisibility(input.community, input.plugin, input.visibility)
      : input.visibility
    visibility =
      effectiveAnonymous && clamped === 'public' && !allowAnonymousPublic ? 'members' : clamped
  }
  const at = Date.now()
  await appendJsonl(fileOf(input.community.id, input.item.pluginId), {
    type: 'update',
    id: input.item.id,
    body,
    ...(title !== undefined ? { title } : {}),
    ...(format !== undefined ? { format } : {}),
    ...(category !== undefined ? { category } : {}),
    ...(visibility !== undefined ? { visibility } : {}),
    ...(nextAnonymous !== undefined ? { anonymous: nextAnonymous } : {}),
    at,
  } satisfies ContentEvent)
  return {
    ...input.item,
    body,
    ...(title !== undefined ? { title } : {}),
    ...(format !== undefined ? { format } : {}),
    ...(category !== undefined ? { category } : {}),
    ...(visibility !== undefined ? { visibility } : {}),
    ...(nextAnonymous !== undefined ? { anonymous: nextAnonymous } : {}),
    editedAt: at,
  }
}

export async function hideContent(input: {
  community: Space
  item: Content
  actor: User
  membership: Membership | null
}): Promise<void> {
  assertSameCommunity(input.community, input.item)
  const isAuthor = input.item.authorUsername === input.actor.username
  if (!isAuthor && !canModerateSpace(input.community, input.actor, input.membership)) {
    throw new Error('forbidden')
  }
  // Already hidden — no duplicate event or audit row.
  if (input.item.hiddenAt !== null) return

  // The audit channel is an anonymity leak if it records the author of an anonymous post,
  // so a self-hide by the author is recorded as actorless. A moderator hiding someone's
  // anonymous post is named (their identity is not the secret), but the event's `by` is still
  // nulled so nothing reversible to the author is persisted.
  const anonymous = input.item.anonymous
  const by = anonymous ? null : input.actor.username
  await appendJsonl(fileOf(input.community.id, input.item.pluginId), {
    type: 'hide',
    id: input.item.id,
    at: Date.now(),
    by,
  } satisfies ContentEvent)

  const selfHideOfAnonymous = anonymous && isAuthor
  if (!selfHideOfAnonymous) {
    await appendCommunityAudit(input.community.id, {
      actor: input.actor.username,
      action: 'content.hide',
      targetType: 'content',
      targetId: input.item.id,
    })
  }
}

/**
 * Undo a hide. Moderators only: a hidden post is a moderation decision, so the author
 * must not be able to quietly put it back — and the UI never offers it to them.
 *
 * Already visible → no-op, so a double click cannot append duplicate events.
 */
export async function restoreContent(input: {
  community: Space
  item: Content
  actor: User
  membership: Membership | null
}): Promise<void> {
  assertSameCommunity(input.community, input.item)
  if (!canModerateSpace(input.community, input.actor, input.membership)) throw new Error('forbidden')
  if (input.item.hiddenAt === null) return

  // Same anonymity rule as hide: nothing stored should narrow down the author.
  const by = input.item.anonymous ? null : input.actor.username
  await appendJsonl(fileOf(input.community.id, input.item.pluginId), {
    type: 'unhide',
    id: input.item.id,
    at: Date.now(),
    by,
  } satisfies ContentEvent)

  await appendCommunityAudit(input.community.id, {
    actor: input.actor.username,
    action: 'content.restore',
    targetType: 'content',
    targetId: input.item.id,
  })
}

/**
 * Moderator feature toggle. Idempotent: featuring an already-featured row appends nothing.
 * Anonymous rows are safe: `by` names the moderator, not the author.
 */
export async function setContentFeatured(input: {
  community: Space
  item: Content
  actor: User
  membership: Membership | null
  featured: boolean
}): Promise<void> {
  assertSameCommunity(input.community, input.item)
  if (!canModerateSpace(input.community, input.actor, input.membership)) throw new Error('forbidden')
  // Callers often hold an item loaded before an earlier toggle; re-read the current row
  // so a double click cannot append a duplicate feature/unfeature event.
  const current =
    (await loadContent(input.community.id, input.item.pluginId)).find((item) => item.id === input.item.id) ??
    input.item
  const already = Boolean(current.featuredAt)
  if (already === input.featured) return
  await appendJsonl(fileOf(input.community.id, input.item.pluginId), {
    type: input.featured ? 'feature' : 'unfeature',
    id: input.item.id,
    at: Date.now(),
    by: input.actor.username,
  } satisfies ContentEvent)
  await appendCommunityAudit(input.community.id, {
    actor: input.actor.username,
    action: input.featured ? 'content.feature' : 'content.unfeature',
    targetType: 'content',
    targetId: input.item.id,
  })
}

/**
 * Author sets a blog post's drift-bottle participation (`'none' | 'named' | 'anonymous'`).
 * Even when the post is not listed in the public explore plaza, a drift-bottle post can
 * be randomly drawn by Explore's "随手翻一页".
 */
export async function setContentDriftBottle(input: {
  community: Space
  item: Content
  actor: User
  mode: DriftBottleMode
}): Promise<Content> {
  assertSameCommunity(input.community, input.item)
  if (input.item.authorUsername !== input.actor.username) throw new Error('forbidden')
  if (input.mode !== 'none' && input.mode !== 'named' && input.mode !== 'anonymous') {
    throw new Error('invalid_mode')
  }
  await appendJsonl(fileOf(input.community.id, input.item.pluginId), {
    type: 'drift_bottle',
    id: input.item.id,
    mode: input.mode,
    at: Date.now(),
  } satisfies ContentEvent)
  return { ...input.item, driftBottle: input.mode }
}

/**
 * The product's core promise: an anonymous post never carries its author back to anyone
 * but the author themselves. Site admins get no exception here either — revealing an
 * author requires the explicit, audited unmask route (Task 11), never a read projection.
 */
export async function projectContent(
  item: Content,
  /** A guest reader has no username; use `{ username: '' }` so `mine` stays false. */
  viewer: Pick<User, 'username'>,
  _community: Space,
  _membership: Membership | null,
  /** Optional batch-loaded user map; falls back to a per-row read for missing authors. */
  users?: Map<string, User>,
): Promise<ContentView> {
  const isAuthor = viewer.username !== '' && viewer.username === item.authorUsername
  const hideAuthor = item.anonymous && !isAuthor
  // Display names are resolved at the kernel boundary, not by each UI. A username is
  // an identifier (like a WeChat ID), never a label. The name vanishes together with
  // the identity for anonymous posts, so no code can accidentally "helpfully" show it.
  const author = hideAuthor ? null : (users?.get(item.authorUsername) ?? (await findUser(item.authorUsername)))
  return {
    id: item.id,
    spaceId: item.spaceId,
    pluginId: item.pluginId,
    authorUsername: hideAuthor ? null : item.authorUsername,
    authorName: hideAuthor ? null : author?.displayName ?? item.authorUsername,
    authorColor: hideAuthor ? null : author?.avatarColor ?? null,
    authorImage: hideAuthor ? null : author?.avatarImage ?? null,
    anonymous: item.anonymous,
    mine: isAuthor,
    visibility: item.visibility,
    body: item.body,
    media: item.media,
    createdAt: item.createdAt,
    editedAt: item.editedAt,
    hiddenAt: item.hiddenAt,
    ...(item.title !== undefined ? { title: item.title } : {}),
    ...(item.format !== undefined ? { format: item.format } : {}),
    ...(item.category !== undefined ? { category: item.category } : {}),
    ...(item.featuredAt !== undefined ? { featuredAt: item.featuredAt } : {}),
    ...(item.pollOptions && item.pollOptions.length >= 2 ? { pollOptions: item.pollOptions } : {}),
    ...(item.driftBottle && item.driftBottle !== 'none' ? { driftBottle: item.driftBottle } : {}),
    ...(item.parentId !== undefined ? { parentId: item.parentId } : {}),
    ...(item.originalId ? { originalId: item.originalId } : {}),
  }
}

/** The time a list should place an item at: creation, or the later edit. */
function listTime(item: Content): number {
  return Math.max(item.createdAt, item.editedAt ?? 0)
}

export async function listContentView(input: {
  community: Space
  pluginId: string
  viewer: User
  membership?: Membership | null
  limit?: number
  before?: number
  /**
   * `undefined` keeps both top-level items and replies. `null` selects top-level only
   * (blog/Q&A lists); a string selects the replies of that item (Q&A answers).
   */
  parentId?: string | null
  /** Q&A answer threads read oldest-first; every feed-style list keeps newest-first. */
  order?: 'asc' | 'desc'
  /**
   * Which timestamp orders the list and its `before` cursor. The default preserves the
   * kernel's creation order; blog passes `updated` because HC put recently edited posts
   * on top (a post edited today must not stay buried at its original creation date).
   */
  orderBy?: 'created' | 'updated'
  /** Batch-loaded users for this page, so a list does not re-read users.json per row. */
  users?: Map<string, User>
  /** Only this author's rows (the blog "我的文章" view; author-only posts stay private). */
  author?: string
  /** Case-insensitive title/body search. */
  query?: string
  /** Only rows whose category is in this set (blog board → topics). */
  categories?: string[]
  /** Featured rows only (Q&A shelf). */
  featuredOnly?: boolean
  /** Only these content ids (Q&A "只看关注"). */
  ids?: string[]
  /**
   * Reading surfaces (home streams) pass true: a hidden row must not consume a module's
   * limit even for a moderator. The moderation queue keeps the default false.
   */
  excludeHidden?: boolean
}): Promise<ContentView[]> {
  const items = await loadContent(input.community.id, input.pluginId)
  // `undefined` means "caller did not look it up" — resolve it. An explicit `null`
  // means "known non-member" and is honoured as such.
  const membership =
    input.membership === undefined
      ? await getMembership(input.community.id, input.viewer.username)
      : input.membership
  const moderator = canModerateSpace(input.community, input.viewer, membership)
  const visible = items.filter((item) => {
    // A hidden post disappears from the plain feed — including its author's. Moderators
    // keep seeing it (greyed out) because they are the ones who can restore it; for the
    // author, "hide my own post" is the 删除 action and the row is simply gone.
    if (item.hiddenAt && (input.excludeHidden === true || !moderator)) return false
    if (!canViewContent(item, input.viewer)) return false
    if (input.author && item.authorUsername !== input.author) return false
    if (input.ids && !input.ids.includes(item.id)) return false
    if (input.categories && input.categories.length > 0 && !input.categories.includes(item.category ?? '')) {
      return false
    }
    if (input.featuredOnly && !item.featuredAt) return false
    if (input.query) {
      const needle = input.query.trim().toLowerCase()
      if (needle && !`${item.title ?? ''}\n${item.body}`.toLowerCase().includes(needle)) return false
    }
    if (input.before) {
      const at = input.orderBy === 'updated' ? listTime(item) : item.createdAt
      if (at >= input.before) return false
    }
    if (input.parentId !== undefined && (item.parentId ?? null) !== input.parentId) return false
    return true
  })
  if (input.order === 'asc') visible.sort((a, b) => a.createdAt - b.createdAt)
  else if (input.orderBy === 'updated') visible.sort((a, b) => listTime(b) - listTime(a))
  const page = visible.slice(0, input.limit ?? DEFAULT_LIST_LIMIT)
  // Resolved sequentially on purpose: a page is at most a few dozen items and the user
  // lookup is a local file read. Promise.all here would burst a dozen reads at once.
  const out: ContentView[] = []
  for (const item of page) {
    out.push(await projectContent(item, input.viewer, input.community, membership, input.users))
  }
  return out
}

/**
 * An author may take back their own hide (the "unpublish from this space" toggle in the
 * blog editor). A moderator's hide is not reversible by the author, so `hiddenBy` must
 * name the author.
 */
export async function unhideOwnContent(input: {
  community: Space
  item: Content
  actor: User
}): Promise<Content> {
  assertSameCommunity(input.community, input.item)
  if (input.item.authorUsername !== input.actor.username) throw new Error('forbidden')
  if (input.item.hiddenAt === null) return input.item
  if (input.item.hiddenBy !== input.actor.username) throw new Error('forbidden')
  const at = Date.now()
  await appendJsonl(fileOf(input.community.id, input.item.pluginId), {
    type: 'unhide',
    id: input.item.id,
    at,
    by: input.actor.username,
  } satisfies ContentEvent)
  return { ...input.item, hiddenAt: null, hiddenBy: null }
}
