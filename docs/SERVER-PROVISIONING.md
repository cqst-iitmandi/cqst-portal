# CQST server provisioning runbook

How a new member gets a Linux account on the CQST GPU workstation, and how the
machine itself is rebuilt from a bare Ubuntu install. This covers the
`deploy/setup-cqst-server.sh` and `deploy/provision-user.sh` scripts and the
onboarding record the portal keeps in `public.server_provisioning`.

Related documents: [DEPLOYMENT.md](./DEPLOYMENT.md) (portal stack, systemd,
Supabase), [SECURITY.md](./SECURITY.md) (data policy), [AS-BUILT.md](./AS-BUILT.md)
(what the portal currently does).

---

## 1. Safety model — the portal generates, a human runs

**The application never connects to the server, never executes a script and
never holds a root credential.** This is a design constraint, not a missing
feature.

```
office approves application
        │
        ▼
portal builds the script text  ──►  server_provisioning.script
(status: 'scripted')                 /admin/onboarding/[id]
        │                                    │
        │  no network path                   │ office/super admin downloads,
        ▼                                    ▼ reads it, then runs it as root
   (nothing happens)              bash provision-<user>.sh
                                             │
                                             ▼
                                  account, key, NAS, groups, Pueue queue
                                             │
                                             ▼
                                  admin marks applied in the portal
                                  (status: 'applied', applied_by/applied_at)
```

Rules that follow from this:

1. The generated script is **reviewed by a person** before it runs. The
   download button is a convenience, not an execution channel.
2. Only `office`, `chair` and `super_admin` can approve an application and
   therefore generate its script (`ADMIN_ROLES` in
   `src/server/actions/onboarding-admin.ts`). `resources_manager` may read
   provisioning records but cannot approve — see the RBAC matrix in
   [ROLES.md](./ROLES.md).
3. The script contains a **public** SSH key, a username, a tier and a group
   list. It never contains a password, private key or API token. If a generated
   script ever contains something else, treat it as a bug and do not run it.
4. The generated script is self-contained (it downloads nothing and calls no
   service), but it follows the same account shape as
   `deploy/provision-user.sh`: validated username, groups from a fixed
   allow-list, a single-line public key, a fixed NAS path. The template is the
   reviewed, executable equivalent — use it for manual provisioning and to
   diff a generated script. Postgres being wrong cannot create a `root`-named
   account because both sides apply the same regex.
5. Execution is audited by the admin's shell history and, when the build
   records it, by `server_provisioning.applied_by` / `applied_at` in the portal.

The canonical account shape both paths must produce:

```
user <name>, shell /bin/bash, home /home/<name>
groups            cqst [, cqst-gpu] [, cqst-lab] [, cqst-nas when NAS]
~/.ssh            0700 <name>:<name>
authorized_keys   0600 <name>:<name>, public key only
/srv/cqst/nas/<name>  2770 <name>:cqst-nas
Pueue queue       gpu when a GPU was requested, else cpu
```

The app-side builder is `src/server/services/provisioning.ts`. The executable
template is:

```bash
provision-user.sh --username <name> --tier cpu|gpu|high_memory \
  --groups cqst[,cqst-gpu,...] [--nas] [--ssh-key-file -]
```

Keep the two in sync: a new group, tier or flag is a change to the builder, the
template and this document in one commit. Do not invent an argument shape in
only one place.

---

## 2. The machine

| Item | Value |
| --- | --- |
| Host | CQST workstation / portal server (single box) |
| CPU | AMD EPYC 9534, 128 threads |
| RAM | 30 GiB |
| GPU | NVIDIA RTX A1000, 8 GB (one) |
| OS | Ubuntu 22.04 or 24.04 LTS, x86_64 |
| Portal | `/opt/cqst-services/cqst-portal`, systemd service `cqst-portal` (user `cqstapp`), port 3000 |
| App account | `cqst_server` (owns the Pueue daemon and its socket) |

Do not put passwords or the production address in this repository. Use the
values from the machine's own `/etc/hostname` and the deployment record.

