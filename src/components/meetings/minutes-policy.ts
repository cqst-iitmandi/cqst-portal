/**
 * How a minutes correction is written.
 *
 * `meeting_minutes` is versioned (0059): one row per session and version, and a
 * correction never deletes or overwrites history. The database allows the
 * submitter to fix their own *pending* draft in place (0025), and that is the
 * right shape for a typo: two pending rows would compete for the same approval.
 *
 * Everything else is a new version — an approved or rejected record must keep
 * the words that were decided, and a convener or staff member correcting
 * someone else's minutes must be visible as the new author.
 *
 * Pure so the panel and the action agree on what the buttons do.
 */

export type MinutesRevisionMode = 'in-place' | 'new-version' | 'forbidden'

export type MinutesRevisionStatus = 'pending_approval' | 'approved' | 'rejected'

export interface MinutesRevisionFacts {
  status: MinutesRevisionStatus
  submittedBy: string
  /**
   * The viewer may decide this session's minutes: its convener, or
   * chair/office/super_admin (the same set `decideMinutesAction` accepts).
   */
  canManage: boolean
}

export function minutesRevisionMode(
  facts: MinutesRevisionFacts,
  viewerId: string,
): MinutesRevisionMode {
  if (facts.submittedBy === viewerId) {
    // A pending draft is fixed in place; a rejected one comes back to its author
    // as a fresh version rather than reopening the refused record.
    return facts.status === 'pending_approval' ? 'in-place' : 'new-version'
  }
  if (facts.canManage) return 'new-version'
  return 'forbidden'
}
