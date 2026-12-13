-- ============================================================================
--  CQST Portal - 0063_calendar_completion.sql
--
--  Closes the remaining lifecycle gaps of docs/audit/05-bookings-calendar.md
--  (§2.2, §2.5, §2.6, P3-6) that 0059 deliberately left for a second wave:
--
--   1. A meeting can be changed instead of cancelled and recreated.
--      `app.update_meeting` moves the meeting and its hall hold, re-checks the
--      room against live bookings and blocks, replaces the guest list and
--      returns the invitee diff so the action can mail only the people whose
--      invitation actually changed. One transaction: a clash on any part rolls
--      every part back.
--   2. `completed` stops being a dead status. `app.complete_meeting` and
--      `app.complete_booking` close a session that has already ended, in one
--      transaction, so minutes can be filed and the hall record is honest.
--   3. Minutes stay fileable and correctable after the meeting is completed
--      (the 0059 insert gate only accepted `scheduled`), and a correction is a
--      recorded version (`revises_id`) rather than an overwrite or a delete.
--
--  `hall_no_overlap` (0010) remains the authority for room occupancy and the
--  0059 hold guard remains the authority for a hold a live meeting depends on;
--  nothing here weakens either.
-- ============================================================================

-- =============================================================================
--  1. MINUTES: CORRECTION IS A VERSION
-- =============================================================================
-- `version` (0059) already makes one row per session and version. `revises_id`
-- records which version a correction replaces, so the panel can show the chain
-- and nobody has to guess whether two rows are competing drafts or a fix.
alter table public.meeting_minutes
  add column if not exists revises_id uuid;

do $$
begin
  if not exists (
    select 1
    from pg_constraint c
    where c.conrelid = 'public.meeting_minutes'::regclass
      and c.conname = 'meeting_minutes_revises_id_fkey'
  ) then
    alter table public.meeting_minutes
      add constraint meeting_minutes_revises_id_fkey
      foreign key (revises_id) references public.meeting_minutes (id)
      on delete set null;
  end if;
end $$;

create index if not exists meeting_minutes_revises_idx
  on public.meeting_minutes (revises_id)
  where revises_id is not null;

