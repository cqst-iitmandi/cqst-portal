# CQST Portal — Technical & Design Plan

**Centre for Quantum Science and Technologies, IIT Mandi**
Academic Leave, Events, Hall Booking & Communications Portal

| Field | Value |
|---|---|
| Document | v1.2 — Gmail launch config, chair-approves-all, for approval |
| Date | 2026-12-09 |
| Target host | Vercel (Next.js) + Supabase (Postgres, `ap-south-1`) |
| Status | **Awaiting sign-off before development** |

---

## 0. What is being built

A single, secure, invitation-only portal for CQST that replaces ad-hoc email chains for:

1. **Leave** — request, advisor approval, chair endorsement, balances, calendar, audit trail.
2. **Calendar** — talks, seminars, defences, workshops, holidays, with automatic alerts.
3. **Hall booking** — the common hall and seminar room, with hard conflict prevention.
4. **Meetings** — a professor calls a meeting, the portal invites and tracks RSVPs.
5. **Announcements** — professors publish news of the day/week to targeted cohorts.
6. **Projects & staff** — professors add and approve their own project staff.
7. **Administration** — accounts, roles, password resets, policy, audit.

**Email is not a notification add-on. It is the primary interface and the evidential record.** Every approval, rejection, correction and free-text reply is captured, attributed, hashed, immutable, and printable with signature blocks. A user can complete an entire approval from their inbox and never open the portal — but the portal will always have the complete, verifiable story.

### 0.1 The five principles that govern every decision

1. **Email is the channel; the portal is the record.** Both directions are stored, always.
2. **Nothing is deleted.** Messages, decisions, and documents are append-only and hash-chained.
3. **Authority is never inferred from text alone.** A decision must be tied to an authenticated sender *and* a signed, single-use token, or be explicitly confirmed by a human.
4. **Anything decided can be printed, signed and verified** by the office, years later, without trusting the database.
5. **No silent automation.** Ambiguous email is quarantined for a human; reversible actions may auto-apply inside a short undo window; irreversible actions always require an explicit click.

### 0.2 Constraints that shape the design

- Publicly deployable ⇒ hardening is a first-class requirement, not a phase.
- Very light and very fast ⇒ strict JavaScript budget, no heavy UI kit, no calendar library bloat.
- No generic UI ⇒ a bespoke design system derived from the actual CQST mark.
- Must be extensible ⇒ permission-driven, module-based, so new features bolt on without rewrites.
- Accountability and transparency are the product, not a feature.

### 0.3 Use cases that set the priority

Written as real days, not features. Anything that cannot survive these is not done.

| # | Situation | What the portal must do |
|---|---|---|
| 1 | A scholar submits leave at 23:40 from a phone | Submit in under a minute; advisor gets one email; chair gets the next; student gets an ICS and a reference |
| 2 | The requested dates overlap leave already pending | Refuse before submission, naming the conflicting dates and status |
| 3 | 28 days used, 3 pending, 5 requested | Show the arithmetic and block at chair stage, not a vague "insufficient balance" |
| 4 | The advisor is away for a week | Delegation routes to a named deputy; if none, the chair can act and the substitution is recorded |
| 5 | The chair replies "approve, but end on the 14th" | Record the reply verbatim, return it to the applicant as a correction, keep the original email |
| 6 | Two groups book the common hall for the same hour | The second submission fails at the database and is offered real alternatives |
| 7 | A professor calls a lab meeting for eight people | Invites sent, RSVPs tracked, room booked atomically, reminders at 1 day and 15 minutes |
| 8 | The office blocks a student for disciplinary reasons | Reason is mandatory, sessions die instantly, the student sees why, the action is audited |
| 9 | The chair changes | One atomic transfer: old chair becomes professor, new chair takes over, both notified |
| 10 | An auditor asks for proof of a 2026 approval | Print a signed record with the hash chain and a QR that verifies |
| 11 | A scholar forgets their password at 02:00 | Self-service reset; if the mail bounces, the office issues a single-use link |
| 12 | A professor adds a JRF to a project | Professor's approval is final; the office is notified for payroll; the audit shows both |
| 13 | A visiting researcher needs access for three months | Invitation with an expiry date; access lapses automatically |
| 14 | A scholar's advisor changes mid-degree | Reassignment preserves history; prior approvals remain valid and attributable |

### 0.4 Additional capabilities, by priority

**P0 — required for launch**

- Account states: active, on hold, blocked, alumni; chair transfer in one action.
- Hall booking with database-level conflict prevention, buffers, and blocked maintenance periods.
- Meetings: call, invite, RSVP by signed link, reminders, cancellation.
- Overlap and conflict detection across leave, hall and meetings.
- Delegation when an approver is away; escalation that terminates at a human.
- Email failure fallback: in-app banner, retry, and an office-visible queue.
- Print and verify: signed decision record with hash and QR.
- Global search (Cmd/Ctrl+K) across people, records and events.
- Notification preferences per category; digest opt-in.
- Audit export for the office and chair.

**P1 — next**

- Recurring hall bookings and waitlists.
- Meeting minutes, action items, and decisions log.
- Bulk CSV invite and cohort promotion/graduation.
- Calendar sync (Google/Outlook subscribe), plus a centre-wide availability heatmap.
- Document expiry reminders: visa, funding milestone, thesis deadline.
- Thesis submission and progress milestones per scholar.
- Room utilisation and approval turnaround statistics.
- Report builder with saved filters.

**P2 — later**

- Institute SSO (Google Workspace / Microsoft) alongside password + MFA.
- Installable PWA with push notifications.
- QR check-in for talks and seminars; attendance records.
- Captured e-signatures bound into the record hash.
- Project budget and expenditure tracking with utilisation alerts.

### 0.5 What each role actually controls

| Role | Controls |
|---|---|
| **PhD / project staff** | Own profile; own leave requests; own hall bookings; RSVP to meetings; read announcements |
| **Professor (FA)** | Approve own advisees' leave; add and finally approve own project staff; call meetings; book the hall; publish to own advisees; view advisee records |
| **Office** | Create and edit accounts for PhD, professor **and chair**; block / hold / reactivate; transfer the chair role; block rooms; publish notices and events; print, certify and export records; triage email; reset passwords |
| **Chair** | Final approval of every leave request; institute-wide broadcasts; visible on every record; may hold non-admin accounts; is the escalation target — but does not need to approve hall bookings |
| **Super admin** | Everything above, plus roles, policy, settings, integrations, full audit, and data erasure |

---

## 1. Brand system extracted from the real assets

Downloaded from `cqst.iitmandi.ac.in`:

- `img/cqst_logo.png` — 681 × 187, navy wordmark with gold *Q*
- `img/logo1.png` — IIT Mandi institute mark
- `images/favicon.png` — absent (404); a favicon will be generated from the CQST mark

**Colours sampled directly from the logo pixels (not guessed):**

| Token | Hex | Use |
|---|---|---|
| `ink` | `#0B2545` | Primary brand navy — text, structure, headers |
| `gold` | `#C9A96E` | Single accent — primary action, approval stamp, focus |
| `ink-900` | `#071A32` | Deepest ground (login panel, print header bar) |
| `ink-700` | `#12335C` | Hover / secondary structure |
| `ink-500` | `#2C4F7C` | Muted headings |
| `ink-300` | `#7E97B8` | Disabled, meta text |
| `ink-100` | `#DDE5EF` | Hairlines on dark |
| `paper` | `#FBFAF7` | Warm off-white page ground (derived from gold, never a cold grey) |
| `surface` | `#FFFFFF` | Cards |
| `line` | `#E4E1D9` | Hairline borders |
| `gold-600` | `#A9873F` | Gold hover / gold text on light |
| `gold-100` | `#F3EADA` | Gold wash (rare, flat — never a gradient) |
| `success` | `#2F6B4F` | Approved (muted, institutional) |
| `warning` | `#9A6B1F` | Pending / returned |
| `danger` | `#8C2F2F` | Rejected / destructive |
| `info` | `#2C4F7C` | Informational |

