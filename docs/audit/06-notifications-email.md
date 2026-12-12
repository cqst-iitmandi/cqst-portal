# Audit 06 — Notifications, email, push

Repo: `D:\M.Tech\CQST_Portal` · branch `feature/cqst-standalone` · frozen at `8eff7b9`
Scope read end to end: `src/lib/notification-policy.ts`, `src/server/actions/notifications.ts`,
all of `src/server/email/**`, `src/components/notifications/**`,
`src/app/(app)/notifications/**`, `src/app/(app)/settings/**`, `topbar.tsx`, `user-menu.tsx`,
`src/app/api/{cron,mail,push}/**`, migrations 0001/0005/0015/0043/0048,
`docs/NOTIFICATIONS_AND_SCALE.md`, `docs/EMAIL-MATRIX.md`,
`tests/unit/notification-policy.test.ts`, and all `sendPortalEmail` / `queueAndSendEmail` call sites
(leave, claims, bookings, meetings, announcements, events, tickets, tasks, resources, compute,
minutes, progress, onboarding, committees, bug reports, academic calendar, public events, auth).

Read-only audit. No files changed except this report.

---

## 0. Verdict in one paragraph

The policy engine (`notification-policy.ts`) is well designed and the in-app notification centre
works. The delivery layer under it does not honour three of the guarantees the policy promises:
group mail exposes recipients in `To`, the outbox idempotency key suppresses every later message
about the same record (including the final leave/claim decision), and the recipient metadata loader
is not chunked, so a large audience fails silently. Bounce/suppression, `List-Unsubscribe`, CC/BCC,
and any observability of mail are absent, and a second, inert preference store is still rendered on
the settings page. Several call-site/policy mismatches turn intended mail into dead code
(onboarding confirmations, bug reports to the wrong role, changelog email).

---

## 1. Bugs by severity

### Critical

#### C1. The outbox idempotency key is per record, not per decision — later mail about the same record is never sent
- `src/server/email/notify.ts:167-168` builds `notificationKey = eventKey:recordRef`.
- `src/server/email/notify.ts:259-263` passes `notificationDedupeKey(eventKey, 'recipients', recordRef ?? subject)`.
- `src/lib/notification-policy.ts:895-901` documents "one message per (event, recipient, decision)" but the
  `decisionRef` argument is filled with the **record** id by the only caller.
- `src/server/email/queue.ts:219-241` stores it as `idempotency_key = <key>:<email>` and upserts with
  `ignoreDuplicates: true`.

Failure path (leave, the statutory record):
1. Advisor returns the request. `src/server/actions/leave.ts:1071-1085` sends `leave-decision` with
   `entityId = request.id` -> key `leave.decision:<id>:recipients:<email>` is written.
2. Applicant resubmits. `leave.ts:813-826` sends `leave-resubmitted`, which maps to
   `leave.submitted` (`notification-policy.ts:443`), and `leave.ts:830-849` sends `leave-approval`
   again with the same `entityId`.
3. Chair approves. `leave.ts:1071` sends `leave-decision` with the **same** key.
4. Every one of those later upserts is a no-op. The guide is never told the resubmission came back;
   the applicant never receives the approval email. The in-app row is suppressed too, because
   `notificationKey` is also record-scoped and `notifications_event_unique` is
   `(user_id, event_key)` (`0048_notifications.sql:118-131`).

Same defect in claims (`src/server/actions/claims.ts:373-387` submit then `610-624` decision,
`632-651` next approver) and in the `leave-approval` repeat at `leave.ts:596-616` vs `830-849`.

Fix:
- Key on the *transition*, not the record: `notificationDedupeKey(eventKey, 'recipients', <entityId>:<status|attempt|decisionAt>)`.
  Leave/claim already have an `attempt` counter and a decided timestamp to put in the key.
- Keep the record-scoped key only for events that are genuinely once-per-record (announcement
  publish, event publish).
- Add a queue test that sends the same event twice with different `decisionRef` and asserts two rows.

### High

#### H1. Multi-recipient mail puts every address in `To` — violates the BCC rule and the acceptance test
- `src/server/email/notify.ts:245-265`: recipients are grouped and passed to `queueAndSendEmail` in
  batches of `BATCH_SIZE = 40` (line 62) as a plain `to` array.
- `src/server/email/queue.ts:296-311`: `sendTo = input.to.filter(...)`; one `provider.send({ to: sendTo, ... })`.
  The provider writes all addresses into the `To` header (`gmail.ts:184`, `smtp.ts:58`).
- `src/server/actions/academic-calendar.ts:121-131` is worse: it bypasses `sendPortalEmail` and passes
  up to 300 recipients in one call, one `To` line.

