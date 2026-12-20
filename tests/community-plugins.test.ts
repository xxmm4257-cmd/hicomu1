import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createUser } from '../lib/users'
import { addMember, createCommunity } from '../lib/communities'
import {
  COMMUNITY_PLUGIN_CODE_MAX,
  currentApprovedVersion,
  getCommunityPluginCode,
  getCommunityPluginRecord,
  listApprovedCommunityPlugins,
  listCommunityPluginRecords,
  reviewCommunityPlugin,
  submitCommunityPlugin,
} from '../lib/community-plugins'
import {
  getEnabledPlugins,
  getInstalledPlugin,
  installPlugin,
  loadCommunityManifest,
  loadCommunityPluginRuntime,
  saveCommunityManifest,
  setPluginEnabled,
  uninstallPlugin,
  upgradePlugin,
} from '../lib/plugins/host'

const CODE = '<!doctype html><html><body><h1>投票</h1><script>hic.space.get().then(console.log)</script></body></html>'

let dir: string
let pluginId = ''

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'hicomu-community-plugins-'))
  process.env.HICOMU_DATA_DIR = dir
  await createUser({ username: 'alice', password: 'password123', displayName: 'Alice', avatarColor: '#3b82f6' })
  await createUser({ username: 'bob', password: 'password123', displayName: 'Bob', avatarColor: '#22c55e' })
  await createUser({ username: 'carol', password: 'password123', displayName: 'Carol', avatarColor: '#f59e0b' })
  pluginId = ''
})

afterEach(async () => {
  delete process.env.HICOMU_DATA_DIR
  await rm(dir, { recursive: true, force: true })
})

async function builderCommunity(): Promise<{ ownerCommunityId: string; originCommunityId: string }> {
  const ownerCommunity = await createCommunity({ owner: 'alice', name: '插件老家', slug: 'plugin-origin' })
  await addMember(ownerCommunity.id, 'bob', 'builder')
  await addMember(ownerCommunity.id, 'carol')
  return { ownerCommunityId: ownerCommunity.id, originCommunityId: ownerCommunity.id }
}

async function submit(version = '1.0.0', overrides: Partial<Parameters<typeof submitCommunityPlugin>[0]> = {}) {
  const context = await builderCommunity()
  const result = await submitCommunityPlugin({
    actor: 'bob',
    communityId: context.ownerCommunityId,
    name: '投票',
    description: '发起一个投票',
    version,
    icon: 'vote',
    permissions: ['members.read', 'content.read', 'content.write'],
    code: CODE,
    ...overrides,
  })
  pluginId = result.pluginId
  return result
}

