/**
 * Calendar page vocabulary. Kept apart from JSX so the month grid, the week
 * grid, the agenda and the server page cannot describe the same surface in
 * different words.
 */

import type { CalendarSource } from './types'

export const CALENDAR_COPY = {
  eyebrow: 'Centre diary',
  title: 'Calendar',
  description:
    'One view of centre life: talks and meetings, hall bookings and maintenance holds, academic holidays and deadlines, office requests, group deadlines and your own tasks. Every time is IST.',
  newAction: 'New',
  newTitle: 'What are you adding?',
  newDescription:
    'Events are open to the centre and live on the public calendar. Meetings have a guest list and an RSVP.',
  eventCardTitle: 'Event',
  eventCardDescription:
    'A talk, seminar, defence or workshop. Add a venue and publish it to the calendar.',
  meetingCardTitle: 'Meeting',
  meetingCardDescription:
    'An internal meeting with invitees. Each guest answers accept, tentative or decline.',
  emptyTitle: 'Nothing in this period',
  emptyDescription: 'Move to another month, week or day to find what is scheduled.',
  allDay: 'All day',
} as const

/** Legend order: centre-wide first, personal last. */
export const CALENDAR_SOURCE_ORDER: readonly CalendarSource[] = [
  'event',
  'event-draft',
  'meeting',
  'booking',
  'hall-blocked',
  'holiday',
  'academic',
  'office',
  'group',
  'personal',
]

/**
 * A short tag for grid cells. Events keep their kind in the detail line, so
 * they need no tag; everything else is labelled so colour is never the only
 * cue.
 */
export const CALENDAR_SOURCE_LABELS: Record<
  CalendarSource,
  { legend: string; tag: string | null }
> = {
  event: { legend: 'Event', tag: null },
  'event-draft': { legend: 'Your event draft', tag: 'Draft' },
  meeting: { legend: 'Meeting', tag: 'Meeting' },
  booking: { legend: 'Hall booking', tag: 'Hall' },
  'hall-blocked': { legend: 'Hall blocked', tag: 'Blocked' },
  holiday: { legend: 'Holiday', tag: 'Holiday' },
  academic: { legend: 'Academic deadline', tag: 'Academic' },
  office: { legend: 'Office request', tag: 'Office' },
  group: { legend: 'Group / project task', tag: 'Group' },
  personal: { legend: 'My task', tag: 'Mine' },
}

export const ACADEMIC_TYPE_LABELS: Record<string, string> = {
  holiday: 'Public holiday',
  deadline: 'Academic deadline',
  exam: 'Examination',
  notice: 'Academic notice',
}

export const TASK_CATEGORY_LABELS: Record<string, string> = {
  task: 'Task',
  deadline: 'Deadline',
  submission: 'Submission',
  reading: 'Reading',
  assignment: 'Assignment',
}

export const TASK_PRIORITY_LABELS: Record<string, string> = {
  low: 'Low priority',
  normal: 'Normal priority',
  high: 'High priority',
  urgent: 'Urgent',
}

export function taskCategoryLabel(category: string): string {
  return TASK_CATEGORY_LABELS[category] ?? 'Task'
}

export function taskPriorityLabel(priority: string): string {
  return TASK_PRIORITY_LABELS[priority] ?? priority
}

const CALENDAR_ERRORS: Record<string, string> = {
  'not-found': 'That item could not be found.',
  'not-allowed': 'You do not have permission to manage that item.',
  'read-only': 'Only faculty and the office can add to the calendar.',
  failed: 'That change could not be saved. Try again.',
}

export function calendarError(code: string | undefined): string | null {
  if (!code) return null
  return CALENDAR_ERRORS[code] ?? CALENDAR_ERRORS['failed'] ?? null
}
