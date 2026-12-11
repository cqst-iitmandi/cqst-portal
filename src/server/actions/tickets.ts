'use server'

import { revalidatePath } from 'next/cache'
import { z } from 'zod'

import { hasAnyRole } from '@/lib/rbac'
import { createAdminClient, createClient } from '@/lib/supabase/server'
import { getSession } from '@/server/auth/session'
import { profileRecipient, sendPortalEmail } from '@/server/email/notify'
import { queueAndSendEmail } from '@/server/email/queue'
import { notifyUsersPush } from '@/server/push/send'
import { env } from '@/lib/env'
import { escapeHtml } from '@/lib/escape-html'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const MANAGERS = ['office', 'chair', 'resources_manager', 'super_admin'] as const

export type TicketActionResult =
  | { ok: true; id: string }
  | { ok: false; message: string }

const createTicketSchema = z.object({
  category: z.enum(['complaint', 'improvement', 'maintenance', 'it_support', 'other']),
  priority: z.enum(['low', 'normal', 'high', 'urgent']).default('normal'),
  subject: z.string().trim().min(3, 'Enter a short subject.').max(200),
  description: z.string().trim().min(10, 'Describe the complaint or improvement (min 10 chars).').max(5000),
})

const updateTicketSchema = z.object({
  ticketId: z.string().regex(UUID),
  status: z.enum(['open', 'in_progress', 'resolved', 'closed']),
  resolutionNote: z.string().trim().max(2000).optional(),
  assignedTo: z.string().regex(UUID).optional(),
})

const commentSchema = z.object({
  ticketId: z.string().regex(UUID),
  body: z.string().trim().min(2).max(4000),
  isInternal: z.boolean().default(false),
})

export async function createTicketAction(input: unknown): Promise<TicketActionResult> {
  const session = await getSession()
  if (!session) return { ok: false, message: 'Sign in to raise a ticket.' }
  if (session.status !== 'active') {
    return { ok: false, message: 'Only active members can raise tickets.' }
  }

  const parsed = createTicketSchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false, message: parsed.error.issues[0]?.message ?? 'Check the form.' }
  }

  const supabase = await createClient()
  const ref = `TKT-${new Date().getFullYear()}-${Math.floor(1000 + Math.random() * 9000)}`

  const { data: ticket, error } = await supabase
    .from('tickets')
    .insert({
      ref,
      created_by: session.id,
      category: parsed.data.category,
      priority: parsed.data.priority,
      subject: parsed.data.subject,
      description: parsed.data.description,
      status: 'open',
    })
    .select('id, ref')
    .single()

  if (error || !ticket) {
    return { ok: false, message: error?.message ?? 'Could not create the ticket.' }
  }

  // Notify office & resources_manager
  try {
    const admin = createAdminClient()
    const { data: staffRoles } = await admin
      .from('user_roles')
      .select('user_id')
      .in('role_key', ['office', 'resources_manager'])

    const staffIds = [...new Set((staffRoles ?? []).map((r) => r.user_id))]
    if (staffIds.length > 0) {
      const { data: staffProfiles } = await admin
        .from('profiles')
        .select('id, email, full_name')
        .in('id', staffIds)
        .eq('status', 'active')

      const recipients = (staffProfiles ?? []).map((p) => ({
        email: p.email,
        name: p.full_name,
      }))

      if (recipients.length > 0) {
        await queueAndSendEmail({
          to: recipients,
          subject: `[CQST/${ticket.ref ?? ref}] New ${parsed.data.category} ticket: ${parsed.data.subject}`,
          template: 'ticket-created',
          entityType: 'ticket',
          entityId: ticket.id,
          text: `${session.fullName} raised a ${parsed.data.priority} priority ${parsed.data.category} ticket.\n\n${parsed.data.description}\n\nOpen: ${env.appUrl}/tickets/${ticket.id}`,
          html: `<p><strong>${escapeHtml(session.fullName)}</strong> raised a <strong>${escapeHtml(parsed.data.priority)}</strong> priority <strong>${escapeHtml(parsed.data.category)}</strong> ticket.</p><p>${escapeHtml(parsed.data.description)}</p><p><a href="${env.appUrl}/tickets/${ticket.id}">View ticket</a></p>`,
        })
      }
      await notifyUsersPush(staffIds, {
        title: `New ticket: ${parsed.data.subject}`,
        body: `${parsed.data.category} (${parsed.data.priority})`,
        url: `/tickets/${ticket.id}`,
      })
    }

    const requester = await profileRecipient(session.id)
    await sendPortalEmail({
      to: requester ? [{ email: requester.email, name: requester.name }] : [],
      subject: `[CQST/${ticket.ref ?? ref}] Ticket received`,
      eyebrow: 'Ticket received',
      reference: ticket.ref ?? ref,
      paragraphs: [
        `Your ${parsed.data.category} ticket "${parsed.data.subject}" was received by the CQST office.`,
        'You will be notified when its status changes or someone replies.',
      ],
      action: { label: 'View ticket', path: `/tickets/${ticket.id}` },
      template: 'ticket-created',
      entityType: 'ticket',
      entityId: ticket.id,
    })
  } catch {
    // Best-effort notification.
  }

  revalidatePath('/tickets')
  return { ok: true, id: ticket.id }
}

