# Notification, mail and platform-scale contract

Status: **planning contract.** Implements the management rules for CQST now and
for every school/centre later. No mail account is created by this document.

---

## 1. Ownership and responsibility

| Area | Owner | Not the owner |
|---|---|---|
| Platform, deployments, incidents, bugs, integrations, mail platform identity, account lifecycle, break-glass | **super_admin** (developer/platform account) | chair, office |
| School data, day-to-day operations, onboarding, accounts in the school, bookings, resources, seats, TA allocation, freeze/grace, exports | **office** | super_admin |
| Authority signature and final approval, faculty/office leave, org policy | **chair** | office, super_admin |
| Academic decisions, thesis supervision, recommendations, TA academic sign-off | **guide / PI** | chair, office |
| APC/DC review and progress tracking | **committee**, with the guide as decision maker | office |
| Project hierarchy, PI/Co-PI, project members | **PI** | guide (unless the PI is also the guide) |

**Super-admin is not a data role.** It can break glass only with a reason,
a time limit, and an audit entry. It does not sit in academic or operational
queues.

**Office is the operational root of the school.** It owns the data and the
day-to-day controls. The chair signs and approves; the guide decides academics.

---

## 2. Channel policy — notification first, email last

Three channels, in this order:

1. **In-app notification** — the default for every event.
2. **Push** — only for time-sensitive action (approval waiting, freeze closing,
   meeting starting, security alert).
3. **Email** — only for mail-shaped or formal/external cases, or a digest the
   person opted into. Never the primary bus.

### 2.1 What may send email

| Case | Email? | Why |
|---|---|---|
| Formal decision record (leave/claim approved, rejected, returned) | **Yes** | The record is evidence and may be needed outside the portal |
| External party (guest speaker, external DC member, outside applicant) | **Yes** | They have no portal account |
| Account recovery / onboarding link | **Yes** | It is the only way in |
| Statutory or deadline notice from the office | **Yes** | Must reach the person even if they do not sign in |
| Freeze/grace warning before a window closes | **Yes, once** | Prevents a missed submission |
| Security alert (new device, role/seat change, break-glass) | **Yes** | Account safety |
| Approval waiting for you | **No — push + in-app** | The portal queue is the source |
| New announcement / event / task | **No — in-app**, optional digest | High volume, low urgency |
| Chat message | **No** | Never email chat |
| Ticket/office request status | **In-app**; email only on final decision | Avoid noise |
| Compute job status | **In-app**; email only on failure that needs action | Avoid noise |
| Reminder (deadline, DC review) | **Digest**, not per-item | Batch |
| Bug report / platform incident | **Super-admin email only** | Developer responsibility |

### 2.2 Hard limits

- Per-user email cap: **prof 10/day, chair 15/day, office 30/day, scholar 5/day**.
  A cap breach queues into the next digest, never drops silently.
- Quiet hours: **20:00–08:00 IST**. Non-urgent mail waits for 08:00.
- Coalescing: same event key within 5 minutes = one message.
- Deduplication: one email per (event, recipient, decision) even if the action
  is retried.
- Every non-statutory email has an unsubscribe/preference link. Statutory and
  security mail cannot be unsubscribed.
- Bulk mail > 5 recipients must use **BCC**; the recipient list is never exposed.
- No email body contains a balance, diagnosis, bank detail, attachment or
  password. Reference + authenticated link only.

---

## 3. CC / BCC hierarchy

The rule is: **To** the actor who must act; **CC** the accountable role; **BCC**
the distribution list.

| Event | To | CC | BCC |
|---|---|---|---|
| Leave submitted (scholar) | guide | office seat | — |
| Guide recommends | office seat | chair seat | — |
| Chair final decision | applicant | guide, office seat | — |
| Claim submitted (scholar) | guide | office seat | — |
| Claim final (scholar) | applicant | guide, chair seat | — |
| Claim (faculty/office) | chair seat | office seat | — |
| Booking request | office seat | guide (scholar request) | — |
| Booking decision | requester | office seat | — |
| Meeting invite | invitees | chair (if org meeting) | — |
| Announcement to a group | group list | — | all recipients |
| Onboarding decision | applicant | office seat | — |
| Seat/role change | affected person | chair, office | — |
| Freeze/grace notice | affected people | chair | — |
| DC/APC review | scholar, guide, committee | office seat | external members |
| TA duty allocation | scholar, guide, incharge | office seat | — |
| Incident/bug | super-admin | office (if school-impacting) | — |

