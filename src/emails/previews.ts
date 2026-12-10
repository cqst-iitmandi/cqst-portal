import { createElement, type ReactElement } from 'react'

import { AccountCreatedEmail, preview as accountCreatedPreview } from './account-created'
import { EventReminderEmail, preview as eventReminderPreview } from './event-reminder'
import {
  HallBookingDecisionEmail,
  preview as hallBookingDecisionPreview,
} from './hall-booking-decision'
import {
  HallBookingRequestEmail,
  preview as hallBookingRequestPreview,
} from './hall-booking-request'
import { InvitationEmail, preview as invitationPreview } from './invitation'
import {
  LeaveChairReviewEmail,
  preview as leaveChairReviewPreview,
} from './leave-chair-review'
import {
  LeaveDecisionEmail,
  previewApproved,
  previewRejected,
  previewReturned,
} from './leave-decision'
import { LeaveRequestEmail, preview as leaveRequestPreview } from './leave-request'
import {
  MeetingInvitationEmail,
  preview as meetingInvitationPreview,
} from './meeting-invitation'
import { PasswordResetEmail, preview as passwordResetPreview } from './password-reset'
import { ReceiptEmail, preview as receiptPreview } from './receipt'

/**
 * Sample payloads for the guarded preview route.
 *
 * Every sample uses the real campus portal address. They exist so a designer or
 * a reviewer can open each message in a browser without sending mail and
 * without inventing another hostname.
 */
export interface EmailPreviewSample {
  label: string
  element: ReactElement
}

export const emailPreviewSamples = {
  'leave-request': {
    label: 'Leave request — advisor recommendation',
    element: createElement(LeaveRequestEmail, leaveRequestPreview),
  },
  'leave-chair-review': {
    label: 'Leave request — chair decision',
    element: createElement(LeaveChairReviewEmail, leaveChairReviewPreview),
  },
  'leave-decision-approved': {
    label: 'Leave decision — approved',
    element: createElement(LeaveDecisionEmail, previewApproved),
  },
  'leave-decision-rejected': {
    label: 'Leave decision — rejected',
    element: createElement(LeaveDecisionEmail, previewRejected),
  },
  'leave-decision-returned': {
    label: 'Leave decision — returned for changes',
    element: createElement(LeaveDecisionEmail, previewReturned),
  },
  receipt: {
    label: 'Receipt — captured reply',
    element: createElement(ReceiptEmail, receiptPreview),
  },
  invitation: {
    label: 'Invitation — new member',
    element: createElement(InvitationEmail, invitationPreview),
  },
  'password-reset': {
    label: 'Password reset',
    element: createElement(PasswordResetEmail, passwordResetPreview),
  },
  'event-reminder': {
    label: 'Event reminder',
    element: createElement(EventReminderEmail, eventReminderPreview),
  },
  'meeting-invitation': {
    label: 'Meeting invitation',
    element: createElement(MeetingInvitationEmail, meetingInvitationPreview),
  },
  'hall-booking-request': {
    label: 'Hall booking — request',
    element: createElement(HallBookingRequestEmail, hallBookingRequestPreview),
  },
  'hall-booking-decision': {
    label: 'Hall booking — decision',
    element: createElement(HallBookingDecisionEmail, hallBookingDecisionPreview),
  },
  'account-created': {
    label: 'Account created',
    element: createElement(AccountCreatedEmail, accountCreatedPreview),
  },
} satisfies Record<string, EmailPreviewSample>

export type EmailPreviewSlug = keyof typeof emailPreviewSamples
