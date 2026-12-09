-- =============================================================================
--  CQST Portal - 0004_scheduling.sql
--  Minute-level scheduling inside Postgres.
--
--  Why not Vercel Cron: the Hobby plan only allows daily frequency, and the
--  email ledger needs a one-minute dispatcher (outbox + IMAP poll). pg_cron runs
--  on Supabase's free tier and, as a bonus, the activity keeps the project from
--  pausing.
--
--  Secrets are read from Supabase Vault, never stored in the repository:
--    select vault.create_secret('https://your-app.vercel.app', 'cqst_app_url');
--    select vault.create_secret('<CRON_SECRET>',            'cqst_cron_secret');
--
--  If pg_cron / pg_net are unavailable, this migration still succeeds and says
--  so; enable them under Database -> Extensions and re-run the two `cron.schedule`
--  statements at the bottom.
-- =============================================================================

-- Enable the extensions if the platform allows it. A failure here must not
-- abort the migration: the rest of the portal is unaffected by a missing cron.
do $$
begin
  begin
    create extension if not exists pg_cron;
  exception when others then
    raise notice 'pg_cron could not be enabled (%); enable it in Database -> Extensions.', sqlerrm;
  end;

  begin
    create extension if not exists pg_net;
  exception when others then
    raise notice 'pg_net could not be enabled (%); enable it in Database -> Extensions.', sqlerrm;
  end;
end
$$;

-- -----------------------------------------------------------------------------
--  app.invoke_cron(path)
--
--  Calls one of the app's guarded cron endpoints. Dynamic SQL is deliberate:
--  it keeps this function compilable even when pg_net has not been installed,
--  so a missing extension never blocks a deployment.
-- -----------------------------------------------------------------------------
create or replace function app.invoke_cron(p_path text)
returns bigint
language plpgsql
security definer
set search_path = public, vault, pg_temp
as $$
declare
  v_app_url text;
  v_secret  text;
  v_request bigint;
begin
  if to_regclass('vault.decrypted_secrets') is null then
    raise notice 'Vault is unavailable; skipping %', p_path;
    return null;
  end if;

  select decrypted_secret into v_app_url
    from vault.decrypted_secrets where name = 'cqst_app_url' limit 1;

  select decrypted_secret into v_secret
    from vault.decrypted_secrets where name = 'cqst_cron_secret' limit 1;

  if v_app_url is null or v_secret is null then
    raise notice
      'cqst_app_url / cqst_cron_secret missing from Vault; skipping %', p_path;
    return null;
  end if;

  execute $sql$
    select net.http_post(
      url                  := $1,
      headers              := jsonb_build_object(
                                'Authorization', 'Bearer ' || $2,
                                'Content-Type',  'application/json'
                              ),
      body                 := '{}'::jsonb,
      timeout_milliseconds := 8000
    )
  $sql$
  into v_request
  using rtrim(v_app_url, '/') || p_path, v_secret;

  return v_request;
end;
$$;

comment on function app.invoke_cron(text) is
  'Calls a guarded /api/cron/* endpoint using the URL and secret held in Vault.';

-- -----------------------------------------------------------------------------
--  Health view for the admin screen: the last run of every job.
-- -----------------------------------------------------------------------------
create or replace view app.cron_health as
select
  jobname                              as job,
  schedule,
  active,
  start_time                           as last_start,
  end_time                             as last_end,
  status,
  return_message
from cron.job j
left join lateral (
  select start_time, end_time, status, return_message
  from cron.job_run_details d
  where d.jobid = j.jobid
  order by d.start_time desc
  limit 1
) last_run on true
where jobname like 'cqst-%';

comment on view app.cron_health is
  'Scheduled job state for the admin > jobs screen. Absent jobs mean pg_cron is off.';

-- -----------------------------------------------------------------------------
--  Schedules. cron.schedule upserts by name, so re-running is safe.
--  All times are UTC.
-- -----------------------------------------------------------------------------
do $$
begin
  if to_regclass('cron.job') is null then
    raise notice 'pg_cron is not installed; schedules not created.';
    return;
  end if;

  perform cron.schedule(
    'cqst-dispatch',
    '* * * * *',
    $q$select app.invoke_cron('/api/cron/dispatch')$q$
  );

  perform cron.schedule(
    'cqst-inbound',
    '* * * * *',
    $q$select app.invoke_cron('/api/cron/inbound')$q$
  );

  -- Every fifth day at 06:00 UTC. Supabase pauses after seven days of
  -- inactivity, so this leaves two days of slack.
  perform cron.schedule(
    'cqst-keepalive',
    '0 6 */5 * *',
    $q$select app.invoke_cron('/api/cron/keepalive')$q$
  );

  raise notice 'cqst schedules installed (dispatch, inbound, keepalive).';
end
$$;
