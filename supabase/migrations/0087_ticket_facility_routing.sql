-- Facility / maintenance tickets are office work. Migration 0085 routed them
-- to the resources manager alongside IT/server/HPC; correct the existing rows
-- and leave the default for new facility tickets to the app (office).

update public.tickets
set routed_role = 'office'
where category = 'maintenance'
  and routed_role = 'resources_manager';

comment on column public.tickets.routed_role is
  'Queue that owns the ticket: resources_manager for IT/server/HPC, office for every other category.';
