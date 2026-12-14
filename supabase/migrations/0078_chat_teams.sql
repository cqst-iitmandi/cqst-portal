-- =============================================================================
--  CQST Portal - 0078_chat_teams.sql
--
--  The data plane for the Teams-style in-portal chat (docs/CHAT_TEAMS_REWRITE.md).
--  This migration replaces the WhatsApp-bridge model with teams, channels,
--  threads, reactions, pins, attachments, mentions and read state.
--
--  What changes
--    1. New tables: chat_teams, chat_team_members, chat_reactions, chat_pins,
--       chat_attachments, chat_mentions. Every one is org-scoped (`org_id` +
--       the 0060 restrictive tenant policy), ENABLE + FORCE RLS, explicit grants.
--    2. chat_channels gains team_id, kind, topic, archived_at, last_message_at
--       and a nullable name; `channel_type`, `whatsapp_group_link` and
--       `whatsapp_number` are dropped. chat_channel_members gains role,
--       last_read_at and muted_until. chat_messages gains threading, subject,
--       importance, edit/soft-delete stamps, kind and reply stats; the body cap
--       rises to 8000 characters.
--    3. Backfill: one public "General" team per org (named `CQST` for CQST),
--       every legacy channel attached to it, `channel_type` converted to `kind`,
--       channel creators become channel owners, `last_read_at` starts at
--       `created_at`. No message is deleted.
--    4. Permission helpers in `app`: chat_team_role, can_view_chat_team,
--       can_view_chat_channel, can_manage_chat_channel, can_post_chat_channel,
--       can_view_chat_message, chat_unread_count, chat_channel_from_path. Every
--       helper resolves the org from the channel/team row, never from the
--       caller's active org.
--    5. RLS per the §3 matrix: deny by default, own-row rules, no office/chair
--       blanket access to private conversations, platform super_admin only where
--       the matrix states it. Column-level own-row rules are enforced by guard
--       triggers, because RLS is row-level only.
--    6. Realtime publication membership (idempotent).
--
--  Forward-only and idempotent. No row is deleted; the only destructive step is
--  dropping the three legacy WhatsApp/channel_type columns.
-- =============================================================================

set search_path = public, extensions, pg_temp;

-- =============================================================================
--  1. NEW TABLES
-- =============================================================================
-- Each table carries `org_id` with the 0060 shape: a default from the request
-- context, an FK to org_units, an index, the shared update guard and a
-- RESTRICTIVE tenant policy (§8). A child row is pinned to its parent's org by
-- its permissive policy, so the two can never disagree.

create table if not exists public.chat_teams (
  id          uuid primary key default gen_random_uuid(),
  org_id      uuid not null default coalesce(app.active_org_id(), app.default_org_id())
                references public.org_units (id) on delete restrict,
  name        text not null check (char_length(btrim(name)) between 2 and 120),
  description text check (description is null or char_length(description) <= 1000),
  visibility  text not null default 'public' check (visibility in ('public', 'private')),
  created_by  uuid references public.profiles (id) on delete set null,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  archived_at timestamptz
);

create index if not exists chat_teams_org_idx on public.chat_teams (org_id);
create index if not exists chat_teams_org_visibility_idx
  on public.chat_teams (org_id, visibility)
  where archived_at is null;

create table if not exists public.chat_team_members (
  team_id   uuid not null references public.chat_teams (id) on delete cascade,
  user_id   uuid not null references public.profiles (id) on delete cascade,
  org_id    uuid not null default coalesce(app.active_org_id(), app.default_org_id())
              references public.org_units (id) on delete restrict,
  role      text not null default 'member' check (role in ('owner', 'member')),
  added_by  uuid references public.profiles (id) on delete set null,
  joined_at timestamptz not null default now(),
  primary key (team_id, user_id)
);

create index if not exists chat_team_members_user_idx on public.chat_team_members (user_id);
create index if not exists chat_team_members_org_idx on public.chat_team_members (org_id);

create table if not exists public.chat_reactions (
  id         uuid primary key default gen_random_uuid(),
  message_id uuid not null references public.chat_messages (id) on delete cascade,
  user_id    uuid not null references public.profiles (id) on delete cascade,
  org_id     uuid not null default coalesce(app.active_org_id(), app.default_org_id())
               references public.org_units (id) on delete restrict,
  emoji      text not null check (char_length(emoji) between 1 and 32),
  created_at timestamptz not null default now(),
  unique (message_id, user_id, emoji)
);

create index if not exists chat_reactions_message_idx on public.chat_reactions (message_id);
create index if not exists chat_reactions_user_idx on public.chat_reactions (user_id);
create index if not exists chat_reactions_org_idx on public.chat_reactions (org_id);

create table if not exists public.chat_pins (
  channel_id uuid not null references public.chat_channels (id) on delete cascade,
  message_id uuid not null references public.chat_messages (id) on delete cascade,
  org_id     uuid not null default coalesce(app.active_org_id(), app.default_org_id())
               references public.org_units (id) on delete restrict,
  pinned_by  uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  primary key (channel_id, message_id)
);

create index if not exists chat_pins_message_idx on public.chat_pins (message_id);
create index if not exists chat_pins_org_idx on public.chat_pins (org_id);

