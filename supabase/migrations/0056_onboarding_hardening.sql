-- =============================================================================
--  CQST Portal - 0056_onboarding_hardening.sql
--
--  Onboarding's failure modes at the three points where a server action alone
--  cannot be the authority (docs/audit/04-onboarding-access.md H1/H2/H3/M4):
--
--  1. OTP attempts. `verifyOnboardingEmailAction` read the counter, added one
--     and wrote it back, guarded on an unchanged hash. N parallel guesses
--     therefore all read 0 and all wrote 1, so the five-guess budget was really
--     ~5 x N inside the 15-minute TTL. `app.register_onboarding_otp_attempt()`
--     does the increment in one UPDATE (`email_otp_attempts + 1`, guarded on
--     the hash the action compared) and returns the new value. Postgres
--     re-evaluates that predicate on the row-locked tuple, so concurrent
--     guesses consume the budget one at a time. Five wrong guesses still clear
--     the code, exactly as before.
--
--  2. Abandoned applications. No writer ever set `withdrawn` or `expired`, so a
--     dropped tab held the `onboarding_institute_email_idx` slot for ever and
--     the person could never apply again. `app.expire_abandoned_onboarding()`
--     is the documented cleanup path: the office console button wraps it, an
--     operator may call it from a nightly job or pg_cron, and the server action
--     releases a fresh duplicate submission in the same way. Releasing a row
--     moves it to `expired`, which the unique index excludes, and keeps the
--     row, its uploaded files and its audit trail.
--
--  3. State machine. `onboarding_write` (0045) is a plain UPDATE policy, so an
--     authenticated office/chair could PATCH `status='approved'`,
--     `office_decision`, `guide_approved_at` or `created_user_id` straight
--     through PostgREST and never pass guide review. `app.guard_onboarding_columns()`
--     allows only the documented forward transitions (the same matrix as
--     `onboardingTransitionAllowed()` in
--     `src/server/services/onboarding-admin-policy.ts`), freezes the identity
--     and verification columns, requires a `created_user_id` for `approved`
--     (only the approval action can set it), and refuses a decision while a
--     fresh approval lease is held. Service-role writes have no `auth.uid()`
--     and are untouched, so submit/verify/guide/approve keep working.
--
--  Forward-only; run after 0051 (flag lock) and 0052 (seat-aware helpers).
-- =============================================================================

set search_path = public, extensions, pg_temp;

-- =============================================================================
--  1. ATOMIC OTP ATTEMPT COUNTER (H1)
-- =============================================================================
-- The caller compares the presented code against `email_otp_hash` first and
-- passes that same hash here. A resend between the two calls replaces the hash,
-- so this update matches nothing and returns NULL: an attempt is never charged
-- to a code the applicant did not see.
--
-- The increment and the exhaustion clear are one statement on purpose. Five
-- wrong guesses leave `email_otp_attempts = 5` with the hash and expiry NULL,
-- which is the existing behaviour ("the code is burnt; request a new one").
create or replace function public.register_onboarding_otp_attempt(
  p_id uuid,
  p_hash text
)
returns integer
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_attempts integer;
begin
  if p_id is null or p_hash is null or p_hash = '' then
    return null;
  end if;

  update public.onboarding_applications a
     set email_otp_attempts = a.email_otp_attempts + 1,
         email_otp_hash = case
           when a.email_otp_attempts + 1 >= 5 then null
           else a.email_otp_hash
         end,
         email_otp_expires_at = case
           when a.email_otp_attempts + 1 >= 5 then null
           else a.email_otp_expires_at
         end
   where a.id = p_id
     and a.status = 'email_verification'
     and a.email_otp_hash is not null
     and a.email_otp_hash = p_hash
     and a.email_otp_attempts < 5
  returning a.email_otp_attempts into v_attempts;

  return v_attempts;
end;
$$;

comment on function public.register_onboarding_otp_attempt(uuid, text) is
  'Atomic failed-OTP counter for the public verify action. Increments in one UPDATE and returns the new value (NULL when the code moved on); five failures clear the hash. Mirrors MAX_OTP_ATTEMPTS in src/server/actions/onboarding.ts.';

revoke all on function public.register_onboarding_otp_attempt(uuid, text)
  from public, anon, authenticated;
