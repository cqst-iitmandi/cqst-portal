import type { Metadata } from 'next'
import Link from 'next/link'
import type { LucideIcon } from 'lucide-react'
import {
  ArrowDownLeft,
  ArrowRight,
  ArrowUpRight,
  CalendarDays,
  ClipboardCheck,
  DoorOpen,
  FileText,
  Inbox,
} from 'lucide-react'
import { buttonVariants } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'
import { CircuitRule } from '@/components/ui/circuit-rule'
import { StatusStamp, type StampVariant } from '@/components/ui/stamp'
import { ApprovalCard } from '@/components/dashboard/approval-card'
import { EventRow } from '@/components/dashboard/event-row'
import { KpiTile } from '@/components/dashboard/kpi-tile'
import { Avatar } from '@/components/ui/avatar'
import { PushOptIn } from '@/components/pwa/push-opt-in'
import { cn, pluralise } from '@/lib/utils'

export const metadata: Metadata = {
  title: 'Dashboard',
}

const AWAY = [
  {
    name: 'Rohan Iyer',
    designation: 'PhD Scholar',
    kind: 'Casual leave',
    dates: '18–20 Dec',
    days: 3,
    status: 'approved' as StampVariant,
    statusLabel: 'Approved',
  },
  {
    name: 'Ananya Rao',
    designation: 'PhD Scholar',
    kind: 'Duty leave',
    dates: '5–9 Jan',
    days: 5,
    status: 'pending' as StampVariant,
    statusLabel: 'Awaiting chair',
  },
  {
    name: 'Kabir Menon',
    designation: 'Project Staff',
    kind: 'Medical leave',
    dates: '11–12 Dec',
    days: 2,
    status: 'pending' as StampVariant,
    statusLabel: 'Awaiting you',
  },
] as const

interface Kpi {
  label: string
  value: number
  unit?: string
  detail: string
  icon: LucideIcon
}

const KPIS: readonly Kpi[] = [
  {
    label: 'Awaiting approval',
    value: 3,
    unit: 'items',
    detail: 'Oldest raised two days ago',
    icon: ClipboardCheck,
  },
  {
    label: 'People away',
    value: 3,
    unit: 'this week',
    detail: 'Two return by Friday',
    icon: FileText,
  },
  {
    label: 'Events this week',
    value: 5,
    detail: 'Two talks and one defence',
    icon: CalendarDays,
  },
  {
    label: 'Hall bookings',
    value: 2,
    unit: 'this week',
    detail: 'Common hall, one clash resolved',
    icon: DoorOpen,
  },
]

interface Approval {
  reference: string
  title: string
  requester: string
  designation: string
  dates: string
  days: number
  submitted: string
  status: StampVariant
  statusLabel: string
  href: string
}

const APPROVALS: readonly Approval[] = [
  {
    reference: 'CQST/LV/2026/0041',
    title: 'Casual leave — 3 days',
    requester: 'Rohan Iyer',
    designation: 'PhD Scholar',
    dates: '18–20 Dec',
    days: 3,
    submitted: '2 h ago',
    status: 'pending',
    statusLabel: 'Awaiting you',
    href: '/approvals',
  },
  {
    reference: 'CQST/LV/2026/0039',
    title: 'Duty leave — 2 days',
    requester: 'Ananya Rao',
    designation: 'PhD Scholar',
    dates: '5–6 Jan',
    days: 2,
    submitted: 'Yesterday',
    status: 'info',
    statusLabel: 'Awaiting chair',
    href: '/approvals',
  },
  {
    reference: 'CQST/LV/2026/0040',
    title: 'Medical leave — 2 days',
    requester: 'Kabir Menon',
    designation: 'Project Staff',
    dates: '11–12 Dec',
    days: 2,
    submitted: '2 days ago',
    status: 'pending',
    statusLabel: 'Awaiting you',
    href: '/approvals',
  },
]

interface EventItem {
  day: string
  month: string
  title: string
  kind: string
  time: string
  venue: string
}

