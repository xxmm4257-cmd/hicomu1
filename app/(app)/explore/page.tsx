import Link from 'next/link'
import type { CSSProperties } from 'react'
import { optionalUser } from '@/lib/session'
import { getPrefs } from '@/lib/prefs'
import { ensureExploreSpace } from '@/lib/communities'
import { loadCommunityManifest, loadSpacePluginRuntimes } from '@/lib/plugins/host'
import { spacePluginMap } from '@/lib/community-plugins'
import { portalSnapshot, resolvePortalModules, type PortalStream } from '@/lib/portal'
import { publishedPortalView } from '@/lib/portal-layout'
import { filterExploreModulesForViewer } from '@/lib/portal-config'
import { exploreStreamItems, listPublicExplore } from '@/lib/explore'
import { applyManualOrder, isOrderablePluginId } from '@/lib/content-order'
import { listDiscoverableCommunities } from '@/lib/community-discovery'
import { isSiteAdmin } from '@/lib/users'
import { PortalModules } from '@/components/PortalModules'
import { PortalGrid } from '@/components/PortalGrid'
import type { SerializedPluginRuntime } from '@/components/SpacePluginLayers'
import type { ExploreKind } from '@/lib/explore'

/**
 * 探索 is a memberless public Space with the same manifest/portal model as communities
 * and homes. The page head is fixed identity; everything below it is the ordered module
 * list that site admins arrange in `/explore/settings/layout`. The public feed is one
 * movable module, so it can sit anywhere or be removed entirely.
 */
