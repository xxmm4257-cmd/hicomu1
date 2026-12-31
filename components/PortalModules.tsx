import type { CSSProperties } from 'react'
import Link from 'next/link'
import type { Space, User } from '@/lib/types'
import type { ResolvedPortalModule } from '@/lib/portal-config'
import type { PortalStream, PortalStreamItem } from '@/lib/portal'
import { SpaceHeader } from './SpaceHeader'
import { TextBlock } from './TextBlock'
import { ImageBlock } from './ImageBlock'
import { MusicBlock } from './MusicBlock'
import { Avatar } from './Avatar'
import { PortalCard } from './PortalCard'
import { CommunityShowcase } from './CommunityShowcase'
import CommunityPluginFrame from './CommunityPluginFrame'
import type { SerializedPluginRuntime } from './SpacePluginLayers'
import type { DiscoverableCommunity } from '@/lib/community-discovery'
import { programIconText, programTileColor } from '@/lib/program-display'

function routeOf(module: ResolvedPortalModule): string {
  const nav = module.plugin.surfaces.find((surface) => surface.type === 'nav')
  return nav && nav.type === 'nav' ? nav.route : module.plugin.id
}

function authorLabel(item: PortalStreamItem): string {
  if (item.anonymous) return item.mine ? '我（匿名）' : '匿名'
  return item.authorName ?? '匿名'
}

function moduleHeading(module: ResolvedPortalModule): string {
  if (module.title) return module.title
  if (module.plugin.id === 'blog') return '最新文章'
  if (module.plugin.id === 'qa') return '问答 · 大家在问'
  return module.plugin.name
}

function streamLayout(module: ResolvedPortalModule): 'list' | 'grid' {
  return module.config.layout === 'grid' ? 'grid' : 'list'
}

function QaShelf({
  stream,
  title,
  basePath,
}: {
  stream: PortalStream
  title: string
  basePath: string
}) {
  if (stream.items.length === 0) return null
  return (
    <section className="hc-qa-shelf">
      <header className="hc-portal-section-head">
        <h2>{title}</h2>
        <Link className="hc-text-button" href={`${basePath}/${stream.route}`}>
          查看全部 →
        </Link>
      </header>
      <div className="hc-qa-shelf-list">
        {stream.items.map((item) => (
          <Link key={item.id} className="hc-qa-shelf-row" href={item.href}>
            <span className="hc-qa-chip hc-qa-chip-q" aria-hidden="true">
              问
            </span>
            <span className="hc-qa-shelf-main">
              <span className="hc-qa-shelf-title">{item.title ?? item.excerpt}</span>
              <span className="hc-qa-row-meta">
                {!item.anonymous ? (
                  <Avatar
                    name={item.authorName ?? '匿名'}
                    color={item.authorColor ?? '#64748b'}
                    image={item.authorImage}
                    size={16}
                  />
                ) : null}
                <span>{authorLabel(item)}</span>
                {item.categoryLabel ? <span>{item.categoryLabel}</span> : null}
                <span>{item.answerCount ?? 0} 个回答</span>
              </span>
            </span>
            <span className="hc-qa-row-chevron" aria-hidden="true">
              ›
            </span>
          </Link>
        ))}
      </div>
    </section>
  )
}

function ProgramShelf({
  stream,
  title,
  basePath,
}: {
  stream: PortalStream
  title: string
  basePath: string
}) {
  if (stream.items.length === 0) return null
  return (
    <section className="hc-portal-section">
      <header className="hc-portal-section-head">
        <h2>{title}</h2>
        <Link className="hc-text-button" href={`${basePath}/${stream.route}`}>
          查看全部 →
        </Link>
      </header>
      <div className="hc-program-grid hc-program-grid-shelf">
        {stream.items.map((item) => (
          <Link key={item.id} className="hc-program-tile" href={item.href}>
            <span
              className="hc-program-icon"
              style={{ background: programTileColor(item.title ?? '·') }}
              aria-hidden="true"
            >
              {programIconText(item.title ?? '·')}
            </span>
            <span className="hc-program-tile-name">{item.title}</span>
          </Link>
        ))}
      </div>
    </section>
  )
}

