import { notFound } from 'next/navigation'
import { optionalUser } from '@/lib/session'
import { ensureExploreSpace } from '@/lib/communities'
import { loadCommunityManifest, loadCommunityPluginRuntime } from '@/lib/plugins/host'
import { BackLink } from '@/components/BackLink'
import { StayTracker } from '@/components/StayTracker'
import CommunityPluginFrame from '@/components/CommunityPluginFrame'

/** Standalone custom plugin page inside the public Explore space (`/explore/p/<pluginId>`). */
export default async function ExplorePluginPage({
  params,
}: {
  params: Promise<{ pluginId: string }>
}) {
  const [user, { pluginId }] = await Promise.all([optionalUser(), params])
  const space = await ensureExploreSpace()
  const [rt, manifest] = await Promise.all([
    loadCommunityPluginRuntime(space.id, pluginId),
    loadCommunityManifest(space.id),
  ])
  if (!rt) notFound()
  const moduleConfig =
    manifest.portal?.modules?.find((m) => m.pluginId === pluginId)?.config ?? {}
  const mergedConfig = { ...rt.install.config, ...moduleConfig }

  return (
    <section>
      <StayTracker targetType="plugin" targetId={rt.plugin.id} spaceId={space.id} />
      <div className="hc-page-head">
        <BackLink fallback="/explore" label={space.name} />
      </div>
      <h1 className="hc-page-title">{rt.plugin.name}</h1>
      <CommunityPluginFrame
        className="hc-plugin-frame"
        html={rt.code}
        title={rt.plugin.name}
        spaceId={space.id}
        spaceKind="explore"
        pluginId={rt.plugin.id}
        allowApi={Boolean(user)}
        mode="page"
        libSources={rt.libSources}
        embedDomains={rt.plugin.embedDomains}
        permissions={rt.plugin.permissions}
        instanceConfig={mergedConfig}
      />
    </section>
  )
}
