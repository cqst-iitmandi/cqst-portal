import type { Metadata } from 'next'
import Link from 'next/link'

import { NewTicketForm } from '@/components/tickets/ticket-client'
import { ticketCategoryLabel, ticketQueueLabel } from '@/components/tickets/labels'
import { StatusStamp } from '@/components/ui/stamp'
import { createClient } from '@/lib/supabase/server'
import { requirePageAccess } from '@/server/auth/guard'

export const metadata: Metadata = { title: 'Tickets' }

export default async function TicketsPage() {
  const session = await requirePageAccess('/tickets')
  const supabase = await createClient()

  const { data: tickets } = await supabase
    .from('tickets')
    .select('id, ref, category, priority, subject, status, routed_role, created_at')
    .order('created_at', { ascending: false })
    .limit(100)

  const rows = tickets ?? []

  return (
    <div className="space-y-8">
      <header className="border-b border-line pb-6">
        <p className="text-stamp text-gold-700">Support &amp; feedback</p>
        <h1 className="mt-2 font-display text-3xl leading-tight text-ink">Tickets</h1>
        <p className="mt-1.5 max-w-2xl text-[13px] text-ink-500">
          Raise complaints, facility issues, office arrangements, procurement or IT / HPC
          support. Each ticket goes to the queue that owns it: the office, or the resources
          manager for servers and the workstation.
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
                    {t.ref ?? t.id.slice(0, 8)} · {ticketCategoryLabel(t.category)} ·{' '}
                    {t.priority} · {ticketQueueLabel(t.routed_role)}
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
