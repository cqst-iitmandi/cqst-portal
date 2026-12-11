/**
 * Builds a Google Calendar "Add to Calendar" URL so external invitees and
 * attendees can block the event on their calendar with one click.
 */
export function googleCalendarUrl(args: {
  title: string
  startsAt: string
  endsAt?: string | null
  location?: string | null
  details?: string | null
}): string {
  const start = new Date(args.startsAt)
  const end = args.endsAt ? new Date(args.endsAt) : new Date(start.getTime() + 60 * 60 * 1000)

  const fmt = (d: Date) =>
    Number.isNaN(d.getTime())
      ? ''
      : d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z')

  const params = new URLSearchParams({
    action: 'TEMPLATE',
    text: args.title,
    dates: `${fmt(start)}/${fmt(end)}`,
  })

  if (args.location) params.set('location', args.location)
  if (args.details) params.set('details', args.details)

  return `https://calendar.google.com/calendar/render?${params.toString()}`
}
