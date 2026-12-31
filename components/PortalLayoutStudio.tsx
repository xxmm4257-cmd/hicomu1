'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { isCommunityPluginId } from '@/lib/plugin-catalog'
import { defaultConfigFromSchema } from '@/lib/community-plugin-shared'
import { isAudioMediaUrl, isCommunityMediaUrl } from '@/lib/media-url'
import type { HomeLayoutPreset } from '@/lib/portal-layout-presets'
import type { StudioInstalledPluginRow } from '@/lib/space-installed-plugins'
import {
  applyStudioModuleAction,
  buildStudioFallback,
  fitMobileFromDesktop,
  switchPlacementViewAndReflow,
  type StudioDropTarget,
} from '@/lib/portal-studio-modules'
import { isStreamablePlugin, makeModule, moduleModesFor } from '@/lib/portal-modules'
import type {
  PluginManifest,
  PortalConfig,
  PortalContentAlign,
  PortalDevice,
  PortalLayouts,
  PortalLayoutSync,
  PortalModule,
  PortalModuleMode,
  PortalPlacement,
  PortalPreset,
  Space,
  SpaceBackdropConfig,
  SpaceKind,
  SpaceOverlayConfig,
  SpaceSkinConfig,
  User,
} from '@/lib/types'
import type { PortalStream } from '@/lib/portal'
import type { SpaceAgentLayoutProposal } from '@/lib/ai-space-agent'
import { PortalLayoutControls, type StudioPlacer } from './PortalLayoutControls'
import { PortalModuleSettingsDialog } from './PortalModuleSettingsDialog'
import { SpaceAppearance } from './SpaceAppearance'
import { SpaceLayerEditor } from './SpaceLayerEditor'
import { SpacePluginLayers, type SerializedPluginRuntime } from './SpacePluginLayers'
import { ExpertPluginEditor } from './ExpertPluginEditor'
import { SpaceAiBar, type SpaceAiAppliedPayload } from './SpaceAiBar'
import { StudioPalette, type PaletteOption } from './StudioPalette'

