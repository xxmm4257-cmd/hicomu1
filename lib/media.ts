import { promises as fs } from 'node:fs'
import path from 'node:path'
import { appendCommunityAudit } from './audit'
import { getSpaceById } from './communities'
import { id } from './ids'
import { p } from './paths'
import { recordMediaAsset } from './sqlite'
import { withLock } from './store'

// Raster images only. SVG is deliberately not in this set: it can carry script and would
// be served from our own origin.
const ALLOWED_IMAGES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif'])
// Music uploads share the space media directory (and its access checks) but get their
// own type set and a larger ceiling.
const ALLOWED_AUDIO = new Set(['audio/mpeg', 'audio/mp4', 'audio/ogg', 'audio/wav', 'audio/flac'])
// PDF documents share the same space media directory, quota and access checks.
const ALLOWED_DOCS = new Set(['application/pdf'])
const ALLOWED = new Set([...ALLOWED_IMAGES, ...ALLOWED_AUDIO, ...ALLOWED_DOCS])
const MAX_BYTES = 6 * 1024 * 1024
const MAX_AUDIO_BYTES = 20 * 1024 * 1024
const MAX_DOC_BYTES = 30 * 1024 * 1024
const COMMUNITY_QUOTA_BYTES = 200 * 1024 * 1024

const EXT: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'audio/mpeg': 'mp3',
  'audio/mp4': 'm4a',
  'audio/ogg': 'ogg',
  'audio/wav': 'wav',
  'audio/flac': 'flac',
  'application/pdf': 'pdf',
}

const MIME_BY_EXT: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  mp3: 'audio/mpeg',
  m4a: 'audio/mp4',
  ogg: 'audio/ogg',
  wav: 'audio/wav',
  flac: 'audio/flac',
  pdf: 'application/pdf',
}

// Browsers label the same container with several MIME spellings; normalise before the
// magic-byte comparison so a `.m4a` declared `audio/x-m4a` is not rejected.
function canonicalMime(value: string): string | null {
  const mime = value.toLowerCase()
  if (mime === 'audio/mp3' || mime === 'audio/mpeg') return 'audio/mpeg'
  if (mime === 'audio/x-m4a' || mime === 'audio/m4a' || mime === 'audio/mp4' || mime === 'audio/x-mp4') {
    return 'audio/mp4'
  }
  if (mime === 'audio/ogg' || mime === 'application/ogg') return 'audio/ogg'
  if (mime === 'audio/x-wav' || mime === 'audio/wave' || mime === 'audio/wav') return 'audio/wav'
  if (mime === 'audio/flac' || mime === 'audio/x-flac') return 'audio/flac'
  if (mime === 'application/pdf' || mime === 'application/x-pdf') return 'application/pdf'
  return ALLOWED_IMAGES.has(mime) ? mime : null
}

// Filenames we hand out are `<uuid>.<ext>`; anything else never touches the filesystem.
const FILE_RE = /^[a-f0-9-]+\.(png|jpg|webp|gif|mp3|m4a|ogg|wav|flac|pdf)$/i
const COMMUNITY_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export const MEDIA_MAX_BYTES = MAX_BYTES
export const COMMUNITY_MEDIA_QUOTA_BYTES = COMMUNITY_QUOTA_BYTES

/**
 * Magic-byte table. The declared MIME is only trusted after the bytes agree with it,
 * so a renamed `.html`/`.svg` cannot be stored and served as an image.
 */
function sniff(bytes: Buffer): string | null {
  // Full 8-byte PNG signature: checking only the 4-byte magic prefix would let a file
  // that begins `89 50 4E 47` and continues as HTML slip through.
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return 'image/png'
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg'
  }
  if (
    bytes.length >= 12 &&
    bytes.toString('ascii', 0, 4) === 'RIFF' &&
    bytes.toString('ascii', 8, 12) === 'WEBP'
  ) {
    return 'image/webp'
  }
  // Only the two real GIF versions; a bare `GIF` prefix is not a GIF header.
  if (bytes.length >= 6) {
    const header = bytes.toString('ascii', 0, 6)
    if (header === 'GIF87a' || header === 'GIF89a') return 'image/gif'
  }

  // Audio containers. The declared MIME still has to canonicalise to the sniffed one.
  if (bytes.length >= 3 && bytes.toString('ascii', 0, 3) === 'ID3') return 'audio/mpeg'
  if (bytes.length >= 2 && bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0) return 'audio/mpeg'
  if (bytes.length >= 8 && bytes.toString('ascii', 4, 8) === 'ftyp') return 'audio/mp4'
  if (bytes.length >= 4 && bytes.toString('ascii', 0, 4) === 'OggS') return 'audio/ogg'
  if (
    bytes.length >= 12 &&
    bytes.toString('ascii', 0, 4) === 'RIFF' &&
    bytes.toString('ascii', 8, 12) === 'WAVE'
  ) {
    return 'audio/wav'
  }
  if (bytes.length >= 4 && bytes.toString('ascii', 0, 4) === 'fLaC') return 'audio/flac'
  if (bytes.length >= 5 && bytes.toString('ascii', 0, 5) === '%PDF-') return 'application/pdf'
  return null
}

