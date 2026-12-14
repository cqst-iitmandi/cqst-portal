-- Allow the office to shorten an approved/active leave when a person returns
-- early. Extending or moving the start remains forbidden; the balance trigger
-- then credits the unused days.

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
     and (
       new.starts_on <> old.starts_on
       or new.ends_on > old.ends_on
       or new.half_day_start <> old.half_day_start
       or new.half_day_end <> old.half_day_end
     ) then
    raise exception 'Approved leave may only be shortened by the office'
      using errcode = '23514';
  end if;

  if new.starts_on = new.ends_on and (new.half_day_start or new.half_day_end) then
    v_days := 0.5;
  else
    v_days := (new.ends_on - new.starts_on + 1)
              - (case when new.half_day_start then 0.5 else 0 end)
              - (case when new.half_day_end then 0.5 else 0 end);
  end if;

  if coalesce(new.office_exempt_weekends, false) then
    v_exempt := least(coalesce(new.exempt_days, 0), greatest(v_days - 0.5, 0));
    v_days := v_days - v_exempt;
  end if;

  new.total_days := v_days;
  new.academic_year := app.academic_year_for(new.starts_on);
  return new;
end;
$$;
