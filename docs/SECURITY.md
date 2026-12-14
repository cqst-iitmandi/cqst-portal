# Security operations

Operational security reference for the CQST Portal. It describes the controls the code actually
implements at migration `0072` and, where a control is only a target, says so. The authority order
is: Postgres RLS and helpers, then server actions, then the route table, then navigation. If this
document and those disagree, they win and this document is the bug.

## 1. Threat model

Abbreviated STRIDE. Each row names the realistic vector for an invitation-only academic system on
one host.

| Threat                 | Vector                                                            | Control in this build                                                                                                                       |
| ---------------------- | ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| Spoofing               | Credential stuffing, phishing, forged approval                    | Invitation-only accounts; TOTP MFA for privileged roles and live seats; neutral sign-in errors; signed unsubscribe links; no anonymous mutation |
| Tampering              | Client-supplied ids/totals, SQL injection, edited evidence        | RLS on every table; Zod at every boundary; identity re-derived from the session; append-only rows; hash chains                              |
| Repudiation            | "I never approved that"                                           | Hash-chained `leave_approvals` and `audit_log`; IP/UA hashes; printable record with QR verification                                          |
| Information disclosure | IDOR, leaked signed URL, PII in mail                              | Object-level policies; 60-second signed URLs; no PII in mail bodies; application-layer field encryption                                     |
| Denial of service      | Form spam, mail bombing                                           | Database-backed rate limits on the public forms/probes; size caps; body limits                                                             |
| Elevation of privilege | Self-granted role, forwarded approval, stale global role          | Rank checks in the database; last-super-admin guard; seat-first authority; break-glass is time-boxed and audited                            |
| XSS                    | Announcement/chat content                                         | Escaped rendering; CSP blocks third-party script origins (but allows inline — §7)                                                           |
| CSRF                   | Cross-site form posts                                             | Supabase session cookies, `SameSite` defaults, and the fact that mutations are POST server actions; no blanket origin check               |
| Supply chain           | Compromised dependency                                            | Pinned versions and a committed lockfile; `npm audit` is **not** wired into CI (see §13)                                                    |

## 2. Authentication and MFA

- Supabase Auth (GoTrue), email + password. Public signup is disabled at the project level.
- Accounts exist only by office/chair/super-admin creation or an approved onboarding application.
  There is **no `/invite/[token]` flow**: an account is created with a single-use recovery link,
  not a 72-hour invitation token.
- Password policy is a 12-character minimum in `updatePasswordAction`; there is no zxcvbn scoring
  and no HIBP lookup in this build.
- **TOTP MFA is mandatory** for `super_admin`, `chair`, `prof` and `office`, and for any person
  holding a live office/chair **seat** in the active org, when
  `feature_flags['policy.mfa_required']` is on (the default). It is also enforced for anyone who
  has enrolled a factor.
- `requiresMfa()` in `src/lib/authority.ts` is the shared session rule; the proxy
  (`src/lib/supabase/middleware.ts`) applies the same role/seat/flag test inline before the page,
  server-action and API branches, and `getSession()` exposes the answer to the guard and the
  actions. Keep the two in step when the rule changes. An AAL1 session cannot render a privileged
  route or call a privileged action.
- There is **no step-up re-authentication** inside an AAL2 session; AAL2 is the step-up.
- Admins never see or set a password. A reset issues a single-use recovery link through
  `auth.admin.generateLink({ type: 'recovery' })`; no password is generated, displayed or mailed.

## 3. Session policy

| Property                | What the code does                                                                                       |
| ----------------------- | -------------------------------------------------------------------------------------------------------- |
| Cookie handling         | Supabase `@supabase/ssr` sets and refreshes the auth cookies; the app does not add a second session store |
| Token refresh           | The proxy refreshes the session and calls `getUser()` before a protected route renders                    |
| Blocked / suspended     | Signed out at the proxy on the next request; RLS also denies `is_member()`                               |
| Course student, no access | Redirected to `/access-ended`; the account and records are kept                                        |
| Revocation              | `signOutEverywhere` ends the account's sessions; block/suspend and chair transfer sign the affected sessions out. A role/seat change is re-read from the database on the next request, so a stale JWT does not keep the authority. |
| Absolute / idle timeout | Not enforced by the application; GoTrue's own token lifetime applies                                     |

