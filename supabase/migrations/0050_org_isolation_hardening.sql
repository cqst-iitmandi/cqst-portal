-- =============================================================================
--  CQST Portal - 0050_org_isolation_hardening.sql
--
--  Closes the tenant-isolation gaps found by the migration audit:
--
--   1. `org_id` is immutable for everyone except the platform super-admin.
--   2. Freeze / claim / review helpers filter by the active org.
--   3. The audit hash covers `org_id`, so the chain attests the tenant.
--   4. `audit_log.org_id` cannot be rewritten after the fact.
--
--  Forward-only; run after 0045 (org_id columns) and 0046 (cycle helpers).
-- =============================================================================

set search_path = public, extensions, pg_temp;

-- ── 1. A row may not be moved between orgs ──────────────────────────────────
create or replace function app.guard_org_id()
returns trigger
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
begin
  if auth.uid() is null then
    return new;
  end if;

  if new.org_id is distinct from old.org_id
     and not app.has_role('super_admin')
  then
    raise exception 'org_id is immutable; only the platform super-admin may move a row'
      using errcode = '42501';
  end if;

  return new;
end;
$$;

comment on function app.guard_org_id() is
  'BEFORE UPDATE guard: org_id is immutable except for the platform super-admin.';

-- ── 2. Freeze windows are org-aware ─────────────────────────────────────────
create or replace function app.is_frozen(p_module text, p_user uuid default null)
returns boolean
language sql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
  select exists (
    select 1
    from public.freeze_windows w
    where w.module = p_module
      and w.active
      and w.starts_at <= now()
      and (w.frozen_at is not null or now() >= coalesce(w.grace_until, w.ends_at))
      and (
        w.org_id is null
        or w.org_id = coalesce(app.active_org_id(), app.default_org_id())
      )
      and (
        w.scope_type = 'org'
        or (w.scope_type = 'individual' and w.scope_id = coalesce(p_user, auth.uid()))
        or (
          w.scope_type = 'group'
          and exists (
            select 1
            from public.profiles p
            where p.id = coalesce(p_user, auth.uid())
              and p.group_id = w.scope_id
          )
        )
      )
  );
$$;

-- ── 3. Claim window is org-aware ────────────────────────────────────────────
create or replace function app.claim_window_open(p_user uuid default null)
returns boolean
language sql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
  with me as (select coalesce(p_user, auth.uid()) as uid)
  select case
    when (select uid from me) is null then false
    when not app.is_member() then false
    when app.is_frozen('claims', (select uid from me)) then false
    else coalesce(
      (
        select case
          when c.frozen_at is not null then false
          when current_date
               between c.opens_on and coalesce(c.grace_until, c.closes_on) then true
          else false
        end
        from public.claim_cycles c
        where c.year = extract(year from current_date)::int
          and (
            c.org_id is null
            or c.org_id = coalesce(app.active_org_id(), app.default_org_id())
          )
          and (
            c.scope_type = 'org'
            or (c.scope_type = 'individual' and c.scope_id = (select uid from me))
            or (
              c.scope_type = 'group'
              and exists (
                select 1
                from public.profiles p
                where p.id = (select uid from me) and p.group_id = c.scope_id
              )
            )
          )
        order by (c.scope_type = 'individual') desc,
                 (c.scope_type = 'group') desc
        limit 1
      ),
      true
    )
  end;
$$;

-- ── 4. Review window is org-aware ───────────────────────────────────────────
create or replace function app.review_window_open(p_kind text)
returns boolean
language sql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
  select case
    when p_kind is null or p_kind not in ('dc', 'apc') then false
    when not app.is_member() then false
    when app.is_frozen('reports', auth.uid()) then false
    else coalesce(
      (
        select case
          when r.frozen_at is not null then false
          when current_date
               between r.opens_on and coalesce(r.grace_until, r.closes_on) then true
          else false
        end
        from public.review_cycles r
        where r.kind = p_kind
          and r.year = extract(year from current_date)::int
          and (
            r.org_id is null
            or r.org_id = coalesce(app.active_org_id(), app.default_org_id())
          )
        order by r.opens_on desc
        limit 1
      ),
      true
    )
  end;
$$;

-- ── 5. Audit hash covers the tenant ─────────────────────────────────────────
create or replace function app.set_audit_hash()
returns trigger
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_prev text;
begin
  perform pg_advisory_xact_lock(hashtext('audit_log:chain'));

  select a.hash into v_prev from public.audit_log a order by a.id desc limit 1;

  new.prev_hash := v_prev;
  new.hash := encode(
    digest(
      concat_ws('|',
        coalesce(v_prev, ''),
        coalesce(new.org_id::text, ''),
        coalesce(new.actor_id::text, ''),
        coalesce(new.actor_role, ''),
        new.action,
        new.entity_type,
        coalesce(new.entity_id, ''),
        coalesce(new.before::text, ''),
        coalesce(new.after::text, ''),
        to_char(new.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US')
      ),
      'sha256'
    ),
    'hex'
  );
  return new;
end;
$$;

comment on function app.set_audit_hash() is
  'Hash chain now includes org_id. Rows written before 0050 remain valid as chain links; a future verifier must treat org_id as a versioned field.';

-- The tenant of an audit row is evidence, not editable state.
create or replace function app.guard_audit_org()
returns trigger
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
begin
  if new.org_id is distinct from old.org_id then
    raise exception 'audit_log.org_id is immutable'
      using errcode = '42501';
  end if;
  return new;
end;
$$;

drop trigger if exists audit_log_org_immutable on public.audit_log;
create trigger audit_log_org_immutable
  before update on public.audit_log
  for each row execute function app.guard_audit_org();
