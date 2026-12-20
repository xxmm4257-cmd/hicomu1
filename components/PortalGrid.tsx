'use client'

import { useEffect, useLayoutEffect, useRef, useSyncExternalStore, type ComponentProps, type CSSProperties, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react'
import { PORTAL_COLUMNS, resolvePortalPlacements } from '@/lib/portal-layout'
import { effectiveModuleView } from '@/lib/portal-studio-modules'
import type { PortalDevice, PortalLayouts, PortalPlacement } from '@/lib/types'
import { PortalModuleView } from './PortalModules'

const useIsomorphicLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect

const mediaQuery = '(max-width: 767px)'
function subscribe(listener: () => void) {
  const media = window.matchMedia(mediaQuery)
  media.addEventListener('change', listener)
  return () => media.removeEventListener('change', listener)
}
const browserDevice = (): PortalDevice => window.matchMedia(mediaQuery).matches ? 'mobile' : 'desktop'
const serverDevice = (): PortalDevice => 'desktop'

export type PortalGridProps = Omit<ComponentProps<typeof PortalModuleView>, 'module' | 'stream' | 'presentation'> & {
  layouts: PortalLayouts
  modules: ComponentProps<typeof PortalModuleView>['module'][]
  streams: NonNullable<ComponentProps<typeof PortalModuleView>['stream']>[]
  device?: PortalDevice
  renderControls?: (placement: PortalPlacement) => ReactNode
  selectedId?: string | null
  onSelectModule?: (id: string) => void
  onCellPointerDown?: (event: ReactPointerEvent<HTMLDivElement>, placement: PortalPlacement) => void
  centered?: boolean
}

export function PortalGrid({ layouts, modules, streams, device, renderControls, selectedId, onSelectModule, onCellPointerDown, centered = false, ...view }: PortalGridProps) {
  const viewportDevice = useSyncExternalStore(subscribe, browserDevice, serverDevice)
  const active = device ?? viewportDevice
  const items = resolvePortalPlacements(layouts[active], modules)
  const byId = new Map(streams.map((stream) => [stream.moduleId, stream]))
  const gridRef = useRef<HTMLDivElement>(null)
  const cols = PORTAL_COLUMNS[active]
  const placementsRef = useRef<PortalPlacement[]>([])
  placementsRef.current = items.map((item) => item.placement)
  const layoutKey = items
    .map(({ placement: p }) => `${p.moduleId}:${p.x},${p.y},${p.w},${p.h}`)
    .join('|')

  // Compact vertical gaps caused by taller sibling modules in adjacent columns stretching a shared grid row.
  // Skip compaction in centered Bento mode so multi-row cards stay flush with adjacent stacked tiles.
  useIsomorphicLayoutEffect(() => {
    const grid = gridRef.current
    if (!grid) return
    const cells = Array.from(grid.children).filter((el): el is HTMLElement =>
      el instanceof HTMLElement && el.classList.contains('hc-portal-grid-cell'),
    )
    if (centered || active === 'mobile') {
      for (const cell of cells) cell.style.top = ''
      grid.style.marginBottom = ''
      return
    }
    let rafId: number | null = null
    let running = false
    const compact = () => {
      if (running || grid.closest('[data-dragging="true"]')) return
      running = true
      try {
        const currentPlacements = placementsRef.current
        if (!cells.length || !currentPlacements.length) {
          if (grid.style.marginBottom) grid.style.marginBottom = ''
          return
        }
        const css = getComputedStyle(grid)
        const rowGap = Number.parseFloat(css.rowGap) || 12
        const paddingTop = Number.parseFloat(css.paddingTop) || 0
        const paddingBottom = Number.parseFloat(css.paddingBottom) || 0

        // Phase 1: reset inline shifts so offsetTop reflects true un-compacted CSS Grid coordinates.
        for (const cell of cells) if (cell.style.top) cell.style.top = ''
        if (grid.style.marginBottom) grid.style.marginBottom = ''

        const byModule = new Map<string, HTMLElement>()
        for (const cell of cells) {
          const id = cell.dataset.moduleId
          if (id) byModule.set(id, cell)
        }

        const ordered = [...currentPlacements].sort((a, b) => a.y - b.y || a.x - b.x)

        // Phase 2: batch all DOM layout reads together to trigger at most one reflow.
        const gridHeight = grid.offsetHeight
        const measured: Array<{
          placement: PortalPlacement
          cell: HTMLElement
          naturalTop: number
          height: number
        }> = []
        for (const p of ordered) {
          const cell = byModule.get(p.moduleId)
          if (!cell) continue
          measured.push({
            placement: p,
            cell,
            naturalTop: cell.offsetTop,
            height: cell.offsetHeight,
          })
        }

        // Phase 3: compute shifts in memory, then batch all style writes.
        const skyline = new Array<number>(cols).fill(paddingTop)
        const prevRowEnd = new Array<number>(cols).fill(0)
        let maxCompactedBottom = paddingTop
        const pendingTops: Array<[HTMLElement, string]> = []

        for (const item of measured) {
          const { placement: p, cell, naturalTop, height } = item
          const endCol = Math.min(cols, p.x + p.w)
          let colBottom = paddingTop
          let maxPrevY = 0
          for (let c = Math.max(0, p.x); c < endCol; c++) {
            if (skyline[c] > colBottom) colBottom = skyline[c]
            if (prevRowEnd[c] > maxPrevY) maxPrevY = prevRowEnd[c]
          }
          const emptyRows = Math.max(0, p.y - maxPrevY)
          const targetTop = colBottom + emptyRows * (32 + rowGap)
          const shift = Math.min(0, targetTop - naturalTop)
          const roundedShift = shift < -0.5 ? Math.round(shift) : 0
          const nextTop = roundedShift < 0 ? `${roundedShift}px` : ''
          pendingTops.push([cell, nextTop])
          const actualTop = naturalTop + roundedShift
          const actualBottom = actualTop + height
          if (actualBottom > maxCompactedBottom) maxCompactedBottom = actualBottom
          for (let c = Math.max(0, p.x); c < endCol; c++) {
            skyline[c] = actualBottom + rowGap
            prevRowEnd[c] = Math.max(prevRowEnd[c], p.y + p.h)
          }
        }

        const trailing = Math.max(0, Math.round(gridHeight - maxCompactedBottom - paddingBottom))
        const nextMargin = trailing > 1 ? `-${trailing}px` : ''

        for (const [cell, nextTop] of pendingTops) {
          if (cell.style.top !== nextTop) cell.style.top = nextTop
        }
        if (grid.style.marginBottom !== nextMargin) grid.style.marginBottom = nextMargin
      } finally {
        running = false
      }
    }

    const scheduleCompact = () => {
      if (rafId !== null) return
      rafId = window.requestAnimationFrame(() => {
        rafId = null
        compact()
      })
    }

    compact()
    const ro = new ResizeObserver(scheduleCompact)
    ro.observe(grid)
    for (const cell of cells) ro.observe(cell)
    return () => {
      if (rafId !== null) window.cancelAnimationFrame(rafId)
      ro.disconnect()
      for (const cell of cells) cell.style.top = ''
      grid.style.marginBottom = ''
    }
  }, [active, cols, layoutKey, centered])

  const minX = items.length > 0 ? Math.min(...items.map(({ placement }) => placement.x)) : 0
  const maxEnd = items.length > 0 ? Math.max(...items.map(({ placement }) => Math.min(cols, placement.x + placement.w))) : cols
  const usedCols = maxEnd - minX
  const compactCenterCols = centered && !renderControls && usedCols > 0 && usedCols < cols
  const gridCols = compactCenterCols ? usedCols : cols
  const gridStyle: CSSProperties = {
    gridTemplateColumns: `repeat(${gridCols}, minmax(0, 1fr))`,
    ...(compactCenterCols
      ? {
          width: `min(100%, ${Math.max(320, Math.round((usedCols / cols) * 720))}px)`,
          marginInline: 'auto',
        }
      : {}),
  }

  return (
    <div
      ref={gridRef}
      className="hc-portal-grid"
      data-portal-device={active}
      data-portal-centered={centered ? 'true' : undefined}
      style={gridStyle}
    >
      {(() => {
        const AUTO_MOUNT_WIDGET_LIMIT = 3
        let customWidgetIndex = 0
        return items.map(({ module, placement }) => {
          const isCustomWidget =
            module.mode === 'widget' &&
            module.plugin.kind === 'community' &&
            placement.presentation !== 'entry'
          const deferWidget = isCustomWidget && customWidgetIndex++ >= AUTO_MOUNT_WIDGET_LIMIT
          return (
            <div key={module.id} className="hc-portal-grid-cell" data-module-id={module.id}
              data-module-mode={module.mode}
              data-effective-view={effectiveModuleView(module, placement)}
              data-span-h={placement.h > 1 ? 'multi' : 'single'}
              data-selected={renderControls || onSelectModule ? selectedId === module.id : undefined}
              onPointerDown={onCellPointerDown ? (event) => onCellPointerDown(event, placement) : undefined}
              onClick={onSelectModule ? (event) => {
                const target = event.target as Element
                if (!target.closest('button, input, select, textarea, audio, video, .hc-portal-ext-bar')) {
                  onSelectModule(module.id)
                }
              } : undefined}
              style={{
                gridColumn: `${(compactCenterCols ? placement.x - minX : placement.x) + 1} / span ${placement.w}`,
                gridRow: `${placement.y + 1} / span ${placement.h}`,
                '--hc-span-h': placement.h,
              } as CSSProperties}>
              {renderControls?.(placement)}
              <PortalModuleView
                {...view}
                module={module}
                stream={byId.get(module.id)}
                presentation={placement.presentation}
                deferWidget={deferWidget}
              />
            </div>
          )
        })
      })()}
    </div>
  )
}