-- A session that has been closed (`completed`) still has minutes to file and
-- correct. The gate is "the session has ended", not "the row is still open".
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
            and m.status in ('scheduled', 'completed')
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
--  2. MEETING EDIT / RESCHEDULE IS ONE TRANSACTION
-- =============================================================================
-- Authority mirrors `meetings_update` (0015): the convener, or the office,
-- chair and platform admin. The function is definer because it also has to move
-- the linked hall hold, which a professor may not confirm directly.
--
-- Room handling:
--   * same room, hold live  -> move the hold's window in place (status kept, so
--     a professor's `requested` hold never becomes confirmed by an edit);
--   * no room               -> clear the meeting's claim, then release the hold
--     (clearing first satisfies the 0059 `guard_hall_booking_meeting_link`);
--   * a different room      -> release the old hold, then hold the new room with
--     the editor's real authority (confirmed for office/chair/admin, otherwise
--     `requested`).
--
-- `hall_no_overlap` and `room_blocks` still refuse a conflicting window: the
-- insert/update raises 23P01 and the whole edit rolls back.
create or replace function app.update_meeting(
  p_meeting_id uuid,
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
  v_uid              uuid := auth.uid();
  v_meeting          public.meetings%rowtype;
  v_confirmed        boolean;
  v_title            text := btrim(coalesce(p_title, ''));
  v_invitees         uuid[] := coalesce(p_invitees, '{}'::uuid[]);
  v_old_hold         uuid;
  v_old_hold_status  text;
  v_new_hold         uuid;
  v_added            uuid[] := '{}'::uuid[];
  v_removed          uuid[] := '{}'::uuid[];
  v_bad_invitees     int;
begin
  if v_uid is null then
    raise exception 'Not authenticated' using errcode = '28000';
  end if;

  if not app.is_member() then
    raise exception 'Only active members can change a meeting' using errcode = '42501';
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
    raise exception 'You cannot change this meeting' using errcode = '42501';
  end if;

  if v_meeting.status <> 'scheduled' then
    raise exception 'Only a scheduled meeting can be changed' using errcode = '22023';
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
  end if;

  -- The guest list is a set. Rejecting an unknown id here keeps a typo from
  -- writing a dangling RSVP row; the action already gives a sentence for this.
  v_invitees := array(
    select distinct x
    from unnest(v_invitees) as x
    where x is not null
      and x <> v_meeting.called_by
  );

  select count(*)
    into v_bad_invitees
    from unnest(v_invitees) as x
   where not exists (
     select 1 from public.profiles p where p.id = x and p.status = 'active'
   );

  if v_bad_invitees > 0 then
    raise exception 'One or more invitees are no longer active members'
      using errcode = '22023';
  end if;

  if array_length(v_invitees, 1) > 200 then
    raise exception 'Invite at most 200 people' using errcode = '22023';
  end if;

  v_confirmed := app.has_any(array['chair', 'office', 'super_admin']);
  v_old_hold := v_meeting.room_booking_id;

  if v_old_hold is not null then
    select b.status into v_old_hold_status
      from public.hall_bookings b
     where b.id = v_old_hold
     for update;
  end if;

  if p_room_id is null then
    if v_old_hold is not null then
      -- Clear the claim first: the 0059 guard refuses to release a hold that a
      -- scheduled meeting still points at.
      update public.meetings
         set room_booking_id = null
       where id = v_meeting.id;

      update public.hall_bookings
         set status = 'cancelled'
       where id = v_old_hold
         and status in ('requested', 'confirmed');
    end if;

    v_new_hold := null;
  elsif v_old_hold is not null
        and v_old_hold_status in ('requested', 'confirmed')
        and v_meeting.room_id = p_room_id then
    -- Same room: keep the same hold and its status (and therefore its decision).
    update public.hall_bookings
       set starts_at = p_starts_at,
           ends_at   = p_ends_at,
           title     = v_title
     where id = v_old_hold;

    v_new_hold := v_old_hold;
  else
    if v_old_hold is not null then
      update public.meetings
         set room_booking_id = null
       where id = v_meeting.id;

      update public.hall_bookings
         set status = 'cancelled'
       where id = v_old_hold
         and status in ('requested', 'confirmed');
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
      coalesce(v_meeting.org_id, app.active_org_id(), app.default_org_id()),
      p_room_id,
      v_meeting.called_by,
      v_title,
      'Meeting',
      p_starts_at,
      p_ends_at,
      case when v_confirmed then 'confirmed' else 'requested' end,
      case when v_confirmed then v_uid else null end,
      case when v_confirmed then now() else null end
    )
    returning id into v_new_hold;
  end if;

  update public.meetings
     set title           = v_title,
         agenda          = nullif(btrim(coalesce(p_agenda, '')), ''),
         starts_at       = p_starts_at,
         ends_at         = p_ends_at,
         room_id         = p_room_id,
         join_url        = nullif(btrim(coalesce(p_join_url, '')), ''),
         room_booking_id = v_new_hold,
         updated_at      = now()
   where id = v_meeting.id;

  -- Invitee diff. Unchanged guests keep their RSVP; removed guests lose the
  -- row; new guests get a fresh pending invitation.
  select coalesce(array_agg(mi.user_id), '{}'::uuid[])
    into v_removed
    from public.meeting_invitees mi
   where mi.meeting_id = v_meeting.id
     and not (mi.user_id = any (v_invitees));

  select coalesce(array_agg(x), '{}'::uuid[])
    into v_added
    from unnest(v_invitees) as x
   where not exists (
     select 1
       from public.meeting_invitees mi
      where mi.meeting_id = v_meeting.id
        and mi.user_id = x
   );

  if array_length(v_removed, 1) > 0 then
    delete from public.meeting_invitees
     where meeting_id = v_meeting.id
       and user_id = any (v_removed);
  end if;

  if array_length(v_added, 1) > 0 then
    insert into public.meeting_invitees (meeting_id, user_id)
    select v_meeting.id, x
      from unnest(v_added) as x
    on conflict (meeting_id, user_id) do nothing;
  end if;

  return jsonb_build_object(
    'id', v_meeting.id,
    'ref', v_meeting.ref,
    'room_booking_id', v_new_hold,
    'room_hold_status',
      case
        when v_new_hold is null then null
        when v_new_hold = v_old_hold then v_old_hold_status
        when v_confirmed then 'confirmed'
        else 'requested'
      end,
    'added', to_jsonb(v_added),
    'removed', to_jsonb(v_removed)
  );
end;
$$;

comment on function app.update_meeting(uuid, text, text, timestamptz, timestamptz, uuid, text, uuid[]) is
  'Edits a scheduled meeting and its hall hold, replaces the guest list and returns the invitee diff.';

