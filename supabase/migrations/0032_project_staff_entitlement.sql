-- ============================================================================
--  CQST Portal - 0032_project_staff_entitlement.sql
--
--  The official SRIC form grants project staff 20 days a year, while scholars
--  get 30. `leave_balances.entitled_days` defaulted to 30 for everyone, so a
--  project staff member could draw the scholar quota.
--
--  The entitlement is role-derived at balance creation, with the existing
--  manual override (`override_reason`) still winning. `leave_balance_for()`
--  returns the same default before a row exists, so validation and the
--  dashboard agree with the write path.
-- ============================================================================

create or replace function app.default_entitlement(p_user uuid)
returns numeric
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select case
    when exists (
      select 1
      from public.user_roles ur
      where ur.user_id = p_user
        and ur.role_key = 'project_staff'
        and (ur.expires_at is null or ur.expires_at > now())
    )
    and not exists (
      select 1
      from public.user_roles ur
      where ur.user_id = p_user
        and ur.role_key in ('phd', 'mtech', 'postdoc', 'prof', 'office', 'chair', 'super_admin')
        and (ur.expires_at is null or ur.expires_at > now())
    ) then 20
    else 30
  end;
$$;

create or replace function app.set_leave_balance_entitlement()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  -- A manual override (recorded with a reason and an approver) is authoritative.
  if new.override_reason is null and new.entitled_days = 30 then
    new.entitled_days := app.default_entitlement(new.user_id);
  end if;
  return new;
end;
$$;

drop trigger if exists trg_leave_balances_entitlement on public.leave_balances;
create trigger trg_leave_balances_entitlement
  before insert on public.leave_balances
  for each row execute function app.set_leave_balance_entitlement();

-- Existing rows that still carry the default. The guard keeps a row whose
-- committed days exceed 20 on its current entitlement rather than failing the
-- balance check constraint.
update public.leave_balances b
   set entitled_days = 20,
       updated_at = now()
 where b.override_reason is null
   and b.entitled_days = 30
   and app.default_entitlement(b.user_id) = 20
   and b.used_days + b.pending_days <= 20 + b.carry_forward_days;

-- The RPC materialises a default before a balance row exists. It must use the
-- same role rule, otherwise a project staff request is validated against 30.
create or replace function public.leave_balance_for(
  p_user uuid default null,
  p_year text default null
)
returns json
language plpgsql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_uid      uuid := auth.uid();
  v_user     uuid := coalesce(p_user, auth.uid());
  v_year     text := coalesce(p_year, app.academic_year_for(current_date));
  v_row      public.leave_balances%rowtype;
  v_entitled numeric;
begin
  if v_uid is null then
    raise exception 'Not authenticated' using errcode = '28000';
  end if;

  if not app.can_access_portal() then
    raise exception 'Forbidden' using errcode = '42501';
  end if;

  if v_user <> v_uid
     and not (
       app.is_advisor_of(v_user)
       or app.is_advisor_delegate_for(v_user)
       or app.has_any(array['chair', 'office', 'super_admin'])
     ) then
    raise exception 'Not authorised to read this balance' using errcode = '42501';
  end if;

  select * into v_row
  from public.leave_balances b
  where b.user_id = v_user and b.academic_year = v_year;

  if not found then
    v_entitled := app.default_entitlement(v_user);
    return json_build_object(
      'user_id', v_user,
      'academic_year', v_year,
      'entitled_days', v_entitled,
      'used_days', 0,
      'pending_days', 0,
      'carry_forward_days', 0,
      'available_days', v_entitled,
      'had_record', false
    );
  end if;

  return json_build_object(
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
