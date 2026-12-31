import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  ANON_ACTIVE_WINDOW_MS,
  createAnonThread,
  createAnonThreads,
  dismissAnonTagRequest,
  getAnonThread,
  hideAnonThread,
  listAnonThreads,
  recallAnonMessage,
  requestAnonFriend,
  requestAnonTagReveal,
  respondAnonFriend,
  sendAnonMessage,
  setAnonTagReveal,
} from '../lib/anon-dm'
import { addMember, createCommunity } from '../lib/communities'
import { areFriends, listThreads, openDM, sendDM } from '../lib/dm'
import { listInbox } from '../lib/inbox'
import { updatePrefs } from '../lib/prefs'
import { createUser, loadUsers, saveUsers, updateProfile } from '../lib/users'

let tmpDir = ''
const prevDataDir = process.env.HICOMU_DATA_DIR

beforeEach(async () => {
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'hicomu-anon-dm-'))
  process.env.HICOMU_DATA_DIR = tmpDir
})

afterEach(async () => {
  if (prevDataDir === undefined) delete process.env.HICOMU_DATA_DIR
  else process.env.HICOMU_DATA_DIR = prevDataDir
  if (tmpDir) await fs.rm(tmpDir, { recursive: true, force: true })
})

describe('lib/anon-dm', () => {
  it('restricts random recipients to 7-day active users and supports community scoping', async () => {
    const now = Date.now()
    await createUser({ username: 'alice', password: 'password123', displayName: 'AliceReal', avatarColor: '#3b82f6' })
    await createUser({ username: 'bob', password: 'password123', displayName: 'BobReal', avatarColor: '#22c55e' })
    await createUser({ username: 'carol', password: 'password123', displayName: 'CarolDormant', avatarColor: '#f59e0b' })
    await createUser({ username: 'dave', password: 'password123', displayName: 'DaveOptOut', avatarColor: '#ef4444' })

    // Mark Carol inactive (>7 days ago) and Dave opted out of anon letters.
    const users = await loadUsers()
    users.find((u) => u.username === 'carol')!.lastSeenAt = now - ANON_ACTIVE_WINDOW_MS - 60_000
    await saveUsers(users)
    await updatePrefs('dave', { allowAnonLetters: false })

    // Only Bob is eligible site-wide.
    const thread = await createAnonThread({
      from: 'alice',
      mode: 'random',
      body: '你好，7日活跃测试',
      now,
    })
    expect(thread.source).toBe('random')
    // Strict zero-identity-leak invariant before reveal.
    expect(JSON.stringify(thread)).not.toContain('bob')
    expect(JSON.stringify(thread)).not.toContain('BobReal')

    const bobThreads = await listAnonThreads('bob')
    expect(bobThreads).toHaveLength(1)
    expect(bobThreads[0].id).toBe(thread.id)
    expect(bobThreads[0].unread).toBe(1)
    expect(JSON.stringify(bobThreads)).not.toContain('alice')
    expect(JSON.stringify(bobThreads)).not.toContain('AliceReal')

    // Community-scoped random send: Alice + Carol only (Carol is dormant -> no_active_recipients).
    const comm = await createCommunity({ owner: 'alice', name: 'Quiet Club', slug: 'quiet-club' })
    await addMember(comm.id, 'carol')
    await expect(
      createAnonThread({
        from: 'alice',
        mode: 'random',
        communitySpaceId: comm.id,
        body: '社区里有人吗',
        now,
      }),
    ).rejects.toThrow('no_active_recipients')

    // Add Bob to the community -> now succeeds and lands in Bob's inbox.
    await addMember(comm.id, 'bob')
    const commThread = await createAnonThread({
      from: 'alice',
      mode: 'random',
      communitySpaceId: comm.id,
      body: '同社区的匿名问候',
      now: now + 1000,
    })
    expect((await listAnonThreads('bob')).some((t) => t.id === commThread.id)).toBe(true)

    // Non-member cannot target a community they do not belong to.
    await expect(
      createAnonThread({
        from: 'dave',
        mode: 'random',
        communitySpaceId: comm.id,
        body: '越权尝试',
        now,
      }),
    ).rejects.toThrow('forbidden_community')
  })

  it('keeps anonymous letters completely separate from existing real DM threads with friends', async () => {
    await createUser({ username: 'alice', password: 'password123', displayName: 'Alice', avatarColor: '#3b82f6' })
    await createUser({ username: 'bob', password: 'password123', displayName: 'Bob', avatarColor: '#22c55e' })
    const comm = await createCommunity({ owner: 'alice', name: 'Shared', slug: 'shared-comm' })
    await addMember(comm.id, 'bob')

    // Establish an existing real DM thread between Alice and Bob.
    const { threadId: realThreadId } = await openDM({ from: 'alice', to: 'bob' })
    await sendDM({ from: 'alice', to: 'bob', body: '实名消息' })
    expect(await areFriends('alice', 'bob')).toBe(true)

    // Now send an anonymous letter to Bob via doorstep.
    const anon = await createAnonThread({
      from: 'alice',
      mode: 'doorstep',
      targetUsername: 'bob',
      body: '这是一封独立的匿名信',
    })
    expect(anon.id).not.toBe(realThreadId)

    // Both appear as TWO completely separate conversations in Bob's unified inbox.
    const inbox = await listInbox('bob')
    const realConv = inbox.find((c) => c.kind === 'dm' && c.threadId === realThreadId)
    const anonConv = inbox.find((c) => c.kind === 'anon' && c.anonId === anon.id)
    expect(realConv).toBeDefined()
    expect(anonConv).toBeDefined()
    expect(anonConv?.title).not.toBe('Alice')
    expect((await listThreads('bob')).length).toBe(1)

    // Directly sending an anonymous letter to an existing friend (`mode: 'friend'`)
    // also succeeds as another independent anonymous thread and rejects non-friends.
    const friendAnon = await createAnonThread({
      from: 'alice',
      mode: 'friend',
      targetUsername: 'bob',
      body: '猜猜我是你哪位好友',
    })
    expect(friendAnon.source).toBe('friend')
    expect(friendAnon.id).not.toBe(realThreadId)
    expect(friendAnon.id).not.toBe(anon.id)
    expect(JSON.stringify(friendAnon)).not.toContain('bob')

    await createUser({ username: 'stranger', password: 'password123', displayName: 'Stranger', avatarColor: '#8b5cf6' })
    await expect(
      createAnonThread({
        from: 'alice',
        mode: 'friend',
        targetUsername: 'stranger',
        body: '不是好友不能用 friend 模式',
      }),
    ).rejects.toThrow('not_friends')
  })

  it('supports two-stage reveal: optional/requested tag reveal then friend reveal across communities', async () => {
    await createUser({ username: 'alice', password: 'password123', displayName: 'AliceReal', avatarColor: '#3b82f6' })
    await createUser({ username: 'bob', password: 'password123', displayName: 'BobReal', avatarColor: '#22c55e' })
    await updateProfile('alice', { tags: ['独立音乐', '夜猫子'] })
    await updateProfile('bob', { tags: ['摄影', '信息课'] })

    // Alice and Bob share NO community yet.
    expect(await areFriends('alice', 'bob')).toBe(false)

    // Stage 0: Alice sends anon letter without revealing her tags.
    const created = await createAnonThread({
      from: 'alice',
      mode: 'doorstep',
      targetUsername: 'bob',
      body: '你好陌生人',
      revealMyTags: false,
    })
    expect(created.peerTagRevealed).toBe(false)
    expect(created.peerTags).toBeNull()
    expect(created.selfTagRevealed).toBe(false)

    // Stage 1a: Alice requests Bob's tags -> Bob sees pending tag request and dismisses first.
    const afterReq = await requestAnonTagReveal({ threadId: created.id, viewer: 'alice' })
    expect(afterReq.selfRequestedPeerTags).toBe(true)

    const bobBefore = await getAnonThread({ threadId: created.id, viewer: 'bob', markRead: true })
    expect(bobBefore.peerRequestedSelfTags).toBe(true)
    expect(bobBefore.peerTags).toBeNull()

    const bobDismissed = await dismissAnonTagRequest({ threadId: created.id, viewer: 'bob' })
    expect(bobDismissed.peerRequestedSelfTags).toBe(false)

    // Stage 1b: Alice requests again, Bob reveals his tags -> Alice sees Bob's tags, still no identity leak.
    await requestAnonTagReveal({ threadId: created.id, viewer: 'alice' })
    const bobRevealed = await setAnonTagReveal({ threadId: created.id, viewer: 'bob', revealed: true })
    expect(bobRevealed.selfTagRevealed).toBe(true)
    expect(bobRevealed.peerRequestedSelfTags).toBe(false)

    const aliceSeesTags = await getAnonThread({ threadId: created.id, viewer: 'alice' })
    expect(aliceSeesTags.peerTagRevealed).toBe(true)
    expect(aliceSeesTags.peerTags).toEqual(['摄影', '信息课'])
    expect(aliceSeesTags.revealedPeer).toBeNull()
    expect(JSON.stringify(aliceSeesTags)).not.toContain('BobReal')

    // Send a reply and recall it.
    const reply = await sendAnonMessage({ threadId: created.id, viewer: 'bob', body: '我也喜欢听歌' })
    expect(reply.message.from).toBe('me')
    const afterRecall = await recallAnonMessage({
      threadId: created.id,
      viewer: 'bob',
      messageId: reply.message.id,
    })
    expect(afterRecall.messages[1].recalledAt).toBeTruthy()
    expect(afterRecall.messages[1].body).toBe('')

    // Stage 2: Alice sends explicit friend request -> Bob declines first -> stays anonymous.
    const reqSent = await requestAnonFriend({ threadId: created.id, viewer: 'alice' })
    expect(reqSent.friendRequestState).toBe('sent')

    const bobDeclined = await respondAnonFriend({ threadId: created.id, viewer: 'bob', accept: false })
    expect(bobDeclined.friendRequestState).toBe('none')
    expect(bobDeclined.revealedPeer).toBeNull()
    expect(await areFriends('alice', 'bob')).toBe(false)

    // Alice requests again -> Bob accepts -> mutual reveal + cross-community friend + real DM created!
    await requestAnonFriend({ threadId: created.id, viewer: 'alice' })
    const bobAccepted = await respondAnonFriend({ threadId: created.id, viewer: 'bob', accept: true })
    expect(bobAccepted.friendRequestState).toBe('revealed')
    expect(bobAccepted.revealedPeer?.displayName).toBe('AliceReal')
    expect(bobAccepted.revealedPeer?.dmThreadId).toBeTruthy()

    const aliceRevealed = await getAnonThread({ threadId: created.id, viewer: 'alice' })
    expect(aliceRevealed.revealedPeer?.displayName).toBe('BobReal')
    expect(aliceRevealed.peerTags).toEqual(['摄影', '信息课'])
    expect(await areFriends('alice', 'bob')).toBe(true)

    // Hiding removes it from viewer's list without affecting the peer.
    await hideAnonThread({ threadId: created.id, viewer: 'alice' })
    expect(await listAnonThreads('alice')).toHaveLength(0)
    expect(await listAnonThreads('bob')).toHaveLength(1)
  })

  it('supports random multi-recipient batch sends and picked contact multi-sends', async () => {
    const now = Date.now()
    await createUser({ username: 'alice', password: 'password123', displayName: 'Alice', avatarColor: '#3b82f6' })
    await createUser({ username: 'bob', password: 'password123', displayName: 'Bob', avatarColor: '#22c55e' })
    await createUser({ username: 'carol', password: 'password123', displayName: 'Carol', avatarColor: '#f59e0b' })
    await createUser({ username: 'dave', password: 'password123', displayName: 'Dave', avatarColor: '#ef4444' })
    await createUser({ username: 'eve', password: 'password123', displayName: 'Eve', avatarColor: '#a855f7' })

    // Dave is inactive (>7 days); Eve opts out of anon letters.
    const users = await loadUsers()
    users.find((u) => u.username === 'dave')!.lastSeenAt = now - ANON_ACTIVE_WINDOW_MS - 60_000
    await saveUsers(users)
    await updatePrefs('eve', { allowAnonLetters: false })

    // Random N=5 site-wide: only Bob and Carol are eligible -> creates 2 distinct threads.
    const batch = await createAnonThreads({
      from: 'alice',
      mode: 'random',
      count: 5,
      body: '随机群发给近 7 日活跃用户',
      now,
    })
    expect(batch).toHaveLength(2)
    expect(new Set(batch.map((t) => t.id)).size).toBe(2)
    expect(JSON.stringify(batch)).not.toContain('bob')
    expect(JSON.stringify(batch)).not.toContain('carol')
    expect((await listAnonThreads('bob')).length).toBe(1)
    expect((await listAnonThreads('carol')).length).toBe(1)
    expect((await listAnonThreads('dave')).length).toBe(0)
    expect((await listAnonThreads('eve')).length).toBe(0)

    // Pick mode: can target friends and shared-community members, not strangers.
    const comm = await createCommunity({ owner: 'alice', name: 'Club', slug: 'club-pick' })
    await addMember(comm.id, 'bob')
    await addMember(comm.id, 'carol')
    await addMember(comm.id, 'eve')

    // Stranger (dave is not in shared community and not a friend) -> rejected.
    await expect(
      createAnonThreads({
        from: 'alice',
        mode: 'pick',
        targetUsernames: ['bob', 'dave'],
        body: '尝试寄给陌生人',
        now: now + 1000,
      }),
    ).rejects.toThrow('forbidden_recipient')

    // Valid pick of bob + carol + eve (eve opted out -> skipped cleanly, sends to bob & carol).
    const picked = await createAnonThreads({
      from: 'alice',
      mode: 'pick',
      targetUsernames: ['bob', 'carol', 'eve'],
      body: '指定寄给多位同社区成员',
      now: now + 2000,
    })
    expect(picked).toHaveLength(2)
    expect(picked.every((t) => t.source === 'pick')).toBe(true)
    expect((await listAnonThreads('bob')).length).toBe(2)
    expect((await listAnonThreads('carol')).length).toBe(2)
    expect((await listAnonThreads('eve')).length).toBe(0)
  })
})
