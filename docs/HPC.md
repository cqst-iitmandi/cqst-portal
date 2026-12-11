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
| Services | nginx, PM2 (`cqst-nextjs`), Docker, Supabase (db, auth, rest, storage, kong), Pueue |

## Software installed and why

| Software | Why |
|---|---|
| Pueue 3.4.1 | Fair-use scheduler; `cpu` 4 slots, `gpu` 1 slot, `default` 1 slot |
| Python 3.12, pip, venv | QuTiP, Qiskit, NumPy and research code; users create their own environment |
| tmux, screen | Persistent SSH sessions for long runs |
| rsync | File transfer to and from the workstation |
| acl | Shared NAS permissions |
| quota | Per-user NAS caps (installed; not yet enabled on the ext4 mount) |
| jq | Scripting and Pueue JSON output |
| curl, git, gnupg, ca-certificates | Downloads, repositories and signed packages |
| Node.js 22.24, npm 10.9.9 | The portal build and runtime |
| Docker 29.1.3, PM2, Supabase, nginx | Portal, database, auth, storage and reverse proxy |

Not installed by default: JupyterHub (optional; Jupyter runs over an SSH tunnel), MATLAB, COMSOL, LabVIEW (licensed, installed per licence by the resources manager), and SSH hardening (opt-in).

## Accounts and groups

| Item | Value |
|---|---|
| Group accounts | `cqst_prof` (faculty) and `cqst_student` (students, postdocs, project staff, interns). Passwords are delivered role-by-role in `/guide/server` and the onboarding email; they are not stored in this repository. |
| Portal runtime account | `cqst_server` |
| Groups | `cqst`, `cqst-gpu`, `cqst-lab`, `cqst-nas` |
| Shared queue socket | `/run/pueue/pueue.socket` (`cqst_server:cqst`, 0770) |
| NAS | `/srv/cqst/nas/<account>` (`<account>:cqst-nas`, 2770 setgid) |
| Queues | `cpu` 4 parallel, `gpu` 1 parallel, `default` 1 parallel |

The group accounts are shared by role and are an interim measure. A per-person account with the
person's own SSH key is the recommended long-term setup; the office/resources manager provisions it with
the reviewed script from `/admin/onboarding` (or `deploy/provision-user.sh`). The responsibility chair
account (`chaircqst@`) is chair-only and cannot guide.

## Fair use

- Maximum **96 CPU threads**, **22 GB RAM**, **one GPU job** at a time.
- Jobs longer than a few minutes go through Pueue or `tmux`/`screen`.
- Large data belongs in the NAS, not the home directory.
- Quotas are installed but need the ext4 mount to enable `usrquota`; the resources manager owns that
  change and the `setquota` values.

## Operator notes

- The daemon runs as `cqst_server` with `PUEUE_CONFIG_PATH=/etc/pueue/pueue.yml`.
- A wrapper at `/usr/local/bin/pueue` pins the shared config for every user.
- `/etc/tmpfiles.d/cqst-pueue.conf` recreates `/run/pueue` after a reboot.
- The portal reads `COMPUTE_RUNNER=pueue` and `PUEUE_CONFIG_PATH` from `.env.production`.
- The one-time host setup lives in `deploy/setup-cqst-server.sh`; per-user provisioning is
  `deploy/provision-user.sh` and the portal-generated script.
