-- =============================================================================
--  CQST Portal - 0049_student_access.sql
--
--  The student access boundary. A course-based student (B.Tech / M.Sc) and a
--  research intern exist in the portal only while a live MTP or internship
--  assignment exists. PhD/iPhD/joint-PhD/M.Tech(R)/M.Tech(CW)/postdoc, faculty,
--  office, chair, project staff and the platform super-admin keep the access
--  they already have.
--
--    1. `mtp_students`  one MTP (or M.Sc project) per student per term.
--    2. `internships`   external/internal, always with a supervisor and an end.
--    3. `app.has_active_student_access(p_user uuid)` - the single boundary test.
--    4. `app.can_access_portal()` / `app.is_member()` honour it, so every
--       existing policy that already calls them narrows automatically.
--    5. RLS on the two new tables (self, guide/supervisor, office/chair).
--    6. `public.directory` re-created with the boundary predicate, because the
--       view runs as its owner and does not inherit the profiles policy.
--
--  Deliberate limits:
--    * CQST only. No org row, mailbox or account is created here.
--    * Access ends by date (`ends_on`) or `status`; no account is deleted and no
--      auth user is touched. The office ends/extents the assignment.
--    * `super_admin` is not added to the org write queue; break-glass writes go
--      through an explicitly audited server action.
--
--  Forward-only and idempotent (`if not exists`, `create or replace`,
--  `drop policy if exists` + `create policy`).
-- =============================================================================

set search_path = public, extensions, pg_temp;

-- =============================================================================
--  1. MTP / M.SC PROJECT ASSIGNMENTS
-- =============================================================================
-- An MTP is the supervised project a B.Tech or M.Sc student works on. `term`
-- is the academic term ("2026-27 H1", "2027-28 H2"); a student may have one
-- live MTP per term and many historical rows. `ends_on` is inclusive: the last
-- day access is granted.

create table if not exists public.mtp_students (
  id         uuid primary key default gen_random_uuid(),
  org_id     uuid not null
             default coalesce(app.active_org_id(), app.default_org_id())
             references public.org_units (id) on delete restrict,
  student_id uuid not null references public.profiles (id) on delete cascade,
  guide_id   uuid references public.profiles (id) on delete set null,
  project_id uuid references public.projects (id) on delete set null,
  term       text not null
             check (char_length(btrim(term)) between 2 and 40),
  title      text not null
             check (char_length(btrim(title)) between 3 and 300),
  starts_on  date not null default current_date,
  ends_on    date not null,
  status     text not null default 'active'
             check (status in ('active', 'completed', 'cancelled')),
  created_by uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint mtp_students_range check (ends_on >= starts_on)
);

comment on table public.mtp_students is
  'Supervised MTP / M.Sc project assignment. Access to the portal for a btech/msc student exists only while one row is active and covers today.';
comment on column public.mtp_students.ends_on is
  'Last day the assignment (and therefore portal access) is live, inclusive.';
comment on column public.mtp_students.status is
  'active | completed | cancelled. Cancelling ends access immediately; the row is kept for the record.';

create index if not exists mtp_students_student_idx
  on public.mtp_students (student_id, starts_on desc);
create index if not exists mtp_students_guide_idx
  on public.mtp_students (guide_id, starts_on desc);
create index if not exists mtp_students_org_idx
  on public.mtp_students (org_id, status);
create index if not exists mtp_students_project_idx
  on public.mtp_students (project_id)
  where project_id is not null;
create index if not exists mtp_students_live_idx
  on public.mtp_students (student_id, ends_on)
  where status = 'active';

-- One live MTP per student per term. A completed or cancelled row does not
-- block a corrected replacement in the same term.
create unique index if not exists mtp_students_one_active_per_term_idx
  on public.mtp_students (student_id, term)
  where status = 'active';

drop trigger if exists mtp_students_updated_at on public.mtp_students;
create trigger mtp_students_updated_at
  before update on public.mtp_students
  for each row execute function app.set_updated_at();

-- =============================================================================
--  2. INTERNSHIPS
-- =============================================================================
-- An external intern has no CQST programme: the internship row *is* their
-- membership and it always carries an end date. An internal internship is a
-- CQST student (btech/msc) working on an internal project; it does not change
-- their programme role but it does satisfy the access boundary.

create table if not exists public.internships (
  id             uuid primary key default gen_random_uuid(),
  org_id         uuid not null
                 default coalesce(app.active_org_id(), app.default_org_id())
                 references public.org_units (id) on delete restrict,
  person_id      uuid not null references public.profiles (id) on delete cascade,
  kind           text not null check (kind in ('external', 'internal')),
  supervisor_id  uuid references public.profiles (id) on delete set null,
  project_id     uuid references public.projects (id) on delete set null,
  title          text not null
                 check (char_length(btrim(title)) between 3 and 300),
  starts_on      date not null default current_date,
  ends_on        date,
  status         text not null default 'active'
                 check (status in ('active', 'completed', 'cancelled')),
  stipend_amount numeric(12, 2)
                 check (stipend_amount is null or stipend_amount >= 0),
  notes          text,
  created_by     uuid references public.profiles (id) on delete set null,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  constraint internships_range check (ends_on is null or ends_on >= starts_on),
  constraint internships_external_has_end
    check (kind <> 'external' or ends_on is not null)
);

