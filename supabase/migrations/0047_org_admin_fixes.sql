-- =============================================================================
--  CQST Portal - 0047_org_admin_fixes.sql
--
--  P0 corrections on top of the 0045 org foundation. Forward-only:
--
--    1. The chair is a **seat**, one per org. The legacy global "one live
--       chair" trigger and partial unique index are retired: with a seat table
--       (`org_role_seats`) and its exclusion constraint, a global rule would
--       keep a second org's chair out and is exactly the bug this fixes.
--    2. `public.transfer_chair()` moves the chair seat of one org (the target's
--       org, or an explicitly named org). It no longer reads
--       `profiles.affiliation`, and the old two-argument call keeps working.
--    3. Affiliation is an `org_units` reference, not a five-value enum. The
--       check accepts any unit code shape (only CQST is seeded) and the
--       existing values are normalised to lower case.
--    4. `audit_log_select` lets the office read its own org's ledger. The hash
--       chain is untouched; `audit_log` stays append-only.
--
--  Deliberate limits:
--    * Only CQST exists. No org row, mailbox or dean/registrar actor is created.
--    * Seat writes stay behind the function; `authenticated` still has no
--      insert/update grant on `org_role_seats`.
--    * `public.transfer_org_seat()` (0045) is unchanged and remains the
--      general office/chair transfer.
-- =============================================================================

set search_path = public, extensions, pg_temp;

-- =============================================================================
--  1. RETIRE THE GLOBAL ONE-CHAIR RULE
-- =============================================================================
-- 0016 created `one_live_chair` (unique on `user_roles.role_key` where
-- `expires_at is null`) and 0043 added `app.guard_one_live_chair()`. Both
-- enforce one chair *institute-wide*. The seat table enforces one live chair
-- *per org* (`org_role_seats_one_open_idx` + `org_role_seats_no_overlap`), so
-- the global rule is now wrong. Remove it; do not resurrect it.

drop trigger if exists user_roles_one_chair on public.user_roles;
drop function if exists app.guard_one_live_chair();
drop index if exists public.one_live_chair;

comment on table public.org_role_seats is
  'Dated office/chair seats. One live holder per (org_id, role_key) is enforced by the exclusion constraint plus the one-open-seat unique index; there is no institute-wide chair rule.';

-- =============================================================================
--  2. TRANSFER THE CHAIR SEAT FOR ONE ORG
-- =============================================================================
-- The legacy two-argument signature is dropped so a call with
-- `{ p_target, p_reason }` resolves to the new function through its default
-- `p_org` argument instead of becoming ambiguous.

drop function if exists public.transfer_chair(uuid, text);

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
  v_holder      uuid;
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

  -- The org is named explicitly, else the target's primary live membership,
  -- else the caller's active org. Only that org is touched.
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

  -- Membership is the org authority; the free-text affiliation field is not.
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

  -- Already the live chair of this org: nothing to move.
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

  -- Office/chair of this org, or a platform super admin. Never a global role
  -- from a different org. `coalesce` because a helper can return NULL and a
  -- NULL condition would otherwise fall through to "allowed".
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

  -- End every live tenure for this org's chair seat. A future-dated row is
  -- collapsed to a zero-length historical row; a tenure covering today ends on
  -- today (exclusive). Seats are scoped by `org_id`, so no other org changes.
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

  -- Transitional bridge. The legacy global `chair` marker stays aligned with the
  -- seat so rank-based surfaces (navigation, page guards, capability hints) follow
  -- the seat without editing each one. Only CQST is seeded, so this moves the
  -- single global marker; retire it together with the other bridge functions
  -- when a second org is activated (docs/MULTI_ORG_SCHEMA.md §7).
  --
  -- 0021 keeps `chair` and `prof` mutually exclusive, so the marker moves the
  -- same way the pre-seat implementation moved it: the incoming chair gives up
  -- `prof`, and every outgoing chair gets `prof` back.
  delete from public.user_roles ur
   where ur.role_key = 'chair'
     and ur.user_id <> p_target;

  delete from public.user_roles ur
   where ur.user_id = p_target
     and ur.role_key = 'prof';

  foreach v_holder in array v_outgoing loop
    insert into public.user_roles (user_id, role_key, scope, granted_by)
    values (v_holder, 'prof', '{}'::jsonb, v_uid)
    on conflict (user_id, role_key, coalesce(scope, '{}'::jsonb)) do update
      set expires_at = null,
          granted_by = excluded.granted_by,
          granted_at = now();
  end loop;

  insert into public.user_roles (user_id, role_key, scope, granted_by)
  values (p_target, 'chair', '{}'::jsonb, v_uid)
  on conflict (user_id, role_key, coalesce(scope, '{}'::jsonb)) do update
    set expires_at = null,
        granted_by = excluded.granted_by,
        granted_at = now();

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
  'Moves the chair seat of one org (target primary org by default). Requires an active membership in that org and a live professor role; never edits accounts or mailboxes.';

