import { notFound } from 'next/navigation'
import { requireUser } from '@/lib/session'
import { getHomeBySlug } from '@/lib/communities'
import { homeAccess } from '@/lib/visibility'
import { loadCommunityManifest, loadSpacePluginRuntimes } from '@/lib/plugins/host'
import { listPluginsForSpace, spacePluginMap } from '@/lib/community-plugins'
import { hasSiteDefaultAiConfig } from '@/lib/ai-plugin-gen'
import { moduleCatalogFor } from '@/lib/plugin-catalog'
import { loadPortalStreams, portalSnapshot, resolvePortalModules } from '@/lib/portal'
import { listStudioInstalledPlugins } from '@/lib/space-installed-plugins'
import { findUser } from '@/lib/users'
import { PortalLayoutStudio } from '@/components/PortalLayoutStudio'
import type { SerializedPluginRuntime } from '@/components/SpacePluginLayers'

/** Owner-only home layout/theme studio with the same rendered canvas and drag ordering. */
export default async function HomeLayoutPage({ params }: { params: Promise<{ slug: string }> }) {
  const user = await requireUser()
  const { slug } = await params
  const home = await getHomeBySlug(slug)
  if (!home || home.hiddenAt) notFound()
  if ((await homeAccess(home, user)) !== 'owner') notFound()

  const manifest = await loadCommunityManifest(home.id)
  const owner = await findUser(home.ownerUsername)
  const [customPluginMap, availablePlugins, installedPlugins] = await Promise.all([
    spacePluginMap(home.id, user.username),
    listPluginsForSpace(home.id, user.username),
    listStudioInstalledPlugins(home.id, manifest),
  ])
  const portal = portalSnapshot(manifest, 'home')
  const modules = resolvePortalModules(manifest, [], 'home', customPluginMap)
  const streams = await loadPortalStreams({
    community: home,
    viewer: user,
    membership: null,
    modules,
  })
  const blogEnabled = manifest.plugins.some((install) => install.id === 'blog' && install.enabled)
  const basePath = `/h/${home.slug}`

  const catalog = moduleCatalogFor('home', availablePlugins)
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
  const loadedRuntimes = await loadSpacePluginRuntimes(home.id, runtimeIds)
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
        apiBase={`/api/homes/${home.id}`}
        kind="home"
        space={home}
        basePath={basePath}
        backHref={basePath}
        backLabel="返回我的家"
        owner={owner}
        blogEnabled={blogEnabled}
        initialModules={portal.modules}
        initialPreset={portal.preset}
        initialPortal={portal}
        catalog={catalog}
        installedIds={installedIds}
        enabledIds={enabledIds}
        installedPlugins={installedPlugins}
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
