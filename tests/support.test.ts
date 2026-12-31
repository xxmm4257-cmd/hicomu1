import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createUser } from '../lib/users'
import { createCommunity } from '../lib/communities'
import { getPrefs, updatePrefs } from '../lib/prefs'
import { readMedia, saveMedia } from '../lib/media'
import { createReport, getReportById, listReports, resolveReport } from '../lib/reports'

let dir: string

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'hicomu-support-'))
  process.env.HICOMU_DATA_DIR = dir
  await createUser({ username: 'alice', password: 'password123', displayName: 'Alice', avatarColor: '#3b82f6' })
  await createUser({ username: 'bob', password: 'password123', displayName: 'Bob', avatarColor: '#22c55e' })
})

afterEach(async () => {
  delete process.env.HICOMU_DATA_DIR
  await rm(dir, { recursive: true, force: true })
})

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10])
const WEBP = Buffer.from('RIFF\0\0\0\0WEBPVP8 ', 'binary')
const GIF = Buffer.from('GIF89a', 'ascii')
const PNG_MAGIC_ONLY = Buffer.from([0x89, 0x50, 0x4e, 0x47])

describe('support services', () => {
  it('stores global and per-community prefs', async () => {
    expect(await getPrefs('alice')).toEqual({
      theme: 'system',
      density: 'comfortable',
      explore: true,
      allowRoam: true,
      allowAnonLetters: true,
      worldTransition: true,
      gentleReminders: true,
      onboardingDone: false,
      perSpace: {},
    })
    const prefs = await updatePrefs('alice', { theme: 'dark', perSpace: { c1: { hiddenModules: ['feed'] } } })
    expect(prefs.theme).toBe('dark')
    expect(prefs.perSpace.c1.hiddenModules).toEqual(['feed'])
  })

  it('rejects invalid pref values and keeps existing prefs on partial updates', async () => {
    await updatePrefs('alice', { theme: 'dark' })
    const prefs = await updatePrefs('alice', { density: 'compact' })
    expect(prefs.theme).toBe('dark')
    expect(prefs.density).toBe('compact')
    await expect(updatePrefs('alice', { theme: 'neon' as never })).rejects.toThrow('invalid_prefs')
    await expect(updatePrefs('alice', { explore: 'yes' as never })).rejects.toThrow('invalid_prefs')
    const hidden = await updatePrefs('alice', { explore: false })
    expect(hidden.explore).toBe(false)
    expect((await updatePrefs('alice', { density: 'compact' })).explore).toBe(false)
  })

  it('merges per-community prefs instead of replacing them', async () => {
    await updatePrefs('alice', { perSpace: { c1: { hiddenModules: ['feed'] } } })
    await updatePrefs('alice', { perSpace: { c2: { density: 'compact' } } })
    let prefs = await getPrefs('alice')
    expect(prefs.perSpace.c1.hiddenModules).toEqual(['feed'])
    expect(prefs.perSpace.c2.density).toBe('compact')

    // Patching one community must not wipe another key on the same community.
    prefs = await updatePrefs('alice', { perSpace: { c1: { density: 'compact' } } })
    expect(prefs.perSpace.c1.hiddenModules).toEqual(['feed'])
    expect(prefs.perSpace.c1.density).toBe('compact')
    expect(prefs.perSpace.c2.density).toBe('compact')
  })

  it('caps per-community prefs', async () => {
    const tooManyModules = { c1: { hiddenModules: Array.from({ length: 51 }, (_, i) => `m${i}`) } }
    await expect(updatePrefs('alice', { perSpace: tooManyModules })).rejects.toThrow('prefs_too_large')

    const tooManyCommunities: Record<string, { theme: 'dark' }> = {}
    for (let i = 0; i < 201; i++) tooManyCommunities[`c${i}`] = { theme: 'dark' }
    await expect(updatePrefs('alice', { perSpace: tooManyCommunities })).rejects.toThrow('prefs_too_large')

    const bigModules = { c1: { hiddenModules: Array.from({ length: 40 }, () => 'x'.repeat(1000)) } }
    await expect(updatePrefs('alice', { perSpace: bigModules })).rejects.toThrow('prefs_too_large')
  })

  it('saves and reads a png, and rejects svg and oversized files', async () => {
    const community = await createCommunity({ owner: 'alice', name: 'Media', slug: 'media-test' })
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    const saved = await saveMedia({ spaceId: community.id, uploader: 'alice', bytes: png, mime: 'image/png' })
    expect(saved.url).toMatch(/^\/api\/media\//)
    const read = await readMedia(community.id, path.basename(saved.url))
    expect(read.mime).toBe('image/png')
    await expect(saveMedia({ spaceId: community.id, uploader: 'alice', bytes: png, mime: 'image/svg+xml' })).rejects.toThrow('unsupported_media')
    await expect(saveMedia({ spaceId: community.id, uploader: 'alice', bytes: Buffer.alloc(6 * 1024 * 1024 + 1), mime: 'image/png' })).rejects.toThrow('media_too_large')
  })

  it('sniffs magic bytes instead of trusting the declared mime', async () => {
    const community = await createCommunity({ owner: 'alice', name: 'Media', slug: 'media-sniff' })
    const html = Buffer.from('<html><script>alert(1)</script></html>')
    await expect(saveMedia({ spaceId: community.id, uploader: 'alice', bytes: html, mime: 'image/png' })).rejects.toThrow('unsupported_media')
    await expect(saveMedia({ spaceId: community.id, uploader: 'alice', bytes: PNG, mime: 'image/jpeg' })).rejects.toThrow('unsupported_media')
    await expect(saveMedia({ spaceId: community.id, uploader: 'alice', bytes: Buffer.from('<?xml version="1.0"?><svg/>'), mime: 'image/svg+xml' })).rejects.toThrow('unsupported_media')

    // Only the 4-byte PNG magic prefix followed by HTML must not pass as a PNG.
    await expect(
      saveMedia({
        spaceId: community.id,
        uploader: 'alice',
        bytes: Buffer.concat([PNG_MAGIC_ONLY, Buffer.from('<html><script>alert(1)</script>')]),
        mime: 'image/png',
      }),
    ).rejects.toThrow('unsupported_media')

    // Truncated signatures (shorter than the checks read) must fail cleanly, not RangeError.
    await expect(saveMedia({ spaceId: community.id, uploader: 'alice', bytes: PNG.subarray(0, 7), mime: 'image/png' })).rejects.toThrow('unsupported_media')
    await expect(saveMedia({ spaceId: community.id, uploader: 'alice', bytes: PNG_MAGIC_ONLY, mime: 'image/png' })).rejects.toThrow('unsupported_media')
    await expect(saveMedia({ spaceId: community.id, uploader: 'alice', bytes: Buffer.from('GIFxx'), mime: 'image/gif' })).rejects.toThrow('unsupported_media')

    // A bare `GIF` prefix is not a GIF; only GIF87a/GIF89a are.
    await expect(
      saveMedia({ spaceId: community.id, uploader: 'alice', bytes: Buffer.from('GIFxxx<html>'), mime: 'image/gif' }),
    ).rejects.toThrow('unsupported_media')
    await expect(
      saveMedia({ spaceId: community.id, uploader: 'alice', bytes: Buffer.from('GIF87a\0\0'), mime: 'image/gif' }),
    ).resolves.toMatchObject({ bytes: 8 })

    for (const [bytes, mime] of [
      [JPEG, 'image/jpeg'],
      [WEBP, 'image/webp'],
      [GIF, 'image/gif'],
    ] as const) {
      const saved = await saveMedia({ spaceId: community.id, uploader: 'alice', bytes: bytes as Buffer, mime })
      const read = await readMedia(community.id, path.basename(saved.url))
      expect(read.mime).toBe(mime)
    }
  })

  it('does not fail an upload when the audit write fails', async () => {
    const community = await createCommunity({ owner: 'alice', name: 'Audit', slug: 'media-audit' })
    // Make the audit target a directory so appendFile fails with EISDIR.
    const { mkdir } = await import('node:fs/promises')
    const { p } = await import('../lib/paths')
    await mkdir(p.spaceAudit(community.id), { recursive: true })
    const saved = await saveMedia({ spaceId: community.id, uploader: 'alice', bytes: PNG, mime: 'image/png' })
    expect(saved.url).toMatch(/^\/api\/media\//)
    expect((await readMedia(community.id, path.basename(saved.url))).mime).toBe('image/png')
  })

  it('refuses unknown communities and path-traversal media names', async () => {
    const community = await createCommunity({ owner: 'alice', name: 'Media', slug: 'media-guard' })
    await expect(
      saveMedia({ spaceId: '00000000-0000-4000-8000-000000000000', uploader: 'alice', bytes: PNG, mime: 'image/png' }),
    ).rejects.toThrow('unknown_community')
    for (const bad of ['../users.json', 'a.png/../users.json', 'x.png\u0000', 'x.svg', 'x.html', 'sub/dir.png']) {
      await expect(readMedia(community.id, bad)).rejects.toThrow('not_found')
    }
    await expect(readMedia('../../etc', 'a.png')).rejects.toThrow('not_found')
  })

  it('creates, lists, and resolves reports', async () => {
    const community = await createCommunity({ owner: 'alice', name: 'Reports', slug: 'reports-test' })
    const report = await createReport({
      spaceId: community.id,
      pluginId: 'feed',
      contentId: 'c1',
      reporter: 'bob',
      reason: 'spam',
    })
    expect((await listReports(community.id))[0].status).toBe('open')
    await resolveReport(report.id, 'alice')
    expect((await listReports(community.id))[0].status).toBe('resolved')
  })

  it('rejects an empty community id, caps the list, and resolves idempotently', async () => {
    const community = await createCommunity({ owner: 'alice', name: 'Reports', slug: 'reports-rules' })
    const other = await createCommunity({ owner: 'alice', name: 'Other', slug: 'reports-other' })
    await expect(
      createReport({ spaceId: '  ', pluginId: 'feed', contentId: 'c1', reporter: 'bob', reason: 'spam' }),
    ).rejects.toThrow('invalid_community_id')
    await expect(
      createReport({ spaceId: community.id, pluginId: 'feed', contentId: 'c1', reporter: 'bob', reason: '   ' }),
    ).rejects.toThrow('invalid_reason')
    await expect(
      createReport({
        spaceId: '00000000-0000-4000-8000-000000000000',
        pluginId: 'feed',
        contentId: 'c1',
        reporter: 'bob',
        reason: 'spam',
      }),
    ).rejects.toThrow('community_not_found')

    const { loadCommunities, saveCommunities } = await import('../lib/communities')
    const communities = await loadCommunities()
    const hidden = communities.find((item) => item.id === community.id)!
    hidden.hiddenAt = Date.now()
    await saveCommunities(communities)
    await expect(
      createReport({ spaceId: community.id, pluginId: 'feed', contentId: 'c1', reporter: 'bob', reason: 'spam' }),
    ).rejects.toThrow('community_not_found')
    hidden.hiddenAt = null
    await saveCommunities(communities)

    for (let i = 0; i < 5; i++) {
      await createReport({
        spaceId: community.id,
        pluginId: 'feed',
        contentId: `c${i}`,
        reporter: 'bob',
        reason: `noise ${i}`,
      })
    }
    await createReport({
      spaceId: other.id,
      pluginId: 'feed',
      contentId: 'elsewhere',
      reporter: 'bob',
      reason: 'not this community',
    })

    const all = await listReports(community.id)
    expect(all).toHaveLength(5)
    expect(all.every((item) => item.spaceId === community.id)).toBe(true)
    expect(all[0].reason).toBe('noise 4')
    expect((await listReports(community.id, 2)).map((item) => item.reason)).toEqual(['noise 4', 'noise 3'])

    await resolveReport(all[0].id, 'alice')
    await resolveReport(all[0].id, 'alice')
    expect((await listReports(community.id, 1))[0].status).toBe('resolved')
    await expect(resolveReport('missing', 'alice')).rejects.toThrow('report_not_found')
  })

  it('resolves a report older than the list cap via the uncapped lookup', async () => {
    const community = await createCommunity({ owner: 'alice', name: 'Many', slug: 'reports-many' })
    const oldest = await createReport({
      spaceId: community.id,
      pluginId: 'feed',
      contentId: 'oldest',
      reporter: 'bob',
      reason: 'oldest',
    })
    // One past the default list cap, so `listReports` can no longer see `oldest`.
    for (let i = 0; i < 105; i++) {
      await createReport({
        spaceId: community.id,
        pluginId: 'feed',
        contentId: `filler-${i}`,
        reporter: 'bob',
        reason: `filler ${i}`,
      })
    }
    expect((await listReports(community.id)).some((item) => item.id === oldest.id)).toBe(false)
    expect(await getReportById(community.id, oldest.id)).not.toBeNull()
    // A report id from another community must not resolve through this community's lookup.
    expect(await getReportById('00000000-0000-4000-8000-000000000000', oldest.id)).toBeNull()
    await resolveReport(oldest.id, 'alice')
    expect((await getReportById(community.id, oldest.id))?.status).toBe('resolved')
  })
})