### Prerequisites checklist

- [ ] Root or `sudo` on the target host, and console/IPMI access in case SSH is
      misconfigured.
- [ ] The portal is already deployed and `/api/health` returns `ok` (see
      DEPLOYMENT.md). Provisioning is independent of the app, but the admin
      downloads the script from it.
- [ ] Outbound HTTPS works (Pueue release download, pip for JupyterHub).
- [ ] At least one human account already has a working public key, so SSH
      hardening cannot lock the box.
- [ ] You know which local account the app runs as (default `cqst_server`).

---

## 3. One-time server setup

Run from a checkout of this repository **on the server**, as root:

```bash
sudo bash deploy/setup-cqst-server.sh
```

The script is idempotent **on a bare rebuild**. Re-running it after a partial failure
repairs state; it never deletes accounts or directories.

> **Historical path.** `deploy/setup-cqst-server.sh` provisions a bare Ubuntu host and
> creates the old single shared Pueue daemon as `cqst_server`. The live host moved to
> one daemon per login account on 2026-12-11, so do not re-run it on the current host.
> Host changes now use `deploy/configure-pueue-isolation.sh`,
> `deploy/enable-quotas.sh` and `deploy/install-jupyterhub.sh`; see
> [DEPLOYMENT.md](./DEPLOYMENT.md) for the current one-time block.

### What each stage does

| Stage | Action | Idempotency |
| --- | --- | --- |
| 1 | `apt-get install` tmux, screen, `python3`/`pip`/`venv`, git, rsync, acl, quota, jq | apt is a no-op when satisfied |
| 2 | Creates system groups `cqst`, `cqst-gpu`, `cqst-lab`, `cqst-nas` | `getent group` before `groupadd` |
| 3 | Installs Pueue from the pinned GitHub release, writes `pueued.service` as `PUEUE_USER`, creates `cpu`/`gpu` groups | version check; `group add` errors ignored; running daemon is not restarted |
| 4 | Creates `/srv/cqst/nas`, `root:cqst-nas`, mode `2770` | `install -d` + explicit `chown`/`chmod` |
| 5 | SSH hardening drop-in — **only** with `APPLY_SSH_HARDENING=1` | compares file, validates with `sshd -t`, removes on failure |
| 6 | JupyterHub venv + config + disabled unit — **only** with `INSTALL_JUPYTERHUB=1` | reuses an existing venv, rewrites config only when requested |
| 7 | Prints `id cqst`, `getent group cqst-gpu`, `pueue status`, `ls -ld /srv/cqst/nas` | read-only |
| 8 | Prints next steps | read-only |

### Knobs

| Variable | Default | Meaning |
| --- | --- | --- |
| `CQST_ROOT` | `/srv/cqst` | Parent of the NAS tree |
| `CQST_NAS_DIR` | `/srv/cqst/nas` | NAS root; per-user dirs live below it |
| `PUEUE_USER` | `cqst_server` | Account that owns the daemon and socket |
| `PUEUE_VERSION` | `v3.4.1` | Pinned Pueue release |
| `PUEUE_CPU_SLOTS` | `4` | Concurrent jobs in the `cpu` queue |
| `PUEUE_GPU_SLOTS` | `1` | Concurrent jobs in the `gpu` queue |
| `APPLY_SSH_HARDENING` | `0` | Write and reload the sshd drop-in |
| `SSH_HARDENING_FORCE` | `0` | Apply hardening even with no key found (console required) |
| `INSTALL_JUPYTERHUB` | `0` | Install the hub, never start it |
| `JUPYTERHUB_ADMINS` | `$PUEUE_USER` | Comma-separated hub admins |
| `JUPYTERHUB_PORT` | `8000` | Loopback port for the hub |
| `CQST_SKIP_APT_UPDATE` | `0` | Skip `apt-get update` on an air-gapped run |

---

## 4. Group and tool taxonomy

### Linux groups

