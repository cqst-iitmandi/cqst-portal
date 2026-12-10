-- =============================================================================
--  CQST Portal - 0021_chair_prof_exclusive.sql
--
--  A person is either a professor (advisor) or the chairperson, never both:
--  the chair decides, the professor recommends, and one account cannot do both.
--  Enforced with a trigger so no UI path can create the combination.
-- =============================================================================

create or replace function app.enforce_chair_prof_exclusive()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if new.role_key = 'chair' then
    if exists (
      select 1 from public.user_roles ur
      where ur.user_id = new.user_id
        and ur.role_key = 'prof'
        and (ur.expires_at is null or ur.expires_at > now())
    ) then
      raise exception 'A chairperson cannot also hold the professor role'
        using errcode = '23514';
    end if;
  end if;

  if new.role_key = 'prof' then
    if exists (
      select 1 from public.user_roles ur
      where ur.user_id = new.user_id
        and ur.role_key = 'chair'
        and (ur.expires_at is null or ur.expires_at > now())
    ) then
      raise exception 'The chairperson cannot also hold the professor role'
        using errcode = '23514';
    end if;
  end if;

  return new;
end;
$$;

drop trigger if exists user_roles_chair_prof_exclusive on public.user_roles;

create trigger user_roles_chair_prof_exclusive
  before insert or update on public.user_roles
  for each row execute function app.enforce_chair_prof_exclusive();

-- Bring existing data in line: where a person holds both, keep chair and drop prof.
delete from public.user_roles ur
using public.user_roles c
where c.user_id = ur.user_id
  and c.role_key = 'chair'
  and c.expires_at is null
  and ur.role_key = 'prof';
