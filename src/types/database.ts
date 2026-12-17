/**
 * Hand-written Supabase schema types.
 *
 * Mirrors `supabase/migrations/*.sql`. Kept deliberately small: only the tables
 * the app reads or writes through PostgREST, plus the three read RPCs. Anything
 * missing is reachable with the untyped client, but do not add `any` — extend
 * this file instead.
 *
 * Conventions
 *   * timestamptz / date / time arrive as ISO strings over PostgREST.
 *   * numeric arrives as a JSON number.
 *   * bytea arrives as a `\x`-prefixed hex string.
 *   * `Insert` makes DB-defaulted columns optional; `Update` makes everything
 *     optional. Trigger-computed NOT NULL columns (ref, hash, signature_hash)
 *     are optional in `Insert` because the trigger fills them.
 */

export type Json =
  string | number | boolean | null | { [key: string]: Json | undefined } | Json[]

/** Mirrors `public.roles.key` (PLAN §3.1). */
export type RoleKey =
  | 'super_admin'
  | 'chair'
  | 'prof'
  | 'resources_manager'
  | 'office'
  | 'phd'
  | 'iphd'
  | 'joint_phd'
  | 'mtech'
  | 'mtech_coursework'
  | 'btech'
  | 'msc'
  | 'postdoc'
  | 'project_staff'
  | 'intern'

export type ProfileStatus = 'active' | 'on_hold' | 'blocked' | 'suspended' | 'alumni'

/** Mirrors `public.leave_status`. */
export type LeaveStatus =
  | 'draft'
  | 'submitted'
  | 'advisor_review'
  | 'chair_review'
  | 'approved'
  | 'rejected'
  | 'returned'
  | 'withdrawn'
  | 'active'
  | 'completed'
  | 'cancelled'

export type LeaveDecision = 'approve' | 'reject' | 'return' | 'delegate'

export type EmailDirection = 'inbound' | 'outbound'

export type EmailTriageStatus = 'open' | 'resolved' | 'ignored'

export type OutboxStatus = 'queued' | 'sending' | 'sent' | 'failed' | 'suppressed'

/**
 * `Pick<Row, Required> & Partial<Omit<Row, Required>>` — the shape Supabase's
 * generator produces for an Insert, without repeating every column.
 */
type InsertShape<Row, Required extends keyof Row> = Pick<Row, Required> &
  Partial<Omit<Row, Required>>

// =============================================================================
//  IDENTITY
// =============================================================================

export type ProfileRow = {
  id: string
  email: string
  full_name: string
  display_name: string | null
  role_title: string | null
  department: string | null
  /** Home org from 0045. Authority is `org_memberships`, never this field. */
  org_id: string | null
  roll_number: string | null
  phone_enc: string | null
  personal_email: string | null
  employee_id: string | null
  academic_rank: string | null
  affiliation: string
  affiliation_other: string | null
  research_domains: string[]
  office_location: string | null
  webpage: string | null
  group_code: string | null
  linux_username: string | null
  ssh_public_key: string | null
  compute_tier: string | null
  tools: string[]
  lab_desk: string | null
  prior_institution: string | null
  highest_degree: string | null
  orcid: string | null
  google_scholar: string | null
  software_other: string | null
  photo_path: string | null
  id_card_path: string | null
  tenure_end: string | null
  ta_guide_id: string | null
  group_admin: boolean
  current_residence: string | null
  address_enc: string | null
  emergency_contact_enc: string | null
  bank_account_enc: string | null
  bank_ifsc_enc: string | null
  bank_name_enc: string | null
  avatar_path: string | null
  status: ProfileStatus
  joined_on: string | null
  funding_source: string | null
  group_id: string | null
  gender: string | null
  blood_group: string | null
  date_of_birth: string | null
  consent_at: string | null
  last_seen_at: string | null
  created_at: string
  updated_at: string
}

export type RoleRow = {
  key: RoleKey
  label: string
  rank: number
  description: string | null
  is_system: boolean
  created_at: string
}

export type UserRoleRow = {
  id: string
  user_id: string
  role_key: RoleKey
  scope: Json
  granted_by: string | null
  granted_at: string
  expires_at: string | null
}

export type AdvisorAssignmentRow = {
  id: string
  student_id: string
  advisor_id: string
  is_primary: boolean
  effective_from: string
  effective_to: string | null
  created_by: string | null
  status: 'pending' | 'accepted' | 'declined'
  responded_at: string | null
  requested_by: string | null
  created_at: string
}

export type ProfGroupRow = {
  id: string
  /** Owning org (0081). A group is never visible outside its org. */
  org_id: string
  name: string
  code: string | null
  advisor_id: string
  description: string | null
  created_at: string
  updated_at: string
}

export type InvitationRow = {
  id: string
  email: string
  role_key: RoleKey
  scope: Json
  token_hash: string
  invited_by: string
  expires_at: string
  accepted_at: string | null
  revoked_at: string | null
  note: string | null
  created_at: string
}

export type AuthEventRow = {
  id: number
  user_id: string | null
  email: string | null
  event: string
  outcome: string
  ip_hash: string | null
  ua_hash: string | null
  request_id: string | null
  metadata: Json
  created_at: string
}

export type ConsentRecordRow = {
  id: string
  user_id: string
  kind: string
  version: string
  accepted_at: string
  ip_hash: string | null
  ua_hash: string | null
  text_sha256: string | null
}

// =============================================================================
//  ORGANISATION (0045_multi_org.sql)
// =============================================================================

export type OrgKind = 'school' | 'centre' | 'institute'

export type OrgMemberType = 'faculty' | 'staff' | 'scholar' | 'project_staff' | 'intern'

export type OrgMembershipStatus = 'active' | 'inactive' | 'alumni' | 'suspended'

export type OrgSeatRole = 'office' | 'chair'

/** `public.org_units` — schools, centres and the institute. */
export type OrgUnitRow = {
  id: string
  code: string
  name: string
  kind: OrgKind
  parent_id: string | null
  logo_path: string | null
  office_email: string | null
  chair_email: string | null
  active: boolean
  timezone: string
  /** One-time platform setup bookkeeping (0053). NULL means incomplete. */
  setup_completed_at: string | null
  setup_by: string | null
  created_at: string
  updated_at: string
}

/** `public.org_memberships` — person ↔ org, one live primary per person. */
export type OrgMembershipRow = {
  id: string
  org_id: string
  user_id: string
  member_type: OrgMemberType
  is_primary: boolean
  status: OrgMembershipStatus
  effective_from: string
  effective_to: string | null
  created_at: string
  updated_at: string
}

/**
 * `public.org_role_seats` — dated office/chair seats.
 *
 * `ends_on` is EXCLUSIVE: it is the first day the holder no longer holds the
 * seat (see `docs/MULTI_ORG_SCHEMA.md` §2.3).
 */
export type OrgRoleSeatRow = {
  id: string
  org_id: string
  role_key: OrgSeatRole
  holder_id: string | null
  starts_on: string
  ends_on: string | null
  created_by: string | null
  created_at: string
  updated_at: string
}

// =============================================================================
//  COURSE-BASED STUDENT ACCESS (0049)
// =============================================================================

export type MtpStatus = 'active' | 'completed' | 'cancelled'

/** `public.mtp_students` — a supervised MTP or M.Sc project (0049). */
export type MtpStudentRow = {
  id: string
  org_id: string
  student_id: string
  guide_id: string | null
  project_id: string | null
  term: string
  title: string
  starts_on: string
  ends_on: string
  status: MtpStatus
  created_by: string | null
  created_at: string
  updated_at: string
}

export type InternshipKind = 'external' | 'internal'
export type InternshipStatus = 'active' | 'completed' | 'cancelled'

/** `public.internships` — external/internal internship; the intern's access (0049). */
export type InternshipRow = {
  id: string
  org_id: string
  person_id: string
  kind: InternshipKind
  supervisor_id: string | null
  project_id: string | null
  title: string
  starts_on: string
  ends_on: string | null
  status: InternshipStatus
  stipend_amount: number | null
  notes: string | null
  created_by: string | null
  created_at: string
  updated_at: string
}

// =============================================================================
//  LEAVE
// =============================================================================

export type LeaveTypeRow = {
  key: string
  label: string
  requires_document: boolean
  document_required_above_days: number | null
  max_days_per_instance: number | null
  sub_cap_days: number | null
  counts_against_quota: boolean
  continuous_stretch_cap: number | null
  advance_notice_days: number
  applicable_roles: string[] | null
  sort_order: number
  active: boolean
  created_at: string
  updated_at: string
}

export type LeaveBalanceRow = {
  id: string
  /** Tenant boundary added by 0072: one ledger per (org, person, year). */
  org_id: string
  user_id: string
  academic_year: string
  entitled_days: number
  used_days: number
  pending_days: number
  carry_forward_days: number
  override_reason: string | null
  override_by: string | null
  created_at: string
  updated_at: string
}

