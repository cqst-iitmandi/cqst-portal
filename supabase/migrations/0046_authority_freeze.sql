-- =============================================================================
--  CQST Portal - 0046_authority_freeze.sql
--
--  P0 authority and enforcement corrections. Scope: CQST only. No other org is
--  seeded and no deans/institute tier is introduced (CQST is the only org; the
--  actors are students, the school/centre office, the chair, the guide/PI and
--  the platform super admin).
--
--    1. Project-member authority: a `project_staff` member's leave and
--       contingency claim are decided by the project PI in ONE stage. The PI
--       outranks a Co-PI; a Co-PI only acts when the project has no PI.
--    2. Co-guide must not outrank the guide: `app.is_advisor_of` now requires
--       `advisor_assignments.is_primary = true`. Co-guides keep read access
--       through `app.is_advisor_viewer_of` and the read-only policies below.
--    3. Freeze and submission windows actually enforce:
--       - `app.claim_window_open` / `app.review_window_open` honour the cycle's
--         own `frozen_at`;
--       - new `app.report_cycle_open` resolves the scholar's DC/APC kind;
--       - RESTRICTIVE policies deny submission, correction and decision once a
--         module is frozen or the window/grace has closed.
--    4. Department scholars (phd/iphd/joint_phd/mtech/mtech_coursework/postdoc)
--       stay on `guide_chair` (guide recommends, chair is final). Faculty and
--       office stay on office -> chair.
--
--  Office override of a freeze is deliberately not a standing grant inside a
--  policy: the office clears or reopens the window through an explicit server
--  action that writes `audit_log` (see `src/server/actions/*.ts`). The policies
--  here only ever *deny*; they never widen authority.
--
--  Forward-only and idempotent where possible (`create or replace`,
--  `drop policy if exists` + `create policy`).
-- =============================================================================

set search_path = public, extensions, pg_temp;

-- =============================================================================
--  1. GUIDE / CO-GUIDE
-- =============================================================================

-- Is there a primary guide in force for this scholar? Used by routing helpers
-- that need the answer for a person other than the caller.
create or replace function app.has_primary_guide(p_student uuid)
returns boolean
language sql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
  select coalesce(p_student, auth.uid()) is not null and exists (
    select 1
    from public.advisor_assignments aa
    where aa.student_id = coalesce(p_student, auth.uid())
      and aa.status = 'accepted'
      and aa.is_primary
      and aa.effective_from <= current_date
      and (aa.effective_to is null or aa.effective_to >= current_date)
  );
$$;

comment on function app.has_primary_guide(uuid) is
  'True when the scholar has an accepted primary guide in force today.';

-- Decision authority: the *primary* guide only. A Co-guide never decides.
create or replace function app.is_primary_guide_of(p_student uuid)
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
      and aa.is_primary
      and aa.effective_from <= current_date
      and (aa.effective_to is null or aa.effective_to >= current_date)
  );
$$;

-- `app.is_advisor_of` is the decision authority. It now requires the primary
-- guide flag, so a Co-guide can no longer recommend/approve in the guide stage.
create or replace function app.is_advisor_of(p_student uuid)
returns boolean
language sql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
  select app.is_primary_guide_of(p_student);
$$;

-- Read-only view: any accepted guide or Co-guide in force. Used only by the
-- read policies below, never by a decision policy.
create or replace function app.is_advisor_viewer_of(p_student uuid)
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

comment on function app.is_advisor_viewer_of(uuid) is
  'Read-only: the caller is any accepted guide or Co-guide of the scholar.';

-- =============================================================================
--  2. PROJECT AUTHORITY (PI, single stage)
-- =============================================================================

