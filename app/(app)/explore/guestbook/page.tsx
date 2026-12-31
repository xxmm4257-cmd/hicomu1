import { optionalUser } from '@/lib/session'
import { listGuestbookEntries } from '@/lib/explore-guestbook'
import { isSiteAdmin } from '@/lib/users'
import { BackLink } from '@/components/BackLink'
import { ExploreGuestbook } from '@/components/ExploreGuestbook'

export default async function ExploreGuestbookPage() {
  const user = await optionalUser()
  const guestbook = await listGuestbookEntries({
    viewerUsername: user?.username ?? null,
    isSiteAdmin: isSiteAdmin(user),
  })

  return (
    <div className="hc-book-explore hc-book-subpage">
      <div className="hc-book-stage">
        <div className="hc-book-subpage-top">
          <BackLink fallback="/explore" label="探索" />
        </div>
        <ExploreGuestbook initialEntries={guestbook.entries} signedIn={Boolean(user)} />
      </div>
    </div>
  )
}
