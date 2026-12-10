-- =============================================================================
--  CQST Portal - 0016_account_corrections.sql
--
--  1. Only one chair may hold the role at a time.
--  2. Students must never hold chair or faculty roles; the bulk seed and the
--     demo data granted some by mistake.
-- =============================================================================

-- Exactly one live chair.
create unique index if not exists one_live_chair
  on public.user_roles (role_key)
  where role_key = 'chair' and expires_at is null;

-- Remove elevated roles from student accounts.
delete from public.user_roles ur
using public.profiles p
where p.id = ur.user_id
  and p.email like '%@students.iitmandi.ac.in'
  and ur.role_key in ('chair', 'prof', 'office', 'super_admin');

-- Everyone on a student address is a scholar.
insert into public.user_roles (user_id, role_key, granted_by)
select p.id, 'phd', null
from public.profiles p
where p.email like '%@students.iitmandi.ac.in'
  and not exists (
    select 1 from public.user_roles ur
    where ur.user_id = p.id and ur.role_key in ('phd', 'mtech')
  )
and not exists (
  select 1 from public.user_roles ur
  where ur.user_id = p.id and ur.role_key in ('chair', 'prof', 'office', 'super_admin')
);

comment on index public.one_live_chair is
  'At most one chair without an expiry date; the transfer action closes the old grant first.';
