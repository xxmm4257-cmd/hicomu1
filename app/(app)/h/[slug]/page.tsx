import Link from 'next/link'
import { notFound } from 'next/navigation'
import { requireUser } from '@/lib/session'
import { ensureHomeForUser, getHomeBySlug } from '@/lib/communities'
import { homeAccess } from '@/lib/visibility'
import { loadCommunityManifest, loadSpacePluginRuntimes } from '@/lib/plugins/host'
import { spacePluginMap } from '@/lib/community-plugins'
import { resolvePortalModules } from '@/lib/portal-config'
import { loadPortalStreams, portalSnapshot } from '@/lib/portal'
import { publishedPortalView } from '@/lib/portal-layout'
import { findUser } from '@/lib/users'
import { BackLink } from '@/components/BackLink'
import { PortalModules } from '@/components/PortalModules'
import { PortalGrid } from '@/components/PortalGrid'
import type { SerializedPluginRuntime } from '@/components/SpacePluginLayers'

const ACCESS_HINT: Record<string, string> = {
  friend: '你是主人的朋友，可以看，不能写。',
  public: '这个家对所有人开放。',
}

/**
 * A home is the same Space container as a community. Its page is the same ordered
 * module list: the `space-header` identity, the personal blog stream, fixed text blocks,
 * and anything else the owner installs — all reorderable and reusable.
 */
export default async function HomePage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>
  searchParams: Promise<{ safe?: string | string[] }>
}) {
  const user = await requireUser()
  const { slug } = await params
  const resolvedSearch = await searchParams
  const safeMode = resolvedSearch.safe === '1'
  let home = await getHomeBySlug(slug)
  if (!home) {
    // An avatar points at the owner's HC号. A home that was never visited is created
    // here with the default page rather than sending the visitor to a create form.
    const ownerUser = await findUser(slug)
    if (!ownerUser) notFound()
    home = await ensureHomeForUser(ownerUser.username, ownerUser.displayName)
  }
  if (!home || home.hiddenAt) notFound()

  const access = await homeAccess(home, user)
  if (access === 'none') notFound()

  const isOwner = access === 'owner'
  const basePath = `/h/${home.slug}`
  const owner = await findUser(home.ownerUsername)
  const manifest = await loadCommunityManifest(home.id)
  const customPlugins = await spacePluginMap(home.id, user.username)
  const blogEnabled = manifest.plugins.some((install) => install.id === 'blog' && install.enabled)
  const modules = resolvePortalModules(manifest, [], 'home', customPlugins)
  const streams = await loadPortalStreams({
    community: home,
    viewer: user,
    membership: null,
    modules,
  })

  const portal = portalSnapshot(manifest, 'home')
  const published = publishedPortalView(portal, modules)
  const layouts = published.layout === 'grid' ? portal.layouts : undefined
  const runtimeIds = new Set<string>()
  if (!safeMode) {
    for (const m of published.modules) {
      if (m.mode === 'widget') runtimeIds.add(m.plugin.id)
    }
  }
  const loadedRuntimes =
    runtimeIds.size > 0 ? await loadSpacePluginRuntimes(home.id, runtimeIds) : new Map()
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

  const centered = portal.contentAlign === 'center'

  return (
    <section
      className={centered ? 'hc-portal-centered-page' : undefined}
      data-portal-align={centered ? 'center' : undefined}
    >
      <div className="hc-page-head">
        <BackLink fallback={isOwner ? '/me' : '/communities'} />
      </div>

      {isOwner ? (
        <div className="hc-home-tools">
          {blogEnabled ? (
            <Link className="hc-button" href={`${basePath}/blog/new?from=home`}>
              写文章
            </Link>
          ) : null}
          <Link className="hc-text-button" href={`${basePath}/settings/layout`}>
            装扮与插件
          </Link>
          <Link className="hc-text-button" href={`${basePath}/settings`}>
            家的设置
          </Link>
        </div>
      ) : ACCESS_HINT[access] ? (
        <p className="hc-hint">{ACCESS_HINT[access]}</p>
      ) : null}

      <div className="hc-portal-align-body">
        {layouts ? (
          <PortalGrid
            space={home}
            modules={published.modules}
            layouts={layouts}
            streams={streams}
            basePath={basePath}
            owner={owner}
            blogEnabled={blogEnabled}
            canWrite={isOwner}
            pluginRuntimes={pluginRuntimes}
            safeMode={safeMode}
            centered={centered}
          />
        ) : (
          <PortalModules
            space={home}
            modules={published.modules}
            streams={streams}
            basePath={basePath}
            owner={owner}
            blogEnabled={blogEnabled}
            canWrite={isOwner}
            pluginRuntimes={pluginRuntimes}
            safeMode={safeMode}
          />
        )}
      </div>
    </section>
  )
}