Rules:

- Never put a student's personal address in `To`/`CC` for a group message.
- The office seat is the stable address; the holder may change.
- The chair seat is the stable address; the holder may change.
- The guide is a person; use the guide's own address, not a seat.
- A person in more than one role gets one message, not one per role.
- External DC members are BCC; they never see the scholar's address list.

---

## 4. Mail identity

### Now (CQST only)

- Platform identity: **cqst.internal@gmail.com**, owned by **super_admin**.
- No new mailbox is created.
- Notifications that must email use the platform identity; the office seat is
  the reply-to for operational mail.
- The CQST chair/office seats exist as holders, but their mailbox fields stay
  empty until the school mail service is authorized.

### Future (each school/centre)

`org_mail_identities`:

- `org_id`, `provider` (`gmail|smtp|ses`), `from_email`, `from_name`,
  `reply_to`, `dkim_domain`, `enabled`, `is_default`, `created_by`,
  `created_at`.
- Sender resolver: org identity → platform default → fail closed.
- Super-admin manages identities; the org office sees its own identity but
  cannot change the platform default.
- Inbound ingestion is **opt-in per org** and per category. A school without a
  mailbox simply has no inbound ingestion; the portal still works.

### Deliverability

- SPF, DKIM, DMARC for every sending domain.
- `List-Unsubscribe` and `List-Unsubscribe-Post` for non-statutory mail.
- Bounce/complaint handling: hard bounce → suppress, fall back to in-app, alert
  the office; soft bounce → retry with backoff.
- Per-org suppression list; no cross-org suppression leakage.

---

## 5. Notification model

### Event envelope

Every event has:

- `event_key` (stable idempotency key),
- `org_id`,
- `actor_id`, `recipient_ids`,
- `category` (`approval|decision|booking|meeting|task|announcement|security|system`),
- `urgency` (`immediate|daily|weekly`),
- `record_type`, `record_id`, `deep_link`,
- `email_allowed` (derived from the policy table, not from the caller).

### Storage

- `notifications` (in-app, per user, read/unread, org-scoped).
- `notification_preferences` (per user, per category: in-app/push/email/none).
- `email_outbox` (leased worker, attempts, backoff, dead-letter).
- `email_events` (sent, delivered, bounced, complained, unsubscribed).
- `notification_digest_queue` (daily/weekly batch).

### Fan-out

- One DB statement inserts notifications for a group; never a per-user loop.
- Large groups are chunked (500) in a background job.
- Max recipients per event: 500; beyond that it becomes a digest/broadcast job.
- Push fan-out is capped per org and per minute.
- If a channel fails, the next channel is not blocked.

---

## 6. Resource optimization

### Database

- `org_id` first in every composite index.
- Keyset pagination for lists (leave, claims, audit, notifications, chat).
- One query per list page; no per-row name/role lookups.
- Materialized summaries for dashboard counters, refreshed by trigger or cron.
- Partition candidates when volume grows: `audit_log`, `email_messages`,
  `notifications`, `email_outbox`.
- Connection budget: PgBouncer in transaction mode, pool size per app instance.

### Application

- Outbox worker batch size 20–50; exponential backoff; dead-letter after 5.
- Digest job runs every 15 minutes; quiet hours respected.
- Cache reference data (roles, rooms, leave types, org settings) with tags.
- No service-role fan-out on a request path; use a job.
- Image/logo assets are static and cached; document previews use signed URLs
  with short TTL.

### Capacity targets

| Metric | Target |
|---|---|
| In-app notification insert p95 | < 50 ms |
| Email queued → sent p95 | < 60 s (immediate), < 15 min (digest) |
| Outbox backlog | < 100 rows |
| Failed jobs in 24h | 0 unexplained |
| Email bounce rate | < 2% |
| Complaint rate | < 0.1% |
| Per-user email volume | under the cap |
| Duplicate notifications | 0 |

