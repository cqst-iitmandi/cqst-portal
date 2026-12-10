-- =============================================================================
--  CQST Portal - 0014_mtech_role_profile_fields.sql
--  Adds the M.Tech role to the reference table and the profile fields the
--  admission sheet carries (joining date, funding source). The guide is not a
--  profile column: it lives in advisor_assignments, which already preserves
--  history.
-- =============================================================================

insert into public.roles (key, label, rank, description, is_system)
values (
  'mtech',
  'M.Tech (Research) Scholar',
  20,
  'M.Tech by research; scholar-level access, same as a PhD scholar',
  true
)
on conflict (key) do nothing;

alter table public.profiles
  add column if not exists joined_on date;

alter table public.profiles
  add column if not exists funding_source text;

comment on column public.profiles.joined_on is 'Date of joining the programme.';
comment on column public.profiles.funding_source is 'Funding source, e.g. HTRA or a project.';
