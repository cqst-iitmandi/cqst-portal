-- ============================================================================
--  CQST Portal - 0074_seat_target_eligibility.sql
--
--  Last residual from the multi-org audit (M1 follow-up). 0071 stopped an office
--  seat from installing a chair in `transfer_chair`, but the generic
--  `transfer_org_seat()` path still accepted any active member as the incoming
--  chair (a scholar), and any active member as the incoming office, bypassing
--  the professor/staff eligibility the UI and `transfer_chair` enforce.
--
--  `transfer_org_seat()` is renamed to `public.app_transfer_org_seat()` and an
--  authority wrapper of the same name validates the target first. The wrapper
--  keeps the original body untouched (atomic seat close/insert, legacy marker,
--  audit) and is the only callable form. A re-run skips the rename.
--
--  The no-op path is preserved: re-seating the current holder returns the live
--  seat before any eligibility check, exactly as before.
--
--  Forward-only and idempotent. No organisation, account or mailbox is created.
-- ============================================================================

set search_path = public, extensions, pg_temp;

do $$
begin
  if to_regprocedure('public.app_transfer_org_seat(uuid,text,uuid,date,text)') is null
     and to_regprocedure('public.transfer_org_seat(uuid,text,uuid,date,text)') is not null then
    alter function public.transfer_org_seat(uuid, text, uuid, date, text)
      rename to app_transfer_org_seat;
  end if;
end;
$$;

-- ============================================================================
--  1. TARGET ELIGIBILITY
-- ============================================================================

create or replace function app.assert_seat_target(
  p_org uuid,
  p_role text,
  p_holder uuid,
  p_effective_on date
)
returns void
language plpgsql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_on date := coalesce(p_effective_on, current_date);
begin
  if p_org is null or p_role is null or p_role not in ('office', 'chair') then
    raise exception 'A valid org and office/chair role are required'
      using errcode = '22023';
  end if;

  if p_holder is null then
    raise exception 'A holder is required' using errcode = '22023';
  end if;

  -- Re-seating the current holder is the idempotent no-op path; the original
  -- function returns the live seat without changing anything.
  if exists (
    select 1
    from public.org_role_seats s
    where s.org_id = p_org
      and s.role_key = p_role
      and s.holder_id = p_holder
      and s.starts_on <= v_on
      and (s.ends_on is null or s.ends_on > v_on)
  ) then
    return;
  end if;

  if p_role = 'chair' then
    if not exists (
      select 1
      from public.user_roles ur
      where ur.user_id = p_holder
        and ur.role_key = 'prof'
        and (ur.expires_at is null or ur.expires_at > now())
    ) then
      raise exception 'The chair must hold the professor role' using errcode = '22023';
    end if;

    if exists (
      select 1
      from public.user_roles ur
      where ur.user_id = p_holder
        and ur.role_key in ('chair', 'super_admin')
        and (ur.expires_at is null or ur.expires_at > now())
    ) then
      raise exception 'The target already holds chair or super_admin' using errcode = '22023';
    end if;
  else
    if not exists (
      select 1
      from public.org_memberships m
      where m.org_id = p_org
        and m.user_id = p_holder
        and m.member_type in ('staff', 'faculty')
        and m.status = 'active'
        and m.effective_from <= v_on
        and (m.effective_to is null or m.effective_to >= v_on)
    ) then
      raise exception 'The office holder must be staff or faculty of the organisation'
        using errcode = '22023';
    end if;
  end if;
end;
$$;

comment on function app.assert_seat_target(uuid, text, uuid, date) is
  'Chair targets must hold the professor role and not already hold chair/super_admin; office targets must be active staff/faculty of the org (0074).';

revoke all on function app.assert_seat_target(uuid, text, uuid, date) from public, anon, authenticated;
grant execute on function app.assert_seat_target(uuid, text, uuid, date) to service_role;

-- ============================================================================
--  2. THE CALLABLE WRAPPER
-- ============================================================================

revoke all on function public.app_transfer_org_seat(uuid, text, uuid, date, text)
  from public, anon, authenticated;
grant execute on function public.app_transfer_org_seat(uuid, text, uuid, date, text)
  to service_role;

create or replace function public.transfer_org_seat(
  p_org uuid,
  p_role text,
  p_holder uuid,
  p_effective_on date default current_date,
  p_reason text default null
)
returns uuid
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
begin
  perform app.assert_seat_target(p_org, p_role, p_holder, p_effective_on);
  return public.app_transfer_org_seat(p_org, p_role, p_holder, p_effective_on, p_reason);
end;
$$;

comment on function public.transfer_org_seat(uuid, text, uuid, date, text) is
  'Validates the incoming holder against the seat eligibility rule, then runs the atomic 0054 transfer (0074).';

revoke all on function public.transfer_org_seat(uuid, text, uuid, date, text) from public, anon;
grant execute on function public.transfer_org_seat(uuid, text, uuid, date, text)
  to authenticated, service_role;
