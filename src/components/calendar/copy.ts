/**
 * Calendar page vocabulary. Kept apart from JSX so the month grid, the week
 * grid, the agenda and the server page cannot describe the same surface in
 * different words.
 */

export const CALENDAR_COPY = {
  eyebrow: 'Centre diary',
  title: 'Calendar',
  description:
    'Talks, seminars and defences in navy; meetings called across the centre in gold. Every time is IST.',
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
  legendEvent: 'Event',
  legendMeeting: 'Meeting',
  meetingTag: 'Meeting',
} as const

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
