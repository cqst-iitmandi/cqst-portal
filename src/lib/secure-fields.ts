import 'server-only'

import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from 'node:crypto'

/**
 * Field-level encryption for personal and payment data.
 *
 * AES-256-GCM with a key derived from APP_SIGNING_SECRET. Ciphertext is stored
 * as `v1.<iv>.<tag>.<data>` in base64url, so a key rotation can be detected by
 * the version prefix and rows can be re-encrypted incrementally.
 *
 * These values must never be logged, placed in an email, or returned to a
 * browser in plaintext except on the owner's own profile screen.
 */

function key(): Buffer {
  const secret = process.env.APP_SIGNING_SECRET
  if (!secret) throw new Error('APP_SIGNING_SECRET is required for field encryption.')
  return scryptSync(secret, 'cqst-portal/fields/v1', 32)
}

export function encryptField(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null
  const trimmed = value.trim()
  if (trimmed.length === 0) return null

  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key(), iv)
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
    const decipher = createDecipheriv('aes-256-gcm', key(), Buffer.from(ivPart, 'base64url'))
    decipher.setAuthTag(Buffer.from(tagPart, 'base64url'))
    const plain = Buffer.concat([
      decipher.update(Buffer.from(dataPart, 'base64url')),
      decipher.final(),
    ])
    return plain.toString('utf8')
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
