import { loadSpaces } from './communities'
import { loadContent } from './content'
import { blogCover, blogExcerpt } from './blog'
import { originalOf } from './blog-republish'
import { isCommunityMediaUrl } from './media-url'
import { getEnabledPlugins } from './plugins/host'
import { exploredPrograms, loadPrograms, type MiniProgram } from './programs'
import { PROGRAM_DEFAULT_CATEGORY } from './program-categories'
import { qaCategoryLabel } from './qa-categories'
import { blogCategoryLabel } from './blog-categories'
import { findUser } from './users'
import type { PortalStreamItem } from './portal'
import type { Content } from './types'

export type ExploreKind = 'blog' | 'qa' | 'programs' | 'feed'

export interface ExploreItem {
  id: string
  spaceId: string
  spaceSlug: string
  spaceName: string
  spaceAvatarColor: string
  spaceAvatarImage: string | null
  pluginId: string
  pluginName: string
  title?: string
  body: string
  /** Plain teaser: Markdown markers/images stripped for a blog, raw body otherwise. */
  excerpt: string
  /** First local image, shown as the card cover; null when the post has none. */
  cover: string | null
  media: string[]
  createdAt: number
  authorName: string
  authorColor: string
  authorImage: string | null
  /** True for "佚名公开" community blogs so cards never expose an author avatar/identity. */
  anonymous?: boolean
  /** Where a reader opens this item inside Explore (dual-entry). */
  href: string
  /** Original community URL for this item or its community home. */
  communityHref: string
  /** For Q&A questions: number of public/non-hidden answers. */
  answerCount?: number
  /** Content category label (blog topic / QA category). */
  categoryLabel?: string
  /**
   * A mini program is a sandboxed run page, not a text post: no body/media, and the
   * author is hidden from explore readers (only the community is named).
   */
  program?: { title: string; category: string }
}

export function exploreItemHref(pluginId: string, spaceSlug: string, itemId: string): string {
  if (pluginId === 'blog') return `/explore/blog/${spaceSlug}/${itemId}`
  if (pluginId === 'qa') return `/explore/qa/${spaceSlug}/${itemId}`
  if (pluginId === 'programs') return `/explore/programs/${spaceSlug}/${itemId}`
  if (pluginId === 'feed') return `/explore/feed#post-${itemId}`
  return `/c/${spaceSlug}`
}

export function communityItemHref(pluginId: string, spaceSlug: string, itemId: string): string {
  const base = `/c/${spaceSlug}`
  if (pluginId === 'blog') return `${base}/blog/${itemId}`
  if (pluginId === 'qa') return `${base}/qa/${itemId}`
  if (pluginId === 'programs') return `${base}/programs/${itemId}`
  if (pluginId === 'feed') return `${base}/feed`
  return base
}

/**
 * Public content across public communities, newest first — the data behind `/explore`.
 *
 * The filters are deliberately at the READ side too, not only at write time: a community
 * can be switched from public to private after posting, and a post can be hidden. Only
 * `visibility === 'public'`, visible items in currently-public communities qualify.
 *
 * Anonymous content can never be public (createContent forces `members`), but the guard
 * stays: an anonymous body in a public list is the worst possible leak.
 */
