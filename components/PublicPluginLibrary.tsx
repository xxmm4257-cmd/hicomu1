'use client'

import { useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import {
  PLUGIN_PERMISSION_LABELS,
  defaultConfigFromSchema,
  type PluginSurfaceKind,
} from '@/lib/community-plugin-shared'
import type { PluginRenderMode } from '@/lib/plugin-runtime'
import CommunityPluginFrame from './CommunityPluginFrame'
import { PluginEditModal } from './PluginEditModal'
import { SchemaForm } from './SchemaForm'

export interface PublicPluginItem {
  id: string
  name: string
  description: string
  version: string
  authorUsername: string
  authorName: string
  originName: string
  surfaces: string[]
  permissions: string[]
  libs: string[]
  installCount: number
  updatedAt: number
  forkedFromName: string | null
  canEdit?: boolean
}

export interface AuthoredPluginItem {
  id: string
  name: string
  description: string
  surfaces: string[]
  originSpaceId: string
  originSpaceName: string
  originStudioUrl: string
  publishTier: 'private' | 'space' | 'site'
  localVersion: string
  publicVersion: string
  pendingVersion: string
  lastRejectedNote: string
  hasUnpublishedLocal: boolean
  delisted: boolean
  installCount: number
  createdAt: number
}

export interface ManageableSpaceItem {
  id: string
  name: string
  kind: 'home' | 'community' | 'explore'
  studioUrl: string
  viewUrl: string
  installed: Record<string, { version: string; enabled: boolean }>
}

interface PreviewPayload {
  pluginId: string
  name: string
  description: string
  version: string
  surfaces: Array<{ type: string }>
  permissions: string[]
  configSchema: Record<string, unknown>
  embedDomains: string[]
  libs: string[]
  libSources: string[]
  code: string
}

const SURFACE_LABELS: Record<string, string> = {
  'home-widget': '小部件',
  'space-backdrop': '动态背景',
  'space-overlay': '浮层彩蛋',
  'theme-skin': '整页皮肤',
  page: '独立页面',
}

const PERMISSION_LABELS = PLUGIN_PERMISSION_LABELS

const SPACE_KIND_LABELS: Record<string, string> = {
  home: '家',
  community: '社区',
  explore: '探索页',
}

function primarySurfaceFor(surfaces: string[]): PluginSurfaceKind {
  if (surfaces.includes('space-backdrop')) return 'space-backdrop'
  if (surfaces.includes('space-overlay')) return 'space-overlay'
  if (surfaces.includes('home-widget')) return 'home-widget'
  return 'page'
}

function defaultRenderModeFor(surfaces: string[]): PluginRenderMode {
  if (surfaces.includes('space-backdrop')) return 'backdrop'
  if (surfaces.includes('home-widget')) return 'widget'
  return 'page'
}

export function PublicPluginLibrary({
  signedIn,
  isSiteAdmin,
  initialTab,
  initialSpaceId,
  publicPlugins,
  authoredPlugins: initialAuthored,
  spaces: initialSpaces,
  personalTabIds: initialPersonalTabIds = [],
  personalDockIds: initialPersonalDockIds = [],
  personalTabItems: initialPersonalTabItems = [],
  personalDockItems: initialPersonalDockItems = [],
  personalSkinId: initialPersonalSkinId = null,
  personalSkinName: initialPersonalSkinName = null,
}: {
  signedIn: boolean
  isSiteAdmin: boolean
  initialTab: 'public' | 'mine'
  initialSpaceId?: string
  publicPlugins: PublicPluginItem[]
  authoredPlugins: AuthoredPluginItem[]
  spaces: ManageableSpaceItem[]
  personalTabIds?: string[]
  personalDockIds?: string[]
  personalTabItems?: Array<{ pluginId: string; name: string }>
  personalDockItems?: Array<{ pluginId: string; name: string }>
  personalSkinId?: string | null
  personalSkinName?: string | null
}) {
  const router = useRouter()
  const [tab, setTab] = useState<'public' | 'mine'>(initialTab)
  const [query, setQuery] = useState('')
  const [filterSurface, setFilterSurface] = useState<string>('all')
  const [sortBy, setSortBy] = useState<'popular' | 'latest'>('popular')

  const [spaces, setSpaces] = useState<ManageableSpaceItem[]>(initialSpaces)
  const [selectedSpaceId, setSelectedSpaceId] = useState<string>(() =>
    initialSpaceId && initialSpaces.some((s) => s.id === initialSpaceId)
      ? initialSpaceId
      : initialSpaces[0]?.id ?? '',
  )
  const [publicList, setPublicList] = useState<PublicPluginItem[]>(publicPlugins)
  const [authored, setAuthored] = useState<AuthoredPluginItem[]>(initialAuthored)
  const [personalTabIds, setPersonalTabIds] = useState<string[]>(initialPersonalTabIds)
  const [personalDockIds, setPersonalDockIds] = useState<string[]>(initialPersonalDockIds)
  const [personalTabItems, setPersonalTabItems] = useState<Array<{ pluginId: string; name: string }>>(initialPersonalTabItems)
  const [personalDockItems, setPersonalDockItems] = useState<Array<{ pluginId: string; name: string }>>(initialPersonalDockItems)
  const [personalSkinId, setPersonalSkinId] = useState<string | null>(initialPersonalSkinId)
  const [personalSkinName, setPersonalSkinName] = useState<string | null>(initialPersonalSkinName)
  const [expandedCardId, setExpandedCardId] = useState<string | null>(null)
  // `undefined` = closed, `null` = create new plugin, `string` = edit existing pluginId
  const [editingPluginId, setEditingPluginId] = useState<string | null | undefined>(undefined)

  const [busyKey, setBusyKey] = useState<string>('')
  const [notice, setNotice] = useState<{
    kind: 'ok' | 'err'
    text: string
    linkHref?: string
    linkLabel?: string
  } | null>(null)

  // Live sandbox preview modal state
  const [previewPluginId, setPreviewPluginId] = useState<string | null>(null)
  const [previewLoading, setPreviewLoading] = useState(false)
  const [previewData, setPreviewData] = useState<PreviewPayload | null>(null)
  const [previewError, setPreviewError] = useState('')
  const [previewTheme, setPreviewTheme] = useState<'light' | 'dark'>('dark')
  const [previewMode, setPreviewMode] = useState<PluginRenderMode>('widget')
  const [previewConfig, setPreviewConfig] = useState<Record<string, unknown>>({})

  const selectedSpace = spaces.find((s) => s.id === selectedSpaceId) ?? spaces[0] ?? null

  useEffect(() => {
    if (!previewPluginId && !expandedCardId) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      if (previewPluginId) {
        closePreview()
      } else if (expandedCardId) {
        setExpandedCardId(null)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [previewPluginId, expandedCardId])

  useEffect(() => {
    if (!expandedCardId) return
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as HTMLElement | null
      if (!target?.closest('.hc-plib-more-wrap')) {
        setExpandedCardId(null)
      }
    }
    window.addEventListener('pointerdown', onPointerDown)
    return () => window.removeEventListener('pointerdown', onPointerDown)
  }, [expandedCardId])

  const filteredPublic = useMemo(() => {
    const q = query.trim().toLowerCase()
    const list = publicList.filter((item) => {
      if (filterSurface !== 'all' && !item.surfaces.includes(filterSurface)) return false
      if (!q) return true
      return (
        item.name.toLowerCase().includes(q) ||
        item.description.toLowerCase().includes(q) ||
        item.authorName.toLowerCase().includes(q)
      )
    })
    return [...list].sort((a, b) => {
      if (sortBy === 'popular') {
        if (b.installCount !== a.installCount) return b.installCount - a.installCount
        return b.updatedAt - a.updatedAt
      }
      return b.updatedAt - a.updatedAt
    })
  }, [filterSurface, publicList, query, sortBy])

  async function openPreview(pluginId: string, surfaces: string[]) {
    setPreviewPluginId(pluginId)
    setPreviewLoading(true)
    setPreviewError('')
    setPreviewData(null)
    setPreviewMode(defaultRenderModeFor(surfaces))
    try {
      const res = await fetch(`/api/plugins/${encodeURIComponent(pluginId)}/preview`)
      const data = (await res.json().catch(() => null)) as
        | (PreviewPayload & { message?: string })
        | null
      if (!res.ok || !data || typeof data.code !== 'string') {
        setPreviewError(data?.message || '暂时无法加载预览')
        return
      }
      setPreviewData(data)
      setPreviewConfig(defaultConfigFromSchema(data.configSchema))
    } catch {
      setPreviewError('网络异常，加载预览失败')
    } finally {
      setPreviewLoading(false)
    }
  }

  function closePreview() {
    setPreviewPluginId(null)
    setPreviewData(null)
    setPreviewError('')
  }

  async function applyToSelectedSpace(plugin: PublicPluginItem, mountDirectly: boolean) {
    if (!selectedSpace) return
    setBusyKey(`apply:${plugin.id}`)
    setNotice(null)
    try {
      const surface: PluginSurfaceKind = mountDirectly ? primarySurfaceFor(plugin.surfaces) : 'page'
      const res = await fetch(`/api/studio/spaces/${encodeURIComponent(selectedSpace.id)}/deploy`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          pluginId: plugin.id,
          surface,
          title: plugin.name,
        }),
      })
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean
        version?: string
        message?: string
      }
      if (!res.ok || !data.ok) {
        setNotice({ kind: 'err', text: data.message || '安装失败，请稍后再试' })
        return
      }
      setSpaces((prev) =>
        prev.map((sp) =>
          sp.id !== selectedSpace.id
            ? sp
            : {
                ...sp,
                installed: {
                  ...sp.installed,
                  [plugin.id]: { version: data.version ?? plugin.version, enabled: true },
                },
              },
        ),
      )
      setNotice({
        kind: 'ok',
        text: mountDirectly
          ? `已将「${plugin.name}」安装并应用到「${selectedSpace.name}」`
          : `已在「${selectedSpace.name}」中更新「${plugin.name}」至 v${data.version ?? plugin.version}`,
        linkHref: selectedSpace.studioUrl,
        linkLabel: '去装扮页调整 →',
      })
      router.refresh()
    } catch {
      setNotice({ kind: 'err', text: '网络异常，安装失败' })
    } finally {
      setBusyKey('')
    }
  }

  async function forkToSelectedSpace(plugin: PublicPluginItem) {
    if (!selectedSpace) return
    setBusyKey(`fork:${plugin.id}`)
    setNotice(null)
    try {
      const res = await fetch(`/api/plugins/${encodeURIComponent(plugin.id)}/fork`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ targetSpaceId: selectedSpace.id }),
      })
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean
        name?: string
        studioUrl?: string
        message?: string
      }
      if (!res.ok || !data.ok) {
        setNotice({ kind: 'err', text: data.message || '复制失败，请稍后再试' })
        return
      }
      setNotice({
        kind: 'ok',
        text: `已复制「${data.name || plugin.name}」到「${selectedSpace.name}」，现在可以用 AI 或专家模式自由修改`,
        linkHref: data.studioUrl || selectedSpace.studioUrl,
        linkLabel: '打开装扮页再创作 →',
      })
      router.refresh()
    } catch {
      setNotice({ kind: 'err', text: '网络异常，复制失败' })
    } finally {
      setBusyKey('')
    }
  }

  async function publishToPublic(item: AuthoredPluginItem, autoApprove = false) {
    setBusyKey(`pub:${item.id}`)
    setNotice(null)
    try {
      const res = await fetch(`/api/plugins/${encodeURIComponent(item.id)}/publish`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ autoApprove }),
      })
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean
        version?: string
        status?: 'pending' | 'approved'
        message?: string
      }
      if (!res.ok || !data.ok || !data.version) {
        setNotice({ kind: 'err', text: data.message || '投稿失败，请稍后再试' })
        return
      }
      setAuthored((prev) =>
        prev.map((row) =>
          row.id !== item.id
            ? row
            : data.status === 'approved'
              ? {
                  ...row,
                  publishTier: 'site',
                  publicVersion: data.version!,
                  pendingVersion: '',
                  hasUnpublishedLocal: false,
                  delisted: false,
                }
              : { ...row, pendingVersion: data.version! },
        ),
      )
      setNotice({
        kind: 'ok',
        text:
          data.status === 'approved'
            ? `「${item.name}」v${data.version} 已直接上架公共插件库`
            : `「${item.name}」v${data.version} 已提交站点审核，通过后全站可用（原空间不受影响）`,
      })
      router.refresh()
    } catch {
      setNotice({ kind: 'err', text: '网络异常，投稿失败' })
    } finally {
      setBusyKey('')
    }
  }

  async function togglePersonalMount(pluginId: string, name: string, kind: 'tab' | 'dock') {
    const active = kind === 'tab' ? personalTabIds.includes(pluginId) : personalDockIds.includes(pluginId)
    setBusyKey(`personal:${kind}:${pluginId}`)
    setNotice(null)
    try {
      const res = await fetch('/api/me/personal-plugins', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          action: active ? 'remove' : 'add',
          kind,
          pluginId,
          label: name.slice(0, 16),
        }),
      })
      const data = (await res.json().catch(() => ({}))) as { ok?: boolean; message?: string }
      if (!res.ok || !data.ok) {
        setNotice({ kind: 'err', text: data.message || '操作失败，请稍后再试' })
        return
      }
      if (kind === 'tab') {
        setPersonalTabIds((prev) => (active ? prev.filter((id) => id !== pluginId) : [...prev, pluginId]))
        setPersonalTabItems((prev) =>
          active ? prev.filter((item) => item.pluginId !== pluginId) : [...prev, { pluginId, name }],
        )
      } else {
        setPersonalDockIds((prev) => (active ? prev.filter((id) => id !== pluginId) : [...prev, pluginId]))
        setPersonalDockItems((prev) =>
          active ? prev.filter((item) => item.pluginId !== pluginId) : [...prev, { pluginId, name }],
        )
      }
      setNotice({
        kind: 'ok',
        text: active
          ? `已取消「${name}」的${kind === 'tab' ? '主导航固定' : '全局常驻挂件'}`
          : `已将「${name}」${kind === 'tab' ? '固定到主导航' : '设为全局常驻挂件（右下/左下悬浮）'}`,
      })
      router.refresh()
    } catch {
      setNotice({ kind: 'err', text: '网络异常，操作失败' })
    } finally {
      setBusyKey('')
    }
  }

  async function togglePersonalSkin(pluginId: string, name: string) {
    const active = personalSkinId === pluginId
    setBusyKey(`personal:skin:${pluginId}`)
    setNotice(null)
    try {
      const res = await fetch('/api/me/personal-plugins', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          action: active ? 'remove' : 'add',
          kind: 'skin',
          pluginId,
        }),
      })
      const data = (await res.json().catch(() => ({}))) as { ok?: boolean; message?: string }
      if (!res.ok || !data.ok) {
        setNotice({ kind: 'err', text: data.message || '操作失败，请稍后再试' })
        return
      }
      setPersonalSkinId(active ? null : pluginId)
      setPersonalSkinName(active ? null : name)
      setNotice({
        kind: 'ok',
        text: active
          ? `已取消个人全站皮肤「${name}」`
          : `已将「${name}」设为我的个人全站皮肤（不会覆盖他人空间的专属背景与色调）`,
      })
      router.refresh()
    } catch {
      setNotice({ kind: 'err', text: '网络异常，操作失败' })
    } finally {
      setBusyKey('')
    }
  }

  const previewPluginMeta = previewPluginId
    ? publicList.find((p) => p.id === previewPluginId) ?? null
    : null

  return (
    <div className="hc-plib">
      <div className="hc-plib-head">
        <div>
          <h1 className="hc-page-title" style={{ margin: 0 }}>
            公共插件库
          </h1>
          <p className="hc-hint" style={{ margin: '4px 0 0' }}>
            看看大家做的小部件、背景和皮肤，预览喜欢就能一键装进你的家或社区，也可以复制一份自己改。
          </p>
        </div>

        {signedIn ? (
          <div className="hc-plib-tabs" role="tablist" aria-label="插件库视图">
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'public'}
              className={`hc-plib-tab${tab === 'public' ? ' is-active' : ''}`}
              onClick={() => setTab('public')}
            >
              <span>公共广场</span>
              <span className="hc-plib-tab-count hc-tabular">{publicList.length}</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'mine'}
              className={`hc-plib-tab${tab === 'mine' ? ' is-active' : ''}`}
              onClick={() => setTab('mine')}
            >
              <span>我创作的</span>
              <span className="hc-plib-tab-count hc-tabular">{authored.length}</span>
            </button>
          </div>
        ) : null}
      </div>

      {notice ? (
        <div
          className={`hc-card hc-plib-notice${notice.kind === 'err' ? ' hc-plib-notice-err' : ''}`}
          role="status"
        >
          <span>{notice.text}</span>
          {notice.linkHref && notice.linkLabel ? (
            <Link className="hc-link" href={notice.linkHref}>
              {notice.linkLabel}
            </Link>
          ) : null}
        </div>
      ) : null}

      {signedIn && (personalSkinId || personalTabItems.length > 0 || personalDockItems.length > 0) ? (
        <div
          className="hc-card hc-plib-notice"
          style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px 14px' }}
        >
          <span style={{ fontWeight: 600 }}>已挂载到个人：</span>
          {personalSkinId ? (
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <span>皮肤 · {personalSkinName || personalSkinId}</span>
              <button
                type="button"
                className="hc-text-button"
                disabled={Boolean(busyKey)}
                onClick={() => void togglePersonalSkin(personalSkinId, personalSkinName || personalSkinId)}
              >
                卸下
              </button>
            </span>
          ) : null}
          {personalTabItems.map((item) => (
            <span key={`tab-${item.pluginId}`} style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <span>侧栏 · {item.name}</span>
              <button
                type="button"
                className="hc-text-button"
                disabled={Boolean(busyKey)}
                onClick={() => void togglePersonalMount(item.pluginId, item.name, 'tab')}
              >
                卸下
              </button>
            </span>
          ))}
          {personalDockItems.map((item) => (
            <span key={`dock-${item.pluginId}`} style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <span>底栏 · {item.name}</span>
              <button
                type="button"
                className="hc-text-button"
                disabled={Boolean(busyKey)}
                onClick={() => void togglePersonalMount(item.pluginId, item.name, 'dock')}
              >
                卸下
              </button>
            </span>
          ))}
        </div>
      ) : null}

      {tab === 'public' ? (
        <>
          <div className="hc-plib-toolbar">
            <div className="hc-plib-toolbar-top">
              <input
                type="search"
                className="hc-input hc-plib-search"
                placeholder="搜索插件名、简介或作者…"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />

              {signedIn && spaces.length > 0 ? (
                <label className="hc-plib-target">
                  <span>安装到</span>
                  <select
                    className="hc-input"
                    value={selectedSpace?.id ?? ''}
                    onChange={(e) => setSelectedSpaceId(e.target.value)}
                  >
                    {spaces.map((sp) => (
                      <option key={sp.id} value={sp.id}>
                        {sp.name}（{SPACE_KIND_LABELS[sp.kind] ?? sp.kind}）
                      </option>
                    ))}
                  </select>
                </label>
              ) : null}
            </div>

            <div className="hc-plib-filter-row">
              <div className="hc-plib-pills" role="group" aria-label="按类型筛选">
                {[
                  { key: 'all', label: '全部' },
                  { key: 'home-widget', label: '小部件' },
                  { key: 'space-backdrop', label: '动态背景' },
                  { key: 'space-overlay', label: '浮层彩蛋' },
                  { key: 'theme-skin', label: '整页皮肤' },
                  { key: 'page', label: '独立页面' },
                ].map((opt) => (
                  <button
                    key={opt.key}
                    type="button"
                    className={`hc-layer-tab${filterSurface === opt.key ? ' hc-layer-tab-active' : ''}`}
                    onClick={() => setFilterSurface(opt.key)}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>

              <div className="hc-mode-switch" role="group" aria-label="排序方式">
                <button
                  type="button"
                  className={`hc-mode-switch-btn${sortBy === 'popular' ? ' hc-mode-switch-btn-active' : ''}`}
                  onClick={() => setSortBy('popular')}
                >
                  热门
                </button>
                <button
                  type="button"
                  className={`hc-mode-switch-btn${sortBy === 'latest' ? ' hc-mode-switch-btn-active' : ''}`}
                  onClick={() => setSortBy('latest')}
                >
                  最新
                </button>
              </div>
            </div>
          </div>

          {filteredPublic.length === 0 ? (
            <section className="hc-card hc-plib-empty">
              <p style={{ margin: '0 0 8px', fontWeight: 600 }}>
                {publicList.length === 0 ? '公共插件库还在等待第一份作品' : '没有符合筛选条件的插件'}
              </p>
              <p className="hc-hint" style={{ margin: 0 }}>
                {publicList.length === 0
                  ? '在家或社区的「装扮与插件」里用 AI 生成满意的效果后，可以在「我创作的」里一键投稿分享给大家。'
                  : '换个关键词或切换分类试试。'}
              </p>
            </section>
          ) : (
            <div className="hc-plib-grid">
              {filteredPublic.map((plugin) => {
                const installedInfo = selectedSpace?.installed[plugin.id]
                const isInstalled = Boolean(installedInfo)
                const isUpdatable = Boolean(installedInfo && installedInfo.version !== plugin.version)
                const isApplying = busyKey === `apply:${plugin.id}`
                const isForking = busyKey === `fork:${plugin.id}`
                const menuOpen = expandedCardId === plugin.id

                return (
                  <article key={plugin.id} className="hc-card hc-plib-card">
                    <div className="hc-plib-card-top">
                      <div className="hc-plib-card-title-row">
                        <div className="hc-plib-card-title-main">
                          <h2 className="hc-plib-card-title">{plugin.name}</h2>
                          <span className="hc-plib-ver">v{plugin.version}</span>
                        </div>
                        <div className="hc-plib-card-corner">
                          {isInstalled ? (
                            <span className="hc-plib-status hc-plib-status-live">已安装</span>
                          ) : (
                            <span className="hc-plib-usage hc-tabular">
                              {plugin.installCount} 处在用
                            </span>
                          )}
                        </div>
                      </div>
                      <div className="hc-plib-surfaces-line">
                        {plugin.surfaces.map((s) => SURFACE_LABELS[s] ?? s).join(' · ')}
                      </div>
                    </div>

                    <p className="hc-plib-desc">{plugin.description}</p>

                    <div className="hc-plib-meta">
                      <span>{plugin.authorName}</span>
                      {isInstalled ? (
                        <>
                          <span className="hc-plib-meta-dot" aria-hidden="true">·</span>
                          <span>{plugin.installCount} 处在用</span>
                        </>
                      ) : null}
                      {plugin.forkedFromName ? (
                        <>
                          <span className="hc-plib-meta-dot" aria-hidden="true">·</span>
                          <span>改写自 {plugin.forkedFromName}</span>
                        </>
                      ) : null}
                    </div>

                    <div className="hc-plib-actions">
                      <div className="hc-plib-actions-left">
                        <button
                          type="button"
                          className="hc-plib-preview-btn"
                          onClick={() => void openPreview(plugin.id, plugin.surfaces)}
                        >
                          预览
                        </button>

                        {signedIn && selectedSpace ? (
                          <div className="hc-plib-more-wrap">
                            <button
                              type="button"
                              className="hc-plib-more-trigger"
                              aria-expanded={menuOpen}
                              aria-haspopup="menu"
                              onClick={() =>
                                setExpandedCardId((prev) => (prev === plugin.id ? null : plugin.id))
                              }
                            >
                              {menuOpen ? '收起 ▴' : '更多 ▾'}
                            </button>

                            {menuOpen ? (
                              <div className="hc-plib-more-menu" role="menu">
                                <button
                                  type="button"
                                  role="menuitem"
                                  className="hc-plib-more-item"
                                  disabled={Boolean(busyKey)}
                                  onClick={() => {
                                    setExpandedCardId(null)
                                    void forkToSelectedSpace(plugin)
                                  }}
                                >
                                  {isForking ? '复制中…' : '基于此修改'}
                                </button>

                                {plugin.canEdit ? (
                                  <button
                                    type="button"
                                    role="menuitem"
                                    className="hc-plib-more-item"
                                    onClick={() => {
                                      setExpandedCardId(null)
                                      setEditingPluginId(plugin.id)
                                    }}
                                  >
                                    编辑源码
                                  </button>
                                ) : null}

                                <button
                                  type="button"
                                  role="menuitem"
                                  className="hc-plib-more-item"
                                  disabled={Boolean(busyKey)}
                                  onClick={() => {
                                    setExpandedCardId(null)
                                    void togglePersonalMount(plugin.id, plugin.name, 'dock')
                                  }}
                                >
                                  {personalDockIds.includes(plugin.id) ? '取消底栏常驻' : '设为底栏常驻'}
                                </button>
                                <button
                                  type="button"
                                  role="menuitem"
                                  className="hc-plib-more-item"
                                  disabled={Boolean(busyKey)}
                                  onClick={() => {
                                    setExpandedCardId(null)
                                    void togglePersonalMount(plugin.id, plugin.name, 'tab')
                                  }}
                                >
                                  {personalTabIds.includes(plugin.id) ? '取消侧栏固定' : '固定到侧栏'}
                                </button>
                                {plugin.surfaces.includes('theme-skin') ||
                                plugin.surfaces.includes('space-backdrop') ||
                                personalSkinId === plugin.id ? (
                                  <button
                                    type="button"
                                    role="menuitem"
                                    className="hc-plib-more-item"
                                    disabled={Boolean(busyKey)}
                                    onClick={() => {
                                      setExpandedCardId(null)
                                      void togglePersonalSkin(plugin.id, plugin.name)
                                    }}
                                  >
                                    {personalSkinId === plugin.id ? '取消个人皮肤' : '设为个人皮肤'}
                                  </button>
                                ) : null}
                              </div>
                            ) : null}
                          </div>
                        ) : null}
                      </div>

                      <div className="hc-plib-actions-right">
                        {signedIn && selectedSpace ? (
                          isUpdatable ? (
                            <button
                              type="button"
                              className="hc-plib-install-btn is-accent"
                              disabled={Boolean(busyKey)}
                              onClick={() => void applyToSelectedSpace(plugin, false)}
                            >
                              {isApplying ? '升级中…' : `升级 v${plugin.version}`}
                            </button>
                          ) : (
                            <button
                              type="button"
                              className={`hc-plib-install-btn${isInstalled ? ' is-installed' : ''}`}
                              disabled={Boolean(busyKey)}
                              onClick={() => void applyToSelectedSpace(plugin, true)}
                            >
                              {isApplying
                                ? '应用中…'
                                : isInstalled
                                  ? '再次应用'
                                  : '一键安装'}
                            </button>
                          )
                        ) : !signedIn ? (
                          <Link className="hc-plib-preview-btn" href="/login">
                            登录安装
                          </Link>
                        ) : null}
                      </div>
                    </div>
                  </article>
                )
              })}
            </div>
          )}
        </>
      ) : (
        <div className="hc-plib-mine">
          {spaces.length > 0 ? (
            <div className="hc-plib-filter-row" style={{ marginBottom: 10 }}>
              <span className="hc-hint" style={{ margin: 0 }}>
                在这里新建、编辑，或开启全局创作模式让 AI 帮你打造插件。
              </span>
              <div className="hc-plib-head-actions">
                <button
                  type="button"
                  className="hc-button hc-button-secondary hc-button-sm"
                  onClick={() => window.dispatchEvent(new CustomEvent('hicomu:open-creator'))}
                >
                  AI 创作模式
                </button>
                <button
                  type="button"
                  className="hc-button hc-button-sm"
                  onClick={() => setEditingPluginId(null)}
                >
                  + 新建插件
                </button>
              </div>
            </div>
          ) : null}

          {authored.length === 0 ? (
            <section className="hc-card hc-plib-empty">
              <p style={{ margin: '0 0 8px', fontWeight: 600 }}>还没有自己创作的插件</p>
              <p className="hc-hint" style={{ margin: '0 0 12px' }}>
                可以直接点下方新建插件编写源码，或在你的家与社区装扮页用 AI 实时生成。
              </p>
              <div className="hc-plib-actions" style={{ justifyContent: 'center', borderTop: 0 }}>
                {spaces.length > 0 ? (
                  <button
                    type="button"
                    className="hc-button"
                    onClick={() => setEditingPluginId(null)}
                  >
                    + 新建插件
                  </button>
                ) : null}
                {spaces[0] ? (
                  <Link className="hc-text-button" href={spaces[0].studioUrl}>
                    去「{spaces[0].name}」用 AI 创作 →
                  </Link>
                ) : null}
              </div>
            </section>
          ) : (
            <div className="hc-plib-mine-list">
              {authored.map((item) => {
                const isBusy = busyKey === `pub:${item.id}`
                const canSubmit = !item.pendingVersion && !item.delisted
                const statusLabel = item.delisted
                  ? '已下架'
                  : item.pendingVersion
                    ? `待审核 v${item.pendingVersion}`
                    : item.publicVersion
                      ? item.hasUnpublishedLocal
                        ? `公共版 v${item.publicVersion} · 本地有新版 v${item.localVersion}`
                        : `已上架公共库 v${item.publicVersion}`
                      : `仅原空间可用 v${item.localVersion}`

                return (
                  <article key={item.id} className="hc-card hc-plib-mine-row">
                    <div className="hc-plib-mine-main">
                      <div className="hc-plib-card-title-row">
                        <div className="hc-plib-card-title-main">
                          <strong>{item.name}</strong>
                          <span
                            className={`hc-plib-status hc-tabular${
                              item.delisted
                                ? ' hc-plib-status-rejected'
                                : item.publicVersion
                                  ? ' hc-plib-status-live'
                                  : item.pendingVersion
                                    ? ' hc-plib-status-pending'
                                    : ''
                            }`}
                          >
                            {statusLabel}
                          </span>
                        </div>
                      </div>
                      <p className="hc-hint" style={{ margin: '2px 0' }}>
                        {item.description}
                      </p>
                      <div className="hc-plib-meta">
                        {item.originSpaceName ? <span>所属空间：{item.originSpaceName}</span> : null}
                        {item.originSpaceName ? <span className="hc-plib-meta-dot" aria-hidden="true">·</span> : null}
                        <span>{item.surfaces.map((s) => SURFACE_LABELS[s] ?? s).join(' / ')}</span>
                        {item.publicVersion ? (
                          <>
                            <span className="hc-plib-meta-dot" aria-hidden="true">·</span>
                            <span>{item.installCount} 个空间在使用</span>
                          </>
                        ) : null}
                      </div>
                      {item.lastRejectedNote ? (
                        <p className="hc-hint" style={{ margin: '4px 0 0', color: 'var(--hc-danger)' }}>
                          上次退回意见：{item.lastRejectedNote}
                        </p>
                      ) : null}
                    </div>

                    <div className="hc-plib-mine-actions">
                      <button
                        type="button"
                        className="hc-text-button"
                        onClick={() => void openPreview(item.id, item.surfaces)}
                      >
                        预览
                      </button>
                      <button
                        type="button"
                        className="hc-text-button"
                        onClick={() => setEditingPluginId(item.id)}
                      >
                        编辑
                      </button>
                      <button
                        type="button"
                        className="hc-text-button"
                        onClick={() =>
                          window.dispatchEvent(
                            new CustomEvent('hicomu:open-creator', {
                              detail: { pluginId: item.id, pluginName: item.name },
                            }),
                          )
                        }
                      >
                        AI 改写
                      </button>
                      <Link className="hc-text-button" href={item.originStudioUrl}>
                        去空间装扮
                      </Link>
                      <button
                        type="button"
                        className="hc-text-button"
                        disabled={Boolean(busyKey)}
                        onClick={() => void togglePersonalMount(item.id, item.name, 'dock')}
                      >
                        {personalDockIds.includes(item.id) ? '取消底栏常驻' : '设为底栏常驻'}
                      </button>
                      <button
                        type="button"
                        className="hc-text-button"
                        disabled={Boolean(busyKey)}
                        onClick={() => void togglePersonalMount(item.id, item.name, 'tab')}
                      >
                        {personalTabIds.includes(item.id) ? '取消侧栏固定' : '固定到侧栏'}
                      </button>
                      {item.surfaces.includes('theme-skin') ||
                      item.surfaces.includes('space-backdrop') ||
                      personalSkinId === item.id ? (
                        <button
                          type="button"
                          className="hc-text-button"
                          disabled={Boolean(busyKey)}
                          onClick={() => void togglePersonalSkin(item.id, item.name)}
                        >
                          {personalSkinId === item.id ? '取消个人皮肤' : '设为个人皮肤'}
                        </button>
                      ) : null}
                      {canSubmit && (!item.publicVersion || item.hasUnpublishedLocal) ? (
                        isSiteAdmin ? (
                          <button
                            type="button"
                            className="hc-button hc-button-sm"
                            disabled={Boolean(busyKey)}
                            onClick={() => void publishToPublic(item, true)}
                          >
                            {isBusy ? '上架中…' : item.publicVersion ? '发布新版到公共库' : '上架到公共库'}
                          </button>
                        ) : (
                          <button
                            type="button"
                            className="hc-button hc-button-sm"
                            disabled={Boolean(busyKey)}
                            onClick={() => void publishToPublic(item, false)}
                          >
                            {isBusy
                              ? '提交中…'
                              : item.publicVersion
                                ? '提交新版审核'
                                : '分享到公共库'}
                          </button>
                        )
                      ) : null}
                    </div>
                  </article>
                )
              })}
            </div>
          )}
        </div>
      )}

      {previewPluginId ? (() => {
        const hasPreviewSchema = Boolean(
          previewData?.configSchema &&
            typeof previewData.configSchema === 'object' &&
            'properties' in previewData.configSchema &&
            Object.keys((previewData.configSchema.properties as Record<string, unknown>) ?? {}).length > 0,
        )
        return (
          <div
            className="hc-plib-modal-mask"
            role="dialog"
            aria-modal="true"
            aria-label="插件安全预览"
            onClick={(e) => {
              if (e.target === e.currentTarget) closePreview()
            }}
          >
            <div className={`hc-card hc-plib-modal${hasPreviewSchema ? ' hc-plib-modal-wide' : ''}`}>
              <div className="hc-plib-modal-head">
                <div className="hc-plib-card-title-main">
                  <strong>{previewData?.name ?? '加载预览中…'}</strong>
                  {previewData ? (
                    <span className="hc-hint hc-tabular" style={{ margin: 0 }}>
                      v{previewData.version} · 安全沙盒预览（不读写真实数据）
                    </span>
                  ) : null}
                </div>
                <div className="hc-plib-modal-controls">
                  <div className="hc-mode-switch" role="group" aria-label="预览画幅">
                    <button
                      type="button"
                      className={`hc-mode-switch-btn${previewMode === 'widget' ? ' hc-mode-switch-btn-active' : ''}`}
                      onClick={() => setPreviewMode('widget')}
                    >
                      小部件
                    </button>
                    <button
                      type="button"
                      className={`hc-mode-switch-btn${previewMode === 'backdrop' ? ' hc-mode-switch-btn-active' : ''}`}
                      onClick={() => setPreviewMode('backdrop')}
                    >
                      背景层
                    </button>
                    <button
                      type="button"
                      className={`hc-mode-switch-btn${previewMode === 'page' ? ' hc-mode-switch-btn-active' : ''}`}
                      onClick={() => setPreviewMode('page')}
                    >
                      全页
                    </button>
                  </div>

                  <div className="hc-mode-switch" role="group" aria-label="预览明暗">
                    <button
                      type="button"
                      className={`hc-mode-switch-btn${previewTheme === 'light' ? ' hc-mode-switch-btn-active' : ''}`}
                      onClick={() => setPreviewTheme('light')}
                    >
                      浅色
                    </button>
                    <button
                      type="button"
                      className={`hc-mode-switch-btn${previewTheme === 'dark' ? ' hc-mode-switch-btn-active' : ''}`}
                      onClick={() => setPreviewTheme('dark')}
                    >
                      深色
                    </button>
                  </div>

                  <button type="button" className="hc-text-button" onClick={closePreview}>
                    关闭
                  </button>
                </div>
              </div>

              {previewLoading ? (
                <div className="hc-plib-skeleton-card" aria-label="正在加载沙盒预览" />
              ) : previewError ? (
                <p className="hc-form-error" role="alert">
                  {previewError}
                </p>
              ) : previewData ? (
                <>
                  <div className={`hc-plib-split${hasPreviewSchema ? '' : ' hc-plib-split-single'}`}>
                    <div className="hc-plib-split-stage">
                      <div
                        className={`hc-plib-stage hc-plib-stage-${previewTheme} hc-plib-stage-${previewMode}`}
                      >
                        <CommunityPluginFrame
                          html={previewData.code}
                          title={previewData.name}
                          allowApi={false}
                          mode={previewMode}
                          libSources={previewData.libSources}
                          embedDomains={previewData.embedDomains}
                          instanceConfig={previewConfig}
                          hostTheme={previewTheme}
                          className={previewMode === 'page' ? 'hc-plib-page-frame' : undefined}
                        />
                        {previewMode === 'backdrop' ? (
                          <div className="hc-plib-stage-mock-card" aria-hidden="true">
                            <div className="hc-plib-mock-line hc-plib-mock-title" />
                            <div className="hc-plib-mock-line" />
                            <div className="hc-plib-mock-line hc-plib-mock-short" />
                          </div>
                        ) : null}
                      </div>

                      <div className="hc-plib-modal-meta">
                        <span>
                          权限：
                          {previewData.permissions.length === 0
                            ? '无需读写数据（纯展示）'
                            : previewData.permissions.map((p) => PERMISSION_LABELS[p] ?? p).join('、')}
                        </span>
                        {previewData.embedDomains.length > 0 ? (
                          <span>外链白名单：{previewData.embedDomains.join(', ')}</span>
                        ) : null}
                      </div>
                    </div>

                    {hasPreviewSchema ? (
                      <div className="hc-plib-split-panel">
                        <div className="hc-plib-modal-schema">
                          <strong style={{ fontSize: 12.5 }}>参数试玩（实时生效）</strong>
                          <SchemaForm
                            schema={previewData.configSchema}
                            value={previewConfig}
                            onChange={setPreviewConfig}
                            emptyHint=""
                          />
                        </div>
                      </div>
                    ) : null}
                  </div>

                  {previewPluginMeta && signedIn && selectedSpace ? (
                    <div className="hc-plib-modal-foot">
                      <span className="hc-hint" style={{ margin: 0 }}>
                        安装目标：{selectedSpace.name}
                      </span>
                      <div className="hc-plib-actions">
                        <button
                          type="button"
                          className="hc-button hc-button-secondary hc-button-sm"
                          disabled={Boolean(busyKey)}
                          onClick={() => void forkToSelectedSpace(previewPluginMeta)}
                        >
                          复制改写
                        </button>
                        <button
                          type="button"
                          className="hc-button hc-button-sm"
                          disabled={Boolean(busyKey)}
                          onClick={() => void applyToSelectedSpace(previewPluginMeta, true)}
                        >
                          一键装到「{selectedSpace.name}」
                        </button>
                      </div>
                    </div>
                  ) : null}
                </>
              ) : null}
            </div>
          </div>
        )
      })() : null}
      {editingPluginId !== undefined ? (
        <PluginEditModal
          pluginId={editingPluginId}
          spaces={spaces}
          defaultSpaceId={selectedSpace?.id ?? ''}
          isSiteAdmin={isSiteAdmin}
          onClose={() => setEditingPluginId(undefined)}
          onSaved={(saved) => {
            if (saved.isNew) {
              const origin = spaces.find((s) => s.id === saved.originSpaceId)
              setAuthored((prev) => [
                {
                  id: saved.pluginId,
                  name: saved.name,
                  description: saved.description,
                  surfaces: saved.surfaces,
                  originSpaceId: saved.originSpaceId,
                  originSpaceName: origin?.name ?? '',
                  originStudioUrl: origin?.studioUrl ?? '/me',
                  publishTier: saved.siteApproved ? 'site' : 'space',
                  localVersion: saved.version,
                  publicVersion: saved.siteApproved ? saved.version : '',
                  pendingVersion: saved.status === 'pending' ? saved.version : '',
                  lastRejectedNote: '',
                  hasUnpublishedLocal: false,
                  delisted: false,
                  installCount: 1,
                  createdAt: Date.now(),
                },
                ...prev,
              ])
            } else {
              setAuthored((prev) =>
                prev.map((row) => {
                  if (row.id !== saved.pluginId) return row
                  return {
                    ...row,
                    name: saved.name,
                    description: saved.description,
                    surfaces: saved.surfaces,
                    localVersion: saved.status === 'approved' ? saved.version : row.localVersion,
                    publicVersion: saved.siteApproved ? saved.version : row.publicVersion,
                    pendingVersion: saved.status === 'pending' ? saved.version : row.pendingVersion,
                    hasUnpublishedLocal: Boolean(
                      row.publicVersion && !saved.siteApproved && saved.status === 'approved',
                    ),
                  }
                }),
              )
              setPublicList((prev) =>
                prev.map((row) =>
                  row.id !== saved.pluginId
                    ? row
                    : {
                        ...row,
                        name: saved.name,
                        description: saved.description,
                        surfaces: saved.surfaces,
                        ...(saved.siteApproved ? { version: saved.version, updatedAt: Date.now() } : {}),
                      },
                ),
              )
            }
            setNotice({
              kind: 'ok',
              text: saved.isNew
                ? saved.siteApproved
                  ? `已创建「${saved.name}」v${saved.version} 并上架公共插件库`
                  : saved.status === 'pending'
                    ? `已创建「${saved.name}」v${saved.version} 并提交公共库审核`
                    : `已创建「${saved.name}」v${saved.version}`
                : saved.siteApproved
                  ? `已保存并更新「${saved.name}」公共版至 v${saved.version}`
                  : saved.status === 'pending'
                    ? `已保存「${saved.name}」v${saved.version} 并提交公共库审核`
                    : `已保存「${saved.name}」v${saved.version}`,
            })
            router.refresh()
          }}
        />
      ) : null}
    </div>
  )
}
