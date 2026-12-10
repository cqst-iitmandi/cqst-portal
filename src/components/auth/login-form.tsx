'use client'

import { useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { zodResolver } from '@hookform/resolvers/zod'
import { useForm } from 'react-hook-form'
import { z } from 'zod'
import { Eye, EyeOff, Info } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Field, fieldDescribedBy } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { cn } from '@/lib/utils'

const signInSchema = z.object({
  email: z.email('Enter a valid email address'),
  password: z.string().min(1, 'Enter your password'),
})

export type SignInValues = z.infer<typeof signInSchema>

export type SignInHandler = (
  values: SignInValues,
) => Promise<{ ok: true } | { ok: false; message: string }>

export interface LoginFormProps {
  /** The server action. Returns a neutral message on failure. */
  action?: SignInHandler
  /** Optional query error flag (`blocked`, `suspended`, `link`). */
  initialError?: string
}

type Notice = { tone: 'neutral' | 'error'; text: string }

function initialNoticeFor(errorCode?: string): Notice | null {
  switch (errorCode) {
    case 'blocked':
      return {
        tone: 'error',
        text: 'This account has been blocked. Contact the CQST office.',
      }
    case 'suspended':
      return {
        tone: 'error',
        text: 'This account is suspended. Contact the CQST office.',
      }
    case 'link':
      return {
        tone: 'error',
        text: 'Your sign-in link has expired or is invalid. Request a new one or sign in with your password.',
      }
    default:
      return null
  }
}

export function LoginForm({ action, initialError }: LoginFormProps) {
  const [showPassword, setShowPassword] = useState(false)
  const [notice, setNotice] = useState<Notice | null>(() =>
    initialNoticeFor(initialError),
  )
  const [focusSequence, setFocusSequence] = useState(0)
  const noticeRef = useRef<HTMLDivElement>(null)

  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<SignInValues>({
    resolver: zodResolver(signInSchema),
    defaultValues: { email: '', password: '' },
  })

  useEffect(() => {
    if (focusSequence > 0) {
      noticeRef.current?.focus()
    }
  }, [focusSequence])

  async function onSubmit(values: SignInValues) {
    setNotice(null)

    if (action) {
      const result = await action(values)
      if (!result.ok) {
        setNotice({ tone: 'error', text: result.message })
        setFocusSequence((n) => n + 1)
      }
      return
    }

    await new Promise((resolve) => setTimeout(resolve, 900))
    setNotice({ tone: 'neutral', text: 'Authentication is not configured.' })
    setFocusSequence((n) => n + 1)
  }

  return (
    <form
      noValidate
      onSubmit={handleSubmit(onSubmit)}
      className="mt-8 space-y-5"
    >
      <Field
        id="email"
        label="Email address"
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
            error: Boolean(errors.email),
          })}
          {...register('email')}
        />
      </Field>

      <Field
        id="password"
        label="Password"
        error={errors.password?.message}
        required
      >
        <div className="relative">
          <Input
            id="password"
            type={showPassword ? 'text' : 'password'}
            autoComplete="current-password"
            className="pr-11"
            invalid={Boolean(errors.password)}
            aria-describedby={fieldDescribedBy('password', {
              error: Boolean(errors.password),
            })}
            {...register('password')}
          />
          <button
            type="button"
            onClick={() => setShowPassword((value) => !value)}
            aria-label={showPassword ? 'Hide password' : 'Show password'}
            aria-pressed={showPassword}
            className="absolute inset-y-0 right-0 flex w-10 items-center justify-center rounded-xs text-ink-400 transition-colors duration-150 hover:text-ink"
          >
            {showPassword ? (
              <EyeOff aria-hidden="true" strokeWidth={1.75} className="size-4" />
            ) : (
              <Eye aria-hidden="true" strokeWidth={1.75} className="size-4" />
            )}
          </button>
        </div>
      </Field>

      <div className="flex justify-end">
        <Link
          href="/forgot-password"
          className="rounded-xs text-[12px] font-medium text-ink-500 underline-offset-4 transition-colors duration-150 hover:text-ink hover:underline"
        >
          Forgot password?
        </Link>
      </div>

      {notice ? (
        <div
          ref={noticeRef}
          tabIndex={-1}
          role={notice.tone === 'error' ? 'alert' : 'status'}
          aria-live="polite"
          className={cn(
            'flex items-start gap-2 border-l-2 py-2 pl-3 text-[13px] leading-relaxed',
            notice.tone === 'error'
              ? 'border-danger bg-danger-soft/40 text-danger'
              : 'border-line-strong bg-paper text-ink-500',
          )}
        >
          <Info
            aria-hidden="true"
            strokeWidth={1.75}
            className="mt-0.5 size-3.5 shrink-0"
          />
          <span>{notice.text}</span>
        </div>
      ) : null}

      <Button
        type="submit"
        variant="gold"
        size="lg"
        className="w-full"
        loading={isSubmitting}
      >
        Sign in
      </Button>

      <p className="border-t border-line pt-4 text-[12px] leading-relaxed text-ink-400">
        Access is by invitation from the CQST office.
      </p>
    </form>
  )
}
