import { z } from 'zod'

import { inclusiveDays } from '@/lib/utils'

/**
 * Leave domain logic.
 *
 * Pure functions only — no database, no framework, no clock. Everything the
 * portal promises about leave is decided here and unit-tested in
 * `tests/unit/leave-policy.test.ts`, so the rules can be read and argued about
 * without reading a server action or a SQL policy.
 *
 * The database still enforces the same invariants (exclusion constraint,
 * balance check). This layer exists to give the user a precise answer *before*
 * they submit, and to keep the server action thin.
 */

export const LEAVE_TYPES = [
  'casual',
  'medical',
  'vacation',
  'duty',
  'research',
  'special',
  'half_day',
] as const

export type LeaveTypeKey = (typeof LEAVE_TYPES)[number]

export interface LeaveTypeConfig {
  key: LeaveTypeKey
  label: string
  requiresDocument: boolean
  /** Largest single request of this type, in days. */
  maxDaysPerInstance: number
  /** Optional per-type ceiling within the 30-day master quota. */
  subCapDays: number | null
  countsAgainstQuota: boolean
}

/** Mirror of `leave_types` in the seed. Keep the two in step. */
export const LEAVE_TYPE_CONFIG: Record<LeaveTypeKey, LeaveTypeConfig> = {
  casual: {
    key: 'casual',
    label: 'Casual Leave',
    requiresDocument: false,
    maxDaysPerInstance: 3,
    subCapDays: 12,
    countsAgainstQuota: true,
  },
  medical: {
    key: 'medical',
    label: 'Medical Leave',
    requiresDocument: false,
    maxDaysPerInstance: 15,
    subCapDays: 20,
    countsAgainstQuota: true,
  },
  vacation: {
    key: 'vacation',
    label: 'Vacation',
    requiresDocument: false,
    maxDaysPerInstance: 10,
    subCapDays: null,
    countsAgainstQuota: true,
  },
  duty: {
    key: 'duty',
    label: 'Duty Leave',
    requiresDocument: false,
    maxDaysPerInstance: 15,
    subCapDays: null,
    countsAgainstQuota: true,
  },
  research: {
    key: 'research',
    label: 'Research Visit',
    requiresDocument: true,
    maxDaysPerInstance: 30,
    subCapDays: null,
    countsAgainstQuota: true,
  },
  special: {
    key: 'special',
    label: 'Special Leave',
    requiresDocument: true,
    maxDaysPerInstance: 10,
    subCapDays: 10,
    countsAgainstQuota: true,
  },
  half_day: {
    key: 'half_day',
    label: 'Half Day',
    requiresDocument: false,
    maxDaysPerInstance: 0.5,
    subCapDays: null,
    countsAgainstQuota: true,
  },
}

/** The centre grants 30 days per academic year, one balance for all types. */
export const ANNUAL_QUOTA_DAYS = 30

/** Medical leave over two days needs a certificate. */
export const MEDICAL_DOCUMENT_THRESHOLD_DAYS = 2

// ── Status and chain ────────────────────────────────────────────────────────

export const LEAVE_STATUSES = [
  'draft',
  'submitted',
  'advisor_review',
  'chair_review',
  'approved',
  'rejected',
  'returned',
  'withdrawn',
  'active',
  'completed',
  'cancelled',
] as const

export type LeaveStatus = (typeof LEAVE_STATUSES)[number]

/** Statuses that hold days and therefore participate in overlap checks. */
export const LIVE_STATUSES: ReadonlySet<LeaveStatus> = new Set([
  'submitted',
  'advisor_review',
  'chair_review',
  'approved',
  'active',
  'returned',
])

/** Every request ends at the chair. The first stage depends on who is applying. */
export const APPROVAL_STAGES = [1, 2] as const
export type ApprovalStage = (typeof APPROVAL_STAGES)[number]

export interface ChainStage {
  stage: ApprovalStage
  role: 'advisor' | 'office' | 'chair'
  label: string
}

