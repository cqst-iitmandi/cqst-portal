-- =============================================================================
--  CQST Portal - 0013_leave_select_returning.sql
--
--  Symptom: every leave insert failed with
--    "new row violates row-level security policy for table leave_requests"
--  even though the INSERT policy was satisfied.
--
--  Cause: PostgREST uses `INSERT ... RETURNING`, and PostgreSQL applies the
--  SELECT policy to the returned row. That policy called
--  `app.can_view_leave(id)`, which runs `select ... from leave_requests where
--  id = ...` — and a row created by the same command is not yet visible to that
--  inner query. The SELECT check therefore failed, taking the insert with it.
--
--  Fix: express self-visibility with the row's own columns, which PostgreSQL
--  evaluates directly against the new row. The advisor/privileged branches stay
--  as function calls because they never query this table by id.
-- =============================================================================

drop policy if exists leave_requests_select on public.leave_requests;

create policy leave_requests_select on public.leave_requests
  for select to authenticated
  using (
    applicant_id = auth.uid()
    or raised_by = auth.uid()
    or app.is_advisor_of(applicant_id)
    or app.has_any(array['chair', 'office', 'super_admin'])
  );

-- The same trap exists for approvals: keep the row-visible helper, but allow
-- the two direct cases (own approval, own request) without a self-query.
drop policy if exists leave_approvals_select on public.leave_approvals;

create policy leave_approvals_select on public.leave_approvals
  for select to authenticated
  using (
    approver_id = auth.uid()
    or exists (
      select 1
      from public.leave_requests r
      where r.id = leave_approvals.request_id
        and (
          r.applicant_id = auth.uid()
          or r.raised_by = auth.uid()
          or app.is_advisor_of(r.applicant_id)
          or app.has_any(array['chair', 'office', 'super_admin'])
        )
    )
  );
