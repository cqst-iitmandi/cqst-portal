-- =============================================================================
--  CQST Portal - 0072_per_org_leave_notification_keys.sql
--
--  Multi-org: the two remaining person-level keys that made a second org share
--  the first org's ledger. 0060 rebuilt every other business key with `org_id`
--  first and documented these two as coordinated follow-ups
--  (docs/MULTI_ORG_SCHEMA.md §8, `0060:216` and `0060:249`).
--
--  What changes
--    1. `leave_balances` is keyed `(org_id, user_id, academic_year)`.
--       Old constraint: `leave_balances_user_id_academic_year_key`
--       `(user_id, academic_year)`, created inline by 0001.
--       New constraint: `leave_balances_org_user_year_key`.
--    2. `notifications` is keyed `(org_id, user_id, event_key)`.
--       Old constraint: `notifications_event_unique` `(user_id, event_key)`,
--       created by 0048.
--       New constraint: `notifications_org_event_unique`.
--    3. `app.sync_leave_balance()` writes and updates the balance of the
--       *request's* org and names the new conflict target. Without this the
--       trigger would fail at runtime the moment the old key disappears
--       ("there is no unique or exclusion constraint matching the ON CONFLICT
--       specification") and every leave submission would be refused.
--    4. `public.leave_balance_for()` reads the balance of the caller's active
--       org, so a dual-org member sees the two balances separately and never
--       another org's numbers.
--    5. `app.validate_leave_submission()` and `public.decide_leave()` scope
--       their quota read to the request's own org. They read the balance with
--       `select ... into`, which silently takes an arbitrary row when two
--       match, so the submission and the chair's final approval would
--       otherwise check the wrong quota.
--
--  Backfill
--    * `leave_balances.org_id` already exists (0060 backfilled it to CQST),
--      but a row created by an older replay can still be NULL. It is filled
--      from the leave request the balance was derived from, then from the
--      person's home org, then from `app.default_org_id()` (CQST), and only
--      then pinned `NOT NULL`.
--    * `notifications.org_id` already exists (0048). A NULL row owned by a
--      regular member is filled from their home org; a platform super_admin's
--      row stays NULL by design (0060 §3).
--
--  Deliberate limits
--    * No org, account or mailbox is created or seeded.
--    * A platform (NULL-org) notification is not deduped: PostgreSQL treats
--      NULLs as distinct, which is exactly what the org-less platform
--      namespace wants. Every org-bound row is deduped per org.
--    * Single-org CQST is unchanged: every row is CQST's, so every key still
--      matches one row and every conflict target still finds one candidate.
--
--  Forward-only and idempotent: every statement is `if exists`/`if not
--  exists`/`create or replace`. Migrations 0001-0071 are not edited.
-- =============================================================================

set search_path = public, extensions, pg_temp;

-- =============================================================================
--  1. LEAVE BALANCES: ONE LEDGER PER (ORG, PERSON, YEAR)
-- =============================================================================

-- 0060 already added the column, default, FK, index and update guard. Repeat
-- them defensively so a database whose 0060 predates the column still ends in
-- the same shape; every branch is a no-op when it is already there.
alter table public.leave_balances
  add column if not exists org_id uuid;

alter table public.leave_balances
  alter column org_id set default coalesce(app.active_org_id(), app.default_org_id());

do $$
begin
  if not exists (
    select 1
    from pg_constraint c
    where c.conrelid = 'public.leave_balances'::regclass
      and c.conname = 'leave_balances_org_id_fkey'
  ) then
    alter table public.leave_balances
      add constraint leave_balances_org_id_fkey
      foreign key (org_id) references public.org_units (id) on delete restrict;
  end if;
end $$;

create index if not exists leave_balances_org_id_idx
  on public.leave_balances (org_id);

-- Backfill from the related record: the request that created the balance is
-- the authority for which org the days belong to.
update public.leave_balances b
   set org_id = coalesce(
         (
           select r.org_id
           from public.leave_requests r
           where r.applicant_id = b.user_id
             and coalesce(r.academic_year, app.academic_year_for(r.starts_on))
                 = b.academic_year
             and r.org_id is not null
           order by r.created_at desc
           limit 1
         ),
         (select p.org_id from public.profiles p where p.id = b.user_id),
         app.default_org_id()
       )
 where b.org_id is null;

-- Fail with a readable message instead of a bare NOT NULL violation: a row
-- that reached here belongs to no org at all, and silently guessing would
-- merge two tenants' days.
do $$
begin
  if exists (select 1 from public.leave_balances where org_id is null) then
    raise exception 'leave_balances has an org-less row; assign an org before the key change';
  end if;
end $$;

alter table public.leave_balances
  alter column org_id set not null;

do $$
begin
  if exists (
    select 1
    from pg_constraint c
    where c.conrelid = 'public.leave_balances'::regclass
      and c.conname = 'leave_balances_user_id_academic_year_key'
  ) then
    alter table public.leave_balances
      drop constraint leave_balances_user_id_academic_year_key;
  end if;

  if not exists (
    select 1
    from pg_constraint c
    where c.conrelid = 'public.leave_balances'::regclass
      and c.conname = 'leave_balances_org_user_year_key'
  ) then
    alter table public.leave_balances
      add constraint leave_balances_org_user_year_key
      unique (org_id, user_id, academic_year);
  end if;
end $$;

comment on constraint leave_balances_org_user_year_key on public.leave_balances is
  'One leave ledger per (org, person, academic year). Replaced (user_id, academic_year) in 0072 so a dual-org member keeps two balances.';

-- =============================================================================
--  2. NOTIFICATIONS: ONE DEDUPE NAMESPACE PER (ORG, PERSON, EVENT KEY)
-- =============================================================================

alter table public.notifications
  add column if not exists org_id uuid;

alter table public.notifications
  alter column org_id set default coalesce(app.active_org_id(), app.default_org_id());

-- A NULL org is meaningful only for the platform (a super_admin is org-less by
-- design, 0060 §3). Any other org-less row is repaired from the recipient's
-- home org so it takes part in dedupe again.
update public.notifications n
   set org_id = coalesce(
         (select p.org_id from public.profiles p where p.id = n.user_id),
         app.default_org_id()
       )
 where n.org_id is null
   and not exists (
     select 1
     from public.user_roles ur
     where ur.user_id = n.user_id
       and ur.role_key = 'super_admin'
       and (ur.expires_at is null or ur.expires_at > now())
   );

do $$
begin
  if exists (
    select 1
    from pg_constraint c
    where c.conrelid = 'public.notifications'::regclass
      and c.conname = 'notifications_event_unique'
  ) then
    alter table public.notifications
      drop constraint notifications_event_unique;
  end if;

  if not exists (
    select 1
    from pg_constraint c
    where c.conrelid = 'public.notifications'::regclass
      and c.conname = 'notifications_org_event_unique'
  ) then
    alter table public.notifications
      add constraint notifications_org_event_unique
      unique (org_id, user_id, event_key);
  end if;
end $$;

comment on constraint notifications_org_event_unique on public.notifications is
  'One in-app row per (org, recipient, event key). Replaced (user_id, event_key) in 0072 so the same event in two orgs is two notifications.';

-- =============================================================================
--  3. LEAVE BALANCE WRITE: THE REQUEST'S ORG IS THE LEDGER
-- =============================================================================
-- The 0015 body, with three additions: the balance is addressed by the
-- request's `org_id`, the conflict target names the 0072 key, and the
-- early-exit guard also compares `org_id` (a re-homed request is a different
-- ledger entry, not an unchanged row).
create or replace function app.sync_leave_balance()
returns trigger
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_old_counts boolean := false;
  v_new_counts boolean := false;
  v_old_bucket text := 'none';
  v_new_bucket text := 'none';
  v_year text;
  v_old_org uuid;
  v_new_org uuid;
begin
  -- A legacy request with no org still has to land in a real ledger.
  v_new_org := coalesce(new.org_id, app.default_org_id());

  if tg_op = 'INSERT' then
    select coalesce(lt.counts_against_quota, true)
      into v_new_counts
      from public.leave_types lt
     where lt.key = new.leave_type;

    v_new_bucket := case
      when coalesce(v_new_counts, true) then app.leave_balance_bucket(new.status)
      else 'none'
    end;

    if v_new_bucket = 'none' then
      return new;
    end if;

    v_year := coalesce(new.academic_year, app.academic_year_for(new.starts_on));
    insert into public.leave_balances (org_id, user_id, academic_year)
    values (v_new_org, new.applicant_id, v_year)
    on conflict (org_id, user_id, academic_year) do nothing;

    update public.leave_balances
       set pending_days = pending_days
                          + case when v_new_bucket = 'pending' then new.total_days else 0 end,
           used_days = used_days
                          + case when v_new_bucket = 'used' then new.total_days else 0 end,
           updated_at = now()
     where org_id = v_new_org
       and user_id = new.applicant_id
       and academic_year = v_year;

    return new;
  end if;

  v_old_org := coalesce(old.org_id, app.default_org_id());

  select coalesce(lt.counts_against_quota, true)
    into v_old_counts
    from public.leave_types lt
   where lt.key = old.leave_type;

  select coalesce(lt.counts_against_quota, true)
    into v_new_counts
    from public.leave_types lt
   where lt.key = new.leave_type;

  v_old_bucket := case
    when coalesce(v_old_counts, true) then app.leave_balance_bucket(old.status)
    else 'none'
  end;

  v_new_bucket := case
    when coalesce(v_new_counts, true) then app.leave_balance_bucket(new.status)
    else 'none'
  end;

  if v_old_bucket = v_new_bucket
     and old.total_days = new.total_days
     and old.academic_year is not distinct from new.academic_year
     and old.applicant_id = new.applicant_id
     and old.org_id is not distinct from new.org_id then
    return new;
  end if;

  if v_old_bucket <> 'none' then
    update public.leave_balances
       set pending_days = greatest(
             pending_days - case when v_old_bucket = 'pending' then old.total_days else 0 end,
             0),
           used_days = greatest(
             used_days - case when v_old_bucket = 'used' then old.total_days else 0 end,
             0),
           updated_at = now()
     where org_id = v_old_org
       and user_id = old.applicant_id
       and academic_year = coalesce(old.academic_year, app.academic_year_for(old.starts_on));
  end if;

  if v_new_bucket <> 'none' then
    v_year := coalesce(new.academic_year, app.academic_year_for(new.starts_on));
    insert into public.leave_balances (org_id, user_id, academic_year)
    values (v_new_org, new.applicant_id, v_year)
    on conflict (org_id, user_id, academic_year) do nothing;

    update public.leave_balances
       set pending_days = pending_days
                          + case when v_new_bucket = 'pending' then new.total_days else 0 end,
           used_days = used_days
                          + case when v_new_bucket = 'used' then new.total_days else 0 end,
           updated_at = now()
     where org_id = v_new_org
       and user_id = new.applicant_id
       and academic_year = v_year;
  end if;

  return new;
end;
$$;

comment on function app.sync_leave_balance() is
  'Maintains the pending/used days of the request''s own org (0072): one ledger per (org, person, academic year).';

-- =============================================================================
--  4. LEAVE BALANCE READ: THE CALLER'S ACTIVE ORG
-- =============================================================================
-- 0067's body, org-scoped. A reader with no active org (a platform admin, a
-- service-role job) falls back to the subject's home org; if neither resolves,
-- the read finds no row and reports the default entitlement rather than
-- another org's numbers.
create or replace function public.leave_balance_for(
  p_user uuid default null::uuid,
  p_year text default null::text
)
returns json
language plpgsql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_uid   uuid := auth.uid();
  v_user  uuid := coalesce(p_user, auth.uid());
  v_year  text := coalesce(p_year, app.academic_year_for(current_date));
  v_org   uuid;
  v_row   public.leave_balances%rowtype;
  v_days  numeric(6, 2);
