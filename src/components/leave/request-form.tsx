'use client'

import {
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
  type ReactNode,
} from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { Check, CircleAlert, Info, Paperclip } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Field, fieldDescribedBy } from '@/components/ui/field'
import { Input, Textarea } from '@/components/ui/input'
import { Select } from '@/components/ui/select'
import { StatusStamp } from '@/components/ui/stamp'
import type { RoleKey } from '@/lib/rbac'
import { cn } from '@/lib/utils'
import {
  academicHalfFor,
  academicYearFor,
  adjustSaturdayHoliday,
  availableDays,
  checkAdvanceNotice,
  checkClubbing,
  checkContinuousStretch,
  checkQuota,
  computeTotalDays,
  findOverlap,
  LEAVE_TYPE_CONFIG,
  leaveRequestSchema,
  leaveTypesForRoles,
  proratedEntitlement,
  sanctioningAuthorityFor,
  todayIST,
  validateLeaveRequest,
  type Balance,
  type LeaveTypeKey,
  type LeaveWindow,
  type ValidationIssue,
} from '@/server/services/leave-policy'
import { previewLeaveContext, submitLeaveRequest } from '@/server/actions/leave'

import {
  academicHalfLabel,
  academicYearLabel,
  LEAVE_COPY,
  sanctioningAuthorityLabel,
} from './copy'
import type { PersonOption, TypeUsage } from './types'

export interface RequestFormProps {
  /** The signed-in person: the default applicant. */
  initialApplicantId: string
  /** The signed-in viewer; proxy is any other id. */
  selfId?: string
  initialBalance: Balance
  initialExisting: LeaveWindow[]
  initialApplicantRoles?: readonly RoleKey[]
  initialTypeUsage?: Record<string, TypeUsage>
  initialJoinedOn?: string | null
  initialFundingSource?: string | null
  initialHasPrimaryAdvisor?: boolean
  initialHasProjectLead?: boolean
  /** Everyone the caller may raise for. One entry for self-only applicants. */
  people: readonly PersonOption[]
  canRaiseFor: boolean
  academicYear: string
  today?: string
}

interface FormState {
  leaveType: LeaveTypeKey
  startsOn: string
  endsOn: string
  reason: string
  leavingStation: boolean
  destination: string
  contactDuringLeave: string
  taDutyHeld: boolean
  taSupervisorId: string
  taSupervisorName: string
  taArrangement: string
  apcDcNote: string
  medicalOfficerVerified: boolean
  fitnessCertificateSubmitted: boolean
  emergencyException: boolean
  emergencyReason: string
  priorSanctionAcknowledged: boolean
}

interface Context {
  balance: Balance
  existing: LeaveWindow[]
  applicantRoles: readonly RoleKey[]
  typeUsage: Record<string, TypeUsage>
  joinedOn: string | null
  fundingSource: string | null
  hasActivePrimaryAdvisor: boolean
  hasActiveProjectLead: boolean
}

interface Preview extends Context {
  applicantId: string
}

const MAX_DOCUMENT_BYTES = 10 * 1024 * 1024

function defaultLeaveTypeForRoles(roles: readonly RoleKey[]): LeaveTypeKey {
  const eligible =
    roles.length > 0 ? leaveTypesForRoles(roles) : Object.values(LEAVE_TYPE_CONFIG)
  if (eligible.some((t) => t.key === 'personal')) return 'personal'
  if (eligible.some((t) => t.key === 'casual')) return 'casual'
  return eligible[0]?.key ?? 'personal'
}

function makeInitialState(roles: readonly RoleKey[]): FormState {
  return {
    leaveType: defaultLeaveTypeForRoles(roles),
    startsOn: '',
    endsOn: '',
    reason: '',
    leavingStation: false,
    destination: '',
    contactDuringLeave: '',
    taDutyHeld: false,
    taSupervisorId: '',
    taSupervisorName: '',
    taArrangement: '',
    apcDcNote: '',
    medicalOfficerVerified: false,
    fitnessCertificateSubmitted: false,
    emergencyException: false,
    emergencyReason: '',
    priorSanctionAcknowledged: false,
  }
}

function academicYearOf(isoDate: string): string | null {
  const date = new Date(`${isoDate.slice(0, 10)}T00:00:00Z`)
  if (Number.isNaN(date.getTime())) return null
  return academicYearFor(date)
}

/**
 * Live IIT Mandi leave application calculator & form.
 */
