-- =============================================================================
--  CQST Portal - 0052_seat_aware_actions.sql
--
--  The policies from 0044/0045 already accept a live office/chair seat
--  (`app.is_org_office()` / `app.is_org_chair()`), but the operational helpers
--  behind them still asked only for the legacy global role:
--
--    * `app.can_manage_ta()` masked every TA policy from 0044/0045, so a future
--      org office/chair who holds a seat but no global role was denied at the
--      database even after the server action learned about seats;
--    * `progress_reports_read` / `progress_reports_update` (0033) let only the
--      global office/chair decide a DC/APC report, so a seat holder could not
--      read the report the action was about to decide;
--    * freeze windows, claim cycles and review cycles admit a seat but carried
--      no platform break-glass at all.
--
--  This migration adds one seat-aware helper, points `app.can_manage_ta()` at
--  it, and makes the two report policies ask the same question.
--
--  Nothing from 0044 is removed: its TA policies and the `ta_duties_guard`
--  trigger stay in force with exactly their previous conditions. The platform
--  policies added below are ADDITIVE permissive policies (Postgres ORs them with
--  the existing ones), so the seat rules are unchanged and the super_admin gets
--  an explicit break-glass path. A platform super_admin stands outside the org
--  plane (`app.active_org_id()` is NULL), which is why those policies do not
--  carry an `org_id = app.active_org_id()` condition: the row lands in the
--  default org, and CQST is the only seed.
--
--  Forward-only; run after 0044 (TA helpers), 0045 (org_id + seats), 0046
--  (freeze/window enforcement) and 0050 (org isolation).
-- =============================================================================

set search_path = public, extensions, pg_temp;

-- =============================================================================
--  1. ONE QUESTION: MAY THIS PERSON RUN THE ORG'S OPERATIONAL COMMANDS?
-- =============================================================================
-- Mirrors `canManageOrg()` in `src/lib/authority.ts`: the platform super_admin,
-- or a live office/chair seat in the active org. The 0045 legacy bridge inside
-- `app.is_org_office()`/`app.is_org_chair()` still honours the global role while
-- the org has no live seat for it, so a deployment that has not assigned a seat
-- yet keeps working.
--
-- `app.is_member()` is kept from the old `can_manage_ta()` so the seat branch
-- does not quietly drop the "active account" gate: a suspended or blocked
-- profile never manages the org, seat or not.
create or replace function app.can_manage_org()
returns boolean
language sql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
  with active as (select app.active_org_id() as id)
  select app.is_member()
     and coalesce(
       app.has_role('super_admin')
       or app.is_org_office((select id from active))
       or app.is_org_chair((select id from active)),
       false
     );
$$;

comment on function app.can_manage_org() is
  'Active member who is the platform super_admin or holds a live office/chair seat in the active org (plus the 0045 legacy bridge). Mirrors canManageOrg() in src/lib/authority.ts.';

create or replace function public.can_manage_org()
returns boolean
language sql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
  select app.can_manage_org();
$$;

comment on function public.can_manage_org() is
  'PostgREST wrapper for app.can_manage_org(). Same answer as the server action gate.';

revoke all on function app.can_manage_org() from public, anon;
revoke all on function public.can_manage_org() from public, anon;
grant execute on function app.can_manage_org() to authenticated, service_role;
grant execute on function public.can_manage_org() to authenticated, service_role;

-- =============================================================================
--  2. TA: THE SEAT IS THE AUTHORITY
-- =============================================================================
-- The TA policies in 0044/0045 keep their shape: `app.can_manage_ta()` AND a
-- live office/chair seat in the row's org AND `created_by = auth.uid()`. Only
-- the helper changes, so a seat holder now satisfies all three gates.
create or replace function app.can_manage_ta()
returns boolean
language sql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
  select app.can_manage_org();
$$;

comment on function app.can_manage_ta() is
  'Office/chair may allocate, edit and close TA duties and incharges. Accepts a live office/chair seat in the active org (0052), not only the legacy global role.';

