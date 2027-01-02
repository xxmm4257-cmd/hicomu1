import { randomBytes } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { getMembership, getSpaceById, loadSpaces } from './communities'
import { findUser, isSiteAdmin } from './users'
import { p } from './paths'
import { readJson, withLock, writeJsonAtomic } from './store'
import {
  COMMUNITY_PLUGIN_CODE_MAX,
  COMMUNITY_PLUGIN_DESCRIPTION_MAX,
  COMMUNITY_PLUGIN_ICONS,
  COMMUNITY_PLUGIN_ID_RE,
  COMMUNITY_PLUGIN_NAME_MAX,
  COMMUNITY_PLUGIN_PERMISSIONS,
  COMMUNITY_PLUGIN_STORAGE_BYTES,
  COMMUNITY_PLUGIN_VERSION_RE,
  PLUGIN_PUBLISH_TIERS,
  PLUGIN_SCOPES,
  buildCustomPluginSurfaces,
  normalizeEmbedDomains,
  normalizePluginLibs,
  parseConfigSchema,
  type PluginSurfaceKind,
} from './community-plugin-shared'
import type {
  CommunityPluginRecord,
  CommunityPluginVersion,
  Permission,
  PluginLibId,
  PluginManifest,
  PluginPublishTier,
  PluginScope,
  PluginSurface,
  Space,
} from './types'

export {
  COMMUNITY_PLUGIN_CODE_MAX,
  COMMUNITY_PLUGIN_DESCRIPTION_MAX,
  COMMUNITY_PLUGIN_ICONS,
  COMMUNITY_PLUGIN_ID_RE,
  COMMUNITY_PLUGIN_NAME_MAX,
  COMMUNITY_PLUGIN_PERMISSIONS,
  COMMUNITY_PLUGIN_STORAGE_BYTES,
  COMMUNITY_PLUGIN_VERSION_RE,
  DEFAULT_EMBED_DOMAINS,
  PLUGIN_LIB_CATALOG,
  PLUGIN_LIB_IDS,
  PLUGIN_PUBLISH_TIERS,
  PLUGIN_SCOPES,
  defaultConfigFromSchema,
  normalizeEmbedDomain,
  normalizeEmbedDomains,
  normalizePluginLibs,
  parseConfigSchema,
} from './community-plugin-shared'

/**
 * The unified authored plugin registry (M4 + Phase A).
 *
 * Three publish tiers coexist cleanly in the same registry:
 *   - `site` (M4 legacy default): submitted by a community builder+, waits for site admin
 *     approval before entering the site-wide shared library;
 *   - `space`: authored for one home (owner) or community (owner/admin/builder), usable
 *     immediately inside its origin space with instant version snapshots & rollback;
 *   - `private`: author-only draft/personal plugin, immediately usable in Studio preview
 *     and the author's own home.
 *
 * The code never runs on our origin. The host page mounts it in an opaque-origin iframe
 * and talks to it over a small postMessage RPC; see lib/plugin-runtime.ts.
 */

const NAME_MAX = COMMUNITY_PLUGIN_NAME_MAX
const DESCRIPTION_MAX = COMMUNITY_PLUGIN_DESCRIPTION_MAX
const NOTE_MAX = 500
const VERSIONS_MAX = 100

type RegistryFile = {
  version: 1
  plugins: Record<string, CommunityPluginRecord>
}

const registryCache = new Map<string, { size: number; mtimeMs: number; data: RegistryFile }>()

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function isCommunityPluginId(pluginId: string): boolean {
  return COMMUNITY_PLUGIN_ID_RE.test(pluginId)
}

/** The route shape a custom plugin page uses under `/c/<slug>` or `/h/<slug>`. */
export function communityPluginRoute(pluginId: string): string {
  return `p/${pluginId}`
}

export function newCommunityPluginId(): string {
  return `cp-${randomBytes(6).toString('hex')}`
}

export function effectivePublishTier(record: CommunityPluginRecord): PluginPublishTier {
  return record.publishTier && PLUGIN_PUBLISH_TIERS.includes(record.publishTier)
    ? record.publishTier
    : 'site'
}

export function effectiveScope(manifest: Omit<PluginManifest, 'version'>): PluginScope {
  return manifest.scope && PLUGIN_SCOPES.includes(manifest.scope) ? manifest.scope : 'both'
}

function normalizeVersion(raw: unknown): CommunityPluginVersion | null {
  if (!isRecord(raw)) return null
  if (typeof raw.version !== 'string' || !COMMUNITY_PLUGIN_VERSION_RE.test(raw.version)) return null
  const status = raw.status
  if (status !== 'pending' && status !== 'approved' && status !== 'rejected') return null
  if (typeof raw.submittedAt !== 'number' || !Number.isFinite(raw.submittedAt)) return null
  const out: CommunityPluginVersion = {
    version: raw.version,
    status,
    submittedAt: raw.submittedAt,
  }
  if (typeof raw.reviewedAt === 'number' && Number.isFinite(raw.reviewedAt)) out.reviewedAt = raw.reviewedAt
  if (typeof raw.reviewedBy === 'string' && raw.reviewedBy) out.reviewedBy = raw.reviewedBy
  if (typeof raw.note === 'string' && raw.note) out.note = raw.note.slice(0, NOTE_MAX)
  if (typeof raw.siteApproved === 'boolean') out.siteApproved = raw.siteApproved
  return out
}

