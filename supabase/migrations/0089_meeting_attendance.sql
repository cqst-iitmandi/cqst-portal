-- =============================================================================
--  CQST Portal - 0089_meeting_attendance.sql
--  QR-driven meeting attendance: per-invitee QR tokens, attendance timestamps
--  and an optional scanner assigned by the organiser.
-- =============================================================================

set search_path = public, extensions, pg_temp;

alter table public.meetings
  add column if not exists scanner_id uuid references public.profiles (id) on delete set null;

comment on column public.meetings.scanner_id is
  'Member assigned by the organiser to scan attendee QR codes during the meeting.';

alter table public.meeting_invitees
  add column if not exists qr_token text,
  add column if not exists attended_at timestamptz,
  add column if not exists attended_by uuid references public.profiles (id) on delete set null;

update public.meeting_invitees
   set qr_token = replace(gen_random_uuid()::text, '-', '')
 where qr_token is null;

alter table public.meeting_invitees
  alter column qr_token set default replace(gen_random_uuid()::text, '-', ''),
  alter column qr_token set not null;

create unique index if not exists meeting_invitees_qr_token_idx
  on public.meeting_invitees (qr_token);

comment on column public.meeting_invitees.qr_token is
  'Secret attendance token shown as a QR code in the meeting invite and on the invitee page.';

comment on column public.meeting_invitees.attended_at is
  'When the organiser or assigned scanner marked this invitee present.';

comment on column public.meeting_invitees.attended_by is
  'The organiser/scanner who marked this invitee present.';

create index if not exists meeting_invitees_attended_idx
  on public.meeting_invitees (meeting_id)
  where attended_at is not null;

-- The organiser may assign another member (often a student at the door) as
-- scanner. That member needs to see the meeting and its invitee list/tokens
-- while scanning, without gaining organiser edit rights.
create or replace function app.is_meeting_scanner(p_meeting uuid)
returns boolean
language sql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
  select exists (
    select 1
    from public.meetings m
    where m.id = p_meeting
      and m.scanner_id = auth.uid()
  );
$$;

revoke all on function app.is_meeting_scanner(uuid) from public, anon;
grant execute on function app.is_meeting_scanner(uuid) to authenticated, service_role;

create or replace function app.can_view_meeting(p_meeting uuid)
returns boolean
language sql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
  select app.can_access_portal()
     and exists (
       select 1
       from public.meetings m
       where m.id = p_meeting
         and (
           m.called_by = auth.uid()
           or m.scanner_id = auth.uid()
           or app.has_role('super_admin')
           or app.is_org_office(m.org_id)
           or app.is_org_chair(m.org_id)
           or exists (
             select 1
             from public.meeting_invitees mi
             where mi.meeting_id = m.id and mi.user_id = auth.uid()
           )
         )
     );
$$;

drop policy if exists meeting_invitees_read on public.meeting_invitees;
create policy meeting_invitees_read on public.meeting_invitees
  for select to authenticated
  using (
    app.can_access_portal()
    and (
      user_id = auth.uid()
      or app.can_manage_meeting(meeting_id)
      or app.is_meeting_scanner(meeting_id)
    )
  );
