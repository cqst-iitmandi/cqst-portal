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
import { cn } from '@/lib/utils'
import {
  availableDays,
  checkQuota,
  computeTotalDays,
  findOverlap,
  LEAVE_TYPE_CONFIG,
  leaveRequestSchema,
  validateLeaveRequest,
  type Balance,
  type LeaveTypeKey,
  type LeaveWindow,
  type ValidationIssue,
} from '@/server/services/leave-policy'
import { previewLeaveContext, submitLeaveRequest } from '@/server/actions/leave'

import type { PersonOption } from './types'

export interface RequestFormProps {
  /** The signed-in person: the default applicant. */
  initialApplicantId: string
  initialBalance: Balance
  initialExisting: LeaveWindow[]
  /** Everyone the caller may raise for. One entry for a professor. */
  people: readonly PersonOption[]
  canRaiseFor: boolean
  academicYear: string
}

interface FormState {
  leaveType: LeaveTypeKey
  startsOn: string
  endsOn: string
  halfDayStart: boolean
  halfDayEnd: boolean
  reason: string
  destination: string
  contactDuringLeave: string
}

interface Context {
  balance: Balance
  existing: LeaveWindow[]
}

interface Preview extends Context {
  applicantId: string
}

const INITIAL: FormState = {
  leaveType: 'casual',
  startsOn: '',
  endsOn: '',
  halfDayStart: false,
  halfDayEnd: false,
  reason: '',
  destination: '',
  contactDuringLeave: '',
}

const MAX_DOCUMENT_BYTES = 10 * 1024 * 1024

function academicYearOf(isoDate: string): string | null {
  const date = new Date(`${isoDate.slice(0, 10)}T00:00:00Z`)
  if (Number.isNaN(date.getTime())) return null
  const year = date.getUTCMonth() >= 6 ? date.getUTCFullYear() : date.getUTCFullYear() - 1
  return `${year}-${String((year + 1) % 100).padStart(2, '0')}`
}

/**
 * The form is a live calculator: days, balance impact and clashes update as the
 * dates change, using the same pure functions the server will run. When the
 * office picks another person, the balance and clash windows are re-fetched for
 * that person so the preview is never borrowed from someone else.
 */
