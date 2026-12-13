-- =============================================================================
--  CQST Portal - 0045_multi_org.sql
--
--  Multi-organisation foundation. This migration is intentionally additive and
--  forward-only:
--
--    1. `org_units`            schools / centres / institute rows.
--    2. `org_memberships`      person <-> org, one primary org per person.
--    3. `org_role_seats`       office/chair seats, one live holder per (org, role).
--    4. `org_id` on the data tables, backfilled to the single seeded org (CQST).
--    5. `app.*` org helpers used by RLS and by future server actions.
--    6. A seat-transfer function that only touches seats and the audit ledger.
--    7. Org predicates on the core policies, plus the 0044 tables when present.
--
--  Deliberate limits:
--    * Only CQST is seeded. No school/centre rows, no mail addresses, no
--      mailbox/account provisioning. `office_email` / `chair_email` stay NULL.
--    * `super_admin` is platform-global: its profile keeps `org_id IS NULL`, it
--      gets no membership row, and it is not placed in an org data queue.
--    * CQST office/chair authority falls back to the legacy global `office` /
--      `chair` roles until real seats are assigned through
--      `public.transfer_org_seat()`. That bridge is documented in
--      `docs/MULTI_ORG_SCHEMA.md` and must be retired when a second org is
--      activated.
--
--  Forward-only and idempotent where possible (`if not exists`,
--  `create or replace`, `drop policy if exists` + `create policy`, and a
--  `to_regclass` loop so tables that do not exist yet are skipped).
-- =============================================================================

set search_path = public, extensions, pg_temp;

-- =============================================================================
--  1. ORGANISATION UNITS
-- =============================================================================

create table if not exists public.org_units (
  id           uuid primary key default gen_random_uuid(),
  code         citext not null unique,
  name         text not null,
  kind         text not null
               check (kind in ('school', 'centre', 'institute')),
  parent_id    uuid references public.org_units (id) on delete restrict,
  logo_path    text,
  office_email citext,
  chair_email  citext,
  active       boolean not null default true,
  timezone     text not null default 'Asia/Kolkata',
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  constraint org_units_code_shape check (
    code ~ '^[A-Za-z0-9][A-Za-z0-9_-]{1,23}$'
  ),
  constraint org_units_name_len check (char_length(trim(name)) between 2 and 160),
  constraint org_units_no_self_parent check (parent_id is null or parent_id <> id)
);

comment on table public.org_units is
  'IIT Mandi schools, centres and the institute. CQST is an independent centre; schools and centres are peers.';
comment on column public.org_units.office_email is
  'Functional office mailbox for the unit. NULL until a mailbox is explicitly created; this migration creates none.';
comment on column public.org_units.chair_email is
  'Functional chair mailbox for the unit. NULL until a mailbox is explicitly created; this migration creates none.';
comment on column public.org_units.timezone is
  'Display/calendar timezone for the unit. Not a substitute for the session timezone.';

create index if not exists org_units_parent_idx on public.org_units (parent_id);
create index if not exists org_units_kind_idx on public.org_units (kind, active);
create index if not exists org_units_active_idx on public.org_units (active);

drop trigger if exists org_units_updated_at on public.org_units;
create trigger org_units_updated_at
  before update on public.org_units
  for each row execute function app.set_updated_at();

-- Seed CQST only. No other org rows and no mail addresses.
insert into public.org_units (code, name, kind, timezone, active)
values (
  'CQST',
  'Centre for Quantum Science and Technologies',
  'centre',
  'Asia/Kolkata',
  true
)
on conflict (code) do update
  set name = excluded.name,
      kind = excluded.kind,
      timezone = excluded.timezone,
      active = true,
      updated_at = now();

-- =============================================================================
--  2. MEMBERSHIPS
-- =============================================================================

create table if not exists public.org_memberships (
  id             uuid primary key default gen_random_uuid(),
  org_id         uuid not null references public.org_units (id) on delete cascade,
  user_id        uuid not null references public.profiles (id) on delete cascade,
  member_type    text not null
                 check (member_type in ('faculty', 'staff', 'scholar', 'project_staff', 'intern')),
  is_primary     boolean not null default false,
  status         text not null default 'active'
                 check (status in ('active', 'inactive', 'alumni', 'suspended')),
  effective_from date not null default current_date,
  effective_to   date,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  constraint org_memberships_dates check (
    effective_to is null or effective_to >= effective_from
  )
);

comment on table public.org_memberships is
  'Person-to-organisation membership. Membership is the authority for org scoping; profiles.org_id is only the home/default org.';
comment on column public.org_memberships.effective_to is
  'Last day of membership, inclusive. NULL means open-ended.';
comment on column public.org_memberships.is_primary is
  'The default org for a person. At most one live primary membership per user is enforced by a partial unique index.';

create index if not exists org_memberships_org_idx
  on public.org_memberships (org_id, status);
create index if not exists org_memberships_user_idx
  on public.org_memberships (user_id, status);
create index if not exists org_memberships_primary_idx
  on public.org_memberships (user_id)
  where is_primary and effective_to is null;

-- One active membership per (org, user); inactive history is kept.
create unique index if not exists org_memberships_one_active_idx
  on public.org_memberships (org_id, user_id)
  where status = 'active';

-- One live primary membership per user. A primary row that has ended does not
-- block the next primary row.
create unique index if not exists org_memberships_one_primary_idx
  on public.org_memberships (user_id)
  where is_primary and status = 'active' and effective_to is null;

drop trigger if exists org_memberships_updated_at on public.org_memberships;
create trigger org_memberships_updated_at
  before update on public.org_memberships
  for each row execute function app.set_updated_at();

-- =============================================================================
--  3. OFFICE / CHAIR SEATS
-- =============================================================================
-- `ends_on` is EXCLUSIVE: it is the first day the holder no longer holds the
-- seat. A row with ends_on = starts_on is a zero-length historical row (used
-- when a future-dated seat is replaced). This makes `daterange(starts_on,
-- ends_on, '[)')` the natural key for the overlap constraint.
create table if not exists public.org_role_seats (
  id         uuid primary key default gen_random_uuid(),
  org_id     uuid not null references public.org_units (id) on delete cascade,
  role_key   text not null check (role_key in ('office', 'chair')),
  holder_id  uuid references public.profiles (id) on delete set null,
  starts_on  date not null default current_date,
  ends_on    date,
  created_by uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint org_role_seats_dates check (ends_on is null or ends_on >= starts_on)
);

comment on table public.org_role_seats is
  'Dated office/chair seats. Exactly one live holder per (org_id, role_key) is enforced by the exclusion constraint plus the one-open-seat unique index.';
comment on column public.org_role_seats.holder_id is
  'Seat holder. Becomes NULL if the auth user is deleted; the office appoints a successor through transfer_org_seat().';
comment on column public.org_role_seats.ends_on is
  'Exclusive end date: the first day the holder no longer holds the seat. NULL means open-ended.';

create index if not exists org_role_seats_org_idx
  on public.org_role_seats (org_id, role_key, starts_on desc);
create index if not exists org_role_seats_holder_idx
  on public.org_role_seats (holder_id, role_key);

-- At most one open-ended seat per (org, role). A future transfer either closes
-- this row or is handled by `public.transfer_org_seat()` in one transaction.
create unique index if not exists org_role_seats_one_open_idx
  on public.org_role_seats (org_id, role_key)
  where ends_on is null;

-- No two tenures for the same seat may overlap, including future-dated rows.
alter table public.org_role_seats
  drop constraint if exists org_role_seats_no_overlap;

alter table public.org_role_seats
  add constraint org_role_seats_no_overlap
  exclude using gist (
    org_id with =,
    role_key with =,
    daterange(starts_on, ends_on, '[)') with &&
  );

drop trigger if exists org_role_seats_updated_at on public.org_role_seats;
create trigger org_role_seats_updated_at
  before update on public.org_role_seats
  for each row execute function app.set_updated_at();

-- =============================================================================
--  4. ORG HELPERS
-- =============================================================================
-- Every helper is SECURITY DEFINER with a pinned search_path, so a policy can
-- read memberships/seats without re-entering that table's policies.
-- `app` is not exposed by PostgREST; only the server can call these.

-- The single org used when a person has no membership row yet. CQST is the only
-- row seeded by this migration.
create or replace function app.default_org_id()
returns uuid
language sql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
  select o.id
  from public.org_units o
  where o.code = 'CQST'
  limit 1;
$$;

comment on function app.default_org_id() is
  'Legacy/fallback org (CQST). Used only when a person has no membership rows at all.';

-- `profiles.org_id` must exist before `app.active_org_id()` reads it. The
-- backfill/index/FK block below adds the constraint and default, but the column
-- itself is created here so the helper can be defined in dependency order.
alter table public.profiles add column if not exists org_id uuid;

