-- =============================================================================
--  CQST Portal - 0065_onboarding_completion.sql
--
--  Closes the remaining audit-04 edges that need the database to be the
--  authority, not only a server action:
--
--  1. Office-created accounts could exist with a profile and a role but no
--     `org_memberships` row (M5). New accounts now get one with the profile;
--     this migration backfills the accounts created before that fix, so the
--     legacy home-org fallback is no longer what makes them usable.
--
--  2. Guide tokens had no expiry and were never cleared (M7/M3). A forwarded
--     mail stayed a permanent read of the applicant's name, photo, position and
--     dates, and the office had no way to re-issue a lost invitation.
--     `guide_token_expires_at` gives every link a 30-day window; the decision
--     actions clear both fields, and the office resend action re-mints them.
--
--  3. An assignment truncated the person's whole org membership (M1/M2). The
--     0049 trigger set `effective_to` from the one row that changed, so an
--     internal internship on a PhD student ended their CQST membership, and
--     ending one of two assignments closed the membership while the other was
--     still live. The trigger now leaves a programme member alone and otherwise
--     recomputes the window from *every* live MTP/internship.
--
--  4. Postdoc/project-staff tenure was collected and displayed but never
--     enforced (audit 04 §2.9). `app.has_active_student_access()` now treats a
--     recorded past `profiles.tenure_end` as the end of that appointment, unless
--     the person also holds a live programme/staff role.
--
--  Forward-only; run after 0056 (onboarding guard) and 0059 (current head).
-- =============================================================================

set search_path = public, extensions, pg_temp;

-- =============================================================================
--  1. OFFICE-CREATED ACCOUNTS GET THE MEMBERSHIP THEY WERE MISSING (M5)
-- =============================================================================
-- `createAccount` now writes the membership with the profile, but accounts
-- created before that fix have a profile and a role and no membership at all.
-- The legacy home-org fallback made them look usable while `/admin/onboarding`
-- and `/admin/students` refused every write (their old gate required
-- `orgId = null`, which never happened). Backfill one active membership from
-- the profile home org, or CQST when it is unset. A platform super_admin with
-- no org stays outside the org plane.
insert into public.org_memberships (
  org_id, user_id, member_type, is_primary, status, effective_from
)
select
  coalesce(p.org_id, app.default_org_id()),
  p.id,
  case
    when exists (
      select 1 from public.user_roles ur
      where ur.user_id = p.id
        and ur.role_key in ('prof', 'chair')
        and (ur.expires_at is null or ur.expires_at > now())
    ) then 'faculty'
    when exists (
      select 1 from public.user_roles ur
      where ur.user_id = p.id
        and ur.role_key = 'project_staff'
        and (ur.expires_at is null or ur.expires_at > now())
    ) then 'project_staff'
    when exists (
      select 1 from public.user_roles ur
      where ur.user_id = p.id
        and ur.role_key in ('office', 'resources_manager')
        and (ur.expires_at is null or ur.expires_at > now())
    ) then 'staff'
    when exists (
      select 1 from public.user_roles ur
      where ur.user_id = p.id
        and ur.role_key = 'intern'
        and (ur.expires_at is null or ur.expires_at > now())
    ) then 'intern'
    else 'scholar'
  end,
  not exists (
    select 1 from public.org_memberships m
    where m.user_id = p.id
      and m.is_primary
      and m.status = 'active'
      and m.effective_to is null
  ),
  'active',
  coalesce(p.joined_on, current_date)
from public.profiles p
where coalesce(p.org_id, app.default_org_id()) is not null
  and not exists (
    select 1 from public.org_memberships m
    where m.user_id = p.id
      and m.status = 'active'
  )
  and not exists (
    select 1 from public.user_roles ur
    where ur.user_id = p.id
      and ur.role_key = 'super_admin'
      and (ur.expires_at is null or ur.expires_at > now())
  )
on conflict do nothing;

-- =============================================================================
--  2. GUIDE TOKEN EXPIRY (M3/M7)
-- =============================================================================

alter table public.onboarding_applications
  add column if not exists guide_token_expires_at timestamptz;

comment on column public.onboarding_applications.guide_token_expires_at is
  'Last instant the emailed guide link may be used. Set with the token on verify/resend; cleared with the token on any decision. Mirrors GUIDE_TOKEN_TTL_MS in src/server/services/onboarding-admin-policy.ts.';

-- A decided or released row has no reason to keep the invitation material. The
-- public page refuses it by status, but the token should not outlive the
-- decision in the row either.
update public.onboarding_applications
   set guide_token = null,
       guide_token_expires_at = null
 where guide_token is not null
   and status in ('approved', 'rejected', 'withdrawn', 'expired');

