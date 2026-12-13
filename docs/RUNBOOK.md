# Operations runbook

Procedures for running the CQST Portal in production. Production is the CQST server at
**172.18.72.31**: systemd manages `cqst-portal` (user `cqstapp`, port 3000), the Supabase
stack runs in Docker, deploys use [`deploy/deploy-safe.sh`](../deploy/deploy-safe.sh) and
backups use `/usr/local/sbin/cqst-backup`. Commands assume the repository root
(`/opt/cqst-services/cqst-portal`) on the server; host-level steps run as root.

Table and column names below follow [PLAN.md](./PLAN.md) §4 and §8. If a migration renames
one, fix this document in the same pull request. Deployment specifics and the health-check
contract live in [DEPLOYMENT.md](./DEPLOYMENT.md).

## Deploy

1. **Pre-flight, locally:** `npm run typecheck`, `npm run lint`, `npm test`,
   `npm run build`. CI must be green on the commit.
2. **Migrations first, when the change needs one.** Apply with the repository's helper and
   stop if it fails — never run the build against a half-applied schema:
   `DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:54322/postgres node scripts/apply-sql.mjs supabase/migrations/00NN_name.sql`.
   Migrations must be backward compatible with the currently deployed app: deploy order is
   expand → deploy → contract, never the reverse.
3. **Environment changes.** Edit `.env.production` as root, then keep it
   `root:cqstapp 0640` (the runtime user must be able to read it). `NEXT_PUBLIC_*` values
   are inlined at build time, so changing one needs a rebuild. Prefer
   `deploy/set-cron-secret.sh` for `CRON_SECRET`.
4. **Deploy.** From the server:
   `sudo bash deploy/deploy-safe.sh /tmp/cqst-app.tgz`.
   The script extracts and builds in `/opt/cqst-services/releases/staging-*` while the old
   release keeps serving, then swaps the built tree into place. A failed install or build
   changes nothing. After the swap it waits up to 60 s for `/api/health`; on failure it
   restores `/opt/cqst-services/releases/previous` and starts it.
5. **Smoke test.** `curl -s http://127.0.0.1:3000/api/health` must return `{"ok":true}`.
   With the cron secret, check the detailed map (`required` all true; `optional` may list
   mail while the mail account is being set up). Then sign in with a non-admin account,
   open `/dashboard`, send one test message through the outbox, and confirm
   `journalctl -u cqst-email-dispatch -n 20` shows a successful run.
6. **Watch for 15 minutes:** `journalctl -u cqst-portal -u cqst-email-dispatch -f`,
   error rate, and the latest `cqst-integrity` result.

## Rollback

**Application (the common case).**

1. `sudo bash deploy/deploy-safe.sh --rollback`. It moves the current tree to
   `/opt/cqst-services/releases/rolled-back-<stamp>` and puts
   `/opt/cqst-services/releases/previous` back in place, then re-checks health.
2. Alternatively, deploy the previous tarball with `deploy-safe.sh`; the release swap makes
   that equivalent to a rollback.
3. Re-run the smoke test and confirm the mail timer still succeeds.
4. Do **not** roll the database back to match. Migrations are forward-only; if the old code
   cannot read the new schema, the release was not backward compatible — fix forward.

**Database.** A destructive change is undone with a new compensating migration, reviewed
like any other. Restoring a production backup over live data is an incident action only,
and requires the incident lead's approval.

## Database migration

```bash
cd /opt/cqst-services/cqst-portal
DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:54322/postgres \
  node scripts/apply-sql.mjs supabase/migrations/00NN_name.sql
```

- Never edit an applied migration. Add a new one.
- Test from empty: the full history must apply to a fresh database, not only incrementally.
  `deploy/archive/rollout-0024-0035.sh` documents the older fresh-database sequence.
- Do not re-run the `0024`-`0032` files on a database that already has them: `0025` creates
  policies without a `drop`.
- Every new table needs `ENABLE` + `FORCE ROW LEVEL SECURITY`, explicit policies, grants
  and indexes in the same migration.
- After a migration that touches `leave_requests` or `email_messages`, run the hash-chain
  verification below before declaring success.

## Backup and restore drill

Run quarterly, and before any risky migration.

1. **Confirm backups:** `sudo systemctl list-timers cqst-backup.timer --no-pager` and
   `sudo cqst-restore --list`. The latest snapshot must contain `SHA256SUMS`,
   `db-full.dump`, `app.tar.gz` and `deploy-state.txt` (commit, `BUILD_ID`, env mode).
2. **Verify a dump:** `sudo cqst-restore --test` restores into a scratch database only.
3. **Restore into a scratch target** (never production) and compare row counts for
   `profiles`, `leave_requests`, `email_messages`, `audit_log`; run the hash-chain check;
   render one record PDF; confirm storage objects are reachable through signed URLs.
4. **Record** the drill date, duration, restore target and any gaps in the operations log.
   A drill that was not written down did not happen.

