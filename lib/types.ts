/** The site owner (站长) is unique; admins may be promoted/demoted by the owner. */
export type SiteRole = 'owner' | 'admin' | 'user'
export type CommunityRole = 'owner' | 'admin' | 'builder' | 'member'
export type CommunityVisibility = 'private' | 'unlisted' | 'public'
/** Homes use their own three-level visibility; `friends` reuses the DM relation table. */
export type HomeVisibility = 'self' | 'friends' | 'public'
export type SpaceKind = 'community' | 'home' | 'explore'
/** `Space` is the technical container; the union is narrowed by `kind`. */
export type SpaceVisibility = CommunityVisibility | HomeVisibility
/** Blog index display: the default card list or HC's dense full-width three-column grid. */
export type HomeStyle = 'standard' | 'hc'
export type ContentVisibility = 'author' | 'members' | 'public'
export type PrefTheme = 'system' | 'light' | 'dark'
export type PrefDensity = 'comfortable' | 'compact'

export interface Theme {
  primary: string
  bg: string
  surface: string
  text: string
  radius: number
}

export interface User {
  /** HC号: the immutable, unique account id. Login accepts this or displayName. */
  username: string
  /** 用户名: the editable, globally unique display name. */
  displayName: string
  avatarColor: string
  /** Our own `/api/avatars/<file>` URL, or null for the colour+initial fallback. */
  avatarImage?: string | null
  /** User-defined personal tags surfaced in semi-anonymous contexts (roaming, mailbox). */
  tags?: string[]
  /** Legacy HC login names kept working after a migration renamed the HC号. */
  loginAliases?: string[]
  passwordHash: string
  passwordSalt: string
  siteRole: SiteRole
  createdAt: number
  lastSeenAt: number
}

export interface PublicUser {
  username: string
  displayName: string
  avatarColor: string
  avatarImage: string | null
  tags: string[]
  siteRole: SiteRole
}

export interface Space {
  id: string
  /**
   * Communities have a membership table and join plugins; homes have neither. The site
   * explore space is a memberless, public singleton that site admins arrange.
   */
  kind: SpaceKind
  slug: string
  name: string
  intro: string
  cover: string | null
  /** Community logo, uploaded through its own media route; null uses the theme colour. */
  avatarImage?: string | null
  ownerUsername: string
  visibility: SpaceVisibility
  templateId: string
  theme: Theme
  /** Communities only; homes always use the standard blog list. */
  homeStyle?: HomeStyle
  /** Opt-in flag for public communities to appear in discovery / explore showcases. */
  discoverable?: boolean
  /** Site-admin recommendation timestamp; featured communities surface first in discovery. */
  featuredAt?: number | null
  /** Site-admin discovery suppression timestamp (keeps community public, hides from discovery). */
  discoveryBlockedAt?: number | null
  createdAt: number
  hiddenAt: number | null
}

export interface Membership {
  spaceId: string
  username: string
  role: CommunityRole
  joinedAt: number
}

export interface PluginInstall {
  id: string
  version: string
  enabled: boolean
  config: Record<string, unknown>
  /**
   * When true, automatically follow newly approved versions instead of staying pinned
   * to `version`. Omitted on legacy installs so existing spaces keep their pinned version
   * until explicitly upgraded. New installs default to `true`.
   */
  autoUpdate?: boolean
}

export type PortalPreset = 'entry' | 'stream' | 'grid' | 'hc'
/** A module instance's render shape. `header`, `chat` and `text` are single-purpose. */
export type PortalModuleMode =
  | 'entry'
  | 'stream'
  | 'widget'
  | 'header'
  | 'chat'
  | 'text'
  | 'image'
  | 'music'
  | 'explore'

/**
 * One placement on a space home. The same plugin may appear many times; `id` identifies
 * the instance (not the plugin), so text, title, order and personal hiding are per block.
 */
export interface PortalModule {
  /** Stable instance id, generated when the module is added. */
  id: string
  pluginId: string
  mode: PortalModuleMode
  /** Section/block heading; defaults to the plugin name when empty. */
  title?: string
  /** How many items an embedded stream shows. Ignored by non-stream modes. */
  limit: number
  /** Per-instance config (text block text/style, header style, stream layout). */
  config: Record<string, unknown>
}

/** Space-level full-bleed backdrop layer (e.g. Three.js scene, animated shader, custom visual). */
export interface SpaceBackdropConfig {
  pluginId: string
  enabled: boolean
  interactive?: boolean
  /** Which visitor theme modes show this backdrop: all (default), dark only, or light only. */
  themeMode?: 'all' | 'dark' | 'light'
  config?: Record<string, unknown>
}

