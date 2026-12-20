'use client'

import { useCallback, useEffect, useRef, useState } from 'react'

interface TourStep {
  id: string
  kicker: string
  title: string
  body: string
  /** CSS selectors tried in order; the first visible element is highlighted. */
  selectors: string[]
}

const TOUR_STEPS: TourStep[] = [
  {
    id: 'welcome',
    kicker: '欢迎来到 HiComu',
    title: '30 秒摸熟这里',
    body: 'HiComu 是一个「社区 + 个人家」双层空间。接下来按顺序带你认一认各个区域，随时可以跳过，以后也能在「我的」里重开。',
    selectors: [],
  },
  {
    id: 'switcher',
    kicker: '左上角 · 侧栏与社区切换',
    title: '轻点展开，随手切社区',
    body: '点击左上角社区头像（或侧栏空白处）可展开/收起侧栏；点击社区名会直接滑出下拉小卡片，随时切换或新建社区。',
    selectors: ['[data-tour="nav-switcher"] .hc-switcher', '[data-tour="nav-switcher"] .hc-side-avatar-trigger', '[data-tour="nav-switcher"]'],
  },
  {
    id: 'community',
    kicker: '导航 · 社区',
    title: '同好扎堆的小圈子',
    body: '「社区」里可以群聊、写博客、提问答、玩大家做的小程序。切换不同社区时，整个页面主题色都会跟着换。',
    selectors: ['[data-tour="nav-community"]'],
  },
  {
    id: 'blog-qa',
    kicker: '内容 · 博客与问答',
    title: '多处同步 & 安心提问',
    body: '在社区或家里写博客时勾选「发布位置」，一篇文章能同时挂在多个空间，改一处全同步；发动态或提问还支持匿名。',
    selectors: ['[data-tour="nav-community"]'],
  },
  {
    id: 'messages',
    kicker: '导航 · 消息与私友',
    title: '一对一私聊，5 分钟内可撤回',
    body: '在「我的 → 好友」加上私友就能在「消息」里私聊，就算退出同一社区关系也保留（HC 社区成员默认互为私友）。发错消息长按或右键，5 分钟内支持撤回。',
    selectors: ['[data-tour="nav-messages"]'],
  },
  {
    id: 'explore',
    kicker: '导航 · 探索',
    title: '全站公开内容广场',
    body: '「探索」会汇总大家公开分享的博客、问答、小程序和可加入社区。如果你更喜欢清静，也可以在「我的 → 设置」里关掉它。',
    selectors: ['[data-tour="nav-explore"]'],
  },
  {
    id: 'plugins',
    kicker: '左下角 · 创作模式',
    title: '用插件与 AI 自由拼装页面',
    body: '点亮左下角「✦ 创作模式」，用自然语言就能改皮肤、加动态背景或做小挂件；在空间「主页布局与主题」里还可以拖拽排版与切换居中布局。',
    selectors: ['[data-tour="nav-creator"]', '[data-tour="nav-me"]'],
  },
  {
    id: 'home',
    kicker: '个人 · 「家」与插件管理',
    title: '每个账号自带一个家',
    body: '点左下角头像或「我的」可进入个人中心与「我的家」（/h/你的HC号），摆文字、图片、音乐和博客；如果装了太多插件觉得卡顿，可以在「家的设置」里一键停用或卸载，页面超过 3 个小部件也会自动按需休眠保流畅。',
    selectors: ['[data-tour="nav-user"]', '[data-tour="nav-me"]'],
  },
]

interface Rect {
  top: number
  left: number
  width: number
  height: number
}

function findVisibleRect(selectors: string[]): Rect | null {
  if (typeof window === 'undefined' || selectors.length === 0) return null
  for (const sel of selectors) {
    const nodes = document.querySelectorAll(sel)
    for (const node of nodes) {
      const r = node.getBoundingClientRect()
      if (r.width > 0 && r.height > 0 && r.bottom > 0 && r.right > 0) {
        return { top: r.top, left: r.left, width: r.width, height: r.height }
      }
    }
  }
  return null
}

function computeCardPosition(rect: Rect | null, measuredCardH: number): React.CSSProperties {
  if (typeof window === 'undefined') {
    return { top: 120, left: 24 }
  }
  const vw = window.innerWidth
  const vh = window.innerHeight
  const cardW = Math.min(360, vw - 24)
  const cardH = Math.max(210, Math.min(measuredCardH || 240, vh - 32))
  const centered = {
    top: Math.max(12, Math.round((vh - cardH) / 2)),
    left: Math.max(12, Math.round((vw - cardW) / 2)),
  }

  if (!rect) return centered

  // Prefer right of sidebar items if there is room
  if (rect.left < vw * 0.35 && rect.left + rect.width + 18 + cardW <= vw - 12) {
    const top = Math.max(16, Math.min(vh - cardH - 16, rect.top - 8))
    return { top, left: rect.left + rect.width + 16 }
  }
  // Prefer below topbar items
  if (rect.top < vh * 0.4 && rect.top + rect.height + 16 + cardH <= vh - 12) {
    const left = Math.max(12, Math.min(vw - cardW - 12, rect.left + rect.width / 2 - cardW / 2))
    return { top: rect.top + rect.height + 14, left }
  }
  // Prefer above bottom-tab items
  if (rect.top - 16 - cardH >= 12) {
    const left = Math.max(12, Math.min(vw - cardW - 12, rect.left + rect.width / 2 - cardW / 2))
    return { top: Math.max(12, rect.top - cardH - 14), left }
  }
  return centered
}

