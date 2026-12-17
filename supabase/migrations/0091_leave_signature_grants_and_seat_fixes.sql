-- =============================================================================
--  0091 — Fixes requested by the portal review
--
--  1. Restore EXECUTE on the approval-signature helpers so a leave decision
--     (and verification) does not fail with
--     `permission denied for function approval_signature_v2`.
--  2. Let a professor's hall booking be auto-confirmed by the insert policy
--     (the action already treats professors as authorized).
--  3. Let the office seat manage centre roles in Accounts (everything below
--     the chair, never chair/super_admin).
--  4. Let the resources manager publish/update which roles may see a resource.
-- =============================================================================

set search_path = public, extensions, pg_temp;

-- 1. Approval signature helpers -------------------------------------------------

grant execute on function app.approval_signature_v1(
  uuid, smallint, int, uuid, public.leave_decision, text, timestamptz, text
) to authenticated, service_role;

grant execute on function app.approval_signature_v2(
  uuid, smallint, int, uuid, public.leave_decision, text, timestamptz, text, text
) to authenticated, service_role;

grant execute on function app.leave_request_digest(uuid) to authenticated, service_role;

-- 2. Hall bookings: professors book directly (single confirmation mail) --------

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
          or app.has_role('prof')
          or app.is_org_office(org_id)
          or app.is_org_chair(org_id)
        )
      )
    )
  );

-- 3. Office seat may manage centre roles ---------------------------------------

create or replace function app.can_grant_role(p_role text)
returns boolean
language sql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
  select case
    when not app.is_member() then false
    when app.has_role('super_admin') then true
    when p_role in ('super_admin', 'chair') then false
    when app.is_org_chair(app.active_org_id()) then
      coalesce(
        (select r.rank from public.roles r where r.key = p_role),
        1000
      ) < coalesce(
        (select r.rank from public.roles r where r.key = 'chair'),
        80
      )
    when app.is_org_office(app.active_org_id()) then
      -- The office runs the centre's accounts and may assign/remove any
      -- operational role below chair. Ownership/transfer of the chair and the
      -- platform super-admin remain closed.
      p_role is not null
      and p_role not in ('super_admin', 'chair')
    else false
  end;
$$;

comment on function app.can_grant_role(text) is
  'True when the caller is platform super_admin, a live chair seat, or a live office seat (below chair only) in the active org.';

-- 4. Resources: a manager may publish / re-share a resource to roles -----------

-- Existing resources_write already admits resources_manager, chair and
-- super_admin. Make sure the role-based columns can be updated by them without
-- changing the active-org constraint.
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
