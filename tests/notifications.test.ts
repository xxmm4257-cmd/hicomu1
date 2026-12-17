import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createUser, findUser } from '../lib/users'
import { addMember, createCommunity } from '../lib/communities'
import { signSession } from '../lib/auth'
import { installPlugin } from '../lib/plugins/host'
import { createBlogComment, createBlogPost } from '../lib/blog'
import { setLiked } from '../lib/blog-social'
import { listNotifications } from '../lib/notifications'
import { getPlugin } from '../lib/plugins/registry'
import { listInbox } from '../lib/inbox'
import { POST as likeRoute } from '../app/api/communities/[id]/blog/likes/route'
import { POST as commentRoute } from '../app/api/communities/[id]/blog/comments/route'
import { GET as listNotificationsRoute } from '../app/api/notifications/route'
import { POST as markReadRoute } from '../app/api/notifications/read/route'
import type { Space, User } from '../lib/types'

let dir: string
let community: Space
let alice: User
let postId: string

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'hicomu-notifications-'))
  process.env.HICOMU_DATA_DIR = dir
  await createUser({ username: 'alice', password: 'password123', displayName: 'Alice', avatarColor: '#3b82f6' })
  await createUser({ username: 'bob', password: 'password123', displayName: 'Bob', avatarColor: '#22c55e' })
  alice = (await findUser('alice'))!
  community = await createCommunity({ owner: 'alice', name: 'Social', slug: 'notif-test' })
  await addMember(community.id, 'bob')
  await installPlugin(community.id, 'blog')
  const post = await createBlogPost({
    community,
    plugin: getPlugin('blog'),
    author: alice,
    title: 'Hello Blog',
    body: 'Body text',
    media: [],
    visibility: 'members',
  })
  postId = post.id
})

afterEach(async () => {
  delete process.env.HICOMU_DATA_DIR
  await rm(dir, { recursive: true, force: true })
})

function postReq(url: string, body: unknown, who: string): Request {
  return new Request(`http://localhost${url}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: `hicomu_session=${encodeURIComponent(signSession(who))}` },
    body: JSON.stringify(body),
  })
}

function getReq(url: string, who: string): Request {
  return new Request(`http://localhost${url}`, {
    method: 'GET',
    headers: { cookie: `hicomu_session=${encodeURIComponent(signSession(who))}` },
  })
}

const ctx = (id: string) => ({ params: Promise.resolve({ id }) })

