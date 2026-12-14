# The email ledger

How the portal sends, receives, correlates and proves email. Source of truth: [PLAN.md](./PLAN.md) §4.1, §5.4 and §4.1.10. If this document and the plan disagree, the plan wins.

## Why it works this way

Email is not a notification add-on. It is the primary interface and the evidential record: an approver can decide from their inbox, and the portal still holds the complete, verifiable story. That forces three properties:

1. **Both directions are stored**, always, before anything is interpreted.
2. **Authority is never inferred from text alone.** A decision needs an authenticated sender _and_ a signed, single-use token, or an explicit human confirmation.
3. **Ambiguity goes to a human.** No silent automation of an irreversible action.

## Addressing scheme

No institutional domain is owned at launch, so the system uses a dedicated Gmail account and Gmail plus-addressing. A reply lands pre-correlated.

| Element                       | Value                                                 | Purpose                                    |
| ----------------------------- | ----------------------------------------------------- | ------------------------------------------ |
| Reply-To                      | `cqst.internal+{token}@gmail.com`                        | Plus-address carries the correlation token |
| Subject                       | `[CQST/LV/2026/0042] Leave request — action required` | Human-readable fallback                    |
| Message-ID                    | `<{uuid}@cqst.internal.gmail.com>`                       | Standards-compliant threading              |
| In-Reply-To / References      | Previous message IDs                                  | Thread reconstruction in any client        |
| X-CQST-Request / X-CQST-Stage | Request id and stage                                  | Debugging and provider dashboards          |

Request plates are `CQST/{LV|CF}/{year}/{serial}`. Receipt plates are a separate format: `EML-{year}-{serial}`, e.g. `EML-2026-000123`.

**Thread resolution order**

| Order | Signal                                           | Behaviour                       |
| ----- | ------------------------------------------------ | ------------------------------- |
| 1     | Reply token in the plus-address / `Delivered-To` | Deterministic — authoritative   |
| 2     | `In-Reply-To` chain                              | Deterministic                   |
| 3     | `References`                                     | Deterministic                   |
| 4     | Subject tag `[CQST/…]`                           | Heuristic — **never auto-acts** |
| 5     | No match                                         | Triage queue                    |

Gmail rewrites some headers, which is why the `+token` in `Delivered-To`/`To` is checked first, not `Message-ID`.

## Signed action tokens

Buttons in email make a one-click decision safe.

```
token   = base64url(payload) "." base64url(HMAC-SHA256(secret_vN, payload))
payload = { r: request_id, s: stage, a: approver_id, d: decision, e: exp, n: nonce }
```

