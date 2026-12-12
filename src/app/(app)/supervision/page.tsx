import type { Metadata } from 'next'
import type { ReactNode } from 'react'
import Link from 'next/link'
import { redirect } from 'next/navigation'
import { ArrowRight, GraduationCap } from 'lucide-react'

import { AssignmentCard } from '@/components/student-access/assignment-card'
import { STUDENT_ACCESS_COPY, supervisionSummary } from '@/components/student-access/copy'
import { EmptyState } from '@/components/ui/empty-state'
import { assignmentLifecycle, canSuperviseAssignments } from '@/lib/assignments'
import { requirePageAccess } from '@/server/auth/guard'
import { getSupervisedAssignments } from '@/server/queries/student-access'
import { todayIST } from '@/server/services/leave-policy'

export const metadata: Metadata = { title: 'MTP & internship supervision' }

/**
 * The guide/supervisor's read-only list of the MTP students and interns they
 * carry (0049), current and past. Scoping comes from the query filter and the
 * RLS select policy; the role gate mirrors the nav item. Nothing here writes.
 */
export default async function SupervisionPage() {
  const session = await requirePageAccess('/supervision')

  if (!canSuperviseAssignments(session.roles)) {
    redirect('/dashboard?denied=/supervision')
  }

  const assignments = await getSupervisedAssignments(session.id)
  const today = todayIST()

  const current = assignments.filter((assignment) => {
    const lifecycle = assignmentLifecycle(assignment, today)
    return lifecycle === 'live' || lifecycle === 'upcoming'
  })
  const past = assignments.filter((assignment) => {
    const lifecycle = assignmentLifecycle(assignment, today)
    return lifecycle === 'ended' || lifecycle === 'closed'
  })

  const canManage = session.isSuperAdmin || session.isOrgOffice || session.isOrgChair

  return (
    <div className="space-y-8">
      <header className="border-b border-line pb-6">
        <p className="text-stamp text-gold-700">{STUDENT_ACCESS_COPY.supervision.eyebrow}</p>
        <h1 className="mt-2 font-display text-3xl leading-tight text-ink">
          {STUDENT_ACCESS_COPY.supervision.title}
        </h1>
        <p className="mt-1.5 max-w-2xl text-[13px] leading-relaxed text-ink-500">
          {STUDENT_ACCESS_COPY.supervision.description}
        </p>
        <div className="mt-3 flex flex-wrap items-center gap-4">
          <p className="text-[12px] text-ink-500">
            {supervisionSummary(assignments.length, current.length, past.length)}
          </p>
          {canManage ? (
            <Link
              href="/admin/students"
              className="inline-flex items-center gap-1 rounded-xs text-[12px] font-medium text-gold-700 hover:underline hover:underline-offset-4"
            >
              {STUDENT_ACCESS_COPY.supervision.manageLink}
              <ArrowRight aria-hidden="true" className="size-3.5" />
            </Link>
          ) : null}
        </div>
      </header>

      {assignments.length === 0 ? (
        <EmptyState
          icon={<GraduationCap aria-hidden="true" strokeWidth={1.5} className="size-4" />}
          title={STUDENT_ACCESS_COPY.supervision.emptyTitle}
          description={STUDENT_ACCESS_COPY.supervision.emptyDescription}
        />
      ) : null}

      {current.length > 0 ? (
        <AssignmentSection title={STUDENT_ACCESS_COPY.supervision.currentTitle}>
          {current.map((assignment) => (
            <AssignmentCard
              key={assignment.id}
              assignment={assignment}
              today={today}
              viewer="supervisor"
            />
          ))}
        </AssignmentSection>
      ) : null}

      {past.length > 0 ? (
        <AssignmentSection title={STUDENT_ACCESS_COPY.supervision.pastTitle}>
          {past.map((assignment) => (
            <AssignmentCard
              key={assignment.id}
              assignment={assignment}
              today={today}
              viewer="supervisor"
            />
          ))}
        </AssignmentSection>
      ) : null}
    </div>
  )
}

function AssignmentSection({
  title,
  children,
}: {
  title: string
  children: ReactNode
}) {
  return (
    <section className="space-y-3">
      <h2 className="font-display text-xl text-ink">{title}</h2>
      <div className="space-y-3">{children}</div>
    </section>
  )
}
