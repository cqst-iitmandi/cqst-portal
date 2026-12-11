-- ============================================================================
--  CQST Portal - 0027_audit_fixes.sql
--
--  Fixes found by the post-feature audit:
--   1. Weekend/holiday exemption was recorded but the day trigger overwrote
--      `total_days`, so the quota never actually shrank.
--   2. `transfer_chair()` could never succeed for a professor, because the
--      target's `prof` role was still present when `chair` was inserted.
--   3. `meetings` <-> `meeting_invitees` policies referenced each other and
--      raised "infinite recursion detected in policy" for every invitee.
--   4. The multi-branch invitation policy could deny a legitimate professor
--      invite; the rule now lives in one auditable security-definer function.
--   5. Chat channels were readable by every member of the centre, including
--      direct and support channels. Membership scoping is added with the
--      creator auto-enrolled and group channels following the research group.
-- ============================================================================

-- ── 1. Leave days honour an accepted weekend/holiday exemption ──────────────
create or replace function app.compute_leave_days()
returns trigger
language plpgsql
set search_path = public, extensions, pg_temp
as $$
declare
  v_days    numeric(6, 2);
  v_exempt  numeric(6, 2) := 0;
begin
  if tg_op = 'UPDATE'
     and old.status in ('approved', 'active', 'completed')
     and (new.starts_on <> old.starts_on
          or new.ends_on <> old.ends_on
          or new.half_day_start <> old.half_day_start
          or new.half_day_end <> old.half_day_end) then
    raise exception 'Leave dates are frozen once approved; cancel and raise a new request'
      using errcode = '23514';
  end if;

  if new.starts_on = new.ends_on and (new.half_day_start or new.half_day_end) then
    v_days := 0.5;
  else
    v_days := (new.ends_on - new.starts_on + 1)
              - (case when new.half_day_start then 0.5 else 0 end)
              - (case when new.half_day_end then 0.5 else 0 end);
  end if;

  -- Office acceptance of a weekend / academic-holiday bridge excludes those
  -- days from the chargeable total. Never below half a day, and only when the
  -- office actually accepted the exemption.
  if coalesce(new.office_exempt_weekends, false) then
    v_exempt := least(coalesce(new.exempt_days, 0), greatest(v_days - 0.5, 0));
    v_days := v_days - v_exempt;
  end if;

  new.total_days := v_days;
  new.academic_year := app.academic_year_for(new.starts_on);
  return new;
end;
$$;

-- ── 2. Chair transfer works for a professor ────────────────────────────────
create or replace function public.transfer_chair(p_target uuid, p_reason text)
returns void
language plpgsql
volatile
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_uid         uuid := auth.uid();
  v_reason      text := btrim(coalesce(p_reason, ''));
  v_target_stat public.profile_status;
  v_outgoing    uuid[];
  v_out_id      uuid;
  v_actor_role  text;
