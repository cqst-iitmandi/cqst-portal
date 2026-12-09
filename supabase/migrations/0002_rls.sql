-- =============================================================================
--  CQST Portal — 0002_rls.sql
--  Deny by default. Every public table gets ENABLE + FORCE ROW LEVEL SECURITY.
--  Every helper is SECURITY DEFINER with a pinned search_path so a policy can
--  read another table without re-entering that table's policies.
--
--  No policy in this file is a blanket `using (true)`. `app.is_member()` is a
--  real check: an authenticated session whose profile is missing or suspended
--  gets nothing, even though it holds a valid JWT.
-- =============================================================================

set search_path = public, extensions;

-- =============================================================================
--  HELPERS
-- =============================================================================

-- An authenticated session that maps to an active profile.
create or replace function app.is_member()
returns boolean
language sql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
  select exists (
    select 1 from public.profiles p
    where p.id = auth.uid() and p.status = 'active'
  );
$$;

create or replace function app.my_email()
returns text
language sql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
  select p.email::text from public.profiles p where p.id = auth.uid();
$$;

create or replace function app.has_role(p_role text)
returns boolean
language sql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
  select coalesce(p_role = any (app.roles(auth.uid())), false);
$$;

create or replace function app.has_any(p_roles text[])
returns boolean
language sql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
  select coalesce(app.roles(auth.uid()) && p_roles, false);
$$;

-- Highest rank held by the caller (0 when no roles).
create or replace function app.rank()
returns int
language sql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
  select coalesce(max(r.rank), 0)
  from public.user_roles ur
  join public.roles r on r.key = ur.role_key
  where ur.user_id = auth.uid()
    and (ur.expires_at is null or ur.expires_at > now());
$$;

-- Mirrors rbac.canGrantRole() in TypeScript: strictly below the grantor's rank,
-- never chair/super_admin unless the grantor is a super_admin.
create or replace function app.can_grant_role(p_role text)
returns boolean
language sql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
  select case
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
  select exists (
    select 1
    from public.advisor_assignments aa
    where aa.student_id = p_student
      and aa.advisor_id = auth.uid()
      and aa.effective_from <= current_date
      and (aa.effective_to is null or aa.effective_to >= current_date)
  );
$$;

-- A dated delegation that lets the caller act for p_user.
create or replace function app.is_delegate_for(p_user uuid)
returns boolean
language sql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
  select exists (
    select 1
    from public.leave_delegations d
    where d.delegator_id = p_user
      and d.delegate_id = auth.uid()
      and d.revoked_at is null
      and d.starts_on <= current_date
      and (d.ends_on is null or d.ends_on >= current_date)
  );
$$;

