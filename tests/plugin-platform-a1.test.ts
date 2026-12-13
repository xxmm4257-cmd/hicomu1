import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createAdminUser, createUser } from '../lib/users'
import { addMember, createCommunity, createHome, ensureExploreSpace } from '../lib/communities'
import { addFriend } from '../lib/dm'
import { signSession } from '../lib/auth'
import {
  canAuthorInSpace,
  currentSiteApprovedVersion,
  defaultConfigFromSchema,
  getCommunityPluginCode,
  getCommunityPluginRecord,
  listApprovedCommunityPlugins,
  listPluginsForSpace,
  normalizeEmbedDomains,
  parseConfigSchema,
  reviewCommunityPlugin,
  rollbackAuthorPlugin,
  saveAuthorPlugin,
} from '../lib/community-plugins'
import { buildPluginCsp, buildPluginSrcDoc } from '../lib/plugin-runtime'
import { inferSkinTone, resolveSpaceVisual } from '../lib/skin-tone'
import { installPlugin, loadCommunityManifest, loadCommunityPluginRuntime, uninstallPlugin } from '../lib/plugins/host'
import { parsePortalConfig } from '../lib/portal-config'
import { savePortalConfig } from '../lib/portal'
import { PATCH as communityPatchPluginsRoute } from '../app/api/communities/[id]/plugins/route'
import { POST as homeCallPluginRoute } from '../app/api/homes/[id]/plugins/[pluginId]/call/route'
import { PATCH as homePatchPluginsRoute } from '../app/api/homes/[id]/plugins/route'
import { POST as publishPluginRoute } from '../app/api/plugins/[pluginId]/publish/route'
import { POST as forkPluginRoute } from '../app/api/plugins/[pluginId]/fork/route'
import { GET as previewPluginRoute } from '../app/api/plugins/[pluginId]/preview/route'
import {
  GET as managePluginGetRoute,
  PATCH as managePluginPatchRoute,
} from '../app/api/plugins/[pluginId]/manage/route'

let dir: string

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'hicomu-plugin-a1-'))
  process.env.HICOMU_DATA_DIR = dir
  await createUser({ username: 'alice', password: 'password123', displayName: 'Alice', avatarColor: '#3b82f6' })
  await createUser({ username: 'bob', password: 'password123', displayName: 'Bob', avatarColor: '#22c55e' })
  await createUser({ username: 'carol', password: 'password123', displayName: 'Carol', avatarColor: '#f59e0b' })
})

afterEach(async () => {
  delete process.env.HICOMU_DATA_DIR
  await rm(dir, { recursive: true, force: true })
})

function cookieFor(username: string): string {
  return `hicomu_session=${encodeURIComponent(signSession(username))}`
}

function send(url: string, method: string, body: unknown, cookie: string): Request {
  return new Request(`http://localhost${url}`, {
    method,
    headers: { 'content-type': 'application/json', cookie },
    body: JSON.stringify(body),
  })
}

