-- ============================================================================
--  CQST Portal - 0068_seat_authority_completion.sql
--
--  Closes the last "boundary complete, authority not" gaps the two-org RLS
--  fixture found. 0060 put a restrictive `org_id` policy on every tenant table,
--  so a cross-org read already returns zero rows; but the permissive rule on
--  the mail ledger, provisioning and bug reports still asked the legacy global
--  `office`/`chair` role. A seat-only office in a second org therefore saw
--  nothing of its own org (and the first org's marker kept working there).
--
--  Each policy below keeps its old shape and swaps the global office/chair test
--  for the live seat in the row's org. `super_admin`, `resources_manager`, the
--  reporter and the assignee are unchanged.
--
--  It also gives the abandoned-onboarding sweep an org argument: the sweep runs
--  through the service-role client, which bypasses RLS, so a platform-wide
--  update would otherwise touch every tenant. The one-argument signature stays
--  for the single-org default and cron; the action passes its org explicitly.
--
--  Forward-only and idempotent. No organisation, account or mailbox is created.
-- ============================================================================

set search_path = public, extensions, pg_temp;

-- ============================================================================
--  1. MAIL LEDGER READS FOLLOW THE LIVE SEAT
-- ============================================================================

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
        app.has_role('super_admin')
        or app.is_org_office(m.org_id)
        or app.is_org_chair(m.org_id)
        or m.from_email = app.my_email()
        or app.my_email() = any (m.to_emails)
        or app.my_email() = any (m.cc_emails)
        or (m.linked_entity_type = 'leave_request' and app.can_view_leave(m.linked_entity_id))
        or (m.linked_entity_type = 'conference_request' and app.can_view_conference(m.linked_entity_id))
      )
  );
$$;

comment on function app.can_view_email(uuid) is
  'True for a sender/recipient/linked-record viewer, or the live office/chair seat in the message org (0068).';

drop policy if exists email_threads_select on public.email_threads;
create policy email_threads_select on public.email_threads
  for select to authenticated
  using (
    app.can_access_portal()
    and (
      app.has_role('super_admin')
      or app.is_org_office(org_id)
      or app.is_org_chair(org_id)
    )
  );

drop policy if exists email_triage_select on public.email_triage;
create policy email_triage_select on public.email_triage
  for select to authenticated
  using (
    app.can_access_portal()
    and (
      app.has_role('super_admin')
      or app.is_org_office(org_id)
      or app.is_org_chair(org_id)
    )
  );

drop policy if exists email_triage_update on public.email_triage;
create policy email_triage_update on public.email_triage
  for update to authenticated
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

drop policy if exists email_outbox_select on public.email_outbox;
create policy email_outbox_select on public.email_outbox
  for select to authenticated
  using (
    app.can_access_portal()
    and (
      app.has_role('super_admin')
      or app.is_org_office(org_id)
      or app.is_org_chair(org_id)
    )
  );

-- ============================================================================
--  2. PROVISIONING AND BUG REPORTS
-- ============================================================================

drop policy if exists provisioning_read on public.server_provisioning;
create policy provisioning_read on public.server_provisioning
  for select to authenticated
  using (
    app.has_role('super_admin')
    or app.has_role('resources_manager')
    or app.is_org_office(org_id)
    or app.is_org_chair(org_id)
  );

drop policy if exists provisioning_write on public.server_provisioning;
create policy provisioning_write on public.server_provisioning
  for all to authenticated
  using (
    app.has_role('super_admin')
    or app.has_role('resources_manager')
    or app.is_org_office(org_id)
    or app.is_org_chair(org_id)
  )
  with check (
    app.has_role('super_admin')
    or app.has_role('resources_manager')
    or app.is_org_office(org_id)
    or app.is_org_chair(org_id)
  );

drop policy if exists bug_reports_read on public.bug_reports;
create policy bug_reports_read on public.bug_reports
  for select to authenticated
  using (
    created_by = auth.uid()
    or assigned_to = auth.uid()
    or app.has_role('super_admin')
    or app.is_org_office(org_id)
    or app.is_org_chair(org_id)
  );

drop policy if exists bug_reports_update on public.bug_reports;
create policy bug_reports_update on public.bug_reports
  for update to authenticated
  using (
    app.is_member()
    and (
      created_by = auth.uid()
      or assigned_to = auth.uid()
      or app.has_role('super_admin')
      or app.is_org_office(org_id)
      or app.is_org_chair(org_id)
    )
  )
  with check (
    app.is_member()
    and (
      created_by = auth.uid()
      or assigned_to = auth.uid()
      or app.has_role('super_admin')
      or app.is_org_office(org_id)
      or app.is_org_chair(org_id)
    )
  );

-- ============================================================================
--  3. THE ABANDONED-ONBOARDING SWEEP CAN BE SCOPED TO ONE ORG
-- ============================================================================

create or replace function public.expire_abandoned_onboarding(
  p_older_than interval,
  p_org uuid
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
   where a.org_id = p_org
     and a.status in ('draft', 'email_verification', 'guide_pending', 'office_review')
     and a.office_decision is null
     and a.created_at < now() - v_older_than
     and (a.approval_claim_at is null or a.approval_claim_at < now() - v_older_than);

  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

comment on function public.expire_abandoned_onboarding(interval, uuid) is
  'Expires abandoned applications in one organisation only; the service-role caller bypasses RLS, so the org filter is mandatory for multi-org.';

-- The default function ACL in Supabase grants `authenticated`; revoke it
-- explicitly, or any signed-in user could run an org-wide expiry sweep for an
-- arbitrary org. Only the service role calls this.
revoke all on function public.expire_abandoned_onboarding(interval, uuid) from public, anon, authenticated;
grant execute on function public.expire_abandoned_onboarding(interval, uuid) to service_role;
