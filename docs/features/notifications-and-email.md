# Notifications and email

## 1. Purpose and scope

This domain is the portal's notification and mail layer:

- the in-app notification centre and unread bell;
- per-category channel preferences (in-app, push, email, digest);
- the single delivery policy (event class, daily caps, quiet hours, coalescing, dedupe);
- the persisted outbox, immediate send, cron dispatch and digest queue;
- branded workflow email, the template registry, announcements and the platform changelog;
- the signed leave-action link, and the mail probe/preview endpoints.

It is CQST-only in content and sender identity. Mail is sent through the configured Gmail/SMTP
account; no per-centre mailbox is created and `org_units.office_email`/`chair_email` stay NULL.

The module deliberately separates **policy** (`src/lib/notification-policy.ts`, pure) from
**runtime** (`src/server/email/*`, database). The policy is the design contract; the runtime is
what the portal actually does. Where they diverge, §6 and §8 say so.

## 2. Roles and who can do what

| Capability | super_admin | chair | prof | office | everyone else |
|---|:--:|:--:|:--:|:--:|:--:|
| See and read own notifications | Yes | Yes | Yes | Yes | Yes |
| Change own channel preferences | Yes | Yes | Yes | Yes | Yes |
| Fan out an in-app notification to up to 500 recipients | Yes | Yes (org seat) | No | Yes (org seat) | No |
| Publish an announcement | Yes | Yes | To own advisees only | Yes | No |
| Broadcast to the whole centre | Yes | Yes | No | Yes | No |
| Pin an announcement | Yes | Yes | No | No | No |
| Publish a platform changelog | Yes | No | No | No | No |
| Change another person's preferences | No | No | No | No | No |

The fan-out action `createNotificationsForRecipients` accepts a super-admin, an org office seat, an
org chair seat, a global office role or a global chair role. It does not accept a professor.

Announcement authority (`src/server/actions/announcements.ts`):

- publishers: `prof`, `chair`, `office`, `super_admin` (a professor is limited to `advisees`);
- broadcasters: `chair`, `office`, `super_admin`;
- pinners/overseers: `chair`, `super_admin`.

## 3. End-to-end flow and states

### 3.1 One event, per-recipient delivery

```
domain action
   └─ sendPortalEmail(...)
        ├─ dedupe + cap recipients (max 500)
        ├─ load profiles, live roles, category prefs, today's count, last mail
        ├─ planDelivery(eventKey, recipient)  ← the only channel decision
        │     ├─ in_app  → notifications row (idempotent user+event)
        │     ├─ push    → only immediate events with push enabled
        │     ├─ email   → send / deferred to 08:00 / digest / skip
        │     └─ digest  → notification_digest_queue
        ├─ queueAndSendEmail(...) → email_outbox row per recipient
        └─ best-effort immediate provider send (batch of 40 recipients)
              └─ on failure / no provider: stays queued for /api/cron/dispatch
```

- `sendPortalEmail` never throws: a notification failure must not roll back the decision that
  already committed.
- A direct `queueAndSendEmail` call applies the same policy as a safety net (`applyPolicy !== false`).
- `email_outbox` is the durable record. The dispatcher leases rows, applies backoff, and marks
  `sent` / `failed` / `suppressed`.
- The digest drain batches routine mail into a daily/weekly message instead of per-item mail.

### 3.2 Event policy

`EVENT_POLICY` in `src/lib/notification-policy.ts` assigns every event a category, urgency, email
class and coalescing window. The classes:

| Class | Meaning | Examples |
|---|---|---|
| `never` | In-app only | Chat, compute progress, routine booking confirmation, onboarding received |
| `digest` | Digest only, usually opt-in | Announcements, event published/cancelled, task assigned, deadline reminders, changelog |
| `workflow` | Formal workflow mail; unsubscribable | Leave/claim submitted, approval waiting, meeting invitation, booking request, minutes submitted, bug report |
| `decision` | Formal decision record; cannot be unsubscribed | Leave/claim/minutes decision |
| `statutory` | Office/deadline notice; bypasses cap and quiet hours | Academic calendar notice, freeze warning |
| `security` | Security alert; bypasses cap and quiet hours | Role/seat change, sign-in/security alert |
| `transactional` | Account recovery / OTP; bypasses everything | `account.otp`, `account.recovery` |

The template→event map (`TEMPLATE_EVENT_KEYS`) is what lets existing call sites keep passing a
template name such as `leave-decision` while the policy engine applies the right class. An unknown
template falls back to the routine `system.generic` policy and is in-app/digest, not immediate mail.

### 3.3 Caps, quiet hours, coalescing and dedupe

