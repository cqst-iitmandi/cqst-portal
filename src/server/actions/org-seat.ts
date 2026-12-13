'use server'

import { revalidatePath } from 'next/cache'
import { z } from 'zod'

import { createClient } from '@/lib/supabase/server'
import {
  AAL2_DENIAL,
  canManageOrg,
  hasStrictAal2,
  isAuthorityDenial,
} from '@/server/auth/authority'
import { getSession } from '@/server/auth/session'
import {
  mayTransferSeat,
  OFFICE_TRANSFER_DENIAL,
  seatTransferDenial,
  type SeatTransferActor,
} from '@/server/services/org-seat'

/**
 * Seat transfers for the office/chair panel.
 *
 * The database owns the rules: `public.transfer_org_seat()` ends the current
 * tenure and installs the new holder for either seat, and
 * `public.transfer_chair()` moves the chair so the legacy global marker stays
 * aligned with the seat during the transition. Both are `SECURITY DEFINER`,
 * check the caller's authority in that org, require an active member as the new
 * holder, and write the `org.seat.transfer` audit row themselves.
 *
 * The authority is not symmetric (0071, multi-org audit M1):
 *   - the chair seat is moved by the live chair of that org or a platform
 *     super_admin — an office seat may not install a chair;
 *   - the office seat is moved by the office, the chair or the super_admin.
 * `@/server/services/org-seat` holds that rule; this action asks it only to
 * refuse early with a sentence a person can act on, and still surfaces the
 * database's own denial when it disagrees.
 *
 * A seat transfer never creates an account, changes a password, changes an
 * address, or configures a mailbox.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/

const transferSchema = z.object({
  role: z.enum(['office', 'chair']),
  holderId: z.string().regex(UUID, 'Choose the incoming holder.'),
  effectiveOn: z.string().regex(ISO_DATE, 'Use YYYY-MM-DD.'),
  reason: z.string().trim().min(5, 'Give a reason of at least 5 characters.').max(500),
  /** The org whose seat moves. Omitted: CQST / the caller's active org. */
  orgId: z.string().regex(UUID, 'Choose a valid organisation.').optional(),
})

export type OrgSeatResult = { ok: true; id: string } | { ok: false; message: string }

function todayIso(): string {
  return new Date().toISOString().slice(0, 10)
}

export async function transferOrgSeatAction(input: unknown): Promise<OrgSeatResult> {
  const session = await getSession()
  if (!session) return { ok: false, message: 'Your session expired. Sign in again.' }
  if (session.status !== 'active') {
    return { ok: false, message: 'Only an active account can transfer a seat.' }
  }

  // A Server Action is a POST to any URL, so the proxy's path-based AAL gate is
  // not enough (audit H3). Moving office/chair authority always needs AAL2.
  if (!hasStrictAal2(session)) {
    return { ok: false, message: AAL2_DENIAL }
  }

  const parsed = transferSchema.safeParse(input)
  if (!parsed.success) {
    return {
      ok: false,
      message: parsed.error.issues[0]?.message ?? 'Check the transfer.',
    }
  }

  if (parsed.data.holderId === session.id) {
    return { ok: false, message: 'Choose another member as the incoming holder.' }
  }

  const supabase = await createClient()

  // Prefer an explicit org, then CQST, then the active org, then a read of the
  // unit itself (a platform super admin has no org).
  let orgId =
    parsed.data.orgId ??
    session.orgs.find((org) => org.code.toUpperCase() === 'CQST')?.id ??
    session.orgId
  if (!orgId) {
    const { data: unit } = await supabase
      .from('org_units')
      .select('id')
      .eq('code', 'CQST')
      .eq('active', true)
      .maybeSingle()
    orgId = unit?.id ?? null
  }

  if (!orgId) {
    return { ok: false, message: 'The organisation could not be resolved.' }
  }

  // Seat-aware (0052/0061): the live seat of *this* org is the authority, the
  // platform admin keeps its break-glass, and the legacy global role still works
  // through the session bridge while the org has no seat.
  const platformAdmin = session.roles.includes('super_admin')
  const managedOrgs = session.orgs.filter((org) => org.office || org.chair)
  const selectedOrg = session.orgs.find((org) => org.id === orgId)

  // Coarse gate, unchanged since 0052: may this person touch this org's seats at
  // all? An explicit org must be one the caller's office/chair seat covers; with
  // no explicit org the active-org helper answers, legacy bridge included.
  const managesSelected =
    parsed.data.orgId !== undefined
      ? platformAdmin || managedOrgs.some((org) => org.id === parsed.data.orgId)
      : canManageOrg(session)

  if (!managesSelected) {
    return { ok: false, message: OFFICE_TRANSFER_DENIAL }
  }

  // Fine gate (0071): the chair seat is the chair's to move. The flags are the
  // same ones `app.is_org_office()`/`app.is_org_chair()` compute, so an office
  // seat gets the office path and only the chair (or the super_admin) gets the
  // chair path. The RPC re-checks in Postgres and is still the authority.
  const actor: SeatTransferActor = {
    isSuperAdmin: platformAdmin,
    isOrgOffice: selectedOrg?.office ?? false,
    isOrgChair: selectedOrg?.chair ?? false,
  }

  if (!mayTransferSeat(actor, parsed.data.role)) {
    return { ok: false, message: seatTransferDenial(parsed.data.role) }
  }

  if (parsed.data.role === 'chair') {
    const { error } = await supabase.rpc('transfer_chair', {
      p_target: parsed.data.holderId,
      p_reason: parsed.data.reason,
      p_org: orgId,
    })

    if (error) {
      return {
        ok: false,
        message: isAuthorityDenial(error)
          ? seatTransferDenial('chair')
          : error.message || 'The chair seat could not be transferred.',
      }
    }
  } else {
    const { data, error } = await supabase.rpc('transfer_org_seat', {
      p_org: orgId,
      p_role: 'office',
      p_holder: parsed.data.holderId,
      p_effective_on: parsed.data.effectiveOn || todayIso(),
      p_reason: parsed.data.reason,
    })

    if (error || !data) {
      return {
        ok: false,
        message: isAuthorityDenial(error)
          ? seatTransferDenial('office')
          : (error?.message ?? 'The office seat could not be transferred.'),
      }
    }
  }

  revalidatePath('/admin/org')
  revalidatePath('/admin/operations')
  revalidatePath('/admin')
  return { ok: true, id: parsed.data.holderId }
}
