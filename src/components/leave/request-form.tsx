'use client'

import {
  useMemo,
  useState,
  type FormEvent,
  type ReactNode,
} from 'react'
import Link from 'next/link'
import { Check, CircleAlert, Info } from 'lucide-react'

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

export interface RequestFormProps {
  balance: Balance
  existing: readonly LeaveWindow[]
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

/**
 * The form is a live calculator: days, balance impact and clashes update as the
 * dates change, using the same pure functions the server will run. The user
 * never submits something the policy would refuse.
 */
export function RequestForm({ balance, existing }: RequestFormProps) {
  const [values, setValues] = useState<FormState>(INITIAL)
  const [issues, setIssues] = useState<ValidationIssue[]>([])
  const [submitted, setSubmitted] = useState(false)

  const config = LEAVE_TYPE_CONFIG[values.leaveType]

  const derived = useMemo(() => {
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
  }, [values, balance, existing])

  function set<K extends keyof FormState>(key: K, value: FormState[K]) {
    setValues((current) => ({ ...current, [key]: value }))
    setIssues([])
    setSubmitted(false)
  }

  function issueFor(field: ValidationIssue['field']) {
    return issues.find((issue) => issue.field === field)?.message
  }

  function onSubmit(event: FormEvent) {
    event.preventDefault()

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
      hasDocument: true,
    })

    if (!result.ok) {
      setIssues(result.issues)
      return
    }

    setIssues([])
    setSubmitted(true)
  }

  if (submitted) {
    return (
      <div className="rounded-sm border border-success/40 bg-success-soft/50 p-6">
        <div className="flex items-start gap-3">
          <span className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-full border border-success text-success">
            <Check aria-hidden="true" strokeWidth={2} className="size-4" />
          </span>
          <div>
            <h2 className="font-display text-xl text-ink">Request prepared</h2>
            <p className="mt-1.5 max-w-prose text-[13px] leading-relaxed text-ink-600">
              This is the preview build, so nothing has been sent yet. When the
              database is connected this becomes a submitted request, your
              advisor receives one email, and the Chairperson receives the next.
            </p>
            <div className="mt-4 flex flex-wrap gap-2">
              <Link
                href="/leave"
                className="rounded-xs border border-line bg-surface px-3 py-2 text-[12px] font-medium text-ink hover:border-line-strong"
              >
                Back to leave
              </Link>
              <button
                type="button"
                onClick={() => {
                  setValues(INITIAL)
                  setSubmitted(false)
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
        <Field
          id="leaveType"
          label="Leave type"
          hint={`${config.label} · up to ${config.maxDaysPerInstance} day${
            config.maxDaysPerInstance === 1 ? '' : 's'
          } in one request${config.subCapDays ? ` · ${config.subCapDays} d a year` : ''}`}
          error={issueFor('type')}
          required
        >
          <Select
            id="leaveType"
            value={values.leaveType}
            onChange={(event) =>
              set('leaveType', event.target.value as LeaveTypeKey)
            }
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
          <Field
            id="startsOn"
            label="From"
            error={issueFor('dates')}
            required
          >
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
          <legend className="px-1 text-stamp text-ink-400">Half days</legend>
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
          <Field
            id="contactDuringLeave"
            label="Contact while away"
            hint="Optional"
          >
            <Input
              id="contactDuringLeave"
              value={values.contactDuringLeave}
              onChange={(event) => set('contactDuringLeave', event.target.value)}
            />
          </Field>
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
                <CircleAlert
                  aria-hidden="true"
                  className="mt-px size-3.5 shrink-0"
                />
                {issue.message}
              </p>
            ))}
          </div>
        ) : null}

        <div className="flex flex-wrap items-center gap-3 border-t border-line pt-5">
          <Button type="submit" variant="primary" size="lg">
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
              <Row label="Available now" value={`${availableDays(balance)} d`} />
              <Row
                label="After this request"
                value={
                  derived?.quota?.ok ? `${derived.quota.availableAfter} d` : '—'
                }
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

          <div className="mt-4 border-t border-line pt-4">
            <p className="text-stamp text-ink-400">What happens next</p>
            <ol className="mt-2 space-y-1.5 text-[12px] leading-relaxed text-ink-500">
              <li>1. Your faculty advisor recommends.</li>
              <li>2. The Chairperson decides.</li>
              <li>3. You receive the approved record by email with a calendar file.</li>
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
        className={cn(
          'tnum font-mono text-[12px]',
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
      {children}
    </p>
  )
}
