import { z } from 'zod'

import type { RoleKey } from '@/lib/rbac'
import { inclusiveDays } from '@/lib/utils'

/**
 * Leave domain logic — aligned with IIT Mandi Academic & Leave Ordinances
 * (Ref. IITMandi/Acad/Notf./2022/4706-13 & Faculty/Staff/SRIC norms).
 *
 * Pure functions only — no database, no framework, no clock (unless `today` is
 * explicitly passed). Everything the portal promises about leave is decided
 * here and unit-tested in `tests/unit/leave-policy.test.ts`.
 */

export const LEAVE_TYPES = [
  'personal',
  'casual',
  'medical',
  'duty',
  'research',
  'maternity',
  'paternity',
  'vacation',
  'special',
] as const

export type LeaveTypeKey = (typeof LEAVE_TYPES)[number]

export type SanctioningAuthority = 'chair' | 'dean_academics'

export interface LeaveTypeConfig {
  key: LeaveTypeKey
  label: string
  requiresDocument: boolean
  /** Threshold above which a document is required (`0` means always required). */
  documentRequiredAboveDays: number | null
  /** Largest single request of this type, in days. */
  maxDaysPerInstance: number
  /** Maximum continuous stretch across adjacent live requests in a semester. */
  continuousStretchCap: number | null
  /** Optional per-type ceiling within an academic year. */
  subCapDays: number | null
  countsAgainstQuota: boolean
  /** Minimum advance notice in calendar days (Clause 1 = 10 days). */
  advanceNoticeDays: number
  /** Once-per-tenure lifetime cap (Maternity / Paternity). */
  oncePerTenure?: boolean
  /** Roles eligible for this leave type; `null` = all leave-eligible roles. */
  applicableRoles: readonly RoleKey[] | null
}

const SCHOLAR_ROLES: readonly RoleKey[] = [
  'phd',
  'iphd',
  'joint_phd',
  'mtech',
  'mtech_coursework',
  'postdoc',
  'project_staff',
]
const STAFF_FACULTY_ROLES: readonly RoleKey[] = ['prof', 'office', 'chair']

/**
 * Types offered on new requests. Mirrors `leave_types` in `0015` and
 * `seed.sql`, except for the retired rows listed in
 * `RETIRED_LEAVE_TYPE_LABELS`.
 */