/**
 * Faculty submit their own leave, which is verified by the office and decided
 * by the chair. Scholars and project staff are recommended by their advisor and
 * decided by the chair.
 */
export function approvalChainFor(applicant: 'faculty' | 'scholar'): ChainStage[] {
  if (applicant === 'faculty') {
    return [
      { stage: 1, role: 'office', label: 'Office' },
      { stage: 2, role: 'chair', label: 'Chairperson' },
    ]
  }

  return [
    { stage: 1, role: 'advisor', label: 'Faculty Advisor' },
    { stage: 2, role: 'chair', label: 'Chairperson' },
  ]
}

export const STAGE_LABELS: Record<ApprovalStage, string> = {
  1: 'Faculty Advisor',
  2: 'Chairperson',
}

/**
 * Legal status transitions. Anything not listed is refused, which is what
 * stops "re-open an approved request and edit the dates".
 */
const TRANSITIONS: Record<LeaveStatus, readonly LeaveStatus[]> = {
  draft: ['submitted', 'withdrawn'],
  submitted: ['advisor_review', 'returned', 'rejected', 'withdrawn'],
  advisor_review: ['chair_review', 'returned', 'rejected', 'withdrawn'],
  chair_review: ['approved', 'returned', 'rejected', 'withdrawn'],
  returned: ['submitted', 'withdrawn'],
  approved: ['active', 'cancelled'],
  active: ['completed', 'cancelled'],
  completed: [],
  rejected: [],
  withdrawn: [],
  cancelled: [],
}

export function canTransition(from: LeaveStatus, to: LeaveStatus): boolean {
  return TRANSITIONS[from].includes(to)
}

export function isFinal(status: LeaveStatus): boolean {
  return TRANSITIONS[status].length === 0
}

// ── Date arithmetic ─────────────────────────────────────────────────────────

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/

export function isIsoDate(value: string): boolean {
  if (!ISO_DATE.test(value)) return false
  const parsed = new Date(`${value}T00:00:00Z`)
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().startsWith(value)
}

export interface DateRangeInput {
  startsOn: string
  endsOn: string
  halfDayStart?: boolean
  halfDayEnd?: boolean
}

export type DaysResult =
  | { ok: true; days: number }
  | { ok: false; code: 'invalid_date' | 'reversed_range' | 'empty_range'; message: string }

/**
 * Total chargeable days. Half-days subtract 0.5 from the first and/or last day;
 * a request that nets to zero is refused rather than silently becoming a full
 * day of leave.
 */
export function computeTotalDays(input: DateRangeInput): DaysResult {
  const { startsOn, endsOn } = input

  if (!isIsoDate(startsOn) || !isIsoDate(endsOn)) {
    return {
      ok: false,
      code: 'invalid_date',
      message: 'Enter valid start and end dates.',
    }
  }

  if (endsOn < startsOn) {
    return {
      ok: false,
      code: 'reversed_range',
      message: 'The end date cannot be before the start date.',
    }
  }

  const base = inclusiveDays(startsOn, endsOn)
  if (base < 1) {
    return { ok: false, code: 'empty_range', message: 'The date range is empty.' }
  }

  const halfDayStart = input.halfDayStart === true
  const halfDayEnd = input.halfDayEnd === true
  const isSingleDay = base === 1

  // A single day cannot have both halves marked: that is a full day.
  if (isSingleDay && halfDayStart && halfDayEnd) {
    return {
      ok: false,
      code: 'empty_range',
      message: 'Both halves of one day is a full day — remove one half-day mark.',
    }
  }

  let days = base
  if (halfDayStart) days -= 0.5
  if (halfDayEnd) days -= 0.5

  if (days < 0.5) {
    return { ok: false, code: 'empty_range', message: 'The request must be at least half a day.' }
  }

  return { ok: true, days }
}

// ── Balance and quota ───────────────────────────────────────────────────────

export interface Balance {
  entitled: number
  used: number
  pending: number
  carryForward: number
}

