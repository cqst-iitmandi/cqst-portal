-- =============================================================================
--  CQST Portal - 0066_platform_completion.sql
--
--  The remaining platform / account lifecycle gaps described by
--  docs/audit/01-auth-platform.md (§2 gaps 1, 6 and 8) and
--  docs/features/admin-and-platform.md §3.6 / §8.
--
--  What changes
--    1. Break-glass becomes a complete lifecycle. A grant can be ended early,
--       the "active" test ignores a grant once an end row exists, and the
--       platform role still needs a live grant to read an academic queue. The
--       grant is ordinary hash-chained audit rows, so it expires by clock and
--       leaves a record either way.
--    2. Organisation lifecycle. A super_admin may activate or deactivate an
--       organisation with a reason; the home organisation cannot be
--       deactivated, and every change is audited. CQST's missing
--       `setup_completed_at` is backfilled so the console stops painting the
--       seeded org as "not through the wizard". No account, password or mailbox
--       is created, and the two mailbox columns are not touched.
--    3. Account lifecycle. `public.set_account_status()` is the single writer of
--       `profiles.status`: it enforces the five states, a compare-and-set on the
--       caller's expected state, the suspension and alumni rules, the last
--       super-admin guard, the "office may not act on the chair" rule, and it
--       writes the `account.status.change` audit row in the same transaction.
--       `alumni` is terminal; the membership rows become alumni with it.
--
--  Deliberate limits
--    * No organisation is seeded, no account/password/mailbox is created.
--    * Seat transfer rules are 0054's contract and are not re-opened here.
--    * Feature-flag writes remain 0051's super-admin-only policy; this file
--      adds no flag policy.
--
--  Forward-only. Every statement is idempotent where Postgres allows it.
-- =============================================================================

set search_path = public, extensions, pg_temp;

-- =============================================================================
--  1. BREAK-GLASS: END EARLY, EXPIRE BY CLOCK
-- =============================================================================
-- 0054 accepted an org-less `platform.break_glass.start` row as the grant. It
-- had no way to end early and its test only looked at the latest row of every
-- start; the rewrite keeps the same audit-only contract but treats a later
-- `platform.break_glass.end` row as the end of the grant.

create index if not exists audit_log_break_glass_idx
  on public.audit_log (actor_id, created_at desc, id desc)
  where action in ('platform.break_glass.start', 'platform.break_glass.end');

create or replace function app.platform_break_glass_active()
returns boolean
language sql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
  with latest_start as (
    select
      a.created_at,
      coalesce((a.after ->> 'minutes')::int, 0) as minutes
    from public.audit_log a
    where a.actor_id = auth.uid()
      and a.action = 'platform.break_glass.start'
    order by a.created_at desc, a.id desc
    limit 1
  ),
  latest_end as (
    select a.created_at
    from public.audit_log a
    where a.actor_id = auth.uid()
      and a.action = 'platform.break_glass.end'
    order by a.created_at desc, a.id desc
    limit 1
  )
  select exists (
    select 1
    from latest_start s
    where s.minutes > 0
      and now() < s.created_at + make_interval(mins => s.minutes)
      and not exists (
        select 1
        from latest_end e
        where e.created_at >= s.created_at
      )
  );
$$;

comment on function app.platform_break_glass_active() is
  'True while the caller has an unexpired platform break-glass grant that has not been ended early. The grant is identified by action and actor, so it works whether the audit guard stamped an org or left the row platform-wide.';

revoke all on function app.platform_break_glass_active() from public, anon;
grant execute on function app.platform_break_glass_active()
  to authenticated, service_role;

create or replace function public.end_platform_break_glass()
returns timestamptz
language plpgsql
volatile
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_uid   uuid := auth.uid();
  v_ended timestamptz := now();
begin
  if v_uid is null then
    raise exception 'Not authenticated' using errcode = '28000';
  end if;

  if not app.has_role('super_admin') then
    raise exception 'Only the platform administrator may end break-glass access'
      using errcode = '42501';
  end if;

  -- Idempotent: ending when nothing is live is not an error, and writes no row.
  if not app.platform_break_glass_active() then
    return null;
  end if;

  insert into public.audit_log (
    actor_id, actor_role, action, entity_type, entity_id, after, org_id
  ) values (
    v_uid,
    'super_admin',
    'platform.break_glass.end',
    'platform',
    null,
    jsonb_build_object('ended_at', v_ended),
    null
  );

  return v_ended;