function newId(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return crypto.randomUUID()
  return `m-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
}

function cloneModule(module: PortalModule): PortalModule {
  return {
    ...module,
    id: newId(),
    config: JSON.parse(JSON.stringify(module.config ?? {})) as Record<string, unknown>,
  }
}

type PortalSnapshot = {
  modules: PortalModule[]
  preset?: PortalPreset
  backdrop: SpaceBackdropConfig | null
  overlays: SpaceOverlayConfig[]
  skin: SpaceSkinConfig | null
  contentAlign: PortalContentAlign
}

type UndoEntry =
  | { kind: 'portal'; snapshot: PortalSnapshot }
  | { kind: 'layout'; layouts: PortalLayouts | null; layoutSync?: PortalLayoutSync }

/**
 * Unified layout + theme studio.
 * Every space (community, home, explore) runs on the same grid layout engine:
 * a single-column stream is simply full-width rows, while narrow side-by-side slots
 * naturally become entry cards. All edits save automatically with global Cmd/Ctrl+Z undo.
 */
export function PortalLayoutStudio({
  apiBase,
  kind,
  space,
  basePath,
  backHref,
  backLabel = '返回空间',
  memberCount = 0,
  owner,
  blogEnabled,
  initialModules,
  initialPreset,
  initialPortal,
  catalog,
  installedIds,
  enabledIds,
  installedPlugins = [],
  canUninstallPlugins = true,
  streams,
  initialBackdrop = null,
  initialOverlays = [],
  initialSkin = null,
  initialContentAlign,
  customPlugins = [],
  pluginRuntimes = {},
  siteAiDefault = { configured: false },
}: {
  apiBase: string
  kind: SpaceKind
  space: Space
  basePath: string
  backHref?: string
  backLabel?: string
  memberCount?: number
  owner?: User | null
  blogEnabled: boolean
  initialModules: PortalModule[]
  initialPreset?: PortalPreset
  initialPortal?: PortalConfig
  catalog: PluginManifest[]
  installedIds: string[]
  enabledIds: string[]
  installedPlugins?: StudioInstalledPluginRow[]
  canUninstallPlugins?: boolean
  streams: PortalStream[]
  initialBackdrop?: SpaceBackdropConfig | null
  initialOverlays?: SpaceOverlayConfig[]
  initialSkin?: SpaceSkinConfig | null
  initialContentAlign?: PortalContentAlign
  customPlugins?: PluginManifest[]
  pluginRuntimes?: Record<string, SerializedPluginRuntime>
  siteAiDefault?: { configured: boolean; providerId?: string; model?: string }
}) {
  const resolvedInitialAlign: PortalContentAlign =
    initialContentAlign ?? (initialPortal?.contentAlign === 'center' ? 'center' : 'top')
  const fallbackPortal: PortalConfig = initialPortal ?? {
    ...(initialPreset ? { preset: initialPreset } : {}),
    modules: initialModules,
    layouts: buildStudioFallback(initialModules.map((m) => m.id)),
  }

  const [modules, setModules] = useState<PortalModule[]>(initialModules)
  const [preset, setPreset] = useState<PortalPreset | undefined>(initialPreset)
  const [backdrop, setBackdrop] = useState<SpaceBackdropConfig | null>(initialBackdrop)
  const [overlays, setOverlays] = useState<SpaceOverlayConfig[]>(initialOverlays)
  const [skin, setSkin] = useState<SpaceSkinConfig | null>(initialSkin)
  const [contentAlign, setContentAlign] = useState<PortalContentAlign>(resolvedInitialAlign)
  const [layoutSync, setLayoutSync] = useState<PortalLayoutSync>(
    initialPortal?.layoutSync ?? 'linked',
  )
  const layoutSyncRef = useRef<PortalLayoutSync>(initialPortal?.layoutSync ?? 'linked')
  layoutSyncRef.current = layoutSync
  const [liveCatalog, setLiveCatalog] = useState<PluginManifest[]>(catalog)
  const [liveCustomPlugins, setLiveCustomPlugins] = useState<PluginManifest[]>(customPlugins)
  const [liveRuntimes, setLiveRuntimes] = useState<Record<string, SerializedPluginRuntime>>(pluginRuntimes)
  const [expertMode, setExpertMode] = useState(false)
  const [previewSkinTheme, setPreviewSkinTheme] = useState<'light' | 'dark' | null>(null)
  const [focusedPluginId, setFocusedPluginId] = useState<string | undefined>(undefined)
  const [undoStack, setUndoStack] = useState<UndoEntry[]>([])
  const [redoStack, setRedoStack] = useState<UndoEntry[]>([])
  const undoStackRef = useRef<UndoEntry[]>([])
  const redoStackRef = useRef<UndoEntry[]>([])
  undoStackRef.current = undoStack
  redoStackRef.current = redoStack

  const modulesRef = useRef<PortalModule[]>(initialModules)
  const presetRef = useRef<PortalPreset | undefined>(initialPreset)
  const backdropRef = useRef<SpaceBackdropConfig | null>(initialBackdrop)
  const overlaysRef = useRef<SpaceOverlayConfig[]>(initialOverlays)
  const skinRef = useRef<SpaceSkinConfig | null>(initialSkin)
  const contentAlignRef = useRef<PortalContentAlign>(resolvedInitialAlign)

  const [installed, setInstalled] = useState<Set<string>>(new Set(installedIds))
  const [enabled, setEnabled] = useState<Set<string>>(new Set(enabledIds))
  const [installedPluginList, setInstalledPluginList] =
    useState<StudioInstalledPluginRow[]>(installedPlugins)
  const [busyPluginId, setBusyPluginId] = useState<string | null>(null)
  const [settingsModuleId, setSettingsModuleId] = useState<string | null>(null)
  const [paletteOpen, setPaletteOpen] = useState(false)
  const [device, setDevice] = useState<PortalDevice>('desktop')
  const [editMode, setEditMode] = useState<'quick' | 'canvas'>('canvas')
  const [isMobileViewport, setIsMobileViewport] = useState(false)
  const [activePreset, setActivePreset] = useState<HomeLayoutPreset | null>(null)
  const [layerPanel, setLayerPanel] = useState<'none' | 'skin' | 'layers'>('none')
  const [moreMenuOpen, setMoreMenuOpen] = useState(false)
  const moreMenuRef = useRef<HTMLDivElement | null>(null)
  const [busyAdd, setBusyAdd] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const [dragPlugin, setDragPlugin] = useState<PaletteOption | null>(null)
  const dragPluginRef = useRef<PaletteOption | null>(null)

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

  useEffect(() => {
    if (!moreMenuOpen) return
    function onPointerDown(event: PointerEvent) {
      if (event.target instanceof Node && !moreMenuRef.current?.contains(event.target)) {
        setMoreMenuOpen(false)
      }
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape' && !event.defaultPrevented) {
        setMoreMenuOpen(false)
      }
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [moreMenuOpen])

  const saveTimer = useRef<number | null>(null)
  const savingRef = useRef(false)
  const pending = useRef<PortalSnapshot | null>(null)
  const savedPortal = useRef<PortalConfig>(fallbackPortal)
  const [studioPortal, setStudioPortal] = useState<PortalConfig>(fallbackPortal)
  const [layoutSaving, setLayoutSaving] = useState(false)
  const layoutSavingRef = useRef(false)
  const [layoutProposal, setLayoutProposal] = useState<SpaceAgentLayoutProposal | null>(null)
  const placeInGridRef = useRef<StudioPlacer | null>(null)
  const router = useRouter()

  useEffect(() => {
    return () => {
      if (saveTimer.current !== null) window.clearTimeout(saveTimer.current)
    }
  }, [])

  const catalogById = useMemo(
    () => new Map(liveCatalog.map((plugin) => [plugin.id, plugin])),
    [liveCatalog],
  )
  const hasMusic = modules.some((module) => module.pluginId === 'music')
  const hasExplore = modules.some((module) => module.pluginId === 'explore')
  const addOptions: PaletteOption[] = useMemo(
    () =>
      liveCatalog
        .filter(
          (plugin) =>
            (plugin.id !== 'music' || !hasMusic) &&
            (plugin.id !== 'explore' || !hasExplore) &&
            (!isCommunityPluginId(plugin.id) || installed.has(plugin.id)),
        )
        .map((plugin) => ({
          key: `${plugin.id}:${moduleModesFor(plugin.id)[0]}`,
          pluginId: plugin.id,
          mode: moduleModesFor(plugin.id)[0],
          label: plugin.name,
        })),
    [liveCatalog, hasMusic, hasExplore, installed],
  )

  function capturePortalSnapshot(): PortalSnapshot {
    return {
      modules: JSON.parse(JSON.stringify(modulesRef.current)) as PortalModule[],
      preset: presetRef.current,
      backdrop: backdropRef.current ? JSON.parse(JSON.stringify(backdropRef.current)) : null,
      overlays: JSON.parse(JSON.stringify(overlaysRef.current)) as SpaceOverlayConfig[],
      skin: skinRef.current ? JSON.parse(JSON.stringify(skinRef.current)) : null,
      contentAlign: contentAlignRef.current,
    }
  }

  function pushPortalUndo() {
    const snapshot = capturePortalSnapshot()
    setUndoStack((prev) => [...prev.slice(-19), { kind: 'portal', snapshot }])
    setRedoStack([])
  }

  async function flush(): Promise<boolean> {
    if (savingRef.current || layoutSavingRef.current) return false
    const task = pending.current
    if (!task) {
      setSaving(false)
      return true
    }
    pending.current = null
    savingRef.current = true
    setSaving(true)
    setError('')
    try {
      const res = await fetch(`${apiBase}/portal`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          portal: {
            ...(task.preset ? { preset: task.preset } : {}),
            modules: task.modules.map((module) => ({
              id: module.id,
              pluginId: module.pluginId,
              mode: module.mode,
              ...(module.title ? { title: module.title } : {}),
              limit: module.limit,
              config: module.config,
            })),
            ...(task.backdrop !== null ? { backdrop: task.backdrop } : { backdrop: null }),
            ...(task.overlays.length > 0 ? { overlays: task.overlays } : { overlays: [] }),
            ...(task.skin !== null ? { skin: task.skin } : { skin: null }),
            ...(task.contentAlign === 'center' ? { contentAlign: 'center' } : {}),
          },
        }),
      })
      if (!res.ok) {
        const data = (await res.json().catch(() => null)) as { message?: unknown } | null
        setError(typeof data?.message === 'string' && data.message ? data.message : '保存失败，请稍后再试')
        return false
      }
      const result = (await res.json()) as { portal: PortalConfig }
      savedPortal.current = result.portal
      setStudioPortal(result.portal)
      setMessage('已自动保存')
      router.refresh()
      return true
    } catch {
      setError('网络异常，请稍后再试')
      return false
    } finally {
      savingRef.current = false
      if (pending.current) void flush()
      else setSaving(false)
    }
  }

  async function saveLayouts(
    layouts: PortalLayouts | null,
    fromUndo = false,
    base?: PortalConfig,
    nextSync?: PortalLayoutSync,
  ): Promise<boolean> {
    // Explore space stores only ordered modules (no dual-device grid on server).
    if (kind === 'explore') {
      if (!layouts) return true
      const orderedIds = [...layouts.desktop]
        .sort((a, b) => a.y - b.y || a.x - b.x)
        .map((p) => p.moduleId)
      const byId = new Map(modulesRef.current.map((m) => [m.id, m]))
      const reordered = orderedIds.flatMap((id) => {
        const m = byId.get(id)
        return m ? [m] : []
      })
      const seen = new Set(orderedIds)
      for (const m of modulesRef.current) {
        if (!seen.has(m.id)) reordered.push(m)
      }
      if (!fromUndo) pushPortalUndo()
      setStudioPortal((prev) => ({ ...prev, modules: reordered, layouts }))
      commit(reordered, presetRef.current, 120)
      return true
    }

    if (savingRef.current || layoutSavingRef.current || pending.current || !savedPortal.current) return false
    const expected = base ?? savedPortal.current
    const prevSync = expected.layoutSync ?? layoutSyncRef.current
    const autoUnlocked = nextSync === 'independent' && prevSync !== 'independent'
    layoutSavingRef.current = true
    setLayoutSaving(true)
    setError('')
    try {
      const res = await fetch(`${apiBase}/portal`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          layoutEdit: {
            expected,
            layouts,
            ...(nextSync ? { layoutSync: nextSync } : {}),
          },
        }),
      })
      const result = (await res.json()) as { portal?: PortalConfig; message?: string }
      if (!res.ok || !result.portal) {
        setError(result.message ?? '保存布局失败，请稍后再试')
        return false
      }
      savedPortal.current = result.portal
      setStudioPortal(result.portal)
      if (result.portal.layoutSync) {
        layoutSyncRef.current = result.portal.layoutSync
        setLayoutSync(result.portal.layoutSync)
      }
      if (!fromUndo) {
        setUndoStack((prev) => [
          ...prev.slice(-19),
          { kind: 'layout', layouts: expected.layouts ?? null, layoutSync: prevSync },
        ])
        setRedoStack([])
      }
      setMessage(
        fromUndo
          ? '已撤销布局变更'
          : autoUnlocked
            ? '已自动解锁为独立微调，不影响桌面'
            : nextSync === 'linked' && prevSync !== 'linked'
              ? '已按桌面拟合手机布局'
              : '已自动保存布局',
      )
      router.refresh()
      return true
    } catch {
      setError('网络异常，布局未保存')
      return false
    } finally {
      layoutSavingRef.current = false
      setLayoutSaving(false)
      if (pending.current) void flush()
    }
  }

  function handleChangeLayoutSync(nextSync: PortalLayoutSync) {
    if (nextSync === layoutSyncRef.current) return
    layoutSyncRef.current = nextSync
    setLayoutSync(nextSync)
    const currentLayouts =
      savedPortal.current.layouts ?? buildStudioFallback(modulesRef.current.map((m) => m.id))
    if (kind !== 'explore') {
      void saveLayouts(currentLayouts, false, undefined, nextSync).then((ok) => {
        if (ok) {
          setMessage(
            nextSync === 'independent'
              ? '已解锁为双端独立微调'
              : '已锁定内容同步，保留现有手机排布',
          )
        }
      })
    }
  }

  function scheduleSave(
    nextModules: PortalModule[],
    nextPreset = presetRef.current,
    delay = 400,
  ) {
    pending.current = {
      modules: nextModules,
      preset: nextPreset,
      backdrop: backdropRef.current,
      overlays: overlaysRef.current,
      skin: skinRef.current,
      contentAlign: contentAlignRef.current,
    }
    setSaving(true)
    setMessage('')
    if (saveTimer.current !== null) window.clearTimeout(saveTimer.current)
    saveTimer.current = window.setTimeout(() => void flush(), delay)
  }

  function commit(nextModules: PortalModule[], nextPreset = presetRef.current, delay = 400) {
    modulesRef.current = nextModules
    presetRef.current = nextPreset
    setModules(nextModules)
    setPreset(nextPreset)
    scheduleSave(nextModules, nextPreset, delay)
  }

  function updateBackdrop(next: SpaceBackdropConfig | null) {
    pushPortalUndo()
    backdropRef.current = next
    setBackdrop(next)
    scheduleSave(modulesRef.current, presetRef.current, 300)
  }

  function updateOverlays(next: SpaceOverlayConfig[]) {
    pushPortalUndo()
    overlaysRef.current = next
    setOverlays(next)
    scheduleSave(modulesRef.current, presetRef.current, 300)
  }

  function updateSkin(next: SpaceSkinConfig | null) {
    pushPortalUndo()
    skinRef.current = next
    setSkin(next)
    scheduleSave(modulesRef.current, presetRef.current, 350)
  }

  function updateContentAlign(next: PortalContentAlign) {
    if (contentAlignRef.current === next) return
    pushPortalUndo()
    contentAlignRef.current = next
    setContentAlign(next)
    scheduleSave(modulesRef.current, presetRef.current, 200)
  }

  function applyPortalSnapshot(snap: PortalSnapshot) {
    modulesRef.current = snap.modules
    presetRef.current = snap.preset
    backdropRef.current = snap.backdrop
    overlaysRef.current = snap.overlays
    skinRef.current = snap.skin
    contentAlignRef.current = snap.contentAlign
    setModules(snap.modules)
    setPreset(snap.preset)
    setBackdrop(snap.backdrop)
    setOverlays(snap.overlays)
    setSkin(snap.skin)
    setContentAlign(snap.contentAlign)
    scheduleSave(snap.modules, snap.preset, 100)
  }

  const handleGlobalUndo = useCallback(() => {
    const stack = undoStackRef.current
    if (stack.length === 0) return
    const entry = stack[stack.length - 1]
    setUndoStack(stack.slice(0, -1))
    if (entry.kind === 'layout') {
      const currentLayouts = savedPortal.current.layouts ?? null
      setRedoStack((prev) => [
        ...prev.slice(-19),
        { kind: 'layout', layouts: currentLayouts, layoutSync: layoutSyncRef.current },
      ])
      void saveLayouts(entry.layouts, true, undefined, entry.layoutSync)
      return
    }
    const currentSnapshot = capturePortalSnapshot()
    setRedoStack((prev) => [...prev.slice(-19), { kind: 'portal', snapshot: currentSnapshot }])
    applyPortalSnapshot(entry.snapshot)
    setMessage('已撤销上一步改动')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [apiBase, kind])

  const handleGlobalRedo = useCallback(() => {
    const stack = redoStackRef.current
    if (stack.length === 0) return
    const entry = stack[stack.length - 1]
    setRedoStack(stack.slice(0, -1))
    if (entry.kind === 'layout') {
      const currentLayouts = savedPortal.current.layouts ?? null
      setUndoStack((prev) => [
        ...prev.slice(-19),
        { kind: 'layout', layouts: currentLayouts, layoutSync: layoutSyncRef.current },
      ])
      void saveLayouts(entry.layouts, true, undefined, entry.layoutSync)
      setMessage('已反撤销布局变更')
      return
    }
    const currentSnapshot = capturePortalSnapshot()
    setUndoStack((prev) => [...prev.slice(-19), { kind: 'portal', snapshot: currentSnapshot }])
    applyPortalSnapshot(entry.snapshot)
    setMessage('已反撤销上一步改动')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [apiBase, kind])

  // Global Cmd/Ctrl+Z (undo) and Shift+Cmd/Ctrl+Z (redo) keyboard shortcuts
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (!(event.metaKey || event.ctrlKey) || event.altKey) return
      const key = event.key.toLowerCase()
      if (key !== 'z' && !(key === 'y' && !event.shiftKey)) return
      const active = document.activeElement
      if (
        active instanceof HTMLInputElement ||
        active instanceof HTMLTextAreaElement ||
        active instanceof HTMLSelectElement ||
        (active instanceof HTMLElement && active.isContentEditable)
      ) {
        return
      }
      if (event.shiftKey || key === 'y') {
        if (redoStackRef.current.length === 0) return
        event.preventDefault()
        handleGlobalRedo()
        return
      }
      if (undoStackRef.current.length === 0) return
      event.preventDefault()
      handleGlobalUndo()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [handleGlobalUndo, handleGlobalRedo])

  function handleAiApplied(payload: SpaceAiAppliedPayload) {
    pushPortalUndo()
    if (Object.keys(payload.runtimes).length > 0) {
      setLiveRuntimes((prev) => ({ ...prev, ...payload.runtimes }))
    }
    if (payload.touchedPluginIds.length > 0) {
      setInstalled((prev) => new Set([...prev, ...payload.touchedPluginIds]))
      setEnabled((prev) => new Set([...prev, ...payload.touchedPluginIds]))
    }
    if (payload.plugins.length > 0) {
      setInstalledPluginList((prev) => {
        const map = new Map(prev.map((row) => [row.id, row] as const))
        for (const p of payload.plugins) {
          const existing = map.get(p.id)
          map.set(p.id, {
            id: p.id,
            name: p.name,
            enabled: true,
            delisted: false,
            version: existing?.version ?? '0.1.0',
            surfaces: existing?.surfaces ?? [],
          })
        }
        return [...map.values()]
      })
      const incomingManifests: PluginManifest[] = payload.plugins.map((p) => ({
        id: p.id,
        name: p.name,
        version: '0.1.0',
        author: '',
        kind: 'community',
        icon: p.icon,
        description: p.description,
        surfaces: p.surfaces as PluginManifest['surfaces'],
        permissions: p.permissions as PluginManifest['permissions'],
        storage: { scope: 'community', quotaBytes: 5 * 1024 * 1024 },
        configSchema: p.configSchema,
        visibility: { default: 'members', max: 'members' },
        supportsAnonymous: false,
        core: false,
        libs: p.libs as PluginManifest['libs'],
        embedDomains: p.embedDomains,
      }))
      setLiveCustomPlugins((prev) => {
        const map = new Map(prev.map((x) => [x.id, x] as const))
        for (const m of incomingManifests) map.set(m.id, m)
        return [...map.values()]
      })
      setLiveCatalog((prev) => {
        const map = new Map(prev.map((x) => [x.id, x] as const))
        for (const m of incomingManifests) {
          if (m.surfaces.some((s) => s.type === 'home-module' || s.type === 'home-widget')) {
            map.set(m.id, m)
          }
        }
        return [...map.values()]
      })
    }
    if (payload.touchedPluginIds.length > 0) {
      setFocusedPluginId(payload.touchedPluginIds[payload.touchedPluginIds.length - 1])
    }
    const nextPortal = payload.portal
    savedPortal.current = nextPortal
    setStudioPortal(nextPortal)
    modulesRef.current = nextPortal.modules
    presetRef.current = nextPortal.preset
    backdropRef.current = nextPortal.backdrop ?? null
    overlaysRef.current = nextPortal.overlays ?? []
    skinRef.current = nextPortal.skin ?? null
    const nextAlign: PortalContentAlign = nextPortal.contentAlign === 'center' ? 'center' : 'top'
    contentAlignRef.current = nextAlign
    setModules(nextPortal.modules)
    setPreset(nextPortal.preset)
    setBackdrop(nextPortal.backdrop ?? null)
    setOverlays(nextPortal.overlays ?? [])
    setSkin(nextPortal.skin ?? null)
    setContentAlign(nextAlign)
    setMessage('已实时应用')
  }

  function handleExpertLivePreview(patch: {
    pluginId: string
    code: string
    embedDomains: string[]
    configSchema: Record<string, unknown>
  }) {
    setLiveRuntimes((prev) => {
      const existing = prev[patch.pluginId]
      const pluginMeta =
        liveCustomPlugins.find((p) => p.id === patch.pluginId) ??
        liveCatalog.find((p) => p.id === patch.pluginId)
      return {
        ...prev,
        [patch.pluginId]: {
          pluginId: patch.pluginId,
          name: existing?.name ?? pluginMeta?.name ?? patch.pluginId,
          code: patch.code,
          libs: existing?.libs ?? pluginMeta?.libs ?? [],
          libSources: existing?.libSources ?? [],
          embedDomains: patch.embedDomains,
        },
      }
    })
    setLiveCatalog((prev) =>
      prev.map((p) =>
        p.id === patch.pluginId
          ? { ...p, configSchema: patch.configSchema, embedDomains: patch.embedDomains }
          : p,
      ),
    )
    setLiveCustomPlugins((prev) =>
      prev.map((p) =>
        p.id === patch.pluginId
          ? { ...p, configSchema: patch.configSchema, embedDomains: patch.embedDomains }
          : p,
      ),
    )
  }

  function handleExpertSaved(saved: {
    pluginId: string
    version: string
    code: string
    manifest: PluginManifest
  }) {
    handleExpertLivePreview({
      pluginId: saved.pluginId,
      code: saved.code,
      embedDomains: saved.manifest.embedDomains ?? [],
      configSchema: saved.manifest.configSchema,
    })
    setMessage(`代码已保存 (v${saved.version})`)
    router.refresh()
  }

  function renderExpertEditor(pluginId: string) {
    const plugin =
      liveCustomPlugins.find((p) => p.id === pluginId) ?? liveCatalog.find((p) => p.id === pluginId)
    const rt = liveRuntimes[pluginId]
    if (!plugin || !rt) return null
    return (
      <ExpertPluginEditor
        spaceId={space.id}
        plugin={plugin}
        initialCode={rt.code}
        onLivePreviewChange={handleExpertLivePreview}
        onSaved={handleExpertSaved}
      />
    )
  }

  async function uploadPortalMedia(mediaKind: 'image' | 'audio', file: File): Promise<string> {
    const fallback = mediaKind === 'image' ? '图片上传失败' : '音乐上传失败'
    const form = new FormData()
    form.append('file', file)
    const res = await fetch(`${apiBase}/media`, { method: 'POST', body: form })
    const data = (await res.json().catch(() => null)) as { message?: string; url?: unknown } | null
    if (!res.ok) throw new Error(data?.message || fallback)
    const src = data?.url
    if (
      typeof src !== 'string' ||
      !(mediaKind === 'image' ? isCommunityMediaUrl(src, space.id) : isAudioMediaUrl(src, space.id))
    ) {
      throw new Error(fallback)
    }
    return src
  }

  function openModuleSettings(id: string) {
    const mod = modulesRef.current.find((item) => item.id === id)
    if (!mod) return
    pushPortalUndo()
    setSettingsModuleId(id)
    if (isCommunityPluginId(mod.pluginId)) setFocusedPluginId(mod.pluginId)
  }

  function handleModuleSettingsChange(updated: PortalModule) {
    const next = modulesRef.current.map((item) => (item.id === updated.id ? updated : item))
    commit(next, presetRef.current, 350)
  }

  async function handleSwitchView(
    device: PortalDevice,
    placement: PortalPlacement,
    nextView: PortalModuleMode,
    currentLayouts: PortalLayouts,
  ) {
    const mod = modulesRef.current.find((m) => m.id === placement.moduleId)
    if (!mod) return
    const nextSide = switchPlacementViewAndReflow(
      currentLayouts[device],
      device,
      placement.moduleId,
      nextView,
    )
    const sync = layoutSyncRef.current
    let nextLayouts: PortalLayouts = { ...currentLayouts, [device]: nextSide }
    let nextSync: PortalLayoutSync | undefined
    if (device === 'desktop' && sync === 'linked') {
      nextLayouts = {
        desktop: nextSide,
        mobile: fitMobileFromDesktop(nextSide, modulesRef.current),
      }
    } else if (device === 'mobile' && sync !== 'independent') {
      nextSync = 'independent'
    }

    // If switching back from entry -> stream/widget and the underlying module.mode was legacy 'entry',
    // upgrade module.mode first so it genuinely renders as a stream/widget instead of staying stuck as entry!
    const needsModeUpgrade = nextView !== 'entry' && mod.mode === 'entry'
    if (needsModeUpgrade) {
      pushPortalUndo()
      const upgraded: PortalModule = {
        ...mod,
        mode: nextView,
        config:
          nextView === 'stream' && !mod.config.layout
            ? { ...mod.config, layout: 'list' }
            : mod.config,
      }
      const nextModules = modulesRef.current.map((m) => (m.id === mod.id ? upgraded : m))
      modulesRef.current = nextModules
      setModules(nextModules)
      if (device === 'desktop' && sync === 'linked') {
        nextLayouts = {
          desktop: nextSide,
          mobile: fitMobileFromDesktop(nextSide, nextModules),
        }
      }
      pending.current = {
        modules: nextModules,
        preset: presetRef.current,
        backdrop: backdropRef.current,
        overlays: overlaysRef.current,
        skin: skinRef.current,
        contentAlign: contentAlignRef.current,
      }
      if (saveTimer.current !== null) {
        window.clearTimeout(saveTimer.current)
        saveTimer.current = null
      }
      const ok = await flush()
      if (ok && kind !== 'explore') {
        await saveLayouts(nextLayouts, false, savedPortal.current, nextSync)
      }
      return
    }

    await saveLayouts(nextLayouts, false, undefined, nextSync)
  }

  function duplicate(index: number): string | null {
    const current = modulesRef.current
    const source = current[index]
    if (!source || source.pluginId === 'music' || source.pluginId === 'explore') return null
    pushPortalUndo()
    const copy = cloneModule(source)
    const next = [...current]
    next.splice(index + 1, 0, copy)
    commit(next, presetRef.current, 100)
    return copy.id
  }

  function removeFromStudio(id: string) {
    pushPortalUndo()
    const current = { ...savedPortal.current, modules: modulesRef.current }
    const next = applyStudioModuleAction(current, { type: 'remove', id })
    if (settingsModuleId === id) setSettingsModuleId(null)
    commit(next.modules, presetRef.current, 100)
  }

  async function ensurePlugin(pluginId: string): Promise<boolean> {
    const captureRuntime = (data: { runtime?: unknown } | null) => {
      const rt = data?.runtime
      if (
        rt &&
        typeof rt === 'object' &&
        'pluginId' in rt &&
        typeof (rt as { pluginId?: unknown }).pluginId === 'string'
      ) {
        const serialized = rt as SerializedPluginRuntime
        setLiveRuntimes((prev) => ({ ...prev, [serialized.pluginId]: serialized }))
      }
    }

    const needsRuntime = isCommunityPluginId(pluginId) && !liveRuntimes[pluginId]
    if (!installed.has(pluginId) || needsRuntime) {
      const res = await fetch(`${apiBase}/plugins`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ pluginId, install: true }),
      })
      const data = (await res.json().catch(() => null)) as {
        message?: unknown
        runtime?: unknown
      } | null
      if (!res.ok) {
        setError(typeof data?.message === 'string' && data.message ? data.message : '安装插件失败')
        return false
      }
      captureRuntime(data)
      setInstalled((current) => new Set([...current, pluginId]))
      setEnabled((current) => new Set([...current, pluginId]))
      return true
    }
    if (!enabled.has(pluginId)) {
      const res = await fetch(`${apiBase}/plugins`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ pluginId, enabled: true }),
      })
      const data = (await res.json().catch(() => null)) as {
        message?: unknown
        runtime?: unknown
      } | null
      if (!res.ok) {
        setError(typeof data?.message === 'string' && data.message ? data.message : '启用插件失败')
        return false
      }
      captureRuntime(data)
      setEnabled((current) => new Set([...current, pluginId]))
    }
    return true
  }

  async function addFromPalette(option: PaletteOption, target: StudioDropTarget | null = null) {
    if (busyAdd) return
    if (option.pluginId === 'music' && modulesRef.current.some((module) => module.pluginId === 'music')) {
      setError('每个空间只能有一个音乐模块')
      return
    }
    if (option.pluginId === 'explore' && modulesRef.current.some((module) => module.pluginId === 'explore')) {
      setError('每个空间只能有一个公开内容模块')
      return
    }
    setBusyAdd(option.key)
    setError('')
    try {
      if (!(await ensurePlugin(option.pluginId))) return
      pushPortalUndo()
      const current = modulesRef.current
      const addedPlugin = catalogById.get(option.pluginId)
      const initialConfig =
        addedPlugin && isCommunityPluginId(option.pluginId)
          ? defaultConfigFromSchema(addedPlugin.configSchema)
          : undefined
      const created = makeModule({
        id: newId(),
        pluginId: option.pluginId,
        mode: option.mode,
        ...(option.pluginId === 'explore' ? { limit: 20 } : {}),
        ...(initialConfig ? { config: initialConfig } : {}),
      })
      const next = [...current, created]
      commit(next, presetRef.current, 80)
      const entryOnNarrow =
        isStreamablePlugin(option.pluginId) || isCommunityPluginId(option.pluginId)
      placeInGridRef.current?.(created.id, target, { entryOnNarrow })
    } finally {
      setBusyAdd(null)
    }
  }

  const handlePaletteDragStart = useCallback(
    (option: PaletteOption, event: React.DragEvent<HTMLButtonElement>) => {
      event.dataTransfer.effectAllowed = 'copy'
      event.dataTransfer.setData('application/x-hicomu-plugin', option.key)
      event.dataTransfer.setData('text/plain', option.key)
      dragPluginRef.current = option
      setDragPlugin(option)
    },
    [],
  )

  const handlePaletteDragEnd = useCallback(() => {
    dragPluginRef.current = null
    setDragPlugin(null)
  }, [])

  const handlePaletteClick = useCallback(
    (option: PaletteOption) => {
      void addFromPalette(option, null)
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [busyAdd, installed, enabled, apiBase],
  )

  function handleGridPaletteDrop(target: StudioDropTarget, pluginKey?: string) {
    const option =
      (pluginKey ? addOptions.find((entry) => entry.key === pluginKey) : null) ??
      dragPluginRef.current
    dragPluginRef.current = null
    setDragPlugin(null)
    if (option) {
      void addFromPalette(option, target)
    }
  }

  const handleToggleInstalledPlugin = useCallback(
    async (pluginId: string, nextEnabled: boolean) => {
      if (busyPluginId) return
      setBusyPluginId(pluginId)
      setError('')
      try {
        const res = await fetch(`${apiBase}/plugins`, {
          method: 'PATCH',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ pluginId, enabled: nextEnabled }),
        })
        const data = (await res.json().catch(() => null)) as {
          message?: unknown
          error?: unknown
          runtime?: unknown
        } | null
        if (!res.ok) {
          setError(
            typeof data?.message === 'string' && data.message
              ? data.message
              : typeof data?.error === 'string' && data.error
                ? data.error
                : '插件状态修改失败',
          )
          return
        }
        const rt = data?.runtime
        if (
          nextEnabled &&
          rt &&
          typeof rt === 'object' &&
          'pluginId' in rt &&
          typeof (rt as { pluginId?: unknown }).pluginId === 'string'
        ) {
          const serialized = rt as SerializedPluginRuntime
          setLiveRuntimes((prev) => ({ ...prev, [serialized.pluginId]: serialized }))
        }
        setEnabled((prev) => {
          const next = new Set(prev)
          if (nextEnabled) next.add(pluginId)
          else next.delete(pluginId)
          return next
        })
        setInstalledPluginList((prev) =>
          prev.map((row) => (row.id === pluginId ? { ...row, enabled: nextEnabled } : row)),
        )
        setMessage(nextEnabled ? '插件已启用' : '插件已停用')
        router.refresh()
      } catch {
        setError('网络异常，请稍后再试')
      } finally {
        setBusyPluginId(null)
      }
    },
    [apiBase, busyPluginId, router],
  )

  const handleUninstallInstalledPlugin = useCallback(
    async (pluginId: string) => {
      if (busyPluginId) return
      setBusyPluginId(pluginId)
      setError('')
      try {
        const res = await fetch(`${apiBase}/plugins`, {
          method: 'PATCH',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ pluginId, uninstall: true }),
        })
        const data = (await res.json().catch(() => null)) as {
          message?: unknown
          error?: unknown
        } | null
        if (!res.ok) {
          setError(
            typeof data?.message === 'string' && data.message
              ? data.message
              : typeof data?.error === 'string' && data.error
                ? data.error
                : '卸载插件失败',
          )
          return
        }
        setInstalled((prev) => {
          const next = new Set(prev)
          next.delete(pluginId)
          return next
        })
        setEnabled((prev) => {
          const next = new Set(prev)
          next.delete(pluginId)
          return next
        })
        setInstalledPluginList((prev) => prev.filter((row) => row.id !== pluginId))
        // Sync local canvas state with server-side uninstall cleanup.
        const remainingModules = modulesRef.current.filter((m) => m.pluginId !== pluginId)
        const removedModuleIds = new Set(
          modulesRef.current.filter((m) => m.pluginId === pluginId).map((m) => m.id),
        )
        modulesRef.current = remainingModules
        setModules(remainingModules)
        if (settingsModuleId && removedModuleIds.has(settingsModuleId)) {
          setSettingsModuleId(null)
        }
        if (backdropRef.current?.pluginId === pluginId) {
          backdropRef.current = null
          setBackdrop(null)
        }
        if (overlaysRef.current.some((o) => o.pluginId === pluginId)) {
          const nextOverlays = overlaysRef.current.filter((o) => o.pluginId !== pluginId)
          overlaysRef.current = nextOverlays
          setOverlays(nextOverlays)
        }
        if (skinRef.current?.pluginId === pluginId) {
          const nextSkin = { ...skinRef.current, pluginId: null }
          skinRef.current = nextSkin
          setSkin(nextSkin)
        }
        const cleanedLayouts = savedPortal.current.layouts
          ? {
              desktop: savedPortal.current.layouts.desktop.filter(
                (p) => !removedModuleIds.has(p.moduleId),
              ),
              mobile: savedPortal.current.layouts.mobile.filter(
                (p) => !removedModuleIds.has(p.moduleId),
              ),
            }
          : undefined
        const nextSaved: PortalConfig = {
          ...savedPortal.current,
          modules: remainingModules,
          ...(cleanedLayouts ? { layouts: cleanedLayouts } : {}),
          backdrop: backdropRef.current,
          overlays: overlaysRef.current,
          skin: skinRef.current,
        }
        savedPortal.current = nextSaved
        setStudioPortal(nextSaved)
        setMessage('已卸载插件并清理挂载')
        router.refresh()
      } catch {
        setError('网络异常，请稍后再试')
      } finally {
        setBusyPluginId(null)
      }
    },
    [apiBase, busyPluginId, router, settingsModuleId],
  )

  const denseHome = space.kind === 'community' && space.homeStyle === 'hc'
  const activeSettingsModule = settingsModuleId
    ? modules.find((m) => m.id === settingsModuleId) ?? null
    : null
  const dialogPlugin = activeSettingsModule ? catalogById.get(activeSettingsModule.pluginId) : undefined

  const resolvedCanvasModules = useMemo(
    () =>
      modules.flatMap(({ pluginId, ...module }) => {
        const plugin = catalogById.get(pluginId)
        return plugin &&
          (enabled.has(pluginId) || (pluginId === 'space-header' && !installed.has(pluginId)))
          ? [{ ...module, plugin }]
          : []
      }),
    [modules, catalogById, enabled, installed],
  )

  const effectiveBackdrop =
    backdrop && (!isCommunityPluginId(backdrop.pluginId) || enabled.has(backdrop.pluginId))
      ? backdrop
      : null
  const effectiveOverlays = overlays.filter(
    (ov) => !isCommunityPluginId(ov.pluginId) || enabled.has(ov.pluginId),
  )
  const effectiveSkin =
    skin?.pluginId && isCommunityPluginId(skin.pluginId) && !enabled.has(skin.pluginId)
      ? { ...skin, pluginId: null }
      : skin

  const activeLayerCount =
    (effectiveBackdrop?.enabled ? 1 : 0) + effectiveOverlays.filter((o) => o.enabled).length
  const currentLayouts =
    studioPortal.layouts ?? buildStudioFallback(resolvedCanvasModules.map((m) => m.id))

  return (
    <div
      className={[
        'hc-studio',
        denseHome ? 'hc-home-dense' : '',
        dragPlugin ? 'hc-studio-dragging' : '',
        'hc-studio-has-aibar',
      ]
        .filter(Boolean)
        .join(' ')}
      data-palette-open={paletteOpen ? 'true' : 'false'}
    >
      <button
        className="hc-studio-fab"
        type="button"
        aria-label="打开插件面板"
        onClick={() => setPaletteOpen((value) => !value)}
      >
        插件
      </button>

      <StudioPalette
        spaceId={space.id}
        options={addOptions}
        installedPlugins={installedPluginList}
        canUninstall={canUninstallPlugins}
        busyAdd={busyAdd}
        busyPluginId={busyPluginId}
        disabled={layoutSaving}
        saving={saving || layoutSaving}
        message={message}
        error={error}
        canUndo={undoStack.length > 0}
        canRedo={redoStack.length > 0}
        onUndo={handleGlobalUndo}
        onRedo={handleGlobalRedo}
        onDragStartOption={handlePaletteDragStart}
        onDragEndOption={handlePaletteDragEnd}
        onClickOption={handlePaletteClick}
        onTogglePluginEnabled={(pid, next) => void handleToggleInstalledPlugin(pid, next)}
        onUninstallPlugin={(pid) => void handleUninstallInstalledPlugin(pid)}
      />

      {/* Unified single-row workbench topbar */}
      <header className="hc-card hc-studio-topbar" aria-label="装扮工作台工具栏">
        <div className="hc-studio-topbar-group hc-studio-topbar-left">
          <button
            type="button"
            className="hc-studio-back-link"
            onClick={() => {
              const target = backHref ?? basePath
              // Replace instead of push so pressing Back from the home/space never loops back into the studio.
              router.replace(target)
            }}
          >
            ← {backLabel}
          </button>
          <span className="hc-studio-topbar-sep" aria-hidden="true" />
          <SpaceAppearance space={space} apiBase={apiBase} inline />
          <button
            type="button"
            data-layer-trigger="skin"
            className={`hc-layer-tab${layerPanel === 'skin' ? ' hc-layer-tab-active' : ''}`}
            aria-expanded={layerPanel === 'skin'}
            onClick={() => {
              setMoreMenuOpen(false)
              setLayerPanel((cur) => (cur === 'skin' ? 'none' : 'skin'))
            }}
          >
            皮肤与背景
            <svg className="hc-layer-tab-chevron" aria-hidden="true" width="12" height="12" viewBox="0 0 12 12" fill="none">
              <path d="m2.5 4.5 3.5 3 3.5-3" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>

          <button
            type="button"
            data-layer-trigger="layers"
            className={`hc-layer-tab${layerPanel === 'layers' ? ' hc-layer-tab-active' : ''}`}
            aria-expanded={layerPanel === 'layers'}
            onClick={() => {
              setMoreMenuOpen(false)
              setLayerPanel((cur) => (cur === 'layers' ? 'none' : 'layers'))
            }}
          >
            动态层与彩蛋
            {activeLayerCount > 0 ? (
              <span className="hc-studio-tab-badge hc-tabular">{activeLayerCount}</span>
            ) : null}
            <svg className="hc-layer-tab-chevron" aria-hidden="true" width="12" height="12" viewBox="0 0 12 12" fill="none">
              <path d="m2.5 4.5 3.5 3 3.5-3" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>

          <div className="hc-studio-more-wrap" ref={moreMenuRef}>
            <button
              type="button"
              className={`hc-layer-tab${moreMenuOpen || activePreset ? ' hc-layer-tab-active' : ''}`}
              aria-expanded={moreMenuOpen}
              onClick={() => setMoreMenuOpen((open) => !open)}
            >
              更多
              <svg className="hc-layer-tab-chevron" aria-hidden="true" width="12" height="12" viewBox="0 0 12 12" fill="none">
                <path d="m2.5 4.5 3.5 3 3.5-3" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </button>

            {moreMenuOpen ? (
              <div className="hc-card hc-studio-more-menu" role="menu" aria-label="更多布局选项">
                <div className="hc-studio-more-section">
                  <span className="hc-studio-more-label">快速排布</span>
                  <div className="hc-studio-more-pills">
                    <button
                      type="button"
                      className={`hc-studio-more-pill${activePreset === 'bento' ? ' is-active' : ''}`}
                      onClick={() => {
                        setActivePreset('bento')
                        setMoreMenuOpen(false)
                      }}
                    >
                      居中便当
                    </button>
                    <button
                      type="button"
                      className={`hc-studio-more-pill${activePreset === 'focus' ? ' is-active' : ''}`}
                      onClick={() => {
                        setActivePreset('focus')
                        setMoreMenuOpen(false)
                      }}
                    >
                      主角型
                    </button>
                    <button
                      type="button"
                      className={`hc-studio-more-pill${activePreset === 'index' ? ' is-active' : ''}`}
                      onClick={() => {
                        setActivePreset('index')
                        setMoreMenuOpen(false)
                      }}
                    >
                      索引型
                    </button>
                  </div>
                </div>

                <div className="hc-studio-more-section">
                  <span className="hc-studio-more-label">页面对齐</span>
                  <div className="hc-mode-switch" role="group" aria-label="页面内容对齐">
                    <button
                      type="button"
                      className={`hc-mode-switch-btn${contentAlign !== 'center' ? ' hc-mode-switch-btn-active' : ''}`}
                      aria-pressed={contentAlign !== 'center'}
                      onClick={() => updateContentAlign('top')}
                    >
                      默认铺排
                    </button>
                    <button
                      type="button"
                      className={`hc-mode-switch-btn${contentAlign === 'center' ? ' hc-mode-switch-btn-active' : ''}`}
                      aria-pressed={contentAlign === 'center'}
                      onClick={() => updateContentAlign('center')}
                    >
                      页面居中
                    </button>
                  </div>
                </div>

                <div className="hc-studio-more-section">
                  <span className="hc-studio-more-label">编辑方式</span>
                  <div className="hc-mode-switch" role="group" aria-label="编辑方式">
                    <button
                      type="button"
                      className={`hc-mode-switch-btn${editMode === 'canvas' ? ' hc-mode-switch-btn-active' : ''}`}
                      aria-pressed={editMode === 'canvas'}
                      onClick={() => setEditMode('canvas')}
                    >
                      画布
                    </button>
                    <button
                      type="button"
                      className={`hc-mode-switch-btn${editMode === 'quick' ? ' hc-mode-switch-btn-active' : ''}`}
                      aria-pressed={editMode === 'quick'}
                      onClick={() => setEditMode('quick')}
                    >
                      轻编
                    </button>
                  </div>
                </div>

                {kind === 'community' ? (
                  <>
                    <div className="hc-studio-more-divider" />
                    <a
                      className="hc-studio-more-item"
                      href={`/api/communities/${space.id}/template`}
                      download
                      onClick={() => setMoreMenuOpen(false)}
                    >
                      <span>导出结构文件（模板）</span>
                      <span className="hc-studio-more-meta">JSON</span>
                    </a>
                  </>
                ) : null}
              </div>
            ) : null}
          </div>
        </div>

        <div className="hc-studio-topbar-group hc-studio-topbar-right">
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

          {kind !== 'explore' ? (
            <button
              type="button"
              className={`hc-portal-action hc-portal-sync-btn${layoutSync !== 'independent' ? ' hc-portal-action-primary' : ''}`}
              aria-pressed={layoutSync !== 'independent'}
              disabled={saving || layoutSaving}
              onClick={() =>
                handleChangeLayoutSync(layoutSync === 'independent' ? 'content' : 'independent')
              }
              title={
                layoutSync === 'linked'
                  ? '桌面排布与增删自动拟合到手机；点击解锁为双端独立微调'
                  : layoutSync === 'content'
                    ? '增删模块同步双端，保留手机现有微调；点击解锁'
                    : '双端独立微调中；点击重新锁定内容同步'
              }
            >
              <svg aria-hidden="true" width="12" height="12" viewBox="0 0 16 16" fill="none">
                {layoutSync !== 'independent' ? (
                  <>
                    <rect x="3" y="7" width="10" height="7" rx="1.8" stroke="currentColor" strokeWidth="1.5" />
                    <path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
                  </>
                ) : (
                  <>
                    <rect x="3" y="7" width="10" height="7" rx="1.8" stroke="currentColor" strokeWidth="1.5" />
                    <path d="M5.5 7V5a2.5 2.5 0 0 1 4.7-1.2" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
                  </>
                )}
              </svg>
              <span>
                {layoutSync === 'linked'
                  ? '同步中'
                  : layoutSync === 'content'
                    ? '内容同步'
                    : '独立微调'}
              </span>
            </button>
          ) : null}

          {kind !== 'explore' && device === 'mobile' && layoutSync !== 'linked' ? (
            <button
              type="button"
              className="hc-portal-action"
              disabled={saving || layoutSaving}
              onClick={() => {
                const fitted = fitMobileFromDesktop(currentLayouts.desktop, resolvedCanvasModules)
                void saveLayouts({ ...currentLayouts, mobile: fitted }, false, undefined, 'linked')
              }}
              title="按当前桌面排布重新拟合手机端布局"
            >
              按桌面拟合
            </button>
          ) : null}

          <label className="hc-studio-expert-toggle" title="切换专家模式，直接编辑自定义插件代码">
            <span>专家模式</span>
            <button
              type="button"
              role="switch"
              aria-checked={expertMode}
              className={`hc-mini-switch${expertMode ? ' is-on' : ''}`}
              onClick={() => setExpertMode((v) => !v)}
            >
              <span className="hc-mini-switch-thumb" aria-hidden="true" />
            </button>
          </label>
        </div>
      </header>

      <SpaceLayerEditor
        apiBase={apiBase}
        customPlugins={liveCustomPlugins}
        backdrop={backdrop}
        overlays={overlays}
        skin={skin}
        contentAlign={contentAlign}
        expertMode={expertMode}
        panel={layerPanel}
        onPanelChange={setLayerPanel}
        hideBar
        onToggleExpertMode={setExpertMode}
        onEnsurePlugin={ensurePlugin}
        onChangeBackdrop={updateBackdrop}
        onChangeOverlays={updateOverlays}
        onChangeSkin={updateSkin}
        onChangeContentAlign={updateContentAlign}
        onPreviewThemeChange={setPreviewSkinTheme}
        renderExpertCodeEditor={renderExpertEditor}
      />

      <SpacePluginLayers
        spaceId={space.id}
        spaceKind={space.kind}
        backdrop={effectiveBackdrop}
        overlays={effectiveOverlays}
        skin={effectiveSkin}
        runtimes={liveRuntimes}
        isLiveOverride
        previewUserTheme={previewSkinTheme}
      >
        <div
          className="hc-studio-canvas"
          data-portal-align={contentAlign}
          data-palette-drop={dragPlugin ? 'true' : undefined}
          onDragOver={(event) => {
            if (!dragPluginRef.current) return
            event.preventDefault()
            event.dataTransfer.dropEffect = 'copy'
          }}
          onDrop={(event) => {
            if (!dragPluginRef.current) return
            event.preventDefault()
            const pluginKey =
              event.dataTransfer.getData('application/x-hicomu-plugin') ||
              event.dataTransfer.getData('text/plain') ||
              undefined
            const option =
              (pluginKey ? addOptions.find((entry) => entry.key === pluginKey) : null) ??
              dragPluginRef.current
            dragPluginRef.current = null
            setDragPlugin(null)
            if (option) void addFromPalette(option, null)
          }}
          onClickCapture={(event) => {
            if ((event.target as Element | null)?.closest('.hc-portal-grid a, .hc-studio-block a')) {
              event.preventDefault()
            }
          }}
        >
          {error && (
            <p className="hc-error" role="alert">
              {error}
            </p>
          )}
          <PortalLayoutControls
            portal={studioPortal}
            device={device}
            editMode={editMode}
            isMobileViewport={isMobileViewport}
            preset={activePreset}
            onClosePreset={() => setActivePreset(null)}
            layoutSync={layoutSync}
            contentAlign={contentAlign}
            onChangeContentAlign={updateContentAlign}
            busy={saving || layoutSaving || Boolean(busyAdd)}
            onSave={(layouts, nextSync) => saveLayouts(layouts, false, undefined, nextSync)}
            onOpenSettings={openModuleSettings}
            onRemove={removeFromStudio}
            onSwitchView={(dev, pl, nextView, curLayouts) =>
              void handleSwitchView(dev, pl, nextView, curLayouts)
            }
            draggingPalettePluginId={dragPlugin?.pluginId ?? null}
            onPaletteDrop={handleGridPaletteDrop}
            onRegisterPlacer={(placer) => {
              placeInGridRef.current = placer
            }}
            onDuplicate={(id) => duplicate(modulesRef.current.findIndex((item) => item.id === id))}
            proposal={layoutProposal}
            onProposalDecision={async (confirm) => {
              if (
                !confirm ||
                (layoutProposal && (await saveLayouts(layoutProposal.layouts, false, layoutProposal.expected)))
              ) {
                setLayoutProposal(null)
              }
            }}
            space={space}
            basePath={basePath}
            streams={streams}
            memberCount={memberCount}
            owner={owner}
            blogEnabled={blogEnabled}
            canWrite={false}
            showEmpty
            pluginRuntimes={liveRuntimes}
            modules={resolvedCanvasModules}
          />
        </div>
      </SpacePluginLayers>

      {activeSettingsModule && dialogPlugin && (
        <PortalModuleSettingsDialog
          key={activeSettingsModule.id}
          module={activeSettingsModule}
          plugin={dialogPlugin}
          kind={kind}
          apiBase={apiBase}
          spaceId={space.id}
          saving={saving}
          onUpload={uploadPortalMedia}
          onChange={handleModuleSettingsChange}
          onClose={() => setSettingsModuleId(null)}
          expertEditor={expertMode ? renderExpertEditor(dialogPlugin.id) : null}
        />
      )}

      <SpaceAiBar
        spaceId={space.id}
        spaceName={space.name}
        isSiteAdmin={false}
        focusedPluginId={focusedPluginId}
        focusedPluginName={
          focusedPluginId ? liveCustomPlugins.find((p) => p.id === focusedPluginId)?.name : undefined
        }
        onFocusPlugin={setFocusedPluginId}
        siteAiDefault={siteAiDefault}
        canUndo={undoStack.length > 0}
        onUndo={handleGlobalUndo}
        onApplied={handleAiApplied}
        onLayoutProposal={kind !== 'explore' ? setLayoutProposal : undefined}
      />
    </div>
  )
}
