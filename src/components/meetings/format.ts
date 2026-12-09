/**
 * Meetings keep the hall's clock. These aliases re-export the booking
 * formatters so both surfaces render IST consistently and only one
 * implementation exists.
 */
export {
  bookingDateKey as meetingDateKey,
  bookingDay as meetingDay,
  bookingDayShort as meetingDayShort,
  bookingStamp as meetingStamp,
  bookingTime as meetingTime,
  bookingTimeRange as meetingTimeRange,
  isoFromLocalInput,
  toDateTimeLocalValue,
} from '@/components/bookings/format'
