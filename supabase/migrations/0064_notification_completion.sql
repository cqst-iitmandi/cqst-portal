-- =============================================================================
--  CQST Portal - 0064_notification_completion.sql
--
--  Notification completion: one-click unsubscribe, durable routine opt-out,
--  keyset-pagination and dispatch support indexes
--  (docs/NOTIFICATIONS_AND_SCALE.md §2.2, §4, §6;
--  docs/features/notifications-and-email.md §3.3, §3.8).
--
--  What this migration does
--    1. `email_unsubscribes` - the durable record of a routine-email opt-out
--       made through the signed one-click link. It is read as a hard gate by
--       `loadDeliveryMeta`, so a preference reset cannot silently re-subscribe a
--       person. Decision, security and statutory mail are unaffected: the
--       policy engine ignores the routine flag for those classes.
--    2. `notifications_user_created_idx` - the exact keyset order the list
--       endpoint asks for (`user_id`, newest first). 0048 indexes unread and
--       org, neither of which serves `/notifications?before=...`.
--    3. `email_outbox` recipient/status indexes for the unsubscribe cleanup and
--       the pre-send metadata read, both of which filter by address.
--
--  Deliberate limits
--    * No provider webhook. An unsubscribe is recorded from the endpoint; a
--      future feedback loop can insert the same rows without a schema change.
--    * The unsubscribe token itself is stateless and signed: nothing here mints
--      or stores it, so a leaked database does not hand out unsubscribe links.
--    * `email_suppressions` keeps its meaning (a hard bounce). An unsubscribe is
--      never written there, because a suppression would also stop a leave
--      decision.
-- =============================================================================

set search_path = public, extensions, pg_temp;

-- =============================================================================
--  1. DURABLE ROUTINE OPT-OUT
-- =============================================================================

create table if not exists public.email_unsubscribes (
  email      citext primary key,
  user_id    uuid references public.profiles (id) on delete set null,
  scope      text not null default 'routine',
  reason     text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint email_unsubscribes_scope_check check (scope in ('routine'))
);

comment on table public.email_unsubscribes is
  'A recipient''s durable opt-out from routine email (one-click link). Decision, security and statutory mail is unaffected.';
comment on column public.email_unsubscribes.scope is
  'Only routine today. A future per-stream unsubscribe adds a value here, not a new table.';
comment on column public.email_unsubscribes.reason is
  'Human-readable origin of the opt-out; never contains message content.';

create index if not exists email_unsubscribes_user_idx
  on public.email_unsubscribes (user_id);

drop trigger if exists email_unsubscribes_updated_at on public.email_unsubscribes;
create trigger email_unsubscribes_updated_at
  before update on public.email_unsubscribes
  for each row execute function app.set_updated_at();

alter table public.email_unsubscribes enable row level security;
alter table public.email_unsubscribes force row level security;

-- The office may audit who opted out; nobody but the service role writes.
-- The settings page clears its own row through a guarded server action with the
-- service role, so a client cannot delete an audit record directly.
drop policy if exists email_unsubscribes_select on public.email_unsubscribes;
create policy email_unsubscribes_select on public.email_unsubscribes
  for select to authenticated
  using (
    app.can_access_portal()
    and app.has_any(array['office', 'chair', 'super_admin'])
  );

revoke all on public.email_unsubscribes from public, anon, authenticated;
grant select on public.email_unsubscribes to authenticated;
grant all on public.email_unsubscribes to service_role;

-- =============================================================================
--  2. NOTIFICATION LIST KEYSET
-- =============================================================================

create index if not exists notifications_user_created_idx
  on public.notifications (user_id, created_at desc, id);

-- =============================================================================
--  3. OUTBOX SUPPORT INDEXES
-- =============================================================================

-- `loadDeliveryMeta` reads today's rows by address; the unsubscribe cleanup
-- reads pending rows by address and status. Neither has an index today, so a
-- large centre scans the outbox for every event.
create index if not exists email_outbox_recipient_created_idx
  on public.email_outbox (to_email, created_at desc);

create index if not exists email_outbox_recipient_status_idx
  on public.email_outbox (to_email, status)
  where status in ('queued', 'failed');
