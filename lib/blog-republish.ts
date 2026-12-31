import { getMembership, getSpaceById, loadSpaces } from './communities'
import { appendJsonl, withLock } from './store'
import { p } from './paths'
import { hideContent, loadContent, unhideOwnContent } from './content'
import { copyMediaToSpace } from './media'
import { isCommunityMediaUrl } from './media-url'
import { assertPluginEnabled } from './plugins/host'
import { blogExcerpt } from './blog'
import { clampContentVisibility } from './visibility'
import type { Content, ContentVisibility, Membership, Space, User } from './types'

/**
 * One blog asset, many placements. Every copy shares `originalId`; editing any placement
 * syncs title/body to the others. Republishing must not create a new, unrelated article.
 */

const IMAGE_RE = /!\[[^\]]*\]\(([^)\s]+)\)/g

export interface BlogPlacement {
  spaceId: string
  spaceKind: Space['kind']
  slug: string
  name: string
  contentId: string
  href: string
  visible: boolean
}

export interface BlogTarget {
  spaceId: string
  spaceKind: Space['kind']
  slug: string
  name: string
  published: boolean
  visible: boolean
  /** False only when a moderator hid the placement; the author cannot re-show it. */
  restorable: boolean
}

export function originalOf(item: Content): string {
  return item.originalId ?? item.id
}

function canWrite(space: Space, username: string, membership: Membership | null): boolean {
  if (space.kind === 'home') return space.ownerUsername === username
  return membership !== null
}

function hrefOf(space: { kind: Space['kind']; slug: string }, contentId: string): string {
  return `${space.kind === 'home' ? '/h' : '/c'}/${space.slug}/blog/${contentId}`
}

async function blogEnabled(spaceId: string): Promise<boolean> {
  try {
    await assertPluginEnabled(spaceId, 'blog')
    return true
  } catch {
    return false
  }
}

/** All spaces where the author may publish, and whether this blog is already there. */
export async function listBlogTargets(input: {
  author: User
  originalId: string
}): Promise<BlogTarget[]> {
  const spaces = await loadSpaces()
  const targets: BlogTarget[] = []
  for (const space of spaces) {
    if (space.hiddenAt || !(await blogEnabled(space.id))) continue
    const membership =
      space.kind === 'community' ? await getMembership(space.id, input.author.username) : null
    if (!canWrite(space, input.author.username, membership)) continue
    const placement = (await loadContent(space.id, 'blog')).find(
      (item) => item.authorUsername === input.author.username && originalOf(item) === input.originalId,
    )
    const visible = Boolean(placement && placement.hiddenAt === null)
    targets.push({
      spaceId: space.id,
      spaceKind: space.kind,
      slug: space.slug,
      name: space.name,
      published: Boolean(placement),
      visible,
      restorable: !placement || visible || placement.hiddenBy === input.author.username,
    })
  }
  return targets
}

/** Every placement of one blog the author can see. */
export async function listBlogPlacements(input: {
  author: User
  originalId: string
}): Promise<BlogPlacement[]> {
  const spaces = await loadSpaces()
  const placements: BlogPlacement[] = []
  for (const space of spaces) {
    if (space.hiddenAt) continue
    const items = await loadContent(space.id, 'blog')
    for (const item of items) {
      if (item.authorUsername !== input.author.username || originalOf(item) !== input.originalId) continue
      placements.push({
        spaceId: space.id,
        spaceKind: space.kind,
        slug: space.slug,
        name: space.name,
        contentId: item.id,
        href: hrefOf(space, item.id),
        visible: item.hiddenAt === null,
      })
    }
  }
  return placements
}

export interface BlogPoolLocation {
  spaceId: string
  spaceKind: Space['kind']
  slug: string
  name: string
  visible: boolean
}

/**
 * One authored blog in the personal pool. Copies in different spaces are folded together
 * by `originalId`, so the picker shows the article once no matter where it was published.
 */
export interface BlogPoolItem {
  originalId: string
  /** A visible placement, used as the source when attaching to another space. */
  sourceSpaceId: string
  contentId: string
  title?: string
  excerpt: string
  updatedAt: number
  locations: BlogPoolLocation[]
  /** Any placement in the target space, including an author-hidden one. */
  here: boolean
  hereVisible: boolean
}

/**
 * The user's blog pool: every blog they wrote, grouped across spaces. It is not a page or
 * a separate store — it is a read-only view over the placements that already exist.
 */
