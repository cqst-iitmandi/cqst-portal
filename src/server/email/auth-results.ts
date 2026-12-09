/**
 * Parser for the `Authentication-Results` header.
 *
 * The header is attacker-influenced text: anyone can write one. It is only
 * meaningful when the receiving MTA prepended it, which is why the inbound
 * pipeline stores the whole header and treats the signed action token — not
 * these values — as authority for a decision (PLAN §4.1.4, §5.4).
 *
 * Kept in its own dependency-free module so tests can import it without
 * pulling in `server-only`, nodemailer or imapflow.
 */

export interface ParsedAuthenticationResults {
  spf?: string
  dkim?: string
  dmarc?: string
}

/**
 * Matches `method=result` pairs. Results are RFC 8601 keywords such as
 * `pass`, `fail`, `softfail`, `neutral`, `none`, `temperror`.
 */
const METHOD_RESULT = /\b(spf|dkim|dmarc)\s*=\s*([a-zA-Z][a-zA-Z0-9_-]*)/gi

export function parseAuthenticationResults(header: string): ParsedAuthenticationResults {
  const result: ParsedAuthenticationResults = {}
  if (!header) return result

  for (const match of header.matchAll(METHOD_RESULT)) {
    const method = match[1]?.toLowerCase()
    const value = match[2]?.toLowerCase()
    if (!method || !value) continue
    if (method !== 'spf' && method !== 'dkim' && method !== 'dmarc') continue

    const current = result[method]
    // A message can carry several DKIM signatures (e.g. one broken forwarder
    // and one valid signer). A single `pass` is the meaningful signal, so it
    // wins over a failure that appears earlier or later in the header.
    if (current === undefined || (current !== 'pass' && value === 'pass')) {
      result[method] = value
    }
  }

  return result
}
