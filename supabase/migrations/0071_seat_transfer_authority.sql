-- ============================================================================
--  CQST Portal - 0071_seat_transfer_authority.sql
--
--  M1 from the multi-org RLS audit. `public.transfer_chair()` still admitted a
--  live *office* seat, because its authority gate was
--  `super_admin or is_org_office(v_org) or is_org_chair(v_org)`. The office is a
--  staff function; it may move the office seat, not install a chair. With a
--  second org the hole widened: any org's office could hand that org's chair to
--  anyone it liked and the audit row named it the actor.
--
--  What changes here, and nothing else:
--    1. The chair gate is `app.has_role('super_admin')` or
--       `app.is_org_chair(v_org)`. `app.is_org_office()` no longer counts on the
--       chair path. The generic path is unchanged and still balances: an office
--       may transfer the *office* seat through `public.transfer_org_seat(...,
--       'office', ...)` (it already accepts office/chair/super_admin), and that
--       function's own chair path already demands chair/super_admin.
--    2. The authority gate runs before the target checks and before the
--       "target already holds this seat" no-op. An unauthorised caller therefore
--       always gets the authority refusal: never a success it should not have,
--       and never a probe of the target's role/status.
--    3. The rest of the body is 0054's, byte for byte in intent: the tenure
--       close, the new seat row, the CQST-only legacy `chair` marker sync (which
--       restores `prof` to the outgoing holder), the `org.seat.transfer` audit
--       row and professor retention all stay inside this one transaction, so a
--       refusal or an error leaves no half-moved seat.
--    4. Target eligibility is unchanged and still enforced: an active profile,
--       an active membership in that org, the `prof` rank, and not already
--       `chair`/`super_admin`.
--
--  Forward-only and idempotent (`create or replace` on the same signature).
--  No org, account, password, mailbox or seat is created by this file.
-- ============================================================================

set search_path = public, extensions, pg_temp;

create or replace function public.transfer_chair(
  p_target uuid,
  p_reason text,
  p_org    uuid default null
)
returns void
language plpgsql
volatile
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_uid         uuid := auth.uid();
  v_reason      text := btrim(coalesce(p_reason, ''));
  v_org         uuid;
  v_org_code    text;
  v_target_stat public.profile_status;
  v_seat        public.org_role_seats%rowtype;
  v_seat_id     uuid;
  v_outgoing    uuid[] := '{}'::uuid[];
  v_actor_role  text;
