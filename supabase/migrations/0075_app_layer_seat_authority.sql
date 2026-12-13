-- =============================================================================
--  CQST Portal - 0075_app_layer_seat_authority.sql
--
--  0054/0061/0070 made the live office/chair **seat** the authority in RLS.
--  The SECURITY DEFINER entry points the UI actually calls still asked the
--  legacy global role, so the last stale-role hole and the last "seat-only
--  successor is denied" hole lived at the RPC boundary, not in a policy.
--
--  What changes (ten functions, full `create or replace`)
--    1. `public.assign_ta_guide`  - office/chair authority is the seat in the
--       **scholar's** org. The audit row is stamped with that org instead of
--       whichever org the actor happened to have active.
--    2. `public.leave_balance_for` - the seat is resolved from the balance row,
--       then the subject's home org, then the active org. A global office role
--       with no seat in the subject's org no longer reads the balance; the
--       subject, advisor, delegate, project lead and super_admin still do.
--    3. `public.leave_applicant_is_faculty` - seat in the subject's org.
--    4. `public.leave_faculty_ids` - the office/chair branch is the seat in
--       **each candidate's** org, so a CQST chair cannot learn org B's faculty
--       and a plain member gains nothing.
--    5. `public.dashboard_summary` - seat in the subject's org for the
--       other-person path, and `upcoming_events` is now counted only over orgs
--       the caller actually belongs to (it counted every tenant before).
--    6-10. `app.create_meeting`, `app.update_meeting`, `app.cancel_meeting`,
--       `app.complete_meeting`, `app.complete_booking` - the convener/requester
--       branch stays personal; the office/chair branch is the seat in the
--       meeting or booking org (the room's org when a room is chosen, so
--       auto-confirming a hold follows the seat that owns the room). The
--       active org is the last resort for a legacy row with no `org_id`.
--
--  Kept exactly as before: `super_admin`, `prof` calling their own meeting,
--  every advisor / delegate / project-lead branch, every validation, every
--  room-availability and invitee rule, every status transition and every
--  returned JSON key.
--
--  This supersedes the "Not in this wave" note about these ten RPCs in 0070:
--  the database side is closed here; only the TypeScript pre-checks remain.
--
--  Deliberate limits
--    * No organisation, account, password or mailbox is created or seeded.
--    * No table, policy, column or index changes: functions only.
--    * The TypeScript action layer is untouched. It still pre-checks
--      `session.roles` (`CALLERS`/`MANAGERS` in `src/server/actions/meetings.ts`,
--      `AUTO_CONFIRM`/`DECIDERS` in `bookings.ts`), so a seat-only holder can be
--      stopped in the action before this RPC is reached; that is the app-code
--      wave and is reported, not silently changed here.
--
--  Forward-only and idempotent: ten `create or replace function` statements.
-- =============================================================================

set search_path = public, extensions, pg_temp;

-- =============================================================================
--  1. TA GUIDE ASSIGNMENT — office authority in the scholar's org
-- =============================================================================

create or replace function public.assign_ta_guide(p_scholar uuid, p_guide uuid, p_reason text)
returns uuid
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  v_org uuid;
  v_actor_role text;
  v_history_id uuid;
begin
  if v_uid is null then
    raise exception 'Not authenticated' using errcode = '28000';
  end if;

  -- The seat that may assign is the one in the scholar's org; a legacy row with
  -- no home org falls back to the caller's active org.
  v_org := coalesce(
    (select p.org_id from public.profiles p where p.id = p_scholar),
    app.active_org_id()
  );

  if not (
       app.is_member()
       and (
         app.has_role('super_admin')
         or app.is_org_office(v_org)
         or app.is_org_chair(v_org)
       )
     ) then
    raise exception 'Forbidden' using errcode = '42501';
  end if;

  if not exists (select 1 from public.profiles p where p.id = p_scholar) then
    raise exception 'Scholar not found' using errcode = '22023';
  end if;

  if not exists (
    select 1 from public.user_roles ur
    where ur.user_id = p_guide
      and ur.role_key = 'prof'
      and (ur.expires_at is null or ur.expires_at > now())
  ) then
    raise exception 'The TA guide must hold a live professor role' using errcode = '22023';
  end if;

  update public.ta_guide_history
     set effective_to = current_date
   where scholar_id = p_scholar
     and effective_to is null;

  insert into public.ta_guide_history (
    scholar_id, ta_guide_id, effective_from, changed_by, reason
  ) values (
    p_scholar, p_guide, current_date, v_uid, nullif(btrim(coalesce(p_reason, '')), '')
  )
  returning id into v_history_id;

  update public.profiles
     set ta_guide_id = p_guide,
         updated_at = now()
   where id = p_scholar;

  v_actor_role := case
    when app.has_role('super_admin') then 'super_admin'
    when app.is_org_chair(v_org) then 'chair'
    else 'office'
  end;

  insert into public.audit_log (
    actor_id, actor_role, action, entity_type, entity_id, before, after, org_id
  ) values (
    v_uid,
    v_actor_role,
    'ta.guide.assign',
    'profile',
    p_scholar::text,
    null,
    jsonb_build_object('ta_guide_id', p_guide, 'reason', p_reason),
    v_org
  );

  return v_history_id;