---

## 7. Robustness and security

- **Isolation:** every row is org-scoped; every policy starts with the org
  predicate; super-admin is platform-global but data-blind without break-glass.
- **Least privilege:** seats are explicit; a role grant is not a data grant.
- **Break-glass:** reason, duration, scope, audit, and a notification to the org
  chair/office. Time-boxed and reviewable.
- **PII:** masked by default; email bodies carry reference + link only; chat and
  mail display is on demand, audited.
- **Anti-abuse:** rate limits on public forms, mail probe, auth, chat; moderation
  and reporting for chat/mail; attachment scanning.
- **Reliability:** idempotent actions, leases, retries, dead-letter, circuit
  breaker around the mail provider, graceful shutdown.
- **Observability:** structured logs with event key and org, metrics for queue
  age/failures/bounces, alerting for backlog, bounce spike, 5xx, restore age.
- **Testing:** RLS allow+deny per role/org, email policy matrix tests, E2E for
  the critical flows, load test for fan-out, failure injection for the provider.

---

## 8. Edge cases to design for

1. Office/chair holder changes mid-approval — token binds seat + holder; old
   links die; the queue stays with the seat.
2. Guide changes — pending approvals re-route to the new accepted guide; the
   old guide loses access; audit both.
3. Student moves group — group tasks/chats/resources access changes at once.
4. Joint PhD external partner — sees research progress only; no leave/claims.
5. Project PI changes — project authority transfers; academic authority does
   not.
6. Freeze/grace crossing midnight IST — one clock (`todayIST`), one rule.
7. Submission in flight when the office freezes — accepted within grace, then
   read-only; office correction is audited.
8. Email bounce — suppress, fall back to in-app, alert office.
9. Duplicate account / merged identity — merge workflow, preserve audit.
10. Bulk announcement — BCC, chunked, capped; opt-out honoured.
11. Emergency/medical — bypass quiet hours, still capped; notify chair/office.
12. Super-admin break-glass — reason, time limit, audit, notify org.
13. Cross-org mistake — RLS denies; the UI never offers another org's record.
14. Provider outage — outbox holds, in-app/push still work, alert super-admin.

---

## 9. Implementation phases

1. **Notification centre + preferences** (in-app first; email policy table).
2. **Email policy engine** (email_allowed, caps, quiet hours, dedupe, digest).
3. **Seat-aware recipient resolver** (org office/chair, guide, PI, committee).
4. **CC/BCC composer + suppression/bounce handling.**
5. **Org mail identity + sender resolver** (CQST platform identity now; schools later).
6. **Inbound ingestion opt-in** per org/category.
7. **Resource optimization** (outbox batching, indexes, pagination, caching).
8. **Observability + load/failure tests + runbooks.**

## 10. Acceptance tests

- A professor receives no more than the daily cap and zero duplicate emails.
- A scholar's leave decision goes to the scholar, CC guide, BCC office; no
  student addresses are exposed.
- A group announcement is BCC-only and chunked.
- A quiet-hours message is queued, not dropped.
- A provider outage leaves mail queued and in-app working.
- A bounce suppresses the address and alerts the office.
- A seat transfer keeps the same address and kills pre-handover action links.
- A super-admin data access is impossible without a recorded break-glass.
- A CQST record is never visible to another org (when seeded).
- Every non-statutory email has a working unsubscribe link.

---

## 11. Decisions to confirm

1. Email caps and quiet hours (defaults above).
2. Which events are immediate email vs digest vs in-app only.
3. CC/BCC matrix (defaults above).
4. CQST mail identity stays `cqst.internal@gmail.com` under super-admin until
   the school service is authorized.
5. Inbound ingestion categories enabled for CQST (none by default).
6. Break-glass: 30 minutes, reason required, notify chair + office.
7. Notification/email retention: 12 months, audit 7 years.
8. Professors may opt out of non-statutory email but not security/decision mail.
