import type { Metadata } from 'next'
import Link from 'next/link'

import { BrandHeader } from '@/components/layout/brand-header'
import { JOIN_COPY } from '@/components/onboarding/copy'
import { OnboardingForm } from '@/components/onboarding/onboarding-form'
import { createAdminClient } from '@/lib/supabase/server'
import { clientAddress, enforceRateLimit } from '@/server/security/rate-limit'

export const dynamic = 'force-dynamic'

export const metadata: Metadata = {
  title: 'Join CQST',
  description:
    'Apply for a CQST portal account: faculty complete the form directly, everyone else needs a CQST guide.',
}

/**
 * Public onboarding entry point.
 *
 * This page is reachable without a session, so it must not serialise the
 * faculty, group or project registers into the response (audit 08 §2). The only
 * server read left here is the single-row onboarding flag; the guide pickers are
 * fetched on demand from the rate-limited `/api/join/options` route, which sends
 * an id and a display name and nothing else.
 *
 * The flag is read with the service-role client because `feature_flags` is not
 * readable by anonymous visitors under RLS. A missing configuration fails
 * closed: an unconfigured clone shows the closed notice rather than an empty
 * form that cannot submit.
 */
export default async function JoinPage() {
  let enabled = false

  try {
    // The page itself is a public, database-backed render; throttle it per
    // client so repeated requests cannot turn into a free query loop.
    const allowed = await enforceRateLimit('join-page', await clientAddress(), 60, 60)

    if (allowed) {
      const admin = createAdminClient()

      const { data: flag } = await admin
        .from('feature_flags')
        .select('enabled')
        .eq('key', 'onboarding.enabled')
        .maybeSingle()

      enabled = flag?.enabled === true
    }
  } catch {
    enabled = false
  }

  return (
    <div className="min-h-dvh bg-paper">
      <div className="mx-auto w-full max-w-5xl px-5 py-8 sm:px-8 sm:py-12">
        <BrandHeader
          preload
          actions={
            <Link
              href="/login"
              className="rounded-xs border border-line bg-surface px-3 py-1.5 text-[12px] font-medium text-ink transition-colors duration-150 hover:border-line-strong hover:bg-ink-50"
            >
              Sign in
            </Link>
          }
        />

        <main className="mt-10 sm:mt-14">
          <header className="max-w-2xl">
            <p className="text-stamp text-gold-700">CQST Portal</p>
            <h1 className="mt-3 font-display text-[32px] leading-tight text-ink sm:text-[38px]">
              {JOIN_COPY.title}
            </h1>
            <p className="mt-3 text-[13px] leading-relaxed text-ink-500 sm:text-sm">
              {JOIN_COPY.intro}
            </p>
          </header>

          <div className="mt-10">
            {enabled ? (
              <OnboardingForm />
            ) : (
              <div className="max-w-xl rounded-sm border border-line bg-surface p-6 sm:p-8">
                <h2 className="font-display text-xl leading-snug text-ink">
                  {JOIN_COPY.notices.closedTitle}
                </h2>
                <p className="mt-2 text-[13px] leading-relaxed text-ink-600">
                  {JOIN_COPY.notices.closedBody}
                </p>
                <p className="mt-4 text-[12px] text-ink-400">
                  <a
                    href="mailto:cqstoffice@iitmandi.ac.in"
                    className="font-mono text-ink-600 underline decoration-line underline-offset-4 hover:text-ink"
                  >
                    cqstoffice@iitmandi.ac.in
                  </a>
                </p>
              </div>
            )}
          </div>
        </main>

        <footer className="mt-16 border-t border-line pt-6">
          <p className="text-[11px] leading-relaxed text-ink-400">
            Centre for Quantum Science and Technologies · A14, 3rd Floor, North Campus,
            IIT Mandi, Kamand 175075
          </p>
        </footer>
      </div>
    </div>
  )
}
