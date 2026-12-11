-- ============================================================================
--  CQST Portal - 0025_tickets_resources_compute_mom_events.sql
--  New capabilities:
--   1. Ticket-based complaint & improvement system (`tickets`, `ticket_comments`)
--   2. Recursive hall bookings + outsider QR invites (`hall_bookings` cols, `booking_invites`)
--   3. Role-based, user-specific & common resources (`resources`, `resource_allocations`)
--   4. Computation job submission & scheduling (`compute_jobs`)
--   5. Minutes of Meeting for meetings & events (`meeting_minutes`)
--   6. External event invites & public opt-in QR ticketing (`event_invites`, `event_registrations` cols)
-- ============================================================================

-- 1. TICKETS (complaints & improvements)
create table if not exists public.tickets (
  id uuid primary key default gen_random_uuid(),
  ref text unique,
  created_by uuid not null references public.profiles(id) on delete cascade,
  category text not null check (category in ('complaint', 'improvement', 'maintenance', 'it_support', 'other')),
  priority text not null default 'normal' check (priority in ('low', 'normal', 'high', 'urgent')),
  subject text not null check (char_length(trim(subject)) >= 3 and char_length(subject) <= 200),
  description text not null check (char_length(trim(description)) >= 10 and char_length(description) <= 5000),
  status text not null default 'open' check (status in ('open', 'in_progress', 'resolved', 'closed')),
  assigned_to uuid references public.profiles(id) on delete set null,
  resolution_note text,
  resolved_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists tickets_created_by_idx on public.tickets (created_by);
create index if not exists tickets_status_idx on public.tickets (status, created_at desc);

create table if not exists public.ticket_comments (
  id uuid primary key default gen_random_uuid(),
  ticket_id uuid not null references public.tickets(id) on delete cascade,
  author_id uuid not null references public.profiles(id) on delete cascade,
  body text not null check (char_length(trim(body)) >= 2 and char_length(body) <= 4000),
  is_internal boolean not null default false,
  created_at timestamptz not null default now()
);

create index if not exists ticket_comments_ticket_idx on public.ticket_comments (ticket_id, created_at asc);

alter table public.tickets enable row level security;
alter table public.tickets force row level security;
alter table public.ticket_comments enable row level security;
alter table public.ticket_comments force row level security;

grant select, insert, update on public.tickets to authenticated;
grant select, insert on public.ticket_comments to authenticated;
grant all on public.tickets, public.ticket_comments to service_role;

create policy tickets_select on public.tickets
  for select to authenticated
  using (
    app.can_access_portal()
    and (
      created_by = auth.uid()
      or assigned_to = auth.uid()
      or app.has_any(array['office', 'chair', 'resources_manager', 'super_admin'])
    )
  );

create policy tickets_insert on public.tickets
  for insert to authenticated
  with check (
    app.is_member()
    and created_by = auth.uid()
    and status = 'open'
  );

create policy tickets_update on public.tickets
  for update to authenticated
  using (
    app.is_member()
    and (
      created_by = auth.uid()
      or assigned_to = auth.uid()
      or app.has_any(array['office', 'chair', 'resources_manager', 'super_admin'])
    )
  )
  with check (
    app.is_member()
    and (
      created_by = auth.uid()
      or assigned_to = auth.uid()
      or app.has_any(array['office', 'chair', 'resources_manager', 'super_admin'])
    )
  );

create policy ticket_comments_select on public.ticket_comments
  for select to authenticated
  using (
    app.can_access_portal()
    and exists (
      select 1 from public.tickets t
      where t.id = ticket_comments.ticket_id
        and (
          (t.created_by = auth.uid() and not ticket_comments.is_internal)
          or t.assigned_to = auth.uid()
          or app.has_any(array['office', 'chair', 'resources_manager', 'super_admin'])
        )
    )
  );

create policy ticket_comments_insert on public.ticket_comments
  for insert to authenticated
  with check (
    app.is_member()
    and author_id = auth.uid()
    and exists (
      select 1 from public.tickets t
      where t.id = ticket_comments.ticket_id
        and (
          t.created_by = auth.uid()
          or t.assigned_to = auth.uid()
          or app.has_any(array['office', 'chair', 'resources_manager', 'super_admin'])
        )
    )
  );

-- 2. RECURSIVE HALL BOOKINGS + OUTSIDER QR INVITES
alter table public.hall_bookings
  add column if not exists recurrence_rule text not null default 'none' check (recurrence_rule in ('none', 'daily', 'weekly', 'monthly')),
  add column if not exists recurrence_count integer not null default 1 check (recurrence_count >= 1 and recurrence_count <= 26),
  add column if not exists parent_booking_id uuid references public.hall_bookings(id) on delete set null;

create index if not exists hall_bookings_parent_idx on public.hall_bookings (parent_booking_id);

create table if not exists public.booking_invites (
  id uuid primary key default gen_random_uuid(),
  booking_id uuid not null references public.hall_bookings(id) on delete cascade,
  guest_name text not null check (char_length(trim(guest_name)) >= 2 and char_length(guest_name) <= 160),
  guest_email text not null,
  invite_role text not null default 'outsider' check (invite_role in ('outsider', 'viewer', 'speaker', 'dc')),
  qr_token text not null unique default encode(gen_random_bytes(16), 'hex'),
  checked_in_at timestamptz,
  checked_in_by uuid references public.profiles(id) on delete set null,
  invited_by uuid not null references public.profiles(id) on delete cascade,
  created_at timestamptz not null default now(),
  unique (booking_id, guest_email)
);

create index if not exists booking_invites_booking_idx on public.booking_invites (booking_id);
create index if not exists booking_invites_token_idx on public.booking_invites (qr_token);

alter table public.booking_invites enable row level security;
alter table public.booking_invites force row level security;

grant select, insert, update on public.booking_invites to authenticated;
grant all on public.booking_invites to service_role;

create policy booking_invites_select on public.booking_invites
  for select to authenticated
  using (
    app.can_access_portal()
    and (
      invited_by = auth.uid()
      or app.has_any(array['office', 'chair', 'resources_manager', 'super_admin'])
      or exists (
        select 1 from public.hall_bookings b
        where b.id = booking_invites.booking_id
          and b.requested_by = auth.uid()
      )
    )
  );

create policy booking_invites_insert on public.booking_invites
  for insert to authenticated
  with check (
    app.is_member()
    and invited_by = auth.uid()
    and (
      app.has_any(array['office', 'chair', 'super_admin'])
      or exists (
        select 1 from public.hall_bookings b
        where b.id = booking_invites.booking_id
          and b.requested_by = auth.uid()
      )
    )
  );

create policy booking_invites_update on public.booking_invites
  for update to authenticated
  using (
    app.is_member()
    and (
      invited_by = auth.uid()
      or app.has_any(array['office', 'chair', 'resources_manager', 'super_admin'])
    )
  )
  with check (
    app.is_member()
    and (
      invited_by = auth.uid()
      or app.has_any(array['office', 'chair', 'resources_manager', 'super_admin'])
    )
  );

-- 3. RESOURCES ACCESS (common, role-based, user-specific)
create table if not exists public.resources (
  id uuid primary key default gen_random_uuid(),
  code text not null unique,
  name text not null check (char_length(trim(name)) >= 2 and char_length(name) <= 160),
  category text not null check (category in ('lab_equipment', 'server', 'room_asset', 'software', 'other')),
  description text,
  access_scope text not null default 'common' check (access_scope in ('common', 'role_based', 'user_specific')),
  allowed_roles text[] not null default '{}',
  allowed_user_ids uuid[] not null default '{}',
  requires_approval boolean not null default false,
  active boolean not null default true,
  managed_by uuid references public.profiles(id) on delete set null,
  created_by uuid not null references public.profiles(id) on delete cascade,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.resource_requests (
  id uuid primary key default gen_random_uuid(),
  resource_id uuid not null references public.resources(id) on delete cascade,
  requester_id uuid not null references public.profiles(id) on delete cascade,
  purpose text not null check (char_length(trim(purpose)) >= 5 and char_length(purpose) <= 1000),
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected', 'cancelled')),
  decided_by uuid references public.profiles(id) on delete set null,
  decided_at timestamptz,
  decision_note text,
  created_at timestamptz not null default now(),
  check (ends_at > starts_at)
);

create index if not exists resource_requests_resource_idx on public.resource_requests (resource_id, starts_at);
create index if not exists resource_requests_requester_idx on public.resource_requests (requester_id);

alter table public.resources enable row level security;
alter table public.resources force row level security;
alter table public.resource_requests enable row level security;
alter table public.resource_requests force row level security;

grant select, insert, update on public.resources to authenticated;
grant select, insert, update on public.resource_requests to authenticated;
grant all on public.resources, public.resource_requests to service_role;

create policy resources_select on public.resources
  for select to authenticated
  using (
    app.can_access_portal()
    and (
      app.has_any(array['resources_manager', 'office', 'chair', 'super_admin'])
      or access_scope = 'common'
      or (access_scope = 'role_based' and app.has_any(allowed_roles))
      or (access_scope = 'user_specific' and auth.uid() = any(allowed_user_ids))
    )
  );

create policy resources_write on public.resources
  for all to authenticated
  using (app.is_member() and app.has_any(array['resources_manager', 'super_admin', 'chair']))
  with check (app.is_member() and app.has_any(array['resources_manager', 'super_admin', 'chair']));

create policy resource_requests_select on public.resource_requests
  for select to authenticated
  using (
    app.can_access_portal()
    and (
      requester_id = auth.uid()
      or app.has_any(array['resources_manager', 'office', 'chair', 'super_admin'])
    )
  );

create policy resource_requests_insert on public.resource_requests
  for insert to authenticated
  with check (
    app.is_member()
    and requester_id = auth.uid()
    and exists (
      select 1 from public.resources r
      where r.id = resource_requests.resource_id
        and r.active = true
        and (
          app.has_any(array['resources_manager', 'super_admin'])
          or r.access_scope = 'common'
          or (r.access_scope = 'role_based' and app.has_any(r.allowed_roles))
          or (r.access_scope = 'user_specific' and auth.uid() = any(r.allowed_user_ids))
        )
    )
  );

create policy resource_requests_update on public.resource_requests
  for update to authenticated
  using (
    app.is_member()
    and (
      (requester_id = auth.uid() and status = 'pending')
      or app.has_any(array['resources_manager', 'chair', 'super_admin'])
    )
  )
  with check (
    app.is_member()
    and (
      (requester_id = auth.uid() and status = 'cancelled')
      or app.has_any(array['resources_manager', 'chair', 'super_admin'])
    )
  );

-- 4. COMPUTATION JOB SUBMISSION & SCHEDULING
create table if not exists public.compute_jobs (
  id uuid primary key default gen_random_uuid(),
  ref text unique,
  submitted_by uuid not null references public.profiles(id) on delete cascade,
  resource_id uuid references public.resources(id) on delete set null,
  title text not null check (char_length(trim(title)) >= 3 and char_length(title) <= 200),
  command_summary text not null check (char_length(trim(command_summary)) >= 3 and char_length(command_summary) <= 2000),
  cpu_cores integer not null default 4 check (cpu_cores >= 1 and cpu_cores <= 256),
  gpu_count integer not null default 0 check (gpu_count >= 0 and gpu_count <= 16),
  memory_gb integer not null default 16 check (memory_gb >= 1 and memory_gb <= 2048),
  estimated_hours numeric(6,2) not null default 2 check (estimated_hours > 0 and estimated_hours <= 720),
  scheduled_start timestamptz,
  scheduled_end timestamptz,
  priority text not null default 'normal' check (priority in ('low', 'normal', 'high')),
  status text not null default 'queued' check (status in ('queued', 'scheduled', 'running', 'completed', 'failed', 'cancelled')),
  assigned_manager uuid references public.profiles(id) on delete set null,
  manager_note text,
  started_at timestamptz,
  finished_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists compute_jobs_user_idx on public.compute_jobs (submitted_by, created_at desc);
create index if not exists compute_jobs_status_idx on public.compute_jobs (status, scheduled_start);

alter table public.compute_jobs enable row level security;
alter table public.compute_jobs force row level security;

grant select, insert, update on public.compute_jobs to authenticated;
grant all on public.compute_jobs to service_role;

create policy compute_jobs_select on public.compute_jobs
  for select to authenticated
  using (
    app.can_access_portal()
    and (
      submitted_by = auth.uid()
      or app.has_any(array['resources_manager', 'office', 'chair', 'super_admin'])
      or app.is_advisor_of(submitted_by)
    )
  );

create policy compute_jobs_insert on public.compute_jobs
  for insert to authenticated
  with check (
    app.is_member()
    and submitted_by = auth.uid()
    and status = 'queued'
  );

create policy compute_jobs_update on public.compute_jobs
  for update to authenticated
  using (
    app.is_member()
    and (
      (submitted_by = auth.uid() and status in ('queued', 'scheduled'))
      or app.has_any(array['resources_manager', 'super_admin'])
    )
  )
  with check (
    app.is_member()
    and (
      (submitted_by = auth.uid() and status = 'cancelled')
      or app.has_any(array['resources_manager', 'super_admin'])
    )
  );

-- 5. MINUTES OF MEETING (meetings & events)
create table if not exists public.meeting_minutes (
  id uuid primary key default gen_random_uuid(),
  meeting_id uuid references public.meetings(id) on delete cascade,
  event_id uuid references public.events(id) on delete cascade,
  submitted_by uuid not null references public.profiles(id) on delete cascade,
  summary text not null check (char_length(trim(summary)) >= 10 and char_length(summary) <= 10000),
  decisions text,
  action_items text,
  status text not null default 'pending_approval' check (status in ('pending_approval', 'approved', 'rejected')),
  approved_by uuid references public.profiles(id) on delete set null,
  approved_at timestamptz,
  approval_note text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check ((meeting_id is not null and event_id is null) or (meeting_id is null and event_id is not null))
);

create index if not exists meeting_minutes_meeting_idx on public.meeting_minutes (meeting_id);
create index if not exists meeting_minutes_event_idx on public.meeting_minutes (event_id);

alter table public.meeting_minutes enable row level security;
alter table public.meeting_minutes force row level security;

grant select, insert, update on public.meeting_minutes to authenticated;
grant all on public.meeting_minutes to service_role;

create policy meeting_minutes_select on public.meeting_minutes
  for select to authenticated
  using (app.can_access_portal());

create policy meeting_minutes_insert on public.meeting_minutes
  for insert to authenticated
  with check (
    app.is_member()
    and submitted_by = auth.uid()
    and status = 'pending_approval'
    and (
      (
        meeting_id is not null
        and (
          exists (
            select 1 from public.meeting_invitees mi
            where mi.meeting_id = meeting_minutes.meeting_id
              and mi.user_id = auth.uid()
          )
          or exists (
            select 1 from public.meetings m
            where m.id = meeting_minutes.meeting_id
              and m.called_by = auth.uid()
          )
        )
      )
      or (
        event_id is not null
        and (
          exists (
            select 1 from public.event_registrations er
            where er.event_id = meeting_minutes.event_id
              and er.user_id = auth.uid()
          )
          or exists (
            select 1 from public.events e
            where e.id = meeting_minutes.event_id
              and e.created_by = auth.uid()
          )
        )
      )
      or app.has_any(array['prof', 'chair', 'office', 'super_admin'])
    )
  );

create policy meeting_minutes_update on public.meeting_minutes
  for update to authenticated
  using (
    app.is_member()
    and (
      (submitted_by = auth.uid() and status = 'pending_approval')
      or exists (
        select 1 from public.meetings m
        where m.id = meeting_minutes.meeting_id
          and m.called_by = auth.uid()
      )
      or exists (
        select 1 from public.events e
        where e.id = meeting_minutes.event_id
          and e.created_by = auth.uid()
      )
      or app.has_any(array['chair', 'super_admin'])
    )
  )
  with check (
    app.is_member()
    and (
      (submitted_by = auth.uid() and status = 'pending_approval')
      or exists (
        select 1 from public.meetings m
        where m.id = meeting_minutes.meeting_id
          and m.called_by = auth.uid()
      )
      or exists (
        select 1 from public.events e
        where e.id = meeting_minutes.event_id
          and e.created_by = auth.uid()
      )
      or app.has_any(array['chair', 'super_admin'])
    )
  );

-- 6. EXTERNAL EVENT INVITES & PUBLIC OPT-IN QR TICKETING
alter table public.event_registrations
  alter column user_id drop not null,
  add column if not exists guest_name text,
  add column if not exists guest_email text,
  add column if not exists invite_role text not null default 'viewer' check (invite_role in ('viewer', 'public', 'speaker', 'dc')),
  add column if not exists qr_token text unique default encode(gen_random_bytes(16), 'hex'),
  add column if not exists checked_in_at timestamptz,
  add column if not exists checked_in_by uuid references public.profiles(id) on delete set null;

create unique index if not exists event_registrations_guest_email_idx
  on public.event_registrations (event_id, lower(guest_email))
  where guest_email is not null;

create index if not exists event_registrations_qr_idx
  on public.event_registrations (qr_token)
  where qr_token is not null;
