import { isDeepStrictEqual } from 'node:util'
import { blogCommentCounts, blogExcerpt, listBlogPosts } from './blog'
import { parsePortalLayouts, portalLegacySnapshot } from './portal-layout'
import { insertStudioPlacement } from './portal-studio-modules'
import { likeInfo } from './blog-social'
import { listContentView } from './content'
import { listQaQuestions } from './qa'
import { listProgramMetas } from './programs'
import { applyManualOrder, getSpaceContentOrder } from './content-order'
import { programCategoryLabel } from './program-categories'
import { blogBoardOfTopic, blogCategoryLabel } from './blog-categories'
import { blogBoardCover } from './feed-covers'
import { qaCategoryLabel } from './qa-categories'
import { isCommunityMediaUrl } from './media-url'
import { p } from './paths'
import { withLock } from './store'
import { appendCommunityAudit } from './audit'
import { loadCommunityManifest, saveCommunityManifest } from './plugins/host'
import { officialPlugins } from './plugins/registry'
import { getSpaceById } from './communities'
import { isModulePluginAllowed } from './plugin-catalog'
import { loadUsers } from './users'
import { MAX_TOTAL_STREAM_ITEMS } from './portal-modules'
import {
  clampPortalLimit,
  isStoredPortal,
  layoutFromPortal,
  legacyPortalModules,
  normalizePortalConfig,
  parsePortalConfig,
} from './portal-config'
import type { ResolvedPortalModuleKind } from './portal-config'
import type { ResolvedPortalModule } from './portal-config'
import type { ContentView, Membership, PluginManifest, PortalConfig, Space, User } from './types'

/**
 * Space home modules. The ordered list is authoritative; `preset` only records which
 * starter produced it. The same plugin may appear many times: stream rows are partitioned
 * in page order, so a later blog stream continues where the earlier one stopped.
 */

export {
  DEFAULT_PORTAL_LIMIT,
  MAX_PORTAL_LIMIT,
  MAX_PORTAL_MODULES,
  PORTAL_PRESETS,
  clampPortalLimit,
  defaultModuleConfig,
  effectivePreset,
  isPortalPreset,
  layoutFromPortal,
  legacyPortalModules,
  makeModule,
  moduleModesFor,
  normalizePortalConfig,
  parsePortalConfig,
  portalModulesForEdit,
  resolvePortalModules,
  starterModules,
} from './portal-config'
export type { ResolvedPortalModule, PortalPreset } from './portal-config'

function ensureHeaderInstall(manifest: Awaited<ReturnType<typeof loadCommunityManifest>>): void {
  if (manifest.plugins.some((install) => install.id === 'space-header')) return
  const header = officialPlugins['space-header']
  if (header) {
    manifest.plugins.unshift({ id: header.id, version: header.version, enabled: true, config: {} })
  }
}