Failure path: publish an announcement to 120 members. Three messages go out; recipients 1-40 see each
other, 41-80 see each other, 81-120 see each other. Every scholar's institute address is disclosed.
This directly fails `NOTIFICATIONS_AND_SCALE.md:66` ("Bulk mail > 5 recipients must use BCC") and the
acceptance tests at lines 266-268. It also exceeds Gmail's per-message recipient ceiling for the
300-recipient calendar path, so that send fails as a whole (see H2/M3).

`src/server/email/broadcast.ts:65-113` already implements BCC chunking with `fixedTo`, but
`buildBroadcastMessages` has no production caller (graph: degree 4, community 94, only
`tests/unit/broadcast.test.ts`). `privacyForRecipientCount` (`notification-policy.ts:1027`) is also unused.

Fix: in `queueAndSendEmail`, when `input.to.length > BULK_BCC_THRESHOLD`, send one message with
`to: [platform identity]` and `bcc: chunk` (or per-recipient messages for workflow mail), and record
the same `Bcc` semantics in the outbox row so a retry does not re-expose. Re-use
`buildBroadcastMessages`.

#### H2. `loadDeliveryMeta` builds unchunked `in.(...)` filters — large fan-out fails and takes the in-app rows with it
- `src/server/email/recipient-policy.ts:86-104`: three selects with `.in('email', emails)` /
  `.in('to_email', emails)`, then `:134-141` two more with `.in('user_id', ids)`.
- `src/server/email/notify.ts:398-411`: `profileRecipients` uses `.in('id', ids.slice(0, 500))` — 500
  UUIDs is ~18.5 KB in the query string, over Node's 16 KB header limit before PostgREST sees it.
- Callers: `notify.ts:174` (announcements to all), `events.ts:351` (all registrants of a cancelled event),
  `notify.ts:518-527`.

Failure path: publish an announcement with `audience = 'all'` on a 200+ member centre. `loadDeliveryMeta`
throws (414/431), `sendPortalEmail`'s `catch` at `notify.ts:277-283` logs and returns. Because
`insertNotifications` (`notify.ts:242`) runs *after* the meta load, **no in-app notification is written
either**. The only trace is one `console.error`. The same silent total failure applies to any
`queueAndSendEmail` caller via `planForQueue` (`queue.ts:95-142`), which swallows the error and returns
`null` -> the message then goes out ungated (a second bug: a failed meta read disables caps and
quiet hours).

Fix: chunk every `.in()` to 100 ids (or pass an array to an RPC / `unnest`), and on meta failure
decide explicitly: skip mail but still write in-app rows, and surface a metric. Do not silently
downgrade to "send with no policy".

#### H3. `sendSecurityAlert` is permanently de-duplicated per user
- `src/server/email/notify.ts:339-363`: `entityId: input.eventId ?? input.userId`.
- Combined with C1, every alert for a user without an explicit `eventId` gets the key
  `security.alert:<userId>:recipients:<email>`. The second and all later alerts are dropped by
  `ignoreDuplicates`.

Failure path: break-glass used twice, or two new-device alerts — the second never reaches the user.
It is dead code today (graph: `sendSecurityAlert` degree 3, no incoming call edge) but it is the
documented security channel and will be wired next.

Fix: require an event id (or generate `randomUUID()`) for security alerts; never default to `userId`.

#### H4. Security email from the SQL trigger is counted against the daily cap
- `0048_notifications.sql:402-419` stores `template: 'security-alert'` in the digest queue payload.
- `queue.ts:466-476` drains it into `email_outbox` with `template: 'security-alert'`.
- `recipient-policy.ts:113-119` classifies each outbox row with `eventKeyForTemplate`; `security-alert`
  is **not** in `TEMPLATE_EVENT_KEYS` (`notification-policy.ts:440-479`), so it resolves to
  `system.generic` and is **not** exempt.
- Result: every seat/role change email consumes one unit of the recipient's routine allowance
  (`prof 10`, `scholar 5`), and later legitimate workflow mail is pushed into the digest.

Fix: add `'security-alert': 'security.alert'` to `TEMPLATE_EVENT_KEYS`; add a test that every template
string written by any call site or migration resolves to its intended class.

#### H5. The settings page still renders an inert second preference store
- `src/app/(app)/settings/page.tsx:149-154` renders `NotificationForm` backed by
  `src/server/actions/profile.ts:511-568` -> table `digest_preferences` (0001:829-834).
- The policy engine reads only `notification_preferences` (`recipient-policy.ts:135-142`,
  `changelog.ts:106-111`). Nothing reads `digest_preferences`.

Failure path: a person turns off "Daily digest" and the four category toggles in the lower card
(which is labelled "Notifications"), saves, sees "saved", and still receives digests — the billing
is on the card above. `docs/NOTIFICATIONS_AND_SCALE.md:158` names one preference table; two exist.

