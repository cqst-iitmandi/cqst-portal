'use server'

import { revalidatePath } from 'next/cache'
import { z } from 'zod'

import { hasAnyRole } from '@/lib/rbac'
import { createAdminClient, createClient } from '@/lib/supabase/server'
import { canManageOrg } from '@/server/auth/authority'
import { getSession, type SessionUser } from '@/server/auth/session'
import { profileRecipient, sendPortalEmail } from '@/server/email/notify'
import { queueAndSendEmail } from '@/server/email/queue'
import { notifyUsersPush } from '@/server/push/send'
import { env } from '@/lib/env'
import { escapeHtml } from '@/lib/escape-html'

import { actionEmailOrg, actionSubjectTag } from './email-org'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** Rows one org's queue scan may page through; a centre's staff is far smaller. */
const ORG_MEMBER_SCAN = 500

interface StaffRecipient {
  id: string
  email: string
  name: string
}

/**
 * Triage authority: a live office/chair **seat** in the active org, the platform
 * super admin, or the global `resources_manager` secondary role. Mirrors
 * `tickets_update` (0070).
 */
function canTriageTickets(session: SessionUser): boolean {
  return canManageOrg(session) || hasAnyRole(session.roles, ['resources_manager'])
}

/**
 * The staff who work one org's ticket queue.
 *
 * The live `office` seat holder wins; while the org has no live office seat the
 * legacy `office` grant applies, but only to a member of that org (0045 §4).
 * `resources_manager` is a global secondary role, so membership of the org is
 * what scopes it. Reading `user_roles` alone mailed every tenant's office every
 * other tenant's complaint (audit 09 F2).
 */
async function ticketStaffForOrg(
  orgId: string | null,
  routedRole: 'office' | 'resources_manager',
): Promise<StaffRecipient[]> {
  if (!orgId) return []

  const admin = createAdminClient()
  const today = new Date().toISOString().slice(0, 10)

  const [{ data: seats }, { data: members }] = await Promise.all([
    admin
      .from('org_role_seats')
      .select('holder_id, starts_on, ends_on')
      .eq('org_id', orgId)
      .eq('role_key', 'office'),
    admin
      .from('org_memberships')
      .select('user_id')
      .eq('org_id', orgId)
      .eq('status', 'active')
      .limit(ORG_MEMBER_SCAN),
  ])

  const memberIds = new Set((members ?? []).map((row) => row.user_id))
  if (memberIds.size === 0) return []

  const seatHolders = new Set(
    (seats ?? [])
      .filter((seat) => seat.starts_on <= today && (seat.ends_on === null || seat.ends_on > today))
      .map((seat) => seat.holder_id)
      .filter((id): id is string => id !== null),
  )

  const ids = new Set<string>(routedRole === 'office' ? seatHolders : [])

  const { data: grants } = await admin
    .from('user_roles')
    .select('user_id, role_key, expires_at')
    .in('role_key', ['office', 'resources_manager'])
    .limit(ORG_MEMBER_SCAN * 4)

  const now = Date.now()
  for (const grant of grants ?? []) {
    if (grant.expires_at !== null && Date.parse(grant.expires_at) <= now) continue
    if (!memberIds.has(grant.user_id)) continue
    if (grant.role_key !== routedRole) continue
    if (routedRole === 'office' && seatHolders.size > 0) continue
    ids.add(grant.user_id)
  }

  if (ids.size === 0) return []

  const { data: profiles } = await admin
    .from('profiles')
    .select('id, email, full_name')
    .in('id', [...ids])
    .eq('status', 'active')

  return (profiles ?? []).map((profile) => ({
    id: profile.id,
    email: profile.email,
    name: profile.full_name,
  }))
}

/** The org a ticket row belongs to; `org_id` is not in the generated row type. */
async function ticketOrgId(
  supabase: Awaited<ReturnType<typeof createClient>>,
  ticketId: string,
): Promise<string | null> {
  const { data } = await supabase
    .from('tickets')
    .select('id, org_id')
    .eq('id', ticketId)
    .limit(1)
    .overrideTypes<{ id: string; org_id: string | null }[], { merge: false }>()

  return data?.[0]?.org_id ?? null
}