begin
  if v_uid is null then
    raise exception 'Not authenticated' using errcode = '28000';
  end if;

  if not app.can_access_portal() then
    raise exception 'Forbidden' using errcode = '42501';
  end if;

  if v_user <> v_uid
     and not (
       app.is_advisor_viewer_of(v_user)
       or app.is_advisor_delegate_for(v_user)
       or app.is_project_lead_of(v_uid, v_user)
       or app.has_any(array['chair', 'office', 'super_admin'])
     ) then
    raise exception 'Not authorised to read this balance' using errcode = '42501';
  end if;

  -- The ledger is per org (0072). The active org is the one the caller is
  -- acting in; an org-less caller falls back to the subject's home org.
  v_org := coalesce(
    app.active_org_id(),
    (select p.org_id from public.profiles p where p.id = v_user)
  );

  select * into v_row
  from public.leave_balances b
  where b.user_id = v_user
    and b.academic_year = v_year
    and b.org_id = v_org;

  if not found then
    -- No row yet: report the same default the balance trigger will write, so a
    -- project staff member sees 20 rather than 30 before the first submission.
    v_days := app.default_entitlement(v_user);
    return jsonb_build_object(
      'user_id', v_user,
      'org_id', v_org,
      'academic_year', v_year,
      'entitled_days', v_days,
      'used_days', 0,
      'pending_days', 0,
      'carry_forward_days', 0,
      'available_days', v_days,
      'had_record', false
    );
  end if;

  return jsonb_build_object(
    'user_id', v_row.user_id,
    'org_id', v_row.org_id,
    'academic_year', v_row.academic_year,
    'entitled_days', v_row.entitled_days,
    'used_days', v_row.used_days,
    'pending_days', v_row.pending_days,
    'carry_forward_days', v_row.carry_forward_days,
    'available_days',
      v_row.entitled_days + v_row.carry_forward_days - v_row.used_days - v_row.pending_days,
    'had_record', true
  );