| Group | Who is in it | Grants |
| --- | --- | --- |
| `cqst` | Every CQST member with a server account | Base access: SSH login (`AllowGroups cqst` once hardened), home directory, CPU queue |
| `cqst-gpu` | Members approved for GPU work | Use of the RTX A1000: prompts `gpu` Pueue queue, `CUDA_VISIBLE_DEVICES=0` |
| `cqst-lab` | Members inducted into shared lab instruments/data | Read/write on shared lab directories (created by the lab owner, not by this script) |
| `cqst-nas` | Members with a NAS directory, plus backup jobs and admins | Owning group of `/srv/cqst/nas` and of each per-user directory. Added automatically when storage is requested. |

`cqst` being the only group in `AllowGroups` is deliberate: `cqst-gpu`,
`cqst-lab` and `cqst-nas` are authorisation groups for resources, not a second
way to log in. The hardening step adds every existing key holder to `cqst`
before writing the drop-in.

### Compute tiers

The tier comes from the onboarding record (`onboarding_applications.compute_tier`,
copied to `server_provisioning.compute_tier`) and is one of:

| Tier | Default groups | Pueue queue | Intended use |
| --- | --- | --- | --- |
| `cpu` | `cqst` | `cpu` | Alignment, simulations, data wrangling |
| `gpu` | `cqst`, `cqst-gpu` | `gpu` | CUDA training/inference on the 8 GB A1000 |
| `high_memory` | `cqst` | `cpu` | Jobs that need the large-memory lane; memory is capped per job in the portal, not by Pueue |

`--groups` adds extra groups on top of the tier defaults; it cannot remove
`cqst`.

### Tool map (what is installed where)

| Tool | Scope | Where |
| --- | --- | --- |
| tmux, screen | Shared | apt, available to every account |
| Python 3 + venv/pip | Shared | apt; users create their own venvs under `$HOME` |
| Pueue client/daemon | Shared | `/usr/local/bin`, systemd unit `pueued` |
| CUDA driver + RTX A1000 | Shared | Host driver, pre-existing; not installed by this script |
| JupyterHub | Optional, shared service | `/opt/cqst/jupyterhub/venv`, config in `/etc/jupyterhub` |
| NAS storage | Per user | `/srv/cqst/nas/<username>` |
| Domain tools (conda envs, R, MATLAB, …) | Per project | Installed by the member in their own home/venv; record the decision in `server_provisioning.notes`, never in the script |

Because per-user software is not part of account creation, the provisioning
script does **not** install packages for a person. If an approved request needs
a system package, that is a separate, reviewed `apt-get install` by an
administrator and a note on the provisioning record.

---

## 5. Fair-use caps

The workstation is shared. The portal enforces a 75% ceiling per job, leaving
headroom for the OS, the portal and interactive work.

| Resource | Machine total | Per-job cap (75%) | Enforcement |
| --- | --- | --- | --- |
| CPU threads | 128 | **96** | Portal validates and exports `OMP_NUM_THREADS`, `MKL_NUM_THREADS`, `OPENBLAS_NUM_THREADS` |
| RAM | 30 GiB | **22 GB** | Portal validates; Pueue does not enforce memory |
| GPU | 1 x RTX A1000 8 GB | **1 GPU** | `gpu` queue runs one job at a time; non-GPU jobs get `CUDA_VISIBLE_DEVICES=""` |

Practical consequences:

- Pueue serialises *queues*, not resources. `cpu` allows 4 concurrent jobs and
  `gpu` allows 1, but two CPU jobs can each ask for 96 threads. The caps are
  enforced at submission (`src/server/actions/compute.ts`) and by convention
  for shell users. If hard isolation becomes necessary, wrap tasks in
  `systemd-run --scope -p CPUQuota=... -p MemoryMax=...` rather than lowering
  the queue slots.
- `high_memory` jobs share the `cpu` queue. The portal's 22 GB ceiling is the
  guardrail; do not add a second memory queue in Pueue, because Pueue cannot
  account for memory.
- `pueue status` is the source of truth for what is running. `pueue log <id>`
  is what the portal shows for a job.

