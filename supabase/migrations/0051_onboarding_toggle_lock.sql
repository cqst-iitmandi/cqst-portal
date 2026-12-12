-- =============================================================================
--  CQST Portal - 0051_onboarding_toggle_lock.sql
--
--  `onboarding.enabled` opens and closes the public /join form. That is a
--  platform setting, not an office review decision: office and chair keep the
--  application queue, but only a super_admin may write the flag. The server
--  action mirrors this rule, so the console and the database agree.
--
--  Reads stay open to active portal members (the join page and the admin
--  console both show the current state), and no other flag changes behaviour.
--
--  Forward-only; run after 0049 (portal boundary) and 0050.
-- =============================================================================

set search_path = public, extensions, pg_temp;

-- ── Read: any active member, so the console can show the current state ──────
drop policy if exists feature_flags_select on public.feature_flags;
create policy feature_flags_select on public.feature_flags
  for select to authenticated
  using (app.can_access_portal());

-- ── Write: the platform administrator only ──────────────────────────────────
-- Replaces the earlier policy so an office or chair role can never insert,
-- update or delete a flag, even if its rank would satisfy a broader predicate.
drop policy if exists feature_flags_write on public.feature_flags;
create policy feature_flags_write on public.feature_flags
  for all to authenticated
  using (app.has_role('super_admin'))
  with check (app.has_role('super_admin'));

-- RLS is the authority; the grant just narrows the surface to logged-in users.
revoke insert, update, delete on public.feature_flags from anon;

comment on table public.feature_flags is
  'Portal switches. Only a super_admin may write: onboarding.enabled controls the public /join form.';
