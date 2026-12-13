import { eventKindLabel } from '@/components/events/copy'
import { requestCategoryLabel } from '@/components/requests/copy'
import type {
  AcademicCalendarItemRow,
  ClaimCycleRow,
  EventRow,
  HallBookingDirectoryRow,
  MeetingRow,
  OfficeRequestRow,
  ReviewCycleRow,
  RoomBlockRow,
  WorkspaceTaskRow,
} from '@/types/database'

import {
  ACADEMIC_TYPE_LABELS,
  taskCategoryLabel,
  taskPriorityLabel,
} from './copy'
import { dateKeyMs, istDateKey } from './format'
import type { CalendarItem } from './types'

/**
 * Row -> calendar item, with the visibility decisions that the database's RLS
 * cannot make for the screen.
 *
 * RLS answers "may this user select these rows?" — not "is this deadline for
 * them?". Academic items target a group or a set of roles, and office staff may
 * see every workspace task while a scholar must not. Those choices are pure
 * functions here so a unit test can assert them without a database.
 */

export interface CalendarViewer {
  id: string
  roles: ReadonlyArray<string>
  /** Groups the viewer belongs to, and the ones they advise. */
  groupIds: ReadonlySet<string>
  /** Projects the viewer is an active member of, or leads. */
  projectIds: ReadonlySet<string>
}

export type CalendarEventRow = Pick<
  EventRow,
  'id' | 'slug' | 'title' | 'kind' | 'starts_at' | 'ends_at' | 'all_day' | 'location'
>

export type CalendarMeetingRow = Pick<MeetingRow, 'id' | 'title' | 'starts_at' | 'ends_at'>

/** IST midnight for a `YYYY-MM-DD` key, so an all-day item has a real instant. */
function dateOnlyInstant(key: string): string {
  return new Date(dateKeyMs(key)).toISOString()
}

export function eventToItem(row: CalendarEventRow): CalendarItem {
  const startKey = istDateKey(row.starts_at)
  const endKey = row.all_day && row.ends_at ? istDateKey(row.ends_at) : null

  return {
    id: row.id,
    source: 'event',
    title: row.title,
    startsAt: row.starts_at,
    endsAt: row.all_day ? null : row.ends_at,
    allDay: row.all_day,
    endsOnKey: endKey && endKey > startKey ? endKey : null,
    href: `/calendar/${row.slug}`,
    detail: [eventKindLabel(row.kind), row.location].filter(Boolean).join(' · ') || null,
    private: false,
  }
}

/**
 * A draft event is only ever shown to the person who wrote it, and it must not
 * look like a live entry: different source, dashed block and a "Draft" tag.
 */
export function eventDraftToItem(row: CalendarEventRow): CalendarItem {
  const item = eventToItem(row)

  return {
    ...item,
    source: 'event-draft',
    detail: ['Draft', eventKindLabel(row.kind), row.location].filter(Boolean).join(' · '),
    private: true,
  }
}

export function meetingToItem(
  row: CalendarMeetingRow,
  roomName: string | null,
  joinUrl: string | null,
): CalendarItem {
  return {
    id: row.id,
    source: 'meeting',
    title: row.title,
    startsAt: row.starts_at,
    endsAt: row.ends_at,
    allDay: false,
    endsOnKey: null,
    href: `/meetings/${row.id}`,
    detail: roomName ?? (joinUrl ? 'Online' : null),
    private: false,
  }
}

export type CalendarBookingRow = Pick<
  HallBookingDirectoryRow,
  'id' | 'requested_by' | 'title' | 'starts_at' | 'ends_at' | 'status'
>

/** The directory view's placeholder for a booking the viewer may not open. */
const MASKED_BOOKING_TITLE = 'Booked'

/** Roles whose members may read every booking in the org (mirrors 0043/0059). */
const BOOKING_READERS: readonly string[] = ['office', 'chair', 'super_admin']

/**
 * A hall booking on the timeline.
 *
 * `hall_booking_directory` already masks another member's title and reference
 * (0059), but the calendar must not rely on that alone: a masked row is also not
 * a record the viewer may open, so it links to the hall instead of a detail page
 * that would answer 404. The masked label is deliberately vague — that is the
 * point: the centre sees *that* the hall is busy, not *why*.
 */
export function bookingToItem(
  row: CalendarBookingRow,
  roomName: string | null,
  viewer: CalendarViewer,
): CalendarItem {
  const masked = row.title === MASKED_BOOKING_TITLE
  // Both signals must agree: the directory masks a row the viewer may not read,
  // so a masked row is not a record to link to even if the viewer's roles say
  // they usually may.
  const mayRead =
    !masked &&
    (row.requested_by === viewer.id ||
      BOOKING_READERS.some((role) => viewer.roles.includes(role)))

  const detail = [
    roomName ?? 'Room',
    row.status === 'requested' ? 'requested, awaiting the office' : null,
  ]
    .filter(Boolean)
    .join(' · ')

  return {
    id: row.id,
    source: 'booking',
    title: mayRead ? row.title : 'Hall booked',
    startsAt: row.starts_at,
    endsAt: row.ends_at,
    allDay: false,
    endsOnKey: null,
    href: mayRead ? `/bookings/${row.id}` : '/bookings',
    detail,
    private: false,
  }
}

export type CalendarRoomBlockRow = Pick<
  RoomBlockRow,
  'id' | 'room_id' | 'starts_at' | 'ends_at' | 'reason'
>