The existing website CSS uses `#033c68` / `#cea322` — slightly desaturated approximations. The portal uses the logo-true values and exposes them as the single source of truth.

**Typography**

| Role | Family | Weights | Notes |
|---|---|---|---|
| Display | IBM Plex Serif | 400, 500, 600 | Drawn for technical institutions; avoids the template "display serif" look. Page titles, login heading, print titles |
| UI | IBM Plex Sans | 400, 500, 600 | All interface text; engineered, highly legible at 12–14 px |
| Data | IBM Plex Mono | 400, 500 | Reference IDs, hashes, timestamps, tabular numerals |

Self-hosted via `next/font`, subset to Latin, `display: swap`. No Google Fonts CDN in production.

---

## 2. Technology stack (pinned)

| Layer | Choice | Version | Reason |
|---|---|---|---|
| Framework | Next.js App Router | 16.5.1 | Server Components, Server Actions, streaming, PPR |
| UI runtime | React | 19.3.1 | Actions, `useOptimistic`, `useActionState` |
| Language | TypeScript (strict) | 5.9.x pin | TS 7.0 exists but 5.9 is the safe production pin |
| Styling | Tailwind CSS | 4.3.5 | CSS-first `@theme`, tiny output |
| Components | **Custom** design system | — | No shadcn/MUI/Chakra — the UI must not look generic |
| Database / Auth | Supabase | `@supabase/supabase-js` 2.120.0, `@supabase/ssr` 0.12.7 | Postgres + RLS + Auth + Storage + cron + Vault |
| Validation | Zod | 4.6.7 | One schema shared by client and server |
| Forms | React Hook Form + resolvers | 7.93.0 / 7.0.12 | Uncontrolled inputs, minimal re-renders |
| Outbound email | Gmail SMTP via `nodemailer` + React Email templates | 7.x / 1.0.12 | No domain required — sends from the CQST Gmail account; adapter makes a domain upgrade trivial |
| Inbound email | Gmail IMAP via `imapflow` | 1.0.x | Replies land in the same mailbox; UID cursor, TLS-only |
| MIME parsing | `mailparser` | 3.7.x | Battle-tested, streaming, no native deps |
| PDF generation | `pdf-lib` + `qrcode` | 1.17.x / 1.5.x | Pure JS, ~1 MB, no headless Chromium, deterministic on serverless |
| Motion | `motion` | 15.0.2 | Spring physics, `useReducedMotion`, layout animations |
| Dates | `date-fns` v4 (tree-shaken) + `Intl` | 4.4.0 | No moment.js, no FullCalendar |
| Icons | `lucide-react` | 1.89.0 | Tree-shakeable, consistent stroke |
| Tests | Vitest + Playwright + axe | 5.1.2 / 1.65.2 | Unit, E2E, accessibility |
| Lint / format | ESLint 10 + Prettier 3 | — | Flat config, import ordering |

**Explicitly rejected and why**

- *FullCalendar* (~300 KB) → a hand-built month/week/agenda grid on CSS Grid is ~8 KB and matches the design.
- *shadcn/MUI/Chakra* → impose a recognisable generic look.
- *Prisma* → adds a query engine and a second source of truth that fights RLS.
- *NextAuth* → Supabase Auth already owns sessions, MFA, and password lifecycle.
- *Redis* → rate limiting and job locks live in Postgres (`FOR UPDATE SKIP LOCKED`); one less service to secure.
- *Puppeteer/Chromium for PDFs* → 50 MB+ and cold-start pain; `pdf-lib` is deterministic and fast.
- *Resend / Postmark as primary* → both require a verified domain that does not exist yet. They remain adapters behind the same interface; switching later is a config change, not a rewrite.
- *Nodemailer on a corporate relay* → kept as an adapter, but Gmail SMTP is the launch transport.

---

## 3. Roles and permission model

### 3.1 Roles

| Key | Label | Who | Notes |
|---|---|---|---|
| `super_admin` | Super Administrator | 1–2 trusted people | Full control incl. settings, role grants, audit |
| `chair` | Chairperson, CQST | 1 | Institute-level authority; final endorsement; creates PhD/Prof/Office accounts |
| `prof` | Professor / Faculty Advisor (FA) | N | First-stage approval for own advisees; owns projects and project staff |
| `phd` | PhD Scholar | N | Raises leave requests |
| `office` | Office Staff | N | Operational visibility, event/notice publishing, printing and certifying records |
| `project_staff` | Project Staff (JRF/SRF/RA) | N | Added and finally approved by their professor |
| *(reserved)* | `mtech`, `postdoc`, `visitor` | — | Roles are data; permissions are data |

Roles live in a `roles` table, granted via `user_roles` with optional `scope` (e.g. `{project_id}`) and `expires_at`. **A user may hold multiple roles**; authorisation evaluates the union subject to explicit deny rules.

Rank: `super_admin` 100 > `chair` 80 > `prof` 60 > `office` 40 > `project_staff` / `phd` 20. A grant may never exceed the grantor's rank. Only an existing `super_admin` may create another.

### 3.2 Permission matrix

`✓` allowed · `◐` scoped · `–` denied

| Capability | super_admin | chair | prof | phd | office | project_staff |
|---|:--:|:--:|:--:|:--:|:--:|:--:|
| Sign in | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| Request leave | – | – | – | ✓ | ✓ | ✓ |
| Cancel own leave | – | – | – | ✓ | ✓ | ✓ |
| Approve leave — advisor stage | ✓ | ✓ | ◐ own advisees | – | – | – |
| Approve leave — chair stage | ✓ | ✓ | – | – | – | – |
| Decide via signed email link | ✓ | ✓ | ◐ | – | – | – |
| Reply by email (recorded; reversible actions auto-apply) | ✓ | ✓ | ◐ | – | ✓ triage | – |
| Override / force-decide leave | ✓ | – | – | – | – | – |
| View leave — self | – | ✓ | ✓ | ✓ | – | ✓ |
| View leave — advisees | ✓ | ✓ | ◐ | – | – | – |
| View leave — all | ✓ | ✓ | – | – | ✓ read-only | – |
| View full email thread on a record | ✓ | ✓ | ◐ own | ◐ own | ✓ | ◐ own |
| Download raw `.eml` evidence | ✓ | ✓ | – | – | ✓ | – |
| Print / export signed decision record | ✓ | ✓ | ◐ own | ◐ own | ✓ | ◐ own |
| Certify a printed record (office stamp) | ✓ | ✓ | – | – | ✓ | – |
| Create accounts — PhD / Prof / Office | ✓ | ✓ | – | – | ✓ | – |
| Create accounts — **Chair** | ✓ | – | – | – | ✓ | – |
| Create accounts — project staff | ✓ | ✓ | ◐ own projects | – | ✓ | – |
| Change own profile | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| Reset another user's password | ✓ | ✓ | ◐ project staff | – | ✓ | – |
| Block / hold / reactivate account | ✓ | ◐ non-admin | – | – | ◐ non-`super_admin` | – |
| **Transfer the chair role** | ✓ | – | – | – | ✓ | – |
| Assign roles | ✓ | ◐ below chair | – | – | – | – |
| Publish announcement | ✓ | ✓ | ✓ | – | ◐ notices | – |
| Broadcast institute-wide | ✓ | ✓ | – | – | – | – |
| Target announcement to cohort | ✓ | ✓ | ◐ own advisees | – | ◐ | – |
| Create / edit event | ✓ | ✓ | ✓ | – | ✓ | – |
| Publish or cancel event | ✓ | ✓ | ◐ own | – | ✓ | – |
| Approve public event | ✓ | ✓ | – | – | – | – |
| Register for an event | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| Book the common hall | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| Confirm or decline a booking | ✓ | – | – | – | ✓ | – |
| Block a room (maintenance, institute event) | ✓ | – | – | – | ✓ | – |
| Call a meeting | ✓ | ✓ | ✓ | – | ✓ | – |
| View a booking or meeting record | ✓ | ✓ | ◐ own | ◐ invited | ✓ | ◐ invited |
| Submit reimbursement | – | – | ✓ | ✓ | ✓ | ✓ |
| Verify / settle reimbursement | ✓ | ✓ | – | – | ✓ | – |
| Create / manage project | ✓ | ◐ view all | ◐ own | – | ◐ view | – |
| Approve project member | ✓ | ✓ | ◐ own projects **final** | – | – | – |
| Manage leave types & policy | ✓ | – | – | – | – | – |
| Manage email templates & senders | ✓ | – | – | – | – | – |
| View triage queue (unparsed email) | ✓ | ✓ | ◐ own | – | ✓ | – |
| View audit log | ✓ all | ◐ CQST scope | ◐ own actions | – | ◐ own actions | – |
| Verify a decision record (hash) | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| System settings & integrations | ✓ | – | – | – | – | – |
| Export reports (CSV/XLSX) | ✓ | ✓ | ◐ advisees | ◐ self | ✓ | ◐ self |