-- The resolved lead of one active project: the PI, or — only when the project
-- records no PI — a live `pi`/`co_pi` member. Returns NULL when the project is
-- not active or has no lead.
create or replace function app.project_lead_of_project(p_project uuid)
returns uuid
language sql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
  select case
    when p.pi_id is not null then p.pi_id
    else (
      select pm.user_id
      from public.project_members pm
      where pm.project_id = p.id
        and pm.status = 'active'
        and pm.member_role in ('pi', 'co_pi')
      -- A `pi` member outranks a `co_pi` member.
      order by (pm.member_role = 'pi') desc, pm.created_at
      limit 1
    )
  end
  from public.projects p
  where p.id = p_project
    and p.status = 'active';
$$;

comment on function app.project_lead_of_project(uuid) is
  'Resolved project lead: the PI, else a live pi/co_pi member when the project has no PI.';

-- The lead a member answers to. PI first; otherwise the single Co-PI of a
-- project that records no PI. NULL when the member has no active project.
create or replace function app.project_lead_for(p_member uuid)
returns uuid
language sql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
  select s.lead
  from (
    select app.project_lead_of_project(p.id) as lead,
           p.starts_on,
           p.created_at
    from public.projects p
    where p.status = 'active'
      and (
        p.pi_id = p_member
        or exists (
          select 1
          from public.project_members pm
          where pm.project_id = p.id
            and pm.user_id = p_member
            and pm.status = 'active'
        )
      )
  ) s
  where s.lead is not null
  order by s.starts_on nulls last, s.created_at
  limit 1;
$$;

comment on function app.project_lead_for(uuid) is
  'The live project lead (PI, else Co-PI when there is no PI) for a member.';

-- Is the caller/PI the lead of a project the member belongs to? The PI of a
-- project outranks its Co-PIs, so a Co-PI is not a lead while a PI exists.
create or replace function app.is_project_lead_of(p_lead uuid, p_member uuid)
returns boolean
language sql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
  select p_lead is not null
    and p_member is not null
    and p_lead <> p_member
    and exists (
      select 1
      from public.projects p
      join public.project_members pm
        on pm.project_id = p.id
       and pm.user_id = p_member
       and pm.status = 'active'
      where p.status = 'active'
        and app.project_lead_of_project(p.id) = p_lead
    );
$$;

comment on function app.is_project_lead_of(uuid, uuid) is
  'True when p_lead is the resolved PI/Co-PI of an active project p_member belongs to.';

-- True when the user leads any active project.
create or replace function app.is_project_lead_for(p_user uuid default null)
returns boolean
language sql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
  select app.can_access_portal() and exists (
    select 1
    from public.projects p
    where p.status = 'active'
      and app.project_lead_of_project(p.id) = coalesce(p_user, auth.uid())
  );
$$;

comment on function app.is_project_lead_for(uuid) is
  'True when the user is the PI (or the sole Co-PI) of an active project.';

-- A project-funded member is routed to the PI only while no department-scholar
-- role applies. A JRF who is also a PhD uses the guide -> chair chain.
create or replace function app.is_project_staff_member(p_user uuid)
returns boolean
language sql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
  select p_user is not null
    and exists (
      select 1
      from public.user_roles ur
      where ur.user_id = p_user
        and ur.role_key = 'project_staff'
        and (ur.expires_at is null or ur.expires_at > now())
    )
    and not exists (
      select 1
      from public.user_roles ur
      where ur.user_id = p_user
        and ur.role_key in (
          'phd', 'iphd', 'joint_phd', 'mtech', 'mtech_coursework', 'postdoc'
        )
        and (ur.expires_at is null or ur.expires_at > now())
    );
$$;

comment on function app.is_project_staff_member(uuid) is
  'True when the user holds project_staff and no department-scholar role.';

