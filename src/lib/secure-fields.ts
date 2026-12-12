import 'server-only'

import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from 'node:crypto'

/**
 * Field-level encryption for personal and payment data.
 *
 * AES-256-GCM with a key derived from FIELD_ENCRYPTION_KEY. Ciphertext is
 * stored as `v1.<iv>.<tag>.<data>` in base64url, so a key rotation can be
 * detected by the version prefix and rows re-encrypted incrementally.
 *
 * The old implementation derived this key from APP_SIGNING_SECRET, which tied
 * payment data to the token-signing key: rotating the signing secret silently
 * destroyed every encrypted field. Dedicated key first, signing secret only as
 * a legacy fallback so existing rows stay readable.
 *
 * These values must never be logged, placed in an email, or returned to a
 * browser in plaintext except on the owner's own profile screen.
 */

function keySecrets(): string[] {
  const candidates = [
    process.env.FIELD_ENCRYPTION_KEY,
    process.env.FIELD_ENCRYPTION_KEY_PREVIOUS,
    process.env.APP_SIGNING_SECRET,
  ]
    .map((value) => value?.trim())
    .filter((value): value is string => Boolean(value && value.length > 0))

  if (candidates.length === 0) {
    throw new Error(
      'FIELD_ENCRYPTION_KEY (or APP_SIGNING_SECRET) is required for field encryption.',
    )
  }

  return [...new Set(candidates)]
}

function key(secret: string): Buffer {
  return scryptSync(secret, 'cqst-portal/fields/v1', 32)
}

export function encryptField(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null
  const trimmed = value.trim()
  if (trimmed.length === 0) return null

  const iv = randomBytes(12)
  const primary = keySecrets()[0]
  if (!primary) throw new Error('No field-encryption key is configured.')
  const cipher = createCipheriv('aes-256-gcm', key(primary), iv)
  const ciphertext = Buffer.concat([cipher.update(trimmed, 'utf8'), cipher.final()])
  const tag = cipher.getAuthTag()

  return `v1.${iv.toString('base64url')}.${tag.toString('base64url')}.${ciphertext.toString('base64url')}`
}

export function decryptField(value: string | null | undefined): string | null {
  if (!value) return null

  const parts = value.split('.')
  if (parts.length !== 4 || parts[0] !== 'v1') return null

  const [, ivPart, tagPart, dataPart] = parts
  if (!ivPart || !tagPart || !dataPart) return null

  try {
    const iv = Buffer.from(ivPart, 'base64url')
    const tag = Buffer.from(tagPart, 'base64url')
    const payload = Buffer.from(dataPart, 'base64url')

    // Try the current key, then the previous/legacy key. A successful decrypt
    // on an older key is reported by re-encrypting on the next write.
    for (const secret of keySecrets()) {
      try {
        const decipher = createDecipheriv('aes-256-gcm', key(secret), iv)
        decipher.setAuthTag(tag)
        const plain = Buffer.concat([decipher.update(payload), decipher.final()])
        return plain.toString('utf8')
      } catch {
        // Wrong key for this row; try the next one.
      }
    }
    return null
  } catch {
    return null
  }
}

/** Last four characters, for a "verified" hint without exposing the value. */
export function maskSecret(value: string | null | undefined, visible = 4): string | null {
  const plain = decryptField(value) ?? (value && !value.startsWith('v1.') ? value : null)
  if (!plain) return null
  const tail = plain.slice(-visible)
  return `•••• ${tail}`
}

export function isEncrypted(value: string | null | undefined): boolean {
  return Boolean(value && value.startsWith('v1.'))
}