function normalizeRecord(pluginId: string, raw: unknown): CommunityPluginRecord | null {
  if (!isRecord(raw)) return null
  if (!isRecord(raw.manifest)) return null
  const manifest = raw.manifest
  if (manifest.id !== pluginId || manifest.kind !== 'community') return null
  if (typeof manifest.name !== 'string' || typeof manifest.description !== 'string') return null
  if (typeof raw.originSpaceId !== 'string' || typeof raw.authorUsername !== 'string') return null
  if (typeof raw.createdAt !== 'number' || !Number.isFinite(raw.createdAt)) return null
  if (!Array.isArray(raw.versions)) return null
  const versions = raw.versions
    .map((version) => normalizeVersion(version))
    .filter((version): version is CommunityPluginVersion => version !== null)
    .slice(0, VERSIONS_MAX)
  if (versions.length === 0) return null

  const publishTier =
    typeof raw.publishTier === 'string' && PLUGIN_PUBLISH_TIERS.includes(raw.publishTier as PluginPublishTier)
      ? (raw.publishTier as PluginPublishTier)
      : undefined
  const originSpaceKind =
    raw.originSpaceKind === 'home' || raw.originSpaceKind === 'community' || raw.originSpaceKind === 'explore'
      ? raw.originSpaceKind
      : undefined

  const normalizedManifest: Omit<PluginManifest, 'version'> = {
    ...(manifest as unknown as Omit<PluginManifest, 'version'>),
    id: pluginId,
    kind: 'community',
    libs: normalizePluginLibs(manifest.libs),
    embedDomains: normalizeEmbedDomains(manifest.embedDomains),
  }
  if (typeof manifest.scope === 'string' && PLUGIN_SCOPES.includes(manifest.scope as PluginScope)) {
    normalizedManifest.scope = manifest.scope as PluginScope
  }

  const rawFork = isRecord(raw.forkedFrom) ? raw.forkedFrom : null
  const forkedFrom =
    rawFork &&
    typeof rawFork.pluginId === 'string' &&
    typeof rawFork.version === 'string' &&
    typeof rawFork.authorUsername === 'string' &&
    typeof rawFork.name === 'string'
      ? {
          pluginId: rawFork.pluginId,
          version: rawFork.version,
          authorUsername: rawFork.authorUsername,
          name: rawFork.name.slice(0, NAME_MAX),
        }
      : undefined

  const record: CommunityPluginRecord = {
    id: pluginId,
    originSpaceId: raw.originSpaceId,
    ...(originSpaceKind ? { originSpaceKind } : {}),
    authorUsername: raw.authorUsername,
    createdAt: raw.createdAt,
    ...(publishTier ? { publishTier } : {}),
    manifest: normalizedManifest,
    versions,
    ...(forkedFrom ? { forkedFrom } : {}),
  }
  if (typeof raw.delistedAt === 'number' && Number.isFinite(raw.delistedAt)) record.delistedAt = raw.delistedAt
  if (raw.delistedAt === null) record.delistedAt = null
  return record
}

function normalizeRegistry(raw: unknown): RegistryFile {
  const out: RegistryFile = { version: 1, plugins: {} }
  if (!isRecord(raw) || !isRecord(raw.plugins)) return out
  for (const [pluginId, value] of Object.entries(raw.plugins)) {
    if (!COMMUNITY_PLUGIN_ID_RE.test(pluginId)) continue
    const record = normalizeRecord(pluginId, value)
    if (record) out.plugins[pluginId] = record
  }
  return out
}

async function loadRegistry(): Promise<RegistryFile> {
  const file = p.pluginRegistry()
  let stat: Awaited<ReturnType<typeof fs.stat>> | null = null
  try {
    stat = await fs.stat(file)
    const hit = registryCache.get(file)
    if (hit && hit.size === stat.size && hit.mtimeMs === stat.mtimeMs) return hit.data
  } catch {
    // Missing registry: an empty library below.
  }
  const data = normalizeRegistry(await readJson<unknown>(file, { version: 1, plugins: {} }))
  if (stat) registryCache.set(file, { size: stat.size, mtimeMs: stat.mtimeMs, data })
  return data
}

async function saveRegistry(registry: RegistryFile): Promise<void> {
  const file = p.pluginRegistry()
  await writeJsonAtomic(file, registry)
  registryCache.delete(file)
}

export function currentApprovedVersion(record: CommunityPluginRecord): CommunityPluginVersion | null {
  let best: CommunityPluginVersion | null = null
  for (const version of record.versions) {
    if (version.status !== 'approved') continue
    const at = version.reviewedAt ?? version.submittedAt
    const bestAt = best ? best.reviewedAt ?? best.submittedAt : -1
    if (!best || at >= bestAt) best = version
  }
  return best
}

/** Latest version approved by a site admin for the public site-wide library. */
export function currentSiteApprovedVersion(
  record: CommunityPluginRecord,
): CommunityPluginVersion | null {
  if (effectivePublishTier(record) !== 'site' || record.delistedAt) return null
  let best: CommunityPluginVersion | null = null
  for (const version of record.versions) {
    if (version.status !== 'approved' || version.siteApproved !== true) continue
    const at = version.reviewedAt ?? version.submittedAt
    const bestAt = best ? best.reviewedAt ?? best.submittedAt : -1
    if (!best || at >= bestAt) best = version
  }
  return best
}

export function latestSubmittedVersion(record: CommunityPluginRecord): CommunityPluginVersion | null {
  if (record.versions.length === 0) return null
  return record.versions[record.versions.length - 1]
}

/** The manifest for one exact approved version, or the current approved one. */
export function manifestForVersion(
  record: CommunityPluginRecord,
  version?: string,
  options?: { publicOnly?: boolean },
): PluginManifest | null {
  if (record.delistedAt) return null
  const publicOnly = options?.publicOnly === true
  let chosen: CommunityPluginVersion | null
  if (version === undefined) {
    chosen = publicOnly ? currentSiteApprovedVersion(record) : currentApprovedVersion(record)
  } else {
    chosen =
      record.versions.find(
        (entry) =>
          entry.version === version &&
          entry.status === 'approved' &&
          (!publicOnly || entry.siteApproved === true),
      ) ?? null
  }
  if (!chosen) return null
  return { ...record.manifest, version: chosen.version }
}

/** Check whether a given plugin record is authorized to be installed/run in `space`. */
export function isRecordAvailableForSpace(
  record: CommunityPluginRecord,
  space: Pick<Space, 'id' | 'kind' | 'ownerUsername'>,
  viewerUsername?: string,
): boolean {
  if (record.delistedAt) return false
  const tier = effectivePublishTier(record)
  if (tier === 'site') {
    if (record.originSpaceId === space.id) return currentApprovedVersion(record) !== null
    return currentSiteApprovedVersion(record) !== null
  }
  if (tier === 'space') {
    return record.originSpaceId === space.id && currentApprovedVersion(record) !== null
  }
  // private: usable in the author's own home or by the author themselves
  return (
    record.originSpaceId === space.id ||
    (space.kind === 'home' && space.ownerUsername === record.authorUsername) ||
    (viewerUsername !== undefined && record.authorUsername === viewerUsername)
  )
}

