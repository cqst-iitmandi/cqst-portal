import { createElement, type ReactElement } from 'react'
import { format, isValid, parseISO } from 'date-fns'

import { LeaveChairReviewEmail } from '@/emails/leave-chair-review'
import { LeaveDecisionEmail } from '@/emails/leave-decision'
import { LeaveRequestEmail } from '@/emails/leave-request'
import { ReceiptEmail } from '@/emails/receipt'
import { emailSubjects } from '@/emails/registry'

import { renderEmailNow } from './render'
import type { EmailAddress, OutboundMessage } from './types'

/**
 * Message composers for the leave flow.
 *
 * Pure: these functions render a message and return it. They never send, never
 * touch the database, and never read the clock — the same input always yields
 * byte-identical HTML, which is what the evidence hash is taken over. The
 * caller queues the result in `email_outbox` and the dispatcher sends it.
 *
 * Everything here goes into an inbox, so no diagnosis, medical note, document,
 * or outstation contact/address is ever placed in a body — only the reference,
 * dates, days, authority, boolean indicators, balance and an authenticated link
 * (PLAN §4.2.5).
 */

export interface LeaveEmailContext {
  ref: string
  applicantName: string
  applicantEmail: string
  advisorName: string
  advisorEmail: string
  chairName: string
  chairEmail: string
  leaveType: string
  startsOn: string
  endsOn: string
  totalDays: number
  reason?: string
  sanctioningAuthority?: 'chair' | 'dean_academics'
  leavingStation?: boolean
  taDutyHeld?: boolean
  recordUrl?: string
  balance: { entitled: number; used: number; pending: number; available: number }
  /** Signed confirmation URL — a GET renders a confirmation page, POST mutates. */
  actionUrl: string
  portalUrl: string
  /** Approver note, shown verbatim on the next message. */
  comments?: string
  /**
   * Plus-addressed reply route, e.g. `cqst.internal+{correlationId}@gmail.com`.
   * Build it with {@link buildReplyAddress}. Omitted means replies fall back to
   * subject-tag matching in the inbound pipeline.
   */
  replyTo?: EmailAddress
  /** Used when the returning actor is not the chair (defaults per builder). */
  decidedBy?: string
  /** Display timestamp for the decision line, e.g. `09 Dec 2026, 10:42 IST`. */
  decidedAt?: string
  /** Active org code for the message letterhead; CQST when omitted. */
  orgCode?: string | null
}

const DISPLAY_DATE = 'EEE d MMM yyyy'

function displayDate(value: string): string {
  const parsed = parseISO(value)
  return isValid(parsed) ? format(parsed, DISPLAY_DATE) : value
}

function person(email: string, name: string | undefined): EmailAddress {
  return name ? { email, name } : { email }
}

function messageHeaders(
  reference: string,
  kind: string,
  stage?: string,
): Record<string, string> {
  return {
    // Loop protection: an auto-responder must never answer an automated mail
    // and start a ping-pong with the ledger (PLAN §5.4).
    'Auto-Submitted': 'auto-generated',
    'X-Auto-Response-Suppress': 'All',
    'X-CQST-Mail': kind,
    'X-CQST-Request': reference,
    ...(stage ? { 'X-CQST-Stage': stage } : {}),
  }
}

interface BuildArgs {
  to: EmailAddress[]
  cc?: EmailAddress[]
  subject: string
  element: ReactElement
  headers: Record<string, string>
  replyTo?: EmailAddress
}

function buildMessage({
  to,
  cc,
  subject,
  element,
  headers,
  replyTo,
}: BuildArgs): OutboundMessage {
  const { html, text } = renderEmailNow(element)
  return {
    to,
    cc: cc && cc.length > 0 ? cc : undefined,
    subject,
    html,
    text,
    replyTo,
    headers,
    // ICS is deliberately out of scope for this phase; the calendar module
    // owns attachments.
    attachments: [],
  }
}