export type LeaveRequestRow = {
  id: string
  /** Tenant boundary added by 0045; every policy compares it to the active org. */
  org_id: string | null
  ref: string | null
  applicant_id: string
  leave_type: string
  academic_year: string | null
  starts_on: string
  ends_on: string
  half_day_start: boolean
  half_day_end: boolean
  total_days: number
  reason: string
  destination: string | null
  contact_during_leave: string | null
  status: LeaveStatus
  current_stage: number
  submitted_at: string | null
  decided_at: string | null
  cancelled_at: string | null
  cancellation_reason: string | null
  integrity_hash: string | null
  attempt: number
  raised_by: string
  on_behalf_of: string
  raised_by_note: string | null
  public_token: string | null
  leaving_station: boolean
  ta_duty_held: boolean
  ta_supervisor_name: string | null
  ta_supervisor_id: string | null
  ta_arrangement: string | null
  apc_dc_note: string | null
  medical_officer_verified: boolean
  fitness_certificate_submitted: boolean
  emergency_exception: boolean
  emergency_reason: string | null
  sanctioning_authority: 'chair' | 'dean_academics'
  prior_sanction_acknowledged: boolean
  bridge_exempt_requested: boolean
  office_exempt_weekends: boolean
  exempt_days: number
  created_at: string
  updated_at: string
}

export type LeaveApprovalRow = {
  id: string
  request_id: string
  stage: number
  attempt: number
  approver_id: string
  approver_role: RoleKey | null
  decision: LeaveDecision
  comments: string | null
  decided_at: string
  ip_hash: string | null
  ua_hash: string | null
  signature_hash: string
  prev_chain_hash: string | null
  request_digest: string | null
  superseded_by: string | null
  source: string
  seq: number
}

export type LeaveCommentRow = {
  id: string
  request_id: string
  author_id: string
  body: string
  visibility: 'participants' | 'office' | 'private'
  created_at: string
}

export type LeaveDelegationRow = {
  id: string
  delegator_id: string
  delegate_id: string
  scope: Json
  starts_on: string
  ends_on: string | null
  reason: string | null
  created_by: string | null
  created_at: string
  revoked_at: string | null
}

export type LeaveAttachmentRow = {
  id: string
  request_id: string
  storage_path: string
  file_name: string
  mime_type: string
  size_bytes: number
  sha256: string
  uploaded_by: string
  created_at: string
}

// =============================================================================
//  EMAIL LEDGER
// =============================================================================

export type EmailThreadRow = {
  id: string
  subject_key: string | null
  linked_entity_type: string | null
  linked_entity_id: string | null
  created_at: string
  updated_at: string
}

export type EmailMessageRow = {
  id: string
  direction: EmailDirection
  provider: string
  provider_id: string | null
  message_id: string
  in_reply_to: string | null
  references: string[]
  thread_id: string | null
  from_email: string
  from_name: string | null
  to_emails: string[]
  cc_emails: string[]
  subject: string | null
  text_body: string | null
  html_body: string | null
  raw_path: string | null
  raw_sha256: string | null
  attachment_manifest: Json
  spf: string | null
  dkim: string | null
  dmarc: string | null
  spam_score: number | null
  received_at: string
  linked_entity_type: string | null
  linked_entity_id: string | null
  classification: string | null
  confidence: number | null
  action_taken: string | null
  action_ref: string | null
  status: string
  prev_hash: string | null
  hash: string
  created_at: string
}

export type EmailAttachmentRow = {
  id: string
  message_id: string
  file_name: string
  mime_type: string
  size_bytes: number
  storage_path: string
  sha256: string
  scan_status: string
  created_at: string
}

export type EmailActionTokenRow = {
  id: string
  nonce: string
  request_id: string
  stage: number
  approver_id: string
  decision: LeaveDecision
  expires_at: string
  used_at: string | null
  created_at: string
}

export type EmailTriageRow = {
  id: string
  message_id: string
  reason: string
  status: EmailTriageStatus
  resolved_by: string | null
  resolved_at: string | null
  note: string | null
  created_at: string
}

export type EmailSuppressionRow = {
  email: string
  reason: string
  org_id: string | null
  source: string | null
  created_at: string
  updated_at: string
}

export type EmailEventRow = {
  id: number
  outbox_id: number | null
  org_id: string | null
  to_email: string
  event: string
  template: string | null
  provider_id: string | null
  detail: Json
  created_at: string
}

export type EmailUnsubscribeRow = {
  email: string
  user_id: string | null
  scope: string
  reason: string | null
  created_at: string
  updated_at: string
}

export type EmailOutboxRow = {
  id: number
  /** Delivery tenant (0060 §1). A row is visible only inside its org. */
  org_id: string | null
  template: string
  to_email: string
  subject: string
  payload: Json
  idempotency_key: string | null
  status: OutboxStatus
  attempts: number
  scheduled_for: string
  sent_at: string | null
  last_error: string | null
  claimed_at: string | null
  claimed_by: string | null
  created_at: string
}

// =============================================================================
//  EVENTS
// =============================================================================

export type EventRow = {
  id: string
  slug: string
  title: string
  summary: string | null
  description_md: string | null
  kind: string
  audience: string
  /** Exact role a `role` audience was targeted at (0059). */
  audience_role: string | null
  location: string | null
  join_url: string | null
  cover_path: string | null
  starts_at: string
  ends_at: string | null
  all_day: boolean
  timezone: string
  rrule: string | null
  capacity: number | null
  registration_required: boolean
  registration_opens_at: string | null
  registration_closes_at: string | null
  status: string
  /** Tenant from 0060 §1; a published event is readable only inside its org. */
  org_id: string | null
  created_by: string
  published_at: string | null
  created_at: string
  updated_at: string
}

export type EventOccurrenceRow = {
  id: string
  event_id: string
  starts_at: string
  ends_at: string | null
  is_cancelled: boolean
}

export type EventSpeakerRow = {
  id: string
  event_id: string
  name: string
  affiliation: string | null
  profile_id: string | null
  bio: string | null
  photo_path: string | null
  sort_order: number
}

export type EventRegistrationRow = {
  id: string
  event_id: string
  user_id: string | null
  occurrence_id: string | null
  status: string
  guest_name: string | null
  guest_email: string | null
  invite_role: 'viewer' | 'public' | 'speaker' | 'dc'
  qr_token: string | null
  checked_in_at: string | null
  checked_in_by: string | null
  registered_at: string
  cancelled_at: string | null
}

export type CalendarSubscriptionRow = {
  id: string
  user_id: string
  token_hash: string
  label: string | null
  scope: Json
  created_at: string
  last_used_at: string | null
  revoked_at: string | null
}

export type EventReminderRow = {
  id: string
  event_id: string
  offset_minutes: number
  channel: string
  enabled: boolean
}

// =============================================================================
//  CONFERENCE
// =============================================================================

export type ConferenceRequestRow = {
  id: string
  ref: string | null
  applicant_id: string
  conference_name: string
  venue: string | null
  country: string | null
  paper_title: string | null
  paper_status: string | null
  starts_on: string
  ends_on: string
  status: string
  current_stage: number
  funding_source: string | null
  estimated_cost: number | null
  currency: string
  purpose: string | null
  submitted_at: string | null
  decided_at: string | null
  created_at: string
  updated_at: string
}

export type ConferenceApprovalRow = {
  id: string
  request_id: string
  stage: string
  attempt: number
  approver_id: string
  decision: LeaveDecision
  comments: string | null
  decided_at: string
  ip_hash: string | null
  ua_hash: string | null
  signature_hash: string | null
  prev_chain_hash: string | null
  superseded_by: string | null
  source: string
}

export type ConferenceBudgetLineRow = {
  id: string
  request_id: string
  category: string
  description: string | null
  amount: number
  sort_order: number
}

export type TravelItineraryRow = {
  id: string
  request_id: string
  mode: string | null
  carrier: string | null
  reference: string | null
  from_place: string | null
  to_place: string | null
  departs_at: string | null
  arrives_at: string | null
  sort_order: number
}

export type ReimbursementRow = {
  id: string
  ref: string | null
  request_id: string
  claimant_id: string
  claimed_amount: number
  approved_amount: number | null
  status: string
  verified_by: string | null
  verified_at: string | null
  settled_at: string | null
  bank_account_enc: string | null
  notes: string | null
  created_at: string
  updated_at: string
}

// =============================================================================
//  COMMUNICATIONS
// =============================================================================

export type AnnouncementRow = {
  id: string
  slug: string | null
  title: string
  body_md: string
  kind: string
  audience: string
  cover_path: string | null
  pinned: boolean
  status: string
  published_at: string | null
  expires_at: string | null
  /** NULL for a platform-wide changelog (0053). */
  org_id: string | null
  created_by: string
  created_at: string
  updated_at: string
}

export type AnnouncementTargetRow = {
  id: string
  announcement_id: string
  target_type: string
  target_value: string | null
}

export type AnnouncementReadRow = {
  announcement_id: string
  user_id: string
  read_at: string
}

export type NotificationRow = {
  id: string
  user_id: string
  org_id: string | null
  event_key: string | null
  category: string
  urgency: string
  title: string
  body: string | null
  deep_link: string | null
  record_type: string | null
  record_id: string | null
  href: string | null
  entity_type: string | null
  entity_id: string | null
  read_at: string | null
  emailed_at: string | null
  created_at: string
}

export type NotificationPreferenceRow = {
  user_id: string
  org_id: string | null
  category: string
  in_app: boolean
  push: boolean
  email: boolean
  digest: boolean
  updated_at: string
}