comment on table public.internships is
  'External/internal research internship. For an external intern this row plus an expiring intern role and an org membership is the whole account lifecycle; no mailbox is created.';
comment on column public.internships.ends_on is
  'Last day the internship (and therefore portal access for an intern) is live, inclusive. Required for external interns.';
comment on column public.internships.stipend_amount is
  'Optional internship stipend. Course-based MTP students still have no monthly stipend; this is the internship allowance only.';

create index if not exists internships_person_idx
  on public.internships (person_id, starts_on desc);
create index if not exists internships_supervisor_idx
  on public.internships (supervisor_id, starts_on desc);
create index if not exists internships_org_idx
  on public.internships (org_id, status);
create index if not exists internships_project_idx
  on public.internships (project_id)
  where project_id is not null;
create index if not exists internships_live_idx
  on public.internships (person_id, ends_on)
  where status = 'active';

-- One live internship per person. Extending amends the row; a new internship
-- after the first one ends is a new row.
create unique index if not exists internships_one_active_idx
  on public.internships (person_id)
  where status = 'active';

drop trigger if exists internships_updated_at on public.internships;
create trigger internships_updated_at
  before update on public.internships
  for each row execute function app.set_updated_at();

-- =============================================================================
--  3. THE ACCESS BOUNDARY
-- =============================================================================
-- Reads `user_roles` directly on purpose: `app.roles()` calls
-- `app.can_access_portal()`, and calling it here would recurse through the very
-- function this one now narrows.

create or replace function app.has_active_student_access(p_user uuid)
returns boolean
language sql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
  select case
    when p_user is null then false

    -- Every role outside the course-based set keeps the pre-0049 behaviour.
    when exists (
      select 1
      from public.user_roles ur
      where ur.user_id = p_user
        and ur.role_key in (
          'super_admin', 'chair', 'prof', 'resources_manager', 'office',
          'phd', 'iphd', 'joint_phd', 'mtech', 'mtech_coursework',
          'postdoc', 'project_staff'
        )
        and (ur.expires_at is null or ur.expires_at > now())
    ) then true

    -- B.Tech / M.Sc: a live MTP (or M.Sc project) or a live internship.
    when exists (
      select 1
      from public.user_roles ur
      where ur.user_id = p_user
        and ur.role_key in ('btech', 'msc')
        and (ur.expires_at is null or ur.expires_at > now())
    ) then (
      exists (
        select 1
        from public.mtp_students m
        where m.student_id = p_user
          and m.status = 'active'
          and m.starts_on <= current_date
          and m.ends_on >= current_date
      )
      or exists (
        select 1
        from public.internships i
        where i.person_id = p_user
          and i.status = 'active'
          and i.starts_on <= current_date
          and (i.ends_on is null or i.ends_on >= current_date)
      )
    )

    -- An intern exists only for the internship. The date check is the expiry:
    -- nothing is deleted when it ends.
    when exists (
      select 1
      from public.user_roles ur
      where ur.user_id = p_user
        and ur.role_key = 'intern'
        and (ur.expires_at is null or ur.expires_at > now())
    ) then exists (
      select 1
      from public.internships i
      where i.person_id = p_user
        and i.status = 'active'
        and i.starts_on <= current_date
        and (i.ends_on is null or i.ends_on >= current_date)
    )

    -- Course role expired or revoked and nothing replaced it: no access. A
    -- person with no grant at all is left to the profile-status gate, so a
    -- newly created account awaiting its first role is not locked out.
    when exists (
      select 1 from public.user_roles ur where ur.user_id = p_user
    ) then false

    else true
  end;
$$;

comment on function app.has_active_student_access(uuid) is
  'Portal boundary for course-based students: btech/msc need a live MTP or internship, an intern needs a live internship. Non-course roles are unaffected.';

revoke all on function app.has_active_student_access(uuid) from public, anon;
grant execute on function app.has_active_student_access(uuid)
  to authenticated, service_role;

-- `can_access_portal` is the predicate most read policies already use. Adding
-- the boundary here narrows profiles, leave, claims, bookings, announcements,
-- memberships and the audit ledger in one place.
create or replace function app.can_access_portal()
returns boolean
language sql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
  select exists (
    select 1
    from public.profiles p
    where p.id = auth.uid()
      and p.status in ('active', 'on_hold', 'alumni')
  )
  and app.has_active_student_access(auth.uid());
$$;

comment on function app.can_access_portal() is
  'A live profile in an allowed lifecycle state, and - for btech/msc/intern - a live MTP or internship.';

-- Write policies predominantly call `app.is_member()`. It gains the same
-- boundary so a lapsed student cannot insert a booking or a ticket even though
-- the read policies would already hide the row afterwards.
create or replace function app.is_member()
returns boolean
language sql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
  select exists (
    select 1
    from public.profiles p
    where p.id = auth.uid()
      and p.status = 'active'
  )
  and app.has_active_student_access(auth.uid());
