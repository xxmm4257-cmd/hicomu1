import Link from 'next/link'
import { optionalUser } from '@/lib/session'
import { getPrefs } from '@/lib/prefs'
import { ensureExploreSpace } from '@/lib/communities'
import { exploreStreamItems, listPublicExplore } from '@/lib/explore'
import { applyManualOrder, getSpaceContentOrder } from '@/lib/content-order'
import { isSiteAdmin } from '@/lib/users'
import { PortalCard } from '@/components/PortalCard'
import { BackLink } from '@/components/BackLink'
import { ContentOrderButton } from '@/components/ContentOrderButton'
import { blogBoardCover } from '@/lib/feed-covers'

export default async function ExploreBlogPage() {
  const user = await optionalUser()
  const prefs = user ? await getPrefs(user.username) : null
  if (prefs && !prefs.explore) {
    return (
      <section>
        <div className="hc-page-head">
          <BackLink fallback="/explore" label="探索" />
          <h1 className="hc-page-title">公开博客</h1>
        </div>
        <p className="hc-hint">
          探索已关闭，可在 <Link className="hc-link" href="/me/settings">我的 → 设置</Link> 重新打开。
        </p>
      </section>
    )
  }

  const space = await ensureExploreSpace()
  const [rawItems, manualOrder] = await Promise.all([
    listPublicExplore({ limit: 120, pluginIds: ['blog'] }),
    getSpaceContentOrder(space.id, 'blog'),
  ])
  const items = applyManualOrder(rawItems, manualOrder)
  const rows = exploreStreamItems(items)
  const canSort = isSiteAdmin(user)

  return (
    <section>
      <div className="hc-page-head">
        <BackLink fallback="/explore" label="探索" />
        <h1 className="hc-page-title">公开博客</h1>
        {canSort && items.length > 1 ? (
          <ContentOrderButton
            apiUrl="/api/explore/content-order"
            pluginId="blog"
            label="置顶"
            items={items.map((item) => ({
              id: item.id,
              title: item.title ?? item.excerpt,
              meta: item.spaceName,
            }))}
            pinnedIds={manualOrder}
          />
        ) : null}
      </div>
      {rows.length === 0 ? (
        <p className="hc-empty-line">还没有公开博客。</p>
      ) : (
        <div className="hc-portal-grid" style={{ marginTop: 12 }}>
          {rows.map((item, idx) => {
            const raw = items[idx]
            return (
              <PortalCard
                key={`${item.pluginId}-${item.id}`}
                item={item}
                community={space}
                categoryLabel={item.categoryLabel}
                coverPreset={blogBoardCover(undefined, {
                  id: item.id,
                  title: item.title,
                  body: raw?.body,
                  excerpt: item.excerpt,
                  categoryLabel: item.categoryLabel,
                })}
              />
            )
          })}
        </div>
      )}
    </section>
  )
}