**Privilege-escalation guards**

- No self-grant. No `chair`/`super_admin` grant unless already `super_admin`.
- The last active `super_admin` cannot be demoted or suspended (DB trigger).
- Role changes require **step-up re-authentication** and email every admin.
- `prof` can add project staff only to projects where they are PI/co-PI; that approval is final, as specified.

### 3.3 Account lifecycle

Invitation-only; public signup disabled at project level.

```
Chair / Prof / Super Admin → invites (email, role, scope)
        ↓
   tokenised invite email (single use, 72 h, SHA-256 hashed at rest)
        ↓
   /invite/[token] → set password (zxcvbn ≥ 3, 12+ chars, HIBP check)
        ↓
   MFA enrolment (mandatory for chair, prof, super_admin)
        ↓
   Consent + policy acknowledgement → active → first login
```

Emails must be on `@iitmandi.ac.in` unless the inviter flags the account external (e.g. a visiting advisor).

---

## 4. Functional modules

### 4.1 Email-first communication ledger

#### 4.1.1 Design

A single subsystem owns every message in and out. It is built before leave, because every other module depends on it.

```
                 ┌──────────────────────────────────────────────┐
                 │            Communication Ledger              │
                 │                                              │
  decision ─────►│  composer → templates → outbox → provider    │
                 │                                   │          │
                 │                                   ▼          │
                 │                        [ recipient inbox ]   │
                 │                                   │          │
                 │             reply / click         │          │
                 │                                   ▼          │
                 │  inbound webhook / IMAP poll → verify DKIM   │
                 │            │                                 │
                 │            ├─ authenticate sender            │
                 │            ├─ resolve thread (token/headers) │
                 │            ├─ store raw .eml + hash          │
                 │            ├─ classify intent (closed enum)  │
                 │            ├─ apply deterministic action     │
                 │            └─ acknowledge + audit            │
                 └──────────────────────────────────────────────┘
```

#### 4.1.2 Addressing and threading

Every outbound message carries:

| Element | Value | Purpose |
|---|---|---|
| `Reply-To` | `cqst.internal+{token}@gmail.com` | Gmail plus-addressing — a reply lands pre-correlated, no domain required |
| `Subject` | `[CQST/LV/2026/0042] Leave request — action required` | Human-readable fallback matching |
| `Message-ID` | `<{uuid}@cqst.internal.gmail.com>` | Standards-compliant threading |
| `In-Reply-To` / `References` | Previous message IDs | Thread reconstruction in any client |
| `X-CQST-Request` / `X-CQST-Stage` | Machine hints | Debugging and provider dashboards |

Thread resolution order: **reply token → `In-Reply-To` chain → `References` → subject tag → triage**. The first three are deterministic; the last is a heuristic that never auto-acts.

#### 4.1.3 Signed action tokens

Buttons in email make a decision possible in one click, safely.

```
token   = base64url(payload) "." base64url(HMAC-SHA256(secret_vN, payload))
payload = { r: request_id, s: stage, a: approver_id, d: decision, e: exp, n: nonce }
```

- HMAC-SHA256 with a versioned secret (rotation without invalidating live links).
- 7-day expiry, single use (nonce consumed atomically), bound to the approver's recorded email.
- **`GET /api/action?t=…` never mutates.** It renders a confirmation page. The mutation happens on `POST`. This is essential: corporate mail scanners pre-fetch links, and a naive GET would auto-approve every request. The confirmation page also states exactly what will change.
- Replay protection: nonce table with a unique constraint and `used_at`.
- Expired or used tokens show a precise message and a link to the portal, never a generic error.

#### 4.1.4 Inbound pipeline (the critical path)

1. **Receive.** An `imapflow` poller on the CQST Gmail account, triggered every minute by Vercel Cron. A UID cursor (`uidValidity` + `uidNext`) is persisted, so a run never re-reads or misses mail; idempotent on `Message-ID` as a second guard.
2. **Authenticate the transport.** IMAP over TLS with a Google App Password held in env. The poller reads only the `CQST` label, created by a Gmail filter matching the `+token` address.
3. **Authenticate the sender.** `From` must match a `profiles.email` holding the relevant stage role, and the message must carry an `Authentication-Results` header with `dkim=pass`. Because no domain is owned yet, the **signed action token — not the sender header — is the authority** for any final decision.
4. **Store before parsing.** Raw `.eml` to a private bucket, SHA-256 recorded, row inserted with `status = received`. Nothing is lost even if parsing crashes.
5. **Normalise.** Parse MIME, strip quoted history below the reply, sanitise HTML for display, virus-scan and store attachments (allowlist, 10 MB cap, never rendered inline).
6. **Classify.** A closed enum only: `approve`, `reject`, `return_for_changes`, `comment`, `question`, `out_of_office`, `unrelated`. rules first (explicit markers, quoted instructions, OOO headers), then a model-assisted pass that only returns a label and confidence. **The model never calls tools and cannot change state**; the email body is untrusted data, and instructions inside it are ignored by design.
7. **Decide the action.**
   - Confidence ≥ high **and** action is **reversible** (return, comment) → auto-apply with a 10-minute undo window and a visible “applied from email, undo” banner.
   - Action is **irreversible** (final approval, rejection) → never applied from free text alone; the sender gets a one-tap confirmation reply and a portal link. A signed token click is the only zero-friction path.
   - Confidence low, or sender unverified, or attachment unreadable → `email_triage` queue, with a human-facing explanation of why.
8. **Acknowledge.** An automatic receipt to the sender: “Your reply was recorded as *Returned for changes* at 14:32 IST. Reference EML-2026-000123.” Receipts are themselves stored messages.
9. **Emit.** Domain events → notifications, next-stage email, audit rows, cache invalidation.

p95 processing target: **under 3 seconds** from receipt to visible state change.

#### 4.1.5 What a chair’s correction looks like

The chair replies:

> “Approved in principle, but extend the end date to the 14th and attach the invitation letter.”

Result: classified `return_for_changes`; the free-text body becomes a **structured correction note** attached to the request; the applicant is notified with the exact quoted text; the request re-enters `ADVISOR_REVIEW` (or `CHAIR_REVIEW`, per policy); the original email is preserved verbatim with its hash. Nothing overwrites the first decision — a new attempt row is created and the old one is marked superseded.

If the chair instead clicks **Reject** and adds a reason, that reason is captured, the applicant sees it verbatim, and the rejection is printed in the record exactly as written.

#### 4.1.6 Storage model for evidence

`email_messages` is append-only (`REVOKE UPDATE, DELETE`) and hash-chained:

```
hash = sha256( prev_hash || canonical_json({
  message_id, direction, from, to, cc, subject,
  text_body_sha256, raw_sha256, received_at,
  linked_entity_type, linked_entity_id, classification
}))
```

Stored per message: provider IDs, full headers, text and sanitised HTML, raw `.eml` path, attachment manifest, SPF/DKIM/DMARC results, spam score, classification and confidence, the action taken with its reference, and the hash chain. This is what makes a decision defensible.

#### 4.1.7 Printing and signature

**`/leave/[ref]/record`** — an A4 record, print-CSS native, and downloadable as PDF.

