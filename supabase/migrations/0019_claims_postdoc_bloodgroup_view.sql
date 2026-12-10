-- =============================================================================
--  CQST Portal - 0019_claims_postdoc_bloodgroup_view.sql
-- =============================================================================

-- A postdoc could reach the claim form but the insert policy refused the row.
drop policy if exists claims_insert on public.claims;

create policy claims_insert on public.claims
  for insert to authenticated
  with check (
    app.is_member()
    and status in ('draft', 'submitted')
    and raised_by = auth.uid()
    and on_behalf_of = claimant_id
    and (
      (
        claimant_id = auth.uid()
        and app.has_any(array['phd', 'mtech', 'postdoc', 'project_staff', 'prof'])
      )
      or app.has_any(array['office', 'chair', 'super_admin'])
    )
  );

-- Blood group: the app restricts to eight values; make the database agree.
alter table public.profiles
  drop constraint if exists profiles_blood_group_check;

alter table public.profiles
  add constraint profiles_blood_group_check
  check (
    blood_group is null
    or blood_group in ('A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-')
  );

-- A scholar may see the name and title of their own guide without gaining
-- read access to the guide's personal row.
create or replace view public.my_guides as
select
  p.id,
  p.full_name,
  p.display_name,
  p.role_title,
  aa.is_primary,
  aa.status,
  aa.effective_from
from public.profiles p
join public.advisor_assignments aa on aa.advisor_id = p.id
where aa.student_id = auth.uid()
  and aa.effective_to is null
  and aa.status = 'accepted';

grant select on public.my_guides to authenticated;

comment on view public.my_guides is
  'The signed-in scholar''s accepted guides, limited to name, title and assignment state.';