export function availableDays(balance: Balance): number {
  return round(
    balance.entitled + balance.carryForward - balance.used - balance.pending,
  )
}

export type QuotaResult =
  | { ok: true; availableAfter: number }
  | {
      ok: false
      code: 'exceeds_quota'
      message: string
      arithmetic: {
        used: number
        pending: number
        requested: number
        entitled: number
        carryForward: number
      }
    }

/**
 * Pending requests count against the quota. Without that, five separate
 * requests could each look affordable in isolation.
 */
export function checkQuota(
  balance: Balance,
  requestedDays: number,
  quota: number = ANNUAL_QUOTA_DAYS,
): QuotaResult {
  const entitlement = balance.entitled > 0 ? balance.entitled : quota
  const committed = round(balance.used + balance.pending + requestedDays)
  const limit = round(entitlement + balance.carryForward)

  if (committed > limit) {
    return {
      ok: false,
      code: 'exceeds_quota',
      message:
        `${trim(balance.used)} d used + ${trim(balance.pending)} d pending + ` +
        `${trim(requestedDays)} d requested = ${trim(committed)} d, ` +
        `which exceeds the ${trim(limit)} d annual quota.`,
      arithmetic: {
        used: balance.used,
        pending: balance.pending,
        requested: requestedDays,
        entitled: entitlement,
        carryForward: balance.carryForward,
      },
    }
  }

  return { ok: true, availableAfter: round(limit - committed) }
}

// ── Overlap ─────────────────────────────────────────────────────────────────

export interface LeaveWindow {
  id: string
  startsOn: string
  endsOn: string
  status: LeaveStatus
  reference?: string
}

export interface Overlap {
  window: LeaveWindow
  message: string
}

function rangesTouch(
  aStart: string,
  aEnd: string,
  bStart: string,
  bEnd: string,
): boolean {
  // Inclusive ranges: they overlap when neither ends before the other starts.
  return aStart <= bEnd && bStart <= aEnd
}

/**
 * Returns the first live request that collides with the candidate window.
 * `approved`, `pending` and `returned` all count — a returned request may still
 * be resubmitted for the same dates.
 */
export function findOverlap(
  existing: ReadonlyArray<LeaveWindow>,
  candidate: { startsOn: string; endsOn: string; ignoreId?: string },
): Overlap | null {
  for (const window of existing) {
    if (candidate.ignoreId && window.id === candidate.ignoreId) continue
    if (!LIVE_STATUSES.has(window.status)) continue
    if (
      rangesTouch(window.startsOn, window.endsOn, candidate.startsOn, candidate.endsOn)
    ) {
      const label = window.reference ? ` (${window.reference})` : ''
      return {
        window,
        message:
          `These dates overlap an existing ${humanStatus(window.status)} request` +
          `${label} from ${formatDay(window.startsOn)} to ${formatDay(window.endsOn)}.`,
      }
    }
  }
  return null
}

// ── Full validation ─────────────────────────────────────────────────────────

export interface ValidationContext {
  balance: Balance
  existing: ReadonlyArray<LeaveWindow>
  hasDocument: boolean
  ignoreId?: string
  quota?: number
  /** Days already taken of this type this year, when the caller has it. */
  typeUsedDays?: number
}

export type ValidationIssue = {
  field: 'dates' | 'type' | 'document' | 'quota' | 'limit'
  code: string
  message: string
}

export type ValidationResult =
  | { ok: true; days: number; availableAfter: number }
  | { ok: false; issues: ValidationIssue[] }

/**
 * The single entry point a server action calls before writing anything.
 * Collects every problem rather than stopping at the first, so the form can
 * show them together.
 */