export default async function ExplorePage() {
  const user = await optionalUser()
  const prefs = user ? await getPrefs(user.username) : null
  const enabled = !prefs || prefs.explore

  if (!enabled) {
    return (
      <section>
        <div className="hc-page-head">
          <h1 className="hc-page-title">探索</h1>
        </div>
        <p className="hc-hint">
          探索已关闭。可以在
          <Link className="hc-link" href="/me/settings">
            我的 → 设置
          </Link>
          重新打开。
        </p>
      </section>
    )
  }

  const space = await ensureExploreSpace()
  const [manifest, customPlugins] = await Promise.all([
    loadCommunityManifest(space.id),
    spacePluginMap(space.id, user?.username),
  ])
  const allModules = resolvePortalModules(manifest, [], 'explore', customPlugins)
  const modules = filterExploreModulesForViewer(allModules, Boolean(user))
  const hasHiddenRegisteredModules = !user && modules.length < allModules.length

  const STREAM_KINDS = new Set<ExploreKind>(['blog', 'qa', 'programs', 'feed'])
  const streamTotals = new Map<ExploreKind, number>()
  let legacyTotal = 0
  let communitiesLimit = 0
  for (const module of modules) {
    if (module.mode === 'explore') {
      legacyTotal = Math.max(legacyTotal, module.limit)
    } else if (module.mode === 'stream' && module.plugin.id === 'communities') {
      communitiesLimit = Math.max(communitiesLimit, module.limit)
    } else if (module.mode === 'stream' && STREAM_KINDS.has(module.plugin.id as ExploreKind)) {
      const kind = module.plugin.id as ExploreKind
      streamTotals.set(kind, (streamTotals.get(kind) ?? 0) + module.limit)
    }
  }

  const [discoverableCommunities, legacyItems, ...kindEntries] = await Promise.all([
    communitiesLimit > 0 ? listDiscoverableCommunities(communitiesLimit) : Promise.resolve([]),
    legacyTotal > 0 ? listPublicExplore(legacyTotal) : Promise.resolve([]),
    ...[...streamTotals.entries()].map(async ([kind, total]) => {
      const manualOrder = isOrderablePluginId(kind) ? manifest.contentOrder?.[kind] : undefined
      const fetched = await listPublicExplore({
        limit: manualOrder?.length ? Math.max(total, 200) : total,
        pluginIds: [kind],
      })
      return [kind, manualOrder?.length ? applyManualOrder(fetched, manualOrder) : fetched] as const
    }),
  ])
  const itemsByKind = new Map(kindEntries)

  const widgetIds = new Set(
    modules.filter((m) => m.mode === 'widget').map((m) => m.plugin.id),
  )
  const loadedRuntimes =
    widgetIds.size > 0 ? await loadSpacePluginRuntimes(space.id, widgetIds) : new Map()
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

  const offsets = new Map<ExploreKind, number>()
  const streams: PortalStream[] = []
  for (const module of modules) {
    if (module.mode === 'explore') {
      streams.push({
        moduleId: module.id,
        pluginId: 'explore',
        pluginName: module.title ?? '公开内容',
        route: '',
        items: exploreStreamItems(legacyItems).slice(0, module.limit),
      })
    } else if (module.mode === 'stream' && STREAM_KINDS.has(module.plugin.id as ExploreKind)) {
      const kind = module.plugin.id as ExploreKind
      const all = itemsByKind.get(kind) ?? []
      const start = offsets.get(kind) ?? 0
      const slice = all.slice(start, start + module.limit)
      offsets.set(kind, start + slice.length)
      streams.push({
        moduleId: module.id,
        pluginId: kind,
        pluginName: module.title ?? module.plugin.name,
        route: kind,
        items: exploreStreamItems(slice),
      })
    }
  }
  const themeStyle = {
    '--hc-primary': space.theme.primary,
    '--hc-radius': `${space.theme.radius}px`,
  } as CSSProperties

  const portal = portalSnapshot(manifest, 'explore')
  const published = publishedPortalView(portal, modules)
  const layouts = published.layout === 'grid' ? portal.layouts : undefined
  const centered = portal.contentAlign === 'center'

  return (
    <section
      style={themeStyle}
      className={centered ? 'hc-portal-centered-page' : undefined}
      data-portal-align={centered ? 'center' : undefined}
    >
      {centered ? (
        <header className="hc-explore-banner">
          <div className="hc-explore-banner-main">
            <h1 className="hc-explore-banner-title">{space.name}</h1>
            {space.intro ? <p className="hc-explore-banner-intro">{space.intro}</p> : null}
            {!user ? (
              <p className="hc-explore-banner-hint">
                现在是游客浏览，
                <Link className="hc-link" href="/login">
                  登录
                </Link>
                或
                <Link className="hc-link" href="/register">
                  注册
                </Link>
                {hasHiddenRegisteredModules ? '后能看更多内容并一起互动。' : '后就能加入社区一起聊了。'}
              </p>
            ) : null}
          </div>
          {user ? (
            <div className="hc-explore-head-actions">
              <Link className="hc-roam-next-pill" href="/roam">
                随机串门 →
              </Link>
              {isSiteAdmin(user) ? (
                <Link className="hc-button hc-explore-banner-action" href="/explore/settings/layout">
                  编辑
                </Link>
              ) : null}
            </div>
          ) : null}
        </header>
      ) : (
        <>
          <div className="hc-page-head">
            <h1 className="hc-page-title">{space.name}</h1>
            {user ? (
              <div className="hc-explore-head-actions">
                <Link className="hc-roam-next-pill" href="/roam">
                  随机串门 →
                </Link>
                {isSiteAdmin(user) ? (
                  <Link className="hc-button" href="/explore/settings/layout">
                    编辑
                  </Link>
                ) : null}
              </div>
            ) : null}
          </div>
          {space.intro ? <p className="hc-hint">{space.intro}</p> : null}
          {!user ? (
            <p className="hc-hint">
              现在是游客浏览，
              <Link className="hc-link" href="/login">
                登录
              </Link>
              或
              <Link className="hc-link" href="/register">
                注册
              </Link>
              {hasHiddenRegisteredModules ? '后能看更多内容并一起互动。' : '后就能加入社区一起聊了。'}
            </p>
          ) : null}
        </>
      )}
      <div className="hc-portal-align-body">
        {layouts ? (
          <PortalGrid
            space={space}
            modules={published.modules}
            layouts={layouts}
            streams={streams}
            basePath="/explore"
            blogEnabled={false}
            canWrite={false}
            pluginRuntimes={pluginRuntimes}
            discoverableCommunities={discoverableCommunities}
            centered={centered}
          />
        ) : (
          <PortalModules
            space={space}
            modules={published.modules}
            streams={streams}
            basePath="/explore"
            blogEnabled={false}
            canWrite={false}
            pluginRuntimes={pluginRuntimes}
            discoverableCommunities={discoverableCommunities}
          />
        )}
      </div>
    </section>
  )
}
