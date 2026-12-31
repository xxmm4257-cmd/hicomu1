import { loadMembers, loadSpaces } from './communities'
import { loadContent } from './content'
import { getEnabledPlugins } from './plugins/host'
import { exploredPrograms, loadPrograms } from './programs'
import type { Space } from './types'

export interface DiscoverableCommunity {
  id: string
  slug: string
  name: string
  intro: string
  avatarColor: string
  avatarImage: string | null
  memberCount: number
  publicBlogCount: number
  publicQaCount: number
  publicProgramCount: number
  featured: boolean
  featuredAt: number | null
  createdAt: number
}

export interface DiscoveryAdminRow {
  id: string
  slug: string
  name: string
  avatarColor: string
  avatarImage: string | null
  memberCount: number
  discoverable: boolean
  featuredAt: number | null
  discoveryBlockedAt: number | null
  createdAt: number
}

/**
 * Only non-hidden, public communities whose managers opted into discovery (and not blocked
 * by site admins) appear in public community showcases.
 */
export function isCommunityDiscoverable(space: Space): boolean {
  return (
    space.kind === 'community' &&
    !space.hiddenAt &&
    space.visibility === 'public' &&
    space.discoverable === true &&
    !space.discoveryBlockedAt
  )
}

async function countPublicItems(spaceId: string): Promise<{
  publicBlogCount: number
  publicQaCount: number
  publicProgramCount: number
}> {
  let plugins
  try {
    plugins = await getEnabledPlugins(spaceId)
  } catch {
    return { publicBlogCount: 0, publicQaCount: 0, publicProgramCount: 0 }
  }
  const enabled = new Set(plugins.map((p) => p.id))
  const [blogs, qas, programs] = await Promise.all([
    enabled.has('blog')
      ? loadContent(spaceId, 'blog').catch(() => [])
      : Promise.resolve([]),
    enabled.has('qa')
      ? loadContent(spaceId, 'qa').catch(() => [])
      : Promise.resolve([]),
    enabled.has('programs')
      ? loadPrograms(spaceId).catch(() => [])
      : Promise.resolve([]),
  ])
  const publicBlogCount = blogs.filter(
    (item) => !item.parentId && item.visibility === 'public' && !item.hiddenAt,
  ).length
  const publicQaCount = qas.filter(
    (item) => !item.parentId && item.visibility === 'public' && !item.hiddenAt,
  ).length
  const publicProgramCount = exploredPrograms(programs).length
  return { publicBlogCount, publicQaCount, publicProgramCount }
}

export async function listDiscoverableCommunities(limit = 50): Promise<DiscoverableCommunity[]> {
  const candidates = (await loadSpaces()).filter(isCommunityDiscoverable)
  const rows = await Promise.all(
    candidates.map(async (space) => {
      const [members, counts] = await Promise.all([
        loadMembers(space.id),
        countPublicItems(space.id),
      ])
      return {
        id: space.id,
        slug: space.slug,
        name: space.name,
        intro: space.intro,
        avatarColor: space.theme.primary,
        avatarImage: space.avatarImage ?? null,
        memberCount: members.length,
        ...counts,
        featured: Boolean(space.featuredAt),
        featuredAt: space.featuredAt ?? null,
        createdAt: space.createdAt,
      } satisfies DiscoverableCommunity
    }),
  )
  return rows
    .sort((a, b) => {
      if (a.featured !== b.featured) return a.featured ? -1 : 1
      if (a.featured && b.featured && a.featuredAt !== b.featuredAt) {
        return (b.featuredAt ?? 0) - (a.featuredAt ?? 0)
      }
      if (a.memberCount !== b.memberCount) return b.memberCount - a.memberCount
      return b.createdAt - a.createdAt
    })
    .slice(0, limit)
}

export async function listDiscoveryAdminRows(): Promise<DiscoveryAdminRow[]> {
  const publicCommunities = (await loadSpaces()).filter(
    (space) => space.kind === 'community' && !space.hiddenAt && space.visibility === 'public',
  )
  const rows = await Promise.all(
    publicCommunities.map(async (space) => {
      const members = await loadMembers(space.id)
      return {
        id: space.id,
        slug: space.slug,
        name: space.name,
        avatarColor: space.theme.primary,
        avatarImage: space.avatarImage ?? null,
        memberCount: members.length,
        discoverable: space.discoverable === true,
        featuredAt: space.featuredAt ?? null,
        discoveryBlockedAt: space.discoveryBlockedAt ?? null,
        createdAt: space.createdAt,
      } satisfies DiscoveryAdminRow
    }),
  )
  return rows.sort((a, b) => {
    const aFeat = Boolean(a.featuredAt) && !a.discoveryBlockedAt
    const bFeat = Boolean(b.featuredAt) && !b.discoveryBlockedAt
    if (aFeat !== bFeat) return aFeat ? -1 : 1
    if (a.discoverable !== b.discoverable) return a.discoverable ? -1 : 1
    return b.memberCount - a.memberCount
  })
}