export type NotificationDigestQueueRow = {
  id: number
  user_id: string
  org_id: string | null
  event_key: string
  channel: string
  payload: Json
  scheduled_for: string
  sent_at: string | null
  attempts: number
  created_at: string
}

export type DigestPreferenceRow = {
  user_id: string
  daily_enabled: boolean
  weekly_enabled: boolean
  categories: Json
  updated_at: string
}

export type DigestRow = {
  id: string
  kind: string
  period_start: string
  period_end: string
  payload: Json
  sent_at: string | null
  created_at: string
}

// =============================================================================
//  PROJECTS
// =============================================================================

export type ProjectRow = {
  id: string
  code: string
  title: string
  agency: string | null
  sanctioned_amount: number | null
  starts_on: string | null
  ends_on: string | null
  status: string
  pi_id: string | null
  description: string | null
  /** Tenant from 0060 §1; a project code is unique per org (0069). */
  org_id: string | null
  created_at: string
  updated_at: string
}

export type ProjectMemberRow = {
  id: string
  project_id: string
  user_id: string
  member_role: string
  stipend: number | null
  joined_on: string | null
  left_on: string | null
  status: string
  approved_by: string | null
  approved_at: string | null
  created_at: string
  updated_at: string
}

// =============================================================================
//  OPERATIONS
// =============================================================================

export type AuditLogRow = {
  id: number
  actor_id: string | null
  actor_role: string | null
  action: string
  entity_type: string
  entity_id: string | null
  before: Json | null
  after: Json | null
  /** Org the row belongs to (0045). */
  org_id: string | null
  ip_hash: string | null
  ua_hash: string | null
  request_id: string | null
  prev_hash: string | null
  hash: string
  created_at: string
}

export type AppSettingRow = {
  key: string
  value: Json
  description: string | null
  updated_by: string | null
  updated_at: string
}

export type FeatureFlagRow = {
  key: string
  enabled: boolean
  description: string | null
  rollout: Json
  updated_by: string | null
  updated_at: string
}

export type JobRunRow = {
  id: number
  job: string
  status: string
  started_at: string
  finished_at: string | null
  duration_ms: number | null
  processed: number
  error: string | null
  detail: Json
}

/** Internal counter behind `CQST/LV/YYYY/NNNN`. Service-role / definer only. */
export type RefCounterRow = {
  prefix: string
  year: number
  last_value: number
}

/** Internal fixed-window rate limiter. Service-role only. */
export type RateLimitRow = {
  bucket: string
  key_hash: string
  window_start: string
  count: number
  expires_at: string
}

/** `public.push_subscriptions` - one row per browser/device. */
export type PushSubscriptionRecord = {
  id: string
  user_id: string
  endpoint: string
  p256dh: string
  auth: string
  user_agent: string | null
  created_at: string
  last_seen_at: string
}

/** `public.claims` — a bill submission header. */
export type ClaimStatus =
  'draft' | 'submitted' | 'under_review' | 'approved' | 'rejected' | 'cancelled'

export type ClaimRow = {
  id: string
  org_id: string | null
  ref: string | null
  claimant_id: string
  raised_by: string
  on_behalf_of: string
  raised_by_note: string | null
  title: string
  purpose: string | null
  incurred_on: string
  total_amount: number
  currency: string
  status: ClaimStatus
  submitted_at: string | null
  decided_at: string | null
  decided_by: string | null
  decision_note: string | null
  kind: 'bill' | 'contingency'
  scheme: string | null
  stage: number
  route: 'office' | 'guide' | 'guide_chair'
  returned_at: string | null
  resubmitted_at: string | null
  /** Correction round: 1 on first submission, +1 on every resubmission (0055). */
  attempt: number
  created_at: string
  updated_at: string
}

/** `public.claim_approvals` — one decision per stage. */
export type ClaimApprovalRow = {
  id: string
  claim_id: string
  stage: number
  approver_id: string
  decision: 'approve' | 'reject' | 'return'
  comments: string | null
  decided_at: string
}

/** `public.claim_items` — one bill line with its receipt. */ export type ClaimItemRow = {
  id: string
  claim_id: string
  description: string
  category: string
  amount: number
  receipt_path: string | null
  receipt_mime: string | null
  receipt_size: number | null
  receipt_sha256: string | null
  created_at: string
}

/** `public.rooms` — bookable spaces. */
export type RoomRow = {
  id: string
  org_id: string | null
  name: string
  capacity: number | null
  buffer_minutes: number
  active: boolean
  created_at: string
  updated_at: string
}

/** `public.room_blocks` — maintenance / institute holds. */
export type RoomBlockRow = {
  id: string
  room_id: string
  starts_at: string
  ends_at: string
  reason: string
  created_by: string
  created_at: string
}

export type HallBookingStatus =
  'requested' | 'confirmed' | 'rejected' | 'cancelled' | 'completed'

/** `public.hall_bookings` */
export type HallBookingRow = {
  id: string
  ref: string | null
  org_id: string | null
  room_id: string
  requested_by: string
  title: string
  purpose: string | null
  starts_at: string
  ends_at: string
  status: HallBookingStatus
  recurrence_rule: 'none' | 'daily' | 'weekly' | 'monthly'
  recurrence_count: number
  parent_booking_id: string | null
  decided_by: string | null
  decided_at: string | null
  decision_note: string | null
  created_at: string
  updated_at: string
}

export type TicketRow = {
  id: string
  ref: string | null
  created_by: string
  category:
    | 'complaint'
    | 'improvement'
    | 'maintenance'
    | 'it_support'
    | 'other'
    | 'arrangement'
    | 'procurement'
  priority: 'low' | 'normal' | 'high' | 'urgent'
  subject: string
  description: string
  status: 'open' | 'in_progress' | 'resolved' | 'closed'
  routed_role: 'office' | 'resources_manager'
  assigned_to: string | null
  resolution_note: string | null
  resolved_at: string | null
  created_at: string
  updated_at: string
}

export type TicketCommentRow = {
  id: string
  ticket_id: string
  author_id: string
  body: string
  is_internal: boolean
  created_at: string
}

export type BookingInviteRow = {
  id: string
  booking_id: string
  guest_name: string
  guest_email: string
  invite_role: 'outsider' | 'viewer' | 'speaker' | 'dc'
  qr_token: string
  checked_in_at: string | null
  checked_in_by: string | null
  invited_by: string
  created_at: string
}

export type ResourceRow = {
  id: string
  code: string
  name: string
  category:
    | 'lab_equipment'
    | 'server'
    | 'room_asset'
    | 'software'
    | 'book'
    | 'pdf'
    | 'dataset'
    | 'document'
    | 'other'
  description: string | null
  resource_url: string | null
  metadata: Json
  access_scope: 'common' | 'role_based' | 'user_specific'
  allowed_roles: string[]
  allowed_user_ids: string[]
  requires_approval: boolean
  active: boolean
  org_id: string | null
  managed_by: string | null
  created_by: string
  created_at: string
  updated_at: string
}

export type ResourceCredentialRow = {
  id: string
  resource_id: string
  org_id: string | null
  label: string
  allowed_roles: string[]
  username_enc: string | null
  password_enc: string | null
  host: string | null
  port: number | null
  notes: string | null
  temporary: boolean
  created_by: string | null
  created_at: string
  updated_at: string
}

export type ResourceRequestRow = {
  id: string
  resource_id: string
  requester_id: string
  purpose: string
  starts_at: string
  ends_at: string
  status: 'pending' | 'approved' | 'rejected' | 'cancelled'
  decided_by: string | null
  decided_at: string | null
  decision_note: string | null
  created_at: string
}

export type ComputeJobRow = {
  id: string
  ref: string | null
  org_id: string | null
  submitted_by: string
  resource_id: string | null
  title: string
  command_summary: string
  working_directory: string | null
  cpu_cores: number
  gpu_count: number
  memory_gb: number
  estimated_hours: number
  scheduled_start: string | null
  scheduled_end: string | null
  priority: 'low' | 'normal' | 'high'
  status: 'queued' | 'scheduled' | 'running' | 'completed' | 'failed' | 'cancelled'
  assigned_manager: string | null
  manager_note: string | null
  runner_account: 'cqst_prof' | 'cqst_student' | null
  pueue_task_id: string | null
  dispatch_error: string | null
  started_at: string | null
  finished_at: string | null
  created_at: string
  updated_at: string
}

export type MeetingMinutesRow = {
  id: string
  meeting_id: string | null
  event_id: string | null
  submitted_by: string
  summary: string
  decisions: string | null
  action_items: string | null
  status: 'pending_approval' | 'approved' | 'rejected'
  approved_by: string | null
  approved_at: string | null
  approval_note: string | null
  /** One row per session and version (0059). */
  version: number
  /** The version this row corrects, if any (0063). */
  revises_id: string | null
  created_at: string
  updated_at: string
}

export type AcademicCalendarItemRow = {
  id: string
  item_type: 'holiday' | 'deadline' | 'exam' | 'notice'
  title: string
  description: string | null
  starts_on: string
  ends_on: string
  target_group_id: string | null
  target_roles: string[]
  notify_email: boolean
  created_by: string
  created_at: string
}

