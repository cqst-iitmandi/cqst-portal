-- The working directory is a path handed to a shell at dispatch, so the
-- database must enforce the shape the server action already checks: an absolute
-- path under the account's home, NAS or job tree with no traversal segments.

alter table public.compute_jobs
  add constraint compute_jobs_working_directory_shape
  check (
    working_directory is null
    or (
      working_directory ~ '^/(home|srv/cqst/(nas|jobs))/[A-Za-z0-9][A-Za-z0-9._-]*(/[A-Za-z0-9][A-Za-z0-9._-]*)*$'
      and position('..' in working_directory) = 0
    )
  ) not valid;

alter table public.compute_jobs
  validate constraint compute_jobs_working_directory_shape;