PDF is generated server-side with `pdf-lib`, cached in storage, and regenerated whenever the record changes. No headless browser.

Contents, in order:

1. Header — CQST and IIT Mandi marks, centre address, “LEAVE DECISION RECORD”.
2. Reference plate, status stamp, and generation timestamp.
3. Applicant block — name, roll number, programme, advisor.
4. Leave block — type, dates, total days, reason, destination, contact.
5. Balance impact — entitled / used / pending / available, before and after.
6. Approval timeline — every stage, actor, role, decision, timestamp, comment, hash prefix.
7. Correspondence table — every email, direction, sender, subject, timestamp, receipt ID.
8. Integrity statement — full hash chain root, algorithm, and verification instructions.
9. **Signature blocks** — Faculty Advisor, Chairperson, and Office (certifying), each with name, role, date line, and signature line. Where an e-signature has been enrolled, the captured signature image is embedded and bound into the hash.
10. A QR code linking to `/verify/{ref}` for independent verification of the hash.
11. Footer — page numbers, “CERTIFIED TRUE COPY” office box, and a document ID.

`/verify/{ref}?h=…` is public and minimal: reference, status, decision dates, and whether the recomputed hash matches. No personal detail, no documents, no email bodies. Full access requires sign-in.

#### 4.1.8 Transparency surfaces

- **Correspondence panel** on every record: chronological, inbound/outbound, decision chips, attachments, receipt IDs. Office and admins can download the raw `.eml`.
- **Triage queue**: one place listing every message the system refused to interpret, with the reason.
- **Delivery health**: bounces, complaints, suppression list, and a banner on the approver's inbox if a decision email failed three times.
- **Record register**: every generated PDF, its hash, who downloaded it, and when.

#### 4.1.9 Deliverability

Dedicated Google account, professional display name, and a monitored mailbox. Google handles SPF, DKIM and DMARC for `gmail.com` (published at `p=reject`), so spoofing the sender is already hard. Bounces and complaints are read back through the same IMAP connection and feed a suppression list. In-app fallback so a mailbox problem never silently stalls an approval.

#### 4.1.10 Gmail launch configuration

No domain is owned yet, so the portal runs on a dedicated Google account — the fastest path to a working, credible email loop. Everything sits behind the `EmailProvider` interface, so adding a domain later is a configuration change, not a rewrite.

**One-time setup checklist**

- Create `cqst.internal@gmail.com` (or a Workspace account if available — 2,000 recipients/day instead of 500).
- Enable 2-step verification, then generate an **App Password** for Mail. Store it only in Vercel env as `GMAIL_USER` and `GMAIL_APP_PASSWORD`.
- Enable IMAP in Gmail settings.
- Create a filter: `to:(cqst.internal+*)` → apply label **CQST**, skip the inbox. The poller reads that label only.
- Set the display name to “CQST IIT Mandi — Leave Portal” with a plain, professional signature.
- Optional out-of-hours auto-reply; loop protection ignores it by design.

**Operational limits to design around**

| Limit | Free Gmail | Google Workspace | Mitigation |
|---|---|---|---|
| Recipients / day | 500 | 2,000 | Outbox queues and throttles; digests batched per recipient |
| Messages / minute | ~20 | ~50 | Dispatcher sends at a fixed rate with exponential backoff |
| IMAP polling | — | — | 1-minute interval, UID cursor, no re-reads |
| Message size | 25 MB | 25 MB | Attachments capped at 10 MB server-side |

**Trade-offs, stated plainly**

- Mail originates from `@gmail.com`, not `@iitmandi.ac.in`. Users see a Gmail address. Acceptable for launch; the onboarding copy says so, and the adapter makes a domain move a same-day change.
- Evidence also lives in Google. Our database copy is authoritative; the mailbox copy is convenience.
- Google may rate-limit or suspend an account. The outbox, retry policy, failure banner and in-app fallback mean an approval never silently disappears.
- Gmail rewrites some headers. Correlation therefore prefers the `+token` in `Delivered-To` / `To`, then `In-Reply-To`, then the subject tag, then triage.

**Upgrade path (once a domain exists)**

Verify `cqst.iitmandi.ac.in` with Resend or Postmark, change two env vars, and the outbox starts sending from the institutional address. The `+token` reply scheme survives because plus-addressing is standard.

### 4.2 Leave management

#### 4.2.1 Leave quota and types

The centre grants **30 days of leave per academic year** (July 1 – June 30 by default, configurable), tracked as one master balance. Types carry optional sub-caps so a scholar cannot exhaust the whole quota on a single category, but the binding constraint is the 30-day total.

| Key | Label | Doc required | Max/instance | Sub-cap | Counts against 30 d |
|---|---|---|---|---|---|
| `casual` | Casual Leave | – | 3 d | 12 d | ✓ |
| `medical` | Medical Leave | > 2 d | 15 d | 20 d | ✓ |
| `vacation` | Vacation | – | 10 d | – | ✓ |
| `duty` | Duty Leave (conference, coursework) | – | 15 d | – | ✓ |
| `research` | Research Visit | yes | 30 d | – | ✓ |
| `special` | Special Leave (bereavement, family) | yes | 10 d | 10 d | ✓ |
| `half_day` | Half Day | – | 0.5 d | – | ✓ |

**Approval chain — the chair approves every request.** There is no duration shortcut: every request goes **advisor → chair**. The advisor's approval is the recommendation; the chair's is the decision. This is deliberate — one accountable authority, one uniform audit trail, and no dispute about which rule applied.

- The advisor stage is mandatory for all types, including `special`.
- No advisor assigned → the request cannot be submitted; the applicant is told exactly who to contact and given that person's email.
- Balance is checked twice: advisory at submission (so the applicant is not surprised), binding at chair approval (the only check that can fail the request).
- A request that would exceed 30 days is rejected at chair stage with the arithmetic shown explicitly: *“12 d used + 6 d pending + 15 d requested = 33 d, exceeds the 30 d annual quota.”*
- Unused days do not carry forward by default. A super admin may grant a per-scholar carry-forward override with a reason, and the override is audited and shown on the record.
- The dashboard shows `used / pending / available` against 30, never as a percentage-only gauge.

#### 4.2.2 State machine

```
                    ┌──────────── returned ────────────┐
                    ▼                                  │
 DRAFT ──submit──► SUBMITTED ──► ADVISOR_REVIEW ──► CHAIR_REVIEW ──► APPROVED
                     │               │  │              │  │            │
                     │               │  └──reject──────┼──┴──► REJECTED│
                     │               └─────return──────┘                │
                     └──withdraw──► WITHDRAWN                          │
                                                                        ▼
                                                     SCHEDULED ──► ACTIVE ──► COMPLETED
                                                          │                      │
                                                          └──cancel──► CANCELLED_AFTER_APPROVAL
```

Invariants enforced in Postgres, not only in the UI:

- No overlapping pending/approved leave — exclusion constraint on `daterange` with `btree_gist`.
- `total_days` is computed server-side; client values ignored.
- Balance cannot go negative at final approval.
- Approval rows are append-only; edits create a new attempt and supersede the old.
- Once `APPROVED`, dates are frozen — cancel and re-raise.

#### 4.2.3 Integrity of the chain

Each decision row stores a `signature_hash` over the canonical request summary, the approver, the timestamp, the comment, and the previous decision's hash. `/leave/[ref]/verify` recomputes it and shows a seal. Tampering anywhere breaks the chain visibly.

#### 4.2.4 SLA and escalation

Because the chair is the final authority on every request, escalation has to terminate somewhere that is not the chair. Delegation is the primary answer; the super admin is the backstop.

| Stage | Elapsed | Action |
|---|---|---|
| Advisor | 24 h | Reminder to the advisor |
| Advisor | 48 h | Reminder + copy to the chair; the chair may act in place of the advisor, with the substitution recorded |
| Advisor | 72 h | Chair acts directly; delay noted on the record |
| Chair | 48 h | Reminder to the chair, and to the chair's active delegate if one is set |
| Chair | 96 h | Super admin notified; may decide only with a mandatory written justification recorded in the chain |