end;
$$;

comment on function public.end_platform_break_glass() is
  'Ends the caller''s live platform break-glass grant early and audits the end.';

revoke all on function public.end_platform_break_glass() from public, anon;
grant execute on function public.end_platform_break_glass()
  to authenticated, service_role;

-- =============================================================================
--  2. ORGANISATION LIFECYCLE
-- =============================================================================
-- Activation is the only org edit this release adds: name/logo/mailbox editing
-- stays a database operation, and no function here creates a mailbox or an
-- account. The home organisation (the 0045 default, CQST) cannot be retired: it
-- is the fallback every unplaced profile resolves to.
--
-- Live seats are deliberately left in place on deactivation. They are historical
-- evidence (`org_role_seats`), the org is invisible to non-members either way,
-- and reactivation must not need a second setup.

create or replace function public.set_org_active(
  p_org    uuid,
  p_active boolean,
  p_reason text
)
returns boolean
language plpgsql
volatile
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_uid    uuid := auth.uid();
  v_reason text := btrim(coalesce(p_reason, ''));
  v_org    public.org_units%rowtype;
  v_action text;
begin
  if v_uid is null then
    raise exception 'Not authenticated' using errcode = '28000';
  end if;

  if not app.has_role('super_admin') then
    raise exception 'Only the platform super administrator may change an organisation''s state'
      using errcode = '42501';
  end if;

  if p_org is null then
    raise exception 'Choose an organisation' using errcode = '22023';
  end if;

  if p_active is null then
    raise exception 'Choose whether the organisation is active' using errcode = '22023';
  end if;

  if char_length(v_reason) < 5 then
    raise exception 'Give a reason of at least 5 characters' using errcode = '22023';
  end if;

  select *
    into v_org
    from public.org_units o
   where o.id = p_org;

  if not found then
    raise exception 'That organisation does not exist' using errcode = '22023';
  end if;

  if not p_active and p_org = app.default_org_id() then
    raise exception 'The home organisation cannot be deactivated'
      using errcode = '22023';
  end if;

  if v_org.active = p_active then
    return false;
  end if;

  update public.org_units
     set active = p_active,
         updated_at = now()
   where id = p_org;

  v_action := case when p_active then 'org.activate' else 'org.deactivate' end;

  insert into public.audit_log (
    actor_id, actor_role, action, entity_type, entity_id, before, after, org_id
  ) values (
    v_uid,
    'super_admin',
    v_action,
    'org_unit',
    p_org::text,
    jsonb_build_object('active', v_org.active, 'code', v_org.code),
    jsonb_build_object('active', p_active, 'code', v_org.code, 'reason', v_reason),
    p_org
  );

  return true;
end;
$$;

comment on function public.set_org_active(uuid, boolean, text) is
  'Activates or deactivates one organisation with a reason and an audit row. Never touches accounts, passwords or mailboxes.';

revoke all on function public.set_org_active(uuid, boolean, text) from public, anon;
grant execute on function public.set_org_active(uuid, boolean, text)
  to authenticated, service_role;

-- CQST predates 0053's setup wizard, so the console has always painted it as
-- "Setup incomplete" and the pending index never cleared. Record the seeded row
-- as complete without inventing a setup actor.
update public.org_units o
   set setup_completed_at = o.created_at
 where o.code = 'CQST'::citext
   and o.setup_completed_at is null;

comment on column public.org_units.setup_completed_at is
  'When the one-time setup finished. Backfilled to created_at for the seeded CQST row so the console does not show a permanent pending state.';

-- =============================================================================
--  3. ACCOUNT LIFECYCLE: ONE WRITER, COMPARE-AND-SET, AUDITED
-- =============================================================================
-- The admin console wrote `profiles.status` through the service role, which
-- bypassed every rule: an office could block the chair, two staff members could
-- lose an update, and `suspended`/`alumni` were unreachable. The RPC below is
-- the only writer. It is SECURITY DEFINER because `profiles_update_admin`
-- deliberately excludes the office seat; the rules it applies are the ones the
-- console advertises, and it writes the audit row in the same transaction.
--
-- States: active -> on_hold | blocked | suspended | alumni
--         on_hold -> active | blocked | suspended | alumni
--         blocked -> active
--         suspended -> active
--         alumni is terminal.
-- Only a super_admin may suspend. Only an active account can become alumni, and
-- never while it still holds an office or chair seat. The chair may only hold
-- and release a non-admin account. The office may not touch the chair at all.