/**
 * A maintenance or institute hold. It is not a booking, so it gets its own
 * source and a "Blocked" tag rather than looking like something a member asked
 * for. The reason is already readable through `room_blocks_read` (0059), so
 * naming it leaks nothing new.
 */
export function hallBlockToItem(
  row: CalendarRoomBlockRow,
  roomName: string | null,
): CalendarItem {
  return {
    id: `block-${row.id}`,
    source: 'hall-blocked',
    title: `Hall blocked — ${roomName ?? 'a room'}`,
    startsAt: row.starts_at,
    endsAt: row.ends_at,
    allDay: false,
    endsOnKey: null,
    href: '/bookings',
    detail: row.reason,
    private: false,
  }
}

/**
 * Academic items are centre-wide only when they target neither a group nor a
 * role. A targeted item is for the people it names — the same rule the leave
 * bridge exemption and the notification mail use.
 */
export function isAcademicItemVisibleTo(
  row: Pick<AcademicCalendarItemRow, 'target_group_id' | 'target_roles'>,
  viewer: CalendarViewer,
): boolean {
  if (row.target_group_id) return viewer.groupIds.has(row.target_group_id)
  if (row.target_roles.length > 0) {
    return row.target_roles.some((role) => viewer.roles.includes(role))
  }
  return true
}

export function academicToItem(
  row: Pick<
    AcademicCalendarItemRow,
    'id' | 'item_type' | 'title' | 'starts_on' | 'ends_on'
  >,
): CalendarItem {
  const holiday = row.item_type === 'holiday'

  return {
    id: row.id,
    source: holiday ? 'holiday' : 'academic',
    title: row.title,
    startsAt: dateOnlyInstant(row.starts_on),
    endsAt: null,
    allDay: true,
    endsOnKey: row.ends_on > row.starts_on ? row.ends_on : null,
    href: '/calendar/academic',
    detail: ACADEMIC_TYPE_LABELS[row.item_type] ?? 'Academic calendar',
    private: false,
  }
}

/** Live requests only: a cancelled or rejected request has no commitment. */
const LIVE_REQUEST_STATUSES = ['open', 'under_review', 'approved'] as const

export function officeRequestToItem(
  row: Pick<OfficeRequestRow, 'id' | 'ref' | 'title' | 'category' | 'status' | 'needed_by'>,
): CalendarItem | null {
  if (!row.needed_by) return null
  if (!(LIVE_REQUEST_STATUSES as readonly string[]).includes(row.status)) return null

  return {
    id: row.id,
    source: 'office',
    title: row.title,
    startsAt: dateOnlyInstant(row.needed_by),
    endsAt: null,
    allDay: true,
    endsOnKey: null,
    href: `/requests/${row.id}`,
    detail: [`Office request · ${requestCategoryLabel(row.category)}`, row.ref]
      .filter(Boolean)
      .join(' · '),
    private: false,
  }
}

export type TaskSource = 'group' | 'personal'

/**
 * Personal means created by or assigned to the viewer and not shared with a
 * group or project. A group/project task counts only when the viewer is
 * actually on that group or project — office staff may select every task, but
 * another person's private todo must never appear on their calendar.
 */
export function taskSourceFor(
  row: Pick<WorkspaceTaskRow, 'group_id' | 'project_id' | 'assigned_to' | 'created_by'>,
  viewer: CalendarViewer,
): TaskSource | null {
  if (row.group_id || row.project_id) {
    const inGroup = row.group_id !== null && viewer.groupIds.has(row.group_id)
    const inProject = row.project_id !== null && viewer.projectIds.has(row.project_id)
    return inGroup || inProject ? 'group' : null
  }
  if (row.created_by === viewer.id || row.assigned_to === viewer.id) return 'personal'
  return null
}

export function taskToItem(
  row: Pick<WorkspaceTaskRow, 'id' | 'title' | 'category' | 'priority' | 'due_at'>,
  source: TaskSource,
  sharedWith: string | null,
): CalendarItem | null {
  if (!row.due_at) return null

  const detail = [
    source === 'group' ? 'Group deadline' : taskCategoryLabel(row.category),
    sharedWith,
    taskPriorityLabel(row.priority),
  ]
    .filter(Boolean)
    .join(' · ')

  return {
    id: row.id,
    source,
    title: row.title,
    startsAt: row.due_at,
    endsAt: null,
    allDay: false,
    endsOnKey: null,
    href: '/tasks',
    detail,
    private: source === 'personal',
  }
}

export function reviewCycleToItem(
  row: Pick<ReviewCycleRow, 'id' | 'year' | 'kind' | 'closes_on'>,
): CalendarItem {
  const kind = row.kind === 'dc' ? 'DC' : 'APC'

  return {
    id: row.id,
    source: 'office',
    title: `${kind} progress report window closes`,
    startsAt: dateOnlyInstant(row.closes_on),
    endsAt: null,
    allDay: true,
    endsOnKey: null,
    href: '/progress',
    detail: `${row.year} · ${kind} report review`,
    private: false,
  }
}

export function claimCycleToItem(
  row: Pick<ClaimCycleRow, 'id' | 'year' | 'closes_on'>,
): CalendarItem {
  return {
    id: row.id,
    source: 'office',
    title: 'Contingency claim window closes',
    startsAt: dateOnlyInstant(row.closes_on),
    endsAt: null,
    allDay: true,
    endsOnKey: null,
    href: '/claims',
    detail: `${row.year} · Bills and contingency claims`,
    private: false,
  }
}
