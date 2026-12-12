-- =============================================================================
--  CQST Portal - 0043_audit_hardening.sql
--
--  Closes the database-level findings from the full repository audit:
--
--   1. A pending/declined advisor had full advisee authority.
--   2. An applicant could rewrite office-only leave fields (quota exemption).
--   3. A user could move themselves between groups (chats, tasks, resources).
--   4. Claim approvals could be forged by any member.
--   5. A claimant could rewrite route/stage/kind after submission.
--   6. Task rows could be pushed onto another group/project.
--   7. Minutes and hall bookings were readable portal-wide.
--   8. A professor could self-confirm a hall booking.
--   9. Resource approvals had no overlap guarantee.
--  10. A room block was not checked against existing bookings/meetings.
--  11. Chair transfer did not require a professor target.
--  12. Office/resource request terminal states could be re-opened.
--  13. Compute rows could be re-pointed at another runner account.
--  14. Deleting an auth user failed on NO ACTION foreign keys.
--  15. Office could read every push secret.
--  16. A second future-dated chair could coexist.
--  17. The scholar committee unique key blocked replacements.
--  18. `phone_enc` was bytea, so encrypted values never decrypted.
--  19. Missing indexes on hot foreign keys and filters.
--  20. Meetings had no link to the hall booking they created.
--
--  Forward-only. Apply with `npx supabase db reset` (local) or the normal
--  migration path in the deployed environment.
-- =============================================================================

set search_path = public, extensions, pg_temp;

-- ── 1. Advisor authority requires an accepted assignment ─────────────────────
create or replace function app.is_advisor_of(p_student uuid)
returns boolean
language sql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
  select app.can_access_portal() and exists (
    select 1
    from public.advisor_assignments aa
    where aa.student_id = p_student
      and aa.advisor_id = auth.uid()
      and aa.status = 'accepted'
      and aa.effective_from <= current_date
      and (aa.effective_to is null or aa.effective_to >= current_date)
  );
$$;

-- ── 2. A scoped chair delegation must not grant institute-wide chair power ───
create or replace function app.is_chair_delegate()
returns boolean
language sql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
  select app.is_member() and exists (
    select 1
    from public.leave_delegations d
    join public.user_roles ur
      on ur.user_id = d.delegator_id
     and ur.role_key = 'chair'
     and (ur.expires_at is null or ur.expires_at > now())
    where d.delegate_id = auth.uid()
      and d.revoked_at is null
      and d.starts_on <= current_date
      and (d.ends_on is null or d.ends_on >= current_date)
      -- `{}` is an institute-wide delegation. A group-scoped delegation is only
      -- valid through `is_advisor_delegate_for(student)`.
      and d.scope = '{}'::jsonb
  );
$$;

-- ── 3. Leave: applicants cannot touch office-only fields ─────────────────────
create or replace function app.guard_leave_request_update()
returns trigger
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  v_office_raise_back boolean := false;
  v_is_privileged boolean := false;
begin
  if v_uid is null then
    return new;
  end if;

  v_is_privileged := app.has_any(array['office', 'chair', 'super_admin']);

  if old.status in ('completed', 'rejected', 'withdrawn', 'cancelled') then
    if new.status <> old.status then
      raise exception 'Closed leave requests cannot change status' using errcode = '42501';
    end if;
  end if;

  v_office_raise_back :=
    old.status = 'approved'
    and new.status = 'returned'
    and app.has_any(array['office', 'super_admin']);

  if old.status in ('approved', 'active', 'completed', 'rejected', 'withdrawn', 'cancelled')
     and new.status in ('draft', 'submitted', 'advisor_review', 'chair_review', 'returned')
     and not v_office_raise_back then
    raise exception 'Leave requests cannot return to pending or draft states once decided'
      using errcode = '42501';
  end if;

  -- The quota exemption, the sanctioning authority and the medical verification
  -- are office decisions. An applicant must never be able to grant themselves
  -- days or re-route the approver.
  if v_uid = old.applicant_id and not v_is_privileged then
    if new.office_exempt_weekends is distinct from old.office_exempt_weekends
       or new.exempt_days is distinct from old.exempt_days
       or new.sanctioning_authority is distinct from old.sanctioning_authority
       or new.medical_officer_verified is distinct from old.medical_officer_verified
       or new.raised_by is distinct from old.raised_by
       or new.on_behalf_of is distinct from old.on_behalf_of then
      raise exception 'Only the office may change exemption, authority or verification fields'
        using errcode = '42501';
    end if;
  end if;

  if old.status = 'advisor_review'
     and v_uid = old.applicant_id
     and not app.can_approve_leave(old.id)
     and not app.has_role('super_admin') then
    if new.status <> 'withdrawn' or new.current_stage <> 0 then
      raise exception 'Applicants may only withdraw a request under advisor review'
        using errcode = '42501';
    end if;
    if new.starts_on <> old.starts_on
       or new.ends_on <> old.ends_on
       or new.half_day_start <> old.half_day_start
       or new.half_day_end <> old.half_day_end
       or new.leave_type <> old.leave_type
       or new.reason <> old.reason
       or new.raised_by <> old.raised_by
       or new.on_behalf_of <> old.on_behalf_of
       or new.applicant_id <> old.applicant_id then
      raise exception 'Leave request details cannot be edited while under review'
        using errcode = '42501';
    end if;
  end if;

  if old.status = 'advisor_review'
     and new.status = 'approved'
     and not app.has_any(array['chair', 'super_admin']) then
    raise exception 'Stage 1 approvers cannot directly mark a request approved'
      using errcode = '42501';
  end if;

  if v_uid <> old.applicant_id and not app.has_role('super_admin') then
    if new.applicant_id <> old.applicant_id
       or new.raised_by <> old.raised_by
       or new.on_behalf_of <> old.on_behalf_of
       or new.starts_on <> old.starts_on
       or new.ends_on <> old.ends_on
       or new.half_day_start <> old.half_day_start
       or new.half_day_end <> old.half_day_end
       or new.leave_type <> old.leave_type
       or new.reason <> old.reason then
      raise exception 'Approvers cannot alter the applicant''s leave request terms'
        using errcode = '42501';
    end if;
  end if;

  return new;
