-- =============================================================================
--  CQST Portal - 0054_seat_authority.sql
--
--  P0 audit fixes on top of 0053. This migration makes the *seat* the
--  authority everywhere the legacy global `office`/`chair` role was still the
--  only answer, and closes the platform-console audit hole.
--
--  Forward-only. What changes:
--
--    1. Seat authority in the shared helpers. `can_grant_role`,
--       `can_invite_role`, `is_chair_delegate`, `can_approve_leave`,
--       `can_view_leave` and `guard_claim_columns` accept a live office/chair
--       seat in the row's org. The legacy global role still works only through
--       the documented 0045 bridge (`app.is_org_office`/`app.is_org_chair`),
--       i.e. only while that org has no live seat for the role.
--    2. Seat transfers move the legacy global marker. `transfer_org_seat` and
--       `transfer_chair` now hand the CQST `office`/`chair` marker to the new
--       holder and remove it from the previous one, so a transferred-out holder
--       loses the service-role account/credential/reset/export powers that
--       still test the global role. Accounts, passwords and mailboxes are not
--       touched.
--    3. Platform audit. A super-admin platform action may insert an
--       `audit_log` row with `org_id is null` (the 0045 policy required
--       `org_id = app.active_org_id()`, which is NULL for a platform admin, so
--       every flag toggle and changelog publish failed its own audit). A
--       time-bounded, reason-carrying break-glass request is the sanctioned way
--       for the platform role to read org data.
--    4. Break-glass instead of blanket super-admin access. A restrictive
--       policy denies the platform role the leave/claim queues unless an
--       audited break-glass grant is live.
--
--  Deliberate limits:
--    * No organisation is seeded, no account/password/mailbox is created.
--    * Only the CQST marker moves; a seat transfer in another org never edits
--      the global marker.
--    * 0055-0059 (leave/claims/notifications/onboarding) are out of scope; the
--      break-glass helper is available for their policies.
-- =============================================================================

set search_path = public, extensions, pg_temp;

-- =============================================================================
--  1. A SEAT HOLDER MAY GRANT ROLES
-- =============================================================================
-- The pre-seat rule required the global `chair`. A chair installed through
-- `setup_org()` or a seat transfer holds only the seat and could never onboard
-- staff. The chair seat now carries chair rank for the grant ceiling; the
-- office seat still cannot grant (requirement §5 gives grants to chair/SA only).
-- The legacy branch is intentionally absent: `is_org_chair` already applies the
-- bridge while the org has no live seat.
create or replace function app.can_grant_role(p_role text)
returns boolean
language sql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
  select case
    when not app.is_member() then false
    when app.has_role('super_admin') then true
    when p_role in ('super_admin', 'chair') then false
    when app.is_org_chair(app.active_org_id()) then
      coalesce(
        (select r.rank from public.roles r where r.key = p_role),
        1000
      ) < coalesce(
        (select r.rank from public.roles r where r.key = 'chair'),
        80
      )
    else false
  end;
$$;

comment on function app.can_grant_role(text) is
  'True when the caller (platform super_admin or a live chair seat in the active org) may grant the role. Office seats cannot grant.';

-- =============================================================================
--  2. A SEAT HOLDER MAY INVITE
-- =============================================================================
-- Same shape as 0027, with seat authority replacing the global role. A stale
-- global `office` no longer invites once the org has a live office seat.
create or replace function app.can_invite_role(p_role text)
returns boolean
language sql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
  select app.has_role('super_admin')
      or (app.is_org_office(app.active_org_id()) and p_role <> 'super_admin')
      or (
        app.is_org_chair(app.active_org_id())
        and p_role not in ('super_admin', 'chair')
      )
      or (app.has_role('prof') and p_role = 'project_staff');
$$;

comment on function app.can_invite_role(text) is
  'True when the caller may invite the role: super_admin, a live office/chair seat in the active org, or a professor for project staff.';