create table if not exists public.chat_attachments (
  id           uuid primary key default gen_random_uuid(),
  message_id   uuid not null references public.chat_messages (id) on delete cascade,
  org_id       uuid not null default coalesce(app.active_org_id(), app.default_org_id())
                 references public.org_units (id) on delete restrict,
  storage_path text not null check (char_length(btrim(storage_path)) between 1 and 1024),
  file_name    text not null check (char_length(file_name) between 1 and 255),
  mime_type    text not null check (char_length(mime_type) between 3 and 160),
  size_bytes   bigint not null check (size_bytes >= 0 and size_bytes <= 10485760),
  uploaded_by  uuid not null references public.profiles (id) on delete cascade,
  created_at   timestamptz not null default now()
);

create index if not exists chat_attachments_message_idx on public.chat_attachments (message_id);
create index if not exists chat_attachments_org_idx on public.chat_attachments (org_id);

create table if not exists public.chat_mentions (
  message_id uuid not null references public.chat_messages (id) on delete cascade,
  user_id    uuid not null references public.profiles (id) on delete cascade,
  org_id     uuid not null default coalesce(app.active_org_id(), app.default_org_id())
               references public.org_units (id) on delete restrict,
  created_at timestamptz not null default now(),
  primary key (message_id, user_id)
);

create index if not exists chat_mentions_user_idx on public.chat_mentions (user_id);
create index if not exists chat_mentions_org_idx on public.chat_mentions (org_id);

-- =============================================================================
--  2. chat_channels
-- =============================================================================
alter table public.chat_channels
  add column if not exists team_id         uuid,
  add column if not exists kind            text not null default 'standard',
  add column if not exists topic           text,
  add column if not exists archived_at     timestamptz,
  add column if not exists last_message_at timestamptz;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'chat_channels_team_id_fkey'
      and conrelid = 'public.chat_channels'::regclass
  ) then
    alter table public.chat_channels
      add constraint chat_channels_team_id_fkey
      foreign key (team_id) references public.chat_teams (id) on delete cascade;
  end if;
end $$;

-- A seeded workspace channel exists before any account does, so `created_by` is
-- nullable. A client insert is still pinned to `auth.uid()` by policy.
alter table public.chat_channels alter column created_by drop not null;
alter table public.chat_channels alter column name drop not null;

alter table public.chat_channels drop constraint if exists chat_channels_name_check;
alter table public.chat_channels drop constraint if exists chat_channels_kind_check;
alter table public.chat_channels drop constraint if exists chat_channels_kind_name_check;
alter table public.chat_channels drop constraint if exists chat_channels_topic_check;
alter table public.chat_channels
  add constraint chat_channels_name_check
    check (name is null or char_length(btrim(name)) between 2 and 160),
  add constraint chat_channels_kind_check
    check (kind in ('standard', 'private', 'dm', 'group_dm')),
  add constraint chat_channels_kind_name_check
    check (kind in ('dm', 'group_dm') or name is not null),
  add constraint chat_channels_topic_check
    check (topic is null or char_length(topic) <= 500);

create index if not exists chat_channels_team_kind_archived_idx
  on public.chat_channels (team_id, kind, archived_at);
create index if not exists chat_channels_org_kind_idx
  on public.chat_channels (org_id, kind);
create index if not exists chat_channels_last_message_idx
  on public.chat_channels (last_message_at desc);

-- =============================================================================
--  3. chat_channel_members and chat_messages
-- =============================================================================
alter table public.chat_channel_members
  add column if not exists role         text not null default 'member',
  add column if not exists last_read_at timestamptz,
  add column if not exists muted_until  timestamptz;

alter table public.chat_channel_members drop constraint if exists chat_channel_members_role_check;
alter table public.chat_channel_members
  add constraint chat_channel_members_role_check check (role in ('owner', 'member'));

alter table public.chat_messages
  add column if not exists parent_id     uuid,
  add column if not exists subject       text,
  add column if not exists importance    text not null default 'normal',
  add column if not exists edited_at     timestamptz,
  add column if not exists deleted_at    timestamptz,
  add column if not exists kind          text not null default 'message',
  add column if not exists reply_count   integer not null default 0,
  add column if not exists last_reply_at timestamptz;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'chat_messages_parent_id_fkey'
      and conrelid = 'public.chat_messages'::regclass
  ) then
    alter table public.chat_messages
      add constraint chat_messages_parent_id_fkey
      foreign key (parent_id) references public.chat_messages (id) on delete cascade;
  end if;
end $$;

alter table public.chat_messages drop constraint if exists chat_messages_body_check;
alter table public.chat_messages drop constraint if exists chat_messages_thread_check;
alter table public.chat_messages drop constraint if exists chat_messages_subject_check;
alter table public.chat_messages drop constraint if exists chat_messages_importance_check;
alter table public.chat_messages drop constraint if exists chat_messages_kind_check;
alter table public.chat_messages drop constraint if exists chat_messages_reply_count_check;
alter table public.chat_messages
  add constraint chat_messages_body_check
    check (char_length(btrim(body)) between 1 and 8000),
  add constraint chat_messages_thread_check
    check (parent_id is null or parent_id <> id),
  add constraint chat_messages_subject_check
    check (subject is null or char_length(subject) <= 200),
  add constraint chat_messages_importance_check
    check (importance in ('normal', 'high', 'urgent')),
  add constraint chat_messages_kind_check
    check (kind in ('message', 'system')),
  add constraint chat_messages_reply_count_check
    check (reply_count >= 0);

create index if not exists chat_messages_channel_parent_created_idx
  on public.chat_messages (channel_id, parent_id, created_at);
create index if not exists chat_messages_parent_created_idx
  on public.chat_messages (parent_id, created_at);

