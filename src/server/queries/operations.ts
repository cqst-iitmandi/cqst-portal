import 'server-only'

import { createClient } from '@/lib/supabase/server'
import type {
  ClaimCycleRow,
  FreezeWindowRow,
  ProfGroupRow,
  ReviewCycleRow,
  TaDutyRow,
  TaInchargeAssignmentRow,
} from '@/types/database'

/**
 * Reads for the office operations console.
 *
 * Every query uses the request-scoped user client. RLS in `0045_multi_org.sql`
 * scopes `freeze_windows`, `claim_cycles`, `review_cycles` and `ta_duties` to
 * the caller's org and to office/chair authority, so a read that returns nothing
 * is also the answer to "is this person allowed to see it".
 *
 * A failed read returns an empty list rather than an error page: the console
 * still shows the other panels, and every mutation re-checks authority in its
 * action and in Postgres.
 */

const FREEZE_COLUMNS =
  'id, scope_type, scope_id, module, starts_at, ends_at, grace_until, frozen_at, active, created_by, notes, created_at, updated_at' as const
const CLAIM_CYCLE_COLUMNS =
  'id, year, opens_on, closes_on, grace_until, frozen_at, scope_type, scope_id, created_by, created_at, updated_at' as const
const REVIEW_CYCLE_COLUMNS =
  'id, org_id, year, kind, opens_on, closes_on, grace_until, frozen_at, created_by, created_at, updated_at' as const
const INCHARGE_COLUMNS =
  'id, holder_id, starts_on, ends_on, created_by, notes, created_at, updated_at' as const
const DUTY_COLUMNS =
  'id, scholar_id, guide_id, incharge_id, duty_type, title, event_id, starts_on, ends_on, hours, status, approved_by, approved_at, notes, created_by, created_at, updated_at' as const

export interface OperationsData {
  leaveFreezes: FreezeWindowRow[]
  claimCycles: ClaimCycleRow[]
  reviewCycles: ReviewCycleRow[]
  inchargeAssignments: TaInchargeAssignmentRow[]
  duties: TaDutyRow[]
  groups: Pick<ProfGroupRow, 'id' | 'name'>[]
}

export async function loadLeaveFreezes(limit = 50): Promise<FreezeWindowRow[]> {
  const supabase = await createClient()
  const { data, error } = await supabase
    .from('freeze_windows')
    .select(FREEZE_COLUMNS)
    .eq('module', 'leave')
    .order('created_at', { ascending: false })
    .limit(limit)

  if (error || !data) return []
  return data
}

export async function loadClaimCycles(): Promise<ClaimCycleRow[]> {
  const supabase = await createClient()
  const { data, error } = await supabase
    .from('claim_cycles')
    .select(CLAIM_CYCLE_COLUMNS)
    .order('year', { ascending: false })
    .order('scope_type', { ascending: true })
    .limit(40)

  if (error || !data) return []
  return data
}

export async function loadReviewCycles(): Promise<ReviewCycleRow[]> {
  const supabase = await createClient()
  const { data, error } = await supabase
    .from('review_cycles')
    .select(REVIEW_CYCLE_COLUMNS)
    .order('year', { ascending: false })
    .order('kind', { ascending: true })
    .limit(40)

  if (error || !data) return []
  return data
}

export async function loadInchargeAssignments(): Promise<TaInchargeAssignmentRow[]> {
  const supabase = await createClient()
  const { data, error } = await supabase
    .from('ta_incharge_assignments')
    .select(INCHARGE_COLUMNS)
    .order('starts_on', { ascending: false })
    .limit(20)

  if (error || !data) return []
  return data
}

export async function loadTaDuties(limit = 100): Promise<TaDutyRow[]> {
  const supabase = await createClient()
  const { data, error } = await supabase
    .from('ta_duties')
    .select(DUTY_COLUMNS)
    .order('starts_on', { ascending: false })
    .limit(limit)

  if (error || !data) return []
  return data
}

export interface EventOption {
  id: string
  title: string
  starts_at: string
}

/** Upcoming events, for an event-bound TA duty. */
export async function loadUpcomingEvents(limit = 30): Promise<EventOption[]> {
  const supabase = await createClient()
  const today = new Date().toISOString()
  const { data, error } = await supabase
    .from('events')
    .select('id, title, starts_at')
    .gte('starts_at', today)
    .order('starts_at', { ascending: true })
    .limit(limit)

  if (error || !data) return []
  return data
}

export async function loadGroups(): Promise<Pick<ProfGroupRow, 'id' | 'name'>[]> {
  const supabase = await createClient()
  const { data, error } = await supabase
    .from('prof_groups')
    .select('id, name')
    .order('name', { ascending: true })
    .limit(200)

  if (error || !data) return []
  return data
}

export async function loadOperationsData(): Promise<OperationsData> {
  const [leaveFreezes, claimCycles, reviewCycles, inchargeAssignments, duties, groups] =
    await Promise.all([
      loadLeaveFreezes(),
      loadClaimCycles(),
      loadReviewCycles(),
      loadInchargeAssignments(),
      loadTaDuties(),
      loadGroups(),
    ])

  return {
    leaveFreezes,
    claimCycles,
    reviewCycles,
    inchargeAssignments,
    duties,
    groups,
  }
}
