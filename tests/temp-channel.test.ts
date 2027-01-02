import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createUser, findUser, touchLastSeen, updateProfile } from '../lib/users'
import { updatePrefs } from '../lib/prefs'
import { listAnonThreads } from '../lib/anon-dm'
import { p } from '../lib/paths'
import { sampleSiteTagPool } from '../lib/tag-pool'
import {
  buildTempChannelSnapshot,
  connectTempChannelStream,
  extinguishIfSilent,
  getTempChannelGlow,
  postTempMessage,
  resetTempChannelForTests,
  sendTempChannelLetter,
  TEMP_SILENCE_TIMEOUT_MS,
  updateTempParticipantTags,
} from '../lib/temp-channel'

let dir: string

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'hicomu-temp-channel-'))
  process.env.HICOMU_DATA_DIR = dir
  resetTempChannelForTests()
  await createUser({ username: 'alice', password: 'password123', displayName: 'AliceReal', avatarColor: '#3b82f6' })
  await createUser({ username: 'bob', password: 'password123', displayName: 'BobReal', avatarColor: '#22c55e' })
  await updateProfile('alice', { tags: ['后摇与合成器', '联结'] })
})

afterEach(async () => {
  resetTempChannelForTests()
  delete process.env.HICOMU_DATA_DIR
  await rm(dir, { recursive: true, force: true })
})

