-- =============================================================================
--  CQST Portal - 0012_leave_delegate_fix.sql
--
--  A stage-1 delegate (assigned by an absent advisor) could insert the approval
--  row but not advance the request, because the WITH CHECK on the request update
--  only named the primary roles. That left an orphan approval row.
-- =============================================================================

drop policy if exists leave_requests_update_decision on public.leave_requests;

create policy leave_requests_update_decision on public.leave_requests
  for update to authenticated
  using (app.can_approve_leave(id))
  with check (
    app.has_any(array['chair', 'office', 'prof', 'super_admin'])
    or app.is_delegate_for(applicant_id)
    or app.is_chair_delegate()
  );
