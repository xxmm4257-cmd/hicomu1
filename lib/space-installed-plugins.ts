import {
  currentApprovedVersion,
  effectivePublishTier,
  listCommunityPluginRecords,
  manifestForVersion,
} from './community-plugins'
import { isCommunityPluginId } from './plugin-catalog'
import type { SpaceManifest } from './types'

export interface StudioInstalledPluginRow {
  id: string
  name: string
  enabled: boolean
  delisted: boolean
  version: string
  surfaces: string[]
}

/**
 * Resolve all community/custom plugins installed in a space for the layout workbench's
 * floating "插件 → 已安装" tab (including widgets, skins, dynamic backdrops, overlays,
 * and delisted plugins so owners can disable or uninstall them in place).
 */
export async function listStudioInstalledPlugins(
  spaceId: string,
  manifest: SpaceManifest,
): Promise<StudioInstalledPluginRow[]> {
  const records = await listCommunityPluginRecords()
  const recordById = new Map(records.map((record) => [record.id, record] as const))
  const portal = manifest.portal

  return manifest.plugins.flatMap<StudioInstalledPluginRow>((install) => {
    if (!isCommunityPluginId(install.id)) return []
    const record = recordById.get(install.id)
    const surfaces: string[] = []
    if (portal?.modules?.some((m) => m.pluginId === install.id)) surfaces.push('模块')
    if (portal?.backdrop?.pluginId === install.id && portal.backdrop.enabled) surfaces.push('背景')
    if (portal?.overlays?.some((o) => o.pluginId === install.id && o.enabled)) surfaces.push('浮层')
    if (portal?.skin?.pluginId === install.id) surfaces.push('皮肤')

    if (!record || record.delistedAt) {
      return [
        {
          id: install.id,
          name: record?.manifest.name ?? install.id,
          enabled: install.enabled,
          delisted: true,
          version: install.version,
          surfaces,
        },
      ]
    }

    const tier = effectivePublishTier(record)
    const publicOnly = tier === 'site' && record.originSpaceId !== spaceId
    const resolved = manifestForVersion(record, undefined, { publicOnly })
    const latestVersion =
      resolved?.version ?? currentApprovedVersion(record)?.version ?? install.version
    const meta = resolved ?? record.manifest

    return [
      {
        id: install.id,
        name: meta.name,
        enabled: install.enabled,
        delisted: false,
        version: install.autoUpdate === true ? latestVersion : install.version,
        surfaces,
      },
    ]
  })
}
