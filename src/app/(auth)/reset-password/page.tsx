import type { Metadata } from 'next'
import { ResetPasswordForm } from '@/components/auth/reset-password-form'

export const metadata: Metadata = {
  title: 'Set a new password',
}

export default function ResetPasswordPage() {
  return (
    <div className="animate-rise">
      <p className="text-stamp text-gold-700">Account recovery</p>
      <h1 className="mt-3 font-display text-2xl leading-tight text-ink">
        Set a new password
      </h1>
      <p className="mt-2 text-sm leading-relaxed text-ink-500">
        Your reset link is single-use. Choose a new password to finish.
      </p>
      <ResetPasswordForm />
    </div>
  )
}
