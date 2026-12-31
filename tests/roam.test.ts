import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ensureHomeForUser, updateSpace } from '../lib/communities'
import { createFriendFromReveal } from '../lib/dm'
import { updatePrefs } from '../lib/prefs'
import { buildDoorstepForHome, pickNextRoamHome } from '../lib/roam'
import { createUser, updateProfile } from '../lib/users'

let tmpDir = ''
const prevDataDir = process.env.HICOMU_DATA_DIR

beforeEach(async () => {
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'hicomu-roam-'))
  process.env.HICOMU_DATA_DIR = tmpDir
})

afterEach(async () => {
  if (prevDataDir === undefined) delete process.env.HICOMU_DATA_DIR
  else process.env.HICOMU_DATA_DIR = prevDataDir
  if (tmpDir) await fs.rm(tmpDir, { recursive: true, force: true })
})

describe('lib/roam', () => {
  it('enforces Home vs Doorstep visibility layers and excludes self/opted-out homes', async () => {
    const viewer = await createUser({ username: 'viewer', password: 'password123', displayName: 'Viewer', avatarColor: '#3b82f6' })
    await createUser({ username: 'pub', password: 'password123', displayName: 'PublicHost', avatarColor: '#22c55e' })
    await createUser({ username: 'frd', password: 'password123', displayName: 'FriendHost', avatarColor: '#f59e0b' })
    await createUser({ username: 'priv', password: 'password123', displayName: 'SelfHost', avatarColor: '#ef4444' })
    await createUser({ username: 'optout', password: 'password123', displayName: 'OptOutHost', avatarColor: '#8b5cf6' })

    await updateProfile('pub', { tags: ['独立音乐'] })
    await updateProfile('frd', { tags: ['摄影', '夜猫子'] })

    const pubHome = await ensureHomeForUser('pub', 'PublicHost')
    await updateSpace(pubHome.id, (space) => {
      space.visibility = 'public'
      space.intro = '欢迎随时推门进来坐坐'
    })

    const frdHome = await ensureHomeForUser('frd', 'FriendHost')
    await updateSpace(frdHome.id, (space) => {
      space.visibility = 'friends'
      space.intro = '只在门口挂个牌子'
    })

    const privHome = await ensureHomeForUser('priv', 'SelfHost')
    await updateSpace(privHome.id, (space) => {
      space.visibility = 'self'
      space.intro = '绝对私密'
    })

    const optoutHome = await ensureHomeForUser('optout', 'OptOutHost')
    await updateSpace(optoutHome.id, (space) => {
      space.visibility = 'public'
      space.intro = '关闭串门'
    })
    await updatePrefs('optout', { allowRoam: false })

    // Re-fetch updated Space objects for direct doorstep checks.
    const pubFresh = await ensureHomeForUser('pub', 'PublicHost')
    const frdFresh = await ensureHomeForUser('frd', 'FriendHost')
    const privFresh = await ensureHomeForUser('priv', 'SelfHost')

    // Direct doorstep inspection verifies each layer:
    const pubDoor = await buildDoorstepForHome(pubFresh, viewer)
    expect(pubDoor?.canEnter).toBe(true)
    expect(pubDoor?.tags).toEqual(['独立音乐'])

    const frdDoor = await buildDoorstepForHome(frdFresh, viewer)
    expect(frdDoor?.canEnter).toBe(false)
    expect(frdDoor?.displayName).toBe('FriendHost')
    expect(frdDoor?.intro).toBe('只在门口挂个牌子')
    expect(frdDoor?.tags).toEqual(['摄影', '夜猫子'])
    expect(frdDoor?.canSendAnon).toBe(true)

    const privDoor = await buildDoorstepForHome(privFresh, viewer)
    expect(privDoor).toBeNull()

    // Roam pool contains ONLY pubHome and frdHome (excludes viewer, privHome, optoutHome).
    const first = await pickNextRoamHome({ viewer })
    expect(first.totalPool).toBe(2)
    expect(first.card).not.toBeNull()
    expect(['pub', 'frd']).toContain(first.card!.slug)
    expect(first.cycled).toBe(false)

    const second = await pickNextRoamHome({ viewer, excludeSlugs: [first.card!.slug] })
    expect(second.card).not.toBeNull()
    expect(second.card!.slug).not.toBe(first.card!.slug)
    expect(second.cycled).toBe(false)

    // Exhausting all candidates reshuffles cleanly with cycled=true.
    const third = await pickNextRoamHome({
      viewer,
      excludeSlugs: [first.card!.slug, second.card!.slug],
    })
    expect(third.card).not.toBeNull()
    expect(third.cycled).toBe(true)

    // Once viewer and frd become friends, frdDoor upgrades to canEnter: true.
    await createFriendFromReveal('viewer', 'frd')
    const frdDoorAfter = await buildDoorstepForHome(frdFresh, viewer)
    expect(frdDoorAfter?.canEnter).toBe(true)
    expect(frdDoorAfter?.isFriend).toBe(true)
  })
})
