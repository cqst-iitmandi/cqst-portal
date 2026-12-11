-- ============================================================================
--  CQST Portal - 0026_calendar_tasks_chat_resources_mfa.sql
--  1. Academic calendar (holidays, deadlines, exams) for weekend/holiday leave
--     bridge exemptions & group deadline notifications
--  2. Leave weekend/holiday exemption flags (`bridge_exempt_requested`,
--     `office_exempt_weekends`, `exempt_days`)
--  3. Workspace Todo & Kanban board (`workspace_tasks`) for profs, office, chair & groups
--  4. Extend `resources.category` to support books, PDFs, datasets, documents
--     & seed the CQST GPU Workstation (`172.18.72.31`)
--  5. WhatsApp-linked groups & in-app chat (`chat_channels`, `chat_messages`)
--  6. Enable `policy.mfa_required` for office, chair, prof, super_admin
-- ============================================================================

-- 1. Enable MFA policy flag
insert into public.feature_flags (key, enabled, description)
values ('policy.mfa_required', true, 'Require MFA (AAL2) for office, chair, prof, and super_admin.')
on conflict (key) do update set enabled = true;

-- 2. Leave weekend/holiday bridge exemption columns
alter table public.leave_requests
  add column if not exists bridge_exempt_requested boolean not null default false,
  add column if not exists office_exempt_weekends boolean not null default false,
  add column if not exists exempt_days numeric(4,1) not null default 0;

-- 3. Academic calendar items (holidays & group/role deadlines)
create table if not exists public.academic_calendar_items (
  id uuid primary key default gen_random_uuid(),
  item_type text not null check (item_type in ('holiday', 'deadline', 'exam', 'notice')),
  title text not null check (char_length(trim(title)) >= 2 and char_length(title) <= 200),
  description text,
  starts_on date not null,
  ends_on date not null,
  target_group_id uuid references public.prof_groups(id) on delete set null,
  target_roles text[] not null default '{}',
  notify_email boolean not null default true,
  created_by uuid not null references public.profiles(id) on delete cascade,
  created_at timestamptz not null default now(),
  check (ends_on >= starts_on)
);

create index if not exists academic_calendar_dates_idx on public.academic_calendar_items (starts_on, ends_on);

alter table public.academic_calendar_items enable row level security;
alter table public.academic_calendar_items force row level security;

grant select, insert, update, delete on public.academic_calendar_items to authenticated;
grant all on public.academic_calendar_items to service_role;

create policy academic_calendar_select on public.academic_calendar_items
  for select to authenticated
  using (app.can_access_portal());

create policy academic_calendar_write on public.academic_calendar_items
  for all to authenticated
  using (app.is_member() and app.has_any(array['office', 'chair', 'super_admin']))
  with check (app.is_member() and app.has_any(array['office', 'chair', 'super_admin']));

