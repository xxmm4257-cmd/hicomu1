import { optionalUser } from '@/lib/session'
import { getPrefs } from '@/lib/prefs'
import { ensureExploreSpace } from '@/lib/communities'
import { loadCommunityManifest, loadSpacePluginRuntimes } from '@/lib/plugins/host'
import { SpacePluginLayers, type SerializedPluginRuntime } from '@/components/SpacePluginLayers'

/**
 * Persistent space-wide immersion layout for `/explore` and `/explore/settings/layout`.
 * Lets site admins style the Explore space with custom skins, dynamic backdrops, and overlays
 * just like any community or personal home.
 */
export default async function ExploreSpaceLayout({
  children,
}: {
  children: React.ReactNode
}) {
  const user = await optionalUser()
  const prefs = user ? await getPrefs(user.username) : null
  if (prefs && !prefs.explore) return <>{children}</>

  const space = await ensureExploreSpace()
  const manifest = await loadCommunityManifest(space.id)
  const backdrop = manifest.portal?.backdrop ?? null
  const overlays = manifest.portal?.overlays ?? []
  const skin = manifest.portal?.skin ?? null

  const runtimeIds = new Set<string>()
  if (backdrop?.enabled) runtimeIds.add(backdrop.pluginId)
  if (skin?.pluginId) runtimeIds.add(skin.pluginId)
  for (const ov of overlays) {
    if (ov.enabled) runtimeIds.add(ov.pluginId)
  }

  const loaded =
    runtimeIds.size > 0 ? await loadSpacePluginRuntimes(space.id, runtimeIds) : new Map()
  const runtimes: Record<string, SerializedPluginRuntime> = {}
  for (const [id, rt] of loaded) {
    runtimes[id] = {
      pluginId: rt.plugin.id,
      name: rt.plugin.name,
      code: rt.code,
      libs: rt.plugin.libs ?? [],
      embedDomains: rt.plugin.embedDomains ?? [],
    }
  }

  return (
    <SpacePluginLayers
      spaceId={space.id}
      spaceKind="explore"
      backdrop={backdrop}
      overlays={overlays}
      skin={skin}
      runtimes={runtimes}
    >
      {children}
    </SpacePluginLayers>
  )
}
