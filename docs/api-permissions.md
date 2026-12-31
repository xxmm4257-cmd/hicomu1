# API 权限与用户身份

> 依据 `lib/auth.ts`、`lib/session.ts`、`lib/pat.ts`、`lib/users.ts`、`lib/visibility.ts`、
> `lib/content.ts`、`lib/plugin-api.ts`、`lib/program-access.ts` 及 `app/api/**` 各路由整理。
> 代码为准；新增/修改权限逻辑后请同步本文。

## 1. 总览：四层判定

一个 API 请求依次经过：

```
认证（你是谁） → 来源校验（CSRF） → 空间关系（你与该空间的关系） → 动作权限（角色/作者/插件声明）
```

| 层 | 回答的问题 | 数据来源 |
|---|---|---|
| 认证 | 当前用户是谁 | Session Cookie 或 PAT |
| 站点身份 `siteRole` | 是否站点级管理者 | `User.siteRole` |
| 空间关系 | 与目标空间是什么关系 | `Membership.role`（社区）/ `ownerUsername`（家）/ 好友表 |
| 动作权限 | 能否执行此操作 | 角色、是否作者、插件 `permissions` |

项目**没有全局中间件**（无 `middleware.ts` / `proxy.ts`），所有鉴权都在各路由 / lib 内显式完成。

## 2. 认证

### 2.1 Session Cookie（默认）
- Cookie 名 `hicomu_session`，值为 `base64url(payload).HMAC-SHA256`，payload = `{u: username, exp}`，有效期 30 天（`lib/auth.ts`）。
- 密钥 `SESSION_SECRET`；生产环境缺失直接抛错，开发环境随机生成。
- 属性：`HttpOnly; Path=/`，`SameSite=Lax`（跨站/iframe/`*.run.app` 时为 `None`），`Secure` 按实际协议（`x-forwarded-proto`）决定。
- 密码：scrypt + 16 字节随机盐，`timingSafeEqual` 比较。
- 每次通过 `userFromRequest` 还会 `touchLastSeen`。

### 2.2 PAT（个人访问令牌）
- 格式 `hicomu_pat_<48hex>`，仅存 SHA-256 哈希，明文只在创建时返回一次；每人最多 20 个，最长 365 天过期。
- 请求头 `Authorization: Bearer hicomu_pat_...`。
- **仅 Authoring API 和 MCP 接受**（`requireAuthorUser`）：`/api/authoring/*`、`/api/mcp`；其余路由只认 Cookie。
- PAT 继承其所属用户的全部身份，不做额外 scope 缩减。
- 令牌管理（`/api/me/tokens`）本身只能用 Cookie。

### 2.3 辅助函数

| 函数 | 位置 | 行为 |
|---|---|---|
| `userFromRequest` | session.ts | Cookie → `User \| null` |
| `requireUserFromRequest` | session.ts | 无用户则抛 `unauthorized`（路由映射为 401） |
| `requireAuthorUser` | pat.ts | Bearer PAT 优先，否则 Cookie；失败抛 `unauthorized` |
| `optionalUser` / `requireUser` | session.ts | 服务端页面用；`requireUser` 未登录跳转 `/communities` |
| `assertSameOrigin` | http.ts | 校验 `Origin` 与 `Host`/`x-forwarded-host`；缺失 Origin 放行（靠 SameSite=Lax 兜底）；测试环境跳过。失败 403 `forbidden_origin` |

所有**写操作**（POST/PATCH/DELETE）的 Cookie 路由基本都先调 `assertSameOrigin`。

### 2.4 注册与登录
- 注册（`/api/auth/register`）必须带**站点邀请码**（`consumeSiteInvite`，一次性）；新用户固定为 `siteRole: 'user'`，**请求体里的任何 `siteRole` 都被忽略**。
- 登录接受 HC号（`username`，不可变）或用户名（`displayName`，可改）；两者共用一个命名空间，不得互相重名。
- 登录失败限流见 `lib/login-attempts.ts`。

## 3. 用户身份模型

### 3.1 三套独立的身份

| 维度 | 类型 | 取值 | 作用域 |
|---|---|---|---|
| 站点角色 | `SiteRole` | `owner` / `admin` / `user` | 全站 |
| 社区角色 | `CommunityRole` | `owner` / `admin` / `builder` / `member` | 单个社区（`Membership`） |
| 家 | 无角色，仅 `ownerUsername` | 主人 / 好友 / 访客 | 单个家 |

