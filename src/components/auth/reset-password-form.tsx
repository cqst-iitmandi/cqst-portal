'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { zodResolver } from '@hookform/resolvers/zod'
import { useForm, useWatch } from 'react-hook-form'
import { z } from 'zod'
import { ArrowLeft } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Field, fieldDescribedBy } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { StatusStamp } from '@/components/ui/stamp'
import { createClient } from '@/lib/supabase/client'
import { cn } from '@/lib/utils'

const resetSchema = z
  .object({
    password: z.string().min(12, 'Use at least 12 characters'),
    confirm: z.string().min(1, 'Re-enter your password'),
  })
  .refine((values) => values.password === values.confirm, {
    message: 'Passwords do not match',
    path: ['confirm'],
  })

export type ResetValues = z.infer<typeof resetSchema>

export interface ResetPasswordFormProps {
  /** Wire to the real reset action when auth lands. */
  action?: (values: ResetValues) => Promise<void> | void
}

export function ResetPasswordForm({ action }: ResetPasswordFormProps) {
  const [done, setDone] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // Supabase recovery links carry the session in the URL hash. Set it once on
  // mount so the browser client (and the server cookies) are authenticated
  // before the password update.
  useEffect(() => {
    const hash = window.location.hash.replace(/^#/, '')
    if (!hash) return
    const params = new URLSearchParams(hash)
    const accessToken = params.get('access_token')
    const refreshToken = params.get('refresh_token')
    if (!accessToken || !refreshToken) return
    const supabase = createClient()
    void supabase.auth
      .setSession({ access_token: accessToken, refresh_token: refreshToken })
      .then(({ error: sessionError }) => {
        if (sessionError) setError(sessionError.message)
        else window.history.replaceState(null, '', window.location.pathname)
      })
  }, [])

  const {
    register,
    handleSubmit,
    control,
    formState: { errors, isSubmitting },
  } = useForm<ResetValues>({
    resolver: zodResolver(resetSchema),
    defaultValues: { password: '', confirm: '' },
  })

  const password = useWatch({ control, name: 'password' }) ?? ''
  const longEnough = password.length >= 12

  async function onSubmit(values: ResetValues) {
    setError(null)
    if (action) {
      await action(values)
    } else {
      const supabase = createClient()
      const { error: updateError } = await supabase.auth.updateUser({
        password: values.password,
      })
      if (updateError) {
        setError(
          updateError.message.toLowerCase().includes('session')
            ? 'This reset link has expired. Request a new one from the sign-in page.'
            : updateError.message,
        )
        return
      }
    }
    setDone(true)
  }

  if (done) {
    return (
      <div className="mt-8 animate-rise">
        <div role="status" className="hairline rounded-sm bg-surface p-5">
          <StatusStamp variant="approved">Password updated</StatusStamp>
          <p className="mt-4 text-sm leading-relaxed text-ink">
            Your new password is set. Sign in again to continue.
          </p>
          <p className="mt-2 text-[12px] leading-relaxed text-ink-500">
            Other active sessions will be revoked.
          </p>
        </div>

        <Link
          href="/login"
          className="mt-6 inline-flex items-center gap-1.5 rounded-xs text-[13px] font-medium text-ink-500 transition-colors duration-150 hover:text-ink"
        >
          <ArrowLeft aria-hidden="true" strokeWidth={1.75} className="size-4" />
          Back to sign in
        </Link>
      </div>
    )
  }

  return (
    <form noValidate onSubmit={handleSubmit(onSubmit)} className="mt-8 space-y-5">
      <Field
        id="password"
        label="New password"
        error={errors.password?.message}
        required
      >
        <Input
          id="password"
          type="password"
          autoComplete="new-password"
          invalid={Boolean(errors.password)}
          aria-describedby={fieldDescribedBy('password', {
            error: Boolean(errors.password),
          })}
          {...register('password')}
        />
      </Field>

      <p
        aria-live="polite"
        className={cn(
          'text-[12px] leading-relaxed',
          longEnough ? 'text-success' : 'text-ink-400',
        )}
      >
        Use at least 12 characters.{' '}
        <span className="font-mono tnum">{password.length}</span> entered.
      </p>

      <Field
        id="confirm"
        label="Confirm new password"
        error={errors.confirm?.message}
        required
      >
        <Input
          id="confirm"
          type="password"
          autoComplete="new-password"
          invalid={Boolean(errors.confirm)}
          aria-describedby={fieldDescribedBy('confirm', {
            error: Boolean(errors.confirm),
          })}
          {...register('confirm')}
        />
      </Field>

      {error ? (
        <p role="alert" className="text-[12px] leading-relaxed text-danger">
          {error}
        </p>
      ) : null}

      <Button
        type="submit"
        variant="gold"
        size="lg"
        className="w-full"
        loading={isSubmitting}
      >
        Set new password
      </Button>

      <p className="border-t border-line pt-4 text-[12px] leading-relaxed text-ink-400">
        Choose a password you do not use elsewhere. It must be at least 12
        characters long.
      </p>

      <Link
        href="/login"
        className="inline-flex items-center gap-1.5 rounded-xs text-[13px] font-medium text-ink-500 transition-colors duration-150 hover:text-ink"
      >
        <ArrowLeft aria-hidden="true" strokeWidth={1.75} className="size-4" />
        Back to sign in
      </Link>
    </form>
  )
}
