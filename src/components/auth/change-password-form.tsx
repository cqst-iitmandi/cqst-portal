'use client'

import { useState } from 'react'
import { useForm } from 'react-hook-form'
import { z } from 'zod'
import { zodResolver } from '@hookform/resolvers/zod'

import { Button } from '@/components/ui/button'
import { Field, fieldDescribedBy } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { updatePasswordAction } from '@/server/actions/auth'

const changeSchema = z
  .object({
    password: z.string().min(12, 'Use at least 12 characters'),
    confirm: z.string().min(1, 'Re-enter your password'),
  })
  .refine((values) => values.password === values.confirm, {
    message: 'Passwords do not match',
    path: ['confirm'],
  })

type ChangeValues = z.infer<typeof changeSchema>

/**
 * Signed-in password change.
 *
 * Account creation no longer emails a temporary password, so every user needs a
 * way to choose one from inside the portal. The unauthenticated recovery flow
 * remains at /forgot-password.
 */
export function ChangePasswordForm() {
  const [error, setError] = useState<string | null>(null)
  const [open, setOpen] = useState(false)

  const {
    register,
    handleSubmit,
    reset,
    formState: { errors, isSubmitting },
  } = useForm<ChangeValues>({
    resolver: zodResolver(changeSchema),
    defaultValues: { password: '', confirm: '' },
  })

  async function onSubmit(values: ChangeValues) {
    setError(null)
    const result = await updatePasswordAction(values.password)
    if (!result.ok) {
      setError(result.message)
      return
    }
    reset()
    setOpen(false)
  }

  if (!open) {
    return (
      <Button type="button" variant="outline" size="sm" onClick={() => setOpen(true)}>
        Change password
      </Button>
    )
  }

  return (
    <form noValidate onSubmit={handleSubmit(onSubmit)} className="w-full space-y-3">
      <Field id="new-password" label="New password" error={errors.password?.message} required>
        <Input
          id="new-password"
          type="password"
          autoComplete="new-password"
          invalid={Boolean(errors.password)}
          aria-describedby={fieldDescribedBy('new-password', {
            error: Boolean(errors.password),
          })}
          {...register('password')}
        />
      </Field>

      <Field
        id="confirm-password"
        label="Confirm new password"
        error={errors.confirm?.message}
        required
      >
        <Input
          id="confirm-password"
          type="password"
          autoComplete="new-password"
          invalid={Boolean(errors.confirm)}
          aria-describedby={fieldDescribedBy('confirm-password', {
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

      <div className="flex items-center gap-2">
        <Button type="submit" variant="gold" size="sm" loading={isSubmitting}>
          Save password
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={() => {
            reset()
            setError(null)
            setOpen(false)
          }}
        >
          Cancel
        </Button>
      </div>
    </form>
  )
}
