import type { Metadata } from 'next'
import Link from 'next/link'

import { LoginForm } from '@/components/auth/login-form'
import { signInAction } from '@/server/actions/auth'

export const metadata: Metadata = {
  title: 'Sign in',
}

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string; maintenance?: string }>
}) {
  const { error, maintenance } = await searchParams

  return (
    <div className="text-center">
      <span aria-hidden="true" className="mx-auto block h-px w-10 bg-gold" />
      <h1 className="mt-6 font-display text-[32px] leading-tight text-ink">
        Sign in
      </h1>
      <p className="mt-2 text-[13px] leading-relaxed text-ink-500">
        Enter your account details to continue.
      </p>

      {maintenance === '1' ? (
        <p
          role="status"
          className="mt-4 border-l-2 border-warning bg-warning-soft/60 px-3 py-2 text-left text-[12px] leading-relaxed text-ink-600"
        >
          The portal is temporarily under maintenance. Only a super administrator can
          sign in until it is switched off.
        </p>
      ) : null}

      <div className="text-left">
        <LoginForm action={signInAction} initialError={error} />
      </div>

      {maintenance === '1' ? null : (
        <p className="mt-6 text-[12px] leading-relaxed text-ink-500">
          Need an account?{' '}
          <Link
            href="/join"
            className="font-medium text-ink underline underline-offset-4 transition-colors hover:text-gold-700"
          >
            Apply for a portal account
          </Link>
        </p>
      )}
    </div>
  )
}