describe('Phase A1: Plugin protocol v2 & sandbox runtime', () => {
  it('builds CSP with allowlisted embed domains, inlines local libs, and mirrors theme vars', () => {
    expect(buildPluginCsp([])).toContain("frame-src 'none'")
    expect(buildPluginCsp(['https://music.163.com/outchain/player', 'bad host', 'player.bilibili.com'])).toContain(
      'frame-src https://music.163.com https://player.bilibili.com',
    )
    expect(normalizeEmbedDomains(['HTTPS://Music.163.com/foo', 'evil;script'])).toEqual(['music.163.com'])

    const doc = buildPluginSrcDoc('<div>hello</div>', {
      embedDomains: ['music.163.com'],
      libSources: ['window.THREE = { REVISION: "local" }; /* </script> */'],
      themeVars: { '--hc-primary': '#ff5500', '--bad-var': 'red', '--hc-inject': 'red;body{}' },
      colorScheme: 'dark',
      autoResize: true,
      mode: 'widget',
      instanceConfig: { speed: 2 },
    })
    expect(doc).toContain('frame-src https://music.163.com')
    expect(doc).toContain("connect-src 'none'")
    expect(doc).toContain('--hc-primary:#ff5500')
    expect(doc).not.toContain('--bad-var')
    expect(doc).not.toContain('--hc-inject')
    expect(doc).toContain('color-scheme:dark')
    expect(doc).toContain('window.THREE = { REVISION: "local" }; /* <\\/script> */')
    expect(doc).toContain('"speed":2')

    const backdropDoc = buildPluginSrcDoc('<canvas></canvas>', {
      colorScheme: 'normal',
      mode: 'backdrop',
    })
    expect(backdropDoc).toContain('color-scheme:normal')
  })

  it('normalizes configSchema and produces clean defaults for ordinary mode', () => {
    const schema = parseConfigSchema({
      type: 'object',
      properties: {
        title: { type: 'string', label: '标题', default: '星空' },
        speed: { type: 'number', label: '速度', min: 1, max: 10, default: 3 },
        glow: { type: 'boolean', label: '发光', default: true },
        badType: { type: 'script', label: '恶意' },
        '123bad': { type: 'string', label: '非法键' },
      },
    })
    expect(Object.keys(schema.properties)).toEqual(['title', 'speed', 'glow'])
    expect(defaultConfigFromSchema(schema)).toEqual({ title: '星空', speed: 3, glow: true })
  })

  it('lets a home owner author, install, run, and rollback space plugins without site review', async () => {
    const home = await createHome({ owner: 'alice', name: 'Alice Home', visibility: 'friends' })
    const saved = await saveAuthorPlugin({
      actor: 'alice',
      spaceId: home.id,
      publishTier: 'space',
      name: 'Three 星空',
      description: 'WebGL 星空背景',
      icon: 'star',
      libs: ['three'],
      embedDomains: ['music.163.com'],
      surfaceKinds: ['home-widget', 'space-backdrop'],
      configSchema: {
        type: 'object',
        properties: { stars: { type: 'number', label: '星星数量', default: 500 } },
      },
      code: '<div>v1</div>',
    })

    // Space-tier plugin does NOT leak into site-wide public library.
    expect(await listApprovedCommunityPlugins()).toEqual([])
    expect((await listPluginsForSpace(home.id, 'alice')).map((p) => p.id)).toContain(saved.pluginId)

    // Non-owner cannot author inside alice's home.
    await expect(
      saveAuthorPlugin({
        actor: 'bob',
        spaceId: home.id,
        name: '入侵',
        description: 'x',
        code: '<div>bad</div>',
      }),
    ).rejects.toThrow('forbidden')

    // Install into home via home plugins route.
    const installRes = await homePatchPluginsRoute(
      send(`/api/homes/${home.id}/plugins`, 'PATCH', { pluginId: saved.pluginId, install: true }, cookieFor('alice')),
      { params: Promise.resolve({ id: home.id }) },
    )
    expect(installRes.status).toBe(200)

    const rt = await loadCommunityPluginRuntime(home.id, saved.pluginId)
    expect(rt?.code).toBe('<div>v1</div>')
    expect(rt?.plugin.libs).toEqual(['three'])
    expect(rt?.plugin.embedDomains).toEqual(['music.163.com'])

    // Home RPC: owner can write KV store; friend can read but cannot write; stranger gets 404.
    const writeRes = await homeCallPluginRoute(
      send(
        `/api/homes/${home.id}/plugins/${saved.pluginId}/call`,
        'POST',
        { method: 'store.set', params: { key: 'mood', value: 'happy' } },
        cookieFor('alice'),
      ),
      { params: Promise.resolve({ id: home.id, pluginId: saved.pluginId }) },
    )
    expect(writeRes.status).toBe(200)

    const shared = await createCommunity({ owner: 'alice', name: 'Shared', slug: 's-home-rpc' })
    await addMember(shared.id, 'bob')
    await addFriend('alice', 'bob')

    const friendRead = await homeCallPluginRoute(
      send(
        `/api/homes/${home.id}/plugins/${saved.pluginId}/call`,
        'POST',
        { method: 'store.get', params: { key: 'mood' } },
        cookieFor('bob'),
      ),
      { params: Promise.resolve({ id: home.id, pluginId: saved.pluginId }) },
    )
    expect(friendRead.status).toBe(200)
    expect(((await friendRead.json()) as { result: string }).result).toBe('happy')

    const friendWrite = await homeCallPluginRoute(
      send(
        `/api/homes/${home.id}/plugins/${saved.pluginId}/call`,
        'POST',
        { method: 'store.set', params: { key: 'mood', value: 'hacked' } },
        cookieFor('bob'),
      ),
      { params: Promise.resolve({ id: home.id, pluginId: saved.pluginId }) },
    )
    expect(friendWrite.status).toBe(403)

    const strangerRead = await homeCallPluginRoute(
      send(
        `/api/homes/${home.id}/plugins/${saved.pluginId}/call`,
        'POST',
        { method: 'store.get', params: { key: 'mood' } },
        cookieFor('carol'),
      ),
      { params: Promise.resolve({ id: home.id, pluginId: saved.pluginId }) },
    )
    expect(strangerRead.status).toBe(404)

    // Save v2 then rollback to v1.
    const v2 = await saveAuthorPlugin({
      actor: 'alice',
      spaceId: home.id,
      pluginId: saved.pluginId,
      name: 'Three 星空',
      description: 'WebGL 星空背景',
      code: '<div>v2 broken</div>',
    })
    expect(await getCommunityPluginCode(saved.pluginId, v2.version)).toBe('<div>v2 broken</div>')

    const rolled = await rollbackAuthorPlugin({
      pluginId: saved.pluginId,
      targetVersion: saved.version,
      actor: 'alice',
    })
    expect(await getCommunityPluginCode(saved.pluginId, rolled.version)).toBe('<div>v1</div>')
  })

  it('parses and preserves portal backdrop, overlays, skin, and widget modules', async () => {
    const home = await createHome({ owner: 'alice', name: 'Layers' })
    const saved = await saveAuthorPlugin({
      actor: 'alice',
      spaceId: home.id,
      name: '马里奥彩蛋',
      description: '按 Konami 键触发',
      surfaceKinds: ['home-widget', 'space-backdrop', 'space-overlay'],
      code: '<div>mario</div>',
    })
    await installPlugin(home.id, saved.pluginId)

    const portal = parsePortalConfig({
      modules: [{ id: 'w1', pluginId: saved.pluginId, mode: 'widget', limit: 5, config: { level: 1 } }],
      backdrop: {
        pluginId: saved.pluginId,
        enabled: true,
        interactive: true,
        themeMode: 'dark',
        config: { density: 80 },
      },
      overlays: [
        {
          id: 'ov1',
          pluginId: saved.pluginId,
          enabled: true,
          trigger: 'hotkey',
          hotkey: 'konami',
          label: '彩蛋',
        },
      ],
      skin: {
        bgGradient: 'linear-gradient(135deg, #0f172a, #1e1b4b)',
        surfaceOpacity: 0.85,
        blurPx: 12,
        radius: 20,
      },
    })
    expect(portal.modules[0].mode).toBe('widget')
    expect(portal.backdrop?.pluginId).toBe(saved.pluginId)
    expect(portal.backdrop?.themeMode).toBe('dark')
    expect(portal.overlays?.[0].hotkey).toBe('konami')
    expect(portal.skin?.blurPx).toBe(12)

    // Luminance-based automatic "入乡随俗" tone inference
    expect(inferSkinTone({ bgGradient: 'linear-gradient(135deg, #0f172a, #1e1b4b)' }, false)).toBe('dark')
    expect(inferSkinTone({ bgGradient: 'linear-gradient(135deg, #fff7ed, #ffedd5, #fecdd3)' }, false)).toBe('light')
    expect(inferSkinTone(null, true)).toBe('dark')
    expect(inferSkinTone({ tone: 'light' }, true)).toBe('light')
    expect(inferSkinTone(null, false)).toBeNull()

    // Community dark-mode adaptation: dual gradient uses dark companion; light-only softly dims.
    const dual = resolveSpaceVisual({
      skin: {
        bgGradient: 'linear-gradient(135deg, #fff7ed, #fecdd3)',
        bgGradientDark: 'linear-gradient(135deg, #1b1312, #1f1419)',
      },
      hasBackdrop: false,
      spaceKind: 'community',
      userTheme: 'dark',
    })
    expect(dual.tone).toBe('dark')
    expect(dual.bgGradient).toContain('#1b1312')
    expect(dual.dimForDark).toBe(false)

    const lightOnlyCommunity = resolveSpaceVisual({
      skin: { bgGradient: 'linear-gradient(135deg, #fff7ed, #fecdd3)' },
      hasBackdrop: false,
      spaceKind: 'community',
      userTheme: 'dark',
    })
    expect(lightOnlyCommunity.tone).toBe('dark')
    expect(lightOnlyCommunity.dimForDark).toBe(true)

    const forcedLight = resolveSpaceVisual({
      skin: { bgGradient: 'linear-gradient(135deg, #fff7ed, #fecdd3)', tone: 'light' },
      hasBackdrop: false,
      spaceKind: 'community',
      userTheme: 'dark',
    })
    expect(forcedLight.tone).toBe('light')
    expect(forcedLight.dimForDark).toBe(false)

    // Home with only dark skin visited in light mode -> clean default light (no dark cards on white)
    const darkOnlyHomeInLight = resolveSpaceVisual({
      skin: { bgGradientDark: 'linear-gradient(135deg, #0f172a, #1e1b4b)' },
      hasBackdrop: false,
      spaceKind: 'home',
      userTheme: 'light',
    })
    expect(darkOnlyHomeInLight.tone).toBeNull()
    expect(darkOnlyHomeInLight.baseBgColor).toBeNull()

    // Home with dynamic backdrop and default (auto) skin follows visitor's light/dark theme
    const backdropOnlyInLight = resolveSpaceVisual({
      skin: null,
      hasBackdrop: true,
      spaceKind: 'home',
      userTheme: 'light',
    })
    expect(backdropOnlyInLight.tone).toBe('light')
    expect(backdropOnlyInLight.baseBgColor).toBe('#f7f8fa')

    const backdropOnlyInDark = resolveSpaceVisual({
      skin: null,
      hasBackdrop: true,
      spaceKind: 'home',
      userTheme: 'dark',
    })
    expect(backdropOnlyInDark.tone).toBe('dark')
    expect(backdropOnlyInDark.baseBgColor).toBe('#090d16')
  })

  it('supports public library submission, review isolation, preview, fork, and explore authoring', async () => {
    await createAdminUser({
      username: 'siteadmin',
      password: 'password123',
      displayName: 'SiteAdmin',
      avatarColor: '#6366f1',
    })
    const aliceHome = await createHome({ owner: 'alice', name: 'Alice Home', visibility: 'public' })
    const bobHome = await createHome({ owner: 'bob', name: 'Bob Home', visibility: 'public' })

    // Site admin can author and install custom plugins on Explore; normal user bob cannot.
    const explore = await ensureExploreSpace()
    expect((await canAuthorInSpace(explore.id, 'siteadmin')).ok).toBe(true)
    expect((await canAuthorInSpace(explore.id, 'bob')).ok).toBe(false)
    const explorePlugin = await saveAuthorPlugin({
      actor: 'siteadmin',
      spaceId: explore.id,
      publishTier: 'space',
      name: '探索欢迎横幅',
      description: '探索页自定义小部件',
      surfaceKinds: ['home-widget'],
      code: '<div>welcome explore</div>',
    })
    await installPlugin(explore.id, explorePlugin.pluginId)
    expect((await loadCommunityPluginRuntime(explore.id, explorePlugin.pluginId))?.code).toBe(
      '<div>welcome explore</div>',
    )

    // Bob creates a space-tier starfield plugin in his own home.
    const created = await saveAuthorPlugin({
      actor: 'bob',
      spaceId: bobHome.id,
      publishTier: 'space',
      name: '极光星空',
      description: '跟随明暗自动切换的星空背景',
      surfaceKinds: ['space-backdrop'],
      code: '<canvas>v1-public</canvas>',
    })

    // Bob submits it to the public library (non-admin -> pending review, NOT yet public).
    const pubRes = await publishPluginRoute(
      send(`/api/plugins/${created.pluginId}/publish`, 'POST', { note: '首次投稿' }, cookieFor('bob')),
      { params: Promise.resolve({ pluginId: created.pluginId }) },
    )
    expect(pubRes.status).toBe(200)
    const pubBody = (await pubRes.json()) as { ok: boolean; version: string; status: string }
    expect(pubBody.ok).toBe(true)
    expect(pubBody.status).toBe('pending')

    // Not in public library yet, and unauthenticated preview returns 404.
    expect(await listApprovedCommunityPlugins()).toEqual([])
    const blockedPreview = await previewPluginRoute(
      new Request(`http://localhost/api/plugins/${created.pluginId}/preview`),
      { params: Promise.resolve({ pluginId: created.pluginId }) },
    )
    expect(blockedPreview.status).toBe(404)

    // Site admin approves the pending version -> enters public library!
    await reviewCommunityPlugin({
      pluginId: created.pluginId,
      action: 'approve',
      actor: 'siteadmin',
      version: pubBody.version,
    })
    const approvedList = await listApprovedCommunityPlugins()
    expect(approvedList.map((p) => p.id)).toContain(created.pluginId)

    // Bob iterates locally in his own home -> unreviewed v2 MUST NOT leak into public library!
    await saveAuthorPlugin({
      actor: 'bob',
      spaceId: bobHome.id,
      pluginId: created.pluginId,
      name: '极光星空',
      description: '跟随明暗自动切换的星空背景',
      surfaceKinds: ['space-backdrop'],
      code: '<canvas>v2-unreviewed-local</canvas>',
    })
    const recAfterEdit = await getCommunityPluginRecord(created.pluginId)
    expect(currentSiteApprovedVersion(recAfterEdit!)?.version).toBe(pubBody.version)

    // Public preview serves ONLY the site-approved code, never the unreviewed local draft.
    const publicPreview = await previewPluginRoute(
      new Request(`http://localhost/api/plugins/${created.pluginId}/preview`),
      { params: Promise.resolve({ pluginId: created.pluginId }) },
    )
    expect(publicPreview.status).toBe(200)
    const previewJson = (await publicPreview.json()) as { code: string; version: string }
    expect(previewJson.version).toBe(pubBody.version)
    expect(previewJson.code).toBe('<canvas>v1-public</canvas>')

    // Alice forks Bob's approved public plugin into her own home.
    const forkRes = await forkPluginRoute(
      send(
        `/api/plugins/${created.pluginId}/fork`,
        'POST',
        { targetSpaceId: aliceHome.id, name: 'Alice 的定制星空' },
        cookieFor('alice'),
      ),
      { params: Promise.resolve({ pluginId: created.pluginId }) },
    )
    expect(forkRes.status).toBe(200)
    const forkBody = (await forkRes.json()) as { ok: boolean; pluginId: string; name: string }
    expect(forkBody.ok).toBe(true)
    expect(forkBody.pluginId).not.toBe(created.pluginId)
    const forkedRec = await getCommunityPluginRecord(forkBody.pluginId)
    expect(forkedRec?.originSpaceId).toBe(aliceHome.id)
    expect(forkedRec?.forkedFrom?.pluginId).toBe(created.pluginId)
    expect(await getCommunityPluginCode(forkBody.pluginId, '0.1.0')).toBe('<canvas>v1-public</canvas>')

    // Manage route: author edits name, custom version number, description & HTML directly from library.
    const manageGet = await managePluginGetRoute(
      new Request(`http://localhost/api/plugins/${forkBody.pluginId}/manage`, {
        headers: { cookie: cookieFor('alice') },
      }),
      { params: Promise.resolve({ pluginId: forkBody.pluginId }) },
    )
    expect(manageGet.status).toBe(200)
    const manageJson = (await manageGet.json()) as { name: string; code: string; activeVersion: string }
    expect(manageJson.name).toBe('Alice 的定制星空')
    expect(manageJson.activeVersion).toBe('0.1.0')

    const editRes = await managePluginPatchRoute(
      send(
        `/api/plugins/${forkBody.pluginId}/manage`,
        'PATCH',
        {
          name: 'Alice 极光 2.0',
          version: '2.0.0',
          description: '支持浅色云海与深色星空',
          code: '<canvas>v2-edited</canvas>',
        },
        cookieFor('alice'),
      ),
      { params: Promise.resolve({ pluginId: forkBody.pluginId }) },
    )
    expect(editRes.status).toBe(200)
    expect(await getCommunityPluginCode(forkBody.pluginId, '2.0.0')).toBe('<canvas>v2-edited</canvas>')

    // Duplicate version number is rejected cleanly.
    const dupRes = await managePluginPatchRoute(
      send(
        `/api/plugins/${forkBody.pluginId}/manage`,
        'PATCH',
        { version: '2.0.0', code: '<canvas>dup</canvas>' },
        cookieFor('alice'),
      ),
      { params: Promise.resolve({ pluginId: forkBody.pluginId }) },
    )
    expect(dupRes.status).toBe(409)

    // Non-author non-admin cannot edit Alice's plugin.
    const forbidEdit = await managePluginPatchRoute(
      send(
        `/api/plugins/${forkBody.pluginId}/manage`,
        'PATCH',
        { version: '2.0.1', code: '<canvas>hack</canvas>' },
        cookieFor('bob'),
      ),
      { params: Promise.resolve({ pluginId: forkBody.pluginId }) },
    )
    expect(forbidEdit.status).toBe(403)
  })

  it('returns runtime on first install/enable and cleans portal layers on uninstall', async () => {
    const owner = await createUser({
      username: 'owner',
      password: 'password123456',
      displayName: 'Owner',
      avatarColor: '#3b82f6',
    })
    const community = await createCommunity({
      owner: owner.username,
      name: 'BackdropTest',
      slug: 'backdrop-test',
      intro: '',
      visibility: 'public',
    })
    const saved = await saveAuthorPlugin({
      actor: owner.username,
      spaceId: community.id,
      name: 'Test Backdrop',
      description: '',
      surfaceKinds: ['space-backdrop', 'space-overlay', 'theme-skin'],
      code: '<canvas>stars</canvas>',
    })

    // First install returns runtime immediately so Studio can render without reloading.
    const installRes = await communityPatchPluginsRoute(
      send(
        `/api/communities/${community.id}/plugins`,
        'PATCH',
        { pluginId: saved.pluginId, install: true },
        cookieFor(owner.username),
      ),
      { params: Promise.resolve({ id: community.id }) },
    )
    expect(installRes.status).toBe(200)
    const installJson = (await installRes.json()) as {
      ok: boolean
      runtime?: { pluginId: string; code: string }
    }
    expect(installJson.ok).toBe(true)
    expect(installJson.runtime?.pluginId).toBe(saved.pluginId)
    expect(installJson.runtime?.code).toBe('<canvas>stars</canvas>')

    // Disable then re-enable also returns runtime.
    await communityPatchPluginsRoute(
      send(
        `/api/communities/${community.id}/plugins`,
        'PATCH',
        { pluginId: saved.pluginId, enabled: false },
        cookieFor(owner.username),
      ),
      { params: Promise.resolve({ id: community.id }) },
    )
    const enableRes = await communityPatchPluginsRoute(
      send(
        `/api/communities/${community.id}/plugins`,
        'PATCH',
        { pluginId: saved.pluginId, enabled: true },
        cookieFor(owner.username),
      ),
      { params: Promise.resolve({ id: community.id }) },
    )
    expect(enableRes.status).toBe(200)
    const enableJson = (await enableRes.json()) as {
      ok: boolean
      runtime?: { pluginId: string; code: string }
    }
    expect(enableJson.runtime?.pluginId).toBe(saved.pluginId)

    // Configure backdrop, overlay, and skin pointing to the plugin, then uninstall it.
    await savePortalConfig(
      community.id,
      {
        modules: [],
        backdrop: { pluginId: saved.pluginId, enabled: true },
        overlays: [{ id: 'ov-1', pluginId: saved.pluginId, enabled: true, trigger: 'button' }],
        skin: { pluginId: saved.pluginId, bgGradient: 'linear-gradient(135deg, #000, #111)' },
      },
      owner.username,
    )
    await uninstallPlugin(community.id, saved.pluginId, owner.username)
    const after = await loadCommunityManifest(community.id)
    expect(after.portal?.backdrop).toBeNull()
    expect(after.portal?.overlays).toEqual([])
    expect(after.portal?.skin?.pluginId).toBeNull()
    expect(after.portal?.skin?.bgGradient).toBe('linear-gradient(135deg, #000, #111)')
  })
})