-- =============================================================================
--  3. A CHAIR DELEGATE MAY HOLD A SEAT, NOT ONLY THE GLOBAL ROLE
-- =============================================================================
-- The delegator used to be resolved through `user_roles.chair` only, so a
-- seat-only chair could not delegate. Accept a live chair seat for the
-- delegator in the caller's active org as well.
create or replace function app.is_chair_delegate()
returns boolean
language sql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
  select app.is_member() and exists (
    select 1
    from public.leave_delegations d
    where d.delegate_id = auth.uid()
      and d.revoked_at is null
      and d.starts_on <= current_date
      and (d.ends_on is null or d.ends_on >= current_date)
      and (
        exists (
          select 1
          from public.user_roles ur
          where ur.user_id = d.delegator_id
            and ur.role_key = 'chair'
            and (ur.expires_at is null or ur.expires_at > now())
        )
        or exists (
          select 1
          from public.org_role_seats s
          where s.holder_id = d.delegator_id
            and s.role_key = 'chair'
            and s.org_id = app.active_org_id()
            and s.starts_on <= current_date
            and (s.ends_on is null or s.ends_on > current_date)
        )
      )
  );
$$;

comment on function app.is_chair_delegate() is
  'True when the caller is an active delegate of the global chair or of a live chair seat in the active org.';

-- =============================================================================
--  4. LEAVE DECISION AUTHORITY IS ORG-AWARE
-- =============================================================================
-- A rewrite of 0046. The only change is that every office/chair branch asks
-- the seat helper for the request's org. Routes, the frozen check and the
-- self-approval rule are unchanged.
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
  v_org uuid;
  v_route text;
  v_is_prof boolean;
  v_is_office boolean;
begin
  if not app.is_member() then
    return false;
  end if;

  select r.status, r.applicant_id, r.org_id
    into v_status, v_applicant, v_org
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

  if app.is_frozen('leave', v_applicant) then
    return false;
  end if;

  v_route := app.leave_authority_route(v_applicant);

  -- Project members: PI sign-off closes the request. No chair stage.
  if v_route = 'project_lead' then
    if v_status <> 'advisor_review' then
      return false;
    end if;

    return app.is_project_lead_of(auth.uid(), v_applicant)
        or app.is_primary_guide_of(v_applicant)
        or app.has_role('super_admin')
        or (
          app.is_org_office(v_org)
          and app.project_lead_for(v_applicant) is null
          and not app.has_primary_guide(v_applicant)
        );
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
      return app.has_role('super_admin')
          or app.is_org_office(v_org)
          or app.is_org_chair(v_org);
    end if;

    return app.is_advisor_of(v_applicant)
        or app.is_advisor_delegate_for(v_applicant)
        or app.has_role('super_admin')
        or app.is_org_chair(v_org)
        or app.is_chair_delegate();
  end if;

  -- Stage 2 (chair_review) is the chair's decision alone.
  return app.has_role('super_admin')
      or app.is_org_chair(v_org)
      or app.is_chair_delegate();
end;
$$;

comment on function app.can_approve_leave(uuid) is
  'Stage authority for one request, resolved from the request org: the office/chair seat counts, the global role only through the 0045 bridge.';

-- =============================================================================
--  5. LEAVE READERSHIP IS ORG-AWARE
-- =============================================================================
-- Same rewrite as 0046 with seat helpers. The org-membership gate stays, so a
-- platform super_admin with no break-glass does not read another org's leave.
create or replace function app.can_view_leave(p_request uuid)
returns boolean
language sql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
  select app.can_access_portal() and exists (
    select 1
    from public.leave_requests r
    where r.id = p_request
      and r.org_id is not null
      and app.is_org_member(r.org_id)
      and (
        app.has_role('super_admin')
        or r.applicant_id = auth.uid()
        or r.raised_by = auth.uid()
        or app.is_advisor_viewer_of(r.applicant_id)
        or app.is_advisor_delegate_for(r.applicant_id)
        or app.is_chair_delegate()
        or app.is_org_office(r.org_id)
        or app.is_org_chair(r.org_id)
        or (
          app.is_project_staff_member(r.applicant_id)
          and app.is_project_lead_of(auth.uid(), r.applicant_id)
        )
      )
  );
$$;

comment on function app.can_view_leave(uuid) is
  'True when the caller may read the request: applicant, raiser, advisor/delegate, or an office/chair seat in the request org.';

