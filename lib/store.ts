import { promises as fs } from 'node:fs'
import path from 'node:path'

const jsonCache = new Map<string, { mtimeMs: number; size: number; ino: number; data: unknown }>()

export async function readJson<T>(file: string, fallback: T): Promise<T> {
  try {
    return JSON.parse(await fs.readFile(file, 'utf8')) as T
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return fallback
    throw err
  }
}

/**
 * Stat-validated in-memory JSON cache (mtimeMs + size + inode).
 * Always returns a structuredClone so callers can safely mutate without poisoning the cache.
 */
export async function readJsonCached<T>(file: string, fallback: T): Promise<T> {
  try {
    const stat = await fs.stat(file)
    const hit = jsonCache.get(file)
    if (hit && hit.mtimeMs === stat.mtimeMs && hit.size === stat.size && hit.ino === stat.ino) {
      return structuredClone(hit.data) as T
    }
    const data = JSON.parse(await fs.readFile(file, 'utf8')) as T
    jsonCache.set(file, { mtimeMs: stat.mtimeMs, size: stat.size, ino: stat.ino, data })
    return structuredClone(data)
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      jsonCache.delete(file)
      return fallback
    }
    throw err
  }
}

export async function writeJsonAtomic(file: string, value: unknown): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`
  await fs.writeFile(tmp, JSON.stringify(value, null, 2), 'utf8')
  await fs.rename(tmp, file)
  jsonCache.delete(file)
}

export async function appendJsonl(file: string, value: unknown): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true })
  await fs.appendFile(file, JSON.stringify(value) + '\n', 'utf8')
}

export async function writeJsonlAtomic(file: string, items: unknown[]): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`
  const body = items.length > 0 ? items.map((item) => JSON.stringify(item)).join('\n') + '\n' : ''
  await fs.writeFile(tmp, body, 'utf8')
  await fs.rename(tmp, file)
}

export async function readJsonl<T>(file: string): Promise<T[]> {
  try {
    const raw = await fs.readFile(file, 'utf8')
    return raw.split('\n').filter(Boolean).map((line) => JSON.parse(line) as T)
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw err
  }
}

const chains = new Map<string, Promise<unknown>>()

export function withLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const prev = chains.get(key) ?? Promise.resolve()
  const run = prev.then(fn, fn)
  chains.set(key, run.catch(() => {}))
  return run
}
