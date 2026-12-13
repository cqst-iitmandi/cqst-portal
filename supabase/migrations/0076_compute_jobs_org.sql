-- ============================================================================
--  CQST Portal - 0076_compute_jobs_org.sql
--
--  Audit 09 F1 (High): `compute_jobs` was the one job table that never joined
--  the org plane. 0045 and 0060 both skip it, so the global
--  `resources_manager` branch in the select policy (0070) and the update policy
--  (0025) reached every tenant's queue and Pueue log, and `resource_id` could
--  point at another org's resource.
--
--  This is the 0060 §1/§3 pattern: column, default, backfill, NOT NULL, FK,
--  index, immutability guard, restrictive boundary, and the permissive rules
--  rewritten against the row's own org. The action-layer `sharesOrgWith` gate
--  is removed in the same change because the schema is now the authority.
--
--  `compute_jobs` is a single workstation's queue, so the backfill and NOT NULL
--  are safe in one transaction. Forward-only and idempotent.
-- ============================================================================

set search_path = public, extensions, pg_temp;

alter table public.compute_jobs add column if not exists org_id uuid;

alter table public.compute_jobs
  alter column org_id set default coalesce(app.active_org_id(), app.default_org_id());

do $$
declare
  v_org uuid;
begin
  select id into v_org from public.org_units where code = 'CQST' limit 1;
  if v_org is null then
    raise exception 'CQST org row is missing; cannot backfill compute_jobs.org_id';
  end if;
  update public.compute_jobs set org_id = v_org where org_id is null;
end $$;

alter table public.compute_jobs alter column org_id set not null;

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conname = 'compute_jobs_org_id_fkey'
      and conrelid = 'public.compute_jobs'::regclass
  ) then
    alter table public.compute_jobs
      add constraint compute_jobs_org_id_fkey
      foreign key (org_id) references public.org_units (id) on delete restrict;
  end if;
end $$;

create index if not exists compute_jobs_org_idx
  on public.compute_jobs (org_id, created_at desc);

alter table public.compute_jobs enable row level security;
alter table public.compute_jobs force row level security;

drop trigger if exists compute_jobs_org_guard on public.compute_jobs;
create trigger compute_jobs_org_guard
  before update on public.compute_jobs
  for each row execute function app.guard_org_id();

-- The tenant boundary: ANDed with every permissive rule, so the manager branch
-- below can only match a row in an org the caller belongs to, and a write can
-- only land in the org the caller is acting in.
drop policy if exists compute_jobs_org_scope on public.compute_jobs;
create policy compute_jobs_org_scope on public.compute_jobs
  as restrictive for all to authenticated
  using (app.has_role('super_admin') or (org_id is not null and app.is_org_member(org_id)))
  with check (app.has_role('super_admin') or (app.is_member() and org_id = app.active_org_id()));

-- The submitter pins the row to the active org and to a resource in that org.
drop policy if exists compute_jobs_insert on public.compute_jobs;
create policy compute_jobs_insert on public.compute_jobs
  for insert to authenticated
  with check (
    app.is_member()
    and submitted_by = auth.uid()
    and status = 'queued'
    and org_id = app.active_org_id()
    and (
      resource_id is null
      or exists (
        select 1 from public.resources r
        where r.id = compute_jobs.resource_id
          and r.org_id = compute_jobs.org_id
      )
    )
  );

-- Replace 0070 §8: staff authority is the row's own org, not the submitter's
-- home org.
drop policy if exists compute_jobs_select on public.compute_jobs;
create policy compute_jobs_select on public.compute_jobs
  for select to authenticated
  using (
    app.can_access_portal()
    and (
      submitted_by = auth.uid()
      or app.is_advisor_of(submitted_by)
      or app.is_org_office(org_id)
      or app.is_org_chair(org_id)
      or app.has_role('resources_manager')
      or app.has_role('super_admin')
    )
  );

-- Keep 0025's status rules; add the org predicate the restrictive policy
-- already enforces, so the intent is readable in the policy itself.
drop policy if exists compute_jobs_update on public.compute_jobs;
create policy compute_jobs_update on public.compute_jobs
  for update to authenticated
  using (
    app.is_member()
    and app.is_org_member(org_id)
    and (
      (submitted_by = auth.uid() and status in ('queued', 'scheduled'))
      or app.has_role('resources_manager')
      or app.has_role('super_admin')
    )
  )
  with check (
    app.is_member()
    and org_id = app.active_org_id()
    and (
      (submitted_by = auth.uid() and status = 'cancelled')
      or app.has_role('resources_manager')
      or app.has_role('super_admin')
    )
  );
