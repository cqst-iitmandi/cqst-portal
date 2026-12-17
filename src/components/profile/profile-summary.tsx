import Link from 'next/link'
import { Mail } from 'lucide-react'

import { Avatar } from '@/components/ui/avatar'
import { Card, CardContent } from '@/components/ui/card'
import { StatusStamp } from '@/components/ui/stamp'
import {
  formatProfileDate,
  PROFILE_COPY,
  profileStatusLabel,
  profileStatusVariant,
} from '@/components/profile/copy'
import type { OwnProfile } from '@/server/actions/profile'

export interface ProfileSummaryProps {
  profile: OwnProfile
  roleLabel: string
  /** Effective name from the session (display name, or full name for office). */
  shownName?: string
  /** Public URL of `profile.avatarPath`, resolved by the page. */
  avatarUrl?: string | null
}

function IdentityRow({
  label,
  value,
}: {
  label: string
  value: string | null
}) {
  return (
    <div className="min-w-0">
      <dt className="text-stamp text-ink-300">{label}</dt>
      <dd className="mt-1 truncate text-[13px] text-ink">
        {value ?? <span className="text-ink-400">{PROFILE_COPY.notRecorded}</span>}
      </dd>
    </div>
  )
}

/**
 * Read-only identity held by the office: name, email, roll, programme,
 * department, joining date and funding. Editing lives in the form below.
 */
export function ProfileSummary({
  profile,
  roleLabel,
  shownName,
  avatarUrl,
}: ProfileSummaryProps) {
  const name = shownName ?? profile.displayName ?? profile.fullName
  return (
    <Card>
      <CardContent className="flex flex-col gap-5 sm:flex-row sm:items-start">
        <Avatar name={name} src={avatarUrl ?? undefined} size="lg" />

        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <h2 className="font-display text-xl leading-tight text-ink">{name}</h2>
            <StatusStamp variant={profileStatusVariant(profile.status)}>
              {profileStatusLabel(profile.status)}
            </StatusStamp>
          </div>

          <p className="mt-1 text-[13px] text-ink-500">
            {profile.roleTitle ?? roleLabel}
          </p>

          <a
            href={`mailto:${profile.email}`}
            className="mt-1 inline-flex max-w-full items-center gap-1.5 rounded-xs font-mono text-[11px] text-ink-400 transition-colors duration-150 hover:text-ink"
          >
            <Mail aria-hidden="true" strokeWidth={1.75} className="size-3.5 shrink-0" />
            <span className="truncate">{profile.email}</span>
          </a>

          <dl className="mt-5 grid gap-x-6 gap-y-4 border-t border-line pt-4 sm:grid-cols-2">
            <IdentityRow label={PROFILE_COPY.roll} value={profile.rollNumber} />
            <IdentityRow label={PROFILE_COPY.programme} value={roleLabel} />
            <IdentityRow
              label={PROFILE_COPY.department}
              value={profile.department}
            />
            <IdentityRow
              label={PROFILE_COPY.joinedOn}
              value={formatProfileDate(profile.joinedOn)}
            />
            <IdentityRow
              label={PROFILE_COPY.funding}
              value={profile.fundingSource}
            />
          </dl>

          <p className="mt-4 text-[11px] leading-relaxed text-ink-400">
            {PROFILE_COPY.identityHint}{' '}
            <Link
              href="/guide"
              className="rounded-xs text-ink-500 underline decoration-line underline-offset-4 transition-colors duration-150 hover:text-ink"
            >
              Who can change this?
            </Link>
          </p>
        </div>
      </CardContent>
    </Card>
  )
}
