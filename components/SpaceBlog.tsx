import Link from 'next/link'
import { notFound } from 'next/navigation'
import { assertPluginEnabled } from '@/lib/plugins/host'
import { listBlogTargets, originalOf } from '@/lib/blog-republish'
import {
  blogCommentCounts,
  blogCover,
  blogExcerpt,
  getBlogPost,
  listBlogComments,
  listBlogPosts,
  listPublicBlogComments,
  publicBlogReadable,
} from '@/lib/blog'
import { BLOG_BOARDS, blogBoardOfTopic, blogCategoryPath, blogCategoryLabel, blogTopicsOfBoard, isBlogBoard, isBlogCategory } from '@/lib/blog-categories'
import { projectContent } from '@/lib/content'
import { likeInfo } from '@/lib/blog-social'
import { blogBoardCover } from '@/lib/feed-covers'
import { canViewContent } from '@/lib/visibility'
import { markdownOutline, renderMarkdownBlocks } from '@/lib/markdown'
import { listBlogAnnotations } from '@/lib/blog-annotations'
import { BlogAnnotatedBody } from './BlogAnnotatedBody'
import { StayTracker } from './StayTracker'
import { isLocalMedia } from './FeedComposer'
import { BackLink } from './BackLink'
import { MarkdownBody } from './MarkdownBody'
import { BlogOutline } from './BlogOutline'
import { BlogEditor } from './BlogEditor'
import { ContentAddonList } from './ContentAddonList'
import { BlogPoolPicker } from './BlogPoolPicker'
import { BlogPostActions } from './BlogPostActions'
import { BlogSocialBar } from './BlogSocialBar'
import { BlogCommentForm } from './BlogCommentForm'
import { BlogCommentActions } from './BlogCommentActions'
import { Avatar } from './Avatar'
import { InfiniteScroll } from './InfiniteScroll'
import { PortalCard } from './PortalCard'
import { ContentOrderButton } from './ContentOrderButton'
import { getSpaceContentOrder } from '@/lib/content-order'
import { formatFullTime, formatShortTime } from '@/lib/format-time'
import type { Membership, Space, User } from '@/lib/types'

/**
 * Everything a blog page needs to know about the space it renders in. Communities and
 * homes share the same Content kernel and the same UI; they differ only in how access is
 * resolved, which the route page decides before mounting these views.
 */
export interface SpaceBlogContext {
  space: Space
  /** Null on a public blog detail viewed by a guest; those pages are read-only. */
  viewer: User | null
  membership: Membership | null
  canModerate: boolean
  canWrite: boolean
  /** `/c/<slug>` or `/h/<slug>`. */
  spaceBase: string
  /** `/api/communities/<id>` or `/api/homes/<id>`. */
  apiBase: string
  /** What `visibility: 'members'` means here; homes have no members. */
  membersLabel: string
  /** Communities only: the post can be shared to 探索. */
  supportsPublic: boolean
  /** Homes show the audience on a post; communities keep the M2.6 look. */
  showAudience: boolean
}

/** The community side of the shared blog views; mirrors the M2.6 membership rules. */
export function communityBlogContext(
  space: Space,
  viewer: User | null,
  membership: Membership | null,
): SpaceBlogContext {
  return {
    space,
    viewer,
    membership,
    canModerate: Boolean(membership && (membership.role === 'owner' || membership.role === 'admin')),
    canWrite: Boolean(membership),
    spaceBase: `/c/${space.slug}`,
    apiBase: `/api/communities/${space.id}`,
    membersLabel: '成员可见',
    supportsPublic: space.visibility === 'public',
    showAudience: false,
  }
}

/**
 * The home side. There is no member table: the owner can write and moderate, everyone
 * else who passed `homeAccess` reads. Per-post "public" is deliberately not offered —
 * the home's own visibility is the privacy switch, so posts stay `members` and inherit it.
 */
export function homeBlogContext(space: Space, viewer: User): SpaceBlogContext {
  const isOwner = viewer.username === space.ownerUsername
  const membersLabel =
    space.visibility === 'self'
      ? '仅自己可见'
      : space.visibility === 'friends'
        ? '朋友可见'
        : '公开可见'
  return {
    space,
    viewer,
    membership: null,
    canModerate: isOwner,
    canWrite: isOwner,
    spaceBase: `/h/${space.slug}`,
    apiBase: `/api/homes/${space.id}`,
    membersLabel,
    supportsPublic: false,
    showAudience: true,
  }
}