end;
$$;

comment on function public.leave_balance_for(uuid, text) is
  'Balance read for the caller''s active org (0072); the no-row default is app.default_entitlement() (30 scholars, 20 project staff), matching the write trigger.';

-- =============================================================================
--  5. THE QUOTA READ INSIDE SUBMISSION AND APPROVAL
-- =============================================================================
-- Both functions read `leave_balances` with `select ... into`, which silently
-- picks one arbitrary row when two match. With the key now per org, the
-- predicate has to name the request's org or a dual-org member's submission
-- and final approval would be checked against the other org's ledger.
-- Bodies are the deployed 0058 definitions with that one predicate added; the
-- signature is unchanged, so grants and comments survive.

create or replace function app.validate_leave_submission(p_request uuid)
 returns void
 language plpgsql
 stable security definer
 set search_path = 'public', 'extensions', 'pg_temp'
as $function$
declare
  r public.leave_requests;
  lt public.leave_types;
  v_today date := (now() at time zone 'Asia/Kolkata')::date;
  v_roles text[];
  v_year text;
  v_entitled numeric(6, 2);
  v_used numeric(6, 2) := 0;
  v_pending numeric(6, 2) := 0;
  v_carry numeric(6, 2) := 0;
  v_found boolean := false;
  v_other public.leave_requests;
  v_run_start date;
  v_run_end date;
  v_run_days numeric(8, 2);
  v_prev_start date;
  v_prev_end date;
  v_stretch_cap numeric(5, 2);
  v_type_total numeric(8, 2);
  v_notice int;
  v_exempt boolean;
