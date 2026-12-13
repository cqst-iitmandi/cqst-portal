-- =============================================================================
--  CQST Portal - 0060_org_completeness.sql
--
--  Closes the remaining tenant-isolation gaps left by 0045 and confirmed by
--  docs/audit/07-db-rls.md (C2/T2, H1, H5, H6, M11 and the deferred list in
--  docs/MULTI_ORG_SCHEMA.md §8).
--
--  What changes
--    1. The remaining tenant tables enter the org plane: every row gets an
--       `org_id` (existing rows are backfilled to CQST), an FK, an index, the
--       shared `app.guard_org_id()` update guard, ENABLE + FORCE RLS and a
--       RESTRICTIVE `*_org_scope` policy. A restrictive policy can only narrow,
--       so every existing permissive rule keeps its meaning while a second org
--       can no longer read or write the first org's rows through a legacy
--       global-role branch (`has_any(['office','chair',...])`).
--    2. Two unique keys that made a second org impossible are rebuilt with
--       `org_id` first. The same repair is applied to the other business keys
--       that legitimately repeat per org (rooms by name, digests, MTP and
--       internship activity). `leave_balances` and `notifications` keep their
--       existing keys because TypeScript/SQL `ON CONFLICT` targets depend on
--       them; both are documented as coordinated follow-ups.
--    3. Claim / review / report windows resolve the cycle by date containment
--       instead of `extract(year)=current_year`, and freeze windows are scoped
--       to the target person's own org. A cycle that spans 31 December no
--       longer reads as open on 1 January, and a cycle configured for another
--       date range no longer reads as open. "No cycle configured at all" is an
--       explicit `app_settings` switch; it defaults to the historical `open`
--       behaviour so a CQST deployment is unchanged.
--    4. `authenticated` can no longer insert into `audit_log`. Audit rows are
--       written by SECURITY DEFINER functions or through the new
--       `public.write_audit(...)` RPC. A BEFORE INSERT guard pins `actor_id` to
--       `auth.uid()`, stamps the active org when it is omitted and refuses a
--       mismatched actor. The service role and definer/email paths keep working.
--
--  Deliberate limits
--    * No organisation is seeded, no account, password or mailbox is created.
--    * TypeScript, seed.sql and migrations 0001-0059 are untouched. Where an
--      action must start sending `org_id` (or switch to `write_audit`) for a
--      second org, that is reported in the hand-off, not silently changed here.
--    * Personal tables (push_subscriptions, auth_events, consent_records,
--      digest_preferences, notification_preferences) and the global email
--      delivery keys (email_suppressions.email primary key,
--      email_messages.message_id, email_outbox.idempotency_key,
--      server_provisioning.linux_username) stay global on purpose. A global
--      URL/code namespace (events.slug, announcements.slug, projects.code) is
--      also left global; see the hand-off for why.
--    * Seat authority (C1/H3/H4) is 0054's contract and is not re-opened here.
--
--  Forward-only. Every statement is idempotent where Postgres allows
--  (`if not exists`, `create or replace`, `drop ... if exists`).
-- =============================================================================

set search_path = public, extensions, pg_temp;

-- =============================================================================
--  1. ORG_ID ON THE REMAINING TENANT TABLES
-- =============================================================================
-- The same shape as 0045 §5: column, default, FK, index, backfill, update
-- guard and forced RLS. Tables that already carry `org_id` (notifications,
-- email_suppressions, email_outbox after the ALTER below) are handled without a
-- second backfill where NULL has a meaning of its own.
do $$
declare
  t       text;
  v_table regclass;
  v_org   uuid;
