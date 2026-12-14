import 'server-only'

import { randomBytes } from 'node:crypto'

/**
 * A one-time credential for a newly created account.
 *
 * 16 random characters in four groups plus a fixed symbol, which satisfies the
 * GoTrue password policy and is easy to read from an email. It is emailed once
 * and never stored in clear text; the person should change it after signing in.
 */
export function generateTemporaryPassword(): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789'
  const bytes = randomBytes(16)
  let body = ''
  for (const byte of bytes) body += alphabet[byte % alphabet.length]
  return `${body.slice(0, 4)}-${body.slice(4, 8)}-${body.slice(8, 12)}-${body.slice(12, 16)}!`
}
