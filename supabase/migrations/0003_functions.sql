-- =============================================================================
--  CQST Portal — 0003_functions.sql
--  Read RPCs used by the app shell. Each one:
--    * is SECURITY DEFINER with a pinned search_path,
--    * refuses to run without `auth.uid()`,
--    * refuses to read another person's data unless the caller could read it
--      through RLS anyway.
--  These are the "one round trip" reads PLAN §7 budgets for.
-- =============================================================================

set search_path = public, extensions;

-- -----------------------------------------------------------------------------
--  public.leave_balance_for(user, year)
--  Balance for one academic year, materialising the default (30 days, nothing
--  used) when the scholar has not yet had a balance row created.
-- -----------------------------------------------------------------------------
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
  v_uid  uuid := auth.uid();
  v_user uuid := coalesce(p_user, auth.uid());
  v_year text := coalesce(p_year, app.academic_year_for(current_date));
  v_row  public.leave_balances%rowtype;
begin
  if v_uid is null then
    raise exception 'Not authenticated' using errcode = '28000';
  end if;

  if v_user <> v_uid
     and not (app.is_advisor_of(v_user) or app.has_any(array['chair', 'office', 'super_admin'])) then
    raise exception 'Not authorised to read this balance' using errcode = '42501';
  end if;

  select * into v_row
  from public.leave_balances b
  where b.user_id = v_user and b.academic_year = v_year;

  if not found then
    return json_build_object(
      'user_id', v_user,
      'academic_year', v_year,
      'entitled_days', 30,
      'used_days', 0,
      'pending_days', 0,
      'carry_forward_days', 0,
      'available_days', 30,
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

comment on function public.leave_balance_for(uuid, text) is
  'Balance + available days for one scholar and academic year (PLAN §4.2.1).';

-- -----------------------------------------------------------------------------
--  public.dashboard_summary(user)
--  Everything the dashboard rail needs in one call: balance, the caller's own
--  open requests, the number of approvals waiting *on the caller*, the next 30
--  days of published events, and unread notifications.
-- -----------------------------------------------------------------------------
create or replace function public.dashboard_summary(p_user uuid default null)
returns json
language plpgsql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_uid        uuid := auth.uid();
  v_user       uuid := coalesce(p_user, auth.uid());
  v_year       text;
  v_balance    json;
  v_pending    int;
  v_upcoming   int;
  v_unread     int;
  v_open_own   int;
  v_roles      text[];
begin
  if v_uid is null then
    raise exception 'Not authenticated' using errcode = '28000';
  end if;

  if v_user <> v_uid and not app.has_any(array['chair', 'office', 'super_admin']) then
    raise exception 'Not authorised to read this dashboard' using errcode = '42501';
  end if;

  v_year := app.academic_year_for(current_date);
  v_balance := public.leave_balance_for(v_user, v_year);
  v_roles := app.roles(v_user);

  select count(*) into v_open_own
  from public.leave_requests r
  where r.applicant_id = v_user
    and r.status in ('submitted', 'advisor_review', 'chair_review');

  select count(*) into v_pending
  from public.leave_requests r
  where r.status in ('submitted', 'advisor_review', 'chair_review')
    and app.can_approve_leave(r.id);

  select count(*) into v_upcoming
  from public.events e
  where e.status = 'published'
    and e.starts_at >= now()
    and e.starts_at < now() + interval '30 days';

  select count(*) into v_unread
  from public.notifications n
  where n.user_id = v_user and n.read_at is null;

  return json_build_object(
    'user_id', v_user,
    'academic_year', v_year,
    'roles', to_json(v_roles),
    'rank', app.rank(),
    'balance', v_balance,
    'open_own_requests', v_open_own,
    'pending_approvals', v_pending,
    'upcoming_events', v_upcoming,
    'unread_notifications', v_unread,
    'generated_at', now()
  );
end;
$$;

comment on function public.dashboard_summary(uuid) is
  'Single round trip for the dashboard rail (PLAN §7 query budget).';

-- -----------------------------------------------------------------------------
--  public.verify_approval_chain(request)
--  Recomputes every approval signature from the stored fields and follows the
--  prev_chain_hash links. Returns (true, null) when intact, or (false, id) at the
--  first row that does not reproduce. Used by /leave/[ref]/record and /verify.
-- -----------------------------------------------------------------------------
create or replace function public.verify_approval_chain(p_request uuid)
returns table (ok boolean, broken_at uuid)
language plpgsql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_uid      uuid := auth.uid();
  v_prev     text;
  v_expected text;
  v_row      record;
  v_seen     int := 0;
begin
  if v_uid is null then
    raise exception 'Not authenticated' using errcode = '28000';
  end if;

  if not app.can_view_leave(p_request) then
    raise exception 'Not authorised to verify this request' using errcode = '42501';
  end if;

  v_prev := null;

  for v_row in
    select a.id,
           a.request_id,
           a.stage,
           a.attempt,
           a.approver_id,
           a.decision,
           a.comments,
           a.decided_at,
           a.signature_hash,
           a.prev_chain_hash
    from public.leave_approvals a
    where a.request_id = p_request
    order by a.seq asc
  loop
    v_expected := app.approval_signature(
      v_row.request_id,
      v_row.stage,
      v_row.attempt,
      v_row.approver_id,
      v_row.decision,
      v_row.comments,
      v_row.decided_at,
      v_prev
    );

    if v_expected is distinct from v_row.signature_hash
       or v_row.prev_chain_hash is distinct from v_prev then
      return query select false, v_row.id;
      return;
    end if;

    v_prev := v_row.signature_hash;
    v_seen := v_seen + 1;
  end loop;

  return query select true, null::uuid;
end;
$$;

comment on function public.verify_approval_chain(uuid) is
  'Recomputes the approval hash chain for a leave request (PLAN §4.2.3).';

-- -----------------------------------------------------------------------------
--  EXECUTE GRANTS
--  Postgres grants EXECUTE on new functions to PUBLIC, which includes anon.
--  Take it back and give it only to signed-in sessions and the service role.
-- -----------------------------------------------------------------------------

revoke all on function public.leave_balance_for(uuid, text) from public, anon;
revoke all on function public.dashboard_summary(uuid) from public, anon;
revoke all on function public.verify_approval_chain(uuid) from public, anon;

grant execute on function public.leave_balance_for(uuid, text) to authenticated, service_role;
grant execute on function public.dashboard_summary(uuid) to authenticated, service_role;
grant execute on function public.verify_approval_chain(uuid) to authenticated, service_role;