-- =============================================================================
--  4. BACKFILL (no message is deleted)
-- =============================================================================
-- 4a. One public "General" team per org. CQST's is named `CQST`, another org's
-- takes its own name. `created_by` is the earliest legacy channel creator, so a
-- real person owns the workspace where one existed.
insert into public.chat_teams (org_id, name, description, visibility, created_by)
select
  o.id,
  case when o.code = 'CQST' then 'CQST' else left(coalesce(nullif(btrim(o.name), ''), o.code), 120) end,
  'Organisation-wide workspace',
  'public',
  (
    select c.created_by
    from public.chat_channels c
    where c.org_id = o.id and c.created_by is not null
    order by c.created_at asc, c.id asc
    limit 1
  )
from public.org_units o
where o.active
  and not exists (
    select 1
    from public.chat_teams t
    where t.org_id = o.id
      and t.name = case
        when o.code = 'CQST' then 'CQST'
        else left(coalesce(nullif(btrim(o.name), ''), o.code), 120)
      end
  );

-- 4b. Every legacy channel joins its org's earliest team.
update public.chat_channels c
set team_id = t.id
from (
  select distinct on (org_id) org_id, id
  from public.chat_teams
  order by org_id, created_at asc, id asc
) t
where c.org_id = t.org_id
  and c.team_id is null;

-- 4c. `channel_type` becomes `kind`. `direct` is a DM, every group/support/
-- WhatsApp-bridge channel is a standard team channel (the bridge columns are
-- dropped, not migrated). The column exists only on the first run.
do $$
begin
  if exists (
    select 1
    from information_schema.columns
    where table_schema = 'public'
      and table_name = 'chat_channels'
      and column_name = 'channel_type'
  ) then
    update public.chat_channels
    set kind = case channel_type
      when 'direct' then 'dm'
      else 'standard'
    end;
  end if;
end $$;

-- 4d. Read state starts at the moment the member joined.
update public.chat_channel_members
set last_read_at = created_at
where last_read_at is null;

alter table public.chat_channel_members alter column last_read_at set default now();

-- 4e. Legacy channel creators become channel owners. §2 keeps DMs ownerless, so
-- a direct conversation stays `member` for everyone.
update public.chat_channel_members m
set role = 'owner'
from public.chat_channels c
where c.id = m.channel_id
  and c.created_by is not null
  and m.user_id = c.created_by
  and c.kind not in ('dm', 'group_dm')
  and m.role <> 'owner';

