'use client'

import { useEffect, useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { Info, LogOut, ShieldCheck } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Field, fieldDescribedBy } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { appDisplayName } from '@/lib/branding'
import { createClient } from '@/lib/supabase/client'

export interface MfaFormProps {
  nextPath: string
  mfaEnrolled: boolean
  email: string
  signOutAction: () => Promise<void>
}

function toQrDataUrl(rawQr: string): string {
  if (rawQr.startsWith('data:')) return rawQr
  return `data:image/svg+xml;utf-8,${encodeURIComponent(rawQr)}`
}

export function MfaForm({
  nextPath,
  mfaEnrolled,
  email,
  signOutAction,
}: MfaFormProps) {
  const router = useRouter()
  const [mode, setMode] = useState<'loading' | 'verify' | 'enroll' | 'error'>('loading')
  const [factorId, setFactorId] = useState<string | null>(null)
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null)
  const [secret, setSecret] = useState<string | null>(null)
  const [code, setCode] = useState('')
  const [errorMessage, setErrorMessage] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [signingOut, startSignOut] = useTransition()

  useEffect(() => {
    let cancelled = false

    async function initMfa() {
      try {
        const supabase = createClient()
        const { data: factorsData, error: listError } =
          await supabase.auth.mfa.listFactors()

        if (cancelled) return
        if (listError) {
          setErrorMessage(listError.message || 'Could not load MFA factors.')
          setMode('error')
          return
        }

        const verifiedFactor = factorsData.totp.find(
          (factor) => factor.status === 'verified',
        )

        if (verifiedFactor) {
          setFactorId(verifiedFactor.id)
          setMode('verify')
          return
        }

        const unverifiedFactors = factorsData.totp.filter(
          (factor) => factor.status !== 'verified',
        )
        for (const stale of unverifiedFactors) {
          await supabase.auth.mfa.unenroll({ factorId: stale.id })
        }

        const { data: enrolled, error: enrollError } = await supabase.auth.mfa.enroll({
          factorType: 'totp',
          friendlyName: `${appDisplayName()} Authenticator`,
        })

        if (cancelled) return
        if (enrollError || !enrolled || enrolled.type !== 'totp') {
          setErrorMessage(
            enrollError?.message || 'Could not initialize TOTP setup. Try again.',
          )
          setMode('error')
          return
        }

        setFactorId(enrolled.id)
        setQrDataUrl(toQrDataUrl(enrolled.totp.qr_code))
        setSecret(enrolled.totp.secret)
        setMode('enroll')
      } catch {
        if (!cancelled) {
          setErrorMessage('Could not connect to authentication service.')
          setMode('error')
        }
      }
    }

    void initMfa()

    return () => {
      cancelled = true
    }
  }, [])

  async function handleVerify(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setErrorMessage(null)

    const trimmed = code.replace(/\s+/g, '')
    if (!/^\d{6}$/.test(trimmed)) {
      setErrorMessage('Enter the 6-digit code from your authenticator app.')
      return
    }

    if (!factorId) {
      setErrorMessage('Verification factor is not ready. Reload the page.')
      return
    }

    setSubmitting(true)
    try {
      const supabase = createClient()
      const { error } = await supabase.auth.mfa.challengeAndVerify({
        factorId,
        code: trimmed,
      })

      if (error) {
        setErrorMessage(error.message || 'Invalid or expired code. Try again.')
        setSubmitting(false)
        return
      }

      router.replace(nextPath)
      router.refresh()
    } catch {
      setErrorMessage('Verification failed. Try again.')
      setSubmitting(false)
    }
  }

  function handleSignOut() {
    startSignOut(async () => {
      await signOutAction()
    })
  }

  return (
    <div className="mt-8 space-y-5">
      <div className="hairline flex items-center justify-between gap-3 rounded-sm bg-surface px-4 py-3 text-[12px]">
        <div className="min-w-0">
          <p className="text-ink-400">Signed in as</p>
          <p className="truncate font-mono text-ink">{email}</p>
        </div>
        <ShieldCheck
          aria-hidden="true"
          strokeWidth={1.75}
          className="size-4 shrink-0 text-gold-700"
        />
      </div>

      {mode === 'loading' ? (
        <div
          role="status"
          className="hairline rounded-sm bg-surface px-4 py-6 text-center text-[13px] text-ink-500"
        >
          {mfaEnrolled
            ? 'Preparing verification challenge…'
            : 'Generating authenticator setup…'}
        </div>
      ) : null}

      {mode === 'enroll' && qrDataUrl ? (
        <div className="hairline space-y-4 rounded-sm bg-surface p-4">
          <p className="text-[12px] leading-relaxed text-ink-500">
            Scan this QR code with Google Authenticator, 1Password, Bitwarden, or
            any standard TOTP app.
          </p>

          <div className="flex justify-center rounded-xs border border-line bg-surface p-3">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={qrDataUrl}
              alt="TOTP authenticator QR code"
              width={180}
              height={180}
              className="size-44"
            />
          </div>

          {secret ? (
            <div className="rounded-xs border border-line bg-paper px-3 py-2">
              <p className="text-[11px] font-medium text-ink-400">
                Manual setup key
              </p>
              <p className="mt-1 select-all break-all font-mono text-[12px] tracking-wider text-ink">
                {secret}
              </p>
            </div>
          ) : null}
        </div>
      ) : null}

      {mode === 'verify' || mode === 'enroll' ? (
        <form noValidate onSubmit={handleVerify} className="space-y-5">
          <Field
            id="totp-code"
            label="6-digit verification code"
            hint="Codes refresh every 30 seconds."
            required
          >
            <Input
              id="totp-code"
              type="text"
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
              placeholder="000000"
              value={code}
              onChange={(event) =>
                setCode(event.target.value.replace(/[^\d]/g, '').slice(0, 6))
              }
              invalid={Boolean(errorMessage)}
              aria-describedby={fieldDescribedBy('totp-code', {
                hint: true,
              })}
              className="font-mono text-center text-base tracking-[0.3em]"
            />
          </Field>

          {errorMessage ? (
            <div
              role="alert"
              className="flex items-start gap-2 border-l-2 border-danger bg-danger-soft/40 py-2 pl-3 text-[13px] leading-relaxed text-danger"
            >
              <Info
                aria-hidden="true"
                strokeWidth={1.75}
                className="mt-0.5 size-3.5 shrink-0"
              />
              <span>{errorMessage}</span>
            </div>
          ) : null}

          <Button
            type="submit"
            variant="gold"
            size="lg"
            className="w-full"
            loading={submitting}
          >
            {mode === 'enroll' ? 'Verify & enable MFA' : 'Verify code'}
          </Button>
        </form>
      ) : null}

      {mode === 'error' ? (
        <div
          role="alert"
          className="flex items-start gap-2 border-l-2 border-danger bg-danger-soft/40 py-2.5 pl-3 text-[13px] leading-relaxed text-danger"
        >
          <Info
            aria-hidden="true"
            strokeWidth={1.75}
            className="mt-0.5 size-3.5 shrink-0"
          />
          <span>{errorMessage ?? 'Unable to verify two-factor authentication.'}</span>
        </div>
      ) : null}

      <div className="border-t border-line pt-4">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="w-full"
          loading={signingOut}
          onClick={handleSignOut}
        >
          <LogOut aria-hidden="true" strokeWidth={1.75} className="size-3.5" />
          Sign out
        </Button>
      </div>
    </div>
  )
}
