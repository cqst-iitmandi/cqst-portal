# CQST Portal — on-premise deployment (as built)

This supersedes any earlier Vercel / hosted-Supabase instructions. The portal runs entirely on
the CQST research server; there is no cloud dependency except Gmail for outbound mail.

## Live endpoints

| Item | Value |
|---|---|
| Portal | `http://172.18.72.31:3000` |
| Health | `http://172.18.72.31:3000/api/health` |
| SSH | `ssh user@172.18.72.31` (sudo) or `ssh cqst_server@172.18.72.31` (no sudo) |
| App directory | `/opt/cqst-services/cqst-portal` (root-owned, read-only to runtime) |
| Runtime | `cqst-portal.service` as `cqstapp` (`next start`, port 3000) |
| Supabase API | `http://172.18.72.31:54321` (loopback + LAN) |
| Database | `postgresql://postgres@127.0.0.1:54322/postgres` |

## Stack

| Component | How it runs | Port |
|---|---|---|
| Next.js portal | systemd `cqst-portal.service`, user `cqstapp` | 3000 |
| Postgres | `supabase_db_cqst-portal` | 54322 |
| GoTrue (auth) | `supabase_auth_cqst-portal` | via Kong |
| PostgREST | `supabase_rest_cqst-portal` | via Kong |
| Storage | `supabase_storage_cqst-portal` | via Kong |
| Kong | `supabase_kong_cqst-portal` | 54321 |

Disabled in `supabase/config.toml` because they are not required: Studio, analytics, realtime,
the local mail catcher, and the edge runtime. Five containers remain.

## Environment

`/opt/cqst-services/cqst-portal/.env.production` (`root:cqstapp 0640`, never committed):

```
NEXT_PUBLIC_SUPABASE_URL=http://172.18.72.31:54321
NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=<from supabase status>
SUPABASE_SECRET_KEY=<from supabase status>
NEXT_PUBLIC_APP_URL=http://172.18.72.31:3000
APP_SIGNING_SECRET=<generated>
ALLOWED_EMAIL_DOMAINS=iitmandi.ac.in,students.iitmandi.ac.in
EMAIL_PROVIDER=gmail
GMAIL_USER=cqst.internal@gmail.com
GMAIL_APP_PASSWORD=<app password>
GMAIL_INBOUND_LABEL=CQST
NEXT_PUBLIC_VAPID_PUBLIC_KEY=<generated>
VAPID_PRIVATE_KEY=<generated>
```

`NEXT_PUBLIC_*` values are inlined at build time — changing them requires a rebuild, not just a
restart.

## Deploy and update

The GitHub Actions workflow cannot reach `172.18.72.31` from cloud runners (SSH times out), and it
was removed. The production rollout is manual from a workstation on the LAN:

```powershell
# 1. package the source (no node_modules, .next, .git, or local env)
tar --exclude=node_modules --exclude=.next --exclude=.git --exclude=.env.local --exclude=.env.production -czf app.tgz .

# 2. upload
$env:SSH_HOST='172.18.72.31'; $env:SSH_USER='cqst_server'; $env:SSH_PASSWORD='<server password>'
node scripts/upload.mjs app.tgz /tmp/cqst-app.tgz

# 3. extract, install, build, reset permissions, restart, health-check
$env:SSH_USER='user'; $env:SSH_PASSWORD='<sudo password>'
node scripts/root-remote.mjs "bash /tmp/deploy-safe.sh /tmp/cqst-app.tgz"
```

Apply migrations before the build when a release includes one:

```bash
docker exec -i supabase_db_cqst-portal psql -U supabase_admin -d postgres \
  < supabase/migrations/00NN_name.sql
```

`deploy/deploy-safe.sh` stops `cqst-portal`, extracts, runs `npm ci && npm run build`, restores the
root-owned permissions, starts the service, health-checks and refreshes the integrity manifest.
Every migration is idempotent, so a failed rollout can be re-run.

For a **fresh** database, apply the full history in order (`0024`-`0035`) with
`scripts/apply-sql.mjs` before the first build; `deploy/archive/rollout-0024-0035.sh` documents that
sequence. Do not re-run the 0024-0032 files on a database that already has them: 0025 creates
policies without a `drop`, so only the delta script is safe on the current production.

### Server provisioning (one-time)

The application generates a per-user shell script; it never executes it. An administrator with
root runs the one-time setup once and then the reviewed per-user scripts:

