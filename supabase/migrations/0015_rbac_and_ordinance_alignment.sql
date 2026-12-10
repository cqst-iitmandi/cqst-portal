-- =============================================================================
--  CQST Portal — 0015_rbac_and_ordinance_alignment.sql
--
--  Forward-only migration addressing:
--    1. Portal status & role authorization helpers (blocked/suspended vs
--       on_hold/alumni vs active) and gated RPCs.
--    2. Leave delegation & approval guards (advisor delegates, chair delegates,
--       no self-approval, faculty/office stage-1 RPCs, transition guards).
--    3. Atomic chair transfer RPC (`public.transfer_chair`).
--    4. IIT Mandi Academic & Leave Ordinance alignment (1 Aug AY boundary,
--       H1/H2 helper, 10-day advance notice, 10 IIT Mandi leave types,
--       non-quota balance sync, ordinance form columns on `leave_requests`).
--    5. Hardened RLS and storage policies across all tables and buckets.
-- =============================================================================

set search_path = public, extensions;

-- =============================================================================
--  1. PORTAL ACCESS, ROLE & AUTHORIZATION HELPERS
-- =============================================================================

create or replace function app.can_access_portal()
returns boolean
language sql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
  select exists (
    select 1
    from public.profiles p
    where p.id = auth.uid()
      and p.status in ('active', 'on_hold', 'alumni')
  );
$$;

create or replace function app.is_member()
returns boolean
language sql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
  select exists (
    select 1
    from public.profiles p
    where p.id = auth.uid()
      and p.status = 'active'
  );
$$;

create or replace function app.roles(p_user uuid default null)
returns text[]
language sql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
  select case
    when auth.uid() is not null and not app.can_access_portal() then '{}'::text[]
    else coalesce(
      (
        select array_agg(distinct ur.role_key order by ur.role_key)
        from public.user_roles ur
        join public.profiles p on p.id = ur.user_id
        where ur.user_id = coalesce(p_user, auth.uid())
          and p.status in ('active', 'on_hold', 'alumni')
          and (ur.expires_at is null or ur.expires_at > now())
      ),
      '{}'::text[]
    )
  end;
$$;

create or replace function app.has_role(p_role text)
returns boolean
language sql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
  select app.can_access_portal()
     and coalesce(p_role = any (app.roles(auth.uid())), false);
$$;

create or replace function app.has_any(p_roles text[])
returns boolean
language sql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
  select app.can_access_portal()
     and coalesce(app.roles(auth.uid()) && p_roles, false);
$$;

create or replace function app.rank()
returns int
language sql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
  select case
    when not app.can_access_portal() then 0
    else coalesce(
      (
        select max(r.rank)
        from public.user_roles ur
        join public.roles r on r.key = ur.role_key
        where ur.user_id = auth.uid()
          and (ur.expires_at is null or ur.expires_at > now())
      ),
      0
    )
  end;
$$;

create or replace function app.can_grant_role(p_role text)
returns boolean
language sql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
  select case
    when not app.is_member() then false
    when not app.has_any(array['super_admin', 'chair']) then false
    when app.has_role('super_admin') then true
    when p_role in ('super_admin', 'chair') then false
    else coalesce(
      (select r.rank from public.roles r where r.key = p_role),
      1000
    ) < app.rank()
  end;
$$;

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
      and aa.effective_from <= current_date
      and (aa.effective_to is null or aa.effective_to >= current_date)
  );
$$;

-- Active delegation held by caller on behalf of p_student's active advisor.
create or replace function app.is_advisor_delegate_for(p_student uuid)
returns boolean
language sql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
  select app.can_access_portal() and exists (
    select 1
    from public.advisor_assignments aa
    join public.leave_delegations d
      on d.delegator_id = aa.advisor_id
    where aa.student_id = p_student
      and aa.effective_from <= current_date
      and (aa.effective_to is null or aa.effective_to >= current_date)
      and d.delegate_id = auth.uid()
      and d.revoked_at is null
      and d.starts_on <= current_date
      and (d.ends_on is null or d.ends_on >= current_date)
      and (d.scope = '{}'::jsonb or d.scope->>'advisor_group' = p_student::text)
  );
$$;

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
  );
$$;

create or replace function app.can_view_leave(p_request uuid)
returns boolean
language sql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
  select app.can_access_portal() and exists (
    select 1
    from public.leave_requests r
    where r.id = p_request
      and (
        r.applicant_id = auth.uid()
        or r.raised_by = auth.uid()
        or app.is_advisor_of(r.applicant_id)
        or app.is_advisor_delegate_for(r.applicant_id)
        or app.is_chair_delegate()
        or app.has_any(array['chair', 'office', 'super_admin'])
      )
  );
$$;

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

  return app.has_any(array['chair', 'super_admin']) or app.is_chair_delegate();
end;
$$;

create or replace function app.can_view_conference(p_request uuid)
returns boolean
language sql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
  select app.can_access_portal() and exists (
    select 1
    from public.conference_requests cr
    where cr.id = p_request
      and (
        cr.applicant_id = auth.uid()
        or app.is_advisor_of(cr.applicant_id)
        or app.has_any(array['chair', 'office', 'super_admin'])
      )
  );
$$;

create or replace function app.can_approve_conference(p_request uuid)
returns boolean
language sql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
  select app.is_member() and exists (
    select 1
    from public.conference_requests cr
    where cr.id = p_request
      and cr.applicant_id <> auth.uid()
      and (
        (cr.status = 'advisor_review'
          and (app.is_advisor_of(cr.applicant_id)
               or app.is_advisor_delegate_for(cr.applicant_id)
               or app.has_any(array['chair', 'super_admin'])))
        or (cr.status = 'chair_review'
          and (app.has_any(array['chair', 'super_admin']) or app.is_chair_delegate()))
      )
  );
$$;

create or replace function app.can_view_event(p_event uuid)
returns boolean
language sql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
  select app.can_access_portal() and exists (
    select 1
    from public.events e
    where e.id = p_event
      and (
        e.status = 'published'
        or e.created_by = auth.uid()
        or app.has_any(array['chair', 'office', 'super_admin'])
      )
  );
$$;

create or replace function app.can_manage_event(p_event uuid)
returns boolean
language sql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
  select app.is_member() and exists (
    select 1
    from public.events e
    where e.id = p_event
      and (
        e.created_by = auth.uid()
        or app.has_any(array['chair', 'office', 'super_admin'])
      )
  );
$$;

create or replace function app.can_view_announcement(p_announcement uuid)
returns boolean
language sql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
  select app.can_access_portal() and exists (
    select 1
    from public.announcements a
    where a.id = p_announcement
      and (
        a.created_by = auth.uid()
        or app.has_any(array['chair', 'office', 'super_admin'])
        or (
          a.status = 'published'
          and (a.published_at is null or a.published_at <= now())
          and (a.expires_at is null or a.expires_at > now())
          and (
            a.audience = 'all'
            or exists (
              select 1
              from public.announcement_targets t
              where t.announcement_id = a.id
                and (
                  t.target_type = 'all'
                  or (t.target_type = 'role' and app.has_role(t.target_value))
                  or (t.target_type = 'user' and t.target_value = auth.uid()::text)
                  or (
                    t.target_type = 'advisor_group'
                    and t.target_value ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
                    and (
                      t.target_value::uuid = auth.uid()
                      or exists (
                        select 1
                        from public.advisor_assignments aa
                        where aa.advisor_id = t.target_value::uuid
                          and aa.student_id = auth.uid()
                          and aa.effective_from <= current_date
                          and (aa.effective_to is null or aa.effective_to >= current_date)
                      )
                    )
                  )
                  or (
                    t.target_type = 'project'
                    and t.target_value ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
                    and exists (
                      select 1
                      from public.project_members pm
                      where pm.project_id = t.target_value::uuid
                        and pm.user_id = auth.uid()
                        and pm.status = 'active'
                    )
                  )
                )
            )
          )
        )
      )
  );
$$;

create or replace function app.can_view_email(p_message uuid)
returns boolean
language sql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
  select app.can_access_portal() and exists (
    select 1
    from public.email_messages m
    where m.id = p_message
      and (
        app.has_any(array['office', 'chair', 'super_admin'])
        or m.from_email = app.my_email()
        or app.my_email() = any (m.to_emails)
        or app.my_email() = any (m.cc_emails)
        or (m.linked_entity_type = 'leave_request' and app.can_view_leave(m.linked_entity_id))
        or (m.linked_entity_type = 'conference_request' and app.can_view_conference(m.linked_entity_id))
      )
  );
$$;

create or replace function app.is_project_lead(p_project uuid)
returns boolean
language sql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
  select app.can_access_portal() and exists (
    select 1
    from public.projects p
    where p.id = p_project
      and (
        p.pi_id = auth.uid()
        or exists (
          select 1
          from public.project_members pm
          where pm.project_id = p_project
            and pm.user_id = auth.uid()
            and pm.status = 'active'
            and pm.member_role in ('pi', 'co_pi')
        )
      )
  );
$$;