export const LEAVE_TYPE_CONFIG: Record<LeaveTypeKey, LeaveTypeConfig> = {
  personal: {
    key: 'personal',
    label: 'Personal Leave',
    requiresDocument: false,
    documentRequiredAboveDays: null,
    maxDaysPerInstance: 21,
    continuousStretchCap: 21,
    subCapDays: null,
    countsAgainstQuota: true,
    advanceNoticeDays: 10,
    applicableRoles: SCHOLAR_ROLES,
  },
  casual: {
    key: 'casual',
    label: 'Casual Leave',
    requiresDocument: false,
    documentRequiredAboveDays: null,
    maxDaysPerInstance: 3,
    continuousStretchCap: null,
    subCapDays: 8,
    countsAgainstQuota: true,
    advanceNoticeDays: 0,
    applicableRoles: STAFF_FACULTY_ROLES,
  },
  medical: {
    key: 'medical',
    label: 'Medical Leave',
    requiresDocument: true,
    documentRequiredAboveDays: 0,
    maxDaysPerInstance: 30,
    continuousStretchCap: null,
    subCapDays: 30,
    countsAgainstQuota: false,
    advanceNoticeDays: 0,
    applicableRoles: null,
  },
  vacation: {
    key: 'vacation',
    label: 'Vacation',
    requiresDocument: false,
    documentRequiredAboveDays: null,
    maxDaysPerInstance: 10,
    continuousStretchCap: null,
    subCapDays: null,
    countsAgainstQuota: true,
    advanceNoticeDays: 10,
    applicableRoles: STAFF_FACULTY_ROLES,
  },
  duty: {
    key: 'duty',
    label: 'Duty Leave (conference, coursework)',
    requiresDocument: false,
    documentRequiredAboveDays: null,
    maxDaysPerInstance: 15,
    continuousStretchCap: null,
    subCapDays: null,
    countsAgainstQuota: false,
    advanceNoticeDays: 10,
    applicableRoles: null,
  },
  research: {
    key: 'research',
    label: 'Research Visit',
    requiresDocument: true,
    documentRequiredAboveDays: null,
    maxDaysPerInstance: 30,
    continuousStretchCap: null,
    subCapDays: null,
    countsAgainstQuota: false,
    advanceNoticeDays: 10,
    applicableRoles: SCHOLAR_ROLES,
  },
  maternity: {
    key: 'maternity',
    label: 'Maternity Leave',
    requiresDocument: true,
    documentRequiredAboveDays: 0,
    maxDaysPerInstance: 180,
    continuousStretchCap: 180,
    subCapDays: null,
    countsAgainstQuota: false,
    advanceNoticeDays: 10,
    oncePerTenure: true,
    applicableRoles: SCHOLAR_ROLES,
  },
  paternity: {
    key: 'paternity',
    label: 'Paternity Leave',
    requiresDocument: true,
    documentRequiredAboveDays: 0,
    maxDaysPerInstance: 15,
    continuousStretchCap: 15,
    subCapDays: null,
    countsAgainstQuota: false,
    advanceNoticeDays: 10,
    oncePerTenure: true,
    applicableRoles: SCHOLAR_ROLES,
  },
  special: {
    key: 'special',
    label: 'Special Leave (bereavement, family)',
    requiresDocument: true,
    documentRequiredAboveDays: null,
    maxDaysPerInstance: 10,
    continuousStretchCap: null,
    subCapDays: 10,
    countsAgainstQuota: true,
    advanceNoticeDays: 0,
    applicableRoles: null,
  },
}

/**
 * Leave types that exist in `leave_types` and on historical `leave_requests`
 * rows but are no longer offered. Half-day leave was withdrawn from new
 * requests; the DB row and the `half_day_*` columns stay because approved and
 * published records are immutable and still print from them, and deleting the
 * row would orphan those rows. Labels live here so history keeps a human name.
 */
export const RETIRED_LEAVE_TYPE_LABELS: Readonly<Record<string, string>> = {
  half_day: 'Half Day',
}

/** Master annual quota in days (IIT Mandi Clause 4: 30 days Personal Leave / AY). */
export const ANNUAL_QUOTA_DAYS = 30

/** Clause 1: minimum advance notice in calendar days for planned leave. */
export const ADVANCE_NOTICE_DAYS = 10

/** Medical leave requires supporting clinical proof / Medical Officer verification. */
export const MEDICAL_DOCUMENT_THRESHOLD_DAYS = 0

/**
 * Clause 15: School/Centre Chair sanctions Personal/Casual/Vacation (Half-Day
 * was in this group before it was retired); Dean (Academics) sanctions Medical,
 * Maternity, Paternity, Special, Duty, Research (endorsed & forwarded via
 * Chairperson, CQST).
 */
export function sanctioningAuthorityFor(leaveType: LeaveTypeKey): SanctioningAuthority {
  switch (leaveType) {
    case 'personal':
    case 'casual':
    case 'vacation':
      return 'chair'
    case 'medical':
    case 'maternity':
    case 'paternity':
    case 'special':
    case 'duty':
    case 'research':
      return 'dean_academics'
  }
}

/** Eligible leave types for a given set of applicant roles. */
export function leaveTypesForRoles(
  roles: readonly RoleKey[],
): LeaveTypeConfig[] {
  return LEAVE_TYPES.map((key) => LEAVE_TYPE_CONFIG[key]).filter(
    (cfg) =>
      cfg.applicableRoles === null ||
      roles.some((role) => cfg.applicableRoles?.includes(role)),
  )
}

// ── Academic calendar (IIT Mandi Clause 3: 1 August – 31 July) ──────────────