export async function getCommunityPluginRecord(
  pluginId: string,
): Promise<CommunityPluginRecord | null> {
  if (!isCommunityPluginId(pluginId)) return null
  return (await loadRegistry()).plugins[pluginId] ?? null
}

export async function listCommunityPluginRecords(): Promise<CommunityPluginRecord[]> {
  return Object.values((await loadRegistry()).plugins).sort((a, b) => b.createdAt - a.createdAt)
}

export async function listCommunityPluginsByAuthor(
  username: string,
): Promise<CommunityPluginRecord[]> {
  return (await listCommunityPluginRecords()).filter(
    (record) => record.authorUsername === username,
  )
}

/** Site-wide approved public plugin library (publishTier === 'site'). */
export async function listApprovedCommunityPlugins(): Promise<PluginManifest[]> {
  return (await listCommunityPluginRecords()).flatMap((record) => {
    if (effectivePublishTier(record) !== 'site') return []
    const manifest = manifestForVersion(record, undefined, { publicOnly: true })
    return manifest ? [manifest] : []
  })
}

/** Approved site plugins keyed by id. */
export async function approvedCommunityPluginMap(): Promise<Map<string, PluginManifest>> {
  return new Map(
    (await listApprovedCommunityPlugins()).map((plugin) => [plugin.id, plugin] as const),
  )
}

/**
 * All plugins usable inside a specific space (home or community):
 *   1. Approved site-wide plugins
 *   2. Space-tier plugins belonging to this space
 *   3. Private plugins belonging to the home owner / origin space
 */
export async function listPluginsForSpace(
  spaceId: string,
  viewerUsername?: string,
): Promise<PluginManifest[]> {
  const space = await getSpaceById(spaceId)
  if (!space) return []
  const records = await listCommunityPluginRecords()
  const out: PluginManifest[] = []
  for (const record of records) {
    if (!isRecordAvailableForSpace(record, space, viewerUsername)) continue
    const publicOnly = effectivePublishTier(record) === 'site' && record.originSpaceId !== space.id
    const manifest = manifestForVersion(record, undefined, { publicOnly })
    if (manifest) out.push(manifest)
  }
  return out
}

export async function spacePluginMap(
  spaceId: string,
  viewerUsername?: string,
): Promise<Map<string, PluginManifest>> {
  return new Map(
    (await listPluginsForSpace(spaceId, viewerUsername)).map((plugin) => [plugin.id, plugin] as const),
  )
}

export interface ApprovedCommunityPluginEntry {
  manifest: PluginManifest
  originSpaceId: string
  authorUsername: string
  publishTier?: PluginPublishTier
}

/** Library rows for the community settings page. */
export async function listApprovedCommunityPluginEntries(
  spaceId?: string,
): Promise<ApprovedCommunityPluginEntry[]> {
  const space = spaceId ? await getSpaceById(spaceId) : null
  return (await listCommunityPluginRecords()).flatMap((record) => {
    const tier = effectivePublishTier(record)
    if (tier !== 'site') {
      if (!space || !isRecordAvailableForSpace(record, space)) return []
    }
    const publicOnly = tier === 'site' && (!space || record.originSpaceId !== space.id)
    const manifest = manifestForVersion(record, undefined, { publicOnly })
    return manifest
      ? [
          {
            manifest,
            originSpaceId: record.originSpaceId,
            authorUsername: record.authorUsername,
            publishTier: tier,
          },
        ]
      : []
  })
}

export async function resolveCommunityPluginManifest(
  pluginId: string,
  version?: string,
  spaceId?: string,
): Promise<PluginManifest | null> {
  const record = await getCommunityPluginRecord(pluginId)
  if (!record) return null
  const tier = effectivePublishTier(record)
  if (tier !== 'site') {
    if (!spaceId) return null
    const space = await getSpaceById(spaceId)
    if (!space || !isRecordAvailableForSpace(record, space)) return null
  }
  const publicOnly = tier === 'site' && (!spaceId || record.originSpaceId !== spaceId)
  return manifestForVersion(record, version, { publicOnly })
}