二者**互不继承**：站点管理员不会自动成为任何社区的 owner/admin（`isProgramModerator` 注释明确了这一点）；社区 owner 也没有站点权力。

### 3.2 站点角色
- `owner`：唯一，站长。`admin`：由站长任命。`isSiteAdmin(user)` = owner 或 admin。
- 仅站长可通过 `POST /api/site/admins` 增减 admin（`setSiteRole`）；不能改 owner、不能改自己。
- 站长不可通过 API 变更，始终恰好一个。

### 3.3 社区角色
权限从低到高：`member < builder < admin < owner`。

| 角色 | 说明 |
|---|---|
| member | 普通成员，读写成员级内容、群聊、问答、评论等 |
| builder | 可改社区门户/外观、启用或配置**构建类**插件操作，不可审核、不可管成员 |
| admin | 内容审核、成员管理、邀请、入群申请、举报处理、插件开关、门户模块 |
| owner | admin 全部 + 转让所有权；离开前必须转让 |

- 角色变更 `PATCH /api/communities/[id]/members/[username]`：owner/admin 可设为 `admin|builder|member`；**不能改 owner**；转让所有权仅 owner（原 owner 降为 admin，`transferOwnership`）。
- owner 不可直接退出（`owner_must_transfer`）。

### 3.4 家（Home）
- 无成员表、无角色；`getMembership(home.id, …)` 恒为 `null`。
- 可见性 `self / friends / public`；`homeAccess` 返回 `owner / friend / public / none`；好友复用私聊关系表（`areFriends`）。
- 写操作与管理（插件、门户、媒体、内容排序、编辑）均要求 `viewer.username === home.ownerUsername`。
- 家的唯一审核者是主人（`canModerateSpace`）。

### 3.5 探索页（`kind: 'explore'`）
- 无成员、公开单例；**只有站点管理员**能编辑门户、插件、媒体、排序、写入数据。
- 例外：插件声明了 `visitor.write` 时，普通访客可写入互动/留言。

## 4. 空间可见性（读权限）

### 社区 `communityAccess`
| 可见性 | 成员 | 非成员 |
|---|---|---|
| `public` | member | 可浏览（public） |
| `unlisted` | member | 仅加入页（join-page） |
| `private` | member | 404（不泄露存在），带 `?invite=` 才显示加入卡 |

### 内容可见性 `ContentVisibility`
`author`（仅作者）< `members` < `public`。
- `canViewContent`：`author` 级别只有作者本人可见，**审核者也不例外**。
- `clampContentVisibility`：取 插件 `manifest.visibility.max` 与 社区上限（`contentCeiling`：公开社区→public，否则→members；探索页→public）的较小者；未知值降为 `members`（fail-closed）。

## 5. 路由权限矩阵

图例：✅ 允许；🔒 需要对应身份；— 不适用。「登录」= Cookie 会话。

### 5.1 公开 / 仅登录
| 路由 | 要求 |
|---|---|
| `POST /api/auth/login`, `/login/form`, `/register` | 无（注册需邀请码） |
| `GET /api/auth/me` | 可匿名（返回 null） |
| `POST /api/auth/logout` | 同源校验 |
| `GET /api/avatars/[file]` | 公开 |
| `GET /api/media/[spaceId]/[file]` | 按空间可见性（`communityAccess`/`homeAccess`），可匿名读取公开空间 |
| `GET /api/plugins/[id]/preview` | 可匿名；站点管理员可看更多 |
| `/api/prefs`, `/api/chat-prefs`, `/api/inbox`, `/api/notifications`, `/api/contacts`, `/api/friends`, `/api/my-invites`, `/api/join-lookup`, `/api/forward`, `/api/avatars`(POST) | 登录，仅操作自己的数据 |
| `/api/dm*`, `/api/dm-media/*` | 登录 + 必须是该会话参与者 |
| `/api/me/tokens` | 登录（仅 Cookie），仅本人的令牌 |
| `/api/me/plugins`, `/api/me/personal-plugins/*` | 登录，个人空间，仅本人 |
| `/api/studio/*`, `/api/plugins/[id]/fork` | 登录；插件/空间归属在 lib 内再校验 |
| `POST /api/communities`, `/api/homes` | 登录（创建自己的社区/家） |
| `GET /api/communities` | 登录，仅列出自己加入的 |

