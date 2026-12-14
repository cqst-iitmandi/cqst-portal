# Data, security and platform invariants

## 1. Purpose and scope

This domain describes the security posture a reviewer or operator must understand before trusting
the portal: the authority model, RLS, hash chains, storage, exports, rate limits, headers, secrets
and the known operational gaps.

It is CQST-only. The controls are designed for a small centre on one host, not for an
institute-wide multi-tenant deployment. The code enforces what is described here; the planning
documents sometimes describe a stronger or future control, and those differences are called out.

## 2. Roles and who can do what

Security is not a role screenset; every authenticated role is subject to the same layers:

| Layer                   | What it decides                                                   | Where                                                                                                     |
| ----------------------- | ----------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| Supabase Auth           | Is there a verified session?                                      | `src/lib/supabase/server.ts`, middleware                                                                  |
| Profile status          | active / on_hold / blocked / suspended / alumni                   | `app.can_access_portal()`, `app.is_member()`                                                              |
| Course boundary         | Does a btech/msc/intern have a live assignment?                   | `app.has_active_student_access()`                                                                         |
| Role and rank           | Which role keys, what may be granted                              | `app.has_role/any/rank/can_grant_role`, `rbac.ts`                                                         |
| Org membership and seat | Which org, is the caller its office/chair?                        | `app.is_org_member/office/chair`, `is_org_*`, `app.active_org_id()` (0061 header)                         |
| Relationship            | Guide, primary guide, project lead, committee member, TA incharge | `app.is_advisor_of`, `is_primary_guide_of`, `is_project_lead_of`, `is_committee_member`, `is_ta_incharge` |
| Object/freeze           | Is this record readable/decidable now?                            | `can_view_leave`, `can_approve_leave`, `claim_window_open`, `is_frozen`, `report_cycle_open`              |
| Platform access         | Is this a super-admin action, or a time-bounded break-glass read? | `platform_break_glass_active()`, `request_platform_break_glass()` (0054)                                  |
| Row policy              | final allow/deny                                                  | `CREATE POLICY` in `0002`, `0015`, `0043`–`0059`                                                          |

Ordinary members cannot read another person's notifications, mail ledger, audit rows outside their
own actor scope, or private storage objects. Office/chair have broad operational reads but not
the right to decide leave (chair excepted), decide their own claims, or read a super-admin's data.

## 3. End-to-end request and authorisation flow

```
request
  → proxy: refresh Supabase cookie; verify getUser(); sign out blocked/suspended
  → app layout: session, MFA AAL2, course boundary, shell
  → page: requirePageAccess(path) → canAccessPath(roles, path, seats)
  → server action:
        requireUser/requirePermission
        Zod safeParse
        re-derive actor, target and stage from the DB
        write through the user client (RLS authority) or service client after explicit checks
        write/fail audit
        best-effort notification
  → Postgres: policies + triggers + constraints are the final word
```

Important properties:

- A hidden nav link is not access control; every restricted page calls the guard.
- A browser-supplied `userId`, role, total, status or stage is never trusted. Actions re-read the
  record and re-check authority.
- The service-role client is used only where the operation spans records the actor cannot read
  (onboarding, account creation, cross-user mail lookup, public verify pages). Those call sites
  perform explicit checks first.
- RLS is deny-by-default. `0002` enables and forces RLS on its tables, grants `authenticated` only
  the operations the policies describe, revokes `anon` entirely, and revokes update/delete on
  append-only evidence tables.

## 4. UI routes, actions and APIs that expose security surfaces