/** Space-level floating overlay or easter-egg trigger (e.g. Mario mini-game, music widget). */
export interface SpaceOverlayConfig {
  id: string
  pluginId: string
  enabled: boolean
  trigger?: 'always' | 'hotkey' | 'button'
  hotkey?: string
  label?: string
  config?: Record<string, unknown>
}

/** Space-level deep theme skin overrides applied on top of `--hc-*` design tokens. */
export interface SpaceSkinConfig {
  bgImage?: string | null
  bgGradient?: string | null
  /** Optional dark-mode companion background so communities adapt cleanly to visitor dark mode. */
  bgImageDark?: string | null
  bgGradientDark?: string | null
  surfaceOpacity?: number | null
  blurPx?: number | null
  fontFamily?: string | null
  radius?: number | null
  /** Optional primary accent override (`--hc-primary`). */
  primary?: string | null
  /** Optional allowlisted `--hc-*` CSS variable overrides for light/default mode. */
  customVars?: Record<string, string> | null
  /** Optional allowlisted `--hc-*` CSS variable overrides for dark mode. */
  customVarsDark?: Record<string, string> | null
  /** Explicit or auto-inferred readability tone for global "入乡随俗" harmonization. */
  tone?: 'auto' | 'light' | 'dark' | null
  /** Optional shell navigation chrome layout when this skin is active (`topbar` hides the left rail). */
  chromeLayout?: 'sidebar' | 'topbar' | null
  /** Optional frameless hero styling for the space header over full-bleed backdrops. */
  heroMode?: boolean | null
  pluginId?: string | null
}

/**
 * Owner-configured space home. The ordered `modules` list is authoritative; `preset` is
 * only the starter that seeded it (or a legacy label). Manifests before M2.6 have only
 * `layout: string[]`, read as one entry module per plugin. `layout` stays in sync for
 * templates and older readers.
 */
export type PortalContentAlign = 'top' | 'center'
/**
 * Desktop ↔ mobile layout synchronization mode:
 * - `linked`: desktop edits automatically fit mobile; editing mobile auto-unlocks.
 * - `content`: re-locked after mobile tweaks; module additions/removals sync without overwriting mobile geometry.
 * - `independent`: desktop and mobile layouts are edited independently.
 */
export type PortalLayoutSync = 'linked' | 'content' | 'independent'

export interface PortalConfig {
  preset?: PortalPreset
  modules: PortalModule[]
  layouts?: PortalLayouts
  /** Visitor-facing selection, independent of any saved grid. */
  publishedLayout?: PortalPublication
  legacySnapshot?: PortalLegacySnapshot
  /** Desktop ↔ mobile sync lock state (defaults to 'linked'). */
  layoutSync?: PortalLayoutSync
  /** Page vertical/horizontal concentration mode: default top-aligned or centered in viewport. */
  contentAlign?: PortalContentAlign
  /** Optional space backdrop layer (Phase A). */
  backdrop?: SpaceBackdropConfig | null
  /** Optional floating overlays / easter-eggs (Phase A). */
  overlays?: SpaceOverlayConfig[]
  /** Optional deep theme skin variables (Phase A). */
  skin?: SpaceSkinConfig | null
}

export type PortalPublication = 'legacy' | 'grid'
export interface PortalLegacySnapshot {
  source: 'pre_grid' | 'compatibility'
  moduleIds: string[]
}

export type PortalDevice = 'desktop' | 'mobile'

export interface PortalPlacement {
  moduleId: string
  x: number
  y: number
  w: number
  h: number
  presentation?: 'entry'
}

export type PortalLayouts = Record<PortalDevice, PortalPlacement[]>

export interface SpaceManifest {
  plugins: PluginInstall[]
  layout: string[]
  visibility: SpaceVisibility
  theme: Theme
  /**
   * The join plugin this space currently uses. Optional for manifests written before M2;
   * when absent (or pointing at a disabled/unknown install) the host falls back to the
   * first enabled plugin with a `join` surface.
   */
  joinPluginId?: string
  /** Space home module list; absent means "derive the legacy entry list from layout". */
  portal?: PortalConfig
  /** Optional manual item ordering per plugin (applied before default chronological sort). */
  contentOrder?: Partial<Record<'blog' | 'qa' | 'programs', string[]>>
}

