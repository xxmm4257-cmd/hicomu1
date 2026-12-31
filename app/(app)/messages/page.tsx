import { MessagesEmptyActions } from '@/components/MessagesEmptyActions'

/**
 * Desktop right-pane resting view when no conversation is selected at `/messages`.
 * Hidden on narrow screens where the left inbox pane occupies the full width.
 */
export default function MessagesPage() {
  return (
    <div className="hc-messages-empty-stage">
      <div className="hc-messages-empty-card">
        <span className="hc-messages-empty-icon" aria-hidden="true">
          <svg
            width="28"
            height="28"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="M21 15a2 2 0 0 1-2 2H8l-4 3V5a2 2 0 0 1 2-2h13a2 2 0 0 1 2 2z" />
            <path d="M8.5 9.5h7M8.5 13h4.5" />
          </svg>
        </span>
        <h2>挑一个对话聊两句</h2>
        <p>左边是群聊、私信和匿名信，也可以直接从这里开一封新信。</p>
        <MessagesEmptyActions />
      </div>
    </div>
  )
}
