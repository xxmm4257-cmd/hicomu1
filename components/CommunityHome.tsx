import Link from 'next/link'
import type { Membership, PortalContentAlign, PortalLayouts, Prefs, Space } from '@/lib/types'
import type { PortalStream } from '@/lib/portal'
import type { ResolvedPortalModule } from '@/lib/portal-config'
import { CommunityViewSettings } from './CommunityViewSettings'
import { LeaveCommunityButton } from './LeaveCommunityButton'
import { PortalModules } from './PortalModules'
import { PortalGrid } from './PortalGrid'
import type { SerializedPluginRuntime } from './SpacePluginLayers'

/**
 * Community home shell. The ordered module list is the page; the only fixed chrome is
 * the owner/admin toolbar and the personal "我的视图" panel.
 */
export function CommunityHome({
  community,
  membership,
  memberCount,
  modules,
  layouts,
  contentAlign = 'top',
  allModules,
  streams,
  prefs,
  blogEnabled,
  pluginRuntimes,
  pluginBadges,
  safeMode = false,
}: {
  community: Space
  membership: Membership
  memberCount: number
  /** Modules visible to this viewer (personal hidden instances removed). */
  modules: ResolvedPortalModule[]
  layouts?: PortalLayouts
  contentAlign?: PortalContentAlign
  /** Every module, used by the personal hide panel. */
  allModules: ResolvedPortalModule[]
  streams: PortalStream[]
  prefs: Prefs
  blogEnabled: boolean
  pluginRuntimes?: Record<string, SerializedPluginRuntime>
  pluginBadges?: Record<string, number>
  safeMode?: boolean
}) {
  const isAdmin = membership.role === 'owner' || membership.role === 'admin'
  const isBuilder = membership.role === 'builder'
  const basePath = `/c/${community.slug}`
  const centered = contentAlign === 'center'
  const rootClass = [
    'hc-community-home',
    community.homeStyle === 'hc' ? 'hc-home-dense' : '',
    centered ? 'hc-portal-centered-page' : '',
  ]
    .filter(Boolean)
    .join(' ')

  return (
    <div className={rootClass} data-portal-align={centered ? 'center' : undefined}>
      <div className="hc-home-tools">
        {isAdmin ? (
          <>
            <Link className="hc-admin-link hc-home-admin" href={`${basePath}/settings/layout`}>
              布局与装扮
            </Link>
            <Link className="hc-admin-link hc-home-admin" href={`${basePath}/settings`}>
              空间管理
            </Link>
          </>
        ) : isBuilder ? (
          <Link className="hc-admin-link hc-home-admin" href={`${basePath}/settings/layout`}>
            布局与装扮
          </Link>
        ) : null}
        <CommunityViewSettings
          spaceId={community.id}
          modules={allModules.map((module) => ({
            id: module.id,
            pluginId: module.plugin.id,
            title: module.title ?? module.plugin.name,
          }))}
          initialPrefs={prefs}
        />
        {membership.role !== 'owner' ? (
          <LeaveCommunityButton
            spaceId={community.id}
            communityName={community.name}
            className="hc-home-leave"
          />
        ) : null}
      </div>

      <div className="hc-portal-align-body">
        {layouts ? (
          <PortalGrid
            space={community}
            modules={modules}
            layouts={layouts}
            streams={streams}
            basePath={basePath}
            memberCount={memberCount}
            blogEnabled={blogEnabled}
            canWrite
            pluginRuntimes={pluginRuntimes}
            pluginBadges={pluginBadges}
            safeMode={safeMode}
            centered={centered}
          />
        ) : (
          <PortalModules
            space={community}
            modules={modules}
            streams={streams}
            basePath={basePath}
            memberCount={memberCount}
            blogEnabled={blogEnabled}
            canWrite
            pluginRuntimes={pluginRuntimes}
            pluginBadges={pluginBadges}
            safeMode={safeMode}
          />
        )}
      </div>
    </div>
  )
}
