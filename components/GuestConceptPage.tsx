import Link from 'next/link'
import { NewYearCountdown } from '@/components/NewYearCountdown'

/**
 * Pure guest Concept Landing Page (`/` and unauthenticated `/explore`):
 * - Mist Blue Paper / Deep Sea Night palette (system light/dark adaptive)
 * - No left sidebar, no bottom directory links, no real content or community listings
 * - Centered Hicomu wordmark, the live site-wide handwritten daily quote (read-only),
 *   and clean Login / Register buttons
 */
export function GuestConceptPage({ quoteText }: { quoteText: string }) {
  return (
    <main className="hc-concept-page">
      <div className="hc-concept-stage">
        <NewYearCountdown variant="guest" />
        <h1 className="hc-concept-wordmark">Hicomu</h1>
        <blockquote className="hc-concept-quote">{quoteText}</blockquote>
        <div className="hc-concept-actions">
          <Link className="hc-concept-btn is-primary" href="/login">
            登录
          </Link>
          <Link className="hc-concept-btn is-secondary" href="/register">
            注册
          </Link>
        </div>
      </div>
    </main>
  )
}