/**
 * Blog index, HC-style: a compose key (members/owner only) then a cover grid.
 * Shared by `/c/<slug>/blog` and `/h/<slug>/blog`.
 */
export async function SpaceBlogIndex({
  ctx,
  scope = 'all',
  before,
  query = '',
  board,
  topic,
  limit,
}: {
  ctx: SpaceBlogContext
  /** `mine` shows the viewer's own posts, including author-only ones. */
  scope?: 'all' | 'mine'
  /** Older-page cursor (a post timestamp); absent means the newest page. */
  before?: number
  query?: string
  /** Blog board key (two-level filter). */
  board?: string
  /** Blog topic key; wins over `board` when both are present. */
  topic?: string
  /** Rows to render now; infinite scroll asks the server for a larger slice. */
  limit?: number
}) {
  const { space, viewer, membership, canModerate, canWrite, spaceBase } = ctx
  if (!viewer) notFound()
  const plugin = await assertPluginEnabled(space.id, 'blog').catch(() => null)
  if (!plugin) notFound()

  // 30 rows per request, growing by 30 as the reader scrolls; 300 is the safety cap.
  const pageSize = Math.min(Math.max(Math.floor(limit ?? 30), 30), 300)

  const activeTopic = topic && isBlogCategory(topic) ? topic : undefined
  const activeBoard =
    board && isBlogBoard(board)
      ? board
      : activeTopic
        ? blogBoardOfTopic(activeTopic)
        : undefined
  const categories = activeTopic
    ? [activeTopic]
    : activeBoard
      ? blogTopicsOfBoard(activeBoard)
      : undefined
  const hrefFor = (next: {
    scope?: 'all' | 'mine'
    board?: string
    topic?: string
    query?: string
    before?: number
    limit?: number
  }) => {
    const params = new URLSearchParams()
    const nextScope = next.scope ?? scope
    if (nextScope === 'mine') params.set('mine', '1')
    const nextBoard = next.board === undefined ? activeBoard : next.board
    const nextTopic = next.topic === undefined ? activeTopic : next.topic
    if (nextTopic) params.set('topic', nextTopic)
    else if (nextBoard) params.set('board', nextBoard)
    const nextQuery = next.query === undefined ? query : next.query
    if (nextQuery) params.set('q', nextQuery)
    const nextBefore = next.before === undefined ? before : next.before
    if (nextBefore) params.set('before', String(nextBefore))
    // Only the infinite-scroll request passes a limit; filters start from the first page.
    if (next.limit !== undefined && next.limit > 30) {
      params.set('limit', String(Math.min(next.limit, 300)))
    }
    const encoded = params.toString()
    return `${spaceBase}/blog${encoded ? `?${encoded}` : ''}`
  }

  const posts = await listBlogPosts({
    community: space,
    viewer,
    membership,
    author: scope === 'mine' ? viewer.username : undefined,
    ...(categories ? { categories } : {}),
    ...(query.trim() ? { query: query.trim() } : {}),
    limit: pageSize,
    ...(before ? { before } : {}),
  })
  const postIds = posts.map((post) => post.id)
  const likeMap = await likeInfo(space.id, postIds, viewer.username)
  const commentMap = await blogCommentCounts(space.id)
  const canSort = canModerate && scope === 'all' && !query.trim() && !activeTopic && !activeBoard && !before && posts.length > 1
  const manualOrder = canSort ? await getSpaceContentOrder(space.id, 'blog') : []
  return (
    <section className="hc-blog-index">
      <div className="hc-page-head hc-blog-index-head">
        <BackLink fallback={spaceBase} label={space.name} />
        <h1 className="hc-page-title">博客</h1>
        <div className="hc-blog-index-actions">
          {canSort ? (
            <ContentOrderButton
              apiUrl={`${ctx.apiBase}/content-order`}
              pluginId="blog"
              items={posts.map((post) => ({
                id: post.id,
                title: post.title ?? '（无标题）',
                meta: post.authorName ?? undefined,
              }))}
              pinnedIds={manualOrder}
            />
          ) : null}
          {canWrite ? <BlogPoolPicker spaceId={space.id} spaceName={space.name} /> : null}
          {canWrite ? (
            <Link className="hc-button hc-blog-write-btn" href={`${spaceBase}/blog/new`}>
              <svg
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
                <path d="M12 20h9" />
                <path d="M16.5 3.5a2.12 2.12 0 1 1 3 3L7 19l-4 1 1-4Z" />
              </svg>
              <span>写文章</span>
            </Link>
          ) : null}
        </div>
      </div>

      <div className="hc-index-bar">
        <div className="hc-blog-scope">
          <Link className={scope === 'all' ? 'hc-blog-scope-on' : ''} href={hrefFor({ scope: 'all' })}>
            全部文章
          </Link>
          {canWrite ? (
            <Link className={scope === 'mine' ? 'hc-blog-scope-on' : ''} href={hrefFor({ scope: 'mine' })}>
              我的文章
            </Link>
          ) : null}
        </div>

        <form className="hc-inline-search" action={`${spaceBase}/blog`} method="get">
          {scope === 'mine' ? <input type="hidden" name="mine" value="1" /> : null}
          {activeTopic ? <input type="hidden" name="topic" value={activeTopic} /> : null}
          {!activeTopic && activeBoard ? <input type="hidden" name="board" value={activeBoard} /> : null}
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
            placeholder="搜索文章…"
            aria-label="搜索博客"
          />
        </form>
      </div>

      <div className="hc-chip-row hc-blog-boards">
        <Link className={!activeBoard && !activeTopic ? 'hc-chip hc-chip-on' : 'hc-chip'} href={hrefFor({ board: '', topic: '' })}>
          全部
        </Link>
        {BLOG_BOARDS.map((item) => (
          <Link
            key={item.key}
            className={activeBoard === item.key ? 'hc-chip hc-chip-on' : 'hc-chip'}
            href={hrefFor({ board: item.key, topic: '' })}
          >
            {item.label}
          </Link>
        ))}
      </div>
      {activeBoard ? (
        <div className="hc-chip-row hc-blog-topics">
          <Link
            className={!activeTopic ? 'hc-chip hc-chip-on' : 'hc-chip'}
            href={hrefFor({ board: activeBoard, topic: '' })}
          >
            全部
          </Link>
          {BLOG_BOARDS.find((item) => item.key === activeBoard)?.topics.map((item) => (
            <Link
              key={item.key}
              className={activeTopic === item.key ? 'hc-chip hc-chip-on' : 'hc-chip'}
              href={hrefFor({ board: activeBoard, topic: item.key })}
            >
              {item.label}
            </Link>
          ))}
        </div>
      ) : null}

      {posts.length === 0 ? (
        <p className="hc-empty-line">还没有文章。</p>
      ) : (
        <div className="hc-feed-grid">
          {posts.map((post) => {
            const cover = blogCover(post, space.id)
            const badge =
              post.hiddenAt && canModerate
                ? '已隐藏'
                : post.visibility === 'author'
                  ? '仅自己'
                  : post.visibility === 'public'
                    ? '公开'
                    : ctx.showAudience
                      ? ctx.membersLabel
                      : undefined
            return (
              <PortalCard
                key={post.id}
                community={space}
                badge={badge}
                badgeTone={badge === '公开' ? 'public' : 'muted'}
                chars={[...post.body].length}
                categoryLabel={blogCategoryLabel(post.category)}
                likeCount={likeMap.get(post.id)?.count ?? 0}
                commentCount={commentMap.get(post.id) ?? 0}
                coverPreset={blogBoardCover(blogBoardOfTopic(post.category), {
                  id: post.id,
                  title: post.title,
                  body: post.body,
                  categoryLabel: blogCategoryLabel(post.category),
                })}
                item={{
                  id: post.id,
                  pluginId: 'blog',
                  title: post.title,
                  excerpt: blogExcerpt(post.body, 100),
                  media: cover ? [cover] : [],
                  createdAt: post.createdAt,
                  authorName: post.authorName,
                  authorColor: post.authorColor,
                  authorImage: post.authorImage,
                  anonymous: post.anonymous,
                  mine: post.mine,
                  href: `${spaceBase}/blog/${post.id}`,
                }}
              />
            )
          })}
        </div>
      )}

      {posts.length >= pageSize && pageSize < 300 ? (
        <InfiniteScroll
          currentLimit={pageSize}
          nextHref={hrefFor({ limit: Math.min(pageSize + 30, 300) })}
        />
      ) : null}
      {before ? (
        <div className="hc-pager">
          <Link className="hc-text-button" href={hrefFor({ before: 0 })}>
            ← 回到最新
          </Link>
        </div>
      ) : null}
    </section>
  )
}

