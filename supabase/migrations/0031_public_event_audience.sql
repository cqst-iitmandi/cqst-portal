-- ============================================================================
--  CQST Portal - 0031_public_event_audience.sql
--
--  The public event page and QR opt-in were built, but `events.audience` only
--  allowed all|role|advisor_group|project|list, so no event could ever be
--  published as `public` and the page always 404'd. This adds the value and
--  tightens the policy so only chair/office/super_admin can publish a
--  world-readable event.
-- ============================================================================

alter table public.events drop constraint if exists events_audience;
alter table public.events
  add constraint events_audience
  check (audience in ('all', 'role', 'advisor_group', 'project', 'list', 'public'));

drop policy if exists events_insert on public.events;
create policy events_insert on public.events
  for insert to authenticated
  with check (
    app.is_member()
    and created_by = auth.uid()
    and app.has_any(array['chair', 'prof', 'office', 'super_admin'])
    and (
      status <> 'published'
      or audience not in ('all', 'public')
      or app.has_any(array['chair', 'office', 'super_admin'])
    )
  );

drop policy if exists events_update on public.events;
create policy events_update on public.events
  for update to authenticated
  using (
    app.is_member()
    and (created_by = auth.uid() or app.has_any(array['chair', 'office', 'super_admin']))
  )
  with check (
    app.is_member()
    and app.can_manage_event(id)
    and (
      status <> 'published'
      or audience not in ('all', 'public')
      or app.has_any(array['chair', 'office', 'super_admin'])
    )
  );
