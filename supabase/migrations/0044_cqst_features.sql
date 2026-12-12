-- =============================================================================
--  CQST Portal - 0044_cqst_features.sql
--
--  CQST-only foundation for the next feature cycle. No org_id, no mailboxes,
--  no extra accounts.
--
--    1. Course-based student roles: `btech`, `msc`.
--    2. TA incharge assignments and TA duties (semester / event).
--    3. Freeze windows and yearly submission cycles (claims, DC/APC review).
--    4. APC/DC review linkage on `scholar_progress_reports`.
--    5. Chat report/moderation ledger.
--    6. Helpers used by the policies above and by the actions that will wire
--       these tables later.
--
--  These structures are deliberately *not* enforced from application code yet.
--  Migration 0044 only supplies the tables, helpers and policies; the actions,
--  pages and UI are a separate workstream (PLAN-style rule: Postgres is the
--  authority, the app mirrors it).
--
--  Break-glass: `super_admin` is not added to these academic/operational
--  policies. A platform-level read or correction goes through the service role
--  from an explicit, audited server action, matching the requirement that
--  super-admin data access is never a standing grant.
--
--  Forward-only and idempotent where possible (`if not exists`,
--  `create or replace`, `drop policy if exists` + `create policy`).
-- =============================================================================

set search_path = public, extensions, pg_temp;

-- =============================================================================
--  1. COURSE-BASED STUDENT ROLES
-- =============================================================================
-- B.Tech and M.Sc are course-based: no monthly stipend, and their leave/claim
-- route is office/chair (open item A1 still applies). They rank with the other
-- students (20) and are never granted staff/admin powers here.
insert into public.roles (key, label, rank, description, is_system) values
  ('btech', 'B.Tech Student', 20,
   'Course-based B.Tech student; no monthly stipend. Leave/claims are office/chair routed and entered by the office.',
   true),
  ('msc', 'M.Sc. Student', 20,
   'Course-based M.Sc. student; no monthly stipend. Leave/claims are office/chair routed and entered by the office.',
   true)
on conflict (key) do update
  set label = excluded.label,
      rank = excluded.rank,
      description = excluded.description,
      is_system = true;

-- =============================================================================
--  2. TA INCHARGE AND TA DUTIES
-- =============================================================================

-- The professor currently responsible for TA allocation/sign-off. One open
-- assignment at a time; a handover closes the current row and opens the next.
create table if not exists public.ta_incharge_assignments (
  id         uuid primary key default gen_random_uuid(),
  holder_id  uuid not null references public.profiles (id) on delete cascade,
  starts_on  date not null default current_date,
  ends_on    date,
  created_by uuid references public.profiles (id) on delete set null,
  notes      text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint ta_incharge_range check (ends_on is null or ends_on >= starts_on)
);

-- At most one live (open-ended) incharge. A future-dated handover is modelled
-- by setting `ends_on` on the outgoing row and inserting the incoming one.
create unique index if not exists ta_incharge_one_live_idx
  on public.ta_incharge_assignments ((true))
  where ends_on is null;

create index if not exists ta_incharge_holder_idx
  on public.ta_incharge_assignments (holder_id, starts_on desc);

-- One row per allocated duty. `incharge_id` points at the assignment the duty
-- was approved under, not at a profile, so the history survives a handover.
create table if not exists public.ta_duties (
  id          uuid primary key default gen_random_uuid(),
  scholar_id  uuid not null references public.profiles (id) on delete cascade,
  guide_id    uuid references public.profiles (id) on delete set null,
  incharge_id uuid references public.ta_incharge_assignments (id) on delete set null,
  duty_type   text not null default 'semester'
              check (duty_type in ('semester', 'event')),
  title       text not null
              check (char_length(trim(title)) between 3 and 200),
  event_id    uuid references public.events (id) on delete set null,
  starts_on   date not null,
  ends_on     date not null,
  hours       numeric(6, 1) not null default 0 check (hours >= 0),
  status      text not null default 'proposed'
              check (status in ('proposed', 'approved', 'completed', 'cancelled')),
  approved_by uuid references public.profiles (id) on delete set null,
  approved_at timestamptz,
  notes       text,
  created_by  uuid references public.profiles (id) on delete set null,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  constraint ta_duties_range check (ends_on >= starts_on),
  constraint ta_duties_event_link check (duty_type <> 'event' or event_id is not null)
);