create or replace function app.can_view_project(p_project uuid)
returns boolean
language sql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
  select app.can_access_portal() and exists (
    select 1
    from public.projects p
    where p.id = p_project
      and (
        p.pi_id = auth.uid()
        or exists (
          select 1
          from public.project_members pm
          where pm.project_id = p_project
            and pm.user_id = auth.uid()
            and pm.status <> 'rejected'
        )
        or app.has_any(array['chair', 'office', 'super_admin'])
      )
  );
$$;

revoke all on function app.can_access_portal() from public;
grant execute on function app.can_access_portal() to authenticated, service_role;

revoke all on function app.is_advisor_delegate_for(uuid) from public;
grant execute on function app.is_advisor_delegate_for(uuid) to authenticated, service_role;

-- =============================================================================
--  2. ACADEMIC YEAR (1 AUGUST) & PUBLIC RPCS
-- =============================================================================

-- IIT Mandi Ordinance Clause 3: Academic year runs 1 August – 31 July.
create or replace function app.academic_year_for(p_date date)
returns text
language sql
immutable
as $$
  select case
    when extract(month from p_date) >= 8 then
      extract(year from p_date)::int::text || '-' ||
      lpad(((extract(year from p_date)::int + 1) % 100)::text, 2, '0')
    else
      (extract(year from p_date)::int - 1)::text || '-' ||
      lpad((extract(year from p_date)::int % 100)::text, 2, '0')
  end;
$$;

-- First half: Aug–Jan (1); Second half: Feb–Jul (2).
create or replace function app.academic_half_for(p_date date)
returns smallint
language sql
immutable
as $$
  select case
    when extract(month from p_date) >= 8 or extract(month from p_date) = 1 then 1::smallint
    else 2::smallint
  end;
$$;

revoke all on function app.academic_half_for(date) from public;
grant execute on function app.academic_half_for(date) to authenticated, service_role;

create or replace function public.leave_balance_for(
  p_user uuid default null,
  p_year text default null
)
returns json
language plpgsql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_uid  uuid := auth.uid();
  v_user uuid := coalesce(p_user, auth.uid());
  v_year text := coalesce(p_year, app.academic_year_for(current_date));
  v_row  public.leave_balances%rowtype;
