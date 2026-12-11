-- ============================================================================
--  CQST Portal - 0041_bug_reports.sql
--
--  In-portal bug / feedback submission. Any active member can report a bug;
--  the office triages and resolves it. This is deliberately separate from the
--  ticket queue, which handles complaints and improvement requests.
-- ============================================================================

create table if not exists public.bug_reports (
  id           uuid primary key default gen_random_uuid(),
  ref          text unique,
  title        text not null check (char_length(trim(title)) >= 3 and char_length(title) <= 200),
  description  text not null check (char_length(trim(description)) >= 10 and char_length(description) <= 8000),
  category     text not null default 'bug'
               check (category in ('bug', 'feature', 'performance', 'access', 'other')),
  severity     text not null default 'normal'
               check (severity in ('low', 'normal', 'high', 'critical')),
  page_url     text,
  browser_info text,
  status       text not null default 'open'
               check (status in ('open', 'triaged', 'in_progress', 'resolved', 'closed')),
  created_by   uuid not null references public.profiles (id) on delete cascade,
  assigned_to  uuid references public.profiles (id) on delete set null,
  resolution_note text,
  resolved_at  timestamptz,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);

create index if not exists bug_reports_status_idx
  on public.bug_reports (status, created_at desc);
create index if not exists bug_reports_creator_idx
  on public.bug_reports (created_by);

create or replace function app.set_bug_report_ref()
returns trigger
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
begin
  if new.ref is null then
    new.ref := app.next_ref('CQST/BUG', extract(year from now())::int);
  end if;
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists bug_reports_ref on public.bug_reports;
create trigger bug_reports_ref
  before insert on public.bug_reports
  for each row execute function app.set_bug_report_ref();

drop trigger if exists bug_reports_updated_at on public.bug_reports;
create trigger bug_reports_updated_at
  before update on public.bug_reports
  for each row execute function app.set_updated_at();

alter table public.bug_reports enable row level security;
alter table public.bug_reports force row level security;

grant select, insert, update on public.bug_reports to authenticated;
grant all on public.bug_reports to service_role;

drop policy if exists bug_reports_read on public.bug_reports;
create policy bug_reports_read on public.bug_reports
  for select to authenticated
  using (
    created_by = auth.uid()
    or assigned_to = auth.uid()
    or app.has_any(array['office', 'chair', 'super_admin'])
  );

drop policy if exists bug_reports_insert on public.bug_reports;
create policy bug_reports_insert on public.bug_reports
  for insert to authenticated
  with check (app.is_member() and created_by = auth.uid() and status = 'open');

drop policy if exists bug_reports_update on public.bug_reports;
create policy bug_reports_update on public.bug_reports
  for update to authenticated
  using (
    app.is_member()
    and (
      created_by = auth.uid()
      or assigned_to = auth.uid()
      or app.has_any(array['office', 'chair', 'super_admin'])
    )
  )
  with check (
    app.is_member()
    and (
      created_by = auth.uid()
      or assigned_to = auth.uid()
      or app.has_any(array['office', 'chair', 'super_admin'])
    )
  );