-- 4f. A backfilled team's creator joins it as owner. A newly created team's owner
-- row is written by the create-team action (the §3 matrix's "creator inserts own
-- owner row"); `chat_channels` has a trigger because its creator row is needed
-- before the first post.
insert into public.chat_team_members (team_id, user_id, org_id, role, added_by, joined_at)
select t.id, t.created_by, t.org_id, 'owner', t.created_by, t.created_at
from public.chat_teams t
where t.created_by is not null
on conflict (team_id, user_id) do nothing;

-- 4g. The legacy WhatsApp / channel_type columns are gone.
alter table public.chat_channels drop column if exists channel_type;
alter table public.chat_channels drop column if exists whatsapp_group_link;
alter table public.chat_channels drop column if exists whatsapp_number;

-- =============================================================================
--  5. PERMISSION HELPERS
-- =============================================================================
-- Every helper is SECURITY DEFINER with a pinned search_path so a policy can
-- read membership rows without re-entering that table's policies. The org is
-- always resolved from the channel/team/message row itself.

create or replace function app.chat_team_role(p_team uuid)
returns text
language sql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
  select m.role
  from public.chat_team_members m
  where m.team_id = p_team
    and m.user_id = auth.uid()
  limit 1;
$$;

comment on function app.chat_team_role(uuid) is
  'owner/member for the caller in the team, or NULL (0078).';

create or replace function app.can_view_chat_team(p_team uuid)
returns boolean
language sql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
  select exists (
    select 1
    from public.chat_teams t
    where t.id = p_team
      and (
        -- The platform super_admin is the matrix's stated exception.
        app.has_role('super_admin')
        or (
          t.org_id is not null
          and app.can_access_portal()
          and app.is_org_member(t.org_id)
          and (
            t.visibility = 'public'
            or app.chat_team_role(t.id) is not null
          )
        )
      )
  );
$$;

comment on function app.can_view_chat_team(uuid) is
  'A public team in the caller''s org, a team the caller belongs to, or the platform super_admin (0078).';

create or replace function app.can_view_chat_channel(p_channel uuid)
returns boolean
language sql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
  select app.can_access_portal()
     and exists (
       select 1
       from public.chat_channels c
       where c.id = p_channel
         and c.org_id is not null
         and app.is_org_member(c.org_id)
         and (
           -- An explicit channel membership always grants the read
           -- (DMs, group DMs and private channels depend on it).
           exists (
             select 1
             from public.chat_channel_members m
             where m.channel_id = c.id
               and m.user_id = auth.uid()
           )
           -- A standard channel is open to its team, and to the whole org when
           -- the team is public.
           or (
             c.kind = 'standard'
             and c.team_id is not null
             and (
               exists (
                 select 1
                 from public.chat_team_members tm
                 where tm.team_id = c.team_id
                   and tm.user_id = auth.uid()
               )
               or exists (
                 select 1
                 from public.chat_teams t
                 where t.id = c.team_id
                   and t.org_id = c.org_id
                   and t.visibility = 'public'
               )
             )
           )
         )
     );
$$;

comment on function app.can_view_chat_channel(uuid) is
  'A channel member; a standard channel of a team the caller belongs to or of a public team in the caller''s org. Archived channels stay readable (0078).';

create or replace function app.can_manage_chat_channel(p_channel uuid)
returns boolean
language sql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
  select app.can_access_portal()
     and exists (
       select 1
       from public.chat_channels c
       where c.id = p_channel
         and c.org_id is not null
         and (
           app.has_role('super_admin')
           or (
             app.is_org_member(c.org_id)
             and (
               exists (
                 select 1
                 from public.chat_channel_members m
                 where m.channel_id = c.id
                   and m.user_id = auth.uid()
                   and m.role = 'owner'
               )
               or (
                 c.team_id is not null
                 and exists (
                   select 1
                   from public.chat_team_members tm
                   where tm.team_id = c.team_id
                     and tm.user_id = auth.uid()
                     and tm.role = 'owner'
                 )
               )
             )
           )
         )
     );
$$;

comment on function app.can_manage_chat_channel(uuid) is
  'The channel owner, the team owner, or the platform super_admin. Office/chair seats get no blanket access to private conversations (0078).';

create or replace function app.can_post_chat_channel(p_channel uuid)
returns boolean
language sql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
  select app.can_view_chat_channel(p_channel)
     and exists (
       select 1
       from public.chat_channels c
       where c.id = p_channel
         and c.archived_at is null
     );
$$;

comment on function app.can_post_chat_channel(uuid) is
  'Can view the channel and it is not archived (0078).';

create or replace function app.can_view_chat_message(p_message uuid)
returns boolean
language sql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
  select exists (
    select 1
    from public.chat_messages m
    where m.id = p_message
      and app.can_view_chat_channel(m.channel_id)
  );
$$;

comment on function app.can_view_chat_message(uuid) is
  'The message belongs to a channel the caller can view (0078).';

create or replace function app.chat_unread_count(p_channel uuid)
returns integer
language sql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
  select case
    when not app.can_view_chat_channel(p_channel) then 0
    else (
      select count(*)::integer
      from public.chat_messages m
      where m.channel_id = p_channel
        and m.deleted_at is null
        and m.sender_id <> auth.uid()
        and m.created_at > coalesce(
          (
            select cm.last_read_at
            from public.chat_channel_members cm
            where cm.channel_id = p_channel
              and cm.user_id = auth.uid()
          ),
          (select c.created_at from public.chat_channels c where c.id = p_channel)
        )
    )
  end;
$$;

comment on function app.chat_unread_count(uuid) is
  'Messages after the caller''s last_read_at, excluding their own and deleted rows; 0 when the channel is not visible (0078).';

-- Object name is `chat/<channel-uuid>/<uuid>-<safe-name>` inside the `chat`
-- bucket. A leading `chat/` is tolerated so the helper also accepts the full
-- path a client may hold.
create or replace function app.chat_channel_from_path(p_name text)
returns uuid
language plpgsql
immutable
set search_path = public, extensions, pg_temp
as $$
declare
  v text;
  v_seg text;
begin
  if p_name is null then
    return null;
  end if;

  v := btrim(p_name, '/');
  if v like 'chat/%' then
    v := substr(v, 6);
  end if;

  v_seg := split_part(v, '/', 1);

  if v_seg ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    return v_seg::uuid;
  end if;

  return null;
exception
  when others then
    return null;
end;
$$;

comment on function app.chat_channel_from_path(text) is
  'The channel uuid in a `chat` bucket object name, or NULL when the path is not shaped like chat/<channel-uuid>/<uuid>-<name> (0078).';

-- =============================================================================
--  6. TRIGGERS
-- =============================================================================

-- 6a. A channel creator joins as `owner` (DMs stay ownerless, §2) and the
-- membership row inherits the channel's org.
create or replace function app.chat_creator_membership()
returns trigger
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
begin
  if new.created_by is null then
    return new;
  end if;

  insert into public.chat_channel_members (channel_id, user_id, added_by, org_id, role)
  values (
    new.id,
    new.created_by,
    new.created_by,
    new.org_id,
    case when new.kind in ('dm', 'group_dm') then 'member' else 'owner' end
  )
  on conflict (channel_id, user_id) do nothing;

  return new;
end;
$$;

drop trigger if exists trg_chat_channels_creator on public.chat_channels;
create trigger trg_chat_channels_creator
  after insert on public.chat_channels
  for each row execute function app.chat_creator_membership();

-- 6b. Reply stats. A reply bumps its root's reply_count/last_reply_at; a soft
-- delete decrements it. The reply trigger also stamps the channel's
-- last_message_at so the sidebar can order without scanning messages. The team
-- creator's owner row is written by the create-team action (the §3 matrix's
-- "creator inserts own owner row"); a channel creator is added by 6a.
create or replace function app.chat_message_reply_stats()
returns trigger
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
begin
  if tg_op = 'INSERT' then
    update public.chat_channels
       set last_message_at = greatest(coalesce(last_message_at, new.created_at), new.created_at)
     where id = new.channel_id;

    if new.parent_id is not null and new.deleted_at is null then
      update public.chat_messages
         set reply_count = reply_count + 1,
             last_reply_at = greatest(coalesce(last_reply_at, new.created_at), new.created_at)
       where id = new.parent_id;
    end if;

    return new;
  end if;

  if tg_op = 'UPDATE' and new.parent_id is not null then
    if old.deleted_at is null and new.deleted_at is not null then
      update public.chat_messages
         set reply_count = greatest(reply_count - 1, 0)
       where id = new.parent_id;
    elsif old.deleted_at is not null and new.deleted_at is null then
      update public.chat_messages
         set reply_count = reply_count + 1
       where id = new.parent_id;
    end if;
  end if;

  return new;
end;
$$;