begin
  if v_uid is null then
    raise exception 'Not authenticated' using errcode = '28000';
  end if;

  if not app.can_access_portal() then
    raise exception 'Forbidden' using errcode = '42501';
  end if;

  if v_user <> v_uid
     and not (
       app.is_advisor_of(v_user)
       or app.is_advisor_delegate_for(v_user)
       or app.has_any(array['chair', 'office', 'super_admin'])
     ) then
    raise exception 'Not authorised to read this balance' using errcode = '42501';
  end if;

  select * into v_row
  from public.leave_balances b
  where b.user_id = v_user and b.academic_year = v_year;

  if not found then
    return json_build_object(
      'user_id', v_user,
      'academic_year', v_year,
      'entitled_days', 30,
      'used_days', 0,
      'pending_days', 0,
      'carry_forward_days', 0,
      'available_days', 30,
      'had_record', false
    );
  end if;

  return json_build_object(
    'user_id', v_row.user_id,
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

create or replace function public.dashboard_summary(p_user uuid default null)
returns json
language plpgsql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_uid        uuid := auth.uid();
  v_user       uuid := coalesce(p_user, auth.uid());
  v_year       text;
  v_balance    json;
  v_pending    int;
  v_upcoming   int;
  v_unread     int;
  v_open_own   int;
  v_roles      text[];
begin
  if v_uid is null then
    raise exception 'Not authenticated' using errcode = '28000';
  end if;

  if not app.can_access_portal() then
    raise exception 'Forbidden' using errcode = '42501';
  end if;

  if v_user <> v_uid and not app.has_any(array['chair', 'office', 'super_admin']) then
    raise exception 'Not authorised to read this dashboard' using errcode = '42501';
  end if;

  v_year := app.academic_year_for(current_date);
  v_balance := public.leave_balance_for(v_user, v_year);
  v_roles := app.roles(v_user);

  select count(*) into v_open_own
  from public.leave_requests r
  where r.applicant_id = v_user
    and r.status in ('submitted', 'advisor_review', 'chair_review');

  select count(*) into v_pending
  from public.leave_requests r
  where r.status in ('submitted', 'advisor_review', 'chair_review')
    and app.can_approve_leave(r.id);

  select count(*) into v_upcoming
  from public.events e
  where e.status = 'published'
    and e.starts_at >= now()
    and e.starts_at < now() + interval '30 days';

  select count(*) into v_unread
  from public.notifications n
  where n.user_id = v_user and n.read_at is null;

  return json_build_object(
    'user_id', v_user,
    'academic_year', v_year,
    'roles', to_json(v_roles),
    'rank', app.rank(),
    'balance', v_balance,
    'open_own_requests', v_open_own,
    'pending_approvals', v_pending,
    'upcoming_events', v_upcoming,
    'unread_notifications', v_unread,
    'generated_at', now()
  );
end;
$$;

create or replace function public.verify_approval_chain(p_request uuid)
returns table (ok boolean, broken_at uuid)
language plpgsql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_uid      uuid := auth.uid();
  v_prev     text;
  v_expected text;
  v_row      record;
  v_seen     int := 0;
begin
  if v_uid is null then
    raise exception 'Not authenticated' using errcode = '28000';
  end if;

  if not app.can_access_portal() then
    raise exception 'Forbidden' using errcode = '42501';
  end if;

  if not app.can_view_leave(p_request) then
    raise exception 'Not authorised to verify this request' using errcode = '42501';
  end if;

  v_prev := null;

  for v_row in
    select a.id,
           a.request_id,
           a.stage,
           a.attempt,
           a.approver_id,
           a.decision,
           a.comments,
           a.decided_at,
           a.signature_hash,
           a.prev_chain_hash
    from public.leave_approvals a
    where a.request_id = p_request
    order by a.seq asc
  loop
    v_expected := app.approval_signature(
      v_row.request_id,
      v_row.stage,
      v_row.attempt,
      v_row.approver_id,
      v_row.decision,
      v_row.comments,
      v_row.decided_at,
      v_prev
    );

    if v_expected is distinct from v_row.signature_hash
       or v_row.prev_chain_hash is distinct from v_prev then
      return query select false, v_row.id;
      return;
    end if;

    v_prev := v_row.signature_hash;
    v_seen := v_seen + 1;
  end loop;

  return query select true, null::uuid;
end;
$$;

create or replace function public.leave_applicant_is_faculty(p_user uuid)
returns boolean
language plpgsql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
begin
  if auth.uid() is null then
    raise exception 'Not authenticated' using errcode = '28000';
  end if;

  if not app.can_access_portal() then
    raise exception 'Forbidden' using errcode = '42501';
  end if;

  if p_user is null then
    return false;
  end if;

  if p_user <> auth.uid()
     and not (
       app.has_any(array['office', 'chair', 'super_admin'])
       or app.is_advisor_of(p_user)
       or app.is_advisor_delegate_for(p_user)
     ) then
    raise exception 'Forbidden' using errcode = '42501';
  end if;

  return exists (
    select 1
    from public.user_roles ur
    where ur.user_id = p_user
      and ur.role_key in ('prof', 'office')
      and (ur.expires_at is null or ur.expires_at > now())
  );
end;
$$;

create or replace function public.leave_faculty_ids(p_users uuid[])
returns uuid[]
language plpgsql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_result uuid[];
begin
  if auth.uid() is null then
    raise exception 'Not authenticated' using errcode = '28000';
  end if;

  if not app.can_access_portal() then
    raise exception 'Forbidden' using errcode = '42501';
  end if;

  if p_users is null or coalesce(array_length(p_users, 1), 0) = 0 then
    return '{}'::uuid[];
  end if;

  select coalesce(array_agg(distinct ur.user_id), '{}'::uuid[])
    into v_result
    from public.user_roles ur
   where ur.user_id = any (p_users)
     and ur.role_key in ('prof', 'office')
     and (ur.expires_at is null or ur.expires_at > now())
     and (
       ur.user_id = auth.uid()
       or app.has_any(array['office', 'chair', 'super_admin'])
       or app.is_advisor_of(ur.user_id)
       or app.is_advisor_delegate_for(ur.user_id)
     );

  return v_result;
end;
$$;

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

  insert into public.user_roles (user_id, role_key, scope, granted_by)
  values (p_target, 'chair', '{}'::jsonb, v_uid)
  on conflict (user_id, role_key, coalesce(scope, '{}'::jsonb)) do update
    set expires_at = null,
        granted_by = excluded.granted_by,
        granted_at = now();

  v_actor_role := case when app.has_role('super_admin') then 'super_admin' else 'office' end;

  insert into public.audit_log (
    actor_id,
    actor_role,
    action,
    entity_type,
    entity_id,
    before,
    after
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

revoke all on function public.leave_balance_for(uuid, text) from public, anon;
grant execute on function public.leave_balance_for(uuid, text) to authenticated, service_role;

revoke all on function public.dashboard_summary(uuid) from public, anon;
grant execute on function public.dashboard_summary(uuid) to authenticated, service_role;

revoke all on function public.verify_approval_chain(uuid) from public, anon;
grant execute on function public.verify_approval_chain(uuid) to authenticated, service_role;

revoke all on function public.leave_applicant_is_faculty(uuid) from public, anon;
grant execute on function public.leave_applicant_is_faculty(uuid) to authenticated, service_role;

revoke all on function public.leave_faculty_ids(uuid[]) from public, anon;
grant execute on function public.leave_faculty_ids(uuid[]) to authenticated, service_role;

revoke all on function public.transfer_chair(uuid, text) from public, anon;
grant execute on function public.transfer_chair(uuid, text) to authenticated;

-- =============================================================================
--  3. ORDINANCE SETTINGS, LEAVE TYPES, LEAVE REQUEST COLUMNS & BALANCE SYNC
-- =============================================================================

insert into public.app_settings (key, value, description) values
  ('academic_year_start', '"08-01"'::jsonb, 'Month-day the academic year begins (August 1 -> July 31).'),
  ('leave.advance_notice_days', '10'::jsonb, 'Minimum days prior to start date required for non-emergency leave applications (IIT Mandi Clause 1).')
on conflict (key) do update
  set value       = excluded.value,
      description = excluded.description;

alter table public.leave_types
  add column if not exists continuous_stretch_cap numeric(5, 2),
  add column if not exists advance_notice_days int not null default 0,
  add column if not exists applicable_roles text[];

alter table public.leave_types
  drop constraint if exists leave_types_stretch_cap;
alter table public.leave_types
  add constraint leave_types_stretch_cap
  check (continuous_stretch_cap is null or continuous_stretch_cap > 0);

alter table public.leave_types
  drop constraint if exists leave_types_advance_notice;
alter table public.leave_types
  add constraint leave_types_advance_notice
  check (advance_notice_days >= 0);

insert into public.leave_types (
  key, label, requires_document, document_required_above_days,
  max_days_per_instance, sub_cap_days, counts_against_quota,
  continuous_stretch_cap, advance_notice_days, applicable_roles,
  sort_order, active
) values
  ('personal',  'Personal Leave',                       false, null,  21.0,  null,  true,  21.0,  10, array['phd', 'mtech', 'project_staff'],  5, true),
  ('casual',    'Casual Leave',                         false, null,   3.0,   8.0,  true,  null,   0, array['prof', 'office'],                10, true),
  ('medical',   'Medical Leave',                        true,  0.0,   30.0,  30.0,  false, null,   0, null,                                   20, true),
  ('vacation',  'Vacation',                             false, null,  10.0,  null,  true,  null,  10, array['prof', 'office'],                30, true),
  ('duty',      'Duty Leave (conference, coursework)',  false, null,  15.0,  null,  false, null,  10, null,                                   40, true),
  ('research',  'Research Visit',                       true,  null,  30.0,  null,  false, null,  10, array['phd', 'mtech', 'project_staff'], 50, true),
  ('maternity', 'Maternity Leave',                      true,  0.0,  180.0,  null,  false, 180.0, 10, array['phd', 'mtech', 'project_staff'], 55, true),
  ('paternity', 'Paternity Leave',                      true,  0.0,   15.0,  null,  false,  15.0, 10, array['phd', 'mtech', 'project_staff'], 56, true),
  ('special',   'Special Leave (bereavement, family)',  true,  null,  10.0,  10.0,  true,  null,   0, null,                                   60, true),
  ('half_day',  'Half Day',                             false, null,   0.5,  null,  true,  null,   0, null,                                   70, true)
on conflict (key) do update
  set label                        = excluded.label,
      requires_document            = excluded.requires_document,
      document_required_above_days = excluded.document_required_above_days,
      max_days_per_instance        = excluded.max_days_per_instance,
      sub_cap_days                 = excluded.sub_cap_days,
      counts_against_quota         = excluded.counts_against_quota,
      continuous_stretch_cap       = excluded.continuous_stretch_cap,
      advance_notice_days          = excluded.advance_notice_days,
      applicable_roles             = excluded.applicable_roles,
      sort_order                   = excluded.sort_order,
      active                       = excluded.active;

alter table public.leave_requests
  add column if not exists leaving_station boolean not null default false,
  add column if not exists ta_duty_held boolean not null default false,
  add column if not exists ta_supervisor_name text,
  add column if not exists ta_arrangement text,
  add column if not exists apc_dc_note text,
  add column if not exists medical_officer_verified boolean not null default false,
  add column if not exists fitness_certificate_submitted boolean not null default false,
  add column if not exists emergency_exception boolean not null default false,
  add column if not exists emergency_reason text,
  add column if not exists sanctioning_authority text not null default 'chair',
  add column if not exists prior_sanction_acknowledged boolean not null default true;

alter table public.leave_requests
  drop constraint if exists leave_requests_sanctioning_authority_check;
alter table public.leave_requests
  add constraint leave_requests_sanctioning_authority_check
  check (sanctioning_authority in ('chair', 'dean_academics'));

-- Balance sync: only `leave_types.counts_against_quota = true` contributes to
-- `leave_balances`. Check both old.leave_type and new.leave_type on UPDATE.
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
begin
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
    insert into public.leave_balances (user_id, academic_year)
    values (new.applicant_id, v_year)
    on conflict (user_id, academic_year) do nothing;

    update public.leave_balances
       set pending_days = pending_days
                          + case when v_new_bucket = 'pending' then new.total_days else 0 end,
           used_days = used_days
                          + case when v_new_bucket = 'used' then new.total_days else 0 end,
           updated_at = now()
     where user_id = new.applicant_id and academic_year = v_year;

    return new;
  end if;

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
     and old.applicant_id = new.applicant_id then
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
     where user_id = old.applicant_id
       and academic_year = coalesce(old.academic_year, app.academic_year_for(old.starts_on));
  end if;

  if v_new_bucket <> 'none' then
    v_year := coalesce(new.academic_year, app.academic_year_for(new.starts_on));
    insert into public.leave_balances (user_id, academic_year)
    values (new.applicant_id, v_year)
    on conflict (user_id, academic_year) do nothing;

    update public.leave_balances
       set pending_days = pending_days
                          + case when v_new_bucket = 'pending' then new.total_days else 0 end,
           used_days = used_days
                          + case when v_new_bucket = 'used' then new.total_days else 0 end,
           updated_at = now()
     where user_id = new.applicant_id and academic_year = v_year;
  end if;

  return new;
end;
$$;

-- Recompute academic_year and rebuild leave_balances cleanly before resuming live triggers.
alter table public.leave_requests disable trigger trg_leave_requests_03_balance;

update public.leave_requests
   set academic_year = app.academic_year_for(starts_on)
 where academic_year is distinct from app.academic_year_for(starts_on);

insert into public.leave_balances (user_id, academic_year)
select distinct r.applicant_id, app.academic_year_for(r.starts_on)
  from public.leave_requests r
  join public.leave_types lt on lt.key = r.leave_type
 where lt.counts_against_quota = true
   and app.leave_balance_bucket(r.status) <> 'none'
on conflict (user_id, academic_year) do nothing;

with recomputed as (
  select r.applicant_id as user_id,
         coalesce(r.academic_year, app.academic_year_for(r.starts_on)) as academic_year,
         coalesce(sum(case when lt.counts_against_quota and app.leave_balance_bucket(r.status) = 'used' then r.total_days else 0 end), 0) as used_days,
         coalesce(sum(case when lt.counts_against_quota and app.leave_balance_bucket(r.status) = 'pending' then r.total_days else 0 end), 0) as pending_days
    from public.leave_requests r
    join public.leave_types lt on lt.key = r.leave_type
   group by r.applicant_id, coalesce(r.academic_year, app.academic_year_for(r.starts_on))
)
update public.leave_balances b
   set used_days    = coalesce(rec.used_days, 0),
       pending_days = coalesce(rec.pending_days, 0),
       updated_at   = now()
  from recomputed rec
 where b.user_id = rec.user_id
   and b.academic_year = rec.academic_year;

update public.leave_balances b
   set used_days    = 0,
       pending_days = 0,
       updated_at   = now()
 where not exists (
   select 1
   from public.leave_requests r
   join public.leave_types lt on lt.key = r.leave_type
   where r.applicant_id = b.user_id
     and coalesce(r.academic_year, app.academic_year_for(r.starts_on)) = b.academic_year
     and lt.counts_against_quota = true
     and app.leave_balance_bucket(r.status) <> 'none'
 );

alter table public.leave_requests enable trigger trg_leave_requests_03_balance;

-- Transition & mutation guard for leave_requests.
create or replace function app.guard_leave_request_update()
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

  if old.status in ('completed', 'rejected', 'withdrawn', 'cancelled') then
    if new.status <> old.status then
      raise exception 'Closed leave requests cannot change status' using errcode = '42501';
    end if;
  end if;

  if old.status in ('approved', 'active', 'completed', 'rejected', 'withdrawn', 'cancelled')
     and new.status in ('draft', 'submitted', 'advisor_review', 'chair_review', 'returned') then
    raise exception 'Leave requests cannot return to pending or draft states once decided'
      using errcode = '42501';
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

drop trigger if exists trg_leave_requests_01b_guard on public.leave_requests;
create trigger trg_leave_requests_01b_guard
  before update on public.leave_requests
  for each row execute function app.guard_leave_request_update();

-- =============================================================================
--  4. HARDENED DIRECTORY VIEW, TRIGGERS & RLS POLICIES
-- =============================================================================

create or replace view public.directory
with (security_invoker = false)
as
  select
    p.id,
    p.email::text as email,
    p.full_name,
    p.display_name,
    p.role_title,
    p.department,
    p.avatar_path
  from public.profiles p
  where p.status = 'active'
    and app.can_access_portal();

-- Expanded column guard on profiles.
create or replace function app.guard_profile_columns()
returns trigger
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null or v_uid <> old.id then
    return new;
  end if;

  if not app.has_any(array['chair', 'super_admin']) then
    if new.status <> old.status
       or new.email <> old.email
       or new.roll_number is distinct from old.roll_number
       or new.joined_on is distinct from old.joined_on
       or new.funding_source is distinct from old.funding_source
       or new.consent_at is distinct from old.consent_at then
      raise exception 'Only the office or an administrator may change status, email, roll number, joining date, funding source or consent timestamp'
        using errcode = '42501';
    end if;
  end if;

  return new;
end;
$$;

-- --- Identity tables ---------------------------------------------------------

drop policy if exists profiles_select on public.profiles;
create policy profiles_select on public.profiles
  for select to authenticated
  using (
    app.can_access_portal()
    and (
      id = auth.uid()
      or app.is_advisor_of(id)
      or app.has_any(array['chair', 'office', 'super_admin'])
    )
  );

drop policy if exists profiles_update_self on public.profiles;
create policy profiles_update_self on public.profiles
  for update to authenticated
  using (app.is_member() and id = auth.uid())
  with check (app.is_member() and id = auth.uid());

drop policy if exists profiles_update_admin on public.profiles;
create policy profiles_update_admin on public.profiles
  for update to authenticated
  using (
    app.is_member()
    and (
      app.has_role('super_admin')
      or (
        app.has_role('chair')
        and not exists (
          select 1
          from public.user_roles ur
          where ur.user_id = profiles.id
            and ur.role_key = 'super_admin'
            and (ur.expires_at is null or ur.expires_at > now())
        )
      )
    )
  )
  with check (
    app.is_member()
    and (
      app.has_role('super_admin')
      or (
        app.has_role('chair')
        and not exists (
          select 1
          from public.user_roles ur
          where ur.user_id = profiles.id
            and ur.role_key = 'super_admin'
            and (ur.expires_at is null or ur.expires_at > now())
        )
      )
    )
  );

drop policy if exists roles_select on public.roles;
create policy roles_select on public.roles
  for select to authenticated
  using (app.can_access_portal());

drop policy if exists roles_write on public.roles;
create policy roles_write on public.roles
  for all to authenticated
  using (app.is_member() and app.has_role('super_admin'))
  with check (app.is_member() and app.has_role('super_admin'));

drop policy if exists user_roles_select on public.user_roles;
create policy user_roles_select on public.user_roles
  for select to authenticated
  using (
    app.can_access_portal()
    and (user_id = auth.uid() or app.has_any(array['chair', 'super_admin']))
  );

drop policy if exists user_roles_insert on public.user_roles;
create policy user_roles_insert on public.user_roles
  for insert to authenticated
  with check (
    app.is_member()
    and user_id <> auth.uid()
    and app.can_grant_role(role_key)
    and (granted_by is null or granted_by = auth.uid())
    and (
      app.has_role('super_admin')
      or not exists (
        select 1
        from public.user_roles ur
        where ur.user_id = user_roles.user_id
          and ur.role_key = 'super_admin'
          and (ur.expires_at is null or ur.expires_at > now())
      )
    )
  );

drop policy if exists user_roles_update on public.user_roles;
create policy user_roles_update on public.user_roles
  for update to authenticated
  using (
    app.is_member()
    and user_id <> auth.uid()
    and app.can_grant_role(role_key)
    and (
      app.has_role('super_admin')
      or not exists (
        select 1
        from public.user_roles ur
        where ur.user_id = user_roles.user_id
          and ur.role_key = 'super_admin'
          and (ur.expires_at is null or ur.expires_at > now())
      )
    )
  )
  with check (
    app.is_member()
    and user_id <> auth.uid()
    and app.can_grant_role(role_key)
    and (
      app.has_role('super_admin')
      or not exists (
        select 1
        from public.user_roles ur
        where ur.user_id = user_roles.user_id
          and ur.role_key = 'super_admin'
          and (ur.expires_at is null or ur.expires_at > now())
      )
    )
  );

drop policy if exists user_roles_delete on public.user_roles;
create policy user_roles_delete on public.user_roles
  for delete to authenticated
  using (
    app.is_member()
    and user_id <> auth.uid()
    and app.can_grant_role(role_key)
    and (
      app.has_role('super_admin')
      or not exists (
        select 1
        from public.user_roles ur
        where ur.user_id = user_roles.user_id
          and ur.role_key = 'super_admin'
          and (ur.expires_at is null or ur.expires_at > now())
      )
    )
  );

drop policy if exists advisor_assignments_select on public.advisor_assignments;
create policy advisor_assignments_select on public.advisor_assignments
  for select to authenticated
  using (
    app.can_access_portal()
    and (
      student_id = auth.uid()
      or advisor_id = auth.uid()
      or app.has_any(array['chair', 'office', 'super_admin'])
    )
  );

drop policy if exists advisor_assignments_write on public.advisor_assignments;
create policy advisor_assignments_write on public.advisor_assignments
  for all to authenticated
  using (app.is_member() and app.has_any(array['office', 'chair', 'super_admin']))
  with check (app.is_member() and app.has_any(array['office', 'chair', 'super_admin']));

drop policy if exists invitations_select on public.invitations;
create policy invitations_select on public.invitations
  for select to authenticated
  using (
    app.can_access_portal()
    and (
      app.has_any(array['office', 'chair', 'super_admin'])
      or email = app.my_email()
    )
  );

drop policy if exists invitations_insert on public.invitations;
create policy invitations_insert on public.invitations
  for insert to authenticated
  with check (
    app.is_member()
    and invited_by = auth.uid()
    and (
      app.has_role('super_admin')
      or (app.has_role('office') and role_key <> 'super_admin')
      or (app.has_role('chair') and role_key not in ('super_admin', 'chair'))
      or (app.has_role('prof') and role_key = 'project_staff')
    )
  );

drop policy if exists invitations_update on public.invitations;
create policy invitations_update on public.invitations
  for update to authenticated
  using (
    app.is_member()
    and (
      app.has_role('super_admin')
      or (app.has_role('office') and role_key <> 'super_admin')
      or (app.has_role('chair') and role_key not in ('super_admin', 'chair'))
      or (app.has_role('prof') and role_key = 'project_staff' and invited_by = auth.uid())
    )
  )
  with check (
    app.is_member()
    and (
      app.has_role('super_admin')
      or (app.has_role('office') and role_key <> 'super_admin')
      or (app.has_role('chair') and role_key not in ('super_admin', 'chair'))
      or (app.has_role('prof') and role_key = 'project_staff' and invited_by = auth.uid())
    )
  );

drop policy if exists auth_events_select on public.auth_events;
create policy auth_events_select on public.auth_events
  for select to authenticated
  using (
    app.can_access_portal()
    and (user_id = auth.uid() or app.has_any(array['chair', 'super_admin']))
  );

drop policy if exists consent_records_select on public.consent_records;
create policy consent_records_select on public.consent_records
  for select to authenticated
  using (
    app.can_access_portal()
    and (user_id = auth.uid() or app.has_any(array['chair', 'super_admin']))
  );

drop policy if exists consent_records_insert on public.consent_records;
create policy consent_records_insert on public.consent_records
  for insert to authenticated
  with check (app.is_member() and user_id = auth.uid());

-- --- Leave tables ------------------------------------------------------------

drop policy if exists leave_types_select on public.leave_types;
create policy leave_types_select on public.leave_types
  for select to authenticated
  using (app.can_access_portal());

drop policy if exists leave_types_write on public.leave_types;
create policy leave_types_write on public.leave_types
  for all to authenticated
  using (app.is_member() and app.has_role('super_admin'))
  with check (app.is_member() and app.has_role('super_admin'));

drop policy if exists leave_balances_select on public.leave_balances;
create policy leave_balances_select on public.leave_balances
  for select to authenticated
  using (
    app.can_access_portal()
    and (
      user_id = auth.uid()
      or app.is_advisor_of(user_id)
      or app.is_advisor_delegate_for(user_id)
      or app.has_any(array['chair', 'office', 'super_admin'])
    )
  );

drop policy if exists leave_balances_insert on public.leave_balances;
create policy leave_balances_insert on public.leave_balances
  for insert to authenticated
  with check (app.is_member() and app.has_role('super_admin'));

drop policy if exists leave_balances_update on public.leave_balances;
create policy leave_balances_update on public.leave_balances
  for update to authenticated
  using (app.is_member() and app.has_role('super_admin'))
  with check (app.is_member() and app.has_role('super_admin'));

drop policy if exists leave_requests_select on public.leave_requests;
create policy leave_requests_select on public.leave_requests
  for select to authenticated
  using (
    app.can_access_portal()
    and (
      applicant_id = auth.uid()
      or raised_by = auth.uid()
      or app.is_advisor_of(applicant_id)
      or app.is_advisor_delegate_for(applicant_id)
      or app.is_chair_delegate()
      or app.has_any(array['chair', 'office', 'super_admin'])
    )
  );

drop policy if exists leave_requests_insert on public.leave_requests;
create policy leave_requests_insert on public.leave_requests
  for insert to authenticated
  with check (
    app.is_member()
    and status = 'draft'
    and raised_by = auth.uid()
    and on_behalf_of = applicant_id
    and (
      (
        applicant_id = auth.uid()
        and app.has_any(array['phd', 'mtech', 'project_staff', 'office', 'prof'])
        and not app.has_role('chair')
      )
      or app.has_any(array['office', 'super_admin'])
    )
  );

drop policy if exists leave_requests_update_own on public.leave_requests;
create policy leave_requests_update_own on public.leave_requests
  for update to authenticated
  using (
    app.is_member()
    and applicant_id = auth.uid()
    and status in ('draft', 'returned', 'advisor_review')
  )
  with check (
    app.is_member()
    and applicant_id = auth.uid()
    and status in ('draft', 'returned', 'submitted', 'advisor_review', 'withdrawn')
    and (status <> 'submitted' or current_stage = 1)
    and (status <> 'withdrawn' or current_stage = 0)
  );

drop policy if exists leave_requests_update_decision on public.leave_requests;
create policy leave_requests_update_decision on public.leave_requests
  for update to authenticated
  using (app.is_member() and app.can_approve_leave(id))
  with check (
    app.is_member()
    and applicant_id <> auth.uid()
    and status in ('advisor_review', 'chair_review', 'approved', 'returned', 'rejected')
    and (
      app.has_any(array['chair', 'office', 'prof', 'super_admin'])
      or app.is_advisor_delegate_for(applicant_id)
      or app.is_chair_delegate()
    )
  );

drop policy if exists leave_approvals_select on public.leave_approvals;
create policy leave_approvals_select on public.leave_approvals
  for select to authenticated
  using (
    app.can_access_portal()
    and (
      approver_id = auth.uid()
      or exists (
        select 1
        from public.leave_requests r
        where r.id = leave_approvals.request_id
          and (
            r.applicant_id = auth.uid()
            or r.raised_by = auth.uid()
            or app.is_advisor_of(r.applicant_id)
            or app.is_advisor_delegate_for(r.applicant_id)
            or app.is_chair_delegate()
            or app.has_any(array['chair', 'office', 'super_admin'])
          )
      )
    )
  );

drop policy if exists leave_approvals_insert on public.leave_approvals;
create policy leave_approvals_insert on public.leave_approvals
  for insert to authenticated
  with check (
    app.is_member()
    and approver_id = auth.uid()
    and app.can_approve_leave(request_id)
    and exists (
      select 1
      from public.leave_requests r
      where r.id = request_id
        and r.current_stage = leave_approvals.stage
        and r.applicant_id <> auth.uid()
    )
  );

drop policy if exists leave_comments_select on public.leave_comments;
create policy leave_comments_select on public.leave_comments
  for select to authenticated
  using (
    app.can_access_portal()
    and app.can_view_leave(request_id)
    and (
      visibility = 'participants'
      or app.has_any(array['office', 'chair', 'super_admin'])
    )
  );

drop policy if exists leave_comments_insert on public.leave_comments;
create policy leave_comments_insert on public.leave_comments
  for insert to authenticated
  with check (
    app.is_member()
    and author_id = auth.uid()
    and app.can_view_leave(request_id)
    and (
      visibility = 'participants'
      or app.has_any(array['office', 'chair', 'super_admin'])
    )
  );

drop policy if exists leave_delegations_select on public.leave_delegations;
create policy leave_delegations_select on public.leave_delegations
  for select to authenticated
  using (
    app.can_access_portal()
    and (
      delegator_id = auth.uid()
      or delegate_id = auth.uid()
      or app.has_any(array['chair', 'super_admin'])
    )
  );

drop policy if exists leave_delegations_write on public.leave_delegations;
create policy leave_delegations_write on public.leave_delegations
  for all to authenticated
  using (
    app.is_member()
    and (
      (delegator_id = auth.uid() and app.has_any(array['prof', 'chair', 'super_admin']))
      or app.has_any(array['chair', 'super_admin'])
    )
  )
  with check (
    app.is_member()
    and (
      (delegator_id = auth.uid() and app.has_any(array['prof', 'chair', 'super_admin']))
      or app.has_any(array['chair', 'super_admin'])
    )
  );

drop policy if exists leave_attachments_select on public.leave_attachments;
create policy leave_attachments_select on public.leave_attachments
  for select to authenticated
  using (app.can_access_portal() and app.can_view_leave(request_id));

drop policy if exists leave_attachments_insert on public.leave_attachments;
create policy leave_attachments_insert on public.leave_attachments
  for insert to authenticated
  with check (
    app.is_member()
    and uploaded_by = auth.uid()
    and exists (
      select 1
      from public.leave_requests r
      where r.id = request_id
        and r.status in ('draft', 'returned')
        and (r.applicant_id = auth.uid() or r.raised_by = auth.uid())
    )
  );

drop policy if exists leave_attachments_delete on public.leave_attachments;
create policy leave_attachments_delete on public.leave_attachments
  for delete to authenticated
  using (
    app.is_member()
    and uploaded_by = auth.uid()
    and exists (
      select 1
      from public.leave_requests r
      where r.id = request_id
        and r.status in ('draft', 'returned')
        and (r.applicant_id = auth.uid() or r.raised_by = auth.uid())
    )
  );

-- --- Claims & Claim Items ----------------------------------------------------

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

  if not app.has_any(array['super_admin', 'chair', 'office'])
     or auth.uid() = old.claimant_id then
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

drop trigger if exists claims_column_guard on public.claims;
create trigger claims_column_guard
  before update on public.claims
  for each row execute function app.guard_claim_columns();

drop policy if exists claims_select on public.claims;
create policy claims_select on public.claims
  for select to authenticated
  using (
    app.can_access_portal()
    and (
      claimant_id = auth.uid()
      or raised_by = auth.uid()
      or app.is_advisor_of(claimant_id)
      or app.has_any(array['super_admin', 'chair', 'office'])
    )
  );

drop policy if exists claims_insert on public.claims;
create policy claims_insert on public.claims
  for insert to authenticated
  with check (
    app.is_member()
    and status in ('draft', 'submitted')
    and raised_by = auth.uid()
    and on_behalf_of = claimant_id
    and (
      (
        claimant_id = auth.uid()
        and app.has_any(array['phd', 'mtech', 'project_staff', 'prof'])
      )
      or app.has_any(array['super_admin', 'office'])
    )
  );

drop policy if exists claims_update_own on public.claims;
create policy claims_update_own on public.claims
  for update to authenticated
  using (
    app.is_member()
    and (claimant_id = auth.uid() or raised_by = auth.uid())
    and status in ('draft', 'submitted')
  )
  with check (
    app.is_member()
    and (claimant_id = auth.uid() or raised_by = auth.uid())
    and status in ('draft', 'submitted', 'cancelled')
  );

drop policy if exists claims_update_decision on public.claims;
create policy claims_update_decision on public.claims
  for update to authenticated
  using (
    app.is_member()
    and app.has_any(array['super_admin', 'chair', 'office'])
    and claimant_id <> auth.uid()
  )
  with check (
    app.is_member()
    and app.has_any(array['super_admin', 'chair', 'office'])
    and claimant_id <> auth.uid()
    and status in ('submitted', 'under_review', 'approved', 'rejected', 'cancelled')
  );

drop policy if exists claims_delete_own_draft on public.claims;
create policy claims_delete_own_draft on public.claims
  for delete to authenticated
  using (
    app.is_member()
    and (claimant_id = auth.uid() or raised_by = auth.uid())
    and status = 'draft'
  );

drop policy if exists claim_items_select on public.claim_items;
create policy claim_items_select on public.claim_items
  for select to authenticated
  using (
    app.can_access_portal()
    and exists (
      select 1
      from public.claims c
      where c.id = claim_items.claim_id
        and (
          c.claimant_id = auth.uid()
          or c.raised_by = auth.uid()
          or app.is_advisor_of(c.claimant_id)
          or app.has_any(array['super_admin', 'chair', 'office'])
        )
    )
  );

drop policy if exists claim_items_write on public.claim_items;
create policy claim_items_write on public.claim_items
  for insert to authenticated
  with check (
    app.is_member()
    and exists (
      select 1
      from public.claims c
      where c.id = claim_items.claim_id
        and c.status in ('draft', 'submitted')
        and (c.claimant_id = auth.uid() or c.raised_by = auth.uid())
    )
  );

drop policy if exists claim_items_delete on public.claim_items;
create policy claim_items_delete on public.claim_items
  for delete to authenticated
  using (
    app.is_member()
    and exists (
      select 1
      from public.claims c
      where c.id = claim_items.claim_id
        and c.status in ('draft', 'submitted')
        and (c.claimant_id = auth.uid() or c.raised_by = auth.uid())
    )
  );

-- --- Storage (`storage.objects`) ---------------------------------------------

drop policy if exists avatars_read on storage.objects;
create policy avatars_read on storage.objects
  for select to authenticated
  using (bucket_id = 'avatars' and app.can_access_portal());

drop policy if exists avatars_write on storage.objects;
create policy avatars_write on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'avatars'
    and app.is_member()
    and (storage.foldername(name))[1] = auth.uid()::text
  );

drop policy if exists avatars_update on storage.objects;
create policy avatars_update on storage.objects
  for update to authenticated
  using (
    bucket_id = 'avatars'
    and app.is_member()
    and (storage.foldername(name))[1] = auth.uid()::text
  );

drop policy if exists avatars_delete on storage.objects;
create policy avatars_delete on storage.objects
  for delete to authenticated
  using (
    bucket_id = 'avatars'
    and app.is_member()
    and (storage.foldername(name))[1] = auth.uid()::text
  );

drop policy if exists documents_read on storage.objects;
create policy documents_read on storage.objects
  for select to authenticated
  using (
    bucket_id = 'documents'
    and app.can_access_portal()
    and (
      (storage.foldername(name))[1] = auth.uid()::text
      or app.has_any(array['super_admin', 'chair', 'office'])
      or app.is_chair_delegate()
      or (
        (storage.foldername(name))[1] ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
        and (
          app.is_advisor_of(((storage.foldername(name))[1])::uuid)
          or app.is_advisor_delegate_for(((storage.foldername(name))[1])::uuid)
        )
      )
    )
  );

drop policy if exists documents_write on storage.objects;
create policy documents_write on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'documents'
    and app.is_member()
    and (storage.foldername(name))[1] = auth.uid()::text
  );