-- One place that decides the leave chain, so the guard, the policy and the
-- server action cannot drift apart.
--   faculty   -> office (stage 1) -> chair (stage 2)
--   guide_chair -> primary guide (stage 1) -> chair (stage 2)
--   project_lead -> PI (stage 1, final)
create or replace function app.leave_authority_route(p_applicant uuid)
returns text
language sql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
  select case
    when p_applicant is null then 'faculty'
    when exists (
      select 1
      from public.user_roles ur
      where ur.user_id = p_applicant
        and ur.role_key in ('prof', 'office')
        and (ur.expires_at is null or ur.expires_at > now())
    ) then 'faculty'
    when exists (
      select 1
      from public.user_roles ur
      where ur.user_id = p_applicant
        and ur.role_key in (
          'phd', 'iphd', 'joint_phd', 'mtech', 'mtech_coursework', 'postdoc'
        )
        and (ur.expires_at is null or ur.expires_at > now())
    ) then 'guide_chair'
    when exists (
      select 1
      from public.user_roles ur
      where ur.user_id = p_applicant
        and ur.role_key = 'project_staff'
        and (ur.expires_at is null or ur.expires_at > now())
    ) then 'project_lead'
    else 'faculty'
  end;
$$;

comment on function app.leave_authority_route(uuid) is
  'faculty = office->chair, guide_chair = primary guide->chair, project_lead = PI only.';

-- =============================================================================
--  3. SUBMISSION WINDOWS
-- =============================================================================

-- The DC/APC kind a scholar's report answers. Ordinance mapping: PhD/iPhD/joint
-- -> DC; M.Tech (R) / M.Tech coursework / M.Sc / B.Tech -> APC.
create or replace function app.review_kind_for(p_scholar uuid)
returns text
language sql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
  select case
    when p_scholar is null then 'dc'
    when exists (
      select 1
      from public.user_roles ur
      where ur.user_id = p_scholar
        and ur.role_key in ('mtech', 'mtech_coursework', 'msc', 'btech')
        and (ur.expires_at is null or ur.expires_at > now())
    ) then 'apc'
    else 'dc'
  end;
$$;

comment on function app.review_kind_for(uuid) is
  'DC for research scholars, APC for course-based students.';

-- Claim window, now honouring the cycle's own `frozen_at` as well as a
-- `freeze_windows` row for the person/group/org.
create or replace function app.claim_window_open(p_user uuid default null)
returns boolean
language sql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
  with me as (select coalesce(p_user, auth.uid()) as uid)
  select case
    when (select uid from me) is null then false
    when not app.is_member() then false
    when app.is_frozen('claims', (select uid from me)) then false
    else coalesce(
      (
        select case
          when c.frozen_at is not null then false
          when current_date
               between c.opens_on and coalesce(c.grace_until, c.closes_on) then true
          else false
        end
        from public.claim_cycles c
        where c.year = extract(year from current_date)::int
          and (
            c.scope_type = 'org'
            or (c.scope_type = 'individual' and c.scope_id = (select uid from me))
            or (
              c.scope_type = 'group'
              and exists (
                select 1
                from public.profiles p
                where p.id = (select uid from me) and p.group_id = c.scope_id
              )
            )
          )
        -- Narrowest scope wins: individual, then group, then org.
        order by (c.scope_type = 'individual') desc,
                 (c.scope_type = 'group') desc
        limit 1
      ),
      true
    )
  end;
$$;

-- Review window, same treatment: a cycle with `frozen_at` is closed even while
-- its date range is live.
create or replace function app.review_window_open(p_kind text)
returns boolean
language sql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
  select case
    when p_kind is null or p_kind not in ('dc', 'apc') then false
    when not app.is_member() then false
    when app.is_frozen('reports', auth.uid()) then false
    else coalesce(
      (
        select case
          when r.frozen_at is not null then false
          when current_date
               between r.opens_on and coalesce(r.grace_until, r.closes_on) then true
          else false
        end
        from public.review_cycles r
        where r.kind = p_kind
          and r.year = extract(year from current_date)::int
        order by r.opens_on desc
        limit 1
      ),
      true
    )
  end;
$$;

