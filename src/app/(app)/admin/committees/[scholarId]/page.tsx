import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { ArrowLeft, ClipboardList, FileText, UserCog } from 'lucide-react'

import { committeeCopy } from '@/components/committees/copy'
import { CloseCommitteeButton } from '@/components/committees/close-committee'
import {
  COMMITTEE_KINDS,
  committeeKindDescription,
  committeeKindLabel,
  committeeMemberRoleLabel,
  committeeStatusLabel,
  committeeStatusStamp,
  day,
  kindForScholarRoles,
  scholarshipProgram,
  type CommitteeKind,
  type CommitteeStatus,
} from '@/components/committees/format'
import { CommitteeCreateForm } from '@/components/committees/committee-create-form'
import { CommitteeMemberActions } from '@/components/committees/member-actions'
import { CommitteeMemberForm } from '@/components/committees/member-form'
import { ReviewLink } from '@/components/committees/review-link'
import { TaGuideForm } from '@/components/committees/ta-guide-form'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { StatusStamp } from '@/components/ui/stamp'
import { createAdminClient, createClient } from '@/lib/supabase/server'
import { hasAnyRole, type RoleKey } from '@/lib/rbac'
import { pluralise } from '@/lib/utils'
import { requirePageAccess } from '@/server/auth/guard'
import { guidesFor, isAdvisorOf, listFaculty, liveRolesByUserIds } from '../_lib/data'

export const metadata: Metadata = { title: 'Committee' }

const CENTRE_ROLES = ['super_admin', 'chair', 'office'] as const

interface CommitteeRecord {
  id: string
  kind: CommitteeKind
  status: CommitteeStatus
  created_at: string
}

interface MemberRecord {
  id: string
  committee_id: string
  user_id: string | null
  external_name: string | null
  external_email: string | null
  external_affiliation: string | null
  external_title: string | null
  member_role: string
  access_token: string | null
  token_expires_at: string | null
}

interface TaHistoryRecord {
  id: string
  ta_guide_id: string
  effective_from: string
  effective_to: string | null
  reason: string | null
}

/**
 * One scholar's committees, members, review links and TA-guide history.
 *
 * The office, the chair and an administrator manage any scholar. A professor
 * manages the scholars they guide. External members never appear here as
 * accounts: they exist only as rows with a name, email and token.
 */