drop policy if exists documents_delete on storage.objects;
create policy documents_delete on storage.objects
  for delete to authenticated
  using (
    bucket_id = 'documents'
    and app.is_member()
    and (
      (storage.foldername(name))[1] = auth.uid()::text
      or app.has_any(array['super_admin'])
    )
  );

drop policy if exists receipts_read on storage.objects;
create policy receipts_read on storage.objects
  for select to authenticated
  using (
    bucket_id = 'receipts'
    and app.can_access_portal()
    and (
      (storage.foldername(name))[1] = auth.uid()::text
      or app.has_any(array['super_admin', 'chair', 'office'])
      or (
        (storage.foldername(name))[1] ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
        and app.is_advisor_of(((storage.foldername(name))[1])::uuid)
      )
    )
  );

drop policy if exists receipts_write on storage.objects;
create policy receipts_write on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'receipts'
    and app.is_member()
    and (storage.foldername(name))[1] = auth.uid()::text
  );

drop policy if exists receipts_delete on storage.objects;
create policy receipts_delete on storage.objects
  for delete to authenticated
  using (
    bucket_id = 'receipts'
    and app.is_member()
    and (storage.foldername(name))[1] = auth.uid()::text
  );

drop policy if exists records_read on storage.objects;
create policy records_read on storage.objects
  for select to authenticated
  using (
    bucket_id = 'records'
    and app.can_access_portal()
    and (
      (storage.foldername(name))[1] = auth.uid()::text
      or app.has_any(array['super_admin', 'chair', 'office'])
      or (
        (storage.foldername(name))[1] ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
        and app.is_advisor_of(((storage.foldername(name))[1])::uuid)
      )
    )
  );

