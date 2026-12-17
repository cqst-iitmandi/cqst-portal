'use server'

import { revalidatePath } from 'next/cache'
import { z } from 'zod'

import { istStamp, parseIstLocalInput } from '@/lib/datetime'
import { hasAnyRole, isRoleKey } from '@/lib/rbac'
import { encryptField } from '@/lib/secure-fields'
import { createAdminClient, createClient } from '@/lib/supabase/server'
import { getSession, type SessionUser } from '@/server/auth/session'
import {
  profileRecipient,
  sendPortalEmail,
} from '@/server/email/notify'

import { actionEmailOrg, actionSubjectTag } from './email-org'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** Rows one org's team scan may page through. */
const ORG_MEMBER_SCAN = 500

/**
 * A resource link is rendered as an `href` on /resources, so only the two web
 * schemes are stored: `javascript:`, `data:` and friends never reach the page
 * (audit 09 F5).
 */
const HTTP_URL = /^https?:\/\/[^\s]+$/i

/**
 * Resource authority: the global `resources_manager` secondary role, a live
 * chair seat in the active org, or the platform super admin. Mirrors
 * `resources_write` / `resource_requests_update` (0070).
 */
function canManageResources(session: SessionUser): boolean {
  return (
    session.isSuperAdmin ||
    session.isOrgChair ||
    hasAnyRole(session.roles, ['resources_manager'])
  )
}

interface ManagerRecipient {
  id: string
  email: string
  name: string
}

/**
 * The people who decide resource requests for one org: its live chair seat
 * holder plus the `resources_manager` holders who are members of that org. The
 * global role table alone mailed every tenant's managers (audit 09 F2).
 */
