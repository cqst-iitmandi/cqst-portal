-- ============================================================================
--  CQST Portal - 0077_public_meeting_rpcs.sql
--
--  P0 found while wiring the multi-org proof: the meeting/booking transaction
--  RPCs (0059/0063) live in schema `app`, but PostgREST exposes only
--  `public, graphql_public` (supabase/config.toml `[api] schemas`). The server
--  actions call `supabase.rpc('create_meeting' | 'update_meeting' |
--  'cancel_meeting' | 'complete_meeting' | 'complete_booking')`, so every one
--  returned `404 PGRST202 - Could not find the function public.<name>`.
--
--  These public wrappers carry the same parameter names (PostgREST resolves
--  named JSON arguments) and return type, delegate to the existing `app`
--  function, and keep the authority checks where they already are. The `app`
--  function stays the implementation; exposing it schema-wide would also publish
--  the internal helpers, which is not wanted.
--
--  Forward-only and idempotent.
-- ============================================================================

set search_path = public, app, extensions, pg_temp;

create or replace function public.create_meeting(
  p_title text,
  p_agenda text,
  p_starts_at timestamptz,
  p_ends_at timestamptz,
  p_room_id uuid,
  p_join_url text,
  p_invitees uuid[]
)
returns jsonb
language sql
security definer
set search_path = public, app, extensions, pg_temp
as $$ select app.create_meeting(p_title, p_agenda, p_starts_at, p_ends_at, p_room_id, p_join_url, p_invitees) $$;

create or replace function public.update_meeting(
  p_meeting_id uuid,
  p_title text,
  p_agenda text,
  p_starts_at timestamptz,
  p_ends_at timestamptz,
  p_room_id uuid,
  p_join_url text,
  p_invitees uuid[]
)
returns jsonb
language sql
security definer
set search_path = public, app, extensions, pg_temp
as $$ select app.update_meeting(p_meeting_id, p_title, p_agenda, p_starts_at, p_ends_at, p_room_id, p_join_url, p_invitees) $$;

create or replace function public.cancel_meeting(p_meeting_id uuid)
returns jsonb
language sql
security definer
set search_path = public, app, extensions, pg_temp
as $$ select app.cancel_meeting(p_meeting_id) $$;

create or replace function public.complete_meeting(p_meeting_id uuid)
returns jsonb
language sql
security definer
set search_path = public, app, extensions, pg_temp
as $$ select app.complete_meeting(p_meeting_id) $$;

create or replace function public.complete_booking(p_booking_id uuid)
returns jsonb
language sql
security definer
set search_path = public, app, extensions, pg_temp
as $$ select app.complete_booking(p_booking_id) $$;

comment on function public.create_meeting(text, text, timestamptz, timestamptz, uuid, text, uuid[]) is
  'PostgREST-facing wrapper for app.create_meeting (0077).';
comment on function public.update_meeting(uuid, text, text, timestamptz, timestamptz, uuid, text, uuid[]) is
  'PostgREST-facing wrapper for app.update_meeting (0077).';
comment on function public.cancel_meeting(uuid) is
  'PostgREST-facing wrapper for app.cancel_meeting (0077).';
comment on function public.complete_meeting(uuid) is
  'PostgREST-facing wrapper for app.complete_meeting (0077).';
comment on function public.complete_booking(uuid) is
  'PostgREST-facing wrapper for app.complete_booking (0077).';

revoke all on function public.create_meeting(text, text, timestamptz, timestamptz, uuid, text, uuid[]) from public, anon;
grant execute on function public.create_meeting(text, text, timestamptz, timestamptz, uuid, text, uuid[]) to authenticated, service_role;

revoke all on function public.update_meeting(uuid, text, text, timestamptz, timestamptz, uuid, text, uuid[]) from public, anon;
grant execute on function public.update_meeting(uuid, text, text, timestamptz, timestamptz, uuid, text, uuid[]) to authenticated, service_role;

revoke all on function public.cancel_meeting(uuid) from public, anon;
grant execute on function public.cancel_meeting(uuid) to authenticated, service_role;

revoke all on function public.complete_meeting(uuid) from public, anon;
grant execute on function public.complete_meeting(uuid) to authenticated, service_role;

revoke all on function public.complete_booking(uuid) from public, anon;
grant execute on function public.complete_booking(uuid) to authenticated, service_role;