- HMAC-SHA256 with a **versioned** secret, so rotation does not invalidate live links during the overlap window.
- 7-day expiry, single use. The nonce is consumed atomically; a unique constraint plus `used_at` provides replay protection.
- Bound to the approver's recorded email. A token forwarded to a colleague fails the binding and is quarantined.
- **`GET /api/action?t=…` never mutates.** It renders a confirmation page stating exactly what will change. The mutation happens on `POST`. Corporate mail scanners pre-fetch links; a mutating GET would auto-approve everything.
- Expired or already-used tokens show a precise explanation and a portal link — never a generic error.
- Rotation consequence: retiring a secret invalidates every link signed with it. See [RUNBOOK.md](./RUNBOOK.md#rotate-app_signing_secret).

## Inbound pipeline

Triggered every minute by Vercel Cron; a run must be safe to repeat.

1. **Receive.** `imapflow` poller on the CQST Gmail account. A persisted UID cursor (`uidValidity` + `uidNext`) means a run never re-reads or skips mail; `Message-ID` uniqueness is a second idempotency guard.
2. **Authenticate transport.** IMAP over TLS 993 with a Google App Password from env. Only the `CQST` label is read, created by a Gmail filter on `to:(cqst.internal+*)`.
3. **Authenticate sender.** `From` must match a `profiles.email` holding the relevant stage role, and `Authentication-Results` must contain `dkim=pass`. Because no domain is owned, the signed token — not the `From` header — is the authority for a final decision.
4. **Store before parsing.** Raw `.eml` to the private bucket, SHA-256 recorded, row inserted with `status = received`. A parsing crash loses nothing.
5. **Normalise.** Parse MIME, strip quoted history below the reply, sanitise HTML for display, scan and store attachments (allowlist, 10 MB cap, never inline).
6. **Classify.** Closed enum only (below). Rules first — explicit markers, quoted instructions, out-of-office headers — then a model-assisted pass that returns a label and confidence. The model has no tools and cannot change state; instructions inside the body are untrusted data.
7. **Decide the action.** Reversible and high confidence → auto-apply with a 10-minute undo. Irreversible → never from free text; a confirmation reply and a portal link, or a signed token click. Low confidence, unverified sender, unreadable attachment or a forwarded approval → triage.
8. **Acknowledge.** An automatic receipt to the sender: "Your reply was recorded as _Returned for changes_ at 14:32 IST. Reference EML-2026-000123." Receipts are themselves stored messages.
9. **Emit.** Domain events → notifications, next-stage email, audit rows, cache invalidation.

Target: p95 under 3 seconds from receipt to a visible state change.

## Classification enum

| Label                | Meaning                         | Can auto-apply?              |
| -------------------- | ------------------------------- | ---------------------------- |
| `approve`            | Clear approval of the stage     | No — irreversible            |
| `reject`             | Clear rejection                 | No — irreversible            |
| `return_for_changes` | Approval withheld pending edits | Yes, with undo               |
| `comment`            | Remark without changing state   | Yes, with undo               |
| `question`           | Needs an answer, not a decision | No — routed to a human       |
| `out_of_office`      | Auto-responder                  | No — loop-protected, ignored |
| `unrelated`          | Does not belong to this thread  | No                           |

Anything outside this enum is a bug, not a new label. Adding a label requires a plan change.

## Reversible vs irreversible

| Action                             | Applied from free-text email | Mechanism                                                         |
| ---------------------------------- | ---------------------------- | ----------------------------------------------------------------- |
| Return for changes                 | Yes, confidence high         | 10-minute undo window, visible "applied from email — undo" banner |
| Comment / note                     | Yes, confidence high         | Attached to the record with the quoted text                       |
| Final approval                     | **No**                       | Signed token click, or explicit confirmation in the portal        |
| Rejection                          | **No**                       | Signed token click, or explicit confirmation in the portal        |
| Correction of dates or attachments | No                           | Becomes a structured correction note; request re-enters review    |

A correction never overwrites the first decision. A new attempt row is created and the previous row is marked superseded; the original email is preserved verbatim with its hash.

## Triage queue

`email_triage` is one list of every message the system refused to interpret, each with the reason: low confidence, unverified or mismatched sender, forwarded approval, unreadable attachment, rate-limit quarantine, no thread match. Office and admins work the queue; every resolution writes an audit row and, where a decision is involved, a signed link.

## Evidence storage

`email_messages` is append-only (`REVOKE UPDATE, DELETE`) and hash-chained:

```
hash = sha256( prev_hash || canonical_json({
  message_id, direction, from, to, cc, subject,
  text_body_sha256, raw_sha256, received_at,
  linked_entity_type, linked_entity_id, classification
}))
```

Stored per message: provider IDs, full headers, text and sanitised HTML, raw `.eml` path, attachment manifest, SPF/DKIM/DMARC results, spam score, classification and confidence, the action taken with its reference, and the chain hash.

The database copy is authoritative; the Gmail copy is convenience. Verification SQL is in the [runbook](./RUNBOOK.md#verify-an-approval-hash-chain). Raw `.eml` is retained 7 years and downloadable only by office and admins.

## Gmail limits

| Limit             | Free Gmail | Google Workspace | Mitigation                                         |
| ----------------- | ---------- | ---------------- | -------------------------------------------------- |
| Recipients / day  | 500        | 2,000            | Queued outbox, throttled dispatch, batched digests |
| Messages / minute | ~20        | ~50              | Fixed send rate with exponential backoff           |
| Message size      | 25 MB      | 25 MB            | Attachments capped at 10 MB server-side            |
| IMAP              | —          | —                | 1-minute poll, UID cursor, no re-reads             |

Google can rate-limit or suspend an account. The outbox, retry policy, delivery-failure banner and in-app approval inbox exist so an approval never disappears silently. Bounces and complaints are read back through the same IMAP connection and feed `email_suppressions`.

## Operational notes

- Display name: `CQST IIT Mandi — Leave Portal`, with a plain professional signature.
- Onboarding copy states plainly that mail arrives from a Gmail address, so it does not read as unofficial.
- Out-of-hours auto-replies are harmless by design: `Auto-Submitted` and `Precedence: bulk` are respected and auto-responders never trigger actions.
- Never put balances, medical detail, bank details or attachments in a message body - only a reference and an authenticated link.

## Onboarding mail, resends and the panel

- The outbox dispatcher (`cqst-email-dispatch.service`) must run as `cqstapp`, the group that
  can read `.env.production`. Running it as `cqst_server` makes every attempt fail before the
  HTTP call and leaves OTP mail pending. Check with
  `systemctl status cqst-email-dispatch.service` and `journalctl -u cqst-email-dispatch`.
- An OTP resend gets its own outbox idempotency key. Older queued or failed codes for the same
  application are marked `suppressed` before the new one is queued, so only the current code can
  arrive. A resend sends the code only; it does not send another "application received" receipt.
- The admin application page has a **Resend applicant email** panel:
  - `email_verification` → a fresh six-digit code;
  - `guide_pending` → the guide invitation (existing panel);
  - `approved` → a fresh single-use password link.
- If the applicant cannot open the institute inbox, the same panel has **Mark email verified**. Use it only after confirming control by another route; it records the verification, clears the code and moves the application onward. A professor application then creates its account automatically.
- For testing, `ONBOARDING_OTP_CC` copies the OTP mail to a test address without changing the applicant's primary address. The production value is set to the operator's test mailbox; remove it after testing.
- Approved accounts receive a temporary password **and** the single-use link. The temporary
  password is emailed once and never stored in clear text; the person should change it in
  Settings. The single-use link remains available if the mail or password is lost.

## Upgrade path to a domain

Verify `cqst.iitmandi.ac.in` with Resend or Postmark, change `EMAIL_PROVIDER` and the provider credentials, and the outbox starts sending from the institutional address. The `+token` reply scheme survives because plus-addressing is standard. No business logic changes: every adapter implements the same `EmailProvider` interface.