export function RequestForm({
  initialApplicantId,
  initialBalance,
  initialExisting,
  people,
  canRaiseFor,
  academicYear,
}: RequestFormProps) {
  const router = useRouter()
  const fileInput = useRef<HTMLInputElement>(null)

  const [values, setValues] = useState<FormState>(INITIAL)
  const [applicantId, setApplicantId] = useState(initialApplicantId)
  // Held only for someone other than the signed-in applicant; the props stay
  // authoritative for the applicant themselves, so a refresh never shows a
  // balance that predates the request just submitted.
  const [preview, setPreview] = useState<Preview | null>(null)
  const [contextBusy, setContextBusy] = useState(false)
  const [contextNote, setContextNote] = useState<string | null>(null)
  const [onBehalfNote, setOnBehalfNote] = useState('')
  const [document, setDocument] = useState<File | null>(null)
  const [issues, setIssues] = useState<ValidationIssue[]>([])
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [submitted, setSubmitted] = useState<{ id: string; ref: string } | null>(null)

  const isProxy = applicantId !== initialApplicantId
  const config = LEAVE_TYPE_CONFIG[values.leaveType]
  const startYear = values.startsOn ? academicYearOf(values.startsOn) : null
  const crossYear = startYear !== null && startYear !== academicYear
  const activePreview = preview?.applicantId === applicantId ? preview : null
  const balance = activePreview?.balance ?? initialBalance
  const existing = activePreview?.existing ?? initialExisting

  const derived = useMemo(() => {
    // While another applicant's balance and windows are in flight, showing the
    // signed-in applicant's numbers would be a false answer.
    if (contextBusy) return null
    if (!values.startsOn || !values.endsOn) return null

    const days = computeTotalDays({
      startsOn: values.startsOn,
      endsOn: values.endsOn,
      halfDayStart: values.halfDayStart,
      halfDayEnd: values.halfDayEnd,
    })

    if (!days.ok) return { days, overlap: null, quota: null } as const

    return {
      days,
      overlap: findOverlap(existing, {
        startsOn: values.startsOn,
        endsOn: values.endsOn,
      }),
      quota: checkQuota(balance, days.days),
    } as const
  }, [values, balance, existing, contextBusy])

  function set<K extends keyof FormState>(key: K, value: FormState[K]) {
    setValues((current) => ({ ...current, [key]: value }))
    setIssues([])
    setError(null)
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

    if (id === initialApplicantId) return

    setContextBusy(true)
    try {
      const result = await previewLeaveContext(id, values.startsOn || undefined)
      if (result.ok) {
        setPreview({
          applicantId: id,
          balance: result.balance,
          existing: result.existing,
        })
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

    const parsed = leaveRequestSchema.safeParse({
      leaveType: values.leaveType,
      startsOn: values.startsOn,
      endsOn: values.endsOn,
      halfDayStart: values.halfDayStart,
      halfDayEnd: values.halfDayEnd,
      reason: values.reason,
      destination: values.destination || undefined,
      contactDuringLeave: values.contactDuringLeave || undefined,
    })

    if (!parsed.success) {
      setIssues(
        parsed.error.issues.map((issue) => ({
          field: issue.path[0] === 'reason' ? ('type' as const) : ('dates' as const),
          code: 'invalid',
          message: issue.message,
        })),
      )
      return
    }

    const result = validateLeaveRequest(parsed.data, {
      balance,
      existing,
      hasDocument: document !== null,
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
      formData.set('halfDayStart', String(values.halfDayStart))
      formData.set('halfDayEnd', String(values.halfDayEnd))
      formData.set('reason', values.reason)
      formData.set('destination', values.destination)
      formData.set('contactDuringLeave', values.contactDuringLeave)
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
              The request now sits with the first approver. The record shows the full
              trail, whose turn it is, and every decision once it is made.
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
                  setValues(INITIAL)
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
                    {person.id === initialApplicantId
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

        <Field
          id="leaveType"
          label="Leave type"
          hint={`${config.label} · up to ${config.maxDaysPerInstance} day${
            config.maxDaysPerInstance === 1 ? '' : 's'
          } in one request${config.subCapDays ? ` · ${config.subCapDays} d a year` : ''}${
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
            {Object.values(LEAVE_TYPE_CONFIG).map((type) => (
              <option key={type.key} value={type.key}>
                {type.label}
              </option>
            ))}
          </Select>
        </Field>

        <div className="grid gap-4 sm:grid-cols-2">
          <Field id="startsOn" label="From" error={issueFor('dates')} required>
            <Input
              id="startsOn"
              type="date"
              value={values.startsOn}
              onChange={(event) => set('startsOn', event.target.value)}
              invalid={Boolean(issueFor('dates'))}
            />
          </Field>

          <Field id="endsOn" label="To" required>
            <Input
              id="endsOn"
              type="date"
              value={values.endsOn}
              min={values.startsOn || undefined}
              onChange={(event) => set('endsOn', event.target.value)}
              invalid={Boolean(issueFor('dates'))}
            />
          </Field>
        </div>

        <fieldset className="rounded-sm border border-line bg-surface px-4 py-3">
          <legend className="text-stamp px-1 text-ink-400">Half days</legend>
          <div className="mt-1 space-y-2">
            <label className="flex items-center gap-2.5 text-[13px] text-ink-600">
              <input
                type="checkbox"
                className="size-4 accent-gold"
                checked={values.halfDayStart}
                onChange={(event) => set('halfDayStart', event.target.checked)}
              />
              First day is a half day
            </label>
            <label className="flex items-center gap-2.5 text-[13px] text-ink-600">
              <input
                type="checkbox"
                className="size-4 accent-gold"
                checked={values.halfDayEnd}
                onChange={(event) => set('halfDayEnd', event.target.checked)}
              />
              Last day is a half day
            </label>
          </div>
        </fieldset>

        <Field
          id="reason"
          label="Reason"
          hint="One or two sentences. The approver sees this exactly as written."
          error={issueFor('type')}
          required
        >
          <Textarea
            id="reason"
            rows={4}
            value={values.reason}
            onChange={(event) => set('reason', event.target.value)}
            invalid={Boolean(issueFor('type'))}
          />
        </Field>

        <div className="grid gap-4 sm:grid-cols-2">
          <Field id="destination" label="Destination" hint="Optional">
            <Input
              id="destination"
              value={values.destination}
              onChange={(event) => set('destination', event.target.value)}
            />
          </Field>
          <Field id="contactDuringLeave" label="Contact while away" hint="Optional">
            <Input
              id="contactDuringLeave"
              value={values.contactDuringLeave}
              onChange={(event) => set('contactDuringLeave', event.target.value)}
            />
          </Field>
        </div>

        <Field
          id="document"
          label="Supporting document"
          hint="JPEG, PNG or PDF, up to 10 MB. Required for research visits, special leave and medical leave over two days."
          error={issueFor('document')}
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
                <span className="text-[12px] text-ink-400">
                  {derived?.days.ok && derived.days.days === 0.5 ? 'day' : 'days'}
                </span>
              </p>
            </div>

            <dl className="divide-y divide-line">
              <Row
                label="Available now"
                value={contextBusy ? '…' : `${availableDays(balance)} d`}
              />
              <Row
                label="After this request"
                value={derived?.quota?.ok ? `${derived.quota.availableAfter} d` : '—'}
                strong
              />
              <Row label="Annual quota" value={`${balance.entitled} d`} />
            </dl>
          </div>

          {derived && !derived.days.ok ? (
            <Notice tone="danger">{derived.days.message}</Notice>
          ) : null}

          {derived?.overlap ? (
            <Notice tone="danger">{derived.overlap.message}</Notice>
          ) : null}

          {derived?.quota && !derived.quota.ok ? (
            <Notice tone="warning">{derived.quota.message}</Notice>
          ) : null}

          {derived?.days.ok && !derived.overlap && derived.quota?.ok ? (
            <Notice tone="success">
              No clashes, and the balance covers this request.
            </Notice>
          ) : null}

          {crossYear && startYear ? (
            <Notice tone="warning">
              This request starts in academic year {startYear.replace('-', '–')}; the
              balance is checked against that year when you submit.
            </Notice>
          ) : null}

          <div className="mt-4 border-t border-line pt-4">
            <p className="text-stamp text-ink-400">What happens next</p>
            <ol className="mt-2 space-y-1.5 text-[12px] leading-relaxed text-ink-500">
              <li>
                1. The faculty advisor recommends (the office verifies a professor&rsquo;s
                own leave).
              </li>
              <li>2. The Chairperson decides.</li>
              <li>3. The approved record is available here and by email.</li>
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
    <div className="flex items-center justify-between px-4 py-2.5">
      <dt className="text-[12px] text-ink-500">{label}</dt>
      <dd
        className={cn('tnum font-mono text-[12px]', strong ? 'text-ink' : 'text-ink-500')}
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
      {children}
    </p>
  )
}