begin
  select id into v_org from public.org_units where code = 'CQST' limit 1;

  if v_org is null then
    raise exception 'CQST org row is missing; cannot backfill org_id';
  end if;

  foreach t in array array[
    -- Events and the academic calendar
    'events',
    'event_occurrences',
    'event_speakers',
    'event_registrations',
    'event_reminders',
    'academic_calendar_items',
    -- Projects
    'projects',
    'project_members',
    -- Meetings and room bookings
    'meetings',
    'meeting_invitees',
    'meeting_minutes',
    'booking_invites',
    -- Conference, travel and money
    'conference_requests',
    'conference_approvals',
    'conference_budget_lines',
    'travel_itineraries',
    'reimbursements',
    -- Committees, progress and TA guidance
    'scholar_committees',
    'scholar_committee_members',
    'scholar_progress_reports',
    'progress_report_decisions',
    'ta_guide_history',
    -- Notifications and digests
    'digests',
    -- Chat
    'chat_channels',
    'chat_messages',
    'chat_channel_members',
    -- Email ledger
    'email_threads',
    'email_messages',
    'email_attachments',
    'email_action_tokens',
    'email_triage',
    'email_outbox',
    -- Governance and requests
    'invitations',
    'leave_delegations',
    'leave_comments',
    'leave_balances',
    'leave_attachments',
    'claim_approvals',
    'server_provisioning',
    'bug_reports'
  ] loop
    v_table := to_regclass(format('public.%I', t));
    continue when v_table is null;

    execute format('alter table %s add column if not exists org_id uuid', v_table);

    execute format(
      'alter table %s alter column org_id set default coalesce(app.active_org_id(), app.default_org_id())',
      v_table
    );

    if not exists (
      select 1
      from pg_constraint c
      where c.conrelid = v_table::oid
        and c.conname = t || '_org_id_fkey'
    ) then
      execute format(
        'alter table %s add constraint %I foreign key (org_id) references public.org_units (id) on delete restrict',
        v_table,
        t || '_org_id_fkey'
      );
    end if;

    execute format(
      'create index if not exists %I on %s (org_id)',
      t || '_org_id_idx',
      v_table
    );

    -- Existing rows belong to the only seeded tenant. This is data migration,
    -- not an org seed.
    execute format('update %s set org_id = $1 where org_id is null', v_table)
      using v_org;

    execute format('drop trigger if exists %I on %s', t || '_org_guard', v_table);
    execute format(
      'create trigger %I before update on %s for each row execute function app.guard_org_id()',
      t || '_org_guard',
      v_table
    );

    execute format('alter table %s enable row level security', v_table);
    execute format('alter table %s force row level security', v_table);
  end loop;
end $$;

-- `notifications` already has org_id (0048) and keeps NULL for a platform
-- super_admin, so it is deliberately absent from the backfill above. The
-- remaining tables already in the org plane are re-forced here for a database
-- whose earlier migration was only partially applied.
alter table public.notifications          enable row level security;
alter table public.notifications          force row level security;
alter table public.email_suppressions     enable row level security;
alter table public.email_suppressions     force row level security;
alter table public.audit_log              enable row level security;
alter table public.audit_log              force row level security;
alter table public.rooms                  enable row level security;
alter table public.rooms                  force row level security;
alter table public.claim_cycles           enable row level security;
alter table public.claim_cycles           force row level security;
alter table public.review_cycles          enable row level security;
alter table public.review_cycles          force row level security;
alter table public.freeze_windows         enable row level security;
alter table public.freeze_windows         force row level security;
alter table public.ta_incharge_assignments enable row level security;
alter table public.ta_incharge_assignments force row level security;
alter table public.ta_duties              enable row level security;
alter table public.ta_duties              force row level security;

-- =============================================================================
--  2. SECOND-ORG UNIQUE KEYS
-- =============================================================================
-- A unique key that omits `org_id` on an org-scoped table makes the second org
-- collide with the first one. Rebuild the offenders with org_id first.

-- `(year, scope_type, scope)` was created before org_id existed (0044).
drop index if exists public.claim_cycles_unique_idx;
create unique index if not exists claim_cycles_unique_idx
  on public.claim_cycles (
    org_id,
    year,
    scope_type,
    coalesce(scope_id, '00000000-0000-0000-0000-000000000000'::uuid)
  );

-- Exactly one live TA incharge in the *database* (0044) becomes one per org.
drop index if exists public.ta_incharge_one_live_idx;
create unique index if not exists ta_incharge_one_live_idx
  on public.ta_incharge_assignments (org_id)
  where ends_on is null;

