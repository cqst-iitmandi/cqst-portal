# Security operations

Operational security reference for the CQST Portal. Derived from [PLAN.md](./PLAN.md) §5; the plan wins if the two ever disagree. This document describes the controls the system must have, not a claim that every control is wired yet.

## 1. Threat model

Abbreviated STRIDE. Each row names the realistic vector for this portal — an invitation-only academic system with email as the approval channel.

| Threat                 | Vector                                                            | Primary control                                                                                                                              |
| ---------------------- | ----------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| Spoofing               | Credential stuffing, phishing, forged email approval              | Invitation-only accounts; TOTP MFA for privileged roles; login rate limits; DKIM + `From` binding; signed single-use action tokens           |
| Tampering              | Client-supplied IDs or totals, SQL injection, edited email bodies | RLS on every table; Zod at every boundary; identity re-derived from the session; append-only rows; hash chains                               |
| Repudiation            | "I never approved that"                                           | Signed approval chain; immutable email storage with raw `.eml`; IP/UA hashes; delivery records; printable signed record with QR verification |
| Information disclosure | IDOR, leaked signed URL, PII in email                             | Object-level policy checks; 60-second signed URLs; no PII in mail bodies; pgcrypto-encrypted columns                                         |
| Denial of service      | Form spam, login floods, mail bombing                             | Multi-bucket Postgres rate limits; size caps; inbound per-sender limits; quarantine beyond threshold                                         |
| Elevation of privilege | Self-granted role, forwarding an approval email                   | Rank checks in the database; last-super-admin trigger; step-up re-authentication; forwarded mail always quarantined                          |
| SSRF                   | Server-side fetch of a user-supplied URL                          | No server-side fetching at all; uploads only, MIME-sniffed and re-encoded                                                                    |
| XSS                    | Markdown announcements, inbound HTML                              | Sanitised rendering only; strict nonce-based CSP                                                                                             |
| CSRF                   | Cross-site form posts                                             | `SameSite=Lax`, `__Host-` cookies, `Origin`/`Host` check in middleware                                                                       |
| Prompt injection       | Instructions hidden in an email body                              | Classifier returns a closed-enum label only, has no tool access; deterministic action layer; ambiguity goes to a human                       |
| Supply chain           | Malicious or compromised dependency                               | Pinned versions, committed lockfile, `npm audit --audit-level=high`, Dependabot, no postinstall scripts                                      |

## 2. Authentication and MFA

- Supabase Auth, email + password. Minimum 12 characters, zxcvbn score ≥ 3, HIBP k-anonymity check server-side.
- Public signup is disabled at the project level. Accounts exist only via invitation.
- Invitations: single-use, 72-hour expiry, SHA-256 hashed at rest, delivered by email, redeemed at `/invite/[token]`.
- **TOTP MFA is mandatory** for `super_admin`, `chair` and `prof`. Middleware enforces an AAL check: an AAL1 session can never render a privileged route, regardless of role claims.
- Privileged actions (role grants, policy changes, service settings) require step-up re-authentication even inside an AAL2 session.
- Magic links, if enabled, are for low-risk reads only. No mutation accepts a magic-link session.
- Admins never see or set a password. Password reset issues a single-use recovery link, forces a new password and revokes existing sessions.

## 3. Session policy

| Property              | Value                                                                                            |
| --------------------- | ------------------------------------------------------------------------------------------------ |
| Cookie flags          | `httpOnly`, `Secure`, `SameSite=Lax`, `__Host-` prefix                                           |
| Access token lifetime | 1 hour, rotated on refresh                                                                       |
| Absolute session      | 12 hours                                                                                         |
| Idle timeout          | 30 minutes for privileged roles                                                                  |
| Revocation            | Sign-out-everywhere; automatic on password reset or role change                                  |
| Emergency revocation  | Role removal plus immediate session invalidation path (does not wait for the next token refresh) |

Authenticated HTML is served `private, no-store`. The role table stays authoritative; roles in the JWT are a cache with an explicit emergency invalidation path.

## 4. RLS model

RLS is the authorisation authority, not a second line behind the UI.

- Every table: `ENABLE ROW LEVEL SECURITY` **and** `FORCE ROW LEVEL SECURITY`. No policy means no access.
- Policies are written per operation (`select`, `insert`, `update`, `delete`); there is no blanket `USING (true)`.
- Helper functions live in the `app` schema, are `SECURITY DEFINER`, and pin `search_path = ''`:

| Helper                           | Purpose                                                                |
| -------------------------------- | ---------------------------------------------------------------------- |
| `app.can_access_portal()` | True for `active`, `on_hold`, and `alumni` profiles; false for `blocked`/`suspended` |
| `app.is_member()` | True only for `active` profiles (required for all writes) |
| `app.roles()` | Roles held by the current user, with expiry applied and portal status checked |
| `app.has_role(role)` | Boolean role check respecting expiry and portal status |
| `app.is_advisor_of(student_id)` | Advisor relationship for the current user |
| `app.is_advisor_delegate_for(student_id)` | Active delegation held on behalf of a student's active advisor |
| `app.can_view_leave(request_id)` | Object-level read check (self, advisor/delegate, chair/delegate, office read-only) |
| `app.rank()` | Numeric rank for grant guards (`super_admin` 100 … `phd`/`mtech`/`project_staff` 20) |

