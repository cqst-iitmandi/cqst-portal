# Leave

## 1. Purpose and scope

Leave is the portal's most complete workflow: a CQST member raises a request, the request moves
through at most two approval stages, balances are checked before anything is stored, and the
result is a printable, hash-verifiable decision record.

The policy is IIT Mandi Academics notification `IITMandi/Acad/Notf./2022/4706-13`, implemented in
`src/server/services/leave-policy.ts` and reflected in SQL. The portal is CQST-only:

- The **Chairperson, CQST** is the final stage for scholar, faculty and office requests. A
  project-funded member without a department-scholar role is closed by the project PI in one
  stage, with no Chair stage (`0046`).
- Personal, Casual and Vacation leave are sanctioned by the Chair.
- Medical, Maternity, Paternity, Special, Duty and Research leave are **endorsed and forwarded by
  the Chair for Dean (Academics) sanction**. The record stores
  `sanctioning_authority = 'dean_academics'`; there is no Dean account, queue or decision action.
- Leave for course-based students (`btech`, `msc`) and interns is entered by the office. Those
  roles cannot raise their own leave.

## 2. Roles and who can do what

| Capability                              |  super_admin   |    chair    |             prof             |                          office                           | phd/iphd/joint_phd/mtech/mtech_coursework/postdoc/project_staff |   btech/msc/intern    |
| --------------------------------------- | :------------: | :---------: | :--------------------------: | :-------------------------------------------------------: | :-------------------------------------------------------------: | :-------------------: |
| Raise own leave                         | Override only  |     No      |             Yes              |                            Yes                            |                               Yes                               | No — office enters it |
| Raise on another's behalf with a reason | Override only |     No      |              No              |                            Yes                            |                               No                                |          No           |
| Cancel own request                      |       —        |      —      | Draft/returned/advisor stage |               Draft/returned/advisor stage                |                  Draft/returned/advisor stage                   |          No           |
| Stage 1 recommendation                  | Yes (override) | Any request |   Own **primary** advisees   | Faculty/office requests; emergency requests as configured |                               No                                |          No           |
| Stage 2 decision                        | Yes (override) |     Yes     |              No              |                            No                             |                               No                                |          No           |
| Decide from a signed email link         |  Endpoint only | Endpoint only |       Endpoint only       |                  Endpoint only                  |                               No                                |          No           |
| View all leave                          | Override only |     Yes     |        Advisees only         |                   Read-only centre view                   |                            Own only                             |       Own only        |
| Print/export record                     | Override only |     Yes     |         Own advisees         |                            Yes                            |                               Own                               |          Own          |
| Certify a printed record                | Override only |     Yes     |              No              |                            Yes                            |                               No                                |          No           |
| Grant weekend/holiday exemption         | Override only |     Yes     |              No              |                            Yes                            |                               No                                |          No           |
| Office raise-back (strong reason)       | Override only |     No      |              No              |                            Yes                            |                               No                                |          No           |
| Set/clear a leave freeze                |      Yes       |     Yes     |              No              |                            Yes                            |                               No                                |          No           |
| Read the balance of another             | Override only |     Yes     |       Primary advisees       |                            Yes                            |                               No                                |          No           |

Authority is checked in the action and again in the database:

- `leaveAuthorityRoute(roles)` (`src/components/leave/data.ts`) mirrors
  `app.leave_authority_route()`:
  - `prof` or `office` → **faculty** route: office stage 1, chair stage 2.
  - Department scholar roles (`phd`, `iphd`, `joint_phd`, `mtech`, `mtech_coursework`, `postdoc`)
    → **guide_chair**: primary guide stage 1, chair stage 2.
  - `project_staff` without a department-scholar role → **project_lead**: the project PI decides
    in one stage, with no chair stage.
- Only the **primary** guide decides; a co-guide has read access only (`0046`).
- The Chair may act in place of an absent advisor only through the existing stage-1 authority; the
  dedicated “after 48 hours” auto-escalation action is not implemented as a separate button.

## 3. End-to-end flow and states

```
draft ──submit──> advisor_review ──approve──> chair_review ──approve──> approved
                      │                         │
                      ├──return──> returned ────┘  (applicant corrects and resubmits)
                      ├──reject──> rejected
                      └──withdraw──> withdrawn
```

