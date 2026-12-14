import { describe, expect, it } from 'vitest'

import {
  AVATAR_BUCKET,
  AVATAR_MAX_BYTES,
  avatarPublicUrl,
  isOwnAvatarPath,
  newAvatarPath,
  sniffAvatarMime,
} from '@/lib/avatar'

/**
 * Profile-photo rules. The bucket policy is the authority; these helpers only
 * make the same limits legible to the form and to the server action, so a
 * mismatch here would either reject a legal 2 MB photo or accept a file the
 * bucket refuses.
 */

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46])
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00])
const PDF = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37])

const USER_ID = '11111111-2222-3333-4444-555555555555'

describe('sniffAvatarMime', () => {
  it('recognises a JPEG by its magic bytes', () => {
    expect(sniffAvatarMime(JPEG)).toBe('image/jpeg')
  })

  it('recognises a PNG by its full signature', () => {
    expect(sniffAvatarMime(PNG)).toBe('image/png')
  })

  it('rejects a PDF, a truncated PNG header and unrelated bytes', () => {
    expect(sniffAvatarMime(PDF)).toBeNull()
    expect(sniffAvatarMime(new Uint8Array([0x89, 0x50, 0x4e, 0x47]))).toBeNull()
    expect(sniffAvatarMime(new Uint8Array())).toBeNull()
    expect(sniffAvatarMime(new Uint8Array([0x00, 0x01, 0x02, 0x03]))).toBeNull()
  })
})

describe('avatar limits', () => {
  it('matches the 2 MB bucket and the public avatars bucket', () => {
    expect(AVATAR_BUCKET).toBe('avatars')
    expect(AVATAR_MAX_BYTES).toBe(2 * 1024 * 1024)
  })
})

describe('avatarPublicUrl', () => {
  it('builds the public object URL for a stored path', () => {
    expect(avatarPublicUrl('https://xyz.supabase.co', `${USER_ID}/avatar-a.jpg`)).toBe(
      `https://xyz.supabase.co/storage/v1/object/public/avatars/${USER_ID}/avatar-a.jpg`,
    )
  })

  it('tolerates a trailing slash on the base and a leading slash on the path', () => {
    expect(avatarPublicUrl('https://xyz.supabase.co/', '/uid/avatar-a.png')).toBe(
      'https://xyz.supabase.co/storage/v1/object/public/avatars/uid/avatar-a.png',
    )
  })

  it('encodes each path segment but keeps the separators', () => {
    expect(avatarPublicUrl('https://xyz.supabase.co', 'uid/avatar one.png')).toBe(
      'https://xyz.supabase.co/storage/v1/object/public/avatars/uid/avatar%20one.png',
    )
  })

  it('returns undefined when either half is missing', () => {
    expect(avatarPublicUrl(undefined, 'uid/a.jpg')).toBeUndefined()
    expect(avatarPublicUrl('', 'uid/a.jpg')).toBeUndefined()
    expect(avatarPublicUrl('https://xyz.supabase.co', null)).toBeUndefined()
    expect(avatarPublicUrl('https://xyz.supabase.co', '   ')).toBeUndefined()
  })
})

describe('isOwnAvatarPath', () => {
  it('accepts a file inside the owner prefix', () => {
    expect(isOwnAvatarPath(`${USER_ID}/avatar-a.jpg`, USER_ID)).toBe(true)
    expect(isOwnAvatarPath(`/${USER_ID}/avatar-a.jpg`, USER_ID)).toBe(true)
  })

  it('refuses another uid, a bare uid and a traversal', () => {
    expect(isOwnAvatarPath('aaaaaaaa-bbbb/avatar-a.jpg', USER_ID)).toBe(false)
    expect(isOwnAvatarPath(`${USER_ID}/../other/avatar-a.jpg`, USER_ID)).toBe(false)
    expect(isOwnAvatarPath(USER_ID, USER_ID)).toBe(false)
    expect(isOwnAvatarPath('', USER_ID)).toBe(false)
  })
})

describe('newAvatarPath', () => {
  it('puts the object under the owner prefix with the type extension', () => {
    expect(newAvatarPath(USER_ID, 'image/jpeg', 'token')).toBe(
      `${USER_ID}/avatar-token.jpg`,
    )
    expect(newAvatarPath(USER_ID, 'image/png', 'token')).toBe(
      `${USER_ID}/avatar-token.png`,
    )
  })
})
