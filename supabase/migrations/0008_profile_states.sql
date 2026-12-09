-- =============================================================================
--  CQST Portal - 0008_profile_states.sql
--  Account moderation states used by the office:
--    on_hold  - can sign in and read, cannot submit or approve
--    blocked  - cannot sign in; sessions are revoked by the app on next request
-- =============================================================================

alter type public.profile_status add value if not exists 'on_hold';
alter type public.profile_status add value if not exists 'blocked';

comment on type public.profile_status is
  'active | on_hold (read-only) | blocked (no sign-in) | suspended (temporary) | alumni';