/** Current calendar date in IST (`Asia/Kolkata`, UTC+05:30) as `YYYY-MM-DD`. */
export function todayIST(now: Date = new Date()): string {
  return new Date(now.getTime() + 330 * 60_000).toISOString().slice(0, 10)
}

/**
 * Mirrors `app.academic_year_for()` (`0015`): IIT Mandi academic year runs
 * 1 August – 31 July (`month >= 8` -> `YYYY-(YY+1)`).
 */
export function academicYearFor(date?: Date): string {
  const target = date ?? new Date(`${todayIST()}T00:00:00Z`)
  const year =
    target.getUTCMonth() >= 7 ? target.getUTCFullYear() : target.getUTCFullYear() - 1
  return `${year}-${String((year + 1) % 100).padStart(2, '0')}`
}

/**
 * First half (1): 1 August – 31 January.
 * Second half (2): 1 February – 31 July.
 */
export function academicHalfFor(date?: Date | string): 1 | 2 {
  const target =
    typeof date === 'string'
      ? new Date(`${date.slice(0, 10)}T00:00:00Z`)
      : (date ?? new Date(`${todayIST()}T00:00:00Z`))
  const month = target.getUTCMonth() + 1
  return month >= 8 || month === 1 ? 1 : 2
}

/**
 * Informational pro-rata entitlement for mid-year joiners (Clause 3).
 * Returns `annualQuota` when `joinedOn` is null or prior to the AY start (1 Aug),
 * `0` if after AY end (31 Jul), else proportional days rounded to nearest 0.5.
 */
export function proratedEntitlement(
  joinedOn: string | null,
  academicYear: string,
  annualQuota: number = ANNUAL_QUOTA_DAYS,
): number {
  if (!joinedOn || !isIsoDate(joinedOn)) return annualQuota
  const match = /^(\d{4})-\d{2}$/.exec(academicYear)
  if (!match) return annualQuota

  const startYear = Number(match[1])
  const ayStart = `${startYear}-08-01`
  const ayEnd = `${startYear + 1}-07-31`

  if (joinedOn <= ayStart) return annualQuota
  if (joinedOn > ayEnd) return 0

  const totalAyDays = inclusiveDays(ayStart, ayEnd)
  const remainingDays = inclusiveDays(joinedOn, ayEnd)
  if (totalAyDays <= 0 || remainingDays <= 0) return 0

  return Math.min(annualQuota, round((annualQuota * remainingDays) / totalAyDays))
}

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

/** Statuses that hold days and therefore participate in overlap/stretch/clubbing checks. */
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
  role: 'advisor' | 'office' | 'chair' | 'project'
  label: string
}

/**
 * Faculty/office submit their own leave, verified by the office and decided by
 * the chair. Scholars and project staff are recommended by their advisor and
 * decided/forwarded by the chair.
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

function addDaysIso(iso: string, delta: number): string {
  const ms = Date.parse(`${iso.slice(0, 10)}T00:00:00Z`) + delta * 86_400_000
  return new Date(ms).toISOString().slice(0, 10)
}

function calendarDiffDays(fromIso: string, toIso: string): number {
  const from = Date.parse(`${fromIso.slice(0, 10)}T00:00:00Z`)
  const to = Date.parse(`${toIso.slice(0, 10)}T00:00:00Z`)
  return Math.floor((to - from) / 86_400_000)
}

export interface SaturdayHolidayAdjustment {
  startsOn: string
  endsOn: string
  adjustedStart: boolean
  adjustedEnd: boolean
  /** Alert shown to the student when a Saturday endpoint was moved to Friday. */
  message: string | null
}

/**
 * Saturday is a holiday in the centre's working week. A request endpoint that
 * falls on Saturday is moved one day back to Friday and the student is warned,
 * so leave starts/ends on a working day instead of being recorded on a holiday.
 */
