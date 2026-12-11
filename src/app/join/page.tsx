import type { Metadata } from 'next'
import Link from 'next/link'

import { BrandHeader } from '@/components/layout/brand-header'
import { JOIN_COPY } from '@/components/onboarding/copy'
import {
  OnboardingForm,
  type OnboardingFacultyOption,
  type OnboardingGroupOption,
  type OnboardingProjectOption,
} from '@/components/onboarding/onboarding-form'
import { createAdminClient } from '@/lib/supabase/server'

export const dynamic = 'force-dynamic'

export const metadata: Metadata = {
  title: 'Join CQST',
  description:
    'Apply for a CQST portal account: faculty complete the form directly, everyone else needs a CQST guide.',
}

/** A null expiry is a permanent grant; anything in the past is no longer live. */
function isLiveGrant(expiresAt: string | null): boolean {
  if (expiresAt === null) return true
  const ms = Date.parse(expiresAt)
  return Number.isFinite(ms) && ms > Date.now()
}

/**
 * Public onboarding entry point.
 *
 * The feature flag is read with the service-role client because `feature_flags`
 * is not readable by anonymous visitors under RLS. A missing configuration
 * fails closed: an unconfigured clone shows the closed notice rather than an
 * empty form that cannot submit.
 */
export default async function JoinPage() {
  let enabled = false
  let faculty: OnboardingFacultyOption[] = []
  let groups: OnboardingGroupOption[] = []
  let projects: OnboardingProjectOption[] = []

  try {
    const admin = createAdminClient()

    const { data: flag } = await admin
      .from('feature_flags')
      .select('enabled')
      .eq('key', 'onboarding.enabled')
      .maybeSingle()

    enabled = flag?.enabled === true

    if (enabled) {
      const { data: grants } = await admin
        .from('user_roles')
        .select('user_id, expires_at')
        .in('role_key', ['prof', 'chair'])

      const profIds = [
        ...new Set(
          (grants ?? [])
            .filter((grant) => isLiveGrant(grant.expires_at))
            .map((grant) => grant.user_id),
        ),
      ]

      const [profileResult, groupResult, projectResult] = await Promise.all([
        profIds.length > 0
          ? admin
              .from('profiles')
              .select('id, full_name, group_id')
              .in('id', profIds)
              .eq('status', 'active')
              .eq('affiliation', 'cqst')
              .order('full_name')
          : Promise.resolve({ data: [] as { id: string; full_name: string; group_id: string | null }[] }),
        admin
          .from('prof_groups')
          .select('id, name, advisor_id')
          .order('name'),
        profIds.length > 0
          ? admin
              .from('projects')
              .select('id, code, title, agency, pi_id')
              .in('pi_id', profIds)
              .order('code')
          : Promise.resolve({ data: [] as { id: string; code: string; title: string; agency: string | null; pi_id: string | null }[] }),
      ])

      faculty = (profileResult.data ?? []).map((profile) => ({
        id: profile.id,
        fullName: profile.full_name,
        groupId: profile.group_id,
      }))

      groups = (groupResult.data ?? []).map((group) => ({
        id: group.id,
        name: group.name,
        advisorId: group.advisor_id,
      }))

      projects = (projectResult.data ?? []).map((project) => ({
        id: project.id,
        code: project.code,
        title: project.title,
        agency: project.agency,
        piId: project.pi_id,
      }))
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
              <OnboardingForm faculty={faculty} groups={groups} projects={projects} />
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
