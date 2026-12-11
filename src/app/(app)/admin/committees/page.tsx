import type { Metadata } from 'next'
import Link from 'next/link'
import { ArrowLeft, UsersRound } from 'lucide-react'

import { committeeCopy } from '@/components/committees/copy'
import {
  committeeKindShort,
  committeeStatusLabel,
  committeeStatusStamp,
  type CommitteeKind,
  type CommitteeStatus,
} from '@/components/committees/format'
import { ScholarSearch } from '@/components/committees/scholar-search'
import { EmptyState } from '@/components/ui/empty-state'
import { StatusStamp } from '@/components/ui/stamp'
import { createAdminClient } from '@/lib/supabase/server'
import { hasAnyRole } from '@/lib/rbac'
import { pluralise } from '@/lib/utils'
import { requirePageAccess } from '@/server/auth/guard'
import { adviseeIds, guidesFor, listCommitteeScholars } from './_lib/data'

export const metadata: Metadata = { title: 'Committees' }

const CENTRE_ROLES = ['super_admin', 'chair', 'office'] as const
const FACULTY_ROLES = ['prof', 'chair'] as const

interface CommitteeSummary {
  id: string
  kind: CommitteeKind
  status: CommitteeStatus
  memberCount: number
}

/**
 * The committee register.
 *
 * The office, the chair and an administrator see every scholar. A professor
 * sees the scholars they guide, which is why the guard is `/admin/committees`
 * (a rule that admits all four roles) rather than only the office console.
 */
