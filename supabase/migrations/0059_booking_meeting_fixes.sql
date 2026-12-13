-- ============================================================================
--  CQST Portal - 0059_booking_meeting_fixes.sql
--
--  Closes the P0/P1 findings of docs/audit/05-bookings-calendar.md:
--
--   1. Meeting + hall hold are created in one definer function, and the hold
--      status follows the caller's real authority (a professor's hold is
--      `requested`, not `confirmed`). Cancelling a meeting releases its hold in
--      the same transaction.
--   2. A booking that backs a live meeting can no longer be cancelled out from
--      under it; rejecting such a hold strips the meeting's room claim instead
--      of leaving it pointing at a slot that was resold.
--   3. Rooms enter the org plane, so a second org can neither read nor edit
--      another org's inventory.
--   4. `hall_booking_directory` stops re-exposing rejected/cancelled detail:
--      it returns live windows only, and masks the title/ref of another
--      member's booking.
--   5. Minutes gain a version (one row per session and version), may only be
--      filed for a session that has actually been held, and carry the exact
--      role an event was targeted at so a publish can be mailed.
--
--  The `hall_no_overlap` exclusion constraint remains the authority for room
--  occupancy (finding P2-10 / P3-9); nothing here weakens it.
-- ============================================================================

-- =============================================================================
--  1. ROOMS ENTER THE ORG PLANE
-- =============================================================================
do $$
declare
  v_org uuid;
begin
  select id into v_org from public.org_units where code = 'CQST' limit 1;

  if v_org is null then
    raise exception 'CQST org row is missing; cannot backfill rooms.org_id';
  end if;

  execute 'alter table public.rooms add column if not exists org_id uuid';
  execute
    'alter table public.rooms alter column org_id set default coalesce(app.active_org_id(), app.default_org_id())';

  if not exists (
    select 1
    from pg_constraint c
    where c.conrelid = 'public.rooms'::regclass
      and c.conname = 'rooms_org_id_fkey'
  ) then
    execute
      'alter table public.rooms add constraint rooms_org_id_fkey foreign key (org_id) references public.org_units (id) on delete restrict';
  end if;

  execute 'create index if not exists rooms_org_id_idx on public.rooms (org_id)';
  execute 'update public.rooms set org_id = $1 where org_id is null' using v_org;

  execute 'drop trigger if exists rooms_org_guard on public.rooms';
  execute
    'create trigger rooms_org_guard before update on public.rooms for each row execute function app.guard_org_id()';
end $$;

-- Read: any active member of the room's org. Write: that org's office/chair.
drop policy if exists rooms_read on public.rooms;
create policy rooms_read on public.rooms
  for select to authenticated
  using (
    app.can_access_portal()
    and (
      app.has_role('super_admin')
      or (rooms.org_id is not null and app.is_org_member(rooms.org_id))
    )
  );

drop policy if exists rooms_write on public.rooms;
create policy rooms_write on public.rooms
  for all to authenticated
  using (
    app.can_access_portal()
    and (
      app.has_role('super_admin')
      or (
        rooms.org_id is not null
        and app.is_org_member(rooms.org_id)
        and (app.is_org_office(rooms.org_id) or app.is_org_chair(rooms.org_id))
      )
    )
  )
  with check (
    app.can_access_portal()
    and (
      app.has_role('super_admin')
      or (
        rooms.org_id = app.active_org_id()
        and (app.is_org_office(rooms.org_id) or app.is_org_chair(rooms.org_id))
      )
    )
  );

-- Blocks inherit the scope of their room.
drop policy if exists room_blocks_read on public.room_blocks;
create policy room_blocks_read on public.room_blocks
  for select to authenticated
  using (
    app.can_access_portal()
    and exists (
      select 1
      from public.rooms r
      where r.id = room_blocks.room_id
        and (app.has_role('super_admin') or app.is_org_member(r.org_id))
    )
  );

drop policy if exists room_blocks_write on public.room_blocks;
create policy room_blocks_write on public.room_blocks
  for all to authenticated
  using (
    app.can_access_portal()
    and exists (
      select 1
      from public.rooms r
      where r.id = room_blocks.room_id
        and (
          app.has_role('super_admin')
          or (r.org_id = app.active_org_id() and app.is_org_office(r.org_id))
          or (r.org_id = app.active_org_id() and app.is_org_chair(r.org_id))
        )
    )
  )
  with check (
    app.can_access_portal()
    and created_by = auth.uid()
    and exists (
      select 1
      from public.rooms r
      where r.id = room_blocks.room_id
        and (
          app.has_role('super_admin')
          or (r.org_id = app.active_org_id() and app.is_org_office(r.org_id))
          or (r.org_id = app.active_org_id() and app.is_org_chair(r.org_id))
        )
    )
  );

