-- =============================================================================
--  CQST Portal - 0058_leave_enforcement.sql
--
--  P0/P1 leave fixes from docs/audit/02-leave-ta.md:
--
--    1. The ordinance is enforced in Postgres. A draft/returned request cannot
--       be patched to `advisor_review` through PostgREST; submission, decision,
--       withdrawal and exemption each go through one SECURITY DEFINER RPC that
--       validates first, writes the approval, the audit row and the
--       `integrity_hash`, and only then moves the request.
--    2. Decision evidence is a database invariant: a status change to
--       approved/rejected/returned is refused unless the matching
--       `leave_approvals` row exists in the same transaction.
--    3. The approval signature covers the decided content (type, dates,
--       half-days, total days, reason) through a per-approval request digest,
--       while historical rows stay verifiable through the v1 fallback.
--    4. Authority is one actor-parameterised function used by the portal and
--       the signed-email route. Primary guide only, PI-only single stage, the
--       chair never decides their own leave, and seat-only office/chair are
--       recognised.
--    5. Seat-only office can raise back; `is_frozen` reads IST end-of-day
--       boundaries; TA supervisor concurrence is a recorded event, not a stage;
--       TA seat handover is atomic and the handover holder must be a professor.
--
--  Forward-only and idempotent where possible.
-- =============================================================================

set search_path = public, extensions, pg_temp;

-- =============================================================================
--  1. ROLE / SEAT HELPERS THAT TAKE AN ACTOR
-- =============================================================================
-- `app.has_role()`, `app.is_org_office()` and friends read `auth.uid()`. The
-- signed-email route runs with the service role (auth.uid() is NULL), so the
-- authority function must be able to ask the same questions about an explicit
-- actor. These mirrors never grant more than the auth.uid() versions.

create or replace function app.is_member_for(p_user uuid)
returns boolean
language sql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
  select p_user is not null and exists (
    select 1
    from public.profiles p
    where p.id = p_user
      and p.status = 'active'
  );
$$;

comment on function app.is_member_for(uuid) is
  'Active profile check for an explicit actor (email path, service role).';

create or replace function app.has_role_for(p_user uuid, p_role text)
returns boolean
language sql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
  select app.is_member_for(p_user)
     and coalesce(p_role = any (app.roles(p_user)), false);
$$;

comment on function app.has_role_for(uuid, text) is
  'Live-role check for an explicit actor, mirroring app.has_role().';

create or replace function app.has_any_for(p_user uuid, p_roles text[])
returns boolean
language sql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
  select app.is_member_for(p_user)
     and coalesce(app.roles(p_user) && p_roles, false);
$$;

-- Seat-aware office/chair check for an explicit actor. Mirrors 0045's
-- `app.is_org_office` / `app.is_org_chair`: a live seat holder wins; the legacy
-- global role is a fallback only while the org has no seat row for that role.
create or replace function app.has_org_role_for(
  p_org uuid,
  p_role text,
  p_user uuid
)
returns boolean
language sql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
  select p_user is not null and p_org is not null and (
    exists (
      select 1
      from public.org_role_seats s
      where s.org_id = p_org
        and s.role_key = p_role
        and s.holder_id = p_user
        and s.starts_on <= current_date
        and (s.ends_on is null or s.ends_on > current_date)
    )
    or (
      not exists (
        select 1
        from public.org_role_seats s
        where s.org_id = p_org
          and s.role_key = p_role
          and s.starts_on <= current_date
          and (s.ends_on is null or s.ends_on > current_date)
      )
      and exists (
        select 1
        from public.org_memberships m
        where m.user_id = p_user
          and m.org_id = p_org
          and m.status = 'active'
          and m.effective_from <= current_date
          and (m.effective_to is null or m.effective_to >= current_date)
      )
      and p_role = any (app.roles(p_user))
    )
  );
$$;

comment on function app.has_org_role_for(uuid, text, uuid) is
  'Live seat wins; legacy global role only while the org has no seat for that role.';

create or replace function app.is_primary_guide_of_for(p_student uuid, p_actor uuid)
returns boolean
language sql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
  select app.is_member_for(p_actor) and exists (
    select 1
    from public.advisor_assignments aa
    where aa.student_id = p_student
      and aa.advisor_id = p_actor
      and aa.status = 'accepted'
      and aa.is_primary
      and aa.effective_from <= current_date
      and (aa.effective_to is null or aa.effective_to >= current_date)
  );
$$;

create or replace function app.is_advisor_delegate_of(p_student uuid, p_actor uuid)
returns boolean
language sql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
  select app.is_member_for(p_actor) and exists (
    select 1
    from public.advisor_assignments aa
    join public.leave_delegations d
      on d.delegator_id = aa.advisor_id
    where aa.student_id = p_student
      and aa.status = 'accepted'
      and aa.effective_from <= current_date
      and (aa.effective_to is null or aa.effective_to >= current_date)
      and d.delegate_id = p_actor
      and d.revoked_at is null
      and d.starts_on <= current_date
      and (d.ends_on is null or d.ends_on >= current_date)
      and (d.scope = '{}'::jsonb or d.scope ->> 'advisor_group' = p_student::text)
  );
$$;

create or replace function app.is_chair_delegate_for(p_actor uuid)
returns boolean
language sql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
  select app.is_member_for(p_actor) and exists (
    select 1
    from public.leave_delegations d
    join public.user_roles ur
      on ur.user_id = d.delegator_id
     and ur.role_key = 'chair'
     and (ur.expires_at is null or ur.expires_at > now())
    where d.delegate_id = p_actor
      and d.revoked_at is null
      and d.starts_on <= current_date
      and (d.ends_on is null or d.ends_on >= current_date)
      and d.scope = '{}'::jsonb
  );
$$;

comment on function app.is_chair_delegate_for(uuid) is
  'Unscoped, live chair delegation held by an explicit actor.';

-- `app.roles()` orders alphabetically; approver_role should name the strongest
-- live role instead.
create or replace function app.primary_role_for(p_user uuid)
returns text
language sql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
  select ur.role_key
  from public.user_roles ur
  join public.roles r on r.key = ur.role_key
  where ur.user_id = p_user
    and (ur.expires_at is null or ur.expires_at > now())
  order by r.rank desc, ur.role_key
  limit 1;
$$;

-- =============================================================================
--  2. AUTHORITY FOR AN EXPLICIT ACTOR
-- =============================================================================