export type Permission =
  | 'members.read'
  | 'content.read'
  | 'content.write'
  | 'media.write'
  | 'members.admit'
  | 'blog.read'
  | 'qa.read'
  | 'chat.read'
  | 'friends.read'
  | 'chat.send'
  | 'dm.send'
  | 'mailbox.anon'
  | 'visitor.write'
  | 'nav.external'

export type PluginScope = 'home' | 'community' | 'personal' | 'both'

export type PluginPublishTier = 'private' | 'space' | 'site'

export type PluginLibId = 'three' | 'chart' | 'marked' | 'matter' | 'confetti'

export type ConfigFieldType =
  | 'string'
  | 'textarea'
  | 'number'
  | 'boolean'
  | 'color'
  | 'select'
  | 'image'
  | 'audio'
  | 'url'

export interface ConfigFieldSchema {
  type: ConfigFieldType
  label: string
  description?: string
  default?: unknown
  min?: number
  max?: number
  step?: number
  options?: Array<{ label: string; value: string }>
  group?: string
}

export interface PluginConfigSchema {
  type: 'object'
  properties: Record<string, ConfigFieldSchema>
}

export type PluginSurface =
  | { type: 'nav'; label: string; route: string }
  | { type: 'home-module'; slot: 'main'; size: 'sm' | 'md' | 'full' }
  | { type: 'home-widget'; defaultHeight?: number }
  | { type: 'space-backdrop'; interactive?: boolean }
  | { type: 'space-overlay'; trigger?: 'always' | 'hotkey' | 'button'; hotkey?: string; label?: string }
  | { type: 'theme-skin' }
  | { type: 'shell-tab'; label: string }
  | { type: 'shell-dock'; label?: string; defaultHeight?: number }
  | { type: 'chat-tool'; label: string }
  | { type: 'chat-card' }
  | { type: 'content-addon'; target?: 'blog' | 'qa' | 'both'; position?: 'top' | 'bottom' }
  | { type: 'join' }
  | { type: 'settings' }

export interface PluginManifest {
  id: string
  name: string
  version: string
  author: string
  kind: 'official' | 'community'
  icon: string
  description: string
  surfaces: PluginSurface[]
  permissions: Permission[]
  storage: { scope: 'community' | 'personal'; quotaBytes: number }
  configSchema: Record<string, unknown>
  visibility: { default: ContentVisibility; max: ContentVisibility }
  supportsAnonymous: boolean
  core: boolean
  /** Where this plugin can be installed; defaults to 'both' for new plugins, 'community' for legacy. */
  scope?: PluginScope
  /** Host-bundled runtime libraries injected locally from `public/plugin-libs/`. */
  libs?: PluginLibId[]
  /** Allowlisted external iframe embed domains (e.g. music players). */
  embedDomains?: string[]
}

/** Review state of one submitted version. Approved versions may later be superseded. */
export type PluginVersionStatus = 'pending' | 'approved' | 'rejected'

export interface CommunityPluginVersion {
  version: string
  status: PluginVersionStatus
  submittedAt: number
  reviewedAt?: number
  reviewedBy?: string
  /** Reviewer's note on rejection, or author's snapshot note. */
  note?: string
  /**
   * For `publishTier === 'site'` plugins: `false` marks an instant origin-space edit that
   * has not yet passed site review, so the public library keeps serving the last reviewed version.
   * Absent on legacy M4 records (treated as site-approved when status === 'approved').
   */
  siteApproved?: boolean
}

export interface PluginForkOrigin {
  pluginId: string
  version: string
  authorUsername: string
  name: string
}

/**
 * One authored plugin in the registry. Legacy M4 records default to `publishTier: 'site'`
 * (requiring site admin review). New space/private plugins live in the same registry so
 * homes and communities can author, iterate, rollback and deploy instantly while sharing
 * the same sandbox & manifest format.
 */
export interface CommunityPluginRecord {
  id: string
  originSpaceId: string
  originSpaceKind?: SpaceKind
  authorUsername: string
  createdAt: number
  /** 'private' (author-only), 'space' (instant in origin space), 'site' (site-wide library). */
  publishTier?: PluginPublishTier
  manifest: Omit<PluginManifest, 'version'>
  versions: CommunityPluginVersion[]
  delistedAt?: number | null
  forkedFrom?: PluginForkOrigin
}

export type DriftBottleMode = 'none' | 'named' | 'anonymous'