export async function updateTicketStatusAction(
  input: unknown,
): Promise<{ ok: true } | { ok: false; message: string }> {
  const session = await getSession()
  if (!session || session.status !== 'active') {
    return { ok: false, message: 'Active session required.' }
  }

  const parsed = updateTicketSchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false, message: parsed.error.issues[0]?.message ?? 'Invalid input.' }
  }

  const isManager = hasAnyRole(session.roles, MANAGERS)
  if (!isManager && parsed.data.status !== 'closed') {
    return { ok: false, message: 'Only office or managers can update ticket progress.' }
  }

  const supabase = await createClient()
  const { data: ticket } = await supabase
    .from('tickets')
    .select('id, ref, subject, created_by, assigned_to, status')
    .eq('id', parsed.data.ticketId)
    .maybeSingle()

  if (!ticket) return { ok: false, message: 'That ticket could not be found.' }

  const { error } = await supabase
    .from('tickets')
    .update({
      status: parsed.data.status,
      assigned_to: parsed.data.assignedTo ?? undefined,
      resolution_note: parsed.data.resolutionNote ?? undefined,
      resolved_at:
        parsed.data.status === 'resolved' || parsed.data.status === 'closed'
          ? new Date().toISOString()
          : undefined,
      updated_at: new Date().toISOString(),
    })
    .eq('id', parsed.data.ticketId)

  if (error) return { ok: false, message: error.message }

  // The creator hears every progress change; a new assignee hears it is theirs.
  try {
    const refLabel = ticket.ref ?? ticket.id
    const statusNote = parsed.data.resolutionNote
      ? [`Note: ${parsed.data.resolutionNote}`]
      : []
    const statusChanged = ticket.status !== parsed.data.status
    const newlyAssigned =
      parsed.data.assignedTo !== undefined &&
      parsed.data.assignedTo !== ticket.assigned_to

    if (statusChanged && ticket.created_by !== session.id) {
      const creator = await profileRecipient(ticket.created_by)
      await sendPortalEmail({
        to: creator ? [{ email: creator.email, name: creator.name }] : [],
        subject: `[CQST/${refLabel}] Ticket ${parsed.data.status.replace('_', ' ')}`,
        eyebrow: 'Ticket update',
        reference: refLabel,
        paragraphs: [
          `Your ticket "${ticket.subject}" is now ${parsed.data.status.replace('_', ' ')}.`,
          ...statusNote,
        ],
        action: { label: 'View ticket', path: `/tickets/${ticket.id}` },
        template: 'ticket-status',
        entityType: 'ticket',
        entityId: ticket.id,
      })
    }

    if (newlyAssigned && parsed.data.assignedTo) {
      const assignee = await profileRecipient(parsed.data.assignedTo)
      if (assignee && assignee.id !== session.id && assignee.id !== ticket.created_by) {
        await sendPortalEmail({
          to: [{ email: assignee.email, name: assignee.name }],
          subject: `[CQST/${refLabel}] Ticket assigned to you`,
          eyebrow: 'Ticket assignment',
          reference: refLabel,
          paragraphs: [
            `You were assigned the ticket "${ticket.subject}".`,
            `Current status: ${parsed.data.status.replace('_', ' ')}.`,
            ...statusNote,
          ],
          action: { label: 'View ticket', path: `/tickets/${ticket.id}` },
          template: 'ticket-assigned',
          entityType: 'ticket',
          entityId: ticket.id,
        })
      }
    }
  } catch {
    // Notifications are best-effort.
  }

  revalidatePath('/tickets')
  revalidatePath(`/tickets/${parsed.data.ticketId}`)
  return { ok: true }
}