-- =============================================================================
--  6. THE CLAIM GUARD ACCEPTS A SEAT REVIEWER
-- =============================================================================
-- 0043's trigger denied a seat-only reviewer before RLS could vote, so a
-- transferred office/chair could not decide a claim at all. Preserve every
-- other rule from 0043 and ask the seat helpers for `old.org_id`.
--
-- INTEGRATION NOTE: 0055 redefines this function (proxy-raiser block). Any
-- migration that replaces `app.guard_claim_columns()` after 0054 MUST keep the
-- seat branches below (`app.is_org_office(old.org_id)` /
-- `app.is_org_chair(old.org_id)`), or this P0 fix is undone.
create or replace function app.guard_claim_columns()
returns trigger
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
begin
  if auth.uid() is null or pg_trigger_depth() > 1 then
    return new;
  end if;

  if new.claimant_id <> old.claimant_id
     or new.raised_by <> old.raised_by
     or new.on_behalf_of <> old.on_behalf_of then
    raise exception 'Claim ownership cannot be changed' using errcode = '42501';
  end if;

  if new.total_amount <> old.total_amount then
    raise exception 'Claim totals are maintained automatically from line items'
      using errcode = '42501';
  end if;

  -- Once submitted, the routing is part of the evidence.
  if old.status <> 'draft'
     and auth.uid() = old.claimant_id
     and not (
       app.has_role('super_admin')
       or app.is_org_office(old.org_id)
       or app.is_org_chair(old.org_id)
     ) then
    if new.route is distinct from old.route
       or new.stage is distinct from old.stage
       or new.kind is distinct from old.kind
       or new.scheme is distinct from old.scheme
       or new.incurred_on is distinct from old.incurred_on then
      raise exception 'Claim routing cannot be changed after submission'
        using errcode = '42501';
    end if;
  end if;

  -- A two-stage guide claim cannot be finalised before the chair sees it.
  if new.status = 'approved'
     and old.status <> 'approved'
     and old.route = 'guide_chair'
     and old.stage < 2
     and not (app.has_role('super_admin') or app.is_org_chair(old.org_id)) then
    raise exception 'The chair must decide a guide-then-chair claim'
      using errcode = '42501';
  end if;

  if auth.uid() = old.claimant_id
     or (
       not (
         app.has_role('super_admin')
         or app.is_org_office(old.org_id)
         or app.is_org_chair(old.org_id)
       )
       and not (
         old.route = 'guide'
         and old.stage = 1
         and app.is_advisor_of(old.claimant_id)
       )
     ) then
    if new.decided_by is distinct from old.decided_by
       or new.decided_at is distinct from old.decided_at
       or new.decision_note is distinct from old.decision_note then
      raise exception 'Only an authorised reviewer may set claim decision fields'
        using errcode = '42501';
    end if;
  end if;

  return new;
end;
$$;

comment on function app.guard_claim_columns() is
  'BEFORE UPDATE claim guard. Reviewer checks use the office/chair seat in the claim org, not only the global role.';

-- =============================================================================
--  7. THE LEGACY MARKER FOLLOWS THE SEAT (CQST ONLY)
-- =============================================================================
-- `user_roles.office`/`chair` still exist for the audit trail and for the
-- transitional bridge. They must move with the seat, otherwise a transferred-out
-- holder keeps the account/credential/reset/export powers that still test the
-- global role. Only CQST owns the single global marker today.
create or replace function app.sync_legacy_seat_marker(
  p_org      uuid,
  p_role     text,
  p_holder   uuid,
  p_actor    uuid,
  p_outgoing uuid[] default '{}'::uuid[]
)
returns void
language plpgsql
volatile
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_out uuid;
begin
  if p_org is null or p_holder is null then
    return;
  end if;

  -- The global marker is a single-org bridge. A second org's seat never edits it.
  if p_org is distinct from app.default_org_id() then
    return;
  end if;

  if p_role = 'office' then
    delete from public.user_roles ur
     where ur.role_key = 'office'
       and ur.user_id <> p_holder;

    insert into public.user_roles (user_id, role_key, scope, granted_by)
    values (p_holder, 'office', '{}'::jsonb, p_actor)
    on conflict (user_id, role_key, coalesce(scope, '{}'::jsonb)) do update
      set expires_at = null,
          granted_by = excluded.granted_by,
          granted_at = now();
    return;
  end if;

  if p_role = 'chair' then
    -- 0021 keeps chair and prof mutually exclusive: the marker moves exactly as
    -- the pre-seat implementation moved it.
    delete from public.user_roles ur
     where ur.role_key = 'chair'
       and ur.user_id <> p_holder;

    delete from public.user_roles ur
     where ur.user_id = p_holder
       and ur.role_key = 'prof';

    foreach v_out in array coalesce(p_outgoing, '{}'::uuid[]) loop
      if v_out is distinct from p_holder then
        insert into public.user_roles (user_id, role_key, scope, granted_by)
        values (v_out, 'prof', '{}'::jsonb, p_actor)
        on conflict (user_id, role_key, coalesce(scope, '{}'::jsonb)) do update
          set expires_at = null,
              granted_by = excluded.granted_by,
              granted_at = now();
      end if;
    end loop;

    insert into public.user_roles (user_id, role_key, scope, granted_by)
    values (p_holder, 'chair', '{}'::jsonb, p_actor)
    on conflict (user_id, role_key, coalesce(scope, '{}'::jsonb)) do update
      set expires_at = null,
          granted_by = excluded.granted_by,
          granted_at = now();
    return;
  end if;
