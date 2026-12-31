import { notFound } from 'next/navigation'
import { requireUser } from '@/lib/session'
import { getCommunityBySlug, getMembership } from '@/lib/communities'
import { loadCommunityManifest, loadCommunityPluginRuntime } from '@/lib/plugins/host'
import { BackLink } from '@/components/BackLink'
import { StayTracker } from '@/components/StayTracker'
import CommunityPluginFrame from '@/components/CommunityPluginFrame'

/**
 * A community-authored plugin's own page. Members only: the portal already hides the
 * entry from non-members, and the runtime API would reject them anyway.
 */
export default async function CommunityPluginPage({
  params,
}: {
  params: Promise<{ slug: string; pluginId: string }>
}) {
  const user = await requireUser()
  const { slug, pluginId } = await params
  const community = await getCommunityBySlug(slug)
  if (!community || community.hiddenAt) notFound()
  const membership = await getMembership(community.id, user.username)
  if (!membership) notFound()

  const [runtime, manifest] = await Promise.all([
    loadCommunityPluginRuntime(community.id, pluginId),
    loadCommunityManifest(community.id),
  ])
  if (!runtime) notFound()
  const moduleConfig =
    manifest.portal?.modules?.find((m) => m.pluginId === pluginId)?.config ?? {}
  const mergedConfig = { ...runtime.install.config, ...moduleConfig }

  return (
    <section>
      <StayTracker targetType="plugin" targetId={runtime.plugin.id} spaceId={community.id} />
      <div className="hc-page-head">
        <BackLink fallback={`/c/${community.slug}`} label={community.name} />
      </div>
      <h1 className="hc-page-title">{runtime.plugin.name}</h1>
      <CommunityPluginFrame
        className="hc-plugin-frame"
        html={runtime.code}
        title={runtime.plugin.name}
        spaceId={community.id}
        spaceKind="community"
        pluginId={runtime.plugin.id}
        mode="page"
        libSources={runtime.libSources}
        embedDomains={runtime.plugin.embedDomains}
        permissions={runtime.plugin.permissions}
        instanceConfig={mergedConfig}
      />
    </section>
  )
}