| Rule | Value |
|---|---|
| Daily non-statutory email cap | chair 15, office 30, prof 10, super_admin 10, scholar 5, other 5 |
| Quiet hours | 20:00–08:00 IST; non-exempt mail waits for the next 08:00 |
| Coalescing | Same event key to the same person within 5 minutes is one message |
| Dedupe | `email_outbox.idempotency_key` unique; `notifications (user_id, event_key)` unique |
| Digest slot | Every 15 minutes while awake; otherwise 08:00 IST |
| Recipient cap | 500 per event; provider batch 40 |
| External recipient | Email is the only channel; a digest-only opt-in event is skipped |

A cap breach folds the message into the digest, never a silent drop. Quiet-hours mail is queued
with a future `scheduled_for`, not discarded.

### 3.4 In-app notification lifecycle

- A row is created for every portal recipient whose plan allows in-app.
- Decision and security categories cannot turn in-app off; the preference action forces them on.
- `/notifications` lists newest first with keyset pagination (`before`), filters all/unread/
  category, and lets the person mark one or all read.
- The bell count is a real `count(*)` of unread own rows; `99+` above 99.
- Office/chair do **not** get a role-based branch to read someone else's notifications. RLS allows
  only `user_id = auth.uid()`.

### 3.5 Announcements

- Create/update/publish/archive writes `announcements` plus `announcement_targets`.
- Audience presets: `all`, `advisees`, `phd`, `mtech`, `postdoc`, `prof`, `office`,
  `project_staff`. A professor may publish only to `advisees`; wide audiences need a broadcaster.
- Publishing mails the resolved audience, excluding the author. An audience this deployment cannot
  resolve sends to nobody rather than to everyone.
- A professor's `pinned` flag is dropped, not rejected: pinning is chair/super-admin only.
- `changelog` is a reserved announcement kind for the platform console; it is not offered in the
  normal announcement form.

### 3.6 Account and security mail

- Recovery/OTP mail is transactional, exempt from caps/quiet hours, and redacted in the outbox
  payload (`redactPayload`). It is not mirrored into the notification centre.
- `sendSecurityAlert` sends a single security message and bypasses quiet hours/caps.
- The database helpers `notification_for_role_change` and `notification_for_seat_change` exist for
  role/seat changes.

## 4. UI routes and server actions

| Route | Purpose | Actions / reads |
|---|---|---|
| `/notifications` — `src/app/(app)/notifications/page.tsx` | List, filter, mark read | `listNotifications`, `markNotificationRead`, `markAllNotificationsRead`, `getUnreadNotificationCount` (`src/server/actions/notifications.ts`) |
| `/settings` | Channel matrix and digest preferences | `readNotificationPreferences` / `updateNotificationPreferences` (`notifications.ts`); digest versions in `src/server/actions/profile.ts`; `signOutEverywhereAction` |
| `/announcements` | List, publish/archive, detail | `createAnnouncement`, `updateAnnouncement`, `publishAnnouncement`, `archiveAnnouncement` (`src/server/actions/announcements.ts`) |
| `/announcements/new` | Authoring form | `createAnnouncement` |
| `/announcements/[id]` | Detail and publish/archive | same |
| `/admin/platform?tab=changelog` | Super-admin changelog | `publishPlatformChangelogAction` (`src/server/actions/platform.ts`) |
| `/api/cron/dispatch` | Outbox dispatcher (`CRON_SECRET`) | `processEmailOutbox(20)` (`src/server/email/queue.ts`) |
| `/api/cron/inbound` | IMAP connectivity probe (`CRON_SECRET`) | `getInboundProvider().fetchSince(null, 1)`; stores nothing |
| `/api/action` | Signed leave decision (GET confirm / POST commit) | `src/app/api/action/route.ts` |
| `/api/mail/probe` | End-to-end mail test (`MAIL_PROBE_SECRET`, allowlist, rate limit) | `src/app/api/mail/probe/route.ts` |
| `/api/email-preview/[template]` | Render a template sample (`EMAIL_PREVIEW_SECRET`) | `src/app/api/email-preview/[template]/route.ts` |
| `/api/push/subscribe` | Store a browser push subscription | `src/app/api/push/subscribe/route.ts` |
| `/api/health` | Database/storage/mail/signing health | `src/app/api/health/route.ts` |

Notification fan-out (`createNotificationsForRecipients`) is server-action-only: there is no
ordinary-user screen that composes an arbitrary notification. The same is true of
`enqueueDigestItem`, which queues a routine item for the caller's own digest. Announcements and
the platform changelog are the user-facing composition surfaces.

## 5. Data tables and RLS helpers