---

## 6. Pueue: one daemon, one socket owner

Pueue is per-user: the client talks to a Unix socket in the daemon owner's
runtime directory. The portal submits jobs by shelling out to `pueue`, so the
daemon must run as the same account as the portal (default `cqst_server`).

- Unit: `/etc/systemd/system/pueued.service`, `User=$PUEUE_USER`.
- Not restarted by the setup script while active, so queued jobs survive a
  re-run. Reboot survival comes from `systemctl enable pueued`.
- Manual start (if systemd is unavailable):
  `sudo -u cqst_server pueued -d`
- Groups: `cpu` (4 slots) and `gpu` (1 slot). Create/repair by hand:
  ```bash
  sudo -u cqst_server pueue group add cpu
  sudo -u cqst_server pueue parallel 4 --group cpu
  sudo -u cqst_server pueue group add gpu
  sudo -u cqst_server pueue parallel 1 --group gpu
  ```
- A human logging in as `alice` and running plain `pueue add` talks to
  *alice's* (non-existent) daemon and fails. Members submit through the portal,
  or with:
  ```bash
  sudo -u cqst_server pueue add --group gpu -- <command>
  ```
  Document this on the account hand-out; do not give members the
  `cqst_server` password or shell.

Verification:

```bash
systemctl status pueued --no-pager
sudo -u cqst_server pueue status
```

---

## 7. NAS layout and quotas

```
/srv/cqst/nas              root:cqst-nas   2770   (setgid)
/srv/cqst/nas/<username>   <user>:cqst-nas 2770   (created by provision-user.sh)
/srv/cqst/archive          root:root       0700   (rollback archives, admin-only)
```

- The setgid bit makes new files inherit `cqst-nas`, so backups and quota
  reporting see one stable group even when a user's primary group differs.
- A member with storage is added to `cqst-nas`, because both the generated
  script and the template do that. Consequence: `2770` lets fellow members
  write inside `/srv/cqst/nas/<someone-else>`. Treat the NAS as **centre-shared
  storage**, not a private drive; SECURITY.md's data classification applies.
  If one person must not share, drop `cqst-nas` from their groups after
  provisioning and set their directory to `0700 <user>:<user>` — root and
  backups still have access.
- Per-user directories are created only by `deploy/provision-user.sh` (or the
  script the portal generates). The setup script deliberately stops at the
  parent.
- Project/lab shares belong under `/srv/cqst/lab` and are managed by the lab
  owner; do not widen `cqst-nas` for them.

### Quotas

`deploy/setup-cqst-server.sh` installs `quota` and reports whether the
filesystem has quotas enabled. It does not enable them, because that requires
an `/etc/fstab` change and a remount.

ext4/xfs user quotas:

```bash
# 1. add usrquota,grpquota (ext4) or prjquota/uqnoenforce (xfs) to the NAS mount
sudoedit /etc/fstab
sudo mount -o remount /srv/cqst

# 2. initialise and enable (ext4)
sudo quotacheck -cugm /srv/cqst
sudo quotaon /srv/cqst

# 3. cap one user at 50 GiB (soft 95% = 47.5 GiB), values are 1K blocks
sudo setquota -u alice 49807360 52428800 0 0 /srv/cqst

# inspect
sudo repquota -s /srv/cqst
```

XFS project quotas are the better fit for a NAS tree; the equivalent is
`xfs_quota -x -c 'project -s -p /srv/cqst/nas/alice 1001'` after defining the
project in `/etc/projects` and `/etc/projid`. Whichever mechanism is used:

- apply the same cap through `provision-user.sh --nas-quota-gb 50` so new
  accounts are consistent;
- record the number in `server_provisioning.notes`;
- verify with `repquota`/`xfs_quota -c 'report -h'` after the first account.

If quotas are unavailable, say so in the account hand-out and include
`/srv/cqst/nas` in the backup rotation instead of promising a cap.

---

## 8. SSH hardening (opt-in, last)

Default: **off**. Password authentication stays on until key login is proven
for every human account, including the portal admin.