export type WorkspaceTaskRow = {
  id: string
  title: string
  description: string | null
  category: 'task' | 'deadline' | 'submission' | 'reading' | 'assignment'
  status: 'todo' | 'in_progress' | 'review' | 'done'
  priority: 'low' | 'normal' | 'high' | 'urgent'
  due_at: string | null
  group_id: string | null
  project_id: string | null
  assigned_to: string | null
  submission_note: string | null
  submission_url: string | null
  submitted_at: string | null
  created_by: string
  created_at: string
  updated_at: string
}

/** `public.chat_teams` — a workspace; public to the org or private to members (0078). */
export type ChatTeamVisibility = 'public' | 'private'

export type ChatTeamRow = {
  id: string
  org_id: string
  name: string
  description: string | null
  visibility: ChatTeamVisibility
  /** Null for the workspace backfilled before any account existed. */
  created_by: string | null
  created_at: string
  updated_at: string
  archived_at: string | null
}

export type ChatTeamMemberRole = 'owner' | 'member'

/** `public.chat_team_members` — team roster, `owner` may manage the team (0078). */
export type ChatTeamMemberRow = {
  team_id: string
  user_id: string
  org_id: string
  role: ChatTeamMemberRole
  added_by: string | null
  joined_at: string
}

/**
 * `public.chat_channels` — a conversation (0078). `standard` is open to its
 * team (and to the org when the team is public), `private` to its members, and
 * `dm`/`group_dm` carry no team and no name.
 */
export type ChatChannelKind = 'standard' | 'private' | 'dm' | 'group_dm'

export type ChatChannelRow = {
  id: string
  org_id: string | null
  team_id: string | null
  kind: ChatChannelKind
  name: string | null
  description: string | null
  topic: string | null
  group_id: string | null
  /** Null for the workspace channels seeded before any account existed. */
  created_by: string | null
  created_at: string
  archived_at: string | null
  last_message_at: string | null
  /**
   * Canonical member-set key for a direct conversation (`dm:<sorted user ids>`),
   * trigger-managed by 0080; `null` for a team channel. Unique when present.
   */
  dm_key: string | null
}

export type ChatChannelMemberRole = 'owner' | 'member'

/** `public.chat_channel_members` — membership, read state and mute (0078). */
export type ChatChannelMemberRow = {
  id: string
  channel_id: string
  user_id: string
  org_id: string | null
  role: ChatChannelMemberRole
  added_by: string | null
  created_at: string
  last_read_at: string | null
  muted_until: string | null
}

export type ChatMessageImportance = 'normal' | 'high' | 'urgent'
export type ChatMessageKind = 'message' | 'system'

/**
 * `public.chat_messages` — a root post or a one-level reply (0078). A row is
 * soft-deleted, never removed by a client.
 */
export type ChatMessageRow = {
  id: string
  channel_id: string
  sender_id: string
  org_id: string | null
  parent_id: string | null
  body: string
  subject: string | null
  importance: ChatMessageImportance
  edited_at: string | null
  deleted_at: string | null
  kind: ChatMessageKind
  reply_count: number
  last_reply_at: string | null
  created_at: string
}

/** `public.chat_reactions` — one emoji per person per message (0078). */
export type ChatReactionRow = {
  id: string
  message_id: string
  user_id: string
  org_id: string
  emoji: string
  created_at: string
}

/** `public.chat_pins` — a pinned message in a channel (0078). */
export type ChatPinRow = {
  channel_id: string
  message_id: string
  org_id: string
  pinned_by: string | null
  created_at: string
}

/** `public.chat_attachments` — an uploaded file's metadata (0078/0079). */
export type ChatAttachmentRow = {
  id: string
  message_id: string
  org_id: string
  storage_path: string
  file_name: string
  mime_type: string
  size_bytes: number
  uploaded_by: string
  created_at: string
}

/** `public.chat_mentions` — the people named in a message (0078). */
export type ChatMentionRow = {
  message_id: string
  user_id: string
  org_id: string
  created_at: string
}

export type ChatReportStatus = 'open' | 'actioned' | 'dismissed'

/** `public.chat_reports` — a message report for moderation (0044). */
export type ChatReportRow = {
  id: string
  message_id: string
  reporter_id: string
  reason: string
  status: ChatReportStatus
  actioned_by: string | null
  actioned_at: string | null
  action: string | null
  created_at: string
}

export type OnboardingStatus =
  | 'draft'
  | 'email_verification'
  | 'guide_pending'
  | 'office_review'
  | 'approved'
  | 'rejected'
  | 'withdrawn'
  | 'expired'

export type OnboardingApplicationRow = {
  id: string
  /** Tenant boundary added by 0045; the office console filters on it. */
  org_id: string | null
  ref: string | null
  status: OnboardingStatus
  full_name: string
  institute_email: string
  personal_email: string
  phone: string
  role_key: RoleKey
  /**
   * Lower-cased `org_units.code`; only `cqst` is seeded. Kept as `string` so a
   * new unit is a data row, not a type change. `0047` retires the five-value
   * enum, and legacy rows (`sps`, `scee`, `smss`, `other`) still read back.
   */
  affiliation: string
  affiliation_other: string | null
  emergency_name: string | null
  emergency_relation: string | null
  emergency_phone: string | null
  employee_id: string | null
  academic_rank: string | null
  group_name: string | null
  group_code: string | null
  research_domains: string[]
  office_location: string | null
  webpage: string | null
  projects: Json
  group_admin: boolean
  roll_number: string | null
  joined_on: string | null
  tenure_end: string | null
  guide_id: string | null
  co_guide_id: string | null
  ta_guide_id: string | null
  group_id: string | null
  project_id: string | null
  funding_source: string | null
  date_of_birth: string | null
  gender: 'male' | 'female' | 'non_binary' | 'prefer_not_to_say' | null
  blood_group: string | null
  current_residence: string | null
  requested_resources: string[]
  linux_username: string | null
  ssh_public_key: string | null
  compute_tier: 'cpu' | 'gpu' | 'high_memory' | null
  tools: string[]
  lab_desk: string | null
  prior_institution: string | null
  highest_degree: string | null
  orcid: string | null
  google_scholar: string | null
  software_other: string | null
  photo_path: string | null
  id_card_path: string | null
  safety_accepted: boolean
  data_policy_accepted: boolean
  email_otp_hash: string | null
  email_otp_expires_at: string | null
  /** Failed verification attempts for the current code; reset on issue. */
  email_otp_attempts: number
  email_verified_at: string | null
  guide_token: string | null
  /** Last instant the emailed guide link may be used (0065). */
  guide_token_expires_at: string | null
  guide_approved_at: string | null
  guide_note: string | null
  office_decision: 'approved' | 'rejected' | null
  office_note: string | null
  decided_by: string | null
  decided_at: string | null
  created_user_id: string | null
  provisioning_status: 'none' | 'pending' | 'scripted' | 'applied' | 'failed'
  approval_claim_at: string | null
  approval_claim_by: string | null
  created_at: string
  updated_at: string
}

export type ScholarCommitteeRow = {
  id: string
  scholar_id: string
  kind: 'dc' | 'apc'
  status: 'active' | 'closed'
  created_by: string | null
  created_at: string
  updated_at: string
}

export type ScholarCommitteeMemberRow = {
  id: string
  committee_id: string
  user_id: string | null
  external_name: string | null
  external_email: string | null
  external_affiliation: string | null
  external_title: string | null
  member_role: 'chair' | 'member' | 'co_guide' | 'guide'
  access_token: string | null
  token_expires_at: string | null
  added_by: string | null
  created_at: string
}

export type ProgressReportStatus = 'submitted' | 'approved' | 'returned'

/** Committee disposition recorded against a report (0044). */
export type ReviewOutcome =
  'accepted' | 'minor_revision' | 'major_revision' | 'rejected' | 'deferred'

export type ScholarProgressReportRow = {
  id: string
  scholar_id: string
  period_label: string
  period_start: string | null
  period_end: string | null
  summary: string
  file_path: string | null
  status: ProgressReportStatus
  guide_id: string | null
  guide_note: string | null
  approved_at: string | null
  /** `public.review_cycles` this report answers (0044). */
  review_cycle_id: string | null
  /** `public.scholar_committees` that reviewed the report (0044). */
  committee_id: string | null
  review_outcome: ReviewOutcome | null
  /** The member who last decided, not the assigned guide (0055). */
  decided_by: string | null
  decided_at: string | null
  returned_at: string | null
  resubmitted_at: string | null
  /** Correction round: 1 on first submission, +1 on every resubmission (0055). */
  attempt: number
  created_at: string
  updated_at: string
}

/** `public.progress_report_decisions` — append-only progress decision trail (0055). */
export type ProgressReportDecisionRow = {
  id: string
  report_id: string
  actor_id: string
  decision: 'approved' | 'returned'
  note: string | null
  attempt: number
  decided_at: string
}

export type TaGuideHistoryRow = {
  id: string
  scholar_id: string
  ta_guide_id: string
  effective_from: string
  effective_to: string | null
  changed_by: string | null
  reason: string | null
  created_at: string
}

/** `public.ta_incharge_assignments` — the TA incharge seat (0044). */
export type TaInchargeAssignmentRow = {
  id: string
  holder_id: string
  starts_on: string
  ends_on: string | null
  created_by: string | null
  notes: string | null
  created_at: string
  updated_at: string
}