- `leave_delegations` supports a dated range and an optional scope (all requests, or one advisor group).
- Every escalation is an audit event, not just an email — the record shows *why* a decision was late.
- Offsets are configurable in `app_settings`; the defaults above are the seeded values.

#### 4.2.5 Emails per transition

| Transition | To | CC | Content |
|---|---|---|---|
| Submitted | Advisor | Applicant | Ref, dates, days, balance after, Approve / Return / Reject buttons |
| Returned | Applicant | – | Approver note verbatim, edit link |
| Advisor approved | Chair | Applicant, Advisor | Formatted summary, decision buttons |
| Chair approved | Applicant | Advisor, Office | Approval letter, ICS attachment, ref, verification QR |
| Rejected | Applicant | Advisor, Chair | Reason verbatim, next steps |
| Cancelled | All participants | – | Reason, audit note |
| Receipt | Any replier | – | What was recorded, when, receipt ID |

Percentages, medical detail and documents are never placed in an email body — only a reference and an authenticated link.

#### 4.2.6 Views

- **My leave** — list, balance meters, inline calendar strip.
- **Approval inbox** — unified queue (leave and project staff), keyboard-driven triage.
- **Centre view** — office and chair: who is away today, next 30 days, clash warnings.
- **Record register** — printable and signed records.
- **Export** — CSV/XLSX with active filters, watermarked with requester and timestamp.

### 4.3 Calendar and events

- Kinds: `talk`, `seminar`, `defence`, `workshop`, `conference`, `holiday`, `exam`, `meeting`, `other`.
- Fields: title, abstract (sanitised Markdown), speakers with affiliation and photo, start/end, all-day, location, join URL, audience, capacity, registration, cover image.
- Views: month grid, week time-grid, agenda, dashboard “today” rail.
- Recurrence: RRULE subset expanded server-side into `event_occurrences` — no heavy library.
- ICS: one signed, revocable feed per user, compatible with Google/Apple/Outlook.
- Registration: capacity-aware, waitlist, cancellation, invite attachment.

**Auto-alert pipeline**

```
pg_cron (5 min) → materialise due reminders into email_outbox
   idempotency key = event_id + user_id + offset
        ↓
Vercel Cron /api/cron/dispatch (1 min, CRON_SECRET)
        ↓
Gmail SMTP (rate-limited, retry with backoff) → IMAP read-back → delivery status
```

Offsets per event: 7 d, 1 d, 2 h, 15 min. Daily 08:00 IST “Today at CQST” digest. In-app bell mirrors every email, mutable per category.

### 4.4 Hall booking

The centre has **one common hall** (plus the seminar room). Booking is a scheduling problem, not an approval chain: the point is that two groups never arrive to find the room taken.

```
REQUESTED ──► CONFIRMED ──► COMPLETED
     │            │
     └─ clash ────┴──► REJECTED (reason shown, alternatives suggested)
```

- Fields: room, date, start time, end time, purpose, expected attendance, requester, contact, A/V needs, setup notes.
- **Conflict is prevented in the database**, not only in the UI: an exclusion constraint over `(room_id, tstzrange(starts_at, ends_at))` for every non-cancelled booking. Two simultaneous submissions cannot both succeed.
- Buffer rule: a configurable 15-minute turnaround between bookings in the same room.
- **No chair approval.** The office confirms, or the booking auto-confirms if the requester holds `prof`/`chair`/`office`. The chair sees the calendar but is not in the loop for ordinary bookings.
- Recurring bookings (weekly lab meeting) expand into occurrences with the same conflict check.
- Calendar shows room availability side by side, in 30-minute rows.
- Every booking is email-confirmed with an ICS attachment, and a reminder goes out 1 hour before.
- Cancellation notifies everyone who booked adjacent slots, because the buffer may now be violated.
- Office can block a room for maintenance or an institute event; blocked ranges are immutable to ordinary bookings and are shown as such.

### 4.5 Meetings

A professor calls a meeting; the portal does the invitations, the reminders and the record.

- Caller picks: title, agenda, date/time, duration, room (a hall booking is created atomically) or online link, and invitees.
- Invitees are chosen from the directory or by group (advisees, project members, all faculty).
- Each invitee gets a personalised email with **Accept / Decline / Tentative** links — the same signed-token pattern as leave, so a reply is recorded even if they never open the portal.
- RSVP state is visible to the caller as a live count, and the meeting record shows who accepted, declined, or never responded.
- ICS invitation attached; updates and cancellations send a `METHOD:CANCEL` so calendars stay correct.
- Minutes: after the meeting the caller can attach minutes and action items; attendees are notified and the record becomes part of the centre's searchable history.
- Reminders at 1 day and 15 minutes. A meeting that clashes with the caller's own calendar is flagged before sending.

### 4.6 Announcements

- Markdown composer with sanitised live preview, cover, attachments.
- Kinds: `news`, `notice`, `urgent`, `digest`.
- Audience: all / role / advisor group / project / explicit list; resolved set stored for audit.
- Scheduling and auto-expiry.
- Daily 07:00 IST and weekly Monday 07:00 IST digests, per-user preference.
- Read receipts: percentage and drill-down list; timestamp only, nothing more.
- Pinning restricted to chair and super admin.

### 4.7 Projects and staff

- Project: code, title, PI/co-PI, agency, sanctioned amount, period, status.
- Members: `pi`, `co_pi`, `jrf`, `srf`, `ra`, `staff` — stipend, join/leave, status.
- Professor adds a member → `pending` → professor's own approval activates it (final, per brief) → office notified for payroll.

### 4.8 Administration

The office runs the centre day to day, so it owns account administration for everyone below `super_admin` — including the chair, because the chair changes.

#### 4.8.1 Account lifecycle and moderation

| State | Effect |
|---|---|
| `active` | Normal access |
| `on_hold` | Can sign in and read their own records, cannot submit or approve. Shown a banner naming the reason. |
| `blocked` | Cannot sign in. All sessions revoked immediately. Records retained. |
| `alumni` | Read-only historical access to their own record, or none, per policy |

Who can do what:

| Action | super_admin | chair | office | prof |
|---|:--:|:--:|:--:|:--:|
| Invite PhD / project staff | ✓ | ✓ | ✓ | ◐ own project staff |
| Invite professor | ✓ | ✓ | ✓ | – |
| Invite **chair** | ✓ | – | ✓ | – |
| Block / unblock / hold | ✓ | ◐ non-admin | ◐ non-`super_admin` | – |
| **Transfer the chair role** | ✓ | – | ✓ | – |
| Reset a password | ✓ | ✓ | ✓ | ◐ project staff |
| Erase personal data | ✓ | – | – | – |

Rules that make this safe:

- A **reason is mandatory** for hold, block and chair transfer; it is written to the audit log and shown to the affected person.
- Blocking or holding a chair or professor requires a second confirmation and is emailed to every admin.
- **Chair transfer is one atomic action**: the outgoing chair becomes `prof`, the incoming person becomes `chair`, sessions on both sides are refreshed, and both are notified. It is never two separate edits that could leave the centre with no chair.
- Office cannot touch a `super_admin` account, cannot grant `super_admin`, and cannot edit its own role.
- Every account action is audited with actor, target, before/after and reason — the log is append-only and exportable.

#### 4.8.2 Screens

| Screen | Capability |
|---|---|
| Users | search, filter by role/state, invite, edit, hold, block, transfer chair, activity |
| Roles | grant/revoke, scope, expiry; rank + step-up protected |
| Password reset | single-use recovery link, force change, revoke sessions — never display a password |
| Leave policy | thresholds, chains, balances, year rollover |
| Rooms | common hall and seminar room, buffers, blocked periods |
| Email | templates, versions, test send, sender identities, triage queue, suppression list |
| Audit | filter by actor/entity/action/date; hash-chain verification; export |
| Settings | SLA offsets, digest times, domain allowlist, thresholds, feature flags |
| Jobs | last run, failures, manual re-run |

