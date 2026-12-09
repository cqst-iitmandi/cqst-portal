import type { Metadata } from 'next'
import Link from 'next/link'
import { ArrowLeft } from 'lucide-react'

import { AnnouncementForm } from '@/components/announcements/announcement-form'
import { hasAnyRole, requirePageAccess } from '@/server/auth/guard'

export const metadata: Metadata = { title: 'New announcement' }

const PINNERS = ['chair', 'super_admin'] as const

export default async function NewAnnouncementPage() {
  const session = await requirePageAccess('/announcements/new')
  const canPin = hasAnyRole(session.roles, PINNERS)

  return (
    <div className="space-y-7">
      <div>
        <Link
          href="/announcements"
          className="inline-flex items-center gap-1.5 rounded-xs text-[12px] font-medium text-ink-500 transition-colors duration-150 hover:text-ink"
        >
          <ArrowLeft aria-hidden="true" strokeWidth={1.75} className="size-3.5" />
          Announcements
        </Link>

        <h1 className="mt-3 font-display text-3xl leading-tight text-ink">
          New announcement
        </h1>
        <p className="mt-1.5 max-w-xl text-[13px] leading-relaxed text-ink-500">
          Written in plain text. Keep a notice short and factual; publish it when it is
          ready, or leave it as a draft.
        </p>
      </div>

      <AnnouncementForm canPin={canPin} />
    </div>
  )
}
