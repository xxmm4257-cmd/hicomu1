import { lookup } from 'node:dns/promises'
import { isIP } from 'node:net'
import { isValidAiBaseUrl } from './ai-presets'

const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'localhost.localdomain',
  'ip6-localhost',
  'ip6-loopback',
  'metadata',
  'metadata.google.internal',
  'metadata.goog',
])

const BLOCKED_HOSTNAME_SUFFIXES = ['.localhost', '.local', '.internal', '.localdomain']

function isPrivateIpv4Octets(a: number, b: number, c: number, d: number): boolean {
  if (
    !Number.isInteger(a) ||
    !Number.isInteger(b) ||
    !Number.isInteger(c) ||
    !Number.isInteger(d) ||
    a < 0 ||
    a > 255 ||
    b < 0 ||
    b > 255 ||
    c < 0 ||
    c > 255 ||
    d < 0 ||
    d > 255
  ) {
    return true
  }
  if (a === 0) return true // 0.0.0.0/8
  if (a === 10) return true // 10.0.0.0/8 (RFC 1918)
  if (a === 100 && b >= 64 && b <= 127) return true // 100.64.0.0/10 (CGNAT / Alibaba Cloud metadata)
  if (a === 127) return true // 127.0.0.0/8 (loopback)
  if (a === 169 && b === 254) return true // 169.254.0.0/16 (link-local / cloud metadata)
  if (a === 172 && b >= 16 && b <= 31) return true // 172.16.0.0/12 (RFC 1918)
  if (a === 192 && b === 0 && c === 0) return true // 192.0.0.0/24
  if (a === 192 && b === 0 && c === 2) return true // 192.0.2.0/24 (TEST-NET-1)
  if (a === 192 && b === 168) return true // 192.168.0.0/16 (RFC 1918)
  if (a === 198 && (b === 18 || b === 19)) return true // 198.18.0.0/15 (benchmarking)
  if (a === 198 && b === 51 && c === 100) return true // 198.51.100.0/24 (TEST-NET-2)
  if (a === 203 && b === 0 && c === 113) return true // 203.0.113.0/24 (TEST-NET-3)
  if (a >= 224) return true // 224.0.0.0/4 multicast + 240.0.0.0/4 reserved + broadcast
  return false
}

function expandIpv6(raw: string): number[] | null {
  const ip = raw.toLowerCase().split('%')[0]
  if (!ip) return null

  let working = ip
  // Handle embedded IPv4 tail like ::ffff:127.0.0.1
  if (working.includes('.')) {
    const lastColon = working.lastIndexOf(':')
    if (lastColon < 0) return null
    const ipv4Part = working.slice(lastColon + 1)
    const octets = ipv4Part.split('.').map((part) => Number(part))
    if (octets.length !== 4 || octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
      return null
    }
    const hi = ((octets[0] << 8) | octets[1]).toString(16)
    const lo = ((octets[2] << 8) | octets[3]).toString(16)
    working = `${working.slice(0, lastColon)}:${hi}:${lo}`
  }

  const halves = working.split('::')
  if (halves.length > 2) return null

  const left = halves[0] ? halves[0].split(':') : []
  const right = halves.length === 2 && halves[1] ? halves[1].split(':') : []
  const missing = 8 - (left.length + right.length)
  if (halves.length === 1 && missing !== 0) return null
  if (halves.length === 2 && missing < 0) return null

  const parts = [...left, ...Array<string>(missing).fill('0'), ...right]
  if (parts.length !== 8) return null

  const groups: number[] = []
  for (const part of parts) {
    if (!/^[0-9a-f]{1,4}$/.test(part)) return null
    groups.push(parseInt(part, 16))
  }
  return groups
}