export interface Content {
  id: string
  spaceId: string
  pluginId: string
  authorUsername: string
  anonymous: boolean
  visibility: ContentVisibility
  body: string
  media: string[]
  createdAt: number
  editedAt: number | null
  hiddenAt: number | null
  /** Who hid it. Lets an author re-show a placement they hid themselves, but not one a
   *  moderator hid. Null for legacy events that did not record the actor. */
  hiddenBy?: string | null
  /** Same blog published in several spaces: all copies share the original's id. */
  originalId?: string
  /** Placement-local copies of media: source URL → this space's URL. Reused on sync. */
  mediaMap?: Record<string, string>
  /** Blog/Q&A titles. Optional in the kernel: a feed post has none. */
  title?: string
  /** How the body should be read. Absent means plain text. */
  format?: 'plain' | 'markdown'
  /** Optional plugin-owned category key (blog topics / Q&A categories). */
  category?: string
  /** Moderator-picked featured timestamp (Q&A shelf); null/absent means not featured. */
  featuredAt?: number | null
  /** Optional preset choices (2–4) for Q&A light polls. */
  pollOptions?: string[]
  /** Blog drift bottle state: `'none'` (default), `'named'`, or `'anonymous'`. */
  driftBottle?: DriftBottleMode
  /**
   * Q&A answers point at their question. Absent/null means a top-level item; the feed and
   * blog never set it, and Q&A list reads filter on it.
   */
  parentId?: string | null
}

export interface ContentView {
  id: string
  spaceId: string
  pluginId: string
  /** Identity — never rendered as a label. */
  authorUsername: string | null
  /** What humans see. Stripped whenever authorUsername is (anonymity). */
  authorName: string | null
  /** The author's own avatar — never a community-wide placeholder. Null when anonymous. */
  authorColor: string | null
  authorImage: string | null
  anonymous: boolean
  mine: boolean
  visibility: ContentVisibility
  body: string
  media: string[]
  createdAt: number
  editedAt: number | null
  hiddenAt: number | null
  title?: string
  format?: 'plain' | 'markdown'
  category?: string
  featuredAt?: number | null
  pollOptions?: string[]
  driftBottle?: DriftBottleMode
  parentId?: string | null
}

export interface InviteCode {
  code: string
  spaceId: string
  createdBy: string
  expiresAt: number
  maxUses: number
  uses: number
}

/**
 * A pending/approved/rejected application from the `join-request` plugin. The request
 * itself is plugin data; the membership it eventually produces is written by the kernel
 * (`addMember`) only after an owner/admin approves it.
 */
export interface JoinRequest {
  id: string
  spaceId: string
  username: string
  message: string
  status: 'pending' | 'approved' | 'rejected'
  createdAt: number
  decidedAt: number | null
  decidedBy: string | null
}

export interface SiteInvite {
  code: string
  createdBy: string
  createdAt?: number
  expiresAt: number
  maxUses: number
  uses: number
}

export interface DMRelation {
  pair: string
  originSpaceId: string
  createdAt: number
}

/**
 * A snapshot of whatever a message quotes or forwards.
 *
 * Deliberately a COPY, not a pointer: the original can be deleted, hidden, or its author
 * can leave, and the reply must keep reading the way it did when written. HC learned the
 * same lesson — the quote lives on the message, it is not resolved at render time.
 */
export interface MessageRef {
  /** Original message id, for "jump to it" when it still exists. */
  id: string
  /** Display name as it was at quote time; 「匿名」 for anonymous content. */
  author: string
  /** Short excerpt — capped on write so a quote can never double a message's size. */
  excerpt: string
}

export interface ChatPluginCard {
  pluginId: string
  title: string
  summary: string
}

export interface DMMessage {
  id: string
  from: string
  body: string
  ts: number
  /** Display name from an imported legacy chat, when `from` is the shared archive account. */
  legacyFrom?: string
  /** Images uploaded to this conversation's own media scope; at most MAX_CHAT_IMAGES. */
  media?: string[]
  /** Present when this message quotes another. */
  quote?: MessageRef
  /** Present when this message was forwarded from elsewhere. */
  forward?: { from: string }
  /** Usernames mentioned with @ (group chat only; DMs never set this). */
  mentions?: string[]
  /** Optional structured plugin card (`chat-card`) attached by a plugin via Action Gate. */
  card?: ChatPluginCard
  /** Set when the sender recalls the message within the 5-minute window. */
  recalledAt?: number
}

export interface DMThread {
  id: string
  a: string
  b: string
  createdAt: number
  lastMessageAt: number
  /** Last-message preview so the list never re-reads every thread file. */
  lastBody?: string
  lastFrom?: string
  /** Latest time THIS side opened the thread — drives the unread badge. */
  readAt?: Record<string, number>
}