describe('community plugin library', () => {
  it('keeps a submitted version out of the library until a site admin approves it', async () => {
    await submit()
    const record = await getCommunityPluginRecord(pluginId)
    expect(record?.authorUsername).toBe('bob')
    expect(currentApprovedVersion(record!)).toBeNull()
    expect(await listApprovedCommunityPlugins()).toEqual([])
    expect(await getCommunityPluginCode(pluginId, '1.0.0')).toBe(CODE)

    await reviewCommunityPlugin({ pluginId, action: 'approve', version: '1.0.0', actor: 'alice' })
    const library = await listApprovedCommunityPlugins()
    expect(library).toHaveLength(1)
    expect(library[0].version).toBe('1.0.0')
    expect(library[0].kind).toBe('community')
    expect(library[0].surfaces).toContainEqual({
      type: 'nav',
      label: '投票',
      route: `p/${pluginId}`,
    })
    expect(library[0].surfaces).toContainEqual({ type: 'home-module', slot: 'main', size: 'full' })
  })

  it('installs an approved plugin in another community and pins its version', async () => {
    await submit()
    await reviewCommunityPlugin({ pluginId, action: 'approve', version: '1.0.0', actor: 'alice' })

    const other = await createCommunity({ owner: 'alice', name: '接入方', slug: 'plugin-consumer' })
    await installPlugin(other.id, pluginId)
    const manifest = await loadCommunityManifest(other.id)
    expect(manifest.plugins.find((entry) => entry.id === pluginId)?.version).toBe('1.0.0')
    expect((await getEnabledPlugins(other.id)).some((plugin) => plugin.id === pluginId)).toBe(true)

    const runtime = await loadCommunityPluginRuntime(other.id, pluginId)
    expect(runtime?.plugin.name).toBe('投票')
    expect(runtime?.code).toBe(CODE)

    await setPluginEnabled(other.id, pluginId, false)
    expect(await loadCommunityPluginRuntime(other.id, pluginId)).toBeNull()
  })

  it('auto-updates new installs by default while keeping legacy installs pinned', async () => {
    const { originSpaceId } = await submit()
    await reviewCommunityPlugin({ pluginId, action: 'approve', version: '1.0.0', actor: 'alice' })

    const autoSpace = await createCommunity({ owner: 'alice', name: '自动升级测试', slug: 'plugin-auto-update' })
    await installPlugin(autoSpace.id, pluginId)
    expect(
      (await loadCommunityManifest(autoSpace.id)).plugins.find((entry) => entry.id === pluginId)?.autoUpdate,
    ).toBe(true)

    // Simulate a legacy production manifest without `autoUpdate`.
    const legacySpace = await createCommunity({ owner: 'alice', name: '存量兼容测试', slug: 'plugin-legacy-pin' })
    await installPlugin(legacySpace.id, pluginId)
    const legacyManifest = await loadCommunityManifest(legacySpace.id)
    const legacyInstall = legacyManifest.plugins.find((entry) => entry.id === pluginId)!
    delete legacyInstall.autoUpdate
    await saveCommunityManifest(legacySpace.id, legacyManifest)

    await submitCommunityPlugin({
      actor: 'bob',
      communityId: originSpaceId,
      pluginId,
      name: '投票',
      description: '发起一个投票',
      version: '1.1.0',
      icon: 'vote',
      permissions: ['members.read'],
      code: `${CODE}<!-- v2 -->`,
    })
    // Pending version must not leak before approval.
    expect((await getInstalledPlugin(autoSpace.id, pluginId))?.plugin.version).toBe('1.0.0')
    expect((await getInstalledPlugin(legacySpace.id, pluginId))?.plugin.version).toBe('1.0.0')

    // Once approved, new installs auto-update to 1.1.0 while legacy installs stay pinned on 1.0.0.
    await reviewCommunityPlugin({ pluginId, action: 'approve', version: '1.1.0', actor: 'alice' })
    expect((await getInstalledPlugin(autoSpace.id, pluginId))?.plugin.version).toBe('1.1.0')
    expect((await loadCommunityPluginRuntime(autoSpace.id, pluginId))?.code).toContain('<!-- v2 -->')
    expect((await getInstalledPlugin(legacySpace.id, pluginId))?.plugin.version).toBe('1.0.0')

    // Manual upgradePlugin moves legacy installs to 1.1.0.
    await upgradePlugin(legacySpace.id, pluginId)
    expect((await getInstalledPlugin(legacySpace.id, pluginId))?.plugin.version).toBe('1.1.0')
  })

  it('rejects a version, keeps the previous one, and allows a later submission', async () => {
    const { originSpaceId } = await submit()
    await reviewCommunityPlugin({ pluginId, action: 'approve', version: '1.0.0', actor: 'alice' })

    await submitCommunityPlugin({
      actor: 'bob',
      communityId: originSpaceId,
      pluginId,
      name: '投票',
      description: '发起一个投票',
      version: '2.0.0',
      icon: 'vote',
      permissions: ['members.read'],
      code: `${CODE}<!-- bad -->`,
    })
    await reviewCommunityPlugin({
      pluginId,
      action: 'reject',
      version: '2.0.0',
      actor: 'alice',
      note: '按钮太小',
    })
    const record = await getCommunityPluginRecord(pluginId)
    const rejected = record?.versions.find((version) => version.version === '2.0.0')
    expect(rejected?.status).toBe('rejected')
    expect(rejected?.note).toBe('按钮太小')
    expect(currentApprovedVersion(record!)?.version).toBe('1.0.0')

    await submitCommunityPlugin({
      actor: 'bob',
      communityId: originSpaceId,
      pluginId,
      name: '投票',
      description: '发起一个投票',
      version: '2.0.1',
      icon: 'vote',
      permissions: ['members.read'],
      code: `${CODE}<!-- fixed -->`,
    })
    expect(await getCommunityPluginCode(pluginId, '2.0.1')).toContain('fixed')
  })

  it('delists and restores without deleting the package or install', async () => {
    await submit()
    await reviewCommunityPlugin({ pluginId, action: 'approve', version: '1.0.0', actor: 'alice' })
    const other = await createCommunity({ owner: 'alice', name: '下架测试', slug: 'plugin-delist' })
    await installPlugin(other.id, pluginId)

    await reviewCommunityPlugin({ pluginId, action: 'delist', actor: 'alice' })
    expect(await listApprovedCommunityPlugins()).toEqual([])
    expect(await getInstalledPlugin(other.id, pluginId)).toBeNull()
    expect(await loadCommunityPluginRuntime(other.id, pluginId)).toBeNull()
    expect(await getCommunityPluginCode(pluginId, '1.0.0')).toBe(CODE)

    // Uninstall still works while the library entry is delisted.
    await uninstallPlugin(other.id, pluginId, 'alice')
    expect((await loadCommunityManifest(other.id)).plugins.some((entry) => entry.id === pluginId)).toBe(false)

    await reviewCommunityPlugin({ pluginId, action: 'restore', actor: 'alice' })
    expect((await listApprovedCommunityPlugins()).map((plugin) => plugin.id)).toEqual([pluginId])
  })

  it('enforces builder+ authorship, version shape and the code ceiling', async () => {
    const community = await createCommunity({ owner: 'alice', name: '门槛', slug: 'plugin-gates' })
    await addMember(community.id, 'bob', 'builder')
    await addMember(community.id, 'carol')

    const base = {
      actor: 'carol',
      communityId: community.id,
      name: '无权限',
      description: 'x',
      version: '1.0.0',
      icon: 'puzzle' as const,
      permissions: [] as string[],
      code: CODE,
    }
    await expect(submitCommunityPlugin(base)).rejects.toThrow('forbidden')

    await expect(
      submitCommunityPlugin({
        ...base,
        actor: 'bob',
        permissions: ['members.admit'],
      }),
    ).rejects.toThrow('invalid_permissions')

    await expect(
      submitCommunityPlugin({ ...base, actor: 'bob', version: '1' }),
    ).rejects.toThrow('invalid_version')

    await expect(
      submitCommunityPlugin({ ...base, actor: 'bob', code: 'x'.repeat(COMMUNITY_PLUGIN_CODE_MAX + 1) }),
    ).rejects.toThrow('code_too_large')

    const created = await submitCommunityPlugin({ ...base, actor: 'bob' })
    pluginId = created.pluginId
    // The first submission above created a pending version; a second pending is blocked.
    const mine = (await listCommunityPluginRecords()).find(
      (entry) => entry.authorUsername === 'bob',
    )
    expect(mine).toBeTruthy()
    await expect(
      submitCommunityPlugin({
        ...base,
        actor: 'bob',
        pluginId: mine!.id,
        version: '1.0.1',
      }),
    ).rejects.toThrow('version_pending')
  })
})