drop trigger if exists trg_chat_message_reply_stats on public.chat_messages;
create trigger trg_chat_message_reply_stats
  after insert or update of deleted_at on public.chat_messages
  for each row execute function app.chat_message_reply_stats();

-- 6d. Column-level own-row rules for chat_messages. RLS can only decide rows,
-- so the matrix's "author edits body, manager soft-deletes" needs this guard.
create or replace function app.guard_chat_message_update()
returns trigger
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
begin
  -- The service role / migration / seed path has no JWT and is trusted.
  if auth.uid() is null then
    return new;
  end if;

  if new.id is distinct from old.id
     or new.channel_id is distinct from old.channel_id
     or new.sender_id is distinct from old.sender_id
     or new.org_id is distinct from old.org_id
     or new.parent_id is distinct from old.parent_id
     or new.created_at is distinct from old.created_at
     or new.kind is distinct from old.kind then
    raise exception 'A message''s identity, channel and kind are immutable'
      using errcode = '42501';
  end if;

  if old.deleted_at is not null and new.deleted_at is null then
    raise exception 'A deleted message cannot be restored'
      using errcode = '42501';
  end if;

  -- A stats-only update (reply_count/last_reply_at) is the reply trigger's own
  -- write; content and deletion stamps are untouched.
  if new.body is not distinct from old.body
     and new.subject is not distinct from old.subject
     and new.importance is not distinct from old.importance
     and new.edited_at is not distinct from old.edited_at
     and new.deleted_at is not distinct from old.deleted_at then
    return new;
  end if;

  if auth.uid() is not null and old.sender_id = auth.uid() then
    if not app.can_manage_chat_channel(old.channel_id) then
      -- The author may edit the body/subject/importance and stamp edited_at;
      -- removing the message is a separate (manager) operation.
      if new.deleted_at is distinct from old.deleted_at then
        raise exception 'Use the delete action to remove a message'
          using errcode = '42501';
      end if;
    end if;
  elsif auth.uid() is not null and app.can_manage_chat_channel(old.channel_id) then
    -- A manager may only soft-delete; an edit stays the author's.
    if new.body is distinct from old.body
       or new.subject is distinct from old.subject
       or new.importance is distinct from old.importance
       or new.edited_at is distinct from old.edited_at then
      raise exception 'A channel manager may remove a message but not rewrite it'
        using errcode = '42501';
    end if;
  end if;

  return new;
end;
$$;

drop trigger if exists trg_chat_messages_guard on public.chat_messages;
create trigger trg_chat_messages_guard
  before update on public.chat_messages
  for each row execute function app.guard_chat_message_update();

-- 6e. `chat_channel_members`: a member may change only their read/mute state; a
-- manager may change a role. Identity columns are immutable.
create or replace function app.guard_chat_channel_member_update()
returns trigger
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
begin
  -- The service role / migration / seed path has no JWT and is trusted.
  if auth.uid() is null then
    return new;
  end if;

  if new.id is distinct from old.id
     or new.channel_id is distinct from old.channel_id
     or new.user_id is distinct from old.user_id
     or new.org_id is distinct from old.org_id
     or new.created_at is distinct from old.created_at then
    raise exception 'A channel membership''s identity is immutable'
      using errcode = '42501';
  end if;

  if old.user_id = auth.uid()
     and not app.can_manage_chat_channel(old.channel_id)
     and new.role is distinct from old.role then
    raise exception 'Only a channel manager may change a role'
      using errcode = '42501';
  end if;

  return new;
end;
$$;

drop trigger if exists trg_chat_channel_members_guard on public.chat_channel_members;
create trigger trg_chat_channel_members_guard
  before update on public.chat_channel_members
  for each row execute function app.guard_chat_channel_member_update();

-- 6f. A channel's team and kind are fixed after creation: a manager must not be
-- able to move a conversation between audiences.
create or replace function app.guard_chat_channel_update()
returns trigger
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
begin
  -- The service role / migration / seed path has no JWT and is trusted.
  if auth.uid() is null then
    return new;
  end if;

  if (new.team_id is distinct from old.team_id or new.kind is distinct from old.kind)
     and not app.has_role('super_admin') then
    raise exception 'A channel''s team and kind are immutable'
      using errcode = '42501';
  end if;

  return new;
end;
$$;

drop trigger if exists trg_chat_channels_guard on public.chat_channels;
create trigger trg_chat_channels_guard
  before update on public.chat_channels
  for each row execute function app.guard_chat_channel_update();

-- 6g. org_id immutability on every new chat table (the 0060 guard).
do $$
declare
  t text;
begin
  foreach t in array array[
    'chat_teams',
    'chat_team_members',
    'chat_reactions',
    'chat_pins',
    'chat_attachments',
    'chat_mentions'
  ] loop
    execute format('drop trigger if exists %I on public.%I', t || '_org_guard', t);
    execute format(
      'create trigger %I before update on public.%I for each row execute function app.guard_org_id()',
      t || '_org_guard',
      t
    );
  end loop;
end $$;

-- Execute grants for the helpers.
revoke all on function app.chat_team_role(uuid) from public, anon;
revoke all on function app.can_view_chat_team(uuid) from public, anon;
revoke all on function app.can_view_chat_channel(uuid) from public, anon;
revoke all on function app.can_manage_chat_channel(uuid) from public, anon;
revoke all on function app.can_post_chat_channel(uuid) from public, anon;
revoke all on function app.can_view_chat_message(uuid) from public, anon;
revoke all on function app.chat_unread_count(uuid) from public, anon;
revoke all on function app.chat_channel_from_path(text) from public, anon;

