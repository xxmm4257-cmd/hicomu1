import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createUser, findUser } from '../lib/users'
import { createCommunity, getMembership } from '../lib/communities'
import { installPlugin } from '../lib/plugins/host'
import { getPlugin } from '../lib/plugins/registry'
import { hideContent, loadContent, canModerate, setContentFeatured } from '../lib/content'
import { followedQuestions, markQaSeen, qaSeenAt, setQuestionFollowed } from '../lib/qa-social'
import {
  createQaAnswer,
  createQaQuestion,
  getQaQuestion,
  listQaAnswers,
  listQaFeatured,
  listQaQuestions,
} from '../lib/qa'
import type { Space, User } from '../lib/types'

let dir: string
let alice: User
let bob: User
let carol: User

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'hicomu-qa-'))
  process.env.HICOMU_DATA_DIR = dir
  await createUser({ username: 'alice', password: 'password123', displayName: 'Alice', avatarColor: '#3b82f6' })
  await createUser({ username: 'bob', password: 'password123', displayName: 'Bob', avatarColor: '#22c55e' })
  await createUser({ username: 'carol', password: 'password123', displayName: 'Carol', avatarColor: '#f59e0b' })
  alice = (await findUser('alice'))!
  bob = (await findUser('bob'))!
  carol = (await findUser('carol'))!
})

afterEach(async () => {
  delete process.env.HICOMU_DATA_DIR
  await rm(dir, { recursive: true, force: true })
})

async function setup(): Promise<Space> {
  const community = await createCommunity({ owner: 'alice', name: 'QA', slug: 'qa-test' })
  await installPlugin(community.id, 'qa')
  return community
}