export function SiteOnboardingTour({
  initialDone,
  onActiveChange,
}: {
  initialDone: boolean
  onActiveChange?: (active: boolean) => void
}) {
  const [mounted, setMounted] = useState(false)
  const [open, setOpen] = useState(!initialDone)
  const [stepIndex, setStepIndex] = useState(0)
  const [targetRect, setTargetRect] = useState<Rect | null>(null)
  const [cardHeight, setCardHeight] = useState(240)
  const [saving, setSaving] = useState(false)
  const cardRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    setMounted(true)
  }, [])

  const step = TOUR_STEPS[stepIndex] ?? TOUR_STEPS[0]

  const measure = useCallback(() => {
    setTargetRect(findVisibleRect(step.selectors))
    if (cardRef.current) {
      const h = cardRef.current.getBoundingClientRect().height
      if (h > 0) setCardHeight(Math.round(h))
    }
  }, [step])

  useEffect(() => {
    if (!open || !mounted) return
    measure()
    const raf = window.requestAnimationFrame(measure)
    window.addEventListener('resize', measure)
    window.addEventListener('scroll', measure, true)

    const appEl = document.querySelector('.hc-app')
    let sideTimer: number | null = null
    const observer = appEl
      ? new MutationObserver(() => {
          measure()
          if (sideTimer !== null) window.clearTimeout(sideTimer)
          sideTimer = window.setTimeout(measure, 240)
        })
      : null
    if (appEl && observer) {
      observer.observe(appEl, { attributes: true, attributeFilter: ['data-side-expanded', 'data-space-chrome'] })
    }

    return () => {
      window.cancelAnimationFrame(raf)
      window.removeEventListener('resize', measure)
      window.removeEventListener('scroll', measure, true)
      observer?.disconnect()
      if (sideTimer !== null) window.clearTimeout(sideTimer)
    }
  }, [open, mounted, measure])

  useEffect(() => {
    onActiveChange?.(open)
  }, [open, onActiveChange])

  useEffect(() => {
    function onStartTour() {
      setStepIndex(0)
      setOpen(true)
    }
    window.addEventListener('hicomu:start-tour', onStartTour)
    return () => window.removeEventListener('hicomu:start-tour', onStartTour)
  }, [])

  const finishTour = useCallback(async () => {
    setOpen(false)
    if (saving) return
    setSaving(true)
    try {
      await fetch('/api/prefs', {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ onboardingDone: true }),
      })
    } catch {
      // Ignore network errors; local UI already closed.
    } finally {
      setSaving(false)
    }
  }, [saving])

  useEffect(() => {
    if (!open) return
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') void finishTour()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [open, finishTour])

  if (!open || !mounted) return null

  const isFirst = stepIndex === 0
  const isLast = stepIndex === TOUR_STEPS.length - 1
  const pad = 6
  const isCompactTarget = Boolean(targetRect && Math.min(targetRect.width, targetRect.height) <= 46)
  const boxStyle: React.CSSProperties | null = targetRect
    ? {
        top: Math.max(4, targetRect.top - pad),
        left: Math.max(4, targetRect.left - pad),
        width: targetRect.width + pad * 2,
        height: targetRect.height + pad * 2,
        ...(isCompactTarget ? { borderRadius: 999 } : {}),
      }
    : null

  return (
    <div className="hc-tour-root" role="dialog" aria-modal="true" aria-label="站内新手引导">
      {boxStyle ? (
        <div className="hc-tour-spotlight" style={boxStyle} aria-hidden="true" />
      ) : (
        <div className="hc-tour-backdrop" aria-hidden="true" />
      )}
      <div ref={cardRef} className="hc-tour-card" style={computeCardPosition(targetRect, cardHeight)}>
        <header className="hc-tour-head">
          <span className="hc-ann-kicker">{step.kicker}</span>
          <button
            type="button"
            className="hc-text-button hc-tour-skip"
            onClick={() => void finishTour()}
          >
            跳过引导
          </button>
        </header>
        <h2 className="hc-tour-title">{step.title}</h2>
        <p className="hc-tour-body">{step.body}</p>
        <footer className="hc-tour-foot">
          <span className="hc-tour-progress">
            {stepIndex + 1} / {TOUR_STEPS.length}
          </span>
          <div className="hc-tour-actions">
            {!isFirst ? (
              <button
                type="button"
                className="hc-text-button"
                onClick={() => setStepIndex((i) => Math.max(0, i - 1))}
              >
                上一步
              </button>
            ) : null}
            <button
              type="button"
              className="hc-button"
              onClick={() => {
                if (isLast) void finishTour()
                else setStepIndex((i) => Math.min(TOUR_STEPS.length - 1, i + 1))
              }}
            >
              {isLast ? '开始体验' : '下一步'}
            </button>
          </div>
        </footer>
      </div>
    </div>
  )
}
