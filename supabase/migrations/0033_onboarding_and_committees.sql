-- ============================================================================
--  CQST Portal - 0033_onboarding_and_committees.sql
--
--  Public onboarding intake, the office approval path, server provisioning
--  metadata, scholar committees (DC / APC), progress reports and TA-guide
--  history. Adds the iPhD, Joint PhD, coursework M.Tech/M.Sc and intern roles.
--
--  Public submissions are written by a server action with the service role;
--  the tables stay deny-by-default for anon/authenticated and are readable
--  only by the office, chair, super admin and (where stated) the scholar.
-- ============================================================================

-- ── 1. New roles ───────────────────────────────────────────────────────────
insert into public.roles (key, label, rank, description, is_system) values
  ('iphd', 'Integrated PhD (M.Sc + PhD)', 20,
   'Integrated M.Sc + PhD scholar; guide and committee managed like a PhD.', true),
  ('joint_phd', 'Joint PhD Scholar', 20,
   'Joint PhD scholar with an external partner institute.', true),
  ('mtech_coursework', 'M.Tech (Coursework) / M.Sc. Project', 20,
   'Coursework M.Tech or M.Sc. project student attached to a CQST guide.', true),
  ('intern', 'Research Intern / Visiting Student', 10,
   'Short-term intern or visiting student; guide-controlled and time-boxed.', true)
on conflict (key) do update
  set label = excluded.label,
      rank = excluded.rank,
      description = excluded.description,
      is_system = true;

-- ── 2. Profile fields used by the onboarding approval ──────────────────────
alter table public.profiles
  add column if not exists personal_email citext,
  add column if not exists employee_id text,
  add column if not exists academic_rank text,
  add column if not exists affiliation text not null default 'cqst',
  add column if not exists affiliation_other text,
  add column if not exists research_domains text[] not null default '{}',
  add column if not exists office_location text,
  add column if not exists webpage text,
  add column if not exists group_code text,
  add column if not exists linux_username text,
  add column if not exists ssh_public_key text,
  add column if not exists compute_tier text,
  add column if not exists tools text[] not null default '{}',
  add column if not exists lab_desk text,
  add column if not exists photo_path text,
  add column if not exists id_card_path text,
  add column if not exists tenure_end date,
  add column if not exists ta_guide_id uuid references public.profiles (id) on delete set null,
  add column if not exists group_admin boolean not null default false,
  add column if not exists current_residence text;

create unique index if not exists profiles_linux_username_idx
  on public.profiles (lower(linux_username))
  where linux_username is not null;

-- ── 3. Onboarding application ──────────────────────────────────────────────
create table if not exists public.onboarding_applications (
  id                uuid primary key default gen_random_uuid(),
  ref               text unique,
  status            text not null default 'draft'
                    check (status in (
                      'draft', 'email_verification', 'guide_pending', 'office_review',
                      'approved', 'rejected', 'withdrawn', 'expired'
                    )),
  full_name         text not null check (char_length(trim(full_name)) >= 2),
  institute_email   citext not null,
  personal_email    citext not null,
  phone             text not null,
  role_key          text not null references public.roles (key) on update cascade,
  affiliation       text not null default 'cqst'
                    check (affiliation in ('cqst', 'sps', 'scee', 'smss', 'other')),
  affiliation_other text,
  emergency_name    text,
  emergency_relation text,
  emergency_phone   text,

  -- Faculty branch
  employee_id       text,
  academic_rank     text,
  group_name        text,
  group_code        text,
  research_domains  text[] not null default '{}',
  office_location   text,
  webpage           text,
  projects          jsonb not null default '[]'::jsonb,
  group_admin       boolean not null default false,

  -- Scholar / postdoc / project staff / intern branch
  roll_number       text,
  joined_on         date,
  tenure_end        date,
  guide_id          uuid references public.profiles (id) on delete set null,
  co_guide_id       uuid references public.profiles (id) on delete set null,
  group_id          uuid references public.prof_groups (id) on delete set null,
  project_id        uuid references public.projects (id) on delete set null,
  funding_source    text,
  date_of_birth     date,
  gender            text check (gender in ('male', 'female', 'non_binary', 'prefer_not_to_say')),
  blood_group       text,
  current_residence text,

  -- Server / compute / portal access
  requested_resources text[] not null default '{}',
  linux_username    text,
  ssh_public_key    text,
  compute_tier      text check (compute_tier in ('cpu', 'gpu', 'high_memory')),
  tools             text[] not null default '{}',
  lab_desk          text,

  -- Files and declarations
  photo_path        text,
  id_card_path      text,
  safety_accepted   boolean not null default false,
  data_policy_accepted boolean not null default false,

  -- Verification and routing
  email_otp_hash    text,
  email_otp_expires_at timestamptz,
  email_verified_at timestamptz,
  guide_token       text unique,
  guide_approved_at timestamptz,
  guide_note        text,
  office_decision   text check (office_decision in ('approved', 'rejected')),
  office_note       text,
  decided_by        uuid references public.profiles (id) on delete set null,
  decided_at        timestamptz,
  created_user_id   uuid references public.profiles (id) on delete set null,
  provisioning_status text not null default 'none'
                    check (provisioning_status in ('none', 'pending', 'scripted', 'applied', 'failed')),
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);

