-- ============================================================================
--  CQST Portal - 0067_live_suite_fixes.sql
--
--  Defects found by running `npm run test:rls` against a real Postgres for the
--  first time (2026-12-13). Each fix is the database contract the failing check
--  asserts; none of them relaxes a rule.
--
--    1. `public.directory` exposed every profile except `suspended`. The
--       directory is an institutional lookup for active people, so `on_hold`,
--       `blocked` and `alumni` must not appear either (audit 01).
--    2. `app.can_view_announcement()` lost the `announcement_targets` predicate
--       when a later migration recreated it: a role-targeted notice was visible
--       to every member. Restore the 0015 targeting rules inside the current
--       org-aware function.
--    3. `public.leave_balance_for()` hard-coded 30 days for a person with no
--       balance row yet. 0032 derives 20 for project staff; the read path and
--       the write path must agree.
--    4. `claim_approvals_read` still asked the legacy global office/chair role,
--       so a seat-only reviewer could insert a decision (the insert policy was
--       fixed in 0055) and then fail its own `insert ... returning` because the
--       row was invisible. Read authority follows the live seat, like the write
--       policy.
--
--  Forward-only and idempotent (`create or replace`, `drop policy if exists`).
--  No organisation, account or mailbox is created.
-- ============================================================================

set search_path = public, extensions, pg_temp;

-- ============================================================================
--  1. DIRECTORY: ACTIVE PEOPLE ONLY
-- ============================================================================

create or replace view public.directory
with (security_invoker = false)
as
  select
    p.id,
    p.email::text as email,
    p.full_name,
    p.display_name,
    p.role_title,
    p.department,
    p.avatar_path
  from public.profiles p
  where p.status = 'active'
    and p.org_id is not null
    and app.is_org_member(p.org_id)
    and app.is_member()
    and app.has_active_student_access(auth.uid());

comment on view public.directory is
  'Institutional directory of active members, scoped to the caller''s orgs and the course-based student access boundary. Excludes phone, roll number and status.';

revoke all on public.directory from anon;
grant select on public.directory to authenticated, service_role;

-- ============================================================================
--  2. ANNOUNCEMENT TARGETING
-- ============================================================================
-- Same shape as 0015, with the 0045/0060 org gate kept. `audience = 'all'`
-- needs no target row; every other published notice must name the caller
-- through `announcement_targets`.

create or replace function app.can_view_announcement(p_announcement uuid)
returns boolean
language sql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
  select exists (
    select 1
    from public.announcements a
    where a.id = p_announcement
      and (
        app.has_role('super_admin')
        or (
          a.org_id is not null
          and app.is_org_member(a.org_id)
          and (
            a.created_by = auth.uid()
            or app.is_org_office(a.org_id)
            or app.is_org_chair(a.org_id)
            or (
              a.status = 'published'
              and (a.published_at is null or a.published_at <= now())
              and (a.expires_at is null or a.expires_at > now())
              and (
                a.audience = 'all'
                or exists (
                  select 1
                  from public.announcement_targets t
                  where t.announcement_id = a.id
                    and (
                      t.target_type = 'all'
                      or (t.target_type = 'role' and app.has_role(t.target_value))
                      or (t.target_type = 'user' and t.target_value = auth.uid()::text)
                      or (
                        t.target_type = 'advisor_group'
                        and t.target_value ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
                        and (
                          t.target_value::uuid = auth.uid()
                          or exists (
                            select 1
                            from public.advisor_assignments aa
                            where aa.advisor_id = t.target_value::uuid
                              and aa.student_id = auth.uid()
                              and aa.effective_from <= current_date
                              and (aa.effective_to is null or aa.effective_to >= current_date)
                          )
                        )
                      )
                      or (
                        t.target_type = 'project'
                        and t.target_value ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
                        and exists (
                          select 1
                          from public.project_members pm
                          where pm.project_id = t.target_value::uuid
                            and pm.user_id = auth.uid()
                            and pm.status = 'active'
                        )
                      )
                    )
                )
              )
            )
          )
        )
      )
  );
$$;

comment on function app.can_view_announcement(uuid) is
  'Published notices are org-scoped and honour announcement_targets; authors and the office/chair always see their own org rows.';

-- ============================================================================
--  3. LEAVE BALANCE READ MATCHES THE ENTITLEMENT WRITE
-- ============================================================================

create or replace function public.leave_balance_for(
  p_user uuid default null::uuid,
  p_year text default null::text
)
returns json
language plpgsql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_uid   uuid := auth.uid();
  v_user  uuid := coalesce(p_user, auth.uid());
  v_year  text := coalesce(p_year, app.academic_year_for(current_date));
  v_row   public.leave_balances%rowtype;
  v_days  numeric(6, 2);
begin
  if v_uid is null then
    raise exception 'Not authenticated' using errcode = '28000';
  end if;

  if not app.can_access_portal() then
    raise exception 'Forbidden' using errcode = '42501';
  end if;

  if v_user <> v_uid
     and not (
       app.is_advisor_viewer_of(v_user)
       or app.is_advisor_delegate_for(v_user)
       or app.is_project_lead_of(v_uid, v_user)
       or app.has_any(array['chair', 'office', 'super_admin'])
     ) then
    raise exception 'Not authorised to read this balance' using errcode = '42501';
  end if;

  select * into v_row
  from public.leave_balances b
  where b.user_id = v_user and b.academic_year = v_year;

  if not found then
    -- No row yet: report the same default the balance trigger will write, so a
    -- project staff member sees 20 rather than 30 before the first submission.
    v_days := app.default_entitlement(v_user);
    return jsonb_build_object(
      'user_id', v_user,
      'academic_year', v_year,
      'entitled_days', v_days,
      'used_days', 0,
      'pending_days', 0,
      'carry_forward_days', 0,
      'available_days', v_days,
      'had_record', false
    );
  end if;

  return jsonb_build_object(
    'user_id', v_row.user_id,
    'academic_year', v_row.academic_year,
    'entitled_days', v_row.entitled_days,
    'used_days', v_row.used_days,
    'pending_days', v_row.pending_days,
    'carry_forward_days', v_row.carry_forward_days,
    'available_days',
      v_row.entitled_days + v_row.carry_forward_days - v_row.used_days - v_row.pending_days,
    'had_record', true
  );
end;
$$;

comment on function public.leave_balance_for(uuid, text) is
  'Balance read; the no-row default is app.default_entitlement() (30 scholars, 20 project staff), matching the write trigger.';

-- ============================================================================
--  4. CLAIM APPROVAL READ FOLLOWS THE LIVE SEAT
-- ============================================================================

drop policy if exists claim_approvals_read on public.claim_approvals;
create policy claim_approvals_read on public.claim_approvals
  for select to authenticated
  using (
    exists (
      select 1
      from public.claims c
      where c.id = claim_approvals.claim_id
        and app.is_org_member(c.org_id)
        and (
          c.claimant_id = auth.uid()
          or c.raised_by = auth.uid()
          or app.is_advisor_of(c.claimant_id)
          or app.is_org_office(c.org_id)
          or app.is_org_chair(c.org_id)
          or app.has_role('super_admin')
        )
    )
  );

comment on policy claim_approvals_read on public.claim_approvals is
  'The claimant, raiser, guide, or the live office/chair seat in the claim org may read the decision trail (0067).';