A real restore keeps the previous database as `postgres_old_<timestamp>`:
`sudo cqst-restore <timestamp> --yes`.

## Rotate the Gmail App Password

Outbound sending and inbound polling both stop until this is complete.

1. Sign in to the CQST Google account → Security → 2-Step Verification → App passwords.
2. Revoke the old app password and create a new one for Mail.
3. Update `GMAIL_APP_PASSWORD` in `/opt/cqst-services/cqst-portal/.env.production` as root.
   The app strips spaces, but paste it cleanly. Keep the file `root:cqstapp 0640`.
4. `sudo systemctl restart cqst-portal`. The mail timer reads the file on each run, so no
   timer restart is needed.
5. Test: send one message to an internal address, reply to it, and confirm the poller
   records the reply (receipt ID appears on the record). Exercise the dispatcher directly:
   `sudo systemctl start cqst-email-dispatch.service`.
6. If mail flow does not resume, read the exact error in
   `journalctl -u cqst-email-dispatch -n 50` before rotating again — a wrong password and a
   disabled IMAP setting look different.

## Rotate `APP_SIGNING_SECRET`

**Consequence:** every outstanding email action link signed with the retired secret stops
working. Approvers must open the portal instead. Do this during working hours, and tell the
chair and office beforehand.

1. Generate a new value: `node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"`.
2. Update `APP_SIGNING_SECRET` (and `APP_SIGNING_SECRET_PREVIOUS` for the overlap window)
   in `.env.production`, keeping `root:cqstapp 0640`.
3. `sudo systemctl restart cqst-portal`. New links are signed with the new secret; live
   links signed with the previous secret still verify during the overlap.
4. After the token lifetime (7 days), remove the previous secret. From then on, any link
   signed with it is invalid by design.
5. Confirm the action-token unit/integration tests pass and that a fresh email link works
   end to end.
6. Log the rotation date and the reason (routine or incident) in the operations record.

If rotation is incident-driven (suspected leak), skip the overlap: rotate, remove the old
secret immediately, and expect outstanding links to fail. Issue fresh decisions from the
portal where needed.

## Rotate the Supabase service-role key

1. Rotate the JWT secret in the self-hosted stack (`supabase/config.toml` and the compose
   environment), then restart the Supabase containers. This changes the `anon` and
   `service_role` keys at once and invalidates existing Auth sessions.
2. Update `SUPABASE_SECRET_KEY` and `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` in
   `.env.production` in the same change.
3. Rebuild and deploy immediately (`deploy-safe.sh`), because `NEXT_PUBLIC_*` is inlined.
   Expect every user to be signed out; announce a maintenance window if the rotation is
   planned.
4. Verify: server actions that need the service role (cron, email ingest, admin reset), one
   browser session created after the rotation, and `/api/health`.
5. Confirm no client bundle contains the old or new service-role key: after
   `npm run build`, search `.next/static` for `service_role`. It must never appear.

## Recover a locked-out admin

Identity verification comes first. Never take a request over email at face value; call the
person on a number you already hold.