revoke all on function public.transfer_chair(uuid, text, uuid) from public, anon;
grant execute on function public.transfer_chair(uuid, text, uuid)
  to authenticated, service_role;

-- =============================================================================
--  3. AFFILIATION IS AN ORG CODE, NOT AN ENUM
-- =============================================================================
-- 0033 pinned five values, one of them mislabelled. The stored value is the
-- lower-cased `org_units.code`; only CQST is seeded, and the portal does not
-- offer another unit. Existing rows are normalised, not re-labelled.

update public.onboarding_applications
   set affiliation = lower(btrim(affiliation))
 where affiliation is not null
   and affiliation <> lower(btrim(affiliation));

update public.profiles
   set affiliation = lower(btrim(affiliation))
 where affiliation is not null
   and affiliation <> lower(btrim(affiliation));

-- Drop the 0033 enum by definition, not only by its generated name, so the
-- migration cannot leave the restrictive check behind under another name.
do $$
declare
  v_cons text[];
  v_con  text;
begin
  select array_agg(c.conname) into v_cons
  from pg_constraint c
  where c.conrelid = 'public.onboarding_applications'::regclass
    and c.contype = 'c'
    and pg_get_constraintdef(c.oid) ilike '%affiliation%';

  foreach v_con in array coalesce(v_cons, '{}'::text[]) loop
    execute format(
      'alter table public.onboarding_applications drop constraint %I',
      v_con
    );
  end loop;
end $$;

alter table public.onboarding_applications
  add constraint onboarding_applications_affiliation_check
  check (affiliation ~* '^[a-z0-9][a-z0-9_-]{1,23}$');

comment on column public.onboarding_applications.affiliation is
  'Lower-cased org_units.code of the applicant''s unit (CQST today). The old five-value enum is retired; the free-text "other" answer stays in affiliation_other.';

comment on column public.profiles.affiliation is
  'Lower-cased org_units.code for display only. Authority is org_memberships, never this field.';

-- Org backfill for a database that predates 0045's loop. A platform
-- super_admin keeps a NULL home org.
do $$
declare
  v_cqst uuid;
begin
  select o.id into v_cqst
    from public.org_units o
   where o.code = 'CQST'
   limit 1;

  if v_cqst is not null then
    update public.onboarding_applications
       set org_id = v_cqst
     where org_id is null;

    update public.profiles p
       set org_id = v_cqst
     where p.org_id is null
       and not exists (
         select 1
         from public.user_roles ur
         where ur.user_id = p.id
           and ur.role_key = 'super_admin'
           and (ur.expires_at is null or ur.expires_at > now())
       );
  end if;
end $$;

-- =============================================================================
--  4. OFFICE MAY READ ITS OWN ORG'S AUDIT LEDGER
-- =============================================================================
-- The office signs corrections (A4) and must be able to verify them. The chair
-- already reads its org; super_admin keeps its platform-wide read. The row the
-- actor wrote stays visible to the actor. The hash chain (`audit_log` insert
-- trigger and the update/delete revoke) is not touched.

drop policy if exists audit_log_select on public.audit_log;
create policy audit_log_select on public.audit_log
  for select to authenticated
  using (
    app.can_access_portal()
    and (
      app.has_role('super_admin')
      or (
        audit_log.org_id is not null
        and app.is_org_member(audit_log.org_id)
        and (
          app.is_org_office(audit_log.org_id)
          or app.is_org_chair(audit_log.org_id)
          or actor_id = auth.uid()
        )
      )
    )
  );

comment on policy audit_log_select on public.audit_log is
  'Office and chair read their own org ledger; super_admin reads as a platform override; every actor reads their own rows. Chain integrity is enforced on insert and by the update/delete revoke.';