- Every workflow transition goes through a database RPC, not a bare table update (0058):
  `submit_leave`, `decide_leave`, `withdraw_leave` and `apply_leave_exemption`. The guard
  `app.guard_leave_request_update()` refuses a direct PostgREST status/stage change, and a decision
  must carry its matching `leave_approvals` row in the same transaction. This closes the old path
  where a crafted update skipped the ordinance rules and the evidence trail.
- The submission action creates a `draft`, optionally uploads one document, then moves the row to
  `advisor_review` / stage 1. The intermediate `submitted` status is legal but the normal action
  does not stop there.
- Stage 1 approval moves to `chair_review` / stage 2, **except** on the single-stage
  `project_lead` route, where the PI's approval closes the request as `approved`.
- Stage 2 approval sets `approved` and `decided_at`.
- A `return` sets `returned`; the applicant edits dates/reason and resubmits, which increments
  `attempt`, resets to stage 1, and starts a fresh approval row (`leave_approvals` is unique on
  request/stage/attempt). A content change after an approval is refused unless it goes through the
  exemption RPC, which also bumps the attempt and reopens stage 1.
- A `reject` is final.
- The applicant may withdraw a `draft`, `returned` or `advisor_review` request. A request already
  with the Chair cannot be withdrawn from the portal.
- The schema also carries `active`, `completed` and `cancelled`, and the UI/report/export read
  them. No server action currently moves an approved request to `active` or `completed`; that
  lifecycle step is not automated. The SQL transition table in `leave-policy.ts` permits
  `approved → active → completed/cancelled`, but only the transition validator knows it.
- Half-day leave is retired for new requests. Historical half-day rows still render, but
  `validateLeaveRequest()` rejects new half-day flags with “Half-day leave is no longer offered.”

### Policy checks performed before a write

`validateLeaveRequest()` collects all issues, then the action returns them joined into one message:

| Check              | Rule                                                                                                                                                                                                                                                                                            |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Role eligibility   | `leave_types.applicable_roles` / `LEAVE_TYPE_CONFIG[type].applicableRoles`.                                                                                                                                                                                                                     |
| Dates              | Real ISO dates, end ≥ start, at least 0.5 day, no half-day on new requests.                                                                                                                                                                                                                     |
| Per-instance cap   | Personal 21, Casual 3, Medical 30, Vacation 10, Duty 15, Research 30, Maternity 180, Paternity 15, Special 10.                                                                                                                                                                                  |
| Once per tenure    | Maternity and Paternity.                                                                                                                                                                                                                                                                        |
| Advance notice     | 10 calendar days for Personal, Duty, Research, Vacation, Maternity, Paternity; medical/casual/special have none. An emergency exception with a ≥10-character reason waives the notice; a start date before today is never allowed.                                                              |
| Document           | Medical, Research, Maternity, Paternity and Special require a supporting file (JPEG/PNG/PDF, ≤10 MB in the action, magic-byte checked). The framework's Server Action body limit is 1 MB by default and is not raised in `next.config.ts`, so a file above ~1 MB is rejected before this check. |
| Overlap            | No overlap with a live request (`submitted`, `advisor_review`, `chair_review`, `approved`, `active`, `returned`).                                                                                                                                                                               |
| Continuous stretch | Personal Leave cannot exceed 21 continuous days in a semester; adjacent same-type live requests are merged.                                                                                                                                                                                     |
| Clubbing           | Two different leave types cannot sit on strictly adjacent calendar days. Weekend/holiday gaps are allowed.                                                                                                                                                                                      |
| Sub-cap            | Casual 8/AY, Medical 30/AY, Special 10/AY.                                                                                                                                                                                                                                                      |
| Quota              | `used + pending + requested` cannot exceed `entitled + carry-forward`. Pending requests count; the message shows the arithmetic. Project staff default to a 20-day entitlement (`0032`); everyone else defaults to 30.                                                                          |

The database repeats the important invariants:

- `leave_requests_no_overlap` is a GiST exclusion constraint on `(applicant_id, daterange)` for
  live statuses.
- `app.compute_leave_days()` computes `total_days` and `academic_year`, freezes approved dates,
  and applies the office exemption.