export async function savePortalConfig(
  spaceId: string,
  raw: unknown,
  actor: string,
  options?: { ensureInLayouts?: readonly string[] },
): Promise<PortalConfig> {
  // Full saves predate grid edits; ignore layout data from a stale client.
  const portal = parsePortalConfig(raw && typeof raw === 'object' && !Array.isArray(raw)
    ? { ...raw, layouts: undefined, legacySnapshot: undefined, publishedLayout: undefined }
    : raw)
  // The UI catalogs are per kind; enforce the same rule on the server so a crafted
  // request cannot put the site-wide explore feed into a community/home.
  const space = await getSpaceById(spaceId)
  if (!space) throw new Error('invalid_space')
  if (portal.modules.some((module) => !isModulePluginAllowed(space.kind, module.pluginId))) {
    throw new Error('invalid_portal')
  }
  await withLock(p.spaceManifest(spaceId), async () => {
    const manifest = await loadCommunityManifest(spaceId)
    // A legacy space edits its way into the new model; install the header plugin so the
    // identity module remains a first-class, toggleable plugin afterwards. Explore has a
    // fixed page head and deliberately excludes the space-header module from its catalog.
    if (space.kind !== 'explore') ensureHeaderInstall(manifest)
    const latest = normalizePortalConfig(manifest.portal)
    const previousModuleIds = new Set((latest?.modules ?? []).map((module) => module.id))
    const currentModuleIds = new Set(portal.modules.map((module) => module.id))
    const newlyAddedIds = portal.modules
      .filter((module) => !previousModuleIds.has(module.id))
      .map((module) => module.id)
    const ensureIds = [
      ...new Set([
        ...newlyAddedIds,
        ...(options?.ensureInLayouts ?? []).filter((id) => currentModuleIds.has(id)),
      ]),
    ]
    if (latest?.layouts) {
      let nextLayouts = parsePortalLayouts(latest.layouts, portal.modules, true)
      for (const moduleId of ensureIds) {
        nextLayouts = insertStudioPlacement(nextLayouts, 'desktop', moduleId, null)
        nextLayouts = insertStudioPlacement(nextLayouts, 'mobile', moduleId, null)
      }
      portal.layouts = nextLayouts
      portal.legacySnapshot = portalLegacySnapshot(latest)
    } else if (latest?.legacySnapshot) portal.legacySnapshot = latest.legacySnapshot
    if (portal.legacySnapshot && ensureIds.length > 0) {
      const snapSet = new Set(portal.legacySnapshot.moduleIds)
      const missingInSnap = ensureIds.filter((id) => !snapSet.has(id))
      if (missingInSnap.length > 0) {
        portal.legacySnapshot = {
          ...portal.legacySnapshot,
          moduleIds: [...portal.legacySnapshot.moduleIds, ...missingInSnap],
        }
      }
    }
    if (latest?.publishedLayout) portal.publishedLayout = latest.publishedLayout
    if (!portal.layoutSync && latest?.layoutSync) portal.layoutSync = latest.layoutSync
    manifest.portal = portal
    // Keep the legacy string list authoritative for templates and old readers. The
    // ordered modules come first; everything else already in layout (chat, join plugins,
    // unlisted installs) trails so templates do not silently lose it.
    const moduleIds = layoutFromPortal(portal)
    const rest = manifest.layout.filter((pluginId) => !moduleIds.includes(pluginId))
    manifest.layout = [...moduleIds, ...rest]
    await saveCommunityManifest(spaceId, manifest)
  })
  await appendCommunityAudit(spaceId, {
    actor,
    action: 'portal.update',
    targetType: 'portal',
    targetId: spaceId,
    // Never write text-block content into the audit log; a count is enough.
    meta: { preset: portal.preset ?? null, moduleCount: portal.modules.length },
  })
  return portal
}

export function portalSnapshot(manifest: Awaited<ReturnType<typeof loadCommunityManifest>>, kind: ResolvedPortalModuleKind): PortalConfig {
  const stored = isStoredPortal(manifest.portal) ? normalizePortalConfig(manifest.portal) : null
  if (stored) return stored
  const fallback = {
    ...(manifest.portal?.preset ? { preset: manifest.portal.preset } : {}),
    modules: legacyPortalModules(manifest, kind),
  }
  // Some pre-instance manifests already have space appearance settings.
  return normalizePortalConfig({ ...manifest.portal, ...fallback, layouts: undefined }) ?? fallback
}

/** Layout-only writes never change module config, installs, or the legacy order. */
export async function savePortalLayouts(spaceId: string, actor: string, input: unknown): Promise<PortalConfig> {
  if (!input || typeof input !== 'object' || !('expected' in input) || !('layouts' in input)) {
    throw new Error('invalid_portal')
  }
  const rawSync = 'layoutSync' in input ? (input as { layoutSync?: unknown }).layoutSync : undefined
  if (
    rawSync !== undefined &&
    rawSync !== 'linked' &&
    rawSync !== 'content' &&
    rawSync !== 'independent'
  ) {
    throw new Error('invalid_portal')
  }
  return updatePortalSnapshot(spaceId, actor, input.expected, (current) => {
    if (input.layouts === null) {
      if (!current.layouts) throw new Error('invalid_portal')
      current.legacySnapshot = portalLegacySnapshot(current)
      current.publishedLayout = 'legacy'
      return
    }
    const layouts = parsePortalLayouts(input.layouts, current.modules)
    current.legacySnapshot = portalLegacySnapshot(current)
    if (!current.layouts) current.publishedLayout = 'grid'
    current.layouts = layouts
    if (rawSync !== undefined) current.layoutSync = rawSync
  })
}