function StreamSection({
  stream,
  space,
  title,
  basePath,
  layout,
  dense = false,
}: {
  stream: PortalStream
  space: Space
  title: string
  basePath: string
  layout: 'list' | 'grid'
  dense?: boolean
}) {
  if (stream.items.length === 0) return null
  return (
    <section className="hc-portal-section">
      <header className="hc-portal-section-head">
        <h2>{title}</h2>
        <Link className="hc-text-button" href={`${basePath}/${stream.route}`}>
          查看全部 →
        </Link>
      </header>
      <div className={layout === 'grid' ? 'hc-portal-grid' : 'hc-portal-list'}>
        {stream.items.map((item) => (
          <PortalCard
            key={item.id}
            item={item}
            community={space}
            compact={layout === 'list'}
            chars={item.chars}
            categoryLabel={item.categoryLabel}
            likeCount={item.likeCount}
            commentCount={item.commentCount}
            coverPreset={item.coverPreset}
            dense={dense}
            badge={item.visibility === 'author' ? '仅自己' : undefined}
          />
        ))}
      </div>
    </section>
  )
}

const HEX_COLOR_RE = /^#[0-9a-f]{6}$/i

function validIconColor(raw: unknown): string | undefined {
  return typeof raw === 'string' && HEX_COLOR_RE.test(raw.trim()) ? raw.trim() : undefined
}

function ChatEntry({
  basePath,
  title,
  iconColor,
}: {
  basePath: string
  title?: string
  iconColor?: string
}) {
  const href = basePath.startsWith('/c/') ? `/messages${basePath}` : `${basePath}/chat`
  return (
    <Link
      className="hc-pinned"
      href={href}
      style={iconColor ? ({ '--hc-module-accent': iconColor } as CSSProperties) : undefined}
    >
      <span
        className="hc-pinned-icon"
        aria-hidden="true"
        style={iconColor ? { background: iconColor } : undefined}
      >
        #
      </span>
      <span className="hc-pinned-body">
        <span>{title?.trim() || '社区大群'}</span>
        <span className="hc-pinned-sub">所有成员都在这里</span>
      </span>
      <span className="hc-pinned-arrow" aria-hidden="true">
        →
      </span>
    </Link>
  )
}

function ModuleEntryIcon({ pluginId }: { pluginId: string }) {
  if (pluginId === 'blog') {
    return (
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        <path d="M12 20h9" />
        <path d="M16.5 3.5a2.12 2.12 0 1 1 3 3L7 19l-4 1 1-4Z" />
      </svg>
    )
  }
  if (pluginId === 'qa') {
    return (
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        <path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z" />
        <path d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z" />
      </svg>
    )
  }
  if (pluginId === 'programs') {
    return (
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        <path d="M4 20h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.93a2 2 0 0 1-1.66-.9l-.82-1.2A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z" />
        <path d="m10 11-2 2 2 2" />
        <path d="m14 11 2 2-2 2" />
      </svg>
    )
  }
  if (pluginId === 'feed') {
    return (
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        <path d="M6 9H4.5a2.5 2.5 0 0 1 0-5H6" />
        <path d="M18 9h1.5a2.5 2.5 0 0 0 0-5H18" />
        <path d="M4 22h16" />
        <path d="M10 14.66V17c0 .55-.47.98-.97 1.21C7.85 18.75 7 20.24 7 22" />
        <path d="M14 14.66V17c0 .55.47.98.97 1.21C16.15 18.75 17 20.24 17 22" />
        <path d="M18 2H6v7a6 6 0 0 0 12 0V2Z" />
      </svg>
    )
  }
  if (pluginId === 'chat') {
    return (
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
      </svg>
    )
  }
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <rect x="3" y="3" width="7" height="7" rx="1.5" />
      <rect x="14" y="3" width="7" height="7" rx="1.5" />
      <rect x="14" y="14" width="7" height="7" rx="1.5" />
      <rect x="3" y="14" width="7" height="7" rx="1.5" />
    </svg>
  )
}