end;
$$;

-- A draft can be inserted directly through PostgREST, so the same invariant has
-- to hold on INSERT.
create or replace function app.guard_leave_request_insert()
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

  if v_uid = new.applicant_id
     and not app.has_any(array['office', 'chair', 'super_admin']) then
    new.office_exempt_weekends := false;
    new.exempt_days := 0;
    new.medical_officer_verified := false;
    -- `sanctioning_authority` is derived by the submit action from the leave
    -- type; it is frozen on update but not rewritten here, or medical leave
    -- routed to the Dean would be silently changed to the chair.
  end if;

  return new;
end;
$$;

drop trigger if exists trg_leave_requests_01a_insert_guard on public.leave_requests;
create trigger trg_leave_requests_01a_insert_guard
  before insert on public.leave_requests
  for each row execute function app.guard_leave_request_insert();

-- The applicant's `emergency_exception` flag waives advance notice; it must not
-- hand the final decision to the office. The approver is derived from the
-- applicant's role and the accepted advisor assignment only.
create or replace function app.can_approve_leave(p_request uuid)
returns boolean
language plpgsql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_status public.leave_status;
  v_applicant uuid;
  v_is_prof boolean;
  v_is_office boolean;
begin
  if not app.is_member() then
    return false;
  end if;

  select r.status, r.applicant_id
    into v_status, v_applicant
    from public.leave_requests r
   where r.id = p_request;

  if not found then
    return false;
  end if;

  if v_applicant = auth.uid() then
    return false;
  end if;

  if v_status not in ('advisor_review', 'chair_review') then
    return false;
  end if;

  if v_status = 'advisor_review' then
    select exists (
      select 1
      from public.user_roles ur
      where ur.user_id = v_applicant
        and ur.role_key = 'prof'
        and (ur.expires_at is null or ur.expires_at > now())
    ) into v_is_prof;

    select exists (
      select 1
      from public.user_roles ur
      where ur.user_id = v_applicant
        and ur.role_key = 'office'
        and (ur.expires_at is null or ur.expires_at > now())
    ) into v_is_office;

    if v_is_prof or v_is_office then
      return app.has_any(array['office', 'chair', 'super_admin']);
    end if;

    return app.is_advisor_of(v_applicant)
        or app.is_advisor_delegate_for(v_applicant)
        or app.has_any(array['chair', 'super_admin'])
        or app.is_chair_delegate();
  end if;

  -- Stage 2 (chair_review) is the chair's decision alone.
  return app.has_any(array['chair', 'super_admin']) or app.is_chair_delegate();
end;
$$;

