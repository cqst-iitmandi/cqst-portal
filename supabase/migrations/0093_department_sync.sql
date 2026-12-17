-- Synchronise profiles.department to one canonical centre name.
-- Earlier rows carried the short code ("CQST") or were blank; keep the full
-- name everywhere.

update public.profiles
set department = 'CQST — Centre for Quantum Science and Technologies'
where department is null
   or trim(department) = ''
   or department = 'CQST'
   or lower(trim(department)) like 'cqst - centre for quantum science%'
   or lower(trim(department)) like 'cqst — centre for quantum science%';

update public.profiles
set department = 'CQST — Centre for Quantum Science and Technologies'
where department is not null
  and department <> 'CQST — Centre for Quantum Science and Technologies'
  and lower(trim(department)) = 'cqst';
