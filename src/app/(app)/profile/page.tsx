import type { Metadata } from 'next'
import Link from 'next/link'
import { redirect } from 'next/navigation'
import { ArrowUpRight } from 'lucide-react'

import { AdvisorPanel } from '@/components/profile/advisor-panel'
import { PROFILE_COPY } from '@/components/profile/copy'
import { InstituteRecord } from '@/components/profile/institute-record'
import { ProfileForm } from '@/components/profile/profile-form'
import { ProfileSummary } from '@/components/profile/profile-summary'
import { avatarPublicUrl } from '@/lib/avatar'
import { env } from '@/lib/env'
import { createClient } from '@/lib/supabase/server'
import { requirePageAccess } from '@/server/auth/guard'
import { readOwnProfile } from '@/server/actions/profile'

export const metadata: Metadata = { title: 'Profile' }

export default async function ProfilePage() {
  const session = await requirePageAccess('/profile')
  const profile = await readOwnProfile()

  if (!profile) redirect('/login')

  const supabase = await createClient()
  const { data: record } = await supabase
    .from('profiles')
    .select(
      'personal_email, employee_id, academic_rank, affiliation, affiliation_other, research_domains, office_location, webpage, group_code, linux_username, compute_tier, tools, lab_desk, prior_institution, highest_degree, orcid, google_scholar, software_other, tenure_end, group_admin, current_residence, ta_guide_id',
    )
    .eq('id', session.id)
    .maybeSingle()

  let taGuideName: string | null = null
  if (record?.ta_guide_id) {
    const { data: taGuide } = await supabase
      .from('profiles')
      .select('full_name')
      .eq('id', record.ta_guide_id)
      .maybeSingle()
    taGuideName = taGuide?.full_name ?? null
  }

  return (
    <div className="space-y-7">
      <header className="border-b border-line pb-6">
        <p className="text-stamp text-gold-700">{PROFILE_COPY.eyebrow}</p>
        <div className="mt-2 flex flex-wrap items-baseline justify-between gap-x-6 gap-y-2">
          <h1 className="font-display text-3xl leading-tight text-ink">
            {PROFILE_COPY.title}
          </h1>
          <Link
            href="/settings"
            className="inline-flex items-center gap-1 rounded-xs text-[12px] font-medium text-ink-500 transition-colors duration-150 hover:text-ink"
          >
            {PROFILE_COPY.settingsLink}
            <ArrowUpRight aria-hidden="true" strokeWidth={1.75} className="size-3.5" />
          </Link>
        </div>
        <p className="mt-1.5 max-w-xl text-[13px] leading-relaxed text-ink-500">
          {PROFILE_COPY.intro}
        </p>
      </header>

      <ProfileSummary
        profile={profile}
        roleLabel={session.roleLabel}
        shownName={session.displayName}
        avatarUrl={avatarPublicUrl(env.supabaseUrl, profile.avatarPath) ?? null}
      />

      <div className="grid gap-6 xl:grid-cols-[minmax(0,1.55fr)_minmax(0,1fr)] xl:items-start">
        <ProfileForm
          fullName={profile.fullName}
          displayName={profile.displayName}
          roleTitle={profile.roleTitle}
          department={profile.department}
          gender={profile.gender}
          bloodGroup={profile.bloodGroup}
          dateOfBirth={profile.dateOfBirth}
          phone={profile.contact.phone}
          address={profile.contact.address}
          emergencyContact={profile.contact.emergencyContact}
          bankNameOnFile={Boolean(profile.payment.bankName)}
          bankAccountHint={profile.payment.bankAccountHint}
          bankIfscHint={profile.payment.bankIfscHint}
          canEdit={session.status === 'active'}
        />

        <div className="space-y-5 xl:sticky xl:top-24">
          <AdvisorPanel profile={profile} />
          <InstituteRecord
            data={{
              personalEmail: record?.personal_email ?? null,
              employeeId: record?.employee_id ?? null,
              academicRank: record?.academic_rank ?? null,
              affiliation: record?.affiliation ?? 'cqst',
              affiliationOther: record?.affiliation_other ?? null,
              researchDomains: record?.research_domains ?? [],
              officeLocation: record?.office_location ?? null,
              webpage: record?.webpage ?? null,
              groupCode: record?.group_code ?? null,
              linuxUsername: record?.linux_username ?? null,
              computeTier: record?.compute_tier ?? null,
              tools: record?.tools ?? [],
              labDesk: record?.lab_desk ?? null,
              priorInstitution: record?.prior_institution ?? null,
              highestDegree: record?.highest_degree ?? null,
              orcid: record?.orcid ?? null,
              googleScholar: record?.google_scholar ?? null,
              softwareOther: record?.software_other ?? null,
              tenureEnd: record?.tenure_end ?? null,
              groupAdmin: record?.group_admin ?? false,
              currentResidence: record?.current_residence ?? null,
              taGuideName,
            }}
          />
        </div>
      </div>
    </div>
  )
}