export type TaDutyType = 'semester' | 'event'
export type TaDutyStatus = 'proposed' | 'approved' | 'completed' | 'cancelled'

/** `public.ta_duties` — one allocated TA duty (0044). */
export type TaDutyRow = {
  id: string
  scholar_id: string
  guide_id: string | null
  /** The `ta_incharge_assignments` row the duty was approved under. */
  incharge_id: string | null
  duty_type: TaDutyType
  title: string
  event_id: string | null
  starts_on: string
  ends_on: string
  hours: number
  status: TaDutyStatus
  approved_by: string | null
  approved_at: string | null
  notes: string | null
  created_by: string | null
  created_at: string
  updated_at: string
}

// =============================================================================
//  SUBMISSION WINDOWS (0044)
// =============================================================================

export type WindowScopeType = 'individual' | 'group' | 'org'
export type FreezeModule = 'leave' | 'claims' | 'reports'

/** `public.freeze_windows` — a per-person, per-group or org-wide freeze. */
export type FreezeWindowRow = {
  id: string
  scope_type: WindowScopeType
  /** profiles.id, prof_groups.id, or NULL for the org. Polymorphic by design. */
  scope_id: string | null
  module: FreezeModule
  starts_at: string
  ends_at: string
  grace_until: string | null
  frozen_at: string | null
  active: boolean
  created_by: string | null
  notes: string | null
  created_at: string
  updated_at: string
}

/** `public.claim_cycles` — the yearly contingency-claim submission window. */
export type ClaimCycleRow = {
  id: string
  year: number
  opens_on: string
  closes_on: string
  grace_until: string | null
  frozen_at: string | null
  scope_type: WindowScopeType
  scope_id: string | null
  created_by: string | null
  created_at: string
  updated_at: string
}

export type ReviewCycleKind = 'dc' | 'apc'

/** `public.review_cycles` — the DC / APC report window. */
export type ReviewCycleRow = {
  id: string
  org_id: string
  year: number
  kind: ReviewCycleKind
  opens_on: string
  closes_on: string
  grace_until: string | null
  frozen_at: string | null
  created_by: string | null
  created_at: string
  updated_at: string
}

export type ServerProvisioningRow = {
  id: string
  user_id: string
  application_id: string | null
  linux_username: string
  ssh_public_key: string | null
  compute_tier: 'cpu' | 'gpu' | 'high_memory' | null
  requested_resources: string[]
  tools: string[]
  status: 'pending' | 'scripted' | 'applied' | 'failed'
  script: string | null
  applied_by: string | null
  applied_at: string | null
  notes: string | null
  created_at: string
  updated_at: string
}

export type OfficeRequestRow = {
  id: string
  ref: string | null
  title: string
  description: string
  category: 'arrangement' | 'procurement' | 'maintenance' | 'it' | 'other'
  requested_by: string
  needed_by: string | null
  estimated_cost: number | null
  currency: string
  justification: string | null
  status: 'open' | 'under_review' | 'approved' | 'rejected' | 'fulfilled' | 'cancelled'
  office_note: string | null
  decided_by: string | null
  decided_at: string | null
  created_at: string
  updated_at: string
}

export type OfficeRequestSupporterRow = {
  id: string
  request_id: string
  user_id: string
  comment: string | null
  created_at: string
}

export type BugReportRow = {
  id: string
  ref: string | null
  title: string
  description: string
  category: 'bug' | 'feature' | 'performance' | 'access' | 'other'
  severity: 'low' | 'normal' | 'high' | 'critical'
  page_url: string | null
  browser_info: string | null
  status: 'open' | 'triaged' | 'in_progress' | 'resolved' | 'closed'
  created_by: string
  assigned_to: string | null
  resolution_note: string | null
  resolved_at: string | null
  created_at: string
  updated_at: string
}

export type MeetingStatus = 'scheduled' | 'cancelled' | 'completed'
export type MeetingResponse = 'pending' | 'accepted' | 'declined' | 'tentative'

/** `public.meetings` */
export type MeetingRow = {
  id: string
  ref: string | null
  org_id: string | null
  title: string
  agenda: string | null
  room_id: string | null
  join_url: string | null
  starts_at: string
  ends_at: string
  status: MeetingStatus
  called_by: string
  scanner_id: string | null
  room_booking_id: string | null
  created_at: string
  updated_at: string
}

/** `public.org_units_public` — cross-org display fields, never a mailbox (0081). */
export type OrgUnitPublicRow = {
  id: string
  code: string
  name: string
  kind: OrgKind
  logo_path: string | null
}

/** `public.hall_booking_directory` — safe schedule projection (no purpose/note). */
export type HallBookingDirectoryRow = {
  id: string
  ref: string | null
  room_id: string
  requested_by: string
  title: string
  starts_at: string
  ends_at: string
  status: HallBookingStatus
  created_at: string
}

/** `public.meeting_invitees` */
export type MeetingInviteeRow = {
  id: string
  meeting_id: string
  user_id: string
  response: MeetingResponse
  responded_at: string | null
  qr_token: string
  attended_at: string | null
  attended_by: string | null
  created_at: string
}

/** `public.directory` — directory-safe profile fields. */
export type DirectoryRow = {
  id: string
  email: string
  full_name: string
  display_name: string | null
  role_title: string | null
  department: string | null
  avatar_path: string | null
}

// =============================================================================
//  DATABASE
// =============================================================================

