-- ============================================================================
--  CQST Portal - 0040_office_requests.sql
--
--  Arrangement / procurement / maintenance requests raised by any CQST member
--  to the office. Professors and all CQST users can record their support (and
--  a comment); the office decides. This is the "willing/support" ledger the
--  centre asked for.
-- ============================================================================

create table if not exists public.office_requests (
  id             uuid primary key default gen_random_uuid(),
  ref            text unique,
  title          text not null check (char_length(trim(title)) >= 3 and char_length(title) <= 200),
  description    text not null check (char_length(trim(description)) >= 10 and char_length(description) <= 8000),
  category       text not null default 'arrangement'
                 check (category in ('arrangement', 'procurement', 'maintenance', 'it', 'other')),
  requested_by   uuid not null references public.profiles (id) on delete cascade,
  needed_by      date,
  estimated_cost numeric(12, 2) check (estimated_cost is null or estimated_cost >= 0),
  currency       text not null default 'INR' check (char_length(currency) = 3),
  justification  text,
  status         text not null default 'open'
                 check (status in ('open', 'under_review', 'approved', 'rejected', 'fulfilled', 'cancelled')),
  office_note    text,
  decided_by     uuid references public.profiles (id) on delete set null,
  decided_at     timestamptz,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);

create index if not exists office_requests_status_idx
  on public.office_requests (status, created_at desc);
create index if not exists office_requests_requester_idx
  on public.office_requests (requested_by);

create table if not exists public.office_request_supporters (
  id         uuid primary key default gen_random_uuid(),
  request_id uuid not null references public.office_requests (id) on delete cascade,
  user_id    uuid not null references public.profiles (id) on delete cascade,
  comment    text check (comment is null or char_length(comment) <= 1000),
  created_at timestamptz not null default now(),
  unique (request_id, user_id)
);

create index if not exists office_request_supporters_request_idx
  on public.office_request_supporters (request_id, created_at);

-- Reference CQST/REQ/YYYY/NNNN.
create or replace function app.set_office_request_ref()
returns trigger
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
begin
  if new.ref is null then
    new.ref := app.next_ref('CQST/REQ', extract(year from now())::int);
  end if;
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists office_requests_ref on public.office_requests;
create trigger office_requests_ref
  before insert on public.office_requests
  for each row execute function app.set_office_request_ref();

drop trigger if exists office_requests_updated_at on public.office_requests;
create trigger office_requests_updated_at
  before update on public.office_requests
  for each row execute function app.set_updated_at();

alter table public.office_requests enable row level security;
alter table public.office_requests force row level security;
alter table public.office_request_supporters enable row level security;
alter table public.office_request_supporters force row level security;

grant select, insert, update on public.office_requests to authenticated;
grant select, insert, delete on public.office_request_supporters to authenticated;
grant all on public.office_requests, public.office_request_supporters to service_role;

drop policy if exists office_requests_read on public.office_requests;
create policy office_requests_read on public.office_requests
  for select to authenticated
  using (app.can_access_portal());

drop policy if exists office_requests_insert on public.office_requests;
create policy office_requests_insert on public.office_requests
  for insert to authenticated
  with check (app.is_member() and requested_by = auth.uid() and status = 'open');

drop policy if exists office_requests_update on public.office_requests;
create policy office_requests_update on public.office_requests
  for update to authenticated
  using (
    app.is_member()
    and (
      (requested_by = auth.uid() and status in ('open', 'under_review'))
      or app.has_any(array['office', 'chair', 'super_admin'])
    )
  )
  with check (
    app.is_member()
    and (
      (requested_by = auth.uid() and status in ('open', 'cancelled'))
      or app.has_any(array['office', 'chair', 'super_admin'])
    )
  );

drop policy if exists office_request_supporters_read on public.office_request_supporters;
create policy office_request_supporters_read on public.office_request_supporters
  for select to authenticated
  using (app.can_access_portal());

drop policy if exists office_request_supporters_insert on public.office_request_supporters;
create policy office_request_supporters_insert on public.office_request_supporters
  for insert to authenticated
  with check (app.is_member() and user_id = auth.uid());

drop policy if exists office_request_supporters_delete on public.office_request_supporters;
create policy office_request_supporters_delete on public.office_request_supporters
  for delete to authenticated
  using (user_id = auth.uid() or app.has_any(array['office', 'chair', 'super_admin']));
