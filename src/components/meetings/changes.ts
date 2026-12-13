/**
 * What actually changed in a meeting edit.
 *
 * The update action mails the guest list, so it has to know which fields moved
 * without re-reading the row after the commit. Keeping the comparison in a pure
 * function means the rule can be tested and the mail can never claim a change
 * that did not happen.
 *
 * An agenda-only edit is a change, but not a *material* one: nobody needs a
 * "meeting updated" mail because a paragraph was reworded. Time, room, title or
 * join link moving is material, because people plan around those.
 */

export type MeetingChangeKind = 'title' | 'time' | 'room' | 'link' | 'agenda'

export interface MeetingSnapshot {
  title: string
  agenda: string | null
  /** ISO instants. */
  startsAt: string
  endsAt: string
  roomId: string | null
  joinUrl: string | null
}

function sameText(a: string | null, b: string | null): boolean {
  return (a ?? '').trim() === (b ?? '').trim()
}

function sameInstant(a: string, b: string): boolean {
  const left = Date.parse(a)
  const right = Date.parse(b)
  if (Number.isNaN(left) || Number.isNaN(right)) return a === b
  return left === right
}

export function meetingChangeKinds(
  before: MeetingSnapshot,
  after: MeetingSnapshot,
): MeetingChangeKind[] {
  const kinds: MeetingChangeKind[] = []

  if (!sameText(before.title, after.title)) kinds.push('title')
  if (!sameInstant(before.startsAt, after.startsAt)) kinds.push('time')
  if (!sameInstant(before.endsAt, after.endsAt) && !kinds.includes('time')) {
    kinds.push('time')
  }
  if (before.roomId !== after.roomId) kinds.push('room')
  if (!sameText(before.joinUrl, after.joinUrl)) kinds.push('link')
  if (!sameText(before.agenda, after.agenda)) kinds.push('agenda')

  return kinds
}

/** Changes a guest must hear about. Agenda wording is deliberately excluded. */
export function hasMaterialMeetingChange(
  kinds: ReadonlyArray<MeetingChangeKind>,
): boolean {
  return kinds.some((kind) => kind !== 'agenda')
}
