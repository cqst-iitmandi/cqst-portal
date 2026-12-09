-- =============================================================================
--  CQST Portal - 0010_leave_flow_rooms_meetings.sql
--
--  Part A: make the leave chain actually work for both applicant kinds.
--  Part B: rooms, hall bookings (with a hard no-overlap constraint), meetings.
-- =============================================================================

-- ---------------------------------------------------------------------------
--  A. Leave approval authority
--
--  Scholars: advisor -> chair.  Faculty: office -> chair.
--  The previous helper only knew about advisors, so a professor's request could
--  never pass the first stage.
-- ---------------------------------------------------------------------------
create or replace function app.can_approve_leave(p_request uuid)
returns boolean
language plpgsql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_status public.leave_status;
  v_applicant uuid;
  v_is_faculty boolean;
begin
  select r.status, r.applicant_id into v_status, v_applicant
    from public.leave_requests r
   where r.id = p_request;

  if not found then
    return false;
  end if;

  if v_status not in ('advisor_review', 'chair_review') then
    return false;
  end if;

  select exists (
    select 1 from public.user_roles ur
     where ur.user_id = v_applicant and ur.role_key = 'prof'
  ) into v_is_faculty;

  if v_status = 'advisor_review' then
    if v_is_faculty then
      -- A professor's own leave is verified by the office.
      return app.has_any(array['office', 'super_admin']);
    end if;

    return app.is_advisor_of(v_applicant)
        or app.is_delegate_for(v_applicant)
        or app.has_any(array['chair', 'super_admin'])
        or app.is_chair_delegate();
  end if;

  return app.has_any(array['chair', 'super_admin']) or app.is_chair_delegate();
end;
$$;

comment on function app.can_approve_leave(uuid) is
  'True when the current user may decide the request at its current stage.';

-- The office may create a request on someone else's behalf; the applicant may
-- create their own. Everything starts as a draft.
drop policy if exists leave_requests_insert on public.leave_requests;

create policy leave_requests_insert on public.leave_requests
  for insert to authenticated
  with check (
    status = 'draft'
    and raised_by = auth.uid()
    and on_behalf_of = applicant_id
    and (
      applicant_id = auth.uid()
      or app.has_any(array['office', 'super_admin'])
    )
  );

-- The applicant may edit a draft, resubmit a returned one, or withdraw.
drop policy if exists leave_requests_update_own on public.leave_requests;

create policy leave_requests_update_own on public.leave_requests
  for update to authenticated
  using (
    applicant_id = auth.uid()
    and status in ('draft', 'returned', 'advisor_review')
  )
  with check (
    applicant_id = auth.uid()
    and status in ('draft', 'returned', 'submitted', 'advisor_review', 'withdrawn')
  );

-- The current stage approver moves the request forward.
drop policy if exists leave_requests_update_decision on public.leave_requests;

create policy leave_requests_update_decision on public.leave_requests
  for update to authenticated
  using (app.can_approve_leave(id))
  with check (app.has_any(array['chair', 'office', 'prof', 'super_admin']));

-- ---------------------------------------------------------------------------
--  B1. Rooms
-- ---------------------------------------------------------------------------
create table if not exists public.rooms (
  id             uuid primary key default gen_random_uuid(),
  name           text not null unique,
  capacity       int,
  buffer_minutes int not null default 15,
  active         boolean not null default true,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);

insert into public.rooms (name, capacity, buffer_minutes)
values ('Common Hall', 120, 15), ('Seminar Room', 40, 10)
on conflict (name) do nothing;

drop trigger if exists rooms_updated_at on public.rooms;
create trigger rooms_updated_at before update on public.rooms
  for each row execute function app.set_updated_at();

create table if not exists public.room_blocks (
  id          uuid primary key default gen_random_uuid(),
  room_id     uuid not null references public.rooms (id) on delete cascade,
  starts_at   timestamptz not null,
  ends_at     timestamptz not null,
  reason      text not null,
  created_by  uuid not null references public.profiles (id),
  created_at  timestamptz not null default now(),
  constraint room_block_window check (ends_at > starts_at)
);

-- ---------------------------------------------------------------------------
--  B2. Hall bookings
-- ---------------------------------------------------------------------------
create table if not exists public.hall_bookings (
  id             uuid primary key default gen_random_uuid(),
  ref            text unique,
  room_id        uuid not null references public.rooms (id),
  requested_by   uuid not null references public.profiles (id),
  title          text not null,
  purpose        text,
  starts_at      timestamptz not null,
  ends_at        timestamptz not null,
  status         text not null default 'requested'
                 check (status in ('requested', 'confirmed', 'rejected', 'cancelled', 'completed')),
  decided_by     uuid references public.profiles (id),
  decided_at     timestamptz,
  decision_note  text,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  constraint hall_window check (ends_at > starts_at),
  constraint hall_title_len check (char_length(title) between 3 and 200)
);

-- The hard guarantee: two live bookings cannot occupy the same room at the
-- same time, even under concurrent submits.
alter table public.hall_bookings
  drop constraint if exists hall_no_overlap;

alter table public.hall_bookings
  add constraint hall_no_overlap
  exclude using gist (
    room_id with =,
    tstzrange(starts_at, ends_at, '[)') with &&
  ) where (status in ('requested', 'confirmed'));