create or replace function public.set_account_status(
  p_user            uuid,
  p_status          public.profile_status,
  p_reason          text default null,
  p_expected_status public.profile_status default null
)
returns public.profile_status
language plpgsql
volatile
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_uid            uuid := auth.uid();
  v_reason         text := btrim(coalesce(p_reason, ''));
  v_target         public.profiles%rowtype;
  v_org            uuid;
  v_updated        uuid;
  v_is_sa          boolean;
  v_is_office      boolean;
  v_is_chair       boolean;
  v_target_is_sa   boolean;
  v_target_is_chair boolean;
  v_target_is_office boolean;
  v_other_sa       integer;
  v_actor_role     text;
begin
  if v_uid is null then
    raise exception 'Not authenticated' using errcode = '28000';
  end if;

  if not app.is_member() then
    raise exception 'Forbidden' using errcode = '42501';
  end if;

  if p_user is null then
    raise exception 'Choose an account' using errcode = '22023';
  end if;

  if p_user = v_uid then
    raise exception 'You cannot change your own account status' using errcode = '42501';
  end if;

  if p_status is null
     or p_status not in ('active', 'on_hold', 'blocked', 'suspended', 'alumni') then
    raise exception 'Choose a valid account status' using errcode = '22023';
  end if;

  select *
    into v_target
    from public.profiles p
   where p.id = p_user;

  if not found then
    raise exception 'That account no longer exists' using errcode = '22023';
  end if;

  -- Compare-and-set: an audit `before` must describe the row that was changed.
  if p_expected_status is not null and v_target.status <> p_expected_status then
    raise exception 'This account changed while you were editing it'
      using errcode = '40001';
  end if;

  if v_target.status = 'alumni' then
    raise exception 'An alumni account is terminal and cannot change status'
      using errcode = '42501';
  end if;

  if v_target.status = 'blocked' and p_status <> 'active' then
    raise exception 'A blocked account can only be reactivated'
      using errcode = '22023';
  end if;

  if v_target.status = 'suspended' and p_status <> 'active' then
    raise exception 'A suspended account can only be reactivated'
      using errcode = '22023';
  end if;

  if p_status <> 'active' and char_length(v_reason) < 5 then
    raise exception 'Give a reason of at least 5 characters' using errcode = '22023';
  end if;

  v_org := coalesce(v_target.org_id, app.active_org_id(), app.default_org_id());

  v_is_sa := app.has_role('super_admin');
  v_is_office := app.is_org_office(v_org);
  v_is_chair := app.is_org_chair(v_org);

  if not (v_is_sa or v_is_office or v_is_chair) then
    raise exception 'You cannot change this account''s status'
      using errcode = '42501';
  end if;

  select exists (
    select 1
    from public.user_roles ur
    where ur.user_id = p_user
      and ur.role_key = 'super_admin'
      and (ur.expires_at is null or ur.expires_at > now())
  ) into v_target_is_sa;

  -- A live chair seat anywhere is the chair's authority; the legacy global role
  -- is the bridge only while the target's org has no live seat for it. Checking
  -- every org means an office in org A cannot block a person who chairs org B.
  select exists (
    select 1
    from public.org_role_seats s
    where s.role_key = 'chair'
      and s.holder_id = p_user
      and s.starts_on <= current_date
      and (s.ends_on is null or s.ends_on > current_date)
  ) or (
    not exists (
      select 1
      from public.org_role_seats s
      where s.org_id = v_org
        and s.role_key = 'chair'
        and s.starts_on <= current_date
        and (s.ends_on is null or s.ends_on > current_date)
    )
    and exists (
      select 1
      from public.user_roles ur
      where ur.user_id = p_user
        and ur.role_key = 'chair'
        and (ur.expires_at is null or ur.expires_at > now())
    )
  ) into v_target_is_chair;

  select exists (
    select 1
    from public.org_role_seats s
    where s.role_key = 'office'
      and s.holder_id = p_user
      and s.starts_on <= current_date
      and (s.ends_on is null or s.ends_on > current_date)
  ) or (
    not exists (
      select 1
      from public.org_role_seats s
      where s.org_id = v_org
        and s.role_key = 'office'
        and s.starts_on <= current_date
        and (s.ends_on is null or s.ends_on > current_date)
    )
    and exists (
      select 1
      from public.user_roles ur
      where ur.user_id = p_user
        and ur.role_key = 'office'
        and (ur.expires_at is null or ur.expires_at > now())
    )
  ) into v_target_is_office;

  -- A super administrator account is the platform role's own; only a platform
  -- super administrator may act on it.
  if v_target_is_sa and not v_is_sa then
    raise exception 'Only a platform super administrator may change a super administrator account'
      using errcode = '42501';
  end if;

  -- The chair seat is the org's final authority. The office may not act on it.
  if v_target_is_chair and not v_is_sa then
    raise exception 'Only a platform super administrator may change the chair''s account status'
      using errcode = '42501';
  end if;

  -- Office seat: hold, block and release; suspension is platform-only.
  if v_is_office and not v_is_sa then
    if p_status = 'suspended' then
      raise exception 'Only a platform super administrator may suspend an account'
        using errcode = '42501';
    end if;
  end if;

  -- Chair seat only: hold an active account, release an on_hold account.
  if v_is_chair and not v_is_sa and not v_is_office then
    if v_target_is_chair or v_target_is_sa then
      raise exception 'The chair may only hold or release a non-admin account'
        using errcode = '42501';
    end if;

    if not (
      (p_status = 'on_hold' and v_target.status = 'active')
      or (p_status = 'active' and v_target.status = 'on_hold')
    ) then
      raise exception 'The chair may only hold or release an on-hold account'
        using errcode = '42501';
    end if;
  end if;

  -- Alumni is a graduation, not a removal: it starts from active, and a seat
  -- must be handed over first so the org never silently loses its authority.
  if p_status = 'alumni' then
    if v_target.status <> 'active' then
      raise exception 'Only an active account can become alumni'
        using errcode = '22023';
    end if;

    if v_target_is_chair or v_target_is_office then
      raise exception 'Transfer the office and chair seats before marking this account alumni'
        using errcode = '22023';
    end if;
  end if;

  -- The last active super administrator is never held, blocked or suspended.
  if v_target_is_sa and p_status <> 'active' then
    select count(distinct ur.user_id)::int
      into v_other_sa
      from public.user_roles ur
      join public.profiles p on p.id = ur.user_id
     where ur.role_key = 'super_admin'
       and (ur.expires_at is null or ur.expires_at > now())
       and p.status = 'active'
       and ur.user_id <> p_user;

    if v_other_sa = 0 then
      raise exception 'The last active super administrator cannot be held, blocked or suspended'
        using errcode = '42501';
    end if;
  end if;

  update public.profiles p
     set status = p_status,
         updated_at = now()
   where p.id = p_user
     and p.status = v_target.status
  returning p.id into v_updated;

  if v_updated is null then
    raise exception 'This account changed while you were editing it'
      using errcode = '40001';
  end if;

  -- Alumni also ends the live memberships, so the person no longer holds org
  -- authority after graduation. The seat refusal above guarantees there is no
  -- live seat to strand.
  if p_status = 'alumni' then
    update public.org_memberships m
       set status = 'alumni',
           effective_to = greatest(
             m.effective_from,
             least(coalesce(m.effective_to, current_date), current_date)
           ),
           updated_at = now()
     where m.user_id = p_user
       and m.status = 'active';
  end if;

  v_actor_role := case
    when v_is_sa then 'super_admin'
    when v_is_office then 'office'
    else 'chair'
  end;

  insert into public.audit_log (
    actor_id, actor_role, action, entity_type, entity_id, before, after, org_id
  ) values (
    v_uid,
    v_actor_role,
    'account.status.change',
    'profile',
    p_user::text,
    jsonb_build_object('status', v_target.status),
    jsonb_build_object(
      'status', p_status,
      'reason', nullif(v_reason, ''),
      'target_email', v_target.email
    ),
    v_org
  );

  return p_status;
end;
$$;

comment on function public.set_account_status(uuid, public.profile_status, text, public.profile_status) is
  'The single writer of profiles.status: five-state lifecycle, compare-and-set, chair protection, last-super-admin guard and the account.status.change audit row in one transaction.';

revoke all on function public.set_account_status(
  uuid, public.profile_status, text, public.profile_status
) from public, anon;
grant execute on function public.set_account_status(
  uuid, public.profile_status, text, public.profile_status
) to authenticated, service_role;

-- The console lists accounts by status; the lifecycle adds two filter values.
create index if not exists profiles_org_status_idx
  on public.profiles (org_id, status);

-- =============================================================================
--  4. END OF 0066_platform_completion.sql
-- =============================================================================