| Surface                                                 | Security-relevant behaviour                                                                              |
| ------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `/login`, `/forgot-password`, `/reset-password`, `/mfa` | Neutral auth errors, recovery links, TOTP, AAL2 gate.                                                    |
| `/api/unsubscribe`                                      | Signed one-click routine-mail opt-out; GET describes, POST records `email_unsubscribes`; no session.      |
| `/api/notifications/count`                              | Per-user unread count; RLS-scoped, `ETag`/304, no role branch.                                            |
| `/api/action`                                           | Signed single-use decision endpoint; GET never mutates; dormant (no call site mints a token).             |
| `/verify/[token]`                                       | Public leave hash verifier; token regex, service read, no PII beyond initials.                           |
| `/committee/[token]`                                    | Public committee review; token regex, expiry, closed-committee 404, approved reports only.               |
| `/join`, `/join/guide/[token]`                          | Unauthenticated intake; institute-domain check, guide token, rate limits, service writes.                |
| `/events/[slug]`, `/api/checkin`                        | Public event page and QR tickets; check-in POST requires staff.                                          |
| `/api/cron/dispatch`, `/api/cron/inbound`               | `CRON_SECRET` in constant time; dispatcher processes outbox, inbound is a probe.                         |
| `/api/mail/probe`                                       | Separate `MAIL_PROBE_SECRET`, allowlist, rate limit.                                                     |
| `/api/email-preview/[template]`                         | Separate `EMAIL_PREVIEW_SECRET`; 404 when unset.                                                         |
| `/api/health`                                           | Public `{ ok }`; detailed checks only with the cron secret.                                              |
| `/api/export/*`, `/admin/users/export`                  | Shared export guard: role gate, AAL2 for a seat-only office holder, audited row count; formula-safe CSV. |
| `/admin/audit`                                          | Chair sees org scope, others their own actor rows only.                                                  |
| `/admin/platform`                                       | Platform role only, outside the org plane; org data requires the audited break-glass path.               |

## 5. Data tables, RLS helpers and evidence

### 5.1 Identity and tenancy

`profiles`, `user_roles`, `roles`, `org_units`, `org_memberships`, `org_role_seats`,
`advisor_assignments`, `prof_groups`, `feature_flags`.

Helpers: `app.current_roles`, `app.roles`, `app.has_role`, `app.has_any`, `app.rank`,
`app.can_grant_role`, `app.can_invite_role`, `app.is_member`, `app.can_access_portal`,
`app.has_active_student_access`, `app.is_org_member`, `app.has_org_role`, `app.is_org_office`,
`app.is_org_chair`, `app.active_org_id`, `app.default_org_id`, `app.my_org_ids`.

Guards: `guard_last_super_admin`, `guard_one_live_chair`, `guard_profile_columns`,
`guard_profile_status`, `guard_org_id`, `enforce_chair_prof_exclusive`.

### 5.2 Workflow and evidence

`leave_requests`, `leave_balances`, `leave_approvals`, `leave_attachments`, `leave_comments`,
`leave_delegations`, `leave_concurrences`; `claims`, `claim_items`, `claim_approvals`,
`claim_cycles`; `freeze_windows`; `scholar_progress_reports`, `scholar_committees`,
`scholar_committee_members`, `review_cycles`, `progress_report_decisions`; `hall_bookings`,
`room_blocks`, `booking_invites`; `meetings`, `meeting_invitees`, `meeting_minutes`; `events`,
`event_registrations`; `academic_calendar_items`.

Helpers: `can_view_leave`, `can_approve_leave`, `is_primary_guide_of`, `is_advisor_viewer_of`,
`is_advisor_delegate_for`, `is_project_lead_of`, `leave_authority_route`, `leave_balance_for`,
`claim_window_open`, `is_frozen`, `can_manage_event`, `can_view_event`, `can_view_meeting`,
`can_manage_meeting`, `is_committee_member`, `can_view_committee`, `review_kind_for`,
`report_cycle_open`, `review_window_open`.

Guards: `guard_leave_request_insert/update`, `guard_leave_content_change`,
`guard_claim_columns`, `require_claim_approval_evidence`, `claims_stage_one_relationship_only`,
`guard_hall_booking_room_block`, `guard_hall_booking_meeting_link`, `guard_room_block_overlap`,
`hall_no_overlap`, `leave_requests_no_overlap`, `sync_leave_balance`, `sync_claim_total`,
`sync_student_membership_end`, `guard_ta_incharge_insert`.

### 5.3 Communications and services

`announcements`, `announcement_targets`, `announcement_reads`; `notifications`,
`notification_preferences`, `notification_digest_queue`; `email_outbox`, `email_events`,
`email_suppressions`, `email_unsubscribes`, `email_action_tokens`, `email_messages`,
`email_threads`, `email_attachments`, `email_triage`; `tickets`, `ticket_comments`; `resources`,
`resource_requests`; `compute_jobs`; `office_requests`, `office_request_supporters`;
`bug_reports`; `chat_channels`, `chat_channel_members`, `chat_messages`, `chat_reports`;
`audit_log`, `auth_events`, `rate_limits`, `job_runs`.

### 5.4 Hash chains and append-only evidence