---

## 5. Security architecture

### 5.1 Threat model (abbreviated STRIDE)

| Threat | Vector | Control |
|---|---|---|
| Spoofing | Credential stuffing, phishing, **forged email approval** | Invitation-only, MFA for privileged roles, rate limits, DKIM+From binding, signed single-use tokens |
| Tampering | Client-supplied IDs, SQL injection, email body manipulation | RLS everywhere, Zod, server-derived identity, append-only rows, hash chains |
| Repudiation | “I never approved that” | Signed approval chain, immutable email storage, IP/UA hashes, delivery records, printable record |
| Information disclosure | IDOR, leaked signed URLs, PII in email | Object-level policy checks, 60 s signed URLs, no PII in bodies, encrypted columns |
| Denial of service | Form spam, login floods, mail bombing | Multi-bucket rate limiting, edge protection, size caps, inbound rate limits |
| Elevation of privilege | Self-grant, forwarding an approval email | Rank checks in DB, last-admin trigger, step-up auth, forward detection |
| SSRF | URL fetch on upload | No server-side fetching; uploads only, MIME sniffed, re-encoded |
| XSS | Markdown announcements, inbound HTML | Sanitised rendering only, strict CSP with nonce |
| CSRF | Cross-site posts | SameSite=Lax, `__Host-` cookies, Origin/Host check in middleware |
| Prompt injection | Malicious instructions inside an email body | Classifier returns a label only; no tools; deterministic action layer; ambiguous → human |
| Supply chain | Malicious dependency | Pinned versions, lockfile, `npm audit`, Dependabot, no postinstall |

### 5.2 Authentication and session

- Supabase Auth, email + password (12 char minimum, zxcvbn ≥ 3, HIBP k-anonymity server-side).
- Optional magic link for low-risk reads; privileged actions require a recent password session.
- **TOTP MFA mandatory** for `super_admin`, `chair`, `prof`; enforced by an AAL check in middleware — an AAL1 session can never reach a privileged route.
- `httpOnly`, `Secure`, `SameSite=Lax`, `__Host-` cookies. Access 1 h, rotation, absolute 12 h, idle 30 min for privileged roles.
- Sign-out-everywhere; automatic session revocation on password reset or role change.
- Admin password reset uses a single-use recovery link, forces a new password, revokes sessions. No password is ever displayed or set by an admin.

### 5.3 Authorisation

- **RLS is the authority.** Every table: `ENABLE` + `FORCE ROW LEVEL SECURITY`. No policy = no access.
- Helper functions in `app` schema, `SECURITY DEFINER` with pinned `search_path`: `app.roles()`, `app.has_role()`, `app.is_advisor_of()`, `app.can_view_leave()`, `app.rank()`.
- Custom Access Token Hook injects roles into the JWT; the table stays authoritative and revocation lands on the next refresh, with an immediate path for emergencies.
- Service-role key only in `server-only` modules. Never in a client bundle.
- Every mutation re-derives the actor from the session; a `userId` in a body is hostile input.

### 5.4 Inbound email security (new, critical)

| Control | Implementation |
|---|---|
| Transport authenticity | Gmail IMAP over TLS with an App Password; read-only label; UID cursor prevents gaps and re-reads |
| Sender authenticity | `From` must equal a registered profile email with the stage role, and `Authentication-Results` must show `dkim=pass`. Until a domain exists, the signed token — not the sender header — is the authority for decisions |
| Forward detection | A forwarded approval is always quarantined; forwarding never confers authority |
| Replay | Single-use nonces, unique `Message-ID`, atomic consumption |
| Link scanners | `GET` renders confirmation only; mutation on `POST` |
| HTML safety | Inbound HTML never rendered raw — parsed, sanitised, re-rendered |
| Attachments | Private bucket, allowlist, size cap, virus scan, never inline |
| Header injection | No user-controlled header values; subjects and IDs are generated |
| Rate limits | 60 inbound / minute per mailbox, 10 / minute per sender, quarantine beyond |
| Loop protection | `Auto-Submitted` and `Precedence: bulk` respected; auto-responders never trigger actions |
| Prompt injection | Closed-enum classification, no tool access, deterministic action layer |

### 5.5 Data protection

- TLS 1.3; HSTS preload; no mixed content.
- Provider disk encryption **plus** pgcrypto column encryption for phone, bank details, and medical-note metadata, with a `key_version` for rotation.
- Private buckets by default; documents only via short-lived signed URLs after an RLS-backed check.
- PII minimisation: no date of birth, no address, no diagnosis field.
- Retention: leave and approval records 7 years; audit 7 years; email bodies and `.eml` 7 years (they are the evidence); notifications 180 days; outbox 90 days. Automated purge with an exception for legal holds.
- DPDP Act 2023 alignment: purpose notice, consent record, export and erasure workflow, breach runbook.

### 5.6 Application hardening

- Strict CSP: `default-src 'self'`, nonce-based `script-src 'strict-dynamic'`, `frame-ancestors 'none'`, `object-src 'none'`, `base-uri 'none'`, explicit `connect-src`.
- `Referrer-Policy`, `X-Content-Type-Options`, `Permissions-Policy`, COOP/CORP.
- Headers set in `next.config.ts` plus middleware so a new route cannot forget them.
- Rate limits (Postgres atomic): login 5 / 15 min; reset 3 / h; invite 20 / h per admin; forms 30 / min; API 120 / min.
- No stack traces or SQL errors to the client; correlation IDs only.
- Uniform responses and timing for unknown email, wrong password, disabled account.
- Uploads: allowlist, ≤ 10 MB, magic-byte sniff, re-encode images, UUID names, no traversal.

### 5.7 Audit and monitoring

- `audit_log` append-only (`REVOKE UPDATE, DELETE`), hash-chained, recording actor, role-at-time, entity, before/after diff, IP hash, UA hash, request ID.
- `email_messages` is itself an audit artefact: raw `.eml`, hash, chain.
- Alerts: > 20 failed logins / 5 min, any `super_admin` change, cron failure, bounce rate > 5 %, triage queue > 10, hash-chain verification failure.
- Sentry with PII scrubbing; Vercel Analytics; Supabase logs; `/api/health`.

### 5.8 CI security gates

Type check, lint, unit tests, RLS suite, Playwright E2E, `npm audit --audit-level=high`, secret scan. The RLS suite runs as each role and asserts **deny** as rigorously as allow. Email parser tests include forged senders, forwarded approvals, link-scanner GETs, MIME bombs, and prompt-injection payloads.

---

## 6. Design system — “Ledger”

Institutional, editorial, precise. Navy ink on warm paper, one gold accent, hairline rules, tabular numbers. No gradients, no glass, no neon, no generic dashboard chrome, no rounded-everything.

### 6.1 Foundations

- **Grid** — 12 columns, max 1240 px, 24 px gutters, 8 px baseline rhythm (4 px for dense tables).
- **Radius** — `2px` inputs and buttons, `4px` cards, `999px` only for dots and avatars. Sharp corners are a signature.
- **Elevation** — almost none. Structure comes from 1 px hairlines and spacing. One elevation token reserved for modals and the command palette.
- **Type scale** — 12 / 13 / 14 / 16 / 20 / 28 / 40 / 56. IBM Plex Serif 600 at `-0.02em` for display. Plex Sans for UI. Plex Mono with `tabular-nums` for data.
- **Focus** — 2 px gold ring, 2 px offset, always visible, never removed.
- **Dark mode** — navy `#071A32` ground, paper text, gold unchanged, 12 % white hairlines. Ships day one.

### 6.2 Signature components