-- Report window for a *scholar*, not for the caller: the guide's decision must
-- use the scholar's DC/APC calendar and freeze state.
create or replace function app.report_cycle_open(p_scholar uuid)
returns boolean
language sql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
  select case
    when p_scholar is null then false
    when not app.is_member() then false
    when app.is_frozen('reports', p_scholar) then false
    else coalesce(
      (
        select case
          when r.frozen_at is not null then false
          when current_date
               between r.opens_on and coalesce(r.grace_until, r.closes_on) then true
          else false
        end
        from public.review_cycles r
        where r.kind = app.review_kind_for(p_scholar)
          and r.year = extract(year from current_date)::int
        order by r.opens_on desc
        limit 1
      ),
      true
    )
  end;
$$;

comment on function app.report_cycle_open(uuid) is
  'True when the scholar''s DC/APC cycle is live and reports are not frozen.';

-- Public wrappers for the server actions. They take no privileged action.
create or replace function public.report_cycle_open(p_scholar uuid)
returns boolean
language sql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
  select app.report_cycle_open(p_scholar);
$$;

create or replace function public.leave_authority_route(p_user uuid)
returns text
language sql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
  select app.leave_authority_route(p_user);
$$;

create or replace function public.project_lead_for(p_member uuid)
returns uuid
language sql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
  select app.project_lead_for(p_member);
$$;

create or replace function public.is_project_lead_of(p_lead uuid, p_member uuid)
returns boolean
language sql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
  select app.is_project_lead_of(p_lead, p_member);
$$;

revoke all on function public.report_cycle_open(uuid) from public, anon;
revoke all on function public.leave_authority_route(uuid) from public, anon;
revoke all on function public.project_lead_for(uuid) from public, anon;
revoke all on function public.is_project_lead_of(uuid, uuid) from public, anon;

grant execute on function public.report_cycle_open(uuid) to authenticated, service_role;
grant execute on function public.leave_authority_route(uuid) to authenticated, service_role;
grant execute on function public.project_lead_for(uuid) to authenticated, service_role;
grant execute on function public.is_project_lead_of(uuid, uuid) to authenticated, service_role;

-- =============================================================================
--  4. LEAVE DECISION AUTHORITY
-- =============================================================================

-- Rewritten from 0043. Two changes:
--   * a frozen applicant cannot be decided (the window is read-only);
--   * a project member is decided by the PI in one stage, and the chair is not
--     in that chain at all.
-- Department scholars keep the primary guide -> chair chain. Faculty/office
-- keep office -> chair.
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
  v_route text;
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

  -- A frozen module is read-only, including for an approver. The office must
  -- reopen the window (an audited action) before a decision can be recorded.
  if app.is_frozen('leave', v_applicant) then
    return false;
  end if;

  v_route := app.leave_authority_route(v_applicant);

  -- Project members: PI sign-off closes the request. No chair stage. A primary
  -- guide is kept as a fallback for a project that has no recorded lead; the
  -- office may close only when neither a lead nor a guide exists.
  if v_route = 'project_lead' then
    if v_status <> 'advisor_review' then
      return false;
    end if;

    return app.is_project_lead_of(auth.uid(), v_applicant)
        or app.is_primary_guide_of(v_applicant)
        or app.has_role('super_admin')
        or (
          app.has_role('office')
          and app.project_lead_for(v_applicant) is null
          and not app.has_primary_guide(v_applicant)
        );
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

    -- Primary guide only (`app.is_advisor_of` now requires `is_primary`).
    return app.is_advisor_of(v_applicant)
        or app.is_advisor_delegate_for(v_applicant)
        or app.has_any(array['chair', 'super_admin'])
        or app.is_chair_delegate();
  end if;

  -- Stage 2 (chair_review) is the chair's decision alone.
  return app.has_any(array['chair', 'super_admin']) or app.is_chair_delegate();
end;
$$;

-- The stage-1 -> approved guard from 0043, relaxed for exactly one case: a
-- project member's single-stage PI decision.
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

  -- A single-stage chain may close at stage 1, but only by its own authority.
  if old.status = 'advisor_review'
     and new.status = 'approved' then
    if app.leave_authority_route(old.applicant_id) = 'project_lead' then
      if not app.has_role('super_admin') and not app.can_approve_leave(old.id) then
        raise exception 'Only the project PI may close a project member''s leave'
          using errcode = '42501';
      end if;
    elsif not app.has_any(array['chair', 'super_admin']) then
      raise exception 'Stage 1 approvers cannot directly mark a request approved'
        using errcode = '42501';
    end if;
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

