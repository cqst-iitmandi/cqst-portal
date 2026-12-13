-- =============================================================================
--  CQST Portal - 0057_email_delivery.sql
--
--  Delivery observability and suppression
--  (docs/NOTIFICATIONS_AND_SCALE.md §4, §5, §7).
--
--  What this migration does
--    1. `email_events` - the delivery ledger the contract names but 0001 never
--       created: one row per provider outcome (sent / failed / bounced /
--       suppressed / complained / unsubscribed). Service-role only; no client
--       policy, so a role that may read `email_outbox` still cannot read a
--       recipient's delivery history.
--    2. Extends `email_suppressions` with the org, the source and an update
--       time so a hard bounce can be recorded without touching an existing
--       administrative suppression. A NULL `org_id` keeps the meaning it has
--       today: the address is suppressed everywhere.
--    3. Repairs the outbox due index. The dispatcher asks for
--       `status in ('queued', 'failed')`; 0001 only indexed the queued half.
--
--  Deliberate limits
--    * No provider webhook is wired here. A bounce is recorded from the send
--      result (`retryable = false`) and from the inbound probe; a webhook can
--      insert the same rows later without a schema change.
--    * No mailbox, org identity or per-org suppression uniqueness is added;
--      `email_suppressions.email` stays the primary key so a global suppression
--      cannot be duplicated by an org-scoped one.
-- =============================================================================

set search_path = public, extensions, pg_temp;

-- =============================================================================
--  1. DELIVERY EVENTS
-- =============================================================================

create table if not exists public.email_events (
  id          bigserial primary key,
  outbox_id   bigint references public.email_outbox (id) on delete set null,
  org_id      uuid references public.org_units (id) on delete set null,
  to_email    citext not null,
  event       text not null,
  template    text,
  provider_id text,
  detail      jsonb not null default '{}'::jsonb,
  created_at  timestamptz not null default now(),
  constraint email_events_event_check
    check (
      event in (
        'queued', 'sent', 'failed', 'bounced', 'complained',
        'suppressed', 'unsubscribed', 'deferred'
      )
    )
);

comment on table public.email_events is
  'Delivery ledger: one row per provider outcome, service-role only (docs/NOTIFICATIONS_AND_SCALE.md §5).';
comment on column public.email_events.event is
  'sent | failed | bounced | complained | suppressed | unsubscribed | deferred | queued.';

create index if not exists email_events_recipient_idx
  on public.email_events (to_email, created_at desc);

create index if not exists email_events_outbox_idx
  on public.email_events (outbox_id);

create index if not exists email_events_org_created_idx
  on public.email_events (org_id, created_at desc);

alter table public.email_events enable row level security;
alter table public.email_events force row level security;

-- Worker plumbing: no client policy on purpose. The outbox ledger stays the
-- only mail table office/chair may read; the events table never exposes a
-- recipient's delivery history to another role.
revoke all on public.email_events from public, anon, authenticated;
grant all on public.email_events to service_role;
grant usage, select on sequence public.email_events_id_seq to service_role;

-- =============================================================================
--  2. SUPPRESSIONS
-- =============================================================================
-- `0001` created (email citext primary key, reason, created_at). A bounce now
-- records the org it happened in and where the suppression came from; an
-- administrative row keeps its original meaning when `org_id` is NULL.

alter table public.email_suppressions
  add column if not exists org_id     uuid references public.org_units (id) on delete set null,
  add column if not exists source     text,
  add column if not exists updated_at timestamptz not null default now();

create index if not exists email_suppressions_org_idx
  on public.email_suppressions (org_id, email);

alter table public.email_suppressions enable row level security;
alter table public.email_suppressions force row level security;

-- The 0015 policies already allow office/chair/super-admin to read and
-- super-admin to write. Code writes through the service role, so no wider
-- grant is needed here.
grant all on public.email_suppressions to service_role;

comment on column public.email_suppressions.org_id is
  'Org that observed the bounce; NULL means the suppression applies to every org.';
comment on column public.email_suppressions.source is
  'hard_bounce | complaint | manual | inbound_probe.';

-- =============================================================================
--  3. OUTBOX DUE INDEX
-- =============================================================================
-- The dispatcher leases `queued` and `failed` rows, so the partial predicate
-- must include both; otherwise the failed half is a growing sequential scan.

create index if not exists email_outbox_status_due_idx
  on public.email_outbox (status, scheduled_for, attempts)
  where status in ('queued', 'failed');