async function resourceManagersForOrg(orgId: string | null): Promise<ManagerRecipient[]> {
  if (!orgId) return []

  const admin = createAdminClient()
  const today = new Date().toISOString().slice(0, 10)

  const [{ data: seats }, { data: members }] = await Promise.all([
    admin
      .from('org_role_seats')
      .select('holder_id, starts_on, ends_on')
      .eq('org_id', orgId)
      .eq('role_key', 'chair'),
    admin
      .from('org_memberships')
      .select('user_id')
      .eq('org_id', orgId)
      .eq('status', 'active')
      .limit(ORG_MEMBER_SCAN),
  ])

  const memberIds = new Set((members ?? []).map((row) => row.user_id))
  if (memberIds.size === 0) return []

  const ids = new Set<string>(
    (seats ?? [])
      .filter((seat) => seat.starts_on <= today && (seat.ends_on === null || seat.ends_on > today))
      .map((seat) => seat.holder_id)
      .filter((id): id is string => id !== null),
  )

  const { data: grants } = await admin
    .from('user_roles')
    .select('user_id, expires_at')
    .eq('role_key', 'resources_manager')
    .limit(ORG_MEMBER_SCAN * 4)

  const now = Date.now()
  for (const grant of grants ?? []) {
    if (grant.expires_at !== null && Date.parse(grant.expires_at) <= now) continue
    if (!memberIds.has(grant.user_id)) continue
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

const optionalShortText = (max: number) =>
  z.preprocess(
    (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
    z.string().trim().max(max).optional(),
  )

const optionalPort = z.preprocess(
  (value) =>
    value === '' || value === null || value === undefined ? undefined : Number(value),
  z.number().int().min(1).max(65535).optional(),
)

const credentialSchema = z.object({
  label: z.string().trim().min(2, 'Give this credential set a label.').max(120),
  allowedRoles: z.array(z.string()).default([]),
  host: optionalShortText(255),
  port: optionalPort,
  username: optionalShortText(200),
  password: optionalShortText(500),
  notes: optionalShortText(2000),
  temporary: z.boolean().default(false),
})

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
  resourceUrl: z.preprocess(
    (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
    z
      .string()
      .trim()
      .max(1000)
      .refine((value) => HTTP_URL.test(value), 'Use a full https:// address.')
      .optional(),
  ),
  accessScope: z.enum(['common', 'role_based', 'user_specific']),
  allowedRoles: z.array(z.string()).default([]),
  allowedUserIds: z.array(z.string().regex(UUID)).default([]),
  requiresApproval: z.boolean().default(false),
  credential: credentialSchema.optional(),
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

const updateResourceAccessSchema = z.object({
  resourceId: z.string().regex(UUID, 'Choose a resource.'),
  accessScope: z.enum(['common', 'role_based', 'user_specific']),
  allowedRoles: z.array(z.string()).default([]),
})

export async function createResourceAction(
  input: unknown,
): Promise<{ ok: true; id: string } | { ok: false; message: string }> {
  const session = await getSession()
  if (!session || session.status !== 'active') {
    return { ok: false, message: 'Active session required.' }
  }
  if (!canManageResources(session)) {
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
  if (parsed.data.accessScope === 'role_based' && validRoles.length === 0) {
    return {
      ok: false,
      message: 'Choose at least one role for a role-based resource.',
    }
  }

  // A per-user grant is meaningful only inside the org that owns the resource.
  // A foreign id would be a dangling grant (and an audit trail pointing at
  // someone who can never open it).
  const allowedUserIds = parsed.data.allowedUserIds
  if (allowedUserIds.length > 0 && session.orgId) {
    const admin = createAdminClient()
    const { data: members } = await admin
      .from('org_memberships')
      .select('user_id')
      .eq('org_id', session.orgId)
      .eq('status', 'active')
      .in('user_id', allowedUserIds)

    const memberIds = new Set((members ?? []).map((row) => row.user_id))
    if (allowedUserIds.some((id) => !memberIds.has(id))) {
      return {
        ok: false,
        message: 'Every named user must be an active member of this organisation.',
      }
    }
  }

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
      allowed_user_ids: allowedUserIds,
      requires_approval: parsed.data.requiresApproval,
      managed_by: session.id,
      created_by: session.id,
      active: true,
      ...(session.orgId ? { org_id: session.orgId } : {}),
    })
    .select('id')
    .single()

  if (error || !data) {
    if (error) console.error('resource insert failed:', error.code ?? 'unknown', error.message)
    return { ok: false, message: 'Could not create the resource. Please try again.' }
  }

  if (parsed.data.credential) {
    const credential = parsed.data.credential
    const credentialRoles = credential.allowedRoles.filter(isRoleKey)
    const { error: credentialError } = await supabase
      .from('resource_credentials')
      .insert({
        resource_id: data.id,
        org_id: session.orgId ?? null,
        label: credential.label,
        allowed_roles: credentialRoles,
        username_enc: credential.username ? encryptField(credential.username) : null,
        password_enc: credential.password ? encryptField(credential.password) : null,
        host: credential.host ?? null,
        port: credential.port ?? null,
        notes: credential.notes ?? null,
        temporary: credential.temporary ?? false,
        created_by: session.id,
      })

    if (credentialError) {
      console.error(
        'resource credential insert failed:',
        credentialError.code ?? 'unknown',
        credentialError.message,
      )
      await supabase.from('resources').delete().eq('id', data.id)
      return {
        ok: false,
        message: 'Could not save the access credentials. Please try again.',
      }
    }
  }

  revalidatePath('/resources')
  return { ok: true, id: data.id }
}

const updateCredentialSchema = z.object({
  label: z.string().trim().min(2, 'Give this credential set a label.').max(120),
  allowedRoles: z.array(z.string()).default([]),
  host: optionalShortText(255),
  port: optionalPort,
  username: optionalShortText(200),
  password: z.string().max(500).optional(),
  notes: optionalShortText(2000),
  temporary: z.boolean().default(false),
})

/** Resources Manager / chair / super-admin: publish a role-scoped credential set. */
export async function createResourceCredentialAction(
  resourceId: string,
  input: unknown,
): Promise<{ ok: true; id: string } | { ok: false; message: string }> {
  const session = await getSession()
  if (!session || session.status !== 'active') {
    return { ok: false, message: 'Active session required.' }
  }
  if (!canManageResources(session)) {
    return {
      ok: false,
      message: 'Only a Resources Manager, Chair, or Super Admin can add credentials.',
    }
  }
  if (!UUID.test(resourceId)) return { ok: false, message: 'Choose a resource.' }
  const parsed = createCredentialInputSchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false, message: parsed.error.issues[0]?.message ?? 'Check the credentials.' }
  }

  const supabase = await createClient()
  const { data: resource } = await supabase
    .from('resources')
    .select('id, org_id')
    .eq('id', resourceId)
    .maybeSingle()
  if (!resource) return { ok: false, message: 'Resource not found or not managed by your organisation.' }

  const allowedRoles = parsed.data.allowedRoles.filter(isRoleKey)
  const { data, error } = await supabase
    .from('resource_credentials')
    .insert({
      resource_id: resourceId,
      org_id: resource.org_id ?? session.orgId ?? null,
      label: parsed.data.label,
      allowed_roles: allowedRoles,
      username_enc: parsed.data.username ? encryptField(parsed.data.username) : null,
      password_enc: parsed.data.password ? encryptField(parsed.data.password) : null,
      host: parsed.data.host ?? null,
      port: parsed.data.port ?? null,
      notes: parsed.data.notes ?? null,
      temporary: parsed.data.temporary ?? false,
      created_by: session.id,
    })
    .select('id')
    .single()

  if (error || !data) {
    console.error('resource credential insert failed:', error?.code ?? 'unknown', error?.message)
    return { ok: false, message: 'Could not save the access credentials. Please try again.' }
  }

  revalidatePath('/resources')
  return { ok: true, id: data.id }
}

const createCredentialInputSchema = credentialSchema

export async function updateResourceCredentialAction(
  credentialId: string,
  input: unknown,
): Promise<{ ok: true } | { ok: false; message: string }> {
  const session = await getSession()
  if (!session || session.status !== 'active') {
    return { ok: false, message: 'Active session required.' }
  }
  if (!canManageResources(session)) {
    return {
      ok: false,
      message: 'Only a Resources Manager, Chair, or Super Admin can change credentials.',
    }
  }
  if (!UUID.test(credentialId)) return { ok: false, message: 'Choose a credential set.' }
  const parsed = updateCredentialSchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false, message: parsed.error.issues[0]?.message ?? 'Check the credentials.' }
  }

  const supabase = await createClient()
  const update: {
    label: string
    allowed_roles: string[]
    host: string | null
    port: number | null
    notes: string | null
    temporary: boolean
    username_enc?: string | null
    password_enc?: string
  } = {
    label: parsed.data.label,
    allowed_roles: parsed.data.allowedRoles.filter(isRoleKey),
    host: parsed.data.host ?? null,
    port: parsed.data.port ?? null,
    notes: parsed.data.notes ?? null,
    temporary: parsed.data.temporary ?? false,
  }
  if (parsed.data.username !== undefined) {
    update.username_enc = encryptField(parsed.data.username)
  }
  if (typeof parsed.data.password === 'string' && parsed.data.password.trim().length > 0) {
    update.password_enc = encryptField(parsed.data.password) ?? undefined
  }

  const { data, error } = await supabase
    .from('resource_credentials')
    .update(update)
    .eq('id', credentialId)
    .select('id')

  if (error) {
    console.error('resource credential update failed:', error.code ?? 'unknown', error.message)
    return { ok: false, message: 'Could not update the credentials. Please try again.' }
  }
  if (!data || data.length === 0) {
    return { ok: false, message: 'Credential set not found or not managed by your organisation.' }
  }

  revalidatePath('/resources')
  return { ok: true }
}

