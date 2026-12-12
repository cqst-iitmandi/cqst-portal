-- =============================================================================
--  CQST Portal - 0053_platform_console.sql
--
--  The super-administrator platform console:
--
--    1. `org_units` gains the one-time setup bookkeeping columns.
--    2. `public.setup_org()` creates an organisation, its office/chair seats
--       and the holders' memberships in one transaction. It never creates an
--       account, a password or a mailbox: the mailbox columns stay NULL and the
--       holders must already be active profiles.
--    3. `announcements.kind` admits `changelog`, with a platform-only write
--       policy plus read access for published changelogs.
--
--  Deliberate limits
--    * No organisation is seeded here. CQST remains the only seeded org,
--      created by 0045; a fresh install must still contain exactly that row.
--    * The two mailbox columns are not written by this migration or by
--      `setup_org()`.
--    * The `feature_flags` write rule from 0051 is not touched: it stays
--      super-admin-only.
--
--  Forward-only; run after 0051.
-- =============================================================================

set search_path = public, extensions, pg_temp;

-- =============================================================================
--  1. SETUP BOOKKEEPING
-- =============================================================================

alter table public.org_units
  add column if not exists setup_completed_at timestamptz,
  add column if not exists setup_by uuid references public.profiles (id) on delete set null;

comment on column public.org_units.setup_completed_at is
  'When the platform console finished the one-time setup (seats + memberships). NULL means setup is incomplete.';
comment on column public.org_units.setup_by is
  'The super administrator who ran the one-time setup. Becomes NULL if that account is deleted.';

-- The console lists incomplete setups first; the partial index keeps that read
-- cheap without indexing the settled rows.
create index if not exists org_units_setup_pending_idx
  on public.org_units (created_at)
  where setup_completed_at is null;

-- =============================================================================
--  2. ONE-TIME ORGANISATION SETUP
-- =============================================================================
-- Creates the org row, the office/chair seats and a membership for each holder.
-- Both holders must already be active profiles; the chair must hold `prof`.
-- One person cannot hold both seats. A second setup of the same code is
-- refused, and the function writes its own `org.setup` audit row.
--
-- The two mailbox columns are intentionally not part of the insert: the portal
-- does not create a mailbox or an account.

create or replace function public.setup_org(
  p_code          text,
  p_name          text,
  p_kind          text,
  p_parent        uuid,
  p_logo_path     text,
  p_office_holder uuid,
  p_chair_holder  uuid
)
returns uuid
language plpgsql
volatile
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_uid            uuid := auth.uid();
  v_code           text := btrim(coalesce(p_code, ''));
  v_name           text := btrim(coalesce(p_name, ''));
  v_logo           text := nullif(btrim(coalesce(p_logo_path, '')), '');
  v_org            uuid;
  v_existing_id    uuid;
  v_holder         uuid;
  v_member_type    text;
