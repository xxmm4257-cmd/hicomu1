'use client'

import { useEffect, useState } from 'react'
import { PORTAL_COLUMNS } from '@/lib/portal-layout'
import { moduleModesFor } from '@/lib/portal-modules'
import {
  effectiveModuleView,
  reorderBlockInGrid,
  switchPlacementViewAndReflow,
  toggleBlockWidthInGrid,
} from '@/lib/portal-studio-modules'
import type { PortalDevice, PortalModuleMode, PortalPlacement } from '@/lib/types'
import { PortalGrid, type PortalGridProps } from './PortalGrid'

type Props = Omit<
  PortalGridProps,
  'device' | 'renderControls' | 'selectedId' | 'onSelectModule' | 'onCellPointerDown'
> & {
  device: PortalDevice
  onChange: (placements: PortalPlacement[]) => void
  disabled?: boolean
  onOpenSettings: (id: string) => void
  onDuplicate: (id: string) => void
  onRemove: (id: string) => void
  onSwitchView?: (placement: PortalPlacement, nextView: PortalModuleMode) => void
}

/**
 * Touch-friendly lightweight editor ("轻编模式").
 * Zero drag/resize listeners so native scrolling never conflicts; the selected block's
 * controls live in a sticky full-width dock at the top of the canvas so even 1-column
 * tiles get a clean, unclipped horizontal toolbar.
 */
