import { randomUUID } from 'node:crypto'
import { p } from './paths'
import { readJson, readJsonCached, withLock, writeJsonAtomic } from './store'
import type {
  Space,
  SpaceManifest,
  CommunityRole,
  CommunityVisibility,
  HomeVisibility,
  Membership,
} from './types'
import { officialPlugins } from './plugins/registry'
import { makeModule, pluginHasModule, starterModules } from './portal-modules'
import { officialTemplateAsTemplate, type Template } from './templates'
import { DEFAULT_THEME } from './theme'

export { DEFAULT_THEME }

type SpacesFile = { spaces: Space[] }
type MembersFile = { members: Membership[] }
type UserCommunitiesFile = { map: Record<string, string[]> }

/** One lock for the whole spaces index: communities and homes share one file. */
const SPACES_LOCK = 'spaces-index'

const RESERVED = new Set([
  'admin', 'api', 'settings', 'login', 'register', 'messages', 'me',
  'communities', 'c', 'h', 'join', 'new', 'about', 'explore',
])

/** The site explore space is a singleton with a stable, UUID-shaped id (media needs it). */
export const EXPLORE_SPACE_ID = '00000000-0000-4000-8000-000000000001'
export const EXPLORE_SPACE_SLUG = 'explore'
const SLUG_RE = /^[a-z0-9-]{3,32}$/
/** Home addresses are the owner's HC号, so they may contain underscores too. */
const HOME_SLUG_RE = /^[a-z0-9_]{3,24}$/
const COMMUNITY_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const MEMBER_ROLES = new Set<CommunityRole>(['admin', 'builder', 'member'])

function assertValidCommunityId(id: string): void {
  if (!COMMUNITY_ID_RE.test(id)) throw new Error('invalid_community_id')
}

export function assertValidSlug(slug: string): void {
  if (!SLUG_RE.test(slug) || RESERVED.has(slug)) throw new Error('invalid_slug')
}

export function assertValidHomeSlug(slug: string): void {
  if (!HOME_SLUG_RE.test(slug)) throw new Error('invalid_slug')
}

/** Every space, both kinds. Pre-M1.5 records have no `kind` and are communities. */
export async function loadSpaces(): Promise<Space[]> {
  const data = await readJsonCached<SpacesFile>(p.spaces(), { spaces: [] })
  return data.spaces.map((space) => (space.kind ? space : { ...space, kind: 'community' as const }))
}

export async function saveSpaces(spaces: Space[]): Promise<void> {
  await writeJsonAtomic(p.spaces(), { spaces })
}

/**
 * Read-modify-write one space under the shared index lock. Settings routes use this
 * instead of loading a community list and saving it back — that older pattern would
 * drop a home created concurrently, and the lock key must be the same one homes use.
 */
export async function updateSpace(
  id: string,
  update: (space: Space) => void,
): Promise<Space | null> {
  return withLock(SPACES_LOCK, async () => {
    const spaces = await loadSpaces()
    const target = spaces.find((space) => space.id === id)
    if (!target) return null
    update(target)
    await saveSpaces(spaces)
    return target
  })
}

/** Community-kind spaces only; the switcher and join flows are community features. */
export async function loadCommunities(): Promise<Space[]> {
  return (await loadSpaces()).filter((space) => space.kind === 'community')
}

export async function listHomes(): Promise<Space[]> {
  return (await loadSpaces()).filter((space) => space.kind === 'home')
}

/**
 * Save a community list without dropping homes.
 *
 * The community settings routes load `loadCommunities()`, mutate one entry, and save;
 * writing that array back verbatim used to be fine when the file only held communities.
 * Now the same file holds homes, so this merges: homes stay, communities are replaced.
 */
export async function saveCommunities(communities: Space[]): Promise<void> {
  await withLock(SPACES_LOCK, async () => {
    // Homes and the site explore space share this file; a community-settings write must
    // never drop them.
    const others = (await loadSpaces()).filter((space) => space.kind !== 'community')
    await saveSpaces([...others, ...communities])
  })
}

/** Generic lookup; callers that know the kind should use the kind-scoped helpers. */
export async function getSpaceBySlug(slug: string): Promise<Space | null> {
  return (await loadSpaces()).find((space) => space.slug === slug) ?? null
}

export async function getSpaceById(id: string): Promise<Space | null> {
  return (await loadSpaces()).find((space) => space.id === id) ?? null
}

export async function getCommunityBySlug(slug: string): Promise<Space | null> {
  return (
    (await loadSpaces()).find((space) => space.kind === 'community' && space.slug === slug) ?? null
  )
}