export function adjustSaturdayHoliday(
  startsOn: string,
  endsOn: string,
): SaturdayHolidayAdjustment {
  let nextStart = startsOn
  let nextEnd = endsOn
  let adjustedStart = false
  let adjustedEnd = false

  if (isIsoDate(startsOn) && new Date(`${startsOn}T00:00:00Z`).getUTCDay() === 6) {
    nextStart = addDaysIso(startsOn, -1)
    adjustedStart = true
  }
  if (isIsoDate(endsOn) && new Date(`${endsOn}T00:00:00Z`).getUTCDay() === 6) {
    nextEnd = addDaysIso(endsOn, -1)
    adjustedEnd = true
  }

  const parts: string[] = []
  if (adjustedStart) {
    parts.push(`the start date was a Saturday holiday and has been moved back to Friday (${nextStart})`)
  }
  if (adjustedEnd) {
    parts.push(`the end date was a Saturday holiday and has been moved back to Friday (${nextEnd})`)
  }

  return {
    startsOn: nextStart,
    endsOn: nextEnd,
    adjustedStart,
    adjustedEnd,
    message:
      parts.length > 0
        ? `Saturday is a centre holiday, so ${parts.join('; ')}.`
        : null,
  }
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
 * Total chargeable days. Half-days subtract 0.5 from the first and/or last day.
 * The flags remain supported only to recompute and print historical rows; new
 * requests are refused in `validateLeaveRequest`. A request that nets to zero
 * is refused rather than silently becoming a full day of leave.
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

// ── Overlap, advance notice, continuous stretch & clubbing ──────────────────

export interface LeaveWindow {
  id: string
  startsOn: string
  endsOn: string
  status: LeaveStatus
  reference?: string
  leaveType?: string
  totalDays?: number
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

export type AdvanceNoticeResult =
  | { ok: true }
  | {
      ok: false
      code: 'advance_notice' | 'emergency_reason_required' | 'past_start'
      message: string
    }

/**
 * Clause 1: planned leave requires advance notice (10 days), unless an
 * emergency exception applies. A start date before today is never valid — the
 * earliest a request may begin is today, and a notice-bearing type must begin
 * at least `advanceNoticeDays` from today.
 */
export function checkAdvanceNotice(
  input: { leaveType: LeaveTypeKey; startsOn: string },
  today: string,
  options: { emergencyException?: boolean; emergencyReason?: string } = {},
): AdvanceNoticeResult {
  const config = LEAVE_TYPE_CONFIG[input.leaveType]
  if (!config || !isIsoDate(today) || !isIsoDate(input.startsOn)) {
    return { ok: true }
  }

  const noticeDays = calendarDiffDays(today, input.startsOn)

  if (noticeDays < 0) {
    return {
      ok: false,
      code: 'past_start',
      message: `${config.label} cannot start before today (${formatDay(today)}).`,
    }
  }

  if (config.advanceNoticeDays <= 0) {
    return { ok: true }
  }

  if (noticeDays >= config.advanceNoticeDays) {
    return { ok: true }
  }

  if (options.emergencyException === true) {
    if ((options.emergencyReason ?? '').trim().length >= 10) {
      return { ok: true }
    }
    return {
      ok: false,
      code: 'emergency_reason_required',
      message:
        'Give an emergency justification (at least 10 characters) when applying within 10 days of the start date.',
    }
  }

  return {
    ok: false,
    code: 'advance_notice',
    message:
      `${config.label} requires at least ${config.advanceNoticeDays} days' advance notice ` +
      '(IIT Mandi Clause 1). Tick the emergency exception with a reason if urgent.',
  }
}

export type StretchResult =
  | { ok: true; stretchDays: number }
  | { ok: false; code: 'over_stretch_cap'; stretchDays: number; message: string }

/**
 * Clause 4: a single continuous stretch of Personal Leave must not exceed 21 days
 * in a semester (`academicHalfFor`). Merges strictly calendar-adjacent
 * (`prev.endsOn + 1 day === curr.startsOn`) live windows of the same `leaveType`
 * in the same academic year and half.
 */
export function checkContinuousStretch(
  existing: ReadonlyArray<LeaveWindow>,
  candidate: {
    startsOn: string
    endsOn: string
    leaveType: LeaveTypeKey
    days: number
    ignoreId?: string
  },
  stretchCap: number | null,
): StretchResult {
  if (stretchCap === null) return { ok: true, stretchDays: candidate.days }

  const candidateDate = new Date(`${candidate.startsOn}T00:00:00Z`)
  const candidateAy = academicYearFor(candidateDate)
  const candidateHalf = academicHalfFor(candidateDate)

  interface Segment {
    startsOn: string
    endsOn: string
    days: number
    isCandidate: boolean
  }

  const segments: Segment[] = [
    {
      startsOn: candidate.startsOn,
      endsOn: candidate.endsOn,
      days: candidate.days,
      isCandidate: true,
    },
  ]

  for (const window of existing) {
    if (candidate.ignoreId && window.id === candidate.ignoreId) continue
    if (!LIVE_STATUSES.has(window.status)) continue
    if (window.leaveType !== candidate.leaveType) continue
    if (!isIsoDate(window.startsOn) || !isIsoDate(window.endsOn)) continue

    const winDate = new Date(`${window.startsOn}T00:00:00Z`)
    if (academicYearFor(winDate) !== candidateAy) continue
    if (academicHalfFor(winDate) !== candidateHalf) continue

    segments.push({
      startsOn: window.startsOn,
      endsOn: window.endsOn,
      days: window.totalDays ?? inclusiveDays(window.startsOn, window.endsOn),
      isCandidate: false,
    })
  }

  segments.sort((a, b) =>
    a.startsOn < b.startsOn ? -1 : a.startsOn > b.startsOn ? 1 : 0,
  )

  let runEnd = ''
  let runDays = 0
  let runHasCandidate = false
  let candidateStretchDays = candidate.days

  for (const seg of segments) {
    const adjacentOrTouch =
      runEnd !== '' &&
      (addDaysIso(runEnd, 1) === seg.startsOn || seg.startsOn <= runEnd)

    if (adjacentOrTouch) {
      if (seg.endsOn > runEnd) runEnd = seg.endsOn
      runDays = round(runDays + seg.days)
      runHasCandidate = runHasCandidate || seg.isCandidate
    } else {
      if (runHasCandidate) candidateStretchDays = runDays
      runEnd = seg.endsOn
      runDays = seg.days
      runHasCandidate = seg.isCandidate
    }
  }
  if (runHasCandidate) candidateStretchDays = runDays

  if (candidateStretchDays > stretchCap) {
    return {
      ok: false,
      code: 'over_stretch_cap',
      stretchDays: candidateStretchDays,
      message:
        `A continuous stretch of ${LEAVE_TYPE_CONFIG[candidate.leaveType].label} cannot exceed ` +
        `${trim(stretchCap)} days in a semester (this stretch totals ${trim(candidateStretchDays)} days).`,
    }
  }

  return { ok: true, stretchDays: candidateStretchDays }
}

export type ClubbingResult =
  | { ok: true }
  | { ok: false; code: 'clubbing_prohibited'; window: LeaveWindow; message: string }

/**
 * Clause 11: clubbing of two different kinds of leave is not permissible.
 * Rejects when the candidate is strictly calendar-adjacent
 * (`prev.endsOn + 1 day === startsOn` or `endsOn + 1 day === next.startsOn`)
 * to a live window of a different `leaveType`. Weekend/holiday gaps remain
 * permitted per Clause 10 (prefix/suffix holidays).
 */
export function checkClubbing(
  existing: ReadonlyArray<LeaveWindow>,
  candidate: {
    startsOn: string
    endsOn: string
    leaveType: LeaveTypeKey
    ignoreId?: string
  },
): ClubbingResult {
  for (const window of existing) {
    if (candidate.ignoreId && window.id === candidate.ignoreId) continue
    if (!LIVE_STATUSES.has(window.status)) continue
    if (!window.leaveType || window.leaveType === candidate.leaveType) continue
    if (!isIsoDate(window.startsOn) || !isIsoDate(window.endsOn)) continue

    const immediatelyBefore = addDaysIso(window.endsOn, 1) === candidate.startsOn
    const immediatelyAfter = addDaysIso(candidate.endsOn, 1) === window.startsOn

    if (immediatelyBefore || immediatelyAfter) {
      const otherLabel = leaveTypeLabelFor(window.leaveType)
      const refLabel = window.reference ? ` (${window.reference})` : ''
      return {
        ok: false,
        code: 'clubbing_prohibited',
        window,
        message:
          `Different leave types cannot be clubbed on consecutive days ` +
          `(IIT Mandi Clause 11): adjacent to ${otherLabel}${refLabel} ` +
          `(${formatDay(window.startsOn)} – ${formatDay(window.endsOn)}).`,
      }
    }
  }

  return { ok: true }
}

// ── Full validation ─────────────────────────────────────────────────────────

export interface ValidationContext {
  balance: Balance
  existing: ReadonlyArray<LeaveWindow>
  hasDocument: boolean
  ignoreId?: string
  quota?: number
  /** Days already taken of this type this academic year, when the caller has it. */
  typeUsedDays?: number
  /** Lifetime count of non-cancelled/non-rejected/non-withdrawn uses (for maternity/paternity). */
  priorLifetimeUses?: number
  /** Current IST date (`YYYY-MM-DD`). When supplied, 10-day advance notice is enforced. */
  today?: string
  /** Applicant's active roles. When supplied, `applicableRoles` is enforced. */
  applicantRoles?: readonly RoleKey[]
  emergencyException?: boolean
  emergencyReason?: string
}

export type ValidationIssue = {
  field:
    | 'dates'
    | 'type'
    | 'document'
    | 'quota'
    | 'limit'
    | 'notice'
    | 'declaration'
    | 'station'
    | 'ta'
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
    // Only a historical row can reach here (e.g. a returned `half_day` request
    // resubmitted after the type was retired), so name the remedy.
    const retiredLabel = RETIRED_LEAVE_TYPE_LABELS[input.leaveType]
    return {
      ok: false,
      issues: [
        {
          field: 'type',
          code: retiredLabel ? 'type_retired' : 'unknown_type',
          message: retiredLabel
            ? `${retiredLabel} is no longer offered. Raise a new full-day request.`
            : 'Choose a leave type.',
        },
      ],
    }
  }

  if (
    context.applicantRoles !== undefined &&
    config.applicableRoles !== null &&
    !context.applicantRoles.some((role) => config.applicableRoles?.includes(role))
  ) {
    issues.push({
      field: 'type',
      code: 'role_not_eligible',
      message: `${config.label} is not available for your role.`,
    })
  }

  if (
    config.oncePerTenure &&
    context.priorLifetimeUses !== undefined &&
    context.priorLifetimeUses > 0
  ) {
    issues.push({
      field: 'type',
      code: 'once_per_tenure',
      message: `${config.label} can only be availed once during your tenure (IIT Mandi Clause 8–9).`,
    })
  }

  const daysResult = computeTotalDays(input)
  if (!daysResult.ok) {
    issues.push({ field: 'dates', code: daysResult.code, message: daysResult.message })
    return { ok: false, issues }
  }

  const days = daysResult.days

  // Half-day leave was withdrawn from the portal. Historical rows keep their
  // labels, but a new or corrected request may only cover whole calendar days.
  if (input.halfDayStart === true || input.halfDayEnd === true) {
    issues.push({
      field: 'dates',
      code: 'half_day_removed',
      message: 'Half-day leave is no longer offered. Choose a full day.',
    })
  }

  if (days > config.maxDaysPerInstance) {
    issues.push({
      field: 'limit',
      code: 'over_instance_limit',
      message: `${config.label} is limited to ${trim(config.maxDaysPerInstance)} days in one request.`,
    })
  }

  if (context.today) {
    const notice = checkAdvanceNotice(
      { leaveType: input.leaveType, startsOn: input.startsOn },
      context.today,
      {
        emergencyException: context.emergencyException,
        emergencyReason: context.emergencyReason,
      },
    )
    if (!notice.ok) {
      issues.push({ field: 'notice', code: notice.code, message: notice.message })
    }
  }

  const documentRequired =
    config.requiresDocument &&
    (config.documentRequiredAboveDays === null || days > config.documentRequiredAboveDays)

  if (documentRequired && !context.hasDocument) {
    issues.push({
      field: 'document',
      code: 'document_required',
      message:
        input.leaveType === 'medical'
          ? 'Medical leave requires a medical certificate or clinical prescription.'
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

  const stretch = checkContinuousStretch(
    context.existing,
    {
      startsOn: input.startsOn,
      endsOn: input.endsOn,
      leaveType: input.leaveType,
      days,
      ignoreId: context.ignoreId,
    },
    config.continuousStretchCap,
  )
  if (!stretch.ok) {
    issues.push({ field: 'limit', code: stretch.code, message: stretch.message })
  }

  const clubbing = checkClubbing(context.existing, {
    startsOn: input.startsOn,
    endsOn: input.endsOn,
    leaveType: input.leaveType,
    ignoreId: context.ignoreId,
  })
  if (!clubbing.ok) {
    issues.push({ field: 'dates', code: clubbing.code, message: clubbing.message })
  }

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
          Math.max(0, config.subCapDays - context.typeUsedDays),
        )}.`,
    })
  }

  let availableAfter = availableDays(context.balance)
  if (config.countsAgainstQuota) {
    const quota = checkQuota(context.balance, days, context.quota)
    if (!quota.ok) {
      issues.push({ field: 'quota', code: quota.code, message: quota.message })
      return { ok: false, issues }
    }
    availableAfter = quota.availableAfter
  }

  if (issues.length > 0) return { ok: false, issues }

  return { ok: true, days, availableAfter }
}

// ── Input schema ────────────────────────────────────────────────────────────

export const leaveRequestSchema = z
  .object({
    leaveType: z.enum(LEAVE_TYPES),
    startsOn: z.string().regex(ISO_DATE, 'Use YYYY-MM-DD'),
    endsOn: z.string().regex(ISO_DATE, 'Use YYYY-MM-DD'),
    // Kept so an older payload still parses. A true value is rejected by
    // `validateLeaveRequest` (`half_day_removed`) rather than silently coerced
    // into a full-day charge.
    halfDayStart: z.boolean().default(false),
    halfDayEnd: z.boolean().default(false),
    reason: z
      .string()
      .trim()
      .min(10, 'Give at least a sentence so the approver has context.')
      .max(2000),
    leavingStation: z.boolean().default(false),
    destination: z.string().trim().max(200).optional(),
    contactDuringLeave: z.string().trim().max(200).optional(),
    taDutyHeld: z.boolean().default(false),
    taSupervisorId: z
      .string()
      .regex(
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
        'Choose the TA supervisor from the directory.',
      )
      .optional(),
    taSupervisorName: z.string().trim().max(160).optional(),
    taArrangement: z.string().trim().max(500).optional(),
    apcDcNote: z.string().trim().max(500).optional(),
    medicalOfficerVerified: z.boolean().default(false),
    fitnessCertificateSubmitted: z.boolean().default(false),
    emergencyException: z.boolean().default(false),
    emergencyReason: z.string().trim().max(500).optional(),
    priorSanctionAcknowledged: z.boolean().default(false),
  })
  .strict()
  .superRefine((data, ctx) => {
    if (data.leavingStation) {
      if (!data.destination || data.destination.trim().length < 2) {
        ctx.addIssue({
          code: 'custom',
          path: ['destination'],
          message: 'Enter your outstation address/destination when leaving station.',
        })
      }
      if (!data.contactDuringLeave || data.contactDuringLeave.trim().length < 5) {
        ctx.addIssue({
          code: 'custom',
          path: ['contactDuringLeave'],
          message: 'Enter a contact phone number or address while away from campus.',
        })
      }
    }

    if (data.taDutyHeld) {
      if (!data.taSupervisorName || data.taSupervisorName.trim().length < 2) {
        ctx.addIssue({
          code: 'custom',
          path: ['taSupervisorName'],
          message: 'Name your TA Supervisor when TA duties are held.',
        })
      }
      if (!data.taArrangement || data.taArrangement.trim().length < 5) {
        ctx.addIssue({
          code: 'custom',
          path: ['taArrangement'],
          message: 'Describe the alternate TA arrangement during your absence.',
        })
      }
    }

    if (data.emergencyException) {
      if (!data.emergencyReason || data.emergencyReason.trim().length < 10) {
        ctx.addIssue({
          code: 'custom',
          path: ['emergencyReason'],
          message: 'State the emergency justification (at least 10 characters).',
        })
      }
    }

    if (!data.priorSanctionAcknowledged) {
      ctx.addIssue({
        code: 'custom',
        path: ['priorSanctionAcknowledged'],
        message:
          'You must acknowledge that you will not leave campus before official sanction (IIT Mandi Clause 1).',
      })
    }
  })

export type LeaveRequestInput = z.infer<typeof leaveRequestSchema>

// ── Presentation helpers ────────────────────────────────────────────────────

function round(value: number) {
  return Math.round(value * 2) / 2
}

function trim(value: number) {
  return Number.isInteger(value) ? String(value) : value.toFixed(1)
}

/**
 * Human label for a stored leave type key, including retired types so a
 * historical `half_day` row still reads "Half Day" instead of a raw key.
 */
export function leaveTypeLabelFor(key: string): string {
  if (key in LEAVE_TYPE_CONFIG) {
    return LEAVE_TYPE_CONFIG[key as LeaveTypeKey].label
  }
  return RETIRED_LEAVE_TYPE_LABELS[key] ?? key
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

// `half_day` stays so a historical short request is still assessed the same way.
const BRIDGE_EXEMPT_TYPES = new Set<string>(['personal', 'casual', 'half_day', 'special'])

export interface BridgeExemptionResult {
  eligible: boolean
  isFriToMon: boolean
  weekendDays: number
  holidayDays: number
  exemptDays: number
}

/**
 * Computes whether a short consecutive leave (<= 7 calendar days, not a long
 * leave type such as maternity/paternity/research/vacation/medical/duty)
 * bridges Saturday+Sunday (e.g. Friday to Monday) or academic public holidays.
 * Only when the office accepts the exemption are those days excluded from count.
 */
export function computeBridgeExemption(
  startsOn: string,
  endsOn: string,
  leaveType: string,
  holidayDates: ReadonlySet<string> = new Set(),
): BridgeExemptionResult {
  if (!BRIDGE_EXEMPT_TYPES.has(leaveType)) {
    return { eligible: false, isFriToMon: false, weekendDays: 0, holidayDays: 0, exemptDays: 0 }
  }

  const start = new Date(`${startsOn}T00:00:00Z`)
  const end = new Date(`${endsOn}T00:00:00Z`)
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || end < start) {
    return { eligible: false, isFriToMon: false, weekendDays: 0, holidayDays: 0, exemptDays: 0 }
  }

  const spanDays = Math.round((end.getTime() - start.getTime()) / 86_400_000) + 1
  if (spanDays > 7) {
    // Only for consecutive short exceptions — not long leaves.
    return { eligible: false, isFriToMon: false, weekendDays: 0, holidayDays: 0, exemptDays: 0 }
  }

  let weekendDays = 0
  let holidayDays = 0
  const isFriToMon = start.getUTCDay() === 5 && end.getUTCDay() === 1 && spanDays === 4

  for (let i = 0; i < spanDays; i++) {
    const d = new Date(start.getTime() + i * 86_400_000)
    const dow = d.getUTCDay()
    const iso = d.toISOString().slice(0, 10)
    if (dow === 0 || dow === 6) {
      weekendDays += 1
    } else if (holidayDates.has(iso)) {
      holidayDays += 1
    }
  }

  const exemptDays = weekendDays + holidayDays
  return {
    eligible: isFriToMon || exemptDays > 0,
    isFriToMon,
    weekendDays,
    holidayDays,
    exemptDays,
  }
}