```bash
sudo bash deploy/configure-pueue-isolation.sh   # per-account Pueue daemons
sudo bash deploy/enable-quotas.sh               # active soft/hard quotas
sudo bash deploy/install-jupyterhub.sh          # browser notebooks
```

The `cqst_server` SSH account is not in sudoers, so host changes use the `user` account (sudo). The
portal keeps working without host changes; provisioning records stay `scripted` until the script is
applied. Full runbook: `docs/SERVER-PROVISIONING.md`.

For a single migration:

```bash
cd /opt/cqst-services/cqst-portal
DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:54322/postgres \
  node scripts/apply-sql.mjs supabase/migrations/0030_name.sql
```

The service restarts on failure and is enabled at boot (`systemctl enable cqst-portal`).

## First administrator

`cqst.internal@gmail.com` is the super administrator. It was created with the Auth admin API and
promoted with `scripts/promote-admin.mjs`. The password must be changed at first sign-in.

```bash
# recreate/promote at any time
ADMIN_EMAIL=cqst.internal@gmail.com bash deploy/server-admin.sh
```

## Mail

Gmail SMTP with an App Password. Verified twice: once from the server shell, once through the
application's own provider (`POST /api/mail/probe`, guarded by `APP_SIGNING_SECRET`).

```bash
node --env-file=.env.production scripts/verify-mail.mjs --send --to=<address>
curl -X POST http://127.0.0.1:3000/api/mail/probe \
  -H "x-probe-secret: $APP_SIGNING_SECRET" \
  -H 'Content-Type: application/json' -d '{"to":"<address>"}'
```

## Backups

`/usr/local/sbin/cqst-backup` dumps the full database, archives the storage volume, application,
environment and host configuration, writes SHA-256 sums, and prunes to 14 daily, 8 weekly and 6
monthly snapshots. The timer is installed and active:

```bash
sudo systemctl list-timers cqst-backup.timer --no-pager
sudo cqst-restore --list
sudo cqst-restore --test          # restore into a scratch database only
sudo cqst-restore <timestamp> --yes
```

The restore swaps in a newly restored database and keeps the previous one as
`postgres_old_<timestamp>`. File integrity is checked hourly by `cqst-integrity.timer`.

## Access control and MFA

Roles: `super_admin`, `chair`, `prof`, `office`, `phd`, `project_staff`.

- Route access is enforced server-side in `src/lib/access.ts` plus `requirePageAccess()`.
- GoTrue has TOTP enabled (`[auth.mfa.totp]`), and policy requires MFA for `super_admin`,
  `chair` and `prof`.
- **The application does not yet enforce an AAL2 session.** A privileged user can sign in with
  a password only. Enforcing MFA at the shell is an outstanding task — see `AS-BUILT.md`.

## Security posture

- LAN HTTP only; no TLS. Acceptable inside the IIT Mandi network, not beyond it.
- Postgres and Kong bind `0.0.0.0`; restrict 54321/54322 to loopback with a firewall if the
  network is not trusted.
- `.env.production` is `root:cqstapp 0640`; the source tree is root-owned and read-only to the
  runtime user `cqstapp`.
- `cqst_server` is no longer in the Docker group and can read neither the environment file nor the
  source; it can only call the narrow `/usr/local/sbin/cqst-pueue` helper through sudo.
- Rotate the SSH passwords and the Gmail App Password periodically; both have appeared in chat.

## Reaching the portal from campus

Campus routers do not forward multicast .local traffic between VLANs, so hostels and
academic blocks need a one-line hosts entry on the client machine:

Windows (PowerShell as Administrator):
```
Add-Content -Path "$env:windir\System32\drivers\etc\hosts" -Value "
172.18.72.31	cqst.local"
```

macOS / Linux:
```
echo "172.18.72.31 cqst.local" | sudo tee -a /etc/hosts
```

Then open `http://cqst.local`. The raw address `http://172.18.72.31:3000` needs no setup and
is the backup given in every account email.

**Port 80 requirement.** `http://cqst.local` with no `:3000` only resolves if something
listens on port 80. Nothing does today; the app runs on 3000 under PM2. One of these is needed
once, with sudo:

- Reverse proxy on 80 (recommended): install Caddy or nginx and proxy `/` to
  `127.0.0.1:3000`.
- Or let Node bind 80:
  `sudo setcap 'cap_net_bind_service=+ep' $(readlink -f $(command -v node))` and start the app
  with `PORT=80`.

Until then, `cqst.local:3000` works after the hosts entry, and the IP form works with no setup.