### 5.2 社区路由 `/api/communities/[id]/*`
所有路由先登录；非成员统一返回 `not_a_member`(403) 或 404（私有社区）。

| 路由 | member | builder | admin | owner | 备注 |
|---|---|---|---|---|---|
| `GET /[id]` | ✅ | ✅ | ✅ | ✅ | 非成员按 `communityAccess` |
| `PATCH /[id]`（设置） | — | ✅ | ✅ | ✅ | |
| `POST /join` | 任何登录用户 | | | | 按可见性 + 邀请码/加入插件（`attemptJoin`），错误码统一防枚举 |
| `POST /leave` | ✅ | ✅ | ✅ | ❌ | owner 先转让 |
| `GET /members` | ✅ | ✅ | ✅ | ✅ | |
| `PATCH /members/[username]` | — | — | ✅ | ✅ | 转让仅 owner；不能改 owner |
| `GET/PATCH /join-requests` | — | — | ✅ | ✅ | 非成员 404 |
| `/invites` | — | — | ✅ | ✅ | |
| `GET /template` | — | — | ✅ | ✅ | |
| `GET/PATCH /portal` | — | ✅ | ✅ | ✅ | |
| `PATCH /portal/modules/[moduleId]` | — | — | ✅ | ✅ | |
| `GET /plugins` | ✅ | ✅ | ✅ | ✅ | |
| `PATCH /plugins` | — | 仅构建类操作 | ✅ | ✅ | 切换加入机制等为 owner/admin |
| `PATCH /content-order` | — | — | ✅ | ✅ | |
| `GET /reports` / `PATCH /reports` | — | — | ✅ | ✅ | |
| `POST /reports`（举报） | ✅ | ✅ | ✅ | ✅ | 任何成员 |
| `GET/POST /content/[plugin]` | ✅ | ✅ | ✅ | ✅ | 写入再受插件 manifest 与可见性限制 |
| `PATCH/DELETE /content/[plugin]/[id]` | 仅自己的内容 | 同左 | 可审核（隐藏/恢复） | 同 admin | `canModerate` = owner/admin |
| `/chat` GET/POST/PATCH/DELETE | ✅ | ✅ | ✅ | ✅ | 只能撤回/编辑自己的消息 |
| `/blog/comments`, `/blog/likes`, `/qa/*` | ✅ | ✅ | ✅ | ✅ | 成员级；评论/回答按作者校验 |
| `POST /media` | ✅ | ✅ | ✅ | ✅ | |
| `POST /plugins/[pluginId]/call` | ✅ | ✅ | ✅ | ✅ | 再过插件权限（见 §6） |
| `/programs*`（小程序） | 见下 | | | | 统一走 `programsGate`：登录 + 成员 + 插件已启用 |

**小程序**：作者管理自己的程序；`isProgramModerator`（owner/admin）可审核（通过/驳回/隐藏/恢复）、查看待审核版本；站点管理员**不**自动成为审核者。

### 5.3 家路由 `/api/homes/[id]/*`
| 路由 | 主人 | 好友 | 访客 |
|---|---|---|---|
| `PATCH /[id]`、`portal`、`portal/modules/*`、`plugins`、`media`、`content-order`、`content/*/[id]` | ✅ | ❌ | ❌ |
| `GET/POST content/[plugin]`、`plugins/[pluginId]/call` | ✅ | 按 `homeAccess` 可读；写入需 `visitor.write` | 同左（`public`） |

### 5.4 站点管理员路由（`isSiteAdmin`，owner 或 admin）
| 路由 | 说明 |
|---|---|
| `/api/site-invites` | 注册邀请码（密钥，仅管理员） |
| `/api/announcement`（写） | 站点公告 |
| `/api/feedback`（管理操作） | 普通用户只能提交/看自己的，管理员可处理 |
| `/api/admin/unmask` | 揭开匿名作者**唯一入口**；先写审计再返回 |
| `/api/admin/discovery` | 社区推荐/屏蔽发现 |
| `/api/admin/plugins/[id]/review` | 公共插件库审核 |
| `/api/explore/*`（portal/plugins/media/content-order/写入） | 探索页管理 |
| `/api/plugins/[id]/manage` | 管理员可管理任意插件 |

仅站长（`owner`）：`/api/site/admins`（任命/撤销管理员）。