-- --- Rooms, Hall Bookings & Meetings -----------------------------------------

create or replace function app.guard_hall_booking_room_block()
returns trigger
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
begin
  if new.status in ('requested', 'confirmed') then
    if exists (
      select 1
      from public.room_blocks rb
      where rb.room_id = new.room_id
        and tstzrange(rb.starts_at, rb.ends_at, '[)') && tstzrange(new.starts_at, new.ends_at, '[)')
    ) then
      raise exception 'The room is blocked during the requested window'
        using errcode = '23P01';
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists hall_guard_room_block on public.hall_bookings;
create trigger hall_guard_room_block
  before insert or update on public.hall_bookings
  for each row execute function app.guard_hall_booking_room_block();

drop policy if exists rooms_read on public.rooms;
create policy rooms_read on public.rooms
  for select to authenticated
  using (app.can_access_portal());

drop policy if exists rooms_write on public.rooms;
create policy rooms_write on public.rooms
  for all to authenticated
  using (app.is_member() and app.has_any(array['office', 'super_admin']))
  with check (app.is_member() and app.has_any(array['office', 'super_admin']));

drop policy if exists room_blocks_read on public.room_blocks;
create policy room_blocks_read on public.room_blocks
  for select to authenticated
  using (app.can_access_portal());

