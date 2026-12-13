import { expect, it } from 'vitest'
import {
  appendFittedMobileModule,
  applyStudioModuleAction,
  appendStudioPlacement,
  buildStudioFallback,
  effectiveModuleView,
  findNarrowSlotInRow,
  fitMobileFromDesktop,
  insertStudioPlacement,
  movePlacementToRowGap,
  reorderBlockInGrid,
  switchPlacementViewAndReflow,
  toggleBlockWidthInGrid,
} from '../lib/portal-studio-modules'
import type { PortalConfig, PortalLayouts } from '../lib/types'

const initial: PortalConfig = {
  modules: [
    { id: 'intro', pluginId: 'text-block', mode: 'text', config: {}, limit: 1 },
    { id: 'blog', pluginId: 'blog', mode: 'entry', config: {}, limit: 1 },
  ],
  legacySnapshot: { source: 'pre_grid', moduleIds: ['intro', 'blog'] },
  publishedLayout: 'legacy',
  layouts: {
    desktop: [{ moduleId: 'intro', x: 0, y: 0, w: 6, h: 1 }],
    mobile: [{ moduleId: 'intro', x: 0, y: 0, w: 4, h: 1 }],
  },
}

it('hide_removes_only_one_placement', () => {
  const updated = applyStudioModuleAction(initial, { type: 'hide', id: 'intro', device: 'mobile' })
  expect(updated.modules).toEqual(initial.modules)
  expect(updated.layouts).toEqual({ desktop: initial.layouts!.desktop, mobile: [] })
  expect(initial.layouts!.mobile).toHaveLength(1)
})

it('remove_prunes_both_placements but preserves the immutable snapshot', () => {
  const updated = applyStudioModuleAction(initial, { type: 'remove', id: 'intro' })
  expect(updated.modules.map((item) => item.id)).toEqual(['blog'])
  expect(updated.layouts).toEqual({ desktop: [], mobile: [] })
  expect(updated.legacySnapshot).toEqual({ source: 'pre_grid', moduleIds: ['intro', 'blog'] })
  expect(updated.publishedLayout).toBe('legacy')
})

it('adds only to the selected device and skips duplicate placement', () => {
  const next = appendStudioPlacement(initial.layouts!, 'mobile', 'blog')
  expect(next.desktop).toEqual(initial.layouts?.desktop)
  expect(next.mobile[1]).toEqual({ moduleId: 'blog', x: 0, y: 1, w: 4, h: 1 })
  expect(appendStudioPlacement(next, 'mobile', 'blog')).toBe(next)
})

it('builds an editable single column without assigning arbitrary content roles', () => {
  const fallback = buildStudioFallback(['intro', 'blog'])
  expect(fallback.desktop).toEqual([
    { moduleId: 'intro', x: 0, y: 0, w: 12, h: 1 }, { moduleId: 'blog', x: 0, y: 1, w: 12, h: 1 },
  ])
  expect(fallback.mobile.map((item) => [item.moduleId, item.y, item.w])).toEqual([['intro', 0, 4], ['blog', 1, 4]])
})

it('inserts a full-width row between two existing blocks and pushes lower blocks down', () => {
  const layouts: PortalLayouts = {
    desktop: [
      { moduleId: 'a', x: 0, y: 0, w: 12, h: 1 },
      { moduleId: 'b', x: 0, y: 1, w: 12, h: 1 },
    ],
    mobile: [],
  }
  const next = insertStudioPlacement(layouts, 'desktop', 'mid', { kind: 'row', y: 1 }, { entryOnNarrow: true })
  expect(next.desktop).toEqual([
    { moduleId: 'a', x: 0, y: 0, w: 12, h: 1 },
    { moduleId: 'b', x: 0, y: 2, w: 12, h: 1 },
    { moduleId: 'mid', x: 0, y: 1, w: 12, h: 1 },
  ])
})