const EVENTS: readonly EventItem[] = [
  {
    day: '10',
    month: 'Dec',
    title: 'Quantum sensing with trapped ions',
    kind: 'Talk',
    time: '11:00',
    venue: 'A14 Seminar Room',
  },
  {
    day: '11',
    month: 'Dec',
    title: 'PhD defence — Rohan Iyer',
    kind: 'Defence',
    time: '14:30',
    venue: 'Conference Hall',
  },
  {
    day: '12',
    month: 'Dec',
    title: 'Open quantum systems reading group',
    kind: 'Meeting',
    time: '16:00',
    venue: 'Library Annexe',
  },
  {
    day: '13',
    month: 'Dec',
    title: 'Winter school registration closes',
    kind: 'Deadline',
    time: 'All day',
    venue: 'Online',
  },
  {
    day: '14',
    month: 'Dec',
    title: 'Centre faculty meeting',
    kind: 'Meeting',
    time: '10:00',
    venue: 'Board Room',
  },
]

interface Correspondence {
  receipt: string
  direction: 'in' | 'out'
  subject: string
  when: string
}

const CORRESPONDENCE: readonly Correspondence[] = [
  {
    receipt: 'EML-2026-000482',
    direction: 'in',
    subject: 'Chair endorsed your leave — CQST/LV/2026/0039',
    when: '09:12',
  },
  {
    receipt: 'EML-2026-000478',
    direction: 'out',
    subject: 'Reimbursement receipts — CQST/CF/2026/0014',
    when: 'Yesterday',
  },
  {
    receipt: 'EML-2026-000471',
    direction: 'in',
    subject: 'Reminder — winter school abstract submission',
    when: '8 Dec',
  },
]