/** Blog detail. Shared by a community and a home. */
export async function SpaceBlogPost({
  ctx,
  postId,
  fromHome,
  backFallback,
  backLabel,
  sourceCommunityHref,
}: {
  ctx: SpaceBlogContext
  postId: string
  fromHome: boolean
  backFallback?: string
  backLabel?: string
  sourceCommunityHref?: string
}) {
  const { space, viewer, membership, canModerate, spaceBase, apiBase } = ctx
  const plugin = await assertPluginEnabled(space.id, 'blog').catch(() => null)
  if (!plugin) notFound()

  const post = await getBlogPost(space.id, postId)
  if (!post || post.pluginId !== 'blog' || post.parentId) notFound()

  // A hidden post is gone for readers (including its author); only moderators keep it,
  // because they are the ones who can restore it.
  if (post.hiddenAt && !canModerate) notFound()

  // Members read by the normal membership rules. A guest or logged-in non-member gets
  // exactly one extra door: a public community's public post (the `/explore` surface).
  const readable =
    space.kind === 'home'
      ? Boolean(viewer) && canViewContent(post, viewer!)
      : membership
        ? Boolean(viewer) && canViewContent(post, viewer!)
        : publicBlogReadable(space, membership, post)
  if (!readable) notFound()

  const reader = viewer ?? { username: '' }
  const backHref =
    space.kind === 'community' && !membership ? '/explore' : fromHome ? spaceBase : `${spaceBase}/blog`
  const view = await projectContent(post, reader, space, membership)
  const outline = markdownOutline(view.body)
  const blocks = renderMarkdownBlocks(view.body)
  const images = view.media.filter((url) => isLocalMedia(url, space.id))
  const supportsSocial = space.kind === 'community' || space.kind === 'home'
  const [like, comments, annotations] = await Promise.all([
    supportsSocial
      ? likeInfo(space.id, [view.id], reader.username).then((m) => m.get(view.id))
      : Promise.resolve(undefined),
    supportsSocial
      ? viewer && (space.kind === 'home' || membership)
        ? listBlogComments({ community: space, viewer, membership, postId: view.id })
        : listPublicBlogComments(space, view.id)
      : Promise.resolve([]),
    listBlogAnnotations({
      spaceId: space.id,
      postId: view.id,
      postAuthorUsername: post.authorUsername,
      viewerUsername: viewer?.username ?? null,
      canModerate,
    }),
  ])

  return (
    <section className="hc-blog-post-page">
      <StayTracker
        targetType="post"
        targetId={view.id}
        spaceId={space.id}
        disabled={view.mine}
      />
      <div className="hc-page-head">
        <BackLink
          fallback={backFallback ?? backHref}
          label={backLabel ?? (fromHome ? space.name : '博客')}
        />
        {sourceCommunityHref ? (
          <Link className="hc-text-button" href={sourceCommunityHref}>
            来自 {space.name} →
          </Link>
        ) : null}
      </div>

      <div className="hc-blog-article-layout">
      <BlogOutline items={outline} />
      <article className="hc-blog-post">
        <header className="hc-blog-post-head">
          <h1 className="hc-blog-post-title">{view.title ?? '（无标题）'}</h1>
          <p className="hc-blog-post-meta">
            {!view.anonymous ? (
              <Avatar
                name={view.authorName ?? '匿名'}
                color={view.authorColor ?? '#64748b'}
                image={view.authorImage}
                size={22}
                href={view.authorUsername ? `/h/${view.authorUsername}` : undefined}
              />
            ) : null}
            <span>
              {view.anonymous ? (view.mine ? '佚名（我）' : '佚名') : (view.authorName ?? '匿名')}
            </span>
            <span>·</span>
            <span>{blogCategoryPath(view.category)}</span>
            <span>·</span>
            <span className="hc-tabular">约 {[...view.body].length} 字</span>
            <span>·</span>
            <time
              className="hc-tabular"
              dateTime={new Date(view.createdAt).toISOString()}
              title={formatFullTime(view.createdAt)}
              suppressHydrationWarning
            >
              {formatShortTime(view.createdAt)}
            </time>
            {view.editedAt ? <span>已编辑</span> : null}
            {view.visibility === 'public' ? <span className="hc-badge">公开</span> : null}
            {view.hiddenAt ? <span className="hc-badge">已隐藏</span> : null}
            {view.visibility === 'author' ? (
              <span className="hc-badge">仅自己可见</span>
            ) : ctx.showAudience && view.visibility !== 'public' ? (
              <span className="hc-badge">{ctx.membersLabel}</span>
            ) : null}
          </p>
          {view.mine && !view.hiddenAt ? (
            <Link
              className="hc-text-button hc-blog-edit-below"
              href={`${spaceBase}/blog/${view.id}/edit${fromHome ? '?from=home' : ''}`}
            >
              编辑
            </Link>
          ) : null}
        </header>

        <ContentAddonList
          spaceId={space.id}
          spaceKind={space.kind}
          target="blog"
          contentId={view.id}
          title={view.title}
          position="top"
        />

        <BlogAnnotatedBody
          blocks={blocks}
          spaceId={space.id}
          postId={view.id}
          initialAnnotations={annotations}
          signedIn={Boolean(viewer)}
        />

        {images.length > 0 ? (
          <div className="hc-post-media">
            {images.map((url) => (
              <img key={url} src={url} alt="" className="hc-post-image" loading="lazy" data-hc-lightbox />
            ))}
          </div>
        ) : null}

        {supportsSocial && viewer && like ? (
          <BlogSocialBar
            spaceId={space.id}
            apiBase={apiBase}
            postId={view.id}
            initialLiked={like.liked}
            initialLikeCount={like.count}
          />
        ) : null}
        {supportsSocial && !viewer && like && like.count > 0 ? (
          <p className="hc-blog-like-readonly hc-tabular">
            <svg
              width="14"
              height="14"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
              style={{ verticalAlign: '-2px', marginRight: 4 }}
            >
              <path d="M12 20.5s-7-4.4-9-8.8C1.5 8.4 3.7 5 7 5c2 0 3.6 1.1 5 2.8C13.4 6.1 15 5 17 5c3.3 0 5.5 3.4 4 6.7-2 4.4-9 8.8-9 8.8z" />
            </svg>
            {like.count}
          </p>
        ) : null}

        <footer className="hc-blog-post-foot">
          <BlogPostActions
            spaceId={space.id}
            postId={view.id}
            slug={space.slug}
            apiBase={apiBase}
            basePath={spaceBase}
            mine={view.mine}
            canModerate={canModerate}
            hidden={Boolean(view.hiddenAt)}
            deleteHref={backHref}
          />
        </footer>
      </article>
      </div>

      <ContentAddonList
        spaceId={space.id}
        spaceKind={space.kind}
        target="blog"
        contentId={view.id}
        title={view.title}
      />

      {supportsSocial ? (
        <section className="hc-blog-comments">
          <h2>评论 {comments.length}</h2>
          {comments.length === 0 ? <p className="hc-empty-line">还没有评论，来说第一句吧。</p> : null}
          <div className="hc-comment-list">
            {comments.map((comment) => (
              <div
                key={comment.id}
                id={`comment-${comment.id}`}
                className={comment.hiddenAt ? 'hc-comment hc-post-hidden' : 'hc-comment'}
              >
                {!comment.anonymous ? (
                  <Avatar
                    name={comment.authorName ?? '匿名'}
                    color={comment.authorColor ?? '#64748b'}
                    image={comment.authorImage}
                    size={26}
                    href={comment.authorUsername ? `/h/${comment.authorUsername}` : undefined}
                  />
                ) : null}
                <div className="hc-comment-main">
                  <span className="hc-comment-meta">
                    <span>
                      {comment.anonymous
                        ? comment.mine
                          ? '佚名（我）'
                          : '一张未署名的纸条'
                        : (comment.authorName ?? '匿名')}
                    </span>
                    <time
                      className="hc-tabular"
                      dateTime={new Date(comment.createdAt).toISOString()}
                      title={formatFullTime(comment.createdAt)}
                      suppressHydrationWarning
                    >
                      {formatShortTime(comment.createdAt)}
                    </time>
                    {comment.hiddenAt ? <span className="hc-hidden-chip">已隐藏</span> : null}
                  </span>
                  <p className="hc-comment-body">{comment.body}</p>
                </div>
                <BlogCommentActions
                  spaceId={space.id}
                  apiBase={apiBase}
                  commentId={comment.id}
                  mine={comment.mine && (space.kind === 'home' || Boolean(membership))}
                  canModerate={canModerate}
                  hidden={Boolean(comment.hiddenAt)}
                />
              </div>
            ))}
          </div>
          {!view.hiddenAt && viewer ? (
            <BlogCommentForm spaceId={space.id} apiBase={apiBase} postId={view.id} />
          ) : null}
          {!viewer ? (
            <p className="hc-hint">
              <Link className="hc-link" href="/login">
                登录
              </Link>
              后可以评论或点赞。
            </p>
          ) : null}
        </section>
      ) : null}
    </section>
  )
}