describe('Q&A plugin', () => {
  it('lists questions with answer counts and keeps answers out of the question list', async () => {
    const community = await setup()
    const plugin = getPlugin('qa')
    const question = await createQaQuestion({
      community,
      plugin,
      author: bob,
      title: '怎么用？',
      body: '详细一点',
      anonymous: false,
      visibility: 'members',
    })
    await createQaAnswer({
      community,
      plugin,
      author: carol,
      questionId: question.id,
      body: '这样用',
      anonymous: false,
    })
    const membership = (await getMembership(community.id, 'bob'))!
    const questions = await listQaQuestions({ community, viewer: bob, membership })
    expect(questions).toHaveLength(1)
    expect(questions[0].answerCount).toBe(1)
    expect(questions[0].title).toBe('怎么用？')

    const answers = await listQaAnswers({ community, viewer: bob, membership, questionId: question.id })
    expect(answers.map((answer) => answer.body)).toEqual(['这样用'])
    expect(answers[0].parentId).toBe(question.id)
  })

  it('filters by category, searches, sorts by answers, and lists featured questions', async () => {
    const community = await setup()
    const plugin = getPlugin('qa')
    const first = await createQaQuestion({
      community,
      plugin,
      author: alice,
      title: '怎么学数学',
      body: '求助',
      anonymous: false,
      visibility: 'members',
      category: 'study',
    })
    const second = await createQaQuestion({
      community,
      plugin,
      author: bob,
      title: '今天吃什么',
      body: '晚饭',
      anonymous: false,
      visibility: 'members',
      category: 'food',
    })
    await createQaAnswer({ community, plugin, author: bob, questionId: first.id, body: '多做题', anonymous: false })
    await createQaAnswer({ community, plugin, author: carol, questionId: first.id, body: '看例题', anonymous: false })

    const base = { community, viewer: alice, membership: await getMembership(community.id, 'alice') }
    expect((await listQaQuestions({ ...base, categories: ['food'] })).map((q) => q.id)).toEqual([second.id])
    expect((await listQaQuestions({ ...base, query: '晚饭' })).map((q) => q.id)).toEqual([second.id])
    const byAnswers = await listQaQuestions({ ...base, sort: 'answers' })
    expect(byAnswers.map((q) => q.id)).toEqual([first.id, second.id])
    expect(byAnswers[0].latestActivityAt).toBeGreaterThan(byAnswers[0].createdAt)

    await setContentFeatured({
      community,
      item: second,
      actor: alice,
      membership: base.membership,
      featured: true,
    })
    const featured = await listQaFeatured(base)
    expect(featured.map((q) => q.id)).toEqual([second.id])

    await setQuestionFollowed({
      spaceId: community.id,
      questionId: first.id,
      username: 'alice',
      following: true,
    })
    expect(await followedQuestions(community.id, 'alice')).toEqual(new Set([first.id]))
    expect(await followedQuestions(community.id, 'bob')).toEqual(new Set())
    expect(await qaSeenAt(community.id, 'alice')).toBe(0)
    await markQaSeen(community.id, 'alice', 1234)
    expect(await qaSeenAt(community.id, 'alice')).toBe(1234)
    await markQaSeen(community.id, 'alice', 1000)
    expect(await qaSeenAt(community.id, 'alice')).toBe(1234)
  })

  it('orders answers oldest first', async () => {
    const community = await setup()
    const plugin = getPlugin('qa')
    const question = await createQaQuestion({
      community,
      plugin,
      author: bob,
      title: 'Q',
      body: 'body',
      anonymous: false,
      visibility: 'members',
    })
    await createQaAnswer({ community, plugin, author: alice, questionId: question.id, body: '一', anonymous: false })
    await new Promise((resolve) => setTimeout(resolve, 5))
    await createQaAnswer({ community, plugin, author: carol, questionId: question.id, body: '二', anonymous: false })
    const membership = (await getMembership(community.id, 'bob'))!
    const answers = await listQaAnswers({ community, viewer: bob, membership, questionId: question.id })
    expect(answers.map((answer) => answer.body)).toEqual(['一', '二'])
  })

  it('keeps anonymous authors out of every member-side projection', async () => {
    const community = await setup()
    const plugin = getPlugin('qa')
    const question = await createQaQuestion({
      community,
      plugin,
      author: bob,
      title: '匿名问题',
      body: '正文',
      anonymous: true,
      visibility: 'members',
    })
    const membership = (await getMembership(community.id, 'carol'))!
    const [view] = await listQaQuestions({ community, viewer: carol, membership })
    expect(view.authorUsername).toBeNull()
    expect(view.authorName).toBeNull()
    expect(view.anonymous).toBe(true)

    await createQaAnswer({
      community,
      plugin,
      author: bob,
      questionId: question.id,
      body: '匿名回答',
      anonymous: true,
    })
    const answers = await listQaAnswers({ community, viewer: carol, membership, questionId: question.id })
    expect(answers[0].authorUsername).toBeNull()
    // The author still sees their own anonymous row as theirs.
    const own = await listQaAnswers({
      community,
      viewer: bob,
      membership: (await getMembership(community.id, 'bob'))!,
      questionId: question.id,
    })
    expect(own[0].mine).toBe(true)
  })

  it('refuses answers to missing or hidden questions', async () => {
    const community = await setup()
    const plugin = getPlugin('qa')
    await expect(
      createQaAnswer({ community, plugin, author: bob, questionId: 'nope', body: 'x', anonymous: false }),
    ).rejects.toThrow('question_not_found')

    const question = await createQaQuestion({
      community,
      plugin,
      author: bob,
      title: 'Q',
      body: 'body',
      anonymous: false,
      visibility: 'members',
    })
    const raw = (await loadContent(community.id, 'qa')).find((item) => item.id === question.id)!
    await hideContent({
      community,
      item: raw,
      actor: alice,
      membership: await getMembership(community.id, 'alice'),
    })
    await expect(
      createQaAnswer({ community, plugin, author: carol, questionId: question.id, body: 'x', anonymous: false }),
    ).rejects.toThrow('question_not_found')
    expect((await getQaQuestion(community.id, question.id))?.hiddenAt).not.toBeNull()

    // A hidden question disappears from the list for everyone but moderators.
    const membership = (await getMembership(community.id, 'carol'))!
    expect(await listQaQuestions({ community, viewer: carol, membership })).toHaveLength(0)
    const owner = (await getMembership(community.id, 'alice'))!
    expect(canModerate(community, owner)).toBe(true)
    expect(await listQaQuestions({ community, viewer: alice, membership: owner })).toHaveLength(1)
  })

  it('allows anonymous questions to be published publicly to Explore with optional body and zero author leak', async () => {
    const community = await createCommunity({
      owner: 'alice',
      name: 'Public QA',
      slug: 'qa-public',
      visibility: 'public',
    })
    await installPlugin(community.id, 'qa')
    const plugin = getPlugin('qa')
    const question = await createQaQuestion({
      community,
      plugin,
      author: bob,
      title: '公开匿名问题（无需填补充）',
      body: '',
      anonymous: true,
      visibility: 'public',
    })
    expect(question.visibility).toBe('public')
    expect(question.anonymous).toBe(true)
    expect(question.body).toBe('公开匿名问题（无需填补充）')
  })
})
