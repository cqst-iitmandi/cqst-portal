/**
 * Profile-photo rules shared by the browser form and the server action.
 *
 * This module is deliberately pure: it reads no environment, holds no storage
 * client and never guesses at a signed URL. The caller passes the Supabase URL
 * and the stored `profiles.avatar_path`, so the same helpers work in a Server
 * Component, a Client Component and a test.
 *
 * The limits mirror the `avatars` bucket in `supabase/migrations/0006_storage.sql`:
 * 2 MB, JPEG or PNG, objects under the owner's uid prefix. The bucket policy
 * stays the authority; these checks exist so a person gets a useful message
 * before a 2 MB request is uploaded and rejected.
 */

/** Public storage bucket configured in migration 0006. */
export const AVATAR_BUCKET = 'avatars'

/** Same ceiling as the bucket, so the client and storage cannot disagree. */
export const AVATAR_MAX_BYTES = 2 * 1024 * 1024

/** Types this portal accepts for a profile photo (onboarding uses the same set). */
export type AvatarMime = 'image/jpeg' | 'image/png'

export const AVATAR_MIME_EXTENSION: Readonly<Record<AvatarMime, string>> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
}

/** `accept` attribute for the file input. */
export const AVATAR_ACCEPT = 'image/jpeg,image/png'

const AVATAR_MIMES: ReadonlySet<string> = new Set(Object.keys(AVATAR_MIME_EXTENSION))

/**
 * Magic-byte check. A browser-supplied MIME or a file extension is not evidence
 * of type, so the server reads the first bytes of the upload instead.
 */
export function sniffAvatarMime(bytes: Uint8Array): AvatarMime | null {
  if (
    bytes.length >= 3 &&
    bytes[0] === 0xff &&
    bytes[1] === 0xd8 &&
    bytes[2] === 0xff
  ) {
    return 'image/jpeg'
  }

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

  return null
}

/** True when `file` is one of the accepted photo types. */
export function isAvatarMime(value: string): value is AvatarMime {
  return AVATAR_MIMES.has(value)
}

/**
 * Public URL for a stored avatar path, or `undefined` when either half is
 * missing. `avatar_path` is stored without a leading slash (`uid/file.jpg`).
 */
export function avatarPublicUrl(
  supabaseUrl: string | null | undefined,
  path: string | null | undefined,
): string | undefined {
  const base = supabaseUrl?.trim()
  const stored = path?.trim().replace(/^\/+/, '')
  if (!base || !stored) return undefined

  const encoded = stored.split('/').map(encodeURIComponent).join('/')
  return `${base.replace(/\/+$/, '')}/storage/v1/object/public/${AVATAR_BUCKET}/${encoded}`
}

/**
 * The storage policy only lets a person write inside `{uid}/`, so a replacement
 * may delete the old object only when it lives under the same prefix.
 */
export function isOwnAvatarPath(path: string, userId: string): boolean {
  const clean = path.trim().replace(/^\/+/, '')
  if (!clean || !userId) return false
  const [owner, ...rest] = clean.split('/')
  return owner === userId && rest.length > 0 && !rest.includes('..')
}

/** Storage object name for a new upload; a fresh name busts any cached image. */
export function newAvatarPath(
  userId: string,
  mime: AvatarMime,
  token: string,
): string {
  return `${userId}/avatar-${token}.${AVATAR_MIME_EXTENSION[mime]}`
}
