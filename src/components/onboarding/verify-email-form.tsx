'use client'

import { useState, type FormEvent } from 'react'
import { Check, CircleAlert } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Field } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import {
  resendOnboardingOtpAction,
  verifyOnboardingEmailAction,
} from '@/server/actions/onboarding'

import { VERIFY_COPY } from './copy'

export interface VerifyEmailFormProps {
  /** `?ref=` from the link in the OTP email. */
  applicationRef: string
}

export function VerifyEmailForm({ applicationRef }: VerifyEmailFormProps) {
  const [otp, setOtp] = useState('')
  const [busy, setBusy] = useState(false)
  const [resending, setResending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [verified, setVerified] = useState<{
    needsGuide: boolean
    autoApproved?: boolean
  } | null>(null)

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setError(null)
    setNotice(null)
    setBusy(true)
    try {
      const result = await verifyOnboardingEmailAction(applicationRef, otp.trim())
      if (!result.ok) {
        setError(result.message)
        return
      }
      setVerified({ needsGuide: result.needsGuide, autoApproved: result.autoApproved })
    } catch {
      setError('The code could not be checked. Check your connection and try again.')
    } finally {
      setBusy(false)
    }
  }

  async function onResend() {
    setError(null)
    setNotice(null)
    setResending(true)
    try {
      const result = await resendOnboardingOtpAction(applicationRef)
      if (!result.ok) {
        setError(result.message)
        return
      }
      setNotice(VERIFY_COPY.resendSent)
    } catch {
      setError('A new code could not be requested. Try again in a moment.')
    } finally {
      setResending(false)
    }
  }

  if (verified) {
    return (
      <div className="rounded-sm border border-line bg-surface p-6">
        <p className="flex items-center gap-2 text-stamp text-success">
          <Check aria-hidden="true" className="size-3.5" />
          Verified
        </p>
        <h2 className="mt-3 font-display text-xl leading-snug text-ink">
          Email verified
        </h2>
        <p className="mt-2 text-[13px] leading-relaxed text-ink-600">
          {verified.autoApproved
            ? VERIFY_COPY.verifiedFaculty
            : verified.needsGuide
              ? VERIFY_COPY.verifiedGuide
              : VERIFY_COPY.verifiedOffice}
        </p>
        <p className="mt-3 font-mono text-[12px] text-ink-400">{applicationRef}</p>
      </div>
    )
  }

  return (
    <form onSubmit={onSubmit} noValidate className="flex flex-col gap-4">
      <p className="font-mono text-[11px] tracking-wide text-ink-400">
        Application {applicationRef}
      </p>

      <Field
        id="otp"
        label="Six-digit code"
        hint={VERIFY_COPY.intro}
        required
      >
        <Input
          id="otp"
          name="otp"
          inputMode="numeric"
          autoComplete="one-time-code"
          pattern="[0-9]{6}"
          maxLength={6}
          value={otp}
          onChange={(event) => setOtp(event.target.value.replace(/\D/g, '').slice(0, 6))}
          className="tnum text-center font-mono text-lg tracking-[0.4em]"
          required
        />
      </Field>

      {error ? (
        <p
          role="alert"
          className="flex items-start gap-2 border-l-2 border-danger bg-danger-soft/40 px-3 py-2 text-[12px] leading-relaxed text-danger"
        >
          <CircleAlert aria-hidden="true" className="mt-px size-3.5 shrink-0" />
          <span>{error}</span>
        </p>
      ) : null}

      {notice ? (
        <p
          role="status"
          className="border-l-2 border-success bg-success-soft/50 px-3 py-2 text-[12px] leading-relaxed text-success"
        >
          {notice}
        </p>
      ) : null}

      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" variant="primary" loading={busy} disabled={otp.length !== 6}>
          Verify email
        </Button>
        <Button
          type="button"
          variant="ghost"
          loading={resending}
          onClick={onResend}
        >
          {VERIFY_COPY.resend}
        </Button>
      </div>
    </form>
  )
}