export default async function DashboardPage({
  searchParams,
}: {
  searchParams: Promise<{ denied?: string }>
}) {
  const { denied } = await searchParams

  return (
    <div className="space-y-8">
      {denied ? (
        <div
          role="alert"
          className="border-l-2 border-warning bg-warning-soft/50 px-4 py-3 text-[12px] leading-relaxed text-warning"
        >
          Your role does not have access to that page. If you believe this is a
          mistake, contact the CQST office.
        </div>
      ) : null}

      <header className="flex flex-col gap-5 border-b border-line pb-7 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="text-stamp text-gold-700">Wednesday, 9 December 2026</p>
          <h1 className="mt-3 font-display text-3xl leading-tight text-ink sm:text-[34px]">
            Good morning.
          </h1>
          <p className="mt-2 max-w-xl text-sm leading-relaxed text-ink-500">
            Three approvals are waiting, and the centre has five events this
            week.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <StatusStamp variant="neutral">AY 2026–27</StatusStamp>
          <PushOptIn />
          <Link
            href="/bookings"
            className={buttonVariants({ variant: 'primary', size: 'sm' })}
          >
            Book the hall
          </Link>
        </div>
      </header>

      <section aria-label="Key figures" className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {KPIS.map((kpi) => (
          <KpiTile
            key={kpi.label}
            label={kpi.label}
            value={kpi.value}
            unit={kpi.unit}
            detail={kpi.detail}
            icon={kpi.icon}
          />
        ))}
      </section>

      <div className="grid gap-6 lg:grid-cols-12">
        <div className="space-y-6 lg:col-span-8">
          <Card>
            <CardHeader className="flex-row items-start justify-between gap-4">
              <div>
                <CardTitle>Away this week</CardTitle>
                <CardDescription className="mt-1">
                  Your advisees and project staff with an absence on the record.
                </CardDescription>
              </div>
              <StatusStamp variant="neutral">{AWAY.length} people</StatusStamp>
            </CardHeader>

            <CardContent className="px-0 py-0">
              {AWAY.map((row, index) => (
                <div
                  key={row.name}
                  className={cn(
                    'flex items-center gap-3 px-5 py-3',
                    index > 0 && 'border-t border-line',
                  )}
                >
                  <Avatar name={row.name} size="sm" />

                  <div className="min-w-0 flex-1">
                    <p className="truncate text-[13px] font-medium text-ink">
                      {row.name}
                    </p>
                    <p className="mt-0.5 truncate text-[11px] text-ink-400">
                      {row.designation} · {row.kind}
                    </p>
                  </div>

                  <div className="hidden shrink-0 text-right sm:block">
                    <p className="tnum text-[12px] text-ink-700">{row.dates}</p>
                    <p className="mt-0.5 text-[11px] text-ink-400">
                      {pluralise(row.days, 'day')}
                    </p>
                  </div>

                  <StatusStamp variant={row.status} className="shrink-0">
                    {row.statusLabel}
                  </StatusStamp>
                </div>
              ))}
            </CardContent>

            <CardFooter className="justify-between">
              <p className="text-[12px] text-ink-400">
                Overlapping absences are blocked at submission.
              </p>
              <Link
                href="/leave"
                className="inline-flex items-center gap-1 rounded-xs text-[12px] font-medium text-ink-500 transition-colors duration-150 hover:text-ink"
              >
                Centre view
                <ArrowRight
                  aria-hidden="true"
                  strokeWidth={1.75}
                  className="size-3.5"
                />
              </Link>
            </CardFooter>
          </Card>

          <section aria-labelledby="awaiting-action">
            <div className="flex items-end justify-between gap-4">
              <div>
                <h2
                  id="awaiting-action"
                  className="font-display text-xl leading-tight text-ink"
                >
                  Awaiting your action
                </h2>
                <p className="mt-1 text-[13px] text-ink-500">
                  Decisions only you can record.
                </p>
              </div>
              <Link
                href="/approvals"
                className="inline-flex items-center gap-1 rounded-xs text-[12px] font-medium text-ink-500 transition-colors duration-150 hover:text-ink"
              >
                All approvals
                <ArrowRight
                  aria-hidden="true"
                  strokeWidth={1.75}
                  className="size-3.5"
                />
              </Link>
            </div>

            <div className="mt-4 space-y-3">
              {APPROVALS.map((approval) => (
                <ApprovalCard
                  key={approval.reference}
                  reference={approval.reference}
                  title={approval.title}
                  requester={approval.requester}
                  designation={approval.designation}
                  dates={approval.dates}
                  days={approval.days}
                  submitted={approval.submitted}
                  status={approval.status}
                  statusLabel={approval.statusLabel}
                  href={approval.href}
                />
              ))}
            </div>
          </section>
        </div>

        <div className="space-y-6 lg:col-span-4">
          <Card>
            <CardHeader className="flex-row items-center justify-between gap-3">
              <CardTitle className="text-base">This week at CQST</CardTitle>
              <Badge>{EVENTS.length}</Badge>
            </CardHeader>

            <CardContent className="divide-y divide-line px-5 py-2">
              {EVENTS.map((event) => (
                <EventRow
                  key={event.title}
                  day={event.day}
                  month={event.month}
                  title={event.title}
                  kind={event.kind}
                  time={event.time}
                  venue={event.venue}
                />
              ))}
            </CardContent>

            <CardFooter>
              <Link
                href="/calendar"
                className="inline-flex items-center gap-1 rounded-xs text-[12px] font-medium text-ink-500 transition-colors duration-150 hover:text-ink"
              >
                Open calendar
                <ArrowRight
                  aria-hidden="true"
                  strokeWidth={1.75}
                  className="size-3.5"
                />
              </Link>
            </CardFooter>
          </Card>

          <Card>
            <CardHeader className="flex-row items-center justify-between gap-3">
              <CardTitle className="text-base">Recent correspondence</CardTitle>
              <Inbox
                aria-hidden="true"
                strokeWidth={1.5}
                className="size-4 text-ink-300"
              />
            </CardHeader>

            <CardContent className="px-0 py-0">
              {CORRESPONDENCE.map((item, index) => (
                <div
                  key={item.receipt}
                  className={cn(
                    'flex gap-3 px-5 py-3',
                    index > 0 && 'border-t border-line',
                  )}
                >
                  <span
                    aria-hidden="true"
                    className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-xs border border-line bg-paper text-ink-400"
                  >
                    {item.direction === 'in' ? (
                      <ArrowDownLeft
                        strokeWidth={1.75}
                        className="size-3.5"
                      />
                    ) : (
                      <ArrowUpRight
                        strokeWidth={1.75}
                        className="size-3.5"
                      />
                    )}
                  </span>

                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-2">
                      <p className="font-mono text-[10px] tracking-wide text-ink-400">
                        {item.receipt}
                      </p>
                      <p className="shrink-0 text-[11px] text-ink-400">
                        {item.when}
                      </p>
                    </div>
                    <p className="mt-1 line-clamp-2 text-[12px] leading-relaxed text-ink-700">
                      {item.subject}
                    </p>
                  </div>
                </div>
              ))}
            </CardContent>

            <CardFooter>
              <Link
                href="/announcements"
                className="inline-flex items-center gap-1 rounded-xs text-[12px] font-medium text-ink-500 transition-colors duration-150 hover:text-ink"
              >
                Open correspondence
                <ArrowRight
                  aria-hidden="true"
                  strokeWidth={1.75}
                  className="size-3.5"
                />
              </Link>
            </CardFooter>
          </Card>
        </div>
      </div>

      <CircuitRule label="CQST · IIT Mandi · AY 2026–27" />
    </div>
  )
}