$$;

comment on function app.is_member() is
  'An active profile that also passes the course-based student access boundary.';

-- =============================================================================
--  4. DIRECTORY VIEW
-- =============================================================================
-- `directory` runs with the owner's rights, so it does not inherit the new
-- profiles policy. Recreate it with the explicit boundary.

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
    and p.org_id is not null
    and app.is_org_member(p.org_id)
    and app.is_member()
    and app.has_active_student_access(auth.uid());

comment on view public.directory is
  'Institutional directory, scoped to the caller''s org memberships and the course-based student access boundary. Excludes phone, roll number and status.';

revoke all on public.directory from anon;
grant select on public.directory to authenticated, service_role;

-- =============================================================================
--  5. RLS ON THE NEW TABLES
-- =============================================================================

alter table public.mtp_students enable row level security;
alter table public.mtp_students force row level security;
alter table public.internships enable row level security;
alter table public.internships force row level security;

grant select, insert, update, delete on public.mtp_students to authenticated;
grant select, insert, update, delete on public.internships to authenticated;
grant all on public.mtp_students, public.internships to service_role;
revoke all on public.mtp_students, public.internships from anon;

-- ── mtp_students ───────────────────────────────────────────────────────────

drop policy if exists mtp_students_select on public.mtp_students;
create policy mtp_students_select on public.mtp_students
  for select to authenticated
  using (
    app.can_access_portal()
    and (
      app.has_role('super_admin')
      or student_id = auth.uid()
      or guide_id = auth.uid()
      or (
        org_id is not null
        and app.is_org_member(org_id)
        and (
          app.is_org_office(org_id)
          or app.is_org_chair(org_id)
        )
      )
    )
  );

drop policy if exists mtp_students_insert on public.mtp_students;
create policy mtp_students_insert on public.mtp_students
  for insert to authenticated
  with check (
    org_id = app.active_org_id()
    and app.is_member()
    and (
      app.has_role('super_admin')
      or app.is_org_office(org_id)
      or app.is_org_chair(org_id)
    )
  );

drop policy if exists mtp_students_update on public.mtp_students;
create policy mtp_students_update on public.mtp_students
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

-- Records are ended, not deleted. Only the platform admin may remove one.
drop policy if exists mtp_students_delete on public.mtp_students;
create policy mtp_students_delete on public.mtp_students
  for delete to authenticated
  using (app.has_role('super_admin'));

-- ── internships ────────────────────────────────────────────────────────────

drop policy if exists internships_select on public.internships;
create policy internships_select on public.internships
  for select to authenticated
  using (
    app.can_access_portal()
    and (
      app.has_role('super_admin')
      or person_id = auth.uid()
      or supervisor_id = auth.uid()
      or (
        org_id is not null
        and app.is_org_member(org_id)
        and (
          app.is_org_office(org_id)
          or app.is_org_chair(org_id)
        )
      )
    )
  );

drop policy if exists internships_insert on public.internships;
create policy internships_insert on public.internships
  for insert to authenticated
  with check (
    org_id = app.active_org_id()
    and app.is_member()
    and (
      app.has_role('super_admin')
      or app.is_org_office(org_id)
      or app.is_org_chair(org_id)
    )
  );

drop policy if exists internships_update on public.internships;
create policy internships_update on public.internships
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

drop policy if exists internships_delete on public.internships;
create policy internships_delete on public.internships
  for delete to authenticated
  using (app.has_role('super_admin'));

-- =============================================================================
--  6. END OF ACCESS IS A DATE, NOT A DELETION
-- =============================================================================
-- The office action keeps `org_memberships.effective_to` and the intern role's
-- `expires_at` in step with `ends_on`. This trigger is the safety net for a row
-- ended directly in SQL: cancel/complete closes the matching membership day.
-- It never deletes a profile, a role or an auth user.

create or replace function app.sync_student_membership_end()
returns trigger
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_person uuid;
  v_end    date;
begin
  if tg_table_name = 'mtp_students' then
    v_person := new.student_id;
  else
    v_person := new.person_id;
  end if;

  if new.status in ('completed', 'cancelled') then
    v_end := current_date;
  else
    v_end := new.ends_on;
  end if;

  if v_end is null then
    return new;
  end if;

  update public.org_memberships m
     set effective_to = v_end
   where m.user_id = v_person
     and m.org_id = new.org_id
     and m.status = 'active'
     and (m.effective_to is null or m.effective_to > v_end);

  return new;
end;
$$;

comment on function app.sync_student_membership_end() is
  'Keeps the org membership end date in step with an MTP/internship end; never deletes an account or a role.';

drop trigger if exists mtp_students_membership_end on public.mtp_students;
create trigger mtp_students_membership_end
  after insert or update of ends_on, status on public.mtp_students
  for each row execute function app.sync_student_membership_end();

drop trigger if exists internships_membership_end on public.internships;
create trigger internships_membership_end
  after insert or update of ends_on, status on public.internships
  for each row execute function app.sync_student_membership_end();

-- =============================================================================
--  END OF 0049_student_access.sql
-- =============================================================================