-- ── 4. Profiles: self-service cannot move groups or edit identity fields ────
create or replace function app.guard_profile_columns()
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

  if v_uid = old.id then
    if not app.has_any(array['chair', 'super_admin']) then
      if new.status <> old.status
         or new.email <> old.email
         or new.roll_number is distinct from old.roll_number
         or new.joined_on is distinct from old.joined_on
         or new.funding_source is distinct from old.funding_source
         or new.consent_at is distinct from old.consent_at
         or new.group_id is distinct from old.group_id
         or new.affiliation is distinct from old.affiliation
         or new.ta_guide_id is distinct from old.ta_guide_id
         or new.group_admin is distinct from old.group_admin
         or new.employee_id is distinct from old.employee_id
         or new.linux_username is distinct from old.linux_username
         or new.compute_tier is distinct from old.compute_tier then
        raise exception 'Only the office or an administrator may change these profile fields'
          using errcode = '42501';
      end if;
    end if;
  else
    -- A chair may moderate an account (status, title, department) but not read
    -- or rewrite another person's bank, phone, address or identity data.
    if not app.has_role('super_admin') then
      if new.bank_account_enc is distinct from old.bank_account_enc
         or new.bank_ifsc_enc is distinct from old.bank_ifsc_enc
         or new.phone_enc is distinct from old.phone_enc
         or new.address_enc is distinct from old.address_enc
         or new.emergency_contact_enc is distinct from old.emergency_contact_enc
         or new.date_of_birth is distinct from old.date_of_birth
         or new.blood_group is distinct from old.blood_group
         or new.orcid is distinct from old.orcid then
        raise exception 'Only the owner or a super admin may change personal data'
          using errcode = '42501';
      end if;
    end if;
  end if;

  return new;
end;
$$;

-- ── 5. Claim approvals: only the authorised reviewer may insert ──────────────
drop policy if exists claim_approvals_insert on public.claim_approvals;
create policy claim_approvals_insert on public.claim_approvals
  for insert to authenticated
  with check (
    app.is_member()
    and approver_id = auth.uid()
    and exists (
      select 1
      from public.claims c
      where c.id = claim_approvals.claim_id
        and c.claimant_id <> auth.uid()
        and c.stage = claim_approvals.stage
        and c.status in ('submitted', 'under_review')
        and (
          (claim_approvals.stage = 1
            and c.route in ('guide', 'guide_chair')
            and app.is_advisor_of(c.claimant_id))
          or app.has_any(array['office', 'chair', 'super_admin'])
        )
    )
  );

-- ── 6. Claims: route/stage/kind freeze after submission ─────────────────────
create or replace function app.guard_claim_columns()
returns trigger
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
begin
  if auth.uid() is null or pg_trigger_depth() > 1 then
    return new;
  end if;

  if new.claimant_id <> old.claimant_id
     or new.raised_by <> old.raised_by
     or new.on_behalf_of <> old.on_behalf_of then
    raise exception 'Claim ownership cannot be changed' using errcode = '42501';
  end if;

  if new.total_amount <> old.total_amount then
    raise exception 'Claim totals are maintained automatically from line items'
      using errcode = '42501';
  end if;

  -- Once submitted, the routing is part of the evidence. A claimant may not
  -- rewrite it; a reviewer advancing the stage through the decision action may.
  if old.status <> 'draft'
     and auth.uid() = old.claimant_id
     and not app.has_any(array['office', 'chair', 'super_admin']) then
    if new.route is distinct from old.route
       or new.stage is distinct from old.stage
       or new.kind is distinct from old.kind
       or new.scheme is distinct from old.scheme
       or new.incurred_on is distinct from old.incurred_on then
      raise exception 'Claim routing cannot be changed after submission'
        using errcode = '42501';
    end if;
  end if;

  -- A two-stage guide claim cannot be finalised before the chair sees it.
  if new.status = 'approved'
     and old.status <> 'approved'
     and old.route = 'guide_chair'
     and old.stage < 2
     and not app.has_any(array['chair', 'super_admin']) then
    raise exception 'The chair must decide a guide-then-chair claim'
      using errcode = '42501';
  end if;

  if auth.uid() = old.claimant_id
     or (
       not app.has_any(array['super_admin', 'chair', 'office'])
       and not (
         old.route = 'guide'
         and old.stage = 1
         and app.is_advisor_of(old.claimant_id)
       )
     ) then
    if new.decided_by is distinct from old.decided_by
       or new.decided_at is distinct from old.decided_at
       or new.decision_note is distinct from old.decision_note then
      raise exception 'Only an authorised reviewer may set claim decision fields'
        using errcode = '42501';
    end if;
  end if;

  return new;
end;
$$;

