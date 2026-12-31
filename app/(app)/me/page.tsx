import type { CSSProperties } from 'react'
import Link from 'next/link'
import { redirect } from 'next/navigation'
import { optionalUser } from '@/lib/session'
import { getPrefs } from '@/lib/prefs'
import { ensureHomeForUser, listCommunitiesForUser } from '@/lib/communities'
import { listFriendUsernames } from '@/lib/dm'
import { listApprovedCommunityPlugins } from '@/lib/community-plugins'
import { loadCommunityManifest } from '@/lib/plugins/host'
import { LogoutButton } from '@/components/LogoutButton'
import { RestartTourRow } from '@/components/RestartTourRow'
import { Avatar } from '@/components/Avatar'
import { PersonalTagEditor } from '@/components/PersonalTagEditor'

const THEME_LABEL: Record<string, string> = { system: '跟随系统', light: '浅色', dark: '深色' }
const HOME_VISIBILITY_LABEL: Record<string, string> = {
  self: '仅自己可见',
  friends: '朋友可见',
  public: '对外公开',
}

/**
 * Tactile Cozy personal living room (`/me`).
 * Replaces the generic "settings list" with a spatial Bento layout:
 * - Playful creative spaces (我的家, 装扮我的家, 公共插件库, 我的社区, 好友与邀请) live as
 *   tactile matte-paper cards with live state previews.
 * - Low-frequency utilities (设置, 新手引导, 联系/隐私/协议, 退出登录) sit quietly in one
 *   aligned footer strip.
 */