async function dirSize(dir: string): Promise<number> {
  try {
    const entries = await fs.readdir(dir, { withFileTypes: true })
    let total = 0
    for (const entry of entries) {
      if (entry.isFile()) total += (await fs.stat(path.join(dir, entry.name))).size
    }
    return total
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 0
    throw error
  }
}

/** DM media lives under one directory per thread; the same 200MB ceiling as a community. */
const DM_THREAD_QUOTA_BYTES = 200 * 1024 * 1024
const THREAD_ID_RE = /^[a-f0-9]{32}$/i

/**
 * Validate and store one raster image in `dir`, enforcing the directory quota.
 *
 * The quota check and the write share one lock: two concurrent uploads must not both
 * pass the check and then overshoot the total. `quotaError` is the caller's error code
 * (`community_quota` / `media_quota`) so the API layer can map it to the right status.
 */
async function writeImage(
  dir: string,
  quota: number,
  quotaError: string,
  bytes: Buffer,
  mime: string,
): Promise<string> {
  const canonical = canonicalMime(mime)
  if (!canonical || !ALLOWED.has(canonical)) throw new Error('unsupported_media')
  const maxBytes = ALLOWED_DOCS.has(canonical)
    ? MAX_DOC_BYTES
    : ALLOWED_AUDIO.has(canonical)
      ? MAX_AUDIO_BYTES
      : MAX_BYTES
  if (bytes.length > maxBytes) throw new Error('media_too_large')
  if (sniff(bytes) !== canonical) throw new Error('unsupported_media')

  return withLock(dir, async () => {
    const used = await dirSize(dir)
    if (used + bytes.length > quota) throw new Error(quotaError)
    const name = `${id()}.${EXT[canonical]}`
    await fs.mkdir(dir, { recursive: true })
    await fs.writeFile(path.join(/*turbopackIgnore: true*/ dir, name), bytes)
    return name
  })
}

export async function saveMedia(input: {
  spaceId: string
  uploader: string
  bytes: Buffer
  mime: string
}): Promise<{ url: string; bytes: number }> {
  // Media belongs to a Space, not specifically to a community: homes use the same
  // directory, quota and URL shape.
  const space = await getSpaceById(input.spaceId)
  if (!space || space.hiddenAt) throw new Error('unknown_community')

  const file = await writeImage(
    p.spaceMedia(input.spaceId),
    COMMUNITY_QUOTA_BYTES,
    'community_quota',
    input.bytes,
    input.mime,
  )

  // Audit failure must not fail the upload: the file is already on disk and counts toward
  // quota, so reporting an error here would make the caller think nothing was stored and
  // invite a retry that double-counts. We deliberately do not roll the file back — an
  // orphaned-but-recorded file is worse than a missing audit row, and the file's existence
  // is the source of truth for quota.
  try {
    recordMediaAsset({
      spaceId: input.spaceId,
      filename: file,
      sizeBytes: input.bytes.length,
      spaceMeta: {
        kind: space.kind,
        slug: space.slug,
        name: space.name,
        visibility: space.visibility,
        createdAt: space.createdAt,
      },
    })
  } catch (error) {
    console.warn('[media] sqlite index write failed:', error)
  }

  try {
    await appendCommunityAudit(input.spaceId, {
      actor: input.uploader,
      action: 'media.upload',
      targetType: 'media',
      targetId: file,
      meta: { mime: input.mime, bytes: input.bytes.length },
    })
  } catch (error) {
    console.warn('[media] upload audit failed:', error)
  }

  return { url: `/api/media/${input.spaceId}/${file}`, bytes: input.bytes.length }
}

/**
 * Store one image for a DM thread. The API layer is responsible for checking that the
 * uploader is a participant; this only owns validation, quota and the write.
 */
export async function saveDMMedia(input: {
  threadId: string
  bytes: Buffer
  mime: string
}): Promise<{ url: string; bytes: number }> {
  if (!THREAD_ID_RE.test(input.threadId)) throw new Error('not_found')
  const file = await writeImage(
    p.dmMedia(input.threadId),
    DM_THREAD_QUOTA_BYTES,
    'media_quota',
    input.bytes,
    input.mime,
  )
  return { url: `/api/dm-media/${input.threadId}/${file}`, bytes: input.bytes.length }
}

