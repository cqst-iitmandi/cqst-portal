import 'server-only'

import type { SupabaseClient } from '@supabase/supabase-js'

import { createAdminClient } from '@/lib/supabase/server'
import type { Database, OnboardingApplicationRow } from '@/types/database'

/**
 * One application with the TA guide that `0034` added.
 *
 * `onboarding_applications.ta_guide_id` is applied in the database but has not
 * reached the generated `Database` type yet. The local extension below keeps
 * the read typed instead of falling back to `any`; delete it (and this note)
 * once `src/types/database.ts` carries the column.
 */

export type OnboardingApplicationWithTaGuide = OnboardingApplicationRow & {
  ta_guide_id: string | null
  /** Added by `0045_multi_org.sql`; not yet in the generated row type. */
  org_id: string | null
}

type OnboardingDatabase = Omit<Database, 'public'> & {
  public: Omit<Database['public'], 'Tables'> & {
    Tables: Omit<Database['public']['Tables'], 'onboarding_applications'> & {
      onboarding_applications: {
        Row: OnboardingApplicationWithTaGuide
        Insert: Database['public']['Tables']['onboarding_applications']['Insert']
        Update: Database['public']['Tables']['onboarding_applications']['Update']
        Relationships: []
      }
    }
  }
}

/**
 * Every application column the office console reads. OTP hashes and the guide
 * token are included only so the row keeps the generated shape; they are never
 * rendered, logged or emailed.
 */
const COLUMNS =
  'id, ref, status, org_id, full_name, institute_email, personal_email, phone, role_key, affiliation, affiliation_other, emergency_name, emergency_relation, emergency_phone, employee_id, academic_rank, group_name, group_code, research_domains, office_location, webpage, projects, group_admin, roll_number, joined_on, tenure_end, guide_id, co_guide_id, ta_guide_id, group_id, project_id, funding_source, date_of_birth, gender, blood_group, current_residence, prior_institution, highest_degree, orcid, google_scholar, software_other, requested_resources, linux_username, ssh_public_key, compute_tier, tools, lab_desk, photo_path, id_card_path, safety_accepted, data_policy_accepted, email_otp_hash, email_otp_expires_at, email_otp_attempts, email_verified_at, guide_token, guide_approved_at, guide_note, office_decision, office_note, decided_by, decided_at, created_user_id, provisioning_status, approval_claim_at, approval_claim_by, created_at, updated_at' as const

export interface OnboardingApplicationLoad {
  row: OnboardingApplicationWithTaGuide | null
  error: string | null
}

/**
 * Service-role read for a page or action that has already asserted the actor.
 * The service client is required because the approval flow writes rows RLS
 * cannot express; the same client keeps read and write on one snapshot.
 */
export async function loadOnboardingApplication(
  applicationId: string,
): Promise<OnboardingApplicationLoad> {
  const admin = createAdminClient() as unknown as SupabaseClient<OnboardingDatabase>

  const { data, error } = await admin
    .from('onboarding_applications')
    .select(COLUMNS)
    .eq('id', applicationId)
    .maybeSingle()

  return { row: data ?? null, error: error?.message ?? null }
}