```bash
# only after every cqst member has a working key
sudo APPLY_SSH_HARDENING=1 bash deploy/setup-cqst-server.sh
```

The drop-in `/etc/ssh/sshd_config.d/99-cqst-hardening.conf` sets:

```
PasswordAuthentication no
KbdInteractiveAuthentication no
PubkeyAuthentication yes
PermitRootLogin prohibit-password
X11Forwarding no
AllowGroups cqst
MaxAuthTries 4
```

Guardrails in the script:

- Refuses to write the drop-in when no `cqst` member has an
  `~/.ssh/authorized_keys` (override: `SSH_HARDENING_FORCE=1`, console needed).
- Adds any key holder who is not yet in `cqst` to that group first, because
  `AllowGroups cqst` would otherwise lock them out.
- Runs `sshd -t`; on failure it deletes the drop-in and leaves the old config.
- Does not restart sshd — it reloads, so existing sessions survive.

Rollout order: provision one key-holding admin → test a second session → run
with the flag → **keep the first session open** → open a third session → only
then close the spare.

Rollback:

```bash
sudo rm /etc/ssh/sshd_config.d/99-cqst-hardening.conf
sudo sshd -t && sudo systemctl reload ssh
```

`X11Forwarding no` is intentional: the server is a compute node, GUI work goes
through JupyterHub or a forwarded tunnel that the user opens deliberately.

---

## 9. Optional JupyterHub

Not installed by default and **never started by the setup script**. It binds to
`127.0.0.1` and is useless — and unsafe — without TLS in front.

```bash
sudo INSTALL_JUPYTERHUB=1 JUPYTERHUB_ADMINS=cqst.internal@gmail.com \
  bash deploy/setup-cqst-server.sh
```

What it does:

- Creates a venv at `/opt/cqst/jupyterhub/venv` and pip-installs `jupyterhub`,
  `jupyterlab` and `nativeauthenticator`.
- Writes `/etc/jupyterhub/jupyterhub_config.py`:
  - `NativeAuthenticator` (PAM-backed local accounts, sign-up requires admin
    approval) instead of open sign-up;
  - `LocalProcessSpawner`, one notebook server per Linux account;
  - `Spawner.environment` carries the same 96-thread / GPU-0 fair-use caps;
  - state in `/var/lib/jupyterhub`.
- Writes but does **not** enable `/etc/systemd/system/jupyterhub.service`
  (runs as root because `LocalProcessSpawner` must create user processes).

Before starting it:

1. Terminate TLS in front of `127.0.0.1:8000` with Caddy or nginx (see
   `deploy/Caddyfile` for the pattern) and restrict it to the campus network.
2. Provision the human accounts first; NativeAuthenticator authorises existing
   Linux users and spawns their notebooks as them.
3. Set an admin and test one sign-in. Then:
   ```bash
   sudo systemctl enable --now jupyterhub
   sudo journalctl -u jupyterhub -f
   ```
4. If TLS or account mapping is not ready, leave the unit disabled. A hub on
   plain HTTP is worse than no hub.

---

## 10. Provisioning a person from the portal

### 10.1 Generate

1. Sign in as `office`, `chair` or `super_admin`.
2. Open **Admin → Onboarding → application → `/admin/onboarding/[id]`**.
3. Confirm the record: institute email verified, guide approved, office
   decision `approved`, requested tier/groups/tools sensible.
4. The script is built during approval (`approveOnboardingApplication`), stored
   in `server_provisioning.script` and shown on the detail page with
   `status='scripted'`. Use **Download** to save it; the download is a
   client-side copy of that stored text, not a request to the server.

### 10.2 Review checklist (do not skip)

Read the downloaded file before running it. Whether it is the self-contained
script from the portal or a call to `deploy/provision-user.sh`, it must contain
only these things:

- [ ] The account name (`USERNAME='...'` or `--username`) matching
      `^[a-z][a-z0-9_-]{2,15}$`, derived from the institute email, not free
      text from the applicant.
