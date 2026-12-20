'use client'

import { useState } from 'react'
import type { GovernanceLogEntry, GovernanceSnapshot } from '@/lib/governance'

function formatTime(ts: number): string {
  const d = new Date(ts)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
}

function fmtBytes(bytes: number): string {
  if (!bytes) return '0 B'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

function taskLabel(task: string): string {
  if (task === 'sync-sqlite') return 'SQLite 索引同步'
  if (task === 'audit-orphans') return '孤儿数据盘点'
  if (task === 'cleanup-orphans') return '孤儿数据安全清理'
  return task
}

export function SiteGovernancePanel({ initial }: { initial: GovernanceSnapshot }) {
  const [snapshot, setSnapshot] = useState<GovernanceSnapshot>(initial)
  const [expandedKey, setExpandedKey] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function refresh() {
    setLoading(true)
    setError(null)
    try {
      const res = await fetch('/api/site/governance', { cache: 'no-store' })
      const body = (await res.json().catch(() => ({}))) as Partial<GovernanceSnapshot> & { error?: string }
      if (!res.ok || !Array.isArray(body.logs)) {
        setError(body.error ?? '刷新失败')
        return
      }
      setSnapshot({
        logs: body.logs as GovernanceLogEntry[],
        dbStats: body.dbStats ?? null,
      })
    } catch {
      setError('网络异常，请稍后再试')
    } finally {
      setLoading(false)
    }
  }

  return (
    <section className="hc-card" id="site-governance">
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '12px',
          flexWrap: 'wrap',
        }}
      >
        <h2 className="hc-section-title" style={{ margin: 0 }}>
          自动化治理日志（仅站长可见）
        </h2>
        <button
          type="button"
          className="hc-text-button"
          disabled={loading}
          onClick={() => void refresh()}
        >
          {loading ? '刷新中…' : '刷新日志'}
        </button>
      </div>
      <p className="hc-hint">
        展示服务器定时任务（<code>scripts/run-governance.mjs</code>）最近的同步、盘点与回收站清理记录。
      </p>

      {error ? (
        <p className="hc-form-error" role="alert">
          {error}
        </p>
      ) : null}

      {snapshot.dbStats ? (
        <div className="hc-stats-grid" style={{ marginBottom: '12px' }}>
          <div className="hc-stat-box">
            <span className="hc-stat-label">SQLite 索引媒体</span>
            <strong className="hc-stat-value">{snapshot.dbStats.media}</strong>
            <span className="hc-stat-sub">
              未引用 {snapshot.dbStats.orphanMedia} 个（{fmtBytes(snapshot.dbStats.orphanBytes)}）
            </span>
          </div>
          <div className="hc-stat-box">
            <span className="hc-stat-label">插件与安装</span>
            <strong className="hc-stat-value">{snapshot.dbStats.installs}</strong>
            <span className="hc-stat-sub">
              已注册 {snapshot.dbStats.plugins} 个插件 · {snapshot.dbStats.spaces} 个空间
            </span>
          </div>
        </div>
      ) : (
        <p className="hc-hint">尚未生成 SQLite 索引（data/hicomu.db），运行一次治理脚本后会自动出现。</p>
      )}

      {snapshot.logs.length === 0 ? (
        <p className="hc-hint">
          暂无执行记录。可在服务器上运行 <code>node scripts/run-governance.mjs</code> 或配置 crontab 定时执行。
        </p>
      ) : (
        <ul className="hc-plain-list hc-settings-scroll">
          {snapshot.logs.map((entry, idx) => {
            const key = `${entry.ts}-${entry.task}-${idx}`
            const open = expandedKey === key
            return (
              <li key={key} style={{ padding: '10px 0', borderBottom: '1px solid var(--hc-border)' }}>
                <div className="hc-member-row" style={{ borderBottom: 0, padding: 0 }}>
                  <span className="hc-member-identity">
                    <span className="hc-member-name">
                      {taskLabel(entry.task)}
                      <span className="hc-hint" style={{ marginLeft: '8px' }}>
                        {entry.ok ? '成功' : '失败'} · {entry.durationMs}ms
                      </span>
                    </span>
                    <span className="hc-hint">
                      {formatTime(entry.ts)} · {entry.summary}
                    </span>
                  </span>
                  <span className="hc-form-actions">
                    <button
                      type="button"
                      className="hc-text-button"
                      onClick={() => setExpandedKey(open ? null : key)}
                    >
                      {open ? '收起' : '详情'}
                    </button>
                  </span>
                </div>
                {open ? (
                  <pre
                    style={{
                      margin: '8px 0 0',
                      padding: '10px',
                      borderRadius: '8px',
                      background: 'var(--hc-surface-subtle)',
                      border: '1px solid var(--hc-border)',
                      fontSize: '12px',
                      lineHeight: 1.5,
                      whiteSpace: 'pre-wrap',
                      wordBreak: 'break-word',
                      maxHeight: '280px',
                      overflow: 'auto',
                    }}
                  >
                    {entry.output || '（无输出）'}
                  </pre>
                ) : null}
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}