grant execute on function app.chat_team_role(uuid) to authenticated, service_role;
grant execute on function app.can_view_chat_team(uuid) to authenticated, service_role;
grant execute on function app.can_view_chat_channel(uuid) to authenticated, service_role;
grant execute on function app.can_manage_chat_channel(uuid) to authenticated, service_role;
grant execute on function app.can_post_chat_channel(uuid) to authenticated, service_role;
grant execute on function app.can_view_chat_message(uuid) to authenticated, service_role;
grant execute on function app.chat_unread_count(uuid) to authenticated, service_role;
grant execute on function app.chat_channel_from_path(text) to authenticated, service_role;

-- =============================================================================
--  7. ROW LEVEL SECURITY
-- =============================================================================
-- Deny by default: revoke the Supabase default ACL (anon/authenticated get ALL
-- on a new public table), then grant only the operations the matrix allows.

alter table public.chat_teams           enable row level security;
alter table public.chat_teams           force row level security;
alter table public.chat_team_members    enable row level security;
alter table public.chat_team_members    force row level security;
alter table public.chat_reactions       enable row level security;
alter table public.chat_reactions       force row level security;
alter table public.chat_pins            enable row level security;
alter table public.chat_pins            force row level security;
alter table public.chat_attachments     enable row level security;
alter table public.chat_attachments     force row level security;
alter table public.chat_mentions        enable row level security;
alter table public.chat_mentions        force row level security;
alter table public.chat_channels        enable row level security;
alter table public.chat_channels        force row level security;
alter table public.chat_channel_members enable row level security;
alter table public.chat_channel_members force row level security;
alter table public.chat_messages        enable row level security;
alter table public.chat_messages        force row level security;

revoke all on public.chat_teams           from anon, authenticated;
revoke all on public.chat_team_members    from anon, authenticated;
revoke all on public.chat_reactions       from anon, authenticated;
revoke all on public.chat_pins            from anon, authenticated;
revoke all on public.chat_attachments     from anon, authenticated;
revoke all on public.chat_mentions        from anon, authenticated;
revoke all on public.chat_channels        from anon, authenticated;
revoke all on public.chat_channel_members from anon, authenticated;
revoke all on public.chat_messages        from anon, authenticated;

grant select, insert, update on public.chat_teams           to authenticated;
grant select, insert, update, delete on public.chat_team_members to authenticated;
grant select, insert, update on public.chat_channels        to authenticated;
grant select, insert, update, delete on public.chat_channel_members to authenticated;
grant select, insert, update on public.chat_messages        to authenticated;
grant select, insert, delete on public.chat_reactions       to authenticated;
grant select, insert, delete on public.chat_pins            to authenticated;
grant select, insert on public.chat_attachments             to authenticated;
grant select, insert on public.chat_mentions                to authenticated;

grant all on public.chat_teams           to service_role;
grant all on public.chat_team_members    to service_role;
grant all on public.chat_channels        to service_role;
grant all on public.chat_channel_members to service_role;
grant all on public.chat_messages        to service_role;
grant all on public.chat_reactions       to service_role;
grant all on public.chat_pins            to service_role;
grant all on public.chat_attachments     to service_role;
grant all on public.chat_mentions        to service_role;

-- ── chat_teams ──────────────────────────────────────────────────────────────
-- The `created_by = auth.uid()` arm is what lets `INSERT ... RETURNING` (the
-- Supabase `.insert().select()` shape) read back a just-created private team:
-- RETURNING is checked against the SELECT policy before the action's own owner
-- row exists. It also means a team creator keeps sight of the team they built.
drop policy if exists chat_teams_select on public.chat_teams;
create policy chat_teams_select on public.chat_teams
  for select to authenticated
  using (app.can_view_chat_team(id) or created_by = auth.uid());

drop policy if exists chat_teams_insert on public.chat_teams;
create policy chat_teams_insert on public.chat_teams
  for insert to authenticated
  with check (
    app.is_member()
    and created_by = auth.uid()
    and org_id = app.active_org_id()
    and app.is_org_member(org_id)
    and archived_at is null
  );

drop policy if exists chat_teams_update on public.chat_teams;
create policy chat_teams_update on public.chat_teams
  for update to authenticated
  using (app.chat_team_role(id) = 'owner' or app.has_role('super_admin'))
  with check (app.chat_team_role(id) = 'owner' or app.has_role('super_admin'));

-- ── chat_team_members ──────────────────────────────────────────────────────
drop policy if exists chat_team_members_select on public.chat_team_members;
create policy chat_team_members_select on public.chat_team_members
  for select to authenticated
  using (app.can_view_chat_team(team_id) or user_id = auth.uid());
-- `user_id = auth.uid()` keeps own-roster reads (and the creator's own owner-row
-- RETURNING) working for a private team.

drop policy if exists chat_team_members_insert on public.chat_team_members;
create policy chat_team_members_insert on public.chat_team_members
  for insert to authenticated
  with check (
    exists (
      select 1 from public.chat_teams t
      where t.id = chat_team_members.team_id
        and t.org_id = chat_team_members.org_id
    )
    and (
      app.chat_team_role(team_id) = 'owner'
      or (
        -- The creator inserts their own owner row for the team they just made.
        user_id = auth.uid()
        and role = 'owner'
        and exists (
          select 1 from public.chat_teams t
          where t.id = team_id and t.created_by = auth.uid()
        )
      )
    )
  );