end;
$$;

comment on function public.assign_ta_guide(uuid, uuid, text) is
  'Assigns a TA guide; the authority is the live office/chair seat in the scholar org (0075).';

-- =============================================================================
--  2. LEAVE BALANCE — the seat in the subject's org
-- =============================================================================

create or replace function public.leave_balance_for(p_user uuid default null, p_year text default null)
returns json
language plpgsql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_uid   uuid := auth.uid();
  v_user  uuid := coalesce(p_user, auth.uid());
  v_year  text := coalesce(p_year, app.academic_year_for(current_date));
  v_org   uuid;
  v_row   public.leave_balances%rowtype;
  v_days  numeric(6, 2);
begin
  if v_uid is null then
    raise exception 'Not authenticated' using errcode = '28000';
  end if;

  if not app.can_access_portal() then
    raise exception 'Forbidden' using errcode = '42501';
  end if;

  -- The balance row's own org first, then the subject's home org, then the
  -- caller's active org for a person with no org at all.
  v_org := coalesce(
    (
      select b.org_id
      from public.leave_balances b
      where b.user_id = v_user
        and b.academic_year = v_year
    ),
    app.user_org_id(v_user),
    app.active_org_id()
  );

  if v_user <> v_uid
     and not (
       app.is_advisor_viewer_of(v_user)
       or app.is_advisor_delegate_for(v_user)
       or app.is_project_lead_of(v_uid, v_user)
       or app.has_role('super_admin')
       or app.is_org_office(v_org)
       or app.is_org_chair(v_org)
     ) then
    raise exception 'Not authorised to read this balance' using errcode = '42501';
  end if;

  select * into v_row
  from public.leave_balances b
  where b.user_id = v_user and b.academic_year = v_year;

  if not found then
    -- No row yet: report the same default the balance trigger will write, so a
    -- project staff member sees 20 rather than 30 before the first submission.
    v_days := app.default_entitlement(v_user);
    return jsonb_build_object(
      'user_id', v_user,
      'academic_year', v_year,
      'entitled_days', v_days,
      'used_days', 0,
      'pending_days', 0,
      'carry_forward_days', 0,
      'available_days', v_days,
      'had_record', false
    );
  end if;

  return jsonb_build_object(
    'user_id', v_row.user_id,
    'academic_year', v_row.academic_year,
    'entitled_days', v_row.entitled_days,
    'used_days', v_row.used_days,
    'pending_days', v_row.pending_days,
    'carry_forward_days', v_row.carry_forward_days,
    'available_days',
      v_row.entitled_days + v_row.carry_forward_days - v_row.used_days - v_row.pending_days,
    'had_record', true
  );
end;
$$;

comment on function public.leave_balance_for(uuid, text) is
  'Leave balance for the subject, their advisor/delegate/project lead, the platform super-admin, or the live office/chair seat in the subject org (0075).';

-- =============================================================================
--  3. LEAVE APPLICANT FACULTY FLAG — seat in the subject's org
-- =============================================================================