export default async function MePage() {
  const user = await optionalUser()
  if (!user) redirect('/communities')

  const [prefs, home, communities, friends, publicPlugins] = await Promise.all([
    getPrefs(user.username),
    ensureHomeForUser(user.username, user.displayName),
    listCommunitiesForUser(user.username),
    listFriendUsernames(user.username),
    listApprovedCommunityPlugins(),
  ])
  const homeManifest = await loadCommunityManifest(home.id)

  const glowColor = home?.theme.primary || user.avatarColor || '#d99b52'
  const homeModuleCount = homeManifest.portal?.modules?.length ?? homeManifest.layout.length
  const hasHomeSkin = Boolean(
    homeManifest.portal?.skin?.pluginId ||
      homeManifest.portal?.skin?.bgImage ||
      homeManifest.portal?.skin?.bgGradient,
  )
  const hasHomeBackdrop = Boolean(homeManifest.portal?.backdrop?.enabled)
  const homeLayoutLabel =
    homeManifest.portal?.contentAlign === 'center'
      ? '居中网格'
      : homeManifest.portal?.layouts
        ? '自由网格'
        : '流式排布'
  const homeAtmosphereLabel = hasHomeBackdrop
    ? '动态背景已开'
    : hasHomeSkin
      ? '已启用主题皮肤'
      : '点开换配色或皮肤'
  const pluginSamples = publicPlugins.slice(0, 5)
  const communitySamples = communities.slice(0, 4)

  return (
    <section
      className="hc-me-page"
      style={{ '--hc-me-glow': glowColor } as CSSProperties}
    >
      <div className="hc-me-bento">
        {/* Card 1 (7 cols): Personal Home Hero */}
        <article className="hc-me-tile hc-me-tile-home">
          <div className="hc-me-tile-glow" aria-hidden="true" />
          <div className="hc-me-home-top">
            <div className="hc-me-head">
              <Avatar
                className="hc-me-avatar"
                name={user.displayName}
                color={user.avatarColor}
                image={user.avatarImage}
                href={`/h/${home.slug}`}
              />
              <span className="hc-me-identity">
                <span className="hc-me-name-row">
                  <h1 className="hc-me-name">{user.displayName}</h1>
                  <span className="hc-me-vis-pill">
                    {HOME_VISIBILITY_LABEL[home.visibility] ?? home.visibility}
                  </span>
                </span>
                <span className="hc-me-username hc-tabular">
                  HC号：{user.username} · {home.name}
                </span>
              </span>
            </div>
            <Link className="hc-me-ghost-btn" href="/me/profile">
              编辑资料
            </Link>
          </div>

          <p className="hc-me-home-intro">
            {home.intro?.trim()
              ? home.intro
              : '写点文章、放首歌、换换装扮，或者留门给朋友来坐坐。'}
          </p>

          <div className="hc-me-home-foot">
            <div className="hc-me-home-cta-group">
              <Link className="hc-button hc-me-home-cta" href={`/h/${home.slug}`}>
                进入我的家 →
              </Link>
              <span className="hc-me-home-path hc-tabular">/h/{home.slug}</span>
            </div>
            <PersonalTagEditor initialTags={user.tags ?? []} />
          </div>
        </article>

        {/* Card 2 (5 cols): Decorate / Layout Studio with tactile mini Bento preview */}
        <Link className="hc-me-tile hc-me-tile-studio" href={`/h/${home.slug}/settings/layout`}>
          <div className="hc-me-tile-head">
            <div>
              <h2 className="hc-me-tile-title">装扮我的家</h2>
              <p className="hc-me-tile-sub">摆摆模块，换个喜欢的配色</p>
            </div>
            <span className="hc-me-tile-arrow" aria-hidden="true">→</span>
          </div>
          <div className="hc-me-mini-canvas" aria-hidden="true">
            <span className="hc-me-mini-block hc-me-mini-b1">
              <span className="hc-me-mini-dot" />
              <span className="hc-me-mini-label">{home.name}</span>
            </span>
            <span className="hc-me-mini-block hc-me-mini-b2">
              <span className="hc-me-mini-swatch" />
              <span className="hc-me-mini-mono hc-tabular">
                {glowColor.toUpperCase()}
              </span>
            </span>
            <span className="hc-me-mini-block hc-me-mini-b3">
              <span className="hc-me-mini-kicker">模块</span>
              <span className="hc-me-mini-val hc-tabular">{homeModuleCount}</span>
            </span>
            <span className="hc-me-mini-block hc-me-mini-b4">
              <span className="hc-me-mini-kicker">{homeLayoutLabel}</span>
              <span className="hc-me-mini-sub">{homeAtmosphereLabel}</span>
            </span>
          </div>
        </Link>

        {/* Card 3 (5 cols): Public Plugin Library Toolbox */}
        <Link className="hc-me-tile hc-me-tile-plugins" href="/plugins">
          <div className="hc-me-tile-head">
            <div>
              <h2 className="hc-me-tile-title">公共插件库</h2>
              <p className="hc-me-tile-sub">
                {publicPlugins.length > 0
                  ? `${publicPlugins.length} 个小部件与皮肤，看中就能带回家`
                  : '看看大家做的小部件和皮肤'}
              </p>
            </div>
            <span className="hc-me-tile-arrow" aria-hidden="true">→</span>
          </div>
          <div className="hc-me-plugin-chips" aria-hidden="true">
            {pluginSamples.length > 0 ? (
              pluginSamples.map((plugin) => (
                <span key={plugin.id} className="hc-me-plugin-pill">
                  <span className="hc-me-plugin-dot" />
                  <span>{plugin.name}</span>
                </span>
              ))
            ) : (
              <span className="hc-me-plugin-pill">
                <span className="hc-me-plugin-dot" />
                <span>探索插件工坊</span>
              </span>
            )}
            {publicPlugins.length > pluginSamples.length ? (
              <span className="hc-me-plugin-pill hc-me-plugin-pill-more hc-tabular">
                +{publicPlugins.length - pluginSamples.length}
              </span>
            ) : null}
          </div>
        </Link>

        {/* Card 4 (4 cols): Communities */}
        <article className="hc-me-tile hc-me-tile-communities">
          <div className="hc-me-tile-head">
            <div>
              <h2 className="hc-me-tile-title">我的社区</h2>
              <p className="hc-me-tile-sub hc-tabular">
                {communities.length > 0
                  ? `已加入 ${communities.length} 个社区`
                  : '建个小站，或者凭邀请码加入'}
              </p>
            </div>
            <Link className="hc-me-ghost-btn" href="/communities/new">
              + 创建 / 加入
            </Link>
          </div>
          <div className="hc-me-comm-list">
            {communitySamples.length > 0 ? (
              communitySamples.map((community) => (
                <Link
                  key={community.id}
                  href={`/c/${community.slug}`}
                  className="hc-me-comm-pill"
                >
                  <Avatar
                    name={community.name}
                    color={community.theme.primary}
                    image={community.avatarImage}
                    size={22}
                  />
                  <span>{community.name}</span>
                </Link>
              ))
            ) : (
              <Link href="/explore" className="hc-me-comm-pill">
                <span>去探索逛逛 →</span>
              </Link>
            )}
          </div>
        </article>

        {/* Card 5 (3 cols): Friends & Invites split tile */}
        <div className="hc-me-tile hc-me-tile-social">
          <Link className="hc-me-social-half" href="/me/friends">
            <span className="hc-me-social-kicker">好友与私信</span>
            <span className="hc-me-social-value hc-tabular">
              <span>
                {friends.length} <small>位好友</small>
              </span>
              <span className="hc-me-tile-arrow hc-me-social-arrow" aria-hidden="true">→</span>
            </span>
          </Link>
          <Link className="hc-me-social-half" href="/me/invites">
            <span className="hc-me-social-kicker">我的邀请码</span>
            <span className="hc-me-social-value">
              <span>每月 5 个</span>
              <span className="hc-me-tile-arrow hc-me-social-arrow" aria-hidden="true">→</span>
            </span>
          </Link>
        </div>
      </div>

      {/* Quiet, aligned utility bar (Settings / Tour / Legal / Logout) */}
      <footer className="hc-me-utilbar" aria-label="账号与设置">
        <div className="hc-me-util-links">
          <Link className="hc-me-util-link hc-me-util-primary" href="/me/settings">
            设置（{THEME_LABEL[prefs.theme] ?? prefs.theme} · 探索{prefs.explore ? '开' : '关'}）
          </Link>
          <span className="hc-me-util-sep" aria-hidden="true">·</span>
          <RestartTourRow compact />
          <span className="hc-me-util-sep" aria-hidden="true">·</span>
          <Link className="hc-me-util-link" href="/contact">
            反馈与联系
          </Link>
          <span className="hc-me-util-sep" aria-hidden="true">·</span>
          <Link className="hc-me-util-link" href="/privacy">
            隐私政策
          </Link>
          <span className="hc-me-util-sep" aria-hidden="true">·</span>
          <Link className="hc-me-util-link" href="/terms">
            用户协议
          </Link>
        </div>
        <div className="hc-me-util-end">
          <LogoutButton />
        </div>
      </footer>
    </section>
  )
}