-- `notifications` deliberately keeps `unique (user_id, event_key)` (0048).
-- Two TypeScript upserts name that exact conflict target
-- (`actions/notifications.ts:450`, `email/recipient-policy.ts:316`); replacing
-- it with an org-aware key would make every notification upsert fail. Event
-- keys already carry a globally unique entity id, so the residual collision
-- (same user, two orgs, same org-less key such as `system.seat-vacant:<role>:<day>`)
-- is documented in the hand-off rather than fixed here.

-- A daily/weekly digest is per org.
alter table public.digests
  drop constraint if exists digests_kind_period_start_key;
create unique index if not exists digests_org_kind_period_idx
  on public.digests (org_id, kind, period_start);

-- Every org may have its own "Seminar Hall".
alter table public.rooms
  drop constraint if exists rooms_name_key;
create unique index if not exists rooms_org_name_idx
  on public.rooms (org_id, name);

-- 0049's student-access keys assume one org per person. A person can be an
-- MTP student in one org and an intern in another, so put the org in the key.
-- Neither index is an ON CONFLICT target.
drop index if exists public.mtp_students_one_active_per_term_idx;
create unique index if not exists mtp_students_one_active_per_term_idx
  on public.mtp_students (org_id, student_id, term)
  where status = 'active';

drop index if exists public.internships_one_active_idx;
create unique index if not exists internships_one_active_idx
  on public.internships (org_id, person_id)
  where status = 'active';

-- `leave_balances` deliberately keeps its global `(user_id, academic_year)`
-- key. Five existing SECURITY DEFINER functions use that exact ON CONFLICT
-- target (`0001:1159,1198`, `0015:1046,1103,1131`); replacing it would break
-- every balance initialisation on the next replay. The annual quota is a
-- person-level quota, so `org_id` here is a read-scope column, not part of the
-- key. A person who changes org keeps one balance row; the limiting case is
-- documented in the hand-off.

-- =============================================================================
--  3. ONE RESTRICTIVE ORG POLICY PER TENANT TABLE
-- =============================================================================
-- Postgres ORs permissive policies, so adding an org predicate to the legacy
-- rule is not enough while another permissive policy (a co-advisor read, a
-- platform break-glass, a `for all` write) omits it. A RESTRICTIVE policy is
-- ANDed with every permissive policy and can only deny, so one policy per table
-- makes the tenant boundary hold regardless of which permissive rule matched.
--
-- Read: an active/alumni member of the row's org, or the platform super_admin.
-- Write: an active member whose active org is the row's org. This mirrors the
-- `org_id = app.active_org_id()` write rule 0045 already uses. `notifications`
-- and `email_suppressions` keep a NULL-org escape because NULL is meaningful
-- there (a platform notification, a global suppression).
do $$
declare
  t         text;
  v_null_ok boolean;
  v_using   text;
  v_check   text;
begin
  foreach t in array array[
    'events',
    'event_occurrences',
    'event_speakers',
    'event_registrations',
    'event_reminders',
    'academic_calendar_items',
    'projects',
    'project_members',
    'meetings',
    'meeting_invitees',
    'meeting_minutes',
    'booking_invites',
    'conference_requests',
    'conference_approvals',
    'conference_budget_lines',
    'travel_itineraries',
    'reimbursements',
    'scholar_committees',
    'scholar_committee_members',
    'scholar_progress_reports',
    'progress_report_decisions',
    'ta_guide_history',
    'digests',
    'chat_channels',
    'chat_messages',
    'chat_channel_members',
    'email_threads',
    'email_messages',
    'email_attachments',
    'email_action_tokens',
    'email_triage',
    'email_outbox',
    'email_suppressions',
    'invitations',
    'leave_delegations',
    'leave_comments',
    'leave_balances',
    'leave_attachments',
    'claim_approvals',
    'server_provisioning',
    'bug_reports',
    'notifications'
  ] loop
    if to_regclass(format('public.%I', t)) is null then
      continue;
    end if;

    v_null_ok := t = any (array['notifications', 'email_suppressions']);

    if v_null_ok then
      v_using := 'app.has_role(''super_admin'') or org_id is null or app.is_org_member(org_id)';
      v_check := 'app.has_role(''super_admin'') or (app.is_member() and (org_id is null or org_id = app.active_org_id()))';
    else
      v_using := 'app.has_role(''super_admin'') or (org_id is not null and app.is_org_member(org_id))';
      v_check := 'app.has_role(''super_admin'') or (app.is_member() and org_id = app.active_org_id())';
    end if;

    execute format('drop policy if exists %I on public.%I', t || '_org_scope', t);
    execute format(
      'create policy %I on public.%I as restrictive for all to authenticated using (%s) with check (%s)',
      t || '_org_scope',
      t,
      v_using,
      v_check
    );
  end loop;
