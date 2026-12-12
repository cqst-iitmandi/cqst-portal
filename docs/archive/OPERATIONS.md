# Operations log

> **Archived.** This is a dated record of the 2026-12-11 reset and the work that
> followed, not a procedure. See [../DOCS_INDEX.md](../DOCS_INDEX.md) for the
> current runbooks.

## 2026-12-11 â€” production reset and HPC base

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

## 2026-12-11 â€” HPC isolation, quotas, backups, protected runtime

Follow-up to the beta setup, using the host administrator login `user` (sudo) on `172.18.72.31`.

- **Pueue isolation:** the single daemon that ran as `cqst_server` was replaced by
  `pueued@cqst_prof` and `pueued@cqst_student`. A portal job now goes through
  `/usr/local/sbin/cqst-pueue`, which drops to the shared login account before `pueue add`; a job
  can never run as the web user. Verified: `whoami` in a portal-dispatched task returned
  `cqst_student`, and a professor-account task returned `cqst_prof`.
- **Quotas enabled:** `/` was remounted with `usrquota,grpquota`, `quotacheck`/`quotaon` run and
  `/etc/fstab` updated. Limits: `cqst_prof` 540/560 GB, `cqst_student` 120/140 GB, `cqst_server`
  60/70 GB, group `cqst-nas` 700/720 GB, 7-day grace.
- **JupyterHub 6.2** installed at `http://172.18.72.31:8000`, PAM against the two shared accounts;
  HTTP retained by instruction.
- **Runtime protection:** a new `cqstapp` system user (nologin, no Docker, no sudo except the Pueue
  helper) runs `cqst-portal.service`; the source tree is root-owned and read-only, `.env.production`
  is `root:cqstapp 0640`, and `cqst_server` was removed from the Docker group.
- **Backups:** `/usr/local/sbin/cqst-backup` runs nightly at 02:30 (14 daily, 8 weekly, 6 monthly)
  and stores a full database dump, storage, app, env and host configuration in `/var/backups/cqst`.
  `cqst-restore --test` restored the full dump into a scratch database and reported
  `profiles=3`, `auth_users=3`; the live restore path swaps in a freshly restored database and keeps
  the old one for rollback.
- **Integrity:** hourly `cqst-integrity.timer` checks a 5,500-file manifest and reports mismatches
  to `/var/log/cqst-integrity.log` and the portal audit log.
- **Faculty auto-approval tested live:** a throw-away `@iitmandi.ac.in` application created the
  professor profile, `prof` role and research group, then cleanly removed itself. The missing
  group was traced to inserting `prof_groups` before its `profiles` row and fixed.
- **Android APK:** signed WebView app built with the Debian Android SDK, served at
  `/downloads/CQST_Portal.apk` (v1.1, CQST logo icon, SHA-256 `3336f5e7…b6ac1a`).
- **Office login:** the office password was reset and emailed to `cqstoffice@iitmandi.ac.in`; a
  Supabase password grant returned an access token with no MFA step. The chair and super-admin
  accounts were left unchanged.
- **Final state:** exactly three accounts remain (`super_admin`, `office`, `chair`); portal health
  green; Pueue helpers, quotas, JupyterHub and backups verified; no HTTPS, no GitHub Actions.
