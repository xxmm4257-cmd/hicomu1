import { optionalUser } from '@/lib/session'
import { getCommunityBySlug, getMembership } from '@/lib/communities'
import { communityAccess } from '@/lib/visibility'
import { loadCommunityManifest, loadSpacePluginRuntimes } from '@/lib/plugins/host'
import { SpacePluginLayers, type SerializedPluginRuntime } from '@/components/SpacePluginLayers'

/**
 * Persistent space-wide immersion layout for `/c/[slug]/*`.
 * Every subpage (home, admin settings, blog, Q&A, chat, feed, programs, custom plugins)
 * shares the community's skin, dynamic backdrop and overlays continuously without flicker.
 */
export default async function CommunitySpaceLayout({
  params,
  children,
}: {
  params: Promise<{ slug: string }>
  children: React.ReactNode
}) {
  const [{ slug }, user] = await Promise.all([params, optionalUser()])
  const community = await getCommunityBySlug(slug)
  if (!community || community.hiddenAt) return <>{children}</>

  const membership = user ? await getMembership(community.id, user.username) : null
  const access = user ? communityAccess(user, community, membership) : community.visibility === 'public' ? 'public' : 'none'
  if (access !== 'member' && community.visibility !== 'public') {
    return <>{children}</>
  }

  const manifest = await loadCommunityManifest(community.id)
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
    runtimeIds.size > 0 ? await loadSpacePluginRuntimes(community.id, runtimeIds) : new Map()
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
      spaceId={community.id}
      spaceKind="community"
      backdrop={backdrop}
      overlays={overlays}
      skin={skin}
      runtimes={runtimes}
    >
      {children}
    </SpacePluginLayers>
  )
}