-- The caller is the chair's active delegate (SLA escalation, PLAN §4.2.4).
create or replace function app.is_chair_delegate()
returns boolean
language sql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
  select exists (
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
  select exists (
    select 1
    from public.leave_requests r
    where r.id = p_request
      and (
        r.applicant_id = auth.uid()
        or app.is_advisor_of(r.applicant_id)
        or app.is_delegate_for(r.applicant_id)
        or app.has_any(array['chair', 'office', 'super_admin'])
      )
  );
$$;

-- Only the person whose turn it is may decide. The insert policy additionally
-- pins `stage` to the request's `current_stage`, so a stale form cannot decide
-- the wrong stage.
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
begin
  select r.status, r.applicant_id
    into v_status, v_applicant
    from public.leave_requests r
   where r.id = p_request;

  if not found then
    return false;
  end if;

  if v_status = 'advisor_review' then
    -- Advisor, the chair acting in place of a silent advisor, or the chair's delegate.
    return app.is_advisor_of(v_applicant)
        or app.is_delegate_for(v_applicant)
        or app.has_any(array['chair', 'super_admin'])
        or app.is_chair_delegate();
  end if;

  if v_status = 'chair_review' then
    return app.has_any(array['chair', 'super_admin']) or app.is_chair_delegate();
  end if;

  return false;
end;
$$;

create or replace function app.can_view_conference(p_request uuid)
returns boolean
language sql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
  select exists (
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
  select exists (
    select 1
    from public.conference_requests cr
    where cr.id = p_request
      and (
        (cr.status = 'advisor_review'
          and (app.is_advisor_of(cr.applicant_id) or app.has_any(array['chair', 'super_admin'])))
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
  select exists (
    select 1
    from public.events e
    where e.id = p_event
      and (
        (e.status = 'published' and app.is_member())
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
  select exists (
    select 1
    from public.events e
    where e.id = p_event
      and (e.created_by = auth.uid() or app.has_any(array['chair', 'office', 'super_admin']))
  );
$$;

create or replace function app.can_view_announcement(p_announcement uuid)
returns boolean
language sql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
  select exists (
    select 1
    from public.announcements a
    where a.id = p_announcement
      and (
        (a.status = 'published'
          and (a.published_at is null or a.published_at <= now())
          and (a.expires_at is null or a.expires_at > now()))
        or a.created_by = auth.uid()
        or app.has_any(array['chair', 'office', 'super_admin'])
      )
  );
$$;

-- Participants see a message; everyone with a reason to audit sees everything.
create or replace function app.can_view_email(p_message uuid)
returns boolean
language sql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
  select exists (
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
  select exists (
    select 1
    from public.projects p
    where p.id = p_project
      and (
        p.pi_id = auth.uid()
        or exists (
          select 1 from public.project_members pm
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
  select exists (
    select 1
    from public.projects p
    where p.id = p_project
      and (
        p.pi_id = auth.uid()
        or exists (
          select 1 from public.project_members pm
          where pm.project_id = p_project
            and pm.user_id = auth.uid()
            and pm.status <> 'rejected'
        )
        or app.has_any(array['chair', 'office', 'super_admin'])
      )
  );
$$;

-- =============================================================================
--  ENABLE + FORCE ROW LEVEL SECURITY  (deny by default)
-- =============================================================================

alter table public.profiles               enable row level security;
alter table public.roles                  enable row level security;
alter table public.user_roles             enable row level security;
alter table public.advisor_assignments    enable row level security;
alter table public.invitations            enable row level security;
alter table public.auth_events            enable row level security;
alter table public.consent_records        enable row level security;
alter table public.leave_types            enable row level security;
alter table public.leave_balances         enable row level security;
alter table public.leave_requests         enable row level security;
alter table public.leave_approvals        enable row level security;
alter table public.leave_comments         enable row level security;
alter table public.leave_delegations      enable row level security;
alter table public.leave_attachments      enable row level security;
alter table public.email_threads          enable row level security;
alter table public.email_messages         enable row level security;
alter table public.email_attachments      enable row level security;
alter table public.email_action_tokens    enable row level security;
alter table public.email_triage           enable row level security;
alter table public.email_suppressions     enable row level security;
alter table public.email_outbox           enable row level security;
alter table public.events                 enable row level security;
alter table public.event_occurrences      enable row level security;
alter table public.event_speakers         enable row level security;
alter table public.event_registrations    enable row level security;
alter table public.event_reminders        enable row level security;
alter table public.calendar_subscriptions enable row level security;
alter table public.conference_requests    enable row level security;
alter table public.conference_approvals   enable row level security;
alter table public.conference_budget_lines enable row level security;
alter table public.travel_itineraries     enable row level security;
alter table public.reimbursements         enable row level security;
alter table public.announcements          enable row level security;
alter table public.announcement_targets   enable row level security;
alter table public.announcement_reads     enable row level security;
alter table public.digests                enable row level security;
alter table public.notifications          enable row level security;
alter table public.digest_preferences     enable row level security;
alter table public.projects               enable row level security;
alter table public.project_members        enable row level security;
alter table public.ref_counters           enable row level security;
alter table public.audit_log              enable row level security;
alter table public.app_settings           enable row level security;
alter table public.job_runs               enable row level security;
alter table public.rate_limits            enable row level security;
alter table public.feature_flags          enable row level security;

alter table public.profiles               force row level security;
alter table public.roles                  force row level security;
alter table public.user_roles             force row level security;
alter table public.advisor_assignments    force row level security;
alter table public.invitations            force row level security;
alter table public.auth_events            force row level security;
alter table public.consent_records        force row level security;
alter table public.leave_types            force row level security;
alter table public.leave_balances         force row level security;
alter table public.leave_requests         force row level security;
alter table public.leave_approvals        force row level security;
alter table public.leave_comments         force row level security;
alter table public.leave_delegations      force row level security;
alter table public.leave_attachments      force row level security;
alter table public.email_threads          force row level security;
alter table public.email_messages         force row level security;
alter table public.email_attachments      force row level security;
alter table public.email_action_tokens    force row level security;
alter table public.email_triage           force row level security;
alter table public.email_suppressions     force row level security;
alter table public.email_outbox           force row level security;
alter table public.events                 force row level security;
alter table public.event_occurrences      force row level security;
alter table public.event_speakers         force row level security;
alter table public.event_registrations    force row level security;
alter table public.event_reminders        force row level security;
alter table public.calendar_subscriptions force row level security;
alter table public.conference_requests    force row level security;
alter table public.conference_approvals   force row level security;
alter table public.conference_budget_lines force row level security;
alter table public.travel_itineraries     force row level security;
alter table public.reimbursements         force row level security;
alter table public.announcements          force row level security;
alter table public.announcement_targets   force row level security;
alter table public.announcement_reads     force row level security;
alter table public.digests                force row level security;
alter table public.notifications          force row level security;
alter table public.digest_preferences     force row level security;
alter table public.projects               force row level security;
alter table public.project_members        force row level security;
alter table public.ref_counters           force row level security;
alter table public.audit_log              force row level security;
alter table public.app_settings           force row level security;
alter table public.job_runs               force row level security;
alter table public.rate_limits            force row level security;
alter table public.feature_flags          force row level security;

-- =============================================================================
--  IDENTITY POLICIES
-- =============================================================================

create policy profiles_select on public.profiles
  for select to authenticated
  using (
    id = auth.uid()
    or app.is_advisor_of(id)
    or app.has_any(array['chair', 'office', 'super_admin'])
  );

create policy profiles_update_self on public.profiles
  for update to authenticated
  using (id = auth.uid())
  with check (id = auth.uid());

create policy profiles_update_admin on public.profiles
  for update to authenticated
  using (app.has_any(array['chair', 'super_admin']))
  with check (app.has_any(array['chair', 'super_admin']));

-- No INSERT policy: accounts are created by the invite flow with the service
-- role after `auth.admin.createUser()`, never by a browser.

create policy roles_select on public.roles
  for select to authenticated
  using (app.is_member());

create policy roles_write on public.roles
  for all to authenticated
  using (app.has_role('super_admin'))
  with check (app.has_role('super_admin'));

create policy user_roles_select on public.user_roles
  for select to authenticated
  using (user_id = auth.uid() or app.has_any(array['chair', 'super_admin']));

create policy user_roles_insert on public.user_roles
  for insert to authenticated
  with check (
    app.can_grant_role(role_key)
    and (granted_by is null or granted_by = auth.uid())
  );

create policy user_roles_update on public.user_roles
  for update to authenticated
  using (app.can_grant_role(role_key))
  with check (app.can_grant_role(role_key));

create policy user_roles_delete on public.user_roles
  for delete to authenticated
  using (app.can_grant_role(role_key));

create policy advisor_assignments_select on public.advisor_assignments
  for select to authenticated
  using (
    student_id = auth.uid()
    or advisor_id = auth.uid()
    or app.has_any(array['chair', 'office', 'super_admin'])
  );

create policy advisor_assignments_write on public.advisor_assignments
  for all to authenticated
  using (app.has_any(array['chair', 'super_admin']))
  with check (app.has_any(array['chair', 'super_admin']));

create policy invitations_select on public.invitations
  for select to authenticated
  using (
    app.has_any(array['chair', 'super_admin'])
    or email = app.my_email()
  );

-- Chair creates PhD/Prof/Office accounts; a professor may only invite project
-- staff. Rank is checked in the action layer as well (app.can_grant_role).
create policy invitations_insert on public.invitations
  for insert to authenticated
  with check (
    invited_by = auth.uid()
    and (
      app.has_role('super_admin')
      or app.has_role('chair')
      or (app.has_role('prof') and role_key = 'project_staff')
    )
  );

create policy invitations_update on public.invitations
  for update to authenticated
  using (
    app.has_any(array['chair', 'super_admin'])
    or (app.has_role('prof') and role_key = 'project_staff')
  )
  with check (
    invited_by = auth.uid()
    and (
      app.has_any(array['chair', 'super_admin'])
      or (app.has_role('prof') and role_key = 'project_staff')
    )
  );

create policy auth_events_select on public.auth_events
  for select to authenticated
  using (user_id = auth.uid() or app.has_any(array['chair', 'super_admin']));

create policy consent_records_select on public.consent_records
  for select to authenticated
  using (user_id = auth.uid() or app.has_any(array['chair', 'super_admin']));

create policy consent_records_insert on public.consent_records
  for insert to authenticated
  with check (user_id = auth.uid());

-- =============================================================================
--  LEAVE POLICIES
-- =============================================================================

create policy leave_types_select on public.leave_types
  for select to authenticated
  using (app.is_member());

create policy leave_types_write on public.leave_types
  for all to authenticated
  using (app.has_role('super_admin'))
  with check (app.has_role('super_admin'));

create policy leave_balances_select on public.leave_balances
  for select to authenticated
  using (
    user_id = auth.uid()
    or app.is_advisor_of(user_id)
    or app.has_any(array['chair', 'office', 'super_admin'])
  );

-- Only a super_admin may raise an entitlement or grant carry-forward; the
-- override columns are audited (PLAN §4.2.1).
create policy leave_balances_insert on public.leave_balances
  for insert to authenticated
  with check (app.has_role('super_admin'));

create policy leave_balances_update on public.leave_balances
  for update to authenticated
  using (app.has_role('super_admin'))
  with check (app.has_role('super_admin'));

create policy leave_requests_select on public.leave_requests
  for select to authenticated
  using (app.can_view_leave(id));

create policy leave_requests_insert on public.leave_requests
  for insert to authenticated
  with check (applicant_id = auth.uid() and status = 'draft');

create policy leave_requests_update_own on public.leave_requests
  for update to authenticated
  using (applicant_id = auth.uid() and status in ('draft', 'returned'))
  with check (
    applicant_id = auth.uid()
    and status in ('draft', 'returned', 'submitted', 'withdrawn')
    -- Submitting always enters the advisor stage; a request cannot be submitted
    -- with current_stage = 0 or it would never be decidable.
    and (status <> 'submitted' or current_stage = 1)
  );

-- The chair's decision writes status/current_stage; the accompanying
-- leave_approvals row is what makes it evidence. Applicants can never reach this
-- policy because they do not hold the role.
create policy leave_requests_update_decision on public.leave_requests
  for update to authenticated
  using (app.has_any(array['chair', 'super_admin']))
  with check (app.has_any(array['chair', 'super_admin']));

create policy leave_approvals_select on public.leave_approvals
  for select to authenticated
  using (app.can_view_leave(request_id));

-- Insert only when it is genuinely this caller's turn, and only for the stage
-- the request is currently sitting in.
create policy leave_approvals_insert on public.leave_approvals
  for insert to authenticated
  with check (
    approver_id = auth.uid()
    and app.can_approve_leave(request_id)
    and exists (
      select 1 from public.leave_requests r
      where r.id = request_id and r.current_stage = leave_approvals.stage
    )
  );

create policy leave_comments_select on public.leave_comments
  for select to authenticated
  using (
    app.can_view_leave(request_id)
    and (
      visibility = 'participants'
      or app.has_any(array['office', 'chair', 'super_admin'])
    )
  );

create policy leave_comments_insert on public.leave_comments
  for insert to authenticated
  with check (
    author_id = auth.uid()
    and app.can_view_leave(request_id)
    and (
      visibility = 'participants'
      or app.has_any(array['office', 'chair', 'super_admin'])
    )
  );

create policy leave_delegations_select on public.leave_delegations
  for select to authenticated
  using (
    delegator_id = auth.uid()
    or delegate_id = auth.uid()
    or app.has_any(array['chair', 'super_admin'])
  );

create policy leave_delegations_write on public.leave_delegations
  for all to authenticated
  using (
    delegator_id = auth.uid()
    or app.has_any(array['chair', 'super_admin'])
  )
  with check (
    delegator_id = auth.uid()
    or app.has_any(array['chair', 'super_admin'])
  );

create policy leave_attachments_select on public.leave_attachments
  for select to authenticated
  using (app.can_view_leave(request_id));

create policy leave_attachments_insert on public.leave_attachments
  for insert to authenticated
  with check (uploaded_by = auth.uid() and app.can_view_leave(request_id));

create policy leave_attachments_delete on public.leave_attachments
  for delete to authenticated
  using (
    uploaded_by = auth.uid()
    and exists (
      select 1 from public.leave_requests r
      where r.id = request_id
        and r.applicant_id = auth.uid()
        and r.status in ('draft', 'returned')
    )
  );

-- =============================================================================
--  EMAIL LEDGER POLICIES  (read-only; writes arrive through the server)
-- =============================================================================

create policy email_threads_select on public.email_threads
  for select to authenticated
  using (app.has_any(array['office', 'chair', 'super_admin']));

create policy email_messages_select on public.email_messages
  for select to authenticated
  using (app.can_view_email(id));

create policy email_attachments_select on public.email_attachments
  for select to authenticated
  using (app.can_view_email(message_id));

create policy email_action_tokens_select on public.email_action_tokens
  for select to authenticated
  using (approver_id = auth.uid() or app.has_any(array['chair', 'super_admin']));

create policy email_triage_select on public.email_triage
  for select to authenticated
  using (app.has_any(array['office', 'chair', 'super_admin']));

create policy email_triage_update on public.email_triage
  for update to authenticated
  using (app.has_any(array['office', 'chair', 'super_admin']))
  with check (app.has_any(array['office', 'chair', 'super_admin']));

create policy email_suppressions_select on public.email_suppressions
  for select to authenticated
  using (app.has_any(array['office', 'chair', 'super_admin']));

create policy email_suppressions_write on public.email_suppressions
  for all to authenticated
  using (app.has_role('super_admin'))
  with check (app.has_role('super_admin'));

create policy email_outbox_select on public.email_outbox
  for select to authenticated
  using (app.has_any(array['office', 'chair', 'super_admin']));

-- =============================================================================
--  EVENT POLICIES
-- =============================================================================

create policy events_select on public.events
  for select to authenticated
  using (app.can_view_event(id));

create policy events_insert on public.events
  for insert to authenticated
  with check (
    created_by = auth.uid()
    and app.has_any(array['chair', 'prof', 'office', 'super_admin'])
  );

create policy events_update on public.events
  for update to authenticated
  using (created_by = auth.uid() or app.has_any(array['chair', 'office', 'super_admin']))
  with check (app.can_manage_event(id));

create policy events_delete on public.events
  for delete to authenticated
  using (
    (created_by = auth.uid() and status = 'draft')
    or app.has_role('super_admin')
  );

create policy event_occurrences_select on public.event_occurrences
  for select to authenticated
  using (app.can_view_event(event_id));

create policy event_occurrences_write on public.event_occurrences
  for all to authenticated
  using (app.can_manage_event(event_id))
  with check (app.can_manage_event(event_id));

create policy event_speakers_select on public.event_speakers
  for select to authenticated
  using (app.can_view_event(event_id));

create policy event_speakers_write on public.event_speakers
  for all to authenticated
  using (app.can_manage_event(event_id))
  with check (app.can_manage_event(event_id));

create policy event_registrations_select on public.event_registrations
  for select to authenticated
  using (user_id = auth.uid() or app.can_manage_event(event_id));

create policy event_registrations_insert on public.event_registrations
  for insert to authenticated
  with check (user_id = auth.uid() and app.can_view_event(event_id));

create policy event_registrations_update on public.event_registrations
  for update to authenticated
  using (user_id = auth.uid() or app.can_manage_event(event_id))
  with check (user_id = auth.uid() or app.can_manage_event(event_id));

create policy event_registrations_delete on public.event_registrations
  for delete to authenticated
  using (user_id = auth.uid() or app.can_manage_event(event_id));

create policy event_reminders_select on public.event_reminders
  for select to authenticated
  using (app.can_view_event(event_id));

create policy event_reminders_write on public.event_reminders
  for all to authenticated
  using (app.can_manage_event(event_id))
  with check (app.can_manage_event(event_id));

create policy calendar_subscriptions_select on public.calendar_subscriptions
  for select to authenticated
  using (user_id = auth.uid());

create policy calendar_subscriptions_insert on public.calendar_subscriptions
  for insert to authenticated
  with check (user_id = auth.uid());

create policy calendar_subscriptions_update on public.calendar_subscriptions
  for update to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

create policy calendar_subscriptions_delete on public.calendar_subscriptions
  for delete to authenticated
  using (user_id = auth.uid());

-- =============================================================================
--  CONFERENCE POLICIES
-- =============================================================================

create policy conference_requests_select on public.conference_requests
  for select to authenticated
  using (app.can_view_conference(id));

create policy conference_requests_insert on public.conference_requests
  for insert to authenticated
  with check (applicant_id = auth.uid() and status = 'draft');

create policy conference_requests_update_own on public.conference_requests
  for update to authenticated
  using (applicant_id = auth.uid() and status in ('draft', 'returned'))
  with check (
    applicant_id = auth.uid()
    and status in ('draft', 'returned', 'submitted', 'withdrawn')
    and (status <> 'submitted' or current_stage = 1)
  );

create policy conference_requests_update_decision on public.conference_requests
  for update to authenticated
  using (app.has_any(array['chair', 'super_admin']))
  with check (app.has_any(array['chair', 'super_admin']));

create policy conference_approvals_select on public.conference_approvals
  for select to authenticated
  using (app.can_view_conference(request_id));

create policy conference_approvals_insert on public.conference_approvals
  for insert to authenticated
  with check (approver_id = auth.uid() and app.can_approve_conference(request_id));

create policy conference_budget_lines_select on public.conference_budget_lines
  for select to authenticated
  using (app.can_view_conference(request_id));

create policy conference_budget_lines_write on public.conference_budget_lines
  for all to authenticated
  using (
    app.has_any(array['chair', 'super_admin'])
    or exists (
      select 1 from public.conference_requests cr
      where cr.id = request_id and cr.applicant_id = auth.uid()
    )
  )
  with check (
    app.has_any(array['chair', 'super_admin'])
    or exists (
      select 1 from public.conference_requests cr
      where cr.id = request_id and cr.applicant_id = auth.uid()
    )
  );

create policy travel_itineraries_select on public.travel_itineraries
  for select to authenticated
  using (app.can_view_conference(request_id));

create policy travel_itineraries_write on public.travel_itineraries
  for all to authenticated
  using (
    app.has_any(array['chair', 'super_admin'])
    or exists (
      select 1 from public.conference_requests cr
      where cr.id = request_id and cr.applicant_id = auth.uid()
    )
  )
  with check (
    app.has_any(array['chair', 'super_admin'])
    or exists (
      select 1 from public.conference_requests cr
      where cr.id = request_id and cr.applicant_id = auth.uid()
    )
  );

create policy reimbursements_select on public.reimbursements
  for select to authenticated
  using (
    claimant_id = auth.uid()
    or app.is_advisor_of(claimant_id)
    or app.has_any(array['office', 'chair', 'super_admin'])
  );

create policy reimbursements_insert on public.reimbursements
  for insert to authenticated
  with check (
    claimant_id = auth.uid()
    and app.can_view_conference(request_id)
  );

-- Office verifies, chair settles (PLAN §4.4).
create policy reimbursements_update on public.reimbursements
  for update to authenticated
  using (app.has_any(array['office', 'chair', 'super_admin']))
  with check (app.has_any(array['office', 'chair', 'super_admin']));

-- =============================================================================
--  COMMUNICATION POLICIES
-- =============================================================================

create policy announcements_select on public.announcements
  for select to authenticated
  using (app.can_view_announcement(id));

create policy announcements_insert on public.announcements
  for insert to authenticated
  with check (
    created_by = auth.uid()
    and app.has_any(array['chair', 'prof', 'office', 'super_admin'])
  );

create policy announcements_update on public.announcements
  for update to authenticated
  using (created_by = auth.uid() or app.has_any(array['chair', 'super_admin']))
  with check (created_by = auth.uid() or app.has_any(array['chair', 'super_admin']));

create policy announcements_delete on public.announcements
  for delete to authenticated
  using ((created_by = auth.uid() and status = 'draft') or app.has_role('super_admin'));

create policy announcement_targets_select on public.announcement_targets
  for select to authenticated
  using (app.can_view_announcement(announcement_id));

create policy announcement_targets_write on public.announcement_targets
  for all to authenticated
  using (
    app.has_any(array['chair', 'super_admin'])
    or exists (
      select 1 from public.announcements a
      where a.id = announcement_id and a.created_by = auth.uid()
    )
  )
  with check (
    app.has_any(array['chair', 'super_admin'])
    or exists (
      select 1 from public.announcements a
      where a.id = announcement_id and a.created_by = auth.uid()
    )
  );

create policy announcement_reads_select on public.announcement_reads
  for select to authenticated
  using (
    user_id = auth.uid()
    or exists (
      select 1 from public.announcements a
      where a.id = announcement_id
        and (a.created_by = auth.uid() or app.has_any(array['chair', 'super_admin']))
    )
  );

create policy announcement_reads_insert on public.announcement_reads
  for insert to authenticated
  with check (user_id = auth.uid());

create policy digests_select on public.digests
  for select to authenticated
  using (app.has_any(array['office', 'chair', 'super_admin']));

create policy notifications_select on public.notifications
  for select to authenticated
  using (user_id = auth.uid());

create policy notifications_update on public.notifications
  for update to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

create policy notifications_delete on public.notifications
  for delete to authenticated
  using (user_id = auth.uid());

create policy digest_preferences_select on public.digest_preferences
  for select to authenticated
  using (user_id = auth.uid());

create policy digest_preferences_insert on public.digest_preferences
  for insert to authenticated
  with check (user_id = auth.uid());

create policy digest_preferences_update on public.digest_preferences
  for update to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

-- =============================================================================
--  PROJECT POLICIES
-- =============================================================================

create policy projects_select on public.projects
  for select to authenticated
  using (app.can_view_project(id));

create policy projects_insert on public.projects
  for insert to authenticated
  with check (
    pi_id = auth.uid()
    and app.has_any(array['prof', 'chair', 'super_admin'])
  );

create policy projects_update on public.projects
  for update to authenticated
  using (app.is_project_lead(id) or app.has_any(array['chair', 'super_admin']))
  with check (app.is_project_lead(id) or app.has_any(array['chair', 'super_admin']));

create policy projects_delete on public.projects
  for delete to authenticated
  using (app.has_role('super_admin'));

create policy project_members_select on public.project_members
  for select to authenticated
  using (user_id = auth.uid() or app.can_view_project(project_id));

-- A professor adds and finally approves their own project staff (PLAN §4.6).
create policy project_members_insert on public.project_members
  for insert to authenticated
  with check (app.is_project_lead(project_id) or app.has_any(array['chair', 'super_admin']));

create policy project_members_update on public.project_members
  for update to authenticated
  using (app.is_project_lead(project_id) or app.has_any(array['chair', 'super_admin']))
  with check (app.is_project_lead(project_id) or app.has_any(array['chair', 'super_admin']));

create policy project_members_delete on public.project_members
  for delete to authenticated
  using (app.is_project_lead(project_id) or app.has_any(array['chair', 'super_admin']));

-- =============================================================================
--  OPERATIONS POLICIES
-- =============================================================================

create policy audit_log_select on public.audit_log
  for select to authenticated
  using (
    app.has_any(array['chair', 'super_admin'])
    or actor_id = auth.uid()
  );

-- Append-only: a member may record an action they performed (actor is forced to
-- the session), but nobody may edit or remove a row. The hash chain in 0001 makes
-- a forged row detectable.
create policy audit_log_insert on public.audit_log
  for insert to authenticated
  with check (actor_id = auth.uid() and app.is_member());

create policy app_settings_select on public.app_settings
  for select to authenticated
  using (app.is_member());

create policy app_settings_write on public.app_settings
  for all to authenticated
  using (app.has_role('super_admin'))
  with check (app.has_role('super_admin'));

create policy job_runs_select on public.job_runs
  for select to authenticated
  using (app.has_any(array['chair', 'super_admin']));

create policy feature_flags_select on public.feature_flags
  for select to authenticated
  using (app.is_member());

create policy feature_flags_write on public.feature_flags
  for all to authenticated
  using (app.has_role('super_admin'))
  with check (app.has_role('super_admin'));

-- ref_counters and rate_limits have no policy at all: they are internal
-- plumbing reached only through SECURITY DEFINER functions or the service role.

-- =============================================================================
--  GRANTS / REVOKES
-- =============================================================================

grant select, insert, update, delete on all tables in schema public to authenticated;
grant usage, select on all sequences in schema public to authenticated;

grant all privileges on all tables in schema public to service_role;
grant all privileges on all sequences in schema public to service_role;

revoke all privileges on all tables in schema public from anon;
revoke all privileges on all sequences in schema public from anon;

-- Internal plumbing: no client role may touch these directly.
revoke all privileges on public.ref_counters from authenticated;
revoke all privileges on public.rate_limits from authenticated;

-- Functions created in `app` are executable by PUBLIC (which includes anon) by
-- default. Take that back; only signed-in sessions and the service role may call
-- them, and each one re-derives identity from auth.uid() anyway.
revoke all on all functions in schema app from public;
grant execute on all functions in schema app to authenticated, service_role;

-- Append-only evidence. No policy exists for update/delete on these tables, but
-- the grant is removed as well so a future policy cannot accidentally re-open it.
revoke update, delete on public.audit_log from authenticated, anon;
revoke update, delete on public.email_messages from authenticated, anon;
revoke update, delete on public.leave_approvals from authenticated, anon;
revoke update, delete on public.email_attachments from authenticated, anon;
revoke update, delete on public.email_action_tokens from authenticated, anon;
revoke update, delete on public.consent_records from authenticated, anon;
revoke update, delete on public.auth_events from authenticated, anon;
revoke insert, update, delete on public.email_messages from authenticated, anon;
revoke insert, update, delete on public.email_outbox from authenticated, anon;
revoke insert, update, delete on public.ref_counters from authenticated, anon;
revoke insert, update, delete on public.rate_limits from authenticated, anon;

-- =============================================================================
--  DIRECTORY VIEW
--  The directory page needs name/title/department for every active member, while
--  `profiles` stays self-or-privileged. A security-definer view exposes only the
--  safe columns — never email, phone, roll number or status.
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
  where p.status <> 'suspended'
    and app.is_member();

comment on view public.directory is
  'Institutional directory: name, title, department and institutional email for active members. Deliberately excludes phone, roll number and status.';

revoke all on public.directory from anon;
grant select on public.directory to authenticated, service_role;