it('drops into a narrow side-by-side slot as an entry card when entryOnNarrow is set', () => {
  const layouts: PortalLayouts = {
    desktop: [{ moduleId: 'a', x: 0, y: 0, w: 6, h: 1 }],
    mobile: [],
  }
  const slot = findNarrowSlotInRow(layouts.desktop, 'desktop', 0, 8)
  expect(slot).toEqual({ x: 6, y: 0, w: 6, h: 1 })
  const next = insertStudioPlacement(layouts, 'desktop', 'blog', { kind: 'slot', ...slot! }, { entryOnNarrow: true })
  expect(next.desktop[1]).toEqual({ moduleId: 'blog', x: 6, y: 0, w: 6, h: 1, presentation: 'entry' })
})

it('moves an existing block into a row gap between two other blocks', () => {
  const side = [
    { moduleId: 'a', x: 0, y: 0, w: 12, h: 1 },
    { moduleId: 'b', x: 0, y: 1, w: 12, h: 1 },
    { moduleId: 'c', x: 0, y: 2, w: 12, h: 1 },
  ]
  const moved = movePlacementToRowGap(side, 'desktop', 'c', 1)
  expect(moved).toEqual([
    { moduleId: 'a', x: 0, y: 0, w: 12, h: 1 },
    { moduleId: 'b', x: 0, y: 2, w: 12, h: 1 },
    { moduleId: 'c', x: 0, y: 1, w: 12, h: 1 },
  ])
})

it('resolves unified effective view from module mode and placement presentation', () => {
  expect(effectiveModuleView({ mode: 'stream' }, {})).toBe('stream')
  expect(effectiveModuleView({ mode: 'stream' }, { presentation: 'entry' })).toBe('entry')
  expect(effectiveModuleView({ mode: 'entry' }, {})).toBe('entry')
})

it('fits desktop bento layout to mobile (hero full, 4 entry tiles 2x2, 2 half-width info cards full)', () => {
  const modules = [
    { id: 'hero', mode: 'header' as const },
    { id: 'c1', mode: 'stream' as const },
    { id: 'c2', mode: 'stream' as const },
    { id: 'c3', mode: 'stream' as const },
    { id: 'c4', mode: 'stream' as const },
    { id: 'info1', mode: 'text' as const },
    { id: 'info2', mode: 'text' as const },
  ]
  const desktop = [
    { moduleId: 'hero', x: 0, y: 0, w: 6, h: 2 },
    { moduleId: 'c1', x: 6, y: 0, w: 3, h: 1, presentation: 'entry' as const },
    { moduleId: 'c2', x: 9, y: 0, w: 3, h: 1, presentation: 'entry' as const },
    { moduleId: 'c3', x: 6, y: 1, w: 3, h: 1, presentation: 'entry' as const },
    { moduleId: 'c4', x: 9, y: 1, w: 3, h: 1, presentation: 'entry' as const },
    { moduleId: 'info1', x: 0, y: 2, w: 6, h: 1 },
    { moduleId: 'info2', x: 6, y: 2, w: 6, h: 1 },
  ]
  expect(fitMobileFromDesktop(desktop, modules)).toEqual([
    { moduleId: 'hero', x: 0, y: 0, w: 4, h: 1 },
    { moduleId: 'c1', x: 0, y: 1, w: 2, h: 1, presentation: 'entry' },
    { moduleId: 'c2', x: 2, y: 1, w: 2, h: 1, presentation: 'entry' },
    { moduleId: 'c3', x: 0, y: 2, w: 2, h: 1, presentation: 'entry' },
    { moduleId: 'c4', x: 2, y: 2, w: 2, h: 1, presentation: 'entry' },
    { moduleId: 'info1', x: 0, y: 3, w: 4, h: 1 },
    { moduleId: 'info2', x: 0, y: 4, w: 4, h: 1 },
  ])
})

