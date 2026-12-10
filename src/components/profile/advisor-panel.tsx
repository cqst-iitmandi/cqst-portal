import { Users } from 'lucide-react'

import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'
import { StatusStamp } from '@/components/ui/stamp'
import {
  advisorStatusLabel,
  advisorStatusVariant,
  formatProfileDate,
  PROFILE_COPY,
} from '@/components/profile/copy'
import type { OwnProfile } from '@/server/actions/profile'

export interface AdvisorPanelProps {
  profile: OwnProfile
}

/** Group membership and every guide assignment, including pending invitations. */
export function AdvisorPanel({ profile }: AdvisorPanelProps) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>{PROFILE_COPY.guidesTitle}</CardTitle>
        <CardDescription>{PROFILE_COPY.guidesHint}</CardDescription>
      </CardHeader>

      <CardContent className="space-y-5">
        <div>
          <p className="text-stamp text-ink-300">{PROFILE_COPY.group}</p>
          {profile.group ? (
            <div className="mt-1.5">
              <p className="text-[13px] font-medium text-ink">{profile.group.name}</p>
              {profile.group.advisorName ? (
                <p className="mt-0.5 text-[12px] text-ink-500">
                  Led by {profile.group.advisorName}
                </p>
              ) : null}
              {profile.group.description ? (
                <p className="mt-1.5 text-[12px] leading-relaxed text-ink-500">
                  {profile.group.description}
                </p>
              ) : null}
            </div>
          ) : (
            <p className="mt-1.5 text-[12px] text-ink-400">{PROFILE_COPY.groupNone}</p>
          )}
        </div>

        <div className="border-t border-line pt-4">
          {profile.advisors.length === 0 ? (
            <p className="flex items-start gap-2 text-[12px] leading-relaxed text-ink-400">
              <Users
                aria-hidden="true"
                strokeWidth={1.75}
                className="mt-px size-3.5 shrink-0"
              />
              {PROFILE_COPY.noGuides}
            </p>
          ) : (
            <ul className="divide-y divide-line">
              {profile.advisors.map((advisor) => {
                const since = formatProfileDate(advisor.effectiveFrom)
                const until = formatProfileDate(advisor.effectiveTo)

                return (
                  <li
                    key={advisor.id}
                    className="flex flex-col gap-2 py-3 first:pt-0 last:pb-0 sm:flex-row sm:items-start sm:justify-between"
                  >
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <p className="truncate text-[13px] font-medium text-ink">
                          {advisor.name}
                        </p>
                        <StatusStamp variant="neutral">
                          {advisor.isPrimary
                            ? PROFILE_COPY.primaryGuide
                            : PROFILE_COPY.coGuide}
                        </StatusStamp>
                      </div>
                      {advisor.roleTitle ? (
                        <p className="mt-0.5 truncate text-[12px] text-ink-500">
                          {advisor.roleTitle}
                        </p>
                      ) : null}
                      {since ? (
                        <p className="mt-0.5 text-[11px] text-ink-400">
                          {PROFILE_COPY.since} {since}
                          {until ? ` ${PROFILE_COPY.until} ${until}` : ''}
                        </p>
                      ) : null}
                    </div>

                    <div className="shrink-0 sm:text-right">
                      <StatusStamp variant={advisorStatusVariant(advisor.status)}>
                        {advisorStatusLabel(advisor.status)}
                      </StatusStamp>
                    </div>
                  </li>
                )
              })}
            </ul>
          )}
        </div>
      </CardContent>
    </Card>
  )
}