create unique index if not exists onboarding_institute_email_idx
  on public.onboarding_applications (institute_email)
  where status not in ('withdrawn', 'rejected', 'expired');
create index if not exists onboarding_status_idx
  on public.onboarding_applications (status, created_at desc);

-- ── 4. Scholar committees (DC for M.Tech (R), APC for PhD / iPhD) ──────────
create table if not exists public.scholar_committees (
  id          uuid primary key default gen_random_uuid(),
  scholar_id  uuid not null references public.profiles (id) on delete cascade,
  kind        text not null check (kind in ('dc', 'apc')),
  status      text not null default 'active' check (status in ('active', 'closed')),
  created_by  uuid references public.profiles (id) on delete set null,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  unique (scholar_id, kind)
);

create table if not exists public.scholar_committee_members (
  id             uuid primary key default gen_random_uuid(),
  committee_id   uuid not null references public.scholar_committees (id) on delete cascade,
  user_id        uuid references public.profiles (id) on delete cascade,
  external_name  text,
  external_email citext,
  external_affiliation text,
  external_title text,
  member_role    text not null default 'member'
                 check (member_role in ('chair', 'member', 'co_guide', 'guide')),
  access_token   text unique default encode(gen_random_bytes(24), 'hex'),
  token_expires_at timestamptz,
  added_by       uuid references public.profiles (id) on delete set null,
  created_at     timestamptz not null default now(),
  check (user_id is not null or external_email is not null)
);

create index if not exists committee_members_committee_idx
  on public.scholar_committee_members (committee_id);

-- ── 5. Progress reports reviewed by the committee ──────────────────────────
create table if not exists public.scholar_progress_reports (
  id           uuid primary key default gen_random_uuid(),
  scholar_id   uuid not null references public.profiles (id) on delete cascade,
  period_label text not null,
  period_start date,
  period_end   date,
  summary      text not null check (char_length(trim(summary)) >= 10),
  file_path    text,
  status       text not null default 'submitted'
               check (status in ('submitted', 'approved', 'returned')),
  guide_id     uuid references public.profiles (id) on delete set null,
  guide_note   text,
  approved_at  timestamptz,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);

create index if not exists progress_reports_scholar_idx
  on public.scholar_progress_reports (scholar_id, period_end desc);

-- ── 6. TA guide history ────────────────────────────────────────────────────
create table if not exists public.ta_guide_history (
  id            uuid primary key default gen_random_uuid(),
  scholar_id    uuid not null references public.profiles (id) on delete cascade,
  ta_guide_id   uuid not null references public.profiles (id) on delete cascade,
  effective_from date not null default current_date,
  effective_to  date,
  changed_by    uuid references public.profiles (id) on delete set null,
  reason        text,
  created_at    timestamptz not null default now()
);

create index if not exists ta_guide_history_scholar_idx
  on public.ta_guide_history (scholar_id, effective_from desc);

-- ── 7. Server provisioning record ──────────────────────────────────────────
create table if not exists public.server_provisioning (
  id            uuid primary key default gen_random_uuid(),
  user_id       uuid not null references public.profiles (id) on delete cascade,
  application_id uuid references public.onboarding_applications (id) on delete set null,
  linux_username text not null unique,
  ssh_public_key text,
  compute_tier  text check (compute_tier in ('cpu', 'gpu', 'high_memory')),
  requested_resources text[] not null default '{}',
  tools         text[] not null default '{}',
  status        text not null default 'pending'
                check (status in ('pending', 'scripted', 'applied', 'failed')),
  script        text,
  applied_by    uuid references public.profiles (id) on delete set null,
  applied_at    timestamptz,
  notes         text,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);

create index if not exists server_provisioning_status_idx
  on public.server_provisioning (status, created_at desc);

-- ── 8. Feature flag so the office can close the public form ─────────────────
insert into public.feature_flags (key, enabled, description)
values ('onboarding.enabled', true, 'Accept new applications from the public /join form.')
on conflict (key) do update set description = excluded.description;

-- ── 9. RLS ─────────────────────────────────────────────────────────────────
do $$
declare
  t text;
begin
  foreach t in array array[
    'onboarding_applications', 'scholar_committees', 'scholar_committee_members',
    'scholar_progress_reports', 'ta_guide_history', 'server_provisioning'
  ] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('alter table public.%I force row level security', t);
  end loop;
end $$;