-- Existing live invitations get a fresh window instead of staying valid for
-- ever. A token minted more than 30 days ago is deliberately left to expire,
-- which is the reason the office now has a resend action.
update public.onboarding_applications
   set guide_token_expires_at = now() + interval '30 days'
 where guide_token is not null
   and guide_token_expires_at is null
   and status = 'guide_pending';

-- The token is looked up on every public guide page render.
create index if not exists onboarding_guide_token_expires_idx
  on public.onboarding_applications (guide_token_expires_at)
  where guide_token is not null;

-- =============================================================================
--  3. THE GUARD ALSO FREEZES THE TOKEN EXPIRY (0056 extension)
-- =============================================================================
-- `guide_token_expires_at` belongs to the verification material an office user
-- has no business rewriting from a browser, exactly like `guide_token`. The
-- service role (submit/verify/guide/resend/approve) has no `auth.uid()` and
-- keeps its full write surface.
create or replace function app.guard_onboarding_columns()
returns trigger
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
begin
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
     or new.guide_token_expires_at is distinct from old.guide_token_expires_at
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
  'BEFORE UPDATE guard for onboarding_applications: documented forward transitions only, identity/verification columns (including the guide token and its expiry) frozen, no approval without an account, no decision against a live approval lease. Service-role writes are unrestricted.';

-- =============================================================================
--  4. RELEASING AN APPLICATION ALSO CLEARS THE INVITATION WINDOW
-- =============================================================================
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
         guide_token_expires_at = null,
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
  'Release abandoned applications as `expired` so the unique institute email index admits a new application. Clears the OTP and both guide-token fields. Minimum window: one day.';

-- =============================================================================
--  5. ASSIGNMENT-DRIVEN MEMBERSHIP WINDOW (M1/M2)
-- =============================================================================
-- The 0049 trigger wrote the end of the row that changed onto the whole
-- membership. Two failures followed:
--
--   * an internal internship on a PhD/project-staff member shortened a
--     programme membership that the assignment did not create;
--   * ending one of two live assignments closed the membership while the other
--     assignment was still live.
--
-- The rule is now: a person with a live programme/staff role owns their
-- membership window; otherwise the window is recomputed from *every* live MTP
-- and internship in the org. Ending the last assignment closes the membership
-- today; ending one of several leaves it at the latest remaining end, and an
-- open-ended remaining assignment keeps it open.
create or replace function app.sync_student_membership_end()
returns trigger
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_person uuid;
  v_live   bigint;
  v_open   boolean;
  v_end    date;
  v_start  date;
begin
  if tg_table_name = 'mtp_students' then
    v_person := new.student_id;
  else
    v_person := new.person_id;
  end if;

  -- Any live non-course role keeps the pre-0049 membership: an assignment is
  -- additive and must never shorten a scholar's or staff member's tenure.
  if exists (
    select 1
    from public.user_roles ur
    where ur.user_id = v_person
      and ur.role_key in (
        'super_admin', 'chair', 'prof', 'resources_manager', 'office',
        'phd', 'iphd', 'joint_phd', 'mtech', 'mtech_coursework',
        'postdoc', 'project_staff'
      )
      and (ur.expires_at is null or ur.expires_at > now())
  ) then
    return new;
  end if;

  select count(*), bool_or(x.ends_on is null), max(x.ends_on), min(x.starts_on)
    into v_live, v_open, v_end, v_start
  from (
    select m.starts_on, m.ends_on
    from public.mtp_students m
    where m.student_id = v_person
      and m.org_id = new.org_id
      and m.status = 'active'
      and m.ends_on >= current_date
    union all
    select i.starts_on, i.ends_on
    from public.internships i
    where i.person_id = v_person
      and i.org_id = new.org_id
      and i.status = 'active'
      and (i.ends_on is null or i.ends_on >= current_date)
  ) x;

  if coalesce(v_live, 0) = 0 then
    v_end := current_date;
  elsif v_open then
    v_end := null;
  end if;

  update public.org_memberships m
     set effective_to = v_end,
         effective_from = least(m.effective_from, coalesce(v_start, m.effective_from))
   where m.user_id = v_person
     and m.org_id = new.org_id
     and m.status = 'active';

  return new;
end;
$$;

comment on function app.sync_student_membership_end() is
  'Recomputes an org membership end from every live MTP/internship in the org. A person with a live programme/staff role is left untouched, so an internal internship never shortens a scholar membership. Never deletes an account or a role.';

