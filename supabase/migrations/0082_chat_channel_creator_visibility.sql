-- ============================================================================
--  CQST Portal - 0082_chat_channel_creator_visibility.sql
--
--  A newly created direct/group message had no way to add its members: the
--  `chat_channel_members_insert` policy requires the creator to be able to
--  view the channel, but `app.can_view_chat_channel` granted visibility only
--  through an existing membership row. The creator is therefore invisible
--  until the first member row exists, and that row cannot be inserted.
--
--  The creator of a channel always sees it. That is the Teams rule (you create
--  a conversation and it opens), it makes the insert order work, and it does
--  not widen anyone else's access.
-- ============================================================================

set search_path = public, extensions, pg_temp;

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
           -- The creator always sees the conversation they just opened.
           c.created_by = auth.uid()
           -- An explicit channel membership always grants the read
           -- (DMs, group DMs and private channels depend on it).
           or exists (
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
  'Channel visibility: creator, explicit member, team member, or public team in the same org (0082).';

revoke all on function app.can_view_chat_channel(uuid) from public, anon;
grant execute on function app.can_view_chat_channel(uuid) to authenticated, service_role;
