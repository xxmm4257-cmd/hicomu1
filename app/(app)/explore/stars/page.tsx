import { requireUser } from '@/lib/session'
import { isSiteAdmin } from '@/lib/users'
import { getStarBoxOverview } from '@/lib/stars'
import { BackLink } from '@/components/BackLink'
import { StarBoxView } from '@/components/StarBoxView'

export default async function ExploreStarsPage() {
  const user = await requireUser()
  const overview = await getStarBoxOverview({
    viewerUsername: user.username,
    isSiteAdmin: isSiteAdmin(user),
  })

  return (
    <div className="hc-book-explore hc-book-subpage">
      <div className="hc-book-stage">
        <div className="hc-book-subpage-top">
          <BackLink fallback="/explore" label="探索" />
          <span className="hc-book-subpage-title">星星盒</span>
        </div>
        <StarBoxView
          initialBoxCount={overview.boxCount}
          initialMyStars={overview.myStars}
        />
      </div>
    </div>
  )
}