/** Submitted → advisor (cc applicant). */
export function buildLeaveSubmittedEmail(ctx: LeaveEmailContext): OutboundMessage {
  return buildMessage({
    to: [person(ctx.advisorEmail, ctx.advisorName)],
    cc: [person(ctx.applicantEmail, ctx.applicantName)],
    subject: emailSubjects.leaveSubmitted(ctx.ref),
    headers: messageHeaders(ctx.ref, 'leave.submitted', 'advisor'),
    replyTo: ctx.replyTo,
    element: createElement(LeaveRequestEmail, {
      reference: ctx.ref,
      applicantName: ctx.applicantName,
      advisorName: ctx.advisorName,
      leaveType: ctx.leaveType,
      startsOn: displayDate(ctx.startsOn),
      endsOn: displayDate(ctx.endsOn),
      totalDays: ctx.totalDays,
      reason: ctx.reason,
      sanctioningAuthority: ctx.sanctioningAuthority,
      leavingStation: ctx.leavingStation,
      taDutyHeld: ctx.taDutyHeld,
      balance: ctx.balance,
      actionUrl: ctx.actionUrl,
      portalUrl: ctx.portalUrl,
      orgCode: ctx.orgCode,
    }),
  })
}

/** Advisor recommended → chair (cc applicant and advisor). */
export function buildAdvisorApprovedEmail(ctx: LeaveEmailContext): OutboundMessage {
  return buildMessage({
    to: [person(ctx.chairEmail, ctx.chairName)],
    cc: [
      person(ctx.applicantEmail, ctx.applicantName),
      person(ctx.advisorEmail, ctx.advisorName),
    ],
    subject: emailSubjects.leaveChairReview(ctx.ref),
    headers: messageHeaders(ctx.ref, 'leave.chair-review', 'chair'),
    replyTo: ctx.replyTo,
    element: createElement(LeaveChairReviewEmail, {
      reference: ctx.ref,
      applicantName: ctx.applicantName,
      advisorName: ctx.advisorName,
      leaveType: ctx.leaveType,
      startsOn: displayDate(ctx.startsOn),
      endsOn: displayDate(ctx.endsOn),
      totalDays: ctx.totalDays,
      reason: ctx.reason,
      advisorComment: ctx.comments,
      sanctioningAuthority: ctx.sanctioningAuthority,
      leavingStation: ctx.leavingStation,
      taDutyHeld: ctx.taDutyHeld,
      balance: ctx.balance,
      actionUrl: ctx.actionUrl,
      portalUrl: ctx.portalUrl,
      orgCode: ctx.orgCode,
    }),
  })
}

/** Chair approved → applicant (cc advisor and chair). */
export function buildChairApprovedEmail(ctx: LeaveEmailContext): OutboundMessage {
  return buildMessage({
    to: [person(ctx.applicantEmail, ctx.applicantName)],
    cc: [
      person(ctx.advisorEmail, ctx.advisorName),
      person(ctx.chairEmail, ctx.chairName),
    ],
    subject: emailSubjects.leaveApproved(ctx.ref),
    headers: messageHeaders(ctx.ref, 'leave.approved', 'final'),
    replyTo: ctx.replyTo,
    element: createElement(LeaveDecisionEmail, {
      reference: ctx.ref,
      applicantName: ctx.applicantName,
      leaveType: ctx.leaveType,
      startsOn: displayDate(ctx.startsOn),
      endsOn: displayDate(ctx.endsOn),
      totalDays: ctx.totalDays,
      decision: 'approved',
      decidedBy: ctx.decidedBy ?? ctx.chairName,
      decidedAt: ctx.decidedAt,
      decisionNote: ctx.comments,
      sanctioningAuthority: ctx.sanctioningAuthority,
      leavingStation: ctx.leavingStation,
      taDutyHeld: ctx.taDutyHeld,
      balance: ctx.balance,
      recordUrl: ctx.recordUrl ?? `${ctx.portalUrl.replace(/\/+$/, '')}/record`,
      portalUrl: ctx.portalUrl,
      orgCode: ctx.orgCode,
    }),
  })
}

