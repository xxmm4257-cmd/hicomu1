import { getEnabledPlugins, loadSpacePluginRuntimes } from '@/lib/plugins/host'
import CommunityPluginFrame from './CommunityPluginFrame'
import type { SpaceKind } from '@/lib/types'

/**
 * Renders enabled `content-addon` plugins attached to blog posts or Q&A questions
 * inside a space. Renders nothing when no addon plugins are installed.
 */
export async function ContentAddonList({
  spaceId,
  spaceKind,
  target,
  contentId,
  title,
  position = 'bottom',
}: {
  spaceId: string
  spaceKind: SpaceKind
  target: 'blog' | 'qa'
  contentId: string
  title?: string
  position?: 'top' | 'bottom'
}) {
  const plugins = await getEnabledPlugins(spaceId)
  const matching = plugins.filter((plugin) =>
    plugin.surfaces.some(
      (s) =>
        s.type === 'content-addon' &&
        (s.target === undefined || s.target === 'both' || s.target === target),
    ),
  )
  if (matching.length === 0) return null

  const runtimes = await loadSpacePluginRuntimes(
    spaceId,
    matching.map((p) => p.id),
  )
  if (runtimes.size === 0) return null

  const positioned = matching.filter((plugin) => {
    const rt = runtimes.get(plugin.id)
    if (!rt) return false
    const surface = plugin.surfaces.find(
      (s) =>
        s.type === 'content-addon' &&
        (s.target === undefined || s.target === 'both' || s.target === target),
    )
    const schemaDefault = (
      plugin.configSchema as { properties?: Record<string, { default?: unknown }> } | undefined
    )?.properties?.position?.default
    const cfgPos = rt.install.config?.position ?? schemaDefault
    const effectivePos =
      cfgPos === 'top' || cfgPos === 'bottom'
        ? cfgPos
        : surface && surface.type === 'content-addon' && surface.position === 'top'
          ? 'top'
          : 'bottom'
    return effectivePos === position
  })
  if (positioned.length === 0) return null

  return (
    <div className="hc-content-addons" aria-label="内容扩展">
      {positioned.map((plugin) => {
        const rt = runtimes.get(plugin.id)
        if (!rt) return null
        return (
          <section key={plugin.id} className="hc-card hc-content-addon-card">
            <CommunityPluginFrame
              html={rt.code}
              title={plugin.name}
              spaceId={spaceId}
              spaceKind={spaceKind}
              pluginId={plugin.id}
              mode="widget"
              defaultHeight={180}
              libSources={rt.libSources}
              embedDomains={plugin.embedDomains}
              instanceConfig={{
                ...rt.install.config,
                contentId,
                contentType: target,
                ...(title ? { title } : {}),
              }}
            />
          </section>
        )
      })}
    </div>
  )
}
