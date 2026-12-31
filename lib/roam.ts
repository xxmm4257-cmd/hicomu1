import crypto from 'node:crypto'
import { listHomes } from './communities'
import { areFriends } from './dm'
import { loadAllPrefs } from './prefs'
import { findUser, loadUsers } from './users'
import type { DoorstepCard, Space, User } from './types'

const ACTIVE_30D_MS = 30 * 24 * 60 * 60 * 1000

/**
 * Build the doorstep nameplate card for a user's Home.
 *
 * Layered visibility rules:
 * - `self` homes never expose a doorstep to non-owners (returns null).
 * - `public` homes show the full nameplate AND allow entering (`canEnter: true`).
 * - `friends` homes show the full nameplate (displayName, avatar, homeName, intro, tags)
 *   to everyone, while `canEnter` is true ONLY for owners and friends.
 */
export async function buildDoorstepForHome(
  home: Space,
  viewer: User | null,
): Promise<DoorstepCard | null> {
  if (home.kind !== 'home' || home.hiddenAt) return null
  if (home.visibility === 'self') return null

  const [owner, allPrefs] = await Promise.all([findUser(home.ownerUsername), loadAllPrefs()])
  if (!owner) return null

  const isOwner = Boolean(viewer && viewer.username === owner.username)
  const isFriend = viewer && !isOwner ? await areFriends(owner.username, viewer.username) : false
  const canEnter = isOwner || home.visibility === 'public' || isFriend
  const canSendAnon =
    Boolean(viewer) &&
    !isOwner &&
    allPrefs[owner.username]?.allowAnonLetters !== false

  return {
    slug: home.slug,
    homeName: home.name,
    visibility: home.visibility === 'public' ? 'public' : 'friends',
    canEnter,
    isFriend,
    themePrimary: home.theme.primary || owner.avatarColor || '#d99b52',
    displayName: owner.displayName,
    avatarColor: owner.avatarColor,
    avatarImage: owner.avatarImage ?? null,
    intro: home.intro.trim(),
    tags: Array.isArray(owner.tags) ? owner.tags : [],
    canSendAnon,
  }
}

interface RoamCandidate {
  home: Space
  owner: User
  rich: boolean
}

/**
 * Pick the next random home doorstep for `viewer`.
 *
 * - Excludes `self` homes, hidden homes, `viewer`'s own home, and users with `allowRoam === false`.
 * - Prefers "alive / furnished" homes (public, or has personal tags, or has intro, or active in 30d)
 *   so roamers rarely land on blank shells.
 * - Deduplicates against `excludeSlugs` until a full pass completes, then reshuffles (`cycled: true`).
 */
export async function pickNextRoamHome(input: {
  viewer: User
  excludeSlugs?: string[]
  now?: number
}): Promise<{ card: DoorstepCard | null; cycled: boolean; totalPool: number }> {
  const now = input.now ?? Date.now()
  const [homes, users, allPrefs] = await Promise.all([listHomes(), loadUsers(), loadAllPrefs()])
  const userByName = new Map(users.map((u) => [u.username, u] as const))

  const pool: RoamCandidate[] = []
  for (const home of homes) {
    if (home.hiddenAt) continue
    if (home.visibility === 'self') continue
    if (home.ownerUsername === input.viewer.username) continue
    if (allPrefs[home.ownerUsername]?.allowRoam === false) continue
    const owner = userByName.get(home.ownerUsername)
    if (!owner) continue

    const hasTags = Array.isArray(owner.tags) && owner.tags.length > 0
    const hasIntro = home.intro.trim().length > 0
    const recent = typeof owner.lastSeenAt === 'number' && now - owner.lastSeenAt <= ACTIVE_30D_MS
    const rich = home.visibility === 'public' || hasTags || hasIntro || recent
    pool.push({ home, owner, rich })
  }

  if (pool.length === 0) {
    return { card: null, cycled: false, totalPool: 0 }
  }

  const richPool = pool.filter((c) => c.rich)
  const effectivePool = richPool.length > 0 ? richPool : pool

  const excluded = new Set((input.excludeSlugs ?? []).filter(Boolean))
  let fresh = effectivePool.filter((c) => !excluded.has(c.home.slug))
  let cycled = false
  if (fresh.length === 0) {
    fresh = effectivePool
    cycled = excluded.size > 0
  }

  const picked = fresh[crypto.randomInt(fresh.length)]
  const isFriend = await areFriends(picked.owner.username, input.viewer.username)
  const canEnter = picked.home.visibility === 'public' || isFriend
  const canSendAnon = allPrefs[picked.owner.username]?.allowAnonLetters !== false

  return {
    card: {
      slug: picked.home.slug,
      homeName: picked.home.name,
      visibility: picked.home.visibility === 'public' ? 'public' : 'friends',
      canEnter,
      isFriend,
      themePrimary: picked.home.theme.primary || picked.owner.avatarColor || '#d99b52',
      displayName: picked.owner.displayName,
      avatarColor: picked.owner.avatarColor,
      avatarImage: picked.owner.avatarImage ?? null,
      intro: picked.home.intro.trim(),
      tags: Array.isArray(picked.owner.tags) ? picked.owner.tags : [],
      canSendAnon,
    },
    cycled,
    totalPool: effectivePool.length,
  }
}