- **Leave approvals:** every decision writes `leave_approvals` with `signature_hash` and
  `prev_chain_hash`, linked by `seq`, never by timestamp, plus a content digest of the request the
  approver saw (signature v2; historical v1 rows still verify). `app.approval_signature()` computes
  the hash; `public.verify_approval_chain(p_request)` verifies it; the public `/verify/[token]` page
  recomputes the same chain in TypeScript. A transition that did not come from a 0058 RPC is refused
  by the guard, and an `approved` row without its approval evidence cannot be written.
- **Claims:** `app.require_claim_approval_evidence()` refuses an `approved` claim that has no
  `claim_approvals` row at the stage being closed, even for a direct API update.
- **Audit log:** `app.set_audit_hash()` takes an advisory transaction lock, reads the previous
  row's hash, and hashes `prev_hash | org_id | actor | role | action | entity | before | after |
UTC timestamp`. `org_id` is immutable (`guard_audit_org`). `audit_log` has no update/delete
  grant to `authenticated`, and since 0060 it has no `INSERT` either: actions call
  `public.write_audit(...)` (wrapped by `src/server/services/audit-writer.ts`), which derives the
  actor from the JWT and validates the org. The legacy direct insert is a fallback only when the
  RPC is absent. Lifecycle actions use one audited writer where the database can own the rule:
  `public.set_account_status()` (0066) is the only writer of `profiles.status`, and break-glass
  start/end are ordinary hash-chained audit rows (`platform.break_glass.start` / `.end`) rather
  than a stored role.
- **Inbound email:** `app.set_email_hash()` hashes the direction, parties, subject, body digest,
  linked record, classification and received timestamp. The table is append-only. The runtime does
  not currently write this ledger.
- **Files:** every leave attachment and claim receipt stores a SHA-256 of the bytes at upload
  time; the record/PDF is generated from the same data, not from a mutable copy.

The leave record PDF and the on-screen record are produced by the same loader, so the two cannot
disagree; the PDF's QR encodes `/verify/<public_token>?h=<head hash>`.

### 5.5 Field encryption

- AES-256-GCM at the application layer (`src/lib/secure-fields.ts`) with a key derived from
  `FIELD_ENCRYPTION_KEY`; `v1.iv.tag.data` format and a previous key for rotation.
- Used for `profiles.phone_enc`, `address_enc`, `emergency_contact_enc` and the onboarding
  emergency ciphertext. The columns are text after `0043` (a bytea/text defect was fixed there).
- No ciphertext is sent to a browser except on the owner's own profile view. Never log it or put
  it in mail.

## 6. Notifications and the security of mail

- Workflow mail is persisted in `email_outbox`; the body carries a reference and a portal link,
  not a balance, diagnosis, receipt, OTP or password. Free-text approver notes can still appear in
  a return/reject body and in the stored payload.
- OTP and recovery payloads are redacted in the outbox.
- A bulk send places the audience in `Bcc` (platform identity in `To`, 40 per message). The
  accountable office/chair seat is resolved into CC for every plan that names a seat slot by
  `src/server/email/cc.ts`; it is deduplicated against `To` and never part of the audience.
- A permanent bounce suppresses the address in `email_suppressions`, records the event in
  `email_events`, and falls back to in-app with an office alert.
- Routine mail carries RFC 8058 `List-Unsubscribe` / `List-Unsubscribe-Post` headers pointing at
  `/api/unsubscribe`, which acts without a session. The token is stateless HMAC-SHA256 over a
  payload of user id, expiry (one year) and key version; the durable `email_unsubscribes` row plus
  the preference rows stop later routine mail. A decision, security or statutory message ignores
  the opt-out and keeps sending. A leaked database does not hand out unsubscribe links.
- The signed leave-action endpoint exists but is **not minted** by any call site: no message in
  this build carries a signed `t=` link, and `email_action_tokens` is empty unless an operator
  inserts a row. Decisions are made in the portal. `GET /api/action` would never mutate; `POST`
  is written to consume the nonce atomically and re-check authority, but it is dormant.
- Mail bodies are HTML-escaped; subjects are single-line; links are absolute to `APP_URL`.

## 7. Storage, exports and retention

### 7.1 Storage buckets

| Bucket      | Public | Limit               | Read                                                            | Write                  |
| ----------- | ------ | ------------------- | --------------------------------------------------------------- | ---------------------- |
| `avatars`   | Yes    | 2 MB, JPEG/PNG/WebP | Any signed-in user                                              | Owner prefix `{uid}/`  |
| `documents` | No     | 10 MB, PDF/JPEG/PNG | Owner, primary/co-guide, project lead, office/chair/super-admin | Owner prefix           |
| `receipts`  | No     | 10 MB, PDF/JPEG/PNG | Owner, office/chair/super-admin                                 | Owner prefix           |
| `records`   | No     | 10 MB, PDF          | Owner, office/chair/super-admin                                 | No client write policy |

Paths are keyed by the owner's uid. A signed URL is short-lived: 60 seconds for leave/claim
receipts, 300–900 seconds for progress/committee files. `avatars` is the only public bucket.

### 7.2 Exports

- `/api/export/leave` and `/api/export/claims` require `super_admin`, `chair` or `office`; they
  produce SpreadsheetML `.xls` over a quarter or custom range, with a 5,000-row and 366-day cap and
  a validated range.
- `/api/export/onboarding` requires office/chair/super-admin, an active session, AAL2 for a
  privileged actor (including a seat-only office holder), and exports **every application field**,
  including personal email, phone, emergency contact, date of birth, blood group, residence and SSH
  public key. Treat the file as sensitive PII; it is generated on demand and not stored by the
  portal.
- `/admin/users/export` is a CSV of the account list visible to the caller (`canReadRoles` for
  chair/super-admin). CSV cells that begin with `=`, `+`, `-` or `@` are prefixed so a spreadsheet
  cannot evaluate a member's name as a formula; SpreadsheetML exports are not affected.
- A successful export writes an audit row with the row count, so the operator can see how many
  records left the system.
- Claims and leave record PDFs are generated per request; the `records` bucket has no client write
  path.

### 7.3 Retention

Records are append-only by design. Accounts and assignments are ended, not deleted. There is no
retention/purge job or subject-erasure screen in the application. Files removed during a rolled-
back leave/claim creation are the only action-time deletes; onboarding application removal keeps
uploaded files. Backups and integrity checks are host operations described in
[RUNBOOK.md](../RUNBOOK.md) and [DEPLOYMENT.md](../DEPLOYMENT.md).

## 8. Errors, limits and known operational gaps

### Enforced limits

- Onboarding submit is limited to 5/IP/hour and 3 per institute/personal email per hour. The
  account requires an IIT Mandi institute address, so there is no emailed code or resend budget.
- Public event opt-in: 5/IP/hour and 3 per guest email per day.
- Mail probe: its own secret, allowlist and rate limit.
- Workflow mail: per-role daily cap, quiet hours, 5-minute coalescing, 500 recipients per event.
- Uploads: 10 MB (2 MB avatar/photo), MIME magic bytes, private buckets. **Effective transport
  limit is lower:** these forms post through Next.js Server Actions, whose default body limit is
  1 MB and is not raised in `next.config.ts`. A file above that limit is rejected by the framework
  before the action's own 10 MB check. Until `experimental.serverActions.bodySizeLimit` is raised,
  treat ~1 MB as the practical upload ceiling.
- Claim: ≤30 items, each >0 and ≤500,000; booking/meeting: ≤12 hours; recurrences ≤26; invitees
  ≤200; compute: ≤96 CPU, ≤22 GB RAM, ≤1 GPU.

### Gaps that matter

- **No rate limit on login or password-reset requests in application code.** The database has a
  `consume_rate_limit` function and the public onboarding/event/probe paths use it, but
  `signInAction` and `requestPasswordResetAction` do not call it. GoTrue may apply its own limits;
  the portal does not add one.
- **Plain HTTP on the LAN.** The deployment is `http://172.18.72.31:3000` per
  `docs/AS-BUILT.md`. The app sends HSTS, but browsers ignore HSTS over HTTP; TLS must be
  terminated in front before the header has any effect. Session cookies are therefore not
  protected by transport in the current deployment.
