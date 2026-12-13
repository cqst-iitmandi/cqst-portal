# CQST Portal — on-premise deployment

Target: a single Linux server at **172.18.72.31**. Everything runs locally: database,
storage, auth and the application. No cloud dependency except the Gmail account used to
send mail.

> **As deployed:** the live portal runs under **systemd** as `cqst-portal`
> (`/opt/cqst-services/cqst-portal`, user `cqstapp`, port 3000) with the local Supabase
> containers. Deploy and roll back with [`deploy-safe.sh`](./deploy-safe.sh); the
> authoritative procedure and the health-check contract are in
> [../docs/DEPLOYMENT.md](../docs/DEPLOYMENT.md). The Docker Compose path further down is
> a supported alternative, not the production layout.

## What runs

| Component                        | How it runs                                          | Port (host)         |
| -------------------------------- | ---------------------------------------------------- | ------------------- |
| Postgres                         | `supabase_db_cqst-portal`                            | 54322 (loopback)    |
| GoTrue (auth)                    | `supabase_auth_cqst-portal`                          | via Kong            |
| PostgREST                        | `supabase_rest_cqst-portal`                          | via Kong            |
| Storage API                      | `supabase_storage_cqst-portal`                       | via Kong            |
| Kong (API gateway)               | `supabase_kong_cqst-portal`                          | 54321 (loopback)    |
| **Portal app (production)**      | systemd `cqst-portal`, user `cqstapp` (`next start`) | 3000                |
| Portal app (Compose alternative) | `cqst-portal` container                              | 3000 (host network) |
| Caddy (Compose alternative)      | `cqst-edge`                                          | **80** (public)     |

Studio, analytics, realtime, the mail catcher and the edge runtime are disabled in
`supabase/config.toml` — they are not required and only consume memory.

## Production deploy (systemd)

Run as root on the server:

```bash
bash deploy/deploy-safe.sh /tmp/cqst-app.tgz    # build in staging, then swap
bash deploy/deploy-safe.sh --rollback           # restore the previous release
```

- The tarball is extracted and built in `/opt/cqst-services/releases/staging-*` while the
  **live release keeps serving**. A failed `npm ci` or build changes nothing.
- Only a fully built tree is moved into `/opt/cqst-services/cqst-portal`. The tree it
  replaces is kept at `/opt/cqst-services/releases/previous`.
- If the health check fails after the swap, the script stops the service, restores
  `previous`, starts it and re-checks it. `--rollback` does the same swap manually.
