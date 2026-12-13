import { placementFits, placementsOverlap, PORTAL_COLUMNS, PORTAL_MAX_ROWS } from './portal-layout'
import type { PortalConfig, PortalDevice, PortalLayouts, PortalModule, PortalPlacement } from './types'

export type StudioModuleAction = { type: 'hide'; id: string; device: PortalDevice } | { type: 'remove'; id: string }

export type StudioDropTarget =
  | { kind: 'row'; y: number }
  | { kind: 'slot'; x: number; y: number; w: number; h: number }

export function applyStudioModuleAction(portal: PortalConfig, action: StudioModuleAction): PortalConfig {
  const { layouts } = portal
  const without = (device: PortalDevice) => layouts?.[device].filter((item) => item.moduleId !== action.id) ?? []
  if (action.type === 'hide') return layouts ? { ...portal, layouts: { ...layouts, [action.device]: without(action.device) } } : portal
  return {
    ...portal,
    modules: portal.modules.filter((item) => item.id !== action.id),
    ...(layouts ? { layouts: { desktop: without('desktop'), mobile: without('mobile') } } : {}),
  }
}

export function appendStudioPlacement(layouts: PortalLayouts, device: PortalDevice, id: string): PortalLayouts {
  const side = layouts[device]
  if (side.some((item) => item.moduleId === id)) return layouts
  const y = side.reduce((bottom, item) => Math.max(bottom, item.y + item.h), 0)
  if (y >= PORTAL_MAX_ROWS) return layouts
  const w = Math.min(4, PORTAL_COLUMNS[device])
  return { ...layouts, [device]: [...side, { moduleId: id, x: 0, y, w, h: 1 }] }
}

/**
 * Find the smallest row index >= `desiredY` that does not slice through any multi-row block.
 */
function cleanRowCut(side: readonly PortalPlacement[], desiredY: number): number {
  let y = Math.max(0, Math.min(PORTAL_MAX_ROWS - 1, Math.round(desiredY)))
  let changed = true
  while (changed) {
    changed = false
    for (const item of side) {
      if (item.y < y && item.y + item.h > y) {
        y = item.y + item.h
        changed = true
      }
    }
  }
  return y
}

/**
 * Insert a placement at row `insertY`, pushing all placements at or below `insertY` down
 * by `placement.h` so blocks can be dropped cleanly between two existing plugins.
 */
export function insertRowInPlacements(
  side: readonly PortalPlacement[],
  device: PortalDevice,
  insertY: number,
  placement: Omit<PortalPlacement, 'y'>,
): PortalPlacement[] | null {
  const cols = PORTAL_COLUMNS[device]
  const effectiveY = cleanRowCut(side, insertY)
  const w = Math.max(1, Math.min(cols, placement.w))
  const x = Math.max(0, Math.min(cols - w, placement.x))
  const h = Math.max(1, placement.h)
  const inserted: PortalPlacement = {
    moduleId: placement.moduleId,
    x,
    y: effectiveY,
    w,
    h,
    ...(placement.presentation ? { presentation: placement.presentation } : {}),
  }
  const shifted = side.map((item) =>
    item.y >= effectiveY ? { ...item, y: item.y + h } : item,
  )
  const next = [...shifted, inserted]
  if (!next.every((item) => placementFits(item, device))) return null
  return next
}

/**
 * Place a newly added module into a specific drop target on the active device:
 * - `row`: full-width row inserted at `target.y`, shifting lower modules down.
 * - `slot`: side-by-side placement inside an empty span; streamable/widget plugins default to `entry` card.
 */
