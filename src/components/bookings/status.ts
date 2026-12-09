import type { StampVariant } from '@/components/ui/stamp'
import type { HallBookingStatus } from '@/types/database'

export const BOOKING_STATUS_LABELS: Record<HallBookingStatus, string> = {
  requested: 'Requested',
  confirmed: 'Confirmed',
  rejected: 'Rejected',
  cancelled: 'Cancelled',
  completed: 'Completed',
}

export function bookingStampVariant(status: HallBookingStatus): StampVariant {
  if (status === 'confirmed') return 'approved'
  if (status === 'rejected') return 'rejected'
  if (status === 'cancelled') return 'neutral'
  if (status === 'completed') return 'info'
  return 'pending'
}