grant execute on function public.register_onboarding_otp_attempt(uuid, text)
  to service_role;

-- =============================================================================
--  2. ABANDONED APPLICATION CLEANUP (H2)
-- =============================================================================
-- Every pre-decision status except `withdrawn` blocks the unique institute
-- email index, so an application nobody finished is a permanent lock on that
-- address. This is the release path: the row becomes `expired` (excluded by
-- `onboarding_institute_email_idx`), the OTP and guide token are cleared, and
-- nothing is deleted.
--
-- A live approval lease protects a row in flight; a stale lease does not. The
-- one-day floor stops a mistyped interval from emptying the intake queue.
create or replace function public.expire_abandoned_onboarding(
  p_older_than interval default '30 days'
)
returns integer
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_older_than interval := coalesce(p_older_than, interval '30 days');
  v_count integer;
begin
  if v_older_than < interval '1 day' then
    raise exception 'Abandoned onboarding may only be released after at least one day'
      using errcode = '22023';
  end if;

  update public.onboarding_applications a
     set status = 'expired',
         email_otp_hash = null,
         email_otp_expires_at = null,
         guide_token = null,
         office_note = coalesce(
           a.office_note,
           'Expired automatically: no verification or office decision within the retention window.'
         )
   where a.status in ('draft', 'email_verification', 'guide_pending', 'office_review')
     and a.office_decision is null
     and a.created_at < now() - v_older_than
     and (a.approval_claim_at is null or a.approval_claim_at < now() - v_older_than);

  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

comment on function public.expire_abandoned_onboarding(interval) is
  'Release abandoned applications as `expired` so the unique institute email index admits a new application. Called by the office console (expireAbandonedApplicationsAction) and safe for a nightly job. Minimum window: one day.';

revoke all on function public.expire_abandoned_onboarding(interval)
  from public, anon, authenticated;
grant execute on function public.expire_abandoned_onboarding(interval)
  to service_role;

-- =============================================================================
--  3. ONBOARDING STATE MACHINE (M4)
-- =============================================================================
-- The transition matrix is the one in docs/features/onboarding-and-accounts.md
-- section 3 and in `onboardingTransitionAllowed()`:
--
--   draft              -> email_verification | withdrawn | expired
--   email_verification -> guide_pending | office_review | rejected | withdrawn | expired
--   guide_pending      -> office_review | rejected | withdrawn | expired
--   office_review      -> approved | rejected | withdrawn | expired
--
-- A same-status update is a note/flag edit and stays allowed. Frozen columns
-- are the ones an office user has no business rewriting from a browser: the
-- application identity, its routing, and everything the verify and guide steps
-- prove. `approved` additionally needs `created_user_id`, which only the
-- approval action (service role) can write, so a direct PATCH can no longer
-- fake an approval that never created an account.
create or replace function app.guard_onboarding_columns()
returns trigger
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
begin
  -- No JWT subject: the submit, verify, guide and approval actions run with the
  -- service role and must keep their full write surface.
  if v_uid is null then
    return new;
  end if;

  if new.ref is distinct from old.ref
     or new.institute_email is distinct from old.institute_email
     or new.role_key is distinct from old.role_key
     or new.org_id is distinct from old.org_id
     or new.guide_id is distinct from old.guide_id
     or new.co_guide_id is distinct from old.co_guide_id
     or new.ta_guide_id is distinct from old.ta_guide_id
     or new.email_otp_hash is distinct from old.email_otp_hash
     or new.email_otp_expires_at is distinct from old.email_otp_expires_at
     or new.email_otp_attempts is distinct from old.email_otp_attempts
     or new.email_verified_at is distinct from old.email_verified_at
     or new.guide_token is distinct from old.guide_token
     or new.guide_approved_at is distinct from old.guide_approved_at
     or new.guide_note is distinct from old.guide_note
     or new.created_user_id is distinct from old.created_user_id
     or new.created_at is distinct from old.created_at then
    raise exception 'Only the onboarding action may change the identity, routing or verification fields of an application'
      using errcode = '42501';
  end if;

  if new.status is distinct from old.status then
    if not (
      (old.status = 'draft'
        and new.status in ('email_verification', 'withdrawn', 'expired'))
      or (old.status = 'email_verification'
        and new.status in ('guide_pending', 'office_review', 'rejected', 'withdrawn', 'expired'))
      or (old.status = 'guide_pending'
        and new.status in ('office_review', 'rejected', 'withdrawn', 'expired'))
      or (old.status = 'office_review'
        and new.status in ('approved', 'rejected', 'withdrawn', 'expired'))
    ) then
      raise exception 'The application cannot move from % to %', old.status, new.status
        using errcode = '42501';
    end if;

    -- A live lease means an approval is mid-flight; that staffer owns the
    -- decision until it is finished or the fifteen minutes are up.
    if new.status in ('approved', 'rejected', 'withdrawn', 'expired')
       and old.status = 'office_review'
       and old.approval_claim_at is not null
       and old.approval_claim_at > now() - interval '15 minutes' then
      raise exception 'Another staff member is approving this application'
        using errcode = '40001';
    end if;
  end if;

  if new.office_decision is distinct from old.office_decision then
    if not (
      (new.status = 'approved' and new.office_decision = 'approved')
      or (new.status = 'rejected' and new.office_decision = 'rejected')
    ) then
      raise exception 'An office decision must match a final application status'
        using errcode = '42501';
    end if;
  end if;

  if old.status = 'office_review'
     and new.status = 'approved'
     and new.created_user_id is null then
    raise exception 'An application can only be approved through the approval action, which creates the account'
      using errcode = '42501';
  end if;

  return new;
