# Notifications and email

## 1. Purpose and scope

This domain is the portal's notification and mail layer:

- the in-app notification centre and unread bell;
- per-category channel preferences (in-app, push, email, digest);
- the single delivery policy (event class, daily caps, quiet hours, coalescing, dedupe);
- the persisted outbox, immediate send, cron dispatch, digest queue and delivery events;
- suppression after a permanent bounce, with in-app fallback and an office alert;
- branded workflow email, the template registry, announcements and the platform changelog;
- the signed leave-action link, and the mail probe/preview endpoints.

It is CQST-only in content and sender identity. Mail is sent through the configured Gmail/SMTP
account; no per-centre mailbox is created and `org_units.office_email`/`chair_email` stay NULL.

The module deliberately separates **policy** (`src/lib/notification-policy.ts`, pure) from
**runtime** (`src/server/email/*`, database). The policy is the design contract; the runtime is
what the portal actually does. Where they diverge, §6 and §8 say so.

## 2. Roles and who can do what

| Capability                                             | super_admin |     chair      |         prof         |     office     | everyone else |
| ------------------------------------------------------ | :---------: | :------------: | :------------------: | :------------: | :-----------: |
| See and read own notifications                         |     Yes     |      Yes       |         Yes          |      Yes       |      Yes      |
| Change own channel preferences                         |     Yes     |      Yes       |         Yes          |      Yes       |      Yes      |
| Fan out an in-app notification to up to 500 recipients |     Yes     | Yes (org seat) |          No          | Yes (org seat) |      No       |
| Publish an announcement                                | Changelog only |   Yes       | To own advisees only |      Yes       |      No       |
| Broadcast to the whole centre                          | Changelog only |   Yes       |          No          |      Yes       |      No       |
| Pin an announcement                                    | Action only |      Yes       |          No          |       No       |      No       |
| Publish a platform changelog                           |     Yes     |       No       |          No          |       No       |      No       |
| Change another person's preferences                    |     No      |       No       |          No          |       No       |      No       |