-- `leave_applicant_is_faculty` / `leave_faculty_ids` gate on an advisor
-- relationship. A project PI must be allowed to read an applicant's leave
-- metadata, and a Co-guide keeps read access.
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
       or app.is_advisor_viewer_of(p_user)
       or app.is_advisor_delegate_for(p_user)
       or app.is_project_lead_of(auth.uid(), p_user)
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
       or app.is_advisor_viewer_of(ur.user_id)
       or app.is_advisor_delegate_for(ur.user_id)
       or app.is_project_lead_of(auth.uid(), ur.user_id)
     );

  return v_result;
end;
$$;

-- `leave_balance_for` is the balance the record page renders. Its guard used
-- the old any-advisor helper; a Co-guide (read-only) and a project PI need the
-- same read.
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
       app.is_advisor_viewer_of(v_user)
       or app.is_advisor_delegate_for(v_user)
       or app.is_project_lead_of(v_uid, v_user)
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

-- The `leave_requests_update_decision` policy (0015/0024/0045) gates on
-- `app.can_approve_leave` but its WITH CHECK lists role holders only. A project
-- PI who does not also hold `prof` still needs to record the single-stage
-- decision, so this adds that path without widening anything else.
drop policy if exists leave_requests_update_project_lead on public.leave_requests;
create policy leave_requests_update_project_lead on public.leave_requests
  for update to authenticated
  using (
    app.is_member()
    and app.can_approve_leave(id)
    and app.leave_authority_route(applicant_id) = 'project_lead'
    and app.is_project_lead_of(auth.uid(), applicant_id)
  )
  with check (
    app.is_member()
    and applicant_id <> auth.uid()
    and status in ('advisor_review', 'returned', 'rejected', 'approved')
    and app.is_project_lead_of(auth.uid(), applicant_id)
  );

-- =============================================================================
--  5. CLAIM DECISION AUTHORITY
-- =============================================================================

-- Rewritten from 0043. The old policy let office/chair/super_admin insert an
-- approval at *any* stage, which let the chair close a guide-stage claim. Each
-- route now names its own decider:
--   office      -> office/chair (settlement)
--   guide       -> primary guide, or the project PI of a project member
--   guide_chair -> stage 1 primary guide, stage 2 chair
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
          case c.route
            when 'office' then
              app.has_any(array['office', 'chair', 'super_admin'])
            when 'guide' then
              c.stage = 1
              and (
                app.is_primary_guide_of(c.claimant_id)
                or (
                  app.is_project_staff_member(c.claimant_id)
                  and app.is_project_lead_of(auth.uid(), c.claimant_id)
                )
                or app.has_role('super_admin')
              )
            when 'guide_chair' then
              (
                c.stage = 1
                and (app.is_primary_guide_of(c.claimant_id) or app.has_role('super_admin'))
              )
              or (
                c.stage = 2
                and app.has_any(array['chair', 'super_admin'])
              )
            else false
          end
        )
    )
  );

-- A PI is not the claimant's advisor, so the 0024 guide policy does not cover
-- them. This adds the single-stage project route without touching that policy.
drop policy if exists claims_update_project_lead on public.claims;
create policy claims_update_project_lead on public.claims
  for update to authenticated
  using (
    app.is_member()
    and claimant_id <> auth.uid()
    and route = 'guide'
    and stage = 1
    and status in ('submitted', 'under_review')
    and app.is_project_staff_member(claimant_id)
    and app.is_project_lead_of(auth.uid(), claimant_id)
  )
  with check (
    app.is_member()
    and claimant_id <> auth.uid()
    and app.is_project_lead_of(auth.uid(), claimant_id)
    and status in ('submitted', 'under_review', 'approved', 'rejected')
  );