-- ── 7. Tasks: the target group/project must be the caller's ─────────────────
drop policy if exists workspace_tasks_insert on public.workspace_tasks;
create policy workspace_tasks_insert on public.workspace_tasks
  for insert to authenticated
  with check (
    app.is_member()
    and created_by = auth.uid()
    and (
      app.has_any(array['office', 'chair', 'super_admin'])
      or (
        group_id is not null
        and (
          exists (
            select 1 from public.profiles p
            where p.id = auth.uid() and p.group_id = workspace_tasks.group_id
          )
          or exists (
            select 1 from public.prof_groups pg
            where pg.id = workspace_tasks.group_id and pg.advisor_id = auth.uid()
          )
        )
      )
      or (
        project_id is not null
        and (
          exists (
            select 1 from public.project_members pm
            where pm.project_id = workspace_tasks.project_id
              and pm.user_id = auth.uid()
              and pm.status = 'active'
          )
          or exists (
            select 1 from public.projects pr
            where pr.id = workspace_tasks.project_id and pr.pi_id = auth.uid()
          )
        )
      )
      or (
        group_id is null
        and project_id is null
        and (assigned_to is null or assigned_to = auth.uid())
      )
    )
  );

drop policy if exists workspace_tasks_update on public.workspace_tasks;
create policy workspace_tasks_update on public.workspace_tasks
  for update to authenticated
  using (
    app.is_member()
    and (
      created_by = auth.uid()
      or assigned_to = auth.uid()
      or app.has_any(array['office', 'chair', 'super_admin'])
      or (
        group_id is not null
        and (
          exists (
            select 1 from public.profiles p
            where p.id = auth.uid() and p.group_id = workspace_tasks.group_id
          )
          or exists (
            select 1 from public.prof_groups pg
            where pg.id = workspace_tasks.group_id and pg.advisor_id = auth.uid()
          )
        )
      )
      or (
        project_id is not null
        and exists (
          select 1 from public.project_members pm
          where pm.project_id = workspace_tasks.project_id
            and pm.user_id = auth.uid()
            and pm.status = 'active'
        )
      )
    )
  )
  with check (
    app.is_member()
    and (
      app.has_any(array['office', 'chair', 'super_admin'])
      or created_by = auth.uid()
      or assigned_to = auth.uid()
      or (
        group_id is not null
        and (
          exists (
            select 1 from public.profiles p
            where p.id = auth.uid() and p.group_id = workspace_tasks.group_id
          )
          or exists (
            select 1 from public.prof_groups pg
            where pg.id = workspace_tasks.group_id and pg.advisor_id = auth.uid()
          )
        )
      )
      or (
        project_id is not null
        and exists (
          select 1 from public.project_members pm
          where pm.project_id = workspace_tasks.project_id
            and pm.user_id = auth.uid()
            and pm.status = 'active'
        )
      )
    )
  );

-- Keep `created_by` immutable for non-staff even when the row is visible.
create or replace function app.guard_workspace_task_columns()
returns trigger
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
begin
  if auth.uid() is null then
    return new;
  end if;

  if not app.has_any(array['office', 'chair', 'super_admin'])
     and new.created_by is distinct from old.created_by then
    raise exception 'Task ownership cannot be changed' using errcode = '42501';
  end if;

  return new;
end;
$$;

drop trigger if exists workspace_tasks_guard on public.workspace_tasks;
create trigger workspace_tasks_guard
  before update on public.workspace_tasks
  for each row execute function app.guard_workspace_task_columns();

-- ── 8. Minutes: drafts are for participants, approved is portal-wide ────────
drop policy if exists meeting_minutes_select on public.meeting_minutes;
create policy meeting_minutes_select on public.meeting_minutes
  for select to authenticated
  using (
    app.can_access_portal()
    and (
      status = 'approved'
      or submitted_by = auth.uid()
      or app.has_any(array['office', 'chair', 'super_admin'])
      or exists (
        select 1 from public.meetings m
        where m.id = meeting_minutes.meeting_id
          and (
            m.called_by = auth.uid()
            or exists (
              select 1 from public.meeting_invitees mi
              where mi.meeting_id = m.id and mi.user_id = auth.uid()
            )
          )
      )
      or exists (
        select 1 from public.events e
        where e.id = meeting_minutes.event_id
          and e.created_by = auth.uid()
      )
    )
  );

-- ── 9. Hall bookings: record detail is scoped, schedule stays visible ───────
drop policy if exists hall_bookings_read on public.hall_bookings;
create policy hall_bookings_read on public.hall_bookings
  for select to authenticated
  using (
    app.can_access_portal()
    and (
      requested_by = auth.uid()
      or app.is_advisor_of(requested_by)
      or app.has_any(array['office', 'chair', 'super_admin'])
    )
  );