Fix: delete the legacy card and `profile.ts` actions (or migrate the rows into
`notification_preferences` and keep one UI). One table, one form.

#### H6. `super_admin` receives office/chair workflow mail when no live seat exists
- `src/server/email/notify.ts:506`: `return roleRecipients([...legacyRoles, 'super_admin'])`.

Failure path: on a database where the office seat has not been seeded, every leave submission,
claim and booking request email is also sent to every platform super-admin, including the body text
(name, dates, approver notes). This contradicts `NOTIFICATIONS_AND_SCALE.md:19-21` ("Super-admin is
not a data role ... data-blind without break-glass") and the data-blind design note in
`0048_notifications.sql:54-55`. The same pattern is in `resourceManagerRecipients` /
`computeManagerRecipients` (`notify.ts:578-584`) where it is at least defensible.

Fix: fall back to `legacyRoles` only; if none, raise an operational alert (see H8) instead of widening
to the platform role. Notify super-admin only through a break-glass/incident event.

#### H7. Recipient resolution is forked: a seat transfer does not move onboarding, bug or calendar mail
- Seat-aware: `notify.ts:475-507` (`officeRecipients` / `chairRecipients`).
- Legacy `user_roles`-only copies: `onboarding.ts:547-589`, `bug-reports.ts:91-133`,
  `academic-calendar.ts:99-111`, `taskRecipients`-style resolvers in `tasks.ts:101`, `events.ts:289-295`.
- `changelog.ts:91-150` uses neither (per-user preference query).

Failure path: the office seat is transferred to a new holder (the documented operation). Leave and
booking mail follows the seat; onboarding "ready for office review", bug reports and academic-calendar
mail keep going to the *old* role holder, or to nobody (`onboarding.ts:853-858` returns early with a
warning). The same divergence exists for the chair.

Fix: one resolver module (`src/server/email/recipients.ts`) with `office()`, `chair()`, `guide(id)`,
`committee(id)` and a single seat-then-legacy rule; delete the four local copies. Add a unit test that
transfers a seat and asserts every caller's recipient set changes.

#### H8. A vacant office/chair seat produces zero recipients and zero in-app rows
- `notify.ts:492-503`: live seats are filtered; if a live row exists with `holder_id = null`,
  `resolveSeatHolder` returns `[]` (`notification-policy.ts:931-946`), `profileRecipients([])` is empty.
- `sendPortalEmail` writes in-app rows only for the email recipients (`notify.ts:179-206`), so a
  vacant seat means the event is invisible to everyone, not just un-emailed.

Failure path: the chair seat is vacant for a week. Leave requests reach `chair_review`, no chair email,
no in-app row, no alert, and the queue silently stalls. Nothing in the system says why.

Fix: when a seat resolves to an empty holder set, still write an in-app notification to the office
(or the org admin) and emit an alert event; surface "seat vacant" on the admin page.

### Medium

#### M1. Cap-breach digest ignores the digest preference and collapses distinct records into one item
- `notification-policy.ts:829-849`: capped mail becomes `digest` without consulting `pref.digest`.
- `notify.ts:286-330`: `enqueueDigestRows` keys the digest row on `content.eventKey` only, and
  `0048_notifications.sql:279-281` enforces `(user_id, event_key, channel) where sent_at is null`.
- `notify.ts:302-311` skips the insert if any unsent row exists for that key.

Failure path: a chair hits the 15/day cap; three separate `leave.decision` items arrive in ten minutes.
The first is queued; the second and third are dropped by the "existing" check. The person also
explicitly disabled digest mail in settings but still receives this digest, and the footer says
"because email for routine notices is enabled in your settings" (`digest.ts:56`), which is false.

Fix: include record id and a short hash in the digest `event_key` (as `queue.ts:275` already does), and
either honour `pref.digest` for cap overflow or state the override in the footer.

#### M2. `nextDigestSlot` checks the current hour, not the slot it returns
- `notification-policy.ts:592-595`: if it is 19:55, `isQuietHours` is false, so the slot is 20:10 —
  inside quiet hours. `drainNotificationDigestQueue` (`queue.ts:401-431`) has no quiet-hours check.

Failure path: a digest queued at 19:55 is emailed at 20:10, violating "Non-urgent mail waits for
08:00" (`NOTIFICATIONS_AND_SCALE.md:60`).

Fix: compute the candidate slot, then `if (isQuietHours(candidate)) return nextQuietHoursEnd(candidate)`;
add a guard in the drain for `channel='digest'`.

#### M3. Quiet-hours backlog bypasses the daily cap at 08:00
- `recipient-policy.ts:83,111-120` counts today's outbox rows at **queue** time.
- `notify.ts:851-868` defers with `scheduledFor = nextQuietHoursEnd`.

Failure path: a scholar is the target of 40 workflow messages overnight (bulk event cancellation,
exports). All are queued with 08:00; the cap never re-evaluates at send time. At 08:00 they receive
40 emails, ten times the scholar cap.

Fix: re-check the count in the dispatcher before send, or schedule deferred mail one-at-a-time with
a per-recipient gap and re-evaluate `emailsSentToday` when the row becomes due.

#### M4. Coalescing is per template, so distinct records within five minutes are dropped, not folded
- `recipient-policy.ts:98-104` reads the last outbox time by `template`.
- `notify.ts:221-224` and `queue.ts:210-212` skip the message entirely when inside the window.

Failure path: two scholars submit leave within four minutes; the same guide approves both. The guide
receives the first `leave-approval`, and the second is silently dropped (in-app row exists, email does
not). "Coalescing ... = one message" (`NOTIFICATIONS_AND_SCALE.md:61`) means folded, not discarded.

Fix: coalesce only when the event key and the record are the same, or append the second record to a
pending digest item instead of `continue`.

#### M5. `onboarding.received` and `onboarding.office-review` emails are dead code
- `notification-policy.ts:315-335` marks both `email: 'never'`.
- `onboarding.ts:752-760` sends the applicant's personal-address confirmation; `onboarding.ts:861-869`
  sends the office review notice.
- `planDelivery` returns `skip` at `notification-policy.ts:710-725` **before** the external branch, so
  even a recipient with no portal account gets nothing. The test at
  `tests/unit/notification-policy.test.ts:114` codifies the skip.

Failure path: an applicant never receives the "application received, code sent to X" email; the office
never gets the review mail. Both call sites are exercised and believed by their authors.

Fix: decide which side is wrong. An account-recovery-style acknowledgement to a non-user is
`transactional`/`workflow`, not `never`. Move the `external` branch above the `never` branch only for
classes that are mail-shaped, or change the policy class and the test.

#### M6. Bug reports go to the office, the contract says super-admin only
- `bug-reports.ts:91-133` resolves `user_roles.role_key = 'office'`; `:145-153` sends with
  `template: 'bug-report'`.
- `NOTIFICATIONS_AND_SCALE.md:54` says "Bug report / platform incident — super-admin email only";
  `notification-policy.ts:1011` has the plan `to: super_admin, cc: office_seat` but `recipientPlanFor`
  is never used.
- The body (`bug-reports.ts:221-249`) carries the reporter's name, email, page URL, browser string and
  the full free-text description.

Failure path: every bug report — including a report about a security issue in the portal — is mailed
to the office role, not to the platform owner, and is readable by office/chair through
`email_outbox_select` (see M7).

Fix: send to `super_admin` (or a `platform-incident` resolver), keep the office in `cc` only for
school-impacting categories, and shorten the body to reference + link + severity.

#### M7. Office/chair can read the full body of every outbound email
- `0015_rbac_and_ordinance_alignment.sql:2730-2733`: `email_outbox_select` for
  `office|chair|super_admin`, no org predicate, no column restriction.
- The only redaction is OTP (`queue.ts:173-179`, `redactPayload` in `onboarding.ts:727-728`).

Failure path: an office holder opens the ledger (any future mail-log screen or a direct API query) and
reads leave approver comments, ticket free text, bug descriptions and security-alert bodies addressed
to other people. This contradicts `NOTIFICATIONS_AND_SCALE.md:216-217` ("email bodies carry reference +
link only; chat and mail display is on demand, audited").

Fix: store a redacted payload for every template that can carry free text (or store the body in a
separate, service-role-only column), add an org predicate, and audit any ledger read.

#### M8. Push bypasses the preference engine entirely
- `src/server/push/send.ts:115-136` selects every subscription for the user and sends; it never reads
  `notification_preferences.push`, the category, or quiet hours.
- Callers: `tickets.ts:107`, `chat.ts:193`, `leave.ts:1114`.
- `planDelivery` computes `push` (`notification-policy.ts:704-708`) but no dispatcher consumes
  `plan.push` or `plan.channels` (only `plan.inApp` is read, at `notify.ts:193` and `queue.ts:119`).

Failure path: a person turns push off for "Approvals" (or all categories). Chat and ticket pushes
still arrive. A leave decision at 23:40 pushes at 23:40. `docs/EMAIL-MATRIX.md:65` documents chat push
as the channel, so the intent exists; the preference is ignored.

Fix: route push through the same plan (`notifyUsersPush` takes the event key and consults
`planDelivery`, skipping when `push` is false), and cap fan-out per org per minute as the contract
requires (`NOTIFICATIONS_AND_SCALE.md:168`).

#### M9. Push subscriptions survive sign-out and are bound to the device, not the session
- `src/app/api/push/subscribe/route.ts:67-99`: a shared browser's endpoint moves to whoever subscribes;
  a 409 only when the previous row was seen in the last 30 days.
- Nothing deletes the subscription on sign-out (`src/server/actions/auth.ts`).

Failure path: a lab machine is used by A, then B. A's subscription remains; A's leave decisions and
security alerts pop up on the shared machine until B subscribes. A person who signs out at a conference
laptop keeps receiving pushes there.

Fix: delete the endpoint on sign-out (`DELETE` by endpoint from the client), or store the auth
`session_id` with the subscription and drop it when that session is revoked.

#### M10. `event-invite` is not in the template map, so external guests get a delayed digest
- `public-events.ts:123-131` uses `template: 'event-invite'`; `notification-policy.ts:440-479` has no
  entry, so `eventKeyForTemplate` returns `system.generic` (`:482-484`) — a `digest` class.
- `queue.ts:193-208` puts it in the digest branch; the external fallback at `queue.ts:251-269` inserts
  an outbox row at `nextDigestSlot`.

Failure path: a guest registers for tonight's public event at 21:10. The QR ticket is scheduled for
08:00 tomorrow. The event is over before the ticket arrives.

Fix: add `'event-invite': 'booking.invite'` (or a dedicated `event.invite` workflow entry) and add a
test that every template literal used in `src/server/actions` resolves to a non-`system.generic` key.

#### M11. Forked decision emails carry free text into the body
- `leave.ts:1078` (`Approver comments: ...`), `claims.ts:617`, `tickets.ts:103` (full description),
  `bug-reports.ts:221-249`.
- `docs/EMAIL-MATRIX.md:19-21` permits "notes the decision-maker wrote"; `NOTIFICATIONS_AND_SCALE.md:67-68`
  forbids anything beyond reference + link. The two documents disagree, and the implementation follows
  the looser one.

Failure path: a medical reason or a personal remark typed into an approver comment is copied into an
email that is archived outside the portal and readable by office/chair via M7.

Fix: pick one rule. Recommended: email carries reference, decision, dates and a link; free text stays
in the portal. If notes must travel, cap them, label them as portal content and exclude them from the
ledger payload.

#### M12. `createNotificationsForRecipients` trusts caller-supplied recipients, event key and counts
- `src/server/actions/notifications.ts:293-309` accepts any UUID list (no org membership check) and any
  `eventKey` string; `:351-362` stamps all rows with `session.orgId`.
- `:369` upserts with `ignoreDuplicates`, then `:390` returns `inserted: rows.length` — the number
  attempted, not inserted.

Failure path: an office holder of org A can write notification rows addressed to a user of org B with
org A's id (invisible to B, or visible if `org_id` is null), and the UI reports "500 sent" when 40
were duplicates. A changelog-looking `eventKey` also triggers the digest fan-out at `:378-387`.

Fix: validate recipients against the caller's org memberships, restrict the key to a server-owned
enum (or `platform.changelog.<uuid>`), and return the actual inserted count (`select('id')`).

#### M13. Mail probe fails open and its throttle is per process
- `src/app/api/mail/probe/route.ts:22-32`: an empty `MAIL_PROBE_ALLOWLIST` allows **any** recipient.
- `:19-20,41-47`: `lastProbeAt` is a module global, so the "one per minute" limit is per instance and
  resets on deploy.

Failure path: with the secret present and no allowlist (the shipped `.env.example` value), anyone who
learns the secret (or any holder of it) can send arbitrary mail from the platform identity to any
address — a phishing primitive with a recognised sender.

Fix: fail closed when the allowlist is empty; move the throttle to `consume_rate_limit` (0043:1079) or
a DB row.

### Low

#### L1. `queueAndSendEmail` marks every inserted row sent, not only the rows it sent
`queue.ts:243-248` collects all `outboxIds`; `:313-323` updates all of them to `sent` on success, while
`sendableEmails` may be a subset. Latent today because `sendPortalEmail` groups by decision, but any
future caller mixing immediate and deferred rows silently marks future mail as delivered.
Fix: `.in('id', idsOf(sendTo))` only.

#### L2. `processEmailOutbox` ignores `SendResult.retryable`
`queue.ts:558-565` retries `failed` rows until `attempts = 5` regardless of a permanent 5xx from
`gmail.ts:88-119`/`smtp.ts:79-91`; there is no dead-letter state and no backoff (retries happen each
timer tick). A hard bounce burns five sends and then sits `failed` forever.
Fix: on `retryable === false` set `status='suppressed'` (the enum already has it), insert into
`email_suppressions`, and alert the office.

#### L3. `email_suppressions` is schema-only
`0001_schema.sql:484-488` creates the table and RLS (`0015:2719-2728`), but no code reads or writes it
(grep: zero application references; graph: `EmailSuppressionRow` degree 1, community 1).
Must-have gap, tracked in section 2.

#### L4. Inbound probe requires an app password even when OAuth is configured
`src/app/api/cron/inbound/route.ts:51` gates on `GMAIL_APP_PASSWORD`, while outbound supports OAuth2
(`gmail.ts:137-152`) and `GmailImapProvider` uses only `pass` (`gmail.ts:358-374`). A deployment
authenticated with OAuth has working outbound mail and a permanently 503 inbound probe.

#### L5. Digest branding is hard-coded to CQST
`src/server/email/digest.ts:42-45` subject is always "Your CQST Portal digest"; `notify.ts:139` says
"Open the CQST Portal" for every org; `brand.ts:48` says "the {org} Portal" only in the footer. With
multi-org already in the schema (`0045`), a second org's mail reads as CQST.

#### L6. In-app rows from direct queue callers lose the record link
`queue.ts:128` always sets `deep_link: '/notifications'` for the gated in-app row, so tickets,
onboarding and committee notifications cannot open the record. `sendPortalEmail` does it correctly.

#### L7. Unread bell failures are invisible
`src/server/actions/notifications.ts:112-114` catches everything and returns `0`. A broken RLS policy or
a missing session shows an empty bell forever with no log or metric.

#### L8. Notification list has no pagination control
`notifications/page.tsx:43-46` always requests the first 40 with no cursor; `NOTIFICATIONS_COPY.loadOlder`
(`components/notifications/copy.ts:28`) is unused. A person with more than 40 unread items cannot reach
the older ones from the page, and the "unread" count in the nav (`page.tsx:85-89`) disagrees with what
the list can show.

#### L9. Bell polls a server action every 60 s per tab
`notification-bell.tsx:82` calls `getUnreadNotificationCount`, which runs `getSession()` and a count
query every time; it also calls it once right after SSR even though `initialCount` is already correct
(`:64-66`). Minor cost, but it multiplies with open tabs.

#### L10. `updateNotificationPreferences` turns default digest into explicit consent
`notifications.ts:224-241` writes all eight category rows whenever the form is saved, so
`hasPreference` becomes true everywhere. The changelog opt-in test is `hasPreference && digest`
(`notification-policy.ts:754-758`, `changelog.ts:103-114`), so a person who saves an unrelated change
with the pre-checked default now receives platform changelogs by email — the one thing
`notification-policy.ts:269-273` says must be explicit.

#### L11. Small correctness details
- `notify.ts:509-515` compares `ends_on > today` (exclusive) while advisors use `effective_to >= today`
  (`notify.ts:548-552`); a seat/assignment ending today behaves differently.
- `0048_notifications.sql:496-498` fires on `update of holder_id` even when the value is unchanged, and
  `queue_security_email` has no idempotency guard, so re-saving a seat row re-sends the mail.
- `0048_notifications.sql:266-268` allows `channel = 'push'` in the digest queue, but nothing writes it.
- `notifications.ts:119-136` restricts update with `app.is_member()`, not `app.can_access_portal()`, so a
  pending/frozen account can still mark rows read.
- `notifications/page.tsx:21-24` builds category labels with `charAt(0).toUpperCase()` instead of copy.

---

## 2. Must-have gaps (contract says it, code does not have it)

| # | Contract | State | Evidence |
|---|---|---|---|
| G1 | Bounce/complaint -> suppress, fall back to in-app, alert office (`§4`, `§8.8`) | **absent** | `email_suppressions` unused, no `email_events` table, `retryable` ignored |
| G2 | `List-Unsubscribe` / `List-Unsubscribe-Post` on non-statutory mail (`§4`) | **absent** | only a footer link in `notify.ts:155` and `digest.ts:72` |
| G3 | One-click unsubscribe without login | **absent** | `UNSUBSCRIBE_PATH = '/settings#notifications'` requires a session |
| G4 | CC/BCC matrix (`§3`, all 15 rows) | **absent in runtime** | `recipientPlanFor` used only in tests; `compose.ts` (cc + loop headers) has no importer |
| G5 | Bulk > 5 recipients BCC, chunked (`§2.2`, acceptance) | **violated** | H1 |
| G6 | `email_allowed` derived per event, never by caller (`§5`) | **partial** | `createNotificationsForRecipients` accepts a caller key; 9 templates fall through to `system.generic` |
| G7 | Push only for time-sensitive, preference-aware, capped per org/minute (`§2`, `§5`) | **unwired** | `plan.push` unused; `notifyUsersPush` ignores prefs (M8) |
| G8 | Outbox exponential backoff + dead-letter after 5 (`§6`) | **partial** | fixed 5 attempts, no backoff, no dead-letter state (L2) |
| G9 | `email_outbox` leased worker; digest every 15 minutes (`§6`) | **partial** | lease exists; dispatcher runs every 2 minutes via systemd (`deploy/install-email-timer.sh:22`), so the <60 s p95 cannot hold |
| G10 | Per-org suppression, org-scoped ledger (`§4`, `§7`) | **absent** | `email_outbox` has no `org_id`; `email_suppressions` is global; select policy has no org predicate |
| G11 | Email policy matrix tests (`§7`) | **partial** | `notification-policy.test.ts` covers pure functions; zero tests for `queue`, `recipient-policy`, `drain`, or the SQL triggers |
| G12 | Observability: queue age, failures, bounces, duplicate count (`§6`, `§7`) | **absent** | only `console.error`/`console.warn`; no metrics, no `/api/health` signal for backlog |
| G13 | One preference table (`§5`) | **violated** | H5 |
| G14 | Super-admin data-blind without break-glass (`§1`, `§7`) | **violated** | H6 + M7 |
| G15 | Digest is one message per person per run (`§2.2`) | **partial** | merging by event key loses items (M1) |

---

## 3. Improvements (design-level, not re-stating the bugs)

1. **One send path.** `sendPortalEmail` and `queueAndSendEmail` each re-apply policy, and the second
   can be told to skip it (`applyPolicy: false`). Move the policy decision into one planner that
   returns a fully-resolved delivery (channel, recipients, header mode, schedule, redaction) and let
   both entry points only execute it. That removes the `applyPolicy` flag, the duplicate in-app insert
   code (`notify.ts:193-206` vs `queue.ts:116-137`) and the "meta read failed -> send ungated" path.
2. **Event envelope as a type.** `eventKey` is a free string at several boundaries
   (`notifications.ts:305`, `digestSchema`, `enqueueDigestItem`). Type it as `NotificationEventKey`
   plus an optional record/attempt suffix, so an unmapped template is a compile error rather than
   `system.generic`.
3. **Recipient resolver module.** One seat-aware resolver (H7) with a `resolveReason` so an empty set is
   observable, and a `MailingList` type that carries `to/cc/bcc` role slots from `recipientPlanFor`.
4. **Suppression as a gate, not a table.** Read `email_suppressions` in `loadDeliveryMeta`, mark the
   outbox row `suppressed`, and fall back to in-app. Wire `SendResult.retryable` from both providers.
5. **Ledger separation.** `email_outbox.payload` should carry only `{eventKey, recordRef, deepLink}`;
   the body should be reproducible from the template + record, not stored. Then office/chair may read
   the ledger without reading other people's mail.
6. **Preference model.** Four booleans per category cannot express "digest only for announcements" vs
   "workflow email always" cleanly, and the default-true digest is doing double duty as consent. Make
   the changelog/announcement digest an explicit per-stream opt-in row, separate from the routine
   digest flag.
7. **Quiet hours and caps belong to the dispatcher.** Evaluate both when a row becomes due, not when it
   is queued (M3). Queue-time evaluation plus 08:00 release is a burst generator.
8. **Digest grouping by category and org**, with a per-run item cap and a stable `event_key` that
   includes the record.

---

## 4. Optimizations

1. **Chunk PostgREST filters** at 100 (H2). This is both a correctness and a latency fix.
2. **Batch the outbox insert.** `queue.ts:235-248` inserts one row per recipient in a loop; for 500
   recipients that is 500 round trips inside a server action. Use one `insert([...])` per group (the
   `ignoreDuplicates` conflict target still works), then fan out `id`s locally.
3. **Batch the digest fan-out.** `changelog.ts:129-149` inserts digest rows one user at a time (up to
   20 000). Insert per 500. `notify.ts:299-329` has the same loop with a `select` before each insert —
   replace with one `insert(...).select()` and rely on the partial unique index.
4. **Fix the outbox due index.** `0001_schema.sql:506-508` indexes `scheduled_for` only where
   `status='queued'`; the dispatcher filters `in ('queued','failed')` (`queue.ts:561`). The failed half
   is a sequential scan that grows for 12 months. Add `(status, scheduled_for)` or extend the partial
   predicate to include `failed`.
5. **Cache the unread count** in the layout with a short `revalidate` tag and invalidate it on
   mark-read (the `cqst:notifications-changed` event already exists), instead of one server action per
   tab per minute.
6. **`loadDeliveryMeta` does five sequential selects** (`recipient-policy.ts:86-141`): the first
   `Promise.all` then a second `Promise.all` because it needs profile ids. Split into
   profiles -> ids -> (roles|prefs) and run the two second-stage queries in parallel with a 100-id
   chunk, or do the whole thing in one SQL function.
7. **Digest drain claims row-by-row** (`queue.ts:419-429`): one update per row for up to 100 rows. Use
   a single `update ... where id in (select ... for update skip locked) returning *` (Postgres 14+),
   which also removes the claim race entirely.
8. **`allActiveRecipients`** (`notify.ts:518-527`) sorts by `created_at` just to page, which forces a
   sort for no benefit; page by `id` and chunk.

---

## 5. Domain completeness

| Capability | Weight | Score | Why |
|---|---|---|---|
| Event taxonomy + class matrix | 10 | 9 | Excellent, single source, pure module, tested |
| In-app notification centre (list, read, bell) | 10 | 8 | Works; no pagination UI, no realtime, count failures invisible |
| Per-category preferences | 10 | 5 | New table enforced; legacy table still rendered; digest consent ambiguous |
| Caps / quiet hours / coalescing / dedupe | 15 | 6 | Rules right in the planner; dedupe key wrong at the boundary (C1), coalescing drops, cap not re-checked at send |
| Recipient resolution (seat vs legacy) | 10 | 5 | One seat-aware copy and four legacy copies; super-admin fallback; vacant seat dead-end |
| Email transport (Gmail/SMTP, outbox lease) | 10 | 7 | Lease and retry exist; no backoff, no dead-letter, `sent` can be wrong |
| Digest | 10 | 5 | Works end-to-end but merges/loses items and can fire in quiet hours |
| CC/BCC privacy | 10 | 2 | Matrix defined, never executed; `To` exposes audiences |
| Bounce / suppression / unsubscribe compliance | 10 | 2 | Table exists unused; footer link only; no `List-Unsubscribe` |
| Push | 5 | 3 | Delivery works; prefs/quiet hours ignored; device lifetime |
| Multi-org mail (identity, ledger, suppression) | 5 | 2 | CQST hard-coded in subject/body; no org column |
| Observability + tests | 5 | 2 | Pure-function tests only; no queue/drain/trigger tests; logs only |

Weighted total: **~60 %**. The contract in `docs/NOTIFICATIONS_AND_SCALE.md` is roughly 60 % realised:
the decision layer is strong, the delivery layer is where the promises break.

---

## 6. Graph insight (graphify, 3 834 nodes / 12 782 edges)

- The mail system is one dense community (community 23, 48 nodes) centred on
  `queueAndSendEmail()` (degree 34) with `planDelivery()` (12), `sendPortalEmail()`, `brandedEmail()`,
  `drainNotificationDigestQueue()` (8) and `insertNotifications()`. That is healthy: the policy and the
  two senders are co-located and every domain action reaches the same hub.
- **Confirmed dead ends by edges, not by reading:**
  - `sendSecurityAlert()` — community 16, degree 3, no incoming call edge. It is the documented security
    channel (H3) and nothing calls it; the SQL trigger is the only working security path.
  - `notifyChangelogPublished()` in `src/server/email/changelog.ts` — community 122, degree 6, no
    incoming edge. `platform.ts:287` defines a **same-named private function** with a different
    implementation, so a reader sees two "changelog notification" functions; only the private one runs.
  - `buildBroadcastMessages()` — community 94, degree 4 (self calls + one test import). The only code
    that implements BCC chunking is unreachable (H1).
  - `EmailSuppressionRow` — community 1, degree 1: the suppression table is a schema orphan (G1).
- `notifyUsersPush()` sits in its own community (104, degree 10) with **no edge** to
  `planDelivery`/`NotificationCategory`; that structural separation is exactly why push ignores the
  preference matrix (M8). Adding the edge (push takes an event key and calls the planner) is the
  smallest change that fixes it.
- `compose.ts` (community 5, 69 nodes, dominated by React email templates) has no edge into the queue at all — the module
  that encodes CC, reply routing and loop-protection headers (`Auto-Submitted`,
  `X-Auto-Response-Suppress`) contributes nothing to any live send.

---

## 7. Suggested fix order

1. C1 dedupe key (one-line key change, highest harm).
2. H1 BCC send path (re-use `buildBroadcastMessages`).
3. H2 chunked filters + never send ungated after a failed meta read.
4. H3/H4 security alert identity and template mapping.
5. H5 delete the legacy preference card/table use.
6. H6/H7/H8 one seat-aware resolver, no super-admin fallback, vacant-seat alert.
7. M1/M2/M3 digest key, quiet-hours slot, cap at send time.
8. G1/G2/G3 suppression, `List-Unsubscribe`, one-click unsubscribe.
9. M7/redaction and org-scoped ledger.
10. Tests: queue/drain/trigger integration + a "template literals all resolve" test.