export async function listPublicExplore(
  limitOrOptions: number | { limit?: number; pluginIds?: ExploreKind[] } = 30,
): Promise<ExploreItem[]> {
  const limit = typeof limitOrOptions === 'number' ? limitOrOptions : (limitOrOptions.limit ?? 30)
  const filterKinds =
    typeof limitOrOptions === 'object' && limitOrOptions.pluginIds
      ? new Set<string>(limitOrOptions.pluginIds)
      : null

  const spaces = (await loadSpaces()).filter(
    (space) => space.kind === 'community' && space.visibility === 'public' && !space.hiddenAt,
  )

  const items: ExploreItem[] = []
  // A single blog article can be published to multiple public communities via `originalId`.
  // Deduplicate by `(author, canonicalId)` so Explore shows each article once while
  // keeping read-time fallback if one community turns private or hides its copy.
  const blogCandidates = new Map<
    string,
    { item: ExploreItem; isOriginal: boolean; spaceCreatedAt: number }
  >()
  for (const space of spaces) {
    let plugins
    try {
      plugins = await getEnabledPlugins(space.id)
    } catch {
      continue
    }
    for (const plugin of plugins) {
      if (plugin.id === 'programs') continue
      if (filterKinds && !filterKinds.has(plugin.id)) continue
      let content: Content[]
      try {
        content = await loadContent(space.id, plugin.id)
      } catch {
        continue
      }
      // Pre-compute public answer counts for Q&A questions.
      const qaAnswerCounts = new Map<string, number>()
      if (plugin.id === 'qa') {
        for (const row of content) {
          if (row.parentId && !row.hiddenAt && row.visibility === 'public') {
            qaAnswerCounts.set(row.parentId, (qaAnswerCounts.get(row.parentId) ?? 0) + 1)
          }
        }
      }
      for (const item of content) {
        // A Q&A answer is public only because its question is; listing it separately
        // would surface a reply without the question it belongs to.
        if (item.parentId) continue
        if (item.visibility !== 'public' || item.hiddenAt !== null) {
          continue
        }
        const isBlog = plugin.id === 'blog'
        const isQa = plugin.id === 'qa'
        // Community blogs ("佚名公开") and Q&A ("匿名提问公开") may surface publicly without
        // exposing author identity; feed anonymous posts stay strictly members-only.
        if (item.anonymous && !isBlog && !isQa) {
          continue
        }
        const author = item.anonymous ? null : await findUser(item.authorUsername)
        // Only this community's own media route; never a foreign URL.
        const media = item.media.filter((url) => isCommunityMediaUrl(url, space.id))
        const exploreItem: ExploreItem = {
          id: item.id,
          spaceId: space.id,
          spaceSlug: space.slug,
          href: exploreItemHref(plugin.id, space.slug, item.id),
          communityHref: communityItemHref(plugin.id, space.slug, item.id),
          spaceName: space.name,
          spaceAvatarColor: space.theme.primary,
          spaceAvatarImage: space.avatarImage ?? null,
          pluginId: plugin.id,
          pluginName: plugin.name,
          ...(item.title ? { title: item.title } : {}),
          body: item.body,
          // A blog card must not print `![](/api/media/...)` as text: use the same
          // teaser/cover rules as the blog index, including Markdown-embedded images.
          excerpt: isBlog ? blogExcerpt(item.body, 180) : item.body,
          cover: isBlog ? blogCover(item, space.id) : (media[0] ?? null),
          media,
          createdAt: item.createdAt,
          authorName: item.anonymous
            ? isBlog
              ? '佚名'
              : '匿名'
            : (author?.displayName ?? item.authorUsername),
          authorColor: item.anonymous ? '#8C8982' : (author?.avatarColor ?? '#64748b'),
          authorImage: item.anonymous ? null : (author?.avatarImage ?? null),
          ...(item.anonymous ? { anonymous: true } : {}),
          ...(isQa ? { answerCount: qaAnswerCounts.get(item.id) ?? 0 } : {}),
          ...(isBlog && item.category ? { categoryLabel: blogCategoryLabel(item.category) } : {}),
          ...(isQa && item.category ? { categoryLabel: qaCategoryLabel(item.category) } : {}),
        }
        if (isBlog) {
          const key = `${item.authorUsername}:${originalOf(item)}`
          const candidate = {
            item: exploreItem,
            isOriginal: !item.originalId,
            spaceCreatedAt: space.createdAt,
          }
          const existing = blogCandidates.get(key)
          if (!existing || preferBlogCandidate(candidate, existing)) {
            blogCandidates.set(key, candidate)
          }
        } else {
          items.push(exploreItem)
        }
      }
    }

    // Mini programs are not Content rows: the community owner/admin publishes one to
    // explore explicitly, and only a public community with a live, visible program
    // lists it. Read-time filtering keeps a stale flag from leaking after a switch.
    if ((!filterKinds || filterKinds.has('programs')) && plugins.some((plugin) => plugin.id === 'programs')) {
      let published: MiniProgram[]
      try {
        published = exploredPrograms(await loadPrograms(space.id))
      } catch {
        published = []
      }
      for (const program of published) {
        const version = program.live
        if (!version) continue
        items.push({
          id: program.id,
          spaceId: space.id,
          spaceSlug: space.slug,
          href: exploreItemHref('programs', space.slug, program.id),
          communityHref: communityItemHref('programs', space.slug, program.id),
          spaceName: space.name,
          spaceAvatarColor: space.theme.primary,
          spaceAvatarImage: space.avatarImage ?? null,
          pluginId: 'programs',
          pluginName: '小程序',
          title: version.title,
          // Programs carry no text body; the card shows the category instead.
          body: '',
          excerpt: '',
          cover: null,
          media: [],
          createdAt: program.exploreAt ?? program.updatedAt,
          // The community is the public face of a program; its author is not exposed.
          authorName: space.name,
          authorColor: space.theme.primary,
          authorImage: null,
          program: {
            title: version.title,
            category: version.category ?? PROGRAM_DEFAULT_CATEGORY,
          },
        })
      }
    }
  }

  for (const candidate of blogCandidates.values()) {
    items.push(candidate.item)
  }

  return items.sort((left, right) => right.createdAt - left.createdAt).slice(0, limit)
}

function preferBlogCandidate(
  candidate: { item: ExploreItem; isOriginal: boolean; spaceCreatedAt: number },
  current: { item: ExploreItem; isOriginal: boolean; spaceCreatedAt: number },
): boolean {
  if (candidate.isOriginal !== current.isOriginal) return candidate.isOriginal
  if (candidate.spaceCreatedAt !== current.spaceCreatedAt) {
    return candidate.spaceCreatedAt < current.spaceCreatedAt
  }
  if (candidate.item.spaceSlug !== current.item.spaceSlug) {
    return candidate.item.spaceSlug < current.item.spaceSlug
  }
  return candidate.item.id < current.item.id
}

/**
 * Explore items as portal-stream rows.
 *
 * 探索 is a Space of its own kind, so it should render with the SAME cards, spacing and
 * grid rules as a community's streams. `PortalCard` and `StreamSection` are the single
 * visual language; this adapter is the only place that knows explore has its own item
 * shape. The community name is the identity on the card (the author stays hidden for
 * programs, and a public post already shows its author inside the card meta).
 */
export function exploreStreamItems(items: ExploreItem[]): PortalStreamItem[] {
  return items.map((item) => ({
    id: item.id,
    pluginId: item.pluginId,
    ...(item.title ? { title: item.title } : {}),
    excerpt: item.excerpt,
    media: item.cover ? [item.cover] : [],
    createdAt: item.createdAt,
    // A program's public face is its community, not its author; its "author" cell reads
    // as the plugin kind so the card does not print the community name twice.
    authorName: item.program ? '小程序' : item.authorName,
    authorColor: item.program ? item.spaceAvatarColor : item.authorColor,
    authorImage: item.program ? null : item.authorImage,
    anonymous: Boolean(item.anonymous),
    mine: false,
    href: item.href,
    ...(typeof item.answerCount === 'number' ? { answerCount: item.answerCount } : {}),
    // The card's meta line names the source community for every kind.
    categoryLabel: item.categoryLabel ? `${item.spaceName} · ${item.categoryLabel}` : item.spaceName,
    visibility: 'public' as const,
  }))
}