export async function getCommunityPluginCode(
  pluginId: string,
  version: string,
): Promise<string | null> {
  if (!isCommunityPluginId(pluginId) || !COMMUNITY_PLUGIN_VERSION_RE.test(version)) return null
  try {
    const code = await fs.readFile(p.pluginPackage(pluginId, version), 'utf8')
    return code.slice(0, COMMUNITY_PLUGIN_CODE_MAX)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
}

/** Check whether `actor` can author/edit space-tier plugins inside `spaceId`. */
export async function canAuthorInSpace(
  spaceId: string,
  actor: string,
): Promise<{ ok: boolean; space: Space | null; role: string | null }> {
  const space = await getSpaceById(spaceId)
  if (!space || space.hiddenAt) return { ok: false, space: null, role: null }
  if (space.kind === 'home') {
    return space.ownerUsername === actor
      ? { ok: true, space, role: 'owner' }
      : { ok: false, space, role: null }
  }
  if (space.kind === 'community') {
    const membership = await getMembership(spaceId, actor)
    if (
      membership &&
      (membership.role === 'owner' || membership.role === 'admin' || membership.role === 'builder')
    ) {
      return { ok: true, space, role: membership.role }
    }
    return { ok: false, space, role: membership?.role ?? null }
  }
  if (space.kind === 'explore') {
    const u = await findUser(actor)
    return isSiteAdmin(u)
      ? { ok: true, space, role: 'admin' }
      : { ok: false, space, role: null }
  }
  return { ok: false, space, role: null }
}

function charLength(value: string): number {
  return [...value].length
}

function assertText(value: unknown, field: string, max: number, min = 1): string {
  if (typeof value !== 'string') throw new Error(`invalid_${field}`)
  const trimmed = value.trim()
  if (charLength(trimmed) < min || charLength(trimmed) > max) throw new Error(`invalid_${field}`)
  return trimmed
}

function normalizePermissions(raw: unknown): Permission[] {
  if (raw === undefined) return []
  if (!Array.isArray(raw)) throw new Error('invalid_permissions')
  const out: Permission[] = []
  for (const entry of raw) {
    if (typeof entry !== 'string') throw new Error('invalid_permissions')
    if (!COMMUNITY_PLUGIN_PERMISSIONS.includes(entry as Permission)) {
      throw new Error('invalid_permissions')
    }
    const permission = entry as Permission
    if (!out.includes(permission)) out.push(permission)
  }
  return out
}

function nextAutoVersion(existing: CommunityPluginRecord | undefined): string {
  if (!existing || existing.versions.length === 0) return '0.1.0'
  let maxMajor = 0
  let maxMinor = 1
  let maxPatch = 0
  for (const entry of existing.versions) {
    const parts = entry.version.split('.').map((n) => Number.parseInt(n, 10))
    if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) continue
    if (
      parts[0] > maxMajor ||
      (parts[0] === maxMajor && parts[1] > maxMinor) ||
      (parts[0] === maxMajor && parts[1] === maxMinor && parts[2] >= maxPatch)
    ) {
      maxMajor = parts[0]
      maxMinor = parts[1]
      maxPatch = parts[2] + 1
    }
  }
  if (maxPatch > 999) {
    maxMinor += 1
    maxPatch = 0
  }
  if (maxMinor > 999) {
    maxMajor += 1
    maxMinor = 0
  }
  return `${maxMajor}.${maxMinor}.${maxPatch}`
}

async function writePluginCodeFile(pluginId: string, version: string, code: string): Promise<void> {
  const packageFile = p.pluginPackage(pluginId, version)
  await fs.mkdir(path.dirname(packageFile), { recursive: true })
  const tmp = `${packageFile}.${process.pid}.${Date.now()}.tmp`
  await fs.writeFile(tmp, code, 'utf8')
  await fs.rename(tmp, packageFile)
}

export interface SubmitCommunityPluginInput {
  actor: string
  /** Used when creating a plugin; ignored (and must match) for later versions. */
  communityId: string
  /** Present when submitting a new version of an existing plugin. */
  pluginId?: string
  name: string
  description: string
  version: string
  icon: string
  permissions: unknown
  code: string
  configSchema?: unknown
  libs?: unknown
  embedDomains?: unknown
  surfaceKinds?: PluginSurfaceKind[]
  surfaces?: unknown
}

/**
 * Submit a new site-library plugin, or a new version of one the caller already owns (M4 flow).
 * The code package is written immediately; the version stays pending until a site admin approves it.
 */
export async function submitCommunityPlugin(
  input: SubmitCommunityPluginInput,
): Promise<{ pluginId: string; version: string; originSpaceId: string }> {
  const version = typeof input.version === 'string' ? input.version.trim() : ''
  if (!COMMUNITY_PLUGIN_VERSION_RE.test(version)) throw new Error('invalid_version')
  const code = typeof input.code === 'string' ? input.code : ''
  if (!code.trim()) throw new Error('empty_code')
  if (code.includes('\u0000')) throw new Error('invalid_code')
  if (Buffer.byteLength(code, 'utf8') > COMMUNITY_PLUGIN_CODE_MAX) throw new Error('code_too_large')
  if (!COMMUNITY_PLUGIN_ICONS.includes(input.icon as (typeof COMMUNITY_PLUGIN_ICONS)[number])) {
    throw new Error('invalid_icon')
  }
  const permissions = normalizePermissions(input.permissions)
  if (permissions.includes('nav.external')) {
    const actorUser = await findUser(input.actor)
    if (!actorUser || !isSiteAdmin(actorUser)) throw new Error('admin_only_permission')
  }

  const registry = await loadRegistry()
  const existing = input.pluginId ? registry.plugins[input.pluginId] : undefined
  if (input.pluginId && !existing) throw new Error('unknown_plugin')
  if (existing && existing.authorUsername !== input.actor) throw new Error('forbidden')

  const originSpaceId = existing?.originSpaceId ?? input.communityId
  if (existing && input.communityId && input.communityId !== originSpaceId) {
    throw new Error('wrong_community')
  }
  if (!originSpaceId) throw new Error('invalid_community')

  const membership = await getMembership(originSpaceId, input.actor)
  if (
    !membership ||
    (membership.role !== 'owner' && membership.role !== 'admin' && membership.role !== 'builder')
  ) {
    throw new Error('forbidden')
  }

  const pluginId = existing?.id ?? newCommunityPluginId()
  const name = existing ? existing.manifest.name : assertText(input.name, 'name', NAME_MAX)
  const description = existing
    ? existing.manifest.description
    : assertText(input.description, 'description', DESCRIPTION_MAX)

  if (existing) {
    if (existing.versions.some((entry) => entry.version === version)) throw new Error('version_exists')
    if (existing.versions.some((entry) => entry.status === 'pending')) throw new Error('version_pending')
    if (existing.versions.length >= VERSIONS_MAX) throw new Error('too_many_versions')
  }

  const surfaces: PluginSurface[] =
    input.surfaces !== undefined || input.surfaceKinds !== undefined
      ? buildCustomPluginSurfaces({
          pluginId,
          name,
          route: communityPluginRoute(pluginId),
          surfaceKinds: input.surfaceKinds,
          rawSurfaces: input.surfaces,
        })
      : [
          { type: 'nav', label: name, route: communityPluginRoute(pluginId) },
          { type: 'home-module', slot: 'main', size: 'full' },
        ]

  const manifest: Omit<PluginManifest, 'version'> = {
    id: pluginId,
    name,
    author: input.actor,
    kind: 'community',
    icon: input.icon,
    description,
    surfaces,
    permissions,
    storage: { scope: 'community', quotaBytes: COMMUNITY_PLUGIN_STORAGE_BYTES },
    configSchema: input.configSchema ? (parseConfigSchema(input.configSchema) as unknown as Record<string, unknown>) : { type: 'object', properties: {} },
    visibility: { default: 'members', max: 'members' },
    supportsAnonymous: true,
    core: false,
    scope: 'both',
    libs: normalizePluginLibs(input.libs),
    embedDomains: normalizeEmbedDomains(input.embedDomains),
  }

  await writePluginCodeFile(pluginId, version, code)

  await withLock(p.pluginRegistry(), async () => {
    const latest = await loadRegistry()
    const record = latest.plugins[pluginId]
    if (existing) {
      if (!record) throw new Error('unknown_plugin')
      if (record.versions.some((entry) => entry.version === version)) throw new Error('version_exists')
      if (record.versions.some((entry) => entry.status === 'pending')) throw new Error('version_pending')
      // Never elevate publishTier to 'site' on submission; only site admin approval may do so.
      record.versions.push({ version, status: 'pending', submittedAt: Date.now() })
    } else {
      if (record) throw new Error('version_exists')
      latest.plugins[pluginId] = {
        id: pluginId,
        originSpaceId,
        originSpaceKind: 'community',
        authorUsername: input.actor,
        createdAt: Date.now(),
        publishTier: 'site',
        manifest,
        versions: [{ version, status: 'pending', submittedAt: Date.now() }],
      }
    }
    await saveRegistry(latest)
  })

  return { pluginId, version, originSpaceId }
}