/** Resolve one media filename inside `dir`, refusing anything that could escape it. */
function mediaPathFor(dir: string, file: string): { full: string; mime: string } {
  if (!FILE_RE.test(file)) throw new Error('not_found')
  const ext = file.slice(file.lastIndexOf('.') + 1).toLowerCase()
  const mime = MIME_BY_EXT[ext]
  if (!mime) throw new Error('not_found')

  const full = path.join(dir, file)
  // The filename regex already rules out separators; the dirname check is a second lock
  // so the path can never escape the media directory.
  if (path.dirname(full) !== path.dirname(path.join(dir, 'x'))) throw new Error('not_found')
  return { full, mime }
}

/** Read one file from a media directory, refusing anything that could escape it. */
async function readImageAt(dir: string, file: string): Promise<{ bytes: Buffer; mime: string }> {
  const { full, mime } = mediaPathFor(dir, file)
  try {
    const bytes = await fs.readFile(full)
    return { bytes, mime }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ENOENT' || code === 'EISDIR') throw new Error('not_found')
    throw error
  }
}

export async function readMedia(spaceId: string, file: string): Promise<{ bytes: Buffer; mime: string }> {
  if (!COMMUNITY_ID_RE.test(spaceId)) throw new Error('not_found')
  return readImageAt(p.spaceMedia(spaceId), file)
}

/** Size + MIME for a media file, used by the HTTP range path (audio seeking). */
export async function mediaInfo(spaceId: string, file: string): Promise<{ size: number; mime: string }> {
  if (!COMMUNITY_ID_RE.test(spaceId)) throw new Error('not_found')
  const { full, mime } = mediaPathFor(p.spaceMedia(spaceId), file)
  try {
    const stat = await fs.stat(full)
    if (!stat.isFile()) throw new Error('not_found')
    return { size: stat.size, mime }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ENOENT' || code === 'EISDIR') throw new Error('not_found')
    throw error
  }
}

/** Read a byte range without loading a 20MB track into memory for every seek. */
export async function readMediaSlice(
  spaceId: string,
  file: string,
  start: number,
  length: number,
): Promise<Buffer> {
  if (!COMMUNITY_ID_RE.test(spaceId)) throw new Error('not_found')
  const { full } = mediaPathFor(p.spaceMedia(spaceId), file)
  let handle: Awaited<ReturnType<typeof fs.open>> | null = null
  try {
    handle = await fs.open(full, 'r')
    const buffer = Buffer.alloc(length)
    const { bytesRead } = await handle.read(buffer, 0, length, start)
    return buffer.subarray(0, bytesRead)
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ENOENT' || code === 'EISDIR') throw new Error('not_found')
    throw error
  } finally {
    await handle?.close()
  }
}

/**
 * Copy one of a space's images into another space. Personal-asset moves need their own
 * bytes: a URL that points at the source space is unreadable to the destination's
 * viewers, and the source may later be deleted.
 */
export async function copyMediaToSpace(input: {
  fromSpaceId: string
  toSpaceId: string
  uploader: string
  url: string
}): Promise<string> {
  const match = /^\/api\/media\/([^/]+)\/([^/]+)$/.exec(input.url)
  if (
    !match ||
    match[1].toLowerCase() !== input.fromSpaceId.toLowerCase() ||
    !COMMUNITY_ID_RE.test(input.fromSpaceId)
  ) {
    throw new Error('invalid_media')
  }
  const media = await readMedia(input.fromSpaceId, match[2])
  const saved = await saveMedia({
    spaceId: input.toSpaceId,
    uploader: input.uploader,
    bytes: media.bytes,
    mime: media.mime,
  })
  return saved.url
}

export async function readDMMedia(threadId: string, file: string): Promise<{ bytes: Buffer; mime: string }> {
  if (!THREAD_ID_RE.test(threadId)) throw new Error('not_found')
  return readImageAt(p.dmMedia(threadId), file)
}

/** Global profile avatars: one directory, shared by every surface. */
const AVATAR_QUOTA_BYTES = 1024 * 1024 * 1024

export async function saveAvatar(input: {
  bytes: Buffer
  mime: string
}): Promise<{ url: string; bytes: number }> {
  // Avatars are visibly public across the app; the client compresses to ~256KB, the
  // server's 6MB fuse is only a backstop.
  const file = await writeImage(p.avatars(), AVATAR_QUOTA_BYTES, 'avatar_quota', input.bytes, input.mime)
  return { url: `/api/avatars/${file}`, bytes: input.bytes.length }
}

export async function readAvatar(file: string): Promise<{ bytes: Buffer; mime: string }> {
  return readImageAt(p.avatars(), file)
}