### 5.5 Authoring API / MCP（支持 PAT）
- `/api/authoring/*`、`/api/mcp`：`requireAuthorUser`。
- 可操作的空间：自己的家 + 自己是 **owner/admin/builder** 的社区；站点管理员额外可操作探索页（以 `admin` 视角列出）。
- 越过此范围的 deploy/回滚等被拒绝（`canAuthorInSpace`）。

### 5.6 插件库
`canManagePluginRecord(record, actor)`：
1. 站点管理员 → 允许；
2. 插件作者本人 → 允许；
3. 插件原空间中有创作权（owner/admin/builder）且发布层级非 `private` → 允许；
4. 否则 403。

发布层级 `private → space → site`；提交 `site` 需站点管理员审核。

## 6. 插件调用权限（`runPluginCall`）

iframe 插件**不能直接调用任何 API**，宿主只转发白名单方法，并且：
1. 目标空间与安装信息由 URL 解析，**不信任插件传入的任何 id**；
2. `viewer` 为当前登录用户；
3. 方法需要的 `Permission` 必须出现在插件 `manifest.permissions` 中，否则 403 `这个插件没有 X 权限`。

| Permission | 用途 |
|---|---|
| `members.read` / `members.admit` | 读成员 / 录取成员 |
| `content.read` / `content.write` / `media.write` | 内容与媒体 |
| `blog.read` / `qa.read` / `chat.read` / `chat.send` | 博客、问答、群聊 |
| `friends.read` / `dm.send` | 好友、私信 |
| `visitor.write` | 允许非主人/非管理员在家/探索页写入互动 |
| `nav.external` | 站内/外部跳转 |

此外：
- **写入者规则** `requireSpaceWriter`：家 → 仅主人；探索页 → 仅站点管理员；两者例外为 `visitor.write`。
- **敏感操作需人工确认**：`dm.send`、批量私信等必须携带宿主确认弹窗签发的一次性 action-gate token（`/api/plugins/action-gate`、`verifyAndConsumeActionGateToken`）；批量收件人有上限。
- 群聊读/发需为社区成员（`not_a_member` → 403）。
- 插件内的 `role` 字段由宿主按 membership / 主人 / 管理员推导后提供，插件不能自报。

## 7. 响应码约定

| 状态 | `error` | 含义 |
|---|---|---|
| 401 | `unauthorized` | 未登录 / PAT 无效 |
| 403 | `forbidden_origin` | Origin 不合法 |
| 403 | `forbidden` | 已登录但角色不足 |
| 403 | `not_a_member` | 非社区成员 |
| 403 | `invalid_invite` | 邀请码无效（刻意不区分缺失/过期） |
| 404 | `not_found` 等 | 资源不存在**或**无权可见（私有社区、他人 author 级内容、无权限帖子），避免泄露存在性 |
| 409 | `owner_must_transfer` / `cannot_change_owner` | 所有权相关冲突 |

## 8. 设计原则与注意点

1. **fail-closed**：未知可见性降级为 `members`；不确定就 404/403。
2. **身份不可由客户端声明**：`siteRole`、插件 `role`、目标空间均服务端推导。
3. **最小泄露**：私有社区对外 404；加入错误码统一；匿名作者仅 `unmask` 可揭，且先审计。
4. **站点权力 ≠ 社区权力**：站点管理员不自动审核他人社区/小程序（探索页和插件库除外）。
5. **审核者 ≠ 作者视图**：`author` 级内容连 owner/admin 也看不到。
6. **新增路由检查清单**：
   - 写操作是否 `assertSameOrigin`；
   - 是否 `requireUserFromRequest`（Authoring 类才用 `requireAuthorUser`）；
   - 先 `getCommunityById`/`getHomeById`，再 `getMembership`，最后判角色；
   - 非成员对私有空间返回 404；
   - 是否需要 `isSiteAdmin` 而非社区角色；
   - 需要审计的操作写 `appendCommunityAudit` / `appendSiteAudit`。

## 9. 已知观察

- 无集中式权限层：角色判断（`membership.role !== 'owner' && …`）在多个路由中重复，新增角色或调整规则时需逐个路由检查。可考虑抽取 `requireRole(membership, 'admin')` 之类 helper（`programsGate`、`canModerate` 已是良好范例）。
- PAT 没有 scope，等同用户完整身份（但仅在 Authoring/MCP 路由生效）。
- `GET /api/communities/[id]/members` 对所有成员可见全员列表（含角色、加入时间）。
