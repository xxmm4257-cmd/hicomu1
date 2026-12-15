import { p } from './paths'
import { readJson, withLock, writeJsonAtomic } from './store'
import {
  currentApprovedVersion,
  currentSiteApprovedVersion,
  effectivePublishTier,
  getCommunityPluginCode,
  getCommunityPluginRecord,
  isCommunityPluginId,
} from './community-plugins'
import { loadPluginLibSources } from './plugin-libs'
import { ensureHomeForUser } from './communities'
import { sanitizeSpaceSkin } from './portal-config'
import type { PluginManifest, SpaceBackdropConfig, SpaceSkinConfig } from './types'
import type { SerializedPluginRuntime } from '@/components/SpacePluginLayers'

export interface PersonalShellTab {
  id: string
  pluginId: string
  label: string
  enabled: boolean
  config?: Record<string, unknown>
}

export interface PersonalShellDock {
  id: string
  pluginId: string
  label?: string
  enabled: boolean
  defaultHeight?: number
  config?: Record<string, unknown>
}

export interface PersonalPluginsConfig {
  tabs: PersonalShellTab[]
  docks: PersonalShellDock[]
  skin?: SpaceSkinConfig | null
  backdrop?: SpaceBackdropConfig | null
}

export interface ResolvedPersonalDock {
  id: string
  pluginId: string
  name: string
  label: string
  defaultHeight: number
  config: Record<string, unknown>
}

export interface ResolvedPersonalTab {
  id: string
  pluginId: string
  label: string
  href: string
}

const MAX_TABS = 6
const MAX_DOCKS = 4

export async function loadPersonalPlugins(username: string): Promise<PersonalPluginsConfig> {
  const raw = await readJson<Partial<PersonalPluginsConfig>>(p.personalPlugins(username), {})
  const skin = raw.skin && typeof raw.skin === 'object' ? sanitizeSpaceSkin(raw.skin as Record<string, unknown>) : null
  const backdrop =
    raw.backdrop &&
    typeof raw.backdrop === 'object' &&
    typeof raw.backdrop.pluginId === 'string' &&
    isCommunityPluginId(raw.backdrop.pluginId)
      ? {
          pluginId: raw.backdrop.pluginId,
          enabled: raw.backdrop.enabled !== false,
          interactive: raw.backdrop.interactive === true,
          ...(raw.backdrop.config && typeof raw.backdrop.config === 'object' ? { config: raw.backdrop.config } : {}),
        }
      : null
  return {
    tabs: Array.isArray(raw.tabs)
      ? raw.tabs.filter(
          (t): t is PersonalShellTab =>
            Boolean(t && typeof t.pluginId === 'string' && isCommunityPluginId(t.pluginId) && typeof t.label === 'string'),
        ).slice(0, MAX_TABS)
      : [],
    docks: Array.isArray(raw.docks)
      ? raw.docks.filter(
          (d): d is PersonalShellDock =>
            Boolean(d && typeof d.pluginId === 'string' && isCommunityPluginId(d.pluginId)),
        ).slice(0, MAX_DOCKS)
      : [],
    ...(skin ? { skin } : {}),
    ...(backdrop ? { backdrop } : {}),
  }
}

export async function savePersonalPlugins(
  username: string,
  next: PersonalPluginsConfig,
): Promise<PersonalPluginsConfig> {
  const clean: PersonalPluginsConfig = {
    tabs: next.tabs.slice(0, MAX_TABS),
    docks: next.docks.slice(0, MAX_DOCKS),
    ...(next.skin ? { skin: sanitizeSpaceSkin(next.skin as Record<string, unknown>) } : {}),
    ...(next.backdrop && isCommunityPluginId(next.backdrop.pluginId) ? { backdrop: next.backdrop } : {}),
  }
  await withLock(p.personalPlugins(username), async () => {
    await writeJsonAtomic(p.personalPlugins(username), clean)
  })
  return clean
}

async function resolvePersonalPluginManifest(
  username: string,
  pluginId: string,
  homeSpaceId?: string,
): Promise<{ manifest: PluginManifest; version: string } | null> {
  if (!isCommunityPluginId(pluginId)) return null
  const record = await getCommunityPluginRecord(pluginId)
  if (!record || record.delistedAt) return null

  const tier = effectivePublishTier(record)
  const resolvedHomeId = homeSpaceId ?? (await ensureHomeForUser(username, username)).id
  const isPersonalOrigin =
    record.authorUsername === username || record.originSpaceId === resolvedHomeId

  let ver = null
  if (isPersonalOrigin) {
    ver = currentApprovedVersion(record)
  } else if (tier === 'site') {
    ver = currentSiteApprovedVersion(record)
  }
  if (!ver) return null

  return {
    manifest: { ...record.manifest, version: ver.version },
    version: ver.version,
  }
}

