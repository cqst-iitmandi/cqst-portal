-- =============================================================================
--  CQST Portal - 0081_tenant_isolation.sql
--
--  Closes the two tenant leaks the deep audit found in the org plane, and
--  records the new-org emptiness contract.
--
--  Leaks
--    1. `public.prof_groups` had no `org_id` and `prof_groups_read` was
--       `using (true)`: any member of any org could read every research group
--       of every other org, and the group-scoped rows that inherit from it
--       (tasks, chat channels, academic-calendar targets) could be discovered
--       by name. The table enters the org plane here: `org_id` (backfilled to
--       CQST), FK, index, `app.guard_org_id()`, ENABLE + FORCE RLS, a
--       RESTRICTIVE `prof_groups_org_scope` boundary and org-scoped
--       select/insert/update policies that keep the advisor/office/chair rules.
--       `prof_groups.name` is rebuilt per org, so a second org may reuse a
--       display name without colliding with CQST.
--
--    2. `org_units_select` exposed every active unit - including the nullable
--       `office_email` / `chair_email` mailboxes - to every signed-in member.
--       The row is now restricted to orgs the caller belongs to (or a platform
--       super_admin). A member-facing read that genuinely needs another org's
--       display name uses the new `public.org_units_public` view, which projects
--       only id, code, name, kind and logo_path and never the mailboxes.
--
--  New-org emptiness (verified, no schema change needed)
--    `public.setup_org()` inserts one `org_units` row, the office/chair seats
--    and the two holder memberships. It copies no CQST room, group, project,
--    announcement, chat team, app setting or role, and no trigger on
--    `org_units` seeds anything. `roles` and `leave_types` are the global
--    reference catalogue every org shares by design. A new org therefore starts
--    empty; `tests/rls/tenant-isolation.mjs` asserts zero rows in both
--    directions for the tenant tables.
--
--  Forward-only and idempotent. No organisation, account or mailbox is created.
-- =============================================================================

set search_path = public, extensions, pg_temp;

-- =============================================================================
--  1. RESEARCH GROUPS ENTER THE ORG PLANE
-- =============================================================================

alter table public.prof_groups add column if not exists org_id uuid;

alter table public.prof_groups
  alter column org_id set default coalesce(app.active_org_id(), app.default_org_id());

do $$
declare
  v_org uuid;
begin
  select id into v_org from public.org_units where code = 'CQST' limit 1;

  if v_org is null then
    raise exception 'CQST org row is missing; cannot backfill prof_groups.org_id';
  end if;

  if not exists (
    select 1
    from pg_constraint c
    where c.conrelid = 'public.prof_groups'::regclass
      and c.conname = 'prof_groups_org_id_fkey'
  ) then
    alter table public.prof_groups
      add constraint prof_groups_org_id_fkey
      foreign key (org_id) references public.org_units (id) on delete restrict;
  end if;

  -- Existing rows belong to the only tenant that existed before this migration.
  update public.prof_groups set org_id = v_org where org_id is null;
end $$;

alter table public.prof_groups alter column org_id set not null;

create index if not exists prof_groups_org_id_idx on public.prof_groups (org_id);

-- One group per professor stays global (`prof_groups_advisor_id_key`): a person
-- advises one group, wherever they are. A display name repeats per org.
alter table public.prof_groups drop constraint if exists prof_groups_name_key;
create unique index if not exists prof_groups_org_name_idx
  on public.prof_groups (org_id, name);

comment on column public.prof_groups.org_id is
  'Owning organisation. A research group is never visible outside its org (0081).';

drop trigger if exists prof_groups_org_guard on public.prof_groups;
create trigger prof_groups_org_guard
  before update on public.prof_groups
  for each row execute function app.guard_org_id();

alter table public.prof_groups enable row level security;
alter table public.prof_groups force row level security;

-- The tenant boundary: restrictive, so it ANDs with every permissive rule and
-- cannot be widened by a legacy branch.
drop policy if exists prof_groups_org_scope on public.prof_groups;
create policy prof_groups_org_scope on public.prof_groups
  as restrictive for all to authenticated
  using (
    app.has_role('super_admin')
    or (org_id is not null and app.is_org_member(org_id))
  )
  with check (
    app.has_role('super_admin')
    or (app.is_member() and org_id = app.active_org_id())
  );

comment on policy prof_groups_org_scope on public.prof_groups is
  'Restrictive tenant boundary: a research group is readable only inside its org and writable only into the caller''s active org (0081).';

-- `using (true)` is gone. A group is readable only by a member of its org, or by
-- a platform super_admin.
drop policy if exists prof_groups_read on public.prof_groups;
create policy prof_groups_read on public.prof_groups
  for select to authenticated
  using (
    app.has_role('super_admin')
    or (org_id is not null and app.is_org_member(org_id))
  );

-- The advisor/office/chair rules are preserved, now keyed on the group's own org
-- instead of the advisor's home org. A group is writable only in the caller's
-- active org; the restrictive policy above pins `org_id` as well.
drop policy if exists prof_groups_write on public.prof_groups;
create policy prof_groups_write on public.prof_groups
  for all to authenticated
  using (
    app.has_role('super_admin')
    or (
      org_id = app.active_org_id()
      and (
        advisor_id = auth.uid()
        or (
          (app.is_org_office(org_id) or app.is_org_chair(org_id))
          and (
            app.user_org_id(advisor_id) is null
            or app.user_org_id(advisor_id) = org_id
          )
        )
      )
    )
  )
  with check (
    app.has_role('super_admin')
    or (
      org_id = app.active_org_id()
      and (
        advisor_id = auth.uid()
        or (
          (app.is_org_office(org_id) or app.is_org_chair(org_id))
          and (
            app.user_org_id(advisor_id) is null
            or app.user_org_id(advisor_id) = org_id
          )
        )
      )
    )
  );

-- =============================================================================
--  2. ORG DIRECTORY: ONLY THE CALLER'S ORGS
-- =============================================================================
-- The old predicate admitted every active unit to every portal member. A member
-- now sees the units they actively belong to (or, as a platform operator, all
-- of them). An inactive unit stays visible to its own members so the org
-- switcher and the seat console keep working.
drop policy if exists org_units_select on public.org_units;
create policy org_units_select on public.org_units
  for select to authenticated
  using (
    app.can_access_portal()
    and (
      app.has_role('super_admin')
      or app.is_org_member(id)
    )
  );

comment on policy org_units_select on public.org_units is
  'A unit is readable only by its own members and the platform super admin; mailbox columns never reach another org (0081).';

-- Cross-org display names without the mailbox columns. The view is a definer
-- view on purpose: a member-facing list may need to print another unit's name
-- (an assignment's org, an export header), which the table policy now hides.
create or replace view public.org_units_public
with (security_invoker = false)
as
  select
    o.id,
    o.code,
    o.name,
    o.kind,
    o.logo_path
  from public.org_units o
  where app.can_access_portal();

comment on view public.org_units_public is
  'Narrow organisation directory: id, code, name, kind, logo_path. Excludes office_email/chair_email and the setup bookkeeping (0081).';

revoke all on public.org_units_public from public, anon;
grant select on public.org_units_public to authenticated, service_role;

-- =============================================================================
--  3. NEW-ORG EMPTINESS
-- =============================================================================
-- `setup_org()` (0053) creates the unit, the two seats and two memberships and
-- nothing else; no trigger on `org_units` inserts tenant data. `roles` and
-- `leave_types` are the shared reference catalogue. This comment is the
-- contract the isolation test asserts; there is no DDL to add here.