-- 4. Workspace Todo & Kanban tasks (office, chair, prof, groups, projects)
create table if not exists public.workspace_tasks (
  id uuid primary key default gen_random_uuid(),
  title text not null check (char_length(trim(title)) >= 2 and char_length(title) <= 200),
  description text,
  category text not null default 'task' check (category in ('task', 'deadline', 'submission', 'reading', 'assignment')),
  status text not null default 'todo' check (status in ('todo', 'in_progress', 'review', 'done')),
  priority text not null default 'normal' check (priority in ('low', 'normal', 'high', 'urgent')),
  due_at timestamptz,
  group_id uuid references public.prof_groups(id) on delete set null,
  project_id uuid references public.projects(id) on delete set null,
  assigned_to uuid references public.profiles(id) on delete set null,
  submission_note text,
  submission_url text,
  submitted_at timestamptz,
  created_by uuid not null references public.profiles(id) on delete cascade,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists workspace_tasks_status_idx on public.workspace_tasks (status, due_at);
create index if not exists workspace_tasks_group_idx on public.workspace_tasks (group_id);

alter table public.workspace_tasks enable row level security;
alter table public.workspace_tasks force row level security;

grant select, insert, update, delete on public.workspace_tasks to authenticated;
grant all on public.workspace_tasks to service_role;

create policy workspace_tasks_select on public.workspace_tasks
  for select to authenticated
  using (
    app.can_access_portal()
    and (
      created_by = auth.uid()
      or assigned_to = auth.uid()
      or app.has_any(array['office', 'chair', 'super_admin'])
      or (
        group_id is not null
        and (
          exists (
            select 1 from public.profiles p
            where p.id = auth.uid() and p.group_id = workspace_tasks.group_id
          )
          or exists (
            select 1 from public.prof_groups pg
            where pg.id = workspace_tasks.group_id and pg.advisor_id = auth.uid()
          )
        )
      )
      or (
        project_id is not null
        and (
          exists (
            select 1 from public.project_members pm
            where pm.project_id = workspace_tasks.project_id
              and pm.user_id = auth.uid()
              and pm.status = 'active'
          )
          or exists (
            select 1 from public.projects pr
            where pr.id = workspace_tasks.project_id and pr.pi_id = auth.uid()
          )
        )
      )
    )
  );

create policy workspace_tasks_insert on public.workspace_tasks
  for insert to authenticated
  with check (
    app.is_member()
    and created_by = auth.uid()
  );

create policy workspace_tasks_update on public.workspace_tasks
  for update to authenticated
  using (
    app.is_member()
    and (
      created_by = auth.uid()
      or assigned_to = auth.uid()
      or app.has_any(array['office', 'chair', 'super_admin'])
      or (
        group_id is not null
        and (
          exists (
            select 1 from public.profiles p
            where p.id = auth.uid() and p.group_id = workspace_tasks.group_id
          )
          or exists (
            select 1 from public.prof_groups pg
            where pg.id = workspace_tasks.group_id and pg.advisor_id = auth.uid()
          )
        )
      )
    )
  )
  with check (app.is_member());

-- 5. Extend resources.category for books, PDFs, datasets, documents
alter table public.resources
  drop constraint if exists resources_category_check;

alter table public.resources
  add constraint resources_category_check
  check (category in ('lab_equipment', 'server', 'room_asset', 'software', 'book', 'pdf', 'dataset', 'document', 'other')),
  add column if not exists resource_url text,
  add column if not exists metadata jsonb not null default '{}'::jsonb;

-- 6. WhatsApp-linked groups & in-app chat
create table if not exists public.chat_channels (
  id uuid primary key default gen_random_uuid(),
  channel_type text not null default 'group' check (channel_type in ('group', 'whatsapp_bridge', 'support', 'direct')),
  name text not null check (char_length(trim(name)) >= 2 and char_length(name) <= 160),
  description text,
  group_id uuid references public.prof_groups(id) on delete set null,
  whatsapp_group_link text,
  whatsapp_number text,
  created_by uuid not null references public.profiles(id) on delete cascade,
  created_at timestamptz not null default now()
);

create table if not exists public.chat_messages (
  id uuid primary key default gen_random_uuid(),
  channel_id uuid not null references public.chat_channels(id) on delete cascade,
  sender_id uuid not null references public.profiles(id) on delete cascade,
  body text not null check (char_length(trim(body)) >= 1 and char_length(body) <= 4000),
  created_at timestamptz not null default now()
);

create index if not exists chat_messages_channel_idx on public.chat_messages (channel_id, created_at asc);

alter table public.chat_channels enable row level security;
alter table public.chat_channels force row level security;
alter table public.chat_messages enable row level security;
alter table public.chat_messages force row level security;

grant select, insert on public.chat_channels to authenticated;
grant select, insert on public.chat_messages to authenticated;
grant all on public.chat_channels, public.chat_messages to service_role;

create policy chat_channels_select on public.chat_channels
  for select to authenticated
  using (app.can_access_portal());

create policy chat_channels_insert on public.chat_channels
  for insert to authenticated
  with check (app.is_member() and created_by = auth.uid());

create policy chat_messages_select on public.chat_messages
  for select to authenticated
  using (app.can_access_portal());

create policy chat_messages_insert on public.chat_messages
  for insert to authenticated
  with check (app.is_member() and sender_id = auth.uid());