drop policy if exists chat_team_members_update on public.chat_team_members;
create policy chat_team_members_update on public.chat_team_members
  for update to authenticated
  using (app.chat_team_role(team_id) = 'owner')
  with check (app.chat_team_role(team_id) = 'owner' and role in ('owner', 'member'));

drop policy if exists chat_team_members_delete on public.chat_team_members;
create policy chat_team_members_delete on public.chat_team_members
  for delete to authenticated
  using (user_id = auth.uid() or app.chat_team_role(team_id) = 'owner');

-- ── chat_channels ──────────────────────────────────────────────────────────
-- `created_by = auth.uid()` lets a creator read back the row they just inserted
-- (RETURNING is checked before the creator trigger's membership row exists).
drop policy if exists chat_channels_select on public.chat_channels;
create policy chat_channels_select on public.chat_channels
  for select to authenticated
  using (app.can_view_chat_channel(id) or created_by = auth.uid());

drop policy if exists chat_channels_insert on public.chat_channels;
create policy chat_channels_insert on public.chat_channels
  for insert to authenticated
  with check (
    app.is_member()
    and created_by = auth.uid()
    and org_id = app.active_org_id()
    and app.is_org_member(org_id)
    and (
      -- A DM/group DM has no team. §3's team role only applies to a team
      -- channel; the creator starts the conversation and adds the others.
      (kind in ('dm', 'group_dm') and team_id is null)
      or (
        kind in ('standard', 'private')
        and team_id is not null
        and app.chat_team_role(team_id) is not null
        and exists (
          select 1 from public.chat_teams t
          where t.id = chat_channels.team_id and t.org_id = chat_channels.org_id
        )
      )
    )
  );

drop policy if exists chat_channels_update on public.chat_channels;
create policy chat_channels_update on public.chat_channels
  for update to authenticated
  using (app.can_manage_chat_channel(id))
  with check (app.can_manage_chat_channel(id) and app.is_org_member(org_id));

-- ── chat_channel_members ───────────────────────────────────────────────────
drop policy if exists chat_channel_members_select on public.chat_channel_members;
create policy chat_channel_members_select on public.chat_channel_members
  for select to authenticated
  using (app.can_view_chat_channel(channel_id) or user_id = auth.uid());
-- The own-row arm keeps "leave channel" (DELETE ... RETURNING) working after the
-- row is gone, and mirrors the team roster's own-row read.

drop policy if exists chat_channel_members_insert on public.chat_channel_members;
create policy chat_channel_members_insert on public.chat_channel_members
  for insert to authenticated
  with check (
    exists (
      select 1 from public.chat_channels c
      where c.id = chat_channel_members.channel_id
        and c.org_id = chat_channel_members.org_id
    )
    and (
      app.can_manage_chat_channel(channel_id)
      -- Self-join a standard channel of a public team.
      or (
        user_id = auth.uid()
        and app.is_member()
        and exists (
          select 1
          from public.chat_channels c
          join public.chat_teams t on t.id = c.team_id
          where c.id = channel_id
            and c.kind = 'standard'
            and c.archived_at is null
            and t.visibility = 'public'
            and t.org_id = c.org_id
            and app.is_org_member(t.org_id)
        )
      )
      -- The creator of a DM/group DM adds the other participants.
      or (
        exists (
          select 1 from public.chat_channels c
          where c.id = channel_id
            and c.kind in ('dm', 'group_dm')
            and c.created_by = auth.uid()
        )
        and app.can_view_chat_channel(channel_id)
      )
    )
  );

drop policy if exists chat_channel_members_update on public.chat_channel_members;
create policy chat_channel_members_update on public.chat_channel_members
  for update to authenticated
  using (user_id = auth.uid() or app.can_manage_chat_channel(channel_id))
  with check (
    exists (
      select 1 from public.chat_channels c
      where c.id = chat_channel_members.channel_id
        and c.org_id = chat_channel_members.org_id
    )
    and (user_id = auth.uid() or app.can_manage_chat_channel(channel_id))
  );

drop policy if exists chat_channel_members_delete on public.chat_channel_members;
create policy chat_channel_members_delete on public.chat_channel_members
  for delete to authenticated
  using (user_id = auth.uid() or app.can_manage_chat_channel(channel_id));

-- ── chat_messages ──────────────────────────────────────────────────────────
drop policy if exists chat_messages_select on public.chat_messages;
create policy chat_messages_select on public.chat_messages
  for select to authenticated
  using (app.can_view_chat_channel(channel_id));

drop policy if exists chat_messages_insert on public.chat_messages;
create policy chat_messages_insert on public.chat_messages
  for insert to authenticated
  with check (
    app.can_post_chat_channel(channel_id)
    and sender_id = auth.uid()
    and deleted_at is null
    and edited_at is null
    and reply_count = 0
    and last_reply_at is null
    and exists (
      select 1 from public.chat_channels c
      where c.id = chat_messages.channel_id and c.org_id = chat_messages.org_id
    )
    and (
      parent_id is null
      -- One level of threading: a reply's parent is a live root in the same
      -- channel. Both sides of the comparison are qualified: the subquery's
      -- own `parent_id` would otherwise shadow the new row's.
      or exists (
        select 1
        from public.chat_messages p
        where p.id = chat_messages.parent_id
          and p.channel_id = chat_messages.channel_id
          and p.parent_id is null
          and p.deleted_at is null
      )
    )
  );

drop policy if exists chat_messages_update on public.chat_messages;
create policy chat_messages_update on public.chat_messages
  for update to authenticated
  using (
    (sender_id = auth.uid() and deleted_at is null)
    or app.can_manage_chat_channel(channel_id)
  )
  with check (
    (sender_id = auth.uid() and deleted_at is null)
    or app.can_manage_chat_channel(channel_id)
  );

-- ── chat_reactions ─────────────────────────────────────────────────────────
drop policy if exists chat_reactions_select on public.chat_reactions;
create policy chat_reactions_select on public.chat_reactions
  for select to authenticated
  using (app.can_view_chat_message(message_id));

drop policy if exists chat_reactions_insert on public.chat_reactions;
create policy chat_reactions_insert on public.chat_reactions
  for insert to authenticated
  with check (
    user_id = auth.uid()
    and app.can_view_chat_message(message_id)
    and exists (
      select 1
      from public.chat_messages m
      join public.chat_channels c on c.id = m.channel_id
      where m.id = message_id
        and m.deleted_at is null
        and c.org_id = chat_reactions.org_id
    )
  );

drop policy if exists chat_reactions_delete on public.chat_reactions;
create policy chat_reactions_delete on public.chat_reactions
  for delete to authenticated
  using (user_id = auth.uid());

-- ── chat_pins ──────────────────────────────────────────────────────────────
drop policy if exists chat_pins_select on public.chat_pins;
create policy chat_pins_select on public.chat_pins
  for select to authenticated
  using (app.can_view_chat_channel(channel_id));

drop policy if exists chat_pins_insert on public.chat_pins;
create policy chat_pins_insert on public.chat_pins
  for insert to authenticated
  with check (
    pinned_by = auth.uid()
    and app.can_post_chat_channel(channel_id)
    and exists (
      select 1
      from public.chat_messages m
      join public.chat_channels c on c.id = m.channel_id
      where m.id = message_id
        and m.channel_id = chat_pins.channel_id
        and m.deleted_at is null
        and c.org_id = chat_pins.org_id
    )
  );

drop policy if exists chat_pins_delete on public.chat_pins;
create policy chat_pins_delete on public.chat_pins
  for delete to authenticated
  using (app.can_view_chat_channel(channel_id));

-- ── chat_attachments ───────────────────────────────────────────────────────
drop policy if exists chat_attachments_select on public.chat_attachments;
create policy chat_attachments_select on public.chat_attachments
  for select to authenticated
  using (app.can_view_chat_message(message_id));

drop policy if exists chat_attachments_insert on public.chat_attachments;
create policy chat_attachments_insert on public.chat_attachments
  for insert to authenticated
  with check (
    uploaded_by = auth.uid()
    and exists (
      select 1
      from public.chat_messages m
      join public.chat_channels c on c.id = m.channel_id
      where m.id = message_id
        and m.sender_id = auth.uid()
        and m.deleted_at is null
        and c.org_id = chat_attachments.org_id
        and app.can_post_chat_channel(c.id)
        and app.chat_channel_from_path(storage_path) = c.id
    )
  );

-- ── chat_mentions ──────────────────────────────────────────────────────────
drop policy if exists chat_mentions_select on public.chat_mentions;
create policy chat_mentions_select on public.chat_mentions
  for select to authenticated
  using (app.can_view_chat_message(message_id));

drop policy if exists chat_mentions_insert on public.chat_mentions;
create policy chat_mentions_insert on public.chat_mentions
  for insert to authenticated
  with check (
    exists (
      select 1
      from public.chat_messages m
      join public.chat_channels c on c.id = m.channel_id
      where m.id = message_id
        and m.sender_id = auth.uid()
        and m.deleted_at is null
        and c.org_id = chat_mentions.org_id
        and app.is_org_member(c.org_id)
    )
  );

-- =============================================================================
--  8. RESTRICTIVE TENANT POLICIES (the 0060 shape)
-- =============================================================================
-- A restrictive policy can only narrow, so it holds regardless of which
-- permissive rule matched. Read: a member of the row's org (or platform SA).
-- Write: an active member acting in the row's org.
do $$
declare
  t       text;
  v_using text := 'app.has_role(''super_admin'') or (org_id is not null and app.is_org_member(org_id))';
  v_check text := 'app.has_role(''super_admin'') or (app.is_member() and org_id = app.active_org_id())';
begin
  foreach t in array array[
    'chat_teams',
    'chat_team_members',
    'chat_channels',
    'chat_channel_members',
    'chat_messages',
    'chat_reactions',
    'chat_pins',
    'chat_attachments',
    'chat_mentions'
  ] loop
    execute format('drop policy if exists %I on public.%I', t || '_org_scope', t);
    execute format(
      'create policy %I on public.%I as restrictive for all to authenticated using (%s) with check (%s)',
      t || '_org_scope',
      t,
      v_using,
      v_check
    );
  end loop;
end $$;

-- =============================================================================
--  9. REALTIME
-- =============================================================================
-- Presence and typing ride on broadcast/presence channels, not tables. These
-- four tables carry the row changes the client subscribes to.
do $$
declare
  t text;
begin
  if not exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    execute 'create publication supabase_realtime';
  end if;

  if exists (
    select 1 from pg_publication
    where pubname = 'supabase_realtime' and puballtables
  ) then
    return;
  end if;

  foreach t in array array[
    'chat_messages',
    'chat_reactions',
    'chat_pins',
    'chat_channel_members'
  ] loop
    if not exists (
      select 1
      from pg_publication_tables
      where pubname = 'supabase_realtime'
        and schemaname = 'public'
        and tablename = t
    ) then
      execute format('alter publication supabase_realtime add table public.%I', t);
    end if;
  end loop;
end $$;

-- =============================================================================
--  10. END OF 0078_chat_teams.sql
-- =============================================================================