export function PortalQuickEditor({
  device,
  onChange,
  disabled,
  onOpenSettings,
  onDuplicate,
  onRemove,
  onSwitchView,
  ...view
}: Props) {
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [moreMenuOpen, setMoreMenuOpen] = useState(false)

  useEffect(() => {
    setMoreMenuOpen(false)
  }, [selectedId])

  useEffect(() => {
    if (!selectedId && !moreMenuOpen) return
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape') return
      if (document.querySelector('dialog[open]')) return
      if (moreMenuOpen) {
        setMoreMenuOpen(false)
        return
      }
      setSelectedId(null)
    }
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Element | null
      if (!target) return
      if (moreMenuOpen && !target.closest('.hc-portal-more-wrap')) setMoreMenuOpen(false)
      if (selectedId && !target.closest('.hc-portal-grid-cell, .hc-portal-quick-dock, dialog')) {
        setSelectedId(null)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('pointerdown', onPointerDown, true)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('pointerdown', onPointerDown, true)
    }
  }, [selectedId, moreMenuOpen])

  const placements = view.layouts[device]
  const ordered = [...placements].sort((a, b) => a.y - b.y || a.x - b.x)
  const cols = PORTAL_COLUMNS[device]
  const selectedPlacement = selectedId ? placements.find((p) => p.moduleId === selectedId) ?? null : null
  const selectedMod = selectedPlacement
    ? view.modules.find((m) => m.id === selectedPlacement.moduleId) ?? null
    : null

  const canMoveUp = selectedPlacement
    ? Boolean(reorderBlockInGrid(placements, device, selectedPlacement.moduleId, -1))
    : false
  const canMoveDown = selectedPlacement
    ? Boolean(reorderBlockInGrid(placements, device, selectedPlacement.moduleId, 1))
    : false

  function renderDock() {
    if (!selectedPlacement || !selectedMod) {
      return (
        <div
          className="hc-portal-quick-dock hc-portal-quick-dock-idle"
          role="region"
          aria-label="轻编操作栏"
        >
          <span className="hc-portal-quick-dock-placeholder">
            点按下方任意模块即可编辑内容、排序或调整宽窄
          </span>
        </div>
      )
    }
    const label = selectedMod.title ?? selectedMod.plugin.name
    const isFull = selectedPlacement.w >= cols
    const modes = moduleModesFor(selectedMod.plugin.id)
    const canSwitchView = modes.length > 1 && modes.includes('entry')
    const richMode: PortalModuleMode = modes.find((m) => m !== 'entry') ?? 'stream'
    const richLabel = richMode === 'widget' ? '组件' : '信息流'
    const currentView = effectiveModuleView(selectedMod, selectedPlacement)
    const isEntry = currentView === 'entry'

    function move(delta: -1 | 1) {
      if (!selectedPlacement) return
      const next = reorderBlockInGrid(placements, device, selectedPlacement.moduleId, delta)
      if (next) onChange(next)
    }

    function toggleWidth() {
      if (!selectedPlacement) return
      const next = toggleBlockWidthInGrid(placements, device, selectedPlacement.moduleId)
      if (next) onChange(next)
    }

    function switchTo(target: PortalModuleMode) {
      if (!selectedPlacement || target === currentView) return
      if (onSwitchView) {
        onSwitchView(selectedPlacement, target)
        return
      }
      onChange(switchPlacementViewAndReflow(placements, device, selectedPlacement.moduleId, target))
    }

    return (
      <div className="hc-portal-quick-dock" role="toolbar" aria-label={`${label} 轻编操作`}>
        <div className="hc-portal-quick-dock-row">
          <span className="hc-portal-quick-dock-title" title={label}>
            {label}
          </span>
          <span className="hc-portal-block-sep" aria-hidden="true" />
          <button
            type="button"
            className="hc-portal-action hc-portal-action-primary"
            data-settings
            disabled={disabled}
            onClick={() => {
              setMoreMenuOpen(false)
              onOpenSettings(selectedPlacement.moduleId)
            }}
          >
            设置
          </button>
          <button
            type="button"
            className="hc-portal-action"
            disabled={disabled || !canMoveUp}
            onClick={() => move(-1)}
            aria-label="上移"
            title={isFull ? '整行上移' : '向前移动'}
          >
            ↑
          </button>
          <button
            type="button"
            className="hc-portal-action"
            disabled={disabled || !canMoveDown}
            onClick={() => move(1)}
            aria-label="下移"
            title={isFull ? '整行下移' : '向后移动'}
          >
            ↓
          </button>
          <button
            type="button"
            className="hc-portal-action"
            disabled={disabled}
            onClick={toggleWidth}
            title={isFull ? '切换为半宽并排' : '切换为整行铺满'}
          >
            {isFull ? '半宽' : '整行'}
          </button>
          {canSwitchView && (
            <button
              type="button"
              className="hc-portal-action"
              disabled={disabled}
              onClick={() => switchTo(isEntry ? richMode : 'entry')}
              title={isEntry ? `切换为${richLabel}` : '切换为入口卡片'}
            >
              {isEntry ? richLabel : '入口'}
            </button>
          )}
          <div className="hc-portal-more-wrap">
            <button
              type="button"
              className="hc-portal-action"
              aria-haspopup="menu"
              aria-expanded={moreMenuOpen}
              aria-label="更多操作"
              disabled={disabled}
              onClick={() => setMoreMenuOpen((open) => !open)}
            >
              ⋯
            </button>
            {moreMenuOpen && (
              <div className="hc-portal-more-menu" role="menu">
                {selectedMod.mode !== 'music' && (
                  <button
                    type="button"
                    role="menuitem"
                    className="hc-portal-more-item"
                    onClick={() => {
                      setMoreMenuOpen(false)
                      onDuplicate(selectedPlacement.moduleId)
                    }}
                  >
                    复制模块
                  </button>
                )}
                <button
                  type="button"
                  role="menuitem"
                  className="hc-portal-more-item"
                  onClick={() => {
                    setMoreMenuIdSafe()
                    onChange(placements.filter((p) => p.moduleId !== selectedPlacement.moduleId))
                    setSelectedId(null)
                  }}
                >
                  本端隐藏
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="hc-portal-more-item hc-portal-more-item-danger"
                  onClick={() => {
                    setMoreMenuOpen(false)
                    onRemove(selectedPlacement.moduleId)
                  }}
                >
                  移除模块
                </button>
              </div>
            )}
          </div>
          <button
            type="button"
            className="hc-portal-action hc-portal-quick-dock-close"
            onClick={() => setSelectedId(null)}
            aria-label="取消选中"
          >
            ✕
          </button>
        </div>
      </div>
    )
  }

  function setMoreMenuIdSafe() {
    setMoreMenuOpen(false)
  }

  return (
    <>
      <p className="hc-hint hc-portal-editor-hint">
        轻编模式：点按任意模块即可在顶部操作栏编辑内容、整行/逐项排序、切换半宽/整行或信息流/入口。
      </p>
      <div
        className="hc-portal-grid-editor hc-portal-quick-editor"
        onClick={(event) => {
          if (event.target === event.currentTarget && selectedId) setSelectedId(null)
        }}
      >
        {renderDock()}
        <PortalGrid
          {...view}
          layouts={view.layouts}
          device={device}
          selectedId={selectedId}
          onSelectModule={(id) => {
            if (ordered.some((p) => p.moduleId === id)) setSelectedId(id)
          }}
        />
        {!placements.length && (
          <p className="hc-portal-grid-empty">
            还没有模块。点「插件」添加图片、音乐、文字或内容模块，也可以直接点「快速排布」。
          </p>
        )}
      </div>
    </>
  )
}
