import { optionalUser } from '@/lib/session'
import { getHomeBySlug, getHomeForUser } from '@/lib/communities'
import { homeAccess } from '@/lib/visibility'
import { loadCommunityManifest, loadSpacePluginRuntimes } from '@/lib/plugins/host'
import { SpacePluginLayers, type SerializedPluginRuntime } from '@/components/SpacePluginLayers'

/**
 * Persistent space-wide immersion layout for `/h/[slug]/*`.
 * Keeps the home's skin, dynamic backdrop (e.g. starfield) and overlays active across
 * home portal, home settings, personal blog, and custom plugin pages without reloading.
 */
export default async function HomeSpaceLayout({
  params,
  children,
}: {
  params: Promise<{ slug: string }>
  children: React.ReactNode
}) {
  const [{ slug }, user] = await Promise.all([params, optionalUser()])
  const home = (await getHomeBySlug(slug)) ?? (await getHomeForUser(slug))
  if (!home || home.hiddenAt) return <>{children}</>

  const access = user ? await homeAccess(home, user) : home.visibility === 'public' ? 'public' : 'none'
  if (access === 'none') return <>{children}</>

  const manifest = await loadCommunityManifest(home.id)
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
    runtimeIds.size > 0 ? await loadSpacePluginRuntimes(home.id, runtimeIds) : new Map()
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
      spaceId={home.id}
      spaceKind="home"
      backdrop={backdrop}
      overlays={overlays}
      skin={skin}
      runtimes={runtimes}
    >
      {children}
    </SpacePluginLayers>
  )
}
