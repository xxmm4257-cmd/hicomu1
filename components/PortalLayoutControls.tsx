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
  layoutSync?: PortalLayoutSync
  onChangeLayoutSync?: (sync: PortalLayoutSync) => void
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
  onUndo?: () => void
  onRedo?: () => void
  proposal: SpaceAgentLayoutProposal | null
  onProposalDecision: (confirm: boolean) => void
}

export function PortalLayoutControls({
  portal,
  layoutSync = 'linked',
  onChangeLayoutSync,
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
  onUndo,
  onRedo,
  proposal,
  onProposalDecision,
  ...view
}: Props) {
  const [device, setDevice] = useState<PortalDevice>('desktop')
  const [editMode, setEditMode] = useState<'quick' | 'canvas'>('canvas')
  const [isMobileViewport, setIsMobileViewport] = useState(false)
  const [preset, setPreset] = useState<HomeLayoutPreset | null>(null)

  useEffect(() => {
    const mq = window.matchMedia('(max-width: 767px)')
    if (mq.matches) {
      setIsMobileViewport(true)
      setEditMode('quick')
      setDevice('mobile')
    }
    const onChange = (event: MediaQueryListEvent) => setIsMobileViewport(event.matches)
    mq.addEventListener('change', onChange)
    return () => mq.removeEventListener('change', onChange)
  }, [])
  const [focus, setFocus] = useState('')
  const [entries, setEntries] = useState<string[]>([])
  const [draft, setDraft] = useState<{ layouts: PortalLayouts; nextSync?: PortalLayoutSync } | null>(null)
  const [failedDraft, setFailedDraft] = useState<{ layouts: PortalLayouts; nextSync?: PortalLayoutSync } | null>(null)
  const [removeId, setRemoveId] = useState<string | null>(null)
  const saved = portal.layouts
  const layout = draft?.layouts ?? saved ?? buildStudioFallback(view.modules.map((m) => m.id))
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

  function openPreset(next: HomeLayoutPreset) {
    setPreset(next)
    if (next === 'bento') {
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
  }

  function place(
    id: string,
    side: PortalDevice,
    target: StudioDropTarget | null = null,
    options?: { entryOnNarrow?: boolean },
  ) {
    setPreset(null)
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
      <div className="hc-portal-layout-toolbar hc-portal-main-toolbar">
        <div className="hc-portal-toolbar-group">
          <div className="hc-mode-switch" role="group" aria-label="编辑模式">
            <button
              type="button"
              className={`hc-mode-switch-btn${editMode === 'quick' ? ' hc-mode-switch-btn-active' : ''}`}
              aria-pressed={editMode === 'quick'}
              onClick={() => setEditMode('quick')}
              title="轻编模式：点按排序、切换整行/半宽与内容编辑（手机端默认）"
            >
              轻编
            </button>
            <button
              type="button"
              className={`hc-mode-switch-btn${editMode === 'canvas' ? ' hc-mode-switch-btn-active' : ''}`}
              aria-pressed={editMode === 'canvas'}
              onClick={() => setEditMode('canvas')}
              title="画布模式：自由 2D 网格拖拽与精细缩放（电脑端默认）"
            >
              画布
            </button>
          </div>
          {(!isMobileViewport || editMode === 'canvas') && (
            <div className="hc-mode-switch" role="group" aria-label="预览设备">
              <button
                type="button"
                className={`hc-mode-switch-btn${device === 'desktop' ? ' hc-mode-switch-btn-active' : ''}`}
                aria-pressed={device === 'desktop'}
                onClick={() => setDevice('desktop')}
              >
                桌面
              </button>
              <button
                type="button"
                className={`hc-mode-switch-btn${device === 'mobile' ? ' hc-mode-switch-btn-active' : ''}`}
                aria-pressed={device === 'mobile'}
                onClick={() => setDevice('mobile')}
              >
                手机
              </button>
            </div>
          )}
          {onChangeLayoutSync && (
            <button
              type="button"
              className={`hc-portal-action hc-portal-sync-btn${layoutSync !== 'independent' ? ' hc-portal-action-primary' : ''}`}
              aria-pressed={layoutSync !== 'independent'}
              disabled={busy}
              onClick={() =>
                onChangeLayoutSync(layoutSync === 'independent' ? 'content' : 'independent')
              }
              title={
                layoutSync === 'linked'
                  ? '桌面排布与增删自动拟合到手机；点击解锁为双端独立微调'
                  : layoutSync === 'content'
                    ? '增删模块同步双端，保留手机现有微调；点击解锁'
                    : '双端独立微调中；点击重新锁定内容同步（不会覆盖已调好的手机排布）'
              }
            >
              {layoutSync === 'linked'
                ? '🔒 同步中'
                : layoutSync === 'content'
                  ? '🔒 内容同步'
                  : '🔓 独立微调'}
            </button>
          )}
          {device === 'mobile' && layoutSync !== 'linked' && (
            <button
              type="button"
              className="hc-portal-action"
              disabled={busy}
              onClick={() => {
                const fitted = fitMobileFromDesktop(layout.desktop, view.modules)
                setDraft(null)
                void onSave({ ...layout, mobile: fitted }, 'linked')
              }}
              title="按当前桌面排布重新拟合手机端布局（⌘/Ctrl+Z 可撤销）"
            >
              按桌面拟合
            </button>
          )}
          <span className="hc-portal-toolbar-sep" aria-hidden="true" />
          <span className="hc-portal-toolbar-status">
            {draft && draft === failedDraft ? (
              <span className="hc-portal-toolbar-status-dirty">自动保存失败</span>
            ) : busy || draft ? (
              '正在自动保存…'
            ) : (
              '改动即时生效'
            )}
          </span>
        </div>
        <div className="hc-portal-toolbar-group hc-portal-toolbar-end">
          {!isPreview && draft && draft === failedDraft && (
            <>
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
            </>
          )}
          {!isPreview && onUndo && (
            <button type="button" className="hc-portal-action" disabled={busy} onClick={onUndo} title="撤销（⌘Z / Ctrl+Z）">
              ↶ 撤销
            </button>
          )}
          {!isPreview && onRedo && (
            <button type="button" className="hc-portal-action" disabled={busy} onClick={onRedo} title="反撤销（⇧⌘Z / Ctrl+Shift+Z）">
              ↷ 反撤销
            </button>
          )}
        </div>
      </div>

      <div className="hc-portal-sub-controls">
        <div className="hc-portal-layout-toolbar">
          <strong className="hc-portal-toolbar-status">快速排布</strong>
          <button
            type="button"
            className={`hc-portal-action hc-portal-preset-btn${preset === 'bento' ? ' hc-portal-action-primary' : ''}`}
            disabled={busy || Boolean(draft)}
            aria-pressed={preset === 'bento'}
            onClick={() => openPreset('bento')}
          >
            <span className="hc-portal-preset-icon" aria-hidden="true">
              <svg width="16" height="12" viewBox="0 0 16 12" fill="none">
                <rect x="0.5" y="0.5" width="6.5" height="6.5" rx="1.2" stroke="currentColor" strokeWidth="1.2" />
                <rect x="8.8" y="0.5" width="2.8" height="2.6" rx="0.8" stroke="currentColor" strokeWidth="1.1" />
                <rect x="12.7" y="0.5" width="2.8" height="2.6" rx="0.8" stroke="currentColor" strokeWidth="1.1" />
                <rect x="8.8" y="4.4" width="2.8" height="2.6" rx="0.8" stroke="currentColor" strokeWidth="1.1" />
                <rect x="12.7" y="4.4" width="2.8" height="2.6" rx="0.8" stroke="currentColor" strokeWidth="1.1" />
                <rect x="0.5" y="8.8" width="6.5" height="2.7" rx="0.9" stroke="currentColor" strokeWidth="1.1" />
                <rect x="8.8" y="8.8" width="6.7" height="2.7" rx="0.9" stroke="currentColor" strokeWidth="1.1" />
              </svg>
            </span>
            居中便当
          </button>
          <button
            type="button"
            className={`hc-portal-action hc-portal-preset-btn${preset === 'focus' ? ' hc-portal-action-primary' : ''}`}
            disabled={busy || Boolean(draft)}
            aria-pressed={preset === 'focus'}
            onClick={() => openPreset('focus')}
          >
            <span className="hc-portal-preset-icon" aria-hidden="true">
              <svg width="16" height="12" viewBox="0 0 16 12" fill="none">
                <rect x="0.5" y="0.5" width="9.5" height="11" rx="1.5" stroke="currentColor" strokeWidth="1.2" />
                <rect x="12" y="0.5" width="3.5" height="4.5" rx="1" stroke="currentColor" strokeWidth="1.2" />
                <rect x="12" y="7" width="3.5" height="4.5" rx="1" stroke="currentColor" strokeWidth="1.2" />
              </svg>
            </span>
            主角型
          </button>
          <button
            type="button"
            className={`hc-portal-action hc-portal-preset-btn${preset === 'index' ? ' hc-portal-action-primary' : ''}`}
            disabled={busy || Boolean(draft)}
            aria-pressed={preset === 'index'}
            onClick={() => openPreset('index')}
          >
            <span className="hc-portal-preset-icon" aria-hidden="true">
              <svg width="16" height="12" viewBox="0 0 16 12" fill="none">
                <rect x="0.5" y="0.5" width="6.5" height="4.5" rx="1" stroke="currentColor" strokeWidth="1.2" />
                <rect x="9" y="0.5" width="6.5" height="4.5" rx="1" stroke="currentColor" strokeWidth="1.2" />
                <rect x="0.5" y="7" width="6.5" height="4.5" rx="1" stroke="currentColor" strokeWidth="1.2" />
                <rect x="9" y="7" width="6.5" height="4.5" rx="1" stroke="currentColor" strokeWidth="1.2" />
              </svg>
            </span>
            索引型
          </button>
        </div>
      </div>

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
                  setPreset(null)
                }
              }}
            >
              应用两端布局
            </button>
            <button type="button" className="hc-portal-action" disabled={busy} onClick={() => setPreset(null)}>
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