-- =============================================================================
--  6. TENURE-BASED EXPIRY FOR POSTDOC / PROJECT STAFF (audit 04 §2.9)
-- =============================================================================
-- `profiles.tenure_end` is the recorded end of a postdoc or project-staff
-- appointment. While the grant row may still be live, a past tenure means the
-- appointment is over. A live programme/staff role still outranks it: a PhD who
-- also held a project-staff post is not locked out by the project end date.
create or replace function app.has_active_student_access(p_user uuid)
returns boolean
language sql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
  select case
    when p_user is null then false

    -- Every role outside the course-based set keeps the pre-0049 behaviour,
    -- except a tenure-bound role whose recorded appointment has ended.
    when exists (
      select 1
      from public.user_roles ur
      where ur.user_id = p_user
        and ur.role_key in (
          'super_admin', 'chair', 'prof', 'resources_manager', 'office',
          'phd', 'iphd', 'joint_phd', 'mtech', 'mtech_coursework',
          'postdoc', 'project_staff'
        )
        and (ur.expires_at is null or ur.expires_at > now())
    ) then (
      exists (
        select 1
        from public.user_roles ur
        where ur.user_id = p_user
          and ur.role_key in (
            'super_admin', 'chair', 'prof', 'resources_manager', 'office',
            'phd', 'iphd', 'joint_phd', 'mtech', 'mtech_coursework'
          )
          and (ur.expires_at is null or ur.expires_at > now())
      )
      or not exists (
        select 1
        from public.profiles p
        where p.id = p_user
          and p.tenure_end is not null
          and p.tenure_end < current_date
      )
    )

    -- B.Tech / M.Sc: a live MTP (or M.Sc project) or a live internship.
    when exists (
      select 1
      from public.user_roles ur
      where ur.user_id = p_user
        and ur.role_key in ('btech', 'msc')
        and (ur.expires_at is null or ur.expires_at > now())
    ) then (
      exists (
        select 1
        from public.mtp_students m
        where m.student_id = p_user
          and m.status = 'active'
          and m.starts_on <= current_date
          and m.ends_on >= current_date
      )
      or exists (
        select 1
        from public.internships i
        where i.person_id = p_user
          and i.status = 'active'
          and i.starts_on <= current_date
          and (i.ends_on is null or i.ends_on >= current_date)
      )
    )

    -- An intern exists only for the internship. The date check is the expiry:
    -- nothing is deleted when it ends.
    when exists (
      select 1
      from public.user_roles ur
      where ur.user_id = p_user
        and ur.role_key = 'intern'
        and (ur.expires_at is null or ur.expires_at > now())
    ) then exists (
      select 1
      from public.internships i
      where i.person_id = p_user
        and i.status = 'active'
        and i.starts_on <= current_date
        and (i.ends_on is null or i.ends_on >= current_date)
    )

    -- Course role expired or revoked and nothing replaced it: no access. A
    -- person with no grant at all is left to the profile-status gate, so a
    -- newly created account awaiting its first role is not locked out.
    when exists (
      select 1 from public.user_roles ur where ur.user_id = p_user
    ) then false

    else true
  end;
$$;

comment on function app.has_active_student_access(uuid) is
  'Portal boundary: btech/msc need a live MTP or internship, an intern needs a live internship, and a postdoc/project_staff with a recorded past tenure_end loses access unless another live programme/staff role keeps it. Mirrors resolveStudentAccess() in src/lib/access.ts.';

-- =============================================================================
--  7. VERIFY THE OBJECTS EXIST (fail the migration, not the action, on a typo)
-- =============================================================================
do $$
declare
  v_missing text[] := array[]::text[];
begin
  if not exists (
    select 1
    from information_schema.columns
    where table_schema = 'public'
      and table_name = 'onboarding_applications'
      and column_name = 'guide_token_expires_at'
  ) then
    v_missing := v_missing || 'onboarding_applications.guide_token_expires_at';
  end if;
  if to_regprocedure('app.guard_onboarding_columns()') is null then
    v_missing := v_missing || 'app.guard_onboarding_columns()';
  end if;
  if to_regprocedure('public.expire_abandoned_onboarding(interval)') is null then
    v_missing := v_missing || 'public.expire_abandoned_onboarding(interval)';
  end if;
  if to_regprocedure('app.sync_student_membership_end()') is null then
    v_missing := v_missing || 'app.sync_student_membership_end()';
  end if;
  if to_regprocedure('app.has_active_student_access(uuid)') is null then
    v_missing := v_missing || 'app.has_active_student_access(uuid)';
  end if;

  if array_length(v_missing, 1) is not null then
    raise exception '0065 did not create: %', array_to_string(v_missing, ', ');
  end if;
end $$;
