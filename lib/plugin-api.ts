import { loadMembers } from './communities'
import { getBlogPost, listBlogPosts } from './blog'
import { listQaQuestions } from './qa'
import { listChatMessagesPage, sendChatMessage } from './chat'
import { listFriendUsernames, sendDM } from './dm'
import { canViewContent } from './visibility'
import {
  ACTION_GATE_METHODS,
  MAX_DM_BATCH_RECIPIENTS,
  verifyAndConsumeActionGateToken,
} from './action-gate'
import { appendCommunityAudit, appendSiteAudit } from './audit'
import {
  createContent,
  hideContent,
  listContentView,
  loadContent,
  projectContent,
  updateContent,
} from './content'
import {
  clearPersonalPluginStore,
  clearPluginStore,
  getPersonalPluginValue,
  getPluginValue,
  personalPluginStoreUsage,
  pluginStoreUsage,
  removePersonalPluginValue,
  removePluginValue,
  setPersonalPluginValue,
  setPluginValue,
} from './plugin-store'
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
} from './plugin-mailbox'
import { isSiteAdmin, loadUsers } from './users'
import type {
  ContentVisibility,
  Membership,
  Permission,
  PluginInstall,
  PluginManifest,
  Space,
  User,
} from './types'

/**
 * Whitelisted host API for a community plugin. The iframe cannot call any of this
 * directly: the host component forwards one allowlisted method at a time, after checking
 * the iframe's window identity and the plugin's declared permissions. Every data access
 * is resolved from the URL + install, never from values the plugin supplies.
 */

export class PluginCallError extends Error {
  readonly status: number

  constructor(message: string, status = 400) {
    super(message)
    this.status = status
  }
}

export interface PluginCallContext {
  space: Space
  viewer: User
  /** Null inside a `kind: 'home'` space (homes have no membership table). */
  membership: Membership | null
  manifest: PluginManifest
  install: PluginInstall
  method: string
  params: Record<string, unknown>
  /** True when running in the user's personal global shell (`personal` scope). */
  personalMode?: boolean
}

function forbidden(message: string): never {
  throw new PluginCallError(message, 403)
}

function requirePermission(context: PluginCallContext, permission: Permission): void {
  if (!context.manifest.permissions.includes(permission)) {
    forbidden(`这个插件没有 ${permission} 权限`)
  }
}

function stringParam(params: Record<string, unknown>, key: string, max: number): string {
  const value = params[key]
  if (typeof value !== 'string' || value === '') throw new PluginCallError('参数不对')
  if ([...value].length > max) throw new PluginCallError('参数太长')
  return value
}

function optionalString(
  params: Record<string, unknown>,
  key: string,
  max: number,
): string | undefined {
  const value = params[key]
  if (value === undefined) return undefined
  if (typeof value !== 'string') throw new PluginCallError('参数不对')
  if ([...value].length > max) throw new PluginCallError('参数太长')
  return value
}

function optionalNumber(params: Record<string, unknown>, key: string): number | undefined {
  const value = params[key]
  if (value === undefined) return undefined
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new PluginCallError('参数不对')
  return value
}

function clampLimit(value: number | undefined): number {
  if (value === undefined) return 30
  return Math.max(1, Math.min(50, Math.floor(value)))
}

function visibilityParam(value: unknown): ContentVisibility {
  if (value === 'author' || value === 'members' || value === 'public') return value
  if (value === undefined) return 'members'
  throw new PluginCallError('可见性参数不对')
}

function errorMessage(error: unknown): string {
  const code = error instanceof Error ? error.message : ''
  if (code === 'empty_content') return '内容不能为空'
  if (code === 'content_too_long') return '内容太长'
  if (code === 'empty_title') return '标题不能为空'
  if (code === 'title_too_long') return '标题太长'
  if (code === 'too_many_media') return '图片太多'
  if (code === 'anonymous_not_supported') return '这一份不支持匿名'
  if (code === 'invalid_visibility') return '可见性参数不对'
  if (code === 'forbidden') return '没有权限'
  return '操作失败'
}