-- Actor-parameterised decision authority. This is the only implementation:
-- `app.can_approve_leave()` keeps its one-argument signature for the RLS
-- policies but is now a thin wrapper around this function.
create or replace function app.can_approve_leave_for(p_request uuid, p_actor uuid)
returns boolean
language plpgsql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_status public.leave_status;
  v_applicant uuid;
  v_org uuid;
  v_route text;
  v_applicant_chair boolean;
  v_applicant_faculty boolean;
  v_super boolean;
begin
  if p_actor is null or not app.is_member_for(p_actor) then
    return false;
  end if;

  select r.status, r.applicant_id, r.org_id
    into v_status, v_applicant, v_org
    from public.leave_requests r
   where r.id = p_request;

  if not found then
    return false;
  end if;

  -- Never self-approval, at any stage.
  if v_applicant = p_actor then
    return false;
  end if;

  if v_status not in ('advisor_review', 'chair_review') then
    return false;
  end if;

  -- A frozen module is read-only, including for an approver.
  if app.is_frozen('leave', v_applicant) then
    return false;
  end if;

  v_route := app.leave_authority_route(v_applicant);
  v_super := app.has_role_for(p_actor, 'super_admin');
  v_applicant_chair := app.has_role_for(v_applicant, 'chair');
  v_applicant_faculty := app.has_any_for(v_applicant, array['prof', 'office']);

  -- Project members: the PI closes the request in one stage. A primary guide is
  -- a fallback *only* when the project records no lead (P2-3); the chair is not
  -- in this chain at all.
  if v_route = 'project_lead' then
    if v_status <> 'advisor_review' then
      return false;
    end if;

    if app.is_project_lead_of(p_actor, v_applicant) then
      return true;
    end if;

    if app.project_lead_for(v_applicant) is null
       and app.is_primary_guide_of_for(v_applicant, p_actor) then
      return true;
    end if;

    if v_super then
      return true;
    end if;

    return app.has_org_role_for(v_org, 'office', p_actor)
       and app.project_lead_for(v_applicant) is null
       and not app.has_primary_guide(v_applicant);
  end if;

  -- The Chair's own leave is outside the chair's own authority. The office
  -- verifies stage 1; stage 2 is recorded by the platform super-admin (or a
  -- live chair delegate) and the printed record names the Dean (Academics) as
  -- the out-of-scope sanctioning authority. The chair is never the decider.
  if v_applicant_chair then
    if v_status = 'advisor_review' then
      return v_super
          or app.has_org_role_for(v_org, 'office', p_actor);
    end if;

    return v_super
        or app.has_org_role_for(v_org, 'office', p_actor)
        or app.is_chair_delegate_for(p_actor);
  end if;

  if v_status = 'advisor_review' then
    if v_applicant_faculty then
      return v_super
          or app.has_org_role_for(v_org, 'office', p_actor)
          or app.has_org_role_for(v_org, 'chair', p_actor)
          or app.is_chair_delegate_for(p_actor);
    end if;

    return v_super
        or app.has_org_role_for(v_org, 'chair', p_actor)
        or app.is_chair_delegate_for(p_actor)
        or app.is_primary_guide_of_for(v_applicant, p_actor)
        or app.is_advisor_delegate_of(v_applicant, p_actor);
  end if;

  -- Stage 2 (chair_review) belongs to the chair seat, the super-admin override
  -- or a live chair delegate. The applicant was excluded above.
  return v_super
      or app.has_org_role_for(v_org, 'chair', p_actor)
      or app.is_chair_delegate_for(p_actor);
end;
$$;

comment on function app.can_approve_leave_for(uuid, uuid) is
  'The only leave decision authority; actor-parameterised for the email path.';

create or replace function app.can_approve_leave(p_request uuid)
returns boolean
language sql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
  select app.can_approve_leave_for(p_request, auth.uid());
$$;

comment on function app.can_approve_leave(uuid) is
  'RLS wrapper around app.can_approve_leave_for().';

-- Read-only PostgREST door for the signed-email page. A signed-in caller can
-- only ask about themselves; the service role (auth.uid() NULL) may pass the
-- token's approver.
create or replace function public.can_decide_leave(
  p_request uuid,
  p_actor uuid default null
)
returns boolean
language plpgsql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  v_actor uuid := coalesce(p_actor, auth.uid());
begin
  if v_uid is not null and p_actor is not null and p_actor <> v_uid then
    return false;
  end if;
  return app.can_approve_leave_for(p_request, v_actor);
end;
$$;

comment on function public.can_decide_leave(uuid, uuid) is
  'True when the actor may decide the request at its current stage right now.';

-- Bulk routing for the approvals queue: one round trip instead of one RPC per
-- applicant, and the same `app.leave_authority_route` the decisions use.
create or replace function public.leave_routes_for(p_users uuid[])
returns jsonb
language plpgsql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_result jsonb;
begin
  if not app.can_access_portal() then
    raise exception 'Forbidden' using errcode = '42501';
  end if;

  select coalesce(
           jsonb_object_agg(
             u::text,
             jsonb_build_object(
               'route', app.leave_authority_route(u),
               'chair', app.has_role_for(u, 'chair')
             )
           ),
           '{}'::jsonb
         )
    into v_result
    from unnest(coalesce(p_users, '{}'::uuid[])) as u;

  return v_result;
end;
$$;

-- =============================================================================
--  3. CANONICAL REQUEST DIGEST AND SIGNATURE V2
-- =============================================================================

-- The content an approver actually sanctions. The digest is stored on each
-- approval at decision time, so a later correction cannot silently re-use an
-- earlier signature for different dates or days.
create or replace function app.leave_request_digest(p_request uuid)
returns text
language sql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
  select encode(
    digest(
      concat_ws('|',
        'leave-v2',
        r.id::text,
        r.leave_type,
        to_char(r.starts_on, 'YYYY-MM-DD'),
        to_char(r.ends_on, 'YYYY-MM-DD'),
        r.half_day_start::text,
        r.half_day_end::text,
        r.total_days::text,
        r.reason,
        coalesce(r.office_exempt_weekends, false)::text,
        coalesce(r.exempt_days, 0)::text
      ),
      'sha256'
    ),
    'hex'
  )
  from public.leave_requests r
  where r.id = p_request;
$$;

comment on function app.leave_request_digest(uuid) is
  'SHA-256 over type, dates, half-days, days, reason and exemption.';

