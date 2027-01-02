/**
 * Lightweight in-memory site-wide online presence tracker (zero disk I/O).
 * Updated automatically on every authenticated request via `touchLastSeen` and
 * active SSE streams, so the glowing lamps on Explore, in Messages, and inside
 * the Temp Channel always reflect the exact same live online presence.
 */

export const ONLINE_WINDOW_MS = 5 * 60 * 1000 // 5 minutes

interface OnlineRuntime {
  lastActive: Map<string, number>
}

function getOnlineRuntime(): OnlineRuntime {
  const g = globalThis as typeof globalThis & { __hicomuOnlinePresence?: OnlineRuntime }
  if (!g.__hicomuOnlinePresence) {
    g.__hicomuOnlinePresence = { lastActive: new Map() }
  }
  return g.__hicomuOnlinePresence
}

export function markUserOnline(username: string, now = Date.now()): void {
  if (!username) return
  getOnlineRuntime().lastActive.set(username, now)
}

export function getOnlineUsernames(now = Date.now()): Set<string> {
  const { lastActive } = getOnlineRuntime()
  const active = new Set<string>()
  for (const [username, ts] of lastActive.entries()) {
    if (now - ts <= ONLINE_WINDOW_MS) {
      active.add(username)
    } else {
      lastActive.delete(username)
    }
  }
  return active
}

export function resetOnlinePresenceForTests(): void {
  getOnlineRuntime().lastActive.clear()
}
