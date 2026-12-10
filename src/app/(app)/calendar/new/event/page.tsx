import type { Metadata } from 'next'
import Link from 'next/link'
import { redirect } from 'next/navigation'
import { ArrowLeft } from 'lucide-react'

import { EventForm } from '@/components/events/event-form'
import { hasAnyRole, requirePageAccess } from '@/server/auth/guard'

export const metadata: Metadata = { title: 'New event' }

const CREATORS = ['prof', 'chair', 'office', 'super_admin'] as const

/**
 * `/calendar` is open to every member, so the create route guards itself. The
 * action checks the same roles again; this only decides what is rendered.
 */
export default async function NewEventPage() {
  const session = await requirePageAccess('/calendar/new')

  if (!hasAnyRole(session.roles, CREATORS)) {
    redirect('/calendar?error=read-only')
  }

  return (
    <div className="space-y-7">
      <div>
        <Link
          href="/calendar/new"
          className="inline-flex items-center gap-1.5 rounded-xs text-[12px] font-medium text-ink-500 transition-colors duration-150 hover:text-ink"
        >
          <ArrowLeft aria-hidden="true" strokeWidth={1.75} className="size-3.5" />
          What are you adding?
        </Link>

        <h1 className="mt-3 font-display text-3xl leading-tight text-ink">New event</h1>
        <p className="mt-1.5 max-w-xl text-[13px] leading-relaxed text-ink-500">
          Enter the time as it appears in the brochure: it is recorded in IST. Leave it as
          a draft until the speaker and venue are confirmed.
        </p>
      </div>

      <EventForm />
    </div>
  )
}
