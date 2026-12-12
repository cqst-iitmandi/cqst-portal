import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { StatusStamp } from '@/components/ui/stamp'
import {
  assignmentKindLabel,
  assignmentLifecycle,
  assignmentStatusLabel,
  assignmentStatusStamp,
  formatAssignmentDate,
  type AssignmentRecord,
} from '@/lib/assignments'

import { lifecycleNote, remainingDaysMessage, STUDENT_ACCESS_COPY } from './copy'

export interface AssignmentCardProps {
  assignment: AssignmentRecord
  today: string
  /**
   * `supervisor` shows the student's name; `student` is the student's own page,
   * where the guide/supervisor is the counterpart worth naming.
   */
  viewer: 'student' | 'supervisor'
}

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5 sm:flex-row sm:gap-3">
      <dt className="shrink-0 text-[11px] text-ink-400 sm:w-28">{label}</dt>
      <dd className="min-w-0 break-words text-[12px] text-ink">{value}</dd>
    </div>
  )
}

/** A read-only assignment row. There is deliberately no control on this card. */
export function AssignmentCard({ assignment, today, viewer }: AssignmentCardProps) {
  const leadLabel =
    assignment.kind === 'mtp'
      ? STUDENT_ACCESS_COPY.card.guide
      : STUDENT_ACCESS_COPY.card.supervisor
  const isLive = assignmentLifecycle(assignment, today) === 'live'

  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0">
            <CardTitle>{assignment.title}</CardTitle>
            <p className="mt-1 text-[12px] text-ink-500">
              {assignmentKindLabel(assignment.kind, assignment.internshipKind)}
              {assignment.term ? ` · ${assignment.term}` : ''}
            </p>
          </div>
          <StatusStamp variant={assignmentStatusStamp(assignment.status)}>
            {assignmentStatusLabel(assignment.status)}
          </StatusStamp>
        </div>
      </CardHeader>

      <CardContent className="space-y-4">
        <dl className="grid gap-x-8 gap-y-2 sm:grid-cols-2">
          {viewer === 'supervisor' ? (
            <Fact label={STUDENT_ACCESS_COPY.card.student} value={assignment.personName} />
          ) : null}
          <Fact
            label={leadLabel}
            value={assignment.leadName ?? STUDENT_ACCESS_COPY.card.notRecorded}
          />
          <Fact
            label={STUDENT_ACCESS_COPY.card.organisation}
            value={assignment.orgName}
          />
          <Fact
            label={STUDENT_ACCESS_COPY.card.starts}
            value={formatAssignmentDate(assignment.startsOn)}
          />
          <Fact
            label={STUDENT_ACCESS_COPY.card.ends}
            value={formatAssignmentDate(assignment.endsOn)}
          />
          {isLive ? (
            <Fact
              label={STUDENT_ACCESS_COPY.card.remaining}
              value={remainingDaysMessage(assignment.endsOn, today)}
            />
          ) : null}
        </dl>

        <p className="border-l-2 border-gold bg-gold-50/40 px-3 py-2 text-[12px] leading-relaxed text-ink">
          {lifecycleNote(assignment, today)}
        </p>
      </CardContent>
    </Card>
  )
}
