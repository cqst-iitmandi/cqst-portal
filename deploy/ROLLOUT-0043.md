# Rollout 0043 — audit hardening

This release is on `release/cqst-audit-hardening` only. Do not merge to `main`
until the migration has been applied and verified.

The server uses **systemd** and `.env.production`. The Docker stack uses
`deploy/.env`. The scripts prefer `.env.production` and fall back to
`deploy/.env`.

## 1. Backup

```bash
cd /opt/cqst-services/cqst-portal
bash deploy/backup.sh
```

Also keep the repository zip produced on the workstation
(`D:\M.Tech\backups\CQST_Portal_*.zip`) and the deployable tarball
(`D:\M.Tech\backups\cqst-audit-hardening-*.tgz`).

## 2. Upload and extract

```bash
# from the workstation
scp D:\M.Tech\backups\cqst-audit-hardening-<stamp>.tgz root@172.18.72.31:/tmp/
```

On the server:

```bash
set -e
mkdir -p /tmp/cqst-0043
tar xzf /tmp/cqst-audit-hardening-<stamp>.tgz -C /tmp/cqst-0043
```

## 3. Apply the migration first

The new code reads columns added by `0043` (`meeting_rooms.room_booking_id`,
`email_outbox.claimed_at`, `claims.returned_at`, `onboarding.approval_claim_*`,
`hall_booking_directory`, org groundwork). Apply it before restarting the app.

```bash
cd /opt/cqst-services/cqst-portal
DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:54322/postgres \
  node scripts/apply-sql.mjs /tmp/cqst-0043/supabase/migrations/0043_audit_hardening.sql
```

Stop if this fails. Do not run the build with a half-applied schema.

## 4. Build and restart

```bash
cd /opt/cqst-services/cqst-portal
bash deploy/deploy-safe.sh /tmp/cqst-audit-hardening-<stamp>.tgz
```

`deploy-safe.sh` stops the service, extracts, runs `npm ci` and `npm run build`,
fixes permissions, restarts, and runs the integrity check.

## 5. Verify

```bash
curl -fsS http://127.0.0.1:3000/api/health | jq .
systemctl is-active cqst-portal
npm run test:rls   # only if a test DB is available
```

Check: sign in, dashboard, leave list, claims list, bookings day view,
onboarding queue, and one email path.

## 6. New optional environment values

These are optional; the app falls back to the signing secret for field
encryption, and the diagnostic endpoints stay disabled when unset:

```dotenv
FIELD_ENCRYPTION_KEY=<32 random bytes>
FIELD_ENCRYPTION_KEY_PREVIOUS=
EMAIL_PREVIEW_SECRET=
MAIL_PROBE_SECRET=
MAIL_PROBE_ALLOWLIST=
CRON_SECRET=
```

Do **not** add an email account. No static chair/office mailbox is created in
this release.

## 7. Rollback

The migration is forward-only. Roll back the **application** by deploying the
previous tarball; do not attempt to reverse `0043` in place. Restore the
database backup from step 1 if the schema must be reverted.
