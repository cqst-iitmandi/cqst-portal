import 'server-only'

import { createAdminClient } from '@/lib/supabase/server'
import type { SessionUser } from '@/server/auth/session'
import type { Json } from '@/types/database'

import { ExportError } from './export-safety'

/**
 * The authority for every register export.
 *
 * A register is the one read in the portal that leaves the system as a file, so
 * it gets its own single gate rather than the route's convenience checks:
 *
 *   1. a signed-in, active account;
 *   2. an AAL2 session (MFA), independent of `mfaRequired`, because a seat-only
 *      office holder has no privileged *global* role to derive that flag from;
 *   3. office/chair authority — a live seat in the target org, the legacy
 *      bridge the session already resolves, or the platform super admin;
 *   4. exactly one organisation, resolved from membership (never from the
 *      request alone), which every query then filters on with `org_id`.
 *
 * `buildLeaveExport`/`buildClaimsExport` call this themselves, not only the
 * route: a `'use server'` module exports callable endpoints, so the guard must
 * live inside the function or a POST to the action id would skip it.
 */

export interface ExportScope {
  orgId: string
  orgCode: string
  orgName: string
  actorId: string
  actorRole: string
  isSuperAdmin: boolean
}

interface OrgCandidate {
  id: string
  code: string
  name: string
  office: boolean
  chair: boolean
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function normaliseReference(value: unknown): string {
  if (typeof value !== 'string') return ''
  return value.trim()
}

/** Resolve an org the caller names but does not belong to (super admin only). */
async function lookupActiveOrg(reference: string): Promise<OrgCandidate | null> {
  const admin = createAdminClient()
  const query = admin.from('org_units').select('id, code, name').eq('active', true)

  const { data, error } = await (
    UUID.test(reference)
      ? query.eq('id', reference)
      : query.eq('code', reference.toUpperCase())
  ).maybeSingle()

  if (error) {
    // Never surface the database detail; the callers below only need "no".
    console.error('export org lookup failed:', error.code ?? 'unknown', error.message)
    return null
  }
  if (!data) return null

  return { id: data.id, code: data.code, name: data.name, office: false, chair: false }
}

/**
 * The single active org, for a platform admin with no membership rows at all.
 * With more than one active org there is no safe default: the caller must say
 * which one, so a CQST export never silently becomes a second org's export.
 */
async function singleActiveOrg(): Promise<OrgCandidate | null> {
  const admin = createAdminClient()
  const { data, error } = await admin
    .from('org_units')
    .select('id, code, name')
    .eq('active', true)
    .limit(2)

  if (error || !data) return null
  if (data.length !== 1) return null

  const [only] = data
  if (!only) return null
  return { id: only.id, code: only.code, name: only.name, office: false, chair: false }
}

/**
 * Resolve the caller, their authority and the one org the export is scoped to.
 * Throws `ExportError` for every refusal, with a message safe to display.
 */
export async function resolveExportScope(
  session: SessionUser | null,
  requestedOrg?: unknown,
): Promise<ExportScope> {
  if (!session) {
    throw new ExportError('Sign in to export records.', 401)
  }
  if (session.status === 'blocked' || session.status === 'suspended') {
    throw new ExportError('This account cannot export records.', 403)
  }
  // Mirror the rest of the portal's MFA rule: `session.mfaRequired` already
  // includes org seat holders and the platform `policy.mfa_required` switch,
  // and respects the documented `MFA_DISABLED` operational bypass. Requiring
  // AAL2 unconditionally locked office users out of exports when MFA was
  // switched off.
  if (session.mfaRequired && session.aal !== 'aal2') {
    throw new ExportError('Complete two-factor authentication before exporting.', 403)
  }

  const reference = normaliseReference(requestedOrg)
  let candidate: OrgCandidate | null = null

  if (reference) {
    const membership = session.orgs.find(
      (org) =>
        org.id === reference || org.code.trim().toUpperCase() === reference.toUpperCase(),
    )

    if (membership) {
      candidate = {
        id: membership.id,
        code: membership.code,
        name: membership.name,
        office: membership.office,
        chair: membership.chair,
      }
    } else if (session.isSuperAdmin) {
      candidate = await lookupActiveOrg(reference)
      if (!candidate) {
        throw new ExportError('That organisation does not exist or is not active.', 400)
      }
    } else {
      throw new ExportError('You are not an active member of that organisation.', 403)
    }
  } else {
    const active = session.orgId
      ? session.orgs.find((org) => org.id === session.orgId)
      : undefined

    if (active) {
      candidate = {
        id: active.id,
        code: active.code,
        name: active.name,
        office: active.office,
        chair: active.chair,
      }
    } else if (session.isSuperAdmin) {
      candidate = await singleActiveOrg()
      if (!candidate) {
        throw new ExportError(
          'Choose the organisation to export (`?org=` with its code).',
          400,
        )
      }
    }
  }

  if (!candidate) {
    throw new ExportError('No organisation is active for this account.', 403)
  }

  // The org chosen above may differ from the active one, so its own seat flags
  // decide — not `canManageOrg(session)`, which answers for the active org only.
  const authorised = session.isSuperAdmin || candidate.office || candidate.chair

  if (!authorised) {
    throw new ExportError(
      'Only the office, the chair or a platform administrator may export records.',
      403,
    )
  }

  return {
    orgId: candidate.id,
    orgCode: candidate.code,
    orgName: candidate.name,
    actorId: session.id,
    actorRole: session.primaryRole,
    isSuperAdmin: session.isSuperAdmin,
  }
}

export interface ExportAuditFacts {
  action: 'export.leave' | 'export.claims' | 'export.onboarding' | 'export.accounts'
  format: 'spreadsheetml' | 'csv'
  from: string | null
  to: string | null
  rows: number
  totalRows: number
  truncated: boolean
  limit: number
}

/**
 * Record the export in the tamper-evident ledger: who, which org, which window,
 * how many rows left the system. The service role is used because a `'use
 * server'` action has no writable user client and the row must not be forgeable.
 *
 * A failure is logged rather than thrown: the ledger insert is the last step of
 * a read that has already happened, so failing it cannot un-export anything.
 */
export async function auditExport(
  scope: ExportScope,
  facts: ExportAuditFacts,
): Promise<void> {
  const after: Json = {
    org: scope.orgCode,
    format: facts.format,
    from: facts.from,
    to: facts.to,
    rows: facts.rows,
    totalRows: facts.totalRows,
    truncated: facts.truncated,
    limit: facts.limit,
  }

  try {
    const admin = createAdminClient()
    const { error } = await admin.from('audit_log').insert({
      actor_id: scope.actorId,
      actor_role: scope.actorRole,
      action: facts.action,
      entity_type: 'export',
      entity_id: scope.orgId,
      org_id: scope.orgId,
      after,
    })

    if (error) {
      console.error('export audit write failed:', error.code ?? 'unknown', error.message)
    }
  } catch (error) {
    console.error(
      'export audit write failed:',
      error instanceof Error ? error.message : error,
    )
  }
}

/**
 * Route-handler error mapping: an `ExportError` message is ours and safe to
 * show; anything else is logged and replaced with `fallback`.
 */
export function exportErrorResponse(error: unknown, fallback: string): Response {
  if (error instanceof ExportError) {
    return new Response(error.message, { status: error.status })
  }

  console.error('export failed:', error instanceof Error ? error.message : error)
  return new Response(fallback, { status: 500 })
}

/** Response headers that make completeness explicit to a script or a reader. */
export function exportMetaHeaders(meta: {
  orgCode: string
  rows: number
  totalRows: number
  truncated: boolean
}): Record<string, string> {
  return {
    'x-export-org': meta.orgCode,
    'x-export-rows': String(meta.rows),
    'x-export-total-rows': String(meta.totalRows),
    'x-export-truncated': meta.truncated ? 'true' : 'false',
  }
}
