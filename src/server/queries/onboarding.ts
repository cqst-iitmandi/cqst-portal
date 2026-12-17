import 'server-only'

import { createAdminClient } from '@/lib/supabase/server'
import type { OnboardingApplicationRow } from '@/types/database'

/**
 * One application as the office console reads it.
 *
 * The curated row type carries both `ta_guide_id` (0034) and `org_id` (0045), so
 * no local `Database` extension is needed here any more.
 */

export type OnboardingApplicationWithTaGuide = OnboardingApplicationRow

/**
 * Every application column the office console reads. OTP hashes and the guide
 * token are included only so the row keeps the generated shape; they are never
 * rendered, logged or emailed.
 */
const COLUMNS =
  'id, ref, status, org_id, full_name, institute_email, personal_email, phone, role_key, affiliation, affiliation_other, emergency_name, emergency_relation, emergency_phone, employee_id, academic_rank, group_name, group_code, research_domains, office_location, webpage, projects, group_admin, roll_number, joined_on, tenure_end, guide_id, co_guide_id, ta_guide_id, group_id, project_id, funding_source, date_of_birth, gender, blood_group, current_residence, prior_institution, highest_degree, orcid, google_scholar, software_other, requested_resources, linux_username, ssh_public_key, compute_tier, tools, lab_desk, photo_path, id_card_path, safety_accepted, data_policy_accepted, email_otp_hash, email_otp_expires_at, email_otp_attempts, email_verified_at, guide_token, guide_token_expires_at, guide_approved_at, guide_note, office_decision, office_note, decided_by, decided_at, created_user_id, provisioning_status, approval_claim_at, approval_claim_by, created_at, updated_at' as const

export interface OnboardingApplicationLoad {
  row: OnboardingApplicationWithTaGuide | null
  error: string | null
}

export interface OnboardingApplicationOptions {
  /**
   * Restrict the service-role read to these orgs. The service role bypasses
   * RLS, so a tenanted read must carry the predicate RLS would have applied
   * (`0060` §3). An empty or missing list leaves the read unscoped, which is
   * the pre-0045 single-org database and the platform super_admin.
   */
  orgIds?: readonly string[]
}

/**
 * Service-role read for a page or action that has already asserted the actor.
 * The service client is required because the approval flow writes rows RLS
 * cannot express; the same client keeps read and write on one snapshot.
 */
export async function loadOnboardingApplication(
  applicationId: string,
  options: OnboardingApplicationOptions = {},
): Promise<OnboardingApplicationLoad> {
  const admin = createAdminClient()
  const orgIds = (options.orgIds ?? []).filter((orgId) => orgId.length > 0)

  let query = admin
    .from('onboarding_applications')
    .select(COLUMNS)
    .eq('id', applicationId)

  if (orgIds.length > 0) {
    query = query.in('org_id', orgIds)
  }

  const { data, error } = await query.maybeSingle()

  return { row: data ?? null, error: error?.message ?? null }
}

/** The narrow row the signed-in guide's portal queue needs. */
export interface GuideOnboardingQueueRow {
  id: string
  ref: string | null
  full_name: string
  role_key: string
  affiliation: string
  affiliation_other: string | null
  joined_on: string | null
  tenure_end: string | null
  project_id: string | null
  created_at: string
}

/**
 * Applications waiting for the signed-in guide.
 *
 * The office read policy is org/seat scoped, so a professor cannot read another
 * applicant's row through RLS. This service-role read is narrowed to
 * `guide_id = <the caller>` and the four columns the queue renders; the action
 * re-checks the same `guide_id` before writing.
 */
/** Applications the signed-in guide has already approved, newest first. */
export interface GuideApprovedListRow {
  id: string
  ref: string | null
  full_name: string
  role_key: string
  affiliation: string
  affiliation_other: string | null
  joined_on: string | null
  guide_approved_at: string
  status: string
}

export async function loadGuideOnboardingApproved(
  guideId: string,
  limit = 20,
): Promise<GuideApprovedListRow[]> {
  const admin = createAdminClient()
  const { data, error } = await admin
    .from('onboarding_applications')
    .select(
      'id, ref, full_name, role_key, affiliation, affiliation_other, joined_on, guide_approved_at, status',
    )
    .eq('guide_id', guideId)
    .not('guide_approved_at', 'is', null)
    .order('guide_approved_at', { ascending: false })
    .limit(limit)

  if (error) {
    console.error('guide approved onboarding read failed:', error.message)
    return []
  }

  return (data ?? []) as GuideApprovedListRow[]
}

export async function loadGuideOnboardingQueue(
  guideId: string,
  limit = 20,
): Promise<GuideOnboardingQueueRow[]> {
  const admin = createAdminClient()
  const { data, error } = await admin
    .from('onboarding_applications')
    .select(
      'id, ref, full_name, role_key, affiliation, affiliation_other, joined_on, tenure_end, project_id, created_at',
    )
    .eq('guide_id', guideId)
    .eq('status', 'guide_pending')
    .is('guide_approved_at', null)
    .order('created_at', { ascending: true })
    .limit(limit)

  if (error) {
    console.error('guide onboarding queue read failed:', error.message)
    return []
  }

  return data ?? []
}
