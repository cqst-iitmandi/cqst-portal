-- =============================================================================
--  CQST Portal - 0061_active_org_context.sql
--
--  Makes the active organisation a real request fact instead of a cookie the
--  database cannot see. Closes audit 01 H4 and audit 07 M2, the last two halves
--  of the multi-org finding:
--
--    * `getActiveOrg()` picked the org from `co_org`, while `app.active_org_id()`
--      resolved it from the primary membership. Every write policy of the form
--      `org_id = app.active_org_id()` and every `org_id` default therefore
--      landed in the primary org while the chrome, the branding and the switcher
--      said the second one — if the action omitted `org_id` the row silently
--      crossed tenants, and if it passed `session.orgId` the write was denied.
--    * A seat in a secondary org was invisible to `app.is_org_office()` because
--      that helper compared the seat's org with `app.active_org_id()` (primary).
--
--  What changes
--    1. `app.request_org_id()` reads the active org from the request context
--       (`request.headers ->> 'x-org-id'`), the header the proxy stamps after it
--       has re-resolved the member's pick against `org_memberships`. The header
--       is only a *choice*; `app.active_org_id()` accepts it only when the caller
--       holds a live active membership in that org, so a forged, stale or
--       hand-written header can never move a write into another tenant.
--    2. `app.active_org_id()` prefers that validated org and keeps the old
--       resolution order as the fallback: primary membership, else the most
--       recent active membership, else `super_admin` = NULL, else the profile
--       home org / CQST. With no header (service role, cron, a direct psql
--       session, a request outside the proxy matcher) behaviour is unchanged.
--    3. The transitional legacy bridge in `app.is_org_office()`/`is_org_chair()`
--       is pinned to the caller's **primary** membership instead of the active
--       org. Otherwise letting the active org follow the header would let a
--       legacy global `office`/`chair` grant (a CQST-era marker) confer office
--       power in every additional org the person merely belongs to. This mirrors
--       `getSession()`'s `legacyApplies = org.isPrimary` exactly and leaves a
--       single-org CQST deployment byte-for-byte identical.
--
--  Deliberate limits
--    * No organisation, account, password or mailbox is created or seeded.
--    * Reads are unchanged: member-scoped reads already union every live
--      membership (`app.is_org_member(org_id)`), which is what the switcher
--      intends — only the *write/default* target follows the active org.
--    * TypeScript, seed.sql and migrations 0001-0060 are untouched. The proxy,
--      the server client, the browser client and the switcher are updated
--      separately; a client that never sends the header falls back to the
--      primary membership, which is the pre-0061 behaviour.
--
--  Forward-only. Every statement is `create or replace` or `drop ... if exists`.
-- =============================================================================

set search_path = public, extensions, pg_temp;

-- =============================================================================
--  1. THE REQUEST'S ACTIVE ORG
-- =============================================================================
-- PostgREST publishes every request header as the `request.headers` GUC. Reading
-- it defensively matters: the setting is absent in cron/psql/service contexts and
-- its JSON can be anything a proxy or a test set it to, so a malformed value must
-- degrade to "no choice made", never to an error inside a policy.
create or replace function app.request_org_id()
returns uuid
language plpgsql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_headers text;
  v_raw     text;
begin
  v_headers := current_setting('request.headers', true);

  if v_headers is null or btrim(v_headers) = '' then
    return null;
  end if;

  begin
    -- Header names are case-insensitive on the wire; PostgREST keeps the case it
    -- received, so accept the canonical spelling either way.
    v_raw := coalesce(
      btrim(v_headers::jsonb ->> 'x-org-id'),
      btrim(v_headers::jsonb ->> 'X-Org-Id')
    );
  exception when others then
    return null;
  end;

  if v_raw is null or v_raw = '' then
    return null;
  end if;

  begin
    return v_raw::uuid;
  exception when others then
    return null;
  end;
end;
$$;

comment on function app.request_org_id() is
  'The org the request selected (proxy header x-org-id), or NULL when absent or malformed. A choice only — app.active_org_id() validates membership.';

-- =============================================================================
--  2. ACTIVE ORG RESOLUTION
-- =============================================================================
create or replace function app.active_org_id()
returns uuid
language plpgsql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_uid       uuid := auth.uid();
  v_requested uuid;
