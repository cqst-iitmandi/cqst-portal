/**
 * Copy for the hall-booking surface. Kept out of JSX so the list, the detail
 * page and the form cannot drift apart.
 */

export const BOOKING_COPY = {
  eyebrow: 'Common Hall · Seminar Room',
  title: 'Hall booking',
  description:
    'The Common Hall and the Seminar Room are shared across the centre. Request a slot; the office confirms it.',
  bookAction: 'Book the hall',
  emptyTitle: 'No upcoming bookings',
  emptyDescription:
    'Nothing is reserved yet. Book the hall and the office will confirm the slot.',
} as const
