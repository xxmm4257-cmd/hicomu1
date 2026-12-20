import { DEFAULT_THEME, getSpaceById } from '../communities'
import { p } from '../paths'
import { readJsonCached, withLock, writeJsonAtomic } from '../store'
import { appendCommunityAudit } from '../audit'
import {
  effectivePublishTier,
  getCommunityPluginCode,
  getCommunityPluginRecord,
  isRecordAvailableForSpace,
  listCommunityPluginRecords,
  manifestForVersion,
  resolveCommunityPluginManifest,
} from '../community-plugins'
import { loadPluginLibSources } from '../plugin-libs'
import { officialPlugins } from './registry'
import type { CommunityPluginRecord, PluginLibId, Space, SpaceManifest, PluginInstall, PluginManifest } from '../types'

export async function loadCommunityManifest(spaceId: string): Promise<SpaceManifest> {
  return readJsonCached<SpaceManifest>(p.spaceManifest(spaceId), {
    plugins: [],
    layout: [],
    visibility: 'private',
    theme: DEFAULT_THEME,
  })
}

export async function saveCommunityManifest(spaceId: string, manifest: SpaceManifest): Promise<void> {
  await writeJsonAtomic(p.spaceManifest(spaceId), manifest)
}

/** Official plugins live in code; custom plugins come from the unified registry. */
export async function resolvePlugin(
  pluginId: string,
  version?: string,
  spaceId?: string,
): Promise<PluginManifest> {
  const official = officialPlugins[pluginId]
  if (official) return official
  const community = await resolveCommunityPluginManifest(pluginId, version, spaceId)
  if (!community) throw new Error('unknown_plugin')
  return community
}

/**
 * Resolve an install to its active manifest. Installs with `autoUpdate: true` (the
 * default for new installs) automatically follow the latest approved version. Legacy
 * installs without `autoUpdate` stay pinned to `install.version` for production safety,
 * falling back to the latest approved version only if the pinned one is gone.
 */
async function resolveInstall(
  install: PluginInstall,
  spaceId?: string,
  preloaded?: { records: Map<string, CommunityPluginRecord>; space: Space | null },
): Promise<PluginManifest | null> {
  const official = officialPlugins[install.id]
  if (official) return official
  const record = preloaded ? preloaded.records.get(install.id) ?? null : await getCommunityPluginRecord(install.id)
  if (!record) return null
  let space: Space | null = null
  if (spaceId) {
    space = preloaded ? preloaded.space : await getSpaceById(spaceId)
    if (!space || !isRecordAvailableForSpace(record, space)) return null
  }
  const tier = effectivePublishTier(record)
  const publicOnly = tier === 'site' && (!space || record.originSpaceId !== space.id)
  if (install.autoUpdate === true) {
    return (
      manifestForVersion(record, undefined, { publicOnly }) ??
      manifestForVersion(record, install.version, { publicOnly })
    )
  }
  return (
    manifestForVersion(record, install.version, { publicOnly }) ??
    manifestForVersion(record, undefined, { publicOnly })
  )
}

export function isJoinPlugin(plugin: PluginManifest): boolean {
  return plugin.surfaces.some((surface) => surface.type === 'join')
}

export function joinPluginId(manifest: SpaceManifest): string {
  // M2 manifests name their join plugin explicitly. Anything missing, disabled, or dropped
  // from the registry falls through to the first enabled join install, so old manifests
  // and an owner disabling a plugin keep working exactly as before.
  if (manifest.joinPluginId) {
    const chosen = manifest.plugins.find((item) => item.id === manifest.joinPluginId && item.enabled)
    const plugin = chosen ? officialPlugins[chosen.id] : undefined
    if (chosen && plugin && isJoinPlugin(plugin)) return chosen.id
  }
  const install = manifest.plugins.find((item) => {
    // Skip installs that no longer exist in the registry: an orphaned id must not
    // shadow a working join plugin (or turn `no_join_plugin` into `unknown_plugin`).
    const plugin = officialPlugins[item.id]
    return item.enabled && !!plugin && isJoinPlugin(plugin)
  })
  if (!install) throw new Error('no_join_plugin')
  return install.id
}

export async function getEnabledPlugins(spaceId: string): Promise<PluginManifest[]> {
  const manifest = await loadCommunityManifest(spaceId)
  const hasCustom = manifest.plugins.some((item) => item.enabled && !officialPlugins[item.id])
  const preloaded = hasCustom
    ? {
        records: new Map((await listCommunityPluginRecords()).map((r) => [r.id, r] as const)),
        space: await getSpaceById(spaceId),
      }
    : undefined
  const out: PluginManifest[] = []
  for (const install of manifest.plugins) {
    if (!install.enabled) continue
    // A delisted or removed community plugin disappears from the shell instead of
    // taking the whole page down.
    const plugin = await resolveInstall(install, spaceId, preloaded)
    if (plugin) out.push(plugin)
  }
  return out
}

