import Link from 'next/link'
import { notFound } from 'next/navigation'
import { requireUser } from '@/lib/session'
import { getCommunityBySlug, getMembership } from '@/lib/communities'
import { assertPluginEnabled } from '@/lib/plugins/host'
import { listQaFeatured, listQaQuestions, type QaSort } from '@/lib/qa'
import { QA_CATEGORIES, qaCategoryLabel, isQACategory } from '@/lib/qa-categories'
import { followedQuestions, qaSeenAt } from '@/lib/qa-social'
import { QaCompose } from '@/components/QaCompose'
import { Avatar } from '@/components/Avatar'
import { BackLink } from '@/components/BackLink'
import { MarkQaSeen } from '@/components/MarkQaSeen'
import { ContentOrderButton } from '@/components/ContentOrderButton'
import { getSpaceContentOrder } from '@/lib/content-order'
import { formatFullTime, formatShortTime } from '@/lib/format-time'

/** Anonymous posts have no name for anyone but their author; never fall back to an id. */
function authorLabel(item: { anonymous: boolean; mine: boolean; authorName: string | null }): string {
  if (item.anonymous) return item.mine ? '我（匿名）' : '匿名'
  return item.authorName ?? '匿名'
}

const SORTS: Array<{ key: QaSort; label: string }> = [
  { key: 'newest', label: '最新' },
  { key: 'oldest', label: '最早' },
  { key: 'answers', label: '回答最多' },
]

