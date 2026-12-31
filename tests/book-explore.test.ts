import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createUser, findUser } from '../lib/users'
import { createCommunity } from '../lib/communities'
import { installPlugin } from '../lib/plugins/host'
import { officialPlugins } from '../lib/plugins/registry'
import { createBlogPost, publicBlogReadable } from '../lib/blog'
import { createContent, setContentDriftBottle } from '../lib/content'
import { listPublicExplore } from '../lib/explore'
import { collectExploreFlipPool, pickExploreFlipSlice } from '../lib/explore-flip'
import { DAILY_QUOTE_COOLDOWN_MS, getDailyQuote, updateDailyQuote } from '../lib/explore-daily-quote'
import {
  addGuestbookEntry,
  eraseGuestbookEntry,
  listGuestbookEntries,
} from '../lib/explore-guestbook'
import {
  addBlogAnnotation,
  eraseBlogAnnotation,
  listBlogAnnotations,
} from '../lib/blog-annotations'
import { getQaPollState, voteQaPoll } from '../lib/qa-polls'

let dir: string

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'hicomu-book-'))
  process.env.HICOMU_DATA_DIR = dir
  await createUser({ username: 'alice', password: 'password123', displayName: 'AliceReal', avatarColor: '#3b82f6' })
  await createUser({ username: 'bob', password: 'password123', displayName: 'BobReal', avatarColor: '#22c55e' })
})

afterEach(async () => {
  delete process.env.HICOMU_DATA_DIR
  await rm(dir, { recursive: true, force: true })
})

