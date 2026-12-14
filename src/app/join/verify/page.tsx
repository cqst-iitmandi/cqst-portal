import type { Metadata } from 'next'
import Link from 'next/link'

import { BrandHeader } from '@/components/layout/brand-header'
import { VERIFY_COPY } from '@/components/onboarding/copy'
import { VerifyEmailForm } from '@/components/onboarding/verify-email-form'
import { orgBranding } from '@/lib/branding'
import { ONBOARDING_ORG_UNITS } from '@/lib/onboarding'

export const dynamic = 'force-dynamic'

export const metadata: Metadata = {
  title: 'Verify your email',
  robots: { index: false, follow: false, nocache: true },
}

/** The public form onboards one unit, read from the shared taxonomy. */
const ONBOARDING_ORG = orgBranding({
  code: ONBOARDING_ORG_UNITS[0].code,
  name: ONBOARDING_ORG_UNITS[0].name,
})

/**
 * Must match the reference format `app.set_onboarding_ref()` mints. Built from
 * the onboarding org's code rather than typed, so the sample and the check agree.
 */
const APP_REF = new RegExp(`^${ONBOARDING_ORG.code}/APP/\\d{4}/\\d{4}$`)

export default async function VerifyEmailPage({
  searchParams,
}: {
  searchParams: Promise<{ ref?: string }>
}) {
  const { ref } = await searchParams
  const reference = typeof ref === 'string' ? ref.trim() : ''
  const valid = APP_REF.test(reference)

  return (
    <div className="min-h-dvh bg-paper">
      <div className="mx-auto w-full max-w-3xl px-5 py-8 sm:px-8 sm:py-12">
        <BrandHeader
          actions={
            <Link
              href="/join"
              className="rounded-xs border border-line bg-surface px-3 py-1.5 text-[12px] font-medium text-ink transition-colors duration-150 hover:border-line-strong hover:bg-ink-50"
            >
              Back to the form
            </Link>
          }
        />

        <main className="mx-auto mt-10 max-w-md sm:mt-14">
          <p className="text-stamp text-gold-700">{ONBOARDING_ORG.shortName} Portal</p>
          <h1 className="mt-3 font-display text-[28px] leading-tight text-ink">
            {VERIFY_COPY.title}
          </h1>
          <p className="mt-3 text-[13px] leading-relaxed text-ink-500">{VERIFY_COPY.intro}</p>

          <div className="mt-8">
            {valid ? (
              <VerifyEmailForm applicationRef={reference} />
            ) : (
              <div className="rounded-sm border border-line bg-surface p-5">
                <h2 className="font-display text-lg leading-snug text-ink">
                  This link is incomplete
                </h2>
                <p className="mt-2 text-[13px] leading-relaxed text-ink-600">
                  Open the link from the verification email, or start the application
                  again. References look like{' '}
                  <span className="font-mono text-[12px]">
                    {ONBOARDING_ORG.code}/APP/2026/0001
                  </span>.
                </p>
                <Link
                  href="/join"
                  className="mt-4 inline-block text-[13px] font-medium text-ink underline decoration-gold underline-offset-4"
                >
                  Open the onboarding form
                </Link>
              </div>
            )}
          </div>
        </main>
      </div>
    </div>
  )
}