function UnreadBadge({ count }: { count?: number }) {
  if (!count || count <= 0) return null
  return (
    <span
      aria-label={`${count} 条未读`}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        minWidth: 18,
        height: 18,
        padding: '0 5px',
        marginLeft: 6,
        borderRadius: 999,
        background: '#ef4444',
        color: '#ffffff',
        fontSize: 11,
        fontWeight: 700,
        lineHeight: 1,
        verticalAlign: 'middle',
      }}
    >
      {count > 99 ? '99+' : count}
    </span>
  )
}

function EntryLink({
  module,
  basePath,
  badgeCount,
}: {
  module: ResolvedPortalModule
  basePath: string
  badgeCount?: number
}) {
  const iconColor = validIconColor(module.config.iconColor)
  const route = routeOf(module)
  const href =
    module.plugin.id === 'chat' && basePath.startsWith('/c/')
      ? `/messages${basePath}`
      : `${basePath}/${route}`
  return (
    <Link
      className="hc-module"
      data-plugin={module.plugin.id}
      href={href}
      style={iconColor ? ({ '--hc-module-accent': iconColor } as CSSProperties) : undefined}
    >
      <span
        className="hc-module-icon"
        data-plugin={module.plugin.id}
        aria-hidden="true"
        style={{ position: 'relative' }}
      >
        <ModuleEntryIcon pluginId={module.plugin.id} />
        {badgeCount && badgeCount > 0 ? (
          <span
            style={{
              position: 'absolute',
              top: -2,
              right: -2,
              width: 9,
              height: 9,
              borderRadius: 999,
              background: '#ef4444',
              border: '1.5px solid var(--hc-surface, #fff)',
            }}
          />
        ) : null}
      </span>
      <span className="hc-module-title">
        {module.title ?? module.plugin.name}
        <UnreadBadge count={badgeCount} />
      </span>
      <span className="hc-module-desc">{module.plugin.description}</span>
      <span className="hc-module-arrow" aria-hidden="true">
        →
      </span>
    </Link>
  )
}