-- =============================================================================
--  2. THE HALL DIRECTORY STOPS LEAKING REJECTED / CANCELLED DETAIL
-- =============================================================================
-- Only live windows are published, and the record detail (title, reference) is
-- shown to the person who raised it, their guide, and the org's office/chair.
-- Everyone else gets the minimum needed to see that the room is busy.
-- The column order is unchanged so `create or replace view` can apply in place.
create or replace view public.hall_booking_directory
with (security_invoker = false) as
  select
    b.id,
    case
      when b.requested_by = auth.uid()
        or app.has_role('super_admin')
        or app.is_org_office(b.org_id)
        or app.is_org_chair(b.org_id)
      then b.ref
      else null
    end as ref,
    b.room_id,
    b.requested_by,
    case
      when b.requested_by = auth.uid()
        or app.has_role('super_admin')
        or app.is_org_office(b.org_id)
        or app.is_org_chair(b.org_id)
        or app.is_advisor_of(b.requested_by)
      then b.title
      else 'Booked'
    end as title,
    b.starts_at,
    b.ends_at,
    b.status,
    b.created_at
  from public.hall_bookings b
  where b.status in ('requested', 'confirmed')
    and (app.has_role('super_admin') or app.is_org_member(b.org_id));

revoke all on public.hall_booking_directory from anon;
grant select on public.hall_booking_directory to authenticated, service_role;

-- =============================================================================
--  3. A LIVE MEETING OWNS ITS ROOM HOLD
-- =============================================================================
create index if not exists meetings_room_booking_idx
  on public.meetings (room_booking_id)
  where room_booking_id is not null;

create or replace function app.guard_hall_booking_meeting_link()
returns trigger
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_live_meeting uuid;
begin
  if new.status is not distinct from old.status then
    return new;
  end if;

  if old.status not in ('requested', 'confirmed') then
    return new;
  end if;

  select m.id
    into v_live_meeting
    from public.meetings m
    where m.room_booking_id = new.id
      and m.status = 'scheduled'
    limit 1;

  if v_live_meeting is null then
    return new;
  end if;

  if new.status = 'cancelled' then
    -- Cancelling the hold would free a room a scheduled meeting still claims.
    -- Cancel the meeting first (app.cancel_meeting does both atomically).
    raise exception 'This hold backs a scheduled meeting; cancel the meeting instead'
      using errcode = '23P01';
  end if;

  if new.status = 'rejected' then
    -- Rejection is a legitimate decision, but the meeting must stop claiming a
    -- room it no longer has. It stays scheduled, keeps the link so the page can
    -- say "room withdrawn", and becomes venue-to-confirm.
    update public.meetings
       set room_id = null
     where id = v_live_meeting
       and status = 'scheduled';
  end if;

  return new;
end;
$$;

comment on function app.guard_hall_booking_meeting_link() is
  'BEFORE UPDATE guard: a live meeting keeps its room hold; rejecting the hold clears the meeting''s room claim.';

drop trigger if exists hall_booking_meeting_link_guard on public.hall_bookings;
create trigger hall_booking_meeting_link_guard
  before update on public.hall_bookings
  for each row execute function app.guard_hall_booking_meeting_link();

-- =============================================================================
--  4. A REQUESTER MAY WITHDRAW THEIR OWN CONFIRMED BOOKING
-- =============================================================================
-- The action still applies the lead-time rule; the policy only says that the
-- row's owner may move a requested/confirmed hold to `cancelled`. The meeting
-- guard above still refuses to drop a hold a live meeting depends on.
drop policy if exists hall_bookings_update_own on public.hall_bookings;
create policy hall_bookings_update_own on public.hall_bookings
  for update to authenticated
  using (
    app.is_member()
    and app.is_org_member(hall_bookings.org_id)
    and requested_by = auth.uid()
    and status in ('requested', 'confirmed')
  )
  with check (
    app.is_member()
    and app.is_org_member(hall_bookings.org_id)
    and requested_by = auth.uid()
    and status = 'cancelled'
  );

