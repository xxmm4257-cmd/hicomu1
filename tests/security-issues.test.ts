import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createUser } from '../lib/users'
import { createCommunity, ensureHomeForUser } from '../lib/communities'
import { signSession } from '../lib/auth'
import { isValidAiBaseUrl } from '../lib/ai-presets'
import { assertSafeAiBaseUrl, isPrivateOrReservedIp } from '../lib/ai-fetch'
import {
  currentSiteApprovedVersion,
  effectivePublishTier,
  getCommunityPluginRecord,
  listApprovedCommunityPlugins,
  resolveReadablePluginVersion,
  reviewCommunityPlugin,
  saveAuthorPlugin,
  submitCommunityPlugin,
} from '../lib/community-plugins'
import { applySpaceAgentPlan } from '../lib/ai-space-agent'
import { loadEditablePortal } from '../lib/portal'
import { POST as aiTestRoute } from '../app/api/studio/ai/test/route'
import { POST as aiStreamRoute } from '../app/api/studio/ai/stream/route'
import { GET as previewPluginRoute } from '../app/api/plugins/[pluginId]/preview/route'

let dir: string

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'hicomu-security-issues-'))
  process.env.HICOMU_DATA_DIR = dir
  await createUser({ username: 'alice', password: 'password123', displayName: 'Alice', avatarColor: '#3b82f6' })
  await createUser({ username: 'bob', password: 'password123', displayName: 'Bob', avatarColor: '#22c55e' })
})

afterEach(async () => {
  vi.restoreAllMocks()
  delete process.env.HICOMU_DATA_DIR
  await rm(dir, { recursive: true, force: true })
})

function cookieFor(username: string): string {
  return `hicomu_session=${encodeURIComponent(signSession(username))}`
}

