import type { Metadata } from 'next'
import Link from 'next/link'
import {
  ArrowRight,
  CalendarDays,
  ClipboardCheck,
  DoorOpen,
  FileText,
} from 'lucide-react'

import { buttonVariants } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { CircuitRule } from '@/components/ui/circuit-rule'
import { EmptyState } from '@/components/ui/empty-state'
import { StatusStamp, type StampVariant } from '@/components/ui/stamp'
import { EventRow } from '@/components/dashboard/event-row'
import { KpiTile } from '@/components/dashboard/kpi-tile'
import { PushOptIn } from '@/components/pwa/push-opt-in'
import { orgBranding } from '@/lib/branding'
import { istDayMonth, istDayShort, istHour, istLongDate, istTime } from '@/lib/datetime'
import { cn } from '@/lib/utils'
import { createClient } from '@/lib/supabase/server'
import { requirePageAccess } from '@/server/auth/guard'

export const metadata: Metadata = { title: 'Dashboard' }

const STAMP: Record<string, StampVariant> = {
  approved: 'approved',
  active: 'approved',
  completed: 'approved',
  rejected: 'rejected',
  cancelled: 'rejected',
  returned: 'info',
  draft: 'neutral',
  withdrawn: 'neutral',
}

const STATUS_LABEL: Record<string, string> = {
  submitted: 'Submitted',
  advisor_review: 'With advisor',
  chair_review: 'With chair',
  approved: 'Approved',
  returned: 'Returned',
  rejected: 'Rejected',
  draft: 'Draft',
  withdrawn: 'Withdrawn',
  active: 'On leave',
  completed: 'Completed',
  cancelled: 'Cancelled',
}

function greeting(now: Date = new Date()) {
  const hour = istHour(now)
  if (hour < 12) return 'Good morning'
  if (hour < 17) return 'Good afternoon'
  return 'Good evening'
}

function day(iso: string) {
  return istDayShort(iso)
}

function time(iso: string) {
  return istTime(iso)
}

function currentAcademicYearKey(now: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: 'numeric',
  }).formatToParts(now)
  const year = Number(
    parts.find((part) => part.type === 'year')?.value ?? now.getUTCFullYear(),
  )
  const month = Number(
    parts.find((part) => part.type === 'month')?.value ?? now.getUTCMonth() + 1,
  )
  const startYear = month >= 8 ? year : year - 1
  const endShort = String((startYear + 1) % 100).padStart(2, '0')
  return `${startYear}-${endShort}`
}

