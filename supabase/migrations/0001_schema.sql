-- =============================================================================
--  CQST Portal — 0001_schema.sql
--  PostgreSQL 15+ (Supabase). Data lives in `public`, helpers in `app`.
--
--  Conventions
--    * timestamptz everywhere, `updated_at` maintained by trigger.
--    * enums only where the product spec names one; short closed sets elsewhere
--      are text + CHECK so a value can be added in a migration without a
--      table rewrite.
--    * nothing is hard-deleted except `auth.users` cascades.
-- =============================================================================

set search_path = public, extensions;

-- pgcrypto  -> gen_random_uuid(), digest() for the hash chains
-- citext    -> case-insensitive email columns
-- btree_gist-> lets an EXCLUDE constraint mix `=` (uuid) with `&&` (daterange)
-- pg_trgm   -> trigram search on names
create extension if not exists pgcrypto   with schema public;
create extension if not exists citext     with schema public;
create extension if not exists btree_gist with schema public;
create extension if not exists pg_trgm    with schema public;

create schema if not exists app;
comment on schema app is
  'Helper + trigger functions. All security definer functions pin search_path.';

-- =============================================================================
--  ENUMS
-- =============================================================================

create type public.profile_status as enum ('active', 'suspended', 'alumni');

create type public.leave_status as enum (
  'draft',
  'submitted',
  'advisor_review',
  'chair_review',
  'approved',
  'rejected',
  'returned',
  'withdrawn',
  'active',
  'completed',
  'cancelled'
);

create type public.leave_decision as enum ('approve', 'reject', 'return', 'delegate');

create type public.email_direction as enum ('inbound', 'outbound');

create type public.email_triage_status as enum ('open', 'resolved', 'ignored');

create type public.outbox_status as enum ('queued', 'sending', 'sent', 'failed', 'suppressed');

-- =============================================================================
--  IDENTITY
-- =============================================================================