begin
  select * into r from public.leave_requests where id = p_request;
  if not found then
    raise exception 'That leave request no longer exists.' using errcode = 'P0001';
  end if;

  if r.status not in ('draft', 'returned') then
    raise exception 'Only a draft or a returned request can be submitted.' using errcode = '42501';
  end if;

  select * into lt from public.leave_types where key = r.leave_type;
  if not found or not coalesce(lt.active, true) then
    raise exception 'That leave type is not available.' using errcode = 'P0001';
  end if;

  if not exists (
    select 1 from public.profiles p where p.id = r.applicant_id and p.status = 'active'
  ) then
    raise exception 'The applicant account is not active and cannot submit leave.' using errcode = 'P0001';
  end if;

  v_roles := app.roles(r.applicant_id);

  if lt.applicable_roles is not null
     and not (v_roles && lt.applicable_roles) then
    raise exception 'That leave type is not available to this applicant.' using errcode = 'P0001';
  end if;

  if r.half_day_start or r.half_day_end then
    raise exception 'Half-day leave is no longer offered.' using errcode = 'P0001';
  end if;

  if r.starts_on < v_today then
    raise exception 'Leave cannot start before today.' using errcode = 'P0001';
  end if;

  if not r.prior_sanction_acknowledged then
    raise exception 'The prior-sanction declaration (Clause 1) must be acknowledged.' using errcode = 'P0001';
  end if;

  v_notice := coalesce(lt.advance_notice_days, 0);
  if v_notice > 0
     and r.starts_on < v_today + v_notice
     and not (
       r.emergency_exception
       and char_length(coalesce(r.emergency_reason, '')) >= 10
     ) then
    raise exception 'IIT Mandi Clause 1 requires at least % days'' advance notice. Tick the emergency exception with a reason if urgent.', v_notice
      using errcode = 'P0001';
  end if;

  if lt.max_days_per_instance is not null
     and r.total_days > lt.max_days_per_instance then
    raise exception 'This leave type cannot exceed % days in one request.', lt.max_days_per_instance
      using errcode = 'P0001';
  end if;

  if lt.requires_document
     and not exists (
       select 1 from public.leave_attachments a where a.request_id = r.id
     ) then
    raise exception 'A supporting document is required for this leave type.' using errcode = 'P0001';
  end if;

  -- Once per tenure: maternity and paternity. A rejected/withdrawn request does
  -- not consume the tenure slot.
  if r.leave_type in ('maternity', 'paternity') then
    select exists (
      select 1
      from public.leave_requests o
      where o.applicant_id = r.applicant_id
        and o.leave_type = r.leave_type
        and o.id <> r.id
        and o.status not in ('draft', 'rejected', 'withdrawn', 'cancelled')
    ) into v_exempt;

    if v_exempt then
      raise exception 'This leave type may be taken only once during the tenure.' using errcode = 'P0001';
    end if;
  end if;

  -- Overlap with any live request.
  select o.* into v_other
  from public.leave_requests o
  where o.applicant_id = r.applicant_id
    and o.id <> r.id
    and o.status in ('submitted', 'advisor_review', 'chair_review', 'approved', 'active', 'returned')
    and daterange(o.starts_on, o.ends_on, '[]') && daterange(r.starts_on, r.ends_on, '[]')
  limit 1;

  if found then
    raise exception 'There is already a live leave request (%) for % to %.', coalesce(v_other.ref, v_other.id::text), v_other.starts_on, v_other.ends_on
      using errcode = 'P0001';
  end if;

  -- Clause 11: no clubbing of different types on strictly adjacent days.
  select o.* into v_other
  from public.leave_requests o
  where o.applicant_id = r.applicant_id
    and o.id <> r.id
    and o.leave_type <> r.leave_type
    and o.status in ('submitted', 'advisor_review', 'chair_review', 'approved', 'active', 'returned')
    and (
      o.ends_on + 1 = r.starts_on
      or r.ends_on + 1 = o.starts_on
    )
  limit 1;

  if found then
    raise exception 'Different leave types cannot be clubbed on consecutive days (IIT Mandi Clause 11): adjacent to % (%).', coalesce(v_other.ref, v_other.id::text), v_other.leave_type
      using errcode = 'P0001';
  end if;

  -- Clause 4: a continuous stretch of the same type cannot exceed the cap.
  v_stretch_cap := lt.continuous_stretch_cap;
  if v_stretch_cap is not null then
    v_run_start := r.starts_on;
    v_run_end := r.ends_on;
    v_run_days := r.total_days;

    loop
      v_prev_start := v_run_start;
      v_prev_end := v_run_end;

      select min(least(o.starts_on, v_run_start)),
             max(greatest(o.ends_on, v_run_end))
        into v_run_start, v_run_end
      from public.leave_requests o
      where o.applicant_id = r.applicant_id
        and o.id <> r.id
        and o.leave_type = r.leave_type
        and o.status in ('submitted', 'advisor_review', 'chair_review', 'approved', 'active', 'returned')
        and app.academic_year_for(o.starts_on) = app.academic_year_for(r.starts_on)
        and app.academic_half_for(o.starts_on) = app.academic_half_for(r.starts_on)
        and o.starts_on <= v_run_end + 1
        and o.ends_on >= v_run_start - 1;

      exit when v_run_start is null or (v_run_start = v_prev_start and v_run_end = v_prev_end);

      select r.total_days + coalesce(sum(o.total_days), 0)
        into v_run_days
      from public.leave_requests o
      where o.applicant_id = r.applicant_id
        and o.id <> r.id
        and o.leave_type = r.leave_type
        and o.status in ('submitted', 'advisor_review', 'chair_review', 'approved', 'active', 'returned')
        and app.academic_year_for(o.starts_on) = app.academic_year_for(r.starts_on)
        and app.academic_half_for(o.starts_on) = app.academic_half_for(r.starts_on)
        and o.starts_on <= v_run_end
        and o.ends_on >= v_run_start;

      v_run_start := coalesce(v_run_start, r.starts_on);
      v_run_end := coalesce(v_run_end, r.ends_on);
    end loop;

    if v_run_days > v_stretch_cap then
      raise exception 'A continuous stretch of % cannot exceed % days in a semester (this stretch totals % days).', lt.label, v_stretch_cap, v_run_days
        using errcode = 'P0001';
    end if;
  end if;

  v_year := coalesce(r.academic_year, app.academic_year_for(r.starts_on));

  -- Sub-cap (per academic year, chargeable types only).
  if lt.sub_cap_days is not null then
    select coalesce(sum(o.total_days), 0) into v_type_total
    from public.leave_requests o
    where o.applicant_id = r.applicant_id
      and o.leave_type = r.leave_type
      and o.id <> r.id
      and coalesce(o.academic_year, app.academic_year_for(o.starts_on)) = v_year
      and o.status in ('submitted', 'advisor_review', 'chair_review', 'approved', 'active', 'completed');

    if v_type_total + r.total_days > lt.sub_cap_days then
      raise exception '% is capped at % days in an academic year (already used %).', lt.label, lt.sub_cap_days, v_type_total
        using errcode = 'P0001';
    end if;
  end if;

  -- Quota. `leave_balances` holds pending/used days; a draft/returned request
  -- holds none, so the candidate days are added explicitly.
  if lt.counts_against_quota then
    select b.entitled_days, b.used_days, b.pending_days, b.carry_forward_days
      into v_entitled, v_used, v_pending, v_carry
    from public.leave_balances b
    where b.user_id = r.applicant_id
      and b.academic_year = v_year
      -- 0072: the request's org owns the ledger; select ... into would pick an
      -- arbitrary row when a dual-org member has two.
      and b.org_id = coalesce(r.org_id, app.default_org_id());

    v_found := found;

    if not v_found then
      v_entitled := case when app.is_project_staff_member(r.applicant_id) then 20 else 30 end;
      v_used := 0;
      v_pending := 0;
      v_carry := 0;
    end if;

    if v_used + v_pending + r.total_days > v_entitled + v_carry then
      raise exception 'Leave balance is insufficient: % used + % pending + % requested = % against % days.', v_used, v_pending, r.total_days, v_used + v_pending + r.total_days, v_entitled + v_carry
        using errcode = 'P0001';
    end if;
  end if;

  -- A route that needs a person must have one. `has_primary_guide` requires an
  -- accepted primary assignment (P2-5).
  if app.leave_authority_route(r.applicant_id) = 'guide_chair'
     and not app.has_primary_guide(r.applicant_id) then
    raise exception 'No accepted primary Faculty Advisor is assigned to this scholar. Contact the CQST office.'
      using errcode = 'P0001';
  end if;

  if app.leave_authority_route(r.applicant_id) = 'project_lead'
     and app.project_lead_for(r.applicant_id) is null
     and not app.has_primary_guide(r.applicant_id) then
    raise exception 'No active project PI or primary Faculty Advisor is recorded for this project member. Contact the CQST office.'
      using errcode = 'P0001';
  end if;
