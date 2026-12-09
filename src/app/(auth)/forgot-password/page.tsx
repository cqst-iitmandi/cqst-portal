import type { Metadata } from 'next'
import { ForgotPasswordForm } from '@/components/auth/forgot-password-form'

export const metadata: Metadata = {
  title: 'Forgot password',
}

export default function ForgotPasswordPage() {
  return (
    <div className="animate-rise">
      <p className="text-stamp text-gold-700">Account recovery</p>
      <h1 className="mt-3 font-display text-2xl leading-tight text-ink">
        Forgot your password?
      </h1>
      <p className="mt-2 text-sm leading-relaxed text-ink-500">
        Enter your email and we will send a single-use reset link.
      </p>
      <ForgotPasswordForm />
    </div>
  )
}
