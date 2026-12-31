import { p } from './paths'
import { readJson, withLock, writeJsonAtomic } from './store'
import type { PrefDensity, Prefs, PrefTheme } from './types'

type PrefsFile = { prefs: Record<string, Prefs> }

const THEMES: PrefTheme[] = ['system', 'light', 'dark']
const DENSITIES: PrefDensity[] = ['comfortable', 'compact']
const DEFAULT: Prefs = {
  theme: 'system',
  density: 'comfortable',
  explore: true,
  onboardingDone: false,
  allowRoam: true,
  allowAnonLetters: true,
  worldTransition: true,
  gentleReminders: true,
  perSpace: {},
}

const MAX_PER_COMMUNITY = 200
const MAX_HIDDEN_MODULES = 50
const MAX_PER_COMMUNITY_BYTES = 32 * 1024

export type PrefsPatch = Partial<
  Pick<
    Prefs,
    | 'theme'
    | 'density'
    | 'explore'
    | 'onboardingDone'
    | 'allowRoam'
    | 'allowAnonLetters'
    | 'worldTransition'
    | 'gentleReminders'
  >
> & {
  perSpace?: Prefs['perSpace']
}

function freshDefault(): Prefs {
  return { ...DEFAULT, perSpace: {} }
}

async function load(): Promise<PrefsFile> {
  return readJson<PrefsFile>(p.prefs(), { prefs: {} })
}

function validatePatch(patch: PrefsPatch): void {
  if (patch.theme !== undefined && !THEMES.includes(patch.theme)) throw new Error('invalid_prefs')
  if (patch.density !== undefined && !DENSITIES.includes(patch.density)) throw new Error('invalid_prefs')
  if (patch.explore !== undefined && typeof patch.explore !== 'boolean') throw new Error('invalid_prefs')
  if (patch.onboardingDone !== undefined && typeof patch.onboardingDone !== 'boolean') {
    throw new Error('invalid_prefs')
  }
  if (patch.allowRoam !== undefined && typeof patch.allowRoam !== 'boolean') {
    throw new Error('invalid_prefs')
  }
  if (patch.allowAnonLetters !== undefined && typeof patch.allowAnonLetters !== 'boolean') {
    throw new Error('invalid_prefs')
  }
  if (patch.worldTransition !== undefined && typeof patch.worldTransition !== 'boolean') {
    throw new Error('invalid_prefs')
  }
  if (patch.gentleReminders !== undefined && typeof patch.gentleReminders !== 'boolean') {
    throw new Error('invalid_prefs')
  }
  if (patch.perSpace !== undefined) {
    const map = patch.perSpace
    if (typeof map !== 'object' || map === null || Array.isArray(map)) throw new Error('invalid_prefs')
    for (const entry of Object.values(map)) {
      if (typeof entry !== 'object' || entry === null) throw new Error('invalid_prefs')
      if (entry.theme !== undefined && !THEMES.includes(entry.theme)) throw new Error('invalid_prefs')
      if (entry.density !== undefined && !DENSITIES.includes(entry.density)) throw new Error('invalid_prefs')
      if (
        entry.hiddenModules !== undefined &&
        (!Array.isArray(entry.hiddenModules) || entry.hiddenModules.some((item) => typeof item !== 'string'))
      ) {
        throw new Error('invalid_prefs')
      }
    }
  }
}

function assertWithinCaps(perSpace: Prefs['perSpace']): void {
  const ids = Object.keys(perSpace)
  if (ids.length > MAX_PER_COMMUNITY) throw new Error('prefs_too_large')
  for (const entry of Object.values(perSpace)) {
    if (entry.hiddenModules !== undefined && entry.hiddenModules.length > MAX_HIDDEN_MODULES) {
      throw new Error('prefs_too_large')
    }
  }
  if (Buffer.byteLength(JSON.stringify(perSpace), 'utf8') > MAX_PER_COMMUNITY_BYTES) {
    throw new Error('prefs_too_large')
  }
}

export async function loadAllPrefs(): Promise<Record<string, Prefs>> {
  return (await load()).prefs
}

export async function getPrefs(username: string): Promise<Prefs> {
  const stored = (await load()).prefs[username]
  // Older rows predate newer booleans; default them on via freshDefault().
  return stored ? { ...freshDefault(), ...stored, perSpace: stored.perSpace ?? {} } : freshDefault()
}

export async function updatePrefs(username: string, patch: PrefsPatch): Promise<Prefs> {
  validatePatch(patch)
  return withLock(p.prefs(), async () => {
    const data = await load()
    const current = data.prefs[username] ?? freshDefault()
    // Shallow-merge per community id: patching community A must not drop community B's entry.
    const perSpace: Prefs['perSpace'] = { ...current.perSpace }
    for (const [spaceId, entry] of Object.entries(patch.perSpace ?? {})) {
      perSpace[spaceId] = { ...perSpace[spaceId], ...entry }
    }
    assertWithinCaps(perSpace)
    const next: Prefs = {
      theme: patch.theme ?? current.theme,
      density: patch.density ?? current.density,
      explore: patch.explore ?? current.explore,
      onboardingDone: patch.onboardingDone ?? current.onboardingDone ?? false,
      allowRoam: patch.allowRoam ?? current.allowRoam ?? true,
      allowAnonLetters: patch.allowAnonLetters ?? current.allowAnonLetters ?? true,
      worldTransition: patch.worldTransition ?? current.worldTransition ?? true,
      gentleReminders: patch.gentleReminders ?? current.gentleReminders ?? true,
      perSpace,
    }
    data.prefs[username] = next
    await writeJsonAtomic(p.prefs(), data)
    return next
  })
}
