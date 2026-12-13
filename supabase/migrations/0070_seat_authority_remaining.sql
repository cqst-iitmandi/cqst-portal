-- =============================================================================
--  CQST Portal - 0070_seat_authority_remaining.sql
--
--  The last policies that still let the legacy global `office`/`chair` role
--  speak for an organisation. 0054 (helpers), 0060 (restrictive org scope) and
--  0068 (mail/provisioning/bug reports) made the seat the authority almost
--  everywhere; the rules below were the remainder. They all have the same
--  shape: an org-scoped table, and a permissive predicate that asks
--  `app.has_any(array['office','chair',...])` or `app.has_role('office'|'chair')`
--  with no reference to the row. A person transferred out of the CQST seat kept
--  the power (the audit trail keeps the role), and a seat-only successor in a
--  second org was denied their own org's rows.
--
--  What changes
--    * Every policy below keeps its command, its `to authenticated` audience,
--      its permissiveness, every personal branch (owner / assignee / requester /
--      advisor / delegate) and the platform-global `super_admin` branch. Only
--      the office/chair term becomes `app.is_org_office(<row org>)` /
--      `app.is_org_chair(<row org>)`. Those helpers carry the 0045/0061 bridge,
--      so a single-org CQST deployment with no seats yet behaves as before: the
--      global marker still applies in the caller's primary org, and nowhere
--      else.
--    * Where a table has no RESTRICTIVE `*_org_scope` policy (0060 covered the
--      tenant tables it added, not the older ones), the rewritten rule gains
--      `app.is_org_member(<row org>)` so the row itself is also org-gated.
--    * `app.user_org_id(uuid)` resolves the row's org for the personal tables
--      that carry no `org_id` (advisor assignments, auth events, compute jobs,
--      consent records, prof groups, user roles). It is a read-only resolver,
--      SECURITY DEFINER so a policy subquery is not filtered by `profiles` RLS.
--    * The SECURITY DEFINER helpers a policy calls are made seat-first in the
--      same file: `app.can_view_event`, `app.can_manage_event`,
--      `app.can_view_meeting`, `app.can_manage_meeting`, `app.can_view_project`,
--      `app.can_view_committee`, `app.can_view_chat_channel`,
--      `app.can_manage_chat_channel`, `app.can_view_conference`,
--      `app.can_approve_conference`, and the guards
--      `app.guard_announcement_fields`, `app.guard_workspace_task_columns`,
--      `app.guard_leave_request_insert`, `app.guard_profile_columns`. This is
--      load-bearing, not tidying: Postgres applies a table's SELECT policy to
--      the old row of an UPDATE (and to RETURNING), so `events_update`,
--      `meetings_update`, `projects_update`, `project_members_*` and
--      `conference_requests_update_decision` stayed closed to a seat-only
--      holder until `can_view_event`/`can_view_project`/`can_view_conference`
--      followed the seat. The live probe in the hand-off caught it.
--
--  Not in this wave, on purpose
--    * `job_runs` and `email_unsubscribes` have no org column and no relation
--      that names one; they are platform/system tables, not org-scoped.
--    * `leave_requests_insert` keeps `not app.has_role('chair')`. That term is a
--      deny (a chair may not raise their own leave), and relaxing it would
--      weaken a deny; only the two authorising branches are seat-first.
--    * Action-layer RPCs still test the global role: `public.assign_ta_guide`,
--      `public.dashboard_summary`, `public.leave_applicant_is_faculty`,
--      `public.leave_balance_for`, `public.leave_faculty_ids`, and the meeting/
--      booking RPCs `app.create_meeting`, `app.update_meeting`,
--      `app.cancel_meeting`, `app.complete_meeting`, `app.complete_booking`.
--      They are the action layer, not RLS; that is the app-code wave.
--    * No organisation is created, no account, password or mailbox is seeded.
--
--  INVENTORY-BEGIN
--  academic_calendar_items.academic_calendar_write               office+chair
--  advisor_assignments.advisor_assignments_select                office+chair
--  advisor_assignments.advisor_assignments_write                 office+chair
--  announcements.announcements_insert                            office+chair
--  announcements.announcements_update                            office+chair
--  auth_events.auth_events_select                                chair
--  booking_invites.booking_invites_insert                        office+chair
--  booking_invites.booking_invites_select                        office+chair
--  booking_invites.booking_invites_update                        office+chair
--  claims.claims_insert                                          office+chair
--  compute_jobs.compute_jobs_select                              office+chair
--  conference_budget_lines.conference_budget_lines_write         chair
--  conference_requests.conference_requests_update_decision       chair
--  consent_records.consent_records_select                        chair
--  digests.digests_select                                        office+chair
--  email_action_tokens.email_action_tokens_select                chair
--  email_suppressions.email_suppressions_select                  office+chair
--  events.events_insert                                          office+chair
--  events.events_update                                          office+chair
--  hall_bookings.hall_bookings_insert                            office+chair
--  invitations.invitations_select                                office+chair
--  invitations.invitations_update                                office+chair
--  leave_approvals.leave_approvals_insert                        office
--  leave_approvals.leave_approvals_select                        office+chair
--  leave_balances.leave_balances_select                          office+chair
--  leave_comments.leave_comments_insert                          office+chair
--  leave_comments.leave_comments_select                          office+chair
--  leave_delegations.leave_delegations_select                    chair
--  leave_delegations.leave_delegations_write                     chair
--  leave_requests.leave_requests_insert                          office
--  meeting_minutes.meeting_minutes_insert                        office+chair
--  meeting_minutes.meeting_minutes_select                        office+chair
--  meeting_minutes.meeting_minutes_update                        chair
--  meetings.meetings_insert                                      office+chair
--  meetings.meetings_update                                      office+chair
--  office_requests.office_requests_update                        office+chair
--  prof_groups.prof_groups_write                                 office+chair
--  project_members.project_members_delete                        chair
--  project_members.project_members_insert                        office+chair
--  project_members.project_members_update                        chair
--  projects.projects_insert                                      office+chair
--  projects.projects_update                                      office+chair
--  reimbursements.reimbursements_select                          office+chair
--  reimbursements.reimbursements_update                          office+chair
--  resource_requests.resource_requests_update                    chair
--  resources.resources_select                                    office+chair
--  resources.resources_write                                     chair
--  scholar_committee_members.committee_members_write             office+chair
--  scholar_committees.committees_write                           office+chair
--  ta_guide_history.ta_guide_read                                office+chair
--  ta_guide_history.ta_guide_write                               office+chair
--  tickets.tickets_select                                        office+chair
--  tickets.tickets_update                                        office+chair
--  travel_itineraries.travel_itineraries_write                   chair
--  user_roles.user_roles_select                                  chair
--  workspace_tasks.workspace_tasks_insert                        office+chair
--  workspace_tasks.workspace_tasks_select                        office+chair
--  workspace_tasks.workspace_tasks_update                        office+chair
--  INVENTORY-END
--
--  Forward-only and idempotent: every statement is `drop policy if exists` +
--  `create policy`, `create or replace function`, or `insert ... on conflict`.
-- =============================================================================

set search_path = public, extensions, pg_temp;

