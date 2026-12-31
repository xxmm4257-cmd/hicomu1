export type WorldKind = 'community' | 'home' | 'site'

export interface WorldTransitionTarget {
  /** Destination href or pathname used to determine whether worldKey actually changes. */
  href?: string
  /** Display name shown beneath the icon on the curtain. */
  name?: string
  /** Avatar / community icon image URL, if any. */
  iconUrl?: string | null
  /** Fallback accent color when no image URL is provided. */
  iconColor?: string | null
  /** Controls icon shape: community (rounded square), home (circle), site (HiC mark). */
  iconKind?: WorldKind
  /** Optional target world background color (falls back to current `--bg-canvas`). */
  bgColor?: string | null
  /** Optional target world ink color (falls back to current `--text-primary`). */
  textColor?: string | null
}

export const WORLD_TRANSITION_EVENT = 'hc:world-transition'

/**
 * Classifies a pathname into a stable "world" identity:
 * - `/c/<slug>...` -> `community:<slug>`
 * - `/h/<slug>...` -> `home:<slug>`
 * - Everything else (`/explore`, `/roam`, `/plugins`, `/me`, `/messages`, etc.) -> `site:hicomu`
 *
 * The World Transition Curtain triggers ONLY when `worldKeyOf(from) !== worldKeyOf(to)`.
 */
export function worldKeyOf(rawPathname: string): string {
  const path = rawPathname.split(/[?#]/)[0] || '/'
  const communityMatch = path.match(/^\/c\/([^/]+)/)
  if (communityMatch) return `community:${decodeURIComponent(communityMatch[1])}`
  const homeMatch = path.match(/^\/h\/([^/]+)/)
  if (homeMatch) return `home:${decodeURIComponent(homeMatch[1])}`
  return 'site:hicomu'
}

export function worldKindOf(worldKey: string): WorldKind {
  if (worldKey.startsWith('community:')) return 'community'
  if (worldKey.startsWith('home:')) return 'home'
  return 'site'
}

/**
 * Imperative global trigger for cross-world transitions.
 * Safe to call from any client event handler; ignored automatically if the destination
 * stays in the same world as the current pathname.
 */
export function triggerWorldTransition(target: WorldTransitionTarget): void {
  if (typeof window === 'undefined') return
  window.dispatchEvent(
    new CustomEvent<WorldTransitionTarget>(WORLD_TRANSITION_EVENT, { detail: target }),
  )
}