export default async function CommitteeDetailPage({
  params,
}: {
  params: Promise<{ scholarId: string }>
}) {
  const session = await requirePageAccess('/admin/committees')
  const { scholarId } = await params

  const admin = createAdminClient()
  const supabase = await createClient()

  const { data: scholar } = await admin
    .from('profiles')
    .select('id, full_name, email, status, ta_guide_id')
    .eq('id', scholarId)
    .maybeSingle()

  if (!scholar) notFound()

  const isCentre = hasAnyRole(session.roles, CENTRE_ROLES)
  const isGuide = hasAnyRole(session.roles, ['prof', 'chair'])
    ? await isAdvisorOf(session.id, scholarId)
    : false

  if (!isCentre && !isGuide) notFound()

  const rolesById = await liveRolesByUserIds([scholarId])
  const roles: RoleKey[] = rolesById.get(scholarId) ?? []
  const inferredKind = kindForScholarRoles(roles)
  const program = scholarshipProgram(roles)

  const [{ data: committeeRows }, { data: historyRows }, guides, faculty] =
    await Promise.all([
      supabase
        .from('scholar_committees')
        .select('id, kind, status, created_at')
        .eq('scholar_id', scholarId)
        .order('kind', { ascending: true }),
      supabase
        .from('ta_guide_history')
        .select('id, ta_guide_id, effective_from, effective_to, reason')
        .eq('scholar_id', scholarId)
        .order('effective_from', { ascending: false }),
      guidesFor([scholarId]),
      listFaculty(),
    ])

  const committees: CommitteeRecord[] = committeeRows ?? []
  const committeeIds = committees.map((committee) => committee.id)

  const { data: memberRows } =
    committeeIds.length > 0
      ? await supabase
          .from('scholar_committee_members')
          .select(
            'id, committee_id, user_id, external_name, external_email, external_affiliation, external_title, member_role, access_token, token_expires_at',
          )
          .in('committee_id', committeeIds)
          .order('created_at', { ascending: true })
      : { data: [] as MemberRecord[] }

  const members: MemberRecord[] = memberRows ?? []

  const internalIds = [
    ...new Set(
      members.map((member) => member.user_id).filter((id): id is string => id !== null),
    ),
  ]

  const { data: internalPeople } =
    internalIds.length > 0
      ? await admin.from('profiles').select('id, full_name, email').in('id', internalIds)
      : { data: [] as Array<{ id: string; full_name: string; email: string }> }

  const peopleById = new Map(
    (internalPeople ?? []).map((person) => [person.id, person] as const),
  )

  const taGuide = scholar.ta_guide_id
    ? (
        await admin
          .from('profiles')
          .select('id, full_name')
          .eq('id', scholar.ta_guide_id)
          .maybeSingle()
      ).data
    : null

  const history: TaHistoryRecord[] = historyRows ?? []
  const historyGuideIds = [...new Set(history.map((row) => row.ta_guide_id))]
  const { data: historyPeople } =
    historyGuideIds.length > 0
      ? await admin.from('profiles').select('id, full_name').in('id', historyGuideIds)
      : { data: [] as Array<{ id: string; full_name: string }> }

  const historyNames = new Map(
    (historyPeople ?? []).map((person) => [person.id, person.full_name] as const),
  )

  const existingKinds = new Set(committees.map((committee) => committee.kind))
  const creatable: CommitteeKind[] =
    inferredKind === null
      ? []
      : isCentre
        ? COMMITTEE_KINDS.filter((kind) => !existingKinds.has(kind))
        : existingKinds.has(inferredKind)
          ? []
          : [inferredKind]

  const guide = guides.get(scholarId) ?? null

  return (
    <div className="space-y-7">
      <div>
        <Link
          href="/admin/committees"
          className="inline-flex items-center gap-1.5 rounded-xs text-[12px] font-medium text-ink-500 transition-colors duration-150 hover:text-ink"
        >
          <ArrowLeft aria-hidden="true" strokeWidth={1.75} className="size-3.5" />
          {committeeCopy.detail.back}
        </Link>

        <h1 className="mt-3 font-display text-3xl leading-tight text-ink">
          {scholar.full_name}
        </h1>
        <p className="mt-1.5 text-[13px] text-ink-500">
          {program}
          <span className="mx-2 text-ink-300">·</span>
          <span className="font-mono text-[11px] text-ink-400">{scholar.email}</span>
        </p>
        <p className="mt-1 text-[12px] text-ink-500">
          Academic guide:{' '}
          <span className="text-ink">{guide?.name ?? 'not recorded'}</span>
          {taGuide ? (
            <>
              <span className="mx-2 text-ink-300">·</span>
              TA guide: <span className="text-ink">{taGuide.full_name}</span>
            </>
          ) : null}
        </p>
      </div>

      {committees.length === 0 && creatable.length === 0 ? (
        <Card>
          <CardContent>
            <p className="text-[13px] leading-relaxed text-ink-500">
              This scholar&apos;s degree does not carry a DC or APC. No committee is
              expected.
            </p>
          </CardContent>
        </Card>
      ) : null}

      {committees.map((committee) => {
        const committeeMembers = members
          .filter((member) => member.committee_id === committee.id)
          .sort((a, b) => roleOrder(a.member_role) - roleOrder(b.member_role))
        const closed = committee.status === 'closed'

        return (
          <Card key={committee.id}>
            <CardHeader className="flex-row items-start justify-between gap-4">
              <div>
                <CardTitle className="flex flex-wrap items-center gap-2 text-base">
                  <ClipboardList
                    aria-hidden="true"
                    strokeWidth={1.75}
                    className="size-4 text-ink-300"
                  />
                  {committeeKindLabel(committee.kind)}
                  <StatusStamp variant={committeeStatusStamp(committee.status)}>
                    {committeeStatusLabel(committee.status)}
                  </StatusStamp>
                </CardTitle>
                <p className="mt-1 text-[12px] text-ink-400">
                  {committeeKindDescription(committee.kind)} Formed{' '}
                  {day(committee.created_at.slice(0, 10))}.
                </p>
              </div>
              {!closed ? (
                <CloseCommitteeButton
                  committeeId={committee.id}
                  kindLabel={committeeKindLabel(committee.kind)}
                />
              ) : null}
            </CardHeader>

            {closed ? (
              <CardContent>
                <p className="text-[12px] leading-relaxed text-ink-500">
                  {committeeCopy.detail.closed}
                </p>
              </CardContent>
            ) : null}

            {committeeMembers.length === 0 ? (
              <CardContent>
                <p className="text-[13px] leading-relaxed text-ink-500">
                  {committeeCopy.detail.noMembers}
                </p>
              </CardContent>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[46rem] border-collapse text-left">
                  <thead>
                    <tr className="border-b border-line bg-paper">
                      {['Member', 'Role', 'Contact', 'Review link', ''].map(
                        (heading, index) => (
                          <th
                            key={heading || 'actions'}
                            scope="col"
                            className="text-stamp px-4 py-2.5 font-normal text-ink-400"
                          >
                            {index === 4 ? (
                              <span className="sr-only">Actions</span>
                            ) : (
                              heading
                            )}
                          </th>
                        ),
                      )}
                    </tr>
                  </thead>
                  <tbody>
                    {committeeMembers.map((member) => {
                      const person = member.user_id
                        ? (peopleById.get(member.user_id) ?? null)
                        : null
                      const name =
                        member.external_name ?? person?.full_name ?? 'Unknown member'
                      const email = member.external_email ?? person?.email ?? null
                      const detail = member.external_affiliation
                        ? [member.external_title, member.external_affiliation]
                            .filter(Boolean)
                            .join(', ')
                        : (member.external_title ?? null)
                      const live =
                        !closed &&
                        member.access_token !== null &&
                        (member.token_expires_at === null ||
                          Date.parse(member.token_expires_at) > Date.now())

                      return (
                        <tr
                          key={member.id}
                          className="border-b border-line last:border-0"
                        >
                          <td className="px-4 py-3">
                            <p className="text-[13px] text-ink">{name}</p>
                            <p className="text-[11px] text-ink-400">
                              {detail ??
                                (member.user_id ? 'Directory account' : 'External')}
                            </p>
                          </td>
                          <td className="px-4 py-3 text-[12px] text-ink-500">
                            {committeeMemberRoleLabel(member.member_role)}
                          </td>
                          <td className="px-4 py-3">
                            <p className="font-mono text-[10px] text-ink-500">
                              {email ?? '—'}
                            </p>
                            {member.token_expires_at ? (
                              <p className="text-[10px] text-ink-400">
                                Link expires {day(member.token_expires_at.slice(0, 10))}
                              </p>
                            ) : null}
                          </td>
                          <td className="max-w-[20rem] px-4 py-3">
                            {live && member.access_token ? (
                              <ReviewLink token={member.access_token} />
                            ) : (
                              <StatusStamp variant="neutral">
                                {closed ? 'Revoked' : 'No link'}
                              </StatusStamp>
                            )}
                          </td>
                          <td className="px-4 py-3 text-right">
                            {!closed ? (
                              <CommitteeMemberActions
                                memberId={member.id}
                                memberName={name}
                              />
                            ) : null}
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            )}

            {!closed ? (
              <div className="border-t border-line px-5 py-4">
                <p className="mb-3 text-[12px] font-medium text-ink">
                  {committeeCopy.detail.addMember}
                </p>
                <CommitteeMemberForm committeeId={committee.id} people={faculty} />
              </div>
            ) : null}
          </Card>
        )
      })}

      {creatable.length > 0 ? (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">
              {committeeCopy.detail.createTitle}
            </CardTitle>
            <p className="text-[12px] text-ink-400">
              {committeeCopy.detail.createDescription}
            </p>
          </CardHeader>
          <CardContent>
            <CommitteeCreateForm
              scholarId={scholarId}
              kinds={creatable}
              defaultKind={
                inferredKind && creatable.includes(inferredKind)
                  ? inferredKind
                  : (creatable[0] ?? 'apc')
              }
              canOverride={isCentre}
            />
          </CardContent>
        </Card>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <FileText
              aria-hidden="true"
              strokeWidth={1.75}
              className="size-4 text-ink-300"
            />
            {committeeCopy.detail.annualReport}
          </CardTitle>
          <p className="text-[12px] text-ink-400">
            {committeeCopy.detail.annualReportHint}
          </p>
        </CardHeader>
        <CardContent>
          <Link
            href={`/progress?scholar=${scholarId}`}
            className="inline-flex items-center gap-1.5 rounded-xs text-[12px] font-medium text-gold-700 hover:underline hover:underline-offset-4"
          >
            {committeeCopy.detail.openAnnualReport}
          </Link>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <UserCog
              aria-hidden="true"
              strokeWidth={1.75}
              className="size-4 text-ink-300"
            />
            {committeeCopy.detail.ta}
          </CardTitle>
          <p className="text-[12px] text-ink-400">{committeeCopy.detail.taHint}</p>
        </CardHeader>
        <CardContent className="space-y-5">
          <div className="flex flex-wrap items-baseline gap-2">
            <span className="text-stamp text-ink-400">
              {committeeCopy.detail.taCurrent}
            </span>
            <span className="text-[13px] text-ink">
              {taGuide?.full_name ?? committeeCopy.detail.taNone}
            </span>
          </div>

          <TaGuideForm
            scholarId={scholarId}
            guides={faculty}
            currentGuideId={scholar.ta_guide_id}
          />

          <div className="border-t border-line pt-4">
            <p className="mb-2 text-[12px] font-medium text-ink">
              {committeeCopy.detail.taHistory}
            </p>
            {history.length === 0 ? (
              <p className="text-[12px] text-ink-400">
                {committeeCopy.detail.taNoHistory}
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[32rem] border-collapse text-left">
                  <thead>
                    <tr className="border-b border-line bg-paper">
                      {[
                        'TA guide',
                        committeeCopy.detail.effectiveFrom,
                        committeeCopy.detail.effectiveTo,
                        'Reason',
                      ].map((heading) => (
                        <th
                          key={heading}
                          scope="col"
                          className="text-stamp px-4 py-2 font-normal text-ink-400"
                        >
                          {heading}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {history.map((row) => (
                      <tr key={row.id} className="border-b border-line last:border-0">
                        <td className="px-4 py-2.5 text-[12px] text-ink">
                          {historyNames.get(row.ta_guide_id) ?? 'Unknown professor'}
                        </td>
                        <td className="px-4 py-2.5 text-[12px] whitespace-nowrap text-ink-500">
                          {day(row.effective_from)}
                        </td>
                        <td className="px-4 py-2.5 text-[12px] whitespace-nowrap text-ink-500">
                          {row.effective_to
                            ? day(row.effective_to)
                            : committeeCopy.detail.present}
                        </td>
                        <td className="max-w-[20rem] px-4 py-2.5 text-[12px] text-ink-500">
                          {row.reason ?? '—'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <p className="mt-3 text-[11px] text-ink-400">
              {pluralise(history.length, 'assignment')} recorded.
            </p>
          </div>
        </CardContent>
      </Card>
    </div>
  )
}

function roleOrder(role: string): number {
  if (role === 'chair') return 0
  if (role === 'guide') return 1
  if (role === 'co_guide') return 2
  return 3
}
