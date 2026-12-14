import 'server-only'

import type { SupabaseClient } from '@supabase/supabase-js'

import type { CommitteeKind } from '@/components/committees/format'
import type { AnnualReportWindow } from '@/components/progress/window'
import type { Database } from '@/types/database'

/**
 * The office-set report window for one scholar, read through the user client.
 *
 * `review_cycles` is the office calendar already used by
 * `app.report_cycle_open()`: one row per committee kind and year, set in
 * Administration → Operations. The RLS read policy scopes the row to the
 * caller's organisation, so a scholar and the office see the same window.
 */
export async function loadAnnualReportWindow(
  supabase: SupabaseClient<Database>,
  kind: CommitteeKind,
  year: number,
  orgId?: string | null,
): Promise<AnnualReportWindow | null> {
  let query = supabase
    .from('review_cycles')
    .select('id, year, kind, opens_on, closes_on, grace_until, frozen_at')
    .eq('kind', kind)
    .eq('year', year)
  // `review_cycles_read` is membership-wide, so a dual-org member could match
  // another tenant's cycle; the scholar's home org pins the right row.
  if (orgId) query = query.eq('org_id', orgId)

  const { data, error } = await query
    .order('opens_on', { ascending: false })
    .limit(1)
    .maybeSingle()

  if (error || !data) return null

  return {
    id: data.id,
    year: data.year,
    kind: data.kind,
    opensOn: data.opens_on,
    closesOn: data.closes_on,
    graceUntil: data.grace_until,
    frozenAt: data.frozen_at,
  }
}
