-- ============================================================================
--  CQST Portal - 0038_scholar_role_claim_eligibility.sql
--
--  The onboarding scholar roles (iPhD, Joint PhD, M.Tech coursework/M.Sc.)
--  could not raise a reimbursement claim because `claims_insert` listed only
--  phd / mtech / postdoc / project_staff / prof. Add them.
-- ============================================================================

drop policy if exists claims_insert on public.claims;
create policy claims_insert on public.claims
  for insert to authenticated
  with check (
    app.is_member()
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