create index if not exists ta_duties_scholar_idx
  on public.ta_duties (scholar_id, starts_on desc);
create index if not exists ta_duties_period_idx
  on public.ta_duties (starts_on, ends_on);
create index if not exists ta_duties_status_idx
  on public.ta_duties (status, starts_on desc);
create index if not exists ta_duties_guide_idx
  on public.ta_duties (guide_id);
create index if not exists ta_duties_incharge_idx
  on public.ta_duties (incharge_id);
create index if not exists ta_duties_event_idx
  on public.ta_duties (event_id)
  where event_id is not null;

-- The live assignment is the academic sign-off authority for TA work.
create or replace function app.is_ta_incharge(p_user uuid default null)
returns boolean
language sql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
  select coalesce(
    (
      select true
      from public.ta_incharge_assignments t
      where t.holder_id = coalesce(p_user, auth.uid())
        and t.starts_on <= current_date
        and (t.ends_on is null or t.ends_on >= current_date)
      limit 1
    ),
    false
  );
$$;

comment on function app.is_ta_incharge(uuid) is
  'True when the user holds the live TA incharge assignment.';

-- Office runs TA allocation; the chair shares operational control.
create or replace function app.can_manage_ta()
returns boolean
language sql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
  select app.is_member() and app.has_any(array['office', 'chair']);
$$;

comment on function app.can_manage_ta() is
  'Office/chair may allocate, edit and close TA duties and incharges.';

-- =============================================================================
--  3. FREEZE WINDOWS AND SUBMISSION CYCLES
-- =============================================================================

-- A freeze applies to one module for an individual, a group or the whole org.
-- `scope_id` is polymorphic (profiles.id, prof_groups.id, or NULL for the org),
-- so it deliberately carries no foreign key.
create table if not exists public.freeze_windows (
  id          uuid primary key default gen_random_uuid(),
  scope_type  text not null default 'org'
              check (scope_type in ('individual', 'group', 'org')),
  scope_id    uuid,
  module      text not null
              check (module in ('leave', 'claims', 'reports')),
  starts_at   timestamptz not null default now(),
  ends_at     timestamptz not null,
  grace_until timestamptz,
  frozen_at   timestamptz,
  active      boolean not null default true,
  created_by  uuid references public.profiles (id) on delete set null,
  notes       text,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  constraint freeze_windows_range check (ends_at >= starts_at),
  constraint freeze_windows_grace check (grace_until is null or grace_until >= ends_at),
  constraint freeze_windows_scope check (
    (scope_type = 'org' and scope_id is null)
    or (scope_type in ('individual', 'group') and scope_id is not null)
  )
);

create index if not exists freeze_windows_module_idx
  on public.freeze_windows (module, starts_at, ends_at);
create index if not exists freeze_windows_scope_idx
  on public.freeze_windows (scope_type, scope_id);
create index if not exists freeze_windows_live_idx
  on public.freeze_windows (module, ends_at)
  where active;

-- Yearly contingency-claim submission window. One row per (year, scope); the
-- unique index coalesces the NULL scope so the org-wide row is also unique.
create table if not exists public.claim_cycles (
  id          uuid primary key default gen_random_uuid(),
  year        int not null check (year between 2000 and 2100),
  opens_on    date not null,
  closes_on   date not null,
  grace_until date,
  frozen_at   timestamptz,
  scope_type  text not null default 'org'
              check (scope_type in ('individual', 'group', 'org')),
  scope_id    uuid,
  created_by  uuid references public.profiles (id) on delete set null,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  constraint claim_cycles_range check (closes_on >= opens_on),
  constraint claim_cycles_grace check (grace_until is null or grace_until >= closes_on),
  constraint claim_cycles_scope check (
    (scope_type = 'org' and scope_id is null)
    or (scope_type in ('individual', 'group') and scope_id is not null)
  )
);

create unique index if not exists claim_cycles_unique_idx
  on public.claim_cycles (
    year,
    scope_type,
    coalesce(scope_id, '00000000-0000-0000-0000-000000000000'::uuid)
  );

create index if not exists claim_cycles_year_idx
  on public.claim_cycles (year, opens_on);

