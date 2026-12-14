# CQST workstation and HPC access

Live inventory captured on 11 December 2026 from `172.18.72.31` (`cqst`).

## Hardware and OS

| Resource | Value |
|---|---|
| Host | `cqst` — `172.18.72.31` (campus / intranet only) |
| OS | Ubuntu 24.04.4 LTS, kernel 6.17 |
| CPU | AMD EPYC 9534 — 64 cores / 128 threads, up to 3.7 GHz |
| Memory | 30 GiB RAM + 14 GiB swap |
| GPU | NVIDIA RTX A1000 — 8 GB VRAM, driver 615.71.09 |
| Disk | 899 GB NVMe, about 825 GB free |
| Services | nginx, Docker, Supabase (db, auth, rest, storage, kong), Pueue, JupyterHub, Redis, `cqst-portal.service` |

## Job storage and cleanup

- Portal batch jobs default to `/srv/cqst/jobs/<account>/<job-ref>`; users may also
  choose their home or NAS path.
- A daily timer (`cqst-job-gc.timer`, 03:15) deletes job directories under
  `/srv/cqst/jobs` when their last write is more than seven days old. NAS and home
  directories are not touched by that cleanup.
- A completed job shows the download command in the portal:
  `rsync -av <account>@172.18.72.31:<job-folder>/ ./`.
- NAS is a compute workspace, not archival storage. Keep the canonical copy on
  the user's own machine or an approved institutional store.
- Per-job hard caps are a resources-manager decision on request; the shared
  account/NAS quota remains the hard ceiling that Pueue cannot override.

## Software requests

Python/R packages belong in the user's own venv/conda. System-wide or licensed
software is requested through an **IT / Server / HPC Support** ticket, which is
routed to the resources manager; no research account has `sudo`.

## Software installed and why

| Software | Why |
|---|---|
| Pueue 3.4.1 | Fair-use scheduler; one daemon per login account, `cpu` 4 slots, `gpu` 1 slot, `default` 1 slot |
| JupyterHub 6.2 + JupyterLab | Browser notebooks for the two shared accounts, `http://172.18.72.31:8000` |
| Python 3.12, pip, venv | QuTiP, Qiskit, NumPy and research code; users create their own environment |
| tmux, screen | Persistent SSH sessions for long runs |
| rsync | File transfer to and from the workstation |
| acl | Shared NAS permissions |
| quota | Active per-account and group caps on `/` (see below) |
| jq | Scripting and Pueue JSON output |
| curl, git, gnupg, ca-certificates | Downloads, repositories and signed packages |
| Node.js 22.24, npm 10.9.9 | The portal build and runtime |
| Android SDK / dalvik-exchange | Builds the signed WebView APK in `mobile/android/` |
| Docker 29.1.3, Supabase, nginx | Portal, database, auth, storage and reverse proxy |

Not installed by default: MATLAB, COMSOL, LabVIEW (licensed; installed per licence by the
resources manager). SSH hardening and HTTPS are deliberately not enabled.

## Accounts and groups

| Item | Value |
|---|---|
| Group accounts | `cqst_prof` (faculty, administration, managers) and `cqst_student` (students, postdocs, project staff, interns). Passwords are delivered role-by-role in `/guide/server` and the onboarding email; they are not stored in this repository. |
| Portal runtime account | `cqstapp` — no shell, no sudo except the Pueue helper, not in the Docker group |
| Administrative login | `user` — sudo on the host |
| Groups | `cqst`, `cqst-gpu`, `cqst-lab`, `cqst-nas` |
| Pueue sockets | `/run/pueue/cqst_prof/pueue.socket`, `/run/pueue/cqst_student/pueue.socket` (one daemon per account) |
| Pueue config | `/home/<account>/.config/pueue/pueue.yml`; `.bashrc` exports `PUEUE_CONFIG_PATH` |
| NAS | `/srv/cqst/nas/<account>` (`<account>:cqst-nas`, 2770 setgid) |
| Queues | `cpu` 4 parallel, `gpu` 1 parallel, `default` 1 parallel, per account |

The group accounts are shared by role and are an interim measure. A per-person account with the
person's own SSH key is the recommended long-term setup; the office/resources manager provisions it
with the reviewed script from `/admin/onboarding` (or `deploy/provision-user.sh`). The responsibility
chair account (`chaircqst@`) is chair-only and cannot guide.

## Quotas (fixed soft/hard, not dynamic)

Quotas are active on `/` with old-style quota files (`usrquota,grpquota` in `/etc/fstab`). They do
not grow automatically; an administrator changes them live with `setquota`.