-- A definer view exposes only the non-sensitive columns the calendar and
-- dashboard need, so every member can still see whether a room is free.
create or replace view public.hall_booking_directory
with (security_invoker = false) as
  select
    b.id,
    b.ref,
    b.room_id,
    b.requested_by,
    b.title,
    b.starts_at,
    b.ends_at,
    b.status,
    b.created_at
  from public.hall_bookings b;

revoke all on public.hall_booking_directory from anon;
grant select on public.hall_booking_directory to authenticated;

-- A professor requests; the office or chair confirms. The guide path (0018)
-- remains the only non-office confirmation.
drop policy if exists hall_bookings_insert on public.hall_bookings;
create policy hall_bookings_insert on public.hall_bookings
  for insert to authenticated
  with check (
    app.is_member()
    and requested_by = auth.uid()
    and (
      status = 'requested'
      or (
        status = 'confirmed'
        and decided_by = auth.uid()
        and app.has_any(array['chair', 'office', 'super_admin'])
      )
    )
  );

drop policy if exists hall_bookings_update_advisor on public.hall_bookings;
create policy hall_bookings_update_advisor on public.hall_bookings
  for update to authenticated
  using (
    app.is_member()
    and status = 'requested'
    and exists (
      select 1
      from public.advisor_assignments aa
      where aa.student_id = hall_bookings.requested_by
        and aa.advisor_id = auth.uid()
        and aa.status = 'accepted'
        and aa.effective_to is null
    )
  )
  with check (status in ('requested', 'confirmed', 'rejected'));

-- ── 10. Resource requests: no double approval ──────────────────────────────
alter table public.resource_requests
  drop constraint if exists resource_requests_no_overlap;

alter table public.resource_requests
  add constraint resource_requests_no_overlap
  exclude using gist (
    resource_id with =,
    tstzrange(starts_at, ends_at, '[)') with &&
  ) where (status = 'approved');

-- Terminal decisions are final.
create or replace function app.guard_resource_request_status()
returns trigger
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
begin
  if old.status in ('approved', 'rejected')
     and new.status not in (old.status, 'cancelled') then
    raise exception 'A decided resource request cannot be re-opened'
      using errcode = '42501';
  end if;
  return new;
end;
$$;

drop trigger if exists resource_requests_status_guard on public.resource_requests;
create trigger resource_requests_status_guard
  before update on public.resource_requests
  for each row execute function app.guard_resource_request_status();

-- ── 11. Room blocks must not be laid across live bookings/meetings ──────────
create or replace function app.guard_room_block_overlap()
returns trigger
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
begin
  if exists (
    select 1
    from public.hall_bookings b
    where b.room_id = new.room_id
      and b.status in ('requested', 'confirmed')
      and tstzrange(b.starts_at, b.ends_at, '[)')
          && tstzrange(new.starts_at, new.ends_at, '[)')
  ) then
    raise exception 'A booking already occupies this room for that window'
      using errcode = '23P01';
  end if;

  if exists (
    select 1
    from public.meetings m
    where m.room_id = new.room_id
      and m.status = 'scheduled'
      and tstzrange(m.starts_at, m.ends_at, '[)')
          && tstzrange(new.starts_at, new.ends_at, '[)')
  ) then
    raise exception 'A meeting already occupies this room for that window'
      using errcode = '23P01';
  end if;

  return new;
end;
$$;

drop trigger if exists room_blocks_overlap_guard on public.room_blocks;
create trigger room_blocks_overlap_guard
  before insert or update on public.room_blocks
  for each row execute function app.guard_room_block_overlap();

-- ── 12. Chair transfer target must be a CQST professor ─────────────────────
create or replace function public.transfer_chair(p_target uuid, p_reason text)
returns void
language plpgsql
volatile
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_uid         uuid := auth.uid();
  v_reason      text := btrim(coalesce(p_reason, ''));
  v_target_stat public.profile_status;
  v_outgoing    uuid[];
  v_out_id      uuid;
  v_actor_role  text;