-- DC / APC report window. A kind may run more than once a year (e.g. two
-- half-yearly reviews), so (year, kind) is indexed, not unique.
create table if not exists public.review_cycles (
  id          uuid primary key default gen_random_uuid(),
  year        int not null check (year between 2000 and 2100),
  kind        text not null check (kind in ('dc', 'apc')),
  opens_on    date not null,
  closes_on   date not null,
  grace_until date,
  frozen_at   timestamptz,
  created_by  uuid references public.profiles (id) on delete set null,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  constraint review_cycles_range check (closes_on >= opens_on),
  constraint review_cycles_grace check (grace_until is null or grace_until >= closes_on)
);

create index if not exists review_cycles_kind_idx
  on public.review_cycles (kind, year, opens_on);

-- Frozen means: an active window for the module covers the person (org,
-- individual or their group) and either the office froze it explicitly or the
-- grace period has run out. A window that has not started yet never freezes.
create or replace function app.is_frozen(p_module text, p_user uuid default null)
returns boolean
language sql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
  select exists (
    select 1
    from public.freeze_windows w
    where w.module = p_module
      and w.active
      and w.starts_at <= now()
      and (w.frozen_at is not null or now() >= coalesce(w.grace_until, w.ends_at))
      and (
        w.scope_type = 'org'
        or (w.scope_type = 'individual' and w.scope_id = coalesce(p_user, auth.uid()))
        or (
          w.scope_type = 'group'
          and exists (
            select 1
            from public.profiles p
            where p.id = coalesce(p_user, auth.uid())
              and p.group_id = w.scope_id
          )
        )
      )
  );
$$;

comment on function app.is_frozen(text, uuid) is
  'A module is frozen for a person once an active window has passed its grace period or was frozen explicitly.';

-- Claims are open while the applicable cycle is live. If no cycle has been
-- configured for the year the helper stays open, so a fresh deployment does not
-- silently block every claim. A freeze always wins.
create or replace function app.claim_window_open(p_user uuid default null)
returns boolean
language sql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
  with me as (select coalesce(p_user, auth.uid()) as uid)
  select case
    when (select uid from me) is null then false
    when not app.is_member() then false
    when app.is_frozen('claims', (select uid from me)) then false
    else coalesce(
      (
        select current_date
               between c.opens_on and coalesce(c.grace_until, c.closes_on)
        from public.claim_cycles c
        where c.year = extract(year from current_date)::int
          and (
            c.scope_type = 'org'
            or (c.scope_type = 'individual' and c.scope_id = (select uid from me))
            or (
              c.scope_type = 'group'
              and exists (
                select 1
                from public.profiles p
                where p.id = (select uid from me) and p.group_id = c.scope_id
              )
            )
          )
        -- Narrowest scope wins: individual, then group, then org.
        order by (c.scope_type = 'individual') desc,
                 (c.scope_type = 'group') desc
        limit 1
      ),
      true
    )
  end;
$$;

comment on function app.claim_window_open(uuid) is
  'True when the claimant has a live cycle and is not frozen. No configured cycle reads as open.';

-- DC/APC reports follow the office calendar the same way. `p_kind` is
-- validated so an unknown kind cannot read as open.
create or replace function app.review_window_open(p_kind text)
returns boolean
language sql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
  select case
    when p_kind is null or p_kind not in ('dc', 'apc') then false
    when not app.is_member() then false
    when app.is_frozen('reports', auth.uid()) then false
    else coalesce(
      (
        select current_date
               between r.opens_on and coalesce(r.grace_until, r.closes_on)
        from public.review_cycles r
        where r.kind = p_kind
          and r.year = extract(year from current_date)::int
        order by r.opens_on desc
        limit 1
      ),
      true
    )
  end;
$$;

comment on function app.review_window_open(text) is
  'True when a DC/APC cycle is live for the current year and reports are not frozen.';

-- The helpers above are RLS-internal (`app` is not exposed by PostgREST). These
-- public wrappers exist only so a server action can read the same answer for the
-- UI without duplicating the rule in TypeScript. They take no privileged action.
create or replace function public.is_frozen(p_module text, p_user uuid default null)
returns boolean
language sql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
  select app.is_frozen(p_module, coalesce(p_user, auth.uid()));
$$;

create or replace function public.is_ta_incharge(p_user uuid default null)
returns boolean
language sql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
  select app.is_ta_incharge(coalesce(p_user, auth.uid()));