export function validateLeaveRequest(
  input: DateRangeInput & { leaveType: LeaveTypeKey },
  context: ValidationContext,
): ValidationResult {
  const issues: ValidationIssue[] = []

  const config = LEAVE_TYPE_CONFIG[input.leaveType]
  if (!config) {
    return {
      ok: false,
      issues: [{ field: 'type', code: 'unknown_type', message: 'Choose a leave type.' }],
    }
  }

  const daysResult = computeTotalDays(input)
  if (!daysResult.ok) {
    issues.push({ field: 'dates', code: daysResult.code, message: daysResult.message })
    return { ok: false, issues }
  }

  const days = daysResult.days

  if (input.leaveType === 'half_day' && days !== 0.5) {
    issues.push({
      field: 'type',
      code: 'half_day_shape',
      message: 'A half day is exactly one date with one half marked.',
    })
  }

  if (days > config.maxDaysPerInstance) {
    issues.push({
      field: 'limit',
      code: 'over_instance_limit',
      message: `${config.label} is limited to ${trim(config.maxDaysPerInstance)} days in one request.`,
    })
  }

  const documentRequired =
    config.requiresDocument ||
    (input.leaveType === 'medical' && days > MEDICAL_DOCUMENT_THRESHOLD_DAYS)

  if (documentRequired && !context.hasDocument) {
    issues.push({
      field: 'document',
      code: 'document_required',
      message:
        input.leaveType === 'medical'
          ? `Medical leave over ${MEDICAL_DOCUMENT_THRESHOLD_DAYS} days needs a certificate.`
          : `${config.label} needs a supporting document.`,
    })
  }

  const overlap = findOverlap(context.existing, {
    startsOn: input.startsOn,
    endsOn: input.endsOn,
    ignoreId: context.ignoreId,
  })
  if (overlap) {
    issues.push({ field: 'dates', code: 'overlap', message: overlap.message })
  }

  const quota = checkQuota(context.balance, days, context.quota)

  if (
    config.subCapDays !== null &&
    context.typeUsedDays !== undefined &&
    round(context.typeUsedDays + days) > config.subCapDays
  ) {
    issues.push({
      field: 'limit',
      code: 'over_sub_cap',
      message:
        `${config.label} is capped at ${trim(config.subCapDays)} days a year; ` +
        `${trim(context.typeUsedDays)} already taken leaves ${trim(
          config.subCapDays - context.typeUsedDays,
        )}.`,
    })
  }

  if (!quota.ok) {
    issues.push({ field: 'quota', code: quota.code, message: quota.message })
    return { ok: false, issues }
  }

  if (issues.length > 0) return { ok: false, issues }

  return { ok: true, days, availableAfter: quota.availableAfter }
}

// ── Input schema ────────────────────────────────────────────────────────────

export const leaveRequestSchema = z
  .object({
    leaveType: z.enum(LEAVE_TYPES),
    startsOn: z.string().regex(ISO_DATE, 'Use YYYY-MM-DD'),
    endsOn: z.string().regex(ISO_DATE, 'Use YYYY-MM-DD'),
    halfDayStart: z.boolean().default(false),
    halfDayEnd: z.boolean().default(false),
    reason: z
      .string()
      .trim()
      .min(10, 'Give at least a sentence so the approver has context.')
      .max(2000),
    destination: z.string().trim().max(200).optional(),
    contactDuringLeave: z.string().trim().max(200).optional(),
  })
  .strict()

export type LeaveRequestInput = z.infer<typeof leaveRequestSchema>

// ── Presentation helpers ────────────────────────────────────────────────────

function round(value: number) {
  return Math.round(value * 2) / 2
}

function trim(value: number) {
  return Number.isInteger(value) ? String(value) : value.toFixed(1)
}

function humanStatus(status: LeaveStatus) {
  switch (status) {
    case 'approved':
    case 'active':
      return 'approved'
    case 'submitted':
    case 'advisor_review':
    case 'chair_review':
      return 'pending'
    case 'returned':
      return 'returned'
    default:
      return status
  }
}

function formatDay(iso: string) {
  const date = new Date(`${iso}T00:00:00Z`)
  return Number.isNaN(date.getTime())
    ? iso
    : date.toLocaleDateString('en-GB', {
        day: 'numeric',
        month: 'short',
        timeZone: 'UTC',
      })
}