end;
$$;

comment on function app.guard_onboarding_columns() is
  'BEFORE UPDATE guard for onboarding_applications: documented forward transitions only, identity/verification columns frozen, no approval without an account, no decision against a live approval lease. Service-role writes are unrestricted.';

drop trigger if exists onboarding_applications_guard on public.onboarding_applications;
create trigger onboarding_applications_guard
  before update on public.onboarding_applications
  for each row execute function app.guard_onboarding_columns();

-- The release/expire paths filter on status and age; the existing
-- `onboarding_status_idx (status, created_at desc)` already serves them, so no
-- new index is added here.

-- =============================================================================
--  4. RETENTION / CLEANUP NOTES (operator)
-- =============================================================================
-- The portal deliberately does not delete rows or uploaded files on its own.
-- The documented cleanup path is:
--
--   * an application that never finishes verification is released by the
--     submit action (the next submission from the same address) or by the
--     office console, which calls `expire_abandoned_onboarding()`;
--   * a nightly operator job can call
--     `select public.expire_abandoned_onboarding(interval '30 days');`
--     as the service role; it is idempotent and returns the row count;
--   * files under `documents/onboarding/<id>/*` are retained with the row: the
--     record is the index, and deleting files would make a mistaken release
--     unrecoverable. A retention sweep that removes the objects with the row
--     (Phase 6 of docs/REQUIREMENTS_CQST_NEXT.md) is out of scope for 0056.
comment on table public.onboarding_applications is
  'Public applications. Released/expired/rejected rows do not block the institute email index; expire_abandoned_onboarding() is the cleanup path and files are retained with the row.';

-- =============================================================================
--  5. VERIFY THE OBJECTS EXIST (fail the migration, not the action, on a typo)
-- =============================================================================
do $$
declare
  v_missing text[] := array[]::text[];
begin
  if to_regprocedure('public.register_onboarding_otp_attempt(uuid, text)') is null then
    v_missing := v_missing || 'public.register_onboarding_otp_attempt(uuid, text)';
  end if;
  if to_regprocedure('public.expire_abandoned_onboarding(interval)') is null then
    v_missing := v_missing || 'public.expire_abandoned_onboarding(interval)';
  end if;
  if to_regprocedure('app.guard_onboarding_columns()') is null then
    v_missing := v_missing || 'app.guard_onboarding_columns()';
  end if;
  if not exists (
    select 1
    from pg_trigger t
    join pg_class c on c.oid = t.tgrelid
    join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public'
      and c.relname = 'onboarding_applications'
      and t.tgname = 'onboarding_applications_guard'
      and not t.tgisinternal
  ) then
    v_missing := v_missing || 'trigger onboarding_applications_guard';
  end if;

  if array_length(v_missing, 1) is not null then
    raise exception '0056 did not create: %', array_to_string(v_missing, ', ');
  end if;
end $$;
