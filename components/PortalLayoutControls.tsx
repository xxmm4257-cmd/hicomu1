'use client'

import { useEffect, useRef, useState } from 'react'
import type { SpaceAgentLayoutProposal } from '@/lib/ai-space-agent'
import { moduleHasEntry } from '@/lib/portal-layout'
import { buildPortalLayouts, type HomeLayoutPreset } from '@/lib/portal-layout-presets'
import {
  appendFittedMobileModule,
  applyStudioModuleAction,
  buildStudioFallback,
  fitMobileFromDesktop,
  insertStudioPlacement,
  switchPlacementViewAndReflow,
  type StudioDropTarget,
} from '@/lib/portal-studio-modules'
import type {
  PortalConfig,
  PortalContentAlign,
  PortalDevice,
  PortalLayouts,
  PortalLayoutSync,
  PortalModuleMode,
  PortalPlacement,
} from '@/lib/types'
import { PortalGrid, type PortalGridProps } from './PortalGrid'
import { PortalGridEditor } from './PortalGridEditor'
import { PortalQuickEditor } from './PortalQuickEditor'
import { PortalStudioDialog } from './PortalStudioDialog'

export type StudioPlacer = (
  id: string,
  target?: StudioDropTarget | null,
  options?: { entryOnNarrow?: boolean },
) => void

type Props = Omit<PortalGridProps, 'layouts' | 'device' | 'renderControls'> & {
  portal: PortalConfig
  device: PortalDevice
  editMode: 'quick' | 'canvas'
  isMobileViewport?: boolean
  preset: HomeLayoutPreset | null
  onClosePreset: () => void
  layoutSync?: PortalLayoutSync
  contentAlign?: PortalContentAlign
  onChangeContentAlign?: (align: PortalContentAlign) => void
  busy: boolean
  onSave: (layouts: PortalLayouts, nextSync?: PortalLayoutSync) => Promise<boolean>
  onRegisterPlacer?: (placer: StudioPlacer | null) => void
  onDuplicate: (id: string) => string | null
  onOpenSettings: (id: string) => void
  onRemove: (id: string) => void
  onSwitchView?: (
    device: PortalDevice,
    placement: PortalPlacement,
    nextView: PortalModuleMode,
    currentLayouts: PortalLayouts,
  ) => void
  draggingPalettePluginId?: string | null
  onPaletteDrop?: (target: StudioDropTarget, pluginKey?: string) => void
  proposal: SpaceAgentLayoutProposal | null
  onProposalDecision: (confirm: boolean) => void
}

