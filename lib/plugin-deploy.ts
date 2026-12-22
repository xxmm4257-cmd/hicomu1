import { randomUUID } from 'node:crypto'
import { canAuthorInSpace, defaultConfigFromSchema, resolveCommunityPluginManifest } from './community-plugins'
import { installPlugin, loadCommunityManifest, setPluginEnabled, upgradePlugin } from './plugins/host'
import { loadEditablePortal, savePortalConfig } from './portal'
import { sanitizeSpaceSkin } from './portal-config'
import { makeModule } from './portal-modules'
import type { PortalConfig, SpaceOverlayConfig } from './types'
import type { PluginSurfaceKind } from './community-plugin-shared'

export interface DeployPluginToSpaceInput {
  actor: string
  spaceId: string
  pluginId: string
  surface: PluginSurfaceKind
  title?: string
  config?: Record<string, unknown>
  /** For `space-backdrop`. */
  interactive?: boolean
  /** For `space-overlay`. */
  trigger?: SpaceOverlayConfig['trigger']
  hotkey?: string
  label?: string
}

/**
 * One-click deploy used by both the in-app Studio and the external MCP Server:
 *   1. Checks authoring permission in `spaceId` (home owner or community owner/admin/builder)
 *   2. Installs (or upgrades) the plugin to its latest approved/space version
 *   3. Mounts it cleanly into the requested space surface (`home-widget` / `space-backdrop` / `space-overlay` / `page`)
 */
export async function deployPluginToSpace(input: DeployPluginToSpaceInput): Promise<{
  spaceId: string
  pluginId: string
  version: string
  surface: PluginSurfaceKind
  url: string
}> {
  const auth = await canAuthorInSpace(input.spaceId, input.actor)
  if (!auth.ok || !auth.space) throw new Error('forbidden')

  const plugin = await resolveCommunityPluginManifest(input.pluginId, undefined, input.spaceId)
  if (!plugin) throw new Error('unknown_plugin')

  // Install or upgrade pinned version to latest, and ensure it is enabled.
  const manifest = await loadCommunityManifest(input.spaceId)
  const existingInstall = manifest.plugins.find((entry) => entry.id === input.pluginId)
  if (!existingInstall) {
    await installPlugin(input.spaceId, input.pluginId)
  } else {
    if (!existingInstall.enabled) {
      await setPluginEnabled(input.spaceId, input.pluginId, true)
    }
    await upgradePlugin(input.spaceId, input.pluginId)
  }

  const mergedConfig: Record<string, unknown> = {
    ...defaultConfigFromSchema(plugin.configSchema),
    ...(input.config ?? {}),
  }

  if (input.surface !== 'page') {
    const portal: PortalConfig = await loadEditablePortal(input.spaceId, auth.space.kind)
    let ensuredModuleId: string | null = null
    if (input.surface === 'home-widget') {
      const existingIdx = portal.modules.findIndex((m) => m.pluginId === input.pluginId)
      if (existingIdx >= 0) {
        ensuredModuleId = portal.modules[existingIdx].id
        portal.modules[existingIdx] = {
          ...portal.modules[existingIdx],
          mode: 'widget',
          ...(input.title ? { title: input.title } : {}),
          config: { ...portal.modules[existingIdx].config, ...mergedConfig },
        }
      } else {
        ensuredModuleId = randomUUID()
        portal.modules.push(
          makeModule({
            id: ensuredModuleId,
            pluginId: input.pluginId,
            mode: 'widget',
            title: input.title || plugin.name,
            config: mergedConfig,
          }),
        )
      }
    } else if (input.surface === 'space-backdrop') {
      portal.backdrop = {
        pluginId: input.pluginId,
        enabled: true,
        interactive: input.interactive === true,
        config: mergedConfig,
      }
    } else if (input.surface === 'space-overlay') {
      const overlays = [...(portal.overlays ?? [])]
      const existingIdx = overlays.findIndex((o) => o.pluginId === input.pluginId)
      const entry: SpaceOverlayConfig = {
        id: existingIdx >= 0 ? overlays[existingIdx].id : randomUUID(),
        pluginId: input.pluginId,
        enabled: true,
        trigger: input.trigger ?? 'button',
        ...(input.hotkey ? { hotkey: input.hotkey } : {}),
        label: input.label || plugin.name.slice(0, 12),
        config: mergedConfig,
      }
      if (existingIdx >= 0) overlays[existingIdx] = entry
      else overlays.push(entry)
      portal.overlays = overlays
    } else if (input.surface === 'theme-skin') {
      const skinPatch = sanitizeSpaceSkin(mergedConfig)
      portal.skin = {
        ...skinPatch,
        pluginId: input.pluginId,
      }
    }
    await savePortalConfig(input.spaceId, portal, input.actor, {
      ensureInLayouts: ensuredModuleId ? [ensuredModuleId] : undefined,
    })
  }

  const basePath =
    auth.space.kind === 'home'
      ? `/h/${auth.space.slug}`
      : auth.space.kind === 'explore'
        ? '/explore'
        : `/c/${auth.space.slug}`
  const url = input.surface === 'page' ? `${basePath}/p/${input.pluginId}` : basePath

  return {
    spaceId: input.spaceId,
    pluginId: input.pluginId,
    version: plugin.version,
    surface: input.surface,
    url,
  }
}