export async function publishPortalLayout(spaceId: string, actor: string, input: unknown): Promise<PortalConfig> {
  if (!input || typeof input !== 'object' || !('expected' in input) || !('target' in input) ||
    (input.target !== 'legacy' && input.target !== 'grid')) throw new Error('invalid_portal')
  const target = input.target
  return updatePortalSnapshot(spaceId, actor, input.expected, (current) => {
    if (!current.layouts && !current.legacySnapshot) throw new Error('invalid_portal')
    if (target === 'grid' && !current.layouts) throw new Error('invalid_portal')
    current.legacySnapshot = portalLegacySnapshot(current)
    current.publishedLayout = target
  })
}

export async function editPortalModule(spaceId: string, actor: string, input: unknown): Promise<PortalConfig> {
  if (!input || typeof input !== 'object' || !('expected' in input) || !('module' in input)) throw new Error('invalid_portal')
  const [module] = parsePortalConfig({ modules: [input.module] }).modules
  return updatePortalSnapshot(spaceId, actor, input.expected, (current) => {
    const old = current.modules.find((entry) => entry.id === module.id)
    if (!old || old.pluginId !== module.pluginId) throw new Error('invalid_portal')
    current.modules = current.modules.map((entry) => entry.id === module.id ? module : entry)
  })
}

async function updatePortalSnapshot(spaceId: string, actor: string, rawExpected: unknown,
  edit: (portal: PortalConfig) => void): Promise<PortalConfig> {
  const space = await getSpaceById(spaceId)
  if (!space || space.kind === 'explore') throw new Error('invalid_portal')
  const expected = parsePortalConfig(rawExpected)
  const saved = await withLock(p.spaceManifest(spaceId), async () => {
    const manifest = await loadCommunityManifest(spaceId)
    const current = portalSnapshot(manifest, space.kind)
    if (!isDeepStrictEqual(current, expected)) throw new Error('portal_conflict')
    edit(current)
    manifest.portal = current
    await saveCommunityManifest(spaceId, manifest)
    return current
  })
  await appendCommunityAudit(spaceId, {
    actor,
    action: 'portal.update',
    targetType: 'portal',
    targetId: spaceId,
    meta: { moduleCount: saved.modules.length },
  })
  return saved
}

/**
 * Read the portal for an edit, converting a legacy layout into explicit instances (with
 * the same deterministic ids the page rendered) on first write. Inline module edits call
 * this so a legacy page does not need a separate "save layout" step first.
 */
export async function loadEditablePortal(
  spaceId: string,
  kind: 'community' | 'home' | 'explore',
): Promise<PortalConfig> {
  return withLock(p.spaceManifest(spaceId), async () => {
    const manifest = await loadCommunityManifest(spaceId)
    if (kind !== 'explore') ensureHeaderInstall(manifest)
    if (isStoredPortal(manifest.portal)) {
      const stored = normalizePortalConfig(manifest.portal)
      if (stored) {
        await saveCommunityManifest(spaceId, manifest)
        return stored
      }
    }
    const modules = legacyPortalModules(manifest, kind)
    const portal: PortalConfig = {
      ...(manifest.portal?.preset ? { preset: manifest.portal.preset } : {}),
      modules,
    }
    manifest.portal = portal
    manifest.layout = [...new Set([...layoutFromPortal(portal), ...manifest.layout])]
    await saveCommunityManifest(spaceId, manifest)
    return portal
  })
}

// ---------------------------------------------------------------------------
// Home streams
// ---------------------------------------------------------------------------