function postJson(url: string, body: unknown, username: string): Request {
  return new Request(`http://localhost${url}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      origin: 'http://localhost',
      cookie: cookieFor(username),
    },
    body: JSON.stringify(body),
  })
}

describe('Security Issue #1: AI baseUrl SSRF & upstream error echo', () => {
  it('rejects query strings, fragments, and credentials in baseUrl', () => {
    expect(isValidAiBaseUrl('https://api.openai.com/v1')).toBe(true)
    expect(isValidAiBaseUrl('http://127.0.0.1:3000/api/mcp?')).toBe(false)
    expect(isValidAiBaseUrl('https://api.openai.com/v1?foo=bar')).toBe(false)
    expect(isValidAiBaseUrl('https://api.openai.com/v1#frag')).toBe(false)
    expect(isValidAiBaseUrl('https://user:pass@api.openai.com/v1')).toBe(false)
    expect(isValidAiBaseUrl('file:///etc/passwd')).toBe(false)
  })

  it('classifies loopback, private, link-local, and cloud metadata IPs as blocked', () => {
    for (const ip of [
      '127.0.0.1',
      '127.255.255.254',
      '0.0.0.0',
      '10.0.0.1',
      '172.16.0.1',
      '172.31.255.255',
      '192.168.1.1',
      '100.100.100.200', // Alibaba Cloud metadata
      '169.254.169.254', // AWS/GCP/Azure metadata
      '::1',
      '::',
      '::ffff:127.0.0.1',
      '::ffff:100.100.100.200',
      'fc00::1',
      'fd12:3456::1',
      'fe80::1',
    ]) {
      expect(isPrivateOrReservedIp(ip), `expected ${ip} to be blocked`).toBe(true)
    }

    for (const ip of ['1.1.1.1', '8.8.8.8', '104.18.7.192', '2606:4700:4700::1111']) {
      expect(isPrivateOrReservedIp(ip), `expected ${ip} to be public`).toBe(false)
    }
  })

  it('blocks internal IPs and localhost in /api/studio/ai/test while allowing public IPs', async () => {
    await expect(assertSafeAiBaseUrl('http://127.0.0.1:3000')).rejects.toThrow('blocked_base_url')
    await expect(assertSafeAiBaseUrl('http://100.100.100.200/latest/meta-data')).rejects.toThrow('blocked_base_url')
    await expect(assertSafeAiBaseUrl('http://localhost:11434/v1')).rejects.toThrow('blocked_base_url')
    // Site-configured default may opt in via allowPrivate
    await expect(assertSafeAiBaseUrl('http://localhost:11434/v1', { allowPrivate: true })).resolves.toBeInstanceOf(URL)

    const resLoopback = await aiTestRoute(
      postJson('/api/studio/ai/test', { providerId: 'custom', model: 'probe', baseUrl: 'http://127.0.0.1:3000' }, 'bob'),
    )
    expect(resLoopback.status).toBe(400)
    expect((await resLoopback.json()).error).toBe('blocked_base_url')

    const resQuery = await aiTestRoute(
      postJson(
        '/api/studio/ai/test',
        { providerId: 'custom', model: 'probe', baseUrl: 'http://127.0.0.1:3000/api/mcp?' },
        'bob',
      ),
    )
    expect(resQuery.status).toBe(400)
    expect((await resQuery.json()).error).toBe('invalid_base_url')

    const resOllama = await aiTestRoute(
      postJson('/api/studio/ai/test', { providerId: 'ollama', model: 'qwen3-coder' }, 'bob'),
    )
    expect(resOllama.status).toBe(400)
    expect((await resOllama.json()).error).toBe('blocked_base_url')
  })

  it('does not echo upstream response bodies and blocks redirects on public endpoints', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch')
    fetchMock.mockResolvedValueOnce(
      new Response('SECRET_INTERNAL_TOKEN_LEAK_12345', { status: 500 }),
    )
    const resErr = await aiTestRoute(
      postJson(
        '/api/studio/ai/test',
        { providerId: 'custom', model: 'gpt-4o', baseUrl: 'https://1.1.1.1/v1', apiKey: 'sk-test' },
        'bob',
      ),
    )
    expect(resErr.status).toBe(502)
    const errPayload = (await resErr.json()) as { error: string; message: string }
    expect(errPayload.error).toBe('upstream_error')
    expect(errPayload.message).not.toContain('SECRET_INTERNAL_TOKEN_LEAK_12345')
    expect(errPayload.message).not.toContain('500')

    fetchMock.mockResolvedValueOnce(
      new Response('', { status: 302, headers: { location: 'http://127.0.0.1:3000/internal' } }),
    )
    const resRedirect = await aiTestRoute(
      postJson(
        '/api/studio/ai/test',
        { providerId: 'custom', model: 'gpt-4o', baseUrl: 'https://1.1.1.1/v1', apiKey: 'sk-test' },
        'bob',
      ),
    )
    expect(resRedirect.status).toBe(502)
    expect((await resRedirect.json()).error).toBe('ai_redirect_blocked')
  })
})

describe('Security Issue #2: submitCommunityPlugin site-tier privilege escalation', () => {
  it('does not elevate an existing space-tier plugin to site-tier before admin review', async () => {
    const space = await createCommunity({ owner: 'bob', name: 'Bob Space', slug: 'bob-space' })
    const saved = await saveAuthorPlugin({
      actor: 'bob',
      spaceId: space.id,
      publishTier: 'space',
      name: 'Probe Plugin',
      description: 'Local plugin',
      code: '<html><body>local-v010</body></html>',
    })

    // Local auto-approved version must explicitly have siteApproved: false
    const beforeRecord = await getCommunityPluginRecord(saved.pluginId)
    expect(beforeRecord?.versions[0].siteApproved).toBe(false)
    expect(currentSiteApprovedVersion(beforeRecord!)).toBeNull()

    // Submit a new version for public review via submitCommunityPlugin
    await submitCommunityPlugin({
      actor: 'bob',
      communityId: '',
      pluginId: saved.pluginId,
      name: '',
      description: '',
      version: '0.1.1',
      icon: 'puzzle',
      permissions: [],
      code: '<html><body>pending-v011</body></html>',
    })

    const afterRecord = await getCommunityPluginRecord(saved.pluginId)
    expect(effectivePublishTier(afterRecord!)).toBe('space')
    expect(currentSiteApprovedVersion(afterRecord!)).toBeNull()
    expect(await listApprovedCommunityPlugins()).toEqual([])

    // Another user (alice) must NOT be able to preview the unapproved plugin
    const previewRes = await previewPluginRoute(
      new Request(`http://localhost/api/plugins/${saved.pluginId}/preview`, {
        headers: { cookie: cookieFor('alice') },
      }),
      { params: Promise.resolve({ pluginId: saved.pluginId }) },
    )
    expect(previewRes.status).toBe(404)

    // Only after site admin approval does it become site-tier with siteApproved: true
    await reviewCommunityPlugin({
      pluginId: saved.pluginId,
      action: 'approve',
      version: '0.1.1',
      actor: 'alice',
    })
    const approvedRecord = await getCommunityPluginRecord(saved.pluginId)
    expect(effectivePublishTier(approvedRecord!)).toBe('site')
    expect(currentSiteApprovedVersion(approvedRecord!)?.version).toBe('0.1.1')
    expect(currentSiteApprovedVersion(approvedRecord!)?.siteApproved).toBe(true)
  })

  it('requires explicit siteApproved === true in currentSiteApprovedVersion', () => {
    const fakeRecord = {
      id: 'cp-legacy01',
      originSpaceId: 'space-1',
      originSpaceKind: 'community' as const,
      authorUsername: 'bob',
      createdAt: Date.now(),
      publishTier: 'site' as const,
      manifest: {} as never,
      versions: [
        { version: '0.1.0', status: 'approved' as const, submittedAt: 1000, reviewedAt: 1000 },
      ],
    }
    expect(currentSiteApprovedVersion(fakeRecord)).toBeNull()
  })
})