-- The org a new row should belong to. A person with memberships gets their
-- primary active membership, else the oldest active membership. A person with
-- no membership rows at all falls back to their profile home org, then CQST.
-- A `super_admin` with no membership is platform-global and gets NULL.
create or replace function app.active_org_id()
returns uuid
language sql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
  select case
    when auth.uid() is null then null

    when exists (
      select 1 from public.org_memberships m where m.user_id = auth.uid()
    ) then (
      select m.org_id
      from public.org_memberships m
      where m.user_id = auth.uid()
        and m.status = 'active'
        and m.effective_from <= current_date
        and (m.effective_to is null or m.effective_to >= current_date)
      order by m.is_primary desc, m.effective_from desc, m.created_at asc
      limit 1
    )

    when exists (
      select 1
      from public.user_roles ur
      where ur.user_id = auth.uid()
        and ur.role_key = 'super_admin'
        and (ur.expires_at is null or ur.expires_at > now())
    ) then null

    else coalesce(
      (select p.org_id from public.profiles p where p.id = auth.uid()),
      app.default_org_id()
    )
  end;
$$;

comment on function app.active_org_id() is
  'Default org for new rows. NULL for a platform super_admin with no membership.';

-- All orgs a person belongs to. Active memberships only; a person with no
-- membership rows at all falls back to their profile home org, then CQST.
create or replace function app.my_org_ids()
returns uuid[]
language sql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
  select case
    when auth.uid() is null then '{}'::uuid[]

    when exists (
      select 1 from public.org_memberships m where m.user_id = auth.uid()
    ) then coalesce(
      (
        select array_agg(distinct m.org_id)
        from public.org_memberships m
        where m.user_id = auth.uid()
          and m.status = 'active'
          and m.effective_from <= current_date
          and (m.effective_to is null or m.effective_to >= current_date)
      ),
      '{}'::uuid[]
    )

    when exists (
      select 1
      from public.user_roles ur
      where ur.user_id = auth.uid()
        and ur.role_key = 'super_admin'
        and (ur.expires_at is null or ur.expires_at > now())
    ) then '{}'::uuid[]

    else coalesce(
      (
        select array[p.org_id]
        from public.profiles p
        where p.id = auth.uid() and p.org_id is not null
      ),
      case
        when app.default_org_id() is not null then array[app.default_org_id()]
        else '{}'::uuid[]
      end
    )
  end;
$$;

comment on function app.my_org_ids() is
  'Active org memberships for the caller. Empty for a platform super_admin.';

-- Membership for scoping reads. `alumni` still reads the org's published
-- material; office/chair seats require an `active` membership (see below).
create or replace function app.is_org_member(p_org uuid)
returns boolean
language sql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
  select p_org is not null
     and auth.uid() is not null
     and (
       exists (
         select 1
         from public.org_memberships m
         where m.org_id = p_org
           and m.user_id = auth.uid()
           and m.status in ('active', 'alumni')
           and m.effective_from <= current_date
           and (m.effective_to is null or m.effective_to >= current_date)
       )
       or (
         -- Only a person with no membership rows at all gets the legacy
         -- fallback. A removed person (inactive rows) does not.
         not exists (
           select 1
           from public.org_memberships m2
           where m2.user_id = auth.uid()
         )
         and not exists (
           select 1
           from public.user_roles ur
           where ur.user_id = auth.uid()
             and ur.role_key = 'super_admin'
             and (ur.expires_at is null or ur.expires_at > now())
         )
         and (
           p_org = (select p.org_id from public.profiles p where p.id = auth.uid())
           or p_org = app.default_org_id()
         )
       )
     );
$$;

comment on function app.is_org_member(uuid) is
  'True when the caller is an active/alumni member of the org, with a legacy fallback only for people with no membership rows.';

-- A live seat holder. Requires an active membership and a tenure covering today.
create or replace function app.has_org_role(p_org uuid, p_role text)
returns boolean
language sql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
  select p_org is not null
     and p_role in ('office', 'chair')
     and exists (
       select 1
       from public.org_memberships m
       where m.org_id = p_org
         and m.user_id = auth.uid()
         and m.status = 'active'
         and m.effective_from <= current_date
         and (m.effective_to is null or m.effective_to >= current_date)
     )
     and exists (
       select 1
       from public.org_role_seats s
       where s.org_id = p_org
         and s.role_key = p_role
         and s.holder_id = auth.uid()
         and s.starts_on <= current_date
         and (s.ends_on is null or s.ends_on > current_date)
     );
$$;

comment on function app.has_org_role(uuid, text) is
  'True when the caller holds a live office/chair seat in the org.';

-- Transitional bridge: until a seat is assigned, the legacy global office/chair
-- role is honoured for the caller's active org. Once a live seat exists for the
-- org+role, the seat is authoritative and the global role no longer grants it:
-- a transfer therefore really does move authority, without editing user_roles.
-- Retire the fallback when a second org is activated.
create or replace function app.is_org_office(p_org uuid)
returns boolean
language sql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
  select app.has_org_role(p_org, 'office')
      or (
        not exists (
          select 1
          from public.org_role_seats s
          where s.org_id = p_org
            and s.role_key = 'office'
            and s.starts_on <= current_date
            and (s.ends_on is null or s.ends_on > current_date)
        )
        and app.is_member()
        and p_org = app.active_org_id()
        and app.has_role('office')
      );
$$;

comment on function app.is_org_office(uuid) is
  'True for a live office seat holder, or (transitionally, only when no seat exists) a global office role in the active org.';

create or replace function app.is_org_chair(p_org uuid)
returns boolean
language sql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
  select app.has_org_role(p_org, 'chair')
      or (
        not exists (
          select 1
          from public.org_role_seats s
          where s.org_id = p_org
            and s.role_key = 'chair'
            and s.starts_on <= current_date
            and (s.ends_on is null or s.ends_on > current_date)
        )
        and app.is_member()
        and p_org = app.active_org_id()
        and app.has_role('chair')
      );
$$;

comment on function app.is_org_chair(uuid) is
  'True for a live chair seat holder, or (transitionally, only when no seat exists) a global chair role in the active org.';

-- Mailbox readers. These return the configured functional mailbox only. They
-- never fall back to a person's profile email: no mailbox is created here.
create or replace function app.org_office_email(p_org uuid)
returns citext
language sql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
  select o.office_email from public.org_units o where o.id = p_org;
$$;

comment on function app.org_office_email(uuid) is
  'Configured office mailbox for the org, or NULL. Never a personal email address.';

create or replace function app.org_chair_email(p_org uuid)
returns citext
language sql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
  select o.chair_email from public.org_units o where o.id = p_org;
$$;

comment on function app.org_chair_email(uuid) is
  'Configured chair mailbox for the org, or NULL. Never a personal email address.';

revoke all on function app.default_org_id() from public, anon;
revoke all on function app.active_org_id() from public, anon;
revoke all on function app.my_org_ids() from public, anon;
revoke all on function app.is_org_member(uuid) from public, anon;
revoke all on function app.has_org_role(uuid, text) from public, anon;
revoke all on function app.is_org_office(uuid) from public, anon;
revoke all on function app.is_org_chair(uuid) from public, anon;
revoke all on function app.org_office_email(uuid) from public, anon;
revoke all on function app.org_chair_email(uuid) from public, anon;

grant execute on function app.default_org_id() to authenticated, service_role;
grant execute on function app.active_org_id() to authenticated, service_role;
grant execute on function app.my_org_ids() to authenticated, service_role;
grant execute on function app.is_org_member(uuid) to authenticated, service_role;
grant execute on function app.has_org_role(uuid, text) to authenticated, service_role;
grant execute on function app.is_org_office(uuid) to authenticated, service_role;
grant execute on function app.is_org_chair(uuid) to authenticated, service_role;
grant execute on function app.org_office_email(uuid) to authenticated, service_role;
grant execute on function app.org_chair_email(uuid) to authenticated, service_role;

-- =============================================================================
--  5. ORG_ID ON EXISTING TABLES
-- =============================================================================

-- A regular user may never move a row between orgs. Office/chair may correct a
-- row; the service role (no auth.uid) is unrestricted. This is deliberately a
-- separate trigger so it covers every table without touching each column guard.
create or replace function app.guard_org_id()
returns trigger
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
begin
  if auth.uid() is null then
    return new;
  end if;

  if new.org_id is distinct from old.org_id
     and not app.has_any(array['super_admin', 'chair', 'office'])
  then
    raise exception 'org_id is immutable for a regular member'
      using errcode = '42501';
  end if;

  return new;
end;
$$;

comment on function app.guard_org_id() is
  'BEFORE UPDATE guard: only staff/super_admin may move a row between orgs.';

do $$
declare
  t       text;
  v_table regclass;
  v_org   uuid;
