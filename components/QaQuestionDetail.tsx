import Link from 'next/link'
import { notFound } from 'next/navigation'
import { assertPluginEnabled } from '@/lib/plugins/host'
import { getQaQuestion, listPublicQaAnswers, listQaAnswers, publicQaReadable } from '@/lib/qa'
import { projectContent } from '@/lib/content'
import { canViewContent } from '@/lib/visibility'
import { qaCategoryLabel } from '@/lib/qa-categories'
import { formatFullTime, formatShortTime } from '@/lib/format-time'
import { isQuestionFollowed } from '@/lib/qa-social'
import { getQaPollState } from '@/lib/qa-polls'
import { QaActions } from './QaActions'
import { QaAnswerForm } from './QaAnswerForm'
import { QaFollowButton } from './QaFollowButton'
import { QaPollCard } from './QaPollCard'
import { BackLink } from './BackLink'
import { Avatar } from './Avatar'
import { ContentAddonList } from './ContentAddonList'
import type { Membership, Space, User } from '@/lib/types'

function authorLabel(item: { anonymous: boolean; mine: boolean; authorName: string | null }): string {
  if (item.anonymous) return item.mine ? '我（匿名）' : '匿名'
  return item.authorName ?? '匿名'
}

export async function QaQuestionDetail({
  community,
  viewer,
  membership,
  questionId,
  fromHome = false,
  backFallback,
  backLabel,
  sourceCommunityHref,
}: {
  community: Space
  viewer: User | null
  membership: Membership | null
  questionId: string
  fromHome?: boolean
  backFallback?: string
  backLabel?: string
  sourceCommunityHref?: string
}) {
  const plugin = await assertPluginEnabled(community.id, 'qa').catch(() => null)
  if (!plugin) notFound()

  const question = await getQaQuestion(community.id, questionId)
  if (!question) notFound()

  const canModerate = Boolean(membership && (membership.role === 'owner' || membership.role === 'admin'))
  if (question.hiddenAt && !canModerate) notFound()

  const readable = membership
    ? Boolean(viewer) && canViewContent(question, viewer!)
    : publicQaReadable(community, membership, question)
  if (!readable) notFound()

  const view = await projectContent(question, viewer ?? { username: '' }, community, membership)
  const answers =
    membership && viewer
      ? await listQaAnswers({ community, viewer, membership, questionId: question.id })
      : await listPublicQaAnswers(community, question.id)
  const following =
    membership && viewer
      ? await isQuestionFollowed(community.id, question.id, viewer.username)
      : false
  const pollState =
    question.pollOptions && question.pollOptions.length >= 2
      ? await getQaPollState({
          spaceId: community.id,
          questionId: question.id,
          options: question.pollOptions,
          viewerUsername: viewer?.username ?? null,
        })
      : null

  const titleText = view.title ?? ''
  const bodyText = view.body ?? ''
  const bodyRest =
    titleText && bodyText.startsWith(titleText) ? bodyText.slice(titleText.length).trim() : bodyText
  const images = (media: string[]) =>
    media.filter((url) => url.startsWith(`/api/media/${community.id}/`))

  const fallback = backFallback ?? (fromHome ? `/c/${community.slug}` : `/c/${community.slug}/qa`)
  const label = backLabel ?? (fromHome ? community.name : '问答')

  return (
    <section className="hc-qa-thread">
      <div className="hc-page-head">
        <BackLink fallback={fallback} label={label} />
        {sourceCommunityHref ? (
          <Link className="hc-text-button" href={sourceCommunityHref}>
            来自 {community.name} →
          </Link>
        ) : null}
      </div>

      <ContentAddonList
        spaceId={community.id}
        spaceKind={community.kind}
        target="qa"
        contentId={view.id}
        title={view.title}
        position="top"
      />

      <article className={view.hiddenAt ? 'hc-qa-detail-q hc-post-hidden' : 'hc-qa-detail-q'}>
        <span className="hc-qa-chip hc-qa-chip-q" aria-hidden="true">
          问
        </span>
        <div className="hc-qa-detail-q-main">
          <p className="hc-qa-detail-q-text">{view.title ?? '（无标题）'}</p>
          {bodyRest && bodyRest !== titleText ? (
            <p className="hc-qa-detail-q-body">{bodyRest}</p>
          ) : null}
          {pollState ? (
            <QaPollCard
              spaceId={community.id}
              questionId={view.id}
              initial={pollState}
              signedIn={Boolean(viewer)}
              canReply={Boolean(membership && viewer)}
            />
          ) : null}
          {images(view.media).length > 0 ? (
            <div className="hc-post-media">
              {images(view.media).map((url) => (
                <img key={url} src={url} alt="" className="hc-post-image" loading="lazy" data-hc-lightbox />
              ))}
            </div>
          ) : null}
          <div className="hc-qa-card-meta">
            {!view.anonymous ? (
              <Avatar
                name={view.authorName ?? '匿名'}
                color={view.authorColor ?? '#64748b'}
                image={view.authorImage}
                size={20}
                href={view.authorUsername ? `/h/${view.authorUsername}` : undefined}
              />
            ) : null}
            <span>{authorLabel(view)}</span>
            <span>·</span>
            <span>{qaCategoryLabel(view.category)}</span>
            {view.featuredAt ? <span className="hc-vis-chip hc-vis-public">精选</span> : null}
            <span>·</span>
            <time
              className="hc-tabular"
              dateTime={new Date(view.createdAt).toISOString()}
              title={formatFullTime(view.createdAt)}
              suppressHydrationWarning
            >
              {formatShortTime(view.createdAt)}
            </time>
            <span>·</span>
            <span className="hc-tabular">{answers.length} 个回答</span>
            {view.visibility === 'public' ? <span className="hc-vis-chip hc-vis-public">公开</span> : null}
            {view.hiddenAt ? <span className="hc-hidden-chip">已隐藏</span> : null}
            {membership ? (
              <QaActions
                spaceId={community.id}
                itemId={view.id}
                mine={view.mine}
                canModerate={canModerate}
                hidden={Boolean(view.hiddenAt)}
                featured={Boolean(view.featuredAt)}
                redirectOnDelete={fromHome ? `/c/${community.slug}` : `/c/${community.slug}/qa`}
              />
            ) : null}
          </div>
          {membership ? (
            <div className="hc-qa-follow-row">
              <QaFollowButton spaceId={community.id} questionId={view.id} initialFollowing={following} />
            </div>
          ) : null}
        </div>
      </article>

      <ContentAddonList
        spaceId={community.id}
        spaceKind={community.kind}
        target="qa"
        contentId={view.id}
        title={view.title}
      />

      <div className="hc-qa-answers">
        {answers.length === 0 ? <p className="hc-qa-no-answer">还没有回答，来写下第一条吧</p> : null}
        {answers.map((answer) => (
          <div key={answer.id} className={answer.hiddenAt ? 'hc-qa-answer hc-post-hidden' : 'hc-qa-answer'}>
            <span className="hc-qa-chip hc-qa-chip-a" aria-hidden="true">
              答
            </span>
            <div className="hc-qa-answer-main">
              <span className="hc-qa-answer-content">{answer.body}</span>
              {images(answer.media).length > 0 ? (
                <div className="hc-post-media">
                  {images(answer.media).map((url) => (
                    <img key={url} src={url} alt="" className="hc-post-image" loading="lazy" data-hc-lightbox />
                  ))}
                </div>
              ) : null}
              <span className="hc-qa-answer-time">
                {!answer.anonymous ? (
                  <Avatar
                    name={answer.authorName ?? '匿名'}
                    color={answer.authorColor ?? '#64748b'}
                    image={answer.authorImage}
                    size={18}
                    href={answer.authorUsername ? `/h/${answer.authorUsername}` : undefined}
                  />
                ) : null}
                <span>{authorLabel(answer)}</span>
                <span>·</span>
                <time
                  className="hc-tabular"
                  dateTime={new Date(answer.createdAt).toISOString()}
                  title={formatFullTime(answer.createdAt)}
                  suppressHydrationWarning
                >
                  {formatShortTime(answer.createdAt)}
                </time>
                {answer.hiddenAt ? <span className="hc-hidden-chip">已隐藏</span> : null}
                {membership ? (
                  <QaActions
                    spaceId={community.id}
                    itemId={answer.id}
                    mine={answer.mine}
                    canModerate={canModerate}
                    hidden={Boolean(answer.hiddenAt)}
                  />
                ) : null}
              </span>
            </div>
          </div>
        ))}
      </div>

      {membership ? (
        <QaAnswerForm spaceId={community.id} questionId={view.id} />
      ) : (
        <p className="hc-hint" style={{ marginTop: 12 }}>
          这是来自 <Link className="hc-link" href={`/c/${community.slug}`}>{community.name}</Link> 的公开问答，加入社区后即可参与回答。
        </p>
      )}
    </section>
  )
}