export async function addTicketCommentAction(
  input: unknown,
): Promise<{ ok: true } | { ok: false; message: string }> {
  const session = await getSession()
  if (!session || session.status !== 'active') {
    return { ok: false, message: 'Active session required.' }
  }

  const parsed = commentSchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false, message: parsed.error.issues[0]?.message ?? 'Invalid comment.' }
  }

  const isManager = hasAnyRole(session.roles, MANAGERS)
  const supabase = await createClient()

  const { data: ticket } = await supabase
    .from('tickets')
    .select('id, ref, subject, created_by, assigned_to')
    .eq('id', parsed.data.ticketId)
    .maybeSingle()

  if (!ticket) return { ok: false, message: 'That ticket could not be found.' }

  const { error } = await supabase.from('ticket_comments').insert({
    ticket_id: parsed.data.ticketId,
    author_id: session.id,
    body: parsed.data.body,
    is_internal: isManager ? parsed.data.isInternal : false,
  })

  if (error) return { ok: false, message: error.message }

  // The creator hears staff replies; staff hear the creator's replies. An
  // internal note never leaves the staff side.
  try {
    const refLabel = ticket.ref ?? ticket.id

    if (ticket.created_by === session.id) {
      const assignee = await profileRecipient(ticket.assigned_to)
      await sendPortalEmail({
        to:
          assignee && assignee.id !== session.id
            ? [{ email: assignee.email, name: assignee.name }]
            : [],
        subject: `[CQST/${refLabel}] New comment on ticket: ${ticket.subject}`,
        eyebrow: 'Ticket comment',
        reference: refLabel,
        paragraphs: [
          'The requester added a comment to their ticket.',
          `Comment: ${excerpt(parsed.data.body)}`,
        ],
        action: { label: 'View ticket', path: `/tickets/${ticket.id}` },
        template: 'ticket-comment',
        entityType: 'ticket',
        entityId: ticket.id,
      })
    } else if (!parsed.data.isInternal) {
      const creator = await profileRecipient(ticket.created_by)
      await sendPortalEmail({
        to: creator ? [{ email: creator.email, name: creator.name }] : [],
        subject: `[CQST/${refLabel}] New comment on your ticket: ${ticket.subject}`,
        eyebrow: 'Ticket comment',
        reference: refLabel,
        paragraphs: [
          'The CQST office added a comment to your ticket.',
          `Comment: ${excerpt(parsed.data.body)}`,
        ],
        action: { label: 'View ticket', path: `/tickets/${ticket.id}` },
        template: 'ticket-comment',
        entityType: 'ticket',
        entityId: ticket.id,
      })
    }
  } catch {
    // Notifications are best-effort.
  }

  revalidatePath(`/tickets/${parsed.data.ticketId}`)
  return { ok: true }
}

/** A comment is quoted, not republished: keep the mail body short. */
function excerpt(value: string): string {
  const trimmed = value.trim()
  return trimmed.length > 400 ? `${trimmed.slice(0, 400)}…` : trimmed
}