/** New blog post. The route page has already checked `canWrite`. */
export async function SpaceBlogNew({
  ctx,
  fromHome,
}: {
  ctx: SpaceBlogContext
  fromHome: boolean
}) {
  const { space, viewer, spaceBase, apiBase } = ctx
  if (!viewer) notFound()
  const plugin = await assertPluginEnabled(space.id, 'blog').catch(() => null)
  if (!plugin) notFound()
  const targets = await listBlogTargets({ author: viewer, originalId: '' })

  return (
    <BlogEditor
      spaceId={space.id}
      slug={space.slug}
      apiBase={apiBase}
      basePath={spaceBase}
      supportsPublic={ctx.supportsPublic}
      allowAnonymous={space.kind === 'community'}
      membersLabel={ctx.membersLabel}
      targets={targets}
      from={fromHome ? 'home' : undefined}
      backFallback={fromHome ? spaceBase : `${spaceBase}/blog`}
      backLabel={fromHome ? space.name : '博客'}
    />
  )
}

/** Edit an existing post. Authorship and the hidden rule are checked here. */
export async function SpaceBlogEdit({
  ctx,
  postId,
  fromHome,
}: {
  ctx: SpaceBlogContext
  postId: string
  fromHome: boolean
}) {
  const { space, viewer, spaceBase, apiBase } = ctx
  if (!viewer) notFound()
  const plugin = await assertPluginEnabled(space.id, 'blog').catch(() => null)
  if (!plugin) notFound()

  const post = await getBlogPost(space.id, postId)
  // Editing is authorship-only, and a hidden post has no edit affordance.
  if (!post || post.pluginId !== 'blog' || post.parentId) notFound()
  if (post.authorUsername !== viewer.username || post.hiddenAt) notFound()
  const targets = await listBlogTargets({ author: viewer, originalId: originalOf(post) })

  return (
    <BlogEditor
      spaceId={space.id}
      slug={space.slug}
      apiBase={apiBase}
      basePath={spaceBase}
      postId={post.id}
      initialTitle={post.title ?? ''}
      initialBody={post.body}
      initialMedia={post.media}
      initialVisibility={post.visibility}
      initialCategory={post.category}
      initialAnonymous={post.anonymous}
      allowAnonymous={space.kind === 'community'}
      supportsPublic={ctx.supportsPublic}
      membersLabel={ctx.membersLabel}
      targets={targets}
      from={fromHome ? 'home' : undefined}
      backFallback={`${spaceBase}/blog/${post.id}${fromHome ? '?from=home' : ''}`}
      backLabel="文章"
    />
  )
}