export async function listBlogPool(input: {
  author: User
  targetSpaceId: string
  limit?: number
}): Promise<BlogPoolItem[]> {
  const groups = new Map<
    string,
    Array<{ space: Space; item: Content }>
  >()

  for (const space of await loadSpaces()) {
    if (space.hiddenAt) continue
    const items = await loadContent(space.id, 'blog')
    for (const item of items) {
      if (item.authorUsername !== input.author.username || item.parentId) continue
      const key = originalOf(item)
      const group = groups.get(key) ?? []
      group.push({ space, item })
      groups.set(key, group)
    }
  }

  const pool: BlogPoolItem[] = []
  for (const [originalId, group] of groups) {
    const visible = group.filter((entry) => entry.item.hiddenAt === null)
    // A blog with every placement hidden has no source we could copy from. Its author can
    // restore a placement in the editor first; the pool deliberately stays read-only.
    if (visible.length === 0) continue

    const representative = visible.reduce((latest, entry) => {
      const latestAt = Math.max(latest.item.createdAt, latest.item.editedAt ?? 0)
      const entryAt = Math.max(entry.item.createdAt, entry.item.editedAt ?? 0)
      return entryAt > latestAt ? entry : latest
    })
    const herePlacements = group.filter((entry) => entry.space.id === input.targetSpaceId)
    pool.push({
      originalId,
      sourceSpaceId: representative.space.id,
      contentId: representative.item.id,
      ...(representative.item.title ? { title: representative.item.title } : {}),
      excerpt: blogExcerpt(representative.item.body, 90),
      updatedAt: Math.max(representative.item.createdAt, representative.item.editedAt ?? 0),
      locations: group.map((entry) => ({
        spaceId: entry.space.id,
        spaceKind: entry.space.kind,
        slug: entry.space.slug,
        name: entry.space.name,
        visible: entry.item.hiddenAt === null,
      })),
      here: herePlacements.length > 0,
      hereVisible: herePlacements.some((entry) => entry.item.hiddenAt === null),
    })
  }

  pool.sort((a, b) => b.updatedAt - a.updatedAt)
  return pool.slice(0, input.limit ?? 200)
}

/**
 * Attach existing blogs to one space. Unlike `setBlogPlacements`, the target is fixed by
 * the page the author is on; each selected item only names its existing source placement.
 */
export async function attachBlogsToSpace(input: {
  target: Space
  actor: User
  items: Array<{ spaceId: string; contentId: string }>
}): Promise<{ attached: number; skipped: number }> {
  let attached = 0
  let skipped = 0
  const seen = new Set<string>()

  for (const ref of input.items) {
    const key = `${ref.spaceId}:${ref.contentId}`
    if (seen.has(key)) {
      skipped += 1
      continue
    }
    seen.add(key)
    const source = await getSpaceById(ref.spaceId)
    if (!source || source.hiddenAt || source.id === input.target.id) {
      skipped += 1
      continue
    }
    const item = (await loadContent(source.id, 'blog')).find((entry) => entry.id === ref.contentId)
    if (
      !item ||
      item.pluginId !== 'blog' ||
      item.parentId ||
      item.authorUsername !== input.actor.username ||
      item.hiddenAt !== null
    ) {
      skipped += 1
      continue
    }
    const created = await publishBlogToSpaces({
      source,
      item,
      actor: input.actor,
      targetSpaceIds: [input.target.id],
    })
    if (created.length > 0) attached += 1
    else skipped += 1
  }

  return { attached, skipped }
}

async function copyBodyMedia(input: {
  from: Space
  to: Space
  actor: User
  body: string
  media: string[]
  existingMap?: Record<string, string>
}): Promise<{ body: string; media: string[]; mediaMap: Record<string, string> }> {
  const urls = new Set<string>()
  for (const url of input.media) {
    if (isCommunityMediaUrl(url, input.from.id)) urls.add(url)
  }
  for (const match of input.body.matchAll(IMAGE_RE)) {
    if (isCommunityMediaUrl(match[1], input.from.id)) urls.add(match[1])
  }
  const mediaMap: Record<string, string> = { ...(input.existingMap ?? {}) }
  for (const url of urls) {
    const existing = mediaMap[url]
    if (existing && isCommunityMediaUrl(existing, input.to.id)) continue
    mediaMap[url] = await copyMediaToSpace({
      fromSpaceId: input.from.id,
      toSpaceId: input.to.id,
      uploader: input.actor.username,
      url,
    })
  }
  let body = input.body
  for (const url of urls) body = body.split(url).join(mediaMap[url])
  const media = input.media
    .map((url) => (isCommunityMediaUrl(url, input.from.id) ? mediaMap[url] : url))
    .filter((url): url is string => Boolean(url) && isCommunityMediaUrl(url, input.to.id))
  return { body, media, mediaMap }
}