describe('Unified Site Tag Pool & Ephemeral Temp Channel MVP', () => {
  it('blends real user tags, custom channel tags, and curated seeds without exposing authors', async () => {
    const bob = (await findUser('bob'))!
    await updateTempParticipantTags({
      user: bob,
      tags: ['晚自习散步'],
      saveToProfile: true,
    })

    // Custom tag was also synced to Bob's personal profile tags.
    const updatedBob = (await findUser('bob'))!
    expect(updatedBob.tags).toContain('晚自习散步')

    // Sampling excludes requested tags and never leaks usernames.
    const sampled = await sampleSiteTagPool({ exclude: ['后摇与合成器'], limit: 6 })
    expect(sampled).toHaveLength(6)
    expect(sampled.some((s) => s.text === '后摇与合成器')).toBe(false)
    expect(JSON.stringify(sampled)).not.toContain('alice')
    expect(JSON.stringify(sampled)).not.toContain('bob')
  })

  it('auto-inherits personal tags on join and exposes number-free glow lamps only', async () => {
    const now = Date.now()
    const emptyGlow = await getTempChannelGlow(now)
    expect(emptyGlow.level).toBe('ember')
    expect(emptyGlow.lamps).toHaveLength(1)
    expect(JSON.stringify(emptyGlow)).not.toContain('onlineCount')

    const alice = (await findUser('alice'))!
    const bob = (await findUser('bob'))!

    const connA = await connectTempChannelStream(alice, () => {}, now)
    // Alice automatically inherits her existing personal tags on join.
    expect(connA.snapshot.self.tags).toEqual(['后摇与合成器', '联结'])
    expect(JSON.stringify(connA.snapshot)).not.toContain('alice')
    expect(JSON.stringify(connA.snapshot)).not.toContain('AliceReal')

    const glowOne = await getTempChannelGlow(now)
    expect(glowOne.level).toBe('soft')
    expect(glowOne.lamps).toHaveLength(1)
    expect(connA.snapshot.lamps).toHaveLength(1)

    // Another user active elsewhere on the site lights up the exact same lamp count outside and inside.
    await touchLastSeen('bob', now)
    const glowTwo = await getTempChannelGlow(now)
    expect(glowTwo.level).toBe('warm')
    expect(glowTwo.lamps).toHaveLength(2)
    const snapInside = await buildTempChannelSnapshot(alice, now)
    expect(snapInside.lamps).toHaveLength(glowTwo.lamps.length)

    connA.disconnect()
  })

  it('extinguishes after silence timeout, wipes messages from memory, and preserves only 1-2 ember tags', async () => {
    const t0 = Date.now()
    const alice = (await findUser('alice'))!
    const bob = (await findUser('bob'))!

    const sent = await postTempMessage({
      user: alice,
      body: '今晚的风很凉，刚下晚自习。',
      now: t0,
    })
    const firstRoundId = sent.roundId

    // Before timeout: message is live in memory.
    const midSnap = await buildTempChannelSnapshot(bob, t0 + TEMP_SILENCE_TIMEOUT_MS - 60_000)
    expect(midSnap.roundId).toBe(firstRoundId)
    expect(midSnap.messages).toHaveLength(1)
    expect(midSnap.dimming).toBe(true)

    // At timeout: silence extinguishes the round and clears all messages.
    const extinguished = await extinguishIfSilent(t0 + TEMP_SILENCE_TIMEOUT_MS + 1_000)
    expect(extinguished).toBe(true)

    const freshSnap = await buildTempChannelSnapshot(bob, t0 + TEMP_SILENCE_TIMEOUT_MS + 2_000)
    expect(freshSnap.roundId).not.toBe(firstRoundId)
    expect(freshSnap.messages).toHaveLength(0)
    expect(freshSnap.emberTags.length).toBeGreaterThanOrEqual(1)
    expect(freshSnap.emberTags.length).toBeLessThanOrEqual(2)

    // Verify persisted file on disk NEVER contains chat message body or real usernames.
    const diskRaw = await readFile(p.tempChannel(), 'utf8')
    expect(diskRaw).not.toContain('今晚的风很凉')
    expect(diskRaw).not.toContain('alice')
  })

  it('bridges into anonymous letters via ephemeralId and blocks letters after round extinguishes', async () => {
    const t0 = Date.now()
    const alice = (await findUser('alice'))!
    const bob = (await findUser('bob'))!

    const msg = await postTempMessage({
      user: alice,
      body: '有没有人也在听后摇？',
      now: t0,
    })
    const bobSnap = await buildTempChannelSnapshot(bob, t0 + 1000)
    const alicePeer = bobSnap.participants.find((part) => !part.isSelf)!
    expect(alicePeer).toBeDefined()

    // Bob sends an anonymous letter to Alice purely by (roundId, ephemeralId).
    const thread = await sendTempChannelLetter({
      fromUsername: 'bob',
      roundId: bobSnap.roundId,
      targetEphemeralId: alicePeer.ephemeralId,
      body: '刚才在暂时频道看到你的 #后摇与合成器，打个招呼。',
      revealMyTags: false,
      now: t0 + 2000,
    })
    expect(thread.source).toBe('temp_channel')
    expect(thread.selfAlias.name).toBe(bobSnap.self.alias)
    expect(thread.peerAlias.name).toBe(alicePeer.alias)

    const aliceThreads = await listAnonThreads('alice')
    const aliceView = aliceThreads.find((t) => t.id === thread.id)
    expect(aliceView).toBeDefined()
    expect(aliceView?.selfAlias.name).toBe(alicePeer.alias)
    expect(aliceView?.peerAlias.name).toBe(bobSnap.self.alias)

    // Self-letter is rejected.
    await expect(
      sendTempChannelLetter({
        fromUsername: 'alice',
        roundId: msg.roundId,
        targetEphemeralId: alicePeer.ephemeralId,
        body: 'hi me',
        now: t0 + 3000,
      }),
    ).rejects.toThrow('cannot_dm_self')

    // Respects recipient's allowAnonLetters privacy switch.
    await updatePrefs('alice', { allowAnonLetters: false })
    await expect(
      sendTempChannelLetter({
        fromUsername: 'bob',
        roundId: bobSnap.roundId,
        targetEphemeralId: alicePeer.ephemeralId,
        body: '再打个招呼',
        now: t0 + 4000,
      }),
    ).rejects.toThrow('anon_disabled')

    // After silence extinguishes the round, old roundId can no longer send letters.
    await updatePrefs('alice', { allowAnonLetters: true })
    await expect(
      sendTempChannelLetter({
        fromUsername: 'bob',
        roundId: bobSnap.roundId,
        targetEphemeralId: alicePeer.ephemeralId,
        body: '太晚了',
        now: t0 + TEMP_SILENCE_TIMEOUT_MS + 5000,
      }),
    ).rejects.toThrow('round_extinguished')
  })
})
