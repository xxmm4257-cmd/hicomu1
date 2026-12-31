import { redirect } from 'next/navigation'
import { optionalUser } from '@/lib/session'
import { getDailyQuote } from '@/lib/explore-daily-quote'
import { GuestConceptPage } from '@/components/GuestConceptPage'

export const dynamic = 'force-dynamic'

export default async function Home() {
  const user = await optionalUser()
  if (user) {
    redirect('/communities')
  }
  const dailyQuote = await getDailyQuote()
  return <GuestConceptPage quoteText={dailyQuote.text} />
}