| Object | Role |
|---|---|
| `notifications` | In-app row: user, org, event key, category, urgency, title, body, deep link, record pointer, read timestamp. |
| `notification_preferences` | Per-user, per-category channel flags; absence means defaults. |
| `notification_digest_queue` | Pending digest items with `scheduled_for`, `sent_at`. |
| `digests`, `digest_preferences` | Digest records and the older daily/weekly category preferences. |
| `email_outbox` | One row per recipient: template, subject, payload, idempotency key, status, attempts, schedule, error. |
| `email_action_tokens` | Single-use leave-decision nonce, stage, approver, decision, expiry, `used_at`. |
| `email_messages`, `email_threads`, `email_attachments`, `email_triage`, `email_suppressions` | Email ledger/triage schema. No current UI or runtime writes the ledger; the inbound route is a probe. |
| `announcements`, `announcement_targets`, `announcement_reads` | Announcement, audience targets, read state. |
| `event_reminders`, `push_subscriptions` | Reminder rows and browser push endpoints. |
| `feature_flags` | `module.digests`, `module.email_inbound`, etc. |

RLS:

- `notifications_select/update/delete`: own rows only, org-scoped, `app.can_access_portal()`.
  `authenticated` gets `select, update`; insert/delete are revoked because forging or erasing a
  notification is not a user operation.
- `notification_preferences_*`: own rows only.
- `email_outbox_select`: office/chair/super-admin (mail ledger visibility), not ordinary members.
- Announcement read/write: audience-aware via `app.can_view_announcement`, org-scoped; the
  changelog policies are super-admin-only for write and any member for a published changelog.
- Audit rows are hash-chained; see [data-and-security.md](./data-and-security.md).

## 6. CC / BCC and email policy

The intended hierarchy is defined in `src/lib/notification-policy.ts` (`RECIPIENT_PLANS`,
`recipientPlanFor`) and repeated in `docs/NOTIFICATIONS_AND_SCALE.md` §3:

| Event | To | CC | BCC |
|---|---|---|---|
| Leave submitted (scholar) | Guide | Office seat | — |
| Leave moved to next approver | Office seat | Chair seat | — |
| Leave decision | Applicant | Guide, office seat | — |
| Claim submitted | Guide | Office seat | — |
| Claim approval | Chair seat | Office seat | — |
| Claim decision | Applicant | Guide, chair seat | — |
| Booking request | Office seat | Guide | — |
| Booking decision | Requester | Office seat | — |
| Meeting invitation | Invitees | Chair seat | — |
| Announcement to a group | Group list | — | All recipients |
| Onboarding decision | Applicant | Office seat | — |
| Seat/role change | Affected person | Chair, office | — |
| Freeze warning | Affected people | Chair | — |
| Minutes decision | Applicant, guide, committee | Office seat | External members |
| TA allocation | Scholar, guide, incharge | Office seat | — |
| Incident/bug | Super-admin | Office seat | — |

**Runtime reality at this commit:**

- `sendPortalEmail()` sends the whole recipient set in `To`, deduplicated and capped at 500, in
  provider batches of 40 recipients (`BATCH_SIZE = 40` in `src/server/email/notify.ts`). It does
  not populate `Cc` or `Bcc`.
- `recipientPlanFor()` has **no runtime caller**. The To/CC/BCC table is policy data, not current
  behaviour.
- `src/server/email/broadcast.ts` implements `Cc`/`Bcc` and a bulk-privacy switch, but its only
  current use is `dedupeRecipients`; workflow mail does not use `buildBroadcastMessages`.
- `src/server/email/compose.ts` contains an older To/CC leave composition, but the live workflow
  uses `sendPortalEmail`, not `compose.ts`.
- Bulk announcements therefore expose recipient addresses to one another through `To` unless the
  delivery path is changed. This is a material limitation, not a hidden behaviour.

Adopted rules that **are** enforced by code:

- Only active profiles are resolved; an external email is addressed directly.
- One message per (event, recipient, decision) via the outbox idempotency key.
- Non-statutory mail links to `/settings#notifications`; decision/security/statutory mail cannot
  be switched off. The link requires a signed-in session; there is no one-click tokenised
  unsubscribe endpoint.
- No body carries a balance, diagnosis, bank detail, receipt content, OTP code or password. Bodies
  carry reference, dates, titles, statuses and the decision-maker's own note.
- Every interpolated paragraph is HTML-escaped; the plain-text alternative carries the same words.
- The subject is reduced to one line; the reference is included when the record has one.

## 7. Errors, freeze/window rules and edge cases