-- Onboarding: only the office/chair/super admin read or decide. Public writes
-- arrive through a service-role server action, never as anon.
drop policy if exists onboarding_read on public.onboarding_applications;
create policy onboarding_read on public.onboarding_applications
  for select to authenticated
  using (app.has_any(array['office', 'chair', 'super_admin']));
drop policy if exists onboarding_write on public.onboarding_applications;
create policy onboarding_write on public.onboarding_applications
  for update to authenticated
  using (app.has_any(array['office', 'chair', 'super_admin']))
  with check (app.has_any(array['office', 'chair', 'super_admin']));

-- Committees: the scholar and their guide see their own; office/chair manage any.
drop policy if exists committees_read on public.scholar_committees;
create policy committees_read on public.scholar_committees
  for select to authenticated
  using (
    app.has_any(array['office', 'chair', 'super_admin'])
    or scholar_id = auth.uid()
    or app.is_advisor_of(scholar_id)
    or exists (
      select 1 from public.scholar_committee_members m
      where m.committee_id = scholar_committees.id and m.user_id = auth.uid()
    )
  );
drop policy if exists committees_write on public.scholar_committees;
create policy committees_write on public.scholar_committees
  for all to authenticated
  using (
    app.has_any(array['office', 'chair', 'super_admin'])
    or app.is_advisor_of(scholar_id)
  )
  with check (
    app.has_any(array['office', 'chair', 'super_admin'])
    or app.is_advisor_of(scholar_id)
  );

drop policy if exists committee_members_read on public.scholar_committee_members;
create policy committee_members_read on public.scholar_committee_members
  for select to authenticated
  using (
    app.has_any(array['office', 'chair', 'super_admin'])
    or user_id = auth.uid()
    or exists (
      select 1 from public.scholar_committees c
      where c.id = scholar_committee_members.committee_id
        and (c.scholar_id = auth.uid() or app.is_advisor_of(c.scholar_id))
    )
  );
drop policy if exists committee_members_write on public.scholar_committee_members;
create policy committee_members_write on public.scholar_committee_members
  for all to authenticated
  using (
    app.has_any(array['office', 'chair', 'super_admin'])
    or exists (
      select 1 from public.scholar_committees c
      where c.id = scholar_committee_members.committee_id and app.is_advisor_of(c.scholar_id)
    )
  )
  with check (
    app.has_any(array['office', 'chair', 'super_admin'])
    or exists (
      select 1 from public.scholar_committees c
      where c.id = scholar_committee_members.committee_id and app.is_advisor_of(c.scholar_id)
    )
  );

-- Progress reports: scholar writes; guide/staff read and approve; committee
-- members read once the guide approves.
drop policy if exists progress_reports_read on public.scholar_progress_reports;
create policy progress_reports_read on public.scholar_progress_reports
  for select to authenticated
  using (
    app.has_any(array['office', 'chair', 'super_admin'])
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
drop policy if exists progress_reports_insert on public.scholar_progress_reports;
create policy progress_reports_insert on public.scholar_progress_reports
  for insert to authenticated
  with check (app.is_member() and scholar_id = auth.uid() and status = 'submitted');
drop policy if exists progress_reports_update on public.scholar_progress_reports;
create policy progress_reports_update on public.scholar_progress_reports
  for update to authenticated
  using (
    app.has_any(array['office', 'chair', 'super_admin'])
    or app.is_advisor_of(scholar_id)
  )
  with check (
    app.has_any(array['office', 'chair', 'super_admin'])
    or app.is_advisor_of(scholar_id)
  );

-- TA guide history: the scholar and guide read; office/chair/prof write.
drop policy if exists ta_guide_read on public.ta_guide_history;
create policy ta_guide_read on public.ta_guide_history
  for select to authenticated
  using (
    app.has_any(array['office', 'chair', 'super_admin'])
    or scholar_id = auth.uid()
    or ta_guide_id = auth.uid()
    or app.is_advisor_of(scholar_id)
  );
drop policy if exists ta_guide_write on public.ta_guide_history;
create policy ta_guide_write on public.ta_guide_history
  for all to authenticated
  using (app.has_any(array['office', 'chair', 'prof', 'super_admin']))
  with check (app.has_any(array['office', 'chair', 'prof', 'super_admin']));

-- Provisioning is staff-only; the script is generated, never executed here.
drop policy if exists provisioning_read on public.server_provisioning;
create policy provisioning_read on public.server_provisioning
  for select to authenticated
  using (app.has_any(array['office', 'chair', 'super_admin', 'resources_manager']));
drop policy if exists provisioning_write on public.server_provisioning;
create policy provisioning_write on public.server_provisioning
  for all to authenticated
  using (app.has_any(array['office', 'chair', 'super_admin', 'resources_manager']))
  with check (app.has_any(array['office', 'chair', 'super_admin', 'resources_manager']));