drop policy if exists room_blocks_write on public.room_blocks;
create policy room_blocks_write on public.room_blocks
  for all to authenticated
  using (app.is_member() and app.has_any(array['office', 'super_admin']))
  with check (app.is_member() and app.has_any(array['office', 'super_admin']));

drop policy if exists hall_bookings_read on public.hall_bookings;
create policy hall_bookings_read on public.hall_bookings
  for select to authenticated
  using (app.can_access_portal());

drop policy if exists hall_bookings_insert on public.hall_bookings;
create policy hall_bookings_insert on public.hall_bookings
  for insert to authenticated
  with check (app.is_member() and requested_by = auth.uid() and status = 'requested');

drop policy if exists hall_bookings_update_own on public.hall_bookings;
create policy hall_bookings_update_own on public.hall_bookings
  for update to authenticated
  using (app.is_member() and requested_by = auth.uid() and status = 'requested')
  with check (app.is_member() and requested_by = auth.uid() and status in ('requested', 'cancelled'));

drop policy if exists hall_bookings_update_office on public.hall_bookings;
create policy hall_bookings_update_office on public.hall_bookings
  for update to authenticated
  using (app.is_member() and app.has_any(array['office', 'super_admin']))
  with check (app.is_member() and app.has_any(array['office', 'super_admin']));

drop policy if exists meetings_read on public.meetings;
create policy meetings_read on public.meetings
  for select to authenticated
  using (
    app.can_access_portal()
    and (
      called_by = auth.uid()
      or app.has_any(array['office', 'chair', 'super_admin'])
      or exists (
        select 1
        from public.meeting_invitees mi
        where mi.meeting_id = meetings.id
          and mi.user_id = auth.uid()
      )
    )
  );

drop policy if exists meetings_insert on public.meetings;
create policy meetings_insert on public.meetings
  for insert to authenticated
  with check (
    app.is_member()
    and called_by = auth.uid()
    and app.has_any(array['prof', 'chair', 'office', 'super_admin'])
  );

drop policy if exists meetings_update on public.meetings;
create policy meetings_update on public.meetings
  for update to authenticated
  using (
    app.is_member()
    and (called_by = auth.uid() or app.has_any(array['office', 'chair', 'super_admin']))
  )
  with check (
    app.is_member()
    and (called_by = auth.uid() or app.has_any(array['office', 'chair', 'super_admin']))
  );

drop policy if exists meeting_invitees_read on public.meeting_invitees;
create policy meeting_invitees_read on public.meeting_invitees
  for select to authenticated
  using (
    app.can_access_portal()
    and (
      user_id = auth.uid()
      or exists (
        select 1
        from public.meetings m
        where m.id = meeting_invitees.meeting_id
          and (m.called_by = auth.uid() or app.has_any(array['office', 'chair', 'super_admin']))
      )
    )
  );

drop policy if exists meeting_invitees_insert on public.meeting_invitees;
create policy meeting_invitees_insert on public.meeting_invitees
  for insert to authenticated
  with check (
    app.is_member()
    and exists (
      select 1
      from public.meetings m
      where m.id = meeting_invitees.meeting_id
        and (m.called_by = auth.uid() or app.has_any(array['office', 'chair', 'super_admin']))
    )
  );

drop policy if exists meeting_invitees_respond on public.meeting_invitees;
create policy meeting_invitees_respond on public.meeting_invitees
  for update to authenticated
  using (
    app.is_member()
    and user_id = auth.uid()
    and exists (
      select 1
      from public.meetings m
      where m.id = meeting_invitees.meeting_id
        and m.status = 'scheduled'
    )
  )
  with check (
    app.is_member()
    and user_id = auth.uid()
    and exists (
      select 1
      from public.meetings m
      where m.id = meeting_invitees.meeting_id
        and m.status = 'scheduled'
    )
  );

-- --- Announcements, Projects, Events & Remaining Tables ----------------------

