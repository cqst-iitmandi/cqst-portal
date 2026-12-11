# Operations log

## 2026-12-11 — production reset and HPC base

The centre requested a clean production slate before the beta launch.

- **Backup first:** `/home/cqst_server/backups/pre-wipe-20261211T141332Z/postgres.dump` (985 KB,
  `pg_dump -Fc`) and `storage.tgz` (buckets were empty apart from the placeholder). Checksums were
  written beside the files.
- **Kept accounts:** `cqst.internal@gmail.com` (`super_admin`), `cqstoffice@iitmandi.ac.in`
  (`office`) and `chaircqst@iitmandi.ac.in` (`chair`, created for the reset).
- **Removed:** every other `auth.users`/`profiles` row, all business tables (leave, claims, bookings,
  meetings, events, projects, groups, tickets, resources, compute, chat, calendar, onboarding,
  committees, progress, requests, bugs), audit/mail/notification data and the reference counters.
- **Kept schema/reference:** `roles`, `leave_types`, `rooms`, `feature_flags`, `app_settings`, all
  migrations and storage buckets.
- **Chair:** the responsibility chair account is chair-only and cannot guide; the same person uses a
  separate personal professor account for guiding. A recovery email and a temporary login were issued.
- **HPC base:** CQST groups, Pueue 3.4.1 with a shared socket, `/srv/cqst/nas`, and the shared
  `cqst_prof`/`cqst_student` accounts. Details in `docs/HPC.md` and `/guide/server`.

The reset was performed from a reviewed SQL file; the file is kept outside the repository. The
pre-wipe dump remains on the server for rollback.
