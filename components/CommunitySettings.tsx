'use client'

import { useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import { LeaveCommunityButton } from './LeaveCommunityButton'
import type {
  Space,
  CommunityRole,
  InviteCode,
  JoinRequest,
  Membership,
  Report,
} from '@/lib/types'

type Member = Membership & { displayName: string }

/** The API answers `{error, message}`; `message` is already user-facing Chinese. */
async function errorText(res: Response, fallback: string): Promise<string> {
  try {
    const data = (await res.json()) as { message?: unknown }
    if (typeof data.message === 'string' && data.message) return data.message
  } catch {
    // Non-JSON body — keep the fallback.
  }
  return fallback
}

function roleLabel(role: CommunityRole): string {
  if (role === 'owner') return '站长'
  if (role === 'admin') return '管理员'
  if (role === 'builder') return '共建'
  return '成员'
}

function shortDate(ts: number): string {
  const date = new Date(ts)
  const month = String(date.getUTCMonth() + 1).padStart(2, '0')
  const day = String(date.getUTCDate()).padStart(2, '0')
  return `${date.getUTCFullYear()}-${month}-${day}`
}

/**
 * Two-step destructive button. First click arms it; second click performs the action.
 */
function ConfirmButton({
  label,
  confirmLabel,
  onConfirm,
  busy = false,
}: {
  label: string
  confirmLabel: string
  onConfirm: () => void
  busy?: boolean
}) {
  const [armed, setArmed] = useState(false)

  useEffect(() => {
    if (!armed) return
    const timer = window.setTimeout(() => setArmed(false), 5000)
    return () => window.clearTimeout(timer)
  }, [armed])

  return (
    <button
      type="button"
      className={armed ? 'hc-text-button hc-text-button-confirm' : 'hc-text-button'}
      disabled={busy}
      aria-live={armed ? 'polite' : undefined}
      onClick={() => {
        if (busy) return
        if (armed) {
          setArmed(false)
          onConfirm()
        } else {
          setArmed(true)
        }
      }}
    >
      {busy ? '处理中…' : armed ? confirmLabel : label}
    </button>
  )
}

/**
 * Community Space Management (pure governance: Join & Invites, Members, Reports).
 * Layout, theme, plugins, and template export live in the layout workbench.
 */
export function CommunitySettings({
  community,
  role,
  inviteCodes,
  joinPluginId,
  joinRequests,
  members,
  reports,
}: {
  community: Space
  role: CommunityRole
  inviteCodes: InviteCode[]
  joinPluginId: string
  joinRequests: (JoinRequest & { displayName: string })[]
  members: Member[]
  reports: Report[]
}) {
  const [invites, setInvites] = useState(inviteCodes)
  const [joinMode, setJoinMode] = useState(joinPluginId)
  const [requests, setRequests] = useState(joinRequests)
  const [minted, setMinted] = useState('')
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState('')
  const router = useRouter()

  const isOwner = role === 'owner'

  function clearStatus() {
    setMessage('')
    setError('')
  }

  async function patch(url: string, body: unknown, okText: string): Promise<boolean> {
    clearStatus()
    try {
      const res = await fetch(url, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      })
      if (!res.ok) {
        setError(await errorText(res, '操作失败，请稍后再试'))
        return false
      }
      setMessage(okText)
      return true
    } catch {
      setError('网络异常，请稍后再试')
      return false
    }
  }

  async function mint() {
    clearStatus()
    setBusy('mint')
    try {
      const res = await fetch(`/api/communities/${community.id}/invites`, { method: 'POST' })
      if (!res.ok) {
        setError(await errorText(res, '生成邀请码失败'))
        return
      }
      const data = (await res.json()) as { code?: unknown }
      if (typeof data.code !== 'string') {
        setError('生成邀请码失败')
        return
      }
      setMinted(data.code)
      setMessage('邀请码已生成')
      const listRes = await fetch(`/api/communities/${community.id}/invites`)
      if (listRes.ok) {
        const list = (await listRes.json()) as { invites?: InviteCode[] }
        if (Array.isArray(list.invites)) setInvites(list.invites)
      }
      router.refresh()
    } catch {
      setError('网络异常，请稍后再试')
    } finally {
      setBusy('')
    }
  }

  async function revoke(code: string) {
    clearStatus()
    setBusy(`invite:${code}`)
    try {
      const res = await fetch(`/api/communities/${community.id}/invites`, {
        method: 'DELETE',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ code }),
      })
      if (!res.ok) {
        setError(await errorText(res, '撤销失败，请稍后再试'))
        return
      }
      setInvites((current) => current.filter((invite) => invite.code !== code))
      if (minted === code) setMinted('')
      setMessage('邀请码已撤销')
      router.refresh()
    } catch {
      setError('网络异常，请稍后再试')
    } finally {
      setBusy('')
    }
  }

  async function changeJoinMode(next: string) {
    if (next === joinMode) return
    clearStatus()
    setBusy('join-mode')
    try {
      const res = await fetch(`/api/communities/${community.id}/plugins`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ joinPluginId: next }),
      })
      if (!res.ok) {
        setError(await errorText(res, '加入方式修改失败'))
        return
      }
      setJoinMode(next)
      setMessage('加入方式已更新')
      router.refresh()
    } catch {
      setError('网络异常，请稍后再试')
    } finally {
      setBusy('')
    }
  }

  async function decideRequest(requestId: string, action: 'approve' | 'reject') {
    clearStatus()
    setBusy(`request:${requestId}`)
    try {
      const res = await fetch(`/api/communities/${community.id}/join-requests`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ requestId, action }),
      })
      if (!res.ok) {
        setError(await errorText(res, '处理申请失败'))
        return
      }
      setRequests((current) => current.filter((request) => request.id !== requestId))
      setMessage(action === 'approve' ? '已通过申请' : '已拒绝申请')
      router.refresh()
    } catch {
      setError('网络异常，请稍后再试')
    } finally {
      setBusy('')
    }
  }

  async function changeRole(username: string, nextRole: string) {
    const ok = await patch(
      `/api/communities/${community.id}/members/${encodeURIComponent(username)}`,
      { role: nextRole },
      '角色已更新',
    )
    if (ok) router.refresh()
  }

  async function transferTo(username: string) {
    const ok = await patch(
      `/api/communities/${community.id}/members/${encodeURIComponent(username)}`,
      { transfer: true },
      `站长已转让给 ${username}`,
    )
    if (ok) router.refresh()
  }

  async function resolve(reportId: string) {
    const ok = await patch(
      `/api/communities/${community.id}/reports`,
      { reportId },
      '举报已处理',
    )
    if (ok) router.refresh()
  }

  const openReports = reports.filter((report) => report.status === 'open')
  const resolvedReports = reports.filter((report) => report.status !== 'open')
  const pendingRequests = requests.filter((request) => request.status === 'pending')

  return (
    <div className="hc-settings hc-settings-governance">
      {/* Card 1: Join & Invites (merged) */}
      <section className="hc-card">
        <h2 className="hc-section-title">加入与邀请</h2>
        <label className="hc-field">
          准入方式
          <select
            className="hc-input"
            value={joinMode}
            disabled={busy === 'join-mode'}
            onChange={(event) => void changeJoinMode(event.target.value)}
          >
            {joinMode === '' ? (
              <option value="" disabled>
                未设置
              </option>
            ) : null}
            <option value="invite-code">邀请码</option>
            <option value="join-request">申请审批</option>
            <option value="open-join">开放加入</option>
          </select>
        </label>
        <p className="hc-hint">
          邀请码：凭码加入；申请审批：通过后加入；开放加入：点一下就进。私密社区建议用邀请码。
        </p>

        {joinMode === 'invite-code' ? (
          <div className="hc-settings-subblock">
            <div className="hc-settings-subblock-head">
              <strong className="hc-settings-subtitle">邀请码</strong>
              <button
                className="hc-button hc-button-sm"
                type="button"
                disabled={busy === 'mint'}
                onClick={mint}
              >
                {busy === 'mint' ? '生成中…' : '生成邀请码'}
              </button>
            </div>
            {minted ? <p className="hc-code">{minted}</p> : null}
            {invites.length === 0 ? (
              <p className="hc-hint">还没有邀请码，点右上角生成一个发给朋友。</p>
            ) : (
              <ul className="hc-plain-list">
                {invites.map((invite) => (
                  <li key={invite.code} className="hc-invite-row">
                    <span className="hc-invite-code">{invite.code}</span>
                    <span className="hc-invite-meta">
                      {invite.uses}/{invite.maxUses} 次 · {shortDate(invite.expiresAt)} 到期
                    </span>
                    <ConfirmButton
                      label="撤销"
                      confirmLabel="再点一次确认撤销"
                      busy={busy === `invite:${invite.code}`}
                      onConfirm={() => revoke(invite.code)}
                    />
                  </li>
                ))}
              </ul>
            )}
          </div>
        ) : null}

        {joinMode === 'join-request' ? (
          <div className="hc-settings-subblock">
            <strong className="hc-settings-subtitle">待处理申请</strong>
            {pendingRequests.length === 0 ? (
              <p className="hc-hint">没有待处理的加入申请。</p>
            ) : (
              <ul className="hc-plain-list">
                {pendingRequests.map((request) => (
                  <li key={request.id} className="hc-join-request-row">
                    <span className="hc-member-identity">
                      <span className="hc-member-name">{request.displayName}</span>
                      <span className="hc-member-username">HC号：{request.username}</span>
                    </span>
                    <span className="hc-join-request-message">
                      {request.message || '（没有留言）'}
                    </span>
                    <span className="hc-invite-meta">{shortDate(request.createdAt)}</span>
                    <span className="hc-inline-confirm">
                      <button
                        className="hc-text-button"
                        type="button"
                        disabled={busy === `request:${request.id}`}
                        onClick={() => void decideRequest(request.id, 'approve')}
                      >
                        通过
                      </button>
                      <ConfirmButton
                        label="拒绝"
                        confirmLabel="再点一次确认拒绝"
                        busy={busy === `request:${request.id}`}
                        onConfirm={() => void decideRequest(request.id, 'reject')}
                      />
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        ) : null}
      </section>

      {/* Card 2: Members */}
      <section className="hc-card">
        <h2 className="hc-section-title">成员（{members.length}）</h2>
        <ul className="hc-plain-list">
          {members.map((member) => (
            <li key={member.username} className="hc-member-row">
              <span className="hc-member-identity">
                <span className="hc-member-name">{member.displayName}</span>
                <span className="hc-member-username">HC号：{member.username}</span>
              </span>
              <span className="hc-member-role">{roleLabel(member.role)}</span>
              {member.role === 'owner' ? null : (
                <>
                  <select
                    className="hc-input hc-role-select"
                    value={member.role}
                    aria-label={`修改 ${member.username} 的角色`}
                    onChange={(event) => changeRole(member.username, event.target.value)}
                  >
                    <option value="admin">管理员</option>
                    <option value="builder">共建</option>
                    <option value="member">成员</option>
                  </select>
                  {isOwner ? (
                    <ConfirmButton
                      label="转让站长"
                      confirmLabel="再点一次确认转让"
                      onConfirm={() => transferTo(member.username)}
                    />
                  ) : null}
                </>
              )}
            </li>
          ))}
        </ul>
        {isOwner ? (
          <p className="hc-hint">转让站长后你会变为管理员，且不可撤销。</p>
        ) : null}
      </section>

      {/* Card 3: Reports */}
      <section className="hc-card">
        <h2 className="hc-section-title">举报</h2>
        {openReports.length === 0 ? <p className="hc-hint">没有待处理举报。</p> : null}
        {openReports.length > 0 ? (
          <ul className="hc-plain-list">
            {openReports.map((report) => (
              <li key={report.id} className="hc-report-row">
                <span className="hc-report-reason">{report.reason}</span>
                <span className="hc-report-meta">
                  {report.pluginId} · {shortDate(report.createdAt)}
                </span>
                <ConfirmButton
                  label="标记已处理"
                  confirmLabel="再点一次确认"
                  onConfirm={() => resolve(report.id)}
                />
              </li>
            ))}
          </ul>
        ) : null}
        {resolvedReports.length > 0 ? (
          <p className="hc-hint">已处理 {resolvedReports.length} 条。</p>
        ) : null}
      </section>

      {!isOwner ? (
        <div className="hc-settings-leave-foot">
          <LeaveCommunityButton spaceId={community.id} communityName={community.name} />
        </div>
      ) : null}

      {message ? (
        <p className="hc-hint" role="status">
          {message}
        </p>
      ) : null}
      {error ? (
        <p className="hc-error" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  )
}