begin
  select id into v_org from public.org_units where code = 'CQST' limit 1;

  if v_org is null then
    raise exception 'CQST org row is missing; cannot backfill org_id';
  end if;

  foreach t in array array[
    'profiles',
    'onboarding_applications',
    'leave_requests',
    'claims',
    'hall_bookings',
    'announcements',
    'workspace_tasks',
    'resources',
    'tickets',
    'office_requests',
    'audit_log',
    -- 0044 tables, when present.
    'ta_duties',
    'ta_incharge_assignments',
    'freeze_windows',
    'claim_cycles',
    'review_cycles',
    'chat_reports'
  ] loop
    v_table := to_regclass(format('public.%I', t));
    continue when v_table is null;

    execute format('alter table %s add column if not exists org_id uuid', v_table);

    -- Data rows fall back to CQST when a service-role action inserts without an
    -- authenticated user (the public onboarding form does this). Profiles use
    -- the same fallback for now so a service-role-created account is never
    -- inserted with a NULL org and locked out; the approval/onboarding code
    -- overwrites it with the application's org when multi-org goes live.
    execute format(
      'alter table %s alter column org_id set default coalesce(app.active_org_id(), app.default_org_id())',
      v_table
    );

    if not exists (
      select 1
      from pg_constraint c
      where c.conrelid = v_table::oid
        and c.conname = t || '_org_id_fkey'
    ) then
      execute format(
        'alter table %s add constraint %I foreign key (org_id) references public.org_units (id) on delete restrict',
        v_table,
        t || '_org_id_fkey'
      );
    end if;

    execute format(
      'create index if not exists %I on %s (org_id)',
      t || '_org_id_idx',
      v_table
    );

    execute format('update %s set org_id = $1 where org_id is null', v_table)
      using v_org;

    execute format('drop trigger if exists %I on %s', t || '_org_guard', v_table);
    execute format(
      'create trigger %I before update on %s for each row execute function app.guard_org_id()',
      t || '_org_guard',
      v_table
    );
  end loop;
end $$;

-- A platform super_admin stays outside the org plane: profile home org NULL.
update public.profiles p
   set org_id = null
 where p.org_id is not null
   and exists (
     select 1
     from public.user_roles ur
     where ur.user_id = p.id
       and ur.role_key = 'super_admin'
       and (ur.expires_at is null or ur.expires_at > now())
   );

-- =============================================================================
--  6. BACKFILL MEMBERSHIPS (CQST ONLY)
-- =============================================================================
-- Existing people need a membership row or the new org predicates would lock
-- them out. This is data migration, not an org seed: no other org row and no
-- mailbox is created. The type is derived from the person's current roles.
insert into public.org_memberships (
  org_id, user_id, member_type, is_primary, status, effective_from
)
select
  o.id,
  p.id,
  case
    when exists (
      select 1 from public.user_roles ur
      where ur.user_id = p.id
        and ur.role_key in ('prof', 'chair')
        and (ur.expires_at is null or ur.expires_at > now())
    ) then 'faculty'
    when exists (
      select 1 from public.user_roles ur
      where ur.user_id = p.id
        and ur.role_key = 'office'
        and (ur.expires_at is null or ur.expires_at > now())
    ) then 'staff'
    when exists (
      select 1 from public.user_roles ur
      where ur.user_id = p.id
        and ur.role_key = 'project_staff'
        and (ur.expires_at is null or ur.expires_at > now())
    ) then 'project_staff'
    when exists (
      select 1 from public.user_roles ur
      where ur.user_id = p.id
        and ur.role_key in (
          'phd', 'iphd', 'joint_phd', 'mtech', 'mtech_coursework',
          'btech', 'msc', 'postdoc'
        )
        and (ur.expires_at is null or ur.expires_at > now())
    ) then 'scholar'
    else 'staff'
  end,
  not exists (
    select 1
    from public.org_memberships m
    where m.user_id = p.id
      and m.is_primary
      and m.status = 'active'
      and m.effective_to is null
  ),
  case
    when p.status in ('suspended', 'blocked') then 'suspended'
    when p.status = 'alumni' then 'alumni'
    else 'active'
  end,
  current_date
from public.profiles p
join public.org_units o on o.code = 'CQST'
where not exists (
  select 1
  from public.user_roles ur
  where ur.user_id = p.id
    and ur.role_key = 'super_admin'
    and (ur.expires_at is null or ur.expires_at > now())
)
and not exists (
  select 1
  from public.org_memberships m
  where m.org_id = o.id
    and m.user_id = p.id
    and m.status = 'active'
);

-- Bootstrap the existing CQST chair/office into the first seat. This is a data
-- conversion, not a new account: the account, password, MFA and current email
-- stay exactly as they are. If more than one legacy holder exists, the earliest
-- grant becomes the seat holder; the office can move the seat later through
-- public.transfer_org_seat() without touching accounts.
insert into public.org_role_seats (org_id, role_key, holder_id, starts_on, created_by)
select o.id, 'chair', holder.user_id, current_date, holder.granted_by
from public.org_units o
join lateral (
  select ur.user_id, ur.granted_by
  from public.user_roles ur
  where ur.role_key = 'chair'
    and (ur.expires_at is null or ur.expires_at > now())
  order by ur.granted_at asc nulls last
  limit 1
) holder on true
where o.code = 'CQST'
on conflict do nothing;

insert into public.org_role_seats (org_id, role_key, holder_id, starts_on, created_by)
select o.id, 'office', holder.user_id, current_date, holder.granted_by
from public.org_units o
join lateral (
  select ur.user_id, ur.granted_by
  from public.user_roles ur
  where ur.role_key = 'office'
    and (ur.expires_at is null or ur.expires_at > now())
  order by ur.granted_at asc nulls last
  limit 1
) holder on true
where o.code = 'CQST'
on conflict do nothing;

-- =============================================================================
--  7. RLS ON THE NEW TABLES
-- =============================================================================

alter table public.org_units       enable row level security;
alter table public.org_memberships enable row level security;
alter table public.org_role_seats  enable row level security;

alter table public.org_units       force row level security;
alter table public.org_memberships force row level security;
alter table public.org_role_seats  force row level security;

grant select, insert, update, delete on public.org_units to authenticated;
grant select, insert, update, delete on public.org_memberships to authenticated;
grant select on public.org_role_seats to authenticated;

grant all on public.org_units, public.org_memberships, public.org_role_seats
  to service_role;

revoke all on public.org_units, public.org_memberships, public.org_role_seats
  from anon;

-- Unit directory: every signed-in member sees active units; office/chair also
-- see their own inactive unit; super_admin sees all.
drop policy if exists org_units_select on public.org_units;
create policy org_units_select on public.org_units
  for select to authenticated
  using (
    app.can_access_portal()
    and (
      active
      or app.has_role('super_admin')
      or app.is_org_office(id)
      or app.is_org_chair(id)
    )
  );

-- Org creation/retirement is platform-level.
drop policy if exists org_units_write on public.org_units;
create policy org_units_write on public.org_units
  for all to authenticated
  using (app.is_member() and app.has_role('super_admin'))
  with check (app.is_member() and app.has_role('super_admin'));

drop policy if exists org_memberships_select on public.org_memberships;
create policy org_memberships_select on public.org_memberships
  for select to authenticated
  using (
    app.can_access_portal()
    and (
      user_id = auth.uid()
      or app.has_role('super_admin')
      or app.is_org_office(org_id)
      or app.is_org_chair(org_id)
    )
  );

drop policy if exists org_memberships_insert on public.org_memberships;
create policy org_memberships_insert on public.org_memberships
  for insert to authenticated
  with check (
    app.is_member()
    and (
      app.has_role('super_admin')
      or app.is_org_office(org_id)
      or app.is_org_chair(org_id)
    )
  );

drop policy if exists org_memberships_update on public.org_memberships;
create policy org_memberships_update on public.org_memberships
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

drop policy if exists org_memberships_delete on public.org_memberships;
create policy org_memberships_delete on public.org_memberships
  for delete to authenticated
  using (
    app.is_member()
    and (
      app.has_role('super_admin')
      or app.is_org_office(org_id)
      or app.is_org_chair(org_id)
    )
  );

-- Seats are readable to the org (and platform admin). Writes go through
-- public.transfer_org_seat() so a transfer always ends the old tenure and is
-- audited; direct seat writes are not granted to `authenticated`.
drop policy if exists org_role_seats_select on public.org_role_seats;
create policy org_role_seats_select on public.org_role_seats
  for select to authenticated
  using (
    app.can_access_portal()
    and (
      app.has_role('super_admin')
      or app.is_org_member(org_id)
    )
  );

-- =============================================================================
--  8. SEAT TRANSFER
-- =============================================================================

create or replace function public.transfer_org_seat(
  p_org          uuid,
  p_role         text,
  p_holder       uuid,
  p_effective_on date default current_date,
  p_reason       text default null
)
returns uuid
language plpgsql
volatile
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_uid        uuid := auth.uid();
  v_actor_role text;
  v_seat       public.org_role_seats%rowtype;
  v_new_id     uuid;
  v_before     jsonb;