The fan-out action `createNotificationsForRecipients` accepts a super-admin, an org office seat, an
org chair seat, a global office role or a global chair role. It does not accept a professor. It
validates every recipient id against an active account (and, for a non-super-admin caller, the
caller's own org) and returns the number actually inserted, not the number attempted.

Announcement authority (`src/server/actions/announcements.ts`):

- publishers: `prof`, `chair`, `office`, `super_admin` (a professor is limited to `advisees`);
- broadcasters: `chair`, `office`, `super_admin`;
- pinners/overseers: `chair`, `super_admin`.

The composer route (`/announcements/new`) is chair/prof/office; the platform role publishes
platform-wide notices from the changelog tab instead, but the announcement action still accepts it.
The platform role does not sit in academic queues: the academic route table (`src/lib/access.ts`)
keeps `super_admin` out of leave/claims/approvals. Its org-data access is the audited break-glass
path in 0054, not a blanket read.

## 3. End-to-end flow and states

### 3.1 One event, per-recipient delivery

```
domain action
   └─ sendPortalEmail(...)
        ├─ dedupe + cap recipients (max 500)
        ├─ load profiles, live roles, prefs, today's sent count, last mail (chunked 100)
        ├─ planDelivery(eventKey, recipient)  ← the only channel decision
        │     ├─ in_app  → notifications row written first (idempotent user+event)
        │     ├─ push    → only immediate events with push enabled
        │     ├─ email   → send / deferred to 08:00 / digest / skip
        │     └─ digest  → notification_digest_queue
        ├─ queueAndSendEmail(...) → email_outbox row per recipient transition
        └─ best-effort immediate provider send
              ├─ unsubscribable: one message per recipient, each with its own
              │     List-Unsubscribe / List-Unsubscribe-Post link
              ├─ ≤ 5 recipients: one message, recipients in To, seat in CC
              └─ > 5 recipients: platform identity in To, audience in Bcc, 40 per message
                    └─ on failure / no provider: stays queued for /api/cron/dispatch
```

- `sendPortalEmail` never throws: a notification failure must not roll back the decision that
  already committed. In-app rows are written **before** any mail decision.
- A direct `queueAndSendEmail` call applies the same policy as a safety net (`applyPolicy !== false`).
- A failed recipient-metadata read is not a licence to send ungated: mail is skipped, the in-app
  rows still go, and the event is logged.
- `email_outbox` is the durable record. The dispatcher leases rows, re-checks suppression, quiet
  hours and the cap **at send time**, and marks `sent` / `failed` / `suppressed`.
- The digest drain batches routine mail into a daily/weekly message instead of per-item mail and
  reschedules inside quiet hours.

### 3.2 Event policy

`EVENT_POLICY` in `src/lib/notification-policy.ts` assigns every event a category, urgency, email
class and coalescing window. The classes:

| Class           | Meaning                                              | Examples                                                                                                    |
| --------------- | ---------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `never`         | In-app only (some also push)                         | Chat (`chat.activity`), compute progress, routine booking confirmation                                     |
| `digest`        | Digest only, usually opt-in                          | Announcements, event published/cancelled, task assigned, deadline reminders, changelog                      |
| `workflow`      | Formal workflow mail; unsubscribable                 | Leave/claim submitted, approval waiting, meeting invitation, booking request, minutes submitted, bug report, onboarding office review |
| `decision`      | Formal decision record; cannot be unsubscribed       | Leave/claim/minutes decision                                                                                |
| `statutory`     | Office/deadline notice; bypasses cap and quiet hours | Academic calendar notice, freeze warning                                                                    |
| `security`      | Security alert; bypasses cap and quiet hours         | Role/seat change, sign-in/security alert                                                                    |
| `transactional` | Account recovery / OTP; bypasses everything          | `account.otp`, `account.recovery`, onboarding acknowledgement                                              |

The template→event map (`TEMPLATE_EVENT_KEYS`) is what lets existing call sites keep passing a
template name such as `leave-decision` while the policy engine applies the right class. Every
template a call site or migration writes is mapped, including `security-alert` → `security.alert`
(the SQL seat/role trigger), `event-invite` → `booking.invite` (a guest's QR ticket is immediate,
not a morning digest), `bug-report` → `system.bug-report` and `academic-calendar` →
`announcement.calendar`. An unknown template still falls back to routine `system.generic`.

### 3.3 Caps, quiet hours, coalescing and dedupe

| Rule                          | Value                                                                                            |
| ----------------------------- | ------------------------------------------------------------------------------------------------ |
| Daily non-statutory email cap | chair 15, office 30, prof 10, super_admin 10, scholar 5, other 5                                 |
| Quiet hours                   | 20:00–08:00 IST; non-exempt mail waits for the next 08:00                                        |
| Coalescing                    | Same event key to the same person within 5 minutes is **folded into a digest item**, not dropped |
| Dedupe                        | `email_outbox.idempotency_key` unique; `notifications (org_id, user_id, event_key)` unique (0072) |
| Dedupe identity               | event + recipient + **record transition** (record id + fingerprint of subject/body + attempt)    |
| Digest slot                   | Every 15 minutes while awake; otherwise 08:00 IST                                                |
| Recipient cap                 | 500 per event; provider message 40; BCC above 5 recipients                                       |
| Suppression                   | A hard-bounced address gets no further mail; in-app delivery continues                           |
| Unsubscribe                   | Routine mail carries a signed one-click link; the opt-out is durable and never blocks a decision  |
| External recipient            | Email is the only channel; a digest-only opt-in event is skipped                                 |

A cap breach delays the message, never drops it: a person with the digest on receives it in the
next digest; a person who switched the digest off receives one deferred message after the daily
allowance resets. Quiet-hours mail is queued with a future `scheduled_for`, not discarded. A
security or statutory message ignores both.

The dedupe key is per **transition**, so return → resubmit → approve on the same leave request are
three messages, while a retried action is still one row (audit 06 C1).

### 3.4 In-app notification lifecycle

- A row is created for every portal recipient whose plan allows in-app.
- Decision and security categories cannot turn in-app off; the preference action forces them on.
- `/notifications` lists newest first, filters all/unread/category, and lets the person mark one or
  all read. “Load older” follows a `created_at` keyset cursor, so a person with more than one page
  can reach every row.
- Office, chair and the platform owner also see aggregate delivery counts. `queued` is the live
  backlog; `sent`, `failed`, `suppressed` are the last seven days; `bounced` comes from
  `email_events` over the same window. The panel is counts only: no address, subject or body.
- The bell count is a real `count(*)` of unread own rows, painted from the layout on first render
  and refreshed by `GET /api/notifications/count`. The handler is per-user, returns `401` for an
  anonymous caller, `503` rather than a false zero on a failed read, and answers `304` against a
  per-person `ETag`; the client polls one minute while visible, backs off to five minutes at zero,
  and does not fetch while the tab is hidden. `99+` is the badge label above 99.
- Office/chair do **not** get a role-based branch to read someone else's notifications. RLS allows
  only `user_id = auth.uid()`.

### 3.5 Push

- `notifyUsersPush` runs through the same `planDelivery` as mail: a category with push off, a
  routine event in quiet hours, or an event the contract sends in-app only does not push. Chat is
  the narrow case: only a mention, a direct message and a reply to your own post push; any other
  channel post notifies nobody.
- The three current call sites (a leave decision, a chat mention/DM/reply, a new ticket) pass a URL;
  the helper maps it to the same event key (`leave.decision`, `claim.decision`, `meeting.invite`,
  `booking.requested`, `system.generic`).
- A 404/410 from the push service deletes that subscription; fan-out is capped at 60 pushes per org
  per minute through `consume_rate_limit`.
- No chat body, file name, attachment or transcript is placed in a push payload or a mail body,
  and recipients are re-checked against `can_view_chat_channel` at send time, so a removed member
  stops receiving immediately.
- Sign-out deletes the person's subscriptions, so a shared machine stops receiving the previous
  account's alerts.

### 3.6 Announcements

- Create/update/publish/archive writes `announcements` plus `announcement_targets`.
- Audience presets: `all`, `advisees`, `phd`, `mtech`, `postdoc`, `prof`, `office`,
  `project_staff`. A professor may publish only to `advisees`; wide audiences need a broadcaster.
- Publishing mails the resolved audience, excluding the author. An audience this deployment cannot
  resolve sends to nobody rather than to everyone.
- A professor's `pinned` flag is dropped, not rejected: pinning is chair-only.
- `changelog` is a reserved announcement kind for the platform console; it is not offered in the
  normal announcement form.
- More than five recipients in one send go out with the audience in Bcc; see §6.

### 3.7 Account and security mail

- Recovery/OTP mail is transactional, exempt from caps/quiet hours, and redacted in the outbox
  payload (`redactPayload`). It is not mirrored into the notification centre.
- `sendSecurityAlert` sends a single security message and bypasses quiet hours/caps. Each call
  carries a fresh event instance (`eventId` or a generated UUID), so two new-device alerts are two
  messages rather than one silently deduplicated row.
- The database helpers `notification_for_role_change` and `notification_for_seat_change` exist in
  `0048`; the seat/role trigger enqueues the `security-alert` template, which maps to the exempt
  `security.alert` class. Re-saving an unchanged seat row can still enqueue a second alert.

### 3.8 Delivery events and suppression

- `email_events` (0057) records `queued`, `sent`, `failed`, `bounced`, `complained`,
  `suppressed`, `unsubscribed` and `deferred` per address, with the org, template and provider id.
  Only the worker (service role) writes it; no client policy exposes another person's history.
- A provider result that is **not retryable** is a permanent failure: the outbox row becomes
  `suppressed`, the address is upserted into `email_suppressions` with its org, and the office (and
  the platform owner) get an in-app alert with the address masked. No mail is sent to the office
  about a broken mailbox.
- Retryable failures stay `failed` and are retried by the dispatcher up to five attempts.
- A routine unsubscribe is **not** a suppression: it is a preference plus a durable
  `email_unsubscribes` row. Pending routine outbox rows and the pending digest are stopped at the
  click; a decision or security row is untouched.
- There is no provider webhook ingestion: `bounced`/`complained` are recorded from the synchronous
  send result, not from a feedback loop.

## 4. UI routes and server actions

| Route                                                     | Purpose                                                           | Actions / reads                                                                                                                               |
| --------------------------------------------------------- | ----------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `/notifications` — `src/app/(app)/notifications/page.tsx` | List, filter, mark read, paged | `listNotifications`, `markNotificationRead`, `markAllNotificationsRead`, `getUnreadNotificationCount`, `getDeliveryMetrics` (`src/server/actions/notifications.ts`) |
| `/settings`                                               | One channel matrix per category                                   | `readNotificationPreferences` / `updateNotificationPreferences` (`notifications.ts`); `signOutEverywhereAction` (`profile.ts`)                |
| `/announcements`                                          | List, publish/archive, detail                                     | `createAnnouncement`, `updateAnnouncement`, `publishAnnouncement`, `archiveAnnouncement` (`src/server/actions/announcements.ts`)              |
| `/announcements/new`                                      | Authoring form                                                    | `createAnnouncement`                                                                                                                          |
| `/announcements/[id]`                                     | Detail and publish/archive                                        | same                                                                                                                                          |
| `/admin/platform?tab=changelog`                           | Super-admin changelog                                             | `publishPlatformChangelogAction` (`src/server/actions/platform.ts`)                                                                           |
| `/api/cron/dispatch`                                      | Digest drain + outbox dispatcher (`CRON_SECRET`)                  | `processEmailOutbox(20)` (`src/server/email/queue.ts`)                                                                                        |
| `/api/cron/inbound`                                       | IMAP connectivity probe (`CRON_SECRET`)                           | `getInboundProvider().fetchSince(null, 1)`; stores nothing                                                                                    |
| `/api/action`                                             | Signed leave decision (GET confirm / POST commit)                 | `src/app/api/action/route.ts`                                                                                                                 |
| `/api/unsubscribe`                                        | One-click unsubscribe (GET describes, POST opts out)              | `src/app/api/unsubscribe/route.ts`; `src/server/email/unsubscribe.ts`                                                                          |
| `/api/notifications/count`                                | Unread count for the bell (`ETag`/`304`, `401`/`503`)             | `src/app/api/notifications/count/route.ts`; `src/lib/notification-bell.ts`                                                                     |
| `/api/mail/probe`                                         | End-to-end mail test (`MAIL_PROBE_SECRET`, allowlist, rate limit) | `src/app/api/mail/probe/route.ts`                                                                                                             |
| `/api/email-preview/[template]`                           | Render a template sample (`EMAIL_PREVIEW_SECRET`)                 | `src/app/api/email-preview/[template]/route.ts`                                                                                               |
| `/api/push/subscribe`                                     | Store a browser push subscription                                 | `src/app/api/push/subscribe/route.ts`                                                                                                         |
| `/api/health`                                             | Database/storage/mail/signing health                              | `src/app/api/health/route.ts`                                                                                                                 |

Notification fan-out (`createNotificationsForRecipients`) is server-action-only: there is no
ordinary-user screen that composes an arbitrary notification. The same is true of
`enqueueDigestItem`, which queues a routine item for the caller's own digest. Announcements and
the platform changelog are the user-facing composition surfaces.

## 5. Data tables and RLS helpers

| Object                                                                 | Role                                                                                                                                                                          |
| ---------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `notifications`                                                        | In-app row: user, org, event key (event + transition), category, urgency, title, body, deep link, record pointer, read timestamp.                                             |
| `notification_preferences`                                             | Per-user, per-category channel flags; absence means defaults. This is the only table the policy engine reads.                                                                 |
| `notification_digest_queue`                                            | Pending digest/deferred items with `scheduled_for`, `sent_at`.                                                                                                                |
| `email_outbox`                                                         | One row per recipient transition: template, subject, payload, idempotency key, status, attempts, schedule, error.                                                             |
| `email_events`                                                         | Delivery history per address: sent, failed, bounced, suppressed, deferred. Worker-only.                                                                                       |
| `email_suppressions`                                                   | Suppressed addresses with org, reason, source and timestamp; a gate before every send.                                                                                        |
| `email_unsubscribes`                                                   | Durable routine-email opt-out from the one-click link; read as a gate and never written by a client.                                                                          |
| `email_action_tokens`                                                  | Single-use leave-decision nonce, stage, approver, decision, expiry, `used_at`. The table and `/api/action` are present but **dormant**: no call site mints a token.             |
| `digests`, `digest_preferences`                                        | Digest records and the retired daily/weekly preference table. The settings page no longer reads it; the legacy read/update actions remain in `profile.ts` but have no caller. |
| `email_messages`, `email_threads`, `email_attachments`, `email_triage` | Email ledger/triage schema. No current UI or runtime writes the ledger; the inbound route is a probe.                                                                         |
| `announcements`, `announcement_targets`, `announcement_reads`          | Announcement, audience targets, read state.                                                                                                                                   |
| `event_reminders`, `push_subscriptions`                                | Reminder rows and browser push endpoints; sign-out removes the person's endpoints.                                                                                            |
| `feature_flags`                                                        | `module.digests`, `module.email_inbound`, etc.                                                                                                                                |

RLS:

- `notifications_select/update/delete`: own rows only, org-scoped, `app.can_access_portal()`.
  `authenticated` gets `select, update`; insert/delete are revoked because forging or erasing a
  notification is not a user operation.
- `notification_preferences_*`: own rows only.
- `email_outbox_select`: office/chair/super-admin (mail ledger visibility), not ordinary members.
  The payload is still the full rendered body for most templates; free-text redaction is not
  applied (see §8).
- `email_events`: no client policy at all; service-role writes and operations reads only.
- `email_suppressions`: office/chair/super-admin may read; the service role writes.
- `email_unsubscribes`: office/chair/super-admin may read the audit trail; the service role writes
  and the settings action clears a person's own row after an explicit re-enable.
- Announcement read/write: audience-aware via `app.can_view_announcement`, org-scoped; the
  changelog policies are super-admin-only for write and any member for a published changelog.
- Audit rows are hash-chained; see [data-and-security.md](./data-and-security.md).

## 6. CC / BCC and email policy

The intended hierarchy is defined in `src/lib/notification-policy.ts` (`RECIPIENT_PLANS`,
`recipientPlanFor`) and repeated in `docs/NOTIFICATIONS_AND_SCALE.md` §3:

| Event                        | To                          | CC                 | BCC              |
| ---------------------------- | --------------------------- | ------------------ | ---------------- |
| Leave submitted (scholar)    | Guide                       | Office seat        | —                |
| Leave moved to next approver | Office seat                 | Chair seat         | —                |
| Leave decision               | Applicant                   | Guide, office seat | —                |
| Claim submitted              | Guide                       | Office seat        | —                |
| Claim approval               | Chair seat                  | Office seat        | —                |
| Claim decision               | Applicant                   | Guide, chair seat  | —                |
| Booking request              | Office seat                 | Guide              | —                |
| Booking decision             | Requester                   | Office seat        | —                |
| Meeting invitation           | Invitees                    | Chair seat         | —                |
| Announcement to a group      | Group list                  | —                  | All recipients   |
| Onboarding decision          | Applicant                   | Office seat        | —                |
| Seat/role change             | Affected person             | Chair, office      | —                |
| Freeze warning               | Affected people             | Chair              | —                |
| Minutes decision             | Applicant, guide, committee | Office seat        | External members |
| TA allocation                | Scholar, guide, incharge    | Office seat        | —                |
| Incident/bug                 | Super-admin                 | Office seat        | —                |

**Runtime reality at this commit:**

- **Bulk privacy is enforced.** `queueAndSendEmail` sends at most five recipients in `To`. Above
  that it calls `buildBroadcastMessages` with the platform identity in `To` and the audience in
  `Bcc`, at most 40 recipients per provider message. Announcements, event mail and academic
  notices can no longer disclose the audience list.
- **CC carries the seat roles.** `src/server/email/cc.ts` reads the event's plan and adds a
  resolvable `office_seat`/`chair_seat` holder to `CC`, deduplicated against `To`. A guide,
  applicant, invitee or audience is known only to the call site and is not guessed, so the `CC`
  column is applied for the seat slots and left to the caller for person slots. Two events are
  excluded because their copy is conditional on record context (`meeting.invite` — chair for an
  org meeting; `system.bug-report` — office for a school-impacting incident): the call site decides
  those.
- **One-click unsubscribe is live.** Routine mail carries `List-Unsubscribe` and
  `List-Unsubscribe-Post`; `/api/unsubscribe` acts without a session, and the durable
  `email_unsubscribes` row plus preference rows stop later routine mail. Decision, security and
  statutory mail ignores the opt-out and keeps sending.
- **Recipients are seat-aware.** Every caller resolves the office, chair, guide, committee, group
  and project audience through `src/server/email/recipients.ts`. A live seat holder wins; the legacy
  global role is a bridge only while no live seat row exists; a vacant seat falls back to the same
  role's legacy holders (then the other seat) and writes an in-app vacancy notice. A platform
  `super_admin` is never a workflow-body fallback.
- **Dedupe is per record transition**, so a returned-and-resubmitted record and its final decision
  are distinct messages.
- **A permanent bounce suppresses the address** and falls back to in-app with an office alert.

Adopted rules that **are** enforced by code:

- Only active profiles are resolved; an external email is addressed directly.
- One message per (event, recipient, record transition) via the outbox idempotency key.
- Non-statutory mail carries a signed one-click unsubscribe header and links to
  `/settings#notifications`; decision/security/statutory mail cannot be switched off. Both the
  header and the settings page are available; the header does not require a session.
- No body carries a balance, diagnosis, bank detail, receipt content, OTP code or password. Bodies
  carry reference, dates, titles, statuses and the decision-maker's own note.
- Every interpolated paragraph is HTML-escaped; the plain-text alternative carries the same words.
- The subject is reduced to one line; the reference is included when the record has one.

## 7. Errors, freeze/window rules and edge cases

| Situation                                | Behaviour                                                                                                         |
| ---------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| No mail provider configured              | Rows stay `queued`; the action still succeeds.                                                                    |
| Provider send fails retryably            | Row becomes `failed` with `last_error`; the dispatcher retries up to five attempts.                               |
| Provider rejects permanently             | Row becomes `suppressed`, the address is suppressed and the office gets an in-app alert.                          |
| Recipient blocked/deleted                | Not resolved as an active profile; external addresses are still sent.                                             |
| Per-user cap reached                     | Delayed: digest when the person has it on, otherwise one message after the cap resets. Re-checked at dispatch.    |
| Quiet hours                              | Deferred to the next 08:00; re-checked at dispatch. Security/statutory mail still sends.                          |
| Same event within 5 minutes              | Folded into one digest item, not discarded. Decisions/security are never coalesced.                               |
| Duplicate action retry                   | Unique idempotency key means no second row and no second mail.                                                    |
| Digest with no preference row            | An opt-in-required digest event is skipped; a non-opt-in digest still goes.                                       |
| Unknown template                         | Routine `system.generic`: in-app and digest, never immediate mail.                                                |
| Recipient metadata read fails            | In-app rows still written; mail is skipped and logged, never sent ungated.                                        |
| Suppressed address                       | No mail; in-app and other channels continue.                                                                      |
| Notification insert fails                | Logged; the domain action is not rolled back.                                                                     |
| Announcement audience cannot be resolved | Sends to nobody rather than everyone.                                                                             |
| Changelog                                | In-app for all; digest only for a person with an explicit digest preference.                                      |
| Mail probe                               | Refused without `MAIL_PROBE_SECRET`; refused when `MAIL_PROBE_ALLOWLIST` is empty; over the database-backed rate limit → 429. |
| Email preview                            | 404 when the preview secret is unset; 401 on a wrong secret.                                                      |
| Inbound route                            | Probe only: reads one message, stores nothing. It is not the ledger pipeline.                                     |

There is no freeze window on notifications. `freeze.warning` is a policy event for a future
schedule; the current runtime does not send one automatically.

## 8. Known limitations and out of scope

- **CC covers the seat slots only.** The office/chair seat is applied automatically; a guide,
  applicant, invitee or audience copy is left to the call site because the runtime has no record
  context.
- **No provider webhook ingestion.** Bounce/complaint is inferred from a synchronous permanent
  failure; there is no delivery/open feedback loop and no retry backoff beyond five attempts.
- **Free text can travel in mail.** A return/reject body includes the approver's own note
  (`Approver comments: …`). The stricter "reference + link only" rule in
  `docs/NOTIFICATIONS_AND_SCALE.md` is not enforced, and the outbox payload stores the rendered
  body, which office/chair can read.
- **Metrics are aggregate counts.** `/notifications` shows queued/sent/failed/bounced/suppressed
  for seven days to office/chair/platform-owner; there is no queue-age histogram or alerting.
- **The bell still polls.** It is now a cacheable `GET /api/notifications/count` with a per-user
  `ETag` (304 when unchanged), visible-tab only, one minute normally and five minutes at zero;
  there is no push-to-bell channel, so a notification can take up to a minute to appear.
- **The email ledger is not built out.** `email_messages`, `email_threads`, `email_attachments`
  and `email_triage` exist in schema; no screen reads them and the inbound route does not write
  them. There is no raw `.eml` download and no mail-thread viewer.
- **Inbound is a connectivity probe**, not a reply processor. Replies are not ingested into a
  decision.
- **No attachment support in outbound workflow mail** and no virus scanning of uploads. Mail is
  HTML + text only.
- **Announcement HTML is plain text/markdown-like**, not a rich editor; there is no attachment and
  no scheduled publish.
- **Digest subject is hard-coded to CQST** ("Your CQST Portal digest"); the org code only changes
  the letterhead/footer.
- **The retired digest preference table is still present.** The settings page reads only
  `notification_preferences`, but `profile.ts` keeps uncalled read/update actions for
  `digest_preferences`.
- **The outbox ledger body is still stored** for most templates; free-text redaction is not
  applied. `email_outbox` carries `org_id`, and 0068 made its select policy
  `super_admin` or the live office/chair seat of the row's org, so the body is not cross-tenant
  readable — but it is readable by those seats.
- **No per-org sender identity UI.** `org_units.office_email`/`chair_email` stay NULL; the
  platform Gmail identity sends everything.

## 9. Manual acceptance checks

1. **In-app only.** Trigger a mention or direct message in chat, or a booking confirmation whose
   policy class is `never`. The recipient must see a new bell row and receive no email; a plain
   channel post that mentions nobody creates no notification at all.
2. **Decision always arrives.** Approve a leave request as the Chair. The applicant must get a
   decision email even if their category email/digest flags are off, and the in-app row must
   exist.
3. **Per-decision dedupe.** Return a leave request, resubmit it and approve it. Three distinct
   messages must be recorded for the applicant/approver; re-running the approval action must add
   nothing.
4. **Quiet hours.** Set a queued row with `scheduled_for` after 20:00 IST. A workflow message must
   be stored as deferred with the next 08:00 timestamp. A password reset must still send
   immediately, and a security alert must ignore quiet hours.
5. **Cap at dispatch.** Queue more than five non-statutory messages for one scholar from yesterday
   with an 08:00 schedule. At dispatch they must be held/folded, not released as a burst above the
   cap.
6. **BCC privacy.** Publish an announcement to a group of more than five people and inspect the
   delivered message: the platform identity is in `To`, the audience is in `Bcc` in chunks of 40,
   and no recipient address is visible to another. Repeat for an academic-calendar notice.
7. **Preferences.** On `/settings`, turn email off for “Approvals waiting” and keep decision mail
   on. A new approval must not email you; a final decision must. Enable push for a category, then
   trigger a chat mention: no push where the category is off.
8. **Seat transfer.** Transfer the office seat. Onboarding “ready for office review”, bug reports
   and academic-calendar mail must follow the new holder, not the previous one.
9. **Vacant seat.** Set the chair seat holder to NULL and move a leave request to stage 2. The
   office/legacy fallback receives the mail and an in-app “seat is vacant” notice appears; no
   platform super-admin receives the workflow body.
10. **Suppression.** Send to an address the provider rejects permanently. The outbox row must read
    `suppressed`, `email_suppressions` must contain the address, the office must get an in-app
    alert with the address masked, and a later event must still create an in-app row.
11. **Mark read.** Open `/notifications`, mark one read and then all. The bell count must fall to
    zero and a read row must not reappear as unread after reload.
12. **Announcement audience.** As a professor, publish to “My advisees”. Only those advisees (not
    the whole centre) must see it and receive the mail. Attempt “Everyone at the centre”; it must
    be refused.
13. **Changelog.** As super-admin publish a changelog from the platform console. Every active member
    must get an in-app row; only a person who explicitly opted into the announcement digest should
    receive email.
14. **Outbox recovery.** Stop the mail provider (or leave credentials unset), trigger a workflow
    mail, then restore credentials and call `/api/cron/dispatch` with the cron secret. The queued
    row must be sent and marked `sent`.
15. **Mail probe and preview.** Call `/api/mail/probe` without the probe secret: `401`. With an
    empty `MAIL_PROBE_ALLOWLIST`: `403`. With the secret and an allowlisted address, one message
    must arrive; a second call inside sixty seconds is `429`. Render
    `/api/email-preview/leave-decision` with and without the preview secret; expect HTML only with
    the secret, `401`/`404` otherwise.
16. **Inbound probe.** Call `/api/cron/inbound` with the cron secret. It must report the provider,
    read at most one message, and persist nothing.
17. **One-click unsubscribe.** Open a routine message's `List-Unsubscribe` URL in a browser with no
    session: the GET page changes nothing. Post the form (or post
    `List-Unsubscribe=One-Click`): routine mail stops, a pending digest disappears, and
    `email_unsubscribes` contains the address. Approve a leave request afterwards: the decision
    still arrives. Turn “Approvals waiting” email back on in settings: routine mail resumes.
18. **CC routing.** Approve a scholar's leave request with the office seat held. The applicant is in
    `To`; the office seat is in `CC`; the guide gets the same message when the call site supplied
    it. Transfer the office seat and repeat: the new holder is in `CC`.
19. **Notification pagination.** Seed more than 40 notifications for one person. `/notifications`
    shows 40 and “Load older”; following it reaches the next page without repeating a row.
