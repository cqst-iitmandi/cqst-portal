-- ============================================================================
--  CQST Portal - 0035_committee_policy_recursion.sql
--
--  `scholar_committees` and `scholar_committee_members` SELECT policies each
--  queried the other table, so every committee read raised
--  "infinite recursion detected in policy". The visibility rule now lives in
--  two security-definer helpers that read the tables directly (bypassing RLS).
-- ============================================================================

create or replace function app.is_committee_member(p_committee uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1
    from public.scholar_committee_members m
    where m.committee_id = p_committee
      and m.user_id = auth.uid()
  );
$$;

create or replace function app.can_view_committee(p_committee uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select app.can_access_portal()
     and (
       app.has_any(array['office', 'chair', 'super_admin'])
       or exists (
         select 1
         from public.scholar_committees c
         where c.id = p_committee
           and (c.scholar_id = auth.uid() or app.is_advisor_of(c.scholar_id))
       )
       or app.is_committee_member(p_committee)
     );
$$;

drop policy if exists committees_read on public.scholar_committees;
create policy committees_read on public.scholar_committees
  for select to authenticated
  using (app.can_view_committee(id));

drop policy if exists committee_members_read on public.scholar_committee_members;
create policy committee_members_read on public.scholar_committee_members
  for select to authenticated
  using (app.can_view_committee(committee_id));
