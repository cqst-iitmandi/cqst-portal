-- Office requests are merged into tickets. A ticket now carries the queue that
-- owns it: office for facilities/procurement/complaints, resources_manager for
-- IT/server/HPC work.

alter table public.tickets
  drop constraint if exists tickets_category_check;
alter table public.tickets
  add constraint tickets_category_check
  check (category in (
    'complaint', 'improvement', 'maintenance', 'it_support', 'other',
    'arrangement', 'procurement'
  ));

alter table public.tickets
  add column if not exists routed_role text not null default 'office'
  check (routed_role in ('office', 'resources_manager'));

update public.tickets
   set routed_role = case
     when category in ('it_support', 'maintenance') then 'resources_manager'
     else 'office'
   end
 where routed_role is null or routed_role = 'office';

create index if not exists tickets_routed_role_idx
  on public.tickets (routed_role, status, created_at desc);
