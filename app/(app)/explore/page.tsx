import crypto from 'node:crypto'
import Link from 'next/link'
import { optionalUser } from '@/lib/session'
import { getPrefs } from '@/lib/prefs'
import { getDailyQuote } from '@/lib/explore-daily-quote'
import { getTempChannelGlow } from '@/lib/temp-channel'
import { ExploreFlipStage } from '@/components/ExploreFlipStage'

export const dynamic = 'force-dynamic'

const WORDMARK_FONT_COUNT = 10

/**
 * 探索 — "随机联结主舞台 + 底部轻索引"（雾蓝白纸 + 深海蓝）:
 * - Centered main visual around "随手翻一页 →" drawing real slices in-place
 *   (roamable homes, article drift bottles, public Q&A, mounted community plugins).
 * - Minimal single-row bottom text index for deliberate browsing.
 */
export default async function ExplorePage() {
  const user = await optionalUser()
  const prefs = user ? await getPrefs(user.username) : null
  const enabled = !prefs || prefs.explore

  if (!enabled) {
    return (
      <section>
        <div className="hc-page-head">
          <h1 className="hc-page-title">探索</h1>
        </div>
        <p className="hc-hint">
          探索已关闭。可以在
          <Link className="hc-link" href="/me/settings">
            我的 → 设置
          </Link>
          重新打开。
        </p>
      </section>
    )
  }

  const [dailyQuote, initialGlow] = await Promise.all([getDailyQuote(), getTempChannelGlow()])
  const wordmarkFontIndex = crypto.randomInt(WORDMARK_FONT_COUNT)

  return (
    <div className="hc-book-explore">
      <div className="hc-book-stage">
        <article className="hc-book-sheet">
          <ExploreFlipStage
            signedIn={Boolean(user)}
            initialQuote={dailyQuote}
            initialGlow={initialGlow}
            wordmarkFontIndex={wordmarkFontIndex}
            userTags={Array.isArray(user?.tags) ? user.tags : []}
          />
        </article>
      </div>
    </div>
  )
}
