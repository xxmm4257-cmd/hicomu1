import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { PATCH as patchCommunity } from '../app/api/communities/[id]/portal/route'
import { PATCH as patchHome } from '../app/api/homes/[id]/portal/route'
import { signSession } from '../lib/auth'
import { addMember, createCommunity, createHome } from '../lib/communities'
import { installPlugin, loadCommunityManifest, saveCommunityManifest, setPluginEnabled } from '../lib/plugins/host'
import { saveAuthorPlugin } from '../lib/community-plugins'
import { deployPluginToSpace } from '../lib/plugin-deploy'
import { legacyPortalModules, normalizePortalConfig, resolvePortalModules, savePortalConfig } from '../lib/portal'
import { createUser } from '../lib/users'
import { portalLegacySnapshot, publishedPortalView, resolvePortalPlacements } from '../lib/portal-layout'

let dir: string
const header = { id: 'header', pluginId: 'space-header', mode: 'header', limit: 1, config: {} } as const
const intro = { id: 'intro', pluginId: 'text-block', mode: 'text', limit: 1, config: {} } as const
const place = { moduleId: 'header', x: 0, y: 0, w: 4, h: 1 }
const empty = { desktop: [], mobile: [] }

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'hicomu-grid-'))
  process.env.HICOMU_DATA_DIR = dir
  await createUser({ username: 'alice', password: 'password123', displayName: 'Alice', avatarColor: '#3b82f6' })
  await createUser({ username: 'bob', password: 'password123', displayName: 'Bob', avatarColor: '#3b82f6' })
})

afterEach(async () => {
  delete process.env.HICOMU_DATA_DIR
  await rm(dir, { recursive: true, force: true })
})

async function community() {
  return createCommunity({ owner: 'alice', name: 'Layout', slug: 'layout-test' })
}

function patch(kind: 'homes' | 'communities', id: string, body: unknown, actor = 'alice') {
  const route = kind === 'homes' ? patchHome : patchCommunity
  return route(new Request(`http://localhost/api/${kind}/${id}/portal`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json', cookie: `hicomu_session=${encodeURIComponent(signSession(actor))}` },
    body: JSON.stringify(body),
  }), { params: Promise.resolve({ id }) })
}

it('legacy_has_no_layouts and opts in without changing installed plugins', async () => {
  const space = await community()
  const before = await loadCommunityManifest(space.id)
  delete before.portal // Simulate a pre-instance manifest, not a newly created community.
  await saveCommunityManifest(space.id, before)
  const expected = { modules: legacyPortalModules(before, 'community') }
  expect((await loadCommunityManifest(space.id)).portal?.layouts).toBeUndefined()
  const layouts = { desktop: [{ ...place, moduleId: expected.modules[0].id }], mobile: [] }
  const res = await patch('communities', space.id, { layoutEdit: { expected, layouts } })
  expect(res.status).toBe(200)
  const after = await loadCommunityManifest(space.id)
  expect(after.plugins).toEqual(before.plugins)
  expect(after.portal).toMatchObject({ ...expected, layouts })
})

it('preserves appearance when a pre-instance home opts into the grid', async () => {
  const space = await community()
  const manifest = await loadCommunityManifest(space.id)
  const skin = { primary: '#f97316' }
  // The old format stores a portal list but no stable instance IDs.
  manifest.portal = { modules: manifest.portal!.modules.map((module) => ({ ...module, id: '' })), skin }
  await saveCommunityManifest(space.id, manifest)
  const before = await loadCommunityManifest(space.id)
  const expected = { modules: legacyPortalModules(before, 'community'), skin }
  const response = await patch('communities', space.id, { layoutEdit: { expected, layouts: empty } })
  expect(response.status).toBe(200)
  expect((await loadCommunityManifest(space.id)).portal?.skin).toEqual(skin)
})

it('rejects_invalid_placement', async () => {
  const space = await community()
  const expected = await savePortalConfig(space.id, { modules: [header, intro] }, 'alice')
  for (const desktop of [
    [place, { ...place, y: 1 }],
    [{ ...place, x: 10 }],
    [place, { ...place, moduleId: 'intro' }],
    [{ ...place, moduleId: 'missing' }],
    [{ ...place, y: 200 }],
  ]) {
    expect((await patch('communities', space.id, { layoutEdit: { expected, layouts: { ...empty, desktop } } })).status).toBe(400)
  }
  expect((await loadCommunityManifest(space.id)).portal).toEqual(expected)
})

it('rejects_stale_layout_write', async () => {
  const space = await community()
  const expected = await savePortalConfig(space.id, { modules: [header] }, 'alice')
  const layouts = { desktop: [place], mobile: [] }
  expect((await patch('communities', space.id, { layoutEdit: { expected, layouts } })).status).toBe(200)
  expect((await patch('communities', space.id, { layoutEdit: { expected, layouts: empty } })).status).toBe(409)
  expect((await loadCommunityManifest(space.id)).portal?.layouts).toEqual(layouts)
})