Authenticated HTML is served private/no-store by the framework's dynamic rendering. The role table
in Postgres is authoritative; roles in the JWT are a convenience.

## 4. Authorisation: seat first, global only where truly global

This is the rule a reviewer must internalise. The **live office/chair seat in the row's org** is the
authority. A global `office`/`chair` role is a transitional marker for the caller's **primary** org
and applies only while that org has no live seat for the role. A transferred-out holder keeps the
role row for the audit trail and loses the power.

| Actor / key                         | Scope                                                                                                           | Where enforced                                                                 |
| ----------------------------------- | --------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| Live office seat in org X           | Office powers for org X only — accounts, onboarding, rooms, bookings, claims, mail ledger, exports              | `app.is_org_office(X)`, `is_org_office` in routes/actions, 0054/0060/0070       |
| Live chair seat in org X            | Chair powers for org X only — final leave, chair-stage claims, CQST-scope audit                                | `app.is_org_chair(X)`, `is_org_chair`                                          |
| Legacy global `office` / `chair`    | Bridge for the caller's primary org while no live seat exists; never any other org                              | `app.is_org_*` bridge, `getSession().legacyApplies`, 0061 pins it to primary    |
| `super_admin`                       | Truly global platform role, outside the org plane. No academic decision queue; leave/claims/progress records need break-glass; account/audit and the operational `/admin` queues are its own scope | `app.has_role('super_admin')`, `/admin/platform`, 0053/0054 |
| `resources_manager`                 | Secondary capability role for resources and compute; not an admin-console or org authority                      | `RESOURCE_MANAGERS`, `compute` scheduling policies                              |
| Personal branches                   | Owner / assignee / requester / guide / committee member / reporter; relationship-scoped, not org authority      | per-table policies and helpers                                                  |
| Platform/system tables              | `job_runs`, `email_unsubscribes` have no org column and no org authority                                        | 0070 inventory comments                                                         |

Other invariants:

- **The active org is a validated request fact.** The proxy discards an inbound `x-org-id`,
  re-resolves the member's cookie against live `org_memberships`, and stamps the validated id;
  `app.active_org_id()` (0061) accepts it only for a live active membership. A forged header
  cannot move a write. Reads union every live membership; writes and `org_id` defaults follow the
  active org.
- **Tenant natural keys are per org.** `(org_id, slug)` for events/announcements,
  `(org_id, code)` for projects/resources, `(org_id, user_id, academic_year)` for leave balances
  and `(org_id, user_id, event_key)` for notifications (0069, 0072). A platform row (`org_id`
  null) keeps a separate global namespace.
- **The supported audit writer.** `authenticated` has no `INSERT` on `audit_log` (0060 revoked it,
  closing the forged-row hole). Every action writes through `public.write_audit(action,
  entity_type, entity_id, before, after, org_id)` — wrapped by
  `src/server/services/audit-writer.ts` — which derives the actor from the JWT, validates the
  actor's membership of the org and stamps it. The module's only fallback is the legacy direct
  insert when the RPC is *absent*; a permission or membership failure is a failed audit, never a
  silent service-role write.
- **One lifecycle writer.** `public.set_account_status()` (0066) is the only writer of
  `profiles.status`; it enforces the five states, compare-and-set, suspend/alumni rules, the
  last-super-admin guard and "office may not act on the chair", and writes the
  `account.status.change` row in the transaction.
- **Break-glass is a time-boxed audit grant, not a role.** A super-admin requests 5–120 minutes with
  a reason from `/admin/platform` (Access tab); the grant is a hash-chained
  `platform.break_glass.start` row, `app.platform_break_glass_active()` decides access, and
  `end_platform_break_glass()` records an early end. It expires by clock.
- **Known residue.** 0070 rewrote the remaining org-scoped policies to the seat, but helper
  functions called *inside* policies (`can_view_event`, `can_manage_event`, `can_view_meeting`,
  `can_manage_meeting`, `can_view_project`, `can_view_committee`, and the
  announcement/task/leave-insert/profile guards) still ask the global role. The chat helpers were
  rewritten for `0078` and are conversation-scoped, not role-scoped (§5.1). The restrictive
  org-scope policies keep the remaining residue inside one tenant; it is the next wave, stated
  rather than hidden.