export default async function DashboardPage({
  searchParams,
}: {
  searchParams: Promise<{ denied?: string }>
}) {
  const { denied } = await searchParams
  const session = await requirePageAccess('/dashboard')
  const supabase = await createClient()
  const org = orgBranding({ code: session.orgCode, name: session.orgName })

  const currentAy = currentAcademicYearKey()
  const now = new Date().toISOString()

  // The ledger is per org (0072). A member of two orgs has one row per org, so
  // the dashboard shows the active org's; an org-less platform admin has no
  // row and falls through to the default below.
  const balanceQuery = supabase
    .from('leave_balances')
    .select('entitled_days, used_days, pending_days, carry_forward_days, academic_year')
    .eq('user_id', session.id)
    .eq('academic_year', currentAy)

  const [balanceRes, mineRes, queueRes, eventsRes, bookingsRes, announcementsRes] =
    await Promise.all([
      session.orgId
        ? balanceQuery.eq('org_id', session.orgId).maybeSingle()
        : Promise.resolve({ data: null }),
      supabase
        .from('leave_requests')
        .select('id, ref, leave_type, starts_on, ends_on, total_days, status')
        .eq('applicant_id', session.id)
        .order('created_at', { ascending: false })
        .limit(5),
      supabase
        .from('leave_requests')
        .select(
          'id, ref, leave_type, starts_on, ends_on, total_days, status, applicant_id',
        )
        .in('status', ['advisor_review', 'chair_review'])
        .order('submitted_at', { ascending: true })
        .limit(5),
      supabase
        .from('events')
        .select('id, slug, title, kind, starts_at, location')
        .eq('status', 'published')
        .gte('starts_at', now)
        .order('starts_at', { ascending: true })
        .limit(5),
      supabase
        .from('hall_booking_directory')
        .select('id, ref, title, starts_at, status')
        .in('status', ['requested', 'confirmed'])
        .gte('starts_at', now)
        .order('starts_at', { ascending: true })
        .limit(4),
      supabase
        .from('announcements')
        .select('id, title, published_at')
        .eq('status', 'published')
        .order('published_at', { ascending: false })
        .limit(3),
    ])

  const balance = balanceRes.data
  const entitled = Number(balance?.entitled_days ?? 30)
  const used = Number(balance?.used_days ?? 0)
  const pending = Number(balance?.pending_days ?? 0)
  const carry = Number(balance?.carry_forward_days ?? 0)
  const available = Math.max(0, entitled + carry - used - pending)

  const mine = mineRes.data ?? []
  const queue = queueRes.data ?? []
  const events = eventsRes.data ?? []
  const bookings = bookingsRes.data ?? []
  const announcements = announcementsRes.data ?? []

  // Names for the queue, from the directory view (profiles is self/advisor only).
  const applicantIds = [...new Set(queue.map((r) => r.applicant_id))]
  const names = new Map<string, string>()
  if (applicantIds.length > 0) {
    const { data: people } = await supabase
      .from('directory')
      .select('id, full_name')
      .in('id', applicantIds)
    for (const person of people ?? []) names.set(person.id, person.full_name)
  }

  const canDecide = session.roles.some((role) =>
    ['prof', 'chair', 'office', 'super_admin'].includes(role),
  )
  // The portal holds scholar leave. Office, chair and professors have no
  // personal leave balance/own-requests tiles; they see the queue instead.
  const hasOwnLeave = session.roles.some((role) =>
    [
      'phd',
      'iphd',
      'joint_phd',
      'mtech',
      'mtech_coursework',
      'btech',
      'msc',
      'postdoc',
      'project_staff',
    ].includes(role),
  )
  // Chair, professors and the platform admin approve leave but never raise a
  // self request, so the "New request" shortcut would only bounce them.
  const canRaiseLeave =
    session.roles.some((role) =>
      ['phd', 'iphd', 'joint_phd', 'mtech', 'mtech_coursework', 'btech', 'msc', 'postdoc', 'project_staff'].includes(role),
    ) ||
    session.isOrgOffice ||
    session.isSuperAdmin
  const canOpenApprovals =
    session.roles.some((role) => ['prof', 'chair', 'office'].includes(role)) ||
    session.isOrgOffice ||
    session.isOrgChair

  return (
    <div className="space-y-8">
      {denied ? (
        <div
          role="alert"
          className="border-l-2 border-warning bg-warning-soft/50 px-4 py-3 text-[12px] leading-relaxed text-warning"
        >
          Your role does not have access to that page. If you believe this is a mistake,
          contact the {org.shortName} office.
        </div>
      ) : null}

      <header className="flex flex-col gap-5 border-b border-line pb-7 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="text-stamp text-gold-700">{istLongDate()}</p>
          <h1 className="mt-3 font-display text-3xl leading-tight text-ink sm:text-[34px]">
            {greeting()}, {session.displayName.split(' ')[0]}.
          </h1>
          <p className="mt-2 max-w-xl text-sm leading-relaxed text-ink-500">
            {queue.length > 0
              ? `${queue.length} request${queue.length === 1 ? '' : 's'} waiting in the approval chain.`
              : 'Nothing is waiting in the approval chain.'}{' '}
            {events.length > 0
              ? `${events.length} upcoming event${events.length === 1 ? '' : 's'} at the centre.`
              : 'No upcoming events.'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <StatusStamp variant="neutral">
            {`AY ${(balance?.academic_year ?? currentAy).replace('-', '–')}`}
          </StatusStamp>
          <PushOptIn />
          <Link
            href="/bookings/new"
            className={buttonVariants({ variant: 'primary', size: 'sm' })}
          >
            Book the hall
          </Link>
        </div>
      </header>

      <section
        aria-label="Key figures"
        className={cn(
          'grid grid-cols-2 gap-3',
          hasOwnLeave ? 'lg:grid-cols-4' : 'lg:grid-cols-3',
        )}
      >
        <KpiTile
          label="Awaiting action"
          value={queue.length}
          unit="items"
          detail={canDecide ? 'In your approval chain' : 'Across the centre'}
          icon={ClipboardCheck}
        />
        {hasOwnLeave ? (
          <KpiTile
            label="Your leave"
            value={used}
            unit={`/ ${entitled}`}
            detail={`${pending} d pending · ${available} d available`}
            icon={FileText}
          />
        ) : null}
        <KpiTile
          label="Upcoming events"
          value={events.length}
          detail="Published on the centre calendar"
          icon={CalendarDays}
        />
        <KpiTile
          label="Hall bookings"
          value={bookings.length}
          detail="Requested or confirmed"
          icon={DoorOpen}
        />
      </section>

      <div className="grid gap-6 lg:grid-cols-12">
        <div className="space-y-6 lg:col-span-8">
          <section aria-labelledby="queue">
            <div className="flex items-end justify-between gap-4">
              <div>
                <h2 id="queue" className="font-display text-xl leading-tight text-ink">
                  {canDecide ? 'In the approval chain' : 'Requests in review'}
                </h2>
                <p className="mt-1 text-[12px] text-ink-500">
                  {canDecide
                    ? 'Requests you can act on, plus those with someone else.'
                    : 'Your own requests that are still moving.'}
                </p>
              </div>
              {canOpenApprovals ? (
                <Link
                  href="/approvals"
                  className="inline-flex items-center gap-1 rounded-xs text-[12px] font-medium text-ink-500 hover:text-ink"
                >
                  Open approvals
                  <ArrowRight aria-hidden="true" className="size-3.5" />
                </Link>
              ) : (
                <Link
                  href="/leave"
                  className="inline-flex items-center gap-1 rounded-xs text-[12px] font-medium text-ink-500 hover:text-ink"
                >
                  Open leave
                  <ArrowRight aria-hidden="true" className="size-3.5" />
                </Link>
              )}
            </div>

            <div className="mt-4 space-y-3">
              {queue.length === 0 ? (
                <EmptyState
                  title="Nothing in the chain"
                  description="New requests will appear here as they are submitted."
                />
              ) : (
                queue.map((row) => (
                  <article
                    key={row.id}
                    className="hairline flex flex-wrap items-center justify-between gap-3 rounded-sm bg-surface p-4"
                  >
                    <div className="min-w-0">
                      <p className="font-mono text-[10px] text-ink-400">
                        {row.ref ?? row.id.slice(0, 8)}
                      </p>
                      <p className="mt-1 text-[13px] font-medium text-ink">
                        {names.get(row.applicant_id) ?? 'Applicant'} · {row.leave_type}
                      </p>
                      <p className="tnum mt-0.5 text-[12px] text-ink-500">
                        {day(row.starts_on)} – {day(row.ends_on)} ·{' '}
                        {Number(row.total_days)} d
                      </p>
                    </div>
                    <StatusStamp variant={STAMP[row.status] ?? 'pending'}>
                      {STATUS_LABEL[row.status] ?? row.status}
                    </StatusStamp>
                  </article>
                ))
              )}
            </div>
          </section>

          {hasOwnLeave ? (
          <section aria-labelledby="mine">
            <h2 id="mine" className="font-display text-xl leading-tight text-ink">
              Your recent requests
            </h2>
            <div className="mt-4 space-y-2">
              {mine.length === 0 ? (
                <EmptyState
                  title="No requests yet"
                  description="Your leave requests will appear here."
                  action={
                    canRaiseLeave ? (
                      <Link
                        href="/leave/new"
                        className={buttonVariants({ variant: 'outline', size: 'sm' })}
                      >
                        New request
                      </Link>
                    ) : undefined
                  }
                />
              ) : (
                mine.map((row) => (
                  <div
                    key={row.id}
                    className="flex items-center justify-between gap-3 border-b border-line py-2.5 last:border-0"
                  >
                    <div className="min-w-0">
                      <p className="truncate text-[12px] text-ink">
                        {row.leave_type} · {day(row.starts_on)} – {day(row.ends_on)}
                      </p>
                      <p className="font-mono text-[10px] text-ink-400">{row.ref}</p>
                    </div>
                    <StatusStamp variant={STAMP[row.status] ?? 'pending'}>
                      {STATUS_LABEL[row.status] ?? row.status}
                    </StatusStamp>
                  </div>
                ))
              )}
            </div>
          </section>
          ) : null}
        </div>

        <div className="space-y-6 lg:col-span-4">
          <Card>
            <CardHeader className="flex-row items-center justify-between gap-3">
              <CardTitle className="text-base">Next at {org.shortName}</CardTitle>
              <Badge>{events.length}</Badge>
            </CardHeader>
            <CardContent className="divide-y divide-line px-5 py-2">
              {events.length === 0 ? (
                <p className="py-6 text-center text-[12px] text-ink-400">
                  No published events yet.
                </p>
              ) : (
                events.map((event) => {
                  const parts = istDayMonth(event.starts_at)
                  return (
                    <EventRow
                      key={event.id}
                      day={parts.day}
                      month={parts.month}
                      title={event.title}
                      kind={event.kind}
                      time={time(event.starts_at)}
                      venue={event.location ?? org.shortName}
                    />
                  )
                })
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="flex-row items-center justify-between gap-3">
              <CardTitle className="text-base">Announcements</CardTitle>
              <Link
                href="/announcements"
                className="text-[11px] text-ink-400 hover:text-ink"
              >
                All
              </Link>
            </CardHeader>
            <CardContent className="px-0 py-0">
              {announcements.length === 0 ? (
                <p className="px-5 py-6 text-center text-[12px] text-ink-400">
                  Nothing published yet.
                </p>
              ) : (
                announcements.map((item, index) => (
                  <Link
                    key={item.id}
                    href={`/announcements/${item.id}`}
                    className={`block px-5 py-3 hover:bg-paper ${index > 0 ? 'border-t border-line' : ''}`}
                  >
                    <p className="line-clamp-2 text-[12px] text-ink-700">{item.title}</p>
                    <p className="mt-1 text-[10px] text-ink-400">
                      {item.published_at ? day(item.published_at) : ''}
                    </p>
                  </Link>
                ))
              )}
            </CardContent>
          </Card>
        </div>
      </div>

      <CircuitRule label={`${org.shortName} · IIT Mandi`} />
    </div>
  )
}