it('restore_and_republish_preserve_saved_grid', async () => {
  const space = await community()
  const expected = await savePortalConfig(space.id, { modules: [header, intro] }, 'alice')
  const layout = { desktop: [place], mobile: [] }
  const init = await patch('communities', space.id, { layoutEdit: { expected, layouts: layout } })
  expect(init.status).toBe(200)
  const current = (await init.json()).portal
  expect(current.legacySnapshot).toEqual({ source: 'pre_grid', moduleIds: ['header', 'intro'] })
  expect(current.publishedLayout).toBe('grid')
  const restore = await patch('communities', space.id, { publishLayout: { expected: current, target: 'legacy' } })
  expect(restore.status).toBe(200)
  const restored = (await restore.json()).portal
  expect(restored).toMatchObject({ layouts: layout, modules: expected.modules, publishedLayout: 'legacy', legacySnapshot: current.legacySnapshot })
  expect((await patch('communities', space.id, { publishLayout: { expected: current, target: 'grid' } })).status).toBe(409)
  const latest = { desktop: [{ ...place, x: 4 }], mobile: [place] }
  const edit = await patch('communities', space.id, { layoutEdit: { expected: restored, layouts: latest } })
  const drafted = (await edit.json()).portal
  expect(drafted).toMatchObject({ publishedLayout: 'legacy', layouts: latest })
  expect((await patch('communities', space.id, { publishLayout: { expected: drafted, target: 'grid' } })).status).toBe(200)
  expect((await loadCommunityManifest(space.id)).portal).toMatchObject({ publishedLayout: 'grid', layouts: latest, legacySnapshot: current.legacySnapshot })
})

it('backfills_compatibility_snapshot_once and filters removed or hidden modules on restore', async () => {
  const space = await community()
  await installPlugin(space.id, 'text-block')
  const old = await savePortalConfig(space.id, { modules: [intro, header] }, 'alice')
  const manifest = await loadCommunityManifest(space.id)
  const expected = { ...old, layouts: { desktop: [place], mobile: [] } }
  await saveCommunityManifest(space.id, { ...manifest, portal: expected })
  expect(portalLegacySnapshot(expected)).toEqual({ source: 'compatibility', moduleIds: ['intro', 'header'] })
  expect((await loadCommunityManifest(space.id)).portal?.legacySnapshot).toBeUndefined()
  const restored = await patch('communities', space.id, { publishLayout: { expected, target: 'legacy' } })
  expect(restored.status).toBe(200)
  await savePortalConfig(space.id, { modules: [header, intro] }, 'alice')
  const after = await loadCommunityManifest(space.id)
  expect(after.portal?.legacySnapshot?.moduleIds).toEqual(['intro', 'header'])
  expect(publishedPortalView(after.portal!, resolvePortalModules(after)).modules.map((m) => m.id)).toEqual(['intro', 'header'])
  expect(publishedPortalView(after.portal!, resolvePortalModules(after, ['intro'])).modules.map((m) => m.id)).toEqual(['header'])
  expect(after.plugins).toEqual(manifest.plugins)
})

it('remove_prunes_both_placements_without_uninstall', async () => {
  const space = await community()
  await installPlugin(space.id, 'text-block')
  const installed = (await loadCommunityManifest(space.id)).plugins
  const expected = await savePortalConfig(space.id, { modules: [header, intro] }, 'alice')
  const layoutEdit = { expected, layouts: { desktop: [place, { ...place, moduleId: 'intro', x: 4 }], mobile: [place, { ...place, moduleId: 'intro', y: 1 }] } }
  expect((await patch('communities', space.id, { layoutEdit })).status).toBe(200)
  const res = await patch('communities', space.id, { portal: { modules: [header], layouts: empty } })
  expect(res.status).toBe(200)
  const after = await loadCommunityManifest(space.id)
  expect(after.plugins).toEqual(installed)
  expect(after.portal).toMatchObject({ layouts: { desktop: [place], mobile: [place] }, legacySnapshot: { moduleIds: ['header', 'intro'] }, publishedLayout: 'grid' })
})

it('save_module_edit_updates_only_the_target_instance and rejects a stale dialog', async () => {
  const space = await community()
  const base = await savePortalConfig(space.id, { modules: [header, intro], skin: { primary: '#f97316' } }, 'alice')
  const init = await patch('communities', space.id, { layoutEdit: { expected: base, layouts: { desktop: [place], mobile: [place] } } })
  const expected = (await init.json()).portal
  const module = { ...intro, title: '一段宣言', config: { text: '先做一件事' } }
  const response = await patch('communities', space.id, { editModule: { expected, module } })
  expect(response.status).toBe(200)
  const current = (await response.json()).portal
  expect(current.modules[0]).toEqual(expected.modules[0])
  expect(current.modules[1]).toMatchObject(module)
  expect(current).toMatchObject({ layouts: expected.layouts, publishedLayout: 'grid', legacySnapshot: expected.legacySnapshot, skin: expected.skin })
  const stale = await patch('communities', space.id, { editModule: { expected, module: { ...module, title: '过时改动' } } })
  expect(stale.status).toBe(409)
  expect((await loadCommunityManifest(space.id)).portal?.modules[1].title).toBe('一段宣言')
})