## 5. RLS model and helpers

RLS is the authorisation authority, not a second line behind the UI.

- Every table: `ENABLE ROW LEVEL SECURITY` **and** `FORCE ROW LEVEL SECURITY`. No policy means no
  access. `anon` is revoked; append-only evidence tables have no update/delete grant.
- Policies are per operation; there is no blanket `USING (true)`.
- Helpers live in the `app` schema, are `SECURITY DEFINER`, and pin `search_path`.

| Helper                                        | Purpose                                                                                       |
| --------------------------------------------- | --------------------------------------------------------------------------------------------- |
| `app.can_access_portal()`                     | True for active/on_hold/alumni profiles, subject to the course-student boundary                |
| `app.is_member()`                             | True only for `active` profiles (all writes)                                                   |
| `app.roles()` / `app.has_role()` / `app.has_any()` | Live roles with expiry and portal status applied                                          |
| `app.is_org_member/office/chair(org)`         | Seat-aware membership and authority, with the primary-org legacy bridge                        |
| `app.active_org_id()` / `app.request_org_id()` | Validated active org from the request header, with the documented fallback order              |
| `app.is_advisor_of()` / `is_primary_guide_of()` | Guide relationship; only the primary guide decides                                          |
| `app.is_project_lead_of()` / `project_lead_for()` | PI/sole-co-PI authority for project staff                                                 |
| `app.is_frozen()` / `claim_window_open()` / `report_cycle_open()` | Object-level window checks                                            |
| `app.can_grant_role()` / `rank()`             | Grant ceiling                                                                                 |
| `app.platform_break_glass_active()`           | Live, unexpired, not-ended platform read grant                                                |
| `app.set_audit_hash()`                        | Hash-chained audit writer                                                                     |

### 5.1 Chat visibility and attachments

Chat is the one surface where **seniority buys nothing**: a private team, a private channel, a
`dm` or a `group_dm` is readable only by its members.

- `app.can_view_chat_channel(channel)` is the single read rule. It requires a live membership of
  the channel's organisation, then: channel membership for `dm`, `group_dm` and `private`; team
  membership for `standard`, or organisation membership when the team is public.
- A live office/chair seat, and the global `office`/`chair` key, do not widen it. There is no admin
  bypass on the transcript; moderation works from reported rows (`chat_reports_*`), not from a
  silent read.
- `app.can_post_chat_channel(channel)` = can view **and** not archived.
  `app.can_manage_chat_channel(channel)` = channel owner, team owner or platform `super_admin`.
- The unread endpoint (`GET /api/chat/unread`) returns the caller's own count only, with an
  `ETag`/304 and no role branch.
- **Attachments** live in the private `chat` bucket under
  `chat/<channel-uuid>/<uuid>-<safe-name>`. Read requires
  `app.can_view_chat_channel(app.chat_channel_from_path(name))`; write requires
  `can_post_chat_channel` for the same path. The cap is 10 MB and the MIME allow-list is images,
  PDF, text, office documents and zip. Links are short-lived signed URLs; there is no public
  object, no anonymous read, and no direct HTML/SVG render of a stored file. Filenames are
  sanitised and rendered as text.
- Messages are soft-deleted (never hard-deleted by a client), an author edits the content and never
  the sender, and an attachment row is bound to one message and channel so a file cannot be
  re-pointed to another conversation.

## 6. Email security, unsubscribe and statutory mail

- Workflow mail is persisted in `email_outbox` (org-scoped, seat-scoped select). The body carries a
  reference and a portal link, not a balance, diagnosis, receipt, OTP or password. A free-text
  approver note can appear in a return/reject body and in the stored payload; office/chair of that
  org may read it.
- OTP and recovery payloads are redacted in the outbox.
- The accountable office/chair **seat** is resolved into CC by `src/server/email/cc.ts` for every
  plan that names a seat slot; it is deduplicated against `To`. A guide, applicant, invitee or
  audience is supplied by the call site because only it knows the record context.
