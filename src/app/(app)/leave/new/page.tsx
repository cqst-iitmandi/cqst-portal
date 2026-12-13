import type { Metadata } from 'next'
import Link from 'next/link'
import { ArrowLeft } from 'lucide-react'

import {
  academicYearFor,
  listActivePeople,
  readAllTypeUsage,
  readApplicantMeta,
  readBalance,
  readLiveWindows,
  type PersonRef,
} from '@/components/leave/data'
import { academicYearLabel, LEAVE_COPY } from '@/components/leave/copy'
import { RequestForm } from '@/components/leave/request-form'
import { canRaiseFor } from '@/lib/access'
import { createClient } from '@/lib/supabase/server'
import { requirePageAccess } from '@/server/auth/guard'
import { todayIST } from '@/server/services/leave-policy'

export const metadata: Metadata = {
  title: 'New leave request',
}

export default async function NewLeavePage() {
  const session = await requirePageAccess('/leave/new')
  const canRaise =
    canRaiseFor(session.roles) || session.isOrgOffice || session.isSuperAdmin
  const supabase = await createClient()
  const year = academicYearFor()
  const today = todayIST()

  const [balance, existing, typeUsage, meta, others] = await Promise.all([
    readBalance(supabase, session.id, year),
    readLiveWindows(supabase, session.id),
    readAllTypeUsage(supabase, session.id, year),
    readApplicantMeta(session.id),
    canRaise ? listActivePeople(supabase, session.id) : Promise.resolve<PersonRef[]>([]),
  ])

  const people: PersonRef[] = [
    {
      id: session.id,
      fullName: session.fullName,
      email: session.email,
      roleTitle: session.roleLabel,
    },
    ...others,
  ]

  return (
    <div className="space-y-7">
      <div>
        <Link
          href="/leave"
          className="inline-flex items-center gap-1.5 rounded-xs text-[12px] font-medium text-ink-500 transition-colors duration-150 hover:text-ink"
        >
          <ArrowLeft aria-hidden="true" strokeWidth={1.75} className="size-3.5" />
          All requests
        </Link>

        <h1 className="mt-3 font-display text-3xl leading-tight text-ink">
          New leave request
        </h1>
        <p className="mt-1.5 max-w-2xl text-[13px] leading-relaxed text-ink-500">
          Validated against IIT Mandi Academic &amp; Leave Ordinances (Academic Year{' '}
          {academicYearLabel(year)}, {LEAVE_COPY.academicYearSpan}).
        </p>

        {canRaise ? (
          <p className="mt-3 max-w-2xl border-l-2 border-gold bg-gold-50/50 px-4 py-2.5 text-[12px] leading-relaxed text-ink-600">
            As office staff you may enter a request for another active member. The record
            names you as the raiser, states why, and carries a watermark on every screen.
          </p>
        ) : null}

        {session.status !== 'active' ? (
          <p className="mt-3 max-w-2xl border-l-2 border-danger bg-danger-soft/40 px-4 py-2.5 text-[12px] leading-relaxed text-danger">
            Your account status is currently <strong>{session.status}</strong>. New leave
            requests cannot be submitted.
          </p>
        ) : null}
      </div>

      {session.status === 'active' ? (
        <RequestForm
          initialApplicantId={session.id}
          initialBalance={balance}
          initialExisting={existing}
          initialApplicantRoles={meta.roles}
          initialTypeUsage={typeUsage}
          initialJoinedOn={meta.joinedOn}
          initialFundingSource={meta.fundingSource}
          initialHasPrimaryAdvisor={meta.hasActivePrimaryAdvisor}
          initialHasProjectLead={meta.hasActiveProjectLead}
          people={people}
          canRaiseFor={canRaise}
          academicYear={year}
          today={today}
        />
      ) : null}
    </div>
  )
}