begin
  if v_uid is null then
    raise exception 'Not authenticated' using errcode = '28000';
  end if;

  if not app.is_member() then
    raise exception 'Forbidden' using errcode = '42501';
  end if;

  if p_org is null or p_role is null or p_role not in ('office', 'chair') then
    raise exception 'A valid org and office/chair role are required'
      using errcode = '22023';
  end if;

  if p_effective_on is null then
    raise exception 'An effective date is required' using errcode = '22023';
  end if;

  if p_holder is null then
    raise exception 'A holder is required' using errcode = '22023';
  end if;

  if p_role = 'chair' then
    if not (app.has_role('super_admin') or app.is_org_chair(p_org)) then
      raise exception 'Only the chair or a platform super_admin may transfer the chair seat'
        using errcode = '42501';
    end if;
  else
    if not (
      app.has_role('super_admin')
      or app.is_org_office(p_org)
      or app.is_org_chair(p_org)
    ) then
      raise exception 'Only office/chair or a platform super_admin may transfer the office seat'
        using errcode = '42501';
    end if;
  end if;

  if not exists (
    select 1
    from public.profiles p
    where p.id = p_holder
      and p.status = 'active'
  ) then
    raise exception 'The new holder must have an active profile'
      using errcode = '22023';
  end if;

  if not exists (
    select 1
    from public.org_memberships m
    where m.org_id = p_org
      and m.user_id = p_holder
      and m.status = 'active'
      and m.effective_from <= p_effective_on
      and (m.effective_to is null or m.effective_to >= p_effective_on)
  ) then
    raise exception 'The new holder must be an active member of the org'
      using errcode = '22023';
  end if;

  -- Freeze the actor's role before the seat changes.
  v_actor_role := case
    when app.has_role('super_admin') then 'super_admin'
    when app.is_org_chair(p_org) then 'chair'
    else 'office'
  end;

  -- Close every seat that overlaps the effective date, plus any future seat.
  -- A future-dated seat is collapsed to a zero-length historical row; an
  -- elapsed tenure ends on the effective date (exclusive). A seat that already
  -- ended on or before the effective date is left untouched.
  for v_seat in
    select *
    from public.org_role_seats s
    where s.org_id = p_org
      and s.role_key = p_role
      and (s.ends_on is null or s.ends_on > p_effective_on)
    for update
  loop
    if v_seat.holder_id = p_holder
       and v_seat.starts_on <= p_effective_on
       and (v_seat.ends_on is null or v_seat.ends_on > p_effective_on) then
      return v_seat.id;
    end if;

    v_before := jsonb_build_object(
      'holder_id', v_seat.holder_id,
      'starts_on', v_seat.starts_on,
      'ends_on', v_seat.ends_on
    );

    if v_seat.starts_on >= p_effective_on then
      update public.org_role_seats
         set ends_on = v_seat.starts_on,
             updated_at = now()
       where id = v_seat.id;
    else
      update public.org_role_seats
         set ends_on = p_effective_on,
             updated_at = now()
       where id = v_seat.id;
    end if;
  end loop;

  insert into public.org_role_seats (
    org_id, role_key, holder_id, starts_on, created_by
  ) values (
    p_org, p_role, p_holder, p_effective_on, v_uid
  )
  returning id into v_new_id;

  insert into public.audit_log (
    actor_id, actor_role, action, entity_type, entity_id,
    before, after, org_id
  ) values (
    v_uid,
    v_actor_role,
    'org.seat.transfer',
    'org_role_seat',
    v_new_id::text,
    v_before,
    jsonb_build_object(
      'org_id', p_org,
      'role_key', p_role,
      'holder_id', p_holder,
      'starts_on', p_effective_on,
      'reason', nullif(btrim(coalesce(p_reason, '')), '')
    ),
    p_org
  );

  return v_new_id;
end;
$$;

comment on function public.transfer_org_seat(uuid, text, uuid, date, text) is
  'Ends the current office/chair tenure and installs the new holder. Never touches accounts or mailboxes.';

revoke all on function public.transfer_org_seat(uuid, text, uuid, date, text)
  from public, anon;
grant execute on function public.transfer_org_seat(uuid, text, uuid, date, text)
  to authenticated, service_role;

-- =============================================================================
--  9. CORE POLICY REDEFINITIONS
-- =============================================================================
-- Existing allow rules are preserved; each is wrapped in the org predicate.
-- `super_admin` is kept as a platform read override, but is not put into an
-- org queue: writes keyed on `org_id = app.active_org_id()` fail for a
-- platform super_admin (whose active org is NULL).

-- ── profiles ────────────────────────────────────────────────────────────────
drop policy if exists profiles_select on public.profiles;
create policy profiles_select on public.profiles
  for select to authenticated
  using (
    app.can_access_portal()
    and (
      id = auth.uid()
      or app.has_role('super_admin')
      or (
        profiles.org_id is not null
        and app.is_org_member(profiles.org_id)
        and (
          app.is_advisor_of(id)
          or app.is_org_office(profiles.org_id)
          or app.is_org_chair(profiles.org_id)
        )
      )
    )
  );

drop policy if exists profiles_update_self on public.profiles;
create policy profiles_update_self on public.profiles
  for update to authenticated
  using (
    app.is_member()
    and id = auth.uid()
    and (profiles.org_id is null or app.is_org_member(profiles.org_id))
  )
  with check (
    app.is_member()
    and id = auth.uid()
    and (profiles.org_id is null or app.is_org_member(profiles.org_id))
  );

drop policy if exists profiles_update_admin on public.profiles;
create policy profiles_update_admin on public.profiles
  for update to authenticated
  using (
    app.is_member()
    and (
      app.has_role('super_admin')
      or (
        profiles.org_id is not null
        and app.is_org_chair(profiles.org_id)
        and not exists (
          select 1
          from public.user_roles ur
          where ur.user_id = profiles.id
            and ur.role_key = 'super_admin'
            and (ur.expires_at is null or ur.expires_at > now())
        )
      )
    )
  )
  with check (
    app.is_member()
    and (
      app.has_role('super_admin')
      or (
        profiles.org_id is not null
        and app.is_org_chair(profiles.org_id)
        and not exists (
          select 1
          from public.user_roles ur
          where ur.user_id = profiles.id
            and ur.role_key = 'super_admin'
            and (ur.expires_at is null or ur.expires_at > now())
        )
      )
    )
  );

-- ── onboarding applications ────────────────────────────────────────────────
drop policy if exists onboarding_read on public.onboarding_applications;
create policy onboarding_read on public.onboarding_applications
  for select to authenticated
  using (
    app.has_role('super_admin')
    or (
      onboarding_applications.org_id is not null
      and app.is_org_member(onboarding_applications.org_id)
      and (
        app.is_org_office(onboarding_applications.org_id)
        or app.is_org_chair(onboarding_applications.org_id)
      )
    )
  );

drop policy if exists onboarding_write on public.onboarding_applications;
create policy onboarding_write on public.onboarding_applications
  for update to authenticated
  using (
    app.has_role('super_admin')
    or (
      onboarding_applications.org_id is not null
      and app.is_org_member(onboarding_applications.org_id)
      and (
        app.is_org_office(onboarding_applications.org_id)
        or app.is_org_chair(onboarding_applications.org_id)
      )
    )
  )
  with check (
    app.has_role('super_admin')
    or (
      onboarding_applications.org_id is not null
      and app.is_org_member(onboarding_applications.org_id)
      and (
        app.is_org_office(onboarding_applications.org_id)
        or app.is_org_chair(onboarding_applications.org_id)
      )
    )
  );

-- ── leave requests ─────────────────────────────────────────────────────────
drop policy if exists leave_requests_select on public.leave_requests;
create policy leave_requests_select on public.leave_requests
  for select to authenticated
  using (
    app.can_access_portal()
    and (
      app.has_role('super_admin')
      or (
        leave_requests.org_id is not null
        and app.is_org_member(leave_requests.org_id)
        and (
          applicant_id = auth.uid()
          or raised_by = auth.uid()
          or app.is_advisor_of(applicant_id)
          or app.is_advisor_delegate_for(applicant_id)
          or app.is_chair_delegate()
          or app.is_org_office(leave_requests.org_id)
          or app.is_org_chair(leave_requests.org_id)
        )
      )
    )
  );

drop policy if exists leave_requests_insert on public.leave_requests;
create policy leave_requests_insert on public.leave_requests
  for insert to authenticated
  with check (
    app.is_member()
    and leave_requests.org_id = app.active_org_id()
    and status = 'draft'
    and raised_by = auth.uid()
    and on_behalf_of = applicant_id
    and (
      (
        applicant_id = auth.uid()
        and app.has_any(array[
          'phd', 'iphd', 'joint_phd', 'mtech', 'mtech_coursework',
          'postdoc', 'project_staff', 'office', 'prof'
        ])
        and not app.has_role('chair')
      )
      or app.has_any(array['office', 'super_admin'])
    )
  );

drop policy if exists leave_requests_update_own on public.leave_requests;
create policy leave_requests_update_own on public.leave_requests
  for update to authenticated
  using (
    app.is_member()
    and app.is_org_member(leave_requests.org_id)
    and applicant_id = auth.uid()
    and status in ('draft', 'returned', 'advisor_review')
  )
  with check (
    app.is_member()
    and app.is_org_member(leave_requests.org_id)
    and applicant_id = auth.uid()
    and status in ('draft', 'returned', 'submitted', 'advisor_review', 'withdrawn')
    and (status <> 'submitted' or current_stage = 1)
    and (status <> 'withdrawn' or current_stage = 0)
  );

drop policy if exists leave_requests_update_decision on public.leave_requests;
create policy leave_requests_update_decision on public.leave_requests
  for update to authenticated
  using (
    app.is_member()
    and app.is_org_member(leave_requests.org_id)
    and (
      app.can_approve_leave(id)
      or (
        (app.is_org_office(leave_requests.org_id) or app.has_role('super_admin'))
        and applicant_id <> auth.uid()
        and status in ('advisor_review', 'chair_review', 'approved')
      )
    )
  )
  with check (
    app.is_member()
    and app.is_org_member(leave_requests.org_id)
    and applicant_id <> auth.uid()
    and status in ('advisor_review', 'chair_review', 'approved', 'returned', 'rejected')
    and (
      app.is_org_chair(leave_requests.org_id)
      or app.is_org_office(leave_requests.org_id)
      or app.is_advisor_delegate_for(applicant_id)
      or app.is_chair_delegate()
      or app.has_role('super_admin')
      or app.has_role('prof')
    )
  );