-- Defence in depth against the office/chair decision policies: a live
-- relationship-stage claim cannot be moved by anybody except its own decider.
-- Restrictive policies are ANDed with the permissive ones, so this only denies.
drop policy if exists claims_stage_one_relationship_only on public.claims;
create policy claims_stage_one_relationship_only on public.claims
  as restrictive
  for update to authenticated
  using (
    not (
      route in ('guide', 'guide_chair')
      and stage = 1
      and status in ('submitted', 'under_review')
      and claimant_id <> auth.uid()
      and raised_by is distinct from auth.uid()
      and not (
        app.is_primary_guide_of(claimant_id)
        or (
          app.is_project_staff_member(claimant_id)
          and app.is_project_lead_of(auth.uid(), claimant_id)
        )
        or app.has_role('super_admin')
      )
    )
  )
  with check (true);

-- =============================================================================
--  6. READ WIDENING FOR CO-GUIDES AND PROJECT LEADS
-- =============================================================================
-- `app.is_advisor_of` is now primary-only, so these permissive SELECT policies
-- restore the read access a Co-guide had, and give the project PI the records
-- they are asked to decide. They only ever widen reads; writes stay untouched.

drop policy if exists leave_requests_select_co_advisor on public.leave_requests;
create policy leave_requests_select_co_advisor on public.leave_requests
  for select to authenticated
  using (app.is_advisor_viewer_of(applicant_id));

drop policy if exists leave_requests_select_project_lead on public.leave_requests;
create policy leave_requests_select_project_lead on public.leave_requests
  for select to authenticated
  using (
    app.is_project_staff_member(applicant_id)
    and app.is_project_lead_of(auth.uid(), applicant_id)
  );

drop policy if exists leave_approvals_select_co_advisor on public.leave_approvals;
create policy leave_approvals_select_co_advisor on public.leave_approvals
  for select to authenticated
  using (
    exists (
      select 1
      from public.leave_requests r
      where r.id = leave_approvals.request_id
        and (
          app.is_advisor_viewer_of(r.applicant_id)
          or (
            app.is_project_staff_member(r.applicant_id)
            and app.is_project_lead_of(auth.uid(), r.applicant_id)
          )
        )
    )
  );

drop policy if exists claims_select_co_advisor on public.claims;
create policy claims_select_co_advisor on public.claims
  for select to authenticated
  using (app.is_advisor_viewer_of(claimant_id));

drop policy if exists claims_select_project_lead on public.claims;
create policy claims_select_project_lead on public.claims
  for select to authenticated
  using (
    app.is_project_staff_member(claimant_id)
    and app.is_project_lead_of(auth.uid(), claimant_id)
  );

drop policy if exists claim_approvals_read_co_advisor on public.claim_approvals;
create policy claim_approvals_read_co_advisor on public.claim_approvals
  for select to authenticated
  using (
    exists (
      select 1
      from public.claims c
      where c.id = claim_approvals.claim_id
        and (
          app.is_advisor_viewer_of(c.claimant_id)
          or (
            app.is_project_staff_member(c.claimant_id)
            and app.is_project_lead_of(auth.uid(), c.claimant_id)
          )
        )
    )
  );

drop policy if exists claim_items_select_co_advisor on public.claim_items;
create policy claim_items_select_co_advisor on public.claim_items
  for select to authenticated
  using (
    exists (
      select 1
      from public.claims c
      where c.id = claim_items.claim_id
        and (
          app.is_advisor_viewer_of(c.claimant_id)
          or (
            app.is_project_staff_member(c.claimant_id)
            and app.is_project_lead_of(auth.uid(), c.claimant_id)
          )
        )
    )
  );

drop policy if exists progress_reports_read_co_advisor on public.scholar_progress_reports;
create policy progress_reports_read_co_advisor on public.scholar_progress_reports
  for select to authenticated
  using (app.is_advisor_viewer_of(scholar_id));

