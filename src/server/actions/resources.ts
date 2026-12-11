'use server'

import { revalidatePath } from 'next/cache'
import { z } from 'zod'

import { hasAnyRole, isRoleKey } from '@/lib/rbac'
import { createClient } from '@/lib/supabase/server'
import { getSession } from '@/server/auth/session'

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
  startsAt: z.string().refine((v) => !Number.isNaN(Date.parse(v)), 'Invalid start time.'),
  endsAt: z.string().refine((v) => !Number.isNaN(Date.parse(v)), 'Invalid end time.'),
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
    return { ok: false, message: 'Only a Resources Manager, Chair, or Super Admin can create resources.' }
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

  if (Date.parse(parsed.data.endsAt) <= Date.parse(parsed.data.startsAt)) {
    return { ok: false, message: 'End time must be after start time.' }
  }

  const supabase = await createClient()
  const { data: resource } = await supabase
    .from('resources')
    .select('id, requires_approval, active')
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
      starts_at: new Date(parsed.data.startsAt).toISOString(),
      ends_at: new Date(parsed.data.endsAt).toISOString(),
      status,
    })
    .select('id')
    .single()

  if (error || !data) {
    return { ok: false, message: error?.message ?? 'Could not submit resource request.' }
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
    return { ok: false, message: 'Only a Resources Manager can approve or reject requests.' }
  }

  const supabase = await createClient()
  const { error } = await supabase
    .from('resource_requests')
    .update({
      status: parsed.data.status,
      decided_by: isManager ? session.id : undefined,
      decided_at: isManager ? new Date().toISOString() : undefined,
      decision_note: parsed.data.note ?? null,
    })
    .eq('id', parsed.data.requestId)

  if (error) return { ok: false, message: error.message }

  revalidatePath('/resources')
  return { ok: true }
}
