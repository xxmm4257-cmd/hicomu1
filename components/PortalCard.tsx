import Link from 'next/link'
import type { Space } from '@/lib/types'
import type { PortalStreamItem } from '@/lib/portal'
import { formatFullTime, formatShortTime } from '@/lib/format-time'
import { Avatar } from './Avatar'

function authorLabel(item: PortalStreamItem): string {
  if (item.anonymous) return item.mine ? '我（匿名）' : '匿名'
  return item.authorName ?? '匿名'
}

function coverStyle(community: Space): React.CSSProperties {
  return {
    background: `linear-gradient(135deg, ${community.theme.primary}, ${community.theme.primary}88)`,
  }
}

function HeartIcon() {
  return (
    <svg
      width="12"
      height="12"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M12 20.5s-7-4.4-9-8.8C1.5 8.4 3.7 5 7 5c2 0 3.6 1.1 5 2.8C13.4 6.1 15 5 17 5c3.3 0 5.5 3.4 4 6.7-2 4.4-9 8.8-9 8.8z" />
    </svg>
  )
}

function CommentIcon() {
  return (
    <svg
      width="12"
      height="12"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M21 15a2 2 0 0 1-2 2H8l-4 3V5a2 2 0 0 1 2-2h13a2 2 0 0 1 2 2z" />
    </svg>
  )
}

/** Content card used by community streams, explore streams, and the blog feed grid. */
export function PortalCard({
  item,
  community,
  compact = false,
  badge,
  badgeTone = 'muted',
  chars,
  categoryLabel,
  likeCount,
  commentCount,
  coverPreset,
  dense = false,
}: {
  item: PortalStreamItem
  community: Space
  compact?: boolean
  badge?: string
  badgeTone?: 'public' | 'muted'
  /** Body characters for the "约 N 字" corner chrome. */
  chars?: number
  /** Human category label (blog topic / QA category). */
  categoryLabel?: string
  likeCount?: number
  commentCount?: number
  /** Board preset cover, used only when the post has no image of its own. */
  coverPreset?: string | null
  /** Full-width card: word-count badge sits on the cover. */
  dense?: boolean
}) {
  const cover = item.media[0]
  const preset = cover ? null : coverPreset
  return (
    <Link
      className={[
        'hc-portal-card',
        compact ? 'hc-portal-card-compact' : '',
        dense ? 'hc-portal-card-dense' : '',
      ]
        .filter(Boolean)
        .join(' ')}
      href={item.href}
    >
      <span className="hc-portal-thumb" style={cover || preset ? undefined : coverStyle(community)}>
        {cover ? (
          <img src={cover} alt="" loading="lazy" />
        ) : preset ? (
          <img className="hc-portal-preset" src={preset} alt="" loading="lazy" />
        ) : null}
        {dense && typeof chars === 'number' && chars > 0 ? (
          <span className="hc-portal-thumb-count hc-tabular">约 {chars} 字</span>
        ) : null}
      </span>
      <span className="hc-portal-card-main">
        <span className="hc-portal-card-title">{item.title ?? item.excerpt}</span>
        {item.title ? <span className="hc-portal-card-excerpt">{item.excerpt}</span> : null}
        <span className="hc-portal-card-meta">
          <span className="hc-portal-card-author">
            {!item.anonymous ? (
              <Avatar
                name={item.authorName ?? '匿名'}
                color={item.authorColor ?? '#64748b'}
                image={item.authorImage}
                size={16}
              />
            ) : null}
            <span>{authorLabel(item)}</span>
          </span>
          {categoryLabel ? (
            <>
              <span className="hc-meta-dot" aria-hidden="true">·</span>
              <span>{categoryLabel}</span>
            </>
          ) : null}
          <span className="hc-meta-dot" aria-hidden="true">·</span>
          <time
            className="hc-tabular"
            dateTime={new Date(item.createdAt).toISOString()}
            title={formatFullTime(item.createdAt)}
            suppressHydrationWarning
          >
            {formatShortTime(item.createdAt)}
          </time>
          {typeof chars === 'number' && chars > 0 ? (
            <span className="hc-portal-card-chars hc-tabular">· 约 {chars} 字</span>
          ) : null}
          {typeof item.answerCount === 'number' ? (
            <span className="hc-tabular">· {item.answerCount} 回答</span>
          ) : null}
          {typeof likeCount === 'number' && likeCount > 0 ? (
            <span className="hc-portal-card-stat hc-tabular">
              <HeartIcon /> {likeCount}
            </span>
          ) : null}
          {typeof commentCount === 'number' && commentCount > 0 ? (
            <span className="hc-portal-card-stat hc-tabular">
              <CommentIcon /> {commentCount}
            </span>
          ) : null}
          {badge ? (
            <span className={badgeTone === 'public' ? 'hc-vis-chip hc-vis-public' : 'hc-vis-chip hc-hidden-chip'}>
              {badge}
            </span>
          ) : null}
        </span>
      </span>
    </Link>
  )
}