$$;

create or replace function public.can_manage_ta()
returns boolean
language sql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
  select app.can_manage_ta();
$$;

create or replace function public.claim_window_open(p_user uuid default null)
returns boolean
language sql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
  select app.claim_window_open(coalesce(p_user, auth.uid()));
$$;

create or replace function public.review_window_open(p_kind text)
returns boolean
language sql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
  select app.review_window_open(p_kind);
$$;

revoke all on function public.is_frozen(text, uuid) from public, anon;
revoke all on function public.is_ta_incharge(uuid) from public, anon;
revoke all on function public.can_manage_ta() from public, anon;
revoke all on function public.claim_window_open(uuid) from public, anon;
revoke all on function public.review_window_open(text) from public, anon;

grant execute on function public.is_frozen(text, uuid) to authenticated, service_role;
grant execute on function public.is_ta_incharge(uuid) to authenticated, service_role;
grant execute on function public.can_manage_ta() to authenticated, service_role;
grant execute on function public.claim_window_open(uuid) to authenticated, service_role;
grant execute on function public.review_window_open(text) to authenticated, service_role;

-- =============================================================================
--  4. APC / DC REVIEW LINKAGE
-- =============================================================================
-- Nullable, so every existing report stays valid. `review_cycle_id` ties the
-- report to the office window it answers; `committee_id` records which DC/APC
-- reviewed it; `review_outcome` records the committee's disposition.
alter table public.scholar_progress_reports
  add column if not exists review_cycle_id uuid
    references public.review_cycles (id) on delete set null,
  add column if not exists committee_id uuid
    references public.scholar_committees (id) on delete set null,
  add column if not exists review_outcome text
    check (
      review_outcome is null
      or review_outcome in (
        'accepted', 'minor_revision', 'major_revision', 'rejected', 'deferred'
      )
    );

create index if not exists progress_reports_cycle_idx
  on public.scholar_progress_reports (review_cycle_id);
create index if not exists progress_reports_committee_idx
  on public.scholar_progress_reports (committee_id);

-- Existing read/insert/update policies are unchanged: these columns are filled
-- by the guide/office flow that already owns the row.

-- =============================================================================
--  5. CHAT SAFETY
-- =============================================================================
create table if not exists public.chat_reports (
  id          uuid primary key default gen_random_uuid(),
  message_id  uuid not null references public.chat_messages (id) on delete cascade,
  reporter_id uuid not null references public.profiles (id) on delete cascade,
  reason      text not null
              check (char_length(trim(reason)) between 10 and 2000),
  status      text not null default 'open'
              check (status in ('open', 'actioned', 'dismissed')),
  actioned_by uuid references public.profiles (id) on delete set null,
  actioned_at timestamptz,
  action      text,
  created_at  timestamptz not null default now()
);

create index if not exists chat_reports_status_idx
  on public.chat_reports (status, created_at desc);
create index if not exists chat_reports_message_idx
  on public.chat_reports (message_id);
create index if not exists chat_reports_reporter_idx
  on public.chat_reports (reporter_id);

-- =============================================================================
--  6. ROW LEVEL SECURITY, GRANTS AND TRIGGERS
-- =============================================================================

do $$
declare
  t text;
begin
  foreach t in array array[
    'ta_incharge_assignments', 'ta_duties', 'freeze_windows',
    'claim_cycles', 'review_cycles', 'chat_reports'
  ] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('alter table public.%I force row level security', t);
  end loop;
end $$;

grant select, insert, update on public.ta_incharge_assignments to authenticated;
grant select, insert, update on public.ta_duties to authenticated;
grant select, insert, update on public.freeze_windows to authenticated;
grant select, insert, update on public.claim_cycles to authenticated;
grant select, insert, update on public.review_cycles to authenticated;
grant select, insert, update on public.chat_reports to authenticated;

grant all on public.ta_incharge_assignments, public.ta_duties,
              public.freeze_windows, public.claim_cycles,
              public.review_cycles, public.chat_reports
  to service_role;

-- ── TA incharge: the whole centre may see who holds the seat ────────────────
drop policy if exists ta_incharge_read on public.ta_incharge_assignments;
create policy ta_incharge_read on public.ta_incharge_assignments
  for select to authenticated
  using (app.can_access_portal());

