'use client'

import { useState } from 'react'
import Link from 'next/link'
import { zodResolver } from '@hookform/resolvers/zod'
import { useForm } from 'react-hook-form'
import { z } from 'zod'
import { ArrowLeft } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Field, fieldDescribedBy } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { StatusStamp } from '@/components/ui/stamp'
import { requestPasswordResetAction } from '@/server/actions/auth'

const forgotSchema = z.object({
  email: z.email('Enter a valid email address'),
})

type ForgotValues = z.infer<typeof forgotSchema>

export function ForgotPasswordForm() {
  const [sentTo, setSentTo] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<ForgotValues>({
    resolver: zodResolver(forgotSchema),
    defaultValues: { email: '' },
  })

  async function onSubmit(values: ForgotValues) {
    setError(null)
    const result = await requestPasswordResetAction(values.email)
    if (!result.ok) {
      setError(result.message)
      return
    }
    setSentTo(values.email)
  }

  if (sentTo) {
    return (
      <div className="mt-8 animate-rise">
        <div role="status" className="hairline rounded-sm bg-surface p-5">
          <StatusStamp variant="info">Request received</StatusStamp>
          <p className="mt-4 text-sm leading-relaxed text-ink">
            If an account exists for{' '}
            <span className="font-mono text-[13px]">{sentTo}</span>, a reset
            link will be sent to that address.
          </p>
          <p className="mt-2 text-[12px] leading-relaxed text-ink-500">
            For privacy, this page never confirms whether an account exists.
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
        id="email"
        label="Email address"
        hint="We will send the link to this address."
        error={errors.email?.message}
        required
      >
        <Input
          id="email"
          type="email"
          inputMode="email"
          autoComplete="email"
          autoCapitalize="none"
          spellCheck={false}
          invalid={Boolean(errors.email)}
          aria-describedby={fieldDescribedBy('email', {
            hint: true,
            error: Boolean(errors.email),
          })}
          {...register('email')}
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
        Send reset link
      </Button>

      <p className="border-t border-line pt-4 text-[12px] leading-relaxed text-ink-400">
        Reset requests are rate-limited. If nothing arrives, contact the CQST
        office.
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