/** `/c/<slug>` and `/h/<slug>` are separate namespaces; a home slug is the HC号. */
export async function getHomeBySlug(slug: string): Promise<Space | null> {
  return (await loadSpaces()).find((space) => space.kind === 'home' && space.slug === slug) ?? null
}

export async function getCommunityById(id: string): Promise<Space | null> {
  const space = await getSpaceById(id)
  return space?.kind === 'community' ? space : null
}

/** A user has at most one home; returns null when they have not created it. */
export async function getHomeForUser(username: string): Promise<Space | null> {
  return (
    (await loadSpaces()).find(
      (space) => space.kind === 'home' && space.ownerUsername === username && !space.hiddenAt,
    ) ?? null
  )
}

export async function loadMembers(spaceId: string): Promise<Membership[]> {
  assertValidCommunityId(spaceId)
  return (await readJson<MembersFile>(p.spaceMembers(spaceId), { members: [] })).members
}

export async function saveMembers(spaceId: string, members: Membership[]): Promise<void> {
  assertValidCommunityId(spaceId)
  await writeJsonAtomic(p.spaceMembers(spaceId), { members })
}

export async function getMembership(spaceId: string, username: string): Promise<Membership | null> {
  return (await loadMembers(spaceId)).find((member) => member.username === username) ?? null
}

/** The migrated HC site is community `hc`; it is the one the "site default friends" rule scopes to. */
export const HC_COMMUNITY_SLUG = 'hc'

/**
 * Everyone in the HC community is a private friend by default (the old HC site had no
 * friend step). Other communities keep the explicit DM-relation model.
 */
export async function hcMemberUsernames(): Promise<Set<string>> {
  const community = (await loadSpaces()).find(
    (space) => space.kind === 'community' && space.slug === HC_COMMUNITY_SLUG && !space.hiddenAt,
  )
  if (!community) return new Set()
  return new Set((await loadMembers(community.id)).map((member) => member.username))
}

async function loadUserCommunities(): Promise<UserCommunitiesFile> {
  return readJson<UserCommunitiesFile>(p.userCommunities(), { map: {} })
}

export async function listCommunitiesForUser(username: string): Promise<Space[]> {
  const index = await loadUserCommunities()
  const ids = new Set(index.map[username] ?? [])
  return (await loadCommunities()).filter((community) => ids.has(community.id) && !community.hiddenAt)
}

async function addUserCommunity(username: string, spaceId: string): Promise<void> {
  await withLock(p.userCommunities(), async () => {
    const index = await loadUserCommunities()
    const ids = index.map[username] ?? []
    if (!ids.includes(spaceId)) index.map[username] = [...ids, spaceId]
    await writeJsonAtomic(p.userCommunities(), index)
  })
}

async function removeUserCommunity(username: string, spaceId: string): Promise<void> {
  await withLock(p.userCommunities(), async () => {
    const index = await loadUserCommunities()
    index.map[username] = (index.map[username] ?? []).filter((id) => id !== spaceId)
    await writeJsonAtomic(p.userCommunities(), index)
  })
}

export async function createCommunity(input: {
  owner: string
  name: string
  slug: string
  intro?: string
  visibility?: CommunityVisibility
  discoverable?: boolean
  templateId?: string
  /** A validated template; wins over `templateId` when present. */
  template?: Template
}): Promise<Space> {
  assertValidSlug(input.slug)
  const name = input.name.trim()
  if (name.length < 2 || name.length > 40) throw new Error('invalid_name')
  const id = randomUUID()
  const now = Date.now()
  const template = input.template ?? officialTemplateAsTemplate(input.templateId)
  const visibility = input.visibility ?? 'private'
  const discoverable = visibility === 'public' ? (input.discoverable ?? true) : false
  const community: Space = {
    id,
    kind: 'community',
    slug: input.slug,
    name,
    intro: input.intro?.trim() ?? '',
    cover: null,
    avatarImage: null,
    ownerUsername: input.owner,
    visibility,
    ...(discoverable ? { discoverable: true } : {}),
    templateId: template.id,
    theme: template.theme,
    // Homes always use the standard blog list; communities may choose the dense HC form.
    homeStyle: template.homeStyle ?? 'standard',
    createdAt: now,
    hiddenAt: null,
  }
  // The identity header is a module plugin, but every community gets one installed by
  // default; a community without any header would look like a broken page.
  const header = officialPlugins['space-header']
  const seenPlugins = new Set<string>()
  const installs = template.plugins
    .filter((entry) => officialPlugins[entry.id] && entry.id !== 'explore')
    .map((entry) => ({
      id: entry.id,
      version: officialPlugins[entry.id].version,
      enabled: true,
      config: entry.config,
    }))
  for (const install of installs) seenPlugins.add(install.id)
  if (header && !seenPlugins.has(header.id)) {
    installs.unshift({ id: header.id, version: header.version, enabled: true, config: {} })
    seenPlugins.add(header.id)
  }
  const layout = [
    ...new Set([...(header ? [header.id] : []), ...template.layout]),
  ].filter(
    (pluginId) =>
      pluginId !== 'explore' && officialPlugins[pluginId] && pluginHasModule(officialPlugins[pluginId]),
  )
  const portal =
    template.portal ??
    {
      preset: 'entry' as const,
      modules: starterModules('entry', seenPlugins, 'community', randomUUID),
    }
  const manifest: SpaceManifest = {
    plugins: installs,
    layout,
    visibility: community.visibility,
    theme: community.theme,
    joinPluginId: template.joinPluginId,
    portal,
  }
  // Write all side files first; the slug-resolvable community index entry goes last so a
  // partial failure never leaves an ownerless community discoverable by slug.
  await writeJsonAtomic(p.spaceManifest(id), manifest)
  await saveMembers(id, [{ spaceId: id, username: input.owner, role: 'owner', joinedAt: now }])
  await addUserCommunity(input.owner, id)
  return withLock(SPACES_LOCK, async () => {
    const spaces = await loadSpaces()
    if (spaces.some((existing) => existing.kind === 'community' && existing.slug === input.slug)) {
      throw new Error('slug_taken')
    }
    spaces.push(community)
    await saveSpaces(spaces)
    return community
  })
}