create or replace function public.leave_applicant_is_faculty(p_user uuid)
returns boolean
language plpgsql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_org uuid;
begin
  if auth.uid() is null then
    raise exception 'Not authenticated' using errcode = '28000';
  end if;

  if not app.can_access_portal() then
    raise exception 'Forbidden' using errcode = '42501';
  end if;

  if p_user is null then
    return false;
  end if;

  v_org := coalesce(app.user_org_id(p_user), app.active_org_id());

  if p_user <> auth.uid()
     and not (
       app.has_role('super_admin')
       or app.is_org_office(v_org)
       or app.is_org_chair(v_org)
       or app.is_advisor_viewer_of(p_user)
       or app.is_advisor_delegate_for(p_user)
       or app.is_project_lead_of(auth.uid(), p_user)
     ) then
    raise exception 'Forbidden' using errcode = '42501';
  end if;

  return exists (
    select 1
    from public.user_roles ur
    where ur.user_id = p_user
      and ur.role_key in ('prof', 'office')
      and (ur.expires_at is null or ur.expires_at > now())
  );
end;
$$;

comment on function public.leave_applicant_is_faculty(uuid) is
  'True when the applicant holds a live professor/office role; readable by the seat in the applicant org (0075).';

-- =============================================================================
--  4. LEAVE FACULTY LIST — the seat in each candidate's org
-- =============================================================================

create or replace function public.leave_faculty_ids(p_users uuid[])
returns uuid[]
language plpgsql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_result uuid[];
begin
  if auth.uid() is null then
    raise exception 'Not authenticated' using errcode = '28000';
  end if;

  if not app.can_access_portal() then
    raise exception 'Forbidden' using errcode = '42501';
  end if;

  if p_users is null or coalesce(array_length(p_users, 1), 0) = 0 then
    return '{}'::uuid[];
  end if;

  select coalesce(array_agg(distinct ur.user_id), '{}'::uuid[])
    into v_result
    from public.user_roles ur
   where ur.user_id = any (p_users)
     and ur.role_key in ('prof', 'office')
     and (ur.expires_at is null or ur.expires_at > now())
     and (
       ur.user_id = auth.uid()
       or app.has_role('super_admin')
       or app.is_org_office(coalesce(app.user_org_id(ur.user_id), app.active_org_id()))
       or app.is_org_chair(coalesce(app.user_org_id(ur.user_id), app.active_org_id()))
       or app.is_advisor_viewer_of(ur.user_id)
       or app.is_advisor_delegate_for(ur.user_id)
       or app.is_project_lead_of(auth.uid(), ur.user_id)
     );

  return v_result;
end;
$$;

comment on function public.leave_faculty_ids(uuid[]) is
  'Filters candidates to live professor/office holders; the caller sees a candidate only in their own org seat or through a personal relationship (0075).';

-- =============================================================================
--  5. DASHBOARD SUMMARY — seat in the subject's org, events scoped to the caller
-- =============================================================================

create or replace function public.dashboard_summary(p_user uuid default null)
returns json
language plpgsql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_uid        uuid := auth.uid();
  v_user       uuid := coalesce(p_user, auth.uid());
  v_org        uuid;
  v_year       text;
  v_balance    json;
  v_pending    int;
  v_upcoming   int;
  v_unread     int;
  v_open_own   int;
  v_roles      text[];
begin
  if v_uid is null then
    raise exception 'Not authenticated' using errcode = '28000';
  end if;

  if not app.can_access_portal() then
    raise exception 'Forbidden' using errcode = '42501';
  end if;

  v_org := coalesce(app.user_org_id(v_user), app.active_org_id());

  if v_user <> v_uid
     and not (
       app.has_role('super_admin')
       or app.is_org_office(v_org)
       or app.is_org_chair(v_org)
     ) then
    raise exception 'Not authorised to read this dashboard' using errcode = '42501';
  end if;

  v_year := app.academic_year_for(current_date);
  v_balance := public.leave_balance_for(v_user, v_year);
  v_roles := app.roles(v_user);

  select count(*) into v_open_own
  from public.leave_requests r
  where r.applicant_id = v_user
    and r.status in ('submitted', 'advisor_review', 'chair_review');

  select count(*) into v_pending
  from public.leave_requests r
  where r.status in ('submitted', 'advisor_review', 'chair_review')
    and app.can_approve_leave(r.id);

  -- The count is a tenant fact, so it follows the caller's own memberships: a
  -- member never learns how busy another organisation is. The platform
  -- super-admin keeps the platform-wide view it had before.
  select count(*) into v_upcoming
  from public.events e
  where e.status = 'published'
    and e.starts_at >= now()
    and e.starts_at < now() + interval '30 days'
    and (app.has_role('super_admin') or app.is_org_member(e.org_id));

  select count(*) into v_unread
  from public.notifications n
  where n.user_id = v_user and n.read_at is null;

  return json_build_object(
    'user_id', v_user,
    'academic_year', v_year,
    'roles', to_json(v_roles),
    'rank', app.rank(),
    'balance', v_balance,
    'open_own_requests', v_open_own,
    'pending_approvals', v_pending,
    'upcoming_events', v_upcoming,
    'unread_notifications', v_unread,
    'generated_at', now()
  );
