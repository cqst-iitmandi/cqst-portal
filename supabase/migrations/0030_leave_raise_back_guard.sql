-- ============================================================================
--  CQST Portal - 0030_leave_raise_back_guard.sql
--
--  The office may return an approved leave request (with a strong reason) so it
--  can be corrected. The update policy already allowed it, but the guard
--  function rejected every `approved -> returned` transition, so the office
--  button always failed with 42501. Only office and super_admin may do this,
--  and only from `approved`; active/completed records stay frozen.
-- ============================================================================

create or replace function app.guard_leave_request_update()
returns trigger
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  v_office_raise_back boolean := false;
begin
  if v_uid is null then
    return new;
  end if;

  if old.status in ('completed', 'rejected', 'withdrawn', 'cancelled') then
    if new.status <> old.status then
      raise exception 'Closed leave requests cannot change status' using errcode = '42501';
    end if;
  end if;

  v_office_raise_back :=
    old.status = 'approved'
    and new.status = 'returned'
    and app.has_any(array['office', 'super_admin']);

  if old.status in ('approved', 'active', 'completed', 'rejected', 'withdrawn', 'cancelled')
     and new.status in ('draft', 'submitted', 'advisor_review', 'chair_review', 'returned')
     and not v_office_raise_back then
    raise exception 'Leave requests cannot return to pending or draft states once decided'
      using errcode = '42501';
  end if;

  if old.status = 'advisor_review'
     and v_uid = old.applicant_id
     and not app.can_approve_leave(old.id)
     and not app.has_role('super_admin') then
    if new.status <> 'withdrawn' or new.current_stage <> 0 then
      raise exception 'Applicants may only withdraw a request under advisor review'
        using errcode = '42501';
    end if;
    if new.starts_on <> old.starts_on
       or new.ends_on <> old.ends_on
       or new.half_day_start <> old.half_day_start
       or new.half_day_end <> old.half_day_end
       or new.leave_type <> old.leave_type
       or new.reason <> old.reason
       or new.raised_by <> old.raised_by
       or new.on_behalf_of <> old.on_behalf_of
       or new.applicant_id <> old.applicant_id then
      raise exception 'Leave request details cannot be edited while under review'
        using errcode = '42501';
    end if;
  end if;

  if old.status = 'advisor_review'
     and new.status = 'approved'
     and not app.has_any(array['chair', 'super_admin']) then
    raise exception 'Stage 1 approvers cannot directly mark a request approved'
      using errcode = '42501';
  end if;

  if v_uid <> old.applicant_id and not app.has_role('super_admin') then
    if new.applicant_id <> old.applicant_id
       or new.raised_by <> old.raised_by
       or new.on_behalf_of <> old.on_behalf_of
       or new.starts_on <> old.starts_on
       or new.ends_on <> old.ends_on
       or new.half_day_start <> old.half_day_start
       or new.half_day_end <> old.half_day_end
       or new.leave_type <> old.leave_type
       or new.reason <> old.reason then
      raise exception 'Approvers cannot alter the applicant''s leave request terms'
        using errcode = '42501';
    end if;
  end if;

  return new;
end;
$$;
