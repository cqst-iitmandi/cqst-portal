'use server'

import { revalidatePath } from 'next/cache'
import { z } from 'zod'
import type { SupabaseClient } from '@supabase/supabase-js'

import { createClient } from '@/lib/supabase/server'
import { AAL2_DENIAL, canManageOrg, hasStrictAal2 } from '@/server/auth/authority'
import { getSession } from '@/server/auth/session'
import type { Database } from '@/types/database'

/**
 * Seat transfers for the CQST office/chair panel.
 *
 * The database owns the rules: `public.transfer_org_seat()` (0045) ends the
 * current tenure and installs the new holder for either seat, and
 * `public.transfer_chair()` (0047) is used for the chair so the legacy global
 * role marker stays aligned with the seat during the transition. Both are
 * `SECURITY DEFINER`, check the caller's office/chair authority in that org,
 * require an active member as the new holder, and write the `org.seat.transfer`
 * audit row themselves.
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
})

export type OrgSeatResult = { ok: true; id: string } | { ok: false; message: string }

/**
 * `transfer_org_seat` is applied in the database but has not reached the
 * generated `Database` type yet (the same pattern as
 * `server/queries/onboarding.ts`). The local extension keeps the call typed
 * instead of casting the result to `any`.
 */
type SeatDatabase = Omit<Database, 'public'> & {
  public: Omit<Database['public'], 'Functions'> & {
    Functions: Database['public']['Functions'] & {
      transfer_org_seat: {
        Args: {
          p_org: string
          p_role: 'office' | 'chair'
          p_holder: string
          p_effective_on: string
          p_reason: string
        }
        Returns: string
      }
    }
  }
}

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
    return { ok: false, message: parsed.error.issues[0]?.message ?? 'Check the transfer.' }
  }

  if (parsed.data.holderId === session.id) {
    return { ok: false, message: 'Choose another member as the incoming holder.' }
  }

  // Seat-aware (0052): the live seat is the authority, the platform admin keeps
  // its break-glass, and the legacy global role still works through the session
  // bridge while the org has no seat. `transfer_org_seat`/`transfer_chair` then
  // re-check `app.is_org_office()`/`app.is_org_chair()` in the database.
  if (!canManageOrg(session)) {
    return {
      ok: false,
      message: 'Only the CQST office, the Chairperson or the platform administrator may transfer a seat.',
    }
  }

  const supabase = await createClient()

  // CQST is the only seeded org. Prefer the membership row, then the active
  // org, then a read of the unit itself (a platform super admin has no org).
  let orgId = session.orgs.find((org) => org.code.toUpperCase() === 'CQST')?.id ?? session.orgId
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
    return { ok: false, message: 'The CQST organisation could not be resolved.' }
  }

  if (parsed.data.role === 'chair') {
    const { error } = await supabase.rpc('transfer_chair', {
      p_target: parsed.data.holderId,
      p_reason: parsed.data.reason,
      p_org: orgId,
    })

    if (error) {
      return { ok: false, message: error.message || 'The chair seat could not be transferred.' }
    }
  } else {
    const seatClient = supabase as unknown as SupabaseClient<SeatDatabase>
    const { data, error } = await seatClient.rpc('transfer_org_seat', {
      p_org: orgId,
      p_role: 'office',
      p_holder: parsed.data.holderId,
      p_effective_on: parsed.data.effectiveOn || todayIso(),
      p_reason: parsed.data.reason,
    })

    if (error || !data) {
      return {
        ok: false,
        message: error?.message ?? 'The office seat could not be transferred.',
      }
    }
  }

  revalidatePath('/admin/org')
  revalidatePath('/admin/operations')
  revalidatePath('/admin')
  return { ok: true, id: parsed.data.holderId }
}