- **CSP uses `'unsafe-inline'` for scripts and styles** because there is no nonce pipeline. It
  still blocks third-party script origins, framing and object embedding, but it is not a strict
  nonce CSP.
- **No antivirus scanning.** MIME/type and size checks only.
- **No delivery feedback loop.** A permanent synchronous provider failure suppresses the address;
  there is no delivered/opened/complained webhook and no backoff beyond five attempts. An
  unsubscribe is recorded from the endpoint, not from a provider event.
- **The outbox body is readable.** `email_outbox` now carries `org_id` and its select policy is
  seat-scoped (0068), but the stored payload is still the rendered body, so office/chair can read
  free-text approver notes for their org.
- **The signed-email decision path is dormant.** `/api/action` and `email_action_tokens` exist and
  are unit-tested at the crypto layer, but no call site mints a token; workflow mail links to the
  portal.
- **Some policy helpers still test a global role.** 0070 rewrote the remaining org-scoped
  *policies* to the live seat, but the helpers called inside them (`can_view_event`,
  `can_manage_event`, `can_view_meeting`, `can_manage_meeting`, `can_view_project`,
  `can_view_committee`, `can_view_chat_channel`, `can_manage_chat_channel`, and the
  announcement/task/leave-insert/profile guards) still ask the global `office`/`chair` role. The
  restrictive org-scope policies stop cross-tenant access, so the residue is a stale global role
  acting *inside its own org*, not a tenant break. It is the documented next wave, not a silent
  pass.