revoke all on function app.update_meeting(uuid, text, text, timestamptz, timestamptz, uuid, text, uuid[])
  from public, anon;
grant execute on function app.update_meeting(uuid, text, text, timestamptz, timestamptz, uuid, text, uuid[])
  to authenticated, service_role;

-- =============================================================================
--  3. COMPLETION TRANSITIONS
-- =============================================================================
-- `completed` was allowed by both check constraints (0010) and read by the UI,
-- but nothing ever wrote it: past meetings stayed `scheduled` for ever, the
-- "already taken place" RSVP branch was unreachable and the hall kept no record
-- of what actually happened.
--
-- Completion is explicit and only backwards: a session that has ended can be
-- closed; a future one cannot. The meeting and its hold close together.
create or replace function app.complete_meeting(p_meeting_id uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_uid      uuid := auth.uid();
  v_meeting  public.meetings%rowtype;
  v_hold     int := 0;
begin
  if v_uid is null then
    raise exception 'Not authenticated' using errcode = '28000';
  end if;

  if not app.is_member() then
    raise exception 'Only active members can close a meeting' using errcode = '42501';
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
    raise exception 'You cannot close this meeting' using errcode = '42501';
  end if;

  if v_meeting.status <> 'scheduled' then
    raise exception 'Only a scheduled meeting can be marked completed' using errcode = '22023';
  end if;

  if v_meeting.ends_at > now() then
    raise exception 'A meeting can only be completed after it has ended' using errcode = '22023';
  end if;

  update public.meetings
     set status = 'completed',
         updated_at = now()
   where id = v_meeting.id
     and status = 'scheduled';

  if v_meeting.room_booking_id is not null then
    update public.hall_bookings
       set status = 'completed'
     where id = v_meeting.room_booking_id
       and status in ('requested', 'confirmed');

    get diagnostics v_hold = row_count;
  end if;

  return jsonb_build_object(
    'id', v_meeting.id,
    'room_booking_id', v_meeting.room_booking_id,
    'hold_completed', v_hold
  );
end;
$$;

comment on function app.complete_meeting(uuid) is
  'Closes a scheduled meeting that has ended and completes its hall hold in one transaction.';

revoke all on function app.complete_meeting(uuid) from public, anon;
grant execute on function app.complete_meeting(uuid) to authenticated, service_role;

create or replace function app.complete_booking(p_booking_id uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_uid      uuid := auth.uid();
  v_booking  public.hall_bookings%rowtype;
  v_live_meeting text;
begin
  if v_uid is null then
    raise exception 'Not authenticated' using errcode = '28000';
  end if;

  if not app.is_member() then
    raise exception 'Only active members can close a booking' using errcode = '42501';
  end if;

  select * into v_booking
    from public.hall_bookings
   where id = p_booking_id
   for update;

  if not found then
    raise exception 'That booking could not be found' using errcode = 'P0002';
  end if;

  if v_booking.requested_by <> v_uid
     and not app.has_any(array['office', 'chair', 'super_admin']) then
    raise exception 'You cannot close this booking' using errcode = '42501';
  end if;

  if v_booking.status <> 'confirmed' then
    raise exception 'Only a confirmed booking can be marked completed' using errcode = '22023';
  end if;

  if v_booking.ends_at > now() then
    raise exception 'A booking can only be completed after its window has passed' using errcode = '22023';
  end if;

  select m.title into v_live_meeting
    from public.meetings m
   where m.room_booking_id = v_booking.id
     and m.status = 'scheduled'
   limit 1;

  if v_live_meeting is not null then
    raise exception 'This hold is the room for "%"; complete that meeting instead',
      v_live_meeting
      using errcode = '22023';
  end if;

  update public.hall_bookings
     set status = 'completed'
   where id = v_booking.id
     and status = 'confirmed';

  return jsonb_build_object('id', v_booking.id, 'status', 'completed');
end;
$$;

comment on function app.complete_booking(uuid) is
  'Completes a confirmed hall booking whose window has passed; a hold backing a live meeting is refused.';

revoke all on function app.complete_booking(uuid) from public, anon;
grant execute on function app.complete_booking(uuid) to authenticated, service_role;

-- The completion action and the "Past and closed" list both scan by end time.
create index if not exists meetings_ends_idx
  on public.meetings (ends_at)
  where status = 'scheduled';

create index if not exists hall_bookings_ends_idx
  on public.hall_bookings (ends_at)
  where status = 'confirmed';

-- =============================================================================
--  END OF 0063_calendar_completion.sql
-- =============================================================================
