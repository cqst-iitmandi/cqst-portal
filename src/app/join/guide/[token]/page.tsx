import type { Metadata } from 'next'
import Image from 'next/image'
import { notFound } from 'next/navigation'
import Link from 'next/link'

import { BrandHeader } from '@/components/layout/brand-header'
import { GUIDE_COPY } from '@/components/onboarding/copy'
import { GuideDecision } from '@/components/onboarding/guide-decision'
import { orgBranding } from '@/lib/branding'
import { affiliationLabel, roleLabel } from '@/lib/onboarding'
import { createAdminClient } from '@/lib/supabase/server'
import { guideTokenOpen } from '@/server/services/onboarding-admin-policy'

export const dynamic = 'force-dynamic'

export const metadata: Metadata = {
  title: 'Guide decision',
  robots: { index: false, follow: false, nocache: true },
}

/** 24 random bytes rendered as hex by `decideOnboardingGuideAction`. */
const GUIDE_TOKEN = /^[0-9a-f]{48}$/

/**
 * Whether the token row may still show the applicant. Kept outside the render
 * body so the component itself stays a pure function of its props (the lint
 * rule is right: a `Date.now()` in JSX can differ between renders).
 */
function tokenIsLive(application: {
  status: string
  guide_approved_at: string | null
  guide_token_expires_at: string | null
}): boolean {
  return guideTokenOpen({
    status: application.status,
    guideApprovedAt: application.guide_approved_at,
    expiresAt: application.guide_token_expires_at,
    now: Date.now(),
  })
}

function formatDate(value: string | null): string {
  if (!value) return '—'
  const parsed = new Date(`${value.slice(0, 10)}T00:00:00Z`)
  if (Number.isNaN(parsed.getTime())) return value
  return parsed.toLocaleDateString('en-IN', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  })
}

/**
 * Public guide decision page.
 *
 * The token is the only credential, so the page renders a deliberately narrow
 * summary: the applicant's name, position, affiliation, guide, dates and
 * project. No email addresses, phone numbers, files or portal records.
 */
export default async function GuideDecisionPage({
  params,
}: {
  params: Promise<{ token: string }>
}) {
  const { token } = await params
  const value = token.trim().toLowerCase()
  if (!GUIDE_TOKEN.test(value)) notFound()

  const admin = createAdminClient()

  const { data: application } = await admin
    .from('onboarding_applications')
    .select(
      'id, ref, status, full_name, role_key, affiliation, joined_on, tenure_end, guide_id, project_id, photo_path, guide_approved_at, guide_token_expires_at',
    )
    .eq('guide_token', value)
    .maybeSingle()

  // No applicant detail after a decision or after the link expired. A forwarded
  // mail kept showing the photograph and dates for ever (audit 04 M7).
  if (!application || !tokenIsLive(application)) {
    notFound()
  }

  const [{ data: guide }, { data: project }] = await Promise.all([
    application.guide_id
      ? admin
          .from('profiles')
          .select('full_name')
          .eq('id', application.guide_id)
          .maybeSingle()
      : Promise.resolve({ data: null as { full_name: string } | null }),
    application.project_id
      ? admin
          .from('projects')
          .select('code, title')
          .eq('id', application.project_id)
          .maybeSingle()
      : Promise.resolve({ data: null as { code: string; title: string } | null }),
  ])

  let photoUrl: string | null = null
  if (application.photo_path) {
    const { data: signed } = await admin.storage
      .from('documents')
      .createSignedUrl(application.photo_path, 60 * 60)
    photoUrl = signed?.signedUrl ?? null
  }

  const open = application.status === 'guide_pending' && !application.guide_approved_at
  // The application names the org it belongs to; brand the page from that row,
  // never from a compiled-in tenant.
  const org = orgBranding({ code: application.affiliation })
  const orgLabel = application.affiliation
    ? affiliationLabel(application.affiliation).split(' — ')[0]
    : org.shortName

  return (
    <div className="min-h-dvh bg-paper">
      <div className="mx-auto w-full max-w-3xl px-5 py-8 sm:px-8 sm:py-12">
        <BrandHeader />

        <main className="mt-10 sm:mt-14">
          <p className="text-stamp text-gold-700">{orgLabel} Portal</p>
          <h1 className="mt-3 font-display text-[28px] leading-tight text-ink">
            {GUIDE_COPY.title}
          </h1>
          <p className="mt-2 text-[13px] leading-relaxed text-ink-500">
            You have been named as the guide for this application. Approving it sends the
            application to the {orgLabel} office; rejecting it closes the application.
          </p>

          <div className="mt-8 rounded-sm border border-line bg-surface p-5 sm:p-6">
            <div className="flex flex-wrap items-start gap-5">
              {photoUrl ? (
                <Image
                  src={photoUrl}
                  alt="Applicant photograph"
                  width={96}
                  height={96}
                  unoptimized
                  className="size-24 shrink-0 rounded-xs border border-line object-cover"
                />
              ) : (
                <div
                  aria-hidden="true"
                  className="flex size-24 shrink-0 items-center justify-center rounded-xs border border-line bg-ink-50 font-mono text-[11px] text-ink-400"
                >
                  No photo
                </div>
              )}
              <div className="min-w-0">
                <h2 className="font-display text-2xl leading-snug text-ink">
                  {application.full_name}
                </h2>
                <p className="mt-1 text-[13px] text-ink-600">
                  {roleLabel(application.role_key)}
                </p>
                <p className="text-[12px] text-ink-400">
                  {affiliationLabel(application.affiliation)}
                </p>
                <p className="mt-2 font-mono text-[11px] text-ink-400">
                  {application.ref}
                </p>
              </div>
            </div>

            <dl className="mt-6 divide-y divide-line rounded-xs border border-line text-[13px]">
              <SummaryRow label="Guide" value={guide?.full_name ?? '—'} />
              <SummaryRow label="Joined on" value={formatDate(application.joined_on)} />
              <SummaryRow
                label="Position ends on"
                value={formatDate(application.tenure_end)}
              />
              <SummaryRow
                label="Project"
                value={project ? `${project.code} · ${project.title}` : '—'}
              />
            </dl>
          </div>

          <div className="mt-6 rounded-sm border border-line bg-surface p-5 sm:p-6">
            {open ? (
              <GuideDecision token={value} />
            ) : (
              <div>
                <h2 className="font-display text-lg leading-snug text-ink">
                  Application closed
                </h2>
                <p className="mt-2 text-[13px] leading-relaxed text-ink-600">
                  {GUIDE_COPY.closed}
                </p>
                <Link
                  href="/"
                  className="mt-4 inline-block text-[13px] font-medium text-ink underline decoration-gold underline-offset-4"
                >
                  {orgLabel} Portal
                </Link>
              </div>
            )}
          </div>

          <p className="mt-6 text-[11px] leading-relaxed text-ink-400">
            This page shows only what is needed for the decision. No contact details,
            documents or portal records are exposed.
          </p>
        </main>
      </div>
    </div>
  )
}

function SummaryRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-baseline justify-between gap-6 px-4 py-2.5">
      <dt className="shrink-0 text-[12px] text-ink-400">{label}</dt>
      <dd className="text-right text-ink">{value}</dd>
    </div>
  )
}