begin
  if v_uid is null then
    raise exception 'Not authenticated' using errcode = '28000';
  end if;

  if not (app.is_member() and app.has_any(array['office', 'super_admin'])) then
    raise exception 'Forbidden' using errcode = '42501';
  end if;

  if p_target is null or p_target = v_uid then
    raise exception 'Cannot transfer the chair role to yourself' using errcode = '22023';
  end if;

  if char_length(v_reason) < 5 then
    raise exception 'Reason must be at least 5 characters' using errcode = '22023';
  end if;

  select p.status into v_target_stat
    from public.profiles p
   where p.id = p_target;

  if not found or v_target_stat <> 'active' then
    raise exception 'Target account must be active' using errcode = '22023';
  end if;

  if exists (
    select 1
    from public.user_roles ur
    where ur.user_id = p_target
      and ur.role_key in ('chair', 'super_admin')
      and (ur.expires_at is null or ur.expires_at > now())
  ) then
    raise exception 'Target already holds chair or super_admin' using errcode = '22023';
  end if;

  select coalesce(array_agg(distinct ur.user_id), '{}'::uuid[])
    into v_outgoing
    from public.user_roles ur
   where ur.role_key = 'chair'
     and (ur.expires_at is null or ur.expires_at > now());

  delete from public.user_roles
   where role_key = 'chair';

  -- The outgoing chair returns to the professor rank they held before.
  foreach v_out_id in array v_outgoing loop
    insert into public.user_roles (user_id, role_key, scope, granted_by)
    values (v_out_id, 'prof', '{}'::jsonb, v_uid)
    on conflict (user_id, role_key, coalesce(scope, '{}'::jsonb)) do update
      set expires_at = null;
  end loop;

  -- A chairperson is never also a professor (0021), so the target's professor
  -- grant is removed in the same transaction that grants chair.
  delete from public.user_roles
   where user_id = p_target and role_key = 'prof';

  insert into public.user_roles (user_id, role_key, scope, granted_by)
  values (p_target, 'chair', '{}'::jsonb, v_uid)
  on conflict (user_id, role_key, coalesce(scope, '{}'::jsonb)) do update
    set expires_at = null,
        granted_by = excluded.granted_by,
        granted_at = now();

  v_actor_role := case when app.has_role('super_admin') then 'super_admin' else 'office' end;

  insert into public.audit_log (
    actor_id,
    actor_role,
    action,
    entity_type,
    entity_id,
    before,
    after
  ) values (
    v_uid,
    v_actor_role,
    'chair.transfer',
    'user',
    p_target::text,
    jsonb_build_object('chair_holders', v_outgoing),
    jsonb_build_object(
      'chair_holders', array[p_target],
      'outgoing_chair_ids', v_outgoing,
      'incoming_chair_id', p_target,
      'reason', v_reason
    )
  );
end;
$$;

