-- =============================================================================
--  CQST Portal - 0020_booking_policy_alignment.sql
--
--  Matches the database to the booking rules:
--   - staff (prof/office/chair/super) create a booking already confirmed
--   - the chair may also decide a requested booking
--  The guide path is covered by 0018.
-- =============================================================================

drop policy if exists hall_bookings_insert on public.hall_bookings;

create policy hall_bookings_insert on public.hall_bookings
  for insert to authenticated
  with check (
    app.is_member()
    and requested_by = auth.uid()
    and (
      status = 'requested'
      or (
        status = 'confirmed'
        and decided_by = auth.uid()
        and app.has_any(array['prof', 'chair', 'office', 'super_admin'])
      )
    )
  );

drop policy if exists hall_bookings_update_office on public.hall_bookings;

create policy hall_bookings_update_office on public.hall_bookings
  for update to authenticated
  using (
    app.is_member()
    and app.has_any(array['office', 'chair', 'super_admin'])
  )
  with check (
    app.is_member()
    and app.has_any(array['office', 'chair', 'super_admin'])
  );