export function PortalLayoutControls({
  portal,
  device,
  editMode,
  isMobileViewport = false,
  preset,
  onClosePreset,
  layoutSync = 'linked',
  contentAlign = 'top',
  onChangeContentAlign,
  busy,
  onSave,
  onRegisterPlacer,
  onDuplicate,
  onOpenSettings,
  onRemove,
  onSwitchView,
  draggingPalettePluginId,
  onPaletteDrop,
  proposal,
  onProposalDecision,
  ...view
}: Props) {
  const [focus, setFocus] = useState('')
  const [entries, setEntries] = useState<string[]>([])
  const [draft, setDraft] = useState<{ layouts: PortalLayouts; nextSync?: PortalLayoutSync } | null>(null)
  const [failedDraft, setFailedDraft] = useState<{ layouts: PortalLayouts; nextSync?: PortalLayoutSync } | null>(null)
  const [removeId, setRemoveId] = useState<string | null>(null)
  const saved = portal.layouts
  const layout = draft?.layouts ?? saved ?? buildStudioFallback(view.modules.map((m) => m.id))

  useEffect(() => {
    if (preset === 'bento') {
      const defaultFocus = focus || view.modules.find((m) => m.mode === 'header')?.id || view.modules[0]?.id || ''
      if (!focus && defaultFocus) setFocus(defaultFocus)
      if (entries.length === 0) {
        const autoEntries = view.modules
          .filter((m) => m.id !== defaultFocus && moduleHasEntry(m))
          .slice(0, 4)
          .map((m) => m.id)
        if (autoEntries.length > 0) setEntries(autoEntries)
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [preset])
  const extraBentoIds =
    preset === 'bento'
      ? view.modules
          .filter((module) => module.id !== focus && !entries.includes(module.id) && !moduleHasEntry(module))
          .map((module) => module.id)
      : undefined
  const presetPreview = preset
    ? buildPortalLayouts({
        preset,
        modules: view.modules.map(({ plugin, ...module }) => ({ ...module, pluginId: plugin.id })),
        focalModuleId: focus || undefined,
        entryModuleIds: entries,
        extraModuleIds: extraBentoIds,
      })
    : null
  const centered = contentAlign === 'center'
  const effectiveCentered = centered || preset === 'bento'
  const showPhoneFrame = device === 'mobile' && !isMobileViewport
  const frameClass = showPhoneFrame
    ? 'hc-portal-mobile-preview'
    : effectiveCentered
      ? 'hc-portal-centered-preview'
      : undefined
  const isPreview = Boolean(preset)
  const deviceRef = useRef(device)
  const layoutRef = useRef(layout)
  const draftRef = useRef(draft)
  const layoutSyncRef = useRef(layoutSync)
  const modulesRef = useRef(view.modules)
  const onSaveRef = useRef(onSave)
  const registerPlacerRef = useRef(onRegisterPlacer)
  deviceRef.current = device
  layoutRef.current = layout
  draftRef.current = draft
  layoutSyncRef.current = layoutSync
  modulesRef.current = view.modules
  onSaveRef.current = onSave
  registerPlacerRef.current = onRegisterPlacer

  function place(
    id: string,
    side: PortalDevice,
    target: StudioDropTarget | null = null,
    options?: { entryOnNarrow?: boolean },
  ) {
    onClosePreset()
    setDraft((previous) => {
      const base = previous?.layouts ?? layoutRef.current
      const sync = previous?.nextSync ?? layoutSyncRef.current
      let next = insertStudioPlacement(base, side, id, target, options)
      let nextSync: PortalLayoutSync | undefined = previous?.nextSync
      if (side === 'desktop') {
        if (sync === 'linked') {
          next = { ...next, mobile: fitMobileFromDesktop(next.desktop, modulesRef.current) }
        } else if (sync === 'content') {
          const added = next.desktop.find((p) => p.moduleId === id)
          if (added) {
            const mod = modulesRef.current.find((m) => m.id === id)
            next = { ...next, mobile: appendFittedMobileModule(next.mobile, added, mod) }
          }
        }
      } else if (side === 'mobile' && sync !== 'independent') {
        nextSync = 'independent'
      }
      return { layouts: next, nextSync }
    })
  }

  useEffect(() => {
    registerPlacerRef.current?.((id, target, options) => place(id, deviceRef.current, target ?? null, options))
    return () => registerPlacerRef.current?.(null)
  }, [])

  useEffect(() => {
    if (!draft || busy || isPreview || proposal || draft === failedDraft) return
    const target = draft
    const timer = window.setTimeout(() => {
      void (async () => {
        const ok = await onSaveRef.current(target.layouts, target.nextSync)
        if (ok) {
          setFailedDraft(null)
          if (draftRef.current === target) setDraft(null)
        } else if (draftRef.current === target) {
          setFailedDraft(target)
        }
      })()
    }, 350)
    return () => window.clearTimeout(timer)
  }, [draft, busy, isPreview, proposal, failedDraft])

  function remove(id: string) {
    setRemoveId(null)
    onRemove(id)
    setDraft((previous) => {
      if (!previous) return null
      const cleaned = applyStudioModuleAction(
        { modules: portal.modules, layouts: previous.layouts },
        { type: 'remove', id },
      ).layouts
      return cleaned ? { layouts: cleaned, nextSync: previous.nextSync } : null
    })
  }

  if (proposal) {
    const side = proposal.targetDevice
    const previous = proposal.expected.layouts?.[side] ?? []
    const next = proposal.layouts[side]
    const changed = view.modules.filter((module) => {
      const index = previous.findIndex((placement) => placement.moduleId === module.id)
      const nextIndex = next.findIndex((placement) => placement.moduleId === module.id)
      return index !== nextIndex || JSON.stringify(previous[index]) !== JSON.stringify(next[nextIndex])
    })
    return (
      <section aria-label="Agent 布局提案">
        <h2 className="hc-section-title">{side === 'desktop' ? '桌面' : '手机'}布局提案</h2>
        <p className="hc-hint">
          {changed.length ? `涉及：${changed.map((module) => module.title ?? module.plugin.name).join('、')}` : '没有可见模块发生变化'} · 另一端保持不变
        </p>
        {draft && <p className="hc-hint">本地微调草稿仍保留。应用提案不会把它写入首页；继续编辑前可先取消旧草稿。</p>}
        <div className="hc-portal-layout-toolbar">
          <button type="button" className="hc-button" disabled={busy || Boolean(draft)} onClick={() => onProposalDecision(true)}>
            确认应用提案
          </button>
          <button type="button" className="hc-text-button" disabled={busy} onClick={() => onProposalDecision(false)}>
            放弃提案
          </button>
        </div>
        {next.length ? (
          <div className={side === 'mobile' ? 'hc-portal-mobile-preview' : undefined}>
            <div className={side === 'mobile' ? 'hc-portal-mobile-screen' : undefined}>
              <PortalGrid {...view} layouts={proposal.layouts} device={side} />
            </div>
          </div>
        ) : (
          <p className="hc-hint">本端首页将不显示模块。</p>
        )}
      </section>
    )
  }

  const removeModule = removeId ? view.modules.find((module) => module.id === removeId) : undefined

  function handlePlacementsChange(placements: PortalPlacement[]) {
    setDraft((previous) => {
      const base = previous?.layouts ?? layout
      const sync = previous?.nextSync ?? layoutSync
      if (device === 'desktop') {
        const nextLayouts: PortalLayouts =
          sync === 'linked'
            ? { desktop: placements, mobile: fitMobileFromDesktop(placements, view.modules) }
            : { ...base, desktop: placements }
        return { layouts: nextLayouts, nextSync: previous?.nextSync }
      }
      return {
        layouts: { ...base, mobile: placements },
        nextSync: sync !== 'independent' ? 'independent' : previous?.nextSync,
      }
    })
  }

  function handleViewSwitch(placement: PortalPlacement, nextView: PortalModuleMode) {
    if (onSwitchView) {
      onSwitchView(device, placement, nextView, layout)
    } else {
      const nextSide = switchPlacementViewAndReflow(layout[device], device, placement.moduleId, nextView)
      setDraft({ layouts: { ...layout, [device]: nextSide } })
    }
  }

  const canvasBody = presetPreview ? (
    <PortalGrid {...view} layouts={presetPreview} device={device} centered={effectiveCentered} />
  ) : editMode === 'quick' ? (
    <PortalQuickEditor
      key={`quick-${device}`}
      {...view}
      layouts={layout}
      device={device}
      centered={centered}
      disabled={busy}
      onOpenSettings={onOpenSettings}
      onRemove={setRemoveId}
      onDuplicate={(id) => {
        const copy = onDuplicate(id)
        if (copy) place(copy, device)
      }}
      onSwitchView={handleViewSwitch}
      onChange={handlePlacementsChange}
    />
  ) : (
    <PortalGridEditor
      key={device}
      {...view}
      layouts={layout}
      device={device}
      centered={centered}
      disabled={busy}
      onOpenSettings={onOpenSettings}
      onRemove={setRemoveId}
      onDuplicate={(id) => {
        const copy = onDuplicate(id)
        if (copy) place(copy, device)
      }}
      onSwitchView={handleViewSwitch}
      draggingPalettePluginId={draggingPalettePluginId}
      onPaletteDrop={onPaletteDrop}
      onChange={handlePlacementsChange}
    />
  )

  return (
    <section
      className="hc-portal-layout-controls"
      data-layout-sync={layoutSync}
      aria-label="双端布局"
    >
      {!isPreview && draft && draft === failedDraft && (
        <div className="hc-portal-layout-toolbar hc-portal-main-toolbar">
          <span className="hc-portal-toolbar-status-dirty">自动保存失败</span>
          <div className="hc-portal-toolbar-group hc-portal-toolbar-end">
            <button
              type="button"
              className="hc-portal-action"
              disabled={busy}
              onClick={() => {
                setDraft(null)
                setFailedDraft(null)
              }}
            >
              放弃未保存改动
            </button>
            <button
              type="button"
              className="hc-button hc-button-sm"
              disabled={busy}
              onClick={async () => {
                setFailedDraft(null)
                if (await onSave(layout, draft.nextSync)) setDraft(null)
                else if (draft) setFailedDraft(draft)
              }}
            >
              重试保存
            </button>
          </div>
        </div>
      )}

      {preset && (
        <div className="hc-card hc-portal-preset-panel">
          <p className="hc-hint">
            {preset === 'bento'
              ? '应用「居中便当」会将主卡片与 2×2 快捷入口集中在页面正中，并自动开启「页面居中」。'
              : '应用预设会替换两端排布，不会移除插件或内容。'}
          </p>
          <label className="hc-field">
            焦点模块
            <select className="hc-input" value={focus} onChange={(event) => setFocus(event.target.value)}>
              <option value="">不设置焦点</option>
              {view.modules.map((module) => (
                <option key={module.id} value={module.id}>
                  {module.title ?? module.plugin.name}
                </option>
              ))}
            </select>
          </label>
          <fieldset>
            <legend>入口（可选）</legend>
            {view.modules
              .filter((module) => moduleHasEntry(module) && module.id !== focus)
              .map((module) => (
                <label key={module.id} className="hc-checkbox">
                  <input
                    type="checkbox"
                    checked={entries.includes(module.id)}
                    onChange={(event) => {
                      const checked = event.target.checked
                      setEntries((previous) => (checked ? [...previous, module.id] : previous.filter((id) => id !== module.id)))
                    }}
                  />{' '}
                  {module.title ?? module.plugin.name}
                </label>
              ))}
          </fieldset>
          <div className="hc-portal-layout-toolbar">
            <button
              type="button"
              className="hc-button hc-button-sm"
              disabled={busy || !presetPreview?.desktop.length}
              onClick={async () => {
                if (presetPreview && (await onSave(presetPreview, 'linked'))) {
                  if (preset === 'bento' && contentAlign !== 'center') {
                    onChangeContentAlign?.('center')
                  }
                  onClosePreset()
                }
              }}
            >
              应用两端布局
            </button>
            <button type="button" className="hc-portal-action" disabled={busy} onClick={onClosePreset}>
              取消预览
            </button>
          </div>
        </div>
      )}

      <div className={frameClass}>
        {showPhoneFrame ? (
          <>
            <div className="hc-portal-mobile-preview-head" aria-hidden="true">
              <span className="hc-portal-mobile-status-time">9:41</span>
              <span className="hc-portal-mobile-preview-notch" />
              <span className="hc-portal-mobile-status-meta">390×720</span>
            </div>
            <div className="hc-portal-mobile-screen">{canvasBody}</div>
            <div className="hc-portal-mobile-home-bar" aria-hidden="true">
              <span />
            </div>
          </>
        ) : (
          canvasBody
        )}
      </div>

      {removeModule && (
        <PortalStudioDialog
          title={`移除「${removeModule.title ?? removeModule.plugin.name}」？`}
          subtitle="从空间移除模块"
          className="hc-portal-remove-dialog"
          onCancel={() => setRemoveId(null)}
          footer={
            <>
              <button type="button" className="hc-text-button" onClick={() => setRemoveId(null)}>
                取消
              </button>
              <button
                type="button"
                className="hc-button hc-portal-remove-confirm"
                disabled={busy}
                onClick={() => remove(removeModule.id)}
              >
                确认移除
              </button>
            </>
          }
        >
          <p>桌面和手机都将移除这个模块，不会卸载插件或删除其内容。</p>
          <p className="hc-hint">只想让当前设备不显示它？请选择「本端隐藏」。</p>
        </PortalStudioDialog>
      )}
    </section>
  )
}
