'use client'

import { memo, useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import type { StudioInstalledPluginRow } from '@/lib/space-installed-plugins'
import type { PortalModuleMode } from '@/lib/types'

export type PaletteOption = {
  key: string
  pluginId: string
  mode: PortalModuleMode
  label: string
}

const PALETTE_POS_KEY = 'hicomu-studio-palette-pos'

type Props = {
  spaceId: string
  options: PaletteOption[]
  installedPlugins: StudioInstalledPluginRow[]
  canUninstall?: boolean
  busyAdd: string | null
  busyPluginId?: string | null
  disabled: boolean
  saving: boolean
  message: string
  error: string
  canUndo: boolean
  canRedo: boolean
  onUndo: () => void
  onRedo: () => void
  onDragStartOption: (option: PaletteOption, event: React.DragEvent<HTMLButtonElement>) => void
  onDragEndOption: () => void
  onClickOption: (option: PaletteOption) => void
  onTogglePluginEnabled: (pluginId: string, enabled: boolean) => void
  onUninstallPlugin: (pluginId: string) => void
}

/**
 * Floating plugin palette isolated from the main Studio tree.
 * - "添加" tab: drag-and-drop or click to insert modules into the live grid.
 * - "已安装 (N)" tab: toggle enable/disable or uninstall any installed custom plugin
 *   (widgets, full-page skins, dynamic backdrops, overlays) directly inside the workbench.
 * Dragging updates `transform: translate3d(...)` directly on the DOM node so
 * pointermove never triggers a React re-render of the canvas (zero lag).
 */
export const StudioPalette = memo(function StudioPalette({
  spaceId,
  options,
  installedPlugins,
  canUninstall = true,
  busyAdd,
  busyPluginId = null,
  disabled,
  saving,
  message,
  error,
  canUndo,
  canRedo,
  onUndo,
  onRedo,
  onDragStartOption,
  onDragEndOption,
  onClickOption,
  onTogglePluginEnabled,
  onUninstallPlugin,
}: Props) {
  const [tab, setTab] = useState<'add' | 'installed'>('add')
  const [confirmUninstallId, setConfirmUninstallId] = useState<string | null>(null)
  const panelRef = useRef<HTMLElement | null>(null)
  const posRef = useRef<{ x: number; y: number } | null>(null)
  const dragRef = useRef<{ dx: number; dy: number; pointerId: number } | null>(null)

  useEffect(() => {
    if (!confirmUninstallId) return
    const timer = window.setTimeout(() => setConfirmUninstallId(null), 4000)
    return () => window.clearTimeout(timer)
  }, [confirmUninstallId])

  function clamp(x: number, y: number): { x: number; y: number } {
    const panel = panelRef.current
    const width = panel?.offsetWidth ?? 216
    const height = panel?.offsetHeight ?? 360
    return {
      x: Math.min(Math.max(8, x), Math.max(8, window.innerWidth - width - 8)),
      y: Math.min(Math.max(8, y), Math.max(8, window.innerHeight - height - 8)),
    }
  }

  function applyPos(x: number, y: number) {
    const panel = panelRef.current
    if (!panel) return
    posRef.current = { x, y }
    panel.style.left = '0px'
    panel.style.top = '0px'
    panel.style.right = 'auto'
    panel.style.transform = `translate3d(${Math.round(x)}px, ${Math.round(y)}px, 0)`
  }

  function startDrag(event: React.PointerEvent<HTMLElement>) {
    if (event.button !== 0 || !panelRef.current) return
    const rect = panelRef.current.getBoundingClientRect()
    dragRef.current = {
      dx: event.clientX - rect.left,
      dy: event.clientY - rect.top,
      pointerId: event.pointerId,
    }
    panelRef.current.dataset.dragging = 'true'
    event.currentTarget.setPointerCapture(event.pointerId)
    event.preventDefault()
  }

  function moveDrag(event: React.PointerEvent<HTMLElement>) {
    const drag = dragRef.current
    if (!drag || drag.pointerId !== event.pointerId) return
    const next = clamp(event.clientX - drag.dx, event.clientY - drag.dy)
    applyPos(next.x, next.y)
  }

  function endDrag(event: React.PointerEvent<HTMLElement>) {
    const drag = dragRef.current
    if (!drag || drag.pointerId !== event.pointerId) return
    dragRef.current = null
    if (panelRef.current) delete panelRef.current.dataset.dragging
    if (posRef.current) {
      try {
        localStorage.setItem(PALETTE_POS_KEY, JSON.stringify(posRef.current))
      } catch {
        // Ignore private-mode storage failures.
      }
    }
  }

  useEffect(() => {
    try {
      const raw = localStorage.getItem(PALETTE_POS_KEY)
      if (raw) {
        const parsed = JSON.parse(raw) as { x?: unknown; y?: unknown }
        if (typeof parsed.x === 'number' && typeof parsed.y === 'number') {
          requestAnimationFrame(() => {
            const next = clamp(parsed.x as number, parsed.y as number)
            applyPos(next.x, next.y)
          })
        }
      }
    } catch {
      // Ignore malformed storage.
    }
    const onResize = () => {
      if (posRef.current) {
        const next = clamp(posRef.current.x, posRef.current.y)
        applyPos(next.x, next.y)
      }
    }
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])

  return (
    <aside ref={panelRef} className="hc-card hc-studio-palette-panel">
      <div
        className="hc-studio-palette-head"
        onPointerDown={startDrag}
        onPointerMove={moveDrag}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
      >
        <h2 className="hc-section-title">插件</h2>
        <span className="hc-studio-palette-grip" aria-hidden="true" title="拖动插件面板">
          ⠿
        </span>
      </div>

      <div className="hc-studio-palette-tabs" role="tablist" aria-label="插件面板切换">
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'add'}
          className={`hc-studio-palette-tab${tab === 'add' ? ' is-active' : ''}`}
          onClick={() => setTab('add')}
        >
          添加
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'installed'}
          className={`hc-studio-palette-tab${tab === 'installed' ? ' is-active' : ''}`}
          onClick={() => setTab('installed')}
        >
          已安装 ({installedPlugins.length})
        </button>
      </div>

      {tab === 'add' ? (
        <>
          <div className="hc-studio-palette-actions">
            <button
              type="button"
              className="hc-portal-action hc-studio-undo-btn"
              disabled={!canUndo || disabled}
              onClick={onUndo}
              title="撤销上一步（⌘Z / Ctrl+Z）"
              aria-label="撤销"
            >
              ↶ 撤销
            </button>
            <button
              type="button"
              className="hc-portal-action hc-studio-undo-btn"
              disabled={!canRedo || disabled}
              onClick={onRedo}
              title="反撤销（⇧⌘Z / Ctrl+Shift+Z）"
              aria-label="反撤销"
            >
              ↷
            </button>
          </div>
          <p className="hc-hint">拖到行间插入信息流，拖到窄空位并排为卡片。</p>
          <div className="hc-studio-palette">
            {options.map((option) => (
              <button
                key={option.key}
                className={
                  busyAdd === option.key ? 'hc-module-tile hc-module-tile-busy' : 'hc-module-tile'
                }
                type="button"
                disabled={Boolean(busyAdd) || disabled}
                draggable={!busyAdd && !disabled}
                onDragStart={(event) => onDragStartOption(option, event)}
                onDragEnd={onDragEndOption}
                onClick={() => onClickOption(option)}
              >
                {option.label}
              </button>
            ))}
          </div>
        </>
      ) : (
        <div className="hc-studio-installed-wrap">
          {installedPlugins.length === 0 ? (
            <p className="hc-hint hc-studio-installed-empty">
              还没有安装扩展插件，去插件库挑几个吧。
            </p>
          ) : (
            <ul className="hc-studio-installed-list">
              {installedPlugins.map((row) => {
                const isBusy = busyPluginId === row.id
                const armed = confirmUninstallId === row.id
                return (
                  <li key={row.id} className="hc-studio-installed-row">
                    <span className="hc-studio-installed-name" title={row.name}>
                      {row.name}
                      {row.delisted ? <span className="hc-studio-installed-tag">已下架</span> : null}
                    </span>
                    <span className="hc-studio-installed-ops">
                      {!row.delisted ? (
                        <button
                          type="button"
                          role="switch"
                          aria-checked={row.enabled}
                          aria-label={row.enabled ? `停用 ${row.name}` : `启用 ${row.name}`}
                          className={`hc-mini-switch${row.enabled ? ' is-on' : ''}`}
                          disabled={isBusy || disabled}
                          onClick={() => onTogglePluginEnabled(row.id, !row.enabled)}
                        >
                          <span className="hc-mini-switch-thumb" aria-hidden="true" />
                        </button>
                      ) : null}
                      {canUninstall ? (
                        <button
                          type="button"
                          className={`hc-studio-uninstall-btn${armed ? ' is-armed' : ''}`}
                          disabled={isBusy || disabled}
                          onClick={() => {
                            if (armed) {
                              setConfirmUninstallId(null)
                              onUninstallPlugin(row.id)
                            } else {
                              setConfirmUninstallId(row.id)
                            }
                          }}
                        >
                          {isBusy ? '…' : armed ? '确认' : '卸载'}
                        </button>
                      ) : null}
                    </span>
                  </li>
                )
              })}
            </ul>
          )}
        </div>
      )}

      <Link
        className="hc-text-button hc-studio-palette-library"
        href={`/plugins?spaceId=${encodeURIComponent(spaceId)}`}
      >
        逛公共插件库 →
      </Link>
      <p className="hc-hint hc-studio-palette-status" role="status">
        {saving ? '正在自动保存…' : message || '改动即时自动保存'}
      </p>
      {error ? (
        <p className="hc-error" role="alert">
          {error}
        </p>
      ) : null}
    </aside>
  )
})