drop policy if exists ta_incharge_insert on public.ta_incharge_assignments;
create policy ta_incharge_insert on public.ta_incharge_assignments
  for insert to authenticated
  with check (app.can_manage_ta() and created_by = auth.uid());

drop policy if exists ta_incharge_update on public.ta_incharge_assignments;
create policy ta_incharge_update on public.ta_incharge_assignments
  for update to authenticated
  using (app.can_manage_ta())
  with check (app.can_manage_ta());

-- ── TA duties: scholar, guide, incharge read; office/chair manage ───────────
drop policy if exists ta_duties_read on public.ta_duties;
create policy ta_duties_read on public.ta_duties
  for select to authenticated
  using (
    app.can_access_portal()
    and (
      scholar_id = auth.uid()
      or guide_id = auth.uid()
      or app.is_advisor_of(scholar_id)
      or app.is_ta_incharge(auth.uid())
      or app.has_any(array['office', 'chair'])
    )
  );

drop policy if exists ta_duties_insert on public.ta_duties;
create policy ta_duties_insert on public.ta_duties
  for insert to authenticated
  with check (
    app.can_manage_ta()
    and created_by = auth.uid()
    and status = 'proposed'
  );

drop policy if exists ta_duties_update on public.ta_duties;
create policy ta_duties_update on public.ta_duties
  for update to authenticated
  using (app.can_manage_ta())
  with check (app.can_manage_ta());

-- The active TA incharge signs off the duties allocated to them. The policy is
-- deliberately narrower than the office/chair policy: only the duty's own
-- incharge assignment, and only a proposed duty, can move.
drop policy if exists ta_duties_incharge_update on public.ta_duties;
create policy ta_duties_incharge_update on public.ta_duties
  for update to authenticated
  using (
    status = 'proposed'
    and exists (
      select 1
      from public.ta_incharge_assignments a
      where a.id = ta_duties.incharge_id
        and a.holder_id = auth.uid()
        and a.starts_on <= current_date
        and (a.ends_on is null or a.ends_on >= current_date)
    )
  )
  with check (
    status in ('approved', 'cancelled')
    and approved_by = auth.uid()
    and exists (
      select 1
      from public.ta_incharge_assignments a
      where a.id = ta_duties.incharge_id
        and a.holder_id = auth.uid()
        and a.starts_on <= current_date
        and (a.ends_on is null or a.ends_on >= current_date)
    )
  );

-- The incharge may change the sign-off fields, not the scholar, guide, period
-- or load. Office/chair keep full control.
create or replace function app.guard_ta_duty_update()
returns trigger
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
begin
  if auth.uid() is null or app.can_manage_ta() then
    return new;
  end if;

  if exists (
    select 1
    from public.ta_incharge_assignments a
    where a.id = old.incharge_id
      and a.holder_id = auth.uid()
  ) then
    if new.scholar_id is distinct from old.scholar_id
       or new.guide_id is distinct from old.guide_id
       or new.incharge_id is distinct from old.incharge_id
       or new.duty_type is distinct from old.duty_type
       or new.title is distinct from old.title
       or new.event_id is distinct from old.event_id
       or new.starts_on is distinct from old.starts_on
       or new.ends_on is distinct from old.ends_on
       or new.hours is distinct from old.hours then
      raise exception 'The TA incharge may only record a sign-off'
        using errcode = '42501';
    end if;
  end if;

  return new;
end;
$$;

drop trigger if exists ta_duties_guard on public.ta_duties;
create trigger ta_duties_guard
  before update on public.ta_duties
  for each row execute function app.guard_ta_duty_update();

-- ── Freeze windows: members read the windows that apply to them ────────────
drop policy if exists freeze_windows_read on public.freeze_windows;
create policy freeze_windows_read on public.freeze_windows
  for select to authenticated
  using (
    app.can_access_portal()
    and (
      app.has_any(array['office', 'chair'])
      or scope_type = 'org'
      or (scope_type = 'individual' and scope_id = auth.uid())
      or (
        scope_type = 'group'
        and exists (
          select 1
          from public.profiles p
          where p.id = auth.uid()
            and p.group_id = freeze_windows.scope_id
        )
      )
    )
  );

