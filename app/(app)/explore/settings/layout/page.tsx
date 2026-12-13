import { notFound } from 'next/navigation'
import { requireUser } from '@/lib/session'
import { isSiteAdmin } from '@/lib/users'
import { ensureExploreSpace } from '@/lib/communities'
import { loadCommunityManifest, loadSpacePluginRuntimes } from '@/lib/plugins/host'
import { listPluginsForSpace, spacePluginMap } from '@/lib/community-plugins'
import { hasSiteDefaultAiConfig } from '@/lib/ai-plugin-gen'
import { moduleCatalogFor } from '@/lib/plugin-catalog'
import { resolvePortalModules, type PortalStream } from '@/lib/portal'
import { exploreStreamItems, listPublicExplore } from '@/lib/explore'
import { BackLink } from '@/components/BackLink'
import { PortalLayoutStudio } from '@/components/PortalLayoutStudio'
import { SpaceAppearance } from '@/components/SpaceAppearance'
import type { SerializedPluginRuntime } from '@/components/SpacePluginLayers'

/**
 * Site-owner/admin studio for the explore Space: fixed name/intro, theme colour and the
 * same rendered-canvas module editor communities and homes use. The public feed module
 * is present in the catalog only while absent, so there is at most one.
 */
export default async function ExploreLayoutPage() {
  const user = await requireUser()
  if (!isSiteAdmin(user)) notFound()

  const space = await ensureExploreSpace()
  const [manifest, customPluginMap, availablePlugins] = await Promise.all([
    loadCommunityManifest(space.id),
    spacePluginMap(space.id, user.username),
    listPluginsForSpace(space.id, user.username),
  ])
  const modules = resolvePortalModules(manifest, [], 'explore', customPluginMap)
  const items = await listPublicExplore(20)
  // Same adapter as the live page: the studio canvas renders the real explore cards.
  const streams: PortalStream[] = modules
    .filter((module) => module.mode === 'explore')
    .map((module) => ({
      moduleId: module.id,
      pluginId: 'explore',
      pluginName: module.title ?? '公开内容',
      route: '',
      items: exploreStreamItems(items).slice(0, module.limit),
    }))
  const installedIds = manifest.plugins.map((install) => install.id)
  const enabledIds = manifest.plugins
    .filter((install) => install.enabled)
    .map((install) => install.id)

  const runtimeIds = new Set<string>([
    ...modules.filter((m) => m.mode === 'widget').map((m) => m.plugin.id),
    ...availablePlugins.map((p) => p.id),
  ])
  if (manifest.portal?.backdrop?.pluginId) runtimeIds.add(manifest.portal.backdrop.pluginId)
  if (manifest.portal?.skin?.pluginId) runtimeIds.add(manifest.portal.skin.pluginId)
  for (const ov of manifest.portal?.overlays ?? []) runtimeIds.add(ov.pluginId)
  const loadedRuntimes = await loadSpacePluginRuntimes(space.id, runtimeIds)
  const pluginRuntimes: Record<string, SerializedPluginRuntime> = {}
  for (const [id, rt] of loadedRuntimes) {
    pluginRuntimes[id] = {
      pluginId: rt.plugin.id,
      name: rt.plugin.name,
      code: rt.code,
      libSources: rt.libSources,
      embedDomains: rt.plugin.embedDomains ?? [],
    }
  }

  return (
    <section>
      <div className="hc-page-head">
        <BackLink fallback="/me/settings/site" label="站点管理" />
      </div>
      <h1 className="hc-page-title">探索页 · 布局与外观</h1>
      <SpaceAppearance space={space} apiBase="/api/explore" />
      <PortalLayoutStudio
        apiBase="/api/explore"
        kind="explore"
        space={space}
        basePath="/explore"
        blogEnabled={false}
        initialModules={modules.map((module) => ({
          id: module.id,
          pluginId: module.plugin.id,
          mode: module.mode,
          ...(module.title ? { title: module.title } : {}),
          limit: module.limit,
          config: module.config,
        }))}
        catalog={moduleCatalogFor('explore', availablePlugins)}
        installedIds={installedIds}
        enabledIds={enabledIds}
        streams={streams}
        initialBackdrop={manifest.portal?.backdrop ?? null}
        initialOverlays={manifest.portal?.overlays ?? []}
        initialSkin={manifest.portal?.skin ?? null}
        initialContentAlign={manifest.portal?.contentAlign === 'center' ? 'center' : 'top'}
        customPlugins={availablePlugins}
        pluginRuntimes={pluginRuntimes}
        siteAiDefault={hasSiteDefaultAiConfig()}
      />
    </section>
  )
}