function requireSpaceWriter(context: PluginCallContext, allowVisitor = false): void {
  const visitorWriteAllowed =
    allowVisitor &&
    context.manifest.kind === 'community' &&
    context.manifest.permissions.includes('visitor.write')

  if (context.space.kind === 'home' && context.space.ownerUsername !== context.viewer.username) {
    if (visitorWriteAllowed) return
    forbidden('只有家的主人可以写入数据')
  }
  if (context.space.kind === 'explore' && !isSiteAdmin(context.viewer)) {
    if (visitorWriteAllowed) return
    forbidden('只有站点管理员可以写入探索页数据（若需访客留言/互动，请为插件开启「允许访客写入互动/留言」权限）')
  }
}

export async function runPluginCall(context: PluginCallContext): Promise<unknown> {
  const { params, manifest } = context

  switch (context.method) {
    case 'space.get':
      return {
        id: context.space.id,
        slug: context.space.slug,
        name: context.space.name,
        intro: context.space.intro,
        kind: context.space.kind,
        theme: context.space.theme,
      }

    case 'me.get':
      return {
        username: context.viewer.username,
        displayName: context.viewer.displayName,
        avatarColor: context.viewer.avatarColor,
        avatarImage: context.viewer.avatarImage ?? null,
        role:
          context.membership?.role ??
          (context.space.kind === 'home' && context.space.ownerUsername === context.viewer.username
            ? 'owner'
            : context.space.kind === 'explore' && isSiteAdmin(context.viewer)
              ? 'admin'
              : 'visitor'),
      }

    case 'ui.open': {
      if (!manifest.permissions.includes('nav.external')) {
        forbidden('插件未获得外部/站内跳转权限（nav.external）')
      }
      const rawUrl = typeof params.url === 'string' ? params.url.trim() : ''
      if (!rawUrl || rawUrl.length > 2048) throw new PluginCallError('链接格式无效')
      const isInternal = rawUrl.startsWith('/') && !rawUrl.startsWith('//')
      if (!isInternal) {
        let parsed: URL
        try {
          parsed = new URL(rawUrl)
        } catch {
          throw new PluginCallError('链接格式无效')
        }
        if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
          throw new PluginCallError('仅支持 http/https 或站内相对路径跳转')
        }
      }
      return { ok: true, url: rawUrl, internal: isInternal }
    }

    case 'config.get':
      return context.install.config

    case 'members.list': {
      requirePermission(context, 'members.read')
      if (context.space.kind === 'home') {
        const users = await loadUsers()
        const owner = users.find((u) => u.username === context.space.ownerUsername)
        return {
          members: owner
            ? [
                {
                  username: owner.username,
                  displayName: owner.displayName,
                  avatarColor: owner.avatarColor,
                  avatarImage: owner.avatarImage ?? null,
                  role: 'owner',
                },
              ]
            : [],
        }
      }
      const members = await loadMembers(context.space.id)
      const users = new Map((await loadUsers()).map((user) => [user.username, user] as const))
      return {
        members: members.slice(0, 500).map((member) => {
          const user = users.get(member.username)
          return {
            username: member.username,
            displayName: user?.displayName ?? member.username,
            avatarColor: user?.avatarColor ?? '#64748b',
            avatarImage: user?.avatarImage ?? null,
            role: member.role,
          }
        }),
      }
    }

    case 'store.get': {
      const key = stringParam(params, 'key', 64)
      try {
        if (context.personalMode || manifest.storage.scope === 'personal') {
          return await getPersonalPluginValue(context.viewer.username, manifest.id, key)
        }
        return await getPluginValue(context.space.id, manifest.id, key)
      } catch (error) {
        if ((error as Error).message === 'invalid_key') throw new Error('参数不对')
        throw error
      }
    }

    case 'store.set': {
      const isPersonal = context.personalMode || manifest.storage.scope === 'personal'
      if (!isPersonal) requireSpaceWriter(context, true)
      const key = stringParam(params, 'key', 64)
      const value = params.value
      if (typeof value !== 'string') throw new PluginCallError('参数不对')
      try {
        if (isPersonal) {
          return await setPersonalPluginValue({
            username: context.viewer.username,
            pluginId: manifest.id,
            key,
            value,
          })
        }
        return await setPluginValue({ spaceId: context.space.id, pluginId: manifest.id, key, value })
      } catch (error) {
        const code = (error as Error).message
        if (code === 'invalid_key') throw new PluginCallError('参数不对')
        if (code === 'store_quota') throw new PluginCallError('存储空间满了', 507)
        if (code === 'value_too_large') throw new PluginCallError('单个值太大', 413)
        throw new PluginCallError('存储失败')
      }
    }

    case 'store.remove': {
      const isPersonal = context.personalMode || manifest.storage.scope === 'personal'
      if (!isPersonal) requireSpaceWriter(context)
      const key = stringParam(params, 'key', 64)
      try {
        if (isPersonal) {
          return await removePersonalPluginValue(context.viewer.username, manifest.id, key)
        }
        return await removePluginValue(context.space.id, manifest.id, key)
      } catch (error) {
        if ((error as Error).message === 'invalid_key') throw new PluginCallError('参数不对')
        throw error
      }
    }

    case 'store.clear': {
      const isPersonal = context.personalMode || manifest.storage.scope === 'personal'
      if (!isPersonal) requireSpaceWriter(context)
      return isPersonal
        ? clearPersonalPluginStore(context.viewer.username, manifest.id)
        : clearPluginStore(context.space.id, manifest.id)
    }

    case 'store.usage':
      return context.personalMode || manifest.storage.scope === 'personal'
        ? personalPluginStoreUsage(context.viewer.username, manifest.id)
        : pluginStoreUsage(context.space.id, manifest.id)

    case 'content.list': {
      requirePermission(context, 'content.read')
      const before = optionalNumber(params, 'before')
      const parentId =
        params.parentId === null
          ? null
          : typeof params.parentId === 'string'
            ? params.parentId
            : undefined
      const users = new Map((await loadUsers()).map((user) => [user.username, user] as const))
      const items = await listContentView({
        community: context.space,
        pluginId: manifest.id,
        viewer: context.viewer,
        membership: context.membership,
        users,
        limit: clampLimit(optionalNumber(params, 'limit')),
        ...(before !== undefined ? { before } : {}),
        ...(parentId !== undefined ? { parentId } : {}),
        excludeHidden: true,
      })
      return { items }
    }

    case 'content.create': {
      requirePermission(context, 'content.write')
      requireSpaceWriter(context, true)
      const body = params.body
      if (typeof body !== 'string') throw new PluginCallError('参数不对')
      const title = optionalString(params, 'title', 120)
      const anonymous = params.anonymous === true
      try {
        const item = await createContent({
          community: context.space,
          plugin: manifest,
          author: context.viewer,
          body,
          media: [],
          anonymous,
          visibility: visibilityParam(params.visibility),
          ...(title !== undefined ? { title } : {}),
        })
        const users = new Map((await loadUsers()).map((user) => [user.username, user] as const))
        return await projectContent(item, context.viewer, context.space, context.membership, users)
      } catch (error) {
        throw new PluginCallError(errorMessage(error))
      }
    }

    case 'content.update': {
      requirePermission(context, 'content.write')
      requireSpaceWriter(context, true)
      const contentId = stringParam(params, 'id', 64)
      const item = (await loadContent(context.space.id, manifest.id)).find(
        (entry) => entry.id === contentId,
      )
      if (!item) throw new PluginCallError('找不到这条内容', 404)
      const body = typeof params.body === 'string' ? params.body : item.body
      const title = optionalString(params, 'title', 120)
      try {
        const updated = await updateContent({
          community: context.space,
          item,
          actor: context.viewer,
          body,
          plugin: manifest,
          ...(title !== undefined ? { title } : {}),
        })
        const users = new Map((await loadUsers()).map((user) => [user.username, user] as const))
        return await projectContent(updated, context.viewer, context.space, context.membership, users)
      } catch (error) {
        throw new PluginCallError(errorMessage(error))
      }
    }

    case 'content.delete': {
      requirePermission(context, 'content.write')
      requireSpaceWriter(context, true)
      const contentId = stringParam(params, 'id', 64)
      const item = (await loadContent(context.space.id, manifest.id)).find(
        (entry) => entry.id === contentId,
      )
      if (!item) throw new PluginCallError('找不到这条内容', 404)
      try {
        await hideContent({
          community: context.space,
          item,
          actor: context.viewer,
          membership: context.membership,
        })
      } catch (error) {
        throw new PluginCallError(errorMessage(error))
      }
      return { ok: true }
    }

    case 'blog.list': {
      requirePermission(context, 'blog.read')
      const before = optionalNumber(params, 'before')
      const author = optionalString(params, 'author', 32)
      const query = optionalString(params, 'query', 64)
      const items = await listBlogPosts({
        community: context.space,
        viewer: context.viewer,
        membership: context.membership,
        limit: clampLimit(optionalNumber(params, 'limit')),
        ...(before !== undefined ? { before } : {}),
        ...(author ? { author } : {}),
        ...(query ? { query } : {}),
        excludeHidden: true,
      })
      return { items }
    }

    case 'blog.get': {
      requirePermission(context, 'blog.read')
      const postId = stringParam(params, 'id', 64)
      const post = await getBlogPost(context.space.id, postId)
      if (!post || post.hiddenAt || post.parentId) throw new PluginCallError('找不到这篇文章', 404)
      if (!canViewContent(post, context.viewer)) {
        throw new PluginCallError('找不到这篇文章', 404)
      }
      const users = new Map((await loadUsers()).map((u) => [u.username, u] as const))
      const [view, comments] = await Promise.all([
        projectContent(post, context.viewer, context.space, context.membership, users),
        listContentView({
          community: context.space,
          pluginId: 'blog',
          viewer: context.viewer,
          membership: context.membership,
          users,
          parentId: postId,
          limit: 50,
          excludeHidden: true,
        }),
      ])
      return { post: view, comments }
    }

    case 'qa.list': {
      requirePermission(context, 'qa.read')
      const before = optionalNumber(params, 'before')
      const query = optionalString(params, 'query', 64)
      const items = await listQaQuestions({
        community: context.space,
        viewer: context.viewer,
        membership: context.membership,
        limit: clampLimit(optionalNumber(params, 'limit')),
        ...(before !== undefined ? { before } : {}),
        ...(query ? { query } : {}),
        excludeHidden: true,
      })
      return { items }
    }

    case 'qa.get': {
      requirePermission(context, 'qa.read')
      const questionId = stringParam(params, 'id', 64)
      const all = await loadContent(context.space.id, 'qa')
      const q = all.find((item) => item.id === questionId && !item.parentId && !item.hiddenAt)
      if (!q || !canViewContent(q, context.viewer)) {
        throw new PluginCallError('找不到这个问题', 404)
      }
      const users = new Map((await loadUsers()).map((u) => [u.username, u] as const))
      const [question, answers] = await Promise.all([
        projectContent(q, context.viewer, context.space, context.membership, users),
        listContentView({
          community: context.space,
          pluginId: 'qa',
          viewer: context.viewer,
          membership: context.membership,
          users,
          parentId: questionId,
          limit: 50,
          excludeHidden: true,
        }),
      ])
      return { question, answers }
    }

    case 'chat.list': {
      requirePermission(context, 'chat.read')
      if (context.space.kind !== 'community') {
        throw new PluginCallError('当前空间没有群聊', 400)
      }
      const beforeMessageId = optionalString(params, 'beforeMessageId', 64)
      try {
        const page = await listChatMessagesPage({
          spaceId: context.space.id,
          username: context.viewer.username,
          limit: clampLimit(optionalNumber(params, 'limit')),
          ...(beforeMessageId ? { beforeMessageId } : {}),
        })
        const users = new Map((await loadUsers()).map((u) => [u.username, u] as const))
        return {
          hasMore: page.hasMore,
          messages: page.messages.map((m) => {
            const u = users.get(m.from)
            return {
              id: m.id,
              from: m.from,
              fromName: u?.displayName ?? m.from,
              fromColor: u?.avatarColor ?? '#64748b',
              body: m.body,
              ts: m.ts,
            }
          }),
        }
      } catch (error) {
        const code = (error as Error).message
        if (code === 'not_a_member') forbidden('只有社区成员可以读取群聊')
        if (code === 'message_not_found') throw new PluginCallError('消息不存在', 404)
        throw new PluginCallError('读取群聊失败')
      }
    }

    case 'friends.list': {
      requirePermission(context, 'friends.read')
      const usernames = await listFriendUsernames(context.viewer.username)
      const users = new Map((await loadUsers()).map((u) => [u.username, u] as const))
      return {
        friends: usernames.slice(0, 500).map((uname) => {
          const u = users.get(uname)
          return {
            username: uname,
            displayName: u?.displayName ?? uname,
            avatarColor: u?.avatarColor ?? '#64748b',
            avatarImage: u?.avatarImage ?? null,
          }
        }),
      }
    }

    case 'chat.send': {
      requirePermission(context, 'chat.send')
      if (context.space.kind !== 'community') {
        throw new PluginCallError('当前空间没有群聊', 400)
      }
      const token = typeof params._actionToken === 'string' ? params._actionToken : ''
      if (
        !token ||
        !verifyAndConsumeActionGateToken({
          token,
          actor: context.viewer.username,
          spaceId: context.space.id,
          pluginId: manifest.id,
          method: context.method,
          params,
        })
      ) {
        forbidden('此操作需要你在宿主确认弹窗中手动确认')
      }
      const body = stringParam(params, 'body', 4000)
      const rawCard =
        typeof params.card === 'object' && params.card !== null && !Array.isArray(params.card)
          ? (params.card as Record<string, unknown>)
          : null
      const card =
        rawCard && typeof rawCard.title === 'string' && rawCard.title.trim()
          ? {
              pluginId: manifest.id,
              title: rawCard.title.trim().slice(0, 80),
              summary: typeof rawCard.summary === 'string' ? rawCard.summary.trim().slice(0, 300) : '',
            }
          : undefined
      try {
        const msg = await sendChatMessage({
          spaceId: context.space.id,
          username: context.viewer.username,
          body,
          ...(card ? { card } : {}),
        })
        await appendCommunityAudit(context.space.id, {
          actor: context.viewer.username,
          action: 'plugin.chat_send',
          targetType: 'plugin',
          targetId: manifest.id,
          meta: { messageId: msg.id },
        })
        return { ok: true, message: msg }
      } catch (error) {
        const code = (error as Error).message
        if (code === 'not_a_member') forbidden('只有社区成员可以发群聊消息')
        if (code === 'empty_message') throw new PluginCallError('消息内容不能为空')
        if (code === 'message_too_long') throw new PluginCallError('消息太长')
        throw new PluginCallError('发送群聊消息失败')
      }
    }

    case 'dm.send': {
      requirePermission(context, 'dm.send')
      const token = typeof params._actionToken === 'string' ? params._actionToken : ''
      if (
        !token ||
        !verifyAndConsumeActionGateToken({
          token,
          actor: context.viewer.username,
          spaceId: context.space.id,
          pluginId: manifest.id,
          method: context.method,
          params,
        })
      ) {
        forbidden('发送私信需要你在宿主确认弹窗中手动确认')
      }
      const body = stringParam(params, 'body', 4000)
      const rawTo = Array.isArray(params.to)
        ? params.to.filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
        : typeof params.to === 'string' && params.to.trim()
          ? [params.to.trim()]
          : []
      const recipients = [...new Set(rawTo.map((u) => u.trim()))]
      if (recipients.length === 0) throw new PluginCallError('请指定至少一位接收人')
      if (recipients.length > MAX_DM_BATCH_RECIPIENTS) {
        throw new PluginCallError(`单次最多发送给 ${MAX_DM_BATCH_RECIPIENTS} 位用户`)
      }

      const sent: Array<{ to: string; messageId: string }> = []
      const failed: Array<{ to: string; reason: string }> = []
      for (const to of recipients) {
        try {
          const msg = await sendDM({
            from: context.viewer.username,
            to,
            body,
            ...(context.space.kind === 'community' ? { originSpaceId: context.space.id } : {}),
          })
          sent.push({ to, messageId: msg.id })
        } catch (err) {
          const code = (err as Error).message
          failed.push({
            to,
            reason:
              code === 'dm_not_allowed'
                ? '非私友且无共同社区'
                : code === 'user_not_found'
                  ? '用户不存在'
                  : code === 'cannot_dm_self'
                    ? '不能发给自己'
                    : '发送失败',
          })
        }
      }
      await appendSiteAudit({
        actor: context.viewer.username,
        action: 'plugin.dm_send',
        targetType: 'plugin',
        targetId: manifest.id,
        meta: { sentCount: sent.length, failedCount: failed.length, spaceId: context.space.id },
      })
      return { ok: sent.length > 0, sent, failed }
    }

    case 'mailbox.send': {
      requirePermission(context, 'mailbox.anon')
      if (context.space.kind !== 'community' || !context.membership) {
        forbidden('匿名信箱仅限社区成员在社区内使用')
      }
      const modeRaw = typeof params.mode === 'string' ? params.mode : 'random1'
      if (modeRaw !== 'random1' && modeRaw !== 'randomN' && modeRaw !== 'pick') {
        throw new PluginCallError('寄送模式不对')
      }
      const body = stringParam(params, 'body', MAILBOX_BODY_MAX)
      const to = Array.isArray(params.to)
        ? params.to.filter((u): u is string => typeof u === 'string' && u.trim().length > 0).map((u) => u.trim())
        : undefined
      const count = typeof params.count === 'number' && Number.isFinite(params.count) ? params.count : undefined
      const members = await loadMembers(context.space.id)
      try {
        return await sendAnonymousLetters({
          spaceId: context.space.id,
          pluginId: manifest.id,
          sender: context.viewer.username,
          mode: modeRaw,
          to,
          count,
          body,
          paper: params.paper,
          communityMemberUsernames: members.map((m) => m.username),
        })
      } catch (error) {
        const code = (error as Error).message
        if (code === 'empty_body') throw new PluginCallError('信件内容不能为空')
        if (code === 'body_too_long') throw new PluginCallError(`信件内容不能超过 ${MAILBOX_BODY_MAX} 字`)
        if (code === 'no_recipients') throw new PluginCallError('当前没有可寄送的其他社区成员')
        if (code === 'too_many_recipients') throw new PluginCallError('单次群发人数超过上限')
        throw new PluginCallError('寄出匿名信失败')
      }
    }

    case 'mailbox.list': {
      requirePermission(context, 'mailbox.anon')
      if (context.space.kind !== 'community' || !context.membership) {
        forbidden('匿名信箱仅限社区成员在社区内使用')
      }
      const boxRaw = typeof params.box === 'string' ? params.box : 'all'
      const box = boxRaw === 'inbox' || boxRaw === 'sent' ? boxRaw : 'all'
      return listAnonymousThreads({
        spaceId: context.space.id,
        pluginId: manifest.id,
        viewer: context.viewer.username,
        box,
      })
    }

    case 'mailbox.get': {
      requirePermission(context, 'mailbox.anon')
      if (context.space.kind !== 'community' || !context.membership) {
        forbidden('匿名信箱仅限社区成员在社区内使用')
      }
      const threadId = stringParam(params, 'threadId', 64)
      const markRead = params.markRead === true
      try {
        return await getAnonymousThread({
          spaceId: context.space.id,
          pluginId: manifest.id,
          viewer: context.viewer.username,
          threadId,
          markRead,
        })
      } catch (error) {
        if ((error as Error).message === 'not_found') throw new PluginCallError('信件不存在或无权查看', 404)
        throw new PluginCallError('读取信件失败')
      }
    }

    case 'mailbox.reply': {
      requirePermission(context, 'mailbox.anon')
      if (context.space.kind !== 'community' || !context.membership) {
        forbidden('匿名信箱仅限社区成员在社区内使用')
      }
      const threadId = stringParam(params, 'threadId', 64)
      const body = stringParam(params, 'body', MAILBOX_BODY_MAX)
      try {
        return await replyAnonymousThread({
          spaceId: context.space.id,
          pluginId: manifest.id,
          viewer: context.viewer.username,
          threadId,
          body,
          paper: params.paper,
        })
      } catch (error) {
        const code = (error as Error).message
        if (code === 'not_found') throw new PluginCallError('信件不存在或无权回信', 404)
        if (code === 'empty_body') throw new PluginCallError('回信内容不能为空')
        if (code === 'body_too_long') throw new PluginCallError(`回信内容不能超过 ${MAILBOX_BODY_MAX} 字`)
        if (code === 'thread_full') throw new PluginCallError('该匿名对话消息条数已达上限')
        throw new PluginCallError('回信失败')
      }
    }

    case 'mailbox.recall': {
      requirePermission(context, 'mailbox.anon')
      if (context.space.kind !== 'community' || !context.membership) {
        forbidden('匿名信箱仅限社区成员在社区内使用')
      }
      const threadId = stringParam(params, 'threadId', 64)
      const messageId = stringParam(params, 'messageId', 64)
      try {
        return await recallAnonymousMessage({
          spaceId: context.space.id,
          pluginId: manifest.id,
          viewer: context.viewer.username,
          threadId,
          messageId,
        })
      } catch (error) {
        const code = (error as Error).message
        if (code === 'not_found') throw new PluginCallError('消息不存在', 404)
        if (code === 'forbidden_recall') forbidden('只能撤回自己发出的信件')
        throw new PluginCallError('撤回失败')
      }
    }

    case 'mailbox.hide': {
      requirePermission(context, 'mailbox.anon')
      if (context.space.kind !== 'community' || !context.membership) {
        forbidden('匿名信箱仅限社区成员在社区内使用')
      }
      const threadId = stringParam(params, 'threadId', 64)
      try {
        return await hideAnonymousThread({
          spaceId: context.space.id,
          pluginId: manifest.id,
          viewer: context.viewer.username,
          threadId,
        })
      } catch (error) {
        if ((error as Error).message === 'not_found') throw new PluginCallError('信件不存在', 404)
        throw new PluginCallError('移除失败')
      }
    }

    case 'mailbox.unread': {
      requirePermission(context, 'mailbox.anon')
      if (context.space.kind !== 'community' || !context.membership) {
        return { unreadCount: 0 }
      }
      const unreadCount = await getAnonymousUnreadCount({
        spaceId: context.space.id,
        pluginId: manifest.id,
        viewer: context.viewer.username,
      })
      return { unreadCount }
    }

    case 'mailbox.papers.list': {
      requirePermission(context, 'mailbox.anon')
      if (context.space.kind !== 'community' || !context.membership) {
        forbidden('匿名信箱仅限社区成员在社区内使用')
      }
      const papers = await getCustomPapers({
        spaceId: context.space.id,
        pluginId: manifest.id,
        viewer: context.viewer.username,
      })
      return { papers }
    }

    case 'mailbox.papers.save': {
      requirePermission(context, 'mailbox.anon')
      if (context.space.kind !== 'community' || !context.membership) {
        forbidden('匿名信箱仅限社区成员在社区内使用')
      }
      const rawPapers = Array.isArray(params.papers) ? params.papers : []
      const papers = await saveCustomPapers({
        spaceId: context.space.id,
        pluginId: manifest.id,
        viewer: context.viewer.username,
        papers: rawPapers,
      })
      return { papers }
    }

    default:
      throw new PluginCallError('不认识这个接口', 404)
  }
}