export interface PortalStreamItem {
  id: string
  pluginId: string
  title?: string
  excerpt: string
  media: string[]
  createdAt: number
  authorName: string | null
  authorColor: string | null
  authorImage: string | null
  anonymous: boolean
  mine: boolean
  href: string
  answerCount?: number
  chars?: number
  categoryLabel?: string
  visibility?: ContentView['visibility']
  likeCount?: number
  commentCount?: number
  coverPreset?: string | null
}

export interface PortalStream {
  /** The module instance that owns this slice of the plugin's stream. */
  moduleId: string
  pluginId: string
  pluginName: string
  route: string
  items: PortalStreamItem[]
}

type StreamRow = ContentView & { answerCount?: number }
type ProgramRow = { id: string; title: string; ts: number; category?: string }

function excerptOf(body: string, length = 120): string {
  const text = body.replace(/\s+/g, ' ').trim()
  return text.length > length ? `${text.slice(0, length)}…` : text
}

function firstLocalImage(body: string, spaceId: string): string | null {
  const match = /!\[[^\]]*\]\(([^)\s]+)\)/.exec(body)
  return match && isCommunityMediaUrl(match[1], spaceId) ? match[1] : null
}

function routeOf(plugin: PluginManifest): string {
  const nav = plugin.surfaces.find((surface) => surface.type === 'nav')
  return nav && nav.type === 'nav' ? nav.route : plugin.id
}

/**
 * Read every stream module on the page in one pass per plugin. Instances of the same
 * plugin are partitioned in module order with a moving offset, so content never repeats;
 * hidden rows are excluded before slicing so they do not consume a module's limit.
 *
 * The home page is server-rendered, so this adds no client requests.
 */
