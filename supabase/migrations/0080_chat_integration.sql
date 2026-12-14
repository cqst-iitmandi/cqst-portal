-- =============================================================================
--  CQST Portal - 0080_chat_integration.sql
--
--  Two integration gaps found after 0078 landed.
--
--  1. The nav badge calls `supabase.rpc('chat_unread_count', ...)`, which reaches
--     PostgREST. PostgREST exposes only `public`/`graphql_public`, while 0078
--     created `app.chat_unread_count`, so every call answered
--     `PGRST202` and the badge read `null`. This adds the thin public wrapper
--     (same parameter name, same return type) and keeps the authority checks in
--     the `app` implementation.
--
--  2. "Exactly one conversation per member set" was app-level only. This adds
--     `chat_channels.dm_key`, a canonical `dm:<sorted member ids>` computed by a
--     trigger on `chat_channel_members` (AFTER INSERT/DELETE) and a partial
--     unique index. The action may still reconcile by selecting the oldest; a
--     race that completes two identical member sets raises `23505` on the
--     loser instead of creating a second conversation.
--
--  Forward-only and idempotent. Standard/private channels are never given a key.
-- =============================================================================

set search_path = public, extensions, pg_temp;

-- =============================================================================
--  1. POSTGREST-FACING UNREAD COUNT
-- =============================================================================
-- `app` is deliberately not in `[api].schemas` (supabase/config.toml), so the
-- helper is unreachable from the client. This wrapper is the only public surface
-- and carries no logic of its own: the caller's own read state and channel
-- visibility stay the database's decision inside `app.chat_unread_count`.
create or replace function public.chat_unread_count(p_channel uuid)
returns integer
language sql
stable
security definer
set search_path = public, app, extensions, pg_temp
as $$
  select app.chat_unread_count(p_channel);
$$;

comment on function public.chat_unread_count(uuid) is
  'PostgREST-facing wrapper for app.chat_unread_count (0080).';

revoke all on function public.chat_unread_count(uuid) from public, anon;
grant execute on function public.chat_unread_count(uuid) to authenticated, service_role;

-- =============================================================================
--  2. ONE DM PER MEMBER SET
-- =============================================================================
alter table public.chat_channels add column if not exists dm_key text;

-- Only a direct conversation may carry a key. The column is trigger-managed:
-- the guard below overwrites whatever an insert or update supplies, so a client
-- cannot forge identity and collide on purpose.
alter table public.chat_channels drop constraint if exists chat_channels_dm_key_check;
alter table public.chat_channels
  add constraint chat_channels_dm_key_check
  check (dm_key is null or kind in ('dm', 'group_dm'));

-- The canonical key: `dm:` + every member id in text order, comma-joined. NULL
-- for a non-DM channel and for a DM with no members yet (a key-less DM cannot
-- collide with another empty one).
create or replace function app.chat_dm_key(p_channel uuid)
returns text
language sql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
  select case
    when c.kind not in ('dm', 'group_dm') then null
    else (
      select case
        when count(*) = 0 then null
        else 'dm:' || string_agg(m.user_id::text, ',' order by m.user_id::text)
      end
      from public.chat_channel_members m
      where m.channel_id = c.id
    )
  end
  from public.chat_channels c
  where c.id = p_channel;
$$;

comment on function app.chat_dm_key(uuid) is
  'Canonical dm:<sorted member ids> for a direct conversation, NULL otherwise (0080).';

-- Before INSERT there is no member row to read, and a new conversation always
-- starts key-less. Before UPDATE the set is whatever the triggering statement
-- left behind, so this also repairs a forged value.
create or replace function app.guard_chat_dm_key()
returns trigger
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
begin
  if tg_op = 'INSERT' then
    new.dm_key := null;
    return new;
  end if;

  new.dm_key := app.chat_dm_key(new.id);
  return new;
end;
$$;

drop trigger if exists trg_chat_channels_dm_key on public.chat_channels;
create trigger trg_chat_channels_dm_key
  before insert or update on public.chat_channels
  for each row execute function app.guard_chat_dm_key();

-- A membership change re-derives the key. The channel UPDATE fires the guard
-- above, and the unique index turns a completed duplicate set into 23505.
create or replace function app.chat_dm_key_sync()
returns trigger
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_channel uuid;
  v_key     text;
begin
  v_channel := case tg_op when 'DELETE' then old.channel_id else new.channel_id end;
  v_key := app.chat_dm_key(v_channel);

  update public.chat_channels
     set dm_key = v_key
   where id = v_channel
     and dm_key is distinct from v_key;

  return case tg_op when 'DELETE' then old else new end;
end;
$$;

drop trigger if exists trg_chat_channel_members_dm_key on public.chat_channel_members;
create trigger trg_chat_channel_members_dm_key
  after insert or delete on public.chat_channel_members
  for each row execute function app.chat_dm_key_sync();

-- Backfill before the unique index exists. Only the oldest channel of each
-- member set takes the key: a pre-existing duplicate (created before this
-- migration) stays key-less rather than making the migration fail on a real
-- database. The guard recomputes the same value for the row it does touch, so
-- the statement is safe to re-run.
with member_sets as (
  select
    c.id,
    c.created_at,
    'dm:' || string_agg(m.user_id::text, ',' order by m.user_id::text) as key
  from public.chat_channels c
  join public.chat_channel_members m on m.channel_id = c.id
  where c.kind in ('dm', 'group_dm')
  group by c.id, c.created_at
),
ranked as (
  select
    id,
    key,
    row_number() over (partition by key order by created_at asc, id asc) as rn
  from member_sets
)
update public.chat_channels c
   set dm_key = r.key
  from ranked r
 where c.id = r.id
   and r.rn = 1
   and c.dm_key is distinct from r.key;

create unique index if not exists chat_channels_dm_key_unique_idx
  on public.chat_channels (dm_key)
  where dm_key is not null;

comment on column public.chat_channels.dm_key is
  'Canonical DM member-set key (dm:<sorted user ids>); NULL for team channels. Unique when present (0080).';

-- =============================================================================
--  3. END OF 0080_chat_integration.sql
-- =============================================================================