1. **Confirm the person and the role** out of band, and record who authorised the recovery.
2. **Password:** send a recovery link through the auth admin API using the service key (or
   trigger the portal's reset flow). The admin sets a new password; sessions are revoked.
3. **Lost MFA device:** remove the TOTP factor through the auth admin API. The user re-enrols
   at the next sign-in. MFA cannot be skipped for `super_admin`, `chair` or `prof`; removal
   is temporary and monitored.
4. **Role accidentally revoked:** restore it with the service role in a transaction. The
   last-active-`super_admin` trigger blocks removing or demoting the final admin, so
   recovery of the _last_ admin must use the service role deliberately:

   ```sql
   BEGIN;
   INSERT INTO user_roles (user_id, role_key, granted_by, expires_at)
   VALUES ('<user-uuid>', 'super_admin', '<acting-admin-uuid>', NULL)
   ON CONFLICT DO NOTHING;
   INSERT INTO audit_log (actor_id, action, entity_type, entity_id, detail)
   VALUES ('<acting-admin-uuid>', 'admin.recovery', 'user_roles', '<user-uuid>',
           jsonb_build_object('reason', 'locked out; identity verified by phone'));
   COMMIT;
   ```

5. Force sign-out everywhere, then have the user complete MFA enrolment and confirm the
   dashboard loads.
6. Write the incident/recovery note with the verification method and the approver.

## Handle a bounced approval email

A bounce must never silently stall a decision.

1. Locate the message in `email_outbox` (or the admin email screen) and read the bounce
   diagnostic.
2. Check the approver's address in `profiles.email` against the directory. A typo is fixed
   by the chair/office, not by guessing a domain.
3. If the address is correct but the mailbox is full or disabled, contact the approver by
   phone or the office's alternate channel.
4. Add the hard-bounced address to `email_suppressions` only for hard bounces; soft bounces
   are retried with backoff.
5. Re-queue the message once the address or mailbox is fixed. Do not create a second decision
   token — reuse the existing one if it is unexpired; otherwise issue a fresh link from the
   portal.
6. The approver still sees the item in the in-app approval inbox. Point them there if email
   cannot be restored quickly.
7. If an approval email has failed three times, the approver's inbox shows a banner by
   design. Confirm the banner is visible and the record notes the delivery failure.

## Handle a stuck outbox or cron job

Symptoms: reminders not sent, inbound mail not appearing, escalation timers not advancing,
`email_outbox` growing.

1. `systemctl status cqst-email-dispatch.timer` and
   `journalctl -u cqst-email-dispatch --since -30m`.
2. Check `job_runs` for the last successful run, its duration and error. A run that never
   started is usually a schedule or deployment problem; a run that started and hung is a
   lock problem.
3. Run the dispatcher once by hand and read the exit status:
   `sudo systemctl start cqst-email-dispatch.service; echo $?` — a non-zero status here is
   the whole point of the unit change: unreadable secrets no longer exit 0.
4. Confirm the request carries the right secret:

   ```bash
   SECRET=$(sudo grep -E '^CRON_SECRET=' /opt/cqst-services/cqst-portal/.env.production | cut -d= -f2-)
   curl -sS -H "Authorization: Bearer $SECRET" http://127.0.0.1:3000/api/cron/dispatch
   ```

   A mismatch returns 401; a missing server-side secret returns 503.

5. If the job holds a Postgres lock, inspect `pg_stat_activity` and `pg_locks` for the long
   transaction. Jobs take work with `FOR UPDATE SKIP LOCKED`, so a stuck worker should not
   block the queue — if it does, the query is wrong; fix it, do not kill sessions blindly.
6. After recovery, verify idempotency: no duplicate reminders for the same
   `(event_id, user_id, offset)`, and the inbound UID cursor has advanced without gaps.
7. If a decision email was missed entirely, re-issue from the portal and note it on the
   record.

## Verify an approval hash chain

Run after a restore, a migration touching approvals, or an integrity alert. Requires the
`pgcrypto` extension.

```sql
-- Email ledger chain for one thread. Column names follow PLAN §4.1.6 / §8.
WITH ordered AS (
  SELECT
    m.id,
    m.message_id,
    m.prev_hash,
    m.hash,
    row_number() OVER (ORDER BY m.received_at, m.id) AS seq,
    encode(
      digest(
        coalesce(m.prev_hash, '') ||
        jsonb_build_object(
          'message_id',         m.message_id,
          'direction',          m.direction,
          'from',               m.from_email,
          'to',                 m.to_emails,
          'cc',                 m.cc_emails,
          'subject',            m.subject,
          'text_body_sha256',   m.text_body_sha256,
          'raw_sha256',         m.raw_sha256,
          'received_at',        to_char(m.received_at AT TIME ZONE 'UTC',
                                        'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
          'linked_entity_type', m.linked_entity_type,
          'linked_entity_id',   m.linked_entity_id,
          'classification',     m.classification
        )::text,
        'sha256'
      ),
      'hex'
    ) AS expected
  FROM email_messages m
  WHERE m.thread_id = '<thread-uuid>'
)
SELECT
  seq,
  message_id,
  hash,
  expected,
  hash = expected AS ok
FROM ordered
ORDER BY seq;
```

Zero rows with `ok = false` means the chain is intact. Any `false` is an integrity incident:
preserve the rows, export the thread, and follow [SECURITY.md](./SECURITY.md#10-incident-response).

For a leave decision chain, recompute each `leave_approvals.signature_hash` over the canonical
request summary, approver, timestamp, comment and the previous decision's hash, in attempt
order:

```sql
SELECT
  a.request_id,
  a.stage,
  a.attempt,
  a.signature_hash,
  a.prev_hash,
  a.created_at
FROM leave_approvals a
WHERE a.request_id = '<request-uuid>'
ORDER BY a.stage, a.attempt;
```

Feed each row through the same canonicalisation used by the app (`src/lib/hash-chain.ts`
once it exists) — do not re-implement the serialiser in SQL if it differs; comparing two
different serialisations produces false alarms.

## Retention purge

Scheduled by `pg_cron`; never run ad hoc in production without a dry run.

| Data                                   | Retention          |
| -------------------------------------- | ------------------ |
| Leave, approval and conference records | 7 years            |
| Audit log                              | 7 years            |
| Email bodies and raw `.eml`            | 7 years (evidence) |
| Notifications                          | 180 days           |
| Outbox rows                            | 90 days            |

1. **Dry run:** select the rows the purge would remove and count them. Check for open
   requests, active legal holds and anything referenced by an in-flight decision token.
2. **Exclude holds:** no row flagged by a legal hold may be deleted, and a held record must
   keep its whole thread.
3. **Purge** in batches with a limit, inside a transaction, writing one `audit_log` summary
   row per batch (counts and cut-off timestamps, not personal data).
4. **Verify** the counts decrease as expected and that no evidence row for a record within
   retention was touched.
5. Record the run date, counts and operator in the operations log.