export async function loadPortalStreams(input: {
  community: Space
  viewer: User
  membership: Membership | null
  modules: ResolvedPortalModule[]
}): Promise<PortalStream[]> {
  const streamModules = input.modules.filter((module) => module.mode === 'stream')
  if (streamModules.length === 0) return []

  // One users read for the whole portal; each list would otherwise re-read users.json
  // once per rendered row.
  const users = new Map((await loadUsers()).map((user) => [user.username, user] as const))
  const base = {
    community: input.community,
    viewer: input.viewer,
    membership: input.membership,
    users,
    excludeHidden: true,
  }
  const spaceBase =
    input.community.kind === 'home'
      ? `/h/${input.community.slug}`
      : input.community.kind === 'explore'
        ? '/explore'
        : `/c/${input.community.slug}`

  // How many rows each plugin needs in total; later modules continue after earlier ones.
  const totals = new Map<string, number>()
  for (const module of streamModules) {
    totals.set(module.plugin.id, (totals.get(module.plugin.id) ?? 0) + clampPortalLimit(module.limit))
  }

  const rows = new Map<string, StreamRow[]>()
  const programRows = new Map<string, ProgramRow[]>()
  for (const [pluginId, total] of totals) {
    const limit = Math.min(total, MAX_TOTAL_STREAM_ITEMS)
    try {
      if (pluginId === 'blog') {
        rows.set(pluginId, await listBlogPosts({ ...base, limit }))
      } else if (pluginId === 'qa') {
        rows.set(pluginId, await listQaQuestions({ ...base, limit }))
      } else if (pluginId === 'feed') {
        rows.set(pluginId, await listContentView({ ...base, pluginId: 'feed', limit }))
      } else if (pluginId === 'programs') {
        const [metas, manualOrder] = await Promise.all([
          listProgramMetas(input.community.id),
          getSpaceContentOrder(input.community.id, 'programs'),
        ])
        const sorted = applyManualOrder(
          metas
            .filter((program) => program.live && !program.hiddenAt)
            .sort((a, b) => (b.live?.ts ?? 0) - (a.live?.ts ?? 0)),
          manualOrder,
        )
        programRows.set(
          pluginId,
          sorted
            .slice(0, limit)
            .map((program) => ({
              id: program.id,
              title: program.live!.title,
              ts: program.live!.ts,
              ...(program.live!.category ? { category: program.live!.category } : {}),
            })),
        )
      }
    } catch {
      // A broken plugin must not take the whole home down; it simply has no rows.
      rows.set(pluginId, [])
    }
  }

  const offsets = new Map<string, number>()
  const streams: PortalStream[] = []
  for (const module of streamModules) {
    if (module.plugin.id === 'programs') {
      const all = programRows.get(module.plugin.id) ?? []
      const start = offsets.get(module.plugin.id) ?? 0
      const slice = all.slice(start, start + clampPortalLimit(module.limit))
      offsets.set(module.plugin.id, start + slice.length)
      streams.push({
        moduleId: module.id,
        pluginId: module.plugin.id,
        pluginName: module.plugin.name,
        route: routeOf(module.plugin),
        items: slice.map((program) => ({
          id: program.id,
          pluginId: 'programs',
          title: program.title,
          excerpt: programCategoryLabel(program.category),
          media: [],
          createdAt: program.ts,
          authorName: null,
          authorColor: null,
          authorImage: null,
          anonymous: false,
          mine: false,
          href: `${spaceBase}/programs/${program.id}`,
        })),
      })
      continue
    }

    const list = rows.get(module.plugin.id) ?? []
    const start = offsets.get(module.plugin.id) ?? 0
    const slice = list.slice(start, start + clampPortalLimit(module.limit))
    offsets.set(module.plugin.id, start + slice.length)

    let items: PortalStreamItem[] = []
    if (module.plugin.id === 'blog') {
      const likes = await likeInfo(
        input.community.id,
        slice.map((post) => post.id),
        input.viewer.username,
      )
      const comments = await blogCommentCounts(input.community.id)
      items = slice.map((post) => {
        const bodyImage = firstLocalImage(post.body, input.community.id)
        return {
          id: post.id,
          pluginId: 'blog',
          title: post.title,
          excerpt: blogExcerpt(post.body, 90),
          media: [
            ...post.media.filter((url) => isCommunityMediaUrl(url, input.community.id)),
            ...(bodyImage ? [bodyImage] : []),
          ].slice(0, 1),
          createdAt: post.createdAt,
          authorName: post.authorName,
          authorColor: post.authorColor,
          authorImage: post.authorImage,
          anonymous: post.anonymous,
          mine: post.mine,
          href: `${spaceBase}/blog/${post.id}?from=home`,
          chars: [...post.body].length,
          categoryLabel: blogCategoryLabel(post.category),
          visibility: post.visibility,
          likeCount: likes.get(post.id)?.count ?? 0,
          commentCount: comments.get(post.id) ?? 0,
          coverPreset: blogBoardCover(blogBoardOfTopic(post.category), {
            id: post.id,
            title: post.title,
            body: post.body,
            categoryLabel: blogCategoryLabel(post.category),
          }),
        }
      })
    } else if (module.plugin.id === 'qa') {
      items = slice.map((question) => ({
        id: question.id,
        pluginId: 'qa',
        title: question.title,
        excerpt: excerptOf(question.body, 90),
        media: [],
        createdAt: question.createdAt,
        authorName: question.authorName,
        authorColor: question.authorColor,
        authorImage: question.authorImage,
        anonymous: question.anonymous,
        mine: question.mine,
        href: `${spaceBase}/qa/${question.id}?from=home`,
        answerCount: question.answerCount ?? 0,
        chars: [...question.body].length,
        categoryLabel: qaCategoryLabel(question.category),
        visibility: question.visibility,
      }))
    } else if (module.plugin.id === 'feed') {
      items = slice.map((post) => ({
        id: post.id,
        pluginId: 'feed',
        excerpt: excerptOf(post.body, 120),
        media: post.media.filter((url) => isCommunityMediaUrl(url, input.community.id)).slice(0, 1),
        createdAt: post.createdAt,
        authorName: post.authorName,
        authorColor: post.authorColor,
        authorImage: post.authorImage,
        anonymous: post.anonymous,
        mine: post.mine,
        href: `${spaceBase}/feed`,
      }))
    } else {
      continue
    }

    streams.push({
      moduleId: module.id,
      pluginId: module.plugin.id,
      pluginName: module.plugin.name,
      route: routeOf(module.plugin),
      items,
    })
  }
  return streams
}
