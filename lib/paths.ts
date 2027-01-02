import path from 'node:path'

export function dataDir(): string {
  return process.env.HICOMU_DATA_DIR ?? path.join(process.cwd(), 'data')
}

export const p = {
  users: () => path.join(dataDir(), 'users.json'),
  /** One site-wide announcement (popup). */
  announcement: () => path.join(dataDir(), 'announcement.json'),
  siteInvites: () => path.join(dataDir(), 'site-invites.json'),
  loginAttempts: () => path.join(dataDir(), 'login-attempts.jsonl'),
  /** One index for every Space (communities and homes). */
  spaces: () => path.join(dataDir(), 'spaces.json'),
  /** Which community-kind spaces a user belongs to. Homes are not "joined". */
  userCommunities: () => path.join(dataDir(), 'user-communities.json'),
  spaceInvites: () => path.join(dataDir(), 'space-invites.json'),
  joinRequests: () => path.join(dataDir(), 'join-requests.json'),
  dmIndex: () => path.join(dataDir(), 'dm-index.json'),
  dmRelations: () => path.join(dataDir(), 'dm-relations.json'),
  anonDmIndex: () => path.join(dataDir(), 'anon-dm-index.json'),
  anonDmThread: (threadId: string) => path.join(dataDir(), 'anon-dm', `${threadId}.jsonl`),
  prefs: () => path.join(dataDir(), 'prefs.json'),
  chatPrefs: () => path.join(dataDir(), 'chat-prefs.json'),
  reports: () => path.join(dataDir(), 'reports.json'),
  siteAudit: () => path.join(dataDir(), 'site-audit.jsonl'),
  spaceDir: (spaceId: string) => path.join(dataDir(), 'spaces', spaceId),
  spaceManifest: (spaceId: string) => path.join(dataDir(), 'spaces', spaceId, 'manifest.json'),
  spaceMembers: (spaceId: string) => path.join(dataDir(), 'spaces', spaceId, 'members.json'),
  spaceContent: (spaceId: string, pluginId: string) =>
    path.join(dataDir(), 'spaces', spaceId, 'content', `${pluginId}.jsonl`),
  chatMessages: (spaceId: string) => path.join(dataDir(), 'spaces', spaceId, 'chat.jsonl'),
  spaceMedia: (spaceId: string) => path.join(dataDir(), 'spaces', spaceId, 'media'),
  /** Mini-program plugin: entries, per-user storage and per-program shared storage. */
  spacePrograms: (spaceId: string) => path.join(dataDir(), 'spaces', spaceId, 'programs.json'),
  spaceProgramData: (spaceId: string) => path.join(dataDir(), 'spaces', spaceId, 'program-data.json'),
  spaceProgramShared: (spaceId: string) => path.join(dataDir(), 'spaces', spaceId, 'program-shared.json'),
  /** Blog likes + personal follows (comments live in the blog content log). */
  spaceBlogSocial: (spaceId: string) => path.join(dataDir(), 'spaces', spaceId, 'blog-social.json'),
  /** Blog inline margin annotations, one file per post. */
  spaceBlogAnnotations: (spaceId: string, postId: string) =>
    path.join(dataDir(), 'spaces', spaceId, 'blog-annotations', `${postId}.json`),
  /** Q&A personal follows and the per-user seen watermark. */
  spaceQaSocial: (spaceId: string) => path.join(dataDir(), 'spaces', spaceId, 'qa-social.json'),
  /** Q&A preset-option light polls per space. */
  spaceQaPolls: (spaceId: string) => path.join(dataDir(), 'spaces', spaceId, 'qa-polls.json'),
  /** Explore title-page editable "今日一句". */
  exploreDailyQuote: () => path.join(dataDir(), 'explore-daily-quote.json'),
  /** Explore colophon anonymous handwritten guestbook. */
  exploreGuestbook: () => path.join(dataDir(), 'explore-guestbook.json'),
  spaceAudit: (spaceId: string) => path.join(dataDir(), 'spaces', spaceId, 'audit.jsonl'),
  /** One KV namespace per space × community plugin (quota enforced by lib/plugin-store). */
  spacePluginStore: (spaceId: string, pluginId: string) =>
    path.join(dataDir(), 'spaces', spaceId, 'plugin-data', `${pluginId}.json`),
  /** Server-side isolated anonymous mailbox per space × community plugin. */
  spacePluginMailbox: (spaceId: string, pluginId: string) =>
    path.join(dataDir(), 'spaces', spaceId, 'plugin-mailbox', `${pluginId}.json`),
  /** Site plugin library: submissions, approved versions and their code packages. */
  pluginRegistry: () => path.join(dataDir(), 'plugins', 'registry.json'),
  pluginPackage: (pluginId: string, version: string) =>
    path.join(dataDir(), 'plugins', 'packages', pluginId, `${version}.html`),
  /** Personal Access Tokens (hashed) for Authoring API & MCP Server. */
  pats: () => path.join(dataDir(), 'pats.json'),
  /** Personal global plugin mounts (shell-dock & shell-tab) and per-user KV store. */
  personalPlugins: (username: string) => path.join(dataDir(), 'personal', username, 'plugins.json'),
  personalPluginStore: (username: string, pluginId: string) =>
    path.join(dataDir(), 'personal', username, 'plugin-data', `${pluginId}.json`),
  /** Per-user notification center feed (blog likes, comments, etc.). */
  userNotifications: (username: string) => path.join(dataDir(), 'personal', username, 'notifications.json'),
  /** Per-user echo events (notes, deep stay, revisit, late night, star echo). */
  userEchoEvents: (username: string) => path.join(dataDir(), 'personal', username, 'echo-events.json'),
  /** Aggregate companion stay totals (no raw visit logs). */
  stayTotals: () => path.join(dataDir(), 'stay-totals.json'),
  /** Server-only anti-spam & revisit cooldown state (never exposed to clients). */
  stayVisitStates: () => path.join(dataDir(), 'stay-visit-states.json'),
  /** Site-wide origami star box ("折星星"). */
  stars: () => path.join(dataDir(), 'stars.json'),
  /** Site-wide ephemeral temp channel tag pool and last-round ember tags (no chat logs). */
  tempChannel: () => path.join(dataDir(), 'temp-channel.json'),
  dmThread: (threadId: string) => path.join(dataDir(), 'dm', `${threadId}.jsonl`),
  dmMedia: (threadId: string) => path.join(dataDir(), 'dm-media', threadId),
  /** Global profile avatars (not tied to a Space). */
  avatars: () => path.join(dataDir(), 'avatars'),
  /** User feedback & contact submissions visible to site admins. */
  siteFeedback: () => path.join(dataDir(), 'feedback.json'),
  /** Structured JSONL execution log for automated governance tasks (owner-only). */
  governanceLog: () => path.join(dataDir(), 'governance.jsonl'),
}