end $$;

comment on policy events_org_scope on public.events is
  'Restrictive tenant boundary: an event is readable only inside its org. Additive permissive policies still decide what a member may do.';

-- =============================================================================
--  4. POLICY FIXES THAT THE RESTRICTIVE BOUNDARY CANNOT EXPRESS
-- =============================================================================

-- 0048's delete policy had no org predicate. A notification belongs to the
-- recipient; a platform (NULL-org) row stays deletable by its owner.
drop policy if exists notifications_delete on public.notifications;
create policy notifications_delete on public.notifications
  for delete to authenticated
  using (
    app.is_member()
    and user_id = auth.uid()
    and (org_id is null or app.is_org_member(org_id))
  );

-- `bug_reports` predates the org plane and its 0041 policies are global-role
-- only. The restrictive policy above confines them to the reporter's org; the
-- insert policy additionally pins the row to the active org so a super_admin
-- default cannot file a report into CQST while acting for another org.
drop policy if exists bug_reports_insert on public.bug_reports;
create policy bug_reports_insert on public.bug_reports
  for insert to authenticated
  with check (
    app.is_member()
    and created_by = auth.uid()
    and status = 'open'
    and (app.has_role('super_admin') or org_id = app.active_org_id())
  );

-- An office may correct only its own org's request. The restrictive policy
-- already blocks the read; pin the write target as well.
drop policy if exists reimbursements_insert on public.reimbursements;
create policy reimbursements_insert on public.reimbursements
  for insert to authenticated
  with check (
    app.is_member()
    and claimant_id = auth.uid()
    and app.can_view_conference(request_id)
    and (app.has_role('super_admin') or org_id = app.active_org_id())
  );

-- A conference approval is written into the request's org, not the approver's
-- default org.
drop policy if exists conference_approvals_insert on public.conference_approvals;
create policy conference_approvals_insert on public.conference_approvals
  for insert to authenticated
  with check (
    app.is_member()
    and approver_id = auth.uid()
    and app.can_approve_conference(request_id)
    and exists (
      select 1
      from public.conference_requests cr
      where cr.id = conference_approvals.request_id
        and cr.org_id = conference_approvals.org_id
    )
  );

-- The TA incharge seat is per org: the helper, the atomic handover guard and
-- the RPC all have to agree with the rebuilt unique index.
create or replace function app.is_ta_incharge(p_user uuid default null)
returns boolean
language sql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
  select coalesce(
    (
      select true
      from public.ta_incharge_assignments t
      where t.holder_id = coalesce(p_user, auth.uid())
        and t.org_id = coalesce(
          (
            select p.org_id
            from public.profiles p
            where p.id = coalesce(p_user, auth.uid())
          ),
          app.active_org_id(),
          app.default_org_id()
        )
        and t.starts_on <= current_date
        and (t.ends_on is null or t.ends_on >= current_date)
      limit 1
    ),
    false
  );
$$;

comment on function app.is_ta_incharge(uuid) is
  'True when the user holds the live TA incharge assignment of their own org (the subject''s home org, with the active org as fallback).';

create or replace function app.guard_ta_incharge_insert()
returns trigger
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
begin
  if not exists (
    select 1
    from public.user_roles ur
    where ur.user_id = new.holder_id
      and ur.role_key in ('prof', 'chair')
      and (ur.expires_at is null or ur.expires_at > now())
  ) then
    raise exception 'The TA incharge must hold a professor or chair role.'
      using errcode = '42501';
  end if;

  perform pg_advisory_xact_lock(hashtext('ta_incharge'));

  -- Allow this close inside the same transaction as the replacement seat; the
  -- defer trigger would otherwise undo it and the unique live index would
  -- reject the insert.
  perform set_config('app.ta_close', 'on', true);

  -- Close only the live row of this org. Without the org filter a handover in
  -- org B would end CQST's incharge.
  update public.ta_incharge_assignments a
     set ends_on = greatest(a.starts_on, new.starts_on - 1)
   where a.id <> new.id
     and a.org_id = new.org_id
     and a.ends_on is null
     and a.starts_on <= new.starts_on;

  return new;