end;
$$;

comment on function app.sync_legacy_seat_marker(uuid, text, uuid, uuid, uuid[]) is
  'Moves the single CQST global office/chair marker with a seat transfer. Never touches accounts, passwords or mailboxes.';

revoke all on function app.sync_legacy_seat_marker(uuid, text, uuid, uuid, uuid[])
  from public, anon, authenticated;

-- =============================================================================
--  8. TRANSFER THE OFFICE/CHAIR SEAT (AND ITS LEGACY MARKER)
-- =============================================================================
-- Body of 0045 unchanged, plus the marker sync. The early "already the holder"
-- return still syncs, so an org set up by `setup_org()` (which inserts no
-- global role) gains the marker on its first no-op transfer if it is CQST.
create or replace function public.transfer_org_seat(
  p_org          uuid,
  p_role         text,
  p_holder       uuid,
  p_effective_on date default current_date,
  p_reason       text default null
)
returns uuid
language plpgsql
volatile
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_uid        uuid := auth.uid();
  v_actor_role text;
  v_seat       public.org_role_seats%rowtype;
  v_new_id     uuid;
  v_before     jsonb;
  v_outgoing   uuid[] := '{}'::uuid[];
begin
  if v_uid is null then
    raise exception 'Not authenticated' using errcode = '28000';
  end if;

  if not app.is_member() then
    raise exception 'Forbidden' using errcode = '42501';
  end if;

  if p_org is null or p_role is null or p_role not in ('office', 'chair') then
    raise exception 'A valid org and office/chair role are required'
      using errcode = '22023';
  end if;

  if p_effective_on is null then
    raise exception 'An effective date is required' using errcode = '22023';
  end if;

  if p_holder is null then
    raise exception 'A holder is required' using errcode = '22023';
  end if;

  if p_role = 'chair' then
    if not (app.has_role('super_admin') or app.is_org_chair(p_org)) then
      raise exception 'Only the chair or a platform super_admin may transfer the chair seat'
        using errcode = '42501';
    end if;
  else
    if not (
      app.has_role('super_admin')
      or app.is_org_office(p_org)
      or app.is_org_chair(p_org)
    ) then
      raise exception 'Only office/chair or a platform super_admin may transfer the office seat'
        using errcode = '42501';
    end if;
  end if;

  if not exists (
    select 1
    from public.profiles p
    where p.id = p_holder
      and p.status = 'active'
  ) then
    raise exception 'The new holder must have an active profile'
      using errcode = '22023';
  end if;

  if not exists (
    select 1
    from public.org_memberships m
    where m.org_id = p_org
      and m.user_id = p_holder
      and m.status = 'active'
      and m.effective_from <= p_effective_on
      and (m.effective_to is null or m.effective_to >= p_effective_on)
  ) then
    raise exception 'The new holder must be an active member of the org'
      using errcode = '22023';
  end if;

  -- Freeze the actor's role before the seat changes.
  v_actor_role := case
    when app.has_role('super_admin') then 'super_admin'
    when app.is_org_chair(p_org) then 'chair'
    else 'office'
  end;

  -- Close every seat that overlaps the effective date, plus any future seat.
  for v_seat in
    select *
    from public.org_role_seats s
    where s.org_id = p_org
      and s.role_key = p_role
      and (s.ends_on is null or s.ends_on > p_effective_on)
    for update
  loop
    if v_seat.holder_id = p_holder
       and v_seat.starts_on <= p_effective_on
       and (v_seat.ends_on is null or v_seat.ends_on > p_effective_on) then
      perform app.sync_legacy_seat_marker(p_org, p_role, p_holder, v_uid, '{}'::uuid[]);
      return v_seat.id;
    end if;

    if v_seat.holder_id is not null then
      v_outgoing := array_append(v_outgoing, v_seat.holder_id);
    end if;

    v_before := jsonb_build_object(
      'holder_id', v_seat.holder_id,
      'starts_on', v_seat.starts_on,
      'ends_on', v_seat.ends_on
    );

    if v_seat.starts_on >= p_effective_on then
      update public.org_role_seats
         set ends_on = v_seat.starts_on,
             updated_at = now()
       where id = v_seat.id;
    else
      update public.org_role_seats
         set ends_on = p_effective_on,
             updated_at = now()
       where id = v_seat.id;
    end if;
  end loop;

  insert into public.org_role_seats (
    org_id, role_key, holder_id, starts_on, created_by
  ) values (
    p_org, p_role, p_holder, p_effective_on, v_uid
  )
  returning id into v_new_id;

  perform app.sync_legacy_seat_marker(p_org, p_role, p_holder, v_uid, v_outgoing);

  insert into public.audit_log (
    actor_id, actor_role, action, entity_type, entity_id,
    before, after, org_id
  ) values (
    v_uid,
    v_actor_role,
    'org.seat.transfer',
    'org_role_seat',
    v_new_id::text,
    v_before,
    jsonb_build_object(
      'org_id', p_org,
      'role_key', p_role,
      'holder_id', p_holder,
      'starts_on', p_effective_on,
      'reason', nullif(btrim(coalesce(p_reason, '')), '')
    ),
    p_org
  );

  return v_new_id;