-- ── 3. Meeting visibility helpers break the policy recursion ────────────────
create or replace function app.can_view_meeting(p_meeting uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select app.can_access_portal()
     and exists (
       select 1
       from public.meetings m
       where m.id = p_meeting
         and (
           m.called_by = auth.uid()
           or app.has_any(array['office', 'chair', 'super_admin'])
           or exists (
             select 1
             from public.meeting_invitees mi
             where mi.meeting_id = m.id and mi.user_id = auth.uid()
           )
         )
     );
$$;

create or replace function app.can_manage_meeting(p_meeting uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select app.is_member()
     and exists (
       select 1
       from public.meetings m
       where m.id = p_meeting
         and (
           m.called_by = auth.uid()
           or app.has_any(array['office', 'chair', 'super_admin'])
         )
     );
$$;

create or replace function app.meeting_is_scheduled(p_meeting uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1 from public.meetings m
    where m.id = p_meeting and m.status = 'scheduled'
  );
$$;

drop policy if exists meetings_read on public.meetings;
create policy meetings_read on public.meetings
  for select to authenticated
  using (app.can_view_meeting(id));

drop policy if exists meeting_invitees_read on public.meeting_invitees;
create policy meeting_invitees_read on public.meeting_invitees
  for select to authenticated
  using (
    app.can_access_portal()
    and (user_id = auth.uid() or app.can_manage_meeting(meeting_id))
  );

drop policy if exists meeting_invitees_insert on public.meeting_invitees;
create policy meeting_invitees_insert on public.meeting_invitees
  for insert to authenticated
  with check (app.can_manage_meeting(meeting_id));

drop policy if exists meeting_invitees_respond on public.meeting_invitees;
create policy meeting_invitees_respond on public.meeting_invitees
  for update to authenticated
  using (
    app.is_member()
    and user_id = auth.uid()
    and app.meeting_is_scheduled(meeting_id)
  )
  with check (
    app.is_member()
    and user_id = auth.uid()
    and app.meeting_is_scheduled(meeting_id)
  );

-- ── 4. Invitation rule in one auditable function ───────────────────────────
create or replace function app.can_invite_role(p_role text)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select app.has_role('super_admin')
      or (app.has_role('office') and p_role <> 'super_admin')
      or (app.has_role('chair') and p_role not in ('super_admin', 'chair'))
      or (app.has_role('prof') and p_role = 'project_staff');
$$;

drop policy if exists invitations_insert on public.invitations;
create policy invitations_insert on public.invitations
  for insert to authenticated
  with check (
    app.is_member()
    and invited_by = auth.uid()
    and app.can_invite_role(role_key)
  );

drop policy if exists invitations_update on public.invitations;
create policy invitations_update on public.invitations
  for update to authenticated
  using (
    app.is_member()
    and app.can_invite_role(role_key)
    and (invited_by = auth.uid() or app.has_any(array['office', 'chair', 'super_admin']))
  )
  with check (
    app.is_member()
    and app.can_invite_role(role_key)
    and (invited_by = auth.uid() or app.has_any(array['office', 'chair', 'super_admin']))
  );

-- ── 5. Chat membership and visibility ──────────────────────────────────────
create table if not exists public.chat_channel_members (
  id         uuid primary key default gen_random_uuid(),
  channel_id uuid not null references public.chat_channels(id) on delete cascade,
  user_id    uuid not null references public.profiles(id) on delete cascade,
  added_by   uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  unique (channel_id, user_id)
);

create index if not exists chat_channel_members_user_idx
  on public.chat_channel_members (user_id);

alter table public.chat_channel_members enable row level security;
alter table public.chat_channel_members force row level security;

grant select, insert, delete on public.chat_channel_members to authenticated;
grant all on public.chat_channel_members to service_role;

create or replace function app.can_view_chat_channel(p_channel uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select app.can_access_portal()
     and exists (
       select 1
       from public.chat_channels c
       where c.id = p_channel
         and (
           c.created_by = auth.uid()
           or app.has_role('super_admin')
           or exists (
             select 1 from public.chat_channel_members m
             where m.channel_id = c.id and m.user_id = auth.uid()
           )
           or (
             c.group_id is not null
             and (
               exists (
                 select 1 from public.profiles p
                 where p.id = auth.uid() and p.group_id = c.group_id
               )
               or exists (
                 select 1 from public.prof_groups pg
                 where pg.id = c.group_id and pg.advisor_id = auth.uid()
               )
             )
           )
           or (
             c.channel_type = 'support'
             and app.has_any(array['office', 'chair', 'resources_manager', 'super_admin'])
           )
         )
     );
$$;

-- The creator joins the channel automatically.
create or replace function app.chat_creator_membership()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  insert into public.chat_channel_members (channel_id, user_id, added_by)
  values (new.id, new.created_by, new.created_by)
  on conflict (channel_id, user_id) do nothing;
  return new;
end;
$$;

drop trigger if exists trg_chat_channels_creator on public.chat_channels;
create trigger trg_chat_channels_creator
  after insert on public.chat_channels
  for each row execute function app.chat_creator_membership();

drop policy if exists chat_channels_select on public.chat_channels;
create policy chat_channels_select on public.chat_channels
  for select to authenticated
  using (app.can_view_chat_channel(id));

drop policy if exists chat_channels_insert on public.chat_channels;
create policy chat_channels_insert on public.chat_channels
  for insert to authenticated
  with check (app.is_member() and created_by = auth.uid());

drop policy if exists chat_messages_select on public.chat_messages;
create policy chat_messages_select on public.chat_messages
  for select to authenticated
  using (app.can_view_chat_channel(channel_id));

drop policy if exists chat_messages_insert on public.chat_messages;
create policy chat_messages_insert on public.chat_messages
  for insert to authenticated
  with check (
    app.is_member()
    and sender_id = auth.uid()
    and app.can_view_chat_channel(channel_id)
  );

create or replace function app.can_manage_chat_channel(p_channel uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select app.is_member()
     and exists (
       select 1 from public.chat_channels c
       where c.id = p_channel
         and (c.created_by = auth.uid() or app.has_any(array['office', 'chair', 'super_admin']))
     );
$$;

drop policy if exists chat_channel_members_select on public.chat_channel_members;
create policy chat_channel_members_select on public.chat_channel_members
  for select to authenticated
  using (
    user_id = auth.uid()
    or app.can_manage_chat_channel(channel_id)
  );

drop policy if exists chat_channel_members_insert on public.chat_channel_members;
create policy chat_channel_members_insert on public.chat_channel_members
  for insert to authenticated
  with check (
    app.is_member()
    and app.can_manage_chat_channel(channel_id)
  );

drop policy if exists chat_channel_members_delete on public.chat_channel_members;
create policy chat_channel_members_delete on public.chat_channel_members
  for delete to authenticated
  using (
    user_id = auth.uid()
    or app.can_manage_chat_channel(channel_id)
  );