end;
$$;

create or replace function public.assign_ta_incharge(
  p_holder uuid,
  p_starts_on date default current_date,
  p_notes text default null
)
returns uuid
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_actor uuid := auth.uid();
  v_org   uuid := coalesce(app.active_org_id(), app.default_org_id());
  v_id    uuid;
begin
  if v_actor is null then
    raise exception 'Not authenticated' using errcode = '28000';
  end if;
  if not (app.can_manage_ta() or app.has_role_for(v_actor, 'super_admin')) then
    raise exception 'Only the office, chair or platform super-admin may hand over the TA incharge seat.'
      using errcode = '42501';
  end if;

  insert into public.ta_incharge_assignments (
    holder_id, starts_on, created_by, notes, org_id
  )
  values (
    p_holder, coalesce(p_starts_on, current_date), v_actor, p_notes, v_org
  )
  returning id into v_id;

  insert into public.audit_log (
    actor_id, actor_role, action, entity_type, entity_id, after, org_id
  ) values (
    v_actor,
    app.primary_role_for(v_actor),
    'ta.incharge.assign',
    'ta_incharge_assignment',
    v_id::text,
    jsonb_build_object('holder_id', p_holder, 'starts_on', coalesce(p_starts_on, current_date)),
    v_org
  );

  return v_id;
end;
$$;

-- =============================================================================
--  5. WINDOWS AND FREEZES: CONTAINMENT, NOT CALENDAR YEAR
-- =============================================================================
-- The fail-open in 0050/0046 came from two things: the lookup selected a cycle
-- by `extract(year)=current_year`, and an absent row fell back to `true`. Both
-- are fixed here:
--   * the applicable cycle is the narrowest candidate for the person's org and
--     scope, regardless of its `year` column, and is open only while
--     `current_date` is inside it;
--   * a cycle that exists but does not contain today is closed;
--   * when no cycle is configured at all, an explicit setting decides. It
--     defaults to `open` so a CQST deployment that never created a cycle keeps
--     behaving as before.
insert into public.app_settings (key, value, description)
values
  ('claims.window.unconfigured',  '"open"'::jsonb,
   'Open or closed when no claim cycle row matches the claimant. Set to "closed" to fail closed.'),
  ('reports.window.unconfigured', '"open"'::jsonb,
   'Open or closed when no review cycle row matches the scholar. Set to "closed" to fail closed.')
on conflict (key) do nothing;

create or replace function app.is_frozen(p_module text, p_user uuid default null)
returns boolean
language sql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
  with target as (
    select
      coalesce(p_user, auth.uid()) as uid,
      coalesce(
        (
          select p.org_id
          from public.profiles p
          where p.id = coalesce(p_user, auth.uid())
        ),
        app.active_org_id(),
        app.default_org_id()
      ) as org_id
  )
  select exists (
    select 1
    from public.freeze_windows w
    cross join target t
    where w.module = p_module
      and w.active
      and w.starts_at <= now()
      and (w.frozen_at is not null or now() >= coalesce(w.grace_until, w.ends_at))
      and (w.org_id is null or w.org_id = t.org_id)
      and (
        w.scope_type = 'org'
        or (w.scope_type = 'individual' and w.scope_id = t.uid)
        or (
          w.scope_type = 'group'
          and exists (
            select 1
            from public.profiles p
            where p.id = t.uid
              and p.group_id = w.scope_id
          )
        )
      )
  );
$$;

comment on function app.is_frozen(text, uuid) is
  'A module is frozen for a person once an active window for that person''s own org has passed its grace period or was frozen explicitly.';