/** One module instance. Shared by the real page and the layout studio's live canvas. */
export function PortalModuleView({
  space,
  module,
  stream,
  basePath,
  memberCount = 0,
  owner,
  blogEnabled,
  canWrite,
  presentation,
  /** The studio shows an empty block so a freshly added module is visible. */
  showEmpty = false,
  pluginRuntimes,
  pluginBadges,
  safeMode = false,
  deferWidget = false,
  discoverableCommunities = [],
}: {
  space: Space
  module: ResolvedPortalModule
  stream?: PortalStream
  /** `/c/<slug>` or `/h/<slug>`; the site explore page passes `/explore`. */
  basePath: string
  memberCount?: number
  owner?: User | null
  blogEnabled: boolean
  canWrite: boolean
  presentation?: 'entry'
  showEmpty?: boolean
  pluginRuntimes?: Record<string, SerializedPluginRuntime>
  pluginBadges?: Record<string, number>
  safeMode?: boolean
  deferWidget?: boolean
  discoverableCommunities?: DiscoverableCommunity[]
}) {
  const badgeCount = pluginBadges?.[module.plugin.id]
  if (presentation === 'entry') {
    return <EntryLink module={module} basePath={basePath} badgeCount={badgeCount} />
  }
  if (module.mode === 'header') {
    return (
      <SpaceHeader
        space={space}
        config={module.config}
        memberCount={memberCount}
        owner={owner}
        basePath={basePath}
        blogEnabled={blogEnabled}
        canWrite={canWrite}
      />
    )
  }
  if (module.mode === 'chat') {
    if (space.kind !== 'community') return null
    return <ChatEntry basePath={basePath} title={module.title} iconColor={validIconColor(module.config.iconColor)} />
  }
  if (module.mode === 'text') {
    return (
      <TextBlock
        initialTitle={module.title ?? ''}
        initialConfig={module.config}
        showEmpty={showEmpty}
      />
    )
  }
  if (module.mode === 'image') {
    return <ImageBlock spaceId={space.id} initialConfig={module.config} showEmpty={showEmpty} />
  }
  if (module.mode === 'music') {
    return <MusicBlock spaceId={space.id} initialConfig={module.config} showEmpty={showEmpty} />
  }
  if (module.mode === 'explore') {
    // The site-wide feed is a normal stream: same section header, same cards, same
    // 1/2/3-column rhythm as every community module. Its rows come from
    // `exploreStreamItems` (adapter in lib/explore.ts).
    return (
      <StreamSection
        stream={stream ?? { moduleId: module.id, pluginId: 'explore', pluginName: moduleHeading(module), route: '', items: [] }}
        space={space}
        title={moduleHeading(module)}
        basePath={basePath}
        layout={streamLayout(module)}
      />
    )
  }
  if (module.mode === 'widget') {
    const rt = pluginRuntimes?.[module.plugin.id]
    const widgetSurface = module.plugin.surfaces.find((s) => s.type === 'home-widget')
    const defaultHeight =
      widgetSurface && widgetSurface.type === 'home-widget' && widgetSurface.defaultHeight
        ? widgetSurface.defaultHeight
        : 320
    if (safeMode) {
      return (
        <section className="hc-card hc-plugin-widget-card">
          <div className="hc-portal-section-head">
            <h2>{moduleHeading(module)}</h2>
            <Link className="hc-text-button" href={`${basePath}/${routeOf(module)}`}>
              独立打开 →
            </Link>
          </div>
          <p className="hc-hint">安全模式下已跳过自定义插件小部件。</p>
        </section>
      )
    }
    if (!rt) {
      return showEmpty ? (
        <section className="hc-card hc-plugin-widget-card">
          <div className="hc-portal-section-head">
            <h2>{moduleHeading(module)}</h2>
            <span className="hc-hint">自定义小部件</span>
          </div>
          <p className="hc-hint">保存并刷新后将在此实时渲染「{module.plugin.name}」。</p>
        </section>
      ) : (
        <EntryLink module={module} basePath={basePath} badgeCount={badgeCount} />
      )
    }
    const hideHeader = module.config.hideTitle === true
    const rawWidgetHeight = module.config.widgetHeight
    const fixedHeight =
      typeof rawWidgetHeight === 'number' && Number.isFinite(rawWidgetHeight) && rawWidgetHeight > 0
        ? Math.max(64, Math.min(1600, Math.round(rawWidgetHeight)))
        : undefined
    return (
      <section className={hideHeader ? 'hc-plugin-widget-bare' : 'hc-card hc-plugin-widget-card'}>
        {!hideHeader ? (
          <header className="hc-portal-section-head">
            <h2>
              {moduleHeading(module)}
              <UnreadBadge count={badgeCount} />
            </h2>
            <Link className="hc-text-button" href={`${basePath}/${routeOf(module)}`}>
              全屏 →
            </Link>
          </header>
        ) : null}
        <CommunityPluginFrame
          html={rt.code}
          title={moduleHeading(module)}
          spaceId={space.id}
          spaceKind={space.kind}
          pluginId={module.plugin.id}
          mode="widget"
          defaultHeight={defaultHeight}
          fixedHeight={fixedHeight}
          lazy
          deferActivation={deferWidget}
          libs={rt.libs}
          libSources={rt.libSources}
          embedDomains={rt.embedDomains}
          permissions={module.plugin.permissions}
          instanceConfig={module.config}
        />
      </section>
    )
  }
  if (module.mode === 'entry') {
    return <EntryLink module={module} basePath={basePath} badgeCount={badgeCount} />
  }

  if (module.plugin.id === 'communities') {
    const slice = discoverableCommunities.slice(0, module.limit)
    return (
      <section className="hc-portal-section">
        <header className="hc-portal-section-head">
          <h2>{moduleHeading(module)}</h2>
          <Link className="hc-text-button" href={`${basePath}/communities`}>
            查看全部 →
          </Link>
        </header>
        <CommunityShowcase communities={slice} variant={space.kind === 'explore' ? 'toc' : 'cards'} />
      </section>
    )
  }

  if (!stream || stream.items.length === 0) {
    // A configured plugin must stay visible even before it has content: hiding the
    // whole section makes the home page look like the plugin is missing/disabled.
    const emptyText =
      module.plugin.id === 'blog'
        ? '还没有文章，发布后会出现在这里。'
        : module.plugin.id === 'qa'
          ? '还没有问题，提问后会出现在这里。'
          : module.plugin.id === 'programs'
            ? '还没有小程序，上传后会出现在这里。'
            : '还没有内容，发布后会自动出现在这里。'
    return (
      <section className="hc-portal-section">
        <header className="hc-portal-section-head">
          <h2>{moduleHeading(module)}</h2>
          {/* Keep the entry even with zero rows: it is the only route to the plugin's
              own page (blog pool, Q&A ask box, program shelf, etc.). */}
          <Link className="hc-text-button" href={`${basePath}/${routeOf(module)}`}>
            查看全部 →
          </Link>
        </header>
        <p className="hc-empty-line">{emptyText}</p>
      </section>
    )
  }
  const limitedStream =
    stream.items.length > module.limit
      ? { ...stream, items: stream.items.slice(0, module.limit) }
      : stream
  if (module.plugin.id === 'programs') {
    return <ProgramShelf stream={limitedStream} title={moduleHeading(module)} basePath={basePath} />
  }
  return module.plugin.id === 'qa' ? (
    <QaShelf stream={limitedStream} title={moduleHeading(module)} basePath={basePath} />
  ) : (
    <StreamSection
      stream={limitedStream}
      space={space}
      title={moduleHeading(module)}
      basePath={basePath}
      layout={streamLayout(module)}
      dense={
        space.kind === 'community' && space.homeStyle === 'hc' && limitedStream.pluginId === 'blog'
      }
    />
  )
}

