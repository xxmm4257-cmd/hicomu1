import { notFound } from 'next/navigation'
import { requireUser } from '@/lib/session'
import { getCommunityBySlug, getMembership, loadMembers } from '@/lib/communities'
import { loadCommunityManifest, loadSpacePluginRuntimes } from '@/lib/plugins/host'
import { listPluginsForSpace, spacePluginMap } from '@/lib/community-plugins'
import { hasSiteDefaultAiConfig } from '@/lib/ai-plugin-gen'
import { moduleCatalogFor } from '@/lib/plugin-catalog'
import { loadPortalStreams, portalSnapshot, resolvePortalModules } from '@/lib/portal'
import { listStudioInstalledPlugins } from '@/lib/space-installed-plugins'
import { PortalLayoutStudio } from '@/components/PortalLayoutStudio'
import type { SerializedPluginRuntime } from '@/components/SpacePluginLayers'

/**
 * Owner/admin layout + theme studio. The studio renders the real modules as the editing
 * canvas; it auto-saves and refreshes the server slices after every change.
 */
export default async function CommunityLayoutPage({ params }: { params: Promise<{ slug: string }> }) {
  const user = await requireUser()
  const { slug } = await params
  const community = await getCommunityBySlug(slug)
  if (!community || community.hiddenAt) notFound()

  const membership = await getMembership(community.id, user.username)
  if (
    !membership ||
    (membership.role !== 'owner' && membership.role !== 'admin' && membership.role !== 'builder')
  ) {
    notFound()
  }

  const manifest = await loadCommunityManifest(community.id)
  const [communityPlugins, availablePlugins, installedPlugins] = await Promise.all([
    spacePluginMap(community.id, user.username),
    listPluginsForSpace(community.id, user.username),
    listStudioInstalledPlugins(community.id, manifest),
  ])
  const members = await loadMembers(community.id)
  const portal = portalSnapshot(manifest, 'community')
  const modules = resolvePortalModules(manifest, [], 'community', communityPlugins)
  const streams = await loadPortalStreams({
    community,
    viewer: user,
    membership,
    modules,
  })
  const blogEnabled = manifest.plugins.some((install) => install.id === 'blog' && install.enabled)
  const basePath = `/c/${community.slug}`

  const modulePlugins = moduleCatalogFor('community', availablePlugins)
  const installedIds = manifest.plugins.map((install) => install.id)
  const enabledIds = manifest.plugins
    .filter((install) => install.enabled)
    .map((install) => install.id)

  const runtimeIds = new Set<string>(
    modules.filter((m) => m.mode === 'widget').map((m) => m.plugin.id),
  )
  if (manifest.portal?.backdrop?.pluginId) runtimeIds.add(manifest.portal.backdrop.pluginId)
  if (manifest.portal?.skin?.pluginId) runtimeIds.add(manifest.portal.skin.pluginId)
  for (const ov of manifest.portal?.overlays ?? []) runtimeIds.add(ov.pluginId)
  const loadedRuntimes = await loadSpacePluginRuntimes(community.id, runtimeIds)
  const pluginRuntimes: Record<string, SerializedPluginRuntime> = {}
  for (const [id, rt] of loadedRuntimes) {
    pluginRuntimes[id] = {
      pluginId: rt.plugin.id,
      name: rt.plugin.name,
      code: rt.code,
      libs: rt.plugin.libs ?? [],
      embedDomains: rt.plugin.embedDomains ?? [],
    }
  }

  return (
    <section>
      <PortalLayoutStudio
        apiBase={`/api/communities/${community.id}`}
        kind="community"
        space={community}
        basePath={basePath}
        backHref={basePath}
        backLabel="返回空间"
        memberCount={members.length}
        blogEnabled={blogEnabled}
        initialModules={portal.modules}
        initialPreset={portal.preset}
        initialPortal={portal}
        catalog={modulePlugins}
        installedIds={installedIds}
        enabledIds={enabledIds}
        installedPlugins={installedPlugins}
        canUninstallPlugins={membership.role === 'owner' || membership.role === 'admin'}
        streams={streams}
        initialBackdrop={manifest.portal?.backdrop ?? null}
        initialOverlays={manifest.portal?.overlays ?? []}
        initialSkin={manifest.portal?.skin ?? null}
        customPlugins={availablePlugins}
        pluginRuntimes={pluginRuntimes}
        siteAiDefault={hasSiteDefaultAiConfig()}
      />
    </section>
  )
}
