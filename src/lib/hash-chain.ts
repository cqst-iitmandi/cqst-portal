/**
 * Hash chain for append-only evidence rows (decisions, audit entries, stored
 * email).
 *
 * Every record stores `prevHash` (the hash of the row before it, or `null` for
 * the first row) and its own `hash = sha256(prevHash || canonical(record))`.
 * Because each hash includes its predecessor, editing, deleting or reordering
 * any row in the middle changes every hash downstream. A verifier that
 * recomputes hashes from the stored records therefore finds the *first*
 * altered row, and an attacker who edits history must rewrite the entire tail
 * and still cannot produce a hash that matches a hash printed or exported
 * earlier (PLAN §4.1.6, §4.2.3).
 */
import { hashChain } from '@/lib/crypto'

export interface ChainRecord {
  prevHash: string | null
  hash: string
}

/**
 * Compute the hash a record should carry, given the previous record's hash and
 * the record's own content.
 */
export function nextChainHash(
  prevHash: string | null,
  entity: Record<string, unknown>,
): string {
  return hashChain(prevHash, entity)
}

/**
 * Verify the linkage of a stored chain.
 *
 * This checks structure only (no entity replay): the first record must start
 * at `null`, and every later record must point at its predecessor's hash. To
 * prove the *content* is untouched as well, recompute each hash with
 * `nextChainHash` from the persisted entity and compare. A broken link is
 * reported at the index where the mismatch appears.
 */
export function verifyChain(records: Array<{ hash: string; prevHash: string | null }>): {
  ok: boolean
  brokenAt?: number
} {
  let previous: string | null = null
  for (let index = 0; index < records.length; index++) {
    const record = records[index]
    if (!record) return { ok: false, brokenAt: index }
    if (record.prevHash !== previous) return { ok: false, brokenAt: index }
    previous = record.hash
  }
  return { ok: true }
}
