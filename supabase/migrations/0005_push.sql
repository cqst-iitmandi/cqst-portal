-- =============================================================================
--  CQST Portal - 0005_push.sql
--  Web push subscriptions (PWA notifications).
-- =============================================================================

create table if not exists public.push_subscriptions (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references public.profiles (id) on delete cascade,
  endpoint    text not null unique,
  p256dh      text not null,
  auth        text not null,
  user_agent  text,
  created_at  timestamptz not null default now(),
  last_seen_at timestamptz not null default now()
);

create index if not exists push_subscriptions_user_idx
  on public.push_subscriptions (user_id);

alter table public.push_subscriptions enable row level security;
alter table public.push_subscriptions force row level security;

-- A user manages only their own device subscriptions.
create policy push_select_own on public.push_subscriptions
  for select to authenticated
  using (user_id = auth.uid());

create policy push_insert_own on public.push_subscriptions
  for insert to authenticated
  with check (user_id = auth.uid());

create policy push_update_own on public.push_subscriptions
  for update to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

create policy push_delete_own on public.push_subscriptions
  for delete to authenticated
  using (user_id = auth.uid());

-- Privileged roles may inspect subscriptions for support, never the keys.
create policy push_select_admin on public.push_subscriptions
  for select to authenticated
  using (app.has_any(array['super_admin', 'office']));

comment on table public.push_subscriptions is
  'One row per browser/device. Endpoint is unique so re-subscribing updates in place.';