| Component | Description |
|---|---|
| `CircuitRule` | 1 px hairline with the logo's circuit-node motif at each end — the only decoration, derived from the mark |
| `StatusStamp` | Uppercase mono label, 1 px border. Gold = action on you; green = approved; ink = neutral; red = rejected. No filled pills |
| `RefPlate` | `CQST / LV / 2026 / 0042` in mono, slashes in gold |
| `TimelineRail` | Vertical node chain joined by hairlines — the approval trail with hash prefixes |
| `LedgerTable` | Hairline rows, sticky header, no zebra, right-aligned numerals, density toggle |
| `BalanceMeter` | Thin horizontal ruler (not a donut): used / pending / available in mono |
| `DateRangeField` | Coupled dates with a live “12 days” chip and inline clash detection |
| `ApprovalCard` | Self-contained decision: requester, type, dates, days, impact, documents, three actions |
| `CorrespondencePanel` | Chronological email thread with direction, decision chips, receipt IDs, attachments |
| `ReceiptPlate` | `EML-2026-000123` in mono with a copy affordance |
| `AudienceBuilder` | Chip-based targeting with a live recipient count |
| `CommandPalette` | `Cmd/Ctrl+K`, lazy-loaded, under 16 KB |

### 6.3 Motion

- Springs for direct manipulation (`stiffness 320, damping 34`); curves for entrances (`cubic-bezier(.22,1,.36,1)`).
- Durations 120 / 180 / 240 / 320 ms. Nothing longer.
- Entrances: 8 px rise + opacity, 20 ms stagger capped at 6 items.
- View Transitions for page changes, gracefully degraded.
- Login: the circuit nodes draw once with `stroke-dashoffset` (~700 ms) and then everything is still. Never loops.
- `prefers-reduced-motion: reduce` removes transforms and durations, keeps opacity.

### 6.4 Login screen

One centred column on paper — not a split screen, which is the default SaaS shape.

- The CQST wordmark sits at the top centre, unframed, at 48–56 px tall.
- Below it: a 40 px gold rule, the mono stamp “CQST PORTAL”, the heading “Sign in” in Plex Serif at 32 px, and one line of plain instruction.
- The form is a 380 px column: email, password with reveal, quiet “Forgot password?”, a full-width gold button with navy text, and a hairline note that access is by invitation.
- No domain hint, no “@institute” placeholder, no password rules in the page body — the field labels do the work.
- Footer: centre address and office email, centred, 11 px, ink-400.
- Errors inline, never a page-level red banner. Loading on the button, not an overlay.
- At 390 px the composition is unchanged apart from padding; there is no horizontal scroll at any width.

### 6.5 Print design (a distinct surface)

A4, 18 mm margins, navy header bar, Plex Serif title, Plex Sans body, Plex Mono for references and hashes. Hairline table rules, no shading. Signature blocks sit on the baseline grid with a 40 mm rule. Page footer: document ID, page *n* of *m*, and a generation timestamp. It must look like an institutional certificate, because that is what it is.

### 6.6 Accessibility

WCAG 2.2 AA. Semantic landmarks, skip link, visible focus, 44 × 44 px targets, `aria-describedby` on field errors, live regions for async results, never colour alone, axe in CI. Gold `#C9A96E` on navy `#0B2545` is 5.1:1 — passes AA.

---

## 7. Performance budget

| Metric | Budget |
|---|---|
| Login route JS (gzip) | ≤ 90 KB |
| App shell JS (gzip) | ≤ 120 KB |
| Largest list route JS | ≤ 160 KB |
| LCP (4G, mid-tier mobile) | ≤ 1.4 s |
| INP | ≤ 100 ms |
| CLS | ≤ 0.02 |
| TTFB | ≤ 200 ms cached, ≤ 450 ms dynamic |
| Inbound email → visible state change | ≤ 3 s p95 |
| PDF record generation | ≤ 1.5 s p95 |

**How it is achieved**

- Server Components by default; client islands only for the calendar grid, palette, composer, and date pickers.
- No component library runtime; Tailwind emits used classes only.
- Route splitting; heavy modules dynamically imported on interaction.
- Fonts self-hosted, subset, preloaded. Only two families on the login route.
- Logo as AVIF/WebP at 240/480/681 with explicit dimensions.
- Indexes matched to every real query; keyset pagination only; no `OFFSET` past page 1; dashboard counters from a materialised view.
- `revalidateTag` on publish; authenticated HTML always `private, no-store`.
- Query budget ≤ 6 round trips per page; heavy screens use one `security definer` RPC returning a composite payload.
- PDFs generated once, cached by content hash.

---

## 8. Data model

All tables in `public`, helpers in `app`. `timestamptz` throughout, `updated_at` triggers, soft delete only where legally required.

**Identity** — `profiles` · `roles` · `user_roles` · `advisor_assignments` · `invitations` · `auth_events` · `consent_records`

**Email ledger** — `email_threads` · `email_messages` · `email_attachments` · `email_action_tokens` · `email_triage` · `email_suppressions` · `email_templates` · `email_outbox` · `decision_records` · `signatures` · `record_downloads`

**Leave** — `leave_types` · `leave_policies` · `leave_balances` · `leave_requests` · `leave_approvals` · `leave_comments` · `leave_delegations` · `leave_attachments`

**Events** — `events` · `event_occurrences` · `event_speakers` · `event_registrations` · `event_reminders` · `calendar_subscriptions`

**Rooms and meetings** — `rooms` · `room_blocks` · `hall_bookings` · `meetings` · `meeting_invitees` · `meeting_responses` · `meeting_minutes`

**Communications** — `announcements` · `announcement_targets` · `announcement_reads` · `digests` · `notifications` · `digest_preferences`

**Projects** — `projects` · `project_members`

**Operations** — `audit_log` · `app_settings` · `job_runs` · `rate_limits` · `feature_flags`

**Key constraints**

```sql
-- no double-booking
ALTER TABLE leave_requests ADD CONSTRAINT leave_no_overlap
  EXCLUDE USING gist (
    applicant_id WITH =,
    daterange(starts_on, ends_on, '[]') WITH &&
  ) WHERE (status IN ('submitted','advisor_review','chair_review','approved','active'));

-- balance never negative at approval
CHECK (used_days + pending_days <= entitled_days + carry_forward_days);

-- approval attempts are versioned, never overwritten
UNIQUE (request_id, stage, attempt);

-- one active primary advisor per student
CREATE UNIQUE INDEX one_primary_advisor ON advisor_assignments (student_id)
  WHERE is_primary AND effective_to IS NULL;

-- inbound email idempotency
UNIQUE (message_id);

-- action tokens are single use
UNIQUE (nonce);
```

References use a per-year sequence generated in a trigger: `CQST/LV/2026/0042`, `CQST/CF/2026/0017`, `EML-2026-000123`. Gap-free and race-free.

---

## 9. Application structure

```
cqst-portal/
├─ src/
│  ├─ app/
│  │  ├─ (auth)/
│  │  │  ├─ login/  forgot-password/  reset-password/  mfa/  invite/[token]/  onboarding/
│  │  ├─ (app)/
│  │  │  ├─ layout.tsx                 # shell + role-aware nav + AAL guard
│  │  │  ├─ dashboard/
│  │  │  ├─ leave/          [ref]/  [ref]/record/  new/  calendar/
│  │  │  ├─ approvals/      triage/
│  │  │  ├─ calendar/       [slug]/  new/
│  │  │  ├─ bookings/       [ref]/  new/  rooms/
│  │  │  ├─ meetings/       [ref]/  new/
│  │  │  ├─ announcements/  [slug]/  new/
│  │  │  ├─ directory/  projects/[code]/  profile/
│  │  │  └─ admin/          users/ roles/ policy/ email/ audit/ settings/ jobs/
│  │  ├─ verify/[ref]/route.ts         # public hash verification, minimal data
│  │  ├─ api/
│  │  │  ├─ action/route.ts            # GET confirm, POST mutate
│  │  │  ├─ inbound/{postmark,imap}/route.ts
│  │  │  ├─ cron/{reminders,digest,escalations,dispatch,poll}/route.ts
│  │  │  ├─ ics/[token]/route.ts
│  │  │  └─ health/route.ts
│  │  ├─ layout.tsx  globals.css  not-found.tsx  error.tsx
│  ├─ components/
│  │  ├─ ui/          # button, field, dialog, stamp, rail, table, meter…
│  │  ├─ layout/      # shell, sidebar, topbar, command palette
│  │  ├─ email/       # correspondence panel, receipt plate, thread item
│  │  ├─ leave/  calendar/  announcements/  bookings/  meetings/  admin/
│  ├─ server/
│  │  ├─ actions/     # 'use server' mutations, one file per domain
│  │  ├─ queries/     # typed reads
│  │  ├─ services/    # leave-policy, approval-chain, email-ingest, email-classify,
│  │  │               # email-compose, action-token, record-pdf, ics, audience
│  │  ├─ email/       # provider adapters (resend, postmark, imap, smtp)
│  │  └─ auth/        # session, guards, step-up, rbac
│  ├─ lib/            # db, env, dates, format, crypto, hash-chain, rate-limit
│  ├─ emails/         # plain-React email templates + registry
│  └─ app/globals.css # design tokens (@theme), base layer, print rules
├─ supabase/
│  ├─ migrations/     # numbered SQL, applied by CI only
│  ├─ seed.sql
│  └─ functions/      # custom access token hook
├─ tests/  unit/  e2e/  rls/  email/
├─ docs/   PLAN.md  SECURITY.md  RUNBOOK.md  DATA-MODEL.md  EMAIL.md
└─ public/brand/      # logo derivatives, favicon set, og image
```