describe('Book Bone Explore, Anonymous Public Blog, Margin Annotations, and Q&A Light Polls', () => {
  it('supports editable site-wide daily quote with cooldown and zero author leak', async () => {
    const initial = await getDailyQuote()
    expect(initial.text.length).toBeGreaterThan(0)
    expect(initial.updatedAt).toBeNull()

    const now = Date.now()
    const updated = await updateDailyQuote({ username: 'alice', text: '今天风很轻。', now })
    expect(updated.text).toBe('今天风很轻。')
    expect(updated.updatedAt).toBe(now)
    expect(JSON.stringify(updated)).not.toContain('alice')

    await expect(
      updateDailyQuote({ username: 'alice', text: '刷屏测试', now: now + 1000 }),
    ).rejects.toThrow('rate_limited')

    const later = await updateDailyQuote({
      username: 'alice',
      text: '等半分钟后再写。',
      now: now + DAILY_QUOTE_COOLDOWN_MS + 1000,
    })
    expect(later.text).toBe('等半分钟后再写。')
  })

  it('supports one-way anonymous handwritten guestbook with eraser permissions', async () => {
    const now = Date.now()
    const e1 = await addGuestbookEntry({ username: 'alice', body: '翻到这里歇一会儿', font: 'wenkai', now })
    expect(e1.seq).toBe(1)
    expect(e1.canErase).toBe(true)
    expect(JSON.stringify(e1)).not.toContain('alice')

    const bobView = await listGuestbookEntries({ viewerUsername: 'bob', isSiteAdmin: false })
    expect(bobView.entries).toHaveLength(1)
    expect(bobView.entries[0].canErase).toBe(false)

    await expect(
      eraseGuestbookEntry({ id: e1.id, actorUsername: 'bob', isSiteAdmin: false }),
    ).rejects.toThrow('forbidden')

    await eraseGuestbookEntry({ id: e1.id, actorUsername: 'alice', isSiteAdmin: false })
    expect((await listGuestbookEntries()).entries).toHaveLength(0)
  })

  it('supports unnamed public community blogs ("佚名公开") without leaking author identity', async () => {
    const pub = await createCommunity({ owner: 'alice', name: '书房', slug: 'study-room', visibility: 'public' })
    await installPlugin(pub.id, 'blog')
    const alice = (await findUser('alice'))!

    const post = await createBlogPost({
      community: pub,
      plugin: officialPlugins.blog,
      author: alice,
      title: '一篇佚名随笔',
      body: '不署名，但依然可以公开给路过的人读。',
      media: [],
      visibility: 'public',
      anonymous: true,
    })
    expect(post.visibility).toBe('public')
    expect(post.anonymous).toBe(true)
    expect(publicBlogReadable(pub, null, post)).toBe(true)

    const exploreItems = await listPublicExplore({ pluginIds: ['blog'] })
    expect(exploreItems).toHaveLength(1)
    expect(exploreItems[0].authorName).toBe('佚名')
    expect(exploreItems[0].anonymous).toBe(true)
    expect(JSON.stringify(exploreItems[0])).not.toContain('AliceReal')
    expect(JSON.stringify(exploreItems[0])).not.toContain('alice')
  })

  it('supports 50-char blog margin annotations with anonymous option and silent author/admin erase', async () => {
    const pub = await createCommunity({ owner: 'alice', name: '书房', slug: 'margin-room', visibility: 'public' })
    await installPlugin(pub.id, 'blog')
    const alice = (await findUser('alice'))!
    const post = await createBlogPost({
      community: pub,
      plugin: officialPlugins.blog,
      author: alice,
      title: '带批注的书页',
      body: '第一段。\n\n第二段。',
      media: [],
      visibility: 'public',
    })

    await expect(
      addBlogAnnotation({
        spaceId: pub.id,
        postId: post.id,
        paragraphIndex: 0,
        body: 'a'.repeat(51),
        anonymous: false,
        authorUsername: 'bob',
        authorDisplayName: 'BobReal',
        postAuthorUsername: 'alice',
        canModerate: false,
      }),
    ).rejects.toThrow('body_too_long')

    const note = await addBlogAnnotation({
      spaceId: pub.id,
      postId: post.id,
      paragraphIndex: 1,
      body: '这一句写得真轻。',
      anonymous: true,
      font: 'wenkai',
      quote: '第二段',
      quotePrefix: '前文',
      quoteSuffix: '。',
      quoteOffset: 12,
      authorUsername: 'bob',
      authorDisplayName: 'BobReal',
      postAuthorUsername: 'alice',
      canModerate: false,
    })
    expect(note.authorLabel).toBe('佚名（我）')
    expect(note.quote).toBe('第二段')
    expect(note.quotePrefix).toBe('前文')
    expect(note.quoteSuffix).toBe('。')
    expect(note.quoteOffset).toBe(12)

    const forAuthor = await listBlogAnnotations({
      spaceId: pub.id,
      postId: post.id,
      postAuthorUsername: 'alice',
      viewerUsername: 'alice',
      canModerate: false,
    })
    expect(forAuthor).toHaveLength(1)
    expect(forAuthor[0].authorLabel).toBe('佚名')
    expect(forAuthor[0].quote).toBe('第二段')
    expect(forAuthor[0].canErase).toBe(true)
    expect(JSON.stringify(forAuthor)).not.toContain('BobReal')

    // Blog author can silently erase margin notes on their own post.
    await eraseBlogAnnotation({
      spaceId: pub.id,
      postId: post.id,
      annotationId: note.id,
      postAuthorUsername: 'alice',
      actorUsername: 'alice',
      canModerate: false,
    })
    expect(
      await listBlogAnnotations({
        spaceId: pub.id,
        postId: post.id,
        postAuthorUsername: 'alice',
        viewerUsername: 'alice',
        canModerate: false,
      }),
    ).toHaveLength(0)
  })

  it('supports Q&A preset-option light polls with vote updates', async () => {
    const pub = await createCommunity({ owner: 'alice', name: '茶室', slug: 'tea-room', visibility: 'public' })
    await installPlugin(pub.id, 'qa')
    const alice = (await findUser('alice'))!

    const q = await createContent({
      community: pub,
      plugin: officialPlugins.qa,
      author: alice,
      title: '今天信息课你在干嘛？',
      body: '今天信息课你在干嘛？',
      media: [],
      anonymous: false,
      visibility: 'public',
      pollOptions: ['写代码', '听歌发呆', '补作业'],
    })
    expect(q.pollOptions).toEqual(['写代码', '听歌发呆', '补作业'])

    const s1 = await voteQaPoll({
      spaceId: pub.id,
      questionId: q.id,
      options: q.pollOptions!,
      username: 'alice',
      optionIndex: 0,
    })
    expect(s1.totalVotes).toBe(1)
    expect(s1.myChoice).toBe(0)
    expect(s1.options[0].percent).toBe(100)

    const s2 = await voteQaPoll({
      spaceId: pub.id,
      questionId: q.id,
      options: q.pollOptions!,
      username: 'bob',
      optionIndex: 1,
    })
    expect(s2.totalVotes).toBe(2)
    expect(s2.options[0].percent).toBe(50)
    expect(s2.options[1].percent).toBe(50)

    const viewedByAlice = await getQaPollState({
      spaceId: pub.id,
      questionId: q.id,
      options: q.pollOptions!,
      viewerUsername: 'alice',
    })
    expect(viewedByAlice.myChoice).toBe(0)
    expect(viewedByAlice.totalVotes).toBe(2)
  })

  it('supports article drift bottles (named & anonymous) in Explore random flip pool without leaking anonymous authors', async () => {
    const priv = await createCommunity({ owner: 'alice', name: '秘密书屋', slug: 'secret-study', visibility: 'private' })
    await installPlugin(priv.id, 'blog')
    const alice = (await findUser('alice'))!
    const bob = (await findUser('bob'))!

    const post = await createBlogPost({
      community: priv,
      plugin: officialPlugins.blog,
      author: alice,
      title: '给陌生人的深夜纸条',
      body: '就算没有公开在广场，也希望偶尔被有缘人翻到。',
      media: [],
      visibility: 'members',
    })

    // Before tossing into drift bottle, it is NOT in public explore or flip pool.
    expect(await listPublicExplore({ pluginIds: ['blog'] })).toHaveLength(0)
    expect((await collectExploreFlipPool(bob)).filter((s) => s.kind === 'bottle')).toHaveLength(0)

    // Non-author cannot change drift bottle state.
    await expect(
      setContentDriftBottle({ community: priv, item: post, actor: bob, mode: 'anonymous' }),
    ).rejects.toThrow('forbidden')

    // Author tosses post into anonymous drift bottle.
    await setContentDriftBottle({ community: priv, item: post, actor: alice, mode: 'anonymous' })
    expect(await listPublicExplore({ pluginIds: ['blog'] })).toHaveLength(0)

    const bottles = (await collectExploreFlipPool(bob)).filter((s) => s.kind === 'bottle')
    expect(bottles).toHaveLength(1)
    expect(bottles[0].title).toBe('给陌生人的深夜纸条')
    expect(bottles[0].meta).toBe('佚名 · 漂流瓶来信')
    expect(bottles[0].href).toBe(`/explore/bottle/${priv.id}/${post.id}`)
    expect(JSON.stringify(bottles[0])).not.toContain('AliceReal')
    expect(JSON.stringify(bottles[0])).not.toContain('alice')

    // Switch to named drift bottle.
    await setContentDriftBottle({ community: priv, item: post, actor: alice, mode: 'named' })
    const namedBottles = (await collectExploreFlipPool(bob)).filter((s) => s.kind === 'bottle')
    expect(namedBottles[0].meta).toBe('AliceReal · 署名漂流瓶')

    const picked = await pickExploreFlipSlice({ viewer: bob })
    expect(picked.slice).not.toBeNull()
    expect(picked.poolSize).toBeGreaterThanOrEqual(1)
  })
})