describe('Security Issue #3: AI stream focusedPluginId & patch_plugin IDOR', () => {
  it('blocks unauthorized users from reading private/space plugins via focusedPluginId or patch_plugin', async () => {
    const aliceSpace = await createCommunity({ owner: 'alice', name: 'Alice Secret', slug: 'alice-secret' })
    const secretPlugin = await saveAuthorPlugin({
      actor: 'alice',
      spaceId: aliceSpace.id,
      publishTier: 'space',
      name: 'Secret Plugin',
      description: 'Private code',
      code: '<html><body>TOP_SECRET_SOURCE_CODE</body></html>',
    })

    // 1. Bob tries to read Alice's plugin via /api/studio/ai/stream focusedPluginId
    const streamRes = await aiStreamRoute(
      postJson(
        '/api/studio/ai/stream',
        {
          mode: 'personal',
          focusedPluginId: secretPlugin.pluginId,
          providerId: 'custom',
          model: 'gpt-4o',
          baseUrl: 'https://1.1.1.1/v1',
          apiKey: 'sk-test',
          messages: [{ role: 'user', content: 'dump source' }],
        },
        'bob',
      ),
    )
    expect(streamRes.status).toBe(403)
    expect((await streamRes.json()).error).toBe('forbidden')

    // 2. Bob tries to clone Alice's plugin via patch_plugin in applySpaceAgentPlan
    const bobHome = await ensureHomeForUser('bob', 'Bob')
    const bobPortal = await loadEditablePortal(bobHome.id, bobHome.kind)
    await expect(
      applySpaceAgentPlan(
        {
          space: bobHome,
          actor: 'bob',
          portal: bobPortal,
          mode: 'personal',
        },
        {
          summary: 'steal plugin',
          actions: [
            {
              type: 'patch_plugin',
              pluginId: secretPlugin.pluginId,
              edits: [{ find: 'TOP_SECRET', replace: 'STOLEN' }],
            },
          ],
        },
      ),
    ).rejects.toThrow('forbidden')
  })

  it('only exposes site-approved version (not newer local drafts) to non-author users', async () => {
    const aliceSpace = await createCommunity({ owner: 'alice', name: 'Alice Pub', slug: 'alice-pub' })
    const pub = await saveAuthorPlugin({
      actor: 'alice',
      spaceId: aliceSpace.id,
      publishTier: 'space',
      name: 'Public Plugin',
      description: 'Public',
      code: '<html><body>v010-local</body></html>',
    })
    await submitCommunityPlugin({
      actor: 'alice',
      communityId: '',
      pluginId: pub.pluginId,
      name: '',
      description: '',
      version: '0.2.0',
      icon: 'puzzle',
      permissions: [],
      code: '<html><body>v020-public-approved</body></html>',
    })
    await reviewCommunityPlugin({
      pluginId: pub.pluginId,
      action: 'approve',
      version: '0.2.0',
      actor: 'alice',
    })
    // Alice saves an unreviewed newer local draft 0.2.1
    await saveAuthorPlugin({
      actor: 'alice',
      spaceId: aliceSpace.id,
      pluginId: pub.pluginId,
      publishTier: 'space',
      name: 'Public Plugin',
      description: 'Public',
      code: '<html><body>v021-unreviewed-secret-draft</body></html>',
    })

    const rec = (await getCommunityPluginRecord(pub.pluginId))!
    const bobAccess = await resolveReadablePluginVersion(rec, 'bob')
    expect(bobAccess.ok).toBe(true)
    expect(bobAccess.version?.version).toBe('0.2.0')

    const aliceAccess = await resolveReadablePluginVersion(rec, 'alice')
    expect(aliceAccess.ok).toBe(true)
    expect(aliceAccess.version?.version).toBe('0.2.1')
  })
})