create or replace function app.claim_window_open(p_user uuid default null)
returns boolean
language sql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
  with ctx as (
    select
      coalesce(p_user, auth.uid()) as uid,
      coalesce(
        (
          select p.org_id
          from public.profiles p
          where p.id = coalesce(p_user, auth.uid())
        ),
        app.active_org_id(),
        app.default_org_id()
      ) as org_id
  ),
  matching as (
    select c.*
    from public.claim_cycles c
    cross join ctx
    where (c.org_id is null or c.org_id = ctx.org_id)
      and (
        c.scope_type = 'org'
        or (c.scope_type = 'individual' and c.scope_id = ctx.uid)
        or (
          c.scope_type = 'group'
          and exists (
            select 1
            from public.profiles p
            where p.id = ctx.uid
              and p.group_id = c.scope_id
          )
        )
      )
  ),
  -- A cycle may open in one year and close in the next: containment, not
  -- `extract(year)`, decides whether it is live. The narrowest scope wins.
  live as (
    select m.*
    from matching m
    where current_date between m.opens_on and coalesce(m.grace_until, m.closes_on)
    order by
      (m.scope_type = 'individual') desc,
      (m.scope_type = 'group') desc,
      m.opens_on desc
    limit 1
  ),
  configured as (
    select m.*
    from matching m
    order by
      (m.scope_type = 'individual') desc,
      (m.scope_type = 'group') desc,
      m.opens_on desc
    limit 1
  )
  select case
    when (select uid from ctx) is null then false
    when not app.is_member() then false
    when app.is_frozen('claims', (select uid from ctx)) then false
    when exists (select 1 from live) then (
      select l.frozen_at is null from live l
    )
    when exists (select 1 from configured) then false
    else coalesce(
      (
        select (s.value #>> '{}') = 'open'
        from public.app_settings s
        where s.key = 'claims.window.unconfigured'
      ),
      true
    )
  end;
$$;

comment on function app.claim_window_open(uuid) is
  'True while the claimant''s own org/scope cycle contains today. A configured cycle that does not contain today is closed; no configured cycle follows claims.window.unconfigured.';

create or replace function app.review_window_open(p_kind text)
returns boolean
language sql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
  with ctx as (
    select
      auth.uid() as uid,
      coalesce(
        (select p.org_id from public.profiles p where p.id = auth.uid()),
        app.active_org_id(),
        app.default_org_id()
      ) as org_id
  ),
  matching as (
    select r.*
    from public.review_cycles r
    cross join ctx
    where r.kind = p_kind
      and (r.org_id is null or r.org_id = ctx.org_id)
  ),
  live as (
    select m.*
    from matching m
    where current_date between m.opens_on and coalesce(m.grace_until, m.closes_on)
    order by m.opens_on desc
    limit 1
  ),
  configured as (
    select m.*
    from matching m
    order by m.opens_on desc
    limit 1
  )
  select case
    when p_kind is null or p_kind not in ('dc', 'apc') then false
    when not app.is_member() then false
    when app.is_frozen('reports', auth.uid()) then false
    when exists (select 1 from live) then (
      select l.frozen_at is null from live l
    )
    when exists (select 1 from configured) then false
    else coalesce(
      (
        select (s.value #>> '{}') = 'open'
        from public.app_settings s
        where s.key = 'reports.window.unconfigured'
      ),
      true
    )
  end;
$$;

comment on function app.review_window_open(text) is
  'True while the caller''s own org DC/APC cycle contains today. A configured cycle that does not contain today is closed.';

create or replace function app.report_cycle_open(p_scholar uuid)
returns boolean
language sql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
  with ctx as (
    select
      p_scholar as scholar_id,
      coalesce(
        (select p.org_id from public.profiles p where p.id = p_scholar),
        app.default_org_id()
      ) as org_id
  ),
  matching as (
    select r.*
    from public.review_cycles r
    cross join ctx
    where r.kind = app.review_kind_for(p_scholar)
      and (r.org_id is null or r.org_id = ctx.org_id)
  ),
  live as (
    select m.*
    from matching m
    where current_date between m.opens_on and coalesce(m.grace_until, m.closes_on)
    order by m.opens_on desc
    limit 1
  ),
  configured as (
    select m.*
    from matching m
    order by m.opens_on desc
    limit 1
  )
  select case
    when p_scholar is null then false
    when not app.is_member() then false
    when app.is_frozen('reports', p_scholar) then false
    when exists (select 1 from live) then (
      select l.frozen_at is null from live l
    )
    when exists (select 1 from configured) then false
    else coalesce(
      (
        select (s.value #>> '{}') = 'open'
        from public.app_settings s
        where s.key = 'reports.window.unconfigured'
      ),
      true
    )
  end;
$$;

comment on function app.report_cycle_open(uuid) is
  'True while the scholar''s own org DC/APC cycle contains today; the guide''s decision uses the scholar''s calendar.';

-- =============================================================================
--  6. AUDIT LEDGER HARDENING
-- =============================================================================
-- 0002 granted INSERT on every table and 0045/0054 only constrained the row a
-- member could append. A member could therefore post a well-formed
-- `leave.approve` row for themselves and have `app.set_audit_hash` sign it into
-- the chain. Direct client inserts are revoked. The guard below is the second
-- line of defence (and the rule any future definer function inherits): the actor
-- is the signed-in user, the org is one they belong to, and a platform row is
-- super-admin only.

revoke insert on public.audit_log from authenticated;
revoke insert on public.audit_log from anon;

create or replace function app.guard_audit_insert()
returns trigger
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
begin
  -- Service role and the signed-email/definer path have no JWT. They are the
  -- trusted writers (the email route is already authorised by a signed token).
  if v_uid is null then
    return new;
  end if;

  if new.actor_id is null then
    new.actor_id := v_uid;
  elsif new.actor_id <> v_uid then
    raise exception 'An audit row must be attributed to the signed-in actor'
      using errcode = '42501';
  end if;

  if coalesce(btrim(new.action), '') = '' then
    raise exception 'An audit action is required' using errcode = '22023';
  end if;

  if new.org_id is null then
    -- Force the row into the actor's active org; a member with no resolvable
    -- active org falls back to the default org. The platform super-admin keeps
    -- the org-less row that 0054 defined.
    new.org_id := coalesce(
      app.active_org_id(),
      case
        when app.has_role('super_admin') then null
        else app.default_org_id()
      end
    );
  end if;

  if new.org_id is not null then
    if not (app.has_role('super_admin') or app.is_org_member(new.org_id)) then
      raise exception 'An audit row must belong to the actor''s organisation'
        using errcode = '42501';
    end if;
  elsif not app.has_role('super_admin') then
    raise exception 'Only the platform super-admin may append an org-less audit row'
      using errcode = '42501';
  end if;

  return new;
end;
$$;

comment on function app.guard_audit_insert() is
  'BEFORE INSERT guard: actor_id is auth.uid(), org_id is an org the actor belongs to, an org-less row is platform-only.';

drop trigger if exists audit_log_insert_guard on public.audit_log;
create trigger audit_log_insert_guard
  before insert on public.audit_log
  for each row execute function app.guard_audit_insert();

-- Trigger order matters: Postgres fires same-timing row triggers in name order,
-- and `audit_log_insert_guard` sorts before `trg_audit_log_hash` (0001), so the
-- actor/org it stamps are part of the hash computed by `app.set_audit_hash()`.

-- The policy is kept in step with the guard. A member may append to an org they
-- belong to (the active-org restriction is lifted because the definer path may
-- write for a secondary org); the platform super-admin may append an org-less
-- or org-scoped (`org.*`) row. Direct `authenticated` inserts are still revoked.
drop policy if exists audit_log_insert on public.audit_log;
create policy audit_log_insert on public.audit_log
  for insert to authenticated
  with check (
    actor_id = auth.uid()
    and app.is_member()
    and (
      (
        audit_log.org_id is not null
        and (
          app.is_org_member(audit_log.org_id)
          or (
            app.has_role('super_admin')
            and audit_log.action like 'org.%'
          )
        )
      )
      or (
        audit_log.org_id is null
        and app.has_role('super_admin')
      )
    )
  );

comment on policy audit_log_insert on public.audit_log is
  'A member may append to a ledger of an org they belong to; the platform super-admin may append a platform or org.* row. Direct client inserts are revoked; rows arrive through SECURITY DEFINER functions or public.write_audit().';

-- The single supported client-facing writer. It derives the actor, validates
-- the entity/action shape and stamps the org. Keeping this SECURITY DEFINER lets
-- a future action stop relying on the insert grant at all.
create or replace function public.write_audit(
  p_action      text,
  p_entity_type text,
  p_entity_id   text default null,
  p_before      jsonb default null,
  p_after       jsonb default null,
  p_org_id      uuid default null
)
returns bigint
language plpgsql
volatile
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  v_org uuid;
  v_id  bigint;
begin
  if v_uid is null then
    raise exception 'Not authenticated' using errcode = '28000';
  end if;

  if coalesce(btrim(p_action), '') = '' then
    raise exception 'An audit action is required' using errcode = '22023';
  end if;

  if coalesce(btrim(p_entity_type), '') = '' then
    raise exception 'An audit entity type is required' using errcode = '22023';
  end if;

  if p_org_id is not null
     and not (app.has_role('super_admin') or app.is_org_member(p_org_id)) then
    raise exception 'You cannot write an audit row for that organisation'
      using errcode = '42501';
  end if;

  v_org := coalesce(
    p_org_id,
    app.active_org_id(),
    case
      when app.has_role('super_admin') then null
      else app.default_org_id()
    end
  );

  insert into public.audit_log (
    actor_id, actor_role, action, entity_type, entity_id,
    before, after, org_id
  ) values (
    v_uid,
    app.primary_role_for(v_uid),
    btrim(p_action),
    btrim(p_entity_type),
    p_entity_id,
    p_before,
    p_after,
    v_org
  )
  returning id into v_id;

  return v_id;
end;
$$;

comment on function public.write_audit(text, text, text, jsonb, jsonb, uuid) is
  'The supported client-facing audit writer: derives actor_id = auth.uid(), stamps the org and validates the actor''s membership.';

revoke all on function public.write_audit(text, text, text, jsonb, jsonb, uuid)
  from public, anon;
grant execute on function public.write_audit(text, text, text, jsonb, jsonb, uuid)
  to authenticated, service_role;

-- =============================================================================
--  7. INDEXES FOR THE PREDICATES THE POLICIES ADD
-- =============================================================================
-- The generic `(org_id)` index from §1 covers the boundary itself; these cover
-- the second column a policy or list query always filters on.
create index if not exists events_org_start_idx
  on public.events (org_id, starts_at)
  where status = 'published';

create index if not exists projects_org_status_idx
  on public.projects (org_id, status);

create index if not exists meetings_org_start_idx
  on public.meetings (org_id, starts_at);

create index if not exists conference_requests_org_status_idx
  on public.conference_requests (org_id, status, starts_on);

create index if not exists reimbursements_org_status_idx
  on public.reimbursements (org_id, status, created_at desc);

create index if not exists progress_reports_org_scholar_idx
  on public.scholar_progress_reports (org_id, scholar_id, created_at desc);

create index if not exists chat_messages_org_created_idx
  on public.chat_messages (org_id, created_at desc);

create index if not exists email_messages_org_received_idx
  on public.email_messages (org_id, received_at desc);

create index if not exists email_outbox_org_due_idx
  on public.email_outbox (org_id, scheduled_for)
  where status in ('queued', 'failed');

create index if not exists leave_comments_org_request_idx
  on public.leave_comments (org_id, request_id, created_at);

create index if not exists claim_approvals_org_claim_idx
  on public.claim_approvals (org_id, claim_id, stage);

create index if not exists leave_requests_org_status_idx
  on public.leave_requests (org_id, status, starts_on);

create index if not exists claims_org_status_idx
  on public.claims (org_id, status, incurred_on);

create index if not exists hall_bookings_org_start_idx
  on public.hall_bookings (org_id, starts_at);

create index if not exists audit_log_org_time_idx
  on public.audit_log (org_id, created_at desc, id desc);

create index if not exists org_memberships_org_status_effective_idx
  on public.org_memberships (org_id, status, effective_to);

-- =============================================================================
--  8. END OF 0060_org_completeness.sql
-- =============================================================================
