-- =============================================================================
--  CQST Portal - 0011_policy_fixes.sql
--
--  Widens policies where the shipped UI and the database disagreed. Every
--  change keeps least privilege: office gains operational reach, never rank.
-- =============================================================================

-- ---------------------------------------------------------------------------
--  Projects
--
--  Before: only a professor could create a project and only for themselves,
--  so the office could not enter a project on a PI's behalf.
-- ---------------------------------------------------------------------------
drop policy if exists projects_insert on public.projects;

create policy projects_insert on public.projects
  for insert to authenticated
  with check (
    app.has_any(array['prof', 'chair', 'office', 'super_admin'])
    and (
      pi_id = auth.uid()
      or app.has_any(array['office', 'chair', 'super_admin'])
    )
  );

drop policy if exists projects_update on public.projects;

create policy projects_update on public.projects
  for update to authenticated
  using (
    pi_id = auth.uid()
    or app.has_any(array['office', 'chair', 'super_admin'])
  )
  with check (
    pi_id = auth.uid()
    or app.has_any(array['office', 'chair', 'super_admin'])
  );

-- Membership: the project lead, or the office / chair / controller.
drop policy if exists project_members_insert on public.project_members;

create policy project_members_insert on public.project_members
  for insert to authenticated
  with check (
    app.has_any(array['office', 'chair', 'super_admin'])
    or exists (
      select 1 from public.projects p
      where p.id = project_members.project_id
        and p.pi_id = auth.uid()
    )
  );

drop policy if exists project_members_update on public.project_members;

create policy project_members_update on public.project_members
  for update to authenticated
  using (
    app.has_any(array['office', 'chair', 'super_admin'])
    or exists (
      select 1 from public.projects p
      where p.id = project_members.project_id
        and p.pi_id = auth.uid()
    )
  )
  with check (
    app.has_any(array['office', 'chair', 'super_admin'])
    or exists (
      select 1 from public.projects p
      where p.id = project_members.project_id
        and p.pi_id = auth.uid()
    )
  );
