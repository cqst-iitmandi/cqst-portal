-- =============================================================================
--  CQST Portal - 0017_profile_groups_verification.sql
--
--  Shared foundation for the account/profile expansion, advisor groups,
--  guide acceptance, public verification tokens and contingency claims.
--  Encrypted columns are base64 ciphertext: the application encrypts with AES-256-GCM using
--  a key derived from APP_SIGNING_SECRET, so plaintext never reaches Postgres.
-- =============================================================================

-- ── Advisor groups ─────────────────────────────────────────────────────────
create table if not exists public.prof_groups (
  id          uuid primary key default gen_random_uuid(),
  name        text not null unique,
  advisor_id  uuid not null references public.profiles (id) on delete cascade,
  description text,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  unique (advisor_id)
);

drop trigger if exists prof_groups_updated_at on public.prof_groups;
create trigger prof_groups_updated_at before update on public.prof_groups
  for each row execute function app.set_updated_at();

alter table public.profiles
  add column if not exists group_id uuid references public.prof_groups (id) on delete set null;

-- ── Personal and payment details ───────────────────────────────────────────
alter table public.profiles
  add column if not exists gender text
    check (gender is null or gender in ('female', 'male', 'other', 'prefer_not_to_say')),
  add column if not exists blood_group text,
  add column if not exists date_of_birth date,
  add column if not exists phone_enc        text,
  add column if not exists address_enc      text,
  add column if not exists emergency_contact_enc text,
  add column if not exists bank_account_enc text,
  add column if not exists bank_ifsc_enc    text,
  add column if not exists bank_name_enc    text;

comment on column public.profiles.phone_enc is
  'AES-256-GCM ciphertext. Never selected into a client payload in plaintext.';

-- ── Guide acceptance ───────────────────────────────────────────────────────
alter table public.advisor_assignments
  add column if not exists status text not null default 'accepted'
    check (status in ('pending', 'accepted', 'declined')),
  add column if not exists responded_at timestamptz,
  add column if not exists requested_by uuid references public.profiles (id);

update public.advisor_assignments
   set status = 'accepted'
 where status = 'pending' and effective_to is null;

-- ── Public verification token ──────────────────────────────────────────────
alter table public.leave_requests
  add column if not exists public_token text unique;

update public.leave_requests
   set public_token = replace(gen_random_uuid()::text, '-', '')
 where public_token is null;

alter table public.leave_requests
  alter column public_token set default replace(gen_random_uuid()::text, '-', '');

-- ── Claims: bill vs contingency ────────────────────────────────────────────
alter table public.claims
  add column if not exists kind text not null default 'bill'
    check (kind in ('bill', 'contingency')),
  add column if not exists scheme text;

create index if not exists claims_kind_idx on public.claims (kind);

-- ── RLS for groups ─────────────────────────────────────────────────────────
alter table public.prof_groups enable row level security;
alter table public.prof_groups force row level security;

create policy prof_groups_read on public.prof_groups
  for select to authenticated using (true);

create policy prof_groups_write on public.prof_groups
  for all to authenticated
  using (
    advisor_id = auth.uid()
    or app.has_any(array['office', 'chair', 'super_admin'])
  )
  with check (
    advisor_id = auth.uid()
    or app.has_any(array['office', 'chair', 'super_admin'])
  );

comment on table public.prof_groups is
  'One research group per professor. Scholars join through profiles.group_id.';