end;
$function$;

create or replace function public.decide_leave(p_request uuid, p_decision text, p_comments text DEFAULT ''::text, p_source text DEFAULT 'portal'::text, p_actor uuid DEFAULT NULL::uuid, p_ip_hash text DEFAULT NULL::text, p_ua_hash text DEFAULT NULL::text, p_nonce text DEFAULT NULL::text)
 returns jsonb
 language plpgsql
 security definer
 set search_path = 'public', 'extensions', 'pg_temp'
as $function$
declare
  v_uid uuid := auth.uid();
  v_actor uuid := coalesce(p_actor, auth.uid());
  r public.leave_requests;
  v_decision public.leave_decision;
  v_comments text := nullif(btrim(coalesce(p_comments, '')), '');
  v_route text;
  v_stage smallint;
  v_attempt int;
  v_raise_back boolean := false;
  v_new_status public.leave_status;
  v_new_stage smallint;
  v_decided_at timestamptz := now();
  v_digest text;
  v_approval uuid;
  v_signature text;
  v_role text;
  v_year text;
  v_entitled numeric(6, 2);
  v_used numeric(6, 2);
  v_pending numeric(6, 2);
  v_carry numeric(6, 2);
  v_counts boolean;
  v_closes boolean;
  v_verb text;
begin
  if v_uid is not null and p_actor is not null and p_actor <> v_uid then
    raise exception 'A signed-in caller cannot decide as another person.' using errcode = '42501';
  end if;
  if v_actor is null then
    raise exception 'Not authenticated' using errcode = '28000';
  end if;
  if p_source not in ('portal', 'email', 'system') then
    raise exception 'Unknown decision source.' using errcode = '22023';
  end if;
  if p_decision not in ('approve', 'return', 'reject') then
    raise exception 'Unknown decision.' using errcode = '22023';
  end if;

  v_decision := p_decision::public.leave_decision;

  select * into r from public.leave_requests where id = p_request for update;
  if not found then
    raise exception 'That leave request no longer exists.' using errcode = 'P0001';
  end if;

  if r.applicant_id = v_actor then
    raise exception 'You cannot approve, return, or reject your own leave request.'
      using errcode = '42501';
  end if;

  if app.is_frozen('leave', r.applicant_id) then
    raise exception 'Leave is frozen for this person. The CQST office must reopen the window first.'
      using errcode = '42501';
  end if;

  v_route := app.leave_authority_route(r.applicant_id);

  v_raise_back :=
    v_decision = 'return'::public.leave_decision
    and r.status in ('advisor_review', 'chair_review', 'approved')
    and (
      app.has_role_for(v_actor, 'super_admin')
      or app.has_org_role_for(r.org_id, 'office', v_actor)
    );

  if v_raise_back then
    if char_length(coalesce(v_comments, '')) < 15 then
      raise exception 'Raising a leave request back from the office requires a strong reason (at least 15 characters).'
        using errcode = 'P0001';
    end if;
    v_stage := case when r.current_stage between 1 and 2 then r.current_stage::smallint else 1::smallint end;
    v_attempt := r.attempt + 1;
  else
    if r.status not in ('advisor_review', 'chair_review') then
      raise exception 'This request is no longer awaiting a decision.' using errcode = 'P0001';
    end if;
    if r.current_stage not between 1 and 2 then
      raise exception 'This request is not at a decidable stage.' using errcode = 'P0001';
    end if;
    if not app.can_approve_leave_for(r.id, v_actor) then
      if v_route = 'project_lead' then
        raise exception 'This request is waiting on the project PI.' using errcode = '42501';
      elsif r.current_stage = 1 then
        raise exception 'This request is not waiting on you at the first stage.' using errcode = '42501';
      else
        raise exception 'Only the Chairperson (or an authorised delegate) can record the final decision.'
          using errcode = '42501';
      end if;
    end if;
    v_stage := r.current_stage::smallint;
    v_attempt := r.attempt;
  end if;

  if v_decision <> 'return'::public.leave_decision
     and char_length(coalesce(v_comments, '')) = 0
     and p_decision = 'reject' then
    raise exception 'Give a short reason so the applicant knows what to correct.' using errcode = 'P0001';
  end if;

  v_closes := v_decision = 'approve'::public.leave_decision
    and (v_stage = 2 or v_route = 'project_lead');

  -- The chair cannot close a request the database says is over quota. The
  -- pending days include this request, so `used + requested` is the check.
  if v_closes then
    select coalesce(lt.counts_against_quota, true) into v_counts
    from public.leave_types lt where lt.key = r.leave_type;

    if coalesce(v_counts, true) then
      v_year := coalesce(r.academic_year, app.academic_year_for(r.starts_on));

      select b.entitled_days, b.used_days, b.pending_days, b.carry_forward_days
        into v_entitled, v_used, v_pending, v_carry
      from public.leave_balances b
      where b.user_id = r.applicant_id
        and b.academic_year = v_year
        -- 0072: the request's org owns the ledger; select ... into would pick
        -- an arbitrary row when a dual-org member has two.
        and b.org_id = coalesce(r.org_id, app.default_org_id());

      if not found then
        v_entitled := case when app.is_project_staff_member(r.applicant_id) then 20 else 30 end;
        v_used := 0;
        v_pending := 0;
        v_carry := 0;
      end if;

      if v_used + r.total_days > v_entitled + v_carry then
        raise exception 'The applicant does not have enough available quota to approve this request.'
          using errcode = 'P0001';
      end if;
    end if;
  end if;

  v_digest := app.leave_request_digest(r.id);
  v_role := app.primary_role_for(v_actor);

  perform set_config('app.leave_rpc', 'on', true);

  insert into public.leave_approvals (
    request_id, stage, attempt, approver_id, approver_role,
    decision, comments, decided_at, ip_hash, ua_hash, source, request_digest
  ) values (
    r.id, v_stage, v_attempt, v_actor, v_role,
    v_decision, v_comments, v_decided_at, p_ip_hash, p_ua_hash, p_source, v_digest
  )
  returning id, signature_hash into v_approval, v_signature;

  if v_decision = 'approve'::public.leave_decision then
    if v_closes then
      v_new_status := 'approved';
      v_new_stage := v_stage;
      v_verb := 'approved';
    else
      v_new_status := 'chair_review';
      v_new_stage := 2;
      v_verb := 'recommended to the Chairperson';
    end if;
  elsif v_decision = 'return'::public.leave_decision then
    v_new_status := 'returned';
    v_new_stage := 0;
    v_verb := 'returned for revision';
  else
    v_new_status := 'rejected';
    v_new_stage := v_stage;
    v_verb := 'rejected';
  end if;

  update public.leave_requests
     set status = v_new_status,
         current_stage = v_new_stage,
         attempt = v_attempt,
         decided_at = case
           when v_new_status in ('approved', 'rejected') then v_decided_at
           else null
         end
   where id = r.id;

  perform app.write_leave_audit(
    v_actor,
    case when p_source = 'email' then 'leave.decide.email' else 'leave.decide' end,
    r.id,
    r.org_id,
    jsonb_build_object('status', r.status, 'current_stage', r.current_stage, 'attempt', r.attempt),
    jsonb_build_object(
      'status', v_new_status,
      'current_stage', v_new_stage,
      'attempt', v_attempt,
      'decision', p_decision,
      'stage', v_stage,
      'approval_id', v_approval,
      'approval_signature', v_signature,
      'request_digest', v_digest,
      'nonce', p_nonce
    ),
    p_ip_hash,
    p_ua_hash
  );

  perform set_config('app.leave_rpc', '', true);

  return jsonb_build_object(
    'id', r.id,
    'ref', r.ref,
    'status', v_new_status,
    'current_stage', v_new_stage,
    'attempt', v_attempt,
    'decision', p_decision,
    'verb', v_verb,
    'stage', v_stage,
    'approval_id', v_approval,
    'signature', v_signature,
    'request_digest', v_digest
  );
end;
$function$;

-- =============================================================================
--  6. END OF 0072_per_org_leave_notification_keys.sql
-- =============================================================================