end;
$$;

comment on function public.transfer_org_seat(uuid, text, uuid, date, text) is
  'Ends the current office/chair tenure, installs the new holder and moves the CQST legacy marker. Never touches accounts, passwords or mailboxes.';

revoke all on function public.transfer_org_seat(uuid, text, uuid, date, text)
  from public, anon;
grant execute on function public.transfer_org_seat(uuid, text, uuid, date, text)
  to authenticated, service_role;

-- =============================================================================
--  9. TRANSFER THE CHAIR SEAT (AND ITS LEGACY MARKER)
-- =============================================================================
-- Body of 0047 unchanged, except the marker block is now the shared helper and
-- only runs for CQST. A chair transfer in a future org must not move the CQST
-- marker.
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

  if p_target is null or p_target = v_uid then
    raise exception 'Cannot transfer the chair role to yourself'
      using errcode = '22023';
  end if;

  if char_length(v_reason) < 5 then
    raise exception 'Reason must be at least 5 characters'
      using errcode = '22023';
  end if;

  select p.status into v_target_stat
    from public.profiles p
   where p.id = p_target;

  if not found or v_target_stat <> 'active' then
    raise exception 'Target account must be active' using errcode = '22023';
  end if;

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

  if not coalesce(
    app.has_role('super_admin')
    or app.is_org_office(v_org)
    or app.is_org_chair(v_org),
    false
  ) then
    raise exception 'Only office/chair of that organisation or a platform super_admin may transfer its chair seat'
      using errcode = '42501';
  end if;

  v_actor_role := case
    when app.has_role('super_admin') then 'super_admin'
    when coalesce(app.is_org_chair(v_org), false) then 'chair'
    else 'office'
  end;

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
  'Moves the chair seat of one org and, for CQST only, the legacy global chair marker. Never touches accounts, passwords or mailboxes.';

revoke all on function public.transfer_chair(uuid, text, uuid) from public, anon;
grant execute on function public.transfer_chair(uuid, text, uuid)
  to authenticated, service_role;