- [ ] The tier from the approved record (`cpu`, `gpu`, `high_memory`), or
      `--tier` with that value.
- [ ] Group lines / `--groups` limited to `cqst`, `cqst-gpu`, `cqst-lab`, plus
      `cqst-nas` only when storage was requested — never `sudo`, `docker`,
      `adm`, `wheel` or `root`.
- [ ] A single **public** key on one line inside the `authorized_keys` heredoc
      (or `--ssh-key-file` pointing at one); no private key, no password, no
      token.
- [ ] `useradd` with a normal home and shell — no `-o`, `-u 0`, `-G sudo`, no
      `sudoers` edit.
- [ ] NAS path exactly `/srv/cqst/nas/$USERNAME` (or `--nas`), and nothing
      outside `/home` and `/srv/cqst/nas`.
- [ ] Pueue lines only add the `cpu`/`gpu` groups; no `pueue clean -g` that
      would wipe other members' history.
- [ ] No `curl | bash`, no network fetch, no database access, no `rm -rf`, no
      `chmod 777`.

If any box fails, do not run it. Fix the application record through the portal,
regenerate, and keep the bad script attached to the ticket.

### 10.3 Run as root on the server

Copy the script to the server over your own SSH session (scp or paste through
the console). Never let the portal's web process write it to disk on the
server.

```bash
# as root on the workstation, after your own scp/paste
less /root/provision-<username>.sh          # second read, on the server
bash /root/provision-<username>.sh
```

The script prints a summary with the final group list, home directory, NAS path
and Pueue queue (the template also prints the UID). All of those must match the
approved record.

### 10.4 Verify

```bash
id <username>
getent group cqst-gpu
sudo ls -ld /srv/cqst/nas/<username>        # expect <user>:cqst-nas 2770
sudo -u <username> test -w /srv/cqst/nas/<username> && echo "nas writable"
sudo -u cqst_server pueue status             # user's queue exists
```

Then ask the member to log in with their key:

```bash
ssh <username>@<server>
```

Only after a successful login should the record move to `applied`. If the
installed build exposes an **Applied** action, use it: the portal stores
`applied_by` and `applied_at`, and there is no remote callback. If it does not,
record the operator and date in `server_provisioning.notes` and in the ticket —
never hand-edit the database.

### 10.5 Manual fallback

If the portal is unavailable, the same result comes from the template:

```bash
sudo bash deploy/provision-user.sh \
  --username alice \
  --tier gpu \
  --groups cqst,cqst-gpu \
  --ssh-key-file /root/alice.pub \
  --nas
```

The template is idempotent: re-running repairs groups, key and permissions
without duplicating the account.

### 10.6 Known differences between the generated script and the template

Both produce the same account, but they are intentionally not byte-identical:

| Aspect | Portal-generated script | `deploy/provision-user.sh` |
| --- | --- | --- |
| NAS directory mode | `750` | `2770` setgid (deployment standard) |
| SSH key | overwrites `authorized_keys` with the approved key | appends only if the exact key is absent |
| Group creation | `groupadd` if the group is missing | warns and creates it too |
| Pueue call | `pueue group add` as the invoking user | runs as `PUEUE_USER` (the daemon owner) |
| Output | group list, NAS path, queue | UID, groups, home, NAS, queue |

`deploy/provision-user.sh` is the stricter form, and it is the one that repairs
permissions when re-run. If an account was created from the generated script,
running the template once with the same username/tier normalises the NAS
directory to `2770` and confirms the queue. Keep the difference in mind when
reviewing; the generated script's `750` is still correct for the owner, just
less consistent with the documented layout.

---

## 11. Rolling back an account

Used when an application is withdrawn, a member leaves, or a script was run on
the wrong person. Do this in order; the archive step is not optional.

