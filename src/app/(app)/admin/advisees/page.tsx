import type { Metadata } from 'next'
import Link from 'next/link'
import { ArrowLeft, ArrowRight, GraduationCap } from 'lucide-react'

import { AdvisorForm } from '@/components/admin/advisor-form'
import { day } from '@/components/projects/labels'
import { buttonVariants } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { EmptyState } from '@/components/ui/empty-state'
import { StatusStamp } from '@/components/ui/stamp'
import { createClient } from '@/lib/supabase/server'
import { requirePageAccess } from '@/server/auth/guard'
import { listAdvisors, listScholars } from '../groups/_lib/people'

export const metadata: Metadata = { title: 'Advisors' }

/**
 * Office flow for guide allocation.
 *
 * The office files a request; the professor answers it on /projects, where their
 * role can already reach. This page shows what is filed so the office is not
 * left guessing.
 */
export default async function AdvisorsPage() {
  await requirePageAccess('/admin/advisees')
  const supabase = await createClient()

  const [scholars, advisors, { data: acceptedRows }, { data: pendingRows }] =
    await Promise.all([
      listScholars(),
      listAdvisors(),
      supabase
        .from('advisor_assignments')
        .select('student_id, advisor_id')
        .eq('is_primary', true)
        .eq('status', 'accepted')
        .is('effective_to', null),
      supabase
        .from('advisor_assignments')
        .select('id, student_id, advisor_id, effective_from, created_at')
        .eq('status', 'pending')
        .order('created_at', { ascending: false })
        .limit(100),
    ])

  const accepted = acceptedRows ?? []
  const pending = pendingRows ?? []

  const personIds = [
    ...new Set([
      ...accepted.map((row) => row.advisor_id),
      ...pending.flatMap((row) => [row.student_id, row.advisor_id]),
    ]),
  ]

  const nameById = new Map<string, string>()
  if (personIds.length > 0) {
    const { data: people } = await supabase
      .from('directory')
      .select('id, full_name')
      .in('id', personIds)

    for (const person of people ?? []) nameById.set(person.id, person.full_name)
  }

  const currentAdvisor = accepted.map((row) => ({
    studentId: row.student_id,
    advisorName: nameById.get(row.advisor_id) ?? 'Unknown',
  }))

  const pendingByName = pending.map((row) => ({
    studentId: row.student_id,
    advisorName: nameById.get(row.advisor_id) ?? 'Unknown',
  }))

  return (
    <div className="space-y-7">
      <div className="flex flex-col gap-4 border-b border-line pb-6 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <Link
            href="/admin/users"
            className="inline-flex items-center gap-1.5 rounded-xs text-[12px] font-medium text-ink-500 hover:text-ink"
          >
            <ArrowLeft aria-hidden="true" className="size-3.5" />
            All accounts
          </Link>
          <h1 className="mt-3 font-display text-3xl leading-tight text-ink">Advisors</h1>
          <p className="mt-1.5 max-w-xl text-[13px] leading-relaxed text-ink-500">
            File the guide request for a scholar. The professor accepts or declines it, and
            only acceptance starts the assignment.
          </p>
        </div>

        <Link
          href="/admin/groups"
          className={buttonVariants({ variant: 'outline', size: 'sm' })}
        >
          <GraduationCap aria-hidden="true" strokeWidth={1.75} className="size-3.5" />
          Research groups
          <ArrowRight aria-hidden="true" strokeWidth={1.75} className="size-3.5" />
        </Link>
      </div>

      {scholars.length === 0 || advisors.length === 0 ? (
        <EmptyState
          title="Not enough accounts yet"
          description="You need at least one active scholar and one active professor before a guide can be requested."
        />
      ) : (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Request a guide</CardTitle>
          </CardHeader>
          <CardContent>
            <AdvisorForm
              scholars={scholars}
              advisors={advisors}
              current={currentAdvisor}
              pending={pendingByName}
            />
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Pending guide requests</CardTitle>
          <p className="text-[12px] text-ink-400">
            Waiting for the named professor. The office cannot answer on their behalf.
          </p>
        </CardHeader>

        {pending.length === 0 ? (
          <CardContent>
            <p className="text-[13px] leading-relaxed text-ink-500">
              No request is awaiting a response.
            </p>
          </CardContent>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[38rem] border-collapse text-left">
              <thead>
                <tr className="border-b border-line bg-paper">
                  {['Scholar', 'Guide', 'Filed', 'Status'].map((heading) => (
                    <th
                      key={heading}
                      scope="col"
                      className="text-stamp px-4 py-2.5 font-normal text-ink-400"
                    >
                      {heading}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {pending.map((row) => (
                  <tr key={row.id} className="border-b border-line last:border-0">
                    <td className="px-4 py-3 text-[13px] text-ink">
                      {nameById.get(row.student_id) ?? 'Unknown scholar'}
                    </td>
                    <td className="px-4 py-3 text-[12px] text-ink-500">
                      {nameById.get(row.advisor_id) ?? 'Unknown professor'}
                    </td>
                    <td className="px-4 py-3 text-[12px] whitespace-nowrap text-ink-500">
                      {day(row.created_at.slice(0, 10))}
                    </td>
                    <td className="px-4 py-3">
                      <StatusStamp variant="pending">Pending</StatusStamp>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  )
}