-- ── claims ─────────────────────────────────────────────────────────────────
drop policy if exists claims_select on public.claims;
create policy claims_select on public.claims
  for select to authenticated
  using (
    app.can_access_portal()
    and (
      app.has_role('super_admin')
      or (
        claims.org_id is not null
        and app.is_org_member(claims.org_id)
        and (
          claimant_id = auth.uid()
          or raised_by = auth.uid()
          or app.is_advisor_of(claimant_id)
          or app.is_org_office(claims.org_id)
          or app.is_org_chair(claims.org_id)
        )
      )
    )
  );

drop policy if exists claims_insert on public.claims;
create policy claims_insert on public.claims
  for insert to authenticated
  with check (
    app.is_member()
    and claims.org_id = app.active_org_id()
    and status = any(array['draft'::claim_status, 'submitted'::claim_status])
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
        and app.has_any(array['office', 'chair', 'super_admin'])
      )
    )
  );

drop policy if exists claims_update_own on public.claims;
create policy claims_update_own on public.claims
  for update to authenticated
  using (
    app.is_member()
    and app.is_org_member(claims.org_id)
    and (claimant_id = auth.uid() or raised_by = auth.uid())
    and status in ('draft', 'submitted')
  )
  with check (
    app.is_member()
    and app.is_org_member(claims.org_id)
    and (claimant_id = auth.uid() or raised_by = auth.uid())
    and status in ('draft', 'submitted', 'cancelled')
  );

drop policy if exists claims_update_decision on public.claims;
create policy claims_update_decision on public.claims
  for update to authenticated
  using (
    app.is_member()
    and app.is_org_member(claims.org_id)
    and (
      app.has_role('super_admin')
      or app.is_org_office(claims.org_id)
      or app.is_org_chair(claims.org_id)
    )
    and claimant_id <> auth.uid()
  )
  with check (
    app.is_member()
    and app.is_org_member(claims.org_id)
    and (
      app.has_role('super_admin')
      or app.is_org_office(claims.org_id)
      or app.is_org_chair(claims.org_id)
    )
    and claimant_id <> auth.uid()
    and status in ('submitted', 'under_review', 'approved', 'rejected', 'cancelled')
  );

drop policy if exists claims_update_guide on public.claims;
create policy claims_update_guide on public.claims
  for update to authenticated
  using (
    app.is_member()
    and app.is_org_member(claims.org_id)
    and claimant_id <> auth.uid()
    and route in ('guide', 'guide_chair')
    and stage = 1
    and status = 'submitted'
    and (
      app.is_advisor_of(claimant_id)
      or app.has_role('super_admin')
    )
  )
  with check (
    app.is_member()
    and app.is_org_member(claims.org_id)
    and claimant_id <> auth.uid()
    and (
      app.is_advisor_of(claimant_id)
      or app.has_role('super_admin')
    )
    and status in ('submitted', 'under_review', 'approved', 'rejected')
  );

drop policy if exists claims_delete_own_draft on public.claims;
create policy claims_delete_own_draft on public.claims
  for delete to authenticated
  using (
    app.is_member()
    and app.is_org_member(claims.org_id)
    and (claimant_id = auth.uid() or raised_by = auth.uid())
    and status = 'draft'
  );

-- ── hall bookings ──────────────────────────────────────────────────────────
drop policy if exists hall_bookings_read on public.hall_bookings;
create policy hall_bookings_read on public.hall_bookings
  for select to authenticated
  using (
    app.can_access_portal()
    and (
      app.has_role('super_admin')
      or (
        hall_bookings.org_id is not null
        and app.is_org_member(hall_bookings.org_id)
        and (
          requested_by = auth.uid()
          or app.is_advisor_of(requested_by)
          or app.is_org_office(hall_bookings.org_id)
          or app.is_org_chair(hall_bookings.org_id)
        )
      )
    )
  );

drop policy if exists hall_bookings_insert on public.hall_bookings;
create policy hall_bookings_insert on public.hall_bookings
  for insert to authenticated
  with check (
    app.is_member()
    and hall_bookings.org_id = app.active_org_id()
    and requested_by = auth.uid()
    and (
      status = 'requested'
      or (
        status = 'confirmed'
        and decided_by = auth.uid()
        and app.has_any(array['chair', 'office', 'super_admin'])
      )
    )
  );

drop policy if exists hall_bookings_update_own on public.hall_bookings;
create policy hall_bookings_update_own on public.hall_bookings
  for update to authenticated
  using (
    app.is_member()
    and app.is_org_member(hall_bookings.org_id)
    and requested_by = auth.uid()
    and status = 'requested'
  )
  with check (
    app.is_member()
    and app.is_org_member(hall_bookings.org_id)
    and requested_by = auth.uid()
    and status in ('requested', 'cancelled')
  );

drop policy if exists hall_bookings_update_office on public.hall_bookings;
create policy hall_bookings_update_office on public.hall_bookings
  for update to authenticated
  using (
    app.is_member()
    and app.is_org_member(hall_bookings.org_id)
    and (
      app.is_org_office(hall_bookings.org_id)
      or app.is_org_chair(hall_bookings.org_id)
    )
  )
  with check (
    app.is_member()
    and app.is_org_member(hall_bookings.org_id)
    and (
      app.is_org_office(hall_bookings.org_id)
      or app.is_org_chair(hall_bookings.org_id)
    )
  );

drop policy if exists hall_bookings_update_advisor on public.hall_bookings;
create policy hall_bookings_update_advisor on public.hall_bookings
  for update to authenticated
  using (
    app.is_member()
    and app.is_org_member(hall_bookings.org_id)
    and status = 'requested'
    and exists (
      select 1
      from public.advisor_assignments aa
      where aa.student_id = hall_bookings.requested_by
        and aa.advisor_id = auth.uid()
        and aa.status = 'accepted'
        and aa.effective_to is null
    )
  )
  with check (
    app.is_org_member(hall_bookings.org_id)
    and status in ('requested', 'confirmed', 'rejected')
  );

drop policy if exists hall_bookings_update_meeting on public.hall_bookings;
create policy hall_bookings_update_meeting on public.hall_bookings
  for update to authenticated
  using (
    app.is_member()
    and app.is_org_member(hall_bookings.org_id)
    and exists (
      select 1
      from public.meetings m
      where m.room_booking_id = hall_bookings.id
        and m.called_by = auth.uid()
    )
  )
  with check (
    app.is_org_member(hall_bookings.org_id)
    and status in ('requested', 'confirmed', 'cancelled')
  );

-- ── announcements ──────────────────────────────────────────────────────────
drop policy if exists announcements_select on public.announcements;
create policy announcements_select on public.announcements
  for select to authenticated
  using (
    app.has_role('super_admin')
    or (
      announcements.org_id is not null
      and app.is_org_member(announcements.org_id)
      and (
        created_by = auth.uid()
        or app.can_view_announcement(id)
      )
    )
  );

drop policy if exists announcements_insert on public.announcements;
create policy announcements_insert on public.announcements
  for insert to authenticated
  with check (
    app.is_member()
    and announcements.org_id = app.active_org_id()
    and created_by = auth.uid()
    and (
      app.has_any(array['chair', 'super_admin'])
      or (app.has_role('office') and pinned = false)
      or (app.has_role('prof') and audience <> 'all' and pinned = false)
    )
  );

drop policy if exists announcements_update on public.announcements;
create policy announcements_update on public.announcements
  for update to authenticated
  using (
    app.is_member()
    and app.is_org_member(announcements.org_id)
    and (created_by = auth.uid() or app.has_any(array['chair', 'super_admin']))
  )
  with check (
    app.is_member()
    and announcements.org_id = app.active_org_id()
    and (
      app.has_any(array['chair', 'super_admin'])
      or (
        created_by = auth.uid()
        and pinned = false
        and (
          app.has_role('office')
          or (app.has_role('prof') and audience <> 'all')
        )
      )
    )
  );

drop policy if exists announcements_delete on public.announcements;
create policy announcements_delete on public.announcements
  for delete to authenticated
  using (
    app.is_member()
    and app.is_org_member(announcements.org_id)
    and ((created_by = auth.uid() and status = 'draft') or app.has_role('super_admin'))
  );

-- ── workspace tasks ────────────────────────────────────────────────────────
drop policy if exists workspace_tasks_select on public.workspace_tasks;
create policy workspace_tasks_select on public.workspace_tasks
  for select to authenticated
  using (
    app.can_access_portal()
    and (app.has_role('super_admin') or app.is_org_member(workspace_tasks.org_id))
    and (
      created_by = auth.uid()
      or assigned_to = auth.uid()
      or app.has_any(array['office', 'chair', 'super_admin'])
      or (
        group_id is not null
        and (
          exists (
            select 1 from public.profiles p
            where p.id = auth.uid() and p.group_id = workspace_tasks.group_id
          )
          or exists (
            select 1 from public.prof_groups pg
            where pg.id = workspace_tasks.group_id and pg.advisor_id = auth.uid()
          )
        )
      )
      or (
        project_id is not null
        and (
          exists (
            select 1 from public.project_members pm
            where pm.project_id = workspace_tasks.project_id
              and pm.user_id = auth.uid()
              and pm.status = 'active'
          )
          or exists (
            select 1 from public.projects pr
            where pr.id = workspace_tasks.project_id and pr.pi_id = auth.uid()
          )
        )
      )
    )
  );

