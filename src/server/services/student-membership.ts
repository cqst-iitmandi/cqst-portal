/**
 * Org-membership windows for dated MTP/internship assignments.
 *
 * A membership is per (org, person), not per assignment, so writing one row's
 * dates onto it was wrong in both directions (audit 04 M1/M2):
 *
 *   - an internal internship on a PhD student shortened the programme
 *     membership that the internship did not create;
 *   - ending one of two live assignments closed the membership while the other
 *     one was still live.
 *
 * These pure rules keep the server action and the 0065 trigger describing the
 * same window: an assignment only ever extends, and a close recomputes from
 * every remaining live assignment. A person with a live programme/staff role is
 * handled by the caller (and the trigger) and never reaches these functions.
 */

/** Plain inclusive ISO days (`YYYY-MM-DD`), the shape every date column uses. */
export interface MembershipWindow {
  effectiveFrom: string
  effectiveTo: string | null
}

export interface AssignmentWindowRow {
  id: string
  startsOn: string
  endsOn: string | null
}

export interface LiveAssignmentWindow {
  hasLive: boolean
  openEnded: boolean
  latestEnd: string | null
}

/** The latest end among live assignments; an open-ended row wins over a date. */
export function summariseLiveAssignments(
  rows: readonly AssignmentWindowRow[],
  today: string,
  excludeId?: string,
): LiveAssignmentWindow {
  let hasLive = false
  let openEnded = false
  let latestEnd: string | null = null

  for (const row of rows) {
    if (row.id === excludeId) continue
    if (row.endsOn !== null && row.endsOn < today) continue
    hasLive = true
    if (row.endsOn === null) {
      openEnded = true
      continue
    }
    if (latestEnd === null || row.endsOn > latestEnd) latestEnd = row.endsOn
  }

  return { hasLive, openEnded, latestEnd: openEnded ? null : latestEnd }
}

/**
 * Creating or extending an assignment: the membership never moves backwards.
 * A `null` existing end is open-ended, so a dated assignment tightens it to the
 * assignment end rather than making it infinite.
 */
export function extendMembershipWindow(input: {
  existingFrom: string | null
  existingTo: string | null
  startsOn: string
  endsOn: string | null
}): MembershipWindow {
  const effectiveFrom =
    input.existingFrom !== null && input.existingFrom < input.startsOn
      ? input.existingFrom
      : input.startsOn

  let effectiveTo: string | null
  if (input.endsOn === null) {
    effectiveTo = null
  } else if (input.existingTo === null) {
    effectiveTo = input.endsOn
  } else {
    effectiveTo = input.existingTo > input.endsOn ? input.existingTo : input.endsOn
  }

  return { effectiveFrom, effectiveTo }
}

/**
 * Closing or cancelling an assignment: the membership tracks whatever is still
 * live. No live assignment closes it today; one open-ended live assignment keeps
 * it open; otherwise it ends at the latest remaining assignment end.
 */
export function endMembershipWindow(input: {
  existingFrom: string | null
  live: LiveAssignmentWindow
  today: string
}): MembershipWindow {
  const effectiveTo = !input.live.hasLive
    ? input.today
    : input.live.openEnded
      ? null
      : input.live.latestEnd

  return {
    effectiveFrom: input.existingFrom ?? input.today,
    effectiveTo,
  }
}