/**
 * Create the user's home. A home is a `Space` with no membership table and no join
 * plugin; its visibility is self / friends / public. One per user.
 */
export async function createHome(input: {
  owner: string
  name?: string
  intro?: string
  visibility?: HomeVisibility
}): Promise<Space> {
  // The home address IS the owner's HC号; there is no custom slug field. Underscores
  // are allowed here even though community slugs forbid them.
  assertValidHomeSlug(input.owner)
  const slug = input.owner
  const name = (input.name ?? input.owner).trim()
  if (name.length < 2 || name.length > 40) throw new Error('invalid_name')

  return withLock(SPACES_LOCK, async () => {
    const spaces = await loadSpaces()
    if (spaces.some((space) => space.kind === 'home' && space.ownerUsername === input.owner)) {
      throw new Error('home_exists')
    }
    if (spaces.some((space) => space.kind === 'home' && space.slug === slug)) {
      throw new Error('slug_taken')
    }
    const id = randomUUID()
    const now = Date.now()
    const home: Space = {
      id,
      kind: 'home',
      slug,
      name,
      intro: input.intro?.trim() ?? '',
      cover: null,
      avatarImage: null,
      ownerUsername: input.owner,
      visibility: input.visibility ?? 'self',
      templateId: 'home',
      theme: DEFAULT_THEME,
      createdAt: now,
      hiddenAt: null,
    }
    // A new home starts with its identity header and personal blog enabled, and a module
    // list that already shows them. Older homes have no plugins/portal; the legacy
    // fallback gives them the same header and stream on first render.
    const seeded = [officialPlugins['space-header'], officialPlugins.blog].filter(
      (plugin): plugin is NonNullable<typeof plugin> => Boolean(plugin),
    )
    const seededIds = seeded.map((plugin) => plugin.id)
    const manifest: SpaceManifest = {
      plugins: seeded.map((plugin) => ({
        id: plugin.id,
        version: plugin.version,
        enabled: true,
        config: {},
      })),
      layout: seededIds,
      visibility: home.visibility,
      theme: home.theme,
      portal: {
        preset: 'stream',
        modules: starterModules('stream', seededIds, 'home', randomUUID),
      },
    }
    await writeJsonAtomic(p.spaceManifest(id), manifest)
    spaces.push(home)
    await saveSpaces(spaces)
    return home
  })
}

/**
 * Homes are a default product: every account has one from the first look, so an avatar
 * is always a working link. Create it lazily when the owner opens 我的 or when someone
 * follows an avatar to `/h/<HC号>`.
 *
 * HC members default to friends-only: the whole HC community is already mutual private
 * friends, so every avatar still opens while the home stays off the public web. Everyone
 * outside HC keeps the public default. The owner can change this in 家的设置. Two
 * concurrent first visits race on `createHome`'s lock; the loser reads the winner's row.
 */
export async function ensureHomeForUser(owner: string, displayName: string): Promise<Space> {
  const existing = await getHomeForUser(owner)
  if (existing) return existing
  const name = `${displayName || owner} 的家`.slice(0, 40)
  const hcMembers = await hcMemberUsernames()
  const visibility: HomeVisibility = hcMembers.has(owner) ? 'friends' : 'public'
  try {
    return await createHome({ owner, name, visibility })
  } catch (error) {
    const code = (error as Error).message
    if (code === 'home_exists' || code === 'slug_taken') {
      const raced = await getHomeBySlug(owner)
      if (raced) return raced
    }
    throw error
  }
}