- `app.guard_leave_request_update()` blocks status regressions, applicant edits under review,
  applicant changes to office-only fields, stage-1 approvers closing a request except on the
  project-PI route, and any transition that did not come from a 0058 RPC.
- `app.guard_leave_content_change()` refuses a direct edit of dates/days while the request is under
  review; the exemption RPC is the only writer that also invalidates the earlier signature.
- `app.can_approve_leave()` is the decision authority, including the freeze check.
- `public.can_decide_leave(request, actor)` exposes the same rule to the signed-email page for an
  explicit actor; `public.leave_routes_for(users[])` resolves the stage-1 route for a queue page in
  one round trip.
- Each approval stores a content digest (`app.leave_request_digest()`, signature v2) of the record
  the approver actually saw, so a later edit cannot silently reuse an earlier signature. Historical
  v1 rows still verify.

## 4. UI routes and server actions

| Route                                             | Purpose                                                                          | Actions / reads                                                                                                                                                                  |
| ------------------------------------------------- | -------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/leave` — `src/app/(app)/leave/page.tsx`         | Balance meter, own/centre register, filters, leave export                        | `readBalance`, `listLeaveRequests`, `readApplicantMeta` (`src/components/leave/data.ts`); `CustomExportForm` → `/api/export/leave`                                               |
| `/leave/new` — `src/app/(app)/leave/new/page.tsx` | Request form, live balance/context preview, on-behalf picker                     | `previewLeaveContext`, `submitLeaveRequest` (`src/server/actions/leave.ts`)                                                                                                      |
| `/leave/[ref]`                                    | Record detail, timeline, attachments, decisions, office controls, TA concurrence | `getLeaveByRef`, `listApprovals`, `listAttachments`, `canDecideNow`; `decideLeave`, `cancelLeave`, `resubmitLeave`, `grantBridgeExemptionAction`, `recordLeaveConcurrenceAction` |
| `/leave/[ref]/record`                             | Printable decision record                                                        | `loadLeaveRecordReport` (`_data.ts`), report sheet                                                                                                                               |
| `/leave/[ref]/record/pdf`                         | A4 PDF with QR                                                                   | `src/app/(app)/leave/[ref]/record/pdf/route.ts` → `renderReportPdf`                                                                                                              |
| `/approvals`                                      | Leave queue plus claim queue                                                     | `loadLeaveQueue` + `DecisionForm`; `decideLeave`                                                                                                                                 |
| `/verify/[token]`                                 | Public hash verification                                                         | service-role reads + `recomputeApprovalChain`                                                                                                                                    |
| `/api/action`                                     | Signed decision endpoint (GET confirm, POST commit); dormant in this build       | `src/app/api/action/route.ts`                                                                                                                                                    |
| `/api/export/leave`                               | Quarterly/custom leave register                                                  | `buildLeaveExport` (`src/server/actions/exports.ts`)                                                                                                                             |
| `/admin/operations`                               | Freeze windows                                                                   | `setLeaveFreezeAction`, `clearLeaveFreezeAction`                                                                                                                                 |

The leave page's centre view is shown to office and chair (and live seats); a professor sees only
their own records there, while `/approvals` shows advisee requests. The platform `super_admin` is
not in the `/leave` route rule at all: it reads an org record only through the audited break-glass
grant.

## 5. Data tables and RLS helpers

| Object                                | Role in this domain                                                                                                                                                                                                                |
| ------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `leave_types`                         | Type key, label, document rule, quota participation, role eligibility.                                                                                                                                                             |
| `leave_requests`                      | The request, reference `CQST/LV/YYYY/NNNN`, dates, computed days, status/stage, declarations, sanctioning authority, `attempt`, `public_token`.                                                                                    |
| `leave_balances`                      | Entitlement, used, pending, carry-forward per org, user and academic year (0072); a dual-org member has one balance per org.                                                                                                        |
| `leave_approvals`                     | One row per decision, attempt-versioned, with `signature_hash`, `prev_chain_hash`, content digest, source `portal`/`email`/`system`, IP/UA hashes.                                                                                 |
| `leave_attachments`                   | Private file metadata; SHA-256 of the file.                                                                                                                                                                                        |
| `leave_concurrences`                  | TA incharge/supervisor concurrence or objection, one live row per request; recorded through `public.record_leave_concurrence()` and read by `public.leave_concurrences_for()`. It does not replace the guide/PI or Chair decision. |
| `leave_comments`, `leave_delegations` | Comment table and delegation data. The delegation table is honoured where rows exist, but no UI creates them.                                                                                                                      |
| `freeze_windows`                      | Leave/claims/reports freeze scope and grace.                                                                                                                                                                                       |
| `academic_calendar_items`             | Holidays used when computing the bridge exemption.                                                                                                                                                                                 |
| `audit_log`                           | Office raise-back, exemption and freeze actions.                                                                                                                                                                                   |

RLS helpers: `app.can_view_leave`, `app.can_approve_leave`, `public.can_decide_leave`,
`public.leave_routes_for`, `app.is_primary_guide_of`, `app.is_advisor_of`,
`app.is_advisor_viewer_of`, `app.is_advisor_delegate_for`, `app.is_project_lead_of`,
`app.project_lead_for`, `app.leave_authority_route`, `app.leave_balance_for`, `app.is_frozen`,
`app.has_role`, `app.is_org_member`, `app.has_active_student_access`, `app.can_access_portal`,
`app.is_member`. The 0058 `*_for(actor)` mirrors (`app.is_member_for`, `app.has_role_for`,
`app.has_any_for`, `app.has_org_role_for`, `app.is_primary_guide_of_for`,
`app.is_advisor_delegate_of`, `app.can_approve_leave_for`) exist because the signed-email route
runs with the service role (`auth.uid()` is NULL) and must ask the same authority question about an
explicit actor.

Storage: the private `documents` bucket. Reads are self, primary/co-guide or privileged; a signed
URL lives for 60 seconds in the record view (`listAttachments`). Uploads are limited to JPEG, PNG
and PDF by magic bytes, not by extension.

## 6. Notifications and emails

All sends are best-effort through `sendPortalEmail` (`src/server/email/notify.ts`); a failed mail
never rolls back a decision.

| Event                     | Template                               | Who is told                                                                          |
| ------------------------- | -------------------------------------- | ------------------------------------------------------------------------------------ |
| Submitted                 | `leave-submitted`                      | Applicant; stage-1 recipient(s), excluding the actor.                                |
| Corrected and resubmitted | `leave-resubmitted` + `leave-approval` | Applicant; stage 1.                                                                  |
| Stage 1 approved          | `leave-decision`                       | Applicant (verb “recommended to the Chairperson”).                                   |
| Moved to Chair            | `leave-approval`                       | Chair seat; office added for an emergency exception.                                 |
| Returned / rejected       | `leave-decision`                       | Applicant, with the approver's comments.                                             |
| Withdrawn                 | `leave-withdrawn`                      | Stage-1 approver, when the request was with them.                                    |
| Weekend/holiday exemption | `leave-exemption`                      | Applicant.                                                                           |
| TA concurrence requested  | `leave-approval` (TA variant)          | Named TA supervisor/incharge; the outcome is recorded on the record and mailed back. |

Policy classes: submission/approval are `workflow`; decisions and exemptions are `decision`.
Decision mail cannot be unsubscribed and is exempt from coalescing; workflow mail honours the
person's routine email preference and is delayed rather than dropped by quiet hours or the cap.
See [notifications-and-email.md](./notifications-and-email.md).

Recipients are resolved through `src/server/email/recipients.ts`: the stage-1 guide is the person
(a live primary advisor), the stage-2 decider is the **chair seat**, and an applicant with no
advisor falls to the office seat. A seat transfer therefore moves new approval mail; a vacant seat
falls back to the same role's legacy holders and leaves an in-app vacancy notice. Mail for more
than five recipients is sent with the audience in `Bcc`, never in `To`. The outbox key is per
record **transition**, so a return, a resubmission and the final approval are separate messages
while a retried click is one. No balance, diagnosis or attachment content is placed in a mail body:
reference, dates, status and the approver's own note only.

Signed email decisions (endpoint present, not wired into mail):

- The templates have an `actionUrl` slot and `GET/POST /api/action` implements the safe shape:
  `GET` only renders a confirmation page (mail scanners prefetch links); `POST` consumes the
  single-use nonce in `email_action_tokens`, re-checks the request stage, the approver's active
  status and live authority, writes a hash-chained `leave_approvals` row with source `email`,
  advances the request and writes `audit_log`.
- **No current call site mints a token or puts one in an email.** `sendPortalEmail` accepts a
  portal `path`, not an action token, and nothing inserts into `email_action_tokens`; the endpoint
  is exercised by the crypto unit tests, not by a delivered message. Every workflow mail therefore
  links to the portal, and decisions are recorded there. This is the honest state at `0072`.
- Claims have no equivalent signed-link decision path.

## 7. Errors, freeze/window rules and edge cases

| Situation                       | Behaviour                                                                                                                                                                                                 |
| ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| No primary advisor (scholar)    | Submission refused: “No active primary Faculty Advisor… Contact the CQST office.”                                                                                                                         |
| Project member with no PI/guide | Submission refused with the project-specific message.                                                                                                                                                     |
| Overlapping request             | Refused before insert with the conflicting reference and dates.                                                                                                                                           |
| Quota arithmetic                | Refused with `used + pending + requested` and the limit. The Chair cannot close a request the database says is over quota.                                                                                |
| Returned request resubmission   | Allowed only by the applicant, only when office did not raise it; office-raised records must be corrected by the office.                                                                                  |
| Office raise-back               | Office/super-admin `return` from `advisor_review`, `chair_review` or `approved`; reason ≥15 characters; writes an approval on `attempt + 1` so the unique key does not collide.                           |
| Chair stage withdrawal          | Refused; contact the office.                                                                                                                                                                              |
| Approved dates                  | Frozen in the database; cancel and raise a new request.                                                                                                                                                   |
| Leave freeze                    | `app.is_frozen('leave', applicant)` makes the applicant read-only, including for approvers. `setLeaveFreezeAction` / `clearLeaveFreezeAction` require office/chair (or super-admin) and audit the change. |
| Freeze grace                    | A window freezes when `now() ≥ coalesce(grace_until, ends_at)` or when `frozen_at` was set explicitly (`0044`).                                                                                           |
| Weekend/holiday exemption       | Only while the request is under review, only for short consecutive Personal/Casual/Special (and historical half-day) requests, and only once. At least half a day must remain chargeable.                 |
| MFA                             | A privileged approver without AAL2 is refused by the action and cannot reach the page.                                                                                                                    |
| Self-decision                   | Refused by the action and by `app.can_approve_leave`.                                                                                                                                                     |
| Action-link reuse (endpoint)    | If a token is ever minted, the second POST returns “already used”; the nonce is consumed atomically. No live link exists in this build.                                                                   |
| Direct API transition           | A bare status/stage update is refused by the guard; only the 0058 RPCs move a request.                                                                                                                    |
| Approved record edited          | Refused; the exemption RPC is the only path that changes decided days and it reopens stage 1 with a new attempt.                                                                                          |
| TA concurrence                  | Recorded against the request without changing its stage; a second live concurrence for the same request is refused.                                                                                       |
| Closed statuses                 | `completed`, `rejected`, `withdrawn` and `cancelled` cannot change status; `approved` cannot return to pending except through the audited office raise-back.                                              |

## 8. Known limitations and out of scope

- **No Dean (Academics) decision.** The record says `dean_academics` and the Chair button says
  “Endorse & forward”; the onward sanction is manual and outside the portal.
- **No automatic activation/completion of approved leave.** `active` and `completed` render but no
  action or scheduler moves a request into them.
- **Project-staff sanctioning wording can mislead.** `sanctioning_authority` is derived from the
  leave type, so a `project_staff` single-stage request still records `chair` (or
  `dean_academics`) even though the PI closed it. The printed record can therefore show a Chair
  sanction line for a decision the PI made.
- **No delegation screen.** `leave_delegations` and the delegate checks exist in SQL and in the
  queue/data readers, but no page creates, edits or revokes a delegation.
- **No separate 48-hour escalation button.** The Chair can already decide stage 1; the portal does
  not track an advisor-absence timer.
- **No in-portal email thread viewer or raw `.eml` download.** The email ledger tables and the
  permission keys exist, but no screen reads them. The inbound route is a connectivity probe that
  stores nothing.
- **No half-day leave for new requests.** Historical rows still print.
- **No direct edit of an approved request.** This is deliberate.
- **No unauthenticated record access.** `/verify/[token]` exposes reference, status, decision
  date, applicant initials and chain integrity only; the printable record requires a signed-in
  authorised viewer.
- **Course-based students and interns cannot raise leave.** The office raises it on their behalf;
  interns also lack `leave.view.own`, so their leave visibility is limited.
- **No inbound reply processing.** Replies to a decision mail are not ingested.
- **Signed action links are not minted.** The `/api/action` endpoint and the
  `email_action_tokens` table exist, but no code creates a token or inserts it into a message, so
  a decision is made in the portal (or through the audited override path). The templates' links
  are portal links.
- **Free text can travel in mail.** A return/reject body carries the approver's own note. The
  stricter "reference + link only" contract is not enforced and the rendered body is stored in the
  outbox payload.
- **Claim-style pay/settlement is not modelled.** Leave is days, not money.

## 9. Manual acceptance checks

1. **Happy path (scholar).** As a PhD scholar with a primary guide, raise Personal Leave at least
   10 days ahead. The request appears at `/approvals` for the guide. As the guide, recommend it;
   as the Chair, approve it. The applicant receives both mails, the detail timeline shows both
   stages with short hashes, and the status is Approved.
2. **Advance notice refusal.** Raise Personal Leave starting tomorrow without the emergency box.
   The form must refuse with the 10-day Clause 1 message. Tick the emergency exception, give a
   short reason (under 10 characters) and confirm it is still refused; then give a real reason and
   confirm it submits.
3. **Quota arithmetic.** With 28 used and 3 pending, request 5 Personal days. The refusal must
   show `28 used + 3 pending + 5 requested = 36` against the 30-day limit, not a generic message.
4. **Overlap.** Create a live request for 10–12 of a month, then attempt another for 11–13. The
   second must be refused naming the first reference and dates.
5. **Clubbing.** Create an approved Personal request ending on the 14th, then attempt Medical leave
   starting the 15th. The adjacent-type rule must refuse. A Medical request starting the 17th,
   with the 15th–16th as a weekend gap, must be allowed.
6. **Return and resubmit.** As the guide, return a request with a note. The applicant sees it as
   Returned, can edit dates and resubmit; the new attempt returns to stage 1 and the old decision
   remains in the timeline.
7. **Office raise-back.** As office, return an approved request with a 14-character reason; it must
   be refused. Use 15+ characters; it must move to Returned at stage 1 and be audited.
8. **Weekend exemption.** Submit a Friday–Monday Personal request. As office, use “Accept weekend /
   holiday exemption”. The day count must drop by the Saturday/Sunday (and any academic holiday)
   days and the change must appear in the audit log.
9. **Freeze.** As office, create an individual leave freeze covering today with “freeze now”. The
   applicant cannot submit, and an approver cannot decide. Clear it with a reason and confirm both
   actions work again.
10. **Printable record and verification.** Open an approved record's printable page and download
    the PDF. Both must show the same reference, dates, approval chain and signatory blocks. Scan
    the QR (or open `/verify/<token>`) and confirm “Seal: VALID” with only reference, status,
    decision date and initials shown.
11. **Decision mail links to the portal.** Open the approval mail. Its button must land on the
    authenticated `/leave/[ref]` (or `/approvals`), not a signed decision page; sign in as the
    approver and decide there, and confirm the action records source `portal`. The `/api/action`
    route is not exercised by mail in this build.
12. **Self-approval.** As a professor who is also the applicant, confirm no decision form appears
    on their own request and that forcing the action returns the self-approval refusal.
13. **Project member route.** As a `project_staff` member on an active project, submit leave. The
    PI's single approval must close it as Approved; the Chair queue must not receive it.
14. **Transition evidence.** With an approved request, attempt a direct PostgREST `update` of
    `status`/`stage` as the approver: the guard must refuse it. Attempt an approval without a
    matching `leave_approvals` row: refused. Confirm every genuine decision has one approval row
    with a content digest, and that the `/verify/<token>` chain still recomputes.
15. **TA concurrence.** Submit a request that declares a TA duty. The named TA supervisor gets the
    concurrence mail and can record concurrence or an objection from the record; the request stays
    at the same stage and the guide/Chair decision is still required.
