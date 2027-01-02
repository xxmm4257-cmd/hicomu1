import { hashPassword, verifyPassword } from './auth'
import { markUserOnline } from './online-presence'
import { p } from './paths'
import { readJsonCached, withLock, writeJsonAtomic } from './store'
import { sanitizeUserTags } from './user-tags'
import type { PublicUser, SiteRole, User } from './types'

type UsersFile = { users: User[] }

const USERNAME_RE = /^[a-z0-9_]{3,24}$/
const AVATAR_COLOR_RE = /^#[0-9a-f]{6}$/i
const DISPLAY_NAME_MAX = 32

/**
 * HC号 = the unique account id (stored in `username`).
 * 用户名 = the display name (stored in `displayName`).
 *
 * They share one login namespace, so both are compared case-insensitively and neither
 * may duplicate the other. Existing data may already contain duplicates; login resolves
 * an HC号 first and refuses an ambiguous 用户名 instead of guessing.
 */
function identityKey(value: string): string {
  return value.trim().toLowerCase()
}

function conflictsWith(users: User[], name: string, exceptUsername?: string): boolean {
  const key = identityKey(name)
  if (!key) return false
  return users.some(
    (user) =>
      user.username !== exceptUsername &&
      (identityKey(user.username) === key ||
        identityKey(user.displayName) === key ||
        (user.loginAliases ?? []).some((alias) => identityKey(alias) === key)),
  )
}

export function isValidUsername(username: string): boolean {
  return USERNAME_RE.test(username)
}

export function isValidPassword(password: string): boolean {
  return password.length >= 8
}

/** The one place a private User becomes a displayable identity. */
export function publicUser(user: User): PublicUser {
  return {
    username: user.username,
    displayName: user.displayName,
    avatarColor: user.avatarColor,
    avatarImage: user.avatarImage ?? null,
    tags: Array.isArray(user.tags) ? user.tags : [],
    siteRole: user.siteRole,
  }
}

const AVATAR_URL_RE = /^\/api\/avatars\/[a-f0-9-]+\.(png|jpg|webp|gif)$/i

/**
 * Update the fields the owner edits on 我的. The avatar image is uploaded separately
 * (POST /api/avatars) and then referenced here, so this only validates that the URL is
 * one of our own avatar files.
 */
export async function updateProfile(
  username: string,
  patch: { displayName?: unknown; avatarColor?: unknown; avatarImage?: unknown; tags?: unknown },
): Promise<User> {
  return withLock(p.users(), async () => {
    const users = await loadUsers()
    const user = users.find((item) => item.username === username)
    if (!user) throw new Error('user_not_found')

    if (patch.displayName !== undefined) {
      if (typeof patch.displayName !== 'string') throw new Error('invalid_display_name')
      const name = patch.displayName.trim().slice(0, DISPLAY_NAME_MAX)
      if (!name) throw new Error('invalid_display_name')
      // Existing duplicate display names are tolerated until they are edited; a real
      // change must not collide with anyone's 用户名 or HC号.
      if (identityKey(name) !== identityKey(user.displayName) && conflictsWith(users, name, user.username)) {
        throw new Error('display_name_taken')
      }
      user.displayName = name
    }
    if (patch.avatarColor !== undefined) {
      if (typeof patch.avatarColor !== 'string' || !AVATAR_COLOR_RE.test(patch.avatarColor)) {
        throw new Error('invalid_avatar_color')
      }
      user.avatarColor = patch.avatarColor
    }
    if (patch.avatarImage !== undefined) {
      if (
        patch.avatarImage !== null &&
        (typeof patch.avatarImage !== 'string' || !AVATAR_URL_RE.test(patch.avatarImage))
      ) {
        throw new Error('invalid_avatar_image')
      }
      user.avatarImage = patch.avatarImage as string | null
    }
    if (patch.tags !== undefined) {
      user.tags = sanitizeUserTags(patch.tags)
    }

    await saveUsers(users)
    return user
  })
}

export async function loadUsers(): Promise<User[]> {
  return (await readJsonCached<UsersFile>(p.users(), { users: [] })).users
}

export async function saveUsers(users: User[]): Promise<void> {
  await writeJsonAtomic(p.users(), { users })
}

export async function findUser(username: string): Promise<User | null> {
  return (await loadUsers()).find((user) => user.username === username) ?? null
}

/** Owner and admins share the site-management powers; only the owner edits admins. */
export function isSiteAdmin(user: Pick<User, 'siteRole'> | null | undefined): boolean {
  return user?.siteRole === 'owner' || user?.siteRole === 'admin'
}

/** Site owner first, then admins by display name. */
export async function listSiteAdmins(): Promise<User[]> {
  return (await loadUsers())
    .filter((user) => isSiteAdmin(user))
    .sort((a, b) => {
      if (a.siteRole !== b.siteRole) return a.siteRole === 'owner' ? -1 : 1
      return a.displayName.localeCompare(b.displayName, 'zh-Hans-CN')
    })
}

/**
 * Promote/demote a site admin. Owner-only; the owner role itself never changes here, so
 * there is always exactly one owner (the migrated HC owner or whoever holds it).
 */
export async function setSiteRole(input: {
  actor: User
  username: string
  role: 'admin' | 'user'
}): Promise<User> {
  if (input.actor.siteRole !== 'owner') throw new Error('forbidden')
  return withLock(p.users(), async () => {
    const users = await loadUsers()
    const target = users.find((user) => user.username === input.username)
    if (!target) throw new Error('user_not_found')
    if (target.siteRole === 'owner') throw new Error('cannot_change_owner')
    if (target.username === input.actor.username) throw new Error('cannot_change_self')
    if (target.siteRole !== input.role) {
      target.siteRole = input.role
      await saveUsers(users)
    }
    return target
  })
}

