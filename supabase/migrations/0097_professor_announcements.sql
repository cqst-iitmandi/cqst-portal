-- Professors may publish announcements to the whole centre (non-pinned), and
-- the resources manager keeps the same non-pinned publishing right.
drop policy if exists announcements_insert on public.announcements;
create policy announcements_insert on public.announcements
  for insert to authenticated
  with check (
    app.is_member()
    and public.announcements.org_id = app.active_org_id()
    and created_by = auth.uid()
    and (
      app.has_role('super_admin')
      or app.is_org_chair(org_id)
      or (app.is_org_office(org_id) and pinned = false)
      or (app.has_role('resources_manager') and pinned = false)
      or (app.has_role('prof') and pinned = false)
    )
  );

comment on policy announcements_insert on public.announcements is
  'Chair/super_admin may publish anything; office, resources_manager and professors may publish non-pinned notices to any audience.';