export interface InstalledPluginState {
  plugin: PluginManifest
  enabled: boolean
}

export async function getInstalledPluginStates(spaceId: string): Promise<InstalledPluginState[]> {
  const manifest = await loadCommunityManifest(spaceId)
  const hasCustom = manifest.plugins.some((item) => !officialPlugins[item.id])
  const preloaded = hasCustom
    ? {
        records: new Map((await listCommunityPluginRecords()).map((r) => [r.id, r] as const)),
        space: await getSpaceById(spaceId),
      }
    : undefined
  const out: InstalledPluginState[] = []
  for (const install of manifest.plugins) {
    const plugin = await resolveInstall(install, spaceId, preloaded)
    // Unavailable installs stay in the manifest (their data is still there) but are not
    // shown as toggles until the site relists the plugin.
    if (plugin) out.push({ plugin, enabled: install.enabled })
  }
  return out
}

export async function assertPluginEnabled(spaceId: string, pluginId: string): Promise<PluginManifest> {
  const manifest = await loadCommunityManifest(spaceId)
  const install = manifest.plugins.find((item) => item.id === pluginId && item.enabled)
  if (!install) throw new Error('plugin_disabled')
  const plugin = await resolveInstall(install, spaceId)
  if (!plugin) throw new Error('plugin_disabled')
  return plugin
}

/** The install + resolved manifest for one plugin, used by runtime routes. */
export async function getInstalledPlugin(
  spaceId: string,
  pluginId: string,
  options: { enabledOnly?: boolean } = {},
): Promise<{ install: PluginInstall; plugin: PluginManifest } | null> {
  const manifest = await loadCommunityManifest(spaceId)
  const install = manifest.plugins.find((item) => item.id === pluginId)
  if (!install) return null
  if (options.enabledOnly && !install.enabled) return null
  const plugin = await resolveInstall(install, spaceId)
  if (!plugin) return null
  return { install, plugin }
}

export interface LoadedPluginRuntime {
  install: PluginInstall
  plugin: PluginManifest
  code: string
  libSources: string[]
}

/** Load the exact sandboxed HTML and optional local library bundles an installed custom plugin pinned. */
export async function loadCommunityPluginRuntime(
  spaceId: string,
  pluginId: string,
  options: { includeLibSources?: boolean } = {},
): Promise<LoadedPluginRuntime | null> {
  const found = await getInstalledPlugin(spaceId, pluginId, { enabledOnly: true })
  if (!found || found.plugin.kind !== 'community') return null
  const code = await getCommunityPluginCode(found.plugin.id, found.plugin.version)
  if (!code) return null
  const libSources =
    options.includeLibSources === false ? [] : await loadPluginLibSources(found.plugin.libs)
  return { ...found, code, libSources }
}

export async function loadSerializedPluginRuntime(
  spaceId: string,
  pluginId: string,
): Promise<{
  pluginId: string
  name: string
  code: string
  libs: PluginLibId[]
  libSources: string[]
  embedDomains: string[]
} | null> {
  if (officialPlugins[pluginId]) return null
  const rt = await loadCommunityPluginRuntime(spaceId, pluginId, { includeLibSources: false })
  if (!rt) return null
  return {
    pluginId: rt.plugin.id,
    name: rt.plugin.name,
    code: rt.code,
    libs: rt.plugin.libs ?? [],
    libSources: [],
    embedDomains: rt.plugin.embedDomains ?? [],
  }
}

/** Load runtimes for a set of custom plugin ids active in a space (widgets, backdrop, overlays). */
export async function loadSpacePluginRuntimes(
  spaceId: string,
  pluginIds: Iterable<string>,
  options: { includeLibSources?: boolean } = { includeLibSources: false },
): Promise<Map<string, LoadedPluginRuntime>> {
  const out = new Map<string, LoadedPluginRuntime>()
  const unique = [...new Set(pluginIds)]
  await Promise.all(
    unique.map(async (pluginId) => {
      if (officialPlugins[pluginId]) return
      const rt = await loadCommunityPluginRuntime(spaceId, pluginId, options)
      if (rt) out.set(pluginId, rt)
    }),
  )
  return out
}

export async function installPlugin(spaceId: string, pluginId: string): Promise<void> {
  const plugin = await resolvePlugin(pluginId, undefined, spaceId)
  if (plugin.kind === 'community') {
    const space = await getSpaceById(spaceId)
    if (!space) throw new Error('unknown_space')
  }
  await withLock(p.spaceManifest(spaceId), async () => {
    const manifest = await loadCommunityManifest(spaceId)
    let changed = false
    const existing = manifest.plugins.find((item) => item.id === pluginId)
    if (!existing) {
      const install: PluginInstall = {
        id: pluginId,
        version: plugin.version,
        enabled: true,
        config: {},
        ...(plugin.kind === 'community' ? { autoUpdate: true } : {}),
      }
      manifest.plugins.push(install)
      changed = true
    } else if (!existing.enabled) {
      existing.enabled = true
      changed = true
    }
    // Repair path: an install that exists but lost its layout entry still gets restored.
    if (!manifest.layout.includes(pluginId)) {
      manifest.layout.push(pluginId)
      changed = true
    }
    if (changed) await saveCommunityManifest(spaceId, manifest)
  })
}

