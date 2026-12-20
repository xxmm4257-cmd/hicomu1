import Link from 'next/link'
import { notFound } from 'next/navigation'
import { requireUser } from '@/lib/session'
import { getHomeBySlug, loadSpaces } from '@/lib/communities'
import {
  currentApprovedVersion,
  effectivePublishTier,
  listCommunityPluginRecords,
  manifestForVersion,
} from '@/lib/community-plugins'
import { isCommunityPluginId } from '@/lib/plugin-catalog'
import { loadCommunityManifest } from '@/lib/plugins/host'
import { loadUsers } from '@/lib/users'
import { homeAccess } from '@/lib/visibility'
import { BackLink } from '@/components/BackLink'
import { HomeSettings, type HomePluginRow } from '@/components/HomeSettings'

/**
 * Owner-only home settings (name/intro/privacy/plugins). Module layout and theme live on
 * `/h/<slug>/settings/layout`; anyone else gets the same 404 as a bad slug.
 */
export default async function HomeSettingsPage({ params }: { params: Promise<{ slug: string }> }) {
  const user = await requireUser()
  const { slug } = await params
  const home = await getHomeBySlug(slug)
  if (!home || home.hiddenAt) notFound()
  if ((await homeAccess(home, user)) !== 'owner') notFound()

  const [manifest, records, spaces, usersList] = await Promise.all([
    loadCommunityManifest(home.id),
    listCommunityPluginRecords(),
    loadSpaces(),
    loadUsers(),
  ])
  const recordById = new Map(records.map((record) => [record.id, record] as const))
  const spaceNames = new Map(spaces.map((space) => [space.id, space.name] as const))
  const users = new Map(usersList.map((entry) => [entry.username, entry] as const))

  const portal = manifest.portal
  const plugins: HomePluginRow[] = manifest.plugins.flatMap<HomePluginRow>((install) => {
    if (!isCommunityPluginId(install.id)) return []
    const record = recordById.get(install.id)
    const surfaces: string[] = []
    if (portal?.modules?.some((m) => m.pluginId === install.id)) surfaces.push('主页模块')
    if (portal?.backdrop?.pluginId === install.id && portal.backdrop.enabled) surfaces.push('动态背景')
    if (portal?.overlays?.some((o) => o.pluginId === install.id && o.enabled)) surfaces.push('浮层')
    if (portal?.skin?.pluginId === install.id) surfaces.push('皮肤')

    if (!record || record.delistedAt) {
      return [
        {
          id: install.id,
          name: record?.manifest.name ?? install.id,
          description: record?.delistedAt ? '该插件已下架，建议卸载以清理挂载' : '插件记录缺失，建议卸载',
          version: install.version,
          installedVersion: install.version,
          authorName: record ? (users.get(record.authorUsername)?.displayName ?? record.authorUsername) : '未知作者',
          originName: record ? (spaceNames.get(record.originSpaceId) ?? '') : '',
          tier: record ? effectivePublishTier(record) : 'private',
          enabled: install.enabled,
          updatable: false,
          delisted: true,
          surfaces,
        },
      ]
    }

    const tier = effectivePublishTier(record)
    const publicOnly = tier === 'site' && record.originSpaceId !== home.id
    const resolved = manifestForVersion(record, undefined, { publicOnly })
    const latestVersion =
      resolved?.version ?? currentApprovedVersion(record)?.version ?? install.version
    const meta = resolved ?? record.manifest
    return [
      {
        id: install.id,
        name: meta.name,
        description: meta.description,
        version: latestVersion,
        installedVersion: install.autoUpdate === true ? latestVersion : install.version,
        authorName: users.get(record.authorUsername)?.displayName ?? record.authorUsername,
        originName: spaceNames.get(record.originSpaceId) ?? '',
        tier,
        enabled: install.enabled,
        updatable: install.autoUpdate !== true && install.version !== latestVersion,
        delisted: false,
        surfaces,
      },
    ]
  })

  return (
    <section>
      <div className="hc-page-head">
        <BackLink fallback={`/h/${home.slug}`} label={home.name} />
      </div>
      <h1 className="hc-page-title">家的设置</h1>
      <section className="hc-card">
        <h2 className="hc-section-title">装扮与插件</h2>
        <p className="hc-hint">调整主页布局、背景皮肤与动态层，或从公共插件库安装大家创作的小部件。</p>
        <div className="hc-form-actions">
          <Link className="hc-button" href={`/h/${home.slug}/settings/layout`}>
            打开装扮与插件 →
          </Link>
          <Link className="hc-text-button" href={`/plugins?spaceId=${encodeURIComponent(home.id)}`}>
            逛公共插件库 →
          </Link>
        </div>
      </section>
      <HomeSettings home={home} initialPlugins={plugins} />
    </section>
  )
}
