import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createUser } from '../lib/users'
import {
  addNoteEchoEvent,
  formatFuzzyStayDuration,
  getOwnerTotalStaySeconds,
  listEchoFeed,
  markAllEchoesRead,
  recordStayHeartbeat,
} from '../lib/stay'
import { eraseStar, foldStar, getStarBoxOverview, shakeStar } from '../lib/stars'

let dir: string

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'hicomu-stay-'))
  process.env.HICOMU_DATA_DIR = dir
  delete process.env.STAY_DEBUG_INSTANT_RELEASE
  await createUser({ username: 'alice', password: 'password123', displayName: 'AliceReal', avatarColor: '#1E3A5F' })
  await createUser({ username: 'bob', password: 'password123', displayName: 'BobReal', avatarColor: '#5C6F84' })
})

afterEach(async () => {
  delete process.env.HICOMU_DATA_DIR
  delete process.env.STAY_DEBUG_INSTANT_RELEASE
  await rm(dir, { recursive: true, force: true })
})

describe('Iceberg Step 1: Dual-Track Stay & Quiet Echo Notification Center', () => {
  it('ignores author self-visits and aggregates companion stay seconds with 1-minute fuzzy threshold', async () => {
    expect(formatFuzzyStayDuration(59)).toBeNull()
    expect(formatFuzzyStayDuration(60)).toBe('一小会儿')
    expect(formatFuzzyStayDuration(300)).toBe('几分钟')
    expect(formatFuzzyStayDuration(2200)).toBe('半个多小时')
    expect(formatFuzzyStayDuration(4200)).toBe('一个多小时')

    // Author visiting own post must NOT be recorded.
    const selfRes = await recordStayHeartbeat({
      visitorUserId: 'alice',
      ownerUserId: 'alice',
      targetType: 'post',
      targetId: 'sp1:p1',
      targetTitle: '冬夜随笔',
      deltaSeconds: 30,
      sessionSeconds: 60,
      sessionId: 's-self',
      localHour: 14,
    })
    expect(selfRes.recorded).toBe(false)
    expect(await getOwnerTotalStaySeconds('alice')).toBe(0)

    // Accumulate 300s (5 min) from another logged-in visitor via valid clamped heartbeats.
    const now = Date.now()
    for (let i = 0; i < 6; i++) {
      await recordStayHeartbeat({
        visitorUserId: 'bob',
        ownerUserId: 'alice',
        targetType: 'post',
        targetId: 'sp1:p1',
        targetTitle: '冬夜随笔',
        deltaSeconds: 50,
        sessionSeconds: (i + 1) * 50,
        sessionId: 's-bob-1',
        localHour: 15,
        now: now + i * 25_000,
      })
    }

    expect(await getOwnerTotalStaySeconds('alice')).toBe(300)
    const feed = await listEchoFeed('alice', now + 150_000)
    expect(feed.companionText).toBe('这段时间，你的文字和角落一共陪人待了几分钟。')
  })

  it('delays stay echo release by 6-12h, strips visitor identity, and enforces max 1 event per session', async () => {
    const baseNow = new Date('2026-12-31T01:00:00+08:00').getTime()

    // Late night heartbeat (>= 45s at 01:00) emits late_night.
    const r1 = await recordStayHeartbeat({
      visitorUserId: 'bob',
      ownerUserId: 'alice',
      targetType: 'post',
      targetId: 'sp1:night',
      targetTitle: '凌晨两点',
      deltaSeconds: 50,
      sessionSeconds: 50,
      sessionId: 'sess-night',
      localHour: 1,
      now: baseNow,
    })
    expect(r1.emittedKind).toBe('late_night')

    // Same session later reaches >= 240s — must NOT emit a second event for the same session.
    const r2 = await recordStayHeartbeat({
      visitorUserId: 'bob',
      ownerUserId: 'alice',
      targetType: 'post',
      targetId: 'sp1:night',
      targetTitle: '凌晨两点',
      deltaSeconds: 50,
      sessionSeconds: 260,
      sessionId: 'sess-night',
      localHour: 1,
      now: baseNow + 210_000,
    })
    expect(r2.emittedKind).toBeNull()

    // Immediately after, event is NOT released yet (delayed 6-12h).
    const beforeRelease = await listEchoFeed('alice', baseNow + 5 * 60 * 60 * 1000)
    expect(beforeRelease.events).toHaveLength(0)
    expect(beforeRelease.unreadCount).toBe(0)

    // After 13h, event IS released and strictly stripped of visitor identity.
    const afterRelease = await listEchoFeed('alice', baseNow + 13 * 60 * 60 * 1000)
    expect(afterRelease.events).toHaveLength(1)
    expect(afterRelease.events[0].kind).toBe('late_night')
    expect(afterRelease.events[0].message).toContain('《凌晨两点》')
    expect(afterRelease.events[0].actorName).toBeUndefined()
    expect(JSON.stringify(afterRelease.events[0])).not.toContain('bob')
    expect(JSON.stringify(afterRelease.events[0])).not.toContain('BobReal')

    // Silent mark-as-read clears unread count cleanly.
    const remaining = await markAllEchoesRead('alice', undefined, baseNow + 13 * 60 * 60 * 1000)
    expect(remaining).toBe(0)
  })

  it('triggers revisit echo when returning >= 24h later and supports STAY_DEBUG_INSTANT_RELEASE=1', async () => {
    process.env.STAY_DEBUG_INSTANT_RELEASE = '1'
    const day1 = new Date('2026-12-28T14:00:00+08:00').getTime()
    const day2 = day1 + 25 * 60 * 60 * 1000

    // Day 1: short valid visit (11s, below debug deep_stay 15s) records last_valid_visit_at.
    const first = await recordStayHeartbeat({
      visitorUserId: 'bob',
      ownerUserId: 'alice',
      targetType: 'home',
      targetId: 'home-alice',
      targetTitle: 'Alice 的家',
      deltaSeconds: 11,
      sessionSeconds: 11,
      sessionId: 'sess-day1',
      localHour: 14,
      now: day1,
    })
    expect(first.emittedKind).toBeNull()

    // Day 2 (> 24h later): 12s visit emits revisit immediately in debug mode.
    const second = await recordStayHeartbeat({
      visitorUserId: 'bob',
      ownerUserId: 'alice',
      targetType: 'home',
      targetId: 'home-alice',
      targetTitle: 'Alice 的家',
      deltaSeconds: 12,
      sessionSeconds: 12,
      sessionId: 'sess-day2',
      localHour: 15,
      now: day2,
    })
    expect(second.emittedKind).toBe('revisit')

    const feed = await listEchoFeed('alice', day2)
    expect(feed.events).toHaveLength(1)
    expect(feed.events[0].kind).toBe('revisit')
    expect(feed.events[0].message).toContain('Alice 的家')
  })

  it('delivers signed and anonymous note echoes with strict identity stripping when anonymous', async () => {
    const now = Date.now()

    await addNoteEchoEvent({
      recipientUserId: 'alice',
      actorUserId: 'bob',
      isAnonymous: true,
      targetType: 'post',
      targetId: 'p1',
      targetTitle: '秋日笔记',
      targetHref: '/c/room/blog/p1#comment-c1',
      excerpt: '这句写得特别温柔。',
      now,
    })

    await addNoteEchoEvent({
      recipientUserId: 'alice',
      actorUserId: 'bob',
      isAnonymous: false,
      targetType: 'post',
      targetId: 'p1',
      targetTitle: '秋日笔记',
      targetHref: '/c/room/blog/p1',
      excerpt: '我也喜欢这一段。',
      now: now + 1000,
    })

    const feed = await listEchoFeed('alice', now + 2000)
    expect(feed.events).toHaveLength(2)

    const signed = feed.events.find((e) => !e.isAnonymous)!
    const anon = feed.events.find((e) => e.isAnonymous)!

    expect(signed.actorName).toBe('BobReal')
    expect(signed.excerpt).toBe('我也喜欢这一段。')
    expect(signed.targetHref).toBe('/c/room/blog/p1')

    expect(anon.actorName).toBeUndefined()
    expect(anon.excerpt).toBe('这句写得特别温柔。')
    expect(anon.targetHref).toBe('/c/room/blog/p1#comment-c1')
    expect(JSON.stringify(anon)).not.toContain('bob')
    expect(JSON.stringify(anon)).not.toContain('BobReal')
  })

  it('supports origami star box (fold, shake without author leak, delayed star_echo, and silent erase)', async () => {
    const now = Date.now()

    // Box starts empty (no pre-seeded stars).
    const initial = await getStarBoxOverview({ viewerUsername: 'alice', isSiteAdmin: false })
    expect(initial.boxCount).toBe(0)
    expect(initial.myStars).toHaveLength(0)

    // Alice folds a star.
    const folded = await foldStar({
      authorUsername: 'alice',
      isSiteAdmin: false,
      body: '今晚的风很舒服，希望你也能早点休息。',
      now,
    })
    expect(folded.star.mine).toBe(true)
    expect(folded.star.canErase).toBe(true)

    // Bob shakes the box and picks Alice's star.
    const shaken = await shakeStar({
      viewerUsername: 'bob',
      isSiteAdmin: false,
      now,
    })
    expect(shaken.star).not.toBeNull()
    expect(shaken.star!.id).toBe(folded.star.id)
    expect(shaken.star!.mine).toBe(false)
    expect(shaken.star!.canErase).toBe(false)
    expect(JSON.stringify(shaken.star)).not.toContain('alice')
    expect(JSON.stringify(shaken.star)).not.toContain('AliceReal')

    // Alice does NOT see star_echo immediately (6-12h delay), but sees it after 13h.
    const tooEarly = await listEchoFeed('alice', now + 5 * 60 * 60 * 1000)
    expect(tooEarly.events.filter((e) => e.kind === 'star_echo')).toHaveLength(0)

    const released = await listEchoFeed('alice', now + 13 * 60 * 60 * 1000)
    const starEchoes = released.events.filter((e) => e.kind === 'star_echo')
    expect(starEchoes).toHaveLength(1)
    expect(starEchoes[0].message).toContain('星星')
    expect(JSON.stringify(starEchoes[0])).not.toContain('bob')

    // Repeated shakes within the cooldown window must NOT stack duplicate star_echo notifications.
    await shakeStar({ viewerUsername: 'bob', isSiteAdmin: false, now: now + 14 * 60 * 60 * 1000 })
    await shakeStar({ viewerUsername: 'bob', isSiteAdmin: false, now: now + 36 * 60 * 60 * 1000 })
    const afterRepeated = await listEchoFeed('alice', now + 60 * 60 * 60 * 1000)
    expect(afterRepeated.events.filter((e) => e.kind === 'star_echo')).toHaveLength(1)

    // Bob cannot erase Alice's star, Alice can.
    await expect(
      eraseStar({ id: folded.star.id, actorUsername: 'bob', isSiteAdmin: false }),
    ).rejects.toThrow('forbidden')
    await eraseStar({ id: folded.star.id, actorUsername: 'alice', isSiteAdmin: false })
    const afterErase = await getStarBoxOverview({ viewerUsername: 'alice', isSiteAdmin: false })
    expect(afterErase.myStars).toHaveLength(0)
  })
})
