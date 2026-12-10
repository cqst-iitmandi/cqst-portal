# CQST Portal — on-premise deployment (as built)

This supersedes any earlier Vercel / hosted-Supabase instructions. The portal runs entirely on
the CQST research server; there is no cloud dependency except Gmail for outbound mail.

## Live endpoints

| Item | Value |
|---|---|
| Portal | `http://172.18.72.31:3000` |
| Health | `http://172.18.72.31:3000/api/health` |
| SSH | `ssh cqst_server@172.18.72.31` |
| App directory | `/opt/cqst-services/cqst-portal` |
| PM2 process | `cqst-nextjs` (`npm start`, port 3000) |
| Supabase API | `http://172.18.72.31:54321` (loopback + LAN) |
| Database | `postgresql://postgres@127.0.0.1:54322/postgres` |

## Stack

| Component | How it runs | Port |
|---|---|---|
| Next.js portal | PM2, `npm start` | 3000 |
| Postgres | `supabase_db_cqst-portal` | 54322 |
| GoTrue (auth) | `supabase_auth_cqst-portal` | via Kong |
| PostgREST | `supabase_rest_cqst-portal` | via Kong |
| Storage | `supabase_storage_cqst-portal` | via Kong |
| Kong | `supabase_kong_cqst-portal` | 54321 |

Disabled in `supabase/config.toml` because they are not required: Studio, analytics, realtime,
the local mail catcher, and the edge runtime. Five containers remain.

## Environment

`/opt/cqst-services/cqst-portal/.env.production` (chmod 600, never committed):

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

Manual, as currently used:

```bash
ssh cqst_server@172.18.72.31
cd /opt/cqst-services/cqst-portal
git pull            # once git is installed; otherwise use the Actions workflow
npm ci
npm run build
pm2 restart cqst-nextjs
pm2 save
```

Automated, via `.github/workflows/deploy.yml`: on every push to `main` it packages the source,
uploads it, runs `npm ci && npm run build`, and restarts PM2. It needs three repository secrets:

```
SSH_HOST      = 172.18.72.31
SSH_USER      = cqst_server
SSH_PASSWORD  = <server password>
```

Until those exist the workflow skips cleanly with a notice instead of failing.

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

`deploy/backup.sh` dumps the database, archives the storage volume and the configuration,
verifies the dump with `pg_restore --list`, and deletes anything older than 30 days.

**Status: the script exists; the systemd timer is not yet installed on the server.** Until it
is, run it manually or add the timer:

```bash
sudo cp deploy/cqst-backup.service deploy/cqst-backup.timer /etc/systemd/system/
sudo systemctl daemon-reload && sudo systemctl enable --now cqst-backup.timer
```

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
- `deploy/.env` and `.env.production` are 600 and gitignored.
- Rotate the SSH password and the Gmail App Password periodically; both have appeared in chat.