export async function setPluginEnabled(spaceId: string, pluginId: string, enabled: boolean): Promise<void> {
  const plugin = await resolvePlugin(pluginId, undefined, spaceId)
  if (plugin.core && !enabled) throw new Error('core_plugin')
  await withLock(p.spaceManifest(spaceId), async () => {
    const manifest = await loadCommunityManifest(spaceId)
    const install = manifest.plugins.find((item) => item.id === pluginId)
    if (!install) throw new Error('plugin_not_installed')
    install.enabled = enabled
    await saveCommunityManifest(spaceId, manifest)
  })
}

/**
 * Uninstall = remove the install and its placements, keep every row and package. The
 * plugin's `spaces/<id>/plugin-data/<pluginId>.json` namespace is deliberately untouched
 * (retention/cleanup is a separate, explicit operation).
 */
export async function uninstallPlugin(
  spaceId: string,
  pluginId: string,
  actor: string,
): Promise<void> {
  // Uninstall must still work for a delisted community plugin (its manifest is gone
  // from the library), so only the official core flag is consulted here.
  if (officialPlugins[pluginId]?.core) throw new Error('core_plugin')
  await withLock(p.spaceManifest(spaceId), async () => {
    const manifest = await loadCommunityManifest(spaceId)
    const before = manifest.plugins.length
    manifest.plugins = manifest.plugins.filter((item) => item.id !== pluginId)
    manifest.layout = manifest.layout.filter((id) => id !== pluginId)
    if (manifest.portal) {
      const nextPortal = { ...manifest.portal }
      if (nextPortal.modules) {
        nextPortal.modules = nextPortal.modules.filter((module) => module.pluginId !== pluginId)
      }
      if (nextPortal.backdrop?.pluginId === pluginId) {
        nextPortal.backdrop = null
      }
      if (nextPortal.overlays?.some((overlay) => overlay.pluginId === pluginId)) {
        nextPortal.overlays = nextPortal.overlays.filter((overlay) => overlay.pluginId !== pluginId)
      }
      if (nextPortal.skin?.pluginId === pluginId) {
        nextPortal.skin = { ...nextPortal.skin, pluginId: null }
      }
      manifest.portal = nextPortal
    }
    if (manifest.plugins.length === before) throw new Error('plugin_not_installed')
    await saveCommunityManifest(spaceId, manifest)
  })
  await appendCommunityAudit(spaceId, {
    actor,
    action: 'plugin.uninstall',
    targetType: 'plugin',
    targetId: pluginId,
  })
}

/** Manual upgrade: move the install to the current approved version. */
export async function upgradePlugin(spaceId: string, pluginId: string): Promise<string> {
  const plugin = await resolvePlugin(pluginId, undefined, spaceId)
  await withLock(p.spaceManifest(spaceId), async () => {
    const manifest = await loadCommunityManifest(spaceId)
    const install = manifest.plugins.find((item) => item.id === pluginId)
    if (!install) throw new Error('plugin_not_installed')
    install.version = plugin.version
    await saveCommunityManifest(spaceId, manifest)
  })
  return plugin.version
}

/**
 * Switch the space's join mechanism. Installing is lazy: picking a join plugin that was
 * never installed adds it (enabled) in the same write, and the explicit `joinPluginId`
 * wins over the old "first enabled join surface" fallback.
 */
export async function setJoinPlugin(spaceId: string, pluginId: string, actor: string): Promise<void> {
  const plugin = await resolvePlugin(pluginId)
  if (!isJoinPlugin(plugin)) throw new Error('not_join_plugin')
  await withLock(p.spaceManifest(spaceId), async () => {
    const manifest = await loadCommunityManifest(spaceId)
    const existing = manifest.plugins.find((item) => item.id === pluginId)
    if (existing) {
      existing.enabled = true
    } else {
      manifest.plugins.push({ id: pluginId, version: plugin.version, enabled: true, config: {} })
    }
    manifest.joinPluginId = pluginId
    await saveCommunityManifest(spaceId, manifest)
  })
  await appendCommunityAudit(spaceId, {
    actor,
    action: 'join.set',
    targetType: 'plugin',
    targetId: pluginId,
  })
}

export async function updatePluginConfig(
  spaceId: string,
  pluginId: string,
  config: Record<string, unknown>,
): Promise<void> {
  await resolvePlugin(pluginId, undefined, spaceId)
  await withLock(p.spaceManifest(spaceId), async () => {
    const manifest = await loadCommunityManifest(spaceId)
    const install = manifest.plugins.find((item) => item.id === pluginId)
    if (!install) throw new Error('plugin_not_installed')
    install.config = config
    await saveCommunityManifest(spaceId, manifest)
  })
}