- Grants may never exceed the grantor's rank; only an existing `super_admin` may create another; the last active `super_admin` cannot be demoted or suspended (database trigger).
- The service-role key bypasses RLS by design and is imported only in `server-only` modules. It must never appear in a client bundle, a log line or an error message.
- The Custom Access Token Hook injects roles into the JWT for convenience. Revocation lands on the next refresh, except the documented emergency path.

## 5. Inbound email security

Email is both an interface and evidence, so the inbound path is treated as hostile input.

| Control             | Implementation                                                                                                                                                  |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Transport           | Gmail IMAP over TLS 993 with an App Password; the poller reads one label, read-only                                                                             |
| Cursor integrity    | Persisted `uidValidity` + `uidNext`; idempotency on unique `Message-ID`; no gaps, no re-reads                                                                   |
| Sender authenticity | `From` must match a registered profile holding the stage role, and `Authentication-Results` must show `dkim=pass`                                               |
| Decision authority  | Until a domain is owned, the **signed token** — not the sender header, not the body text — authorises a final decision                                          |
| Forward detection   | Any forwarded approval is quarantined; forwarding never confers authority                                                                                       |
| Link scanners       | `GET /api/action?t=…` renders a confirmation page only; mutation happens on `POST`. Corporate scanners pre-fetch links and must not be able to approve anything |
| Replay              | Single-use nonce with a unique constraint and atomic consumption; 7-day expiry; token bound to the approver's recorded email                                    |
| HTML safety         | Inbound HTML is parsed, sanitised and re-rendered — never displayed raw                                                                                         |
| Attachments         | Private bucket, type allowlist, 10 MB cap, virus scan, EXIF stripped, never rendered inline                                                                     |
| Header injection    | No user-controlled header values; subjects, `Message-ID` and references are generated                                                                           |
| Loop protection     | `Auto-Submitted` and `Precedence: bulk` respected; auto-responders never trigger actions                                                                        |
| Prompt injection    | Closed-enum classification; the classifier returns a label and confidence only, has no tools, and cannot change state                                           |

Rate limits: 60 inbound messages per minute per mailbox, 10 per minute per sender; beyond that, quarantine. Full pipeline: [EMAIL.md](./EMAIL.md).

## 6. Data protection

- TLS 1.3 in transit; HSTS with `includeSubDomains; preload`.
- Provider disk encryption **plus** pgcrypto column encryption for phone numbers, bank details and medical-note metadata. Each encrypted value carries `key_version` so keys can be rotated without rewriting history.
- Private storage buckets by default. Documents are served only through short-lived signed URLs (60 seconds) issued after an RLS-backed check.
- PII minimisation: no date of birth, no home address, no diagnosis field. Medical certificates are referenced, not described.
- Retention: leave and approval records 7 years; audit 7 years; email bodies and raw `.eml` 7 years (they are the evidence); notifications 180 days; outbox 90 days. Automated purge, with an explicit legal-hold exception.
- DPDP Act 2023 alignment: purpose notice at onboarding, recorded consent, export and erasure workflow, breach runbook.

## 7. Headers and CSP

Headers currently set in `next.config.ts` for all routes:

| Header                         | Value                                                          |
| ------------------------------ | -------------------------------------------------------------- |
| `Strict-Transport-Security`    | `max-age=63072000; includeSubDomains; preload`                 |
| `X-Frame-Options`              | `DENY`                                                         |
| `X-Content-Type-Options`       | `nosniff`                                                      |
| `Referrer-Policy`              | `strict-origin-when-cross-origin`                              |
| `Cross-Origin-Opener-Policy`   | `same-origin`                                                  |
| `Cross-Origin-Resource-Policy` | `same-origin`                                                  |
| `Permissions-Policy`           | `camera=(), microphone=(), geolocation=(), browsing-topics=()` |
| `X-DNS-Prefetch-Control`       | `off`                                                          |

Content Security Policy is applied per request from middleware so a nonce can be embedded, and so a new route cannot forget it:

```
default-src 'self';
script-src 'self' 'nonce-<per-request>' 'strict-dynamic';
style-src 'self' 'nonce-<per-request>';
img-src 'self' data: blob:;
font-src 'self';
connect-src 'self' https://<supabase-project>.supabase.co wss://<supabase-project>.supabase.co;
frame-ancestors 'none';
object-src 'none';
base-uri 'none';
form-action 'self'
```

Any relaxation needs a written justification in the pull request. `unsafe-inline` and `unsafe-eval` are not acceptable in production.

## 8. Rate limits

Atomic counters in Postgres (no Redis), keyed by bucket and actor, with a fixed window and `Retry-After` on rejection.

| Bucket                 | Limit                      | Key                |
| ---------------------- | -------------------------- | ------------------ |
| Login                  | 5 / 15 min                 | email + IP hash    |
| Password reset request | 3 / hour                   | email              |
| Invitations            | 20 / hour                  | admin              |
| General forms          | 30 / minute                | session or IP hash |
| API routes             | 120 / minute               | session or IP hash |
| Inbound email          | 60 / minute                | mailbox            |
| Inbound email          | 10 / minute                | sender             |
| Cron endpoints         | Secret-guarded, idempotent | `CRON_SECRET`      |

