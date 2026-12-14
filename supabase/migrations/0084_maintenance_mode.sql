-- Super-admin maintenance switch. While enabled, the proxy keeps only the
-- sign-in door, auth callbacks, health checks and static assets open; every
-- other page redirects to /login and every API returns 503. A super_admin may
-- still sign in and reach the platform console to switch it off.

insert into public.feature_flags (key, enabled, description)
values (
  'platform.maintenance',
  false,
  'Maintenance mode: closes the portal to everyone except a signed-in super administrator.'
)
on conflict (key) do nothing;