/** Returns true if the given canonical IPv4 or IPv6 address belongs to a private, loopback, link-local, or reserved range. */
export function isPrivateOrReservedIp(rawIp: string): boolean {
  const ip = rawIp.trim().replace(/^\[|\]$/g, '').split('%')[0]
  const version = isIP(ip)
  if (version === 4) {
    const parts = ip.split('.').map((p) => Number(p))
    return isPrivateIpv4Octets(parts[0], parts[1], parts[2], parts[3])
  }
  if (version === 6) {
    const g = expandIpv6(ip)
    if (!g) return true
    const allZeroPrefix = g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0
    if (allZeroPrefix && g[5] === 0 && g[6] === 0 && g[7] === 0) return true // ::
    if (allZeroPrefix && g[5] === 0 && g[6] === 0 && g[7] === 1) return true // ::1
    if (allZeroPrefix && g[5] === 0xffff) {
      // IPv4-mapped ::ffff:a.b.c.d
      return isPrivateIpv4Octets(g[6] >> 8, g[6] & 0xff, g[7] >> 8, g[7] & 0xff)
    }
    if (allZeroPrefix && g[5] === 0) {
      // IPv4-compatible ::a.b.c.d
      return true
    }
    if (g[0] === 0x0064 && g[1] === 0xff9b) return true // NAT64
    if (g[0] === 0x0100 && g[1] === 0 && g[2] === 0 && g[3] === 0) return true // Discard 100::/64
    if (g[0] === 0x2001 && (g[1] === 0x0000 || g[1] === 0x0002 || g[1] === 0x0db8)) return true // Teredo / bench / doc
    if (g[0] === 0x2002) return true // 6to4
    if ((g[0] & 0xfe00) === 0xfc00) return true // fc00::/7 ULA
    if ((g[0] & 0xffc0) === 0xfe80) return true // fe80::/10 link-local
    if ((g[0] & 0xffc0) === 0xfec0) return true // fec0::/10 deprecated site-local
    if ((g[0] & 0xff00) === 0xff00) return true // ff00::/8 multicast
    return false
  }
  return true
}

function isBlockedHostname(hostname: string): boolean {
  const host = hostname.trim().toLowerCase().replace(/\.+$/, '').replace(/^\[|\]$/g, '')
  if (!host) return true
  if (BLOCKED_HOSTNAMES.has(host)) return true
  if (BLOCKED_HOSTNAME_SUFFIXES.some((suffix) => host.endsWith(suffix))) return true
  return false
}

/**
 * Validate an AI endpoint URL and ensure that user-supplied URLs cannot target
 * loopback, RFC1918 private networks, link-local, or cloud metadata addresses.
 */
export async function assertSafeAiBaseUrl(
  rawUrl: string,
  options?: { allowPrivate?: boolean },
): Promise<URL> {
  if (!isValidAiBaseUrl(rawUrl)) {
    throw new Error('invalid_base_url')
  }
  const parsed = new URL(rawUrl)
  if (options?.allowPrivate) {
    return parsed
  }

  const host = parsed.hostname.replace(/^\[|\]$/g, '')
  if (isBlockedHostname(host)) {
    throw new Error('blocked_base_url')
  }

  if (isIP(host) !== 0) {
    if (isPrivateOrReservedIp(host)) {
      throw new Error('blocked_base_url')
    }
    return parsed
  }

  let resolved: Array<{ address: string }>
  try {
    resolved = await lookup(host, { all: true, verbatim: true })
  } catch {
    throw new Error('network_error')
  }
  if (resolved.length === 0) {
    throw new Error('network_error')
  }
  for (const record of resolved) {
    if (isPrivateOrReservedIp(record.address)) {
      throw new Error('blocked_base_url')
    }
  }
  return parsed
}

/**
 * Outbound fetch wrapper for AI API calls:
 * - Re-validates the destination URL & resolved IP against SSRF rules.
 * - Disables automatic redirects so 3xx responses cannot bounce to internal hosts or leak API keys.
 */
export async function safeAiFetch(
  url: string,
  init: RequestInit,
  options?: { allowPrivate?: boolean },
): Promise<Response> {
  await assertSafeAiBaseUrl(url, options)
  const res = await fetch(url, {
    ...init,
    redirect: 'manual',
  })
  if (res.status >= 300 && res.status < 400) {
    throw new Error('ai_redirect_blocked')
  }
  return res
}

/** Map an upstream HTTP status code to a safe user-facing error message without echoing response bodies. */
export function formatAiUpstreamError(status: number): string {
  if (status === 401 || status === 403) return '模型接口鉴权失败，请检查 API Key 或权限'
  if (status === 404) return '模型接口路径或模型名不存在，请检查配置'
  if (status === 429) return '模型接口请求过于频繁或额度不足，请稍后重试'
  if (status >= 500) return '模型服务暂时不可用，请稍后重试'
  return '模型接口返回异常，请检查接口地址和模型配置'
}