- A send above five recipients puts the audience in `Bcc` (platform identity in `To`, 40 per
  provider message). A permanent bounce suppresses the address in `email_suppressions`, records
  `email_events`, and falls back to in-app with an office alert.
- **Routine mail carries a one-click unsubscribe.** `List-Unsubscribe` and
  `List-Unsubscribe-Post` point at `/api/unsubscribe`; the token is stateless HMAC-SHA256 over
  `{ user, expiry, key version }` (one-year life). The endpoint acts without a session; the durable
  `email_unsubscribes` row plus the preference rows stop later routine mail. A **decision,
  security or statutory** message ignores the opt-out and keeps sending. A leaked database does
  not hand out unsubscribe links.
- **Signed action links are dormant.** `/api/action` and `email_action_tokens` exist for a
  single-use, authority-rechecked decision, and `GET` never mutates. No call site mints a token or
  puts one in a message, so workflow mail links to the portal and decisions happen there.
- Inbound mail is a **connectivity probe** (`/api/cron/inbound` reads at most one message and
  stores nothing). The `email_messages` ledger, DKIM verification, quarantine and reply-to-decision
  pipeline are schema/target, not runtime.

## 7. Headers and CSP

Headers set in `next.config.ts` for all routes:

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

The current CSP is a baseline, not a nonce pipeline:

```
default-src 'self';
script-src 'self' 'unsafe-inline' ['unsafe-eval' in development only];
style-src 'self' 'unsafe-inline';
img-src 'self' data: blob:;
font-src 'self';
connect-src 'self' <supabase origin> wss://<supabase host>;
frame-ancestors 'none';
object-src 'none';
base-uri 'none';
form-action 'self'
```

`unsafe-inline` is required because the App Router bootstrap is inline and no nonce pipeline
exists. A stricter CSP is a target, not a claim.

## 8. Rate limits

Atomic counters in Postgres (`consume_rate_limit`), bucket + actor and a fixed window. Only the
buckets the code actually calls are listed; sign-in and password-reset are **not** limited by the
application (GoTrue may apply its own).

| Bucket                     | Limit                          | Key                    |
| -------------------------- | ------------------------------ | ---------------------- |
| Onboarding submit          | 5 / IP / hour; 3 / email / hour | IP, institute email    |
| Onboarding OTP resend      | 10 / IP / hour                 | IP                     |
| Onboarding OTP verify      | per-address and per-reference  | email, reference       |
| Public event opt-in        | 5 / IP / hour; 3 / guest / day | IP, guest email        |
| Mail probe                 | 1 / minute                     | client address         |
| Push fan-out               | 60 / org / minute              | org                    |

Exceeding a limit returns a uniform response; the neutral sign-in sentence means an unknown email
and a wrong password are indistinguishable in the body (timing is not equalised by the app).

## 9. Audit and hash chains

- `audit_log` is append-only (no update/delete grant; no client `INSERT` since 0060) and
  hash-chained. Each row records actor, role at the time, entity, before/after diff, IP hash,
  user-agent hash and request id. The supported write path is `public.write_audit(...)` through
  `src/server/services/audit-writer.ts`; an action that cannot write its audit row reports or
  rolls back instead of degrading to a service-role insert.
- `app.set_audit_hash()` takes an advisory transaction lock and hashes
  `prev_hash | org_id | actor | role | action | entity | before | after | UTC timestamp`.
  `org_id` is immutable (`guard_audit_org`). Audit rows are chained globally but read per org/actor
  scope.
- `leave_approvals` stores a `signature_hash` over the canonical request summary, approver,
  timestamp, comment and the previous decision's hash, plus a content digest (signature v2;
  historical v1 rows still verify). `/verify/[token]` recomputes the chain in TypeScript.
- `claims` refuse `approved` without an approval row at the closing stage
  (`app.require_claim_approval_evidence`).
- `email_messages` has an append-only hash function, but no runtime writes the ledger in this
  build (inbound is a probe).
- Leave decisions are one 0058 RPC (approval row, request update and audit together). A claim
  writes its approval row, then the status, and removes the approval if the status write fails;
  the 0055 trigger refuses an `approved` claim without matching evidence. Meeting/booking
  transitions are single RPCs. Where the action writes the audit separately, a failed audit is
  reported rather than silently ignored — it is not claimed to be atomic with the record.