create or replace function app.guard_announcement_fields()
returns trigger
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
begin
  if auth.uid() is null then
    return new;
  end if;

  if not app.has_any(array['chair', 'super_admin']) then
    if new.pinned then
      raise exception 'Only the Chairperson or Super Admin may pin announcements'
        using errcode = '42501';
    end if;
    if not app.has_role('office') and new.audience = 'all' then
      raise exception 'Professors cannot broadcast announcements to the whole centre'
        using errcode = '42501';
    end if;
  end if;

  return new;
end;
$$;

drop trigger if exists trg_announcements_guard on public.announcements;
create trigger trg_announcements_guard
  before insert or update on public.announcements
  for each row execute function app.guard_announcement_fields();

drop policy if exists announcements_insert on public.announcements;
create policy announcements_insert on public.announcements
  for insert to authenticated
  with check (
    app.is_member()
    and created_by = auth.uid()
    and (
      app.has_any(array['chair', 'super_admin'])
      or (app.has_role('office') and pinned = false)
      or (app.has_role('prof') and audience <> 'all' and pinned = false)
    )
  );

drop policy if exists announcements_update on public.announcements;
create policy announcements_update on public.announcements
  for update to authenticated
  using (
    app.is_member()
    and (created_by = auth.uid() or app.has_any(array['chair', 'super_admin']))
  )
  with check (
    app.is_member()
    and (
      app.has_any(array['chair', 'super_admin'])
      or (
        created_by = auth.uid()
        and pinned = false
        and (
          app.has_role('office')
          or (app.has_role('prof') and audience <> 'all')
        )
      )
    )
  );

drop policy if exists announcements_delete on public.announcements;
create policy announcements_delete on public.announcements
  for delete to authenticated
  using (
    app.is_member()
    and ((created_by = auth.uid() and status = 'draft') or app.has_role('super_admin'))
  );

drop policy if exists announcement_targets_write on public.announcement_targets;
create policy announcement_targets_write on public.announcement_targets
  for all to authenticated
  using (
    app.is_member()
    and (
      app.has_any(array['chair', 'super_admin'])
      or exists (
        select 1 from public.announcements a
        where a.id = announcement_id and a.created_by = auth.uid()
      )
    )
  )
  with check (
    app.is_member()
    and (
      app.has_any(array['chair', 'super_admin'])
      or exists (
        select 1 from public.announcements a
        where a.id = announcement_id and a.created_by = auth.uid()
      )
    )
  );

drop policy if exists announcement_reads_select on public.announcement_reads;
create policy announcement_reads_select on public.announcement_reads
  for select to authenticated
  using (
    app.can_access_portal()
    and (
      user_id = auth.uid()
      or exists (
        select 1 from public.announcements a
        where a.id = announcement_id
          and (a.created_by = auth.uid() or app.has_any(array['chair', 'super_admin']))
      )
    )
  );

drop policy if exists announcement_reads_insert on public.announcement_reads;
create policy announcement_reads_insert on public.announcement_reads
  for insert to authenticated
  with check (
    app.is_member()
    and user_id = auth.uid()
    and app.can_view_announcement(announcement_id)
  );

drop policy if exists projects_insert on public.projects;
create policy projects_insert on public.projects
  for insert to authenticated
  with check (
    app.is_member()
    and app.has_any(array['prof', 'chair', 'office', 'super_admin'])
    and (
      pi_id = auth.uid()
      or app.has_any(array['office', 'chair', 'super_admin'])
    )
  );

drop policy if exists projects_update on public.projects;
create policy projects_update on public.projects
  for update to authenticated
  using (
    app.is_member()
    and (
      app.is_project_lead(id)
      or app.has_any(array['office', 'chair', 'super_admin'])
    )
  )
  with check (
    app.is_member()
    and (
      app.is_project_lead(id)
      or app.has_any(array['office', 'chair', 'super_admin'])
    )
  );

drop policy if exists projects_delete on public.projects;
create policy projects_delete on public.projects
  for delete to authenticated
  using (app.is_member() and app.has_role('super_admin'));

drop policy if exists project_members_select on public.project_members;
create policy project_members_select on public.project_members
  for select to authenticated
  using (
    app.can_access_portal()
    and (user_id = auth.uid() or app.can_view_project(project_id))
  );

drop policy if exists project_members_insert on public.project_members;
create policy project_members_insert on public.project_members
  for insert to authenticated
  with check (
    app.is_member()
    and (
      app.is_project_lead(project_id)
      or app.has_any(array['chair', 'super_admin'])
      or (
        app.has_role('office')
        and status = 'pending'
        and approved_by is null
        and approved_at is null
      )
    )
  );

drop policy if exists project_members_update on public.project_members;
create policy project_members_update on public.project_members
  for update to authenticated
  using (
    app.is_member()
    and (app.is_project_lead(project_id) or app.has_any(array['chair', 'super_admin']))
  )
  with check (
    app.is_member()
    and (app.is_project_lead(project_id) or app.has_any(array['chair', 'super_admin']))
  );

drop policy if exists project_members_delete on public.project_members;
create policy project_members_delete on public.project_members
  for delete to authenticated
  using (
    app.is_member()
    and (app.is_project_lead(project_id) or app.has_any(array['chair', 'super_admin']))
  );

drop policy if exists events_insert on public.events;
create policy events_insert on public.events
  for insert to authenticated
  with check (
    app.is_member()
    and created_by = auth.uid()
    and app.has_any(array['chair', 'prof', 'office', 'super_admin'])
    and (
      status <> 'published'
      or audience <> 'all'
      or app.has_any(array['chair', 'office', 'super_admin'])
    )
  );

drop policy if exists events_update on public.events;
create policy events_update on public.events
  for update to authenticated
  using (
    app.is_member()
    and (created_by = auth.uid() or app.has_any(array['chair', 'office', 'super_admin']))
  )
  with check (
    app.is_member()
    and app.can_manage_event(id)
    and (
      status <> 'published'
      or audience <> 'all'
      or app.has_any(array['chair', 'office', 'super_admin'])
    )
  );

drop policy if exists events_delete on public.events;
create policy events_delete on public.events
  for delete to authenticated
  using (
    app.is_member()
    and ((created_by = auth.uid() and status = 'draft') or app.has_role('super_admin'))
  );

drop policy if exists event_occurrences_write on public.event_occurrences;
create policy event_occurrences_write on public.event_occurrences
  for all to authenticated
  using (app.is_member() and app.can_manage_event(event_id))
  with check (app.is_member() and app.can_manage_event(event_id));

drop policy if exists event_speakers_write on public.event_speakers;
create policy event_speakers_write on public.event_speakers
  for all to authenticated
  using (app.is_member() and app.can_manage_event(event_id))
  with check (app.is_member() and app.can_manage_event(event_id));

drop policy if exists event_registrations_select on public.event_registrations;
create policy event_registrations_select on public.event_registrations
  for select to authenticated
  using (
    app.can_access_portal()
    and (user_id = auth.uid() or app.can_manage_event(event_id))
  );

drop policy if exists event_registrations_insert on public.event_registrations;
create policy event_registrations_insert on public.event_registrations
  for insert to authenticated
  with check (app.is_member() and user_id = auth.uid() and app.can_view_event(event_id));

drop policy if exists event_registrations_update on public.event_registrations;
create policy event_registrations_update on public.event_registrations
  for update to authenticated
  using (app.is_member() and (user_id = auth.uid() or app.can_manage_event(event_id)))
  with check (app.is_member() and (user_id = auth.uid() or app.can_manage_event(event_id)));

drop policy if exists event_registrations_delete on public.event_registrations;
create policy event_registrations_delete on public.event_registrations
  for delete to authenticated
  using (app.is_member() and (user_id = auth.uid() or app.can_manage_event(event_id)));

drop policy if exists event_reminders_write on public.event_reminders;
create policy event_reminders_write on public.event_reminders
  for all to authenticated
  using (app.is_member() and app.can_manage_event(event_id))
  with check (app.is_member() and app.can_manage_event(event_id));

drop policy if exists calendar_subscriptions_select on public.calendar_subscriptions;
create policy calendar_subscriptions_select on public.calendar_subscriptions
  for select to authenticated
  using (app.can_access_portal() and user_id = auth.uid());

drop policy if exists calendar_subscriptions_insert on public.calendar_subscriptions;
create policy calendar_subscriptions_insert on public.calendar_subscriptions
  for insert to authenticated
  with check (app.is_member() and user_id = auth.uid());

drop policy if exists calendar_subscriptions_update on public.calendar_subscriptions;
create policy calendar_subscriptions_update on public.calendar_subscriptions
  for update to authenticated
  using (app.is_member() and user_id = auth.uid())
  with check (app.is_member() and user_id = auth.uid());

drop policy if exists calendar_subscriptions_delete on public.calendar_subscriptions;
create policy calendar_subscriptions_delete on public.calendar_subscriptions
  for delete to authenticated
  using (app.is_member() and user_id = auth.uid());

drop policy if exists push_select_own on public.push_subscriptions;
create policy push_select_own on public.push_subscriptions
  for select to authenticated
  using (app.can_access_portal() and user_id = auth.uid());