begin
  if v_uid is null then
    return null;
  end if;

  -- 1. The request's choice, but only inside a live active membership. This is
  --    the whole authorisation for the header: a person cannot name an org they
  --    are not a current member of, and an ended membership stops counting on
  --    its end date.
  v_requested := app.request_org_id();
  if v_requested is not null
     and exists (
       select 1
       from public.org_memberships m
       where m.org_id = v_requested
         and m.user_id = v_uid
         and m.status = 'active'
         and m.effective_from <= current_date
         and (m.effective_to is null or m.effective_to >= current_date)
     ) then
    return v_requested;
  end if;

  -- 2. No header (or a choice that did not validate): the pre-0061 order.
  --    Primary membership first, then the most recent active one.
  if exists (
    select 1 from public.org_memberships m where m.user_id = v_uid
  ) then
    return (
      select m.org_id
      from public.org_memberships m
      where m.user_id = v_uid
        and m.status = 'active'
        and m.effective_from <= current_date
        and (m.effective_to is null or m.effective_to >= current_date)
      order by m.is_primary desc, m.effective_from desc, m.created_at asc
      limit 1
    );
  end if;

  -- 3. Platform role with no membership rows at all is org-less by design.
  if exists (
    select 1
    from public.user_roles ur
    where ur.user_id = v_uid
      and ur.role_key = 'super_admin'
      and (ur.expires_at is null or ur.expires_at > now())
  ) then
    return null;
  end if;

  -- 4. Legacy fallback for a person with no membership rows at all.
  return coalesce(
    (select p.org_id from public.profiles p where p.id = v_uid),
    app.default_org_id()
  );
end;
$$;

comment on function app.active_org_id() is
  'Org a new row belongs to: the request''s x-org-id when the caller is an active member of it, else the primary/oldest membership, else the profile home org / CQST. NULL for a platform super_admin with no membership.';

-- =============================================================================
--  3. THE LEGACY BRIDGE STAYS AT HOME
-- =============================================================================
-- A global `office`/`chair` grant is the CQST-era marker kept for the audit
-- trail (0045 §4). With the active org now following a request, comparing the
-- bridge with `app.active_org_id()` would extend that marker to every org the
-- person joins. The bridge is therefore keyed to the primary membership, which
-- is exactly the predicate `getSession()` uses for `legacyApplies`.
--
-- Single-org CQST is unchanged: every seeded member is primary in CQST.
create or replace function app.is_org_office(p_org uuid)
returns boolean
language sql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
  select app.has_org_role(p_org, 'office')
      or (
        not exists (
          select 1
          from public.org_role_seats s
          where s.org_id = p_org
            and s.role_key = 'office'
            and s.starts_on <= current_date
            and (s.ends_on is null or s.ends_on > current_date)
        )
        and app.is_member()
        and app.has_role('office')
        and (
          exists (
            select 1
            from public.org_memberships m
            where m.org_id = p_org
              and m.user_id = auth.uid()
              and m.is_primary
              and m.status = 'active'
              and m.effective_from <= current_date
              and (m.effective_to is null or m.effective_to >= current_date)
          )
          or (
            -- A legacy person with no membership rows at all keeps the bridge
            -- in their active/home org, exactly as 0045 defined it.
            not exists (
              select 1
              from public.org_memberships m2
              where m2.user_id = auth.uid()
            )
            and p_org = app.active_org_id()
          )
        )
      );
$$;

comment on function app.is_org_office(uuid) is
  'True for a live office seat holder, or (transitionally, only when no seat exists and only in the primary/home org) a global office role.';

create or replace function app.is_org_chair(p_org uuid)
returns boolean
language sql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
  select app.has_org_role(p_org, 'chair')
      or (
        not exists (
          select 1
          from public.org_role_seats s
          where s.org_id = p_org
            and s.role_key = 'chair'
            and s.starts_on <= current_date
            and (s.ends_on is null or s.ends_on > current_date)
        )
        and app.is_member()
        and app.has_role('chair')
        and (
          exists (
            select 1
            from public.org_memberships m
            where m.org_id = p_org
              and m.user_id = auth.uid()
              and m.is_primary
              and m.status = 'active'
              and m.effective_from <= current_date
              and (m.effective_to is null or m.effective_to >= current_date)
          )
          or (
            not exists (
              select 1
              from public.org_memberships m2
              where m2.user_id = auth.uid()
            )
            and p_org = app.active_org_id()
          )
        )
      );
$$;

comment on function app.is_org_chair(uuid) is
  'True for a live chair seat holder, or (transitionally, only when no seat exists and only in the primary/home org) a global chair role.';

-- =============================================================================
--  4. GRANTS
-- =============================================================================
revoke all on function app.request_org_id() from public, anon;
revoke all on function app.active_org_id() from public, anon;
revoke all on function app.is_org_office(uuid) from public, anon;
revoke all on function app.is_org_chair(uuid) from public, anon;

grant execute on function app.request_org_id() to authenticated, service_role;
grant execute on function app.active_org_id() to authenticated, service_role;
grant execute on function app.is_org_office(uuid) to authenticated, service_role;
grant execute on function app.is_org_chair(uuid) to authenticated, service_role;

-- =============================================================================
--  5. END OF 0061_active_org_context.sql
-- =============================================================================
