/**
 * Copy for the hall-booking surface. Kept out of JSX so the list, the detail
 * page and the form cannot drift apart.
 */

export const BOOKING_COPY = {
  eyebrow: 'Common Hall · Seminar Room',
  title: 'Hall booking',
  description:
    'A room × day view of the Common Hall and the Seminar Room. The office and the chair book directly; everyone else asks, and the office or their guide confirms.',
  bookAction: 'Book the hall',
  emptyTitle: 'No bookings on this day',
  emptyDescription:
    'Every hour is free. Tap a slot on the grid, or start a booking and pick a room.',
} as const