export type TicketActionResult =
  | { ok: true; id: string }
  | { ok: false; message: string }

const createTicketSchema = z.object({
  category: z.enum([
    'complaint',
    'improvement',
    'maintenance',
    'it_support',
    'other',
    'arrangement',
    'procurement',
  ]),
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

/** IT/server/HPC work goes to the resources manager; facilities and office work to office. */
function routedRoleFor(category: string): 'office' | 'resources_manager' {
  return category === 'it_support' ? 'resources_manager' : 'office'
}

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
  const routedRole = routedRoleFor(parsed.data.category)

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
      routed_role: routedRole,
    })
    .select('id, ref')
    .single()

  if (error || !ticket) {
    if (error) console.error('ticket insert failed:', error.code ?? 'unknown', error.message)
    return { ok: false, message: 'Could not create the ticket. Please try again.' }
  }

  // Notify the ticket's own office and resources managers, not every tenant's.
  try {
    // A ticket lives in the org that owns its row (`tickets.org_id`, 0070);
    // the creator's active org is only the fallback for a pre-backfill row.
    const ticketOrg = (await ticketOrgId(supabase, ticket.id)) ?? session.orgId
    const mail = await actionEmailOrg({ orgId: ticketOrg })
    const staff = await ticketStaffForOrg(ticketOrg, routedRole)
    const subjectTag = actionSubjectTag(mail.org, ticket.ref ?? ref)

    if (staff.length > 0) {
      await queueAndSendEmail({
        to: staff.map((person) => ({ email: person.email, name: person.name })),
        subject: `${subjectTag} New ${parsed.data.category} ticket: ${parsed.data.subject}`,
        template: 'ticket-created',
        entityType: 'ticket',
        entityId: ticket.id,
        orgId: mail.orgId,
        text: `${session.fullName} raised a ${parsed.data.priority} priority ${parsed.data.category} ticket.\n\n${parsed.data.description}\n\nOpen: ${env.appUrl}/tickets/${ticket.id}`,
        html: `<p><strong>${escapeHtml(session.fullName)}</strong> raised a <strong>${escapeHtml(parsed.data.priority)}</strong> priority <strong>${escapeHtml(parsed.data.category)}</strong> ticket.</p><p>${escapeHtml(parsed.data.description)}</p><p><a href="${env.appUrl}/tickets/${ticket.id}">View ticket</a></p>`,
      })
      await notifyUsersPush(
        staff.map((person) => person.id),
        {
          title: `New ticket: ${parsed.data.subject}`,
          body: `${parsed.data.category} (${parsed.data.priority})`,
          url: `/tickets/${ticket.id}`,
        },
      )
    }

    const requester = await profileRecipient(session.id)
    await sendPortalEmail({
      to: requester ? [{ email: requester.email, name: requester.name }] : [],
      subject: `${subjectTag} Ticket received`,
      eyebrow: 'Ticket received',
      reference: ticket.ref ?? ref,
      paragraphs: [
        `Your ${parsed.data.category} ticket "${parsed.data.subject}" was received by ${mail.officeLabel}.`,
        'You will be notified when its status changes or someone replies.',
      ],
      action: { label: 'View ticket', path: `/tickets/${ticket.id}` },
      orgId: mail.orgId,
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

  const isManager = canTriageTickets(session)
  if (!isManager) {
    if (parsed.data.status !== 'closed') {
      return { ok: false, message: 'Only office or managers can update ticket progress.' }
    }
    // Closing your own ticket must not let you write the office's assignment or
    // resolution note on it (audit 09 F8).
    if (
      parsed.data.assignedTo !== undefined ||
      (parsed.data.resolutionNote?.length ?? 0) > 0
    ) {
      return {
        ok: false,
        message: 'Only the office or a manager can assign a ticket or record a resolution.',
      }
    }
  }

  const supabase = await createClient()
  const { data: ticket } = await supabase
    .from('tickets')
    .select('id, ref, subject, created_by, assigned_to, status')
    .eq('id', parsed.data.ticketId)
    .maybeSingle()

  if (!ticket) return { ok: false, message: 'That ticket could not be found.' }

  if (
    !isManager &&
    ticket.created_by !== session.id &&
    ticket.assigned_to !== session.id
  ) {
    return { ok: false, message: 'You can only close a ticket you raised or were assigned.' }
  }

  // An assignee in another tenant would be mailed the ticket and then fail to
  // open it; keep the assignment inside the ticket's own org (audit 09 F9).
  if (isManager && parsed.data.assignedTo) {
    const orgId = await ticketOrgId(supabase, ticket.id)
    if (orgId) {
      const admin = createAdminClient()
      const { data: membership } = await admin
        .from('org_memberships')
        .select('user_id')
        .eq('org_id', orgId)
        .eq('user_id', parsed.data.assignedTo)
        .eq('status', 'active')
        .maybeSingle()

      if (!membership) {
        return { ok: false, message: "Choose an assignee from the ticket's organisation." }
      }
    }
  }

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

  if (error) {
    console.error('ticket update failed:', error.code ?? 'unknown', error.message)
    return { ok: false, message: 'The ticket could not be updated. Reload and try again.' }
  }

  // The creator hears every progress change; a new assignee hears it is theirs.
  try {
    const refLabel = ticket.ref ?? ticket.id
    const mail = await actionEmailOrg({
      orgId: (await ticketOrgId(supabase, ticket.id)) ?? session.orgId,
    })
    const subjectTag = actionSubjectTag(mail.org, refLabel)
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
        subject: `${subjectTag} Ticket ${parsed.data.status.replace('_', ' ')}`,
        eyebrow: 'Ticket update',
        reference: refLabel,
        paragraphs: [
          `Your ticket "${ticket.subject}" is now ${parsed.data.status.replace('_', ' ')}.`,
          ...statusNote,
        ],
        action: { label: 'View ticket', path: `/tickets/${ticket.id}` },
        orgId: mail.orgId,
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
          subject: `${subjectTag} Ticket assigned to you`,
          eyebrow: 'Ticket assignment',
          reference: refLabel,
          paragraphs: [
            `You were assigned the ticket "${ticket.subject}".`,
            `Current status: ${parsed.data.status.replace('_', ' ')}.`,
            ...statusNote,
          ],
          action: { label: 'View ticket', path: `/tickets/${ticket.id}` },
          orgId: mail.orgId,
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

  const isManager = canTriageTickets(session)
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

  if (error) {
    console.error('ticket comment failed:', error.code ?? 'unknown', error.message)
    return { ok: false, message: 'The comment could not be saved. Reload and try again.' }
  }

  // The creator hears staff replies; staff hear the creator's replies. An
  // internal note never leaves the staff side.
  try {
    const refLabel = ticket.ref ?? ticket.id
    const mail = await actionEmailOrg({
      orgId: (await ticketOrgId(supabase, ticket.id)) ?? session.orgId,
    })
    const subjectTag = actionSubjectTag(mail.org, refLabel)

    if (ticket.created_by === session.id) {
      const assignee = await profileRecipient(ticket.assigned_to)
      await sendPortalEmail({
        to:
          assignee && assignee.id !== session.id
            ? [{ email: assignee.email, name: assignee.name }]
            : [],
        subject: `${subjectTag} New comment on ticket: ${ticket.subject}`,
        eyebrow: 'Ticket comment',
        reference: refLabel,
        paragraphs: [
          'The requester added a comment to their ticket.',
          `Comment: ${excerpt(parsed.data.body)}`,
        ],
        action: { label: 'View ticket', path: `/tickets/${ticket.id}` },
        orgId: mail.orgId,
        template: 'ticket-comment',
        entityType: 'ticket',
        entityId: ticket.id,
      })
    } else if (!parsed.data.isInternal) {
      const creator = await profileRecipient(ticket.created_by)
      await sendPortalEmail({
        to: creator ? [{ email: creator.email, name: creator.name }] : [],
        subject: `${subjectTag} New comment on your ticket: ${ticket.subject}`,
        eyebrow: 'Ticket comment',
        reference: refLabel,
        paragraphs: [
          `${mail.officeSentenceLabel} added a comment to your ticket.`,
          `Comment: ${excerpt(parsed.data.body)}`,
        ],
        action: { label: 'View ticket', path: `/tickets/${ticket.id}` },
        orgId: mail.orgId,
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
