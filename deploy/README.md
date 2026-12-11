# CQST Portal — on-premise deployment

Target: a single Linux server at **172.18.72.31**. Everything runs locally: database,
storage, auth and the application. No cloud dependency except the Gmail account used to
send mail.

## What runs

| Component | Container | Port (host) |
|---|---|---|
| Postgres | `supabase_db_cqst-portal` | 54322 (loopback) |
| GoTrue (auth) | `supabase_auth_cqst-portal` | via Kong |
| PostgREST | `supabase_rest_cqst-portal` | via Kong |
| Storage API | `supabase_storage_cqst-portal` | via Kong |
| Kong (API gateway) | `supabase_kong_cqst-portal` | 54321 (loopback) |
| **Portal app** | `cqst-portal` | 3000 (host network) |
| **Caddy** | `cqst-edge` | **80** (public) |

Studio, analytics, realtime, the mail catcher and the edge runtime are disabled in
`supabase/config.toml` — they are not required and only consume memory.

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

## First deployment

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

## Backups — nightly, 30-day retention

```bash
sudo mkdir -p /var/backups/cqst
sudo cp deploy/cqst-backup.service deploy/cqst-backup.timer /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now cqst-backup.timer
```

- Runs daily at 02:00, writes `db_*.dump`, `storage_*.tar.gz`, `config_*.tar.gz`.
- Verifies each dump with `pg_restore --list` before pruning.
- Deletes files older than 30 days.

Manual run: `sudo /opt/cqst-portal/deploy/backup.sh`.

Restore:

```bash
docker exec -i supabase_db_cqst-portal pg_restore -U postgres -d postgres --clean --if-exists \
  < /var/backups/cqst/db_YYYY-MM-DD_HHMM.dump
```

## Operations

| Task | Command |
|---|---|
| Health | `curl -s http://172.18.72.31/api/health` |
| Logs | `docker logs -f cqst-portal` |
| Restart app | `docker compose -f deploy/docker-compose.yml restart app` |
| Update | `git pull && docker compose -f deploy/docker-compose.yml up -d --build` |
| Stop | `docker compose -f deploy/docker-compose.yml down` |
| DB shell | `docker exec -it supabase_db_cqst-portal psql -U postgres` |

## Security notes

- Only port 80 is public. Postgres, auth, REST, storage and Kong bind to loopback.
- `/auth`, `/rest`, `/storage` are proxied by Caddy so the browser sees one origin.
- `deploy/.env` is `chmod 600` and never committed.
- The app container runs read-only, drops all capabilities, and runs as a non-root user.
- Caddy sets `X-Frame-Options: DENY`, `nosniff`, and a strict referrer policy.

## Workstation accounts and fair-use queues

The portal only *generates* per-user scripts — it never connects to the server or
runs anything. An `office`, `chair` or `super_admin` admin downloads the script
from `/admin/onboarding/[id]`, reviews it, and runs it as root.

```bash
sudo bash deploy/setup-cqst-server.sh          # once, idempotent
sudo bash deploy/provision-user.sh --username alice --tier gpu \
  --groups cqst,cqst-gpu --ssh-key-file /root/alice.pub --nas
```

`scripts/setup-cqst-server.sh` is superseded by `deploy/setup-cqst-server.sh`.
Groups (`cqst`, `cqst-gpu`, `cqst-lab`, `cqst-nas`), the Pueue `cpu`/`gpu`
queues, the 96 CPU / 22 GB / 1 GPU fair-use caps, NAS quotas, optional
JupyterHub and the SSH hardening order are documented in
[../docs/SERVER-PROVISIONING.md](../docs/SERVER-PROVISIONING.md).

## Troubleshooting

| Symptom | Check |
|---|---|
| 502 from Caddy | `docker logs cqst-portal` — the app failed to start |
| Login fails with `email_provider_disabled` | `[auth.email] enabled` must be `true`; registrations are disabled by `[auth] enable_signup` |
| Emails not sent | `GMAIL_APP_PASSWORD` in `deploy/.env`; Gmail requires 2-step verification |
| Health reports `storage: false` | `supabase_storage_cqst-portal` not running |
| Backup "storage volume not found" | `docker volume ls` and set `STORAGE_VOLUME` |

> **As deployed:** the live portal uses PM2 (`cqst-nextjs`) and the local Supabase stack on 172.18.72.31, not the Docker Compose file below. The Compose file remains a valid alternative. Authoritative steps: [../docs/DEPLOYMENT.md](../docs/DEPLOYMENT.md).
