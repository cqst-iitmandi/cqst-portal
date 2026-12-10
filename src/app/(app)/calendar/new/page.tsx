import type { Metadata } from 'next'
import Link from 'next/link'
import { redirect } from 'next/navigation'
import { ArrowLeft, ArrowRight, CalendarDays, Users } from 'lucide-react'

import { CALENDAR_COPY } from '@/components/calendar/copy'
import { buttonVariants } from '@/components/ui/button'
import { hasAnyRole, requirePageAccess } from '@/server/auth/guard'

export const metadata: Metadata = { title: 'New calendar entry' }

const CREATORS = ['prof', 'chair', 'office', 'super_admin'] as const

/**
 * One unambiguous fork before the forms. Without it, "New" on the calendar
 * silently assumed an event and meetings were only reachable from their own
 * section.
 */
export default async function NewCalendarEntryPage() {
  const session = await requirePageAccess('/calendar/new')

  if (!hasAnyRole(session.roles, CREATORS)) {
    redirect('/calendar?error=read-only')
  }

  const choices = [
    {
      href: '/calendar/new/event',
      title: CALENDAR_COPY.eventCardTitle,
      description: CALENDAR_COPY.eventCardDescription,
      icon: CalendarDays,
    },
    {
      href: '/meetings/new',
      title: CALENDAR_COPY.meetingCardTitle,
      description: CALENDAR_COPY.meetingCardDescription,
      icon: Users,
    },
  ] as const

  return (
    <div className="space-y-7">
      <div>
        <Link
          href="/calendar"
          className="inline-flex items-center gap-1.5 rounded-xs text-[12px] font-medium text-ink-500 transition-colors duration-150 hover:text-ink"
        >
          <ArrowLeft aria-hidden="true" strokeWidth={1.75} className="size-3.5" />
          Calendar
        </Link>

        <h1 className="mt-3 font-display text-3xl leading-tight text-ink">
          {CALENDAR_COPY.newTitle}
        </h1>
        <p className="mt-1.5 max-w-xl text-[13px] leading-relaxed text-ink-500">
          {CALENDAR_COPY.newDescription}
        </p>
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        {choices.map((choice) => {
          const Icon = choice.icon
          return (
            <Link
              key={choice.href}
              href={choice.href}
              className="group flex flex-col rounded-sm border border-line bg-surface p-5 transition-colors duration-150 hover:border-gold"
            >
              <span className="inline-flex size-9 items-center justify-center rounded-sm border border-line bg-paper text-ink-600">
                <Icon aria-hidden="true" strokeWidth={1.75} className="size-4" />
              </span>
              <span className="mt-4 font-display text-xl leading-tight text-ink">
                {choice.title}
              </span>
              <span className="mt-1.5 flex-1 text-[13px] leading-relaxed text-ink-500">
                {choice.description}
              </span>
              <span
                className={buttonVariants({
                  variant: 'outline',
                  size: 'sm',
                  className: 'mt-5 self-start group-hover:border-line-strong',
                })}
              >
                Continue
                <ArrowRight aria-hidden="true" strokeWidth={1.75} className="size-3.5" />
              </span>
            </Link>
          )
        })}
      </div>
    </div>
  )
}