create index if not exists hall_bookings_room_idx on public.hall_bookings (room_id, starts_at);
create index if not exists hall_bookings_requester_idx on public.hall_bookings (requested_by);

create or replace function app.set_hall_ref()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if new.ref is null then
    new.ref := app.next_ref('CQST/HBK', extract(year from new.starts_at)::int);
  end if;
  return new;
end;
$$;

drop trigger if exists hall_set_ref on public.hall_bookings;
create trigger hall_set_ref before insert on public.hall_bookings
  for each row execute function app.set_hall_ref();

drop trigger if exists hall_updated_at on public.hall_bookings;
create trigger hall_updated_at before update on public.hall_bookings
  for each row execute function app.set_updated_at();

-- ---------------------------------------------------------------------------
--  B3. Meetings
-- ---------------------------------------------------------------------------
create table if not exists public.meetings (
  id          uuid primary key default gen_random_uuid(),
  ref         text unique,
  title       text not null,
  agenda      text,
  room_id     uuid references public.rooms (id),
  join_url    text,
  starts_at   timestamptz not null,
  ends_at     timestamptz not null,
  status      text not null default 'scheduled'
              check (status in ('scheduled', 'cancelled', 'completed')),
  called_by   uuid not null references public.profiles (id),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  constraint meeting_window check (ends_at > starts_at)
);

create table if not exists public.meeting_invitees (
  id           uuid primary key default gen_random_uuid(),
  meeting_id   uuid not null references public.meetings (id) on delete cascade,
  user_id      uuid not null references public.profiles (id) on delete cascade,
  response     text not null default 'pending'
               check (response in ('pending', 'accepted', 'declined', 'tentative')),
  responded_at timestamptz,
  created_at   timestamptz not null default now(),
  unique (meeting_id, user_id)
);

create index if not exists meeting_invitees_user_idx on public.meeting_invitees (user_id);

create or replace function app.set_meeting_ref()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if new.ref is null then
    new.ref := app.next_ref('CQST/MTG', extract(year from new.starts_at)::int);
  end if;
  return new;
end;
$$;

drop trigger if exists meeting_set_ref on public.meetings;
create trigger meeting_set_ref before insert on public.meetings
  for each row execute function app.set_meeting_ref();

drop trigger if exists meeting_updated_at on public.meetings;
create trigger meeting_updated_at before update on public.meetings
  for each row execute function app.set_updated_at();

-- ---------------------------------------------------------------------------
--  RLS
-- ---------------------------------------------------------------------------
alter table public.rooms enable row level security;
alter table public.rooms force row level security;
alter table public.room_blocks enable row level security;
alter table public.room_blocks force row level security;
alter table public.hall_bookings enable row level security;
alter table public.hall_bookings force row level security;
alter table public.meetings enable row level security;
alter table public.meetings force row level security;
alter table public.meeting_invitees enable row level security;
alter table public.meeting_invitees force row level security;

create policy rooms_read on public.rooms
  for select to authenticated using (true);

create policy rooms_write on public.rooms
  for all to authenticated
  using (app.has_any(array['office', 'super_admin']))
  with check (app.has_any(array['office', 'super_admin']));

create policy room_blocks_read on public.room_blocks
  for select to authenticated using (true);

create policy room_blocks_write on public.room_blocks
  for all to authenticated
  using (app.has_any(array['office', 'super_admin']))
  with check (app.has_any(array['office', 'super_admin']));

create policy hall_bookings_read on public.hall_bookings
  for select to authenticated using (true);

create policy hall_bookings_insert on public.hall_bookings
  for insert to authenticated
  with check (requested_by = auth.uid() and status = 'requested');

create policy hall_bookings_update_own on public.hall_bookings
  for update to authenticated
  using (requested_by = auth.uid() and status = 'requested')
  with check (requested_by = auth.uid() and status in ('requested', 'cancelled'));

create policy hall_bookings_update_office on public.hall_bookings
  for update to authenticated
  using (app.has_any(array['office', 'chair', 'super_admin']))
  with check (app.has_any(array['office', 'chair', 'super_admin']));

create policy meetings_read on public.meetings
  for select to authenticated using (true);

create policy meetings_insert on public.meetings
  for insert to authenticated
  with check (
    called_by = auth.uid()
    and app.has_any(array['prof', 'chair', 'office', 'super_admin'])
  );

create policy meetings_update on public.meetings
  for update to authenticated
  using (
    called_by = auth.uid()
    or app.has_any(array['office', 'chair', 'super_admin'])
  )
  with check (
    called_by = auth.uid()
    or app.has_any(array['office', 'chair', 'super_admin'])
  );

create policy meeting_invitees_read on public.meeting_invitees
  for select to authenticated
  using (
    user_id = auth.uid()
    or exists (
      select 1 from public.meetings m
      where m.id = meeting_invitees.meeting_id
        and (m.called_by = auth.uid() or app.has_any(array['office', 'chair', 'super_admin']))
    )
  );

create policy meeting_invitees_insert on public.meeting_invitees
  for insert to authenticated
  with check (
    exists (
      select 1 from public.meetings m
      where m.id = meeting_invitees.meeting_id and m.called_by = auth.uid()
    )
  );

create policy meeting_invitees_respond on public.meeting_invitees
  for update to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid());