export interface SaveAuthorPluginInput {
  actor: string
  spaceId: string
  pluginId?: string
  publishTier?: 'private' | 'space'
  scope?: PluginScope
  name: string
  description: string
  icon?: string
  version?: string
  permissions?: unknown
  configSchema?: unknown
  libs?: PluginLibId[] | unknown
  embedDomains?: string[] | unknown
  surfaceKinds?: PluginSurfaceKind[]
  surfaces?: unknown
  code: string
  note?: string
}

/**
 * Instant authoring save for homes (owner) and communities (owner/admin/builder).
 * No site-admin gate: writes a version snapshot and marks it immediately usable within
 * the origin space (or privately). Supports updating name/description/schema/libs/surfaces
 * cleanly across iterations in Studio and MCP.
 */
export async function saveAuthorPlugin(input: SaveAuthorPluginInput): Promise<{
  pluginId: string
  version: string
  originSpaceId: string
  publishTier: 'private' | 'space'
  manifest: PluginManifest
}> {
  const auth = await canAuthorInSpace(input.spaceId, input.actor)
  if (!auth.ok || !auth.space) throw new Error('forbidden')

  const code = typeof input.code === 'string' ? input.code : ''
  if (!code.trim()) throw new Error('empty_code')
  if (code.includes('\u0000')) throw new Error('invalid_code')
  if (Buffer.byteLength(code, 'utf8') > COMMUNITY_PLUGIN_CODE_MAX) throw new Error('code_too_large')

  const icon =
    typeof input.icon === 'string' &&
    COMMUNITY_PLUGIN_ICONS.includes(input.icon as (typeof COMMUNITY_PLUGIN_ICONS)[number])
      ? input.icon
      : 'puzzle'
  const permissions = normalizePermissions(input.permissions)
  if (permissions.includes('nav.external')) {
    const actorUser = await findUser(input.actor)
    if (!actorUser || !isSiteAdmin(actorUser)) throw new Error('admin_only_permission')
  }
  const libs = normalizePluginLibs(input.libs)
  const embedDomains = normalizeEmbedDomains(input.embedDomains)
  const configSchema = parseConfigSchema(input.configSchema) as unknown as Record<string, unknown>
  const publishTier: 'private' | 'space' = input.publishTier === 'private' ? 'private' : 'space'

  const registry = await loadRegistry()
  const existing = input.pluginId ? registry.plugins[input.pluginId] : undefined
  if (input.pluginId && !existing) throw new Error('unknown_plugin')
  if (existing) {
    // Either the author, or a builder+/owner of the origin space (for space-tier collaboration).
    const sameOrigin = existing.originSpaceId === input.spaceId
    const isAuthor = existing.authorUsername === input.actor
    if (!isAuthor && !(sameOrigin && effectivePublishTier(existing) === 'space')) {
      throw new Error('forbidden')
    }
    if (!sameOrigin) throw new Error('wrong_space')
  }

  const pluginId = existing?.id ?? newCommunityPluginId()
  const name = assertText(input.name || existing?.manifest.name || '', 'name', NAME_MAX)
  const description = assertText(
    input.description || existing?.manifest.description || name,
    'description',
    DESCRIPTION_MAX,
  )
  const scope: PluginScope =
    input.scope && PLUGIN_SCOPES.includes(input.scope)
      ? input.scope
      : auth.space.kind === 'home'
        ? 'home'
        : 'both'

  const requestedVersion = typeof input.version === 'string' ? input.version.trim() : ''
  const version = requestedVersion
    ? (() => {
        if (!COMMUNITY_PLUGIN_VERSION_RE.test(requestedVersion)) throw new Error('invalid_version')
        if (existing?.versions.some((v) => v.version === requestedVersion)) {
          throw new Error('version_exists')
        }
        return requestedVersion
      })()
    : nextAutoVersion(existing)

  const surfaces = buildCustomPluginSurfaces({
    pluginId,
    name,
    route: communityPluginRoute(pluginId),
    surfaceKinds: input.surfaceKinds,
    rawSurfaces: input.surfaces ?? (existing && !input.surfaceKinds ? existing.manifest.surfaces : undefined),
  })

  const manifestBase: Omit<PluginManifest, 'version'> = {
    id: pluginId,
    name,
    author: existing?.authorUsername ?? input.actor,
    kind: 'community',
    icon,
    description,
    surfaces,
    permissions,
    storage: { scope: 'community', quotaBytes: COMMUNITY_PLUGIN_STORAGE_BYTES },
    configSchema,
    visibility: { default: 'members', max: 'members' },
    supportsAnonymous: true,
    core: false,
    scope,
    libs,
    embedDomains,
  }

  await writePluginCodeFile(pluginId, version, code)

  const now = Date.now()
  const note = typeof input.note === 'string' && input.note.trim() ? input.note.trim().slice(0, NOTE_MAX) : undefined

  await withLock(p.pluginRegistry(), async () => {
    const latest = await loadRegistry()
    const record = latest.plugins[pluginId]
    const newVersionEntry: CommunityPluginVersion = {
      version,
      status: 'approved',
      siteApproved: false,
      submittedAt: now,
      reviewedAt: now,
      reviewedBy: input.actor,
      ...(note ? { note } : {}),
    }
    if (record) {
      record.manifest = manifestBase
      if (effectivePublishTier(record) !== 'site') {
        record.publishTier = publishTier
      }
      record.versions.push(newVersionEntry)
      if (record.versions.length > VERSIONS_MAX) {
        record.versions = record.versions.slice(-VERSIONS_MAX)
      }
    } else {
      latest.plugins[pluginId] = {
        id: pluginId,
        originSpaceId: input.spaceId,
        originSpaceKind: auth.space!.kind,
        authorUsername: input.actor,
        createdAt: now,
        publishTier,
        manifest: manifestBase,
        versions: [newVersionEntry],
      }
    }
    await saveRegistry(latest)
  })

  return {
    pluginId,
    version,
    originSpaceId: input.spaceId,
    publishTier,
    manifest: { ...manifestBase, version },
  }
}

