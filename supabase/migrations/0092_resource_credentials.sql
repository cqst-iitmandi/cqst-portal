-- Role-scoped access credentials for shared resources.
--
-- A resource can publish one or more credential sets (for example the faculty
-- HPC account and the student HPC account on the same workstation). Each set
-- carries the roles that may see it; an empty roles array means every member
-- who can already see the resource. Username and password are encrypted in the
-- application layer with the field-encryption key before they reach Postgres.
-- Visibility is enforced by RLS on this table, not only in the page.

create table if not exists public.resource_credentials (
  id uuid primary key default gen_random_uuid(),
  resource_id uuid not null references public.resources (id) on delete cascade,
  org_id uuid references public.org_units (id),
  label text not null,
  allowed_roles text[] not null default '{}',
  username_enc text,
  password_enc text,
  host text,
  port integer,
  notes text,
  created_by uuid references public.profiles (id) on delete set null,
  created_at timestamp with time zone not null default now(),
  updated_at timestamp with time zone not null default now(),
  constraint resource_credentials_port_check
    check (port is null or (port >= 1 and port <= 65535)),
  constraint resource_credentials_label_check
    check (length(trim(label)) >= 2 and length(label) <= 120)
);

create index if not exists resource_credentials_resource_idx
  on public.resource_credentials (resource_id);

alter table public.resource_credentials enable row level security;
alter table public.resource_credentials force row level security;

grant select, insert, update, delete on public.resource_credentials to authenticated;
grant all on public.resource_credentials to service_role;

drop policy if exists resource_credentials_read on public.resource_credentials;
create policy resource_credentials_read on public.resource_credentials
  for select to authenticated
  using (
    app.can_access_portal()
    and exists (
      select 1
      from public.resources r
      where r.id = resource_credentials.resource_id
        and r.active
        and app.is_org_member(r.org_id)
        and (
          app.has_role('resources_manager')
          or app.has_role('super_admin')
          or app.is_org_chair(r.org_id)
          or r.access_scope = 'common'
          or (
            r.access_scope = 'role_based'
            and app.has_any(r.allowed_roles)
          )
          or (
            r.access_scope = 'user_specific'
            and auth.uid() = any (r.allowed_user_ids)
          )
        )
    )
    and (
      cardinality(allowed_roles) = 0
      or app.has_any(allowed_roles)
      or app.has_role('resources_manager')
      or app.has_role('super_admin')
      or app.is_org_chair(org_id)
    )
  );

drop policy if exists resource_credentials_write on public.resource_credentials;
create policy resource_credentials_write on public.resource_credentials
  for all to authenticated
  using (
    app.is_member()
    and app.is_org_member(org_id)
    and org_id is not distinct from app.active_org_id()
    and (
      app.has_role('resources_manager')
      or app.has_role('super_admin')
      or app.is_org_chair(org_id)
    )
  )
  with check (
    app.is_member()
    and app.is_org_member(org_id)
    and org_id is not distinct from app.active_org_id()
    and (
      app.has_role('resources_manager')
      or app.has_role('super_admin')
      or app.is_org_chair(org_id)
    )
  );

comment on table public.resource_credentials is
  'Role-scoped access credentials for a resource; username/password are application-encrypted.';