drop policy if exists push_insert_own on public.push_subscriptions;
create policy push_insert_own on public.push_subscriptions
  for insert to authenticated
  with check (app.is_member() and user_id = auth.uid());

drop policy if exists push_update_own on public.push_subscriptions;
create policy push_update_own on public.push_subscriptions
  for update to authenticated
  using (app.is_member() and user_id = auth.uid())
  with check (app.is_member() and user_id = auth.uid());

drop policy if exists push_delete_own on public.push_subscriptions;
create policy push_delete_own on public.push_subscriptions
  for delete to authenticated
  using (app.is_member() and user_id = auth.uid());

drop policy if exists push_select_admin on public.push_subscriptions;
create policy push_select_admin on public.push_subscriptions
  for select to authenticated
  using (app.can_access_portal() and app.has_any(array['super_admin', 'office']));

drop policy if exists notifications_select on public.notifications;
create policy notifications_select on public.notifications
  for select to authenticated
  using (app.can_access_portal() and user_id = auth.uid());

drop policy if exists notifications_update on public.notifications;
create policy notifications_update on public.notifications
  for update to authenticated
  using (app.is_member() and user_id = auth.uid())
  with check (app.is_member() and user_id = auth.uid());

drop policy if exists notifications_delete on public.notifications;
create policy notifications_delete on public.notifications
  for delete to authenticated
  using (app.is_member() and user_id = auth.uid());

drop policy if exists digest_preferences_select on public.digest_preferences;
create policy digest_preferences_select on public.digest_preferences
  for select to authenticated
  using (app.can_access_portal() and user_id = auth.uid());

drop policy if exists digest_preferences_insert on public.digest_preferences;
create policy digest_preferences_insert on public.digest_preferences
  for insert to authenticated
  with check (app.is_member() and user_id = auth.uid());

drop policy if exists digest_preferences_update on public.digest_preferences;
create policy digest_preferences_update on public.digest_preferences
  for update to authenticated
  using (app.is_member() and user_id = auth.uid())
  with check (app.is_member() and user_id = auth.uid());

drop policy if exists digests_select on public.digests;
create policy digests_select on public.digests
  for select to authenticated
  using (app.can_access_portal() and app.has_any(array['office', 'chair', 'super_admin']));

drop policy if exists conference_requests_insert on public.conference_requests;
create policy conference_requests_insert on public.conference_requests
  for insert to authenticated
  with check (app.is_member() and applicant_id = auth.uid() and status = 'draft');

drop policy if exists conference_requests_update_own on public.conference_requests;
create policy conference_requests_update_own on public.conference_requests
  for update to authenticated
  using (app.is_member() and applicant_id = auth.uid() and status in ('draft', 'returned'))
  with check (
    app.is_member()
    and applicant_id = auth.uid()
    and status in ('draft', 'returned', 'submitted', 'withdrawn')
    and (status <> 'submitted' or current_stage = 1)
  );

drop policy if exists conference_requests_update_decision on public.conference_requests;
create policy conference_requests_update_decision on public.conference_requests
  for update to authenticated
  using (
    app.is_member()
    and app.has_any(array['chair', 'super_admin'])
    and applicant_id <> auth.uid()
  )
  with check (
    app.is_member()
    and app.has_any(array['chair', 'super_admin'])
    and applicant_id <> auth.uid()
  );

drop policy if exists conference_approvals_insert on public.conference_approvals;
create policy conference_approvals_insert on public.conference_approvals
  for insert to authenticated
  with check (
    app.is_member()
    and approver_id = auth.uid()
    and app.can_approve_conference(request_id)
  );

drop policy if exists conference_budget_lines_write on public.conference_budget_lines;
create policy conference_budget_lines_write on public.conference_budget_lines
  for all to authenticated
  using (
    app.is_member()
    and (
      app.has_any(array['chair', 'super_admin'])
      or exists (
        select 1 from public.conference_requests cr
        where cr.id = request_id and cr.applicant_id = auth.uid()
      )
    )
  )
  with check (
    app.is_member()
    and (
      app.has_any(array['chair', 'super_admin'])
      or exists (
        select 1 from public.conference_requests cr
        where cr.id = request_id and cr.applicant_id = auth.uid()
      )
    )
  );

drop policy if exists travel_itineraries_write on public.travel_itineraries;
create policy travel_itineraries_write on public.travel_itineraries
  for all to authenticated
  using (
    app.is_member()
    and (
      app.has_any(array['chair', 'super_admin'])
      or exists (
        select 1 from public.conference_requests cr
        where cr.id = request_id and cr.applicant_id = auth.uid()
      )
    )
  )
  with check (
    app.is_member()
    and (
      app.has_any(array['chair', 'super_admin'])
      or exists (
        select 1 from public.conference_requests cr
        where cr.id = request_id and cr.applicant_id = auth.uid()
      )
    )
  );

drop policy if exists reimbursements_select on public.reimbursements;
create policy reimbursements_select on public.reimbursements
  for select to authenticated
  using (
    app.can_access_portal()
    and (
      claimant_id = auth.uid()
      or app.is_advisor_of(claimant_id)
      or app.has_any(array['office', 'chair', 'super_admin'])
    )
  );

drop policy if exists reimbursements_insert on public.reimbursements;
create policy reimbursements_insert on public.reimbursements
  for insert to authenticated
  with check (
    app.is_member()
    and claimant_id = auth.uid()
    and app.can_view_conference(request_id)
  );

drop policy if exists reimbursements_update on public.reimbursements;
create policy reimbursements_update on public.reimbursements
  for update to authenticated
  using (
    app.is_member()
    and app.has_any(array['office', 'chair', 'super_admin'])
    and claimant_id <> auth.uid()
  )
  with check (
    app.is_member()
    and app.has_any(array['office', 'chair', 'super_admin'])
    and claimant_id <> auth.uid()
  );

drop policy if exists email_threads_select on public.email_threads;
create policy email_threads_select on public.email_threads
  for select to authenticated
  using (app.can_access_portal() and app.has_any(array['office', 'chair', 'super_admin']));

drop policy if exists email_action_tokens_select on public.email_action_tokens;
create policy email_action_tokens_select on public.email_action_tokens
  for select to authenticated
  using (
    app.can_access_portal()
    and (approver_id = auth.uid() or app.has_any(array['chair', 'super_admin']))
  );

drop policy if exists email_triage_select on public.email_triage;
create policy email_triage_select on public.email_triage
  for select to authenticated
  using (app.can_access_portal() and app.has_any(array['office', 'chair', 'super_admin']));

drop policy if exists email_triage_update on public.email_triage;
create policy email_triage_update on public.email_triage
  for update to authenticated
  using (app.is_member() and app.has_any(array['office', 'chair', 'super_admin']))
  with check (app.is_member() and app.has_any(array['office', 'chair', 'super_admin']));

drop policy if exists email_suppressions_select on public.email_suppressions;
create policy email_suppressions_select on public.email_suppressions
  for select to authenticated
  using (app.can_access_portal() and app.has_any(array['office', 'chair', 'super_admin']));

drop policy if exists email_suppressions_write on public.email_suppressions;
create policy email_suppressions_write on public.email_suppressions
  for all to authenticated
  using (app.is_member() and app.has_role('super_admin'))
  with check (app.is_member() and app.has_role('super_admin'));

drop policy if exists email_outbox_select on public.email_outbox;
create policy email_outbox_select on public.email_outbox
  for select to authenticated
  using (app.can_access_portal() and app.has_any(array['office', 'chair', 'super_admin']));

drop policy if exists audit_log_select on public.audit_log;
create policy audit_log_select on public.audit_log
  for select to authenticated
  using (
    app.can_access_portal()
    and (app.has_any(array['chair', 'super_admin']) or actor_id = auth.uid())
  );

drop policy if exists app_settings_select on public.app_settings;
create policy app_settings_select on public.app_settings
  for select to authenticated
  using (app.can_access_portal());

drop policy if exists app_settings_write on public.app_settings;
create policy app_settings_write on public.app_settings
  for all to authenticated
  using (app.is_member() and app.has_role('super_admin'))
  with check (app.is_member() and app.has_role('super_admin'));

drop policy if exists job_runs_select on public.job_runs;
create policy job_runs_select on public.job_runs
  for select to authenticated
  using (app.can_access_portal() and app.has_any(array['chair', 'super_admin']));

drop policy if exists feature_flags_select on public.feature_flags;
create policy feature_flags_select on public.feature_flags
  for select to authenticated
  using (app.can_access_portal());

drop policy if exists feature_flags_write on public.feature_flags;
create policy feature_flags_write on public.feature_flags
  for all to authenticated
  using (app.is_member() and app.has_role('super_admin'))
  with check (app.is_member() and app.has_role('super_admin'));

-- =============================================================================
--  5. EMAIL ACTION TOKEN INDEX FOR ATOMIC CONSUME
-- =============================================================================

create index if not exists email_action_tokens_unused_idx
  on public.email_action_tokens (nonce)
  where used_at is null;