/**
 * Per-user chat preferences. Kept apart from `Prefs` (appearance) because these are
 * about other people — who is muted, what is pinned — and must be readable by the
 * message list without dragging the whole appearance blob along.
 */
export interface ChatPrefs {
  /** Thread or group-chat ids the user pinned to the top of the message list. */
  pinned: string[]
  /** Ids whose unread badge the user silenced. */
  muted: string[]
}

export interface AnonAlias {
  name: string
  color: string
}

export interface AnonMessage {
  id: string
  fromRole: 'a' | 'b'
  body: string
  ts: number
  recalledAt?: number
}

export interface AnonThreadRecord {
  id: string
  /** Initiator username (NEVER serialized directly to client before reveal). */
  a: string
  /** Recipient username (NEVER serialized directly to client before reveal). */
  b: string
  aliasA: AnonAlias
  aliasB: AnonAlias
  source: 'random' | 'doorstep' | 'friend' | 'pick' | 'temp_channel'
  /** Optional community id when initiated via community-scoped random letter. */
  originSpaceId?: string | null
  tagRevealA: 'hidden' | 'revealed'
  tagRevealB: 'hidden' | 'revealed'
  tagRequestByA: boolean
  tagRequestByB: boolean
  friendRequestBy: 'a' | 'b' | null
  revealedAt: number | null
  /** Real DM thread id created/linked once both sides reveal. */
  revealedDmThreadId?: string | null
  readAt?: Record<string, number>
  hiddenBy?: string[]
  createdAt: number
  lastMessageAt: number
  lastBody?: string
  lastFromRole?: 'a' | 'b'
}

export interface RevealedAnonPeer {
  username: string
  displayName: string
  avatarColor: string
  avatarImage: string | null
  homeSlug: string
  dmThreadId: string
}

export interface AnonThreadView {
  id: string
  role: 'a' | 'b'
  source: 'random' | 'doorstep' | 'friend' | 'pick' | 'temp_channel'
  peerAlias: AnonAlias
  selfAlias: AnonAlias
  /** Non-null only when peer opted to reveal their personal tags (or after full reveal). */
  peerTags: string[] | null
  peerTagRevealed: boolean
  selfTags: string[]
  selfTagRevealed: boolean
  /** True when the viewer asked the peer to reveal their tags and it's still pending. */
  selfRequestedPeerTags: boolean
  /** True when the peer asked the viewer to reveal their tags and it's still pending. */
  peerRequestedSelfTags: boolean
  friendRequestState: 'none' | 'sent' | 'received' | 'revealed'
  revealedAt: number | null
  revealedPeer: RevealedAnonPeer | null
  unread: number
  createdAt: number
  lastMessageAt: number
  lastBody: string
  lastFrom: 'me' | 'peer' | ''
}

export interface AnonMessageView {
  id: string
  from: 'me' | 'peer'
  body: string
  ts: number
  recalledAt?: number
}

export interface AnonThreadDetail extends AnonThreadView {
  messages: AnonMessageView[]
}

export interface DoorstepCard {
  slug: string
  homeName: string
  visibility: 'public' | 'friends'
  canEnter: boolean
  isFriend: boolean
  themePrimary: string
  displayName: string
  avatarColor: string
  avatarImage: string | null
  intro: string
  tags: string[]
  canSendAnon: boolean
}

export interface Prefs {
  theme: PrefTheme
  density: PrefDensity
  /** Whether the public-content feed (探索) is shown on the 社区 landing page. */
  explore: boolean
  /** Whether the user has completed or skipped the in-site onboarding tour. */
  onboardingDone?: boolean
  /** Whether this user's home/doorstep may appear in random roaming (default true). */
  allowRoam?: boolean
  /** Whether this user accepts incoming anonymous letters (default true). */
  allowAnonLetters?: boolean
  /** Whether to show the cross-world transition curtain on fast switches (default true; slow loads >600ms always show it). */
  worldTransition?: boolean
  /** Whether to show unobtrusive late-night / long-session / seasonal whispers (default true). */
  gentleReminders?: boolean
  perSpace: Record<string, { theme?: PrefTheme; density?: PrefDensity; hiddenModules?: string[] }>
}

export interface Report {
  id: string
  spaceId: string
  pluginId: string
  contentId: string
  reporter: string
  reason: string
  status: 'open' | 'resolved'
  createdAt: number
}

export interface AuditEvent {
  id: string
  scope: 'site' | 'community'
  spaceId?: string
  actor: string
  action: string
  targetType: string
  targetId: string
  meta?: Record<string, unknown>
  ts: number
}