export function insertStudioPlacement(
  layouts: PortalLayouts,
  device: PortalDevice,
  id: string,
  target: StudioDropTarget | null,
  options?: { entryOnNarrow?: boolean },
): PortalLayouts {
  const side = layouts[device]
  if (side.some((item) => item.moduleId === id)) return layouts
  const cols = PORTAL_COLUMNS[device]

  if (!target) {
    const bottomY = side.reduce((bottom, item) => Math.max(bottom, item.y + item.h), 0)
    const inserted = insertRowInPlacements(side, device, bottomY, { moduleId: id, x: 0, w: cols, h: 1 })
    return inserted ? { ...layouts, [device]: inserted } : appendStudioPlacement(layouts, device, id)
  }

  if (target.kind === 'row') {
    const inserted = insertRowInPlacements(side, device, target.y, { moduleId: id, x: 0, w: cols, h: 1 })
    return inserted ? { ...layouts, [device]: inserted } : appendStudioPlacement(layouts, device, id)
  }

  const slotPlacement: PortalPlacement = {
    moduleId: id,
    x: target.x,
    y: target.y,
    w: target.w,
    h: target.h,
    ...(options?.entryOnNarrow && target.w < cols ? { presentation: 'entry' } : {}),
  }
  if (placementFits(slotPlacement, device) && !side.some((item) => placementsOverlap(item, slotPlacement))) {
    return { ...layouts, [device]: [...side, slotPlacement] }
  }
  return appendStudioPlacement(layouts, device, id)
}

/**
 * Move an existing block into the horizontal gap at `insertY`, pushing lower blocks down
 * and collapsing any completely empty gap left behind.
 */
export function movePlacementToRowGap(
  side: readonly PortalPlacement[],
  device: PortalDevice,
  moduleId: string,
  insertY: number,
): PortalPlacement[] | null {
  const moving = side.find((item) => item.moduleId === moduleId)
  if (!moving) return null
  const peers = side.filter((item) => item.moduleId !== moduleId)
  const inserted = insertRowInPlacements(peers, device, insertY, {
    moduleId: moving.moduleId,
    x: moving.x,
    w: moving.w,
    h: moving.h,
    ...(moving.presentation ? { presentation: moving.presentation } : {}),
  })
  return inserted
}

/**
 * Given a row index and a column cursor `preferredCol`, find the contiguous unoccupied
 * column span in that row if the row is partially occupied (narrow / side-by-side slot).
 * Returns null if the row is completely empty (should be a full-width row) or full.
 */
export function findNarrowSlotInRow(
  side: readonly PortalPlacement[],
  device: PortalDevice,
  rowY: number,
  preferredCol: number,
): { x: number; y: number; w: number; h: number } | null {
  if (rowY < 0 || rowY >= PORTAL_MAX_ROWS) return null
  const cols = PORTAL_COLUMNS[device]
  const occupied = new Array<boolean>(cols).fill(false)
  let anyOccupied = false
  for (const item of side) {
    if (item.y <= rowY && item.y + item.h > rowY) {
      anyOccupied = true
      for (let c = Math.max(0, item.x); c < Math.min(cols, item.x + item.w); c++) {
        occupied[c] = true
      }
    }
  }
  if (!anyOccupied) return null
  const col = Math.max(0, Math.min(cols - 1, Math.floor(preferredCol)))
  if (occupied[col]) return null
  let start = col
  while (start > 0 && !occupied[start - 1]) start--
  let end = col + 1
  while (end < cols && !occupied[end]) end++
  const w = end - start
  if (w <= 0 || w >= cols) return null
  return { x: start, y: rowY, w, h: 1 }
}

/**
 * Unified effective view of a module on a given placement.
 * Eliminates the split between `module.mode` and `placement.presentation`.
 */
export function effectiveModuleView(
  module: Pick<PortalModule, 'mode'>,
  placement: Pick<PortalPlacement, 'presentation'>,
): PortalModule['mode'] {
  if (placement.presentation === 'entry') return 'entry'
  return module.mode
}

function isMobileCompactTile(
  placement: Pick<PortalPlacement, 'w' | 'presentation'>,
  module?: Pick<PortalModule, 'mode'>,
): boolean {
  const view = module ? effectiveModuleView(module, placement) : (placement.presentation ?? 'stream')
  if (view === 'header' || view === 'stream' || view === 'widget' || view === 'explore') {
    return false
  }
  return placement.w <= 6 && (placement.w <= 4 || view === 'entry')
}

