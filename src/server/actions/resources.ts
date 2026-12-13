'use server'

import { revalidatePath } from 'next/cache'
import { z } from 'zod'

import { istStamp, parseIstLocalInput } from '@/lib/datetime'
import { hasAnyRole, isRoleKey } from '@/lib/rbac'
import { createClient } from '@/lib/supabase/server'
import { getSession } from '@/server/auth/session'
import {
  profileRecipient,
  resourceManagerRecipients,
  sendPortalEmail,
} from '@/server/email/notify'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const RESOURCE_MANAGERS = ['resources_manager', 'chair', 'super_admin'] as const

const createResourceSchema = z.object({
  code: z.string().trim().min(2).max(40),
  name: z.string().trim().min(2).max(160),
  category: z.enum([
    'lab_equipment',
    'server',
    'room_asset',
    'software',
    'book',
    'pdf',
    'dataset',
    'document',
    'other',
  ]),
  description: z.string().trim().max(2000).optional(),
  resourceUrl: z.string().trim().max(1000).optional(),
  accessScope: z.enum(['common', 'role_based', 'user_specific']),
  allowedRoles: z.array(z.string()).default([]),
  allowedUserIds: z.array(z.string().regex(UUID)).default([]),
  requiresApproval: z.boolean().default(false),
})

const requestResourceSchema = z.object({
  resourceId: z.string().regex(UUID),
  purpose: z.string().trim().min(5).max(1000),
  // `datetime-local` values are the centre's wall clock; parse them as IST.
  startsAt: z
    .string()
    .refine((v) => parseIstLocalInput(v) !== null, 'Invalid start time.'),
  endsAt: z.string().refine((v) => parseIstLocalInput(v) !== null, 'Invalid end time.'),
})

const decideResourceSchema = z.object({
  requestId: z.string().regex(UUID),
  status: z.enum(['approved', 'rejected', 'cancelled']),
  note: z.string().trim().max(1000).optional(),
})

export async function createResourceAction(
  input: unknown,
): Promise<{ ok: true; id: string } | { ok: false; message: string }> {
  const session = await getSession()
  if (!session || session.status !== 'active') {
    return { ok: false, message: 'Active session required.' }
  }
  if (!hasAnyRole(session.roles, RESOURCE_MANAGERS)) {
    return {
      ok: false,
      message: 'Only a Resources Manager, Chair, or Super Admin can create resources.',
    }
  }

  const parsed = createResourceSchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false, message: parsed.error.issues[0]?.message ?? 'Invalid resource.' }
  }

  const validRoles = parsed.data.allowedRoles.filter(isRoleKey)
  const supabase = await createClient()

  const { data, error } = await supabase
    .from('resources')
    .insert({
      code: parsed.data.code,
      name: parsed.data.name,
      category: parsed.data.category,
      description: parsed.data.description ?? null,
      resource_url: parsed.data.resourceUrl ?? null,
      access_scope: parsed.data.accessScope,
      allowed_roles: validRoles,
      allowed_user_ids: parsed.data.allowedUserIds,
      requires_approval: parsed.data.requiresApproval,
      managed_by: session.id,
      created_by: session.id,
      active: true,
    })
    .select('id')
    .single()

  if (error || !data) {
    return { ok: false, message: error?.message ?? 'Could not create resource.' }
  }

  revalidatePath('/resources')
  return { ok: true, id: data.id }
}