drop policy if exists committees_read_co_advisor on public.scholar_committees;
create policy committees_read_co_advisor on public.scholar_committees
  for select to authenticated
  using (app.is_advisor_viewer_of(scholar_id));

drop policy if exists profiles_select_co_advisor on public.profiles;
create policy profiles_select_co_advisor on public.profiles
  for select to authenticated
  using (app.can_access_portal() and app.is_advisor_viewer_of(id));

-- Storage objects are keyed by the owner's uid in the first folder. The 0015
-- read policies use `app.is_advisor_of`, which is now primary-only, so a
-- Co-guide would lose the attachment. These permissive SELECT policies restore
-- the read for a Co-guide and give a project PI access to their member's file.
drop policy if exists documents_read_authority on storage.objects;
create policy documents_read_authority on storage.objects
  for select to authenticated
  using (
    bucket_id = 'documents'
    and app.can_access_portal()
    and (storage.foldername(name))[1] ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
    and (
      app.is_advisor_viewer_of(((storage.foldername(name))[1])::uuid)
      or (
        app.is_project_staff_member(((storage.foldername(name))[1])::uuid)
        and app.is_project_lead_of(auth.uid(), ((storage.foldername(name))[1])::uuid)
      )
    )
  );

drop policy if exists receipts_read_authority on storage.objects;
create policy receipts_read_authority on storage.objects
  for select to authenticated
  using (
    bucket_id = 'receipts'
    and app.can_access_portal()
    and (storage.foldername(name))[1] ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
    and (
      app.is_advisor_viewer_of(((storage.foldername(name))[1])::uuid)
      or (
        app.is_project_staff_member(((storage.foldername(name))[1])::uuid)
        and app.is_project_lead_of(auth.uid(), ((storage.foldername(name))[1])::uuid)
      )
    )
  );

drop policy if exists records_read_authority on storage.objects;
create policy records_read_authority on storage.objects
  for select to authenticated
  using (
    bucket_id = 'records'
    and app.can_access_portal()
    and (storage.foldername(name))[1] ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
    and (
      app.is_advisor_viewer_of(((storage.foldername(name))[1])::uuid)
      or (
        app.is_project_staff_member(((storage.foldername(name))[1])::uuid)
        and app.is_project_lead_of(auth.uid(), ((storage.foldername(name))[1])::uuid)
      )
    )
  );

-- Comments and attachments inherit `app.can_view_leave`. Re-create it with the
-- Co-guide and project-lead reads. The `org_id` predicate is kept when the
-- 0045 org column is present, so this migration cannot un-scope an org.
do $$
declare
  v_org text := '';
begin
  if not exists (
    select 1
    from information_schema.columns
    where table_schema = 'public'
      and table_name = 'leave_requests'
      and column_name = 'org_id'
  ) then
    raise exception
      '0046 requires 0045_multi_org.sql (leave_requests.org_id is missing); apply 0045 first'
      using errcode = '42P01';
  end if;

  v_org := '
      and r.org_id is not null
      and app.is_org_member(r.org_id)';

  execute format($f$
    create or replace function app.can_view_leave(p_request uuid)
    returns boolean
    language sql
    stable
    security definer
    set search_path = public, extensions, pg_temp
    as $body$
      select app.can_access_portal() and exists (
        select 1
        from public.leave_requests r
        where r.id = p_request
          %s
          and (
            app.has_role('super_admin')
            or r.applicant_id = auth.uid()
            or r.raised_by = auth.uid()
            or app.is_advisor_viewer_of(r.applicant_id)
            or app.is_advisor_delegate_for(r.applicant_id)
            or app.is_chair_delegate()
            or app.has_any(array['chair', 'office'])
            or (
              app.is_project_staff_member(r.applicant_id)
              and app.is_project_lead_of(auth.uid(), r.applicant_id)
            )
          )
      );
    $body$;
  $f$, v_org);
end $$;