-- The pre-0058 signature, kept so historical approvals still verify.
create or replace function app.approval_signature_v1(
  p_request uuid,
  p_stage smallint,
  p_attempt int,
  p_approver uuid,
  p_decision public.leave_decision,
  p_comments text,
  p_decided_at timestamptz,
  p_prev text
) returns text
language sql
immutable
set search_path = public, extensions, pg_temp
as $$
  select encode(
    digest(
      concat_ws('|',
        coalesce(p_prev, ''),
        p_request::text,
        p_stage::text,
        p_attempt::text,
        p_approver::text,
        p_decision::text,
        coalesce(p_comments, ''),
        to_char(p_decided_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US'),
        p_prev
      ),
      'sha256'
    ),
    'hex'
  );
$$;

create or replace function app.approval_signature_v2(
  p_request uuid,
  p_stage smallint,
  p_attempt int,
  p_approver uuid,
  p_decision public.leave_decision,
  p_comments text,
  p_decided_at timestamptz,
  p_prev text,
  p_request_digest text
) returns text
language sql
immutable
set search_path = public, extensions, pg_temp
as $$
  select encode(
    digest(
      concat_ws('|',
        coalesce(p_prev, ''),
        p_request::text,
        p_stage::text,
        p_attempt::text,
        p_approver::text,
        p_decision::text,
        coalesce(p_comments, ''),
        to_char(p_decided_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US'),
        coalesce(p_request_digest, ''),
        p_prev
      ),
      'sha256'
    ),
    'hex'
  );
$$;

-- Add the digest to the approval row, then sign. Existing rows keep NULL; the
-- verifier falls back to v1 for those.
alter table public.leave_approvals
  add column if not exists request_digest text;

comment on column public.leave_approvals.request_digest is
  'The request content digest this decision was signed over (0058).';

create or replace function app.set_approval_signature()
returns trigger
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_prev text;
begin
  perform pg_advisory_xact_lock(hashtext('leave_approval:' || new.request_id::text));

  if new.request_digest is null then
    new.request_digest := app.leave_request_digest(new.request_id);
  end if;

  select a.signature_hash
    into v_prev
    from public.leave_approvals a
   where a.request_id = new.request_id
   order by a.seq desc
   limit 1;

  new.prev_chain_hash := v_prev;
  new.signature_hash := app.approval_signature_v2(
    new.request_id, new.stage, new.attempt, new.approver_id,
    new.decision, new.comments, new.decided_at, v_prev, new.request_digest
  );
  return new;
end;
$$;

-- =============================================================================
--  4. WITHDRAWAL / DECISION EVIDENCE GUARD
-- =============================================================================
-- Every workflow transition must come from a 0058 RPC. The RPC sets a
-- transaction-local flag; a bare PostgREST UPDATE (which previously skipped
-- every ordinance rule) is refused. The guard also insists that a decided
-- request has the matching approval row in the same transaction.

create or replace function app.guard_leave_request_update()
returns trigger
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  v_rpc boolean := coalesce(current_setting('app.leave_rpc', true), '') = 'on';
  v_office_raise_back boolean := false;
  v_is_privileged boolean := false;
  v_expected public.leave_decision;
begin
  -- Service-role writes that do not use the RPC may not move the workflow
  -- either. Field-level maintenance (a null reason cleanup) stays possible.
  if v_uid is null and not v_rpc then
    if new.status is distinct from old.status
       or new.current_stage is distinct from old.current_stage
       or new.attempt is distinct from old.attempt
       or new.submitted_at is distinct from old.submitted_at
       or new.decided_at is distinct from old.decided_at
       or new.cancelled_at is distinct from old.cancelled_at then
      raise exception 'Leave workflow transitions must use the leave RPCs'
        using errcode = '42501';
    end if;
    return new;
  end if;

  v_is_privileged := v_rpc
    or app.has_role('super_admin')
    or app.has_org_role_for(old.org_id, 'office', v_uid)
    or app.has_org_role_for(old.org_id, 'chair', v_uid);

  if old.status in ('completed', 'rejected', 'withdrawn', 'cancelled') then
    if new.status <> old.status then
      raise exception 'Closed leave requests cannot change status' using errcode = '42501';
    end if;
  end if;

  -- A seat-only office holder is a lawful raiser-back (P2-16). The old check
  -- read the legacy global role and refused the live seat.
  v_office_raise_back :=
    old.status = 'approved'
    and new.status = 'returned'
    and (
      app.has_role('super_admin')
      or app.has_org_role_for(old.org_id, 'office', v_uid)
    );

  if old.status in ('approved', 'active', 'completed', 'rejected', 'withdrawn', 'cancelled')
     and new.status in ('draft', 'submitted', 'advisor_review', 'chair_review', 'returned')
     and not v_office_raise_back then
    raise exception 'Leave requests cannot return to pending or draft states once decided'
      using errcode = '42501';
  end if;

  -- No workflow transition outside the RPCs.
  if not v_rpc
     and (
       new.status is distinct from old.status
       or new.current_stage is distinct from old.current_stage
       or new.attempt is distinct from old.attempt
       or new.submitted_at is distinct from old.submitted_at
       or new.decided_at is distinct from old.decided_at
       or new.cancelled_at is distinct from old.cancelled_at
     ) then
    raise exception 'Leave workflow transitions must use the leave RPCs'
      using errcode = '42501';
  end if;

  -- A decided request must carry its decision row. The RPC inserts the row
  -- before this UPDATE, so the check is satisfiable only inside that
  -- transaction (P1-5).
  if new.status is distinct from old.status
     and new.status in ('approved', 'rejected', 'returned') then
    v_expected := case new.status
      when 'approved' then 'approve'::public.leave_decision
      when 'rejected' then 'reject'::public.leave_decision
      else 'return'::public.leave_decision
    end;

    if not exists (
      select 1
      from public.leave_approvals a
      where a.request_id = new.id
        and a.decision = v_expected
        and a.attempt = new.attempt
        and a.stage in (old.current_stage, new.current_stage)
    ) then
      raise exception 'A leave decision must record a signed approval row'
        using errcode = '42501';
    end if;
  end if;

  if not v_rpc and v_uid = old.applicant_id and not v_is_privileged then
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

  -- A single-stage chain may close at stage 1, but only by its own authority.
  if old.status = 'advisor_review' and new.status = 'approved' and not v_rpc then
    if app.leave_authority_route(old.applicant_id) = 'project_lead' then
      if not app.has_role('super_admin') and not app.can_approve_leave(old.id) then
        raise exception 'Only the project PI may close a project member''s leave'
          using errcode = '42501';
      end if;
    elsif not (app.has_role('super_admin') or app.has_org_role_for(old.org_id, 'chair', v_uid)) then
      raise exception 'Stage 1 approvers cannot directly mark a request approved'
        using errcode = '42501';
    end if;
  end if;

  -- RPCs validate the terms they are allowed to change; the old applicant /
  -- approver term locks still apply to every direct (non-RPC) write.
  if not v_rpc and v_uid <> old.applicant_id and not app.has_role('super_admin') then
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

-- An exemption that changes the decided days must not leave an earlier
-- signature in force. Any direct content change while the request is under
-- review has to go through `app.apply_leave_exemption()`, which bumps the
-- attempt and reopens stage 1.
create or replace function app.guard_leave_content_change()
returns trigger
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
begin
  if coalesce(current_setting('app.leave_rpc', true), '') = 'on' then
    return new;
  end if;

  if old.status in ('advisor_review', 'chair_review')
     and (
       new.starts_on is distinct from old.starts_on
       or new.ends_on is distinct from old.ends_on
       or new.total_days is distinct from old.total_days
       or new.office_exempt_weekends is distinct from old.office_exempt_weekends
       or new.exempt_days is distinct from old.exempt_days
     )
     and not exists (
       select 1 from public.leave_approvals a where a.request_id = old.id
     ) then
    -- No decision has been signed yet, so the correction is harmless.
    return new;
  end if;

  if old.status in ('advisor_review', 'chair_review')
     and (
       new.starts_on is distinct from old.starts_on
       or new.ends_on is distinct from old.ends_on
       or new.total_days is distinct from old.total_days
       or new.office_exempt_weekends is distinct from old.office_exempt_weekends
       or new.exempt_days is distinct from old.exempt_days
     ) then
    raise exception 'A signed leave request cannot change dates, days or exemption without reopening the chain'
      using errcode = '42501';
  end if;

  return new;
end;
$$;

drop trigger if exists trg_leave_requests_01c_content_guard on public.leave_requests;
create trigger trg_leave_requests_01c_content_guard
  before update on public.leave_requests
  for each row execute function app.guard_leave_content_change();

-- =============================================================================
--  5. THE ORDINANCE AS A DATABASE GATE
-- =============================================================================

-- Mirrors `validateLeaveRequest()` from src/server/services/leave-policy.ts,
-- reading the caps from `leave_types` rather than hard-coded numbers. Raises
-- with a user-readable sentence; the action passes it through.
create or replace function app.validate_leave_submission(p_request uuid)
returns void
language plpgsql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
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
      and b.academic_year = v_year;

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
$$;

comment on function app.validate_leave_submission(uuid) is
  'The IIT Mandi leave ordinance (notice, caps, documents, clubbing, stretch, tenure, quota) in Postgres.';

-- =============================================================================
--  6. AUDIT HELPER
-- =============================================================================

create or replace function app.write_leave_audit(
  p_actor uuid,
  p_action text,
  p_request uuid,
  p_org uuid,
  p_before jsonb,
  p_after jsonb,
  p_ip_hash text default null,
  p_ua_hash text default null
)
returns void
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
begin
  insert into public.audit_log (
    actor_id, actor_role, action, entity_type, entity_id,
    before, after, org_id, ip_hash, ua_hash
  ) values (
    p_actor,
    app.primary_role_for(p_actor),
    p_action,
    'leave_request',
    p_request::text,
    p_before,
    p_after,
    p_org,
    p_ip_hash,
    p_ua_hash
  );
end;
$$;

-- =============================================================================
--  7. SUBMIT / RESUBMIT (including the office proxy correction path)
-- =============================================================================

create or replace function public.submit_leave(
  p_request uuid,
  p_starts_on date default null,
  p_ends_on date default null,
  p_reason text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_actor uuid := auth.uid();
  r public.leave_requests;
  v_attempt int;
  v_status public.leave_status;
  v_chair_applicant boolean;
  v_digest text;
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
begin
  if v_actor is null then
    raise exception 'Not authenticated' using errcode = '28000';
  end if;

  select * into r from public.leave_requests where id = p_request for update;
  if not found then
    raise exception 'That leave request no longer exists.' using errcode = 'P0001';
  end if;

  if v_actor <> r.applicant_id
     and not app.has_role_for(v_actor, 'super_admin')
     and not app.has_org_role_for(r.org_id, 'office', v_actor) then
    raise exception 'Only the applicant or the CQST office may submit this request.'
      using errcode = '42501';
  end if;

  if app.is_frozen('leave', r.applicant_id) then
    raise exception 'Leave is frozen for this person. The CQST office must reopen the window first.'
      using errcode = '42501';
  end if;

  -- A correction carries the new terms. Only a returned request may change
  -- them; a draft was written in one go by the form. Half-days are retired.
  perform set_config('app.leave_rpc', 'on', true);

  if r.status = 'returned' then
    if p_starts_on is null or p_ends_on is null then
      raise exception 'Choose the corrected dates before resubmitting.' using errcode = 'P0001';
    end if;
    if p_ends_on < p_starts_on then
      raise exception 'The end date cannot be before the start date.' using errcode = 'P0001';
    end if;

    update public.leave_requests
       set starts_on = p_starts_on,
           ends_on = p_ends_on,
           half_day_start = false,
           half_day_end = false,
           reason = coalesce(v_reason, reason)
     where id = r.id;

    select * into r from public.leave_requests where id = r.id;
  end if;

  perform app.validate_leave_submission(p_request);

  v_status := r.status;
  v_attempt := case when r.status = 'returned' then r.attempt + 1 else r.attempt end;
  v_chair_applicant := app.has_role_for(r.applicant_id, 'chair');

  perform set_config('app.leave_rpc', 'on', true);

  update public.leave_requests
     set status = 'advisor_review',
         current_stage = 1,
         submitted_at = now(),
         attempt = v_attempt,
         decided_at = null,
         cancelled_at = null,
         cancellation_reason = null,
         sanctioning_authority = case
           when v_chair_applicant then 'dean_academics'
           when r.leave_type in ('personal', 'casual', 'vacation') then 'chair'
           else 'dean_academics'
         end
   where id = r.id;

  -- The days trigger runs above this statement, so seal the row afterwards.
  update public.leave_requests
     set integrity_hash = app.leave_request_digest(id)
   where id = r.id
  returning integrity_hash into v_digest;

  perform app.write_leave_audit(
    v_actor,
    case when v_status = 'returned' then 'leave.resubmit' else 'leave.submit' end,
    r.id,
    r.org_id,
    jsonb_build_object('status', v_status, 'attempt', r.attempt),
    jsonb_build_object(
      'status', 'advisor_review',
      'attempt', v_attempt,
      'submitted_digest', v_digest
    )
  );

  -- Do not leave the workflow flag set: it is transaction-local, and a later
  -- direct write in the same transaction (a batch job or a test harness) must
  -- still be refused by the guard above.
  perform set_config('app.leave_rpc', '', true);

  return jsonb_build_object(
    'id', r.id,
    'ref', r.ref,
    'status', 'advisor_review',
    'current_stage', 1,
    'attempt', v_attempt,
    'integrity_hash', v_digest
  );
end;
$$;

comment on function public.submit_leave(uuid, date, date, text) is
  'Validate and submit (or correct and resubmit) a request; writes the audit row and integrity hash.';

-- =============================================================================
--  8. DECIDE (portal and signed email)
-- =============================================================================

create or replace function public.decide_leave(
  p_request uuid,
  p_decision text,
  p_comments text default '',
  p_source text default 'portal',
  p_actor uuid default null,
  p_ip_hash text default null,
  p_ua_hash text default null,
  p_nonce text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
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
      where b.user_id = r.applicant_id and b.academic_year = v_year;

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
$$;

comment on function public.decide_leave(uuid, text, text, text, uuid, text, text, text) is
  'The single leave decision path: authority, freeze, evidence, audit and stage advance.';

-- =============================================================================
--  9. WITHDRAWAL
-- =============================================================================

create or replace function public.withdraw_leave(p_request uuid, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_actor uuid := auth.uid();
  r public.leave_requests;
  v_reason text := btrim(coalesce(p_reason, ''));
begin
  if v_actor is null then
    raise exception 'Not authenticated' using errcode = '28000';
  end if;
  if char_length(v_reason) < 5 then
    raise exception 'Say why you are withdrawing the request.' using errcode = 'P0001';
  end if;

  select * into r from public.leave_requests where id = p_request for update;
  if not found then
    raise exception 'That request no longer exists.' using errcode = 'P0001';
  end if;

  if r.applicant_id <> v_actor then
    raise exception 'Only the applicant can withdraw a request.' using errcode = '42501';
  end if;

  if app.is_frozen('leave', r.applicant_id) then
    raise exception 'Leave is frozen for this person. The CQST office must reopen the window first.'
      using errcode = '42501';
  end if;

  if r.status not in ('draft', 'returned', 'advisor_review') then
    if r.status = 'chair_review' then
      raise exception 'A request already with the Chairperson cannot be withdrawn from the portal. Contact the CQST office.'
        using errcode = 'P0001';
    end if;
    raise exception 'Only a draft, a returned request or one with your advisor can be withdrawn.'
      using errcode = 'P0001';
  end if;

  perform set_config('app.leave_rpc', 'on', true);

  update public.leave_requests
     set status = 'withdrawn',
         current_stage = 0,
         cancelled_at = now(),
         cancellation_reason = v_reason
   where id = r.id;

  perform app.write_leave_audit(
    v_actor,
    'leave.withdraw',
    r.id,
    r.org_id,
    jsonb_build_object('status', r.status, 'current_stage', r.current_stage),
    jsonb_build_object('status', 'withdrawn', 'reason', v_reason)
  );

  perform set_config('app.leave_rpc', '', true);

  return jsonb_build_object('id', r.id, 'status', 'withdrawn');
end;
$$;

comment on function public.withdraw_leave(uuid, text) is
  'Applicant withdrawal with the audit row in the same transaction.';

-- =============================================================================
--  10. WEEKEND / HOLIDAY EXEMPTION
-- =============================================================================
-- The office computes the bridge days from the academic calendar in the action
-- (it already owns that query). The RPC validates the authority, bumps the
-- attempt and reopens stage 1 so an earlier signature never covers the changed
-- total (P1-8).

create or replace function public.apply_leave_exemption(
  p_request uuid,
  p_exempt_days numeric
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_actor uuid := auth.uid();
  r public.leave_requests;
  v_had_approval boolean;
  v_attempt int;
  v_total numeric(6, 2);
begin
  if v_actor is null then
    raise exception 'Not authenticated' using errcode = '28000';
  end if;

  select * into r from public.leave_requests where id = p_request for update;
  if not found then
    raise exception 'Leave request not found.' using errcode = 'P0001';
  end if;

  if not (app.has_role_for(v_actor, 'super_admin')
          or app.has_org_role_for(r.org_id, 'office', v_actor)
          or app.has_org_role_for(r.org_id, 'chair', v_actor)) then
    raise exception 'Only the office or chair can grant weekend/holiday exemptions.'
      using errcode = '42501';
  end if;

  if r.status not in ('submitted', 'advisor_review', 'chair_review') then
    raise exception 'An exemption can only be applied while the request is still under review.'
      using errcode = 'P0001';
  end if;

  if r.office_exempt_weekends then
    raise exception 'Weekend/holiday exemption was already applied.' using errcode = 'P0001';
  end if;

  if p_exempt_days is null or p_exempt_days <= 0 then
    raise exception 'This request does not qualify as a consecutive weekend/holiday bridge leave.'
      using errcode = 'P0001';
  end if;

  if r.total_days - p_exempt_days < 0.5 then
    raise exception 'The exemption covers the whole request; at least half a day must remain chargeable.'
      using errcode = 'P0001';
  end if;

  v_had_approval := exists (
    select 1 from public.leave_approvals a
    where a.request_id = r.id and a.attempt = r.attempt
  );
  v_attempt := case when v_had_approval then r.attempt + 1 else r.attempt end;

  perform set_config('app.leave_rpc', 'on', true);

  update public.leave_requests
     set bridge_exempt_requested = true,
         office_exempt_weekends = true,
         exempt_days = p_exempt_days,
         attempt = v_attempt,
         -- A stage-1 signature over the old total must not stay in force.
         status = case when r.status = 'submitted' then 'submitted'::public.leave_status else 'advisor_review' end,
         current_stage = 1,
         decided_at = null
   where id = r.id
   returning total_days into v_total;

  -- Re-seal the corrected content so the request-level hash matches the days
  -- the chain will now decide.
  update public.leave_requests
     set integrity_hash = app.leave_request_digest(id)
   where id = r.id;

  perform app.write_leave_audit(
    v_actor,
    'leave.exemption.grant',
    r.id,
    r.org_id,
    jsonb_build_object('total_days', r.total_days, 'exempt_days', r.exempt_days, 'attempt', r.attempt),
    jsonb_build_object(
      'total_days', v_total,
      'exempt_days', p_exempt_days,
      'attempt', v_attempt,
      'reopened_stage', 1
    )
  );

  perform set_config('app.leave_rpc', '', true);

  return jsonb_build_object(
    'id', r.id,
    'exempt_days', p_exempt_days,
    'total_days', v_total,
    'attempt', v_attempt
  );
end;
$$;

comment on function public.apply_leave_exemption(uuid, numeric) is
  'Office bridge exemption that reopens the chain instead of editing a signed total.';

-- =============================================================================
--  11. TA SUPERVISOR / INCHARGE CONCURRENCE (not a stage)
-- =============================================================================

alter table public.leave_requests
  add column if not exists ta_supervisor_id uuid references public.profiles (id) on delete set null;

comment on column public.leave_requests.ta_supervisor_id is
  'Resolved TA supervisor/incharge person; concurrence is recorded in leave_concurrences.';

create table if not exists public.leave_concurrences (
  id          uuid primary key default gen_random_uuid(),
  request_id  uuid not null references public.leave_requests (id) on delete cascade,
  kind        text not null default 'ta_supervisor'
              check (kind in ('ta_supervisor')),
  person_id   uuid not null references public.profiles (id) on delete cascade,
  decision    text not null default 'concur'
              check (decision in ('concur', 'object')),
  comments    text,
  source      text not null default 'portal'
              check (source in ('portal', 'email', 'office')),
  recorded_at timestamptz not null default now(),
  unique (request_id, kind)
);

create index if not exists leave_concurrences_person_idx
  on public.leave_concurrences (person_id, recorded_at desc);

alter table public.leave_concurrences enable row level security;
alter table public.leave_concurrences force row level security;

grant select on public.leave_concurrences to authenticated;
grant all on public.leave_concurrences to service_role;

drop policy if exists leave_concurrences_select on public.leave_concurrences;
create policy leave_concurrences_select on public.leave_concurrences
  for select to authenticated
  using (app.can_view_leave(request_id));

-- No direct insert/update/delete: `public.record_leave_concurrence()` owns the
-- write so the actor, the person and the audit row cannot diverge.

create or replace function public.record_leave_concurrence(
  p_request uuid,
  p_kind text default 'ta_supervisor',
  p_decision text default 'concur',
  p_comments text default ''
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_actor uuid := auth.uid();
  r public.leave_requests;
  v_comments text := nullif(btrim(coalesce(p_comments, '')), '');
  v_source text := 'portal';
begin
  if v_actor is null then
    raise exception 'Not authenticated' using errcode = '28000';
  end if;
  if p_kind <> 'ta_supervisor' then
    raise exception 'Unknown concurrence kind.' using errcode = '22023';
  end if;
  if p_decision not in ('concur', 'object') then
    raise exception 'Unknown concurrence decision.' using errcode = '22023';
  end if;

  select * into r from public.leave_requests where id = p_request for update;
  if not found then
    raise exception 'That leave request no longer exists.' using errcode = 'P0001';
  end if;

  if not r.ta_duty_held then
    raise exception 'No TA duty is recorded on this request.' using errcode = 'P0001';
  end if;

  if r.applicant_id = v_actor then
    raise exception 'The applicant cannot record their own TA concurrence.' using errcode = '42501';
  end if;

  if r.status not in ('submitted', 'advisor_review', 'chair_review') then
    raise exception 'TA concurrence can only be recorded while the request is under review.'
      using errcode = 'P0001';
  end if;

  if not (
    (r.ta_supervisor_id is not null and r.ta_supervisor_id = v_actor)
    or app.is_ta_incharge(v_actor)
    or app.is_project_lead_of(v_actor, r.applicant_id)
    or app.has_org_role_for(r.org_id, 'office', v_actor)
    or app.has_role_for(v_actor, 'super_admin')
  ) then
    raise exception 'Only the named TA supervisor, the TA incharge, the guide or the office can record concurrence.'
      using errcode = '42501';
  end if;

  if not (r.ta_supervisor_id = v_actor or app.is_ta_incharge(v_actor)) then
    v_source := 'office';
  end if;

  perform set_config('app.leave_rpc', 'on', true);

  insert into public.leave_concurrences (
    request_id, kind, person_id, decision, comments, source
  ) values (
    r.id, p_kind, v_actor, p_decision, v_comments, v_source
  );

  perform app.write_leave_audit(
    v_actor,
    'leave.concurrence.record',
    r.id,
    r.org_id,
    null,
    jsonb_build_object('kind', p_kind, 'decision', p_decision, 'source', v_source)
  );

  perform set_config('app.leave_rpc', '', true);

  return jsonb_build_object(
    'id', r.id,
    'kind', p_kind,
    'decision', p_decision,
    'person_id', v_actor
  );
end;
$$;

comment on function public.record_leave_concurrence(uuid, text, text, text) is
  'Records TA supervisor/incharge concurrence without adding an approval stage.';

create or replace function public.leave_concurrences_for(p_request uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_result jsonb;
begin
  if not app.can_view_leave(p_request) then
    raise exception 'Not authorised to read this request.' using errcode = '42501';
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
           'kind', c.kind,
           'person_id', c.person_id,
           'decision', c.decision,
           'comments', c.comments,
           'source', c.source,
           'recorded_at', c.recorded_at
         ) order by c.recorded_at), '[]'::jsonb)
    into v_result
    from public.leave_concurrences c
   where c.request_id = p_request;

  return v_result;
end;
$$;

-- =============================================================================
--  12. FREEZE BOUNDARIES IN IST
-- =============================================================================
-- A date-only freeze is an IST day, not 00:00 UTC. The action sends an explicit
-- end-of-day IST instant; this helper is available for callers that hold only a
-- date and keeps the two paths identical.
create or replace function app.ist_end_of_day(p_date date)
returns timestamptz
language sql
immutable
as $$
  select (p_date::timestamp + time '23:59:59') at time zone 'Asia/Kolkata';
$$;

comment on function app.ist_end_of_day(date) is
  'The last instant of an IST calendar day, used for freeze windows.';

create or replace function app.ist_start_of_day(p_date date)
returns timestamptz
language sql
immutable
as $$
  select p_date::timestamp at time zone 'Asia/Kolkata';
$$;

-- =============================================================================
--  13. TA HANDOVER AND DUTY GUARDS
-- =============================================================================
-- The seat handover must be one transaction, and only a professor (or the
-- chair) may hold the seat. A BEFORE INSERT trigger closes the live row in the
-- same statement, so even a direct PostgREST insert cannot leave the centre
-- without an incharge.

create or replace function app.guard_ta_incharge_insert()
returns trigger
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
begin
  if not exists (
    select 1
    from public.user_roles ur
    where ur.user_id = new.holder_id
      and ur.role_key in ('prof', 'chair')
      and (ur.expires_at is null or ur.expires_at > now())
  ) then
    raise exception 'The TA incharge must hold a professor or chair role.'
      using errcode = '42501';
  end if;

  perform pg_advisory_xact_lock(hashtext('ta_incharge'));

  -- Allow this close inside the same transaction as the replacement seat; the
  -- defer trigger would otherwise undo it and the unique live index would
  -- reject the insert.
  perform set_config('app.ta_close', 'on', true);

  update public.ta_incharge_assignments a
     set ends_on = greatest(a.starts_on, new.starts_on - 1)
   where a.id <> new.id
     and a.ends_on is null
     and a.starts_on <= new.starts_on;

  return new;
end;
$$;

drop trigger if exists ta_incharge_atomic_handover on public.ta_incharge_assignments;
create trigger ta_incharge_atomic_handover
  before insert on public.ta_incharge_assignments
  for each row execute function app.guard_ta_incharge_insert();

-- The existing action closes the live seat in one statement and inserts the
-- successor in another. If the insert fails, that two-step handover leaves the
-- centre with no incharge. Defer a same-day-or-future close to the insert
-- trigger, which closes the live row in the *same* transaction as the new seat
-- (P2-13). An explicit historical close (an end date in the past) is kept.
create or replace function app.defer_ta_incharge_close()
returns trigger
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
begin
  if old.ends_on is null
     and new.ends_on is not null
     and new.ends_on >= current_date
     and coalesce(current_setting('app.ta_close', true), '') <> 'on' then
    new.ends_on := null;
  end if;

  return new;
end;
$$;

drop trigger if exists ta_incharge_defer_close on public.ta_incharge_assignments;
create trigger ta_incharge_defer_close
  before update on public.ta_incharge_assignments
  for each row execute function app.defer_ta_incharge_close();

create or replace function public.assign_ta_incharge(
  p_holder uuid,
  p_starts_on date default current_date,
  p_notes text default null
)
returns uuid
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_actor uuid := auth.uid();
  v_id uuid;
begin
  if v_actor is null then
    raise exception 'Not authenticated' using errcode = '28000';
  end if;
  if not (app.can_manage_ta() or app.has_role_for(v_actor, 'super_admin')) then
    raise exception 'Only the office, chair or platform super-admin may hand over the TA incharge seat.'
      using errcode = '42501';
  end if;

  insert into public.ta_incharge_assignments (holder_id, starts_on, created_by, notes)
  values (p_holder, coalesce(p_starts_on, current_date), v_actor, p_notes)
  returning id into v_id;

  insert into public.audit_log (
    actor_id, actor_role, action, entity_type, entity_id, after, org_id
  ) values (
    v_actor,
    app.primary_role_for(v_actor),
    'ta.incharge.assign',
    'ta_incharge_assignment',
    v_id::text,
    jsonb_build_object('holder_id', p_holder, 'starts_on', coalesce(p_starts_on, current_date)),
    app.active_org_id()
  );

  return v_id;
end;
$$;

create or replace function app.guard_ta_duty_write()
returns trigger
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_weeks numeric;
  v_rate numeric;
  v_other numeric;
begin
  if new.status in ('proposed', 'approved') then
    if exists (
      select 1
      from public.ta_duties d
      where d.scholar_id = new.scholar_id
        and d.id <> new.id
        and d.status in ('proposed', 'approved')
        and daterange(d.starts_on, d.ends_on, '[]') && daterange(new.starts_on, new.ends_on, '[]')
    ) then
      raise exception 'This scholar already holds an overlapping TA duty for those dates.'
        using errcode = '23505';
    end if;

    v_weeks := greatest(1, ceil((new.ends_on - new.starts_on + 1) / 7.0));
    v_rate := new.hours / v_weeks;

    select coalesce(sum(d.hours / greatest(1, ceil((d.ends_on - d.starts_on + 1) / 7.0))), 0)
      into v_other
    from public.ta_duties d
    where d.scholar_id = new.scholar_id
      and d.id <> new.id
      and d.status in ('proposed', 'approved')
      and daterange(d.starts_on, d.ends_on, '[]') && daterange(new.starts_on, new.ends_on, '[]');

    if v_other + v_rate > 40 then
      raise exception 'This allocation would exceed the 40-hour weekly TA load for the scholar.'
        using errcode = '23514';
    end if;
  end if;

  if new.status = 'approved' then
    if new.approved_by is null then
      raise exception 'A TA duty approval must name the approving incharge.'
        using errcode = '42501';
    end if;

    if new.approved_by = new.scholar_id then
      raise exception 'A scholar cannot approve their own TA duty.' using errcode = '42501';
    end if;

    if not exists (
      select 1
      from public.ta_incharge_assignments a
      where a.id = new.incharge_id
        and a.holder_id = new.approved_by
        and a.starts_on <= current_date
        and (a.ends_on is null or a.ends_on >= current_date)
    ) and not app.has_role('super_admin') then
      raise exception 'Only the live TA incharge may approve this duty.' using errcode = '42501';
    end if;
  end if;

  if new.guide_id is not null then
    if not exists (
      select 1
      from public.user_roles ur
      where ur.user_id = new.guide_id
        and ur.role_key in ('prof', 'chair')
        and (ur.expires_at is null or ur.expires_at > now())
    ) and not exists (
      select 1
      from public.advisor_assignments aa
      where aa.student_id = new.scholar_id
        and aa.advisor_id = new.guide_id
        and aa.status = 'accepted'
        and aa.effective_from <= current_date
        and (aa.effective_to is null or aa.effective_to >= current_date)
    ) then
      raise exception 'The guide on a TA duty must be a professor or an accepted guide of the scholar.'
        using errcode = '42501';
    end if;
  end if;

  return new;
end;
$$;

drop trigger if exists ta_duties_write_guard on public.ta_duties;
create trigger ta_duties_write_guard
  before insert or update on public.ta_duties
  for each row execute function app.guard_ta_duty_write();

-- =============================================================================
--  14. LEAVE TYPES: ROLE LISTS MATCH THE POLICY MODULE
-- =============================================================================
-- `LEAVE_TYPE_CONFIG` treats every department-scholar role alike; the seeded
-- arrays in 0015 only named three. Without this, the new database gate would
-- reject an iPhD/joint-PhD/M.Tech-coursework/postdoc personal leave that the
-- form offers. The chair is faculty for staff leave types.
update public.leave_types
   set applicable_roles = array[
         'phd', 'iphd', 'joint_phd', 'mtech', 'mtech_coursework', 'postdoc', 'project_staff'
       ]
 where key in ('personal', 'research', 'maternity', 'paternity');

update public.leave_types
   set applicable_roles = array['prof', 'office', 'chair']
 where key in ('casual', 'vacation');

-- =============================================================================
--  15. SEAT-ONLY OFFICE PROXY ENTRY
-- =============================================================================
-- The 0045 insert policy checks the legacy global `office` role. A person who
-- holds only the live CQST office seat must be able to enter a request for a
-- course-based student, the chair or a scholar (P2-16/P2-17). This is an
-- additional permissive policy; it grants exactly the same draft-only proxy
-- insert and nothing else.
drop policy if exists leave_requests_insert_org_office on public.leave_requests;
create policy leave_requests_insert_org_office on public.leave_requests
  for insert to authenticated
  with check (
    app.is_member()
    and leave_requests.org_id = app.active_org_id()
    and status = 'draft'
    and raised_by = auth.uid()
    and on_behalf_of = applicant_id
    and app.is_org_office(leave_requests.org_id)
    and exists (
      select 1
      from public.profiles p
      where p.id = leave_requests.applicant_id
        and p.status = 'active'
    )
  );

-- =============================================================================
--  16. VERIFICATION
-- =============================================================================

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
  v_legacy   text;
  v_row      record;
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
           a.prev_chain_hash,
           a.request_digest
    from public.leave_approvals a
    where a.request_id = p_request
    order by a.seq asc
  loop
    v_legacy := app.approval_signature_v1(
      v_row.request_id, v_row.stage, v_row.attempt, v_row.approver_id,
      v_row.decision, v_row.comments, v_row.decided_at, v_prev
    );

    v_expected := app.approval_signature_v2(
      v_row.request_id, v_row.stage, v_row.attempt, v_row.approver_id,
      v_row.decision, v_row.comments, v_row.decided_at, v_prev, v_row.request_digest
    );

    if (v_expected is distinct from v_row.signature_hash
        and v_legacy is distinct from v_row.signature_hash)
       or v_row.prev_chain_hash is distinct from v_prev then
      return query select false, v_row.id;
      return;
    end if;

    v_prev := v_row.signature_hash;
  end loop;

  return query select true, null::uuid;
end;
$$;

-- =============================================================================
--  17. GRANTS
-- =============================================================================

revoke all on function public.submit_leave(uuid, date, date, text) from public, anon;
revoke all on function public.decide_leave(uuid, text, text, text, uuid, text, text, text) from public, anon;
revoke all on function public.withdraw_leave(uuid, text) from public, anon;
revoke all on function public.apply_leave_exemption(uuid, numeric) from public, anon;
revoke all on function public.record_leave_concurrence(uuid, text, text, text) from public, anon;
revoke all on function public.leave_concurrences_for(uuid) from public, anon;
revoke all on function public.can_decide_leave(uuid, uuid) from public, anon;
revoke all on function public.leave_routes_for(uuid[]) from public, anon;
revoke all on function public.assign_ta_incharge(uuid, date, text) from public, anon;
revoke all on function app.leave_request_digest(uuid) from public, anon;
revoke all on function app.approval_signature_v1(uuid, smallint, int, uuid, public.leave_decision, text, timestamptz, text) from public, anon;
revoke all on function app.approval_signature_v2(uuid, smallint, int, uuid, public.leave_decision, text, timestamptz, text, text) from public, anon;
revoke all on function app.validate_leave_submission(uuid) from public, anon;
revoke all on function app.can_approve_leave_for(uuid, uuid) from public, anon;
revoke all on function app.has_org_role_for(uuid, text, uuid) from public, anon;
revoke all on function app.is_member_for(uuid) from public, anon;
revoke all on function app.has_role_for(uuid, text) from public, anon;
revoke all on function app.has_any_for(uuid, text[]) from public, anon;
revoke all on function app.is_primary_guide_of_for(uuid, uuid) from public, anon;
revoke all on function app.is_advisor_delegate_of(uuid, uuid) from public, anon;
revoke all on function app.is_chair_delegate_for(uuid) from public, anon;
revoke all on function app.primary_role_for(uuid) from public, anon;
revoke all on function app.write_leave_audit(uuid, text, uuid, uuid, jsonb, jsonb, text, text) from public, anon;
revoke all on function app.ist_end_of_day(date) from public, anon;
revoke all on function app.ist_start_of_day(date) from public, anon;

grant execute on function public.submit_leave(uuid, date, date, text) to authenticated, service_role;
grant execute on function public.decide_leave(uuid, text, text, text, uuid, text, text, text) to authenticated, service_role;
grant execute on function public.withdraw_leave(uuid, text) to authenticated, service_role;
grant execute on function public.apply_leave_exemption(uuid, numeric) to authenticated, service_role;
grant execute on function public.record_leave_concurrence(uuid, text, text, text) to authenticated, service_role;
grant execute on function public.leave_concurrences_for(uuid) to authenticated, service_role;
grant execute on function public.can_decide_leave(uuid, uuid) to authenticated, service_role;
grant execute on function public.leave_routes_for(uuid[]) to authenticated, service_role;
grant execute on function public.assign_ta_incharge(uuid, date, text) to authenticated, service_role;
grant execute on function app.leave_request_digest(uuid) to authenticated, service_role;
grant execute on function app.validate_leave_submission(uuid) to authenticated, service_role;
grant execute on function app.can_approve_leave_for(uuid, uuid) to authenticated, service_role;
grant execute on function app.has_org_role_for(uuid, text, uuid) to authenticated, service_role;
grant execute on function app.is_member_for(uuid) to authenticated, service_role;
grant execute on function app.has_role_for(uuid, text) to authenticated, service_role;
grant execute on function app.has_any_for(uuid, text[]) to authenticated, service_role;
grant execute on function app.is_primary_guide_of_for(uuid, uuid) to authenticated, service_role;
grant execute on function app.is_advisor_delegate_of(uuid, uuid) to authenticated, service_role;
grant execute on function app.is_chair_delegate_for(uuid) to authenticated, service_role;
grant execute on function app.primary_role_for(uuid) to authenticated, service_role;
grant execute on function app.ist_end_of_day(date) to authenticated, service_role;
grant execute on function app.ist_start_of_day(date) to authenticated, service_role;