- There is **no alerting pipeline** on failed logins, audit changes or bounce rate in this repo;
  the timers and log checks are operational (see [RUNBOOK.md](./RUNBOOK.md)).

Verification SQL is in [RUNBOOK.md](./RUNBOOK.md#verify-an-approval-hash-chain).

## 10. Incident response

1. **Declare and contain.** Name an incident lead. If credentials may be exposed, revoke sessions
   and rotate the affected secret before investigating further.
2. **Preserve evidence.** Do not delete rows or mail. Export the relevant `audit_log` slice and
   provider logs to a read-only store.
3. **Assess scope.** Determine which tables, mailboxes and tokens were reachable. Check signed-URL
   issuance and export audit rows for data egress.
4. **Eradicate and recover.** Patch the root cause, rotate `APP_SIGNING_SECRET` if unsubscribe
   tokens are implicated, restore from a verified backup if integrity is in doubt. Verify hash
   chains after any restore.
5. **Notify.** Institutional IT and the chair; affected users where personal data was involved.
   DPDP Act timelines apply — do not wait for a complete forensic picture to start the clock.
6. **Review.** Blameless post-incident note within five working days: timeline, root cause, control
   that failed, follow-up actions with owners.

## 11. Secret and key rotation

| Secret                    | Rotation                               | Consequence                                                                                                                     |
| ------------------------- | -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `APP_SIGNING_SECRET`      | Quarterly, or immediately on suspicion | Outstanding **unsubscribe** links stop working; a decision link is not affected because none is minted. Keep the previous secret for the overlap window |
| Supabase service-role key | On staff change or exposure            | Redeploy every server process together; existing auth sessions are invalidated if the JWT secret rotates                        |
| Gmail App Password        | On staff change, or if mail is abused  | Outbound sending and inbound polling pause until the new value is deployed                                                      |
| `FIELD_ENCRYPTION_KEY`    | Annually, with a key version           | Old rows stay readable; re-encrypt lazily or in a batch job                                                                     |
| `CRON_SECRET`             | Quarterly, or on exposure              | Cron routes reject until the environment file is updated                                                                        |

Rotation steps are in [RUNBOOK.md](./RUNBOOK.md). Never rotate by editing a value in a shared
document; write it directly to the server environment and the office's sealed record.

## 12. Vulnerability disclosure

Report suspected vulnerabilities privately to the CQST office at `cqst.internal@gmail.com`
(monitored mailbox) with affected route or component, reproduction steps and impact. Do not open a
public issue, do not test against production data, and do not access records that are not yours.
Acknowledgement within three working days; remediation timeline agreed with the chair.

## 13. Pre-launch checklist

- [x] RLS suite exists for the role set and all five profile states, asserting deny as rigorously
      as allow (`npm run test:rls`); it is the gate, not a claim that this checkout was run today.
- [x] AAL1 blocked from every privileged route and action, including a seat-only office holder.
- [x] Forged or stale `x-org-id` cannot move a write; tenant keys are per org.
- [x] Account lifecycle has one audited writer; break-glass is time-boxed and auditable.
- [x] One-click unsubscribe is live; decision/security/statutory mail is exempt.
- [ ] CSP enforced with nonces; `unsafe-inline` removed.
- [ ] Login and password-reset rate limits wired to `consume_rate_limit`.
- [ ] `npm audit --audit-level=high` wired into CI; the dependency tree is clean.
- [ ] Backup restore drill passed and hash chain re-verified after restore.
- [ ] Retention purge is a scheduled, tested procedure (it is documented, not automated).
- [ ] TLS terminated in front of the app; HSTS then has effect.
- [ ] Inbound mail ledger and reply-to-decision pipeline built (both are probes/targets today).

---

## On-premise notes (current)

- Hosted at `http://172.18.72.31:3000` over LAN HTTP; no TLS. Add a reverse proxy before exposing
  beyond the centre network.
- Postgres, auth, REST and storage bind to the host; restrict 54321/54322 to loopback if the
  network is untrusted.
- TOTP MFA (AAL2) is enforced at `/mfa`, the proxy, page guards and privileged server actions.
- Rotate the SSH password and Gmail App Password; both have appeared in chat.