describe('blog notifications & inbox notification center', () => {
  it('emits like and comment notifications with direct jump hrefs and clears unread on read', async () => {
    // Self-like / self-comment should not notify.
    await likeRoute(
      postReq(`/api/communities/${community.id}/blog/likes`, { contentId: postId, action: 'like' }, 'alice'),
      ctx(community.id),
    )
    await commentRoute(
      postReq(`/api/communities/${community.id}/blog/comments`, { postId, body: 'self comment' }, 'alice'),
      ctx(community.id),
    )

    const initialRes = await listNotificationsRoute(getReq('/api/notifications', 'alice'))
    expect(initialRes.status).toBe(200)
    expect(await initialRes.json()).toEqual({ notifications: [], unread: 0 })

    // Bob likes -> notification created, inbox shows 通知中心 with unread 1.
    const likeRes = await likeRoute(
      postReq(`/api/communities/${community.id}/blog/likes`, { contentId: postId, action: 'like' }, 'bob'),
      ctx(community.id),
    )
    expect(likeRes.status).toBe(200)

    let inbox = await listInbox('alice')
    let notifConv = inbox.find((c) => c.kind === 'notifications')
    expect(notifConv).toBeDefined()
    expect(notifConv?.unread).toBe(1)
    expect(notifConv?.lastBody).toBe('Bob 赞了《Hello Blog》')

    // Bob unlikes -> unread like notification is removed.
    await likeRoute(
      postReq(`/api/communities/${community.id}/blog/likes`, { contentId: postId, action: 'unlike' }, 'bob'),
      ctx(community.id),
    )
    inbox = await listInbox('alice')
    notifConv = inbox.find((c) => c.kind === 'notifications')
    expect(notifConv?.unread).toBe(0)

    // Bob likes again and comments -> 2 unread notifications, comment href has #comment-<id>.
    await likeRoute(
      postReq(`/api/communities/${community.id}/blog/likes`, { contentId: postId, action: 'like' }, 'bob'),
      ctx(community.id),
    )
    const commentRes = await commentRoute(
      postReq(`/api/communities/${community.id}/blog/comments`, { postId, body: '写得真好！' }, 'bob'),
      ctx(community.id),
    )
    expect(commentRes.status).toBe(201)
    const { item: createdComment } = (await commentRes.json()) as { item: { id: string } }

    const listRes = await listNotificationsRoute(getReq('/api/notifications', 'alice'))
    const listData = (await listRes.json()) as {
      notifications: Array<{ id: string; kind: string; actorName: string; href: string; commentExcerpt?: string }>
      unread: number
    }
    expect(listData.unread).toBe(2)
    expect(listData.notifications).toHaveLength(2)

    const commentNotif = listData.notifications.find((n) => n.kind === 'blog_comment')!
    const likeNotif = listData.notifications.find((n) => n.kind === 'blog_like')!
    expect(commentNotif.actorName).toBe('Bob')
    expect(commentNotif.commentExcerpt).toBe('写得真好！')
    expect(commentNotif.href).toBe(`/c/notif-test/blog/${postId}#comment-${createdComment.id}`)
    expect(likeNotif.href).toBe(`/c/notif-test/blog/${postId}`)

    // Mark one notification read.
    const markOneRes = await markReadRoute(
      postReq('/api/notifications/read', { ids: [commentNotif.id] }, 'alice'),
    )
    expect(markOneRes.status).toBe(200)
    expect(await markOneRes.json()).toEqual({ ok: true, unread: 1 })

    // Mark all read.
    const markAllRes = await markReadRoute(postReq('/api/notifications/read', {}, 'alice'))
    expect(markAllRes.status).toBe(200)
    expect(await markAllRes.json()).toEqual({ ok: true, unread: 0 })

    inbox = await listInbox('alice')
    notifConv = inbox.find((c) => c.kind === 'notifications')
    expect(notifConv?.unread).toBe(0)
  })

  it('backfills historical blog comments and likes once as read items', async () => {
    const bob = (await findUser('bob'))!
    const oldComment = await createBlogComment({
      community,
      plugin: getPlugin('blog'),
      author: bob,
      post: {
        id: postId,
        spaceId: community.id,
        pluginId: 'blog',
        authorUsername: 'alice',
        anonymous: false,
        visibility: 'members',
        body: 'Body text',
        media: [],
        createdAt: Date.now() - 10_000,
        editedAt: null,
        hiddenAt: null,
        title: 'Hello Blog',
      },
      viewer: bob,
      membership: null,
      body: '历史评论内容',
    })
    await setLiked({
      spaceId: community.id,
      postId,
      username: 'bob',
      liked: true,
    })

    const list = await listNotifications('alice')
    expect(list).toHaveLength(2)
    expect(list.every((n) => n.readAt !== null)).toBe(true)
    const commentItem = list.find((n) => n.kind === 'blog_comment')!
    expect(commentItem.commentId).toBe(oldComment.id)
    expect(commentItem.href).toBe(`/c/notif-test/blog/${postId}#comment-${oldComment.id}`)
    expect(list.some((n) => n.kind === 'blog_like' && n.actor === 'bob')).toBe(true)

    const inbox = await listInbox('alice')
    const notifConv = inbox.find((c) => c.kind === 'notifications')
    expect(notifConv?.unread).toBe(0)
    expect(notifConv?.lastAt).toBeGreaterThan(0)

    // Subsequent calls do not duplicate backfilled entries.
    expect(await listNotifications('alice')).toHaveLength(2)
  })
})