/**
 * One-way desktop (12-col) → mobile (4-col) layout fitting.
 * Preserves desktop reading order `(y, x)`:
 * - Compact tiles / entry cards (desktop `w <= 4` or `entry` with `w <= 6`) pair 2-per-row (`w = 2`).
 * - Large cards, headers, streams, and wide bars expand cleanly to full width (`w = 4`).
 */
export function fitMobileFromDesktop(
  desktop: readonly PortalPlacement[],
  modules: readonly Pick<PortalModule, 'id' | 'mode'>[],
): PortalPlacement[] {
  const byId = new Map(modules.map((m) => [m.id, m]))
  const ordered = [...desktop].sort((a, b) => a.y - b.y || a.x - b.x)
  const mobile: PortalPlacement[] = []
  let rowY = 0
  let pairCol = 0 // 0 = start of row, 2 = second half of a 2-col compact row

  for (const item of ordered) {
    if (rowY >= PORTAL_MAX_ROWS) break
    const mod = byId.get(item.moduleId)
    const compact = isMobileCompactTile(item, mod)
    if (compact) {
      mobile.push({
        moduleId: item.moduleId,
        x: pairCol,
        y: rowY,
        w: 2,
        h: 1,
        ...(item.presentation ? { presentation: item.presentation } : {}),
      })
      if (pairCol === 0) {
        pairCol = 2
      } else {
        pairCol = 0
        rowY += 1
      }
    } else {
      if (pairCol !== 0) {
        pairCol = 0
        rowY += 1
        if (rowY >= PORTAL_MAX_ROWS) break
      }
      mobile.push({
        moduleId: item.moduleId,
        x: 0,
        y: rowY,
        w: PORTAL_COLUMNS.mobile,
        h: 1,
        ...(item.presentation ? { presentation: item.presentation } : {}),
      })
      rowY += 1
    }
  }
  return mobile
}

/**
 * Content-sync helper when re-locked (`layoutSync === 'content'`):
 * appends a newly added desktop module to mobile without disturbing existing mobile placements.
 */
export function appendFittedMobileModule(
  mobile: readonly PortalPlacement[],
  desktopPlacement: PortalPlacement,
  module?: Pick<PortalModule, 'mode'>,
): PortalPlacement[] {
  if (mobile.some((p) => p.moduleId === desktopPlacement.moduleId)) return [...mobile]
  const y = mobile.reduce((bottom, item) => Math.max(bottom, item.y + item.h), 0)
  if (y >= PORTAL_MAX_ROWS) return [...mobile]
  const compact = isMobileCompactTile(desktopPlacement, module)
  const w = compact ? 2 : PORTAL_COLUMNS.mobile
  return [
    ...mobile,
    {
      moduleId: desktopPlacement.moduleId,
      x: 0,
      y,
      w,
      h: 1,
      ...(desktopPlacement.presentation ? { presentation: desktopPlacement.presentation } : {}),
    },
  ]
}

/**
 * Reflow an ordered list of placements into the device grid without overlaps.
 * Adjacent half-width blocks naturally pair on the same row; full-width blocks take their own row.
 */
export function reflowGridPlacements(
  ordered: readonly PortalPlacement[],
  device: PortalDevice,
): PortalPlacement[] {
  const cols = PORTAL_COLUMNS[device]
  const result: PortalPlacement[] = []
  let rowY = 0
  let col = 0
  for (const item of ordered) {
    if (rowY >= PORTAL_MAX_ROWS) break
    const w = Math.max(1, Math.min(cols, item.w))
    if (col > 0 && col + w > cols) {
      rowY += 1
      col = 0
      if (rowY >= PORTAL_MAX_ROWS) break
    }
    result.push({
      moduleId: item.moduleId,
      x: col,
      y: rowY,
      w,
      h: 1,
      ...(item.presentation ? { presentation: item.presentation } : {}),
    })
    col += w
    if (col >= cols) {
      col = 0
      rowY += 1
    }
  }
  return result
}

