import type { Metadata } from 'next'
import { redirect } from 'next/navigation'

import { MfaForm } from '@/components/auth/mfa-form'
import { signOutAction } from '@/server/actions/auth'
import { getSession } from '@/server/auth/session'

export const metadata: Metadata = {
  title: 'Two-factor verification',
}

function safeNextPath(raw?: string): string {
  if (!raw) return '/dashboard'
  return raw.startsWith('/') && !raw.startsWith('//') ? raw : '/dashboard'
}

export default async function MfaPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string }>
}) {
  const { next } = await searchParams
  const nextPath = safeNextPath(next)

  const session = await getSession()
  if (!session) {
    redirect(`/login?next=${encodeURIComponent(nextPath)}`)
  }

  if (session.status === 'blocked' || session.status === 'suspended') {
    redirect(`/login?error=${session.status}`)
  }

  if (!session.mfaRequired || session.aal === 'aal2') {
    redirect(nextPath)
  }

  return (
    <div className="text-center">
      <span aria-hidden="true" className="mx-auto block h-px w-10 bg-gold" />
      <p className="mt-6 text-stamp text-gold-700">Security verification</p>
      <h1 className="mt-3 font-display text-[28px] leading-tight text-ink">
        {session.mfaEnrolled ? 'Verify your identity' : 'Set up authenticator'}
      </h1>
      <p className="mt-2 text-[13px] leading-relaxed text-ink-500">
        {session.mfaEnrolled
          ? 'Enter the 6-digit code from your authenticator app to continue.'
          : 'Two-factor authentication is required for your role or org seat. Scan the QR code to register your authenticator app.'}
      </p>

      <div className="text-left">
        <MfaForm
          nextPath={nextPath}
          mfaEnrolled={session.mfaEnrolled}
          email={session.email}
          signOutAction={signOutAction}
        />
      </div>
    </div>
  )
}