/** Whether a proposed HC号 or 用户名 is free in the shared login namespace. */
export async function isIdentityAvailable(value: string): Promise<boolean> {
  return !conflictsWith(await loadUsers(), value)
}

type CreateUserInput = {
  username: string
  password: string
  displayName: string
  avatarColor: string
}

async function insertUser(input: CreateUserInput, siteRole: SiteRole): Promise<User> {
  if (!isValidUsername(input.username)) throw new Error('invalid_username')
  if (!isValidPassword(input.password)) throw new Error('weak_password')
  if (!AVATAR_COLOR_RE.test(input.avatarColor)) throw new Error('invalid_avatar_color')
  return withLock(p.users(), async () => {
    const users = await loadUsers()
    // HC号 and 用户名 share one login namespace: neither may duplicate the other.
    if (conflictsWith(users, input.username)) throw new Error('username_taken')
    const displayName = input.displayName.trim().slice(0, DISPLAY_NAME_MAX) || input.username
    if (conflictsWith(users, displayName)) throw new Error('display_name_taken')
    const { hash, salt } = hashPassword(input.password)
    const now = Date.now()
    const user: User = {
      username: input.username,
      displayName,
      avatarColor: input.avatarColor,
      passwordHash: hash,
      passwordSalt: salt,
      siteRole,
      createdAt: now,
      lastSeenAt: now,
    }
    users.push(user)
    await saveUsers(users)
    return user
  })
}

export async function createUser(input: CreateUserInput): Promise<User> {
  return insertUser(input, 'user')
}

export async function createAdminUser(input: CreateUserInput): Promise<User> {
  return insertUser(input, 'admin')
}

/**
 * A salt/hash pair used only to burn the same time when the account does not exist.
 *
 * Without this, `authenticate` returns in about a millisecond for an unknown username
 * (a file lookup) and takes tens of milliseconds for a known one (scrypt). Anyone could
 * time the endpoint and enumerate who has an account here, which hands an attacker a
 * shortlist for the next step.
 *
 * The pair is meaningless — a password could only "match" it with scrypt-collision
 * odds — it exists purely so both branches run one derivation. Hashing it once at
 * module load also keeps the cost identical rather than doing extra work per request.
 */
const DUMMY = hashPassword('hicomu-dummy-password-never-used')

export type LoginLookup =
  | { kind: 'user'; user: User }
  | { kind: 'ambiguous'; matches: number }
  | { kind: 'none' }

function lookupLogin(users: User[], identifier: string): LoginLookup {
  const key = identityKey(identifier)
  if (!key) return { kind: 'none' }

  // The HC号 wins if a legacy 用户名 happens to equal someone's HC号: the account id
  // must always be able to log in.
  const byHcId = users.find((user) => identityKey(user.username) === key)
  if (byHcId) return { kind: 'user', user: byHcId }

  // Legacy HC usernames survive as aliases when the old name had to become a HC号.
  // A single alias wins over display names; multiple matches stay ambiguous.
  const byAlias = users.filter((user) =>
    (user.loginAliases ?? []).some((alias) => identityKey(alias) === key),
  )
  if (byAlias.length === 1) return { kind: 'user', user: byAlias[0] }
  if (byAlias.length > 1) return { kind: 'ambiguous', matches: byAlias.length }

  const byDisplayName = users.filter((user) => identityKey(user.displayName) === key)
  if (byDisplayName.length === 0) return { kind: 'none' }
  if (byDisplayName.length > 1) return { kind: 'ambiguous', matches: byDisplayName.length }
  return { kind: 'user', user: byDisplayName[0] }
}

export async function findUserByLogin(identifier: string): Promise<LoginLookup> {
  return lookupLogin(await loadUsers(), identifier)
}

export type LoginAuthResult =
  | { status: 'ok'; user: User }
  | { status: 'invalid' }
  | { status: 'ambiguous' }

/**
 * Authenticate by HC号 or 用户名. Both identifiers share the case-insensitive namespace
 * described above. An ambiguous 用户名 is a distinct result so the login route can tell
 * the user to use their HC号 instead of silently picking one account.
 */
export async function authenticateLogin(identifier: string, password: string): Promise<LoginAuthResult> {
  const lookup = lookupLogin(await loadUsers(), identifier)
  if (lookup.kind !== 'user') {
    // Unknown or ambiguous account: do the same work as a wrong password so timing
    // cannot tell them apart. The result is discarded.
    verifyPassword(password, DUMMY.salt, DUMMY.hash)
    return lookup.kind === 'ambiguous' ? { status: 'ambiguous' } : { status: 'invalid' }
  }
  return verifyPassword(password, lookup.user.passwordSalt, lookup.user.passwordHash)
    ? { status: 'ok', user: lookup.user }
    : { status: 'invalid' }
}

/** Backwards-compatible helper for callers that only need User|null. */
export async function authenticate(identifier: string, password: string): Promise<User | null> {
  const result = await authenticateLogin(identifier, password)
  return result.status === 'ok' ? result.user : null
}

export async function touchLastSeen(username: string, now = Date.now()): Promise<void> {
  markUserOnline(username, now)
  await withLock(p.users(), async () => {
    const users = await loadUsers()
    const user = users.find((item) => item.username === username)
    if (!user) return
    if (now - user.lastSeenAt < 60 * 60 * 1000) return
    user.lastSeenAt = now
    await saveUsers(users)
  })
}
