import { AccountCreatedEmail } from './account-created'
import { EventReminderEmail } from './event-reminder'
import { HallBookingDecisionEmail } from './hall-booking-decision'
import { HallBookingRequestEmail } from './hall-booking-request'
import { InvitationEmail } from './invitation'
import { LeaveChairReviewEmail } from './leave-chair-review'
import { LeaveDecisionEmail } from './leave-decision'
import { LeaveRequestEmail } from './leave-request'
import { MeetingInvitationEmail } from './meeting-invitation'
import { PasswordResetEmail } from './password-reset'
import { ReceiptEmail } from './receipt'
import { NEUTRAL_ORG_NAME, orgBranding, orgPortalLabel } from '@/lib/branding'

/**
 * The bracketed subject tag: the record's org code, or the neutral `Portal`
 * when the sender resolved no org. A reference subject carries its own tag
 * (`[CQST/LV/2026/0042]`), which the database mints per org.
 */
function subjectTag(orgCode?: string | null): string {
  return orgBranding(orgCode).code || NEUTRAL_ORG_NAME
}

/**
 * Template registry: one stable key per message kind, and the subject builder
 * that goes with it. Subjects always carry the org's tag (or a generic
 * `[Portal]` when the org is unknown) so a human can file the message without
 * the portal (PLAN §4.1.2), and never contain personal detail beyond the
 * reference.
 */
export const emailSubjects = {
  leaveSubmitted: (reference: string) =>
    `[${reference}] Leave request — advisor recommendation required`,
  leaveChairReview: (reference: string) =>
    `[${reference}] Leave request — chair decision required`,
  leaveApproved: (reference: string) => `[${reference}] Leave approved`,
  leaveRejected: (reference: string) => `[${reference}] Leave request rejected`,
  leaveReturned: (reference: string) =>
    `[${reference}] Leave request returned for changes`,
  receipt: (receiptId: string) => `[${receiptId}] Email recorded`,
  invitation: (orgCode?: string | null) =>
    `[${subjectTag(orgCode)}] Invitation to the ${orgPortalLabel(orgCode)}`,
  passwordReset: (orgCode?: string | null) =>
    `[${subjectTag(orgCode)}] Reset your ${orgPortalLabel(orgCode)} password`,
  eventReminder: (title: string, orgCode?: string | null) =>
    `[${subjectTag(orgCode)}] Reminder: ${title}`,
  meetingInvitation: (reference: string) => `[${reference}] Meeting invitation`,
  hallBookingRequested: (reference: string) =>
    `[${reference}] Hall booking — decision required`,
  hallBookingDecision: (reference: string) => `[${reference}] Hall booking update`,
  accountCreated: (orgCode?: string | null) =>
    `[${subjectTag(orgCode)}] Your ${orgPortalLabel(orgCode)} account and first sign-in`,
} as const

export const emailTemplates = {
  'leave.request': LeaveRequestEmail,
  'leave.chair-review': LeaveChairReviewEmail,
  'leave.decision': LeaveDecisionEmail,
  receipt: ReceiptEmail,
  invitation: InvitationEmail,
  'password.reset': PasswordResetEmail,
  'event.reminder': EventReminderEmail,
  'meeting.invitation': MeetingInvitationEmail,
  'hall.request': HallBookingRequestEmail,
  'hall.decision': HallBookingDecisionEmail,
  'account.created': AccountCreatedEmail,
} as const

export type EmailTemplateKey = keyof typeof emailTemplates
