-- ============================================================================
--  CQST Portal - 0029_claims_self_claim_guard.sql
--
--  The proxy branch of `claims_insert` let office/chair/super_admin raise a
--  claim for themselves, which makes them both claimant and decider. The
--  branch exists to raise a claim on behalf of someone else, so it now
--  requires a different claimant.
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
        and app.has_any(array['phd', 'mtech', 'postdoc', 'project_staff', 'prof'])
      )
      or (
        claimant_id <> auth.uid()
        and app.has_any(array['office', 'chair', 'super_admin'])
      )
    )
  );
