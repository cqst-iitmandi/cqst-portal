-- ============================================================================
--  CQST Portal - 0034_onboarding_form_support.sql
--
--  Support for the public /join onboarding form:
--
--   1. `ta_guide_id` on an application (TA guide recorded separately from the
--      academic guide; the two are not always the same person).
--   2. `prof_groups.code` so a faculty applicant can quote the group code and
--      the office can match it to an existing group.
--   3. A reference trigger for `CQST/APP/YYYY/NNNN`, the same counter the leave,
--      claim, booking and meeting flows use.
--   4. `resources_select` restricted to CQST-affiliated accounts, so an SPS /
--      SCEE / SMSS affiliate with a portal login cannot read CQST's lab and
--      compute inventory. Staff keep their existing write policy.
-- ============================================================================

-- ── 1. TA guide ────────────────────────────────────────────────────────────
alter table public.onboarding_applications
  add column if not exists ta_guide_id uuid references public.profiles (id) on delete set null;

create index if not exists onboarding_ta_guide_idx
  on public.onboarding_applications (ta_guide_id)
  where ta_guide_id is not null;

-- ── 2. Group code ──────────────────────────────────────────────────────────
alter table public.prof_groups
  add column if not exists code text;

-- Case-insensitive uniqueness: 'QC-LAB' and 'qc-lab' are the same group code.
create unique index if not exists prof_groups_code_uidx
  on public.prof_groups (upper(code))
  where code is not null;

-- ── 3. Application reference ───────────────────────────────────────────────
-- Mirrors `app.set_leave_ref()` (0001_schema.sql): the reference is minted only
-- when the caller did not supply one, so a replayed insert cannot rename an
-- application. `updated_at` is stamped on insert too, so a row created inside a
-- long transaction never looks stale.
create or replace function app.set_onboarding_ref()
returns trigger
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
begin
  if new.ref is null then
    new.ref := app.next_ref('CQST/APP', extract(year from now())::int);
  end if;
  new.updated_at := now();
  return new;
end;
$$;

comment on function app.set_onboarding_ref() is
  'BEFORE INSERT trigger: mints CQST/APP/YYYY/NNNN when ref is null and stamps updated_at.';

drop trigger if exists onboarding_applications_ref on public.onboarding_applications;
create trigger onboarding_applications_ref
  before insert on public.onboarding_applications
  for each row execute function app.set_onboarding_ref();

-- Updates keep `updated_at` honest even though the insert trigger above only
-- runs on INSERT.
drop trigger if exists onboarding_applications_updated_at on public.onboarding_applications;
create trigger onboarding_applications_updated_at
  before update on public.onboarding_applications
  for each row execute function app.set_updated_at();

-- ── 4. Resources are a CQST facility ───────────────────────────────────────
-- A portal account is not the same thing as CQST affiliation: SPS, SCEE and
-- SMSS members may use the portal but do not share CQST's lab, server and
-- equipment inventory. Staff (resources manager, office, chair, super admin)
-- keep full read; everyone else must also be CQST-affiliated.
drop policy if exists resources_select on public.resources;
create policy resources_select on public.resources
  for select to authenticated
  using (
    app.can_access_portal()
    and exists (
      select 1
      from public.profiles p
      where p.id = auth.uid()
        and p.affiliation = 'cqst'
    )
    and (
      app.has_any(array['resources_manager', 'office', 'chair', 'super_admin'])
      or access_scope = 'common'
      or (access_scope = 'role_based' and app.has_any(allowed_roles))
      or (access_scope = 'user_specific' and auth.uid() = any(allowed_user_ids))
    )
  );

-- Writes stay staff-only; this recreates the 0025 policy unchanged so the file
-- is self-contained when applied to a database that missed it.
drop policy if exists resources_write on public.resources;
create policy resources_write on public.resources
  for all to authenticated
  using (app.is_member() and app.has_any(array['resources_manager', 'super_admin', 'chair']))
  with check (app.is_member() and app.has_any(array['resources_manager', 'super_admin', 'chair']));