/** Roll back a space/private plugin by copying a previous snapshot into a new active version. */
export async function rollbackAuthorPlugin(input: {
  pluginId: string
  targetVersion: string
  actor: string
}): Promise<{ pluginId: string; version: string; restoredFrom: string }> {
  const record = await getCommunityPluginRecord(input.pluginId)
  if (!record) throw new Error('unknown_plugin')
  const auth = await canAuthorInSpace(record.originSpaceId, input.actor)
  const isAuthor = record.authorUsername === input.actor
  if (!isAuthor && !auth.ok) throw new Error('forbidden')

  const code = await getCommunityPluginCode(record.id, input.targetVersion)
  if (!code) throw new Error('unknown_version')

  const nextVer = nextAutoVersion(record)
  await writePluginCodeFile(record.id, nextVer, code)

  const now = Date.now()
  await withLock(p.pluginRegistry(), async () => {
    const latest = await loadRegistry()
    const current = latest.plugins[record.id]
    if (!current) throw new Error('unknown_plugin')
    current.versions.push({
      version: nextVer,
      status: 'approved',
      siteApproved: false,
      submittedAt: now,
      reviewedAt: now,
      reviewedBy: input.actor,
      note: `回滚自 ${input.targetVersion}`,
    })
    if (current.versions.length > VERSIONS_MAX) {
      current.versions = current.versions.slice(-VERSIONS_MAX)
    }
    await saveRegistry(latest)
  })

  return { pluginId: record.id, version: nextVer, restoredFrom: input.targetVersion }
}

export type PluginReviewAction = 'approve' | 'reject' | 'delist' | 'restore'

/**
 * Site review. `delist` hides an already-listed plugin from the library and runtime; it
 * is reversible with `restore`. Rejection only applies to a pending version.
 */
export async function reviewCommunityPlugin(input: {
  pluginId: string
  action: PluginReviewAction
  actor: string
  version?: string
  note?: string
}): Promise<void> {
  if (!isCommunityPluginId(input.pluginId)) throw new Error('unknown_plugin')
  await withLock(p.pluginRegistry(), async () => {
    const registry = await loadRegistry()
    const record = registry.plugins[input.pluginId]
    if (!record) throw new Error('unknown_plugin')
    const now = Date.now()

    if (input.action === 'delist') {
      record.delistedAt = now
      await saveRegistry(registry)
      return
    }
    if (input.action === 'restore') {
      record.delistedAt = null
      await saveRegistry(registry)
      return
    }

    const version = input.version
    if (typeof version !== 'string' || !COMMUNITY_PLUGIN_VERSION_RE.test(version)) {
      throw new Error('invalid_version')
    }
    const target = record.versions.find(
      (entry) => entry.version === version && entry.status === 'pending',
    )
    if (!target) throw new Error('not_pending')

    if (input.action === 'approve') {
      target.status = 'approved'
      target.siteApproved = true
      target.reviewedAt = now
      target.reviewedBy = input.actor
      delete target.note
      record.publishTier = 'site'
    } else if (input.action === 'reject') {
      target.status = 'rejected'
      target.reviewedAt = now
      target.reviewedBy = input.actor
      const note = typeof input.note === 'string' ? input.note.trim() : ''
      if (note) target.note = note.slice(0, NOTE_MAX)
    } else {
      throw new Error('invalid_action')
    }
    await saveRegistry(registry)
  })
}

/**
 * Submit an existing space/private plugin (or a newer local version of an already-public plugin)
 * for site-wide publication.
 *
 * - Keeps the author's origin space running uninterrupted.
 * - Never exposes unreviewed code to other spaces until a site admin approves (unless the
 *   caller is themselves a site admin passing `autoApprove: true`).
 */