export type Database = {
  public: {
    Tables: {
      profiles: {
        Row: ProfileRow
        Insert: InsertShape<ProfileRow, 'id' | 'email' | 'full_name'>
        Update: Partial<ProfileRow>
        Relationships: []
      }
      org_units: {
        Row: OrgUnitRow
        Insert: InsertShape<OrgUnitRow, 'code' | 'name' | 'kind'>
        Update: Partial<OrgUnitRow>
        Relationships: []
      }
      org_memberships: {
        Row: OrgMembershipRow
        Insert: InsertShape<OrgMembershipRow, 'org_id' | 'user_id' | 'member_type'>
        Update: Partial<OrgMembershipRow>
        Relationships: []
      }
      org_role_seats: {
        Row: OrgRoleSeatRow
        Insert: InsertShape<OrgRoleSeatRow, 'org_id' | 'role_key'>
        Update: Partial<OrgRoleSeatRow>
        Relationships: []
      }
      mtp_students: {
        Row: MtpStudentRow
        Insert: InsertShape<MtpStudentRow, 'student_id' | 'term' | 'title' | 'ends_on'>
        Update: Partial<MtpStudentRow>
        Relationships: []
      }
      internships: {
        Row: InternshipRow
        Insert: InsertShape<InternshipRow, 'person_id' | 'kind' | 'title' | 'starts_on'>
        Update: Partial<InternshipRow>
        Relationships: []
      }
      prof_groups: {
        Row: ProfGroupRow
        Insert: InsertShape<ProfGroupRow, 'name' | 'advisor_id'>
        Update: Partial<ProfGroupRow>
        Relationships: []
      }
      roles: {
        Row: RoleRow
        Insert: InsertShape<RoleRow, 'key' | 'label' | 'rank'>
        Update: Partial<RoleRow>
        Relationships: []
      }
      user_roles: {
        Row: UserRoleRow
        Insert: InsertShape<UserRoleRow, 'user_id' | 'role_key'>
        Update: Partial<UserRoleRow>
        Relationships: []
      }
      advisor_assignments: {
        Row: AdvisorAssignmentRow
        Insert: InsertShape<AdvisorAssignmentRow, 'student_id' | 'advisor_id'>
        Update: Partial<AdvisorAssignmentRow>
        Relationships: []
      }
      invitations: {
        Row: InvitationRow
        Insert: InsertShape<
          InvitationRow,
          'email' | 'role_key' | 'token_hash' | 'invited_by' | 'expires_at'
        >
        Update: Partial<InvitationRow>
        Relationships: []
      }
      auth_events: {
        Row: AuthEventRow
        Insert: InsertShape<AuthEventRow, 'event'>
        Update: Partial<AuthEventRow>
        Relationships: []
      }
      consent_records: {
        Row: ConsentRecordRow
        Insert: InsertShape<ConsentRecordRow, 'user_id' | 'version'>
        Update: Partial<ConsentRecordRow>
        Relationships: []
      }
      leave_types: {
        Row: LeaveTypeRow
        Insert: InsertShape<LeaveTypeRow, 'key' | 'label'>
        Update: Partial<LeaveTypeRow>
        Relationships: []
      }
      leave_balances: {
        Row: LeaveBalanceRow
        Insert: InsertShape<LeaveBalanceRow, 'user_id' | 'academic_year'>
        Update: Partial<LeaveBalanceRow>
        Relationships: []
      }
      leave_requests: {
        Row: LeaveRequestRow
        Insert: InsertShape<
          LeaveRequestRow,
          'applicant_id' | 'leave_type' | 'starts_on' | 'ends_on' | 'reason'
        >
        Update: Partial<LeaveRequestRow>
        Relationships: []
      }
      leave_approvals: {
        Row: LeaveApprovalRow
        // signature_hash is trigger-computed.
        Insert: InsertShape<
          LeaveApprovalRow,
          'request_id' | 'stage' | 'approver_id' | 'decision'
        >
        Update: Partial<LeaveApprovalRow>
        Relationships: []
      }
      leave_comments: {
        Row: LeaveCommentRow
        Insert: InsertShape<LeaveCommentRow, 'request_id' | 'author_id' | 'body'>
        Update: Partial<LeaveCommentRow>
        Relationships: []
      }
      leave_delegations: {
        Row: LeaveDelegationRow
        Insert: InsertShape<LeaveDelegationRow, 'delegator_id' | 'delegate_id'>
        Update: Partial<LeaveDelegationRow>
        Relationships: []
      }
      leave_attachments: {
        Row: LeaveAttachmentRow
        Insert: InsertShape<
          LeaveAttachmentRow,
          | 'request_id'
          | 'storage_path'
          | 'file_name'
          | 'mime_type'
          | 'size_bytes'
          | 'sha256'
          | 'uploaded_by'
        >
        Update: Partial<LeaveAttachmentRow>
        Relationships: []
      }
      email_threads: {
        Row: EmailThreadRow
        Insert: InsertShape<EmailThreadRow, never>
        Update: Partial<EmailThreadRow>
        Relationships: []
      }
      email_messages: {
        Row: EmailMessageRow
        // hash is trigger-computed.
        Insert: InsertShape<EmailMessageRow, 'direction' | 'message_id' | 'from_email'>
        Update: Partial<EmailMessageRow>
        Relationships: []
      }
      email_attachments: {
        Row: EmailAttachmentRow
        Insert: InsertShape<
          EmailAttachmentRow,
          | 'message_id'
          | 'file_name'
          | 'mime_type'
          | 'size_bytes'
          | 'storage_path'
          | 'sha256'
        >
        Update: Partial<EmailAttachmentRow>
        Relationships: []
      }
      email_action_tokens: {
        Row: EmailActionTokenRow
        Insert: InsertShape<
          EmailActionTokenRow,
          'nonce' | 'request_id' | 'stage' | 'approver_id' | 'decision' | 'expires_at'
        >
        Update: Partial<EmailActionTokenRow>
        Relationships: []
      }
      email_triage: {
        Row: EmailTriageRow
        Insert: InsertShape<EmailTriageRow, 'message_id' | 'reason'>
        Update: Partial<EmailTriageRow>
        Relationships: []
      }
      email_suppressions: {
        Row: EmailSuppressionRow
        Insert: InsertShape<EmailSuppressionRow, 'email' | 'reason'>
        Update: Partial<EmailSuppressionRow>
        Relationships: []
      }
      email_outbox: {
        Row: EmailOutboxRow
        Insert: InsertShape<EmailOutboxRow, 'template' | 'to_email' | 'subject'>
        Update: Partial<EmailOutboxRow>
        Relationships: []
      }
      email_events: {
        Row: EmailEventRow
        Insert: InsertShape<EmailEventRow, 'to_email' | 'event'>
        Update: Partial<EmailEventRow>
        Relationships: []
      }
      email_unsubscribes: {
        Row: EmailUnsubscribeRow
        Insert: InsertShape<EmailUnsubscribeRow, 'email'>
        Update: Partial<EmailUnsubscribeRow>
        Relationships: []
      }
      events: {
        Row: EventRow
        Insert: InsertShape<EventRow, 'slug' | 'title' | 'starts_at' | 'created_by'>
        Update: Partial<EventRow>
        Relationships: []
      }
      event_occurrences: {
        Row: EventOccurrenceRow
        Insert: InsertShape<EventOccurrenceRow, 'event_id' | 'starts_at'>
        Update: Partial<EventOccurrenceRow>
        Relationships: []
      }
      event_speakers: {
        Row: EventSpeakerRow
        Insert: InsertShape<EventSpeakerRow, 'event_id' | 'name'>
        Update: Partial<EventSpeakerRow>
        Relationships: []
      }
      event_registrations: {
        Row: EventRegistrationRow
        Insert: InsertShape<EventRegistrationRow, 'event_id'>
        Update: Partial<EventRegistrationRow>
        Relationships: []
      }
      calendar_subscriptions: {
        Row: CalendarSubscriptionRow
        Insert: InsertShape<CalendarSubscriptionRow, 'user_id' | 'token_hash'>
        Update: Partial<CalendarSubscriptionRow>
        Relationships: []
      }
      event_reminders: {
        Row: EventReminderRow
        Insert: InsertShape<EventReminderRow, 'event_id' | 'offset_minutes'>
        Update: Partial<EventReminderRow>
        Relationships: []
      }
      conference_requests: {
        Row: ConferenceRequestRow
        Insert: InsertShape<
          ConferenceRequestRow,
          'applicant_id' | 'conference_name' | 'starts_on' | 'ends_on'
        >
        Update: Partial<ConferenceRequestRow>
        Relationships: []
      }
      conference_approvals: {
        Row: ConferenceApprovalRow
        Insert: InsertShape<
          ConferenceApprovalRow,
          'request_id' | 'stage' | 'approver_id' | 'decision'
        >
        Update: Partial<ConferenceApprovalRow>
        Relationships: []
      }
      conference_budget_lines: {
        Row: ConferenceBudgetLineRow
        Insert: InsertShape<ConferenceBudgetLineRow, 'request_id' | 'category' | 'amount'>
        Update: Partial<ConferenceBudgetLineRow>
        Relationships: []
      }
      travel_itineraries: {
        Row: TravelItineraryRow
        Insert: InsertShape<TravelItineraryRow, 'request_id'>
        Update: Partial<TravelItineraryRow>
        Relationships: []
      }
      reimbursements: {
        Row: ReimbursementRow
        Insert: InsertShape<
          ReimbursementRow,
          'request_id' | 'claimant_id' | 'claimed_amount'
        >
        Update: Partial<ReimbursementRow>
        Relationships: []
      }
      announcements: {
        Row: AnnouncementRow
        Insert: InsertShape<AnnouncementRow, 'title' | 'body_md' | 'created_by'>
        Update: Partial<AnnouncementRow>
        Relationships: []
      }
      announcement_targets: {
        Row: AnnouncementTargetRow
        Insert: InsertShape<AnnouncementTargetRow, 'announcement_id' | 'target_type'>
        Update: Partial<AnnouncementTargetRow>
        Relationships: []
      }
      announcement_reads: {
        Row: AnnouncementReadRow
        Insert: InsertShape<AnnouncementReadRow, 'announcement_id' | 'user_id'>
        Update: Partial<AnnouncementReadRow>
        Relationships: []
      }
      notifications: {
        Row: NotificationRow
        Insert: InsertShape<NotificationRow, 'user_id' | 'title'>
        Update: Partial<NotificationRow>
        Relationships: []
      }
      notification_preferences: {
        Row: NotificationPreferenceRow
        Insert: InsertShape<NotificationPreferenceRow, 'user_id' | 'category'>
        Update: Partial<NotificationPreferenceRow>
        Relationships: []
      }
      notification_digest_queue: {
        Row: NotificationDigestQueueRow
        Insert: InsertShape<NotificationDigestQueueRow, 'user_id' | 'event_key'>
        Update: Partial<NotificationDigestQueueRow>
        Relationships: []
      }
      digest_preferences: {
        Row: DigestPreferenceRow
        Insert: InsertShape<DigestPreferenceRow, 'user_id'>
        Update: Partial<DigestPreferenceRow>
        Relationships: []
      }
      digests: {
        Row: DigestRow
        Insert: InsertShape<DigestRow, 'period_start' | 'period_end'>
        Update: Partial<DigestRow>
        Relationships: []
      }
      projects: {
        Row: ProjectRow
        Insert: InsertShape<ProjectRow, 'code' | 'title'>
        Update: Partial<ProjectRow>
        Relationships: []
      }
      project_members: {
        Row: ProjectMemberRow
        Insert: InsertShape<ProjectMemberRow, 'project_id' | 'user_id'>
        Update: Partial<ProjectMemberRow>
        Relationships: []
      }
      audit_log: {
        Row: AuditLogRow
        // hash/prev_hash are trigger-computed.
        Insert: InsertShape<AuditLogRow, 'action' | 'entity_type'>
        Update: Partial<AuditLogRow>
        Relationships: []
      }
      app_settings: {
        Row: AppSettingRow
        Insert: InsertShape<AppSettingRow, 'key' | 'value'>
        Update: Partial<AppSettingRow>
        Relationships: []
      }
      feature_flags: {
        Row: FeatureFlagRow
        Insert: InsertShape<FeatureFlagRow, 'key'>
        Update: Partial<FeatureFlagRow>
        Relationships: []
      }
      job_runs: {
        Row: JobRunRow
        Insert: InsertShape<JobRunRow, 'job'>
        Update: Partial<JobRunRow>
        Relationships: []
      }
      ref_counters: {
        Row: RefCounterRow
        Insert: InsertShape<RefCounterRow, 'prefix' | 'year'>
        Update: Partial<RefCounterRow>
        Relationships: []
      }
      rate_limits: {
        Row: RateLimitRow
        Insert: InsertShape<
          RateLimitRow,
          'bucket' | 'key_hash' | 'window_start' | 'expires_at'
        >
        Update: Partial<RateLimitRow>
        Relationships: []
      }
      push_subscriptions: {
        Row: PushSubscriptionRecord
        Insert: InsertShape<
          PushSubscriptionRecord,
          'user_id' | 'endpoint' | 'p256dh' | 'auth'
        >
        Update: Partial<PushSubscriptionRecord>
        Relationships: []
      }
      claims: {
        Row: ClaimRow
        Insert: InsertShape<
          ClaimRow,
          'claimant_id' | 'title' | 'incurred_on' | 'raised_by' | 'on_behalf_of'
        >
        Update: Partial<ClaimRow>
        Relationships: []
      }
      claim_items: {
        Row: ClaimItemRow
        Insert: InsertShape<ClaimItemRow, 'claim_id' | 'description' | 'amount'>
        Update: Partial<ClaimItemRow>
        Relationships: []
      }
      claim_approvals: {
        Row: ClaimApprovalRow
        Insert: InsertShape<
          ClaimApprovalRow,
          'claim_id' | 'stage' | 'approver_id' | 'decision'
        >
        Update: Partial<ClaimApprovalRow>
        Relationships: []
      }
      rooms: {
        Row: RoomRow
        Insert: InsertShape<RoomRow, 'name'>
        Update: Partial<RoomRow>
        Relationships: []
      }
      room_blocks: {
        Row: RoomBlockRow
        Insert: InsertShape<
          RoomBlockRow,
          'room_id' | 'starts_at' | 'ends_at' | 'reason' | 'created_by'
        >
        Update: Partial<RoomBlockRow>
        Relationships: []
      }
      hall_bookings: {
        Row: HallBookingRow
        Insert: InsertShape<
          HallBookingRow,
          'room_id' | 'requested_by' | 'title' | 'starts_at' | 'ends_at'
        >
        Update: Partial<HallBookingRow>
        Relationships: []
      }
      meetings: {
        Row: MeetingRow
        Insert: InsertShape<MeetingRow, 'title' | 'starts_at' | 'ends_at' | 'called_by'>
        Update: Partial<MeetingRow>
        Relationships: []
      }
      meeting_invitees: {
        Row: MeetingInviteeRow
        Insert: InsertShape<MeetingInviteeRow, 'meeting_id' | 'user_id'>
        Update: Partial<MeetingInviteeRow>
        Relationships: []
      }
      tickets: {
        Row: TicketRow
        Insert: InsertShape<
          TicketRow,
          'created_by' | 'category' | 'subject' | 'description'
        >
        Update: Partial<TicketRow>
        Relationships: []
      }
      ticket_comments: {
        Row: TicketCommentRow
        Insert: InsertShape<TicketCommentRow, 'ticket_id' | 'author_id' | 'body'>
        Update: Partial<TicketCommentRow>
        Relationships: []
      }
      booking_invites: {
        Row: BookingInviteRow
        Insert: InsertShape<
          BookingInviteRow,
          'booking_id' | 'guest_name' | 'guest_email' | 'invited_by'
        >
        Update: Partial<BookingInviteRow>
        Relationships: []
      }
      resources: {
        Row: ResourceRow
        Insert: InsertShape<ResourceRow, 'code' | 'name' | 'category' | 'created_by'>
        Update: Partial<ResourceRow>
        Relationships: []
      }
      resource_credentials: {
        Row: ResourceCredentialRow
        Insert: InsertShape<
          ResourceCredentialRow,
          'resource_id' | 'label'
        >
        Update: Partial<ResourceCredentialRow>
        Relationships: []
      }
      resource_requests: {
        Row: ResourceRequestRow
        Insert: InsertShape<
          ResourceRequestRow,
          'resource_id' | 'requester_id' | 'purpose' | 'starts_at' | 'ends_at'
        >
        Update: Partial<ResourceRequestRow>
        Relationships: []
      }
      compute_jobs: {
        Row: ComputeJobRow
        Insert: InsertShape<ComputeJobRow, 'submitted_by' | 'title' | 'command_summary'>
        Update: Partial<ComputeJobRow>
        Relationships: []
      }
      meeting_minutes: {
        Row: MeetingMinutesRow
        Insert: InsertShape<MeetingMinutesRow, 'submitted_by' | 'summary'>
        Update: Partial<MeetingMinutesRow>
        Relationships: []
      }
      academic_calendar_items: {
        Row: AcademicCalendarItemRow
        Insert: InsertShape<
          AcademicCalendarItemRow,
          'item_type' | 'title' | 'starts_on' | 'ends_on' | 'created_by'
        >
        Update: Partial<AcademicCalendarItemRow>
        Relationships: []
      }
      workspace_tasks: {
        Row: WorkspaceTaskRow
        Insert: InsertShape<WorkspaceTaskRow, 'title' | 'created_by'>
        Update: Partial<WorkspaceTaskRow>
        Relationships: []
      }
      chat_teams: {
        Row: ChatTeamRow
        Insert: InsertShape<ChatTeamRow, 'name'>
        Update: Partial<ChatTeamRow>
        Relationships: []
      }
      chat_team_members: {
        Row: ChatTeamMemberRow
        Insert: InsertShape<ChatTeamMemberRow, 'team_id' | 'user_id'>
        Update: Partial<ChatTeamMemberRow>
        Relationships: []
      }
      chat_channels: {
        Row: ChatChannelRow
        Insert: InsertShape<ChatChannelRow, never>
        Update: Partial<ChatChannelRow>
        Relationships: []
      }
      chat_channel_members: {
        Row: ChatChannelMemberRow
        Insert: InsertShape<ChatChannelMemberRow, 'channel_id' | 'user_id'>
        Update: Partial<ChatChannelMemberRow>
        Relationships: []
      }
      chat_messages: {
        Row: ChatMessageRow
        Insert: InsertShape<ChatMessageRow, 'channel_id' | 'sender_id' | 'body'>
        Update: Partial<ChatMessageRow>
        Relationships: []
      }
      chat_reactions: {
        Row: ChatReactionRow
        Insert: InsertShape<ChatReactionRow, 'message_id' | 'user_id' | 'emoji'>
        Update: Partial<ChatReactionRow>
        Relationships: []
      }
      chat_pins: {
        Row: ChatPinRow
        Insert: InsertShape<ChatPinRow, 'channel_id' | 'message_id'>
        Update: Partial<ChatPinRow>
        Relationships: []
      }
      chat_attachments: {
        Row: ChatAttachmentRow
        Insert: InsertShape<
          ChatAttachmentRow,
          'message_id' | 'storage_path' | 'file_name' | 'mime_type' | 'size_bytes' | 'uploaded_by'
        >
        Update: Partial<ChatAttachmentRow>
        Relationships: []
      }
      chat_mentions: {
        Row: ChatMentionRow
        Insert: InsertShape<ChatMentionRow, 'message_id' | 'user_id'>
        Update: Partial<ChatMentionRow>
        Relationships: []
      }
      chat_reports: {
        Row: ChatReportRow
        Insert: InsertShape<ChatReportRow, 'message_id' | 'reporter_id' | 'reason'>
        Update: Partial<ChatReportRow>
        Relationships: []
      }
      onboarding_applications: {
        Row: OnboardingApplicationRow
        Insert: InsertShape<
          OnboardingApplicationRow,
          'full_name' | 'institute_email' | 'personal_email' | 'phone' | 'role_key'
        >
        Update: Partial<OnboardingApplicationRow>
        Relationships: []
      }
      scholar_committees: {
        Row: ScholarCommitteeRow
        Insert: InsertShape<ScholarCommitteeRow, 'scholar_id' | 'kind'>
        Update: Partial<ScholarCommitteeRow>
        Relationships: []
      }
      scholar_committee_members: {
        Row: ScholarCommitteeMemberRow
        Insert: InsertShape<ScholarCommitteeMemberRow, 'committee_id'>
        Update: Partial<ScholarCommitteeMemberRow>
        Relationships: []
      }
      scholar_progress_reports: {
        Row: ScholarProgressReportRow
        Insert: InsertShape<
          ScholarProgressReportRow,
          'scholar_id' | 'period_label' | 'summary'
        >
        Update: Partial<ScholarProgressReportRow>
        Relationships: []
      }
      progress_report_decisions: {
        Row: ProgressReportDecisionRow
        Insert: InsertShape<
          ProgressReportDecisionRow,
          'report_id' | 'actor_id' | 'decision'
        >
        Update: Partial<ProgressReportDecisionRow>
        Relationships: []
      }
      ta_guide_history: {
        Row: TaGuideHistoryRow
        Insert: InsertShape<TaGuideHistoryRow, 'scholar_id' | 'ta_guide_id'>
        Update: Partial<TaGuideHistoryRow>
        Relationships: []
      }
      ta_incharge_assignments: {
        Row: TaInchargeAssignmentRow
        Insert: InsertShape<TaInchargeAssignmentRow, 'holder_id'>
        Update: Partial<TaInchargeAssignmentRow>
        Relationships: []
      }
      ta_duties: {
        Row: TaDutyRow
        Insert: InsertShape<
          TaDutyRow,
          'scholar_id' | 'duty_type' | 'title' | 'starts_on' | 'ends_on'
        >
        Update: Partial<TaDutyRow>
        Relationships: []
      }
      freeze_windows: {
        Row: FreezeWindowRow
        Insert: InsertShape<
          FreezeWindowRow,
          'scope_type' | 'module' | 'starts_at' | 'ends_at'
        >
        Update: Partial<FreezeWindowRow>
        Relationships: []
      }
      claim_cycles: {
        Row: ClaimCycleRow
        Insert: InsertShape<ClaimCycleRow, 'year' | 'opens_on' | 'closes_on'>
        Update: Partial<ClaimCycleRow>
        Relationships: []
      }
      review_cycles: {
        Row: ReviewCycleRow
        Insert: InsertShape<ReviewCycleRow, 'year' | 'kind' | 'opens_on' | 'closes_on'>
        Update: Partial<ReviewCycleRow>
        Relationships: []
      }
      server_provisioning: {
        Row: ServerProvisioningRow
        Insert: InsertShape<ServerProvisioningRow, 'user_id' | 'linux_username'>
        Update: Partial<ServerProvisioningRow>
        Relationships: []
      }
      office_requests: {
        Row: OfficeRequestRow
        Insert: InsertShape<OfficeRequestRow, 'title' | 'description' | 'requested_by'>
        Update: Partial<OfficeRequestRow>
        Relationships: []
      }
      office_request_supporters: {
        Row: OfficeRequestSupporterRow
        Insert: InsertShape<OfficeRequestSupporterRow, 'request_id' | 'user_id'>
        Update: Partial<OfficeRequestSupporterRow>
        Relationships: []
      }
      bug_reports: {
        Row: BugReportRow
        Insert: InsertShape<BugReportRow, 'title' | 'description' | 'created_by'>
        Update: Partial<BugReportRow>
        Relationships: []
      }
    }
    Views: {
      directory: {
        Row: DirectoryRow
        Relationships: []
      }
      hall_booking_directory: {
        Row: HallBookingDirectoryRow
        Relationships: []
      }
      org_units_public: {
        Row: OrgUnitPublicRow
        Relationships: []
      }
    }
    Functions: {
      assign_ta_guide: {
        Args: { p_scholar: string; p_guide: string; p_reason: string | null }
        Returns: string
      }
      can_manage_ta: {
        Args: Record<string, never>
        Returns: boolean
      }
      claim_window_open: {
        Args: { p_user?: string | null }
        Returns: boolean
      }
      /** 0080 wrapper over `app.chat_unread_count` for the nav badge. */
      chat_unread_count: {
        Args: { p_channel: string }
        Returns: number
      }
      cancel_meeting: {
        Args: { p_meeting_id: string }
        Returns: Json
      }
      update_meeting: {
        Args: {
          p_meeting_id: string
          p_title: string
          p_agenda: string | null
          p_starts_at: string
          p_ends_at: string
          p_room_id: string | null
          p_join_url: string | null
          p_invitees: string[]
        }
        Returns: Json
      }
      complete_meeting: {
        Args: { p_meeting_id: string }
        Returns: Json
      }
      complete_booking: {
        Args: { p_booking_id: string }
        Returns: Json
      }
      create_meeting: {
        Args: {
          p_title: string
          p_agenda: string | null
          p_starts_at: string
          p_ends_at: string
          p_room_id: string | null
          p_join_url: string | null
          p_invitees: string[]
        }
        Returns: Json
      }
      consume_rate_limit: {
        Args: {
          p_bucket: string
          p_key: string
          p_limit: number
          p_window_seconds: number
        }
        Returns: boolean
      }
      dashboard_summary: {
        Args: { p_user?: string | null }
        Returns: Json
      }
      /** 0056: releases abandoned applications; returns the row count. */
      expire_abandoned_onboarding: {
        Args: { p_older_than?: string }
        Returns: number
      }
      /** 0056: atomic failed-OTP counter; NULL when the code moved on. */
      register_onboarding_otp_attempt: {
        Args: { p_id: string; p_hash: string }
        Returns: number | null
      }
      is_frozen: {
        Args: { p_module: string; p_user?: string | null }
        Returns: boolean
      }
      is_project_lead_of: {
        Args: { p_lead: string; p_member: string }
        Returns: boolean
      }
      is_ta_incharge: {
        Args: { p_user?: string | null }
        Returns: boolean
      }
      leave_authority_route: {
        Args: { p_user: string }
        Returns: string
      }
      can_decide_leave: {
        Args: { p_request: string; p_actor?: string | null }
        Returns: boolean
      }
      leave_routes_for: {
        Args: { p_users: string[] }
        Returns: Json
      }
      submit_leave: {
        Args: {
          p_request: string
          p_starts_on?: string | null
          p_ends_on?: string | null
          p_reason?: string | null
        }
        Returns: Json
      }
      decide_leave: {
        Args: {
          p_request: string
          p_decision: string
          p_comments?: string
          p_source?: string
          p_actor?: string | null
          p_ip_hash?: string | null
          p_ua_hash?: string | null
          p_nonce?: string | null
        }
        Returns: Json
      }
      withdraw_leave: {
        Args: { p_request: string; p_reason: string }
        Returns: Json
      }
      apply_leave_exemption: {
        Args: { p_request: string; p_exempt_days: number }
        Returns: Json
      }
      record_leave_concurrence: {
        Args: {
          p_request: string
          p_kind?: string
          p_decision?: string
          p_comments?: string
        }
        Returns: Json
      }
      leave_concurrences_for: {
        Args: { p_request: string }
        Returns: Json
      }
      assign_ta_incharge: {
        Args: {
          p_holder: string
          p_starts_on?: string | null
          p_notes?: string | null
        }
        Returns: string
      }
      leave_balance_for: {
        Args: { p_user?: string | null; p_year?: string | null }
        Returns: Json
      }
      leave_applicant_is_faculty: {
        Args: { p_user: string }
        Returns: boolean
      }
      leave_faculty_ids: {
        Args: { p_users: string[] }
        Returns: string[]
      }
      project_lead_for: {
        Args: { p_member: string }
        Returns: string | null
      }
      /** 0054: audited, time-bounded break-glass for the platform role. */
      request_platform_break_glass: {
        Args: { p_reason: string; p_minutes?: number }
        Returns: string
      }
      /** 0066: ends the caller's live break-glass grant early. */
      end_platform_break_glass: {
        Args: Record<string, never>
        Returns: string | null
      }
      report_cycle_open: {
        Args: { p_scholar: string }
        Returns: boolean
      }
      review_window_open: {
        Args: { p_kind: string }
        Returns: boolean
      }
      set_account_status: {
        Args: {
          p_user: string
          p_status: ProfileStatus
          p_reason?: string | null
          p_expected_status?: ProfileStatus | null
        }
        Returns: ProfileStatus
      }
      /** 0066: activate/deactivate one organisation, with a reason and an audit row. */
      set_org_active: {
        Args: { p_org: string; p_active: boolean; p_reason: string }
        Returns: boolean
      }
      setup_org: {
        Args: {
          p_code: string
          p_name: string
          p_kind: string
          p_parent: string | null
          p_logo_path: string | null
          p_office_holder: string
          p_chair_holder: string
        }
        Returns: string
      }
      transfer_chair: {
        Args: { p_target: string; p_reason: string; p_org?: string | null }
        Returns: undefined
      }
      /** 0054: moves one office/chair seat and its legacy global marker. */
      transfer_org_seat: {
        Args: {
          p_org: string
          p_role: OrgSeatRole
          p_holder: string
          p_effective_on?: string
          p_reason?: string | null
        }
        Returns: string
      }
      verify_approval_chain: {
        Args: { p_request: string }
        Returns: { ok: boolean; broken_at: string | null }[]
      }
    }
    Enums: {
      profile_status: ProfileStatus
      leave_status: LeaveStatus
      claim_status: ClaimStatus
      leave_decision: LeaveDecision
      email_direction: EmailDirection
      email_triage_status: EmailTriageStatus
      outbox_status: OutboxStatus
    }
    CompositeTypes: Record<string, never>
  }
}

