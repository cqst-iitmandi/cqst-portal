-- Mark a credential set that is temporary and will be removed later (shown
-- with a crossed temporary badge in the portal).
alter table public.resource_credentials
  add column if not exists temporary boolean not null default false;

comment on column public.resource_credentials.temporary is
  'Temporary credential published for a short transition; the UI marks it with a temporary badge.';
