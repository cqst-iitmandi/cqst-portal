-- ============================================================================
--  CQST Portal - 0028_insert_returning_policies.sql
--
--  `INSERT ... RETURNING` applies the SELECT policy to the new row. Several
--  SELECT policies delegated entirely to a security-definer helper that reads
--  the same table, and that helper cannot see a row created by the current
--  command. Every `.insert().select('id')` on those tables therefore failed
--  with "new row violates row-level security policy" even though the caller
--  was allowed to create it.
--
--  Each policy now short-circuits on the row's own owner column, which is
--  present in the new tuple, before falling back to the helper.
-- ============================================================================

drop policy if exists announcements_select on public.announcements;
create policy announcements_select on public.announcements
  for select to authenticated
  using (created_by = auth.uid() or app.can_view_announcement(id));

drop policy if exists events_select on public.events;
create policy events_select on public.events
  for select to authenticated
  using (created_by = auth.uid() or app.can_view_event(id));

drop policy if exists projects_select on public.projects;
create policy projects_select on public.projects
  for select to authenticated
  using (pi_id = auth.uid() or app.can_view_project(id));

drop policy if exists meetings_read on public.meetings;
create policy meetings_read on public.meetings
  for select to authenticated
  using (called_by = auth.uid() or app.can_view_meeting(id));

drop policy if exists chat_channels_select on public.chat_channels;
create policy chat_channels_select on public.chat_channels
  for select to authenticated
  using (created_by = auth.uid() or app.can_view_chat_channel(id));

drop policy if exists chat_messages_select on public.chat_messages;
create policy chat_messages_select on public.chat_messages
  for select to authenticated
  using (sender_id = auth.uid() or app.can_view_chat_channel(channel_id));

drop policy if exists invitations_select on public.invitations;
create policy invitations_select on public.invitations
  for select to authenticated
  using (
    app.can_access_portal()
    and (
      invited_by = auth.uid()
      or app.has_any(array['office', 'chair', 'super_admin'])
      or email::text = app.my_email()
    )
  );

drop policy if exists conference_requests_select on public.conference_requests;
create policy conference_requests_select on public.conference_requests
  for select to authenticated
  using (applicant_id = auth.uid() or app.can_view_conference(id));

-- Restore the insert rule (the audit probe temporarily replaced it while
-- isolating the RETURNING behaviour).
drop policy if exists meetings_insert on public.meetings;
create policy meetings_insert on public.meetings
  for insert to authenticated
  with check (
    app.is_member()
    and called_by = auth.uid()
    and app.has_any(array['prof', 'chair', 'office', 'super_admin'])
  );
