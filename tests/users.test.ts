import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  authenticateLogin,
  createAdminUser,
  createUser,
  findUser,
  isIdentityAvailable,
  isValidPassword,
  isValidUsername,
  loadUsers,
  publicUser,
  saveUsers,
  updateProfile,
} from '../lib/users'
import { consumeSiteInvite, mintSiteInvite } from '../lib/site-invites'

let dir: string

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'hicomu-users-'))
  process.env.HICOMU_DATA_DIR = dir
})

afterEach(async () => {
  delete process.env.HICOMU_DATA_DIR
  await rm(dir, { recursive: true, force: true })
})

describe('users', () => {
  it('creates a user and rejects duplicates', async () => {
    const user = await createUser({ username: 'alice', password: 'password123', displayName: 'Alice', avatarColor: '#3b82f6' })
    expect(user.username).toBe('alice')
    expect(publicUser(user)).not.toHaveProperty('passwordHash')
    expect(publicUser(user)).not.toHaveProperty('passwordSalt')
    await expect(
      createUser({ username: 'alice', password: 'password123', displayName: 'Alice 2', avatarColor: '#ef4444' }),
    ).rejects.toThrow('username_taken')
  })

  it('rejects an avatar color that is not a hex color', async () => {
    await expect(
      createUser({
        username: 'eve',
        password: 'password123',
        displayName: 'Eve',
        avatarColor: 'red;background:url(x)',
      }),
    ).rejects.toThrow('invalid_avatar_color')
    expect(await findUser('eve')).toBeNull()
  })

  it('never creates an admin through the public path', async () => {
    const sneaky = {
      username: 'sneaky',
      password: 'password123',
      displayName: 'Sneaky',
      avatarColor: '#3b82f6',
      siteRole: 'admin',
    }
    const user = await createUser(sneaky as never)
    expect(user.siteRole).toBe('user')
  })

  it('creates an admin only through createAdminUser', async () => {
    const admin = await createAdminUser({
      username: 'root',
      password: 'password123',
      displayName: 'Root',
      avatarColor: '#111111',
    })
    expect(admin.siteRole).toBe('admin')
  })

  it('caps display names at 32 characters', async () => {
    const user = await createUser({
      username: 'longname',
      password: 'password123',
      displayName: 'x'.repeat(50),
      avatarColor: '#3b82f6',
    })
    expect(user.displayName).toBe('x'.repeat(32))
  })

  it('consumes a site invite exactly once', async () => {
    const code = await mintSiteInvite({ createdBy: 'cli', maxUses: 1 })
    expect(await consumeSiteInvite(code)).toBe(true)
    expect(await consumeSiteInvite(code)).toBe(false)
  })

  it('finds only existing users', async () => {
    await createUser({ username: 'bob', password: 'password123', displayName: 'Bob', avatarColor: '#22c55e' })
    expect((await findUser('bob'))?.username).toBe('bob')
    expect(await findUser('nobody')).toBeNull()
  })

  it('exposes username and password validation matching create rules', () => {
    expect(isValidUsername('alice')).toBe(true)
    expect(isValidUsername('ab')).toBe(false)
    expect(isValidUsername('BAD NAME')).toBe(false)
    expect(isValidPassword('password')).toBe(true)
    expect(isValidPassword('short')).toBe(false)
  })

  it('updates display name, avatar colour and avatar image with validation', async () => {
    await createUser({ username: 'alice', password: 'password123', displayName: 'Alice', avatarColor: '#3b82f6' })
    const url = '/api/avatars/aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa.png'
    const updated = await updateProfile('alice', {
      displayName: '  Alice New  ',
      avatarColor: '#112233',
      avatarImage: url,
    })
    expect(updated.displayName).toBe('Alice New')
    expect(updated.avatarColor).toBe('#112233')
    expect(updated.avatarImage).toBe(url)
    expect(publicUser(updated).avatarImage).toBe(url)

    await expect(updateProfile('alice', { displayName: '   ' })).rejects.toThrow('invalid_display_name')
    await expect(updateProfile('alice', { avatarColor: 'red' })).rejects.toThrow('invalid_avatar_color')
    await expect(updateProfile('alice', { avatarImage: 'https://evil.test/x.png' })).rejects.toThrow(
      'invalid_avatar_image',
    )

    const cleared = await updateProfile('alice', { avatarImage: null })
    expect(cleared.avatarImage).toBeNull()
    expect((await findUser('alice'))?.displayName).toBe('Alice New')
  })

  it('logs in by HC号 or 用户名, case-insensitively', async () => {
    await createUser({
      username: 'alice',
      password: 'password123',
      displayName: 'Alice Smith',
      avatarColor: '#3b82f6',
    })
    expect((await authenticateLogin('alice', 'password123')).status).toBe('ok')
    expect((await authenticateLogin('ALICE', 'password123')).status).toBe('ok')
    expect((await authenticateLogin('alice smith', 'password123')).status).toBe('ok')
    expect((await authenticateLogin('  Alice Smith  ', 'password123')).status).toBe('ok')
    expect((await authenticateLogin('alice smith', 'wrong')).status).toBe('invalid')
    expect((await authenticateLogin('nobody', 'password123')).status).toBe('invalid')
  })

  it('keeps HC号 and 用户名 in one unique namespace', async () => {
    await createUser({ username: 'alice', password: 'password123', displayName: 'Alice', avatarColor: '#3b82f6' })
    await createUser({ username: 'bob', password: 'password123', displayName: 'Bob', avatarColor: '#22c55e' })

    await expect(
      createUser({ username: 'carol', password: 'password123', displayName: 'alice', avatarColor: '#f59e0b' }),
    ).rejects.toThrow('display_name_taken')
    await expect(
      createUser({ username: 'carol', password: 'password123', displayName: 'BOB', avatarColor: '#f59e0b' }),
    ).rejects.toThrow('display_name_taken')
    await expect(
      createUser({ username: 'bob', password: 'password123', displayName: 'Robert', avatarColor: '#f59e0b' }),
    ).rejects.toThrow('username_taken')
    await expect(
      createUser({ username: 'Carol', password: 'password123', displayName: 'Carol', avatarColor: '#f59e0b' }),
    ).rejects.toThrow('invalid_username')
    expect(await isIdentityAvailable('carol')).toBe(true)
    expect(await isIdentityAvailable('ALICE')).toBe(false)

    await expect(updateProfile('alice', { displayName: 'bob' })).rejects.toThrow('display_name_taken')
    const renamed = await updateProfile('alice', { displayName: 'ALICE' })
    expect(renamed.displayName).toBe('ALICE')
  })

  it('keeps a migrated legacy login name working through loginAliases', async () => {
    await createUser({
      username: 'hc_1234',
      password: 'password123',
      displayName: '鼠',
      avatarColor: '#3b82f6',
    })
    const users = await loadUsers()
    users[0].loginAliases = ['羽松']
    await saveUsers(users)

    expect((await authenticateLogin('羽松', 'password123')).status).toBe('ok')
    expect((await authenticateLogin('羽松', 'wrong')).status).toBe('invalid')
    expect(await isIdentityAvailable('羽松')).toBe(false)
    // The alias is not a display identity: other pages still show the 用户名.
    expect((await findUser('hc_1234'))?.displayName).toBe('鼠')
  })

  it('defaults an empty 用户名 to the HC号', async () => {
    const user = await createUser({
      username: 'dave',
      password: 'password123',
      displayName: '',
      avatarColor: '#3b82f6',
    })
    expect(user.displayName).toBe('dave')
    expect((await authenticateLogin('dave', 'password123')).status).toBe('ok')
  })

  it('refuses an ambiguous legacy 用户名 and lets the HC号 through', async () => {
    await createUser({ username: 'alice', password: 'password123', displayName: 'Same', avatarColor: '#3b82f6' })
    await createUser({ username: 'bob', password: 'password123', displayName: 'Bob', avatarColor: '#22c55e' })
    // Simulate a duplicate that predates the uniqueness rule.
    const users = await loadUsers()
    users.find((user) => user.username === 'bob')!.displayName = 'Same'
    await saveUsers(users)

    expect((await authenticateLogin('Same', 'password123')).status).toBe('ambiguous')
    // The account id still resolves, even though it shares the display-name string.
    expect((await authenticateLogin('alice', 'password123')).status).toBe('ok')
    // Editing another field must not force a duplicate legacy name to be changed.
    const updated = await updateProfile('bob', { avatarColor: '#112233' })
    expect(updated.displayName).toBe('Same')
  })

  it('normalizes, deduplicates, caps and persists personal tags', async () => {
    const alice = await createUser({
      username: 'alice',
      password: 'password123',
      displayName: 'Alice',
      avatarColor: '#3b82f6',
    })
    expect(publicUser(alice).tags).toEqual([])

    const updated = await updateProfile('alice', {
      tags: [
        ' #独立音乐 ',
        '＃夜猫子',
        '独立音乐',
        'Indie',
        'indie',
        '   ',
        '信息课   摸鱼',
        '超过十六个字的标签会被截断在这里哦哦哦',
        't5',
        't6',
        't7',
        't8',
        't9-dropped',
      ],
    })
    expect(updated.tags).toEqual([
      '独立音乐',
      '夜猫子',
      'Indie',
      '信息课 摸鱼',
      '超过十六个字的标签会被截断在这里',
      't5',
      't6',
      't7',
    ])
    expect(publicUser(updated).tags).toEqual(updated.tags)

    await expect(updateProfile('alice', { tags: 'not-an-array' })).rejects.toThrow('invalid_tags')
    await expect(updateProfile('alice', { tags: [123] })).rejects.toThrow('invalid_tags')

    const cleared = await updateProfile('alice', { tags: [] })
    expect(cleared.tags).toEqual([])
  })
})