/** Add this blog to the requested spaces. Existing placements are left untouched. */
export async function publishBlogToSpaces(input: {
  source: Space
  item: Content
  actor: User
  targetSpaceIds: string[]
}): Promise<BlogPlacement[]> {
  const { source, item, actor } = input
  if (item.authorUsername !== actor.username) throw new Error('forbidden')
  if (item.hiddenAt !== null) throw new Error('invalid_source')
  const originalId = originalOf(item)
  const created: BlogPlacement[] = []

  for (const targetSpaceId of [...new Set(input.targetSpaceIds)]) {
    if (targetSpaceId === source.id) continue
    await withLock(`republish:${originalId}:${targetSpaceId}`, async () => {
      const target = (await loadSpaces()).find((space) => space.id === targetSpaceId)
      if (!target || target.hiddenAt || !(await blogEnabled(target.id))) return
      const membership =
        target.kind === 'community' ? await getMembership(target.id, actor.username) : null
      if (!canWrite(target, actor.username, membership)) return
      const existing = (await loadContent(target.id, 'blog')).find(
        (row) => row.authorUsername === actor.username && originalOf(row) === originalId,
      )
      if (existing) return

      const copied = await copyBodyMedia({
        from: source,
        to: target,
        actor,
        body: item.body,
        media: item.media,
      })
      const now = Date.now()
      const placement: Content = {
        id: `${now.toString(36)}-${Math.random().toString(36).slice(2, 10)}`,
        spaceId: target.id,
        pluginId: 'blog',
        authorUsername: actor.username,
        anonymous: target.kind === 'community' ? Boolean(item.anonymous) : false,
        visibility: item.visibility,
        body: copied.body,
        media: copied.media,
        // A placement is the same article, not a newly published one: keep the original
        // date so feeds do not make it look like a fresh post.
        createdAt: item.createdAt,
        editedAt: item.editedAt,
        hiddenAt: null,
        ...(item.title ? { title: item.title } : {}),
        ...(item.format ? { format: item.format } : {}),
        ...(item.category ? { category: item.category } : {}),
        originalId,
        mediaMap: copied.mediaMap,
      }
      await appendJsonl(p.spaceContent(target.id, 'blog'), { type: 'create', item: placement })
      created.push({
        spaceId: target.id,
        spaceKind: target.kind,
        slug: target.slug,
        name: target.name,
        contentId: placement.id,
        href: hrefOf(target, placement.id),
        visible: true,
      })
    })
  }
  return created
}

/** Propagate an edit on one placement to all other placements of the same blog. */
export async function syncBlogPlacements(input: {
  source: Space
  item: Content
  actor: User
  title: string
  body: string
  category?: string
  visibility?: ContentVisibility
  anonymous?: boolean
}): Promise<void> {
  if (input.item.authorUsername !== input.actor.username) throw new Error('forbidden')
  const originalId = originalOf(input.item)
  const at = Date.now()
  for (const space of await loadSpaces()) {
    if (space.hiddenAt || space.id === input.source.id) continue
    const items = await loadContent(space.id, 'blog')
    for (const item of items) {
      if (item.authorUsername !== input.actor.username || originalOf(item) !== originalId) continue
      // New inline images point at the source space; copy them so this placement can
      // render them without lending the source's media access.
      const copied = await copyBodyMedia({
        from: input.source,
        to: space,
        actor: input.actor,
        body: input.body,
        media: input.item.media,
        existingMap: item.mediaMap,
      })
      // Visibility is per placement: a home/community may have a lower ceiling.
      let targetVisibility: ContentVisibility | undefined
      if (input.visibility !== undefined) {
        const plugin = await assertPluginEnabled(space.id, 'blog').catch(() => null)
        if (plugin) targetVisibility = clampContentVisibility(space, plugin, input.visibility)
      }
      await appendJsonl(p.spaceContent(space.id, 'blog'), {
        type: 'sync',
        id: item.id,
        at,
        title: input.title,
        body: copied.body,
        media: copied.media,
        mediaMap: copied.mediaMap,
        ...(input.category !== undefined ? { category: input.category } : {}),
        ...(targetVisibility !== undefined ? { visibility: targetVisibility } : {}),
        ...(input.anonymous !== undefined && space.kind === 'community'
          ? { anonymous: input.anonymous }
          : {}),
      })
    }
  }
}

/**
 * The editor's "发布位置" switchboard. `spaceIds` is the desired set (source included).
 * Adding creates a placement; removing hides the author's own placement; re-checking an
 * author-hidden one unhides it. A moderator-hidden placement is never re-shown here.
 */
export async function setBlogPlacements(input: {
  source: Space
  item: Content
  actor: User
  spaceIds: string[]
}): Promise<void> {
  if (input.item.authorUsername !== input.actor.username) throw new Error('forbidden')
  const desired = new Set([input.source.id, ...input.spaceIds])
  const originalId = originalOf(input.item)
  const targets = await listBlogTargets({ author: input.actor, originalId })

  for (const target of targets) {
    const targetSpace = await getSpaceById(target.spaceId)
    if (!targetSpace) continue
    const placements = (await loadContent(target.spaceId, 'blog')).filter(
      (item) => item.authorUsername === input.actor.username && originalOf(item) === originalId,
    )
    if (desired.has(target.spaceId)) {
      if (placements.some((item) => item.hiddenAt === null)) continue
      if (placements.length === 0) {
        await publishBlogToSpaces({
          source: input.source,
          item: input.item,
          actor: input.actor,
          targetSpaceIds: [target.spaceId],
        })
        continue
      }
      const hidden = placements[0]
      if (hidden.hiddenBy === input.actor.username) {
        await unhideOwnContent({ community: targetSpace, item: hidden, actor: input.actor })
      }
      continue
    }
    if (target.spaceId === input.source.id) continue
    for (const placement of placements) {
      if (placement.hiddenAt !== null) continue
      const membership =
        target.spaceKind === 'community'
          ? await getMembership(target.spaceId, input.actor.username)
          : null
      await hideContent({
        community: targetSpace,
        item: placement,
        actor: input.actor,
        membership,
      })
    }
  }
}