/**
 * Renders the ordered module list for a community or home. There is no preset branch
 * here: the list is authoritative, duplicates are intentional, and stream slices were
 * already partitioned by `loadPortalStreams` so later blocks never repeat earlier rows.
 */
export function PortalModules({
  space,
  modules,
  streams,
  basePath,
  memberCount = 0,
  owner,
  blogEnabled,
  canWrite,
  pluginRuntimes,
  pluginBadges,
  safeMode = false,
  discoverableCommunities = [],
}: {
  space: Space
  modules: ResolvedPortalModule[]
  streams: PortalStream[]
  /** `/c/<slug>` or `/h/<slug>`; the site explore page passes `/explore`. */
  basePath: string
  memberCount?: number
  owner?: User | null
  blogEnabled: boolean
  canWrite: boolean
  pluginRuntimes?: Record<string, SerializedPluginRuntime>
  pluginBadges?: Record<string, number>
  safeMode?: boolean
  discoverableCommunities?: DiscoverableCommunity[]
}) {
  const AUTO_MOUNT_WIDGET_LIMIT = 3
  let customWidgetIndex = 0
  return (
    <>
      {modules.map((module) => {
        const isCustomWidget = module.mode === 'widget' && module.plugin.kind === 'community'
        const deferWidget = isCustomWidget && customWidgetIndex++ >= AUTO_MOUNT_WIDGET_LIMIT
        const view = (
          <PortalModuleView
            key={module.id}
            space={space}
            module={module}
            stream={streams.find((entry) => entry.moduleId === module.id)}
            basePath={basePath}
            memberCount={memberCount}
            owner={owner}
            blogEnabled={blogEnabled}
            canWrite={canWrite}
            pluginRuntimes={pluginRuntimes}
            pluginBadges={pluginBadges}
            safeMode={safeMode}
            deferWidget={deferWidget}
            discoverableCommunities={discoverableCommunities}
          />
        )
        if (space.kind === 'explore') {
          return (
            <div
              key={module.id}
              id={`explore-mod-${module.id}`}
              className="hc-book-module-wrap"
              data-module-plugin={module.plugin.id}
              data-module-mode={module.mode}
            >
              {view}
            </div>
          )
        }
        return view
      })}
    </>
  )
}
