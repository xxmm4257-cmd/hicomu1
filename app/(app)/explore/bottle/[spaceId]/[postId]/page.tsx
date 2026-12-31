import Link from 'next/link'
import { notFound } from 'next/navigation'
import { optionalUser } from '@/lib/session'
import { getMembership, getSpaceById } from '@/lib/communities'
import { getBlogPost } from '@/lib/blog'
import { projectContent } from '@/lib/content'
import { isSiteAdmin } from '@/lib/users'
import { blogCategoryPath } from '@/lib/blog-categories'
import { renderMarkdownBlocks } from '@/lib/markdown'
import { listBlogAnnotations } from '@/lib/blog-annotations'
import { formatFullTime, formatShortTime } from '@/lib/format-time'
import { BackLink } from '@/components/BackLink'
import { Avatar } from '@/components/Avatar'
import { BlogAnnotatedBody } from '@/components/BlogAnnotatedBody'
import { StayTracker } from '@/components/StayTracker'

export default async function ExploreBottlePostPage({
  params,
}: {
  params: Promise<{ spaceId: string; postId: string }>
}) {
  const user = await optionalUser()
  const { spaceId, postId } = await params

  const space = await getSpaceById(spaceId)
  if (!space || space.hiddenAt) notFound()

  const post = await getBlogPost(space.id, postId)
  if (
    !post ||
    post.pluginId !== 'blog' ||
    post.parentId ||
    post.hiddenAt ||
    !post.driftBottle ||
    post.driftBottle === 'none'
  ) {
    notFound()
  }

  const membership =
    space.kind === 'community' && user ? await getMembership(space.id, user.username) : null
  const canModerate = Boolean(
    isSiteAdmin(user) ||
      (space.kind === 'home' && user && space.ownerUsername === user.username) ||
      (membership && (membership.role === 'owner' || membership.role === 'admin')),
  )

  const isBottleAnon = post.driftBottle === 'anonymous' || post.anonymous
  const projected = await projectContent(
    isBottleAnon ? { ...post, anonymous: true } : post,
    user ?? { username: '' },
    space,
    membership,
  )

  const blocks = renderMarkdownBlocks(projected.body)
  const annotations = await listBlogAnnotations({
    spaceId: space.id,
    postId: post.id,
    postAuthorUsername: post.authorUsername,
    viewerUsername: user?.username ?? null,
    canModerate,
  })

  const authorText = isBottleAnon
    ? projected.mine
      ? '佚名 · 漂流瓶来信（我）'
      : '佚名 · 漂流瓶来信'
    : (projected.authorName ?? '读者')

  return (
    <section className="hc-blog-post-page">
      <StayTracker
        targetType="post"
        targetId={post.id}
        spaceId={space.id}
        disabled={projected.mine}
      />
      <div className="hc-page-head">
        <BackLink fallback="/explore" label="探索" />
        <Link className="hc-text-button" href="/explore">
          再翻一页 →
        </Link>
      </div>

      <div className="hc-blog-article-layout">
        <article className="hc-blog-post">
          <header className="hc-blog-post-head">
            <p className="hc-bottle-kicker">文章漂流瓶</p>
            <h1 className="hc-blog-post-title">{projected.title ?? '（无标题）'}</h1>
            <p className="hc-blog-post-meta">
              {!isBottleAnon ? (
                <Avatar
                  name={projected.authorName ?? '读者'}
                  color={projected.authorColor ?? '#64748b'}
                  image={projected.authorImage}
                  size={22}
                  href={projected.authorUsername ? `/h/${projected.authorUsername}` : undefined}
                />
              ) : null}
              <span>{authorText}</span>
              <span>·</span>
              <span>{blogCategoryPath(projected.category)}</span>
              <span>·</span>
              <span className="hc-tabular">约 {[...projected.body].length} 字</span>
              <span>·</span>
              <time
                className="hc-tabular"
                dateTime={new Date(projected.createdAt).toISOString()}
                title={formatFullTime(projected.createdAt)}
                suppressHydrationWarning
              >
                {formatShortTime(projected.createdAt)}
              </time>
            </p>
          </header>

          <BlogAnnotatedBody
            blocks={blocks}
            spaceId={space.id}
            postId={post.id}
            initialAnnotations={annotations}
            signedIn={Boolean(user)}
          />
        </article>
      </div>
    </section>
  )
}