/**
 * Move a block earlier (-1) or later (+1) in reading order and cleanly reflow the grid.
 * Full-width blocks jump over an entire adjacent row of parallel tiles in one step
 * instead of splitting that row in half.
 */
export function reorderBlockInGrid(
  side: readonly PortalPlacement[],
  device: PortalDevice,
  moduleId: string,
  delta: -1 | 1,
): PortalPlacement[] | null {
  const cols = PORTAL_COLUMNS[device]
  const ordered = [...side].sort((a, b) => a.y - b.y || a.x - b.x)
  const index = ordered.findIndex((item) => item.moduleId === moduleId)
  if (index < 0) return null

  const moving = ordered[index]
  if (moving.w >= cols) {
    // Group into visual rows by `y` so a full-width block jumps over a whole row at once.
    const rows: PortalPlacement[][] = []
    for (const item of ordered) {
      const last = rows[rows.length - 1]
      if (last && last[0].y === item.y) last.push(item)
      else rows.push([item])
    }
    const rowIdx = rows.findIndex((row) => row.some((item) => item.moduleId === moduleId))
    const targetRow = rowIdx + delta
    if (rowIdx < 0 || targetRow < 0 || targetRow >= rows.length) return null
    ;[rows[rowIdx], rows[targetRow]] = [rows[targetRow], rows[rowIdx]]
    return reflowGridPlacements(rows.flat(), device)
  }

  const target = index + delta
  if (target < 0 || target >= ordered.length) return null
  ;[ordered[index], ordered[target]] = [ordered[target], ordered[index]]
  return reflowGridPlacements(ordered, device)
}

/**
 * Switch a placement between `entry` and rich view (`stream` / `widget`).
 * When expanding a narrow entry tile into a stream, automatically widen it to full row
 * width and reflow so it never turns into a skinny vertical column.
 */
export function switchPlacementViewAndReflow(
  side: readonly PortalPlacement[],
  device: PortalDevice,
  moduleId: string,
  nextView: PortalModule['mode'],
): PortalPlacement[] {
  const cols = PORTAL_COLUMNS[device]
  const minRichWidth = device === 'mobile' ? cols : Math.ceil(cols / 2)
  const target = side.find((p) => p.moduleId === moduleId)
  if (!target) return [...side]

  if (nextView === 'entry') {
    return side.map((p) =>
      p.moduleId === moduleId ? { ...p, presentation: 'entry' as const } : p,
    )
  }

  const needsExpand = target.w < minRichWidth
  if (!needsExpand) {
    return side.map((p) =>
      p.moduleId === moduleId ? { ...p, presentation: undefined } : p,
    )
  }

  const ordered = [...side]
    .sort((a, b) => a.y - b.y || a.x - b.x)
    .map((p) =>
      p.moduleId === moduleId ? { ...p, w: cols, presentation: undefined } : p,
    )
  return reflowGridPlacements(ordered, device)
}

/** Toggle a block between full-width (`cols`) and half-width (`cols / 2`) and cleanly reflow. */
export function toggleBlockWidthInGrid(
  side: readonly PortalPlacement[],
  device: PortalDevice,
  moduleId: string,
): PortalPlacement[] | null {
  const cols = PORTAL_COLUMNS[device]
  const half = Math.max(1, Math.floor(cols / 2))
  const ordered = [...side].sort((a, b) => a.y - b.y || a.x - b.x)
  if (!ordered.some((item) => item.moduleId === moduleId)) return null
  const updated = ordered.map((item) =>
    item.moduleId === moduleId ? { ...item, w: item.w < cols ? cols : half } : item,
  )
  return reflowGridPlacements(updated, device)
}

export function buildStudioFallback(ids: readonly string[]): PortalLayouts {
  const list = [...new Set(ids)].slice(0, PORTAL_MAX_ROWS)
  const stack = (device: PortalDevice) => list.map((moduleId, y) => ({ moduleId, x: 0, y, w: PORTAL_COLUMNS[device], h: 1 }))
  return { desktop: stack('desktop'), mobile: stack('mobile') }
}