drop policy if exists workspace_tasks_insert on public.workspace_tasks;
create policy workspace_tasks_insert on public.workspace_tasks
  for insert to authenticated
  with check (
    app.is_member()
    and workspace_tasks.org_id = app.active_org_id()
    and created_by = auth.uid()
    and (
      app.has_any(array['office', 'chair', 'super_admin'])
      or (
        group_id is not null
        and (
          exists (
            select 1 from public.profiles p
            where p.id = auth.uid() and p.group_id = workspace_tasks.group_id
          )
          or exists (
            select 1 from public.prof_groups pg
            where pg.id = workspace_tasks.group_id and pg.advisor_id = auth.uid()
          )
        )
      )
      or (
        project_id is not null
        and (
          exists (
            select 1 from public.project_members pm
            where pm.project_id = workspace_tasks.project_id
              and pm.user_id = auth.uid()
              and pm.status = 'active'
          )
          or exists (
            select 1 from public.projects pr
            where pr.id = workspace_tasks.project_id and pr.pi_id = auth.uid()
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

drop policy if exists workspace_tasks_update on public.workspace_tasks;
create policy workspace_tasks_update on public.workspace_tasks
  for update to authenticated
  using (
    app.is_member()
    and (app.has_role('super_admin') or app.is_org_member(workspace_tasks.org_id))
    and (
      created_by = auth.uid()
      or assigned_to = auth.uid()
      or app.has_any(array['office', 'chair', 'super_admin'])
      or (
        group_id is not null
        and (
          exists (
            select 1 from public.profiles p
            where p.id = auth.uid() and p.group_id = workspace_tasks.group_id
          )
          or exists (
            select 1 from public.prof_groups pg
            where pg.id = workspace_tasks.group_id and pg.advisor_id = auth.uid()
          )
        )
      )
      or (
        project_id is not null
        and exists (
          select 1 from public.project_members pm
          where pm.project_id = workspace_tasks.project_id
            and pm.user_id = auth.uid()
            and pm.status = 'active'
        )
      )
    )
  )
  with check (
    app.is_member()
    and workspace_tasks.org_id = app.active_org_id()
    and (
      app.has_any(array['office', 'chair', 'super_admin'])
      or created_by = auth.uid()
      or assigned_to = auth.uid()
      or (
        group_id is not null
        and (
          exists (
            select 1 from public.profiles p
            where p.id = auth.uid() and p.group_id = workspace_tasks.group_id
          )
          or exists (
            select 1 from public.prof_groups pg
            where pg.id = workspace_tasks.group_id and pg.advisor_id = auth.uid()
          )
        )
      )
      or (
        project_id is not null
        and exists (
          select 1 from public.project_members pm
          where pm.project_id = workspace_tasks.project_id
            and pm.user_id = auth.uid()
            and pm.status = 'active'
        )
      )
    )
  );

-- ── resources ──────────────────────────────────────────────────────────────
drop policy if exists resources_select on public.resources;
create policy resources_select on public.resources
  for select to authenticated
  using (
    app.can_access_portal()
    and (app.has_role('super_admin') or app.is_org_member(resources.org_id))
    and (
      app.has_any(array['resources_manager', 'office', 'chair', 'super_admin'])
      or access_scope = 'common'
      or (access_scope = 'role_based' and app.has_any(allowed_roles))
      or (access_scope = 'user_specific' and auth.uid() = any(allowed_user_ids))
    )
  );

drop policy if exists resources_write on public.resources;
create policy resources_write on public.resources
  for all to authenticated
  using (
    app.is_member()
    and resources.org_id = app.active_org_id()
    and app.has_any(array['resources_manager', 'super_admin', 'chair'])
  )
  with check (
    app.is_member()
    and resources.org_id = app.active_org_id()
    and app.has_any(array['resources_manager', 'super_admin', 'chair'])
  );

-- ── tickets ────────────────────────────────────────────────────────────────
drop policy if exists tickets_select on public.tickets;
create policy tickets_select on public.tickets
  for select to authenticated
  using (
    app.can_access_portal()
    and (app.has_role('super_admin') or app.is_org_member(tickets.org_id))
    and (
      created_by = auth.uid()
      or assigned_to = auth.uid()
      or app.has_any(array['office', 'chair', 'resources_manager', 'super_admin'])
    )
  );

drop policy if exists tickets_insert on public.tickets;
create policy tickets_insert on public.tickets
  for insert to authenticated
  with check (
    app.is_member()
    and tickets.org_id = app.active_org_id()
    and created_by = auth.uid()
    and status = 'open'
  );

drop policy if exists tickets_update on public.tickets;
create policy tickets_update on public.tickets
  for update to authenticated
  using (
    app.is_member()
    and app.is_org_member(tickets.org_id)
    and (
      created_by = auth.uid()
      or assigned_to = auth.uid()
      or app.has_any(array['office', 'chair', 'resources_manager', 'super_admin'])
    )
  )
  with check (
    app.is_member()
    and tickets.org_id = app.active_org_id()
    and (
      created_by = auth.uid()
      or assigned_to = auth.uid()
      or app.has_any(array['office', 'chair', 'resources_manager', 'super_admin'])
    )
  );

-- ── office requests ────────────────────────────────────────────────────────
drop policy if exists office_requests_read on public.office_requests;
create policy office_requests_read on public.office_requests
  for select to authenticated
  using (
    app.can_access_portal()
    and (app.has_role('super_admin') or app.is_org_member(office_requests.org_id))
  );

drop policy if exists office_requests_insert on public.office_requests;
create policy office_requests_insert on public.office_requests
  for insert to authenticated
  with check (
    app.is_member()
    and office_requests.org_id = app.active_org_id()
    and requested_by = auth.uid()
    and status = 'open'
  );

drop policy if exists office_requests_update on public.office_requests;
create policy office_requests_update on public.office_requests
  for update to authenticated
  using (
    app.is_member()
    and app.is_org_member(office_requests.org_id)
    and (
      (requested_by = auth.uid() and status in ('open', 'under_review'))
      or app.has_any(array['office', 'chair', 'super_admin'])
    )
  )
  with check (
    app.is_member()
    and office_requests.org_id = app.active_org_id()
    and (
      (requested_by = auth.uid() and status in ('open', 'cancelled'))
      or app.has_any(array['office', 'chair', 'super_admin'])
    )
  );

-- ── audit log ──────────────────────────────────────────────────────────────
drop policy if exists audit_log_select on public.audit_log;
create policy audit_log_select on public.audit_log
  for select to authenticated
  using (
    app.can_access_portal()
    and (
      app.has_role('super_admin')
      or (
        app.is_org_member(audit_log.org_id)
        and (app.is_org_chair(audit_log.org_id) or actor_id = auth.uid())
      )
    )
  );

drop policy if exists audit_log_insert on public.audit_log;
create policy audit_log_insert on public.audit_log
  for insert to authenticated
  with check (
    actor_id = auth.uid()
    and app.is_member()
    and (
      audit_log.org_id = app.active_org_id()
      or (audit_log.org_id is null and app.has_role('super_admin'))
    )
  );

-- =============================================================================
--  9b. CHILD POLICIES THAT EXPOSE A CORE PARENT
-- =============================================================================
-- These child tables have their own policies rather than inheriting the parent
-- helper, so a global role could otherwise read the child of another org's
-- parent. They are scoped here. Tables that are not listed remain on the
-- deferred list in docs/MULTI_ORG_SCHEMA.md.

-- ── leave approvals and attachments ────────────────────────────────────────
drop policy if exists leave_attachments_delete on public.leave_attachments;
create policy leave_attachments_delete on public.leave_attachments
  for delete to authenticated
  using (
    uploaded_by = auth.uid()
    and exists (
      select 1
      from public.leave_requests r
      where r.id = leave_attachments.request_id
        and r.applicant_id = auth.uid()
        and r.status in ('draft', 'returned')
        and app.is_org_member(r.org_id)
    )
  );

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
        and app.has_any(array['office', 'super_admin'])
        and exists (
          select 1 from public.leave_requests r
          where r.id = leave_approvals.request_id
            and r.applicant_id <> auth.uid()
            and r.status in ('advisor_review', 'chair_review', 'approved')
        )
      )
    )
  );

-- ── claim items ────────────────────────────────────────────────────────────
drop policy if exists claim_items_select on public.claim_items;
create policy claim_items_select on public.claim_items
  for select to authenticated
  using (
    app.can_access_portal()
    and exists (
      select 1
      from public.claims c
      where c.id = claim_items.claim_id
        and (
          app.has_role('super_admin')
          or (
            app.is_org_member(c.org_id)
            and (
              c.claimant_id = auth.uid()
              or c.raised_by = auth.uid()
              or app.is_advisor_of(c.claimant_id)
              or app.is_org_office(c.org_id)
              or app.is_org_chair(c.org_id)
            )
          )
        )
    )
  );

drop policy if exists claim_items_write on public.claim_items;
create policy claim_items_write on public.claim_items
  for insert to authenticated
  with check (
    app.is_member()
    and exists (
      select 1
      from public.claims c
      where c.id = claim_items.claim_id
        and c.status in ('draft', 'submitted')
        and (c.claimant_id = auth.uid() or c.raised_by = auth.uid())
        and app.is_org_member(c.org_id)
    )
  );

drop policy if exists claim_items_delete on public.claim_items;
create policy claim_items_delete on public.claim_items
  for delete to authenticated
  using (
    app.is_member()
    and exists (
      select 1
      from public.claims c
      where c.id = claim_items.claim_id
        and c.status in ('draft', 'submitted')
        and (c.claimant_id = auth.uid() or c.raised_by = auth.uid())
        and app.is_org_member(c.org_id)
    )
  );

-- ── claim approvals ────────────────────────────────────────────────────────
drop policy if exists claim_approvals_insert on public.claim_approvals;
create policy claim_approvals_insert on public.claim_approvals
  for insert to authenticated
  with check (
    app.is_member()
    and approver_id = auth.uid()
    and exists (
      select 1
      from public.claims c
      where c.id = claim_approvals.claim_id
        and c.claimant_id <> auth.uid()
        and c.stage = claim_approvals.stage
        and c.status in ('submitted', 'under_review')
        and app.is_org_member(c.org_id)
        and (
          (
            claim_approvals.stage = 1
            and c.route in ('guide', 'guide_chair')
            and app.is_advisor_of(c.claimant_id)
          )
          or app.is_org_office(c.org_id)
          or app.is_org_chair(c.org_id)
        )
    )
  );

-- ── ticket comments ────────────────────────────────────────────────────────
drop policy if exists ticket_comments_select on public.ticket_comments;
create policy ticket_comments_select on public.ticket_comments
  for select to authenticated
  using (
    app.can_access_portal()
    and exists (
      select 1
      from public.tickets t
      where t.id = ticket_comments.ticket_id
        and (
          app.has_role('super_admin')
          or (
            app.is_org_member(t.org_id)
            and (
              (t.created_by = auth.uid() and not ticket_comments.is_internal)
              or t.assigned_to = auth.uid()
              or app.is_org_office(t.org_id)
              or app.is_org_chair(t.org_id)
              or app.has_role('resources_manager')
            )
          )
        )
    )
  );

drop policy if exists ticket_comments_insert on public.ticket_comments;
create policy ticket_comments_insert on public.ticket_comments
  for insert to authenticated
  with check (
    app.is_member()
    and author_id = auth.uid()
    and exists (
      select 1
      from public.tickets t
      where t.id = ticket_comments.ticket_id
        and (
          app.has_role('super_admin')
          or (
            app.is_org_member(t.org_id)
            and (
              t.created_by = auth.uid()
              or t.assigned_to = auth.uid()
              or app.is_org_office(t.org_id)
              or app.is_org_chair(t.org_id)
              or app.has_role('resources_manager')
            )
          )
        )
    )
  );

-- ── office request supporters ──────────────────────────────────────────────
drop policy if exists office_request_supporters_read on public.office_request_supporters;
create policy office_request_supporters_read on public.office_request_supporters
  for select to authenticated
  using (
    app.can_access_portal()
    and exists (
      select 1
      from public.office_requests r
      where r.id = office_request_supporters.request_id
        and (app.has_role('super_admin') or app.is_org_member(r.org_id))
    )
  );

drop policy if exists office_request_supporters_insert on public.office_request_supporters;
create policy office_request_supporters_insert on public.office_request_supporters
  for insert to authenticated
  with check (
    app.is_member()
    and user_id = auth.uid()
    and exists (
      select 1
      from public.office_requests r
      where r.id = office_request_supporters.request_id
        and app.is_org_member(r.org_id)
    )
  );

drop policy if exists office_request_supporters_delete on public.office_request_supporters;
create policy office_request_supporters_delete on public.office_request_supporters
  for delete to authenticated
  using (
    app.is_member()
    and exists (
      select 1
      from public.office_requests r
      where r.id = office_request_supporters.request_id
        and (
          app.has_role('super_admin')
          or (
            app.is_org_member(r.org_id)
            and (
              user_id = auth.uid()
              or app.is_org_office(r.org_id)
              or app.is_org_chair(r.org_id)
            )
          )
        )
    )
  );

-- ── announcement targets and read receipts ─────────────────────────────────
drop policy if exists announcement_targets_write on public.announcement_targets;
create policy announcement_targets_write on public.announcement_targets
  for all to authenticated
  using (
    app.is_member()
    and (
      app.has_role('super_admin')
      or exists (
        select 1
        from public.announcements a
        where a.id = announcement_targets.announcement_id
          and app.is_org_member(a.org_id)
          and (a.created_by = auth.uid() or app.is_org_chair(a.org_id))
      )
    )
  )
  with check (
    app.is_member()
    and (
      app.has_role('super_admin')
      or exists (
        select 1
        from public.announcements a
        where a.id = announcement_targets.announcement_id
          and app.is_org_member(a.org_id)
          and (a.created_by = auth.uid() or app.is_org_chair(a.org_id))
      )
    )
  );

drop policy if exists announcement_reads_select on public.announcement_reads;
create policy announcement_reads_select on public.announcement_reads
  for select to authenticated
  using (
    app.can_access_portal()
    and (
      user_id = auth.uid()
      or exists (
        select 1
        from public.announcements a
        where a.id = announcement_reads.announcement_id
          and (
            app.has_role('super_admin')
            or (
              app.is_org_member(a.org_id)
              and (a.created_by = auth.uid() or app.is_org_chair(a.org_id))
            )
          )
      )
    )
  );

-- ── resource requests ──────────────────────────────────────────────────────
drop policy if exists resource_requests_select on public.resource_requests;
create policy resource_requests_select on public.resource_requests
  for select to authenticated
  using (
    app.can_access_portal()
    and exists (
      select 1
      from public.resources r
      where r.id = resource_requests.resource_id
        and (app.has_role('super_admin') or app.is_org_member(r.org_id))
    )
    and (
      requester_id = auth.uid()
      or app.is_org_office(
        (select r.org_id from public.resources r where r.id = resource_requests.resource_id)
      )
      or app.is_org_chair(
        (select r.org_id from public.resources r where r.id = resource_requests.resource_id)
      )
      or app.has_any(array['resources_manager', 'super_admin'])
    )
  );

drop policy if exists resource_requests_insert on public.resource_requests;
create policy resource_requests_insert on public.resource_requests
  for insert to authenticated
  with check (
    app.is_member()
    and requester_id = auth.uid()
    and exists (
      select 1
      from public.resources r
      where r.id = resource_requests.resource_id
        and r.active = true
        and (app.has_role('super_admin') or app.is_org_member(r.org_id))
        and (
          app.has_any(array['resources_manager', 'super_admin'])
          or r.access_scope = 'common'
          or (r.access_scope = 'role_based' and app.has_any(r.allowed_roles))
          or (r.access_scope = 'user_specific' and auth.uid() = any(r.allowed_user_ids))
        )
    )
  );

drop policy if exists resource_requests_update on public.resource_requests;
create policy resource_requests_update on public.resource_requests
  for update to authenticated
  using (
    app.is_member()
    and exists (
      select 1
      from public.resources r
      where r.id = resource_requests.resource_id
        and (app.has_role('super_admin') or app.is_org_member(r.org_id))
    )
    and (
      (requester_id = auth.uid() and status = 'pending')
      or app.has_any(array['resources_manager', 'chair', 'super_admin'])
    )
  )
  with check (
    app.is_member()
    and exists (
      select 1
      from public.resources r
      where r.id = resource_requests.resource_id
        and (app.has_role('super_admin') or app.is_org_member(r.org_id))
    )
    and (
      (requester_id = auth.uid() and status = 'cancelled')
      or app.has_any(array['resources_manager', 'chair', 'super_admin'])
    )
  );

-- =============================================================================
--  10. ORG-AWARE HELPERS USED BY CHILD POLICIES
-- =============================================================================
-- Leave approvals/comments/attachments and announcement targets/reads inherit
-- scoping through these helpers. The helper body is security definer, so it
-- reads the parent row directly and does not re-enter the parent policy.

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
        app.has_role('super_admin')
        or (
          r.org_id is not null
          and app.is_org_member(r.org_id)
          and (
            r.applicant_id = auth.uid()
            or app.is_advisor_of(r.applicant_id)
            or app.is_delegate_for(r.applicant_id)
            or app.is_org_office(r.org_id)
            or app.is_org_chair(r.org_id)
          )
        )
      )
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
        app.has_role('super_admin')
        or (
          a.org_id is not null
          and app.is_org_member(a.org_id)
          and (
            (
              a.status = 'published'
              and (a.published_at is null or a.published_at <= now())
              and (a.expires_at is null or a.expires_at > now())
            )
            or a.created_by = auth.uid()
            or app.is_org_office(a.org_id)
            or app.is_org_chair(a.org_id)
          )
        )
      )
  );