| Situation | Behaviour |
|---|---|
| No mail provider configured | Rows stay `queued`; the action still succeeds. |
| Provider send fails | Row becomes `failed` with `last_error`; the dispatcher retries with backoff (`processEmailOutbox`). |
| Recipient blocked/deleted | Not resolved as an active profile; external addresses are still sent. |
| Per-user cap reached | Folds into the digest (`reason: cap_reached`). |
| Quiet hours | `deferred` with the next 08:00 `scheduled_for`. |
| Same event within 5 minutes | Coalesced (skipped). |
| Duplicate action retry | Unique idempotency key means no second row and no second mail. |
| Digest with no preference row | An opt-in-required digest event is skipped; a non-opt-in digest still goes. |
| Unknown template | Routine `system.generic`: in-app and digest, never immediate mail. |
| `0048` tables missing | `planForQueue` returns `null` and the message is sent as before; the portal keeps working. |
| Notification insert fails | Logged; the domain action is not rolled back. |
| Announcement audience cannot be resolved | Sends to nobody rather than everyone. |
| Changelog | In-app for all; digest only for a person with an explicit digest preference. |
| Mail probe | Refused without `MAIL_PROBE_SECRET`, outside the allowlist, or over the rate limit. |
| Email preview | 404 when the preview secret is unset; 401 on a wrong secret. |
| Inbound route | Probe only: reads one message, stores nothing. It is not the ledger pipeline. |

There is no freeze window on notifications. `freeze.warning` is a policy event for a future
schedule; the current runtime does not send one automatically.

## 8. Known limitations and out of scope

- **CC/BCC is not applied.** See §6. Treat `recipientPlanFor` as intent, not behaviour.
- **No one-click unsubscribe.** The footer link is an authenticated settings page.
- **Push is sparse.** The browser push helper is called on leave decisions, chat messages and
  ticket creation only. Most events are in-app/email/digest.
- **The email ledger is not built out.** `email_messages`, `email_threads`, `email_attachments`
  and `email_triage` exist in schema; no screen reads them and the inbound route does not write
  them. There is no raw `.eml` download and no mail-thread viewer.
- **Inbound is a connectivity probe**, not a reply processor. Replies are not ingested into a
  decision.
- **No virus scanning.** Uploads are MIME-magic-checked and size-capped, not antivirus-scanned.
- **No attachment support in outbound workflow mail.** Mail is HTML + text only.
- **No delivery/open/bounce webhook ingestion.** The provider result is a success/failure at send
  time; bounce/complaint events are schema-only.
- **Announcement HTML is plain text/markdown-like**, not a rich editor; there is no attachment.
- **No scheduled announcements.** Publishing is immediate; a draft can be published later by hand.
- **The older digest preferences and the newer channel matrix coexist** on `/settings`. They are
  separate tables and neither overrides the other; the channel matrix is what `planDelivery`
  reads.
- **No per-org sender identity UI.** `org_units.office_email`/`chair_email` stay NULL; the
  platform Gmail identity sends everything.

## 9. Manual acceptance checks

1. **In-app only.** Trigger a chat message or a booking confirmation whose policy class is
   `never`. The recipient must see a new bell row and receive no email.
2. **Decision always arrives.** Approve a leave request as the Chair. The applicant must get a
   decision email even if their category email/digest flags are off, and the in-app row must
   exist.
3. **Quiet hours.** Set the system clock or use a queued row with `scheduled_for` after 20:00 IST.
   A workflow message must be stored as deferred with the next 08:00 timestamp, not dropped. A
   password reset must still send immediately.
4. **Cap folds to digest.** Send the same scholar more than five non-statutory workflow messages in
   one IST day. The sixth must appear in `notification_digest_queue`, not as an immediate mail.
5. **Dedupe.** Re-run the same decision action (or double-submit). The outbox must contain one row
   for that event/recipient/decision and the recipient must not get a second copy.
6. **Preferences.** On `/settings`, turn email off for “Approvals waiting” and keep decision mail
   on. A new approval must not email you; a final decision must. Reload and confirm the matrix
   persisted.
7. **Mark read.** Open `/notifications`, mark one read and then all. The bell count must fall to
   zero and a read row must not reappear as unread after reload.
8. **Announcement audience.** As a professor, publish to “My advisees”. Only those advisees (not
   the whole centre) must see it and receive the mail. Attempt “Everyone at the centre”; it must
   be refused.
9. **Changelog.** As super-admin publish a changelog from the platform console. Every active member
   must get an in-app row; only a person who explicitly opted into the announcement digest should
   receive email.
10. **Outbox recovery.** Stop the mail provider (or leave credentials unset), trigger a workflow
    mail, then restore credentials and call `/api/cron/dispatch` with the cron secret. The queued
    row must be sent and marked `sent`.
11. **Mail probe and preview.** Call `/api/mail/probe` without the probe secret: `401`. With the
    secret and an allowlisted address, one message must arrive. Render
    `/api/email-preview/leave-decision` with and without the preview secret; expect HTML only with
    the secret, `401`/`404` otherwise.
12. **Inbound probe.** Call `/api/cron/inbound` with the cron secret. It must report the provider,
    read at most one message, and persist nothing.
13. **No address leakage (current limitation check).** Publish an announcement to a group of more
    than five people and inspect the delivered message. At this commit the recipients are visible
    in `To`; record this as a known gap rather than an expected privacy guarantee.