/** Q&A index, HC-style: compose, search + filters, featured shelf, then 问-chip rows. */
export default async function QaPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>
  searchParams: Promise<{
    before?: string | string[]
    q?: string | string[]
    category?: string | string[]
    sort?: string | string[]
    random?: string | string[]
    followed?: string | string[]
  }>
}) {
  const user = await requireUser()
  const { slug } = await params
  const sp = await searchParams
  const one = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value) ?? ''
  const query = one(sp.q).trim()
  const rawCategory = one(sp.category)
  const category = isQACategory(rawCategory) ? rawCategory : ''
  const rawSort = one(sp.sort)
  const sort: QaSort =
    rawSort === 'oldest' || rawSort === 'answers' || rawSort === 'random' ? rawSort : 'newest'
  const randomSeed = Number(one(sp.random)) || 1
  const followedOnly = one(sp.followed) === '1'
  const parsedBefore = Number(one(sp.before))
  const beforeTs =
    sort === 'newest' && Number.isFinite(parsedBefore) && parsedBefore > 0 ? parsedBefore : undefined

  const community = await getCommunityBySlug(slug)
  if (!community || community.hiddenAt) notFound()
  const membership = await getMembership(community.id, user.username)
  if (!membership) notFound()
  const plugin = await assertPluginEnabled(community.id, 'qa').catch(() => null)
  if (!plugin) notFound()

  const followed = await followedQuestions(community.id, user.username)
  const seenAt = (await qaSeenAt(community.id, user.username)) || user.lastSeenAt
  const showFeatured = !query && !category && !followedOnly && sort === 'newest' && !beforeTs
  const featured = showFeatured
    ? await listQaFeatured({ community, viewer: user, membership, limit: 4 })
    : []
  const featuredIds = new Set(featured.map((question) => question.id))
  const questions = await listQaQuestions({
    community,
    viewer: user,
    membership,
    limit: 30,
    ...(beforeTs ? { before: beforeTs } : {}),
    ...(query ? { query } : {}),
    ...(category ? { categories: [category] } : {}),
    ...(sort !== 'newest' ? { sort } : {}),
    ...(sort === 'random' ? { randomSeed } : {}),
    ...(followedOnly ? { ids: [...followed] } : {}),
  })
  const visibleQuestions = questions.filter((question) => !featuredIds.has(question.id))
  const canModerate = membership.role === 'owner' || membership.role === 'admin'
  const canSort = canModerate && sort === 'newest' && !query && !category && !followedOnly && !beforeTs && questions.length > 1
  const manualOrder = canSort ? await getSpaceContentOrder(community.id, 'qa') : []

  function hrefFor(next: {
    q?: string
    category?: string
    sort?: QaSort
    random?: number
    before?: number
    followed?: boolean
  }): string {
    const params = new URLSearchParams()
    const nextQuery = next.q === undefined ? query : next.q
    const nextCategory = next.category === undefined ? category : next.category
    const nextSort = next.sort === undefined ? sort : next.sort
    const nextRandom = next.random === undefined ? randomSeed : next.random
    const nextBefore = next.before === undefined ? beforeTs : next.before
    const nextFollowed = next.followed === undefined ? followedOnly : next.followed
    if (nextFollowed) params.set('followed', '1')
    if (nextQuery) params.set('q', nextQuery)
    if (nextCategory) params.set('category', nextCategory)
    if (nextSort !== 'newest') params.set('sort', nextSort)
    if (nextSort === 'random') params.set('random', String(nextRandom))
    if (nextSort === 'newest' && nextBefore) params.set('before', String(nextBefore))
    const encoded = params.toString()
    return `/c/${slug}/qa${encoded ? `?${encoded}` : ''}`
  }

  return (
    <section>
      <div className="hc-page-head hc-qa-index-head">
        <BackLink fallback={`/c/${community.slug}`} label={community.name} />
        <h1 className="hc-page-title">问答</h1>
        <div className="hc-qa-index-actions">
          {canSort ? (
            <ContentOrderButton
              apiUrl={`/api/communities/${community.id}/content-order`}
              pluginId="qa"
              items={questions.map((q) => ({
                id: q.id,
                title: q.title ?? '（无标题）',
                meta: `${authorLabel(q)} · ${q.answerCount} 个回答`,
              }))}
              pinnedIds={manualOrder}
            />
          ) : null}
          <QaCompose
            spaceId={community.id}
            slug={community.slug}
            supportsPublic={community.visibility === 'public'}
            variant="button"
          />
        </div>
      </div>

      <div className="hc-index-bar">
        <div className="hc-qa-sort-row" style={{ margin: 0 }}>
          {SORTS.map((item) => (
            <Link
              key={item.key}
              className={sort === item.key ? 'hc-qa-sort hc-qa-sort-on' : 'hc-qa-sort'}
              href={hrefFor({ sort: item.key, before: 0 })}
            >
              {item.label}
            </Link>
          ))}
          <Link
            className={sort === 'random' ? 'hc-qa-sort hc-qa-sort-on' : 'hc-qa-sort'}
            href={hrefFor({ sort: 'random', random: randomSeed + 1, before: 0 })}
          >
            换一批
          </Link>
          <Link
            className={followedOnly ? 'hc-qa-sort hc-qa-sort-on' : 'hc-qa-sort'}
            href={hrefFor({ followed: !followedOnly, before: 0 })}
          >
            只看关注
          </Link>
        </div>

        <form className="hc-inline-search" action={`/c/${community.slug}/qa`} method="get">
          {followedOnly ? <input type="hidden" name="followed" value="1" /> : null}
          {category ? <input type="hidden" name="category" value={category} /> : null}
          {sort !== 'newest' ? <input type="hidden" name="sort" value={sort} /> : null}
          {sort === 'random' ? <input type="hidden" name="random" value={randomSeed} /> : null}
          <svg
            className="hc-inline-search-icon"
            width="14"
            height="14"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <circle cx="11" cy="11" r="7" />
            <path d="m20 20-3.5-3.5" />
          </svg>
          <input
            className="hc-inline-search-input"
            type="search"
            name="q"
            defaultValue={query}
            placeholder="搜索问题…"
            aria-label="搜索问答"
          />
        </form>
      </div>

      <div className="hc-chip-row hc-qa-categories">
        <Link className={!category ? 'hc-chip hc-chip-on' : 'hc-chip'} href={hrefFor({ category: '', before: 0 })}>
          全部
        </Link>
        {QA_CATEGORIES.map((item) => (
          <Link
            key={item.key}
            className={category === item.key ? 'hc-chip hc-chip-on' : 'hc-chip'}
            href={hrefFor({ category: item.key, before: 0 })}
          >
            {item.label}
          </Link>
        ))}
      </div>

      {featured.length > 0 ? (
        <section className="hc-qa-featured">
          <header className="hc-portal-section-head">
            <h2>精选问答</h2>
          </header>
          <div className="hc-qa-featured-list">
            {featured.map((question) => (
              <Link key={question.id} className="hc-qa-featured-row" href={`/c/${community.slug}/qa/${question.id}`}>
                <span className="hc-qa-chip hc-qa-chip-q" aria-hidden="true">问</span>
                <span className="hc-qa-row-main">
                  <span className="hc-qa-row-text">{question.title ?? '（无标题）'}</span>
                  <span className="hc-qa-row-meta">
                    <span>{qaCategoryLabel(question.category)}</span>
                    <span>{question.answerCount} 个回答</span>
                    <span>{authorLabel(question)}</span>
                  </span>
                </span>
                <span className="hc-qa-row-chevron" aria-hidden="true">›</span>
              </Link>
            ))}
          </div>
        </section>
      ) : null}

      {visibleQuestions.length === 0 ? (
        <p className="hc-empty-line">{followedOnly ? '还没有关注的问题。' : '还没有问题。'}</p>
      ) : (
        <div className="hc-qa-list">
          {visibleQuestions.map((question) => (
            <Link
              key={question.id}
              className={question.hiddenAt ? 'hc-qa-row hc-qa-row-hidden' : 'hc-qa-row'}
              href={`/c/${community.slug}/qa/${question.id}`}
            >
              <span className="hc-qa-chip hc-qa-chip-q" aria-hidden="true">
                问
              </span>
              <span className="hc-qa-row-main">
                <span className="hc-qa-row-text">
                  {question.title ?? '（无标题）'}
                  {question.latestActivityAt > seenAt ? <span className="hc-vis-chip hc-vis-public">新</span> : null}
                  {followed.has(question.id) ? <span className="hc-qa-followed-star" title="已关注">★</span> : null}
                  {question.featuredAt ? <span className="hc-vis-chip hc-vis-public">精选</span> : null}
                  {question.hiddenAt && canModerate ? <span className="hc-hidden-chip">已隐藏</span> : null}
                </span>
                <span className="hc-qa-row-meta">
                  {!question.anonymous ? (
                    <Avatar
                      name={question.authorName ?? '匿名'}
                      color={question.authorColor ?? '#64748b'}
                      image={question.authorImage}
                      size={18}
                    />
                  ) : null}
                  <span>{authorLabel(question)}</span>
                  <span>·</span>
                  <span>{qaCategoryLabel(question.category)}</span>
                  <span>·</span>
                  <time
                    className="hc-tabular"
                    dateTime={new Date(question.createdAt).toISOString()}
                    title={formatFullTime(question.createdAt)}
                    suppressHydrationWarning
                  >
                    {formatShortTime(question.createdAt)}
                  </time>
                  <span>·</span>
                  <span className="hc-tabular">{question.answerCount} 个回答</span>
                  {question.visibility === 'public' ? <span className="hc-vis-chip hc-vis-public">公开</span> : null}
                </span>
              </span>
              <span className="hc-qa-row-chevron" aria-hidden="true">
                ›
              </span>
            </Link>
          ))}
        </div>
      )}

      {sort === 'newest' && !followedOnly && questions.length >= 30 ? (
        <div className="hc-pager">
          <Link
            className="hc-text-button"
            href={hrefFor({ before: questions[questions.length - 1]!.createdAt })}
          >
            更早的问题 →
          </Link>
        </div>
      ) : null}
      {beforeTs ? (
        <div className="hc-pager">
          <Link className="hc-text-button" href={hrefFor({ before: 0 })}>
            ← 回到最新
          </Link>
        </div>
      ) : null}
      {!query && !category && !followedOnly && sort === 'newest' && !beforeTs ? (
        <MarkQaSeen spaceId={community.id} />
      ) : null}
    </section>
  )
}
