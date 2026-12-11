-- Live Pueue dispatch metadata.
--
-- The portal process no longer talks to the Pueue daemon directly: the daemon
-- runs per login account (cqst_prof / cqst_student) so a submitted job runs as
-- that account, never as the web-server user. These columns record which
-- account ran a job and which Pueue task id was assigned.

alter table public.compute_jobs
  add column if not exists runner_account text
    check (runner_account is null or runner_account in ('cqst_prof', 'cqst_student')),
  add column if not exists pueue_task_id text,
  add column if not exists dispatch_error text;

create index if not exists compute_jobs_pueue_task_idx
  on public.compute_jobs (pueue_task_id)
  where pueue_task_id is not null;

comment on column public.compute_jobs.runner_account is
  'Linux login account that owns the Pueue daemon which ran this job.';
comment on column public.compute_jobs.pueue_task_id is
  'Pueue task id returned by pueue add --print-task-id.';
comment on column public.compute_jobs.dispatch_error is
  'Last dispatch failure, shown to the submitter and the resources manager.';
