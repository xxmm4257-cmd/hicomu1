import Link from 'next/link'
import { spaceHeaderConfig } from '@/lib/space-header'
import type { Space, User } from '@/lib/types'
import { Avatar } from './Avatar'

const HOME_VISIBILITY: Record<string, string> = {
  self: '仅自己',
  friends: '朋友可见',
  public: '公开',
}

/**
 * The `space-header` module. It is the space's identity card, not page chrome: the owner
 * can place several (or none). Communities show member count; homes show their privacy
 * level. The `hc` style keeps the brand/compose bar the HC-shaped starter uses.
 */
export function SpaceHeader({
  space,
  config: rawConfig,
  memberCount = 0,
  owner,
  basePath,
  blogEnabled,
  canWrite,
}: {
  space: Space
  config: Record<string, unknown>
  memberCount?: number
  owner?: User | null
  /** `/c/<slug>` or `/h/<slug>`. */
  basePath: string
  blogEnabled: boolean
  canWrite: boolean
}) {
  const config = spaceHeaderConfig(rawConfig)
  const isHome = space.kind === 'home'
  const ownerName = owner?.displayName ?? space.ownerUsername
  const avatarName = isHome ? ownerName : space.name
  const avatarColor = isHome ? owner?.avatarColor : space.theme.primary
  const avatarImage = isHome ? owner?.avatarImage : space.avatarImage
  const visibilityText = HOME_VISIBILITY[space.visibility] ?? space.visibility
  const subtitle = isHome
    ? space.name === `${ownerName} 的家`
      ? `个人主页 · ${visibilityText}`
      : `${ownerName} 的家 · ${visibilityText}`
    : `${memberCount} 位成员`
  const intro = config.showIntro ? space.intro.trim() : ''
  const ownerTags = isHome && Array.isArray(owner?.tags) ? owner.tags : []

  if (config.style === 'hc') {
    return (
      <header className="hc-hc-top">
        <span className="hc-hc-brand">
          <Avatar name={avatarName} color={avatarColor} image={avatarImage} size={32} />
          <span>
            <strong>{space.name}</strong>
            <em>{isHome ? '家' : blogEnabled ? '博客' : '社区'}</em>
          </span>
        </span>
        {config.showCompose && blogEnabled && canWrite ? (
          <Link className="hc-compose hc-hc-compose" href={`${basePath}/blog/new?from=home`}>
            <span className="hc-compose-icon" aria-hidden="true">
              <svg
                width="14"
                height="14"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M12 20h9" />
                <path d="M16.5 3.5a2.12 2.12 0 1 1 3 3L7 19l-4 1 1-4Z" />
              </svg>
            </span>
            <span className="hc-compose-hint">写点什么吧？</span>
          </Link>
        ) : null}
      </header>
    )
  }

  if (config.style === 'compact') {
    return (
      <header className="hc-card hc-home-head">
        <div className="hc-home-head-main">
          <Avatar name={avatarName} color={avatarColor} image={avatarImage} size={44} />
          <span className="hc-home-head-text">
            <h1 className="hc-page-title hc-home-name">{space.name}</h1>
            <span className="hc-hint">{subtitle}</span>
          </span>
        </div>
        {intro ? <p className="hc-hint hc-home-intro">{intro}</p> : null}
        {ownerTags.length > 0 ? (
          <div className="hc-home-tags" aria-label="个人 tag">
            {ownerTags.map((tag) => (
              <span key={tag} className="hc-home-tag">
                <span className="hc-home-tag-hash" aria-hidden="true">#</span>
                <span>{tag}</span>
              </span>
            ))}
          </div>
        ) : null}
      </header>
    )
  }

  return (
    <header
      className="hc-hero"
      style={{
        background: `linear-gradient(135deg, ${space.theme.primary}, ${space.theme.primary}99)`,
      }}
    >
      <span className="hc-hero-title">
        <Avatar name={avatarName} color={avatarColor} image={avatarImage} size={48} />
        <h1>{space.name}</h1>
      </span>
      {intro ? <p>{intro}</p> : null}
      {isHome ? (
        <div className="hc-hero-meta">
          <span className="hc-member-count">{subtitle}</span>
          {ownerTags.length > 0 ? (
            <div className="hc-hero-tags" aria-label="个人 tag">
              {ownerTags.map((tag) => (
                <span key={tag} className="hc-hero-tag">
                  <span className="hc-hero-tag-hash" aria-hidden="true">#</span>
                  <span>{tag}</span>
                </span>
              ))}
            </div>
          ) : null}
        </div>
      ) : config.showMemberCount ? (
        <span className="hc-member-count">{subtitle}</span>
      ) : null}
    </header>
  )
}
