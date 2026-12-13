'use client'

import {
  useEffect,
  useRef,
  useState,
  type DragEvent as ReactDragEvent,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react'
import { placementFits, placementsOverlap, PORTAL_COLUMNS } from '@/lib/portal-layout'
import { snapPortalPlacement, type PortalGridHandle, type CanvasGuide } from '@/lib/portal-layout-guides'
import { isStreamablePlugin, moduleModesFor } from '@/lib/portal-modules'
import {
  effectiveModuleView,
  findNarrowSlotInRow,
  movePlacementToRowGap,
  type StudioDropTarget,
} from '@/lib/portal-studio-modules'
import type { PortalDevice, PortalModuleMode, PortalPlacement } from '@/lib/types'
import { PortalGrid, type PortalGridProps } from './PortalGrid'

type Props = Omit<PortalGridProps, 'device' | 'renderControls' | 'selectedId' | 'onSelectModule' | 'onCellPointerDown'> & {
  device: PortalDevice
  onChange: (placements: PortalPlacement[]) => void
  disabled?: boolean
  onOpenSettings: (id: string) => void
  onDuplicate: (id: string) => void
  onRemove: (id: string) => void
  onSwitchView?: (placement: PortalPlacement, nextView: PortalModuleMode) => void
  draggingPalettePluginId?: string | null
  onPaletteDrop?: (target: StudioDropTarget, pluginKey?: string) => void
}

type Track = { size: number; gap: number; sizes: number[] }
function track(css: string, gap: number, fallback: number): Track {
  const sizes = css.match(/\d+(?:\.\d+)?px/g)?.map(Number.parseFloat) ?? []
  return { size: fallback, gap, sizes }
}
function trackPixel(t: Track, unit: number): number {
  const i = Math.floor(unit)
  let px = 0
  for (let row = 0; row < i; row++) px += (t.sizes[row] ?? t.size) + t.gap
  return px + (unit - i) * ((t.sizes[i] ?? t.size) + t.gap)
}
function trackUnit(t: Track, px: number): number {
  for (let i = 0; i < t.sizes.length; i++) {
    const step = t.sizes[i] + t.gap
    if (px < step) return i + px / step
    px -= step
  }
  return t.sizes.length + px / (t.size + t.gap)
}

type PeerBox = { placement: PortalPlacement; left: number; top: number; width: number; height: number }
type RowGapCut = { y: number; topPx: number }

type Gesture = {
  pointer: number
  origin: PortalPlacement
  startX: number
  startY: number
  engaged: boolean
  columns: Track
  rows: Track
  handle: PortalGridHandle
  next: PortalPlacement
  gridLeft: number
  gridTop: number
  peerBoxes: PeerBox[]
  rowCuts: RowGapCut[]
  swap: PeerBox | null
  insertCut: RowGapCut | null
}

type PalettePreview =
  | { kind: 'row'; y: number; topPx: number }
  | { kind: 'slot'; x: number; y: number; w: number; h: number; left: number; top: number; width: number; height: number }

const DRAG_THRESHOLD_PX = 5
const GAP_SNAP_PX = 9

function computeRowCuts(
  grid: Element,
  frameRect: DOMRect,
  list: readonly PortalPlacement[],
): { cuts: RowGapCut[]; bands: Array<{ y: number; top: number; bottom: number }> } {
  const boxById = new Map<string, { top: number; bottom: number }>()
  for (const el of grid.querySelectorAll<HTMLElement>('.hc-portal-grid-cell[data-module-id]')) {
    const id = el.dataset.moduleId
    if (!id) continue
    const r = el.getBoundingClientRect()
    boxById.set(id, { top: r.top - frameRect.top, bottom: r.bottom - frameRect.top })
  }
  const byRow = new Map<number, { top: number; bottom: number; maxEndY: number }>()
  for (const p of list) {
    const b = boxById.get(p.moduleId)
    if (!b) continue
    const cur = byRow.get(p.y)
    if (!cur) {
      byRow.set(p.y, { top: b.top, bottom: b.bottom, maxEndY: p.y + p.h })
    } else {
      cur.top = Math.min(cur.top, b.top)
      cur.bottom = Math.max(cur.bottom, b.bottom)
      cur.maxEndY = Math.max(cur.maxEndY, p.y + p.h)
    }
  }
  const sorted = [...byRow.entries()].sort((a, b) => a[0] - b[0])
  if (sorted.length === 0) return { cuts: [{ y: 0, topPx: 8 }], bands: [] }

  const cuts: RowGapCut[] = []
  const bands: Array<{ y: number; top: number; bottom: number }> = []
  cuts.push({ y: 0, topPx: Math.max(2, sorted[0][1].top - 6) })
  for (let i = 0; i < sorted.length; i++) {
    const [rowY, band] = sorted[i]
    bands.push({ y: rowY, top: band.top, bottom: band.bottom })
    const next = sorted[i + 1]
    if (next) {
      const [nextY, nextBand] = next
      cuts.push({ y: nextY, topPx: (band.bottom + nextBand.top) / 2 })
    } else {
      cuts.push({ y: band.maxEndY, topPx: band.bottom + 8 })
    }
  }
  return { cuts, bands }
}

export function PortalGridEditor({
  device,
  onChange,
  disabled,
  onOpenSettings,
  onDuplicate,
  onRemove,
  onSwitchView,
  draggingPalettePluginId,
  onPaletteDrop,
  ...view
}: Props) {
  const frame = useRef<HTMLDivElement>(null)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [moreMenuId, setMoreMenuId] = useState<string | null>(null)
  const gesture = useRef<Gesture | null>(null)
  const cleanupGesture = useRef<(() => void) | null>(null)
  useEffect(() => () => cleanupGesture.current?.(), [])

  useEffect(() => {
    if (!selectedId && !moreMenuId) return
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape') return
      if (document.querySelector('dialog[open]')) return
      if (moreMenuId) {
        setMoreMenuId(null)
        return
      }
      setSelectedId(null)
    }
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Element | null
      if (!target) return
      if (moreMenuId && !target.closest('.hc-portal-more-wrap')) {
        setMoreMenuId(null)
      }
      if (selectedId && !target.closest('.hc-portal-grid-cell, .hc-portal-ext-bar, dialog')) {
        setSelectedId(null)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('pointerdown', onPointerDown, true)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('pointerdown', onPointerDown, true)
    }
  }, [selectedId, moreMenuId])

  const [motion, setMotion] = useState<{ placement: PortalPlacement; guides: CanvasGuide[] } | null>(null)
  const [swapTarget, setSwapTarget] = useState<PeerBox | null>(null)
  const [insertLine, setInsertLine] = useState<RowGapCut | null>(null)
  const [palettePreview, setPalettePreview] = useState<PalettePreview | null>(null)
  const palettePreviewRef = useRef<PalettePreview | null>(null)

  const placements = view.layouts[device]
  const displayed = motion && !insertLine
    ? placements.map((p) => (p.moduleId === motion.placement.moduleId ? motion.placement : p))
    : placements
  const titles = new Map(view.modules.map((m) => [m.id, m.title ?? m.plugin.name]))
  const peers = (id: string) => placements.filter((p) => p.moduleId !== id)
  const valid = (p: PortalPlacement) =>
    Number.isInteger(p.x) &&
    Number.isInteger(p.y) &&
    Number.isInteger(p.w) &&
    Number.isInteger(p.h) &&
    placementFits(p, device) &&
    !peers(p.moduleId).some((other) => placementsOverlap(p, other))

  function update(next: PortalPlacement) {
    if (valid(next)) onChange(placements.map((p) => (p.moduleId === next.moduleId ? next : p)))
  }

  function start(
    event: ReactPointerEvent<HTMLElement>,
    placement: PortalPlacement,
    handle: PortalGridHandle,
    immediate = false,
  ) {
    if (disabled || event.button !== 0 || gesture.current) return
    const grid = frame.current?.querySelector('.hc-portal-grid')
    if (!grid || !frame.current) return
    const css = getComputedStyle(grid)
    const rect = grid.getBoundingClientRect()
    const frameRect = frame.current.getBoundingClientRect()
    const peerList = peers(placement.moduleId)
    const peerById = new Map(peerList.map((p) => [p.moduleId, p]))
    const peerBoxes: PeerBox[] = []
    for (const el of grid.querySelectorAll<HTMLElement>('.hc-portal-grid-cell[data-module-id]')) {
      const peer = el.dataset.moduleId ? peerById.get(el.dataset.moduleId) : undefined
      if (!peer) continue
      const r = el.getBoundingClientRect()
      peerBoxes.push({
        placement: peer,
        left: r.left - frameRect.left,
        top: r.top - frameRect.top,
        width: r.width,
        height: r.height,
      })
    }
    const { cuts: rowCuts } = computeRowCuts(grid, frameRect, peerList)
    if (immediate) {
      event.preventDefault()
    }
    gesture.current = {
      pointer: event.pointerId,
      origin: placement,
      next: placement,
      handle,
      engaged: immediate,
      startX: event.clientX,
      startY: event.clientY,
      gridLeft: rect.left,
      gridTop: rect.top,
      peerBoxes,
      rowCuts,
      swap: null,
      insertCut: null,
      columns: track(css.gridTemplateColumns, Number.parseFloat(css.columnGap) || 0, rect.width / PORTAL_COLUMNS[device]),
      rows: track(css.gridTemplateRows, Number.parseFloat(css.rowGap) || 0, 32),
    }
    const up = (nativeEvent: PointerEvent) => end(nativeEvent)
    const cancel = (nativeEvent: PointerEvent) => end(nativeEvent, true)
    window.addEventListener('pointermove', move, true)
    window.addEventListener('pointerup', up, true)
    window.addEventListener('pointercancel', cancel, true)
    window.addEventListener('blur', reset)
    cleanupGesture.current = () => {
      window.removeEventListener('pointermove', move, true)
      window.removeEventListener('pointerup', up, true)
      window.removeEventListener('pointercancel', cancel, true)
      window.removeEventListener('blur', reset)
    }
  }

  function handleCellPointerDown(event: ReactPointerEvent<HTMLDivElement>, placement: PortalPlacement) {
    if (disabled || event.button !== 0) return
    const target = event.target as Element | null
    if (!target) return
    if (target.closest('button, input, select, textarea, audio, video, .hc-portal-ext-bar, .hc-portal-grid-handle')) {
      return
    }
    setMoreMenuId(null)
    start(event, placement, 'move', false)
  }

  function move(event: PointerEvent) {
    const g = gesture.current
    if (!g || g.pointer !== event.pointerId) return
    if (!g.engaged) {
      const dist = Math.hypot(event.clientX - g.startX, event.clientY - g.startY)
      if (dist < DRAG_THRESHOLD_PX) return
      g.engaged = true
      setSelectedId(g.origin.moduleId)
      setMoreMenuId(null)
    }
    event.preventDefault()
    const moving = g.handle === 'move'
    const { origin, columns, rows } = g

    if (moving && frame.current) {
      const frameRect = frame.current.getBoundingClientRect()
      const px = event.clientX - frameRect.left
      const py = event.clientY - frameRect.top

      // Check if the pointer is hovering over an empty side-by-side slot on a partially filled row.
      // When aiming for an empty slot, let normal grid snap fill it instead of hijacking with row-gap insertion.
      const pointerCol = trackUnit(columns, Math.max(0, event.clientX - g.gridLeft))
      const pointerRow = Math.max(0, Math.floor(trackUnit(rows, Math.max(0, event.clientY - g.gridTop))))
      const overEmptySlot = Boolean(findNarrowSlotInRow(peers(origin.moduleId), device, pointerRow, pointerCol))

      // 1. Check horizontal row-gap insertion lines (only when not aiming at an empty slot)
      let nearestCut: RowGapCut | null = null
      if (!overEmptySlot) {
        let nearestDist = GAP_SNAP_PX
        for (const cut of g.rowCuts) {
          const d = Math.abs(py - cut.topPx)
          if (d < nearestDist) {
            nearestDist = d
            nearestCut = cut
          }
        }
      }
      if (nearestCut) {
        if (g.insertCut?.y !== nearestCut.y) {
          g.insertCut = nearestCut
          setInsertLine(nearestCut)
        }
        if (g.swap) {
          g.swap = null
          setSwapTarget(null)
        }
        setMotion({ placement: g.origin, guides: [] })
        return
      }
      if (g.insertCut) {
        g.insertCut = null
        setInsertLine(null)
      }

      // 2. Check inner center zone of peer blocks for swap (avoid accidental swaps when aiming for adjacent gaps)
      const target = overEmptySlot
        ? null
        : g.peerBoxes.find((b) => {
            const insetX = Math.min(20, b.width * 0.2)
            const insetY = Math.min(18, b.height * 0.25)
            return (
              px >= b.left + insetX &&
              px <= b.left + b.width - insetX &&
              py >= b.top + insetY &&
              py <= b.top + b.height - insetY
            )
          }) ?? null
      if (target?.placement.moduleId !== g.swap?.placement.moduleId) {
        g.swap = target
        setSwapTarget(target)
      }
    }

    const x = trackUnit(columns, trackPixel(columns, moving ? origin.x : origin.x + origin.w) + event.clientX - g.startX)
    const y = trackUnit(rows, trackPixel(rows, moving ? origin.y : origin.y + origin.h) + event.clientY - g.startY)
    const draft = moving ? { ...origin, x, y } : { ...origin, w: x - origin.x, h: y - origin.y }
    const result = snapPortalPlacement({
      device,
      draft,
      peers: peers(origin.moduleId),
      handle: g.handle,
      cellPx: {
        x: (columns.sizes[origin.x] ?? columns.size) + columns.gap,
        y: (rows.sizes[origin.y] ?? rows.size) + rows.gap,
      },
    })
    if (valid(result.placement)) {
      g.next = result.placement
      setMotion(result)
    } else {
      setMotion({ placement: g.next, guides: [] })
    }
  }

  function reset() {
    cleanupGesture.current?.()
    cleanupGesture.current = null
    gesture.current = null
    setMotion(null)
    setSwapTarget(null)
    setInsertLine(null)
  }

  function end(event: PointerEvent, cancel = false) {
    const g = gesture.current
    if (!g || g.pointer !== event.pointerId) return
    reset()
    if (cancel) return
    if (!g.engaged) {
      // Treated as a simple click: toggle/select the block.
      setSelectedId(g.origin.moduleId)
      return
    }
    if (g.insertCut) {
      const moved = movePlacementToRowGap(placements, device, g.origin.moduleId, g.insertCut.y)
      if (moved) onChange(moved)
      return
    }
    if (g.swap) {
      const a = g.origin
      const b = g.swap.placement
      const cols = PORTAL_COLUMNS[device]
      const clampX = (x: number, w: number) => Math.max(0, Math.min(x, cols - w))
      const nextA = { ...a, x: clampX(b.x, a.w), y: b.y }
      const nextB = { ...b, x: clampX(a.x, b.w), y: a.y }
      const others = placements.filter((p) => p.moduleId !== a.moduleId && p.moduleId !== b.moduleId)
      const ok = (p: PortalPlacement) => placementFits(p, device) && !others.some((o) => placementsOverlap(p, o))
      const keepSize = ok(nextA) && ok(nextB) && !placementsOverlap(nextA, nextB)
      const finalA = keepSize ? nextA : { ...a, x: b.x, y: b.y, w: b.w, h: b.h }
      const finalB = keepSize ? nextB : { ...b, x: a.x, y: a.y, w: a.w, h: a.h }
      onChange(placements.map((p) => (p.moduleId === a.moduleId ? finalA : p.moduleId === b.moduleId ? finalB : p)))
      return
    }
    if (g.origin !== g.next) update(g.next)
  }

  function computePaletteDrop(clientX: number, clientY: number): PalettePreview | null {
    const frameEl = frame.current
    const grid = frameEl?.querySelector('.hc-portal-grid')
    if (!frameEl || !grid) return { kind: 'row', y: 0, topPx: 8 }
    const frameRect = frameEl.getBoundingClientRect()
    const gridRect = grid.getBoundingClientRect()
    const css = getComputedStyle(grid)
    const cols = track(css.gridTemplateColumns, Number.parseFloat(css.columnGap) || 0, gridRect.width / PORTAL_COLUMNS[device])
    const px = clientX - gridRect.left
    const py = clientY - frameRect.top
    const { cuts, bands } = computeRowCuts(grid, frameRect, placements)

    // Check if pointer is inside a partially occupied row's open column span (narrow side-by-side slot)
    const hitBand = bands.find((b) => py >= b.top + 10 && py <= b.bottom - 10)
    if (hitBand) {
      const col = trackUnit(cols, Math.max(0, px))
      const slot = findNarrowSlotInRow(placements, device, hitBand.y, col)
      if (slot) {
        const left = gridRect.left - frameRect.left + trackPixel(cols, slot.x)
        const width = trackPixel(cols, slot.x + slot.w) - trackPixel(cols, slot.x) - cols.gap
        return {
          kind: 'slot',
          ...slot,
          left,
          top: hitBand.top,
          width: Math.max(40, width),
          height: Math.max(44, hitBand.bottom - hitBand.top),
        }
      }
    }

    // Otherwise snap to nearest row gap for full-width insertion
    let nearest = cuts[0]
    let minD = Number.POSITIVE_INFINITY
    for (const cut of cuts) {
      const d = Math.abs(py - cut.topPx)
      if (d < minD) {
        minD = d
        nearest = cut
      }
    }
    return { kind: 'row', y: nearest.y, topPx: nearest.topPx }
  }

  function handlePaletteDragOver(event: ReactDragEvent<HTMLDivElement>) {
    if (!onPaletteDrop) return
    event.preventDefault()
    event.stopPropagation()
    event.dataTransfer.dropEffect = 'copy'
    const next = computePaletteDrop(event.clientX, event.clientY)
    palettePreviewRef.current = next
    setPalettePreview(next)
  }

  function handlePaletteDragLeave(event: ReactDragEvent<HTMLDivElement>) {
    if (!frame.current?.contains(event.relatedTarget as Node | null)) {
      palettePreviewRef.current = null
      setPalettePreview(null)
    }
  }

  function handlePaletteDrop(event: ReactDragEvent<HTMLDivElement>) {
    if (!onPaletteDrop) return
    event.preventDefault()
    event.stopPropagation()
    const preview = palettePreviewRef.current ?? computePaletteDrop(event.clientX, event.clientY)
    palettePreviewRef.current = null
    setPalettePreview(null)
    const pluginKey =
      event.dataTransfer.getData('application/x-hicomu-plugin') ||
      event.dataTransfer.getData('text/plain') ||
      undefined
    const target: StudioDropTarget =
      preview?.kind === 'slot'
        ? { kind: 'slot', x: preview.x, y: preview.y, w: preview.w, h: preview.h }
        : { kind: 'row', y: preview?.y ?? placements.reduce((m, p) => Math.max(m, p.y + p.h), 0) }
    onPaletteDrop(target, pluginKey)
  }

  function key(event: KeyboardEvent<HTMLButtonElement>, placement: PortalPlacement, resize: boolean) {
    const direction = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key]
    if (!direction) return
    event.preventDefault()
    const [x, y] = direction
    update(resize ? { ...placement, w: placement.w + x, h: placement.h + y } : { ...placement, x: placement.x + x, y: placement.y + y })
  }

  function earlier(id: string) {
    const next = [...placements]
    const index = next.findIndex((p) => p.moduleId === id)
    if (index <= 0) return
    ;[next[index - 1], next[index]] = [next[index], next[index - 1]]
    onChange(next)
  }

  function tools(placement: PortalPlacement) {
    const label = titles.get(placement.moduleId) ?? '模块'
    const active = selectedId === placement.moduleId
    if (!active) return null
    const mod = view.modules.find((module) => module.id === placement.moduleId)
    if (!mod) return null

    const modes = moduleModesFor(mod.plugin.id)
    const canSwitchView = modes.length > 1 && modes.includes('entry')
    const richMode: PortalModuleMode = modes.find((m) => m !== 'entry') ?? 'stream'
    const richLabel = richMode === 'widget' ? '组件' : '信息流'
    const currentView = effectiveModuleView(mod, placement)
    const isEntry = currentView === 'entry'
    const placeBelow = placement.y === 0
    const menuOpen = moreMenuId === placement.moduleId

    function switchTo(target: PortalModuleMode) {
      if (target === currentView) return
      if (onSwitchView) {
        onSwitchView(placement, target)
        return
      }
      update({ ...placement, presentation: target === 'entry' ? 'entry' : undefined })
    }

    return (
      <div className="hc-portal-grid-tools">
        <div
          className={`hc-portal-ext-bar${placeBelow ? ' hc-portal-ext-bar-below' : ''}`}
          role="toolbar"
          aria-label={`${label} 操作`}
          onPointerDown={(e) => e.stopPropagation()}
        >
          <span className="hc-portal-ext-name" title={label}>{label}</span>
          <span className="hc-portal-block-sep" aria-hidden="true" />
          <button
            type="button"
            className="hc-portal-action hc-portal-action-primary"
            data-settings
            disabled={disabled}
            onClick={() => {
              setMoreMenuId(null)
              onOpenSettings(placement.moduleId)
            }}
          >
            设置
          </button>
          {canSwitchView && (
            <div className="hc-portal-view-seg" role="group" aria-label="呈现形态">
              <button
                type="button"
                className={`hc-portal-seg-btn${!isEntry ? ' hc-portal-seg-btn-active' : ''}`}
                aria-pressed={!isEntry}
                disabled={disabled}
                onClick={() => switchTo(richMode)}
              >
                {richLabel}
              </button>
              <button
                type="button"
                className={`hc-portal-seg-btn${isEntry ? ' hc-portal-seg-btn-active' : ''}`}
                aria-pressed={isEntry}
                disabled={disabled}
                onClick={() => switchTo('entry')}
              >
                入口
              </button>
            </div>
          )}
          <div className="hc-portal-more-wrap">
            <button
              type="button"
              className="hc-portal-action"
              aria-haspopup="menu"
              aria-expanded={menuOpen}
              aria-label="更多操作"
              disabled={disabled}
              onClick={() => setMoreMenuId((cur) => (cur === placement.moduleId ? null : placement.moduleId))}
            >
              ⋯
            </button>
            {menuOpen && (
              <div className="hc-portal-more-menu" role="menu">
                {mod.mode !== 'music' && (
                  <button
                    type="button"
                    role="menuitem"
                    className="hc-portal-more-item"
                    onClick={() => {
                      setMoreMenuId(null)
                      onDuplicate(placement.moduleId)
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
                    setMoreMenuId(null)
                    earlier(placement.moduleId)
                  }}
                >
                  阅读顺序提前 ↑
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="hc-portal-more-item"
                  onClick={() => {
                    setMoreMenuId(null)
                    onChange(peers(placement.moduleId))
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
                    setMoreMenuId(null)
                    onRemove(placement.moduleId)
                  }}
                >
                  移除模块
                </button>
              </div>
            )}
          </div>
        </div>
        <button
          type="button"
          disabled={disabled}
          aria-label={`缩放：${label}（可用方向键）`}
          title="拖动右下角缩放（可用方向键）"
          className="hc-portal-grid-handle hc-portal-grid-handle-southeast"
          onPointerDown={(event) => {
            event.stopPropagation()
            start(event, placement, 'southeast', true)
          }}
          onKeyDown={(event) => key(event, placement, true)}
        >
          <span aria-hidden="true">↘</span>
        </button>
      </div>
    )
  }

  const activeGesture = gesture.current
  const streamablePalette = draggingPalettePluginId ? isStreamablePlugin(draggingPalettePluginId) : false

  return (
    <>
      <p className="hc-hint hc-portal-editor-hint">
        点击模块选中，直接按住模块拖动可插入行间、并排或换位；拖到右下角可缩放（⌘/Ctrl+Z 撤销）。
      </p>
      <div
        ref={frame}
        className="hc-portal-grid-editor"
        data-dragging={Boolean(motion || insertLine)}
        onDragOver={handlePaletteDragOver}
        onDragLeave={handlePaletteDragLeave}
        onDrop={handlePaletteDrop}
        onClick={(event) => {
          if (event.target === frame.current && selectedId) setSelectedId(null)
        }}
      >
        <PortalGrid
          {...view}
          layouts={{ ...view.layouts, [device]: displayed }}
          device={device}
          renderControls={tools}
          selectedId={selectedId}
          onSelectModule={setSelectedId}
          onCellPointerDown={handleCellPointerDown}
        />
        {!placements.length && (
          <p className="hc-portal-grid-empty">
            这一端还没有放置模块。把左侧插件拖到这里即可插入，或点「快速开始」一键编排。
          </p>
        )}
        {activeGesture?.engaged && insertLine && (
          <div className="hc-portal-insert-line" style={{ top: insertLine.topPx }} aria-hidden="true">
            <span>松手插入到此处</span>
          </div>
        )}
        {palettePreview?.kind === 'row' && (
          <div className="hc-portal-insert-line" style={{ top: palettePreview.topPx }} aria-hidden="true">
            <span>{streamablePalette ? '松手插入整行 · 信息流' : '松手插入整行'}</span>
          </div>
        )}
        {palettePreview?.kind === 'slot' && (
          <div
            className="hc-portal-slot-preview"
            style={{
              left: palettePreview.left,
              top: palettePreview.top,
              width: palettePreview.width,
              height: palettePreview.height,
            }}
            aria-hidden="true"
          >
            <span>{streamablePalette ? '并排放入 · 入口卡片' : '并排放入此处'}</span>
          </div>
        )}
        {activeGesture?.engaged && motion && !swapTarget && !insertLine && (
          <div className="hc-portal-motion-badge" aria-hidden="true">
            列 {motion.placement.x + 1}–{motion.placement.x + motion.placement.w} / {PORTAL_COLUMNS[device]} · 行 {motion.placement.y + 1}（宽 {motion.placement.w} × 高 {motion.placement.h}）
          </div>
        )}
        {activeGesture?.engaged && swapTarget && !insertLine && (
          <div
            aria-hidden="true"
            className="hc-portal-swap-target"
            style={{ left: swapTarget.left, top: swapTarget.top, width: swapTarget.width, height: swapTarget.height }}
          >
            <span>松开以交换位置</span>
          </div>
        )}
        {activeGesture?.engaged &&
          !swapTarget &&
          !insertLine &&
          motion?.guides.map(({ axis, coordinate }) => {
            const t = axis === 'x' ? activeGesture.columns : activeGesture.rows
            const pixel = Math.max(0, trackPixel(t, coordinate) - t.gap / 2)
            return (
              <div
                key={axis}
                aria-hidden="true"
                className={`hc-portal-guide hc-portal-guide-${axis}`}
                style={axis === 'x' ? { left: pixel } : { top: pixel }}
              />
            )
          })}
      </div>
    </>
  )
}
