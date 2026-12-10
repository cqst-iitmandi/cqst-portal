-- =============================================================================
--  CQST Portal - 0018_booking_advisor_approval.sql
--
--  A scholar's hall booking needs the office OR the scholar's guide to confirm
--  it, whichever acts first. The existing policies allowed only staff, so the
--  guide path could not work.
-- =============================================================================

drop policy if exists hall_bookings_update_advisor on public.hall_bookings;

create policy hall_bookings_update_advisor on public.hall_bookings
  for update to authenticated
  using (
    status = 'requested'
    and exists (
      select 1
      from public.advisor_assignments aa
      where aa.student_id = hall_bookings.requested_by
        and aa.advisor_id = auth.uid()
        and aa.status = 'accepted'
        and aa.effective_to is null
    )
  )
  with check (status in ('requested', 'confirmed', 'rejected'));

-- Postdoctoral fellows are scholars for the purposes of leave and claims.
insert into public.roles (key, label, rank, description, is_system)
values (
  'postdoc',
  'Postdoctoral Fellow',
  20,
  'Postdoctoral researcher; scholar-level access for leave, claims and bookings',
  true
)
on conflict (key) do nothing;