it('appends newly added module to mobile without disturbing custom mobile placements', () => {
  const existingMobile = [{ moduleId: 'hero', x: 0, y: 0, w: 4, h: 1 }]
  const next = appendFittedMobileModule(
    existingMobile,
    { moduleId: 'blog', x: 0, y: 1, w: 12, h: 1 },
    { mode: 'stream' },
  )
  expect(next).toEqual([
    { moduleId: 'hero', x: 0, y: 0, w: 4, h: 1 },
    { moduleId: 'blog', x: 0, y: 1, w: 4, h: 1 },
  ])
})

it('reorders and toggles half/full width in quick mode with clean mobile reflow', () => {
  const mobile = [
    { moduleId: 'a', x: 0, y: 0, w: 4, h: 1 },
    { moduleId: 'b', x: 0, y: 1, w: 4, h: 1 },
    { moduleId: 'c', x: 0, y: 2, w: 4, h: 1 },
  ]
  const moved = reorderBlockInGrid(mobile, 'mobile', 'c', -1)
  expect(moved?.map((p) => [p.moduleId, p.y])).toEqual([['a', 0], ['c', 1], ['b', 2]])

  const half1 = toggleBlockWidthInGrid(moved!, 'mobile', 'c')!
  const half2 = toggleBlockWidthInGrid(half1, 'mobile', 'b')!
  expect(half2).toEqual([
    { moduleId: 'a', x: 0, y: 0, w: 4, h: 1 },
    { moduleId: 'c', x: 0, y: 1, w: 2, h: 1 },
    { moduleId: 'b', x: 2, y: 1, w: 2, h: 1 },
  ])
})

it('full-width block jumps over an entire 4-tile row in one step', () => {
  const mobile = [
    { moduleId: 'banner', x: 0, y: 0, w: 4, h: 1 },
    { moduleId: 't1', x: 0, y: 1, w: 1, h: 1, presentation: 'entry' as const },
    { moduleId: 't2', x: 1, y: 1, w: 1, h: 1, presentation: 'entry' as const },
    { moduleId: 't3', x: 2, y: 1, w: 1, h: 1, presentation: 'entry' as const },
    { moduleId: 't4', x: 3, y: 1, w: 1, h: 1, presentation: 'entry' as const },
  ]
  const moved = reorderBlockInGrid(mobile, 'mobile', 'banner', 1)
  expect(moved).toEqual([
    { moduleId: 't1', x: 0, y: 0, w: 1, h: 1, presentation: 'entry' },
    { moduleId: 't2', x: 1, y: 0, w: 1, h: 1, presentation: 'entry' },
    { moduleId: 't3', x: 2, y: 0, w: 1, h: 1, presentation: 'entry' },
    { moduleId: 't4', x: 3, y: 0, w: 1, h: 1, presentation: 'entry' },
    { moduleId: 'banner', x: 0, y: 1, w: 4, h: 1 },
  ])
})

it('expands a 1-col entry tile to full width when switched to stream', () => {
  const mobile = [
    { moduleId: 't1', x: 0, y: 0, w: 1, h: 1, presentation: 'entry' as const },
    { moduleId: 't2', x: 1, y: 0, w: 1, h: 1, presentation: 'entry' as const },
    { moduleId: 't3', x: 2, y: 0, w: 1, h: 1, presentation: 'entry' as const },
    { moduleId: 't4', x: 3, y: 0, w: 1, h: 1, presentation: 'entry' as const },
  ]
  const expanded = switchPlacementViewAndReflow(mobile, 'mobile', 't1', 'stream')
  expect(expanded).toEqual([
    { moduleId: 't1', x: 0, y: 0, w: 4, h: 1 },
    { moduleId: 't2', x: 0, y: 1, w: 1, h: 1, presentation: 'entry' },
    { moduleId: 't3', x: 1, y: 1, w: 1, h: 1, presentation: 'entry' },
    { moduleId: 't4', x: 2, y: 1, w: 1, h: 1, presentation: 'entry' },
  ])
})