export function RequestForm({
  initialApplicantId,
  selfId = initialApplicantId,
  initialBalance,
  initialExisting,
  initialApplicantRoles = [],
  initialTypeUsage = {},
  initialJoinedOn = null,
  initialFundingSource = null,
  initialHasPrimaryAdvisor = true,
  initialHasProjectLead = false,
  people,
  canRaiseFor,
  academicYear,
  today: todayProp,
}: RequestFormProps) {
  const router = useRouter()
  const fileInput = useRef<HTMLInputElement>(null)
  const today = todayProp ?? todayIST()

  const [values, setValues] = useState<FormState>(() =>
    makeInitialState(initialApplicantRoles),
  )
  const [applicantId, setApplicantId] = useState(initialApplicantId)
  const [preview, setPreview] = useState<Preview | null>(null)
  const [contextBusy, setContextBusy] = useState(false)
  const [contextNote, setContextNote] = useState<string | null>(null)
  const [onBehalfNote, setOnBehalfNote] = useState('')
  const [document, setDocument] = useState<File | null>(null)
  const [issues, setIssues] = useState<ValidationIssue[]>([])
  const [saturdayNotice, setSaturdayNotice] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [submitted, setSubmitted] = useState<{ id: string; ref: string } | null>(null)

  const isProxy = applicantId !== selfId
  const activePreview = preview?.applicantId === applicantId ? preview : null
  const balance = activePreview?.balance ?? initialBalance
  const existing = activePreview?.existing ?? initialExisting
  const applicantRoles = activePreview?.applicantRoles ?? initialApplicantRoles
  const typeUsage = activePreview?.typeUsage ?? initialTypeUsage
  const joinedOn = activePreview?.joinedOn ?? initialJoinedOn
  const fundingSource = activePreview?.fundingSource ?? initialFundingSource
  const hasActivePrimaryAdvisor =
    activePreview?.hasActivePrimaryAdvisor ?? initialHasPrimaryAdvisor
  const hasActiveProjectLead =
    activePreview?.hasActiveProjectLead ?? initialHasProjectLead

  const availableTypes = useMemo(() => {
    if (applicantRoles.length === 0) return Object.values(LEAVE_TYPE_CONFIG)
    const filtered = leaveTypesForRoles(applicantRoles)
    return filtered.length > 0 ? filtered : Object.values(LEAVE_TYPE_CONFIG)
  }, [applicantRoles])

  const config = LEAVE_TYPE_CONFIG[values.leaveType]
  const sanctioningAuthority = sanctioningAuthorityFor(values.leaveType)
  const currentTypeUsage = typeUsage[values.leaveType] ?? { ayDays: 0, lifetimeCount: 0 }

  const startYear = values.startsOn ? academicYearOf(values.startsOn) : null
  const effectiveYear = startYear ?? academicYear
  const effectiveHalf = academicHalfFor(values.startsOn || today)
  const crossYear = startYear !== null && startYear !== academicYear
  const proRataDays = proratedEntitlement(joinedOn, effectiveYear, balance.entitled)
  const isScholar = applicantRoles.some((r) =>
    r === 'phd' ||
    r === 'iphd' ||
    r === 'joint_phd' ||
    r === 'mtech' ||
    r === 'mtech_coursework' ||
    r === 'postdoc' ||
    r === 'project_staff',
  )
  const isDepartmentScholar = applicantRoles.some((r) =>
    r === 'phd' ||
    r === 'iphd' ||
    r === 'joint_phd' ||
    r === 'mtech' ||
    r === 'mtech_coursework' ||
    r === 'postdoc',
  )
  const isProjectMember = applicantRoles.includes('project_staff') && !isDepartmentScholar
  const isSupervised = hasActivePrimaryAdvisor || (isProjectMember && hasActiveProjectLead)
  const stageOneLabel = isProjectMember
    ? 'Project PI — final decision'
    : isScholar
      ? 'Faculty Advisor'
      : 'Office'
  const isProjectFunded =
    applicantRoles.includes('project_staff') ||
    (fundingSource !== null && fundingSource.toLowerCase().includes('project'))

  const derived = useMemo(() => {
    if (contextBusy) return null
    if (!values.startsOn || !values.endsOn) return null

    const days = computeTotalDays({
      startsOn: values.startsOn,
      endsOn: values.endsOn,
    })

    if (!days.ok) return { days, overlap: null, quota: null, notice: null, stretch: null, clubbing: null } as const

    return {
      days,
      overlap: findOverlap(existing, {
        startsOn: values.startsOn,
        endsOn: values.endsOn,
      }),
      quota: config.countsAgainstQuota ? checkQuota(balance, days.days) : null,
      notice: checkAdvanceNotice(
        { leaveType: values.leaveType, startsOn: values.startsOn },
        today,
        {
          emergencyException: values.emergencyException,
          emergencyReason: values.emergencyReason,
        },
      ),
      stretch: checkContinuousStretch(
        existing,
        {
          startsOn: values.startsOn,
          endsOn: values.endsOn,
          leaveType: values.leaveType,
          days: days.days,
        },
        config.continuousStretchCap,
      ),
      clubbing: checkClubbing(existing, {
        startsOn: values.startsOn,
        endsOn: values.endsOn,
        leaveType: values.leaveType,
      }),
    } as const
  }, [values, balance, existing, contextBusy, config, today])

  const shortNotice = useMemo(() => {
    if (config.advanceNoticeDays <= 0 || !values.startsOn) return false
    const check = checkAdvanceNotice(
      { leaveType: values.leaveType, startsOn: values.startsOn },
      today,
    )
    return !check.ok
  }, [config.advanceNoticeDays, values.leaveType, values.startsOn, today])

  function set<K extends keyof FormState>(key: K, value: FormState[K]) {
    setValues((current) => ({ ...current, [key]: value }))
    setIssues([])
    setError(null)
  }

  function onDateChange(field: 'startsOn' | 'endsOn', value: string) {
    const other = field === 'startsOn' ? values.endsOn : values.startsOn
    const start = field === 'startsOn' ? value : other
    const end = field === 'endsOn' ? value : other
    if (!start || !end) {
      set(field, value)
      setSaturdayNotice(null)
      return
    }
    const adjusted = adjustSaturdayHoliday(start, end)
    setValues((current) => ({
      ...current,
      startsOn: field === 'startsOn' ? adjusted.startsOn : current.startsOn,
      endsOn: field === 'endsOn' ? adjusted.endsOn : current.endsOn,
    }))
    setIssues([])
    setError(null)
    setSaturdayNotice(adjusted.message)
  }

  function issueFor(field: ValidationIssue['field']) {
    return issues.find((issue) => issue.field === field)?.message
  }

  async function chooseApplicant(id: string) {
    if (id === applicantId) return

    setApplicantId(id)
    setPreview(null)
    setIssues([])
    setError(null)
    setContextNote(null)

    if (id === selfId) {
      const nextDefault = defaultLeaveTypeForRoles(initialApplicantRoles)
      const eligibleKeys = new Set(leaveTypesForRoles(initialApplicantRoles).map((t) => t.key))
      if (eligibleKeys.size > 0 && !eligibleKeys.has(values.leaveType)) {
        setValues((curr) => ({ ...curr, leaveType: nextDefault }))
      }
      return
    }

    setContextBusy(true)
    try {
      const result = await previewLeaveContext(id, values.startsOn || undefined)
      if (result.ok) {
        const nextRoles = result.applicantRoles ?? []
        setPreview({
          applicantId: id,
          balance: result.balance,
          existing: result.existing,
          applicantRoles: nextRoles,
          typeUsage: result.typeUsage ?? {},
          joinedOn: result.joinedOn ?? null,
          fundingSource: result.fundingSource ?? null,
          hasActivePrimaryAdvisor: result.hasActivePrimaryAdvisor ?? true,
          hasActiveProjectLead: result.hasActiveProjectLead ?? false,
        })
        if (nextRoles.length > 0) {
          const eligibleKeys = new Set(leaveTypesForRoles(nextRoles).map((t) => t.key))
          if (eligibleKeys.size > 0 && !eligibleKeys.has(values.leaveType)) {
            setValues((curr) => ({
              ...curr,
              leaveType: defaultLeaveTypeForRoles(nextRoles),
            }))
          }
        }
      } else {
        setContextNote(result.message)
      }
    } finally {
      setContextBusy(false)
    }
  }

  function onFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0] ?? null
    setError(null)

    if (file && file.size > MAX_DOCUMENT_BYTES) {
      setError('The document is over 10 MB.')
      setDocument(null)
      return
    }

    setDocument(file)
  }

  async function onSubmit(event: FormEvent) {
    event.preventDefault()
    setError(null)

    if (isProxy && onBehalfNote.trim().length < 5) {
      setError('Say why you are raising this request on their behalf.')
      return
    }

    if (isScholar && !isSupervised) {
      setError(
        'No active primary Faculty Advisor is assigned to this scholar. Contact the office.',
      )
      return
    }

    const parsed = leaveRequestSchema.safeParse({
      leaveType: values.leaveType,
      startsOn: values.startsOn,
      endsOn: values.endsOn,
      reason: values.reason,
      leavingStation: values.leavingStation,
      destination: values.destination || undefined,
      contactDuringLeave: values.contactDuringLeave || undefined,
      taDutyHeld: values.taDutyHeld,
      taSupervisorId: values.taSupervisorId || undefined,
      taSupervisorName: values.taSupervisorName || undefined,
      taArrangement: values.taArrangement || undefined,
      apcDcNote: values.apcDcNote || undefined,
      medicalOfficerVerified: values.medicalOfficerVerified,
      fitnessCertificateSubmitted: values.fitnessCertificateSubmitted,
      emergencyException: values.emergencyException,
      emergencyReason: values.emergencyReason || undefined,
      priorSanctionAcknowledged: values.priorSanctionAcknowledged,
    })

    if (!parsed.success) {
      setIssues(
        parsed.error.issues.map((issue) => {
          const path = issue.path[0]
          const field: ValidationIssue['field'] =
            path === 'reason' || path === 'leaveType'
              ? 'type'
              : path === 'destination' || path === 'contactDuringLeave'
                ? 'station'
                : path === 'taSupervisorName' || path === 'taArrangement'
                  ? 'ta'
                  : path === 'emergencyReason'
                    ? 'notice'
                    : path === 'priorSanctionAcknowledged'
                      ? 'declaration'
                      : 'dates'
          return {
            field,
            code: 'invalid',
            message: issue.message,
          }
        }),
      )
      return
    }

    const result = validateLeaveRequest(parsed.data, {
      balance,
      existing,
      hasDocument: document !== null,
      typeUsedDays: currentTypeUsage.ayDays,
      priorLifetimeUses: currentTypeUsage.lifetimeCount,
      today,
      applicantRoles: applicantRoles.length > 0 ? applicantRoles : undefined,
      emergencyException: parsed.data.emergencyException,
      emergencyReason: parsed.data.emergencyReason,
    })

    if (!result.ok) {
      setIssues(result.issues)
      return
    }

    setIssues([])
    setBusy(true)

    try {
      const formData = new FormData()
      formData.set('leaveType', values.leaveType)
      formData.set('startsOn', values.startsOn)
      formData.set('endsOn', values.endsOn)
      // Half-day leave is retired; send explicit false so the action's boolean
      // parse is unambiguous for an older cached bundle.
      formData.set('halfDayStart', 'false')
      formData.set('halfDayEnd', 'false')
      formData.set('reason', values.reason)
      formData.set('leavingStation', String(values.leavingStation))
      formData.set('destination', values.destination)
      formData.set('contactDuringLeave', values.contactDuringLeave)
      formData.set('taDutyHeld', String(values.taDutyHeld))
      formData.set('taSupervisorId', values.taSupervisorId)
      formData.set('taSupervisorName', values.taSupervisorName)
      formData.set('taArrangement', values.taArrangement)
      formData.set('apcDcNote', values.apcDcNote)
      formData.set('medicalOfficerVerified', String(values.medicalOfficerVerified))
      formData.set(
        'fitnessCertificateSubmitted',
        String(values.fitnessCertificateSubmitted),
      )
      formData.set('emergencyException', String(values.emergencyException))
      formData.set('emergencyReason', values.emergencyReason)
      formData.set('priorSanctionAcknowledged', String(values.priorSanctionAcknowledged))
      if (isProxy) {
        formData.set('onBehalfOf', applicantId)
        formData.set('raisedByNote', onBehalfNote)
      }
      if (document) formData.set('document', document)

      const response = await submitLeaveRequest(formData)
      if (!response.ok) {
        setError(response.message)
        return
      }

      setSubmitted({ id: response.id, ref: response.ref })
      router.refresh()
    } finally {
      setBusy(false)
    }
  }

  if (submitted) {
    const tail = submitted.ref.split('/').pop() ?? submitted.id

    return (
      <div className="rounded-sm border border-success/40 bg-success-soft/50 p-6">
        <div className="flex items-start gap-3">
          <span className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-full border border-success text-success">
            <Check aria-hidden="true" strokeWidth={2} className="size-4" />
          </span>
          <div>
            <h2 className="font-display text-xl text-ink">Request submitted</h2>
            <p className="mt-1 font-mono text-[11px] tracking-wide text-ink-500">
              {submitted.ref}
            </p>
            <p className="mt-2 max-w-prose text-[13px] leading-relaxed text-ink-600">
              The request now sits at Stage 1 ({stageOneLabel}).
              Do not leave campus until official sanction is recorded.
            </p>
            <div className="mt-4 flex flex-wrap gap-2">
              <Link
                href={`/leave/${tail}`}
                className="rounded-xs border border-line bg-surface px-3 py-2 text-[12px] font-medium text-ink hover:border-line-strong"
              >
                Open the record
              </Link>
              <Link
                href="/leave"
                className="rounded-xs px-3 py-2 text-[12px] font-medium text-ink-500 hover:text-ink"
              >
                Back to leave
              </Link>
              <button
                type="button"
                onClick={() => {
                  setValues(makeInitialState(initialApplicantRoles))
                  setPreview(null)
                  setApplicantId(initialApplicantId)
                  setOnBehalfNote('')
                  setDocument(null)
                  setIssues([])
                  setError(null)
                  setSubmitted(null)
                }}
                className="rounded-xs px-3 py-2 text-[12px] font-medium text-ink-500 hover:text-ink"
              >
                Raise another
              </button>
            </div>
          </div>
        </div>
      </div>
    )
  }

  return (
    <form noValidate onSubmit={onSubmit} className="grid gap-8 lg:grid-cols-12">
      <div className="space-y-5 lg:col-span-7">
        {canRaiseFor && people.length > 1 ? (
          <div className="space-y-4 rounded-sm border border-line bg-paper px-4 py-4">
            <Field
              id="onBehalfOf"
              label="Whose leave is this?"
              hint="The applicant owns the record. Raising for someone else is recorded and watermarked."
            >
              <Select
                id="onBehalfOf"
                value={applicantId}
                onChange={(event) => void chooseApplicant(event.target.value)}
                disabled={contextBusy}
              >
                {people.map((person) => (
                  <option key={person.id} value={person.id}>
                    {person.id === selfId
                      ? `Myself — ${person.fullName}`
                      : `${person.fullName}${person.roleTitle ? ` · ${person.roleTitle}` : ''}`}
                  </option>
                ))}
              </Select>
            </Field>

            {isProxy ? (
              <Field
                id="raisedByNote"
                label="Why you are raising it"
                hint="At least a sentence. Shown to the applicant and both approvers."
                required
              >
                <Textarea
                  id="raisedByNote"
                  rows={2}
                  value={onBehalfNote}
                  onChange={(event) => {
                    setOnBehalfNote(event.target.value)
                    setError(null)
                  }}
                />
              </Field>
            ) : null}

            {contextNote ? <Notice tone="warning">{contextNote}</Notice> : null}
          </div>
        ) : null}

        {isScholar && !isSupervised ? (
          <Notice tone="danger">
            No active primary Faculty Advisor is assigned to this scholar. Leave cannot be
            submitted until the office assigns an advisor.
          </Notice>
        ) : null}

        <Field
          id="leaveType"
          label="Leave type"
          hint={`${config.label} · up to ${config.maxDaysPerInstance} day${
            config.maxDaysPerInstance === 1 ? '' : 's'
          } per request${
            config.continuousStretchCap
              ? ` · ${config.continuousStretchCap} d continuous stretch cap`
              : ''
          }${config.subCapDays ? ` · ${config.subCapDays} d/AY pool` : ''}${
            config.countsAgainstQuota
              ? ' · counts against 30 d quota'
              : ' · separate pool (does not deduct 30 d Personal Leave)'
          }${config.advanceNoticeDays > 0 ? ` · ${config.advanceNoticeDays} d advance notice` : ''}${
            config.requiresDocument ? ' · document required' : ''
          }`}
          error={issueFor('type')}
          required
        >
          <Select
            id="leaveType"
            value={values.leaveType}
            onChange={(event) => set('leaveType', event.target.value as LeaveTypeKey)}
            invalid={Boolean(issueFor('type'))}
            aria-describedby={fieldDescribedBy('leaveType', {
              hint: true,
              error: Boolean(issueFor('type')),
            })}
          >
            {availableTypes.map((type) => (
              <option key={type.key} value={type.key}>
                {type.label}
              </option>
            ))}
          </Select>
        </Field>

        <div className="flex flex-wrap items-center justify-between gap-2 rounded-sm border border-line bg-paper px-4 py-2.5 text-[12px]">
          <span className="text-ink-500">Sanctioning authority (Clause 15)</span>
          <StatusStamp
            variant={sanctioningAuthority === 'dean_academics' ? 'info' : 'neutral'}
          >
            {sanctioningAuthorityLabel(sanctioningAuthority)}
          </StatusStamp>
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <Field id="startsOn" label="From" error={issueFor('dates')} required>
            <Input
              id="startsOn"
              type="date"
              value={values.startsOn}
              onChange={(event) => onDateChange('startsOn', event.target.value)}
              invalid={Boolean(issueFor('dates'))}
            />
          </Field>

          <Field id="endsOn" label="To" required>
            <Input
              id="endsOn"
              type="date"
              value={values.endsOn}
              min={values.startsOn || undefined}
              onChange={(event) => onDateChange('endsOn', event.target.value)}
              invalid={Boolean(issueFor('dates'))}
            />
          </Field>
        </div>

        {saturdayNotice ? <Notice tone="warning">{saturdayNotice}</Notice> : null}

        {shortNotice || values.emergencyException ? (
          <div className="space-y-3 rounded-sm border border-warning/40 bg-warning-soft/40 px-4 py-3.5">
            <p className="text-[12px] leading-relaxed text-ink-600">
              {LEAVE_COPY.advanceNoticeNote}
            </p>
            <label className="flex items-start gap-2.5 text-[13px] font-medium text-ink">
              <input
                type="checkbox"
                className="mt-0.5 size-4 accent-gold"
                checked={values.emergencyException}
                onChange={(event) => set('emergencyException', event.target.checked)}
              />
              <span>Apply under emergency / urgent exception (less than 10 days&rsquo; notice)</span>
            </label>
            {values.emergencyException ? (
              <Field
                id="emergencyReason"
                label="Emergency justification"
                hint="Required when applying within 10 days of start date (minimum 10 characters)."
                error={issueFor('notice')}
                required
              >
                <Textarea
                  id="emergencyReason"
                  rows={2}
                  value={values.emergencyReason}
                  onChange={(event) => set('emergencyReason', event.target.value)}
                  invalid={Boolean(issueFor('notice'))}
                />
              </Field>
            ) : null}
          </div>
        ) : null}

        <Field
          id="reason"
          label="Reason"
          hint="One or two sentences. The approver sees this exactly as written."
          required
        >
          <Textarea
            id="reason"
            rows={3}
            value={values.reason}
            onChange={(event) => set('reason', event.target.value)}
          />
        </Field>

        <fieldset className="space-y-4 rounded-sm border border-line bg-surface px-4 py-3.5">
          <legend className="text-stamp px-1 text-ink-400">
            Campus / station leave
          </legend>
          <label className="flex items-start gap-2.5 text-[13px] text-ink">
            <input
              type="checkbox"
              className="mt-0.5 size-4 accent-gold"
              checked={values.leavingStation}
              onChange={(event) => set('leavingStation', event.target.checked)}
            />
            <span>Leaving station / Kamand campus during this leave</span>
          </label>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field
              id="destination"
              label="Outstation destination / address"
              hint={values.leavingStation ? 'Required when leaving station' : 'Optional'}
              error={issueFor('station')}
              required={values.leavingStation}
            >
              <Input
                id="destination"
                value={values.destination}
                onChange={(event) => set('destination', event.target.value)}
                invalid={values.leavingStation && Boolean(issueFor('station'))}
              />
            </Field>
            <Field
              id="contactDuringLeave"
              label="Contact phone / address while away"
              hint={values.leavingStation ? 'Required when leaving station' : 'Optional'}
              required={values.leavingStation}
            >
              <Input
                id="contactDuringLeave"
                value={values.contactDuringLeave}
                onChange={(event) => set('contactDuringLeave', event.target.value)}
                invalid={values.leavingStation && Boolean(issueFor('station'))}
              />
            </Field>
          </div>
        </fieldset>

        <fieldset className="space-y-4 rounded-sm border border-line bg-surface px-4 py-3.5">
          <legend className="text-stamp px-1 text-ink-400">
            Teaching Assistant (TA) &amp; APC/DC particulars
          </legend>
          <label className="flex items-start gap-2.5 text-[13px] text-ink">
            <input
              type="checkbox"
              className="mt-0.5 size-4 accent-gold"
              checked={values.taDutyHeld}
              onChange={(event) => set('taDutyHeld', event.target.checked)}
            />
            <span>I hold Teaching Assistant (TA) duty during the requested period</span>
          </label>

          {values.taDutyHeld ? (
            <div className="grid gap-4 sm:grid-cols-2">
              <Field
                id="taSupervisorId"
                label="TA Supervisor / Course Instructor"
                error={issueFor('ta')}
                hint="Chosen from the directory so their concurrence can be recorded."
                required
              >
                <Select
                  id="taSupervisorId"
                  value={values.taSupervisorId}
                  invalid={Boolean(issueFor('ta'))}
                  onChange={(event) => {
                    const id = event.target.value
                    const person = people.find((entry) => entry.id === id)
                    setValues((curr) => ({
                      ...curr,
                      taSupervisorId: id,
                      taSupervisorName: person?.fullName ?? '',
                    }))
                    setIssues((curr) => curr.filter((issue) => issue.field !== 'ta'))
                  }}
                  required
                >
                  <option value="">—</option>
                  {people
                    .filter((person) => person.id !== applicantId)
                    .map((person) => (
                      <option key={person.id} value={person.id}>
                        {person.fullName}
                        {person.roleTitle ? ` — ${person.roleTitle}` : ''}
                      </option>
                    ))}
                </Select>
              </Field>
              <Field
                id="taArrangement"
                label="Alternate TA arrangement"
                required
              >
                <Input
                  id="taArrangement"
                  value={values.taArrangement}
                  onChange={(event) => set('taArrangement', event.target.value)}
                  invalid={Boolean(issueFor('ta'))}
                />
              </Field>
            </div>
          ) : null}

          <Field
            id="apcDcNote"
            label="APC / Doctoral Committee (DC) note"
            hint="Optional — record DC/APC concurrence or coursework schedule note if applicable."
          >
            <Input
              id="apcDcNote"
              value={values.apcDcNote}
              onChange={(event) => set('apcDcNote', event.target.value)}
            />
          </Field>
        </fieldset>

        {values.leaveType === 'medical' ? (
          <div className="space-y-3 rounded-sm border border-info/40 bg-info-soft/40 px-4 py-3.5">
            <p className="text-stamp text-ink-500">Medical leave ordinance (Clause 5)</p>
            <p className="text-[12px] leading-relaxed text-ink-600">
              {LEAVE_COPY.medicalNotice}
            </p>
            <label className="flex items-start gap-2.5 text-[13px] text-ink">
              <input
                type="checkbox"
                className="mt-0.5 size-4 accent-gold"
                checked={values.medicalOfficerVerified}
                onChange={(event) => set('medicalOfficerVerified', event.target.checked)}
              />
              <span>Institute Medical Officer verification / endorsement obtained</span>
            </label>
            <label className="flex items-start gap-2.5 text-[13px] text-ink">
              <input
                type="checkbox"
                className="mt-0.5 size-4 accent-gold"
                checked={values.fitnessCertificateSubmitted}
                onChange={(event) =>
                  set('fitnessCertificateSubmitted', event.target.checked)
                }
              />
              <span>Fitness certificate / clinical report attached or submitted</span>
            </label>
          </div>
        ) : null}

        <Field
          id="document"
          label="Supporting document"
          hint={
            config.requiresDocument
              ? 'JPEG, PNG or PDF, up to 10 MB. Mandatory for this leave type.'
              : 'JPEG, PNG or PDF, up to 10 MB. Optional for this leave type.'
          }
          error={issueFor('document')}
          required={config.requiresDocument}
        >
          <div className="flex items-center gap-3 rounded-xs border border-line bg-surface px-3 py-2.5">
            <Paperclip
              aria-hidden="true"
              strokeWidth={1.75}
              className="size-4 shrink-0 text-ink-300"
            />
            <input
              id="document"
              ref={fileInput}
              type="file"
              accept="image/jpeg,image/png,application/pdf"
              aria-describedby={fieldDescribedBy('document', {
                hint: true,
                error: Boolean(issueFor('document')),
              })}
              onChange={onFile}
              className="min-w-0 flex-1 text-[12px] text-ink-600 file:mr-3 file:rounded-xs file:border file:border-line file:bg-paper file:px-2.5 file:py-1 file:text-[11px] file:font-medium file:text-ink hover:file:border-line-strong"
            />
            {document ? (
              <button
                type="button"
                onClick={() => {
                  setDocument(null)
                  if (fileInput.current) fileInput.current.value = ''
                  setIssues([])
                }}
                className="shrink-0 rounded-xs px-2 py-1 text-[11px] text-ink-400 hover:text-ink"
              >
                Remove
              </button>
            ) : null}
          </div>
        </Field>

        <div className="rounded-sm border border-line bg-paper px-4 py-3.5">
          <label className="flex items-start gap-2.5 text-[13px] leading-relaxed text-ink">
            <input
              id="priorSanctionAcknowledged"
              type="checkbox"
              className="mt-1 size-4 shrink-0 accent-gold"
              checked={values.priorSanctionAcknowledged}
              onChange={(event) =>
                set('priorSanctionAcknowledged', event.target.checked)
              }
            />
            <span>
              I declare that I will not leave the IIT Mandi campus/station without prior
              official sanction (Clause 1), and that the particulars and arrangements
              above are accurate.
            </span>
          </label>
          {issueFor('declaration') ? (
            <p className="mt-2 text-[12px] text-danger">{issueFor('declaration')}</p>
          ) : null}
        </div>

        {issues.length > 0 ? (
          <div
            role="alert"
            className="space-y-2 border-l-2 border-danger bg-danger-soft/40 px-4 py-3"
          >
            {issues.map((issue, index) => (
              <p
                key={`${issue.code}-${index}`}
                className="flex items-start gap-2 text-[12px] leading-relaxed text-danger"
              >
                <CircleAlert aria-hidden="true" className="mt-px size-3.5 shrink-0" />
                {issue.message}
              </p>
            ))}
          </div>
        ) : null}

        {error ? (
          <p
            role="alert"
            className="border-l-2 border-danger bg-danger-soft/40 px-4 py-3 text-[12px] leading-relaxed text-danger"
          >
            {error}
          </p>
        ) : null}

        <div className="flex flex-wrap items-center gap-3 border-t border-line pt-5">
          <Button type="submit" variant="primary" size="lg" loading={busy}>
            Submit request
          </Button>
          <Link
            href="/leave"
            className="rounded-xs px-2 py-2 text-[13px] text-ink-500 hover:text-ink"
          >
            Cancel
          </Link>
        </div>
      </div>

      <aside className="lg:col-span-5">
        <div className="lg:sticky lg:top-20">
          <div className="rounded-sm border border-line bg-surface">
            <div className="border-b border-line px-4 py-3">
              <p className="text-stamp text-ink-400">Chargeable</p>
              <p className="mt-1.5 flex items-baseline gap-1.5">
                <span className="tnum font-mono text-[28px] leading-none text-ink">
                  {derived?.days.ok ? derived.days.days : '—'}
                </span>
                <span className="text-[12px] text-ink-400">days</span>
              </p>
            </div>

            <dl className="divide-y divide-line">
              <Row
                label="Academic year"
                value={academicYearLabel(effectiveYear)}
              />
              <Row label="Semester half" value={academicHalfLabel(effectiveHalf)} />
              <Row
                label="Personal quota available"
                value={contextBusy ? '…' : `${availableDays(balance)} d`}
              />
              <Row
                label={
                  config.countsAgainstQuota
                    ? 'After this request'
                    : 'Quota impact'
                }
                value={
                  !config.countsAgainstQuota
                    ? '0 d (separate pool)'
                    : derived?.quota?.ok
                      ? `${derived.quota.availableAfter} d`
                      : '—'
                }
                strong
              />
              {config.subCapDays !== null ? (
                <Row
                  label={`${config.label} pool`}
                  value={`${currentTypeUsage.ayDays} / ${config.subCapDays} d`}
                />
              ) : null}
              <Row label="Annual entitlement" value={`${balance.entitled} d`} />
            </dl>
          </div>

          {proRataDays < balance.entitled && joinedOn ? (
            <Notice tone="warning">
              Mid-year joiner ({joinedOn}): pro-rata Personal Leave entitlement for{' '}
              {academicYearLabel(effectiveYear)} is {proRataDays} d (DB balance cap:{' '}
              {balance.entitled} d).
            </Notice>
          ) : null}

          {isProjectFunded ? (
            <Notice tone="warning">{LEAVE_COPY.projectStaffNote}</Notice>
          ) : null}

          {!config.countsAgainstQuota ? (
            <Notice tone="success">{LEAVE_COPY.separatePoolNote}</Notice>
          ) : null}

          {derived && !derived.days.ok ? (
            <Notice tone="danger">{derived.days.message}</Notice>
          ) : null}

          {derived?.overlap ? (
            <Notice tone="danger">{derived.overlap.message}</Notice>
          ) : null}

          {derived?.clubbing && !derived.clubbing.ok ? (
            <Notice tone="danger">{derived.clubbing.message}</Notice>
          ) : null}

          {derived?.stretch && !derived.stretch.ok ? (
            <Notice tone="danger">{derived.stretch.message}</Notice>
          ) : null}

          {derived?.notice && !derived.notice.ok ? (
            <Notice tone="warning">{derived.notice.message}</Notice>
          ) : null}

          {derived?.quota && !derived.quota.ok ? (
            <Notice tone="warning">{derived.quota.message}</Notice>
          ) : null}

          {derived?.days.ok &&
          !derived.overlap &&
          (!derived.clubbing || derived.clubbing.ok) &&
          (!derived.stretch || derived.stretch.ok) &&
          (!derived.notice || derived.notice.ok) &&
          (!derived.quota || derived.quota.ok) ? (
            <Notice tone="success">
              No clashes, clubbing, or stretch violations; ready to submit.
            </Notice>
          ) : null}

          {crossYear && startYear ? (
            <Notice tone="warning">
              This request starts in academic year {academicYearLabel(startYear)}; the
              balance is checked against that year when you submit.
            </Notice>
          ) : null}

          <div className="mt-4 space-y-2 border-t border-line pt-4">
            <p className="text-stamp text-ink-400">Ordinance notes</p>
            <p className="text-[12px] leading-relaxed text-ink-500">
              {LEAVE_COPY.noClubbingNote}
            </p>
            <ol className="space-y-1 text-[12px] leading-relaxed text-ink-500">
              <li>
                1.{' '}
                {isProjectMember
                  ? 'Project PI decides in one stage (final).'
                  : isScholar
                    ? 'Faculty Advisor recommends.'
                    : 'Office verifies.'}
              </li>
              {!isProjectMember ? (
                <li>
                  2.{' '}
                  {sanctioningAuthority === 'dean_academics'
                    ? 'Chairperson endorses and forwards for Dean (Academics) sanction.'
                    : 'Chairperson sanctions.'}
                </li>
              ) : null}
              <li>
                {isProjectMember ? '2.' : '3.'} Official decision record &amp; QR seal
                are generated immediately.
              </li>
            </ol>
          </div>
        </div>
      </aside>
    </form>
  )
}

