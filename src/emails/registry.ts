import { EventReminderEmail } from './event-reminder'
import { InvitationEmail } from './invitation'
import { LeaveChairReviewEmail } from './leave-chair-review'
import { LeaveDecisionEmail } from './leave-decision'
import { LeaveRequestEmail } from './leave-request'
import { PasswordResetEmail } from './password-reset'
import { ReceiptEmail } from './receipt'

/**
 * Template registry: one stable key per message kind, and the subject builder
 * that goes with it. Subjects always carry the `[CQST/…/YYYY/NNNN]` tag so a
 * human can file the message without the portal (PLAN §4.1.2), and never
 * contain personal detail beyond the reference.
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
  invitation: () => '[CQST] Invitation to the CQST Portal',
  passwordReset: () => '[CQST] Reset your CQST Portal password',
  eventReminder: (title: string) => `[CQST] Reminder: ${title}`,
} as const

export const emailTemplates = {
  'leave.request': LeaveRequestEmail,
  'leave.chair-review': LeaveChairReviewEmail,
  'leave.decision': LeaveDecisionEmail,
  receipt: ReceiptEmail,
  invitation: InvitationEmail,
  'password.reset': PasswordResetEmail,
  'event.reminder': EventReminderEmail,
} as const

export type EmailTemplateKey = keyof typeof emailTemplates