$$;

-- =============================================================================
--  11. 0044 TABLES, WHEN PRESENT
-- =============================================================================
-- The org_id column was added by the loop above. These blocks are skipped when
-- an environment has not applied 0044 yet, so the migration remains valid on a
-- database that only has the core schema.

do $$
begin
  -- ── TA incharge ──────────────────────────────────────────────────────────
  if to_regclass('public.ta_incharge_assignments') is not null then
    execute $p$
      drop policy if exists ta_incharge_read on public.ta_incharge_assignments;
      create policy ta_incharge_read on public.ta_incharge_assignments
        for select to authenticated
        using (app.can_access_portal() and app.is_org_member(org_id));
    $p$;

    execute $p$
      drop policy if exists ta_incharge_insert on public.ta_incharge_assignments;
      create policy ta_incharge_insert on public.ta_incharge_assignments
        for insert to authenticated
        with check (
          app.can_manage_ta()
          and org_id = app.active_org_id()
          and (app.is_org_office(org_id) or app.is_org_chair(org_id))
          and created_by = auth.uid()
        );
    $p$;

    execute $p$
      drop policy if exists ta_incharge_update on public.ta_incharge_assignments;
      create policy ta_incharge_update on public.ta_incharge_assignments
        for update to authenticated
        using (
          app.can_manage_ta()
          and org_id = app.active_org_id()
          and (app.is_org_office(org_id) or app.is_org_chair(org_id))
        )
        with check (
          app.can_manage_ta()
          and org_id = app.active_org_id()
          and (app.is_org_office(org_id) or app.is_org_chair(org_id))
        );
    $p$;
  end if;

  -- ── TA duties ────────────────────────────────────────────────────────────
  if to_regclass('public.ta_duties') is not null then
    execute $p$
      drop policy if exists ta_duties_read on public.ta_duties;
      create policy ta_duties_read on public.ta_duties
        for select to authenticated
        using (
          app.can_access_portal()
          and app.is_org_member(org_id)
          and (
            scholar_id = auth.uid()
            or guide_id = auth.uid()
            or app.is_advisor_of(scholar_id)
            or app.is_ta_incharge(auth.uid())
            or app.is_org_office(org_id)
            or app.is_org_chair(org_id)
          )
        );
    $p$;

    execute $p$
      drop policy if exists ta_duties_insert on public.ta_duties;
      create policy ta_duties_insert on public.ta_duties
        for insert to authenticated
        with check (
          app.can_manage_ta()
          and org_id = app.active_org_id()
          and (app.is_org_office(org_id) or app.is_org_chair(org_id))
          and created_by = auth.uid()
          and status = 'proposed'
        );
    $p$;

    execute $p$
      drop policy if exists ta_duties_update on public.ta_duties;
      create policy ta_duties_update on public.ta_duties
        for update to authenticated
        using (
          app.can_manage_ta()
          and org_id = app.active_org_id()
          and (app.is_org_office(org_id) or app.is_org_chair(org_id))
        )
        with check (
          app.can_manage_ta()
          and org_id = app.active_org_id()
          and (app.is_org_office(org_id) or app.is_org_chair(org_id))
        );
    $p$;
  end if;

  -- ── freeze windows ───────────────────────────────────────────────────────
  if to_regclass('public.freeze_windows') is not null then
    execute $p$
      drop policy if exists freeze_windows_read on public.freeze_windows;
      create policy freeze_windows_read on public.freeze_windows
        for select to authenticated
        using (app.can_access_portal() and app.is_org_member(org_id));
    $p$;

    execute $p$
      drop policy if exists freeze_windows_insert on public.freeze_windows;
      create policy freeze_windows_insert on public.freeze_windows
        for insert to authenticated
        with check (
          app.is_member()
          and org_id = app.active_org_id()
          and (app.is_org_office(org_id) or app.is_org_chair(org_id))
          and created_by = auth.uid()
        );
    $p$;

    execute $p$
      drop policy if exists freeze_windows_update on public.freeze_windows;
      create policy freeze_windows_update on public.freeze_windows
        for update to authenticated
        using (
          app.is_member()
          and org_id = app.active_org_id()
          and (app.is_org_office(org_id) or app.is_org_chair(org_id))
        )
        with check (
          app.is_member()
          and org_id = app.active_org_id()
          and (app.is_org_office(org_id) or app.is_org_chair(org_id))
        );
    $p$;
  end if;

  -- ── claim cycles ─────────────────────────────────────────────────────────
  if to_regclass('public.claim_cycles') is not null then
    execute $p$
      drop policy if exists claim_cycles_read on public.claim_cycles;
      create policy claim_cycles_read on public.claim_cycles
        for select to authenticated
        using (app.can_access_portal() and app.is_org_member(org_id));
    $p$;

    execute $p$
      drop policy if exists claim_cycles_insert on public.claim_cycles;
      create policy claim_cycles_insert on public.claim_cycles
        for insert to authenticated
        with check (
          app.is_member()
          and org_id = app.active_org_id()
          and (app.is_org_office(org_id) or app.is_org_chair(org_id))
          and created_by = auth.uid()
        );
    $p$;

    execute $p$
      drop policy if exists claim_cycles_update on public.claim_cycles;
      create policy claim_cycles_update on public.claim_cycles
        for update to authenticated
        using (
          app.is_member()
          and org_id = app.active_org_id()
          and (app.is_org_office(org_id) or app.is_org_chair(org_id))
        )
        with check (
          app.is_member()
          and org_id = app.active_org_id()
          and (app.is_org_office(org_id) or app.is_org_chair(org_id))
        );
    $p$;
  end if;

  -- ── review cycles ────────────────────────────────────────────────────────
  if to_regclass('public.review_cycles') is not null then
    execute $p$
      drop policy if exists review_cycles_read on public.review_cycles;
      create policy review_cycles_read on public.review_cycles
        for select to authenticated
        using (app.can_access_portal() and app.is_org_member(org_id));
    $p$;

    execute $p$
      drop policy if exists review_cycles_insert on public.review_cycles;
      create policy review_cycles_insert on public.review_cycles
        for insert to authenticated
        with check (
          app.is_member()
          and org_id = app.active_org_id()
          and (app.is_org_office(org_id) or app.is_org_chair(org_id))
          and created_by = auth.uid()
        );
    $p$;

    execute $p$
      drop policy if exists review_cycles_update on public.review_cycles;
      create policy review_cycles_update on public.review_cycles
        for update to authenticated
        using (
          app.is_member()
          and org_id = app.active_org_id()
          and (app.is_org_office(org_id) or app.is_org_chair(org_id))
        )
        with check (
          app.is_member()
          and org_id = app.active_org_id()
          and (app.is_org_office(org_id) or app.is_org_chair(org_id))
        );
    $p$;
  end if;

  -- ── chat reports ─────────────────────────────────────────────────────────
  if to_regclass('public.chat_reports') is not null then
    execute $p$
      drop policy if exists chat_reports_read on public.chat_reports;
      create policy chat_reports_read on public.chat_reports
        for select to authenticated
        using (
          app.is_org_member(org_id)
          and (
            reporter_id = auth.uid()
            or app.is_org_office(org_id)
            or app.is_org_chair(org_id)
          )
        );
    $p$;

    execute $p$
      drop policy if exists chat_reports_insert on public.chat_reports;
      create policy chat_reports_insert on public.chat_reports
        for insert to authenticated
        with check (
          app.is_member()
          and org_id = app.active_org_id()
          and reporter_id = auth.uid()
          and status = 'open'
          and actioned_by is null
          and actioned_at is null
          and exists (
            select 1
            from public.chat_messages m
            where m.id = message_id
              and app.can_view_chat_channel(m.channel_id)
          )
        );
    $p$;

    execute $p$
      drop policy if exists chat_reports_update on public.chat_reports;
      create policy chat_reports_update on public.chat_reports
        for update to authenticated
        using (
          org_id = app.active_org_id()
          and (
            app.is_org_office(org_id)
            or app.is_org_chair(org_id)
          )
        )
        with check (
          org_id = app.active_org_id()
          and (
            app.is_org_office(org_id)
            or app.is_org_chair(org_id)
          )
          and status in ('open', 'actioned', 'dismissed')
        );
    $p$;
  end if;
end $$;

-- =============================================================================
--  12. SECURITY-DEFINER VIEWS THAT BYPASS RLS
-- =============================================================================
-- `directory` and `hall_booking_directory` are defined with
-- security_invoker = false, so the new policies on profiles/hall_bookings do
-- not apply inside them. Recreate them with the org predicate.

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
    and app.is_member();

comment on view public.directory is
  'Institutional directory, scoped to the caller''s org memberships. Excludes phone, roll number and status.';

revoke all on public.directory from anon;
grant select on public.directory to authenticated, service_role;

create or replace view public.hall_booking_directory
with (security_invoker = false) as
  select
    b.id,
    b.ref,
    b.room_id,
    b.requested_by,
    b.title,
    b.starts_at,
    b.ends_at,
    b.status,
    b.created_at
  from public.hall_bookings b
  where app.is_org_member(b.org_id)
     or app.has_role('super_admin');

revoke all on public.hall_booking_directory from anon;
grant select on public.hall_booking_directory to authenticated, service_role;

-- =============================================================================
--  END OF 0045_multi_org.sql
-- =============================================================================