- The health gate is **liveness** (process + database + storage). Mail, cron and signing
  configuration are optional, so an unfilled `GMAIL_APP_PASSWORD` cannot fail a good
  deploy. See [../docs/DEPLOYMENT.md](../docs/DEPLOYMENT.md#health-checks).
- Deleted files really disappear: the new tree is not extracted over the old one.

Health probes:

```bash
curl -s http://127.0.0.1:3000/api/health                                  # {"ok":true}
curl -s -H "x-health-secret: $CRON_SECRET" http://127.0.0.1:3000/api/health | jq .
```

## Mail dispatcher

The outbox is drained by a systemd timer. It must run as `cqstapp` (the group that can
read `.env.production`), and it fails loudly instead of exiting 0 when the secret is
unreadable.

```bash
sudo bash deploy/set-cron-secret.sh        # CRON_SECRET, file kept root:cqstapp 0640
sudo bash deploy/install-email-timer.sh    # unit runs as cqstapp, every 2 minutes
systemctl status cqst-email-dispatch.timer
journalctl -u cqst-email-dispatch --since -15m
```

An optional root-owned override lives at `/etc/cqst/email-dispatch.env`
(`root:cqstapp 0640`, `CRON_SECRET=…`); the unit loads it when present.

## Prerequisites on the server

```bash
# Docker + compose
curl -fsSL https://get.docker.com | sh
sudo usermod -aG docker "$USER"

# Node 22 (only for the Supabase CLI)
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt-get install -y nodejs
sudo npm i -g supabase
```

## Docker Compose (alternative)

First deployment of the Compose stack (not the production layout):

```bash
sudo mkdir -p /opt/cqst-portal && sudo chown "$USER" /opt/cqst-portal
git clone https://github.com/cqst-iitmandi/cqst-portal.git /opt/cqst-portal
cd /opt/cqst-portal

# 1. Bring up the local Supabase stack (applies migrations + reference seed).
supabase start

# 2. Generate deploy/.env from the stack keys and fresh secrets.
GMAIL_APP_PASSWORD='xxxxxxxxxxxxxxxx' bash deploy/write-env.sh

# 3. Build and start the app + Caddy.
docker compose -f deploy/docker-compose.yml up -d --build

# 4. Create the first administrator.
#    Dashboard: http://172.18.72.31  (Authentication → Users → Add user)
#    then promote:
DATABASE_URL="postgresql://postgres:postgres@127.0.0.1:54322/postgres" \
ADMIN_EMAIL=cqst.internal@gmail.com \
  node scripts/promote-admin.mjs
```

Open **http://172.18.72.31**. Sign in, change the password, enable MFA.

## Supabase auth settings

`supabase/config.toml` is the source of truth for the local stack:

- `site_url = http://localhost:3000` → change to `http://172.18.72.31` for the server.
- `additional_redirect_urls` → include `http://172.18.72.31/auth/callback`.
- sign-ups stay disabled; accounts are invitation-only.

Edit those two values, then `supabase stop && supabase start`.

## Backups — nightly, 14 daily / 8 weekly / 6 monthly

The live host installs the timer from `deploy/cqst-backup` and `deploy/cqst-restore`:

```bash
sudo install -m 0755 deploy/cqst-backup /usr/local/sbin/cqst-backup
sudo install -m 0755 deploy/cqst-restore /usr/local/sbin/cqst-restore
sudo install -m 0755 deploy/cqst-integrity /usr/local/sbin/cqst-integrity
sudo systemctl enable --now cqst-backup.timer cqst-integrity.timer
```

- Runs daily at 02:30 into `/var/backups/cqst/<UTC timestamp>/`.
- Full database dump (all schemas), storage files, application source/`.next`, env, host config,
  deploy state (commit, `BUILD_ID`, env mode) and SHA-256 sums.
- Verify without touching production: `sudo cqst-restore --test`.
- Restore: `sudo cqst-restore [timestamp] --yes` (keeps the old database as `postgres_old_<ts>`).
- Integrity: `sudo cqst-integrity` hourly; update the manifest only after a reviewed deploy.

## Operations

| Task                    | Command                                                                                  |
| ----------------------- | ---------------------------------------------------------------------------------------- |
| Health (liveness)       | `curl -s http://172.18.72.31:3000/api/health`                                            |
| Health (detail, secret) | `curl -s -H "x-health-secret: $CRON_SECRET" http://172.18.72.31:3000/api/health`         |
| Logs (systemd)          | `journalctl -u cqst-portal -f`                                                           |
| Restart (systemd)       | `systemctl restart cqst-portal`                                                          |
| Deploy                  | `bash deploy/deploy-safe.sh /tmp/cqst-app.tgz` (root)                                    |
| Roll back               | `bash deploy/deploy-safe.sh --rollback` (root)                                           |
| Mail dispatcher         | `systemctl status cqst-email-dispatch.timer` / `journalctl -u cqst-email-dispatch -n 50` |
| Logs (Compose)          | `docker logs -f cqst-portal`                                                             |
| Update (Compose)        | `git pull && docker compose -f deploy/docker-compose.yml up -d --build`                  |
| DB shell                | `docker exec -it supabase_db_cqst-portal psql -U postgres`                               |

## Security notes

- Only port 80 is public. Postgres, auth, REST, storage and Kong bind to loopback.
- `/auth`, `/rest`, `/storage` are proxied by Caddy so the browser sees one origin.
- `deploy/.env` is `chmod 600` and never committed.
- The app container runs read-only, drops all capabilities, and runs as a non-root user.
- Caddy sets `X-Frame-Options: DENY`, `nosniff`, and a strict referrer policy.

## Workstation accounts and fair-use queues

The portal only _generates_ per-user scripts — it never connects to the server or
runs anything. An `office`, `chair` or `super_admin` admin downloads the script
from `/admin/onboarding/[id]`, reviews it, and runs it as root.

```bash
sudo bash deploy/configure-pueue-isolation.sh   # per-account Pueue daemons (replaces the shared daemon)
sudo bash deploy/enable-quotas.sh               # active soft/hard quotas
sudo bash deploy/install-jupyterhub.sh          # browser notebooks
sudo bash deploy/provision-user.sh --username alice --tier gpu \
  --groups cqst,cqst-gpu --ssh-key-file /root/alice.pub --nas
```

`deploy/setup-cqst-server.sh` is the pre-2026-12-11 bare-host script; it creates the
old single shared Pueue daemon, so it is not re-run on the live host.
Groups (`cqst`, `cqst-gpu`, `cqst-lab`, `cqst-nas`), the Pueue `cpu`/`gpu`
queues, the 96 CPU / 22 GB / 1 GPU fair-use caps, NAS quotas, optional
JupyterHub and the SSH hardening order are documented in
[../docs/SERVER-PROVISIONING.md](../docs/SERVER-PROVISIONING.md).

## Troubleshooting

| Symptom                                    | Check                                                                                       |
| ------------------------------------------ | ------------------------------------------------------------------------------------------- |
| 502 from Caddy                             | `docker logs cqst-portal` — the app failed to start                                         |
| Login fails with `email_provider_disabled` | `[auth.email] enabled` must be `true`; registrations are disabled by `[auth] enable_signup` |
| Emails not sent                            | `GMAIL_APP_PASSWORD` in `deploy/.env`; Gmail requires 2-step verification                   |
| Outbox not draining                        | `journalctl -u cqst-email-dispatch -n 50`; a failed run is non-zero, not a silent success   |
| Health reports `storage: false`            | `supabase_storage_cqst-portal` not running                                                  |
| Backup "storage volume not found"          | `docker volume ls` and set `STORAGE_VOLUME`                                                 |

> **Authoritative steps:** [../docs/DEPLOYMENT.md](../docs/DEPLOYMENT.md) and
> [../docs/RUNBOOK.md](../docs/RUNBOOK.md).