- **`super_admin` is genuinely global, by design.** It is not an org seat and is not subject to a
  seat check; it reads academic decision records (leave, claims, progress) only through the audited
  break-glass grant, while account/audit administration and the operational `/admin` queues are its
  own platform scope. `job_runs` and `email_unsubscribes` are platform/system tables with no org
  column and no org authority.
- **No audit export.** The `/admin/audit` viewer exists and filters by actor/action/entity/date,
  but the office sees only its own actor rows (the chair sees the org, the platform role sees all)
  and there is no CSV/Excel download.
- **Inbound email is a probe**, not a ledger. There is no reply-to-decision pipeline.
- **No data-erasure/retention console.**
- **No TLS, no SSO, no passkeys.** TOTP only for MFA.
- **The service-role key is a single blast radius.** Any server-side compromise is total; the key
  stays in `server-only` modules and environment, never in `NEXT_PUBLIC_*`.

## 9. Manual acceptance checks

1. **RLS deny path.** As a scholar, request another scholar's leave record by URL or by a direct
   query. You must get no row / 404, not a redacted record. Repeat for a claim, a booking and an
   audit row.
2. **Service boundary.** As an ordinary member, attempt to open `/admin/users` and `/admin/audit`.
   Both must redirect/deny. As office, `/admin/audit` must show only your own actor rows, not the
   chair's or another office member's.
3. **Org/seat scope.** Use the two-org fixture in `tests/rls/rls-suite.mjs` (no second org is
   seeded): a seat-only office in either org manages only that org; a transferred-out holder's
   global marker does not follow it; a forged `x-org-id` falls back to the primary org. A platform
   super-admin reads academic decision data only through break-glass, and the grant is audited.
4. **Blocked account.** Block a signed-in account. The next request must sign it out and clear the
   session cookie; a direct API call must not succeed with the old token.
5. **Course boundary.** Give a `btech` account an MTP ending yesterday. Every app route and API
   read that depends on `is_member()` must be denied, and `/access-ended` must be the only
   explanatory screen.
6. **Freeze.** Create a leave freeze and try to submit/decide. The action and the database must
   both refuse; the audit log must show who set and cleared it and why.
7. **Hash chain.** Approve a leave request twice at different stages, then open `/verify/<token>`
   with the correct `h`. It must show `Seal: VALID` and the number of decisions. Tamper with a
   copy of the hash in the URL and confirm `MISMATCH`.
8. **Signed link.** Open a leave action link in two browsers. One POST must succeed; the other must
   fail as already used. Change one character in the token; it must be refused as a bad signature.
   Reuse an expired token; it must be refused as expired.
9. **Storage privacy.** Copy a receipt signed URL, wait 61 seconds and reload. It must no longer
   work. Try another user's path; the storage policy must deny it.
10. **Upload type.** Rename a text file to `.pdf` and upload it as a medical certificate. The
    magic-byte check must refuse it and no claim/leave row should remain.
11. **Export gate.** As a scholar, call `/api/export/leave` and `/api/export/onboarding`: both must
    be refused. As office at AAL1, call the onboarding export: refused until AAL2.
12. **Health.** Anonymous `/api/health` must return only `{ ok }`. With the cron secret, the
    detailed `checks` map must be visible. Without the cron secret, `/api/cron/dispatch` must
    return `401`.
13. **Mail probe isolation.** Call `/api/mail/probe` with `APP_SIGNING_SECRET` instead of
    `MAIL_PROBE_SECRET`; it must be `401`. A signing secret must not authorise mail tests.
14. **Headers.** Inspect the response headers from `/login`: `X-Frame-Options: DENY`,
    `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, a CSP,
    and HSTS. Confirm the CSP does **not** allow third-party script origins (but does contain
    `'unsafe-inline'`).
15. **Audit immutability.** As super-admin try to update or delete an `audit_log` row through the
    app/client role. The grant and trigger must refuse; the row and its hash must remain.