export default async function CommitteesPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string }>
}) {
  const session = await requirePageAccess('/admin/committees')
  const { q } = await searchParams

  const isCentre = hasAnyRole(session.roles, CENTRE_ROLES)
  if (!isCentre && !hasAnyRole(session.roles, FACULTY_ROLES)) {
    return (
      <div className="space-y-6">
        <h1 className="font-display text-3xl text-ink">{committeeCopy.list.title}</h1>
        <p className="max-w-xl text-[13px] leading-relaxed text-ink-500">
          {committeeCopy.list.lockedDescription}
        </p>
      </div>
    )
  }

  let scholars = await listCommitteeScholars()

  if (!isCentre) {
    const own = await adviseeIds(session.id)
    scholars = scholars.filter((scholar) => own.has(scholar.id))
  }

  const visibleIds = scholars.map((scholar) => scholar.id)
  const [guides, committeesByScholar] = await Promise.all([
    guidesFor(visibleIds),
    loadCommittees(visibleIds),
  ])

  const query = (q ?? '').trim().toLowerCase()
  const filtered = query
    ? scholars.filter(
        (scholar) =>
          scholar.name.toLowerCase().includes(query) ||
          scholar.email.toLowerCase().includes(query),
      )
    : scholars

  return (
    <div className="space-y-7">
      <header className="border-b border-line pb-6">
        <Link
          href={isCentre ? '/admin' : '/projects'}
          className="inline-flex items-center gap-1.5 rounded-xs text-[12px] font-medium text-ink-500 transition-colors duration-150 hover:text-ink"
        >
          <ArrowLeft aria-hidden="true" strokeWidth={1.75} className="size-3.5" />
          {isCentre ? 'Administration' : 'Projects'}
        </Link>

        <h1 className="mt-3 font-display text-3xl leading-tight text-ink">
          {committeeCopy.list.title}
        </h1>
        <p className="mt-1.5 max-w-2xl text-[13px] leading-relaxed text-ink-500">
          {committeeCopy.list.description}
        </p>
      </header>

      <ScholarSearch
        scholars={scholars.map((scholar) => ({
          id: scholar.id,
          name: scholar.name,
          program: scholar.program,
        }))}
        initialQuery={q ?? ''}
      />

      {filtered.length === 0 ? (
        <EmptyState
          icon={<UsersRound aria-hidden="true" strokeWidth={1.5} className="size-4" />}
          title={committeeCopy.list.emptyTitle}
          description={
            isCentre
              ? committeeCopy.list.emptyDescription
              : committeeCopy.list.lockedDescription
          }
        />
      ) : (
        <div className="overflow-x-auto rounded-sm border border-line bg-surface">
          <table className="w-full min-w-[48rem] border-collapse text-left">
            <thead>
              <tr className="border-b border-line bg-paper">
                {['Scholar', 'Programme', 'Guide', 'Committee', ''].map(
                  (heading, index) => (
                    <th
                      key={heading || 'open'}
                      scope="col"
                      className="text-stamp px-4 py-2.5 font-normal text-ink-400"
                    >
                      {index === 4 ? <span className="sr-only">Open</span> : heading}
                    </th>
                  ),
                )}
              </tr>
            </thead>
            <tbody>
              {filtered.map((scholar) => {
                const guide = guides.get(scholar.id) ?? null
                const committees = committeesByScholar.get(scholar.id) ?? []
                const sorted = [...committees].sort((a, b) =>
                  a.kind === b.kind ? 0 : a.kind === 'dc' ? -1 : 1,
                )

                return (
                  <tr
                    key={scholar.id}
                    className="border-b border-line last:border-0 hover:bg-paper/70"
                  >
                    <td className="px-4 py-3">
                      <Link
                        href={`/admin/committees/${scholar.id}`}
                        className="rounded-xs text-[13px] font-medium text-ink hover:underline hover:underline-offset-4"
                      >
                        {scholar.name}
                      </Link>
                      <p className="truncate font-mono text-[10px] text-ink-400">
                        {scholar.email}
                      </p>
                    </td>
                    <td className="px-4 py-3 text-[12px] text-ink-500">
                      {scholar.program}
                    </td>
                    <td className="px-4 py-3 text-[12px] text-ink-500">
                      {guide?.name ?? committeeCopy.list.guideMissing}
                    </td>
                    <td className="px-4 py-3">
                      {sorted.length === 0 ? (
                        <StatusStamp variant="neutral">
                          {scholar.defaultKind
                            ? `${committeeKindShort(scholar.defaultKind)} · ${committeeCopy.list.notFormed}`
                            : committeeCopy.list.notFormed}
                        </StatusStamp>
                      ) : (
                        <div className="flex flex-wrap items-center gap-2">
                          {sorted.map((committee) => (
                            <span
                              key={committee.id}
                              className="inline-flex items-center gap-1.5"
                            >
                              <StatusStamp
                                variant={committeeStatusStamp(committee.status)}
                              >
                                {committeeKindShort(committee.kind)}
                              </StatusStamp>
                              <span className="text-[11px] text-ink-500">
                                {committeeStatusLabel(committee.status)} ·{' '}
                                {pluralise(committee.memberCount, 'member')}
                              </span>
                            </span>
                          ))}
                        </div>
                      )}
                    </td>
                    <td className="px-4 py-3 text-right">
                      <Link
                        href={`/admin/committees/${scholar.id}`}
                        className="rounded-xs text-[12px] font-medium text-gold-700 hover:underline hover:underline-offset-4"
                      >
                        Open
                      </Link>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}

      <p className="text-[11px] text-ink-400">
        {pluralise(filtered.length, 'scholar')}
        {query ? ` matching “${q?.trim()}”` : null}
      </p>
    </div>
  )
}

async function loadCommittees(
  scholarIds: readonly string[],
): Promise<Map<string, CommitteeSummary[]>> {
  const map = new Map<string, CommitteeSummary[]>()
  if (scholarIds.length === 0) return map

  const admin = createAdminClient()
  const { data: committees } = await admin
    .from('scholar_committees')
    .select('id, scholar_id, kind, status')
    .in('scholar_id', [...scholarIds])

  const rows = committees ?? []
  if (rows.length === 0) return map

  const { data: members } = await admin
    .from('scholar_committee_members')
    .select('committee_id')
    .in(
      'committee_id',
      rows.map((row) => row.id),
    )

  const countByCommittee = new Map<string, number>()
  for (const member of members ?? []) {
    countByCommittee.set(
      member.committee_id,
      (countByCommittee.get(member.committee_id) ?? 0) + 1,
    )
  }

  for (const row of rows) {
    const list = map.get(row.scholar_id) ?? []
    list.push({
      id: row.id,
      kind: row.kind,
      status: row.status,
      memberCount: countByCommittee.get(row.id) ?? 0,
    })
    map.set(row.scholar_id, list)
  }

  return map
}