export async function submitPluginForSiteReview(input: {
  pluginId: string
  actor: string
  note?: string
  autoApprove?: boolean
}): Promise<{ pluginId: string; version: string; status: 'pending' | 'approved' }> {
  const record = await getCommunityPluginRecord(input.pluginId)
  if (!record) throw new Error('unknown_plugin')

  const auth = await canAuthorInSpace(record.originSpaceId, input.actor)
  const isAuthor = record.authorUsername === input.actor
  if (!isAuthor && !auth.ok) throw new Error('forbidden')
  if (record.versions.some((v) => v.status === 'pending')) throw new Error('version_pending')
  if (record.versions.length >= VERSIONS_MAX) throw new Error('too_many_versions')

  const latest = currentApprovedVersion(record) ?? latestSubmittedVersion(record)
  if (!latest) throw new Error('empty_code')
  const code = await getCommunityPluginCode(record.id, latest.version)
  if (!code || !code.trim()) throw new Error('empty_code')

  const actorUser = await findUser(input.actor)
  const immediate = Boolean(input.autoApprove && isSiteAdmin(actorUser))
  const nextVer = nextAutoVersion(record)
  await writePluginCodeFile(record.id, nextVer, code)

  const now = Date.now()
  const note =
    typeof input.note === 'string' && input.note.trim() ? input.note.trim().slice(0, NOTE_MAX) : undefined

  await withLock(p.pluginRegistry(), async () => {
    const registry = await loadRegistry()
    const current = registry.plugins[record.id]
    if (!current) throw new Error('unknown_plugin')
    if (current.versions.some((v) => v.status === 'pending')) throw new Error('version_pending')

    if (immediate) {
      current.publishTier = 'site'
      current.delistedAt = null
      current.versions.push({
        version: nextVer,
        status: 'approved',
        siteApproved: true,
        submittedAt: now,
        reviewedAt: now,
        reviewedBy: input.actor,
        ...(note ? { note } : {}),
      })
    } else {
      current.versions.push({
        version: nextVer,
        status: 'pending',
        submittedAt: now,
        ...(note ? { note } : {}),
      })
    }
    if (current.versions.length > VERSIONS_MAX) {
      current.versions = current.versions.slice(-VERSIONS_MAX)
    }
    await saveRegistry(registry)
  })

  return { pluginId: record.id, version: nextVer, status: immediate ? 'approved' : 'pending' }
}

/**
 * Fork an approved public plugin into a space the actor can author in, creating an independent
 * editable `space`-tier copy with attribution so users can remix it freely with AI or Expert Mode.
 */
export async function forkCommunityPlugin(input: {
  pluginId: string
  targetSpaceId: string
  actor: string
  name?: string
}): Promise<{ pluginId: string; version: string; manifest: PluginManifest }> {
  const auth = await canAuthorInSpace(input.targetSpaceId, input.actor)
  if (!auth.ok || !auth.space) throw new Error('forbidden')

  const source = await getCommunityPluginRecord(input.pluginId)
  if (!source) throw new Error('unknown_plugin')
  const sourceVer = currentSiteApprovedVersion(source)
  if (!sourceVer) throw new Error('not_public')

  const code = await getCommunityPluginCode(source.id, sourceVer.version)
  if (!code || !code.trim()) throw new Error('empty_code')

  const newId = newCommunityPluginId()
  const nextName = assertText(
    input.name?.trim() || `${source.manifest.name}（副本）`,
    'name',
    NAME_MAX,
  )
  const version = '0.1.0'
  const surfaces = source.manifest.surfaces.map((s) =>
    s.type === 'nav' ? { ...s, route: communityPluginRoute(newId), label: nextName } : { ...s },
  )
  const manifestBase: Omit<PluginManifest, 'version'> = {
    ...source.manifest,
    id: newId,
    name: nextName,
    author: input.actor,
    surfaces,
    scope: auth.space.kind === 'home' ? 'home' : 'both',
  }

  await writePluginCodeFile(newId, version, code)
  const now = Date.now()
  await withLock(p.pluginRegistry(), async () => {
    const registry = await loadRegistry()
    registry.plugins[newId] = {
      id: newId,
      originSpaceId: input.targetSpaceId,
      originSpaceKind: auth.space!.kind,
      authorUsername: input.actor,
      createdAt: now,
      publishTier: 'space',
      manifest: manifestBase,
      versions: [
        {
          version,
          status: 'approved',
          siteApproved: false,
          submittedAt: now,
          reviewedAt: now,
          reviewedBy: input.actor,
          note: `复制自 ${source.manifest.name} v${sourceVer.version}`,
        },
      ],
      forkedFrom: {
        pluginId: source.id,
        version: sourceVer.version,
        authorUsername: source.authorUsername,
        name: source.manifest.name,
      },
    }
    await saveRegistry(registry)
  })

  return { pluginId: newId, version, manifest: { ...manifestBase, version } }
}

export function suggestNextPluginVersion(existing: CommunityPluginRecord | undefined): string {
  return nextAutoVersion(existing)
}

/** Check whether `actor` can edit a plugin's metadata, versions, and HTML in the library. */
export async function canManagePluginRecord(
  record: CommunityPluginRecord,
  actor: string,
): Promise<{ ok: boolean; isSiteAdmin: boolean }> {
  const user = await findUser(actor)
  const admin = isSiteAdmin(user)
  if (admin) return { ok: true, isSiteAdmin: true }
  if (record.authorUsername === actor) return { ok: true, isSiteAdmin: false }
  const spaceAuth = await canAuthorInSpace(record.originSpaceId, actor)
  if (spaceAuth.ok && effectivePublishTier(record) !== 'private') {
    return { ok: true, isSiteAdmin: false }
  }
  return { ok: false, isSiteAdmin: false }
}

/**
 * Resolve which version (if any) of a plugin `actor` is authorized to read source code for.
 * - Authors, origin-space builders (for non-private plugins), and site admins may read the latest version.
 * - Any other logged-in user may ONLY read a site-approved public version (`currentSiteApprovedVersion`).
 */
export async function resolveReadablePluginVersion(
  record: CommunityPluginRecord,
  actor: string,
): Promise<{ ok: boolean; version: CommunityPluginVersion | null; canManage: boolean }> {
  if (record.delistedAt) {
    return { ok: false, version: null, canManage: false }
  }
  const perm = await canManagePluginRecord(record, actor)
  if (perm.ok) {
    return {
      ok: true,
      version: latestSubmittedVersion(record) ?? currentApprovedVersion(record),
      canManage: true,
    }
  }
  const publicVer = currentSiteApprovedVersion(record)
  if (publicVer) {
    return { ok: true, version: publicVer, canManage: false }
  }
  return { ok: false, version: null, canManage: false }
}

/**
 * Edit an existing plugin's metadata, version number, surfaces, libs, configSchema, and HTML
 * directly from the Plugin Library. Creates a clean versioned snapshot (or submits directly
 * to the public library when requested).
 */