export async function getExploreSpace(): Promise<Space | null> {
  return (await loadSpaces()).find((space) => space.kind === 'explore') ?? null
}

/**
 * The site explore page is a memberless, public singleton Space. It is created lazily
 * on the first /explore visit, never by a migration script. Its fixed page head carries
 * name/intro (site admins edit them), and the manifest seeds the one public-content feed;
 * site admins arrange text/image/music around it in the layout studio.
 */
export async function ensureExploreSpace(): Promise<Space> {
  const existing = await getExploreSpace()
  if (existing) return existing
  return withLock(SPACES_LOCK, async () => {
    const spaces = await loadSpaces()
    const raced = spaces.find((space) => space.kind === 'explore')
    if (raced) return raced

    const now = Date.now()
    const id = spaces.some((space) => space.id === EXPLORE_SPACE_ID) ? randomUUID() : EXPLORE_SPACE_ID
    const space: Space = {
      id,
      kind: 'explore',
      slug: EXPLORE_SPACE_SLUG,
      name: '探索',
      intro: '全站的公开内容都在这里。',
      cover: null,
      avatarImage: null,
      ownerUsername: 'system',
      visibility: 'public',
      templateId: 'explore',
      theme: DEFAULT_THEME,
      createdAt: now,
      hiddenAt: null,
    }
    const plugin = officialPlugins['explore']
    const manifest: SpaceManifest = {
      plugins: plugin ? [{ id: plugin.id, version: plugin.version, enabled: true, config: {} }] : [],
      layout: ['explore'],
      visibility: 'public',
      theme: DEFAULT_THEME,
      portal: {
        modules: [
          makeModule({ id: 'explore-feed', pluginId: 'explore', mode: 'explore', limit: 20 }),
        ],
      },
    }
    await writeJsonAtomic(p.spaceManifest(id), manifest)
    spaces.push(space)
    await saveSpaces(spaces)
    return space
  })
}

export async function addMember(spaceId: string, username: string, role: CommunityRole = 'member'): Promise<Membership> {
  return withLock(p.spaceMembers(spaceId), async () => {
    const members = await loadMembers(spaceId)
    if (members.some((member) => member.username === username)) throw new Error('already_member')
    const membership: Membership = { spaceId, username, role, joinedAt: Date.now() }
    members.push(membership)
    await saveMembers(spaceId, members)
    await addUserCommunity(username, spaceId)
    return membership
  })
}

export async function leaveCommunity(spaceId: string, username: string): Promise<void> {
  await withLock(p.spaceMembers(spaceId), async () => {
    const members = await loadMembers(spaceId)
    const member = members.find((item) => item.username === username)
    if (!member) throw new Error('not_a_member')
    if (member.role === 'owner') throw new Error('owner_must_transfer')
    await saveMembers(spaceId, members.filter((item) => item.username !== username))
  })
  await removeUserCommunity(username, spaceId)
}

export async function transferOwnership(spaceId: string, from: string, to: string): Promise<void> {
  await withLock(p.spaceMembers(spaceId), async () => {
    const members = await loadMembers(spaceId)
    const owner = members.find((item) => item.username === from)
    const next = members.find((item) => item.username === to)
    if (!owner || owner.role !== 'owner') throw new Error('not_owner')
    if (!next) throw new Error('target_not_member')
    // Write the community pointer first (crash leaves it ahead, not behind), then roles.
    // `SPACES_LOCK` is distinct from `p.spaceMembers(...)` — no same-key nesting.
    await withLock(SPACES_LOCK, async () => {
      const spaces = await loadSpaces()
      const space = spaces.find((item) => item.id === spaceId && item.kind === 'community')
      if (!space) throw new Error('unknown_community')
      space.ownerUsername = to
      await saveSpaces(spaces)
    })
    owner.role = 'admin'
    next.role = 'owner'
    await saveMembers(spaceId, members)
  })
}

export async function setMemberRole(spaceId: string, username: string, role: Exclude<CommunityRole, 'owner'>): Promise<void> {
  if (!MEMBER_ROLES.has(role as CommunityRole)) throw new Error('cannot_change_owner')
  await withLock(p.spaceMembers(spaceId), async () => {
    const members = await loadMembers(spaceId)
    const member = members.find((item) => item.username === username)
    if (!member) throw new Error('not_a_member')
    if (member.role === 'owner') throw new Error('cannot_change_owner')
    member.role = role
    await saveMembers(spaceId, members)
  })
}
