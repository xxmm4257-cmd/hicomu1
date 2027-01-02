/**
 * Client-safe shared constants and view types for the ephemeral "暂时频道" feature.
 * Zero Node.js imports so client components can safely import from here under Turbopack.
 */

export const TEMP_SILENCE_TIMEOUT_MS = 18 * 60 * 1000 // 18 minutes of silence extinguishes the round
export const TEMP_DIM_THRESHOLD_MS = 12 * 60 * 1000 // soft visual dimming after 12 minutes of silence
export const TEMP_LEAVE_GRACE_MS = 15_000
export const TEMP_MSG_MAX_LEN = 300
export const TEMP_MSG_COOLDOWN_MS = 1_500
export const TEMP_MAX_MESSAGES = 80
export const TEMP_WORN_TAGS_MAX = 8
export const TEMP_TAG_POOL_MAX = 300

export type TempGlowLevel = 'ember' | 'soft' | 'warm' | 'alive'

export interface TempGlowLamp {
  id: string
  hue: number
  brightness: number
  durationSec: number
  delaySec: number
}

/** Public-safe glow summary for Explore — NEVER exposes exact online count or usernames. */
export interface TempGlowSummary {
  level: TempGlowLevel
  lamps: TempGlowLamp[]
  emberTags: string[]
  hasActiveTalk: boolean
  dimming: boolean
}

export interface TempParticipantView {
  ephemeralId: string
  alias: string
  hue: number
  tags: string[]
  isSelf: boolean
}

export interface TempMessageView {
  id: string
  ephemeralId: string
  alias: string
  hue: number
  tags: string[]
  body: string
  createdAt: number
  isSelf: boolean
}

export interface TempChannelSnapshot {
  roundId: string
  self: TempParticipantView
  participants: TempParticipantView[]
  messages: TempMessageView[]
  emberTags: string[]
  lamps: TempGlowLamp[]
  dimming: boolean
  lastMessageAt: number | null
}