export async function updatePluginInLibrary(input: {
  pluginId: string
  actor: string
  name?: string
  description?: string
  version?: string
  surfaceKinds?: PluginSurfaceKind[]
  permissions?: unknown
  libs?: unknown
  embedDomains?: unknown
  configSchema?: unknown
  code: string
  note?: string
  publishPublic?: boolean
}): Promise<{
  pluginId: string
  version: string
  status: 'approved' | 'pending'
  siteApproved: boolean
  manifest: PluginManifest
}> {
  const existing = await getCommunityPluginRecord(input.pluginId)
  if (!existing) throw new Error('unknown_plugin')
  const perm = await canManagePluginRecord(existing, input.actor)
  if (!perm.ok) throw new Error('forbidden')

  const code = typeof input.code === 'string' ? input.code : ''
  if (!code.trim()) throw new Error('empty_code')
  if (code.includes('\u0000')) throw new Error('invalid_code')
  if (Buffer.byteLength(code, 'utf8') > COMMUNITY_PLUGIN_CODE_MAX) throw new Error('code_too_large')

  const name = assertText(input.name ?? existing.manifest.name, 'name', NAME_MAX)
  const description = assertText(
    input.description ?? existing.manifest.description,
    'description',
    DESCRIPTION_MAX,
  )

  const requestedVersion = typeof input.version === 'string' ? input.version.trim() : ''
  const version = requestedVersion
    ? (() => {
        if (!COMMUNITY_PLUGIN_VERSION_RE.test(requestedVersion)) throw new Error('invalid_version')
        if (existing.versions.some((v) => v.version === requestedVersion)) {
          throw new Error('version_exists')
        }
        return requestedVersion
      })()
    : nextAutoVersion(existing)

  if (existing.versions.length >= VERSIONS_MAX) throw new Error('too_many_versions')

  const publishPublic = input.publishPublic === true
  if (publishPublic && !perm.isSiteAdmin && existing.versions.some((v) => v.status === 'pending')) {
    throw new Error('version_pending')
  }

  const permissions =
    input.permissions !== undefined
      ? normalizePermissions(input.permissions)
      : existing.manifest.permissions
  const libs =
    input.libs !== undefined ? normalizePluginLibs(input.libs) : existing.manifest.libs ?? []
  const embedDomains =
    input.embedDomains !== undefined
      ? normalizeEmbedDomains(input.embedDomains)
      : existing.manifest.embedDomains ?? []
  const configSchema =
    input.configSchema !== undefined
      ? (parseConfigSchema(input.configSchema) as unknown as Record<string, unknown>)
      : existing.manifest.configSchema
  const surfaces =
    input.surfaceKinds && input.surfaceKinds.length > 0
      ? buildCustomPluginSurfaces({
          pluginId: existing.id,
          name,
          route: communityPluginRoute(existing.id),
          surfaceKinds: input.surfaceKinds,
        })
      : existing.manifest.surfaces.map((s) => (s.type === 'nav' ? { ...s, label: name } : s))

  const manifestBase: Omit<PluginManifest, 'version'> = {
    ...existing.manifest,
    name,
    description,
    surfaces,
    permissions,
    libs,
    embedDomains,
    configSchema,
  }

  await writePluginCodeFile(existing.id, version, code)

  const now = Date.now()
  const note =
    typeof input.note === 'string' && input.note.trim() ? input.note.trim().slice(0, NOTE_MAX) : undefined

  let finalStatus: 'approved' | 'pending' = 'approved'
  let finalSiteApproved = false

  await withLock(p.pluginRegistry(), async () => {
    const registry = await loadRegistry()
    const record = registry.plugins[existing.id]
    if (!record) throw new Error('unknown_plugin')
    if (record.versions.some((v) => v.version === version)) throw new Error('version_exists')

    record.manifest = manifestBase

    if (publishPublic && perm.isSiteAdmin) {
      record.publishTier = 'site'
      record.delistedAt = null
      finalStatus = 'approved'
      finalSiteApproved = true
      record.versions.push({
        version,
        status: 'approved',
        siteApproved: true,
        submittedAt: now,
        reviewedAt: now,
        reviewedBy: input.actor,
        ...(note ? { note } : {}),
      })
    } else if (publishPublic) {
      if (record.versions.some((v) => v.status === 'pending')) throw new Error('version_pending')
      finalStatus = 'pending'
      finalSiteApproved = false
      record.versions.push({
        version,
        status: 'pending',
        submittedAt: now,
        ...(note ? { note } : {}),
      })
    } else {
      finalStatus = 'approved'
      finalSiteApproved = false
      record.versions.push({
        version,
        status: 'approved',
        siteApproved: false,
        submittedAt: now,
        reviewedAt: now,
        reviewedBy: input.actor,
        ...(note ? { note } : {}),
      })
    }
    if (record.versions.length > VERSIONS_MAX) {
      record.versions = record.versions.slice(-VERSIONS_MAX)
    }
    await saveRegistry(registry)
  })

  return {
    pluginId: existing.id,
    version,
    status: finalStatus,
    siteApproved: finalSiteApproved,
    manifest: { ...manifestBase, version },
  }
}

/** Count how many non-hidden spaces currently have each custom plugin installed and enabled. */
export async function listPublicPluginInstallCounts(): Promise<Map<string, number>> {
  const spaces = (await loadSpaces()).filter((s) => !s.hiddenAt)
  const counts = new Map<string, number>()
  await Promise.all(
    spaces.map(async (space) => {
      try {
        const manifest = await readJson<{ plugins?: Array<{ id?: string; enabled?: boolean }> }>(
          p.spaceManifest(space.id),
          {},
        )
        if (!Array.isArray(manifest.plugins)) return
        for (const install of manifest.plugins) {
          if (install && typeof install.id === 'string' && install.enabled && isCommunityPluginId(install.id)) {
            counts.set(install.id, (counts.get(install.id) ?? 0) + 1)
          }
        }
      } catch {
        // Ignore unreadable space manifests.
      }
    }),
  )
  return counts
}