-- =============================================================================
--  3. PLATFORM BREAK-GLASS (ADDITIVE)
-- =============================================================================
-- The existing 0044/0045 policies stay untouched. These only let the platform
-- super_admin act when the org's office/chair is unavailable; the server actions
-- write the audit row. Insert stays attributable, update keeps the row's owner.
do $$
begin
  -- ── TA incharge ──────────────────────────────────────────────────────────
  if to_regclass('public.ta_incharge_assignments') is not null then
    execute $p$
      drop policy if exists ta_incharge_super_admin_insert on public.ta_incharge_assignments;
      create policy ta_incharge_super_admin_insert on public.ta_incharge_assignments
        for insert to authenticated
        with check (app.has_role('super_admin') and created_by = auth.uid());

      drop policy if exists ta_incharge_super_admin_update on public.ta_incharge_assignments;
      create policy ta_incharge_super_admin_update on public.ta_incharge_assignments
        for update to authenticated
        using (app.has_role('super_admin'))
        with check (app.has_role('super_admin'));
    $p$;
  end if;

  -- ── TA duties ────────────────────────────────────────────────────────────
  if to_regclass('public.ta_duties') is not null then
    execute $p$
      drop policy if exists ta_duties_super_admin_insert on public.ta_duties;
      create policy ta_duties_super_admin_insert on public.ta_duties
        for insert to authenticated
        with check (
          app.has_role('super_admin')
          and created_by = auth.uid()
          and status = 'proposed'
        );

      drop policy if exists ta_duties_super_admin_update on public.ta_duties;
      create policy ta_duties_super_admin_update on public.ta_duties
        for update to authenticated
        using (app.has_role('super_admin'))
        with check (app.has_role('super_admin'));
    $p$;
  end if;

  -- ── Freeze windows ───────────────────────────────────────────────────────
  if to_regclass('public.freeze_windows') is not null then
    execute $p$
      drop policy if exists freeze_windows_super_admin_insert on public.freeze_windows;
      create policy freeze_windows_super_admin_insert on public.freeze_windows
        for insert to authenticated
        with check (app.has_role('super_admin') and created_by = auth.uid());

      drop policy if exists freeze_windows_super_admin_update on public.freeze_windows;
      create policy freeze_windows_super_admin_update on public.freeze_windows
        for update to authenticated
        using (app.has_role('super_admin'))
        with check (app.has_role('super_admin'));
    $p$;
  end if;

  -- ── Claim cycles ─────────────────────────────────────────────────────────
  if to_regclass('public.claim_cycles') is not null then
    execute $p$
      drop policy if exists claim_cycles_super_admin_insert on public.claim_cycles;
      create policy claim_cycles_super_admin_insert on public.claim_cycles
        for insert to authenticated
        with check (app.has_role('super_admin') and created_by = auth.uid());

      drop policy if exists claim_cycles_super_admin_update on public.claim_cycles;
      create policy claim_cycles_super_admin_update on public.claim_cycles
        for update to authenticated
        using (app.has_role('super_admin'))
        with check (app.has_role('super_admin'));
    $p$;
  end if;

  -- ── Review cycles (DC / APC) ─────────────────────────────────────────────
  if to_regclass('public.review_cycles') is not null then
    execute $p$
      drop policy if exists review_cycles_super_admin_insert on public.review_cycles;
      create policy review_cycles_super_admin_insert on public.review_cycles
        for insert to authenticated
        with check (app.has_role('super_admin') and created_by = auth.uid());

      drop policy if exists review_cycles_super_admin_update on public.review_cycles;
      create policy review_cycles_super_admin_update on public.review_cycles
        for update to authenticated
        using (app.has_role('super_admin'))
        with check (app.has_role('super_admin'));
    $p$;
  end if;
end $$;

-- =============================================================================
--  4. PROGRESS REPORTS: THE OFFICE SEAT MAY READ AND DECIDE
-- =============================================================================
-- The `decideProgressReportAction` server action reads the report, then updates
-- it, with the caller's own client. Both policies were global-role only, so a
-- seat-only office was denied on the read before the write was ever attempted.
-- The guide and committee branches are reproduced verbatim from 0033; only the
-- office/chair branch becomes seat-aware. The 0046 window/freeze restrictive
-- policies still apply on top (they are ANDed, never bypassed here).
do $$
begin
  if to_regclass('public.scholar_progress_reports') is not null then
    execute $p$
      drop policy if exists progress_reports_read on public.scholar_progress_reports;
      create policy progress_reports_read on public.scholar_progress_reports
        for select to authenticated
        using (
          app.can_manage_org()
          or scholar_id = auth.uid()
          or app.is_advisor_of(scholar_id)
          or (
            status = 'approved'
            and exists (
              select 1
              from public.scholar_committee_members m
              join public.scholar_committees c on c.id = m.committee_id
              where c.scholar_id = scholar_progress_reports.scholar_id
                and m.user_id = auth.uid()
            )
          )
        );

      drop policy if exists progress_reports_update on public.scholar_progress_reports;
      create policy progress_reports_update on public.scholar_progress_reports
        for update to authenticated
        using (app.can_manage_org() or app.is_advisor_of(scholar_id))
        with check (app.can_manage_org() or app.is_advisor_of(scholar_id));
    $p$;
  end if;
end $$;