/** Rejected → applicant (cc advisor and chair). */
export function buildRejectedEmail(ctx: LeaveEmailContext): OutboundMessage {
  return buildMessage({
    to: [person(ctx.applicantEmail, ctx.applicantName)],
    cc: [
      person(ctx.advisorEmail, ctx.advisorName),
      person(ctx.chairEmail, ctx.chairName),
    ],
    subject: emailSubjects.leaveRejected(ctx.ref),
    headers: messageHeaders(ctx.ref, 'leave.rejected', 'final'),
    replyTo: ctx.replyTo,
    element: createElement(LeaveDecisionEmail, {
      reference: ctx.ref,
      applicantName: ctx.applicantName,
      leaveType: ctx.leaveType,
      startsOn: displayDate(ctx.startsOn),
      endsOn: displayDate(ctx.endsOn),
      totalDays: ctx.totalDays,
      decision: 'rejected',
      decidedBy: ctx.decidedBy ?? ctx.chairName,
      decidedAt: ctx.decidedAt,
      decisionNote: ctx.comments,
      sanctioningAuthority: ctx.sanctioningAuthority,
      leavingStation: ctx.leavingStation,
      taDutyHeld: ctx.taDutyHeld,
      balance: ctx.balance,
      portalUrl: ctx.portalUrl,
      orgCode: ctx.orgCode,
    }),
  })
}

/** Returned for changes → applicant only, with the edit link (PLAN §4.2.5). */
export function buildReturnedEmail(ctx: LeaveEmailContext): OutboundMessage {
  return buildMessage({
    to: [person(ctx.applicantEmail, ctx.applicantName)],
    subject: emailSubjects.leaveReturned(ctx.ref),
    headers: messageHeaders(ctx.ref, 'leave.returned', 'revision'),
    replyTo: ctx.replyTo,
    element: createElement(LeaveDecisionEmail, {
      reference: ctx.ref,
      applicantName: ctx.applicantName,
      leaveType: ctx.leaveType,
      startsOn: displayDate(ctx.startsOn),
      endsOn: displayDate(ctx.endsOn),
      totalDays: ctx.totalDays,
      decision: 'returned',
      decidedBy: ctx.decidedBy ?? ctx.advisorName,
      decidedAt: ctx.decidedAt,
      decisionNote: ctx.comments,
      sanctioningAuthority: ctx.sanctioningAuthority,
      leavingStation: ctx.leavingStation,
      taDutyHeld: ctx.taDutyHeld,
      balance: ctx.balance,
      actionUrl: ctx.actionUrl,
      portalUrl: ctx.portalUrl,
      orgCode: ctx.orgCode,
    }),
  })
}

export interface ReceiptEmailArgs {
  to: EmailAddress
  /** What was recorded, e.g. `Returned for changes`. */
  recorded: string
  receiptId: string
  /** Display timestamp, already rendered in IST by the ledger. */
  at: string
  reference?: string
  portalUrl?: string
  replyTo?: EmailAddress
}

/** Acknowledgement of a captured inbound reply. */
export function buildReceiptEmail(args: ReceiptEmailArgs): OutboundMessage {
  return buildMessage({
    to: [args.to],
    subject: emailSubjects.receipt(args.receiptId),
    headers: {
      'Auto-Submitted': 'auto-generated',
      'X-Auto-Response-Suppress': 'All',
      'X-CQST-Mail': 'receipt',
      'X-CQST-Receipt': args.receiptId,
    },
    replyTo: args.replyTo,
    element: createElement(ReceiptEmail, {
      recipientName: args.to.name,
      recorded: args.recorded,
      receiptId: args.receiptId,
      at: args.at,
      reference: args.reference,
      portalUrl: args.portalUrl,
    }),
  })
}

/**
 * Build the plus-addressed reply route.
 *
 * `user` must be the portal mailbox (e.g. `cqst.internal@gmail.com`); `token` is a
 * short opaque correlation id, never the HMAC action token — Gmail caps the
 * local part and a long signed token would be truncated. The correlation id is
 * resolved server-side to the thread; it grants nothing by itself.
 */
export function buildReplyAddress(args: { user: string; token: string }): EmailAddress {
  const email = args.user.trim()
  const at = email.indexOf('@')
  const local = at > 0 ? email.slice(0, at) : email
  const domain = at > 0 ? email.slice(at + 1) : 'gmail.com'
  const tag = args.token.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 48)
  return { email: `${local}+${tag}@${domain}`, name: 'CQST Portal' }
}