-- =============================================================================
--  1. THE ROW'S ORG, FOR TABLES THAT HAVE NO org_id
-- =============================================================================

create or replace function app.user_org_id(p_user uuid)
returns uuid
language sql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
  select p.org_id from public.profiles p where p.id = p_user;
$$;

comment on function app.user_org_id(uuid) is
  'Home org of a person, for policies on tables that carry no org_id of their own (0070). Read-only resolver, never an authority test.';

revoke all on function app.user_org_id(uuid) from public, anon;
grant execute on function app.user_org_id(uuid) to authenticated, service_role;

-- =============================================================================
--  2. ACADEMIC CALENDAR
-- =============================================================================

drop policy if exists academic_calendar_write on public.academic_calendar_items;
create policy academic_calendar_write on public.academic_calendar_items
  for all to authenticated
  using (
    app.is_member()
    and (
      app.has_role('super_admin')
      or app.is_org_office(org_id)
      or app.is_org_chair(org_id)
    )
  )
  with check (
    app.is_member()
    and (
      app.has_role('super_admin')
      or app.is_org_office(org_id)
      or app.is_org_chair(org_id)
    )
  );

-- =============================================================================
--  3. ADVISOR ASSIGNMENTS (no org_id: the student's org scopes the row)
-- =============================================================================

drop policy if exists advisor_assignments_select on public.advisor_assignments;
create policy advisor_assignments_select on public.advisor_assignments
  for select to authenticated
  using (
    app.can_access_portal()
    and (
      student_id = auth.uid()
      or advisor_id = auth.uid()
      or app.has_role('super_admin')
      or (
        app.is_org_member(
          coalesce(app.user_org_id(student_id), app.user_org_id(advisor_id))
        )
        and (
          app.is_org_office(
            coalesce(app.user_org_id(student_id), app.user_org_id(advisor_id))
          )
          or app.is_org_chair(
            coalesce(app.user_org_id(student_id), app.user_org_id(advisor_id))
          )
        )
      )
    )
  );

drop policy if exists advisor_assignments_write on public.advisor_assignments;
create policy advisor_assignments_write on public.advisor_assignments
  for all to authenticated
  using (
    app.is_member()
    and (
      app.has_role('super_admin')
      or (
        app.is_org_member(
          coalesce(app.user_org_id(student_id), app.user_org_id(advisor_id))
        )
        and (
          app.is_org_office(
            coalesce(app.user_org_id(student_id), app.user_org_id(advisor_id))
          )
          or app.is_org_chair(
            coalesce(app.user_org_id(student_id), app.user_org_id(advisor_id))
          )
        )
      )
    )
  )
  with check (
    app.is_member()
    and (
      app.has_role('super_admin')
      or (
        app.is_org_member(
          coalesce(app.user_org_id(student_id), app.user_org_id(advisor_id))
        )
        and (
          app.is_org_office(
            coalesce(app.user_org_id(student_id), app.user_org_id(advisor_id))
          )
          or app.is_org_chair(
            coalesce(app.user_org_id(student_id), app.user_org_id(advisor_id))
          )
        )
      )
    )
  );

-- =============================================================================
--  4. ANNOUNCEMENTS (no restrictive org-scope policy: gate the row here)
-- =============================================================================

drop policy if exists announcements_insert on public.announcements;
create policy announcements_insert on public.announcements
  for insert to authenticated
  with check (
    app.is_member()
    and app.is_org_member(org_id)
    and org_id = app.active_org_id()
    and created_by = auth.uid()
    and (
      app.has_role('super_admin')
      or app.is_org_chair(org_id)
      or (app.is_org_office(org_id) and pinned = false)
      or (app.has_role('prof') and audience <> 'all' and pinned = false)
    )
  );

drop policy if exists announcements_update on public.announcements;
create policy announcements_update on public.announcements
  for update to authenticated
  using (
    app.is_member()
    and app.is_org_member(org_id)
    and (
      created_by = auth.uid()
      or app.has_role('super_admin')
      or app.is_org_chair(org_id)
    )
  )
  with check (
    app.is_member()
    and app.is_org_member(org_id)
    and org_id = app.active_org_id()
    and (
      app.has_role('super_admin')
      or app.is_org_chair(org_id)
      or (
        created_by = auth.uid()
        and pinned = false
        and (
          app.is_org_office(org_id)
          or (app.has_role('prof') and audience <> 'all')
        )
      )
    )
  );

-- =============================================================================
--  5. AUTH EVENTS (no org_id: the subject's org scopes the row)
-- =============================================================================

drop policy if exists auth_events_select on public.auth_events;
create policy auth_events_select on public.auth_events
  for select to authenticated
  using (
    app.can_access_portal()
    and (
      user_id = auth.uid()
      or app.has_role('super_admin')
      or (
        app.is_org_member(app.user_org_id(user_id))
        and app.is_org_chair(app.user_org_id(user_id))
      )
    )
  );

-- =============================================================================
--  6. BOOKINGS AND HALLS
-- =============================================================================

drop policy if exists booking_invites_insert on public.booking_invites;
create policy booking_invites_insert on public.booking_invites
  for insert to authenticated
  with check (
    app.is_member()
    and invited_by = auth.uid()
    and (
      app.has_role('super_admin')
      or app.is_org_office(org_id)
      or app.is_org_chair(org_id)
      or exists (
        select 1
        from public.hall_bookings b
        where b.id = booking_invites.booking_id
          and b.requested_by = auth.uid()
      )
    )
  );

drop policy if exists booking_invites_select on public.booking_invites;
create policy booking_invites_select on public.booking_invites
  for select to authenticated
  using (
    app.can_access_portal()
    and (
      invited_by = auth.uid()
      or app.has_role('super_admin')
      or app.is_org_office(org_id)
      or app.is_org_chair(org_id)
      or app.has_role('resources_manager')
      or exists (
        select 1
        from public.hall_bookings b
        where b.id = booking_invites.booking_id
          and b.requested_by = auth.uid()
      )
    )
  );

drop policy if exists booking_invites_update on public.booking_invites;
create policy booking_invites_update on public.booking_invites
  for update to authenticated
  using (
    app.is_member()
    and (
      invited_by = auth.uid()
      or app.has_role('super_admin')
      or app.is_org_office(org_id)
      or app.is_org_chair(org_id)
      or app.has_role('resources_manager')
    )
  )
  with check (
    app.is_member()
    and (
      invited_by = auth.uid()
      or app.has_role('super_admin')
      or app.is_org_office(org_id)
      or app.is_org_chair(org_id)
      or app.has_role('resources_manager')
    )
  );

drop policy if exists hall_bookings_insert on public.hall_bookings;
create policy hall_bookings_insert on public.hall_bookings
  for insert to authenticated
  with check (
    app.is_member()
    and app.is_org_member(org_id)
    and org_id = app.active_org_id()
    and requested_by = auth.uid()
    and (
      status = 'requested'
      or (
        status = 'confirmed'
        and decided_by = auth.uid()
        and (
          app.has_role('super_admin')
          or app.is_org_office(org_id)
          or app.is_org_chair(org_id)
        )
      )
    )
  );

-- =============================================================================
--  7. CLAIMS
-- =============================================================================

drop policy if exists claims_insert on public.claims;
create policy claims_insert on public.claims
  for insert to authenticated
  with check (
    app.is_member()
    and org_id = app.active_org_id()
    and status in ('draft', 'submitted')
    and raised_by = auth.uid()
    and on_behalf_of = claimant_id
    and (
      (
        claimant_id = auth.uid()
        and app.has_any(array[
          'phd', 'iphd', 'joint_phd', 'mtech', 'mtech_coursework',
          'postdoc', 'project_staff', 'prof'
        ])
      )
      or (
        claimant_id <> auth.uid()
        and (
          app.has_role('super_admin')
          or app.is_org_office(org_id)
          or app.is_org_chair(org_id)
        )
      )
    )
  );

-- =============================================================================
--  8. COMPUTE JOBS (no org_id: the submitter's org scopes the row)
-- =============================================================================

drop policy if exists compute_jobs_select on public.compute_jobs;
create policy compute_jobs_select on public.compute_jobs
  for select to authenticated
  using (
    app.can_access_portal()
    and (
      submitted_by = auth.uid()
      or app.has_role('super_admin')
      or app.is_org_office(app.user_org_id(submitted_by))
      or app.is_org_chair(app.user_org_id(submitted_by))
      or app.has_role('resources_manager')
      or app.is_advisor_of(submitted_by)
    )
  );

-- =============================================================================
--  9. CONFERENCES, TRAVEL AND MONEY
-- =============================================================================

drop policy if exists conference_budget_lines_write on public.conference_budget_lines;
create policy conference_budget_lines_write on public.conference_budget_lines
  for all to authenticated
  using (
    app.is_member()
    and (
      app.has_role('super_admin')
      or app.is_org_chair(org_id)
      or exists (
        select 1
        from public.conference_requests cr
        where cr.id = conference_budget_lines.request_id
          and cr.applicant_id = auth.uid()
      )
    )
  )
  with check (
    app.is_member()
    and (
      app.has_role('super_admin')
      or app.is_org_chair(org_id)
      or exists (
        select 1
        from public.conference_requests cr
        where cr.id = conference_budget_lines.request_id
          and cr.applicant_id = auth.uid()
      )
    )
  );

drop policy if exists conference_requests_update_decision on public.conference_requests;
create policy conference_requests_update_decision on public.conference_requests
  for update to authenticated
  using (
    app.is_member()
    and (
      app.has_role('super_admin')
      or app.is_org_chair(org_id)
    )
    and applicant_id <> auth.uid()
  )
  with check (
    app.is_member()
    and (
      app.has_role('super_admin')
      or app.is_org_chair(org_id)
    )
    and applicant_id <> auth.uid()
  );

drop policy if exists reimbursements_select on public.reimbursements;
create policy reimbursements_select on public.reimbursements
  for select to authenticated
  using (
    app.can_access_portal()
    and (
      claimant_id = auth.uid()
      or app.is_advisor_of(claimant_id)
      or app.has_role('super_admin')
      or app.is_org_office(org_id)
      or app.is_org_chair(org_id)
    )
  );

drop policy if exists reimbursements_update on public.reimbursements;
create policy reimbursements_update on public.reimbursements
  for update to authenticated
  using (
    app.is_member()
    and (
      app.has_role('super_admin')
      or app.is_org_office(org_id)
      or app.is_org_chair(org_id)
    )
    and claimant_id <> auth.uid()
  )
  with check (
    app.is_member()
    and (
      app.has_role('super_admin')
      or app.is_org_office(org_id)
      or app.is_org_chair(org_id)
    )
    and claimant_id <> auth.uid()
  );

drop policy if exists travel_itineraries_write on public.travel_itineraries;
create policy travel_itineraries_write on public.travel_itineraries
  for all to authenticated
  using (
    app.is_member()
    and (
      app.has_role('super_admin')
      or app.is_org_chair(org_id)
      or exists (
        select 1
        from public.conference_requests cr
        where cr.id = travel_itineraries.request_id
          and cr.applicant_id = auth.uid()
      )
    )
  )
  with check (
    app.is_member()
    and (
      app.has_role('super_admin')
      or app.is_org_chair(org_id)
      or exists (
        select 1
        from public.conference_requests cr
        where cr.id = travel_itineraries.request_id
          and cr.applicant_id = auth.uid()
      )
    )
  );

-- =============================================================================
--  10. CONSENT RECORDS (no org_id: the subject's org scopes the row)
-- =============================================================================

drop policy if exists consent_records_select on public.consent_records;
create policy consent_records_select on public.consent_records
  for select to authenticated
  using (
    app.can_access_portal()
    and (
      user_id = auth.uid()
      or app.has_role('super_admin')
      or (
        app.is_org_member(app.user_org_id(user_id))
        and app.is_org_chair(app.user_org_id(user_id))
      )
    )
  );

-- =============================================================================
--  11. DIGESTS AND THE MAIL LEDGER READERS
-- =============================================================================

drop policy if exists digests_select on public.digests;
create policy digests_select on public.digests
  for select to authenticated
  using (
    app.can_access_portal()
    and (
      app.has_role('super_admin')
      or app.is_org_office(org_id)
      or app.is_org_chair(org_id)
    )
  );

drop policy if exists email_action_tokens_select on public.email_action_tokens;
create policy email_action_tokens_select on public.email_action_tokens
  for select to authenticated
  using (
    app.can_access_portal()
    and (
      approver_id = auth.uid()
      or app.has_role('super_admin')
      or app.is_org_chair(org_id)
    )
  );

-- The suppression list is a delivery-level ledger and its rows predate the org
-- column; the write policy is super_admin-only and may leave `org_id` NULL.
-- Reading those legacy rows follows the caller's live seat in their own org.
drop policy if exists email_suppressions_select on public.email_suppressions;
create policy email_suppressions_select on public.email_suppressions
  for select to authenticated
  using (
    app.can_access_portal()
    and (
      app.has_role('super_admin')
      or app.is_org_office(coalesce(org_id, app.active_org_id()))
      or app.is_org_chair(coalesce(org_id, app.active_org_id()))
    )
  );

-- =============================================================================
--  12. EVENTS
-- =============================================================================

drop policy if exists events_insert on public.events;
create policy events_insert on public.events
  for insert to authenticated
  with check (
    app.is_member()
    and created_by = auth.uid()
    and (
      app.has_role('super_admin')
      or app.has_role('prof')
      or app.is_org_office(org_id)
      or app.is_org_chair(org_id)
    )
    and (
      status <> 'published'
      or audience <> all (array['all', 'public'])
      or app.has_role('super_admin')
      or app.is_org_office(org_id)
      or app.is_org_chair(org_id)
    )
  );

drop policy if exists events_update on public.events;
create policy events_update on public.events
  for update to authenticated
  using (
    app.is_member()
    and (
      created_by = auth.uid()
      or app.has_role('super_admin')
      or app.is_org_office(org_id)
      or app.is_org_chair(org_id)
    )
  )
  with check (
    app.is_member()
    and app.can_manage_event(id)
    and (
      status <> 'published'
      or audience <> all (array['all', 'public'])
      or app.has_role('super_admin')
      or app.is_org_office(org_id)
      or app.is_org_chair(org_id)
    )
  );

-- =============================================================================
--  13. INVITATIONS
-- =============================================================================

drop policy if exists invitations_select on public.invitations;
create policy invitations_select on public.invitations
  for select to authenticated
  using (
    app.can_access_portal()
    and (
      invited_by = auth.uid()
      or app.has_role('super_admin')
      or app.is_org_office(org_id)
      or app.is_org_chair(org_id)
      or email::text = app.my_email()
    )
  );

drop policy if exists invitations_update on public.invitations;
create policy invitations_update on public.invitations
  for update to authenticated
  using (
    app.is_member()
    and app.can_invite_role(role_key)
    and (
      invited_by = auth.uid()
      or app.has_role('super_admin')
      or app.is_org_office(org_id)
      or app.is_org_chair(org_id)
    )
  )
  with check (
    app.is_member()
    and app.can_invite_role(role_key)
    and (
      invited_by = auth.uid()
      or app.has_role('super_admin')
      or app.is_org_office(org_id)
      or app.is_org_chair(org_id)
    )
  );

-- =============================================================================
--  14. LEAVE
-- =============================================================================

-- The approval row has no org_id; the request it answers does.
drop policy if exists leave_approvals_insert on public.leave_approvals;
create policy leave_approvals_insert on public.leave_approvals
  for insert to authenticated
  with check (
    app.is_member()
    and approver_id = auth.uid()
    and exists (
      select 1
      from public.leave_requests r
      where r.id = leave_approvals.request_id
        and app.is_org_member(r.org_id)
    )
    and (
      app.can_approve_leave(request_id)
      or (
        decision = 'return'
        and (
          app.has_role('super_admin')
          or app.is_org_office((
            select r.org_id
            from public.leave_requests r
            where r.id = leave_approvals.request_id
          ))
        )
        and exists (
          select 1
          from public.leave_requests r
          where r.id = leave_approvals.request_id
            and r.applicant_id <> auth.uid()
            and r.status in ('advisor_review', 'chair_review', 'approved')
        )
      )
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
            or app.has_role('super_admin')
            or app.is_org_office(r.org_id)
            or app.is_org_chair(r.org_id)
          )
      )
    )
  );

drop policy if exists leave_balances_select on public.leave_balances;
create policy leave_balances_select on public.leave_balances
  for select to authenticated
  using (
    app.can_access_portal()
    and (
      user_id = auth.uid()
      or app.is_advisor_of(user_id)
      or app.is_advisor_delegate_for(user_id)
      or app.has_role('super_admin')
      or app.is_org_office(org_id)
      or app.is_org_chair(org_id)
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
      or app.has_role('super_admin')
      or app.is_org_office(org_id)
      or app.is_org_chair(org_id)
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
      or app.has_role('super_admin')
      or app.is_org_office(org_id)
      or app.is_org_chair(org_id)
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
      or app.has_role('super_admin')
      or app.is_org_chair(org_id)
    )
  );

drop policy if exists leave_delegations_write on public.leave_delegations;
create policy leave_delegations_write on public.leave_delegations
  for all to authenticated
  using (
    app.is_member()
    and (
      (
        delegator_id = auth.uid()
        and (
          app.has_role('prof')
          or app.has_role('super_admin')
          or app.is_org_chair(org_id)
        )
      )
      or app.has_role('super_admin')
      or app.is_org_chair(org_id)
    )
  )
  with check (
    app.is_member()
    and (
      (
        delegator_id = auth.uid()
        and (
          app.has_role('prof')
          or app.has_role('super_admin')
          or app.is_org_chair(org_id)
        )
      )
      or app.has_role('super_admin')
      or app.is_org_chair(org_id)
    )
  );

-- The `not app.has_role('chair')` term below is a deny, not an authority: a
-- chair may not raise their own leave. It stays exactly as it was (0070 keeps
-- every deny); only the two authorising branches follow the live seat.
drop policy if exists leave_requests_insert on public.leave_requests;
create policy leave_requests_insert on public.leave_requests
  for insert to authenticated
  with check (
    app.is_member()
    and org_id = app.active_org_id()
    and status = 'draft'
    and raised_by = auth.uid()
    and on_behalf_of = applicant_id
    and (
      (
        applicant_id = auth.uid()
        and (
          app.has_any(array[
            'phd', 'iphd', 'joint_phd', 'mtech', 'mtech_coursework',
            'postdoc', 'project_staff', 'prof'
          ])
          or app.is_org_office(org_id)
        )
        and not app.has_role('chair')
      )
      or app.has_role('super_admin')
      or app.is_org_office(org_id)
    )
  );

-- =============================================================================
--  15. MEETINGS AND MINUTES
-- =============================================================================

drop policy if exists meeting_minutes_insert on public.meeting_minutes;
create policy meeting_minutes_insert on public.meeting_minutes
  for insert to authenticated
  with check (
    app.is_member()
    and submitted_by = auth.uid()
    and status = 'pending_approval'
    and (
      (
        meeting_id is not null
        and exists (
          select 1
          from public.meetings m
          where m.id = meeting_minutes.meeting_id
            and m.status in ('scheduled', 'completed')
            and m.ends_at <= now()
            and (
              m.called_by = auth.uid()
              or exists (
                select 1
                from public.meeting_invitees mi
                where mi.meeting_id = m.id
                  and mi.user_id = auth.uid()
              )
              or app.has_role('super_admin')
              or app.has_role('prof')
              or app.is_org_office(m.org_id)
              or app.is_org_chair(m.org_id)
            )
        )
      )
      or (
        event_id is not null
        and exists (
          select 1
          from public.events e
          where e.id = meeting_minutes.event_id
            and e.status = 'published'
            and coalesce(e.ends_at, e.starts_at) <= now()
            and (
              e.created_by = auth.uid()
              or exists (
                select 1
                from public.event_registrations er
                where er.event_id = e.id
                  and er.user_id = auth.uid()
              )
              or app.has_role('super_admin')
              or app.has_role('prof')
              or app.is_org_office(e.org_id)
              or app.is_org_chair(e.org_id)
            )
        )
      )
    )
  );

drop policy if exists meeting_minutes_select on public.meeting_minutes;
create policy meeting_minutes_select on public.meeting_minutes
  for select to authenticated
  using (
    app.can_access_portal()
    and (
      status = 'approved'
      or submitted_by = auth.uid()
      or app.has_role('super_admin')
      or app.is_org_office(org_id)
      or app.is_org_chair(org_id)
      or exists (
        select 1
        from public.meetings m
        where m.id = meeting_minutes.meeting_id
          and (
            m.called_by = auth.uid()
            or exists (
              select 1
              from public.meeting_invitees mi
              where mi.meeting_id = m.id
                and mi.user_id = auth.uid()
            )
          )
      )
      or exists (
        select 1
        from public.events e
        where e.id = meeting_minutes.event_id
          and e.created_by = auth.uid()
      )
    )
  );

drop policy if exists meeting_minutes_update on public.meeting_minutes;
create policy meeting_minutes_update on public.meeting_minutes
  for update to authenticated
  using (
    app.is_member()
    and (
      (submitted_by = auth.uid() and status = 'pending_approval')
      or exists (
        select 1
        from public.meetings m
        where m.id = meeting_minutes.meeting_id
          and m.called_by = auth.uid()
      )
      or exists (
        select 1
        from public.events e
        where e.id = meeting_minutes.event_id
          and e.created_by = auth.uid()
      )
      or app.has_role('super_admin')
      or app.is_org_chair(org_id)
    )
  )
  with check (
    app.is_member()
    and (
      (submitted_by = auth.uid() and status = 'pending_approval')
      or exists (
        select 1
        from public.meetings m
        where m.id = meeting_minutes.meeting_id
          and m.called_by = auth.uid()
      )
      or exists (
        select 1
        from public.events e
        where e.id = meeting_minutes.event_id
          and e.created_by = auth.uid()
      )
      or app.has_role('super_admin')
      or app.is_org_chair(org_id)
    )
  );

drop policy if exists meetings_insert on public.meetings;
create policy meetings_insert on public.meetings
  for insert to authenticated
  with check (
    app.is_member()
    and called_by = auth.uid()
    and (
      app.has_role('super_admin')
      or app.has_role('prof')
      or app.is_org_office(org_id)
      or app.is_org_chair(org_id)
    )
  );

drop policy if exists meetings_update on public.meetings;
create policy meetings_update on public.meetings
  for update to authenticated
  using (
    app.is_member()
    and (
      called_by = auth.uid()
      or app.has_role('super_admin')
      or app.is_org_office(org_id)
      or app.is_org_chair(org_id)
    )
  )
  with check (
    app.is_member()
    and (
      called_by = auth.uid()
      or app.has_role('super_admin')
      or app.is_org_office(org_id)
      or app.is_org_chair(org_id)
    )
  );

-- =============================================================================
--  16. OFFICE REQUESTS (no restrictive org-scope policy: gate the row here)
-- =============================================================================

drop policy if exists office_requests_update on public.office_requests;
create policy office_requests_update on public.office_requests
  for update to authenticated
  using (
    app.is_member()
    and app.is_org_member(org_id)
    and (
      (requested_by = auth.uid() and status in ('open', 'under_review'))
      or app.has_role('super_admin')
      or app.is_org_office(org_id)
      or app.is_org_chair(org_id)
    )
  )
  with check (
    app.is_member()
    and app.is_org_member(org_id)
    and org_id = app.active_org_id()
    and (
      (requested_by = auth.uid() and status in ('open', 'cancelled'))
      or app.has_role('super_admin')
      or app.is_org_office(org_id)
      or app.is_org_chair(org_id)
    )
  );

-- =============================================================================
--  17. PROFESSOR GROUPS (no org_id: the advisor's org scopes the row)
-- =============================================================================

drop policy if exists prof_groups_write on public.prof_groups;
create policy prof_groups_write on public.prof_groups
  for all to authenticated
  using (
    advisor_id = auth.uid()
    or app.has_role('super_admin')
    or (
      app.is_org_member(app.user_org_id(advisor_id))
      and (
        app.is_org_office(app.user_org_id(advisor_id))
        or app.is_org_chair(app.user_org_id(advisor_id))
      )
    )
  )
  with check (
    advisor_id = auth.uid()
    or app.has_role('super_admin')
    or (
      app.is_org_member(app.user_org_id(advisor_id))
      and (
        app.is_org_office(app.user_org_id(advisor_id))
        or app.is_org_chair(app.user_org_id(advisor_id))
      )
    )
  );

-- =============================================================================
--  18. PROJECTS
-- =============================================================================

drop policy if exists project_members_delete on public.project_members;
create policy project_members_delete on public.project_members
  for delete to authenticated
  using (
    app.is_member()
    and (
      app.is_project_lead(project_id)
      or app.has_role('super_admin')
      or app.is_org_chair(org_id)
    )
  );

drop policy if exists project_members_insert on public.project_members;
create policy project_members_insert on public.project_members
  for insert to authenticated
  with check (
    app.is_member()
    and (
      app.is_project_lead(project_id)
      or app.has_role('super_admin')
      or app.is_org_chair(org_id)
      or (
        app.is_org_office(org_id)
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
    and (
      app.is_project_lead(project_id)
      or app.has_role('super_admin')
      or app.is_org_chair(org_id)
    )
  )
  with check (
    app.is_member()
    and (
      app.is_project_lead(project_id)
      or app.has_role('super_admin')
      or app.is_org_chair(org_id)
    )
  );

drop policy if exists projects_insert on public.projects;
create policy projects_insert on public.projects
  for insert to authenticated
  with check (
    app.is_member()
    and (
      app.has_role('super_admin')
      or app.has_role('prof')
      or app.is_org_office(org_id)
      or app.is_org_chair(org_id)
    )
    and (
      pi_id = auth.uid()
      or app.has_role('super_admin')
      or app.is_org_office(org_id)
      or app.is_org_chair(org_id)
    )
  );

drop policy if exists projects_update on public.projects;
create policy projects_update on public.projects
  for update to authenticated
  using (
    app.is_member()
    and (
      app.is_project_lead(id)
      or app.has_role('super_admin')
      or app.is_org_office(org_id)
      or app.is_org_chair(org_id)
    )
  )
  with check (
    app.is_member()
    and (
      app.is_project_lead(id)
      or app.has_role('super_admin')
      or app.is_org_office(org_id)
      or app.is_org_chair(org_id)
    )
  );

-- =============================================================================
--  19. RESOURCES (no restrictive org-scope policy: gate the row here)
-- =============================================================================

drop policy if exists resource_requests_update on public.resource_requests;
create policy resource_requests_update on public.resource_requests
  for update to authenticated
  using (
    app.is_member()
    and exists (
      select 1
      from public.resources r
      where r.id = resource_requests.resource_id
        and (
          app.has_role('super_admin')
          or app.is_org_member(r.org_id)
        )
    )
    and (
      (requester_id = auth.uid() and status = 'pending')
      or app.has_role('resources_manager')
      or app.has_role('super_admin')
      or app.is_org_chair((
        select r.org_id
        from public.resources r
        where r.id = resource_requests.resource_id
      ))
    )
  )
  with check (
    app.is_member()
    and exists (
      select 1
      from public.resources r
      where r.id = resource_requests.resource_id
        and (
          app.has_role('super_admin')
          or app.is_org_member(r.org_id)
        )
    )
    and (
      (requester_id = auth.uid() and status = 'cancelled')
      or app.has_role('resources_manager')
      or app.has_role('super_admin')
      or app.is_org_chair((
        select r.org_id
        from public.resources r
        where r.id = resource_requests.resource_id
      ))
    )
  );

drop policy if exists resources_select on public.resources;
create policy resources_select on public.resources
  for select to authenticated
  using (
    app.can_access_portal()
    and (
      app.has_role('super_admin')
      or app.is_org_member(org_id)
    )
    and (
      app.has_role('resources_manager')
      or app.has_role('super_admin')
      or app.is_org_office(org_id)
      or app.is_org_chair(org_id)
      or access_scope = 'common'
      or (access_scope = 'role_based' and app.has_any(allowed_roles))
      or (access_scope = 'user_specific' and auth.uid() = any (allowed_user_ids))
    )
  );

drop policy if exists resources_write on public.resources;
create policy resources_write on public.resources
  for all to authenticated
  using (
    app.is_member()
    and app.is_org_member(org_id)
    and org_id = app.active_org_id()
    and (
      app.has_role('resources_manager')
      or app.has_role('super_admin')
      or app.is_org_chair(org_id)
    )
  )
  with check (
    app.is_member()
    and app.is_org_member(org_id)
    and org_id = app.active_org_id()
    and (
      app.has_role('resources_manager')
      or app.has_role('super_admin')
      or app.is_org_chair(org_id)
    )
  );

-- =============================================================================
--  20. SCHOLAR COMMITTEES
-- =============================================================================

drop policy if exists committee_members_write on public.scholar_committee_members;
create policy committee_members_write on public.scholar_committee_members
  for all to authenticated
  using (
    app.has_role('super_admin')
    or app.is_org_office(org_id)
    or app.is_org_chair(org_id)
    or exists (
      select 1
      from public.scholar_committees c
      where c.id = scholar_committee_members.committee_id
        and app.is_advisor_of(c.scholar_id)
    )
  )
  with check (
    app.has_role('super_admin')
    or app.is_org_office(org_id)
    or app.is_org_chair(org_id)
    or exists (
      select 1
      from public.scholar_committees c
      where c.id = scholar_committee_members.committee_id
        and app.is_advisor_of(c.scholar_id)
    )
  );

drop policy if exists committees_write on public.scholar_committees;
create policy committees_write on public.scholar_committees
  for all to authenticated
  using (
    app.has_role('super_admin')
    or app.is_org_office(org_id)
    or app.is_org_chair(org_id)
    or app.is_advisor_of(scholar_id)
  )
  with check (
    app.has_role('super_admin')
    or app.is_org_office(org_id)
    or app.is_org_chair(org_id)
    or app.is_advisor_of(scholar_id)
  );

-- =============================================================================
--  21. TA GUIDE HISTORY
-- =============================================================================

drop policy if exists ta_guide_read on public.ta_guide_history;
create policy ta_guide_read on public.ta_guide_history
  for select to authenticated
  using (
    app.has_role('super_admin')
    or app.is_org_office(org_id)
    or app.is_org_chair(org_id)
    or scholar_id = auth.uid()
    or ta_guide_id = auth.uid()
    or app.is_advisor_of(scholar_id)
  );

drop policy if exists ta_guide_write on public.ta_guide_history;
create policy ta_guide_write on public.ta_guide_history
  for all to authenticated
  using (
    app.has_role('super_admin')
    or app.has_role('prof')
    or app.is_org_office(org_id)
    or app.is_org_chair(org_id)
  )
  with check (
    app.has_role('super_admin')
    or app.has_role('prof')
    or app.is_org_office(org_id)
    or app.is_org_chair(org_id)
  );

-- =============================================================================
--  22. TICKETS (no restrictive org-scope policy: gate the row here)
-- =============================================================================

drop policy if exists tickets_select on public.tickets;
create policy tickets_select on public.tickets
  for select to authenticated
  using (
    app.can_access_portal()
    and (
      app.has_role('super_admin')
      or app.is_org_member(org_id)
    )
    and (
      created_by = auth.uid()
      or assigned_to = auth.uid()
      or app.has_role('resources_manager')
      or app.has_role('super_admin')
      or app.is_org_office(org_id)
      or app.is_org_chair(org_id)
    )
  );

drop policy if exists tickets_update on public.tickets;
create policy tickets_update on public.tickets
  for update to authenticated
  using (
    app.is_member()
    and app.is_org_member(org_id)
    and (
      created_by = auth.uid()
      or assigned_to = auth.uid()
      or app.has_role('resources_manager')
      or app.has_role('super_admin')
      or app.is_org_office(org_id)
      or app.is_org_chair(org_id)
    )
  )
  with check (
    app.is_member()
    and app.is_org_member(org_id)
    and org_id = app.active_org_id()
    and (
      created_by = auth.uid()
      or assigned_to = auth.uid()
      or app.has_role('resources_manager')
      or app.has_role('super_admin')
      or app.is_org_office(org_id)
      or app.is_org_chair(org_id)
    )
  );

-- =============================================================================
--  23. USER ROLES (no org_id: the subject's org scopes the row)
-- =============================================================================

drop policy if exists user_roles_select on public.user_roles;
create policy user_roles_select on public.user_roles
  for select to authenticated
  using (
    app.can_access_portal()
    and (
      user_id = auth.uid()
      or app.has_role('super_admin')
      or (
        app.is_org_member(app.user_org_id(user_id))
        and app.is_org_chair(app.user_org_id(user_id))
      )
    )
  );

-- =============================================================================
--  24. WORKSPACE TASKS (no restrictive org-scope policy: gate the row here)
-- =============================================================================

drop policy if exists workspace_tasks_insert on public.workspace_tasks;
create policy workspace_tasks_insert on public.workspace_tasks
  for insert to authenticated
  with check (
    app.is_member()
    and app.is_org_member(org_id)
    and org_id = app.active_org_id()
    and created_by = auth.uid()
    and (
      app.has_role('super_admin')
      or app.is_org_office(org_id)
      or app.is_org_chair(org_id)
      or (
        group_id is not null
        and (
          exists (
            select 1
            from public.profiles p
            where p.id = auth.uid()
              and p.group_id = workspace_tasks.group_id
          )
          or exists (
            select 1
            from public.prof_groups pg
            where pg.id = workspace_tasks.group_id
              and pg.advisor_id = auth.uid()
          )
        )
      )
      or (
        project_id is not null
        and (
          exists (
            select 1
            from public.project_members pm
            where pm.project_id = workspace_tasks.project_id
              and pm.user_id = auth.uid()
              and pm.status = 'active'
          )
          or exists (
            select 1
            from public.projects pr
            where pr.id = workspace_tasks.project_id
              and pr.pi_id = auth.uid()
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

drop policy if exists workspace_tasks_select on public.workspace_tasks;
create policy workspace_tasks_select on public.workspace_tasks
  for select to authenticated
  using (
    app.can_access_portal()
    and (
      app.has_role('super_admin')
      or app.is_org_member(org_id)
    )
    and (
      created_by = auth.uid()
      or assigned_to = auth.uid()
      or app.has_role('super_admin')
      or app.is_org_office(org_id)
      or app.is_org_chair(org_id)
      or (
        group_id is not null
        and (
          exists (
            select 1
            from public.profiles p
            where p.id = auth.uid()
              and p.group_id = workspace_tasks.group_id
          )
          or exists (
            select 1
            from public.prof_groups pg
            where pg.id = workspace_tasks.group_id
              and pg.advisor_id = auth.uid()
          )
        )
      )
      or (
        project_id is not null
        and (
          exists (
            select 1
            from public.project_members pm
            where pm.project_id = workspace_tasks.project_id
              and pm.user_id = auth.uid()
              and pm.status = 'active'
          )
          or exists (
            select 1
            from public.projects pr
            where pr.id = workspace_tasks.project_id
              and pr.pi_id = auth.uid()
          )
        )
      )
    )
  );

drop policy if exists workspace_tasks_update on public.workspace_tasks;
create policy workspace_tasks_update on public.workspace_tasks
  for update to authenticated
  using (
    app.is_member()
    and (
      app.has_role('super_admin')
      or app.is_org_member(org_id)
    )
    and (
      created_by = auth.uid()
      or assigned_to = auth.uid()
      or app.has_role('super_admin')
      or app.is_org_office(org_id)
      or app.is_org_chair(org_id)
      or (
        group_id is not null
        and (
          exists (
            select 1
            from public.profiles p
            where p.id = auth.uid()
              and p.group_id = workspace_tasks.group_id
          )
          or exists (
            select 1
            from public.prof_groups pg
            where pg.id = workspace_tasks.group_id
              and pg.advisor_id = auth.uid()
          )
        )
      )
      or (
        project_id is not null
        and exists (
          select 1
          from public.project_members pm
          where pm.project_id = workspace_tasks.project_id
            and pm.user_id = auth.uid()
            and pm.status = 'active'
        )
      )
    )
  )
  with check (
    app.is_member()
    and app.is_org_member(org_id)
    and org_id = app.active_org_id()
    and (
      app.has_role('super_admin')
      or app.is_org_office(org_id)
      or app.is_org_chair(org_id)
      or created_by = auth.uid()
      or assigned_to = auth.uid()
      or (
        group_id is not null
        and (
          exists (
            select 1
            from public.profiles p
            where p.id = auth.uid()
              and p.group_id = workspace_tasks.group_id
          )
          or exists (
            select 1
            from public.prof_groups pg
            where pg.id = workspace_tasks.group_id
              and pg.advisor_id = auth.uid()
          )
        )
      )
      or (
        project_id is not null
        and exists (
          select 1
          from public.project_members pm
          where pm.project_id = workspace_tasks.project_id
            and pm.user_id = auth.uid()
            and pm.status = 'active'
        )
      )
    )
  );

-- =============================================================================
--  25. THE HELPERS THE POLICIES CALL
-- =============================================================================
-- A policy is not seat-first while the SECURITY DEFINER helper it calls still
-- asks the global role. It matters twice over: `UPDATE`/`DELETE` also apply the
-- table's SELECT policy to the old row, so a seat-only office that passes the
-- UPDATE rule was still filtered out by `can_view_event`/`can_view_project`/
-- `can_view_conference`. These bodies keep every personal branch and swap only
-- the office/chair term for the row's org, exactly as the policies above do.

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
        or app.has_role('super_admin')
        or app.is_org_office(e.org_id)
        or app.is_org_chair(e.org_id)
      )
  );
$$;

comment on function app.can_view_event(uuid) is
  'A published event, its creator, or the live office/chair seat in the event org (0070).';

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
        or app.has_role('super_admin')
        or app.is_org_office(e.org_id)
        or app.is_org_chair(e.org_id)
      )
  );
$$;

comment on function app.can_manage_event(uuid) is
  'The event creator or the live office/chair seat in the event org (0070).';

create or replace function app.can_view_meeting(p_meeting uuid)
returns boolean
language sql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
  select app.can_access_portal()
     and exists (
       select 1
       from public.meetings m
       where m.id = p_meeting
         and (
           m.called_by = auth.uid()
           or app.has_role('super_admin')
           or app.is_org_office(m.org_id)
           or app.is_org_chair(m.org_id)
           or exists (
             select 1
             from public.meeting_invitees mi
             where mi.meeting_id = m.id and mi.user_id = auth.uid()
           )
         )
     );
$$;

comment on function app.can_view_meeting(uuid) is
  'The caller, an invitee, or the live office/chair seat in the meeting org (0070).';

create or replace function app.can_manage_meeting(p_meeting uuid)
returns boolean
language sql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
  select app.is_member()
     and exists (
       select 1
       from public.meetings m
       where m.id = p_meeting
         and (
           m.called_by = auth.uid()
           or app.has_role('super_admin')
           or app.is_org_office(m.org_id)
           or app.is_org_chair(m.org_id)
         )
     );
$$;

comment on function app.can_manage_meeting(uuid) is
  'The caller or the live office/chair seat in the meeting org (0070).';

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
        or app.has_role('super_admin')
        or app.is_org_office(p.org_id)
        or app.is_org_chair(p.org_id)
      )
  );
$$;

comment on function app.can_view_project(uuid) is
  'The PI, a member, or the live office/chair seat in the project org (0070).';

create or replace function app.can_view_committee(p_committee uuid)
returns boolean
language sql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
  select app.can_access_portal()
     and (
       exists (
         select 1
         from public.scholar_committees c
         where c.id = p_committee
           and (
             app.has_role('super_admin')
             or app.is_org_office(c.org_id)
             or app.is_org_chair(c.org_id)
           )
       )
       or exists (
         select 1
         from public.scholar_committees c
         where c.id = p_committee
           and (c.scholar_id = auth.uid() or app.is_advisor_of(c.scholar_id))
       )
       or app.is_committee_member(p_committee)
     );
$$;

comment on function app.can_view_committee(uuid) is
  'The scholar, an advisor, a member, or the live office/chair seat in the committee org (0070).';

create or replace function app.can_view_chat_channel(p_channel uuid)
returns boolean
language sql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
  select app.can_access_portal()
     and exists (
       select 1
       from public.chat_channels c
       where c.id = p_channel
         and (
           c.created_by = auth.uid()
           or app.has_role('super_admin')
           or exists (
             select 1 from public.chat_channel_members m
             where m.channel_id = c.id and m.user_id = auth.uid()
           )
           or (
             c.group_id is not null
             and (
               exists (
                 select 1 from public.profiles p
                 where p.id = auth.uid() and p.group_id = c.group_id
               )
               or exists (
                 select 1 from public.prof_groups pg
                 where pg.id = c.group_id and pg.advisor_id = auth.uid()
               )
             )
           )
           or (
             c.channel_type = 'support'
             and (
               app.has_role('resources_manager')
               or app.is_org_office(c.org_id)
               or app.is_org_chair(c.org_id)
             )
           )
         )
     );
$$;

comment on function app.can_view_chat_channel(uuid) is
  'A channel member/owner, a group member, or the live seat on a support channel in the channel org (0070).';

create or replace function app.can_manage_chat_channel(p_channel uuid)
returns boolean
language sql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
  select app.is_member()
     and exists (
       select 1 from public.chat_channels c
       where c.id = p_channel
         and (
           c.created_by = auth.uid()
           or app.has_role('super_admin')
           or app.is_org_office(c.org_id)
           or app.is_org_chair(c.org_id)
         )
     );
$$;

comment on function app.can_manage_chat_channel(uuid) is
  'The channel owner or the live office/chair seat in the channel org (0070).';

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
        or app.has_role('super_admin')
        or app.is_org_office(cr.org_id)
        or app.is_org_chair(cr.org_id)
      )
  );
$$;

comment on function app.can_view_conference(uuid) is
  'The applicant, an advisor, or the live office/chair seat in the request org (0070).';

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
        (
          cr.status = 'advisor_review'
          and (
            app.is_advisor_of(cr.applicant_id)
            or app.is_advisor_delegate_for(cr.applicant_id)
            or app.has_role('super_admin')
            or app.is_org_chair(cr.org_id)
          )
        )
        or (
          cr.status = 'chair_review'
          and (
            app.has_role('super_admin')
            or app.is_org_chair(cr.org_id)
            or app.is_chair_delegate()
          )
        )
      )
  );
$$;

comment on function app.can_approve_conference(uuid) is
  'The advisor/delegate or the live chair seat in the request org (0070).';

-- ---- column and row guards -------------------------------------------------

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

  if not (app.has_role('super_admin') or app.is_org_chair(new.org_id)) then
    if new.pinned then
      raise exception 'Only the Chairperson or Super Admin may pin announcements'
        using errcode = '42501';
    end if;
    if not app.is_org_office(new.org_id) and new.audience = 'all' then
      raise exception 'Professors cannot broadcast announcements to the whole centre'
        using errcode = '42501';
    end if;
  end if;

  return new;
end;
$$;

comment on function app.guard_announcement_fields() is
  'Pin and broadcast are reserved for the live chair/office seat in the announcement org (0070).';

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

  if not (
       app.has_role('super_admin')
       or app.is_org_office(new.org_id)
       or app.is_org_chair(new.org_id)
     )
     and new.created_by is distinct from old.created_by then
    raise exception 'Task ownership cannot be changed' using errcode = '42501';
  end if;

  return new;
end;
$$;

comment on function app.guard_workspace_task_columns() is
  'Task ownership is frozen unless the caller holds the live office/chair seat in the task org (0070).';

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
     and not (
       app.has_role('super_admin')
       or app.is_org_office(new.org_id)
       or app.is_org_chair(new.org_id)
     ) then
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

comment on function app.guard_leave_request_insert() is
  'A self-raised leave cannot pre-set office exemptions unless the caller holds the live seat in the request org (0070).';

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
    if not (app.has_role('super_admin') or app.is_org_chair(old.org_id)) then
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

comment on function app.guard_profile_columns() is
  'Self-service profile fields are frozen unless the caller holds the live chair seat in the profile org (0070).';

-- =============================================================================
--  26. SELF-CHECK — the inventory must not still speak the global role
-- =============================================================================
-- Runs after the rewrites above. If a migration ordered before this one left a
-- global office/chair gate on an inventory table (or added a new policy there),
-- the apply fails loudly instead of shipping a quiet hole. The one allowlisted
-- term is the deny in `leave_requests_insert`.
do $$
declare
  v_bad text;
begin
  select string_agg(format('%s.%s', p.tablename, p.policyname), ', ' order by p.tablename, p.policyname)
    into v_bad
  from pg_policies p
  where p.schemaname = 'public'
    and (p.tablename || '.' || p.policyname) in (
      'academic_calendar_items.academic_calendar_write',
      'advisor_assignments.advisor_assignments_select',
      'advisor_assignments.advisor_assignments_write',
      'announcements.announcements_insert',
      'announcements.announcements_update',
      'auth_events.auth_events_select',
      'booking_invites.booking_invites_insert',
      'booking_invites.booking_invites_select',
      'booking_invites.booking_invites_update',
      'claims.claims_insert',
      'compute_jobs.compute_jobs_select',
      'conference_budget_lines.conference_budget_lines_write',
      'conference_requests.conference_requests_update_decision',
      'consent_records.consent_records_select',
      'digests.digests_select',
      'email_action_tokens.email_action_tokens_select',
      'email_suppressions.email_suppressions_select',
      'events.events_insert',
      'events.events_update',
      'hall_bookings.hall_bookings_insert',
      'invitations.invitations_select',
      'invitations.invitations_update',
      'leave_approvals.leave_approvals_insert',
      'leave_approvals.leave_approvals_select',
      'leave_balances.leave_balances_select',
      'leave_comments.leave_comments_insert',
      'leave_comments.leave_comments_select',
      'leave_delegations.leave_delegations_select',
      'leave_delegations.leave_delegations_write',
      'leave_requests.leave_requests_insert',
      'meeting_minutes.meeting_minutes_insert',
      'meeting_minutes.meeting_minutes_select',
      'meeting_minutes.meeting_minutes_update',
      'meetings.meetings_insert',
      'meetings.meetings_update',
      'office_requests.office_requests_update',
      'prof_groups.prof_groups_write',
      'project_members.project_members_delete',
      'project_members.project_members_insert',
      'project_members.project_members_update',
      'projects.projects_insert',
      'projects.projects_update',
      'reimbursements.reimbursements_select',
      'reimbursements.reimbursements_update',
      'resource_requests.resource_requests_update',
      'resources.resources_select',
      'resources.resources_write',
      'scholar_committee_members.committee_members_write',
      'scholar_committees.committees_write',
      'ta_guide_history.ta_guide_read',
      'ta_guide_history.ta_guide_write',
      'tickets.tickets_select',
      'tickets.tickets_update',
      'travel_itineraries.travel_itineraries_write',
      'user_roles.user_roles_select',
      'workspace_tasks.workspace_tasks_insert',
      'workspace_tasks.workspace_tasks_select',
      'workspace_tasks.workspace_tasks_update'
    )
    and (
      regexp_replace(
        coalesce(p.qual, '') || ' ' || coalesce(p.with_check, ''),
        'not app\.has_role\(''chair''::text\)',
        '',
        'gi'
      ) ~ 'has_role\(''(office|chair)''::text\)'
      or regexp_replace(
        coalesce(p.qual, '') || ' ' || coalesce(p.with_check, ''),
        'not app\.has_role\(''chair''::text\)',
        '',
        'gi'
      ) ~ 'has_any\(ARRAY\[[^]]*''(office|chair)''::text'
    );

  if v_bad is not null then
    raise exception '0070: seat-first rewrite incomplete for: %', v_bad
      using errcode = '42501';
  end if;

  if exists (
    select 1
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'app'
      and p.proname in (
        'can_view_event', 'can_manage_event', 'can_view_meeting',
        'can_manage_meeting', 'can_view_project', 'can_view_committee',
        'can_view_chat_channel', 'can_manage_chat_channel',
        'can_view_conference', 'can_approve_conference',
        'guard_announcement_fields', 'guard_workspace_task_columns',
        'guard_leave_request_insert', 'guard_profile_columns'
      )
      and (
        pg_get_functiondef(p.oid) ~ 'has_role\(''(office|chair)''::text\)'
        or pg_get_functiondef(p.oid) ~ 'has_any\(array\[[^]]*''(office|chair)'''
      )
  ) then
    raise exception '0070: a policy helper still tests the global office/chair role'
      using errcode = '42501';
  end if;
end;
$$;

-- =============================================================================
--  27. END OF 0070_seat_authority_remaining.sql
-- =============================================================================
