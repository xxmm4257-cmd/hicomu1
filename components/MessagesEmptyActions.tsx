'use client'

import Link from 'next/link'
import { useMessagesCompose } from './MessagesShell'

/**
 * Direct proximity actions inside the empty desktop right pane at `/messages`.
 */
export function MessagesEmptyActions() {
  const openCompose = useMessagesCompose()

  return (
    <div className="hc-messages-empty-actions">
      <button
        type="button"
        className="hc-button"
        onClick={() => openCompose?.('anon')}
      >
        寄封匿名信
      </button>
      <button
        type="button"
        className="hc-button hc-button-secondary"
        onClick={() => openCompose?.('dm')}
      >
        找好友聊聊
      </button>
      <Link className="hc-text-button" href="/roam">
        去随机串门 →
      </Link>
    </div>
  )
}
