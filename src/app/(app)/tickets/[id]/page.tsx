import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { ArrowLeft } from 'lucide-react'

import { StatusStamp } from '@/components/ui/stamp'
import {
  ticketCategoryLabel,
  ticketQueueLabel,
  ticketStatusLabel,
} from '@/components/tickets/labels'
import { hasAnyRole } from '@/lib/rbac'
import { createClient } from '@/lib/supabase/server'
import { requirePageAccess } from '@/server/auth/guard'
import { TicketDetailActions } from '@/components/tickets/ticket-detail-actions'

export const metadata: Metadata = { title: 'Ticket detail' }
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export default async function TicketDetailPage({
  params,
}: {
  params: Promise<{ id: string }>
}) {
  const session = await requirePageAccess('/tickets')
  const { id } = await params
  if (!UUID.test(id)) notFound()

  const supabase = await createClient()
  const { data: ticket } = await supabase
    .from('tickets')
    .select('id, ref, created_by, category, priority, subject, description, status, routed_role, resolution_note, created_at')
    .eq('id', id)
    .maybeSingle()

  if (!ticket) notFound()

  const { data: comments } = await supabase
    .from('ticket_comments')
    .select('id, author_id, body, is_internal, created_at')
    .eq('ticket_id', ticket.id)
    .order('created_at', { ascending: true })

  const isManager =
    hasAnyRole(session.roles, ['office', 'chair', 'resources_manager', 'super_admin']) ||
    session.isOrgOffice ||
    session.isOrgChair

  return (
    <div className="space-y-6">
      <Link
        href="/tickets"
        className="inline-flex items-center gap-1.5 text-[12px] font-medium text-ink-500 hover:text-ink"
      >
        <ArrowLeft className="size-3.5" />
        All tickets
      </Link>

      <div className="flex flex-wrap items-start justify-between gap-4 border-b border-line pb-5">
        <div>
          <p className="font-mono text-[11px] text-ink-400">
            {ticket.ref ?? ticket.id.slice(0, 8)} · {ticketCategoryLabel(ticket.category)} ·{' '}
            {ticket.priority} · {ticketQueueLabel(ticket.routed_role)}
          </p>
          <h1 className="mt-1 font-display text-2xl text-ink">{ticket.subject}</h1>
        </div>
        <StatusStamp
          variant={
            ticket.status === 'resolved' || ticket.status === 'closed'
              ? 'approved'
              : ticket.status === 'in_progress'
                ? 'info'
                : 'pending'
          }
        >
          {ticketStatusLabel(ticket.status)}
        </StatusStamp>
      </div>

      <div className="rounded-sm border border-line bg-surface p-5 text-[14px] leading-relaxed text-ink">
        <p className="whitespace-pre-wrap">{ticket.description}</p>
        {ticket.resolution_note ? (
          <div className="mt-4 border-t border-line pt-3 text-[13px] text-ink-600">
            <strong>Resolution note:</strong> {ticket.resolution_note}
          </div>
        ) : null}
      </div>

      <TicketDetailActions
        ticketId={ticket.id}
        currentStatus={ticket.status}
        isManager={isManager}
      />

      <section className="space-y-3">
        <h2 className="font-display text-lg text-ink">Updates ({(comments ?? []).length})</h2>
        <div className="space-y-2">
          {(comments ?? []).map((c) => (
            <div key={c.id} className="rounded-sm border border-line bg-surface p-3 text-[13px]">
              <p className="text-[11px] text-ink-400">
                {new Date(c.created_at).toLocaleString('en-IN')}
                {c.is_internal ? ' · Internal note' : ''}
              </p>
              <p className="mt-1 whitespace-pre-wrap text-ink">{c.body}</p>
            </div>
          ))}
        </div>
      </section>
    </div>
  )
}