begin
  if v_uid is null then
    raise exception 'Not authenticated' using errcode = '28000';
  end if;

  if not (app.is_member() and app.has_any(array['office', 'super_admin'])) then
    raise exception 'Forbidden' using errcode = '42501';
  end if;

  if p_target is null or p_target = v_uid then
    raise exception 'Cannot transfer the chair role to yourself' using errcode = '22023';
  end if;

  if char_length(v_reason) < 5 then
    raise exception 'Reason must be at least 5 characters' using errcode = '22023';
  end if;

  select p.status into v_target_stat
    from public.profiles p
   where p.id = p_target;

  if not found or v_target_stat <> 'active' then
    raise exception 'Target account must be active' using errcode = '22023';
  end if;

  if not exists (
    select 1 from public.profiles p
    where p.id = p_target and p.affiliation = 'cqst'
  ) then
    raise exception 'Target account must be a CQST member' using errcode = '22023';
  end if;

  if not exists (
    select 1
    from public.user_roles ur
    where ur.user_id = p_target
      and ur.role_key = 'prof'
      and (ur.expires_at is null or ur.expires_at > now())
  ) then
    raise exception 'Target must hold the professor role' using errcode = '22023';
  end if;

  if exists (
    select 1
    from public.user_roles ur
    where ur.user_id = p_target
      and ur.role_key in ('chair', 'super_admin')
      and (ur.expires_at is null or ur.expires_at > now())
  ) then
    raise exception 'Target already holds chair or super_admin' using errcode = '22023';
  end if;

  select coalesce(array_agg(distinct ur.user_id), '{}'::uuid[])
    into v_outgoing
    from public.user_roles ur
   where ur.role_key = 'chair'
     and (ur.expires_at is null or ur.expires_at > now());

  delete from public.user_roles
   where role_key = 'chair';

  foreach v_out_id in array v_outgoing loop
    insert into public.user_roles (user_id, role_key, scope, granted_by)
    values (v_out_id, 'prof', '{}'::jsonb, v_uid)
    on conflict (user_id, role_key, coalesce(scope, '{}'::jsonb)) do update
      set expires_at = null;
  end loop;

  delete from public.user_roles
   where user_id = p_target and role_key = 'prof';

  insert into public.user_roles (user_id, role_key, scope, granted_by)
  values (p_target, 'chair', '{}'::jsonb, v_uid)
  on conflict (user_id, role_key, coalesce(scope, '{}'::jsonb)) do update
    set expires_at = null,
        granted_by = excluded.granted_by,
        granted_at = now();

  v_actor_role := case when app.has_role('super_admin') then 'super_admin' else 'office' end;

  insert into public.audit_log (
    actor_id, actor_role, action, entity_type, entity_id, before, after
  ) values (
    v_uid,
    v_actor_role,
    'chair.transfer',
    'user',
    p_target::text,
    jsonb_build_object('chair_holders', v_outgoing),
    jsonb_build_object(
      'chair_holders', array[p_target],
      'outgoing_chair_ids', v_outgoing,
      'incoming_chair_id', p_target,
      'reason', v_reason
    )
  );
end;
$$;

-- ── 13. Office requests: terminal states are final ─────────────────────────
create or replace function app.guard_office_request_status()
returns trigger
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
begin
  if old.status in ('fulfilled', 'rejected', 'cancelled')
     and new.status <> old.status then
    raise exception 'A closed office request cannot be re-opened'
      using errcode = '42501';
  end if;

  -- `approved` is a decision, but it may still be marked fulfilled later.
  if old.status = 'approved'
     and new.status not in ('approved', 'fulfilled', 'cancelled') then
    raise exception 'An approved office request can only move to fulfilled or cancelled'
      using errcode = '42501';
  end if;

  if new.status in ('approved', 'fulfilled', 'rejected')
     and old.status not in ('open', 'under_review', 'approved') then
    raise exception 'Only an open request can be decided'
      using errcode = '42501';
  end if;

  -- A decision always carries both a decider and a time.
  if new.status in ('approved', 'fulfilled', 'rejected') and new.decided_at is null then
    new.decided_at := now();
  end if;
  if new.status in ('open', 'under_review') then
    new.decided_by := null;
    new.decided_at := null;
  end if;

  return new;
end;
$$;

drop trigger if exists office_requests_status_guard on public.office_requests;
create trigger office_requests_status_guard
  before update on public.office_requests
  for each row execute function app.guard_office_request_status();

-- ── 14. Compute: runner identity is server-owned ───────────────────────────
create or replace function app.guard_compute_job_update()
returns trigger
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
begin
  if auth.uid() is null then
    return new;
  end if;

  if not app.has_any(array['resources_manager', 'super_admin']) then
    if new.runner_account is distinct from old.runner_account
       or new.pueue_task_id is distinct from old.pueue_task_id
       or new.dispatch_error is distinct from old.dispatch_error
       or new.assigned_manager is distinct from old.assigned_manager
       or new.scheduled_start is distinct from old.scheduled_start
       or new.scheduled_end is distinct from old.scheduled_end then
      raise exception 'Only a resources manager may change scheduling fields'
        using errcode = '42501';
    end if;
    if new.status <> 'cancelled' then
      raise exception 'A submitter may only cancel their own job'
        using errcode = '42501';
    end if;
  end if;

  return new;