create table public.profiles (
  id           uuid primary key references auth.users (id) on delete cascade,
  email        citext not null unique,
  full_name    text not null,
  display_name text,
  role_title   text,
  department   text,
  roll_number  text,
  phone_enc    bytea,                       -- pgcrypto-encrypted, key version in prefix
  avatar_path  text,
  status       public.profile_status not null default 'active',
  consent_at   timestamptz,
  last_seen_at timestamptz,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  constraint profiles_email_shape check (email ~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$'),
  constraint profiles_name_len check (char_length(full_name) between 1 and 160)
);

create index profiles_status_idx on public.profiles (status);
create index profiles_department_idx on public.profiles (department);
create index profiles_full_name_trgm_idx on public.profiles using gin (full_name gin_trgm_ops);

comment on column public.profiles.phone_enc is
  'pgcrypto-encrypted phone number; never selected into a client payload.';

create table public.roles (
  key         text primary key,
  label       text not null,
  rank        int not null,
  description text,
  is_system   boolean not null default true,
  created_at  timestamptz not null default now(),
  constraint roles_key_shape check (key ~ '^[a-z][a-z0-9_]{1,39}$'),
  constraint roles_rank_range check (rank between 0 and 1000)
);

comment on column public.roles.rank is
  'Authority 0-1000. A grant may never exceed the grantor''s rank.';

create table public.user_roles (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null references public.profiles (id) on delete cascade,
  role_key   text not null references public.roles (key) on update cascade on delete restrict,
  scope      jsonb not null default '{}'::jsonb,
  granted_by uuid references public.profiles (id) on delete set null,
  granted_at timestamptz not null default now(),
  expires_at timestamptz,
  constraint user_roles_scope_object check (jsonb_typeof(scope) = 'object'),
  constraint user_roles_expiry_after_grant check (expires_at is null or expires_at > granted_at)
);

-- `UNIQUE` does not accept an expression, so the coalesced scope is a unique index.
-- Result: one grant per (user, role, scope) — re-granting the same role in the same
-- scope is an upsert, while `{project_id: X}` and `{project_id: Y}` coexist.
create unique index user_roles_unique_idx
  on public.user_roles (user_id, role_key, coalesce(scope, '{}'::jsonb));

create index user_roles_user_idx on public.user_roles (user_id);
create index user_roles_role_idx on public.user_roles (role_key);

create table public.advisor_assignments (
  id             uuid primary key default gen_random_uuid(),
  student_id     uuid not null references public.profiles (id) on delete cascade,
  advisor_id     uuid not null references public.profiles (id) on delete cascade,
  is_primary     boolean not null default false,
  effective_from date not null default current_date,
  effective_to   date,
  created_by     uuid references public.profiles (id) on delete set null,
  created_at     timestamptz not null default now(),
  constraint advisor_not_self check (student_id <> advisor_id),
  constraint advisor_effective_range check (effective_to is null or effective_to >= effective_from)
);

-- Exactly one primary advisor at a time per student (PLAN §8).
create unique index one_primary_advisor_idx
  on public.advisor_assignments (student_id)
  where is_primary and effective_to is null;

create index advisor_assignments_advisor_idx
  on public.advisor_assignments (advisor_id)
  where effective_to is null;

create table public.invitations (
  id          uuid primary key default gen_random_uuid(),
  email       citext not null,
  role_key    text not null references public.roles (key) on update cascade on delete restrict,
  scope       jsonb not null default '{}'::jsonb,
  token_hash  text not null unique,          -- SHA-256 of the single-use token
  invited_by  uuid not null references public.profiles (id) on delete cascade,
  expires_at  timestamptz not null,
  accepted_at timestamptz,
  revoked_at  timestamptz,
  note        text,
  created_at  timestamptz not null default now(),
  constraint invitations_scope_object check (jsonb_typeof(scope) = 'object')
);

create index invitations_email_idx on public.invitations (email);
create index invitations_open_idx
  on public.invitations (expires_at)
  where accepted_at is null and revoked_at is null;

create table public.auth_events (
  id         bigserial primary key,
  user_id    uuid references public.profiles (id) on delete set null,
  email      citext,
  event      text not null,                  -- sign_in | sign_out | mfa_challenge | reset_request ...
  outcome    text not null default 'success',
  ip_hash    text,
  ua_hash    text,
  request_id text,
  metadata   jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index auth_events_user_time_idx on public.auth_events (user_id, created_at desc);
create index auth_events_event_time_idx on public.auth_events (event, created_at desc);

create table public.consent_records (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references public.profiles (id) on delete cascade,
  kind        text not null default 'privacy_policy',
  version     text not null,
  accepted_at timestamptz not null default now(),
  ip_hash     text,
  ua_hash     text,
  text_sha256 text,
  unique (user_id, kind, version)
);

-- =============================================================================
--  LEAVE
-- =============================================================================

create table public.leave_types (
  key                        text primary key,
  label                      text not null,
  requires_document          boolean not null default false,
  document_required_above_days numeric(5, 2),
  max_days_per_instance      numeric(5, 2),
  sub_cap_days               numeric(5, 2),
  counts_against_quota       boolean not null default true,
  sort_order                 int not null default 0,
  active                     boolean not null default true,
  created_at                 timestamptz not null default now(),
  updated_at                 timestamptz not null default now(),
  constraint leave_types_instance_cap check (max_days_per_instance is null or max_days_per_instance > 0),
  constraint leave_types_sub_cap check (sub_cap_days is null or sub_cap_days >= 0)
);

create table public.leave_balances (
  id                 uuid primary key default gen_random_uuid(),
  user_id            uuid not null references public.profiles (id) on delete cascade,
  academic_year      text not null,           -- '2026-27' (July 1 - June 30)
  entitled_days      numeric(6, 2) not null default 30,
  used_days          numeric(6, 2) not null default 0,
  pending_days       numeric(6, 2) not null default 0,
  carry_forward_days numeric(6, 2) not null default 0,
  override_reason    text,
  override_by        uuid references public.profiles (id) on delete set null,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  unique (user_id, academic_year),
  constraint leave_balances_year_shape check (academic_year ~ '^\d{4}-\d{2}$'),
  constraint leave_balances_non_negative check (
    entitled_days >= 0 and used_days >= 0 and pending_days >= 0 and carry_forward_days >= 0
  ),
  -- The single master quota. Pending counts, so the arithmetic the chair is shown
  -- ("12 used + 6 pending + 15 requested = 33") is exactly what the database holds.
  constraint leave_balances_within_entitlement check (
    used_days + pending_days <= entitled_days + carry_forward_days
  )
);

create index leave_balances_year_idx on public.leave_balances (academic_year);

create table public.leave_requests (
  id                   uuid primary key default gen_random_uuid(),
  ref                  text unique,                     -- CQST/LV/2026/0042 (trigger)
  applicant_id         uuid not null references public.profiles (id) on delete cascade,
  leave_type           text not null references public.leave_types (key) on update cascade on delete restrict,
  academic_year        text,                            -- filled by trigger from starts_on
  starts_on            date not null,
  ends_on              date not null,
  half_day_start       boolean not null default false,
  half_day_end         boolean not null default false,
  total_days           numeric(6, 2) not null default 0, -- computed server-side (trigger)
  reason               text not null,
  destination          text,
  contact_during_leave text,
  status               public.leave_status not null default 'draft',
  current_stage        smallint not null default 0,      -- 0 none, 1 advisor, 2 chair
  submitted_at         timestamptz,
  decided_at           timestamptz,
  cancelled_at         timestamptz,
  cancellation_reason  text,
  integrity_hash       text,
  attempt              int not null default 1,
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now(),
  constraint leave_requests_date_order check (ends_on >= starts_on),
  constraint leave_requests_days_non_negative check (total_days >= 0),
  constraint leave_requests_days_required check (status = 'draft' or total_days > 0),
  constraint leave_requests_stage_range check (current_stage between 0 and 3),
  constraint leave_requests_reason_len check (char_length(reason) between 3 and 4000),
  constraint leave_requests_halfday_span check (
    not (half_day_start and half_day_end) or starts_on = ends_on
  )
);

create index leave_requests_applicant_idx on public.leave_requests (applicant_id, starts_on desc);
create index leave_requests_status_idx on public.leave_requests (status, starts_on);
create index leave_requests_open_idx
  on public.leave_requests (starts_on)
  where status in ('submitted', 'advisor_review', 'chair_review');
create index leave_requests_ref_trgm_idx on public.leave_requests using gin (ref gin_trgm_ops);

-- No scholar may hold two live claims on the same day. btree_gist supplies the
-- `=` operator class for uuid so an equality and a range overlap can live in one
-- GiST index. Drafts, rejected, withdrawn, cancelled and completed rows are
-- excluded from the constraint so a rejected request never blocks a corrected one.
alter table public.leave_requests
  add constraint leave_requests_no_overlap
  exclude using gist (
    applicant_id with =,
    daterange(starts_on, ends_on, '[]') with &&
  )
  where (status in ('submitted', 'advisor_review', 'chair_review', 'approved', 'active'));

create table public.leave_approvals (
  id             uuid primary key default gen_random_uuid(),
  request_id     uuid not null references public.leave_requests (id) on delete cascade,
  stage          smallint not null,                    -- 1 advisor, 2 chair
  attempt        int not null default 1,
  approver_id    uuid not null references public.profiles (id) on delete cascade,
  approver_role  text references public.roles (key) on delete set null,
  decision       public.leave_decision not null,
  comments       text,
  decided_at     timestamptz not null default now(),
  ip_hash        text,
  ua_hash        text,
  signature_hash text not null,                        -- trigger-computed (see app.approval_signature)
  prev_chain_hash text,
  superseded_by  uuid references public.leave_approvals (id) on delete set null,
  source         text not null default 'portal',
  -- Insert order. The hash chain links by `seq`, not by timestamp or uuid, so the
  -- chain is replayable deterministically even when two decisions share a clock
  -- tick (now() is fixed per transaction).
  seq            bigserial not null,
  constraint leave_approvals_stage_range check (stage between 1 and 3),
  constraint leave_approvals_source check (source in ('portal', 'email', 'system')),
  -- Approvals are versioned, never overwritten (PLAN §8).
  unique (request_id, stage, attempt)
);

create index leave_approvals_request_idx on public.leave_approvals (request_id, decided_at);
create index leave_approvals_approver_idx on public.leave_approvals (approver_id, decided_at desc);

create table public.leave_comments (
  id          uuid primary key default gen_random_uuid(),
  request_id  uuid not null references public.leave_requests (id) on delete cascade,
  author_id   uuid not null references public.profiles (id) on delete cascade,
  body        text not null,
  visibility  text not null default 'participants',
  created_at  timestamptz not null default now(),
  constraint leave_comments_body_len check (char_length(body) between 1 and 4000),
  constraint leave_comments_visibility check (visibility in ('participants', 'office', 'private'))
);

create index leave_comments_request_idx on public.leave_comments (request_id, created_at);

create table public.leave_delegations (
  id           uuid primary key default gen_random_uuid(),
  delegator_id uuid not null references public.profiles (id) on delete cascade,
  delegate_id  uuid not null references public.profiles (id) on delete cascade,
  scope        jsonb not null default '{}'::jsonb,     -- {} = all, {advisor_group: id} = narrow
  starts_on    date not null default current_date,
  ends_on      date,
  reason       text,
  created_by   uuid references public.profiles (id) on delete set null,
  created_at   timestamptz not null default now(),
  revoked_at   timestamptz,
  constraint leave_delegations_not_self check (delegator_id <> delegate_id),
  constraint leave_delegations_range check (ends_on is null or ends_on >= starts_on)
);

create index leave_delegations_active_idx
  on public.leave_delegations (delegator_id)
  where revoked_at is null;
create index leave_delegations_delegate_idx
  on public.leave_delegations (delegate_id)
  where revoked_at is null;

create table public.leave_attachments (
  id           uuid primary key default gen_random_uuid(),
  request_id   uuid not null references public.leave_requests (id) on delete cascade,
  storage_path text not null,
  file_name    text not null,
  mime_type    text not null,
  size_bytes   bigint not null,
  sha256       text not null,
  uploaded_by  uuid not null references public.profiles (id) on delete cascade,
  created_at   timestamptz not null default now(),
  unique (request_id, sha256),
  constraint leave_attachments_size check (size_bytes > 0 and size_bytes <= 10485760)
);

-- =============================================================================
--  EMAIL LEDGER (append-only evidence)
-- =============================================================================

create table public.email_threads (
  id                 uuid primary key default gen_random_uuid(),
  subject_key        text,
  linked_entity_type text,
  linked_entity_id   uuid,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now()
);

create index email_threads_entity_idx
  on public.email_threads (linked_entity_type, linked_entity_id);

create table public.email_messages (
  id                  uuid primary key default gen_random_uuid(),
  direction           public.email_direction not null,
  provider            text not null default 'gmail',
  provider_id         text,
  message_id          text not null unique,      -- RFC 5322 Message-ID (idempotency guard)
  in_reply_to         text,
  -- `references` is a reserved word in SQL: always quote it.
  "references"        text[] not null default '{}',
  thread_id           uuid references public.email_threads (id) on delete set null,
  from_email          citext not null,
  from_name           text,
  to_emails           citext[] not null default '{}',
  cc_emails           citext[] not null default '{}',
  subject             text,
  text_body           text,
  html_body           text,                      -- sanitised; never rendered raw
  raw_path            text,
  raw_sha256          text,
  attachment_manifest jsonb not null default '[]'::jsonb,
  spf                 text,
  dkim                text,
  dmarc               text,
  spam_score          numeric(6, 3),
  received_at         timestamptz not null default now(),
  linked_entity_type  text,
  linked_entity_id    uuid,
  classification      text,
  confidence          numeric(4, 3),
  action_taken        text,
  action_ref          text,
  status              text not null default 'received',
  prev_hash           text,
  hash                text not null,             -- trigger-computed chain link
  created_at          timestamptz not null default now(),
  -- Insert order, so the ledger chain is replayable (`now()` is per-transaction).
  seq                 bigserial not null,
  constraint email_messages_confidence check (
    confidence is null or (confidence >= 0 and confidence <= 1)
  ),
  constraint email_messages_manifest_array check (jsonb_typeof(attachment_manifest) = 'array')
);

create index email_messages_thread_idx on public.email_messages (thread_id, received_at);
create index email_messages_from_idx on public.email_messages (from_email, received_at desc);
create index email_messages_entity_idx
  on public.email_messages (linked_entity_type, linked_entity_id, received_at);
create index email_messages_status_idx on public.email_messages (status, received_at desc);

create table public.email_attachments (
  id           uuid primary key default gen_random_uuid(),
  message_id   uuid not null references public.email_messages (id) on delete cascade,
  file_name    text not null,
  mime_type    text not null,
  size_bytes   bigint not null,
  storage_path text not null,
  sha256       text not null,
  scan_status  text not null default 'pending',
  created_at   timestamptz not null default now(),
  constraint email_attachments_size check (size_bytes > 0),
  constraint email_attachments_scan check (scan_status in ('pending', 'clean', 'infected', 'failed'))
);

comment on column public.email_attachments.message_id is
  'FK to email_messages.id (not the RFC Message-ID, which is email_messages.message_id).';

create index email_attachments_message_idx on public.email_attachments (message_id);

create table public.email_action_tokens (
  id          uuid primary key default gen_random_uuid(),
  nonce       text not null unique,              -- single use (PLAN §8)
  request_id  uuid not null references public.leave_requests (id) on delete cascade,
  stage       smallint not null,
  approver_id uuid not null references public.profiles (id) on delete cascade,
  decision    public.leave_decision not null,
  expires_at  timestamptz not null,
  used_at     timestamptz,
  created_at  timestamptz not null default now(),
  constraint email_action_tokens_stage_range check (stage between 1 and 3)
);

create index email_action_tokens_request_idx on public.email_action_tokens (request_id);
create index email_action_tokens_approver_idx on public.email_action_tokens (approver_id);

create table public.email_triage (
  id          uuid primary key default gen_random_uuid(),
  message_id  uuid not null references public.email_messages (id) on delete cascade,
  reason      text not null,
  status      public.email_triage_status not null default 'open',
  resolved_by uuid references public.profiles (id) on delete set null,
  resolved_at timestamptz,
  note        text,
  created_at  timestamptz not null default now()
);

-- One open triage row per message; resolved history is kept.
create unique index email_triage_open_idx
  on public.email_triage (message_id)
  where status = 'open';

create table public.email_suppressions (
  email      citext primary key,
  reason     text not null,
  created_at timestamptz not null default now()
);

create table public.email_outbox (
  id              bigserial primary key,
  template        text not null,
  to_email        citext not null,
  subject         text not null,
  payload         jsonb not null default '{}'::jsonb,
  idempotency_key text unique,
  status          public.outbox_status not null default 'queued',
  attempts        int not null default 0,
  scheduled_for   timestamptz not null default now(),
  sent_at         timestamptz,
  last_error      text,
  created_at      timestamptz not null default now(),
  constraint email_outbox_attempts check (attempts >= 0)
);

create index email_outbox_due_idx
  on public.email_outbox (scheduled_for)
  where status = 'queued';

-- =============================================================================
--  EVENTS
-- =============================================================================

create table public.events (
  id                    uuid primary key default gen_random_uuid(),
  slug                  text not null unique,
  title                 text not null,
  summary               text,
  description_md        text,
  kind                  text not null default 'talk',
  audience              text not null default 'all',
  location              text,
  join_url              text,
  cover_path            text,
  starts_at             timestamptz not null,
  ends_at               timestamptz,
  all_day               boolean not null default false,
  timezone              text not null default 'Asia/Kolkata',
  rrule                 text,
  capacity              int,
  registration_required boolean not null default false,
  registration_opens_at  timestamptz,
  registration_closes_at timestamptz,
  status                text not null default 'draft',
  created_by            uuid not null references public.profiles (id) on delete cascade,
  published_at          timestamptz,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now(),
  constraint events_kind check (
    kind in ('talk', 'seminar', 'defence', 'workshop', 'conference', 'holiday', 'exam', 'meeting', 'other')
  ),
  constraint events_audience check (
    audience in ('all', 'role', 'advisor_group', 'project', 'list')
  ),
  constraint events_status check (
    status in ('draft', 'scheduled', 'published', 'cancelled')
  ),
  constraint events_time_order check (ends_at is null or ends_at >= starts_at),
  constraint events_capacity check (capacity is null or capacity >= 0)
);

create index events_starts_idx on public.events (starts_at) where status = 'published';
create index events_created_by_idx on public.events (created_by);
create index events_slug_trgm_idx on public.events using gin (slug gin_trgm_ops);

create table public.event_occurrences (
  id           uuid primary key default gen_random_uuid(),
  event_id     uuid not null references public.events (id) on delete cascade,
  starts_at    timestamptz not null,
  ends_at      timestamptz,
  is_cancelled boolean not null default false,
  unique (event_id, starts_at),
  constraint event_occurrences_time_order check (ends_at is null or ends_at >= starts_at)
);

create index event_occurrences_start_idx on public.event_occurrences (starts_at);

create table public.event_speakers (
  id           uuid primary key default gen_random_uuid(),
  event_id     uuid not null references public.events (id) on delete cascade,
  name         text not null,
  affiliation  text,
  profile_id   uuid references public.profiles (id) on delete set null,
  bio          text,
  photo_path   text,
  sort_order   int not null default 0
);

create index event_speakers_event_idx on public.event_speakers (event_id, sort_order);

create table public.event_registrations (
  id            uuid primary key default gen_random_uuid(),
  event_id      uuid not null references public.events (id) on delete cascade,
  user_id       uuid not null references public.profiles (id) on delete cascade,
  occurrence_id uuid references public.event_occurrences (id) on delete set null,
  status        text not null default 'registered',
  registered_at timestamptz not null default now(),
  cancelled_at  timestamptz,
  unique (event_id, user_id),
  constraint event_registrations_status check (
    status in ('registered', 'waitlisted', 'cancelled', 'attended')
  )
);

create index event_registrations_user_idx on public.event_registrations (user_id);

create table public.event_reminders (
  id             uuid primary key default gen_random_uuid(),
  event_id       uuid not null references public.events (id) on delete cascade,
  offset_minutes int not null,
  channel        text not null default 'email',
  enabled        boolean not null default true,
  unique (event_id, offset_minutes, channel),
  constraint event_reminders_offset check (offset_minutes >= 0),
  constraint event_reminders_channel check (channel in ('email', 'inapp', 'ics'))
);

create table public.calendar_subscriptions (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null references public.profiles (id) on delete cascade,
  token_hash   text not null unique,
  label        text,
  scope        jsonb not null default '{}'::jsonb,
  created_at   timestamptz not null default now(),
  last_used_at timestamptz,
  revoked_at   timestamptz
);

create index calendar_subscriptions_user_idx
  on public.calendar_subscriptions (user_id)
  where revoked_at is null;

-- =============================================================================
--  CONFERENCE & TRAVEL
-- =============================================================================

create table public.conference_requests (
  id             uuid primary key default gen_random_uuid(),
  ref            text unique,
  applicant_id   uuid not null references public.profiles (id) on delete cascade,
  conference_name text not null,
  venue          text,
  country        text,
  paper_title    text,
  paper_status   text,
  starts_on      date not null,
  ends_on        date not null,
  status         text not null default 'draft',
  current_stage  smallint not null default 0,
  funding_source text,
  estimated_cost numeric(12, 2),
  currency       text not null default 'INR',
  purpose        text,
  submitted_at   timestamptz,
  decided_at     timestamptz,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  constraint conference_requests_dates check (ends_on >= starts_on),
  constraint conference_requests_status check (
    status in (
      'draft', 'submitted', 'advisor_review', 'chair_review', 'approved', 'rejected',
      'returned', 'withdrawn', 'travel_booked', 'advance_paid', 'completed', 'settled',
      'cancelled'
    )
  ),
  constraint conference_requests_cost check (estimated_cost is null or estimated_cost >= 0),
  constraint conference_requests_paper_status check (
    paper_status is null or paper_status in ('accepted', 'submitted', 'invited', 'none')
  ),
  constraint conference_requests_stage_range check (current_stage between 0 and 3)
);

create index conference_requests_applicant_idx
  on public.conference_requests (applicant_id, starts_on desc);
create index conference_requests_status_idx on public.conference_requests (status, starts_on);

create table public.conference_approvals (
  id             uuid primary key default gen_random_uuid(),
  request_id     uuid not null references public.conference_requests (id) on delete cascade,
  stage          text not null,                 -- advisor | chair | financial
  attempt        int not null default 1,
  approver_id    uuid not null references public.profiles (id) on delete cascade,
  decision       public.leave_decision not null,
  comments       text,
  decided_at     timestamptz not null default now(),
  ip_hash        text,
  ua_hash        text,
  signature_hash text,
  prev_chain_hash text,
  superseded_by  uuid references public.conference_approvals (id) on delete set null,
  source         text not null default 'portal',
  unique (request_id, stage, attempt),
  constraint conference_approvals_stage check (stage in ('advisor', 'chair', 'financial'))
);

create index conference_approvals_request_idx
  on public.conference_approvals (request_id, decided_at);

create table public.conference_budget_lines (
  id          uuid primary key default gen_random_uuid(),
  request_id  uuid not null references public.conference_requests (id) on delete cascade,
  category    text not null,
  description text,
  amount      numeric(12, 2) not null,
  sort_order  int not null default 0,
  constraint conference_budget_lines_amount check (amount >= 0)
);

create index conference_budget_lines_request_idx
  on public.conference_budget_lines (request_id, sort_order);

create table public.travel_itineraries (
  id         uuid primary key default gen_random_uuid(),
  request_id uuid not null references public.conference_requests (id) on delete cascade,
  mode       text,
  carrier    text,
  reference  text,
  from_place text,
  to_place   text,
  departs_at timestamptz,
  arrives_at timestamptz,
  sort_order int not null default 0
);

create index travel_itineraries_request_idx on public.travel_itineraries (request_id, sort_order);

create table public.reimbursements (
  id               uuid primary key default gen_random_uuid(),
  ref              text unique,
  request_id       uuid not null references public.conference_requests (id) on delete cascade,
  claimant_id      uuid not null references public.profiles (id) on delete cascade,
  claimed_amount   numeric(12, 2) not null,
  approved_amount  numeric(12, 2),
  status           text not null default 'submitted',
  verified_by      uuid references public.profiles (id) on delete set null,
  verified_at      timestamptz,
  settled_at       timestamptz,
  bank_account_enc bytea,                        -- pgcrypto-encrypted, masked everywhere but settlement
  notes            text,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  constraint reimbursements_claimed check (claimed_amount >= 0),
  constraint reimbursements_approved check (approved_amount is null or approved_amount >= 0),
  constraint reimbursements_status check (
    status in ('submitted', 'verified', 'settled', 'rejected')
  )
);

create index reimbursements_request_idx on public.reimbursements (request_id);
create index reimbursements_claimant_idx on public.reimbursements (claimant_id, created_at desc);

-- =============================================================================
--  COMMUNICATIONS
-- =============================================================================

create table public.announcements (
  id           uuid primary key default gen_random_uuid(),
  slug         text unique,
  title        text not null,
  body_md      text not null,
  kind         text not null default 'news',
  audience     text not null default 'all',
  cover_path   text,
  pinned       boolean not null default false,
  status       text not null default 'draft',
  published_at timestamptz,
  expires_at   timestamptz,
  created_by   uuid not null references public.profiles (id) on delete cascade,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  constraint announcements_kind check (kind in ('news', 'notice', 'urgent', 'digest')),
  constraint announcements_audience check (
    audience in ('all', 'role', 'advisor_group', 'project', 'list')
  ),
  constraint announcements_status check (
    status in ('draft', 'scheduled', 'published', 'archived')
  )
);

create index announcements_published_idx
  on public.announcements (published_at desc)
  where status = 'published';
create index announcements_created_by_idx on public.announcements (created_by);

create table public.announcement_targets (
  id              uuid primary key default gen_random_uuid(),
  announcement_id uuid not null references public.announcements (id) on delete cascade,
  target_type     text not null,               -- all | role | user | advisor_group | project
  target_value    text,
  constraint announcement_targets_type check (
    target_type in ('all', 'role', 'user', 'advisor_group', 'project')
  )
);

create index announcement_targets_announcement_idx
  on public.announcement_targets (announcement_id);

create table public.announcement_reads (
  announcement_id uuid not null references public.announcements (id) on delete cascade,
  user_id         uuid not null references public.profiles (id) on delete cascade,
  read_at         timestamptz not null default now(),
  primary key (announcement_id, user_id)
);

create index announcement_reads_user_idx on public.announcement_reads (user_id);

create table public.digests (
  id           uuid primary key default gen_random_uuid(),
  kind         text not null default 'daily',
  period_start date not null,
  period_end   date not null,
  payload      jsonb not null default '{}'::jsonb,
  sent_at      timestamptz,
  created_at   timestamptz not null default now(),
  unique (kind, period_start),
  constraint digests_kind check (kind in ('daily', 'weekly')),
  constraint digests_period check (period_end >= period_start)
);

create table public.notifications (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references public.profiles (id) on delete cascade,
  category    text not null default 'general',
  title       text not null,
  body        text,
  href        text,
  entity_type text,
  entity_id   uuid,
  read_at     timestamptz,
  emailed_at  timestamptz,
  created_at  timestamptz not null default now()
);

create index notifications_user_idx on public.notifications (user_id, created_at desc);
create index notifications_unread_idx
  on public.notifications (user_id)
  where read_at is null;

create table public.digest_preferences (
  user_id        uuid primary key references public.profiles (id) on delete cascade,
  daily_enabled  boolean not null default true,
  weekly_enabled boolean not null default true,
  categories     jsonb not null default '{}'::jsonb,
  updated_at     timestamptz not null default now()
);

-- =============================================================================
--  PROJECTS
-- =============================================================================

create table public.projects (
  id                uuid primary key default gen_random_uuid(),
  code              text not null unique,
  title             text not null,
  agency            text,
  sanctioned_amount numeric(14, 2),
  starts_on         date,
  ends_on           date,
  status            text not null default 'active',
  pi_id             uuid references public.profiles (id) on delete set null,
  description       text,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  constraint projects_status check (status in ('planned', 'active', 'completed', 'suspended')),
  constraint projects_amount check (sanctioned_amount is null or sanctioned_amount >= 0),
  constraint projects_dates check (
    ends_on is null or starts_on is null or ends_on >= starts_on
  )
);

create index projects_pi_idx on public.projects (pi_id);
create index projects_status_idx on public.projects (status);

create table public.project_members (
  id          uuid primary key default gen_random_uuid(),
  project_id  uuid not null references public.projects (id) on delete cascade,
  user_id     uuid not null references public.profiles (id) on delete cascade,
  member_role text not null default 'staff',
  stipend     numeric(12, 2),
  joined_on   date,
  left_on     date,
  status      text not null default 'pending',
  approved_by uuid references public.profiles (id) on delete set null,
  approved_at timestamptz,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  unique (project_id, user_id),
  constraint project_members_role check (
    member_role in ('pi', 'co_pi', 'jrf', 'srf', 'ra', 'staff')
  ),
  constraint project_members_status check (
    status in ('pending', 'active', 'inactive', 'rejected')
  ),
  constraint project_members_dates check (
    left_on is null or joined_on is null or left_on >= joined_on
  )
);

create index project_members_user_idx on public.project_members (user_id);
create index project_members_pending_idx
  on public.project_members (project_id)
  where status = 'pending';

-- =============================================================================
--  OPERATIONS
-- =============================================================================

-- Per-year, per-prefix counters behind `CQST/LV/2026/0042`. A row is only ever
-- bumped inside app.next_ref(), which holds an advisory lock, so the numbers are
-- gap-free and race-free without a sequence per year.
create table public.ref_counters (
  prefix     text not null,
  year       int not null,
  last_value int not null default 0,
  primary key (prefix, year),
  constraint ref_counters_non_negative check (last_value >= 0)
);

create table public.audit_log (
  id          bigserial primary key,
  actor_id    uuid references public.profiles (id) on delete set null,
  actor_role  text,
  action      text not null,
  entity_type text not null,
  entity_id   text,
  before      jsonb,
  after       jsonb,
  ip_hash     text,
  ua_hash     text,
  request_id  text,
  prev_hash   text,                            -- chain (trigger)
  hash        text not null,                   -- chain (trigger)
  created_at  timestamptz not null default now()
);

create index audit_log_entity_idx on public.audit_log (entity_type, entity_id, created_at desc);
create index audit_log_actor_idx on public.audit_log (actor_id, created_at desc);
create index audit_log_time_idx on public.audit_log (created_at desc);

create table public.app_settings (
  key         text primary key,
  value       jsonb not null,
  description text,
  updated_by  uuid references public.profiles (id) on delete set null,
  updated_at  timestamptz not null default now()
);

create table public.job_runs (
  id          bigserial primary key,
  job         text not null,
  status      text not null default 'running',
  started_at  timestamptz not null default now(),
  finished_at timestamptz,
  duration_ms int,
  processed   int not null default 0,
  error       text,
  detail      jsonb not null default '{}'::jsonb,
  constraint job_runs_status check (status in ('running', 'success', 'failed', 'skipped')),
  constraint job_runs_processed check (processed >= 0)
);

create index job_runs_job_idx on public.job_runs (job, started_at desc);

create table public.rate_limits (
  bucket       text not null,
  key_hash     text not null,
  window_start timestamptz not null,
  count        int not null default 0,
  expires_at   timestamptz not null,
  primary key (bucket, key_hash, window_start),
  constraint rate_limits_count check (count >= 0)
);

create index rate_limits_expiry_idx on public.rate_limits (expires_at);

create table public.feature_flags (
  key         text primary key,
  enabled     boolean not null default false,
  description text,
  rollout     jsonb not null default '{}'::jsonb,
  updated_by  uuid references public.profiles (id) on delete set null,
  updated_at  timestamptz not null default now()
);

-- =============================================================================
--  FUNCTIONS & TRIGGERS
-- =============================================================================

-- --- generic -----------------------------------------------------------------

create or replace function app.set_updated_at()
returns trigger
language plpgsql
set search_path = public, extensions, pg_temp
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

comment on function app.set_updated_at() is 'BEFORE UPDATE trigger: stamps updated_at.';

-- --- identity ----------------------------------------------------------------

-- Canonical role reader. Honours expires_at, ignores suspended profiles only at
-- the policy layer (a suspended user still "has" roles so the audit trail reads
-- correctly; app.is_member() is what blocks access).
create or replace function app.roles(p_user uuid default null)
returns text[]
language sql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
  select coalesce(array_agg(distinct ur.role_key order by ur.role_key), '{}'::text[])
  from public.user_roles ur
  where ur.user_id = coalesce(p_user, auth.uid())
    and (ur.expires_at is null or ur.expires_at > now());
$$;

create or replace function app.current_roles()
returns text[]
language sql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
  select app.roles(auth.uid());
$$;

comment on function app.current_roles() is
  'Roles of the calling user at this instant (expired grants excluded).';

-- --- references --------------------------------------------------------------

-- Race-free, gap-free per (prefix, year) counter. The advisory lock serialises
-- concurrent callers on the same prefix+year for the life of the transaction, so
-- two requests inserted at the same millisecond cannot receive the same serial.
create or replace function app.next_ref(p_prefix text, p_year int)
returns text
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_next int;
begin
  perform pg_advisory_xact_lock(hashtext(p_prefix || ':' || p_year::text));

  insert into public.ref_counters (prefix, year, last_value)
  values (p_prefix, p_year, 1)
  on conflict (prefix, year) do update
    set last_value = public.ref_counters.last_value + 1
  returning last_value into v_next;

  return format('%s/%s/%s', p_prefix, p_year, lpad(v_next::text, 4, '0'));
end;
$$;

-- Academic year label 'YYYY-YY' with the boundary on 1 July (configurable in the
-- UI, fixed here so stored labels never drift).
create or replace function app.academic_year_for(p_date date)
returns text
language sql
immutable
as $$
  select case
    when extract(month from p_date) >= 7 then
      extract(year from p_date)::int::text || '-' ||
      lpad(((extract(year from p_date)::int + 1) % 100)::text, 2, '0')
    else
      (extract(year from p_date)::int - 1)::text || '-' ||
      lpad((extract(year from p_date)::int % 100)::text, 2, '0')
  end;
$$;

-- --- leave: reference, day count, balance ------------------------------------

create or replace function app.set_leave_ref()
returns trigger
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
begin
  if new.ref is null then
    new.ref := app.next_ref('CQST/LV', extract(year from coalesce(new.created_at, now()))::int);
  end if;
  return new;
end;
$$;

-- Server-side arithmetic. The client's `total_days` is always overwritten, and
-- dates freeze once the chair has decided (cancel and re-raise instead).
create or replace function app.compute_leave_days()
returns trigger
language plpgsql
set search_path = public, extensions, pg_temp
as $$
declare
  v_days numeric(6, 2);
begin
  if tg_op = 'UPDATE'
     and old.status in ('approved', 'active', 'completed')
     and (new.starts_on <> old.starts_on
          or new.ends_on <> old.ends_on
          or new.half_day_start <> old.half_day_start
          or new.half_day_end <> old.half_day_end) then
    raise exception 'Leave dates are frozen once approved; cancel and raise a new request'
      using errcode = '23514';
  end if;

  if new.starts_on = new.ends_on and (new.half_day_start or new.half_day_end) then
    v_days := 0.5;
  else
    v_days := (new.ends_on - new.starts_on + 1)
              - (case when new.half_day_start then 0.5 else 0 end)
              - (case when new.half_day_end then 0.5 else 0 end);
  end if;

  new.total_days := v_days;
  new.academic_year := app.academic_year_for(new.starts_on);
  return new;
end;
$$;

-- Which balance bucket a status contributes to.
create or replace function app.leave_balance_bucket(p_status public.leave_status)
returns text
language sql
immutable
as $$
  select case
    when p_status in ('submitted', 'advisor_review', 'chair_review') then 'pending'
    when p_status in ('approved', 'active', 'completed') then 'used'
    else 'none'
  end;
$$;

-- Keeps leave_balances correct for *every* transition, whichever path caused it
-- (portal action, signed email token, admin override, cron). Two rules:
--   draft/returned/rejected/withdrawn/cancelled -> no contribution
--   submitted/advisor_review/chair_review        -> pending
--   approved/active/completed                    -> used
-- The old contribution is released before the new one is applied so the
-- (used + pending <= entitled + carry_forward) check is evaluated on a monotonic
-- path and can never trip spuriously mid-transition.
create or replace function app.sync_leave_balance()
returns trigger
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_old_bucket text := 'none';
  v_new_bucket text := 'none';
  v_year text;
begin
  if tg_op = 'INSERT' then
    v_new_bucket := app.leave_balance_bucket(new.status);
    if v_new_bucket = 'none' then
      return new;
    end if;

    v_year := coalesce(new.academic_year, app.academic_year_for(new.starts_on));
    insert into public.leave_balances (user_id, academic_year)
    values (new.applicant_id, v_year)
    on conflict (user_id, academic_year) do nothing;

    update public.leave_balances
       set pending_days = pending_days
                          + case when v_new_bucket = 'pending' then new.total_days else 0 end,
           used_days = used_days
                          + case when v_new_bucket = 'used' then new.total_days else 0 end,
           updated_at = now()
     where user_id = new.applicant_id and academic_year = v_year;

    return new;
  end if;

  v_old_bucket := app.leave_balance_bucket(old.status);
  v_new_bucket := app.leave_balance_bucket(new.status);

  if v_old_bucket = v_new_bucket
     and old.total_days = new.total_days
     and old.academic_year is not distinct from new.academic_year then
    return new;
  end if;

  if v_old_bucket <> 'none' then
    update public.leave_balances
       set pending_days = greatest(
             pending_days - case when v_old_bucket = 'pending' then old.total_days else 0 end,
             0),
           used_days = greatest(
             used_days - case when v_old_bucket = 'used' then old.total_days else 0 end,
             0),
           updated_at = now()
     where user_id = old.applicant_id
       and academic_year = coalesce(old.academic_year, app.academic_year_for(old.starts_on));
  end if;

  if v_new_bucket <> 'none' then
    v_year := coalesce(new.academic_year, app.academic_year_for(new.starts_on));
    insert into public.leave_balances (user_id, academic_year)
    values (new.applicant_id, v_year)
    on conflict (user_id, academic_year) do nothing;

    update public.leave_balances
       set pending_days = pending_days
                          + case when v_new_bucket = 'pending' then new.total_days else 0 end,
           used_days = used_days
                          + case when v_new_bucket = 'used' then new.total_days else 0 end,
           updated_at = now()
     where user_id = new.applicant_id and academic_year = v_year;
  end if;

  return new;
end;
$$;

comment on function app.sync_leave_balance() is
  'Maintains pending_days/used_days from leave_requests.status transitions.';

-- --- integrity chains --------------------------------------------------------

-- Canonical approval signature. `decided_at` is rendered in UTC so the digest is
-- identical when recomputed years later from any session timezone.
create or replace function app.approval_signature(
  p_request uuid,
  p_stage smallint,
  p_attempt int,
  p_approver uuid,
  p_decision public.leave_decision,
  p_comments text,
  p_decided_at timestamptz,
  p_prev text
) returns text
language sql
immutable
set search_path = public, extensions, pg_temp
as $$
  select encode(
    digest(
      concat_ws('|',
        coalesce(p_prev, ''),
        p_request::text,
        p_stage::text,
        p_attempt::text,
        p_approver::text,
        p_decision::text,
        coalesce(p_comments, ''),
        to_char(p_decided_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US'),
        p_prev
      ),
      'sha256'
    ),
    'hex'
  );
$$;

create or replace function app.set_approval_signature()
returns trigger
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_prev text;
begin
  -- serialise chain extension for this request
  perform pg_advisory_xact_lock(hashtext('leave_approval:' || new.request_id::text));

  select a.signature_hash
    into v_prev
    from public.leave_approvals a
   where a.request_id = new.request_id
   order by a.seq desc
   limit 1;

  new.prev_chain_hash := v_prev;
  new.signature_hash := app.approval_signature(
    new.request_id, new.stage, new.attempt, new.approver_id,
    new.decision, new.comments, new.decided_at, v_prev
  );
  return new;
end;
$$;

create or replace function app.set_email_hash()
returns trigger
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_prev text;
begin
  perform pg_advisory_xact_lock(hashtext('email_messages:chain'));

  select m.hash into v_prev from public.email_messages m order by m.seq desc limit 1;

  new.prev_hash := v_prev;
  new.hash := encode(
    digest(
      concat_ws('|',
        coalesce(v_prev, ''),
        new.message_id,
        new.direction::text,
        coalesce(new.from_email::text, ''),
        array_to_string(new.to_emails, ','),
        array_to_string(new.cc_emails, ','),
        coalesce(new.subject, ''),
        coalesce(new.raw_sha256, encode(digest(coalesce(new.text_body, ''), 'sha256'), 'hex')),
        coalesce(new.linked_entity_type, ''),
        coalesce(new.linked_entity_id::text, ''),
        coalesce(new.classification, ''),
        to_char(new.received_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US')
      ),
      'sha256'
    ),
    'hex'
  );
  return new;
end;
$$;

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

-- --- privilege-escalation guards --------------------------------------------

-- The last active super_admin may not be demoted, expired, deleted or suspended.
create or replace function app.guard_last_super_admin()
returns trigger
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_remaining int;
begin
  if tg_op = 'DELETE' then
    if old.role_key <> 'super_admin' then
      return old;
    end if;
  else
    if old.role_key <> 'super_admin' then
      return new;
    end if;
    -- still a live super_admin grant: no guard needed
    if new.role_key = 'super_admin'
       and (new.expires_at is null or new.expires_at > now()) then
      return new;
    end if;
  end if;

  select count(*) into v_remaining
  from public.user_roles ur
  where ur.role_key = 'super_admin'
    and ur.id <> old.id
    and (ur.expires_at is null or ur.expires_at > now());

  if v_remaining = 0 then
    raise exception 'The last active super_admin cannot be demoted or removed'
      using errcode = '42501';
  end if;

  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end;
$$;

create or replace function app.guard_profile_status()
returns trigger
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_remaining int;
begin
  -- Only the active -> not-active transition can strand the centre without an
  -- administrator. Any other edit is irrelevant here.
  if old.status <> 'active' or new.status = 'active' then
    return new;
  end if;

  if not exists (
    select 1 from public.user_roles ur
    where ur.user_id = new.id and ur.role_key = 'super_admin'
  ) then
    return new;
  end if;

  select count(*) into v_remaining
  from public.user_roles ur
  join public.profiles p on p.id = ur.user_id
  where ur.role_key = 'super_admin'
    and p.status = 'active'
    and p.id <> new.id
    and (ur.expires_at is null or ur.expires_at > now());

  if v_remaining = 0 then
    raise exception 'The last active super_admin cannot be suspended'
      using errcode = '42501';
  end if;

  return new;
end;
$$;

-- Column-level guard: RLS cannot stop a user from updating a column of their own
-- row, so privileged columns are frozen here. `auth.uid()` is null for the
-- service role and definer functions, which bypass the guard by design.
create or replace function app.guard_profile_columns()
returns trigger
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null or v_uid <> old.id then
    return new;
  end if;

  if not app.has_any(array['chair', 'super_admin']) then
    if new.status <> old.status
       or new.email <> old.email
       or new.roll_number is distinct from old.roll_number then
      raise exception 'Only the office or an administrator may change status, email or roll number'
        using errcode = '42501';
    end if;
  end if;

  return new;
end;
$$;

-- --- trigger wiring ---------------------------------------------------------

create trigger trg_profiles_updated_at
  before update on public.profiles
  for each row execute function app.set_updated_at();

create trigger trg_profiles_status_guard
  before update of status on public.profiles
  for each row execute function app.guard_profile_status();

create trigger trg_profiles_column_guard
  before update on public.profiles
  for each row execute function app.guard_profile_columns();

create trigger trg_user_roles_last_admin
  before update or delete on public.user_roles
  for each row execute function app.guard_last_super_admin();

create trigger trg_leave_types_updated_at
  before update on public.leave_types
  for each row execute function app.set_updated_at();

create trigger trg_leave_balances_updated_at
  before update on public.leave_balances
  for each row execute function app.set_updated_at();

-- Numeric prefixes fix trigger order: ref -> day count -> balance.
create trigger trg_leave_requests_01_ref
  before insert on public.leave_requests
  for each row execute function app.set_leave_ref();

create trigger trg_leave_requests_02_days
  before insert or update on public.leave_requests
  for each row execute function app.compute_leave_days();

create trigger trg_leave_requests_03_balance
  before insert or update on public.leave_requests
  for each row execute function app.sync_leave_balance();

create trigger trg_leave_requests_updated_at
  before update on public.leave_requests
  for each row execute function app.set_updated_at();

create trigger trg_leave_approvals_signature
  before insert on public.leave_approvals
  for each row execute function app.set_approval_signature();

create trigger trg_email_threads_updated_at
  before update on public.email_threads
  for each row execute function app.set_updated_at();

create trigger trg_email_messages_hash
  before insert on public.email_messages
  for each row execute function app.set_email_hash();

create trigger trg_events_updated_at
  before update on public.events
  for each row execute function app.set_updated_at();

create trigger trg_conference_requests_updated_at
  before update on public.conference_requests
  for each row execute function app.set_updated_at();

create trigger trg_reimbursements_updated_at
  before update on public.reimbursements
  for each row execute function app.set_updated_at();

create trigger trg_announcements_updated_at
  before update on public.announcements
  for each row execute function app.set_updated_at();

create trigger trg_projects_updated_at
  before update on public.projects
  for each row execute function app.set_updated_at();

create trigger trg_project_members_updated_at
  before update on public.project_members
  for each row execute function app.set_updated_at();

create trigger trg_app_settings_updated_at
  before update on public.app_settings
  for each row execute function app.set_updated_at();

create trigger trg_feature_flags_updated_at
  before update on public.feature_flags
  for each row execute function app.set_updated_at();

create trigger trg_digest_preferences_updated_at
  before update on public.digest_preferences
  for each row execute function app.set_updated_at();

create trigger trg_audit_log_hash
  before insert on public.audit_log
  for each row execute function app.set_audit_hash();

-- Schema access for the API roles.
grant usage on schema public to anon, authenticated, service_role;
grant usage on schema app to anon, authenticated, service_role;