-- =============================================================================
--  7. ENFORCEMENT: RESTRICTIVE FREEZE / WINDOW POLICIES
-- =============================================================================
-- These policies are ANDed with every permissive policy above. A frozen module,
-- or a closed submission window, denies the write in Postgres as well as in the
-- server action. The office reopens the window (audited) before a correction.

-- Leave: frozen means read-only, including for approvers.
drop policy if exists leave_requests_freeze_insert on public.leave_requests;
create policy leave_requests_freeze_insert on public.leave_requests
  as restrictive
  for insert to authenticated
  with check (not app.is_frozen('leave', applicant_id));

drop policy if exists leave_requests_freeze_update on public.leave_requests;
create policy leave_requests_freeze_update on public.leave_requests
  as restrictive
  for update to authenticated
  using (not app.is_frozen('leave', applicant_id))
  with check (not app.is_frozen('leave', applicant_id));

drop policy if exists leave_approvals_freeze_insert on public.leave_approvals;
create policy leave_approvals_freeze_insert on public.leave_approvals
  as restrictive
  for insert to authenticated
  with check (
    exists (
      select 1
      from public.leave_requests r
      where r.id = leave_approvals.request_id
        and not app.is_frozen('leave', r.applicant_id)
    )
  );

-- Claims: the yearly contingency window (with its grace) and a freeze both deny
-- writes. A `bill` is not part of the yearly contingency cycle, so only the
-- freeze applies to it.
drop policy if exists claims_window_insert on public.claims;
create policy claims_window_insert on public.claims
  as restrictive
  for insert to authenticated
  with check (
    not app.is_frozen('claims', claimant_id)
    and (kind <> 'contingency' or app.claim_window_open(claimant_id))
  );

drop policy if exists claims_window_update on public.claims;
create policy claims_window_update on public.claims
  as restrictive
  for update to authenticated
  using (
    not app.is_frozen('claims', claimant_id)
    and (kind <> 'contingency' or app.claim_window_open(claimant_id))
  )
  with check (
    not app.is_frozen('claims', claimant_id)
    and (kind <> 'contingency' or app.claim_window_open(claimant_id))
  );

drop policy if exists claim_approvals_window_insert on public.claim_approvals;
create policy claim_approvals_window_insert on public.claim_approvals
  as restrictive
  for insert to authenticated
  with check (
    exists (
      select 1
      from public.claims c
      where c.id = claim_approvals.claim_id
        and not app.is_frozen('claims', c.claimant_id)
        and (c.kind <> 'contingency' or app.claim_window_open(c.claimant_id))
    )
  );

-- Progress reports: the scholar's DC/APC cycle and the reports freeze.
drop policy if exists progress_reports_window_insert on public.scholar_progress_reports;
create policy progress_reports_window_insert on public.scholar_progress_reports
  as restrictive
  for insert to authenticated
  with check (app.report_cycle_open(scholar_id));

drop policy if exists progress_reports_window_update on public.scholar_progress_reports;
create policy progress_reports_window_update on public.scholar_progress_reports
  as restrictive
  for update to authenticated
  using (app.report_cycle_open(scholar_id))
  with check (app.report_cycle_open(scholar_id));

-- =============================================================================
--  8. INDEXES FOR THE NEW AUTHORITY LOOKUPS
-- =============================================================================
-- `app.project_lead_of_project` / `app.project_lead_for` read the roster by
-- project and the project by status; both are hot inside RLS on leave/claims.
create index if not exists projects_status_pi_idx
  on public.projects (status, pi_id);

create index if not exists project_members_lead_idx
  on public.project_members (project_id, status, member_role);

create index if not exists advisor_assignments_primary_idx
  on public.advisor_assignments (student_id, advisor_id)
  where is_primary and status = 'accepted';

create index if not exists claim_cycles_live_idx
  on public.claim_cycles (year, scope_type);

create index if not exists review_cycles_live_idx
  on public.review_cycles (year, kind, opens_on desc);

