import { expect, it } from 'vitest'
import { buildSpaceAgentLayoutProposal, dispatchSpaceAgentPlan, parseSpaceAgentPlan } from '../lib/ai-space-agent'
import type { PortalConfig } from '../lib/types'

const initial: PortalConfig = {
  modules: [{ id: 'journal', pluginId: 'blog', mode: 'stream', config: {}, limit: 2 }],
  layouts: {
    desktop: [{ moduleId: 'journal', x: 3, y: 1, w: 8, h: 2 }],
    mobile: [{ moduleId: 'journal', x: 0, y: 0, w: 4, h: 2 }],
  },
}
const action = {
  type: 'set_device_layout', device: 'mobile',
  placements: [{ moduleId: 'journal', x: 0, y: 0, w: 4, h: 1, presentation: 'entry' }],
} as const
const message = (actions: unknown[]) => JSON.stringify({ summary: '调整手机布局', actions })

it('proposal_changes_only_target_device', () => {
  const plan = parseSpaceAgentPlan(message([action]))
  const result = buildSpaceAgentLayoutProposal(initial, plan.actions)
  expect(result).toEqual({ targetDevice: 'mobile', expected: initial, layouts: {
    desktop: initial.layouts?.desktop, mobile: action.placements,
  } })
  expect(initial.layouts?.mobile[0].h).toBe(2)
})

it('mixed_actions_make_no_writes', async () => {
  const raw = message([action, { type: 'mount_existing_plugin', pluginId: 'cp-demo', surface: 'home-widget' }])
  let writes = 0
  async function apply() { writes++ }
  await expect(dispatchSpaceAgentPlan(initial, raw, { mode: 'space', kind: 'home' }, apply)).rejects.toThrow('ai_layout_mixed')
  expect(writes).toBe(0)
})

it('proposal_cancel_does_not_save and leaves the expected snapshot for conflict detection', async () => {
  let writes = 0
  const result = await dispatchSpaceAgentPlan(initial, message([action]), { mode: 'space', kind: 'home' }, async () => { writes++ })
  expect(result).toMatchObject({ type: 'layout_proposal', proposal: { expected: initial, targetDevice: 'mobile' } })
  expect(writes).toBe(0)
  expect(initial.layouts?.mobile[0].presentation).toBeUndefined()
})

it('rejects an ineligible target rather than routing to existing write actions', async () => {
  await expect(dispatchSpaceAgentPlan(initial, message([action]), { mode: 'space', kind: 'explore' }, async () => {
    throw new Error('must_not_apply')
  })).rejects.toThrow('ai_layout_unavailable')
})

it('parses update_page_settings, update_module mode/config, and upsert_widget widgetHeight', () => {
  const plan = parseSpaceAgentPlan(
    JSON.stringify({
      summary: '切换居中排布并调整自定义模块高度',
      actions: [
        { type: 'update_page_settings', contentAlign: 'center', layoutSync: 'independent' },
        { type: 'update_module', moduleId: 'm-1', mode: 'widget', config: { hideTitle: true, widgetHeight: 360 } },
        { type: 'upsert_widget', name: '天气', hideTitle: true, widgetHeight: 280, code: '<!doctype html><p>hi</p>' },
      ],
    }),
  )
  expect(plan.actions).toEqual([
    { type: 'update_page_settings', contentAlign: 'center', layoutSync: 'independent' },
    { type: 'update_module', moduleId: 'm-1', mode: 'widget', config: { hideTitle: true, widgetHeight: 360 } },
    expect.objectContaining({ type: 'upsert_widget', hideTitle: true, widgetHeight: 280 }),
  ])
})
