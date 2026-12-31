import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  getAnonymousThread,
  getAnonymousUnreadCount,
  getCustomPapers,
  hideAnonymousThread,
  listAnonymousThreads,
  MAILBOX_BODY_MAX,
  recallAnonymousMessage,
  replyAnonymousThread,
  saveCustomPapers,
  sendAnonymousLetters,
} from '../lib/plugin-mailbox'
import { createUser, updateProfile } from '../lib/users'

const SPACE_ID = '55f499b6-fad8-48af-9f13-89922c618709'
const PLUGIN_ID = 'cp-a1b2c3d4e5f6'
const MEMBERS = ['alice', 'bob', 'carol', 'dave']

let tmpDir = ''
const prevDataDir = process.env.HICOMU_DATA_DIR

beforeEach(async () => {
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'hicomu-mailbox-'))
  process.env.HICOMU_DATA_DIR = tmpDir
})

afterEach(async () => {
  if (prevDataDir === undefined) delete process.env.HICOMU_DATA_DIR
  else process.env.HICOMU_DATA_DIR = prevDataDir
  if (tmpDir) await fs.rm(tmpDir, { recursive: true, force: true })
})

describe('lib/plugin-mailbox', () => {
  it('enforces strict server-side privacy and never leaks peer usernames', async () => {
    const sent = await sendAnonymousLetters({
      spaceId: SPACE_ID,
      pluginId: PLUGIN_ID,
      sender: 'alice',
      mode: 'pick',
      to: ['bob'],
      body: '你好，这是一封匿名信',
      communityMemberUsernames: MEMBERS,
    })
    expect(sent.count).toBe(1)
    const tid = sent.threadIds[0]

    // Third-party user (carol) sees nothing and cannot access the thread
    const carolList = await listAnonymousThreads({ spaceId: SPACE_ID, pluginId: PLUGIN_ID, viewer: 'carol' })
    expect(carolList.threads).toHaveLength(0)
    expect(carolList.unreadCount).toBe(0)
    await expect(
      getAnonymousThread({ spaceId: SPACE_ID, pluginId: PLUGIN_ID, viewer: 'carol', threadId: tid }),
    ).rejects.toThrow('not_found')

    // Bob sees 1 unread thread, with zero mention of "alice" anywhere in serialized payload
    const bobList = await listAnonymousThreads({ spaceId: SPACE_ID, pluginId: PLUGIN_ID, viewer: 'bob', box: 'inbox' })
    expect(bobList.threads).toHaveLength(1)
    expect(bobList.unreadCount).toBe(1)
    expect(JSON.stringify(bobList)).not.toContain('alice')

    // Opening with markRead clears Bob's unread count
    const bobDetail = await getAnonymousThread({
      spaceId: SPACE_ID,
      pluginId: PLUGIN_ID,
      viewer: 'bob',
      threadId: tid,
      markRead: true,
    })
    expect(bobDetail.messages).toHaveLength(1)
    expect(bobDetail.messages[0].from).toBe('peer')
    expect(bobDetail.peerTags).toEqual([])
    expect(bobDetail.selfTags).toEqual([])
    expect(JSON.stringify(bobDetail)).not.toContain('alice')
    expect(await getAnonymousUnreadCount({ spaceId: SPACE_ID, pluginId: PLUGIN_ID, viewer: 'bob' })).toBe(0)
  })

  it('surfaces peer personal tags in anonymous threads without leaking identity', async () => {
    await createUser({ username: 'alice', password: 'password123', displayName: 'AliceReal', avatarColor: '#3b82f6' })
    await createUser({ username: 'bob', password: 'password123', displayName: 'BobReal', avatarColor: '#22c55e' })
    await updateProfile('alice', { tags: ['独立音乐', '夜猫子'] })
    await updateProfile('bob', { tags: ['摄影'] })

    const sent = await sendAnonymousLetters({
      spaceId: SPACE_ID,
      pluginId: PLUGIN_ID,
      sender: 'alice',
      mode: 'pick',
      to: ['bob'],
      body: '带 tag 的匿名信',
      communityMemberUsernames: MEMBERS,
    })
    const tid = sent.threadIds[0]

    const bobList = await listAnonymousThreads({ spaceId: SPACE_ID, pluginId: PLUGIN_ID, viewer: 'bob' })
    expect(bobList.threads[0].peerTags).toEqual(['独立音乐', '夜猫子'])
    expect(bobList.threads[0].selfTags).toEqual(['摄影'])
    expect(JSON.stringify(bobList)).not.toContain('alice')
    expect(JSON.stringify(bobList)).not.toContain('AliceReal')

    const aliceDetail = await getAnonymousThread({
      spaceId: SPACE_ID,
      pluginId: PLUGIN_ID,
      viewer: 'alice',
      threadId: tid,
    })
    expect(aliceDetail.peerTags).toEqual(['摄影'])
    expect(aliceDetail.selfTags).toEqual(['独立音乐', '夜猫子'])
    expect(JSON.stringify(aliceDetail)).not.toContain('bob')
    expect(JSON.stringify(aliceDetail)).not.toContain('BobReal')
  })

  it('supports multi-recipient batch send as independent threads and continuous two-way replies', async () => {
    const sent = await sendAnonymousLetters({
      spaceId: SPACE_ID,
      pluginId: PLUGIN_ID,
      sender: 'alice',
      mode: 'randomN',
      count: 2,
      body: '给两位随机朋友的祝福',
      communityMemberUsernames: MEMBERS,
    })
    expect(sent.count).toBe(2)
    expect(sent.threadIds).toHaveLength(2)

    // Pick a deterministic pair for multi-turn back-and-forth
    const one = await sendAnonymousLetters({
      spaceId: SPACE_ID,
      pluginId: PLUGIN_ID,
      sender: 'alice',
      mode: 'pick',
      to: ['bob'],
      body: '第一封',
      communityMemberUsernames: MEMBERS,
    })
    const tid = one.threadIds[0]

    // Bob replies anonymously
    const afterBob = await replyAnonymousThread({
      spaceId: SPACE_ID,
      pluginId: PLUGIN_ID,
      viewer: 'bob',
      threadId: tid,
      body: '收到啦，回赠你一封',
    })
    expect(afterBob.messages).toHaveLength(2)
    expect(await getAnonymousUnreadCount({ spaceId: SPACE_ID, pluginId: PLUGIN_ID, viewer: 'alice' })).toBe(1)

    // Alice replies back
    const afterAlice = await replyAnonymousThread({
      spaceId: SPACE_ID,
      pluginId: PLUGIN_ID,
      viewer: 'alice',
      threadId: tid,
      body: '谢谢你的回信！',
    })
    expect(afterAlice.messages).toHaveLength(3)
    expect(JSON.stringify(afterAlice)).not.toContain('bob')
    expect(await getAnonymousUnreadCount({ spaceId: SPACE_ID, pluginId: PLUGIN_ID, viewer: 'bob' })).toBeGreaterThanOrEqual(1)
  })

  it('allows sender-only recall, thread hide, 2000-char validation, and private custom papers', async () => {
    await expect(
      sendAnonymousLetters({
        spaceId: SPACE_ID,
        pluginId: PLUGIN_ID,
        sender: 'alice',
        mode: 'pick',
        to: ['bob'],
        body: '字'.repeat(MAILBOX_BODY_MAX + 1),
        communityMemberUsernames: MEMBERS,
      }),
    ).rejects.toThrow('body_too_long')

    const sent = await sendAnonymousLetters({
      spaceId: SPACE_ID,
      pluginId: PLUGIN_ID,
      sender: 'alice',
      mode: 'pick',
      to: ['bob'],
      body: '悄悄话',
      communityMemberUsernames: MEMBERS,
    })
    const tid = sent.threadIds[0]
    const detail = await getAnonymousThread({ spaceId: SPACE_ID, pluginId: PLUGIN_ID, viewer: 'alice', threadId: tid })
    const mid = detail.messages[0].id

    // Bob cannot recall Alice's message
    await expect(
      recallAnonymousMessage({ spaceId: SPACE_ID, pluginId: PLUGIN_ID, viewer: 'bob', threadId: tid, messageId: mid }),
    ).rejects.toThrow('forbidden_recall')

    // Alice recalls her own message -> body wiped
    const recalled = await recallAnonymousMessage({
      spaceId: SPACE_ID,
      pluginId: PLUGIN_ID,
      viewer: 'alice',
      threadId: tid,
      messageId: mid,
    })
    expect(recalled.messages[0].recalled).toBe(true)
    expect(recalled.messages[0].body).toBe('')

    // Hide thread only hides for Alice
    await hideAnonymousThread({ spaceId: SPACE_ID, pluginId: PLUGIN_ID, viewer: 'alice', threadId: tid })
    const aliceAfterHide = await listAnonymousThreads({ spaceId: SPACE_ID, pluginId: PLUGIN_ID, viewer: 'alice' })
    expect(aliceAfterHide.threads).toHaveLength(0)

    // Custom papers are strictly per-user
    await saveCustomPapers({
      spaceId: SPACE_ID,
      pluginId: PLUGIN_ID,
      viewer: 'alice',
      papers: [{ id: 'c_1', name: '薄荷夏日', bg1: '#e6fffa', ink: '#1f2937', border: 'dashed', font: 'hand', stamp: '夏' }],
    })
    expect(await getCustomPapers({ spaceId: SPACE_ID, pluginId: PLUGIN_ID, viewer: 'alice' })).toHaveLength(1)
    expect(await getCustomPapers({ spaceId: SPACE_ID, pluginId: PLUGIN_ID, viewer: 'bob' })).toHaveLength(0)
  })
})