begin
  if v_uid is null then
    raise exception 'Not authenticated' using errcode = '28000';
  end if;

  if not app.is_member() then
    raise exception 'Forbidden' using errcode = '42501';
  end if;

  -- Argument validation first: an actor may not move the chair onto itself, and
  -- the move always carries a written reason.
  if p_target is null or p_target = v_uid then
    raise exception 'Cannot transfer the chair role to yourself'
      using errcode = '22023';
  end if;

  if char_length(v_reason) < 5 then
    raise exception 'Reason must be at least 5 characters'
      using errcode = '22023';
  end if;

  -- Resolve the org whose chair moves: the named org, else the target's primary
  -- active membership, else the caller's active/default org.
  if p_org is not null then
    select o.id, o.code
      into v_org, v_org_code
      from public.org_units o
     where o.id = p_org
       and o.active;

    if v_org is null then
      raise exception 'That organisation is not active' using errcode = '22023';
    end if;
  else
    select m.org_id
      into v_org
      from public.org_memberships m
     where m.user_id = p_target
       and m.status = 'active'
       and m.effective_from <= current_date
       and (m.effective_to is null or m.effective_to >= current_date)
     order by m.is_primary desc, m.effective_from desc, m.created_at asc
     limit 1;

    v_org := coalesce(v_org, app.active_org_id(), app.default_org_id());

    select o.code into v_org_code
      from public.org_units o
     where o.id = v_org;
  end if;

  if v_org is null then
    raise exception 'No organisation resolved for the chair transfer'
      using errcode = '22023';
  end if;

  -- ── M1 ────────────────────────────────────────────────────────────────────
  -- The chair seat is the chair's to move. The office helper is deliberately
  -- absent from this gate: the office keeps the office seat, through
  -- `transfer_org_seat(..., 'office', ...)`. This runs before the target checks
  -- so an unauthorised caller cannot learn the target's rank or status from the
  -- error it gets, and cannot reach the no-op early return below.
  if not coalesce(app.has_role('super_admin') or app.is_org_chair(v_org), false) then
    raise exception 'The chair seat may only be transferred by the current chair of % or a platform super_admin',
      coalesce(v_org_code, 'that organisation')
      using errcode = '42501';
  end if;

  select p.status into v_target_stat
    from public.profiles p
   where p.id = p_target;

  if not found or v_target_stat <> 'active' then
    raise exception 'Target account must be active' using errcode = '22023';
  end if;

  if not exists (
    select 1
    from public.org_memberships m
    where m.org_id = v_org
      and m.user_id = p_target
      and m.status = 'active'
      and m.effective_from <= current_date
      and (m.effective_to is null or m.effective_to >= current_date)
  ) then
    raise exception 'The new chair must be an active member of %',
      coalesce(v_org_code, 'the organisation')
      using errcode = '22023';
  end if;

  if not exists (
    select 1
    from public.user_roles ur
    where ur.user_id = p_target
      and ur.role_key = 'prof'
      and (ur.expires_at is null or ur.expires_at > now())
  ) then
    raise exception 'Target must hold the professor role' using errcode = '22023';
  end if;

  if exists (
    select 1
    from public.user_roles ur
    where ur.user_id = p_target
      and ur.role_key in ('chair', 'super_admin')
      and (ur.expires_at is null or ur.expires_at > now())
  ) then
    raise exception 'Target already holds chair or super_admin' using errcode = '22023';
  end if;

  if exists (
    select 1
    from public.org_role_seats s
    where s.org_id = v_org
      and s.role_key = 'chair'
      and s.holder_id = p_target
      and s.starts_on <= current_date
      and (s.ends_on is null or s.ends_on > current_date)
  ) then
    return;
  end if;

  v_actor_role := case
    when app.has_role('super_admin') then 'super_admin'
    else 'chair'
  end;

  -- A chair held through the legacy marker has no seat row to close, so the
  -- seat loop cannot record it. The acting chair is the outgoing holder; add it
  -- so `sync_legacy_seat_marker` gives it `prof` back (0021 exclusivity).
  if app.is_org_chair(v_org) then
    v_outgoing := array_append(v_outgoing, v_uid);
  end if;

  for v_seat in
    select *
    from public.org_role_seats s
    where s.org_id = v_org
      and s.role_key = 'chair'
      and (s.ends_on is null or s.ends_on > current_date)
    for update
  loop
    if v_seat.holder_id is not null then
      v_outgoing := array_append(v_outgoing, v_seat.holder_id);
    end if;

    update public.org_role_seats
       set ends_on = case
             when v_seat.starts_on >= current_date then v_seat.starts_on
             else current_date
           end,
           updated_at = now()
     where id = v_seat.id;
  end loop;

  insert into public.org_role_seats (
    org_id, role_key, holder_id, starts_on, created_by
  ) values (
    v_org, 'chair', p_target, current_date, v_uid
  )
  returning id into v_seat_id;

  -- CQST only: the global `chair` marker follows the seat and the outgoing
  -- holder regains `prof`. A second org's chair never edits the CQST marker.
  perform app.sync_legacy_seat_marker(v_org, 'chair', p_target, v_uid, v_outgoing);

  insert into public.audit_log (
    actor_id, actor_role, action, entity_type, entity_id,
    before, after, org_id
  ) values (
    v_uid,
    v_actor_role,
    'org.seat.transfer',
    'org_role_seat',
    v_seat_id::text,
    jsonb_build_object(
      'org_id', v_org,
      'org_code', v_org_code,
      'role_key', 'chair',
      'outgoing_holder_ids', to_jsonb(v_outgoing)
    ),
    jsonb_build_object(
      'org_id', v_org,
      'org_code', v_org_code,
      'role_key', 'chair',
      'incoming_holder_id', p_target,
      'outgoing_holder_ids', to_jsonb(v_outgoing),
      'reason', v_reason
    ),
    v_org
  );
end;
$$;

comment on function public.transfer_chair(uuid, text, uuid) is
  'Moves the chair seat of one org. Only the live chair of that org or a platform super_admin may call it (0071: an office seat no longer may); the office moves the office seat through transfer_org_seat(). Keeps the CQST legacy marker, professor retention and the audit row in the same transaction. Never touches accounts, passwords or mailboxes.';

revoke all on function public.transfer_chair(uuid, text, uuid) from public, anon;
grant execute on function public.transfer_chair(uuid, text, uuid)
  to authenticated, service_role;