/**
 * Resolves a plugin manifest + version usable in `username`'s personal shell:
 *   - Any site-approved public plugin (serves the site-approved version)
 *   - Any plugin authored by `username` or belonging to `username`'s home
 */
export async function resolvePersonalPluginRuntime(
  username: string,
  pluginId: string,
  homeSpaceId?: string,
  options: { includeLibSources?: boolean } = {},
): Promise<{
  manifest: PluginManifest
  code: string
  libSources: string[]
} | null> {
  const resolved = await resolvePersonalPluginManifest(username, pluginId, homeSpaceId)
  if (!resolved) return null

  const code = await getCommunityPluginCode(pluginId, resolved.version)
  if (!code) return null
  const libSources =
    options.includeLibSources === false ? [] : await loadPluginLibSources(resolved.manifest.libs)
  return {
    manifest: resolved.manifest,
    code,
    libSources,
  }
}

export async function loadResolvedPersonalShell(username: string): Promise<{
  tabs: ResolvedPersonalTab[]
  docks: ResolvedPersonalDock[]
  skin: SpaceSkinConfig | null
  backdrop: SpaceBackdropConfig | null
  runtimes: Record<string, SerializedPluginRuntime>
}> {
  const cfg = await loadPersonalPlugins(username)
  const tabs: ResolvedPersonalTab[] = []
  const docks: ResolvedPersonalDock[] = []
  const runtimes: Record<string, SerializedPluginRuntime> = {}

  const extraIds = new Set<string>()
  if (cfg.backdrop?.enabled && cfg.backdrop.pluginId) extraIds.add(cfg.backdrop.pluginId)
  if (cfg.skin?.pluginId) extraIds.add(cfg.skin.pluginId)

  const enabledTabs = cfg.tabs.filter((t) => t.enabled)
  const enabledDocks = cfg.docks.filter((d) => d.enabled)
  if (extraIds.size === 0 && enabledTabs.length === 0 && enabledDocks.length === 0) {
    return {
      tabs,
      docks,
      skin: cfg.skin ?? null,
      backdrop: cfg.backdrop ?? null,
      runtimes,
    }
  }

  const home = await ensureHomeForUser(username, username)

  await Promise.all([
    ...Array.from(extraIds).map(async (pid) => {
      const rt = await resolvePersonalPluginRuntime(username, pid, home.id, {
        includeLibSources: false,
      })
      if (!rt) return
      runtimes[pid] = {
        pluginId: pid,
        name: rt.manifest.name,
        code: rt.code,
        libs: rt.manifest.libs ?? [],
        embedDomains: rt.manifest.embedDomains ?? [],
      }
    }),
    // Personal tabs only need manifest metadata (name/href), never full HTML code or library sources.
    ...enabledTabs.map(async (t) => {
      const resolved = await resolvePersonalPluginManifest(username, t.pluginId, home.id)
      if (!resolved) return
      tabs.push({
        id: t.id,
        pluginId: t.pluginId,
        label: t.label.trim().slice(0, 16) || resolved.manifest.name.slice(0, 16),
        href: `/me/p/${t.pluginId}`,
      })
    }),
    // Personal docks are closed by default; fetch full HTML runtime on demand when opened.
    ...enabledDocks.map(async (d) => {
      const resolved = await resolvePersonalPluginManifest(username, d.pluginId, home.id)
      if (!resolved) return
      const dockSurface = resolved.manifest.surfaces.find((s) => s.type === 'shell-dock')
      const defaultHeight =
        d.defaultHeight ??
        (dockSurface && dockSurface.type === 'shell-dock' && dockSurface.defaultHeight
          ? dockSurface.defaultHeight
          : 220)
      docks.push({
        id: d.id,
        pluginId: d.pluginId,
        name: resolved.manifest.name,
        label: d.label?.trim() || resolved.manifest.name.slice(0, 16),
        defaultHeight,
        config: d.config ?? {},
      })
    }),
  ])

  return {
    tabs,
    docks,
    skin: cfg.skin ?? null,
    backdrop: cfg.backdrop ?? null,
    runtimes,
  }
}
