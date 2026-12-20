'use client'

import { useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import type { PluginPublishTier, Space } from '@/lib/types'

export interface HomePluginRow {
  id: string
  name: string
  description: string
  version: string
  installedVersion: string
  authorName: string
  originName: string
  tier: PluginPublishTier
  enabled: boolean
  updatable: boolean
  delisted: boolean
  surfaces: string[]
}

/**
 * The owner's home settings entry: installed plugin manager (enable/disable/uninstall/disable-all)
 * plus shortcut to layout & theme studio.
 */
export function HomeSettings({
  home,
  initialPlugins = [],
}: {
  home: Space
  initialPlugins?: HomePluginRow[]
}) {
  const router = useRouter()
  const [plugins, setPlugins] = useState<HomePluginRow[]>(initialPlugins)
  const [busy, setBusy] = useState<string | null>(null)
  const [confirmUninstallId, setConfirmUninstallId] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const enabledPlugins = plugins.filter((row) => row.enabled && !row.delisted)

  async function mutatePlugin(
    row: HomePluginRow,
    action: 'enable' | 'disable' | 'uninstall' | 'upgrade',
  ) {
    setBusy(`plugin:${row.id}`)
    setError(null)
    setNotice(null)
    try {
      const payload =
        action === 'uninstall'
          ? { pluginId: row.id, uninstall: true }
          : action === 'upgrade'
            ? { pluginId: row.id, upgrade: true }
            : { pluginId: row.id, enabled: action === 'enable' }

      const res = await fetch(`/api/homes/${home.id}/plugins`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      })
      const body = (await res.json().catch(() => ({}))) as { error?: string; version?: string }
      if (!res.ok) {
        setError(body.error ?? '操作失败')
        return
      }

      if (action === 'uninstall') {
        setPlugins((list) => list.filter((item) => item.id !== row.id))
        setConfirmUninstallId(null)
        setNotice(`已卸载插件「${row.name}」并移除其在家的挂载`)
      } else if (action === 'upgrade') {
        const nextVer = body.version ?? row.version
        setPlugins((list) =>
          list.map((item) =>
            item.id === row.id ? { ...item, installedVersion: nextVer, updatable: false } : item,
          ),
        )
        setNotice(`已将「${row.name}」升级到 v${nextVer}`)
      } else {
        const nextEnabled = action === 'enable'
        setPlugins((list) =>
          list.map((item) => (item.id === row.id ? { ...item, enabled: nextEnabled } : item)),
        )
        setNotice(nextEnabled ? `已启用「${row.name}」` : `已停用「${row.name}」`)
      }
      router.refresh()
    } catch {
      setError('网络异常，请稍后再试')
    } finally {
      setBusy(null)
    }
  }

  async function disableAllPlugins() {
    if (enabledPlugins.length === 0) return
    setBusy('disable-all')
    setError(null)
    setNotice(null)
    try {
      let stopped = 0
      for (const row of enabledPlugins) {
        const res = await fetch(`/api/homes/${home.id}/plugins`, {
          method: 'PATCH',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ pluginId: row.id, enabled: false }),
        })
        if (res.ok) stopped += 1
      }
      setPlugins((list) => list.map((item) => ({ ...item, enabled: false })))
      setNotice(`已停用 ${stopped} 个插件，家主页将不再加载它们的脚本`)
      router.refresh()
    } catch {
      setError('批量停用时发生网络异常，请刷新重试')
    } finally {
      setBusy(null)
    }
  }

  return (
    <div className="hc-settings">
      <section className="hc-card">
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '12px',
            flexWrap: 'wrap',
          }}
        >
          <h2 className="hc-section-title" style={{ margin: 0 }}>
            已安装插件（{plugins.length}）
          </h2>
          {enabledPlugins.length > 0 ? (
            <button
              type="button"
              className="hc-text-button"
              disabled={busy !== null}
              onClick={() => void disableAllPlugins()}
            >
              {busy === 'disable-all' ? '停用中…' : `一键停用全部（${enabledPlugins.length}）`}
            </button>
          ) : null}
        </div>
        <p className="hc-hint">
          这里管理你的家已安装的所有自定义插件。停用后不会再运行脚本但保留数据；卸载会同时移除其在主页模块、背景与浮层中的挂载。
        </p>
        {enabledPlugins.length > 3 ? (
          <p className="hc-hint" role="status">
            提示：当前已启用 {enabledPlugins.length} 个插件，如感到页面卡顿，可停用或卸载暂不需要的插件。
          </p>
        ) : null}
        {notice ? (
          <p className="hc-hint" role="status">
            {notice}
          </p>
        ) : null}
        {error ? (
          <p className="hc-form-error" role="alert">
            {error}
          </p>
        ) : null}

        {plugins.length === 0 ? (
          <p className="hc-hint">
            你的家还没有安装任何自定义插件，可前往公共插件库挑选安装。
          </p>
        ) : (
          <ul className="hc-plain-list">
            {plugins.map((row) => (
              <li key={row.id} className="hc-member-row">
                <span className="hc-member-identity">
                  <span className="hc-member-name">
                    {row.name} <span className="hc-hint">v{row.version}</span>
                  </span>
                  <span className="hc-hint">{row.description}</span>
                  <span className="hc-hint">
                    {row.authorName}
                    {row.tier === 'private'
                      ? ' · 个人插件'
                      : row.tier === 'space'
                        ? ' · 本家插件'
                        : ' · 公共插件库'}
                    {row.surfaces.length > 0 ? ` · 挂载于：${row.surfaces.join(' / ')}` : ' · 未挂载到主页'}
                  </span>
                </span>
                <span className="hc-member-role">
                  {row.delisted ? '已下架' : row.enabled ? '已启用' : '已停用'}
                  {row.updatable ? ` · 可升到 v${row.version}` : ''}
                </span>
                <span className="hc-form-actions hc-plugin-row-actions">
                  {!row.delisted ? (
                    <button
                      className="hc-text-button"
                      type="button"
                      disabled={busy !== null}
                      onClick={() => void mutatePlugin(row, row.enabled ? 'disable' : 'enable')}
                    >
                      {row.enabled ? '停用' : '启用'}
                    </button>
                  ) : null}
                  {row.updatable && !row.delisted ? (
                    <button
                      className="hc-text-button"
                      type="button"
                      disabled={busy !== null}
                      onClick={() => void mutatePlugin(row, 'upgrade')}
                    >
                      升级
                    </button>
                  ) : null}
                  {confirmUninstallId === row.id ? (
                    <button
                      className="hc-text-button"
                      type="button"
                      disabled={busy !== null}
                      onClick={() => void mutatePlugin(row, 'uninstall')}
                    >
                      再点一次确认卸载
                    </button>
                  ) : (
                    <button
                      className="hc-text-button"
                      type="button"
                      disabled={busy !== null}
                      onClick={() => setConfirmUninstallId(row.id)}
                    >
                      卸载
                    </button>
                  )}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="hc-card">
        <h2 className="hc-section-title">主页布局与主题</h2>
        <p className="hc-hint">
          拖拽模块、实时预览；家的基本信息（名称、简介、可见性）和主题色都在这里设置。
        </p>
        <Link className="hc-button" href={`/h/${home.slug}/settings/layout`}>
          打开布局与主题 →
        </Link>
      </section>
    </div>
  )
}
