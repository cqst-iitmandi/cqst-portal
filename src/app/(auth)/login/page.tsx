import type { Metadata } from 'next'
import { LoginForm } from '@/components/auth/login-form'
import { signInAction } from '@/server/actions/auth'

export const metadata: Metadata = {
  title: 'Sign in',
}

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string }>
}) {
  const { error } = await searchParams

  return (
    <div className="text-center">
      <span aria-hidden="true" className="mx-auto block h-px w-10 bg-gold" />
      <p className="mt-6 text-stamp text-gold-700">CQST Portal</p>
      <h1 className="mt-3 font-display text-[32px] leading-tight text-ink">
        Sign in
      </h1>
      <p className="mt-2 text-[13px] leading-relaxed text-ink-500">
        Enter your account details to continue.
      </p>

      <div className="text-left">
        <LoginForm action={signInAction} initialError={error} />
      </div>
    </div>
  )
}