-- =============================================================================
-- 10. PLATFORM AUDIT: AN ORG-LESS SUPER-ADMIN ROW IS VALID
-- =============================================================================
-- A platform super_admin has no membership, so `app.active_org_id()` is NULL
-- and the 0045 default resolved the row to CQST while the policy compared it to
-- NULL. The row must be *explicitly* org-less; the policy then accepts it.
-- The server writes `org_id: null` for platform actions.
drop policy if exists audit_log_insert on public.audit_log;
create policy audit_log_insert on public.audit_log
  for insert to authenticated
  with check (
    actor_id = auth.uid()
    and app.is_member()
    and (
      (
        audit_log.org_id is not null
        and audit_log.org_id = app.active_org_id()
      )
      or (
        audit_log.org_id is null
        and app.has_role('super_admin')
      )
    )
  );

comment on policy audit_log_insert on public.audit_log is
  'A member may append to its own org ledger; the platform super_admin may append an org-less platform row.';

-- =============================================================================
-- 11. BREAK-GLASS, NOT A BLANKET PLATFORM READ
-- =============================================================================
-- Requirement §5: every super-admin data access is explicit, audited and
-- time-bounded. The grant is an audit row (already hash-chained and
-- append-only), carrying the reason and the number of minutes in `after`.
create or replace function app.platform_break_glass_active()
returns boolean
language sql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
  select exists (
    select 1
    from public.audit_log a
    where a.actor_id = auth.uid()
      and a.action = 'platform.break_glass.start'
      and a.org_id is null
      and a.created_at > now() - make_interval(
        mins => coalesce((a.after->>'minutes')::int, 0)
      )
  );
$$;

comment on function app.platform_break_glass_active() is
  'True while the caller has an unexpired, audited platform break-glass grant.';

revoke all on function app.platform_break_glass_active() from public, anon;
grant execute on function app.platform_break_glass_active()
  to authenticated, service_role;

create or replace function public.request_platform_break_glass(
  p_reason  text,
  p_minutes integer default 15
)
returns timestamptz
language plpgsql
volatile
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_uid     uuid := auth.uid();
  v_reason  text := btrim(coalesce(p_reason, ''));
  v_minutes integer := coalesce(p_minutes, 15);
  v_expires timestamptz;
begin
  if v_uid is null then
    raise exception 'Not authenticated' using errcode = '28000';
  end if;

  if not app.has_role('super_admin') then
    raise exception 'Only the platform administrator may request break-glass access'
      using errcode = '42501';
  end if;

  if char_length(v_reason) < 10 then
    raise exception 'Give a reason of at least 10 characters' using errcode = '22023';
  end if;

  if v_minutes < 5 or v_minutes > 120 then
    raise exception 'Break-glass lasts between 5 and 120 minutes' using errcode = '22023';
  end if;

  v_expires := now() + make_interval(mins => v_minutes);

  insert into public.audit_log (
    actor_id, actor_role, action, entity_type, entity_id, after, org_id
  ) values (
    v_uid,
    'super_admin',
    'platform.break_glass.start',
    'platform',
    null,
    jsonb_build_object('reason', v_reason, 'minutes', v_minutes, 'expires_at', v_expires),
    null
  );

  return v_expires;
end;
$$;

comment on function public.request_platform_break_glass(text, integer) is
  'Records an audited, time-bounded super-admin break-glass grant and returns its expiry.';

revoke all on function public.request_platform_break_glass(text, integer)
  from public, anon;
grant execute on function public.request_platform_break_glass(text, integer)
  to authenticated, service_role;

-- The academic queues are not a platform surface. A restrictive policy can only
-- deny, so the ordinary member/office/advisor rules are untouched; the platform
-- role needs a live break-glass grant to read or change a row it has no
-- relationship with.
drop policy if exists leave_requests_platform_break_glass on public.leave_requests;
create policy leave_requests_platform_break_glass on public.leave_requests
  as restrictive
  for all to authenticated
  using (
    not app.has_role('super_admin')
    or app.platform_break_glass_active()
  )
  with check (
    not app.has_role('super_admin')
    or app.platform_break_glass_active()
  );

drop policy if exists claims_platform_break_glass on public.claims;
create policy claims_platform_break_glass on public.claims
  as restrictive
  for all to authenticated
  using (
    not app.has_role('super_admin')
    or app.platform_break_glass_active()
  )
  with check (
    not app.has_role('super_admin')
    or app.platform_break_glass_active()
  );