-- =============================================================================
--  5. MEETING CREATION AND CANCELLATION ARE ONE TRANSACTION
-- =============================================================================
-- A professor's room hold is `requested` (prof may not self-confirm a hall
-- booking); the office and the chair get `confirmed` directly, exactly like the
-- booking action. The whole payload — hold, meeting, invitees — commits or
-- rolls back together, so a crash cannot leak a hold.
create or replace function app.create_meeting(
  p_title text,
  p_agenda text,
  p_starts_at timestamptz,
  p_ends_at timestamptz,
  p_room_id uuid,
  p_join_url text,
  p_invitees uuid[]
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_uid       uuid := auth.uid();
  v_org       uuid := app.active_org_id();
  v_confirmed boolean;
  v_hold      uuid;
  v_meeting   uuid;
  v_ref       text;
  v_title     text := btrim(coalesce(p_title, ''));
begin
  if v_uid is null then
    raise exception 'Not authenticated' using errcode = '28000';
  end if;

  if not app.is_member() then
    raise exception 'Only active members can call a meeting' using errcode = '42501';
  end if;

  if not app.has_any(array['prof', 'chair', 'office', 'super_admin']) then
    raise exception 'Only faculty and staff can call a meeting' using errcode = '42501';
  end if;

  if char_length(v_title) < 3 or char_length(v_title) > 200 then
    raise exception 'Give the meeting a title of at least 3 characters' using errcode = '22023';
  end if;

  if p_starts_at is null or p_ends_at is null or p_ends_at <= p_starts_at then
    raise exception 'The end time must be after the start time' using errcode = '22023';
  end if;

  if p_ends_at - p_starts_at > interval '12 hours' then
    raise exception 'A single meeting may run for at most 12 hours' using errcode = '22023';
  end if;

  v_confirmed := app.has_any(array['chair', 'office', 'super_admin']);

  if p_room_id is not null then
    if not exists (
      select 1
      from public.rooms r
      where r.id = p_room_id
        and r.active
        and (app.has_role('super_admin') or app.is_org_member(r.org_id))
    ) then
      raise exception 'That room is not available' using errcode = '22023';
    end if;

    insert into public.hall_bookings (
      org_id,
      room_id,
      requested_by,
      title,
      purpose,
      starts_at,
      ends_at,
      status,
      decided_by,
      decided_at
    )
    values (
      coalesce(v_org, app.default_org_id()),
      p_room_id,
      v_uid,
      v_title,
      'Meeting',
      p_starts_at,
      p_ends_at,
      case when v_confirmed then 'confirmed' else 'requested' end,
      case when v_confirmed then v_uid else null end,
      case when v_confirmed then now() else null end
    )
    returning id into v_hold;
  end if;

  insert into public.meetings (
    title,
    agenda,
    room_id,
    join_url,
    starts_at,
    ends_at,
    status,
    called_by,
    room_booking_id
  )
  values (
    v_title,
    nullif(btrim(coalesce(p_agenda, '')), ''),
    p_room_id,
    nullif(btrim(coalesce(p_join_url, '')), ''),
    p_starts_at,
    p_ends_at,
    'scheduled',
    v_uid,
    v_hold
  )
  returning id, ref into v_meeting, v_ref;

  if p_invitees is not null and array_length(p_invitees, 1) > 0 then
    insert into public.meeting_invitees (meeting_id, user_id)
    select v_meeting, invitee
    from unnest(p_invitees) as invitee
    where invitee is not null
      and invitee <> v_uid
    on conflict (meeting_id, user_id) do nothing;
  end if;

  return jsonb_build_object(
    'id', v_meeting,
    'ref', v_ref,
    'room_booking_id', v_hold,
    'room_hold_status', case when v_hold is null then null when v_confirmed then 'confirmed' else 'requested' end,
    'invitee_count', coalesce(array_length(p_invitees, 1), 0)
  );
end;
$$;

comment on function app.create_meeting(text, text, timestamptz, timestamptz, uuid, text, uuid[]) is
  'Atomic meeting + optional hall hold + invitees. The hold is confirmed only for office/chair/super_admin.';

revoke all on function app.create_meeting(text, text, timestamptz, timestamptz, uuid, text, uuid[]) from public, anon;
grant execute on function app.create_meeting(text, text, timestamptz, timestamptz, uuid, text, uuid[]) to authenticated, service_role;

create or replace function app.cancel_meeting(p_meeting_id uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_uid     uuid := auth.uid();
  v_meeting public.meetings%rowtype;
  v_released int := 0;
begin
  if v_uid is null then
    raise exception 'Not authenticated' using errcode = '28000';
  end if;

  select * into v_meeting
    from public.meetings
   where id = p_meeting_id
   for update;

  if not found then
    raise exception 'That meeting could not be found' using errcode = 'P0002';
  end if;

  if v_meeting.called_by <> v_uid
     and not app.has_any(array['office', 'chair', 'super_admin']) then
    raise exception 'You cannot cancel this meeting' using errcode = '42501';
  end if;

  if v_meeting.status <> 'scheduled' then
    raise exception 'Only a scheduled meeting can be cancelled' using errcode = '22023';
  end if;

  -- The meeting stops claiming the room first, so the hold guard allows the
  -- release below. Both statements commit or roll back together.
  update public.meetings
     set status = 'cancelled'
   where id = v_meeting.id
     and status = 'scheduled';

  if v_meeting.room_booking_id is not null then
    update public.hall_bookings
       set status = 'cancelled'
     where id = v_meeting.room_booking_id
       and status in ('requested', 'confirmed');

    get diagnostics v_released = row_count;

    -- A hold that had already moved on is fine; a hold that should have been
    -- live and was not updated is a real failure and must not pass silently.
    if v_released = 0 and exists (
      select 1
      from public.hall_bookings b
      where b.id = v_meeting.room_booking_id
        and b.status not in ('cancelled', 'rejected')
    ) then
      raise exception 'The linked room hold could not be released'
        using errcode = 'P0001';
    end if;
  end if;

  return jsonb_build_object(
    'id', v_meeting.id,
    'room_booking_id', v_meeting.room_booking_id,
    'hold_released', v_released
  );
end;
$$;

comment on function app.cancel_meeting(uuid) is
  'Cancels a scheduled meeting and releases its room hold in one transaction.';

revoke all on function app.cancel_meeting(uuid) from public, anon;
grant execute on function app.cancel_meeting(uuid) to authenticated, service_role;

-- =============================================================================
--  6. MINUTES: VERSIONING, HELD-SESSION GATE, ACTIONABLE AUDIENCE
-- =============================================================================
alter table public.meeting_minutes
  add column if not exists version int not null default 1;

-- Existing duplicates get distinct versions before the unique indexes land.
with ranked as (
  select
    id,
    row_number() over (
      partition by coalesce(meeting_id::text, event_id::text)
      order by created_at asc, id asc
    ) as rn
  from public.meeting_minutes
)
update public.meeting_minutes m
   set version = r.rn
  from ranked r
 where m.id = r.id
   and m.version <> r.rn;

create unique index if not exists meeting_minutes_meeting_version_idx
  on public.meeting_minutes (meeting_id, version)
  where meeting_id is not null;

create unique index if not exists meeting_minutes_event_version_idx
  on public.meeting_minutes (event_id, version)
  where event_id is not null;

-- Minutes describe a session that happened: a scheduled meeting whose end has
-- passed, or a published event whose end has passed. A draft, a cancelled
-- meeting or next month's meeting has nothing to minute yet.
drop policy if exists meeting_minutes_insert on public.meeting_minutes;
create policy meeting_minutes_insert on public.meeting_minutes
  for insert to authenticated
  with check (
    app.is_member()
    and submitted_by = auth.uid()
    and status = 'pending_approval'
    and (
      (
        meeting_id is not null
        and exists (
          select 1
          from public.meetings m
          where m.id = meeting_minutes.meeting_id
            and m.status = 'scheduled'
            and m.ends_at <= now()
            and (
              m.called_by = auth.uid()
              or exists (
                select 1
                from public.meeting_invitees mi
                where mi.meeting_id = m.id
                  and mi.user_id = auth.uid()
              )
              or app.has_any(array['prof', 'chair', 'office', 'super_admin'])
            )
        )
      )
      or (
        event_id is not null
        and exists (
          select 1
          from public.events e
          where e.id = meeting_minutes.event_id
            and e.status = 'published'
            and coalesce(e.ends_at, e.starts_at) <= now()
            and (
              e.created_by = auth.uid()
              or exists (
                select 1
                from public.event_registrations er
                where er.event_id = e.id
                  and er.user_id = auth.uid()
              )
              or app.has_any(array['prof', 'chair', 'office', 'super_admin'])
            )
        )
      )
    )
  );

-- =============================================================================
--  7. EVENTS REMEMBER THE ROLE THEY WERE TARGETED AT
-- =============================================================================
-- `events.audience` keeps only the coarse column (`role`), so a role-targeted
-- draft published from the detail page had no audience to mail. The exact role
-- is stored here and read by `publishEvent`.
alter table public.events
  add column if not exists audience_role text;

alter table public.events drop constraint if exists events_audience_role;
alter table public.events
  add constraint events_audience_role
  check (audience_role is null or audience_role in ('phd', 'prof', 'office', 'project_staff'));

-- The calendar's meeting aggregate filters status and a start range.
create index if not exists meetings_sched_start_idx
  on public.meetings (starts_at)
  where status = 'scheduled';

-- =============================================================================
--  END OF 0059_booking_meeting_fixes.sql
-- =============================================================================