begin
  if v_uid is null then
    raise exception 'Not authenticated' using errcode = '28000';
  end if;

  -- Platform administration is outside the org plane: only a super_admin.
  if not app.has_role('super_admin') then
    raise exception 'Only the platform super administrator may set up an organisation'
      using errcode = '42501';
  end if;

  if v_code !~ '^[A-Za-z0-9][A-Za-z0-9_-]{1,23}$' then
    raise exception 'Use 2-24 letters, digits, hyphens or underscores, starting with a letter or digit'
      using errcode = '22023';
  end if;

  if char_length(v_name) < 2 or char_length(v_name) > 160 then
    raise exception 'The organisation name must be between 2 and 160 characters'
      using errcode = '22023';
  end if;

  if p_kind is null or p_kind not in ('school', 'centre', 'institute') then
    raise exception 'The kind must be school, centre or institute'
      using errcode = '22023';
  end if;

  if v_logo is not null and char_length(v_logo) > 400 then
    raise exception 'The logo path is too long' using errcode = '22023';
  end if;

  if p_parent is not null
     and not exists (select 1 from public.org_units o where o.id = p_parent) then
    raise exception 'The parent organisation does not exist' using errcode = '22023';
  end if;

  if p_office_holder is null or p_chair_holder is null then
    raise exception 'Both the office holder and the chair holder are required'
      using errcode = '22023';
  end if;

  if p_office_holder = p_chair_holder then
    raise exception 'The office and chair seats must be held by different people'
      using errcode = '22023';
  end if;

  -- A duplicate code is refused; so is a second setup of a code that already
  -- completed one (the message tells the operator which case they hit).
  select o.id
    into v_existing_id
    from public.org_units o
   where o.code = v_code::citext
   limit 1;

  if v_existing_id is not null then
    if exists (
      select 1
        from public.org_units o
       where o.code = v_code::citext
         and o.setup_completed_at is not null
    ) then
      raise exception 'Organisation % already completed setup and cannot be set up again', v_code
        using errcode = '55000';
    end if;

    raise exception 'An organisation with code % already exists', v_code
      using errcode = '23505';
  end if;

  if not exists (
    select 1 from public.profiles p
     where p.id = p_office_holder and p.status = 'active'
  ) then
    raise exception 'The office holder must have an active profile'
      using errcode = '22023';
  end if;

  if not exists (
    select 1 from public.profiles p
     where p.id = p_chair_holder and p.status = 'active'
  ) then
    raise exception 'The chair holder must have an active profile'
      using errcode = '22023';
  end if;

  if not exists (
    select 1
      from public.user_roles ur
     where ur.user_id = p_chair_holder
       and ur.role_key = 'prof'
       and (ur.expires_at is null or ur.expires_at > now())
  ) then
    raise exception 'The chair holder must hold the professor role'
      using errcode = '22023';
  end if;

  insert into public.org_units (code, name, kind, parent_id, logo_path)
  values (v_code, v_name, p_kind, p_parent, v_logo)
  returning id into v_org;

  -- Memberships are what grant org-scoped reads; a profile home org is not
  -- authority. The first live membership of a holder stays primary.
  foreach v_holder in array array[p_office_holder, p_chair_holder]
  loop
    if not exists (
      select 1
        from public.org_memberships m
       where m.org_id = v_org
         and m.user_id = v_holder
         and m.status = 'active'
    ) then
      v_member_type := case
        when exists (
          select 1 from public.user_roles ur
           where ur.user_id = v_holder
             and ur.role_key in ('prof', 'chair')
             and (ur.expires_at is null or ur.expires_at > now())
        ) then 'faculty'
        when exists (
          select 1 from public.user_roles ur
           where ur.user_id = v_holder
             and ur.role_key in ('office', 'super_admin')
             and (ur.expires_at is null or ur.expires_at > now())
        ) then 'staff'
        when exists (
          select 1 from public.user_roles ur
           where ur.user_id = v_holder
             and ur.role_key in (
               'phd', 'iphd', 'joint_phd', 'mtech', 'mtech_coursework', 'btech', 'msc'
             )
             and (ur.expires_at is null or ur.expires_at > now())
        ) then 'scholar'
        when exists (
          select 1 from public.user_roles ur
           where ur.user_id = v_holder
             and ur.role_key = 'project_staff'
             and (ur.expires_at is null or ur.expires_at > now())
        ) then 'project_staff'
        when exists (
          select 1 from public.user_roles ur
           where ur.user_id = v_holder
             and ur.role_key = 'intern'
             and (ur.expires_at is null or ur.expires_at > now())
        ) then 'intern'
        else 'staff'
      end;

      insert into public.org_memberships (
        org_id, user_id, member_type, is_primary, status, effective_from
      ) values (
        v_org,
        v_holder,
        v_member_type,
        not exists (
          select 1
            from public.org_memberships m
           where m.user_id = v_holder
             and m.is_primary
             and m.status = 'active'
             and m.effective_to is null
        ),
        'active',
        current_date
      );
    end if;
  end loop;

  -- One live seat per (org, role), enforced by the exclusion constraint and the
  -- one-open-seat index; a new org has neither row yet.
  insert into public.org_role_seats (org_id, role_key, holder_id, starts_on, created_by)
  values
    (v_org, 'office', p_office_holder, current_date, v_uid),
    (v_org, 'chair',  p_chair_holder,  current_date, v_uid);

  update public.org_units
     set setup_completed_at = now(),
         setup_by = v_uid,
         updated_at = now()
   where id = v_org;

  insert into public.audit_log (
    actor_id, actor_role, action, entity_type, entity_id, after, org_id
  ) values (
    v_uid,
    'super_admin',
    'org.setup',
    'org_unit',
    v_org::text,
    jsonb_build_object(
      'code', v_code,
      'name', v_name,
      'kind', p_kind,
      'parent_id', p_parent,
      'logo_path', v_logo,
      'office_holder', p_office_holder,
      'chair_holder', p_chair_holder,
      'mailbox_created', false,
      'account_created', false
    ),
    v_org
  );

  return v_org;
end;
$$;

comment on function public.setup_org(text, text, text, uuid, text, uuid, uuid) is
  'One-time organisation setup: org row, office/chair seats and holder memberships. Never creates an account, password or mailbox.';

revoke all on function public.setup_org(text, text, text, uuid, text, uuid, uuid)
  from public, anon;
grant execute on function public.setup_org(text, text, text, uuid, text, uuid, uuid)
  to authenticated, service_role;

-- =============================================================================
--  3. PLATFORM CHANGELOG
-- =============================================================================

alter table public.announcements
  drop constraint if exists announcements_kind;

alter table public.announcements
  add constraint announcements_kind
  check (kind in ('news', 'notice', 'urgent', 'digest', 'changelog'));

comment on constraint announcements_kind on public.announcements is
  'Announcement kinds. `changelog` is reserved for the platform console.';

create index if not exists announcements_changelog_published_idx
  on public.announcements (published_at desc)
  where kind = 'changelog' and status = 'published';

-- A platform changelog belongs to no single org, so the org-keyed insert rule
-- cannot express it. This permissive policy adds the super-admin case; every
-- other author's rule stays in place.
drop policy if exists announcements_changelog_insert on public.announcements;
create policy announcements_changelog_insert on public.announcements
  for insert to authenticated
  with check (
    app.has_role('super_admin')
    and kind = 'changelog'
  );

drop policy if exists announcements_changelog_update on public.announcements;
create policy announcements_changelog_update on public.announcements
  for update to authenticated
  using (
    app.has_role('super_admin')
    and kind = 'changelog'
  )
  with check (
    app.has_role('super_admin')
    and kind = 'changelog'
  );

-- Published changelogs are platform-wide: a member of any org may read them.
-- This is an additional SELECT policy, so it cannot hide a row the other
-- policies already return.
drop policy if exists announcements_changelog_select on public.announcements;
create policy announcements_changelog_select on public.announcements
  for select to authenticated
  using (
    app.can_access_portal()
    and kind = 'changelog'
    and status = 'published'
  );