function Row({
  label,
  value,
  strong = false,
}: {
  label: string
  value: string
  strong?: boolean
}) {
  return (
    <div className="flex items-center justify-between gap-3 px-4 py-2.5">
      <dt className="text-[12px] text-ink-500">{label}</dt>
      <dd
        className={cn(
          'tnum text-right font-mono text-[12px]',
          strong ? 'text-ink' : 'text-ink-500',
        )}
      >
        {value}
      </dd>
    </div>
  )
}

function Notice({
  tone,
  children,
}: {
  tone: 'danger' | 'warning' | 'success'
  children: ReactNode
}) {
  const styles = {
    danger: 'border-danger/40 bg-danger-soft/40 text-danger',
    warning: 'border-warning/40 bg-warning-soft/50 text-warning',
    success: 'border-success/40 bg-success-soft/50 text-success',
  } as const

  const Icon = tone === 'success' ? Check : tone === 'warning' ? Info : CircleAlert

  return (
    <p
      role="status"
      className={cn(
        'mt-3 flex items-start gap-2 rounded-xs border px-3 py-2 text-[12px] leading-relaxed',
        styles[tone],
      )}
    >
      <Icon aria-hidden="true" className="mt-px size-3.5 shrink-0" />
      <span>{children}</span>
    </p>
  )
}
