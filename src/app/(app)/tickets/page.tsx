import type { Metadata } from 'next'
import Link from 'next/link'

import { NewTicketForm } from '@/components/tickets/ticket-client'
import { StatusStamp } from '@/components/ui/stamp'
import { orgBranding } from '@/lib/branding'
import { createClient } from '@/lib/supabase/server'
import { requirePageAccess } from '@/server/auth/guard'

export const metadata: Metadata = { title: 'Tickets' }

export default async function TicketsPage() {
  const session = await requirePageAccess('/tickets')
  const supabase = await createClient()
  const org = orgBranding({ code: session.orgCode, name: session.orgName })

  const { data: tickets } = await supabase
    .from('tickets')
    .select('id, ref, category, priority, subject, status, created_at')
    .order('created_at', { ascending: false })
    .limit(100)

  const rows = tickets ?? []

  return (
    <div className="space-y-8">
      <header className="border-b border-line pb-6">
        <p className="text-stamp text-gold-700">Support &amp; feedback</p>
        <h1 className="mt-2 font-display text-3xl leading-tight text-ink">
          Complaints &amp; Improvement Tickets
        </h1>
        <p className="mt-1.5 max-w-2xl text-[13px] text-ink-500">
          Raise complaints, facility issues, or improvement proposals. Track resolution
          progress with the {org.shortName} office and resources team.
        </p>
      </header>

      {session.status === 'active' ? <NewTicketForm /> : null}

      <section className="space-y-3">
        <h2 className="font-display text-xl text-ink">Your visible tickets ({rows.length})</h2>
        {rows.length === 0 ? (
          <p className="rounded-sm border border-line bg-surface p-6 text-[13px] text-ink-400">
            No tickets raised yet.
          </p>
        ) : (
          <div className="divide-y divide-line rounded-sm border border-line bg-surface">
            {rows.map((t) => (
              <Link
                key={t.id}
                href={`/tickets/${t.id}`}
                className="flex flex-wrap items-center justify-between gap-4 px-4 py-3.5 transition-colors hover:bg-paper"
              >
                <div className="min-w-0">
                  <p className="font-mono text-[11px] text-ink-400">
                    {t.ref ?? t.id.slice(0, 8)} · {t.category} · {t.priority}
                  </p>
                  <p className="mt-0.5 truncate text-[14px] font-medium text-ink">
                    {t.subject}
                  </p>
                </div>
                <StatusStamp
                  variant={
                    t.status === 'resolved' || t.status === 'closed'
                      ? 'approved'
                      : t.status === 'in_progress'
                        ? 'info'
                        : 'pending'
                  }
                >
                  {t.status.replace('_', ' ')}
                </StatusStamp>
              </Link>
            ))}
          </div>
        )}
      </section>
    </div>
  )
}
