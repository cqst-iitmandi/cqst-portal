'use client'

import { useEffect, useState, type FormEvent } from 'react'
import { useRouter } from 'next/navigation'
import { ShieldCheck, ShieldOff } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Field } from '@/components/ui/field'
import { Textarea } from '@/components/ui/input'
import { Select } from '@/components/ui/select'
import { StatusStamp } from '@/components/ui/stamp'
import { endBreakGlassAction, requestBreakGlassAction } from '@/server/actions/platform'
import { formatDateTime } from '@/components/admin/format'
import type { BreakGlassHistoryEntry, BreakGlassState } from '@/server/queries/platform'
import { platformCopy } from './copy'

const copy = platformCopy.access
const DURATIONS = [5, 15, 30, 60, 120] as const

export interface BreakGlassPanelProps {
  state: BreakGlassState
  history: readonly BreakGlassHistoryEntry[]
}

/**
 * Request, watch and end the platform break-glass grant.
 *
 * The form is a client affordance only: `request_platform_break_glass()` checks
 * the caller, the reason length, the duration bounds and writes the audit row
 * that defines the grant. The banner and the history are read from the same
 * audit rows, so a clock expiry needs no background job.
 */
export function BreakGlassPanel({ state, history }: BreakGlassPanelProps) {
  const router = useRouter()
  const [reason, setReason] = useState('')
  const [minutes, setMinutes] = useState<string>('15')
  const [busy, setBusy] = useState<'request' | 'end' | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  // The grant expires by clock in Postgres. Refresh once at the expiry so the
  // banner and the form stop advertising a grant that has already lapsed; no
  // polling and no background job.
  useEffect(() => {
    if (!state.active || !state.expiresAt) return

    const remaining = Date.parse(state.expiresAt) - Date.now()
    const timer = setTimeout(() => router.refresh(), Math.max(remaining, 0) + 1000)

    return () => clearTimeout(timer)
  }, [router, state.active, state.expiresAt])

  async function request(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setBusy('request')
    setError(null)
    setNotice(null)

    try {
      const result = await requestBreakGlassAction({ reason, minutes: Number(minutes) })
      if (!result.ok) {
        setError(result.message)
        return
      }

      setReason('')
      setNotice(result.message)
      router.refresh()
    } catch {
      setError('Break-glass access could not be recorded.')
    } finally {
      setBusy(null)
    }
  }

  async function end() {
    setBusy('end')
    setError(null)
    setNotice(null)

    try {
      const result = await endBreakGlassAction()
      if (!result.ok) {
        setError(result.message)
        return
      }

      setNotice(result.message ?? copy.done)
      router.refresh()
    } catch {
      setError('Break-glass access could not be ended.')
    } finally {
      setBusy(null)
    }
  }

  return (
    <div className="space-y-6">
      {state.active ? (
        <section
          aria-labelledby="break-glass-live"
          className="border-l-2 border-gold bg-gold-50/50 px-5 py-4"
        >
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="flex items-start gap-3">
              <ShieldCheck aria-hidden="true" className="mt-0.5 size-5 text-gold-700" />
              <div>
                <h2 id="break-glass-live" className="text-[13px] font-medium text-ink">
                  {copy.activeTitle}
                </h2>
                <p className="mt-1 text-[12px] leading-relaxed text-ink-600">
                  {copy.activeBody(formatDateTime(state.expiresAt))}
                </p>
                <p className="mt-1.5 text-[11px] leading-relaxed text-ink-500">
                  {copy.reason}: {state.reason ?? copy.noReason} · {copy.expires}:{' '}
                  {formatDateTime(state.expiresAt)}
                </p>
              </div>
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              loading={busy === 'end'}
              disabled={busy !== null}
              onClick={() => void end()}
            >
              <ShieldOff aria-hidden="true" className="size-3.5" />
              {copy.end}
            </Button>
          </div>
        </section>
      ) : null}

      <div className="border-l-2 border-line-strong bg-paper px-4 py-3">
        <p className="text-[12px] leading-relaxed text-ink-600">{copy.description}</p>
        <p className="mt-1.5 text-[11px] leading-relaxed text-ink-500">
          {copy.requestNote}
        </p>
      </div>

      <form onSubmit={request} className="space-y-4">
        <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_14rem]">
          <Field
            id="break-glass-reason"
            label={copy.reason}
            hint={copy.reasonHint}
            required
          >
            <Textarea
              id="break-glass-reason"
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              rows={3}
              maxLength={500}
              required
              disabled={busy !== null}
            />
          </Field>

          <Field
            id="break-glass-minutes"
            label={copy.minutes}
            hint={copy.minutesHint}
            required
          >
            <Select
              id="break-glass-minutes"
              value={minutes}
              onChange={(event) => setMinutes(event.target.value)}
              disabled={busy !== null}
            >
              {DURATIONS.map((value) => (
                <option key={value} value={value}>
                  {copy.minutesOption(value)}
                </option>
              ))}
            </Select>
          </Field>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <Button
            type="submit"
            size="sm"
            loading={busy === 'request'}
            disabled={busy !== null || reason.trim().length < 10}
          >
            {copy.submit}
          </Button>
        </div>

        {error ? (
          <p role="alert" className="text-[12px] leading-relaxed text-danger">
            {error}
          </p>
        ) : null}

        {notice ? (
          <p role="status" className="text-[12px] leading-relaxed text-success">
            {notice}
          </p>
        ) : null}
      </form>

      <section aria-labelledby="break-glass-history" className="space-y-2">
        <h2 id="break-glass-history" className="text-stamp text-ink-400">
          {copy.historyTitle}
        </h2>

        {history.length === 0 ? (
          <p className="text-[12px] leading-relaxed text-ink-500">{copy.historyEmpty}</p>
        ) : (
          <ul className="divide-y divide-line border-y border-line">
            {history.map((entry) => (
              <li
                key={entry.id}
                className="flex flex-wrap items-baseline justify-between gap-2 py-2.5"
              >
                <div>
                  <StatusStamp
                    variant={entry.action === 'start' ? 'approved' : 'neutral'}
                  >
                    {entry.action === 'start' ? copy.historyStart : copy.historyEnd}
                  </StatusStamp>
                  <p className="mt-1 text-[12px] leading-relaxed text-ink-600">
                    {entry.reason ?? copy.noReason}
                  </p>
                </div>
                <p className="text-[11px] text-ink-400">
                  {formatDateTime(entry.createdAt)}
                  {entry.action === 'start' && entry.minutes !== null
                    ? ` · ${copy.minutesOption(entry.minutes)}`
                    : ''}
                </p>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  )
}
