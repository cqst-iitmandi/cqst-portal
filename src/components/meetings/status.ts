import type { StampVariant } from '@/components/ui/stamp'
import type { MeetingResponse, MeetingStatus } from '@/types/database'

export const MEETING_STATUS_LABELS: Record<MeetingStatus, string> = {
  scheduled: 'Scheduled',
  cancelled: 'Cancelled',
  completed: 'Completed',
}

export const MEETING_RESPONSE_LABELS: Record<MeetingResponse, string> = {
  pending: 'No reply',
  accepted: 'Accepted',
  tentative: 'Tentative',
  declined: 'Declined',
}

export function meetingStampVariant(status: MeetingStatus): StampVariant {
  if (status === 'scheduled') return 'info'
  if (status === 'cancelled') return 'neutral'
  return 'approved'
}

export function responseStampVariant(response: MeetingResponse): StampVariant {
  if (response === 'accepted') return 'approved'
  if (response === 'declined') return 'rejected'
  if (response === 'tentative') return 'pending'
  return 'neutral'
}