export async function deleteResourceCredentialAction(
  credentialId: string,
): Promise<{ ok: true } | { ok: false; message: string }> {
  const session = await getSession()
  if (!session || session.status !== 'active') {
    return { ok: false, message: 'Active session required.' }
  }
  if (!canManageResources(session)) {
    return {
      ok: false,
      message: 'Only a Resources Manager, Chair, or Super Admin can remove credentials.',
    }
  }
  if (!UUID.test(credentialId)) return { ok: false, message: 'Choose a credential set.' }

  const supabase = await createClient()
  const { data, error } = await supabase
    .from('resource_credentials')
    .delete()
    .eq('id', credentialId)
    .select('id')

  if (error) {
    console.error('resource credential delete failed:', error.code ?? 'unknown', error.message)
    return { ok: false, message: 'Could not remove the credential set.' }
  }
  if (!data || data.length === 0) {
    return { ok: false, message: 'Credential set not found or not managed by your organisation.' }
  }

  revalidatePath('/resources')
  return { ok: true }
}

/**
 * Resources Manager / chair / super-admin: push a resource to selected roles
 * (or back to common access). Role-based visibility is enforced by
 * `resources_select` in Postgres.
 */
export async function updateResourceAccessAction(
  input: unknown,
): Promise<{ ok: true } | { ok: false; message: string }> {
  const session = await getSession()
  if (!session || session.status !== 'active') {
    return { ok: false, message: 'Active session required.' }
  }
  if (!canManageResources(session)) {
    return {
      ok: false,
      message: 'Only a Resources Manager, Chair, or Super Admin can change resource access.',
    }
  }

  const parsed = updateResourceAccessSchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false, message: parsed.error.issues[0]?.message ?? 'Invalid resource.' }
  }

  const validRoles = parsed.data.allowedRoles.filter(isRoleKey)
  if (parsed.data.accessScope === 'role_based' && validRoles.length === 0) {
    return {
      ok: false,
      message: 'Choose at least one role for a role-based resource.',
    }
  }

  const supabase = await createClient()
  const { data: updated, error } = await supabase
    .from('resources')
    .update({
      access_scope: parsed.data.accessScope,
      allowed_roles: parsed.data.accessScope === 'role_based' ? validRoles : [],
    })
    .eq('id', parsed.data.resourceId)
    .select('id')

  if (error) {
    console.error('resource access update failed:', error.code ?? 'unknown', error.message)
    return { ok: false, message: 'Could not update resource access.' }
  }
  if (!updated || updated.length === 0) {
    return { ok: false, message: 'Resource not found or not managed by your organisation.' }
  }

  revalidatePath('/resources')
  return { ok: true }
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
  const { data: resourceRows } = await supabase
    .from('resources')
    .select('id, code, name, requires_approval, active, org_id')
    .eq('id', parsed.data.resourceId)
    .limit(1)
    .overrideTypes<
      {
        id: string
        code: string
        name: string
        requires_approval: boolean
        active: boolean
        org_id: string | null
      }[],
      { merge: false }
    >()

  const resource = resourceRows?.[0] ?? null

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
    if (error) {
      console.error('resource request failed:', error.code ?? 'unknown', error.message)
    }
    return { ok: false, message: 'Could not submit the resource request. Please try again.' }
  }

  const window = `${istStamp(startsIso)} to ${istStamp(endsIso)} IST`

  try {
    const requester = await profileRecipient(session.id)
    const mail = await actionEmailOrg({ orgId: resource.org_id ?? session.orgId })
    const subjectTag = actionSubjectTag(mail.org, resource.code)

    if (status === 'pending') {
      const managers = await resourceManagersForOrg(resource.org_id)
      await sendPortalEmail({
        to: managers
          .filter((recipient) => recipient.id !== session.id)
          .map((recipient) => ({
            email: recipient.email,
            name: recipient.name,
          })),
        subject: `${subjectTag} Resource request awaiting a decision`,
        eyebrow: 'Resource request',
        reference: resource.code,
        paragraphs: [
          `${requester?.name ?? `A ${mail.memberLabel}`} requested ${resource.name} for ${window}.`,
          `Purpose: ${parsed.data.purpose}`,
          'It is waiting for a decision in the resources queue.',
        ],
        action: { label: 'Open resources', path: '/resources' },
        orgId: mail.orgId,
        template: 'resource-request',
        entityType: 'resource_request',
        entityId: data.id,
      })
    } else {
      await sendPortalEmail({
        to: requester ? [{ email: requester.email, name: requester.name }] : [],
        subject: `${subjectTag} Resource access confirmed`,
        eyebrow: 'Resource access',
        reference: resource.code,
        paragraphs: [
          `Your request for ${resource.name} (${window}) was approved automatically.`,
          `Purpose recorded: ${parsed.data.purpose}`,
        ],
        action: { label: 'Open resources', path: '/resources' },
        orgId: mail.orgId,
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

  const isManager = canManageResources(session)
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

  const { data: resourceRows } = await supabase
    .from('resources')
    .select('code, name, org_id')
    .eq('id', request.resource_id)
    .limit(1)
    .overrideTypes<
      { code: string; name: string; org_id: string | null }[],
      { merge: false }
    >()
  const resource = resourceRows?.[0] ?? null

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

  if (error) {
    console.error('resource decision failed:', error.code ?? 'unknown', error.message)
    return { ok: false, message: 'The decision could not be saved. Reload and try again.' }
  }
  if (!changed || changed.length === 0) {
    return { ok: false, message: 'The request changed while you were deciding. Reload.' }
  }

  // A manager's decision always reaches the requester.
  if (isManager && request.requester_id !== session.id) {
    try {
      const requester = await profileRecipient(request.requester_id)
      const reference = resource?.code ?? null
      const window = `${istStamp(request.starts_at)} to ${istStamp(request.ends_at)} IST`
      const mail = await actionEmailOrg({
        orgId: resource?.org_id ?? session.orgId,
      })
      await sendPortalEmail({
        to: requester ? [{ email: requester.email, name: requester.name }] : [],
        subject: `${actionSubjectTag(mail.org, reference)} Resource request ${parsed.data.status}`,
        eyebrow: 'Resource decision',
        reference,
        paragraphs: [
          `Your request for ${resource?.name ?? 'the resource'} (${window}) was ${parsed.data.status}.`,
          ...(parsed.data.note ? [`Decision note: ${parsed.data.note}`] : []),
        ],
        action: { label: 'Open resources', path: '/resources' },
        orgId: mail.orgId,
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