drop policy if exists freeze_windows_insert on public.freeze_windows;
create policy freeze_windows_insert on public.freeze_windows
  for insert to authenticated
  with check (
    app.is_member()
    and app.has_any(array['office', 'chair'])
    and created_by = auth.uid()
  );

drop policy if exists freeze_windows_update on public.freeze_windows;
create policy freeze_windows_update on public.freeze_windows
  for update to authenticated
  using (app.is_member() and app.has_any(array['office', 'chair']))
  with check (app.is_member() and app.has_any(array['office', 'chair']));

-- ── Claim cycles ────────────────────────────────────────────────────────────
drop policy if exists claim_cycles_read on public.claim_cycles;
create policy claim_cycles_read on public.claim_cycles
  for select to authenticated
  using (app.can_access_portal());

drop policy if exists claim_cycles_insert on public.claim_cycles;
create policy claim_cycles_insert on public.claim_cycles
  for insert to authenticated
  with check (
    app.is_member()
    and app.has_any(array['office', 'chair'])
    and created_by = auth.uid()
  );

drop policy if exists claim_cycles_update on public.claim_cycles;
create policy claim_cycles_update on public.claim_cycles
  for update to authenticated
  using (app.is_member() and app.has_any(array['office', 'chair']))
  with check (app.is_member() and app.has_any(array['office', 'chair']));

-- ── Review cycles (DC / APC) ────────────────────────────────────────────────
drop policy if exists review_cycles_read on public.review_cycles;
create policy review_cycles_read on public.review_cycles
  for select to authenticated
  using (app.can_access_portal());

drop policy if exists review_cycles_insert on public.review_cycles;
create policy review_cycles_insert on public.review_cycles
  for insert to authenticated
  with check (
    app.is_member()
    and app.has_any(array['office', 'chair'])
    and created_by = auth.uid()
  );

drop policy if exists review_cycles_update on public.review_cycles;
create policy review_cycles_update on public.review_cycles
  for update to authenticated
  using (app.is_member() and app.has_any(array['office', 'chair']))
  with check (app.is_member() and app.has_any(array['office', 'chair']));

-- ── Chat reports: reporter writes/reads own; office/chair moderate ─────────
-- No DELETE policy and no DELETE grant: a report is evidence and stays.
drop policy if exists chat_reports_read on public.chat_reports;
create policy chat_reports_read on public.chat_reports
  for select to authenticated
  using (
    reporter_id = auth.uid()
    or app.has_any(array['office', 'chair'])
  );

drop policy if exists chat_reports_insert on public.chat_reports;
create policy chat_reports_insert on public.chat_reports
  for insert to authenticated
  with check (
    app.is_member()
    and reporter_id = auth.uid()
    and status = 'open'
    and actioned_by is null
    and actioned_at is null
    and exists (
      select 1
      from public.chat_messages m
      where m.id = chat_reports.message_id
        and app.can_view_chat_channel(m.channel_id)
    )
  );

drop policy if exists chat_reports_update on public.chat_reports;
create policy chat_reports_update on public.chat_reports
  for update to authenticated
  using (app.has_any(array['office', 'chair']))
  with check (
    app.has_any(array['office', 'chair'])
    and status in ('open', 'actioned', 'dismissed')
    -- A moderation decision must record who made it and when.
    and (
      status = 'open'
      or (actioned_by = auth.uid() and actioned_at is not null)
    )
  );

-- ── updated_at triggers (only tables that carry the column) ────────────────
drop trigger if exists ta_incharge_assignments_updated_at on public.ta_incharge_assignments;
create trigger ta_incharge_assignments_updated_at
  before update on public.ta_incharge_assignments
  for each row execute function app.set_updated_at();

drop trigger if exists ta_duties_updated_at on public.ta_duties;
create trigger ta_duties_updated_at
  before update on public.ta_duties
  for each row execute function app.set_updated_at();

drop trigger if exists freeze_windows_updated_at on public.freeze_windows;
create trigger freeze_windows_updated_at
  before update on public.freeze_windows
  for each row execute function app.set_updated_at();

drop trigger if exists claim_cycles_updated_at on public.claim_cycles;
create trigger claim_cycles_updated_at
  before update on public.claim_cycles
  for each row execute function app.set_updated_at();

drop trigger if exists review_cycles_updated_at on public.review_cycles;
create trigger review_cycles_updated_at
  before update on public.review_cycles
  for each row execute function app.set_updated_at();