end;
$$;

drop trigger if exists compute_jobs_guard on public.compute_jobs;
create trigger compute_jobs_guard
  before update on public.compute_jobs
  for each row execute function app.guard_compute_job_update();

-- ── 15. Deleting an auth user must not be blocked by history ────────────────
alter table public.claims
  drop constraint if exists claims_decided_by_fkey,
  add constraint claims_decided_by_fkey
    foreign key (decided_by) references public.profiles (id) on delete set null;

alter table public.claims
  drop constraint if exists claims_raised_by_fkey,
  drop constraint if exists claims_on_behalf_of_fkey,
  add constraint claims_raised_by_fkey
    foreign key (raised_by) references public.profiles (id) on delete set null,
  add constraint claims_on_behalf_of_fkey
    foreign key (on_behalf_of) references public.profiles (id) on delete set null;

alter table public.leave_requests
  drop constraint if exists leave_requests_raised_by_fkey,
  drop constraint if exists leave_requests_on_behalf_of_fkey,
  add constraint leave_requests_raised_by_fkey
    foreign key (raised_by) references public.profiles (id) on delete set null,
  add constraint leave_requests_on_behalf_of_fkey
    foreign key (on_behalf_of) references public.profiles (id) on delete set null;

alter table public.hall_bookings
  drop constraint if exists hall_bookings_decided_by_fkey,
  add constraint hall_bookings_decided_by_fkey
    foreign key (decided_by) references public.profiles (id) on delete set null;

alter table public.room_blocks
  drop constraint if exists room_blocks_created_by_fkey,
  add constraint room_blocks_created_by_fkey
    foreign key (created_by) references public.profiles (id) on delete cascade;

alter table public.hall_bookings
  drop constraint if exists hall_bookings_requested_by_fkey,
  add constraint hall_bookings_requested_by_fkey
    foreign key (requested_by) references public.profiles (id) on delete cascade;

alter table public.meetings
  drop constraint if exists meetings_called_by_fkey,
  add constraint meetings_called_by_fkey
    foreign key (called_by) references public.profiles (id) on delete cascade;

alter table public.claim_approvals
  drop constraint if exists claim_approvals_approver_id_fkey,
  add constraint claim_approvals_approver_id_fkey
    foreign key (approver_id) references public.profiles (id) on delete cascade;

-- ── 16. Push secrets are not readable by support roles ─────────────────────
drop policy if exists push_select_admin on public.push_subscriptions;

-- ── 17. At most one live chair, including a future-dated grant ─────────────
create or replace function app.guard_one_live_chair()
returns trigger
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
begin
  if new.role_key = 'chair'
     and (new.expires_at is null or new.expires_at > now())
     and exists (
       select 1
       from public.user_roles ur
       where ur.role_key = 'chair'
         and ur.user_id <> new.user_id
         and (ur.expires_at is null or ur.expires_at > now())
     ) then
    raise exception 'Only one chair may hold the role at a time'
      using errcode = '42501';
  end if;

  return new;
end;
$$;

drop trigger if exists user_roles_one_chair on public.user_roles;
create trigger user_roles_one_chair
  before insert or update on public.user_roles
  for each row execute function app.guard_one_live_chair();

-- ── 18. Committees: one open committee per kind, replacements allowed ───────
alter table public.scholar_committees
  drop constraint if exists scholar_committees_scholar_id_kind_key;

create unique index if not exists scholar_committees_one_active_idx
  on public.scholar_committees (scholar_id, kind)
  where status = 'active';

-- ── 19. Encrypted fields are text, not bytea ───────────────────────────────
alter table public.profiles
  alter column phone_enc type text using encode(phone_enc, 'escape');

alter table public.reimbursements
  alter column bank_account_enc type text using encode(bank_account_enc, 'escape');

-- ── 20. Meetings remember the hall booking they created ────────────────────
alter table public.meetings
  add column if not exists room_booking_id uuid
    references public.hall_bookings (id) on delete set null;

-- The meeting's convener may release the linked room hold even after the
-- office confirmed it; otherwise cancelling the meeting leaves the room busy.
drop policy if exists hall_bookings_update_meeting on public.hall_bookings;
create policy hall_bookings_update_meeting on public.hall_bookings
  for update to authenticated
  using (
    app.is_member()
    and exists (
      select 1
      from public.meetings m
      where m.room_booking_id = hall_bookings.id
        and m.called_by = auth.uid()
    )
  )
  with check (status in ('requested', 'confirmed', 'cancelled'));

-- ── 21. Indexes for hot foreign keys and filters ───────────────────────────
create index if not exists room_blocks_room_idx
  on public.room_blocks (room_id, starts_at);