Exceeding a limit returns a uniform response without disclosing whether the account exists. Unknown email, wrong password and disabled account must be indistinguishable in body and timing.

## 9. Audit and hash chains

- `audit_log` is append-only (`REVOKE UPDATE, DELETE`) and hash-chained. Each row records actor, role at the time, entity, before/after diff, IP hash, user-agent hash and request ID.
- `email_messages` is itself an audit artefact: raw `.eml`, SHA-256 of raw and text bodies, full headers, SPF/DKIM/DMARC results, classification and confidence, action taken, and the chain hash.
- Approval rows store a `signature_hash` over the canonical request summary, approver, timestamp, comment and the previous decision's hash. `/leave/[ref]/record` and `/verify/[ref]` recompute it; tampering breaks the chain visibly.
- Alerts fire on: more than 20 failed logins in 5 minutes, any `super_admin` change, cron failure, bounce rate above 5%, triage queue above 10, and any hash-chain verification failure.

Verification procedure and SQL are in the [runbook](./RUNBOOK.md#verify-an-approval-hash-chain).

## 10. Incident response

1. **Declare and contain.** Name an incident lead. If credentials may be exposed, revoke sessions and rotate the affected secret before investigating further.
2. **Preserve evidence.** Do not delete rows or mail. Export the relevant `audit_log` slice, `email_messages` chain and provider logs to a read-only store.
3. **Assess scope.** Determine which tables, mailboxes and tokens were reachable. Check `record_downloads` and signed-URL issuance for data egress.
4. **Eradicate and recover.** Patch the root cause, rotate `APP_SIGNING_SECRET` if tokens are implicated, restore from a verified backup if integrity is in doubt. Verify hash chains after any restore.
5. **Notify.** Institutional IT and the chair; affected users where personal data was involved. DPDP Act breach notification timelines apply — do not wait for a complete forensic picture to start the clock.
6. **Review.** Blameless post-incident note within five working days: timeline, root cause, control that failed, follow-up actions with owners.

Contact and escalation are recorded in the office's operational contacts; the technical lead is the portal maintainer. Keep a printed copy of this section with the runbook.

## 11. Secret and key rotation

| Secret                    | Rotation                               | Consequence                                                                                                                                     |
| ------------------------- | -------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `APP_SIGNING_SECRET`      | Quarterly, or immediately on suspicion | Outstanding email action links stop working; users must use the portal. Version the secret so live links can be honoured during a short overlap |
| Supabase service-role key | On staff change or exposure            | All server deployments must be redeployed together                                                                                              |
| Gmail App Password        | On staff change, or if mail is abused  | Outbound sending and inbound polling pause until the new value is deployed                                                                      |
| pgcrypto keys             | Annually, with `key_version`           | Old rows stay readable; re-encrypt lazily or in a batch job                                                                                     |
| `CRON_SECRET`             | Quarterly, or on exposure              | Cron routes reject until Vercel env is updated                                                                                                  |

Rotation steps for each are in [RUNBOOK.md](./RUNBOOK.md). Never rotate by editing a value in a shared document; write it directly to Vercel/Supabase and to the office's sealed record.

## 12. Vulnerability disclosure

Report suspected vulnerabilities privately to the CQST office at `cqst.internal@gmail.com` (monitored mailbox) with affected route or component, reproduction steps and impact. Do not open a public issue, do not test against production data, and do not access records that are not yours. Acknowledgement within three working days; remediation timeline agreed with the chair. The office confirms the final contact address before launch.

## 13. Pre-launch checklist

- [x] RLS suite green for all seven roles and all profile states (`active`, `on_hold`, `blocked`, `suspended`, `alumni`), asserting deny as rigorously as allow.
- [x] AAL1 blocked from every privileged route and action (`/mfa` challenge/enrolment enforced for `super_admin`, `chair`, `prof`, and enrolled TOTP users).
- [ ] Forged and forwarded approvals quarantined; link-scanner `GET` mutates nothing (`POST /api/action` wired atomically).
- [ ] CSP enforced with nonces; no `unsafe-inline` / `unsafe-eval`.
- [ ] `npm audit --audit-level=high` clean; lockfile committed.
- [ ] Last-super-admin trigger tested; step-up re-auth tested.
- [ ] Backup restore drill passed and hash chain re-verified after restore.
- [ ] Retention purge dry-run reviewed; legal-hold exception tested.
- [ ] Incident contacts printed and stored with the runbook.

---

## On-premise notes (current)

- Hosted at 172.18.72.31 over LAN HTTP; no TLS. Add a reverse proxy before exposing beyond the centre network.
- Postgres, auth, REST and storage bind to the host; restrict 54321/54322 to loopback if the network is untrusted.
- TOTP MFA (AAL2) is enforced at `/mfa`, middleware, page guards, and privileged server actions.
- Rotate the SSH password and Gmail App Password; both have appeared in chat.
