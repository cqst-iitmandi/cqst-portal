-- ============================================================================
--  CQST Portal - 0024_rbac_postdoc_resources_manager_fixes.sql
--  1. Add secondary role `resources_manager` (rank 45)
--  2. Fix missing `postdoc` role in leave_types & leave_requests_insert
--  3. Office leave control: subordinate leave, raise-back (return) with strong
--     reason, and time-based/emergency support
--  4. Claims: add `super_admin` override at guide stage
-- ============================================================================

-- 1. Secondary role: resources_manager
insert into public.roles (key, label, rank, description, is_system)
values (
  'resources_manager',
  'Resources Manager',
  45,
  'Secondary role: manages shared/role-based resources, access approvals, and computation job scheduling.',
  true
)
on conflict (key) do update
  set label = excluded.label,
      rank = excluded.rank,
      description = excluded.description;

-- 2. Fix missing `postdoc` in leave_types.applicable_roles
update public.leave_types
set applicable_roles = array_append(applicable_roles, 'postdoc')
where applicable_roles is not null
  and 'phd' = any(applicable_roles)
  and not ('postdoc' = any(applicable_roles));

-- 3. Fix leave_requests_insert to include `postdoc`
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
        and app.has_any(array['phd', 'mtech', 'postdoc', 'project_staff', 'office', 'prof'])
        and not app.has_role('chair')
      )
      or app.has_any(array['office', 'super_admin'])
    )
  );

-- 4. Office leave control:
--    - `office` can act at stage 1 for faculty, office staff, and any direct
--      report (`app.is_advisor_of(v_applicant)`), plus time-based/emergency
--      requests (`emergency_exception = true`).
--    - `office` can raise-back (return) any in-review or approved leave request
--      with a strong reason (enforced in `leave_requests_update_decision`).
create or replace function app.can_approve_leave(p_request uuid)
returns boolean
language plpgsql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_status public.leave_status;
  v_applicant uuid;
  v_emergency boolean;
  v_is_prof boolean;
  v_is_office boolean;
begin
  if not app.is_member() then
    return false;
  end if;

  select r.status, r.applicant_id, coalesce(r.emergency_exception, false)
    into v_status, v_applicant, v_emergency
    from public.leave_requests r
   where r.id = p_request;

  if not found then
    return false;
  end if;

  if v_applicant = auth.uid() then
    return false;
  end if;

  if v_status not in ('advisor_review', 'chair_review') then
    return false;
  end if;

  if v_status = 'advisor_review' then
    select exists (
      select 1
      from public.user_roles ur
      where ur.user_id = v_applicant
        and ur.role_key = 'prof'
        and (ur.expires_at is null or ur.expires_at > now())
    ) into v_is_prof;

    select exists (
      select 1
      from public.user_roles ur
      where ur.user_id = v_applicant
        and ur.role_key = 'office'
        and (ur.expires_at is null or ur.expires_at > now())
    ) into v_is_office;

    if v_is_prof or v_is_office then
      return app.has_any(array['office', 'chair', 'super_admin']);
    end if;

    if v_emergency and app.has_role('office') then
      return true;
    end if;

    return app.is_advisor_of(v_applicant)
        or app.is_advisor_delegate_for(v_applicant)
        or app.has_any(array['chair', 'super_admin'])
        or app.is_chair_delegate();
  end if;

  -- Stage 2 (chair_review): chair, super_admin, chair delegate, or office
  -- supporting a time-based / emergency request.
  if v_emergency and app.has_role('office') then
    return true;
  end if;

  return app.has_any(array['chair', 'super_admin']) or app.is_chair_delegate();
end;
$$;

-- Allow office to also raise-back (return) an approved or in-review leave
drop policy if exists leave_requests_update_decision on public.leave_requests;
create policy leave_requests_update_decision on public.leave_requests
  for update to authenticated
  using (
    app.is_member()
    and (
      app.can_approve_leave(id)
      or (
        app.has_any(array['office', 'super_admin'])
        and applicant_id <> auth.uid()
        and status in ('advisor_review', 'chair_review', 'approved')
      )
    )
  )
  with check (
    app.is_member()
    and applicant_id <> auth.uid()
    and status in ('advisor_review', 'chair_review', 'approved', 'returned', 'rejected')
    and (
      app.has_any(array['chair', 'office', 'prof', 'super_admin'])
      or app.is_advisor_delegate_for(applicant_id)
      or app.is_chair_delegate()
    )
  );

-- Allow office to record a `return` entry in `leave_approvals` when raising back
drop policy if exists leave_approvals_insert on public.leave_approvals;
create policy leave_approvals_insert on public.leave_approvals
  for insert to authenticated
  with check (
    app.is_member()
    and approver_id = auth.uid()
    and (
      app.can_approve_leave(request_id)
      or (
        decision = 'return'
        and app.has_any(array['office', 'super_admin'])
        and exists (
          select 1 from public.leave_requests r
          where r.id = leave_approvals.request_id
            and r.applicant_id <> auth.uid()
            and r.status in ('advisor_review', 'chair_review', 'approved')
        )
      )
    )
  );

-- 5. Claims: allow super_admin to decide at guide stage as well
drop policy if exists claims_update_guide on public.claims;
create policy claims_update_guide on public.claims
  for update to authenticated
  using (
    app.is_member()
    and claimant_id <> auth.uid()
    and route in ('guide', 'guide_chair')
    and stage = 1
    and status = 'submitted'
    and (
      app.is_advisor_of(claimant_id)
      or app.has_role('super_admin')
    )
  )
  with check (
    app.is_member()
    and claimant_id <> auth.uid()
    and (
      app.is_advisor_of(claimant_id)
      or app.has_role('super_admin')
    )
    and status in ('submitted', 'under_review', 'approved', 'rejected')
  );