export async function requestResourceAction(
  input: unknown,
): Promise<{ ok: true; id: string } | { ok: false; message: string }> {
  const session = await getSession()
  if (!session || session.status !== 'active') {
    return { ok: false, message: 'Active session required.' }
  }

  const parsed = requestResourceSchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false, message: parsed.error.issues[0]?.message ?? 'Invalid request.' }
  }

  const startsIso = parseIstLocalInput(parsed.data.startsAt)
  const endsIso = parseIstLocalInput(parsed.data.endsAt)
  if (!startsIso || !endsIso) {
    return { ok: false, message: 'Enter a valid start and end time.' }
  }
  if (Date.parse(endsIso) <= Date.parse(startsIso)) {
    return { ok: false, message: 'End time must be after start time.' }
  }

  const supabase = await createClient()
  const { data: resource } = await supabase
    .from('resources')
    .select('id, code, name, requires_approval, active')
    .eq('id', parsed.data.resourceId)
    .maybeSingle()

  if (!resource || !resource.active) {
    return { ok: false, message: 'Resource not found or not accessible to your role.' }
  }

  const status = resource.requires_approval ? 'pending' : 'approved'

  const { data, error } = await supabase
    .from('resource_requests')
    .insert({
      resource_id: resource.id,
      requester_id: session.id,
      purpose: parsed.data.purpose,
      starts_at: startsIso,
      ends_at: endsIso,
      status,
    })
    .select('id')
    .single()

  if (error || !data) {
    return { ok: false, message: error?.message ?? 'Could not submit resource request.' }
  }

  const window = `${istStamp(startsIso)} to ${istStamp(endsIso)} IST`

  try {
    const requester = await profileRecipient(session.id)

    if (status === 'pending') {
      const managers = await resourceManagerRecipients()
      await sendPortalEmail({
        to: managers
          .filter((recipient) => recipient.id !== session.id)
          .map((recipient) => ({
            email: recipient.email,
            name: recipient.name,
          })),
        subject: `[CQST/${resource.code}] Resource request awaiting a decision`,
        eyebrow: 'Resource request',
        reference: resource.code,
        paragraphs: [
          `${requester?.name ?? 'A CQST member'} requested ${resource.name} for ${window}.`,
          `Purpose: ${parsed.data.purpose}`,
          'It is waiting for a decision in the resources queue.',
        ],
        action: { label: 'Open resources', path: '/resources' },
        template: 'resource-request',
        entityType: 'resource_request',
        entityId: data.id,
      })
    } else {
      await sendPortalEmail({
        to: requester ? [{ email: requester.email, name: requester.name }] : [],
        subject: `[CQST/${resource.code}] Resource access confirmed`,
        eyebrow: 'Resource access',
        reference: resource.code,
        paragraphs: [
          `Your request for ${resource.name} (${window}) was approved automatically.`,
          `Purpose recorded: ${parsed.data.purpose}`,
        ],
        action: { label: 'Open resources', path: '/resources' },
        template: 'resource-decision',
        entityType: 'resource_request',
        entityId: data.id,
      })
    }
  } catch {
    // Notifications are best-effort.
  }

  revalidatePath('/resources')
  return { ok: true, id: data.id }
}

export async function decideResourceRequestAction(
  input: unknown,
): Promise<{ ok: true } | { ok: false; message: string }> {
  const session = await getSession()
  if (!session || session.status !== 'active') {
    return { ok: false, message: 'Active session required.' }
  }

  const parsed = decideResourceSchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false, message: parsed.error.issues[0]?.message ?? 'Invalid decision.' }
  }

  const isManager = hasAnyRole(session.roles, RESOURCE_MANAGERS)
  if (!isManager && parsed.data.status !== 'cancelled') {
    return {
      ok: false,
      message: 'Only a Resources Manager can approve or reject requests.',
    }
  }

  const supabase = await createClient()
  const { data: request } = await supabase
    .from('resource_requests')
    .select('id, requester_id, resource_id, purpose, starts_at, ends_at, status')
    .eq('id', parsed.data.requestId)
    .maybeSingle()

  if (!request) return { ok: false, message: 'That request could not be found.' }

  if (!isManager) {
    if (request.requester_id !== session.id || request.status !== 'pending') {
      return { ok: false, message: 'You can only cancel your own pending request.' }
    }
  } else {
    if (request.status === 'approved' && parsed.data.status !== 'cancelled') {
      return { ok: false, message: 'An approved request can only be cancelled.' }
    }
    if (request.status === 'rejected' || request.status === 'cancelled') {
      return { ok: false, message: 'This request has already been closed.' }
    }
  }

  const { data: resource } = await supabase
    .from('resources')
    .select('code, name')
    .eq('id', request.resource_id)
    .maybeSingle()

  const { data: changed, error } = await supabase
    .from('resource_requests')
    .update({
      status: parsed.data.status,
      decided_by: isManager ? session.id : undefined,
      decided_at: isManager ? new Date().toISOString() : undefined,
      decision_note: parsed.data.note ?? null,
    })
    .eq('id', parsed.data.requestId)
    .eq('status', request.status)
    .select('id')

  if (error) return { ok: false, message: error.message }
  if (!changed || changed.length === 0) {
    return { ok: false, message: 'The request changed while you were deciding. Reload.' }
  }

  // A manager's decision always reaches the requester.
  if (isManager && request.requester_id !== session.id) {
    try {
      const requester = await profileRecipient(request.requester_id)
      const reference = resource?.code ?? null
      const window = `${istStamp(request.starts_at)} to ${istStamp(request.ends_at)} IST`
      await sendPortalEmail({
        to: requester ? [{ email: requester.email, name: requester.name }] : [],
        subject: reference
          ? `[CQST/${reference}] Resource request ${parsed.data.status}`
          : `[CQST] Resource request ${parsed.data.status}`,
        eyebrow: 'Resource decision',
        reference,
        paragraphs: [
          `Your request for ${resource?.name ?? 'the resource'} (${window}) was ${parsed.data.status}.`,
          ...(parsed.data.note ? [`Decision note: ${parsed.data.note}`] : []),
        ],
        action: { label: 'Open resources', path: '/resources' },
        template: 'resource-decision',
        entityType: 'resource_request',
        entityId: request.id,
      })
    } catch {
      // Notifications are best-effort.
    }
  }

  revalidatePath('/resources')
  return { ok: true }
}