create index if not exists server_provisioning_user_idx
  on public.server_provisioning (user_id);

create index if not exists server_provisioning_application_idx
  on public.server_provisioning (application_id);

create index if not exists claim_approvals_approver_idx
  on public.claim_approvals (approver_id);

create index if not exists hall_bookings_decided_by_idx
  on public.hall_bookings (decided_by);

create index if not exists meetings_room_idx
  on public.meetings (room_id, starts_at);

create index if not exists leave_requests_academic_year_idx
  on public.leave_requests (academic_year);

create index if not exists office_requests_status_idx
  on public.office_requests (status, created_at desc);

-- ── 22. Email outbox: a lease so two workers cannot send the same row ──────
alter table public.email_outbox
  add column if not exists claimed_at timestamptz,
  add column if not exists claimed_by text;

-- ── 23. Onboarding approval lease ──────────────────────────────────────────
alter table public.onboarding_applications
  add column if not exists approval_claim_at timestamptz,
  add column if not exists approval_claim_by uuid references public.profiles (id) on delete set null;

-- ── 24. A real rate-limit primitive for the public forms ───────────────────
create or replace function public.consume_rate_limit(
  p_bucket text,
  p_key text,
  p_limit int,
  p_window_seconds int
)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_window timestamptz :=
    to_timestamp(floor(extract(epoch from now()) / greatest(p_window_seconds, 1)) * greatest(p_window_seconds, 1));
  v_count int;
begin
  if p_limit <= 0 or p_window_seconds <= 0 then
    return false;
  end if;

  insert into public.rate_limits (bucket, key_hash, window_start, count, expires_at)
  values (
    p_bucket,
    md5(p_key),
    v_window,
    1,
    v_window + make_interval(secs => p_window_seconds)
  )
  on conflict (bucket, key_hash, window_start)
  do update set count = rate_limits.count + 1
  returning count into v_count;

  delete from public.rate_limits where expires_at < now() - interval '1 day';

  return v_count <= p_limit;
end;
$$;

revoke all on function public.consume_rate_limit(text, text, int, int) from public, anon, authenticated;
grant execute on function public.consume_rate_limit(text, text, int, int) to service_role;

-- ── 25. TA-guide reassignment as one transaction ───────────────────────────
create or replace function public.assign_ta_guide(
  p_scholar uuid,
  p_guide uuid,
  p_reason text
)
returns uuid
language plpgsql
volatile
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  v_actor_role text;
  v_history_id uuid;
begin
  if v_uid is null then
    raise exception 'Not authenticated' using errcode = '28000';
  end if;

  if not (app.is_member() and app.has_any(array['office', 'chair', 'super_admin'])) then
    raise exception 'Forbidden' using errcode = '42501';
  end if;

  if not exists (select 1 from public.profiles p where p.id = p_scholar) then
    raise exception 'Scholar not found' using errcode = '22023';
  end if;

  if not exists (
    select 1 from public.user_roles ur
    where ur.user_id = p_guide
      and ur.role_key = 'prof'
      and (ur.expires_at is null or ur.expires_at > now())
  ) then
    raise exception 'The TA guide must hold a live professor role' using errcode = '22023';
  end if;

  update public.ta_guide_history
     set effective_to = current_date
   where scholar_id = p_scholar
     and effective_to is null;

  insert into public.ta_guide_history (
    scholar_id, ta_guide_id, effective_from, changed_by, reason
  ) values (
    p_scholar, p_guide, current_date, v_uid, nullif(btrim(coalesce(p_reason, '')), '')
  )
  returning id into v_history_id;

  update public.profiles
     set ta_guide_id = p_guide,
         updated_at = now()
   where id = p_scholar;

  v_actor_role := case
    when app.has_role('super_admin') then 'super_admin'
    when app.has_role('chair') then 'chair'
    else 'office'
  end;

  insert into public.audit_log (
    actor_id, actor_role, action, entity_type, entity_id, before, after
  ) values (
    v_uid,
    v_actor_role,
    'ta.guide.assign',
    'profile',
    p_scholar::text,
    null,
    jsonb_build_object('ta_guide_id', p_guide, 'reason', p_reason)
  );

  return v_history_id;
end;
$$;

revoke all on function public.assign_ta_guide(uuid, uuid, text) from public, anon;
grant execute on function public.assign_ta_guide(uuid, uuid, text) to authenticated;

-- 26. Claim return/resubmit marker
alter table public.claims
  add column if not exists returned_at timestamptz,
  add column if not exists resubmitted_at timestamptz;
