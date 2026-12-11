-- ============================================================================
--  CQST Portal - 0037_scholar_role_leave_eligibility.sql
--
--  The onboarding roles `iphd`, `joint_phd` and `mtech_coursework` are
--  scholars, but `leave_types.applicable_roles` and the insert policy still
--  listed only phd / mtech / postdoc / project_staff. Add the new roles
--  wherever PhD is eligible and let them raise their own leave.
-- ============================================================================

update public.leave_types
   set applicable_roles = (
     select array_agg(distinct role_key order by role_key)
     from unnest(applicable_roles || array['iphd', 'joint_phd', 'mtech_coursework']) as role_key
   )
 where applicable_roles is not null
   and 'phd' = any(applicable_roles);

drop policy if exists leave_requests_insert on public.leave_requests;
create policy leave_requests_insert on public.leave_requests
  for insert to authenticated
  with check (
    app.is_member()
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