end;
$$;

comment on function public.dashboard_summary(uuid) is
  'Dashboard counts; another person''s dashboard needs the live office/chair seat in their org, and event counts follow the caller''s memberships (0075).';

-- =============================================================================
--  6. CREATE MEETING — convener is personal, confirmation is the seat
-- =============================================================================

create or replace function app.create_meeting(
  p_title text,
  p_agenda text,
  p_starts_at timestamp with time zone,
  p_ends_at timestamp with time zone,
  p_room_id uuid,
  p_join_url text,
  p_invitees uuid[]
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_uid       uuid := auth.uid();
  v_org       uuid := coalesce(app.active_org_id(), app.default_org_id());
  v_hold_org  uuid;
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

  -- `prof` is the personal convener branch (any faculty member may call their
  -- own meeting); office/chair must hold the seat in the org the meeting lands in.
  if not (
       app.has_role('prof')
       or app.has_role('super_admin')
       or app.is_org_office(v_org)
       or app.is_org_chair(v_org)
     ) then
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

  -- Auto-confirming a hold is an office decision on the room, so the seat that
  -- counts is the one in the room's org (which the caller already belongs to).
  v_hold_org := coalesce(
    (select r.org_id from public.rooms r where r.id = p_room_id),
    v_org
  );
  v_confirmed :=
       app.has_role('super_admin')
    or app.is_org_office(v_hold_org)
    or app.is_org_chair(v_hold_org);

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
  'Creates a meeting and its room hold; the convener branch is personal, auto-confirmation is the live seat in the room/meeting org (0075).';

-- =============================================================================
--  7. UPDATE MEETING — the seat in the meeting's org
-- =============================================================================

create or replace function app.update_meeting(
  p_meeting_id uuid,
  p_title text,
  p_agenda text,
  p_starts_at timestamp with time zone,
  p_ends_at timestamp with time zone,
  p_room_id uuid,
  p_join_url text,
  p_invitees uuid[]
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_uid              uuid := auth.uid();
  v_meeting          public.meetings%rowtype;
  v_org              uuid;
  v_hold_org         uuid;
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

  v_org := coalesce(v_meeting.org_id, app.active_org_id());

  if v_meeting.called_by <> v_uid
     and not (
       app.has_role('super_admin')
       or app.is_org_office(v_org)
       or app.is_org_chair(v_org)
     ) then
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

  -- A hold on a room is confirmed by the seat in that room's org; otherwise the
  -- meeting's own org seat decides.
  v_hold_org := coalesce(
    (select r.org_id from public.rooms r where r.id = p_room_id),
    v_org
  );
  v_confirmed :=
       app.has_role('super_admin')
    or app.is_org_office(v_hold_org)
    or app.is_org_chair(v_hold_org);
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
  'Edits a meeting and its holds; the convener branch is personal, office/chair is the live seat in the meeting or room org (0075).';

-- =============================================================================
--  8. CANCEL MEETING — the seat in the meeting's org
-- =============================================================================

create or replace function app.cancel_meeting(p_meeting_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_uid     uuid := auth.uid();
  v_meeting public.meetings%rowtype;
  v_org     uuid;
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

  v_org := coalesce(v_meeting.org_id, app.active_org_id());

  if v_meeting.called_by <> v_uid
     and not (
       app.has_role('super_admin')
       or app.is_org_office(v_org)
       or app.is_org_chair(v_org)
     ) then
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
  'Cancels a scheduled meeting; the convener branch is personal, office/chair is the live seat in the meeting org (0075).';

-- =============================================================================
--  9. COMPLETE MEETING — the seat in the meeting's org
-- =============================================================================

create or replace function app.complete_meeting(p_meeting_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_uid      uuid := auth.uid();
  v_meeting  public.meetings%rowtype;
  v_org      uuid;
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

  v_org := coalesce(v_meeting.org_id, app.active_org_id());

  if v_meeting.called_by <> v_uid
     and not (
       app.has_role('super_admin')
       or app.is_org_office(v_org)
       or app.is_org_chair(v_org)
     ) then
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
  'Completes an ended meeting; the convener branch is personal, office/chair is the live seat in the meeting org (0075).';

-- =============================================================================
--  10. COMPLETE BOOKING — the seat in the booking's org
-- =============================================================================

create or replace function app.complete_booking(p_booking_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_uid      uuid := auth.uid();
  v_booking  public.hall_bookings%rowtype;
  v_org      uuid;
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

  v_org := coalesce(v_booking.org_id, app.active_org_id());

  if v_booking.requested_by <> v_uid
     and not (
       app.has_role('super_admin')
       or app.is_org_office(v_org)
       or app.is_org_chair(v_org)
     ) then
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
  'Completes a past confirmed hold; the requester branch is personal, office/chair is the live seat in the booking org (0075).';

-- =============================================================================
--  11. GRANTS (replace keeps the existing ACL; restated so a manual psql
--          apply ends in the same state the policies assume)
-- =============================================================================

revoke all on function public.assign_ta_guide(uuid, uuid, text) from public, anon;
revoke all on function public.leave_balance_for(uuid, text) from public, anon;
revoke all on function public.leave_applicant_is_faculty(uuid) from public, anon;
revoke all on function public.leave_faculty_ids(uuid[]) from public, anon;
revoke all on function public.dashboard_summary(uuid) from public, anon;
revoke all on function app.create_meeting(text, text, timestamptz, timestamptz, uuid, text, uuid[]) from public, anon;
revoke all on function app.update_meeting(uuid, text, text, timestamptz, timestamptz, uuid, text, uuid[]) from public, anon;
revoke all on function app.cancel_meeting(uuid) from public, anon;
revoke all on function app.complete_meeting(uuid) from public, anon;
revoke all on function app.complete_booking(uuid) from public, anon;

grant execute on function public.assign_ta_guide(uuid, uuid, text) to authenticated, service_role;
grant execute on function public.leave_balance_for(uuid, text) to authenticated, service_role;
grant execute on function public.leave_applicant_is_faculty(uuid) to authenticated, service_role;
grant execute on function public.leave_faculty_ids(uuid[]) to authenticated, service_role;
grant execute on function public.dashboard_summary(uuid) to authenticated, service_role;
grant execute on function app.create_meeting(text, text, timestamptz, timestamptz, uuid, text, uuid[]) to authenticated, service_role;
grant execute on function app.update_meeting(uuid, text, text, timestamptz, timestamptz, uuid, text, uuid[]) to authenticated, service_role;
grant execute on function app.cancel_meeting(uuid) to authenticated, service_role;
grant execute on function app.complete_meeting(uuid) to authenticated, service_role;
grant execute on function app.complete_booking(uuid) to authenticated, service_role;

-- =============================================================================
--  12. SELF-CHECK — no app-layer entry point keeps the global office/chair gate
-- =============================================================================
do $$
declare
  v_bad text;
begin
  select string_agg(n.nspname || '.' || p.proname, ', ' order by n.nspname, p.proname)
    into v_bad
  from pg_proc p
  join pg_namespace n on n.oid = p.pronamespace
  where (n.nspname, p.proname) in (
    ('public', 'assign_ta_guide'),
    ('public', 'leave_balance_for'),
    ('public', 'leave_applicant_is_faculty'),
    ('public', 'leave_faculty_ids'),
    ('public', 'dashboard_summary'),
    ('app', 'create_meeting'),
    ('app', 'update_meeting'),
    ('app', 'cancel_meeting'),
    ('app', 'complete_meeting'),
    ('app', 'complete_booking')
  )
  and (
    pg_get_functiondef(p.oid) ~ 'has_role\(''(office|chair)''\)'
    or pg_get_functiondef(p.oid) ~ 'has_any\(array\[[^]]*''(office|chair)'''
  );

  if v_bad is not null then
    raise exception '0075: global office/chair gate still present in: %', v_bad
      using errcode = '42501';
  end if;
end;
$$;

-- =============================================================================
--  13. END OF 0075_app_layer_seat_authority.sql
-- =============================================================================