```bash
USER=alice

# 1. Stop their work and record it.
loginctl list-sessions | grep "$USER"
sudo pkill -u "$USER" || true
sudo -u cqst_server pueue status            # note/remove their task ids
# sudo -u cqst_server pueue remove <id> ...

# 2. Archive the NAS directory (admin-only location).
sudo install -d -m 0700 -o root -g root /srv/cqst/archive
sudo tar -czf "/srv/cqst/archive/${USER}-$(date -u +%Y%m%dT%H%M%SZ).tar.gz" \
  -C /srv/cqst/nas "$USER"
sudo sha256sum "/srv/cqst/archive/${USER}-"*.tar.gz | sudo tee -a /srv/cqst/archive/SHA256SUMS
sudo tar -tzf "/srv/cqst/archive/${USER}-"*.tar.gz >/dev/null   # integrity check

# 3. Remove the account and its home (NOT the NAS tree).
sudo userdel -r "$USER"

# 4. Remove the NAS directory only after the archive verifies.
sudo rm -rf "/srv/cqst/nas/${USER}"

# 5. Confirm.
getent passwd "$USER" || echo "account removed"
sudo ls -ld "/srv/cqst/nas/${USER}" 2>/dev/null || echo "nas dir removed"
```

Notes:

- `userdel -r` removes the home directory and mail spool. It never touches
  `/srv/cqst/nas`, which is why step 2 exists.
- Removing a Pueue group is not part of rollback: `cpu`/`gpu` are shared. Only
  the person's tasks and account go away.
- If the person returns, re-running provisioning recreates the account with the
  same UID only if UIDs are managed deliberately; otherwise restore the archive
  into the new directory and note the UID change.
- The portal record is the authority for access: deactivate the profile and set
  `server_provisioning.notes` with the archive path and date. Do not delete the
  row — the audit trail is the point.
- Keep archives for the retention period in [SECURITY.md](./SECURITY.md); do not
  copy them into the repository or attach them to email.

---

## 12. Troubleshooting

| Symptom | Check |
| --- | --- |
| `pueue: command not found` | Stage 3 did not run, or `/usr/local/bin` is not in `PATH` for that user |
| `pueue status` fails as the portal user | `systemctl status pueued`; the daemon must run as `PUEUE_USER` (default `cqst_server`), not root |
| A member's `pueue add` fails | Expected: the socket belongs to `cqst_server`. Use the portal or `sudo -u cqst_server pueue add` |
| `group add cpu` says the group exists | Not an error; `|| true` in the script is deliberate |
| `ls -ld /srv/cqst/nas` shows the wrong group | `sudo chown root:cqst-nas /srv/cqst/nas && sudo chmod 2770 /srv/cqst/nas` |
| New files ignore the NAS group | setgid bit lost — `sudo chmod 2770 <dir>` |
| Provisioning fails with “group does not exist” | Run `deploy/setup-cqst-server.sh` first; `--groups` may only name existing groups |
| SSH refuses the new key | `~/.ssh` 700, `authorized_keys` 600, owned by the user; check `sshd -T \| grep -i allowgroups` |
| Hardening locked someone out | Restore console access, delete the drop-in, reload ssh (section 8) |
| `INSTALL_JUPYTERHUB=1` pip fails | No outbound network; install `jupyterhub`/`nativeauthenticator` from an internal mirror, or leave the hub off |
| JupyterHub login works, notebook 500s | `LocalProcessSpawner` needs the hub as root; check `journalctl -u jupyterhub` and that the Linux account exists |
| NAS quota “not enabled” | `/etc/fstab` lacks `usrquota`/`prjquota`; remount and `quotaon` (section 7) |

---

## 13. Change control

- Both scripts are versioned with the repository. Change them in a PR, run
  `bash -n` on each, and re-run the setup script on a test host before the
  production workstation.
- `src/server/services/provisioning.ts` must keep emitting the argument shape
  in section 1. A new flag is added here, in `provision-user.sh` and in the
  generator in the same change.
- Never add a secret, a real password, the production IP credential, a private
  key or a raw customer record to this document or to either script.
- This runbook does not cover the portal stack itself: systemd, Supabase, nginx and
  backups stay in [DEPLOYMENT.md](./DEPLOYMENT.md).