// =============================================================================
//  HELPERS
// =============================================================================

/** Row shape of any table: `Tables<'leave_requests'>`. */
export type Tables<T extends keyof Database['public']['Tables']> =
  Database['public']['Tables'][T]['Row']

/** Insert shape of any table. */
export type TablesInsert<T extends keyof Database['public']['Tables']> =
  Database['public']['Tables'][T]['Insert']

/** Update shape of any table. */
export type TablesUpdate<T extends keyof Database['public']['Tables']> =
  Database['public']['Tables'][T]['Update']

/** Row shape of any view: `Views<'directory'>`. */
export type Views<T extends keyof Database['public']['Views']> =
  Database['public']['Views'][T]['Row']

/** The RPC map, for typing wrappers by hand. */
export type Functions = Database['public']['Functions']

export type DashboardSummary = {
  user_id: string
  academic_year: string
  roles: RoleKey[]
  rank: number
  balance: LeaveBalanceSummary
  open_own_requests: number
  pending_approvals: number
  upcoming_events: number
  unread_notifications: number
  generated_at: string
}

/** Shape returned by `leave_balance_for()` (and nested in the dashboard). */
export type LeaveBalanceSummary = {
  user_id: string
  academic_year: string
  entitled_days: number
  used_days: number
  pending_days: number
  carry_forward_days: number
  available_days: number
  had_record: boolean
}
