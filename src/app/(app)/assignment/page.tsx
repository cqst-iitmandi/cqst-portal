import type { Metadata } from 'next'
import type { ReactNode } from 'react'
import Link from 'next/link'
import { redirect } from 'next/navigation'
import { ArrowRight, GraduationCap } from 'lucide-react'

import { AssignmentCard } from '@/components/student-access/assignment-card'
import { accessEndsMessage, STUDENT_ACCESS_COPY } from '@/components/student-access/copy'
import { EmptyState } from '@/components/ui/empty-state'
import { COURSE_BASED_ROLES } from '@/lib/access'
import { assignmentLifecycle, latestLiveEnd } from '@/lib/assignments'
import { hasAnyRole } from '@/lib/rbac'
import { requirePageAccess } from '@/server/auth/guard'
import { getMyAssignments } from '@/server/queries/student-access'
import { todayIST } from '@/server/services/leave-policy'

export const metadata: Metadata = { title: 'My MTP & internship' }

/**
 * Read-only self-service view of the assignment that opens the portal (0049).
 *
 * The row is read with the student's own client, so the select policy is the
 * authority; the role gate mirrors the nav item. Nothing on this page writes.
 */
export default async function MyAssignmentPage() {
  const session = await requirePageAccess('/assignment')

  if (!hasAnyRole(session.roles, COURSE_BASED_ROLES) || !session.hasActiveStudentAccess) {
    redirect('/dashboard?denied=/assignment')
  }

  const assignments = await getMyAssignments(session.id)
  const today = todayIST()

  const current = assignments.filter(
    (assignment) => assignmentLifecycle(assignment, today) === 'live',
  )
  const upcoming = assignments.filter(
    (assignment) => assignmentLifecycle(assignment, today) === 'upcoming',
  )
  const past = assignments.filter((assignment) => {
    const lifecycle = assignmentLifecycle(assignment, today)
    return lifecycle === 'ended' || lifecycle === 'closed'
  })

  const liveEnd = latestLiveEnd(current, today)
  // An open-ended row (an internal internship may have no end) makes any single
  // dated message untrue: access is not bounded by the other row's date.
  const openEnded = current.some((assignment) => assignment.endsOn === null)
  const accessMessage =
    current.length === 0
      ? STUDENT_ACCESS_COPY.my.noLiveAssignment
      : accessEndsMessage(openEnded ? null : liveEnd, today)
  const canManage = session.isSuperAdmin || session.isOrgOffice || session.isOrgChair

  return (
    <div className="space-y-8">
      <header className="border-b border-line pb-6">
        <p className="text-stamp text-gold-700">{STUDENT_ACCESS_COPY.my.eyebrow}</p>
        <h1 className="mt-2 font-display text-3xl leading-tight text-ink">
          {STUDENT_ACCESS_COPY.my.title}
        </h1>
        <p className="mt-1.5 max-w-2xl text-[13px] leading-relaxed text-ink-500">
          {STUDENT_ACCESS_COPY.my.description}
        </p>
        {canManage ? (
          <Link
            href="/admin/students"
            className="mt-3 inline-flex items-center gap-1 rounded-xs text-[12px] font-medium text-gold-700 hover:underline hover:underline-offset-4"
          >
            {STUDENT_ACCESS_COPY.my.manageLink}
            <ArrowRight aria-hidden="true" className="size-3.5" />
          </Link>
        ) : null}
      </header>

      <section
        aria-label={STUDENT_ACCESS_COPY.my.accessWindowLabel}
        className="border-l-2 border-gold bg-gold-50/40 px-4 py-3"
      >
        <p className="text-[13px] font-medium leading-relaxed text-ink">
          {accessMessage}
        </p>
        <p className="mt-1 text-[12px] leading-relaxed text-ink-500">
          {STUDENT_ACCESS_COPY.my.officeNote}
        </p>
      </section>

      {current.length > 0 ? (
        <AssignmentSection title={STUDENT_ACCESS_COPY.my.currentTitle}>
          {current.map((assignment) => (
            <AssignmentCard
              key={assignment.id}
              assignment={assignment}
              today={today}
              viewer="student"
            />
          ))}
        </AssignmentSection>
      ) : null}

      {upcoming.length > 0 ? (
        <AssignmentSection title={STUDENT_ACCESS_COPY.my.upcomingTitle}>
          {upcoming.map((assignment) => (
            <AssignmentCard
              key={assignment.id}
              assignment={assignment}
              today={today}
              viewer="student"
            />
          ))}
        </AssignmentSection>
      ) : null}

      {past.length > 0 ? (
        <AssignmentSection title={STUDENT_ACCESS_COPY.my.pastTitle}>
          {past.map((assignment) => (
            <AssignmentCard
              key={assignment.id}
              assignment={assignment}
              today={today}
              viewer="student"
            />
          ))}
        </AssignmentSection>
      ) : null}

      {assignments.length === 0 ? (
        <EmptyState
          icon={<GraduationCap aria-hidden="true" strokeWidth={1.5} className="size-4" />}
          title={STUDENT_ACCESS_COPY.my.emptyTitle}
          description={STUDENT_ACCESS_COPY.my.emptyDescription}
        />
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
