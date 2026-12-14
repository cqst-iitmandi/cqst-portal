-- A batch job needs a working directory: the portal server is not the login
-- account's home, so `cd` must be explicit and belong to the account that will
-- run the job.

alter table public.compute_jobs
  add column if not exists working_directory text;

comment on column public.compute_jobs.working_directory is
  'Directory the Pueue task starts in; must belong to the runner account.';