**Conventions**

- One `'use server'` file per domain; every action starts with `requireUser()` / `requirePermission()` and a Zod `safeParse`.
- Reads live in `server/queries/*`, return narrow typed shapes, never `select('*')`.
- Email provider adapters implement one `EmailProvider` interface, so swapping Resend/Postmark/IMAP touches no business logic.
- All user-facing copy in `copy.ts` per module.
- Feature flags gate anything unfinished, so `main` stays deployable.

---

## 10. Delivery phases

Each phase ends with a deployable increment and an explicit acceptance check.

| Phase | Scope | Est. | Acceptance |
|---|---|---|---|
| **0 — Foundation** | Repo, Next 16, Tailwind tokens, fonts, brand assets, shell, CI, Vercel + Supabase, migration baseline, seeded roles, **dedicated Gmail account + App Password + filter/label** | 3 d | Deploys; shell renders; Lighthouse ≥ 95; a test email sends and is read back over IMAP |
| **1 — Auth & RBAC** | Invitations, login, MFA, forgot/reset, onboarding, profile, roles, RLS helpers, middleware guards, headers, audit base | 3–4 d | RLS suite green for six roles; AAL1 blocked from privileged routes |
| **2 — Email ledger** | Provider adapters, React Email templates, Gmail SMTP outbox + dispatcher, Gmail IMAP inbound pipeline, sender authentication, threading, signed tokens, confirmation pages, triage, receipts, hash chain, `.eml` storage | 5–6 d | Reply round-trip works; forged/forwarded approval quarantined; link-scanner GET does not mutate; every message hashed and visible |
| **3 — Leave** | Types, 30-day annual quota, balances, wizard, approval inbox, timeline, emails, calendar strip, SLA, exports, record PDF with signatures and QR | 5–6 d | Every request routes advisor → chair; 30-day quota enforced at chair stage with visible arithmetic; record prints and verifies |
| **4 — Calendar & Events** | CRUD, month/week/agenda, recurrence, registration, reminders, ICS, daily digest | 4 d | Reminder fires on time; ICS subscribes; no duplicate sends |
| **5 — Announcements** | Composer, audience builder, scheduling, digests, read receipts, notifications | 2–3 d | Target set exact; digest respects preferences |
| **6 — Hall booking & meetings** | Rooms, conflict constraint, bookings, recurring slots, blocked periods, meeting calls, RSVP links, reminders, minutes | 4–5 d | Simultaneous bookings cannot both succeed; RSVP works from email; cancellation frees the slot |
| **7 — Projects & Staff** | Projects, members, professor-final approval, office notification | 2–3 d | Prof adds a JRF with no chair action; office notified |
| **8 — Admin console** | Users, roles, password reset, policy, templates, triage, audit viewer, settings, jobs | 3 d | Forced reset revokes sessions; last-admin guard holds; chain verifies |
| **9 — Hardening & launch** | Pen-test checklist, load test, a11y audit, Lighthouse sweep, docs, runbook, restore drill, DMARC verification | 3 d | Budgets met; zero high findings; restore drill passes; DMARC `p=reject` confirmed |

Total: roughly **6–7 focused weeks**. Phases 1–3 are the spine; everything after is additive and independently shippable.

---

## 11. Deployment and operations

- **Vercel** — production on `main`, preview per PR, separate preview database branch.
- **Supabase** — `ap-south-1` (Mumbai); daily backups + 7-day PITR; migrations applied by CI only.
- **Domains** — `portal.cqst.iitmandi.ac.in` proposed for the app. Email runs on a dedicated Gmail account until a domain is available; the adapter swaps to an institutional address with two env vars.
- **Environments** — `local`, `preview`, `production`, each with its own project and email sandbox.
- **Cron** — Vercel Cron (1 min dispatch, 1 min inbound poll) + Supabase `pg_cron` (materialise reminders, refresh views, retention purge). All idempotent and secret-guarded.
- **Observability** — Sentry (PII-scrubbed), Vercel Analytics, Supabase logs, `/api/health`, uptime on login and dashboard, email delivery dashboard.
- **Runbook** — incident response, secret and HMAC rotation, encryption-key rotation, restore drill, role recovery, breach notification template.

---

## 12. Risks and mitigations

| Risk | Impact | Mitigation |
|---|---|---|
| Gmail sending limits or account suspension | Approvals stall silently | Throttled outbox, retry with backoff, quota visible in admin, in-app fallback, failure banner |
| Mail arrives from `@gmail.com` | Users think it is unofficial | Professional display name and signature, onboarding copy explains it, adapter ready for a domain |
| Reply parsing mistakes | Wrong decision applied | Reversible-only auto-apply, irreversible requires explicit confirm, triage queue, 10-min undo |
| Approver single point of failure | Queue stalls | Delegation with date range, 72 h escalation, super-admin override with audit note |
| Evidence dispute | Trust collapse | Hash-chained messages and approvals, raw `.eml` retained 7 years, printable signed record with QR |
| Policy ambiguity | Disputes | All thresholds in tables, editable without deploy, shown before submission |
| Scope creep | Slips | Feature flags, phase gates, this document as the contract |
| Public exposure | Breach | Everything in §5, pre-launch pentest checklist, least-privilege review |
| Institution IT constraints | Rework | Auth and email adapters so SSO or SMTP can be swapped without touching business logic |

---

## 13. Decisions — resolved and remaining

### Resolved

| # | Decision | Answer |
|---|---|---|
| 1 | Approval chain | **Chair approves every request.** Advisor → chair, no duration shortcut. |
| 2 | Leave quota | **30 days per academic year**, single master balance, sub-caps per type, no carry-forward without an audited override. |
| 3 | Final approval channel | **Signed one-click link only.** Plain replies are recorded; only reversible actions may auto-apply from text. |
| 4 | Inbound + outbound mailbox | **Dedicated Gmail account** (no domain yet). Gmail plus-addressing correlates replies; adapter leaves room for a domain. |
| 5 | Infrastructure | **Fresh Supabase + Vercel projects**, scaffolded with `.env.example`; local-first development. |

### Still open (non-blocking — can be decided during Phase 0)

1. **Gmail account owner** — I need the address that will be used, and confirmation that 2-step verification can be enabled (required for App Passwords).
2. **Academic year boundary** — July 1 → June 30 is assumed; confirm if CQST uses a calendar year.
3. **SSO later?** — if IIT Mandi offers Google Workspace or Microsoft SSO, the auth adapter is designed for it, but the launch build uses email + password + MFA.
4. **App domain** — `portal.cqst.iitmandi.ac.in` is proposed; without it, Vercel gives a working production URL immediately.
5. **Office signature** — whether the office wants a scanned stamp image embedded in records, or a printed signature line is sufficient.

---

*End of plan. Phase 0 begins on confirmation of §13 “Still open” items 1 and 2.*