| Account or group | Soft | Hard | Grace |
|---|---:|---:|---|
| `cqst_prof` (all faculty combined) | 540 GB | 560 GB | 7 days |
| `cqst_student` (all students/staff combined) | 120 GB | 140 GB | 7 days |
| `cqst_server` | 60 GB | 70 GB | 7 days |
| `cqstapp` | unlimited | unlimited | — |
| group `cqst-nas` | 700 GB | 720 GB | 7 days |

A 500 GB professor dataset fits in the 560 GB hard cap, but it consumes almost the whole shared
professor allowance and leaves little room for outputs. The portal database and Supabase storage are
on the same filesystem, so large jobs must leave headroom. Check with:

```bash
quota -s
repquota -s /
```

## Fair use

- Maximum **96 CPU threads**, **22 GB RAM**, **one GPU job** at a time.
- Jobs longer than a few minutes go through Pueue or `tmux`/`screen`.
- A portal batch job records a working directory under the submitter's `/home/<account>` or
  `/srv/cqst/nas/<account>` tree; the portal rejects any other path.
- Large data belongs in the NAS, not the home directory.
- The web process never runs a member's job: `cqst-pueue` drops to `cqst_prof` or `cqst_student`
  before calling Pueue.

## Submission types

| Type | Use it for | Where |
|---|---|---|
| Batch job | Training runs, sweeps, long work; survives logout, queued, fair-use enforced | Portal `/compute` |
| Jupyter notebook | Exploration, plotting, short experiments; runs while the session is open | `http://172.18.72.31:8000` |
| Interactive SSH + tmux | Full shell control and long interactive sessions | `ssh <account>@172.18.72.31` |

## JupyterHub

- URL: `http://172.18.72.31:8000` (campus network only, no TLS by instruction).
- Firewall: UFW allows `8000/tcp` from `10.0.0.0/8`, `172.16.0.0/12` and
  `192.168.0.0/16`, the same ranges as the portal on 3000.
- Allowed logins: `cqst_prof` and `cqst_student` with their shared passwords (delivered in the
  portal's role guide, not stored in this repository).
- If a role server fails with `PermissionError: /home/<account>/.local/share/jupyter`, the parent
  directories are root-owned. `deploy/install-jupyterhub.sh` repairs them; run it or
  `chown -R <account>:<account> /home/<account>/.local`.
- Runs as `root` only to spawn the per-user server; notebooks run as the login account.
- Because the accounts are shared, two people signing in as `cqst_student` share one notebook
  server. For individual isolation use SSH and a per-person account.
- Restart: `systemctl restart jupyterhub`; logs: `journalctl -u jupyterhub`.

## Backups and recovery

- Nightly at 02:30 IST: `/usr/local/sbin/cqst-backup`, timer `cqst-backup.timer`.
- Location: `/var/backups/cqst/<UTC timestamp>/`, root-only.
- Contents: full PostgreSQL dump (all schemas), storage files, application source and `.next`,
  `.env.production`, host configuration, globals, SHA-256 sums.
- Retention: 14 daily, 8 weekly, 6 monthly (hardlinked).
- List: `/usr/local/sbin/cqst-restore --list`.
- Verify without touching production: `/usr/local/sbin/cqst-restore --test` (restores into a scratch
  database, prints profile/auth counts, drops it).
- Restore: `/usr/local/sbin/cqst-restore [timestamp] --yes`. It stops the portal and Supabase
  services, restores the full database into a new database, swaps it in, keeps the old database as
  `postgres_old_<timestamp>`, restores storage and the app, then restarts and health-checks.
- File integrity: `/usr/local/sbin/cqst-integrity` checks the application manifest hourly
  (`cqst-integrity.timer`) and writes failures to `/var/log/cqst-integrity.log` and the portal audit
  log. Run `cqst-integrity --update` only after a reviewed deploy.

## Portal runtime and deploys

- `cqst-portal.service` runs `next start` as `cqstapp`; the source tree is root-owned, read-only to
  the runtime, and `.env.production` is `root:cqstapp 0640`.
- Deploy with `bash deploy/deploy-safe.sh /tmp/cqst-app.tgz` as root. It stops the service, extracts,
  installs, builds, resets permissions and restarts.
- The old `cqst_server` account can read neither `.env.production` nor the source and is no longer in
  the Docker group.
- The portal dispatches compute jobs through `sudo -n /usr/local/sbin/cqst-pueue`; the sudoers entry
  allows only that helper for `cqst_server` and `cqstapp`.

## Mobile app

- Signed Android WebView APK (v1.1, CQST launcher icon):
  `/downloads/CQST_Portal.apk` on the portal and `/opt/cqst-mobile/CQST_Portal.apk` on the host.
- Build: `bash mobile/android/build-apk.sh`. The signing key is
  `/opt/cqst-mobile/cqst.keystore` (root 0600); keep it to ship updates.
- iPhone/desktop use Add to Home Screen; full PWA install still needs HTTPS, which is intentionally
  off.
