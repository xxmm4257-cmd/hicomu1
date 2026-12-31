import Link from 'next/link'
import type { DiscoverableCommunity } from '@/lib/community-discovery'
import { Avatar } from './Avatar'

function contentSummary(c: DiscoverableCommunity): string {
  const parts: string[] = [`${c.memberCount} 位成员`]
  if (c.publicBlogCount > 0) parts.push(`${c.publicBlogCount} 篇博客`)
  if (c.publicQaCount > 0) parts.push(`${c.publicQaCount} 个问答`)
  if (c.publicProgramCount > 0) parts.push(`${c.publicProgramCount} 个小程序`)
  return parts.join(' · ')
}

function tocMeta(c: DiscoverableCommunity): string {
  const shortIntro = c.intro?.trim()
  if (shortIntro) {
    const clipped = [...shortIntro].length > 18 ? `${[...shortIntro].slice(0, 18).join('')}…` : shortIntro
    return `${clipped} · ${c.memberCount} 人`
  }
  return `${c.memberCount} 人`
}

export function CommunityShowcase({
  communities,
  emptyText = '暂时还没有开启推荐曝光的公开社区。',
  variant = 'toc',
}: {
  communities: DiscoverableCommunity[]
  emptyText?: string
  /** `toc` renders a book table-of-contents directory with dotted leader lines; `cards` uses grid cards. */
  variant?: 'toc' | 'cards'
}) {
  if (communities.length === 0) {
    return <p className="hc-empty-line">{emptyText}</p>
  }

  if (variant === 'toc') {
    const twoCol = communities.length >= 6
    return (
      <ol className={`hc-book-toc${twoCol ? ' hc-book-toc-two-col' : ''}`}>
        {communities.map((community, idx) => (
          <li key={community.id} className="hc-book-toc-item">
            <Link
              href={`/c/${community.slug}`}
              className="hc-book-toc-row"
              data-world-kind="community"
              data-world-name={community.name}
              data-world-icon={community.avatarImage ?? ''}
              data-world-color={community.avatarColor}
            >
              <span className="hc-book-toc-num hc-tabular">
                {String(idx + 1).padStart(2, '0')}
              </span>
              <span className="hc-book-toc-name">
                {community.name}
                {community.featured ? (
                  <span className="hc-book-toc-mark" title="推荐社区">
                    · 荐
                  </span>
                ) : null}
              </span>
              <span className="hc-book-toc-leader" aria-hidden="true" />
              <span className="hc-book-toc-meta">{tocMeta(community)}</span>
            </Link>
          </li>
        ))}
      </ol>
    )
  }

  return (
    <div className="hc-community-showcase">
      {communities.map((community) => (
        <Link
          key={community.id}
          href={`/c/${community.slug}`}
          className="hc-card hc-community-showcase-card"
          data-world-kind="community"
          data-world-name={community.name}
          data-world-icon={community.avatarImage ?? ''}
          data-world-color={community.avatarColor}
        >
          <div className="hc-community-showcase-head">
            <Avatar
              name={community.name}
              color={community.avatarColor}
              image={community.avatarImage}
              size={42}
            />
            <div className="hc-community-showcase-title-wrap">
              <div className="hc-community-showcase-title-row">
                <strong className="hc-community-showcase-name">{community.name}</strong>
                {community.featured ? (
                  <span className="hc-vis-chip hc-vis-public">推荐</span>
                ) : null}
              </div>
              <span className="hc-hint" style={{ fontSize: 12 }}>
                {contentSummary(community)}
              </span>
            </div>
          </div>
          {community.intro ? (
            <p className="hc-community-showcase-intro">{community.intro}</p>
          ) : null}
        </Link>
      ))}
    </div>
  )
}