it('cannot_rebind_module_plugin_from_dialog', async () => {
  const home = await createHome({ owner: 'alice', name: 'Home' })
  const expected = await savePortalConfig(home.id, { modules: [header, intro] }, 'alice')
  const response = await patch('homes', home.id, { editModule: { expected, module: { ...intro, pluginId: 'image-block' } } })
  expect(response.status).toBe(400)
  expect((await loadCommunityManifest(home.id)).portal).toEqual(expected)
})

it('does not lose valid stored placements when one module reference no longer exists', () => {
  const portal = normalizePortalConfig({ modules: [header], layouts: { desktop: [place, { ...place, moduleId: 'missing', x: 4 }], mobile: [] } })
  expect(portal?.layouts).toEqual({ desktop: [place], mobile: [] })
})

it('requires the existing manager or home owner permission to save placements', async () => {
  const space = await community()
  await addMember(space.id, 'bob')
  const home = await createHome({ owner: 'alice', name: 'Alice Home' })
  const body = { layoutEdit: { expected: { modules: [] }, layouts: empty } }
  expect((await patch('communities', space.id, body, 'bob')).status).toBe(403)
  expect((await patch('homes', home.id, body, 'bob')).status).toBe(404)
  expect((await loadCommunityManifest(space.id)).portal?.layouts).toBeUndefined()
  expect((await loadCommunityManifest(home.id)).portal?.layouts).toBeUndefined()
})

it('auto-places newly added modules into existing desktop and mobile layouts without unhiding old modules', async () => {
  const space = await community()
  await installPlugin(space.id, 'text-block')
  const base = await savePortalConfig(space.id, { modules: [header, intro] }, 'alice')
  // Intentionally hide `intro` from both desktop and mobile placements.
  const init = await patch('communities', space.id, {
    layoutEdit: { expected: base, layouts: { desktop: [place], mobile: [place] } },
  })
  expect(init.status).toBe(200)

  const extra = { id: 'extra-text', pluginId: 'text-block', mode: 'text', limit: 1, config: { text: 'new' } } as const
  const saved = await savePortalConfig(space.id, { modules: [header, intro, extra] }, 'alice')
  expect(saved.layouts?.desktop.map((p) => p.moduleId)).toEqual(['header', 'extra-text'])
  expect(saved.layouts?.mobile.map((p) => p.moduleId)).toEqual(['header', 'extra-text'])
})

it('deployPluginToSpace places home-widget into existing grid layouts and re-enables disabled installs', async () => {
  const space = await community()
  const base = await savePortalConfig(space.id, { modules: [header] }, 'alice')
  const init = await patch('communities', space.id, {
    layoutEdit: { expected: base, layouts: { desktop: [place], mobile: [place] } },
  })
  expect(init.status).toBe(200)

  const created = await saveAuthorPlugin({
    spaceId: space.id,
    actor: 'alice',
    name: 'Test Widget',
    description: 'Widget for grid homepage',
    code: '<div>hello</div>',
    surfaceKinds: ['home-widget'],
    permissions: [],
  })

  await deployPluginToSpace({
    actor: 'alice',
    spaceId: space.id,
    pluginId: created.pluginId,
    surface: 'home-widget',
  })

  let manifest = await loadCommunityManifest(space.id)
  const widgetModule = manifest.portal?.modules.find((m) => m.pluginId === created.pluginId)
  expect(widgetModule).toBeDefined()
  expect(manifest.portal?.layouts?.desktop.some((p) => p.moduleId === widgetModule!.id)).toBe(true)
  expect(manifest.portal?.layouts?.mobile.some((p) => p.moduleId === widgetModule!.id)).toBe(true)
  const resolved = resolvePortalModules(manifest, [], 'community', new Map([[created.pluginId, created.manifest]]))
  expect(resolvePortalPlacements(manifest.portal!.layouts!.desktop, resolved).some((item) => item.module.plugin.id === created.pluginId)).toBe(true)

  // Disable plugin and remove its placement, then re-deploy: should re-enable and restore placement.
  await setPluginEnabled(space.id, created.pluginId, false)
  const hiddenRes = await patch('communities', space.id, {
    layoutEdit: { expected: manifest.portal, layouts: { desktop: [place], mobile: [place] } },
  })
  expect(hiddenRes.status).toBe(200)

  await deployPluginToSpace({
    actor: 'alice',
    spaceId: space.id,
    pluginId: created.pluginId,
    surface: 'home-widget',
  })

  manifest = await loadCommunityManifest(space.id)
  expect(manifest.plugins.find((p) => p.id === created.pluginId)?.enabled).toBe(true)
  expect(manifest.portal?.layouts?.desktop.some((p) => p.moduleId === widgetModule!.id)).toBe(true)
  expect(manifest.portal?.layouts?.mobile.some((p) => p.moduleId === widgetModule!.id)).toBe(true)
})
