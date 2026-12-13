# Bills and claims

## 1. Purpose and scope

This domain covers reimbursement **bills** and research-scheme **contingency claims**: a claimant
records a header, one or more line items, and one receipt per item; the claim then follows a
routing chain. It is explicitly _bill submission and decision_, not a full reimbursement,
accounting or payment-settlement system.

CQST only. There is no finance office above the Centre in the workflow: the CQST office verifies a
bill; a guide and/or the CQST Chair decide a contingency claim. Institute finance, the Dean and
the payment process are outside the portal.

## 2. Roles and who can do what

| Capability                                          | super_admin |               chair                |        prof         |             office             | phd/iphd/joint_phd/mtech/postdoc/project_staff | btech/msc/intern |
| --------------------------------------------------- | :---------: | :--------------------------------: | :-----------------: | :----------------------------: | :--------------------------------------------: | :--------------: |
| Submit own bill                                     |     No      |                 No                 |         Yes         |               No               |                      Yes                       |        No        |
| Submit own contingency claim                        |     No      |                 No                 |         Yes         |               No               |         Yes, except M.Tech (Research)          |        No        |
| Raise a bill/claim for another person with a reason | Override only |             No                 |         No          |              Yes               |                       No                       |        No        |
| Decide a bill                                       | Override only |             No                 |         No          |              Yes               |                       No                       |        No        |
| Decide a contingency claim                          |     Yes     | Yes, on guide → chair stage 2 only | Guide/PI stage only | Office-routed contingency only |                       No                       |        No        |
| Return or reject                                    |     Yes     |                Yes                 |    At own stage     |          At own stage          |                       No                       |        No        |
| Resubmit a returned claim                           |      —      |                 —                  |         Own         |      Office proxy records      |                      Own                       |        No        |
| Print the claim record                              | Override only |              Yes                 |    Own/advisees     |              Yes               |                      Own                       |        No        |
| Export the bills register                           |     Yes     |                Yes                 |         No          |              Yes               |                       No                       |        No        |
| Set or freeze the yearly cycle                      |     Yes     |                Yes                 |         No          |              Yes               |                       No                       |        No        |

`src/lib/access.ts` is the UI gate (`CLAIMANT_ROLES`, `canRaiseFor`, `canSubmitClaims`,
`canDecideClaims`). The database is stricter and authoritative.

### Claim routing

`src/components/claims/routing.ts` mirrors the SQL route and the claimant's **primary role**; a
proxy claim follows the claimant, never the person who raised it.

| Kind          | Claimant                                                           | Route         | Who decides               |
| ------------- | ------------------------------------------------------------------ | ------------- | ------------------------- |
| `bill`        | Any eligible claimant                                              | `office`      | Office/super-admin        |
| `contingency` | `prof` or `office`                                                 | `office`      | Office/super-admin        |
| `contingency` | `phd`, `iphd`, `joint_phd`, `mtech`, `mtech_coursework`, `postdoc` | `guide_chair` | Primary guide, then Chair |
| `contingency` | `project_staff` (without a department-scholar role)                | `guide`       | Project PI in one stage   |

A department-scholar role always wins over `project_staff`: a PhD who is also a JRF follows
guide → chair, not the PI-only route.

## 3. End-to-end flow and states

```
                    ┌─ approve (final stage) ──> approved
submitted ──read──> │
  │                 ├─ approve (not final) ──> under_review (stage + 1)
  │                 ├─ return ───────────────> submitted, stage 1, returned_at set
  │                 └─ reject ───────────────> rejected
  │
  └─ claimant resubmits after a return ──> resubmitted_at set; reviewers may decide again
```

- `createClaimAction` inserts the claim as `submitted` at stage 1 and then inserts each line item
  after uploading its receipt. Any failure rolls the whole claim back and removes uploaded files.
- The header total is recomputed by the `claim_items_total` trigger; a client cannot understate it.
- An approval advances to `under_review` / stage 2 unless the current stage is final, in which case
  it closes as `approved` with `decided_by`, `decided_at` and `decision_note`.
- A `return` sets `returned_at` and puts the claim back at stage 1 as `submitted`. The claim is
  then _awaiting correction_: the claimant (or the office that raised a proxy claim) may replace
  the line items and receipts on `/claims/[id]`, and the reviewer decision path refuses until the
  claim is resubmitted. Resubmission bumps `claims.attempt` and notifies the stage-1 decider with
  the attempt in the event, so a second correction is a new message rather than a duplicate.
- A `reject` is final.
- A transition to `approved` requires a recorded `claim_approvals` row at the stage being closed;
  a direct update without one is refused by `app.require_claim_approval_evidence` (0055).
- `draft`, `cancelled` and the `claims_update_own`/delete-draft policies exist, but no current
  server action creates a draft, cancels a claim or deletes one. Every new claim is submitted
  immediately.

### Validation before a write

- Title 3–200 characters; purpose ≤2000; incurred date `YYYY-MM-DD`; `kind` `bill|contingency`; a
  contingency needs a scheme name of at least 3 characters.
- 1–30 line items; each description 2–300 characters, category one of
  `travel|accommodation|registration|food|local_transport|materials|other`, amount >0 and
  ≤500,000.
- One receipt per item: JPEG, PNG or PDF, ≤10 MB in the action, magic-byte checked (the extension
  is not trusted), stored in the private `receipts` bucket under
  `{claimant}/{claim}/{uuid}.{ext}`. The framework's Server Action body limit is 1 MB by default
  and is not raised in `next.config.ts`, so a receipt above ~1 MB is rejected before the action.
- File size, MIME and SHA-256 are stored on `claim_items`.
- A proxy claim requires office/super-admin, a valid active claimant and a reason of at least 5
  characters.
- Contingency claims are limited to the roles listed above; M.Tech (Research) and M.Tech
  (Coursework) keep the ordinary bill flow.

## 4. UI routes and server actions

| Route                                       | Purpose                                                                                        | Actions / reads                                                                                                                                           |
| ------------------------------------------- | ---------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/claims` — `src/app/(app)/claims/page.tsx` | List, kind filter, pending total, export buttons                                               | direct `claims` read; `canSubmitClaims`, `canRaiseFor`, `canDecideClaims`                                                                                 |
| `/claims/new`                               | Header, dynamic items, receipt per item, on-behalf picker                                      | `createClaimAction` (`src/server/actions/claims.ts`)                                                                                                      |
| `/claims/[id]`                              | Detail, items, signed receipt links, approval trail, decision form, correction + resubmit form | `canDecideClaim`, `canCorrectReturnedClaim`, `listClaimApprovals` (`src/components/claims/data.ts`, `lifecycle.ts`); `decideClaim`, `resubmitClaimAction` |
| `/claims/[id]/record/pdf`                   | A4 claim record PDF with QR                                                                    | `buildClaimRecordDocument` + `renderReportPdf` (`src/server/reports/claim.ts`, `pdf.ts`)                                                                  |
| `/approvals`                                | Claim queue alongside leave                                                                    | `loadClaimQueue` (`src/components/claims/data.ts`)                                                                                                        |
| `/api/export/claims`                        | Quarterly or custom-range claims register (SpreadsheetML `.xls`)                               | `buildClaimsExport` (`src/server/actions/exports.ts`)                                                                                                     |
| `/admin/operations`                         | Yearly contingency cycle and freeze                                                            | `setClaimCycleAction`, `freezeClaimCycleAction`                                                                                                           |

The claims page export uses the current UTC quarter/year (`new Date().getUTCMonth()`), while the
rest of the portal treats IST as the working day. For a claim incurred in the first hours of
1 January/1 April/1 July/1 October IST, the prefilled quarter can lag by one. A custom range is
available and is the safer check.

## 5. Data tables and RLS helpers

| Object                    | Role                                                                                                                                                                        |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `claims`                  | Header, reference `CQST/CLM/YYYY/NNNN`, `kind`, `scheme`, total, `status`, `route`, `stage`, `raised_by`, `on_behalf_of`, `returned_at`, `resubmitted_at`, decision fields. |
| `claim_items`             | One row per bill: description, category, amount, receipt path/MIME/size/SHA-256.                                                                                            |
| `claim_approvals`         | One decision per (claim, stage): approver, decision, comments, timestamp.                                                                                                   |
| `claim_cycles`            | Yearly contingency window with optional scope and `frozen_at`.                                                                                                              |
| `freeze_windows`          | Module-wide/individual/group freeze (`module = 'claims'`).                                                                                                                  |
| `audit_log`               | Resubmission, cycle and freeze changes.                                                                                                                                     |
| `receipts` storage bucket | Private receipts; reads through 60-second signed URLs.                                                                                                                      |

RLS helpers: `app.is_advisor_of` (now primary-guide-only), `app.is_primary_guide_of`,
`app.is_project_lead_of`, `app.is_project_lead_for`, `app.claim_window_open`, `app.is_frozen`,
`app.has_role`, `app.is_org_member`, `app.can_manage_org`, `app.can_access_portal`,
`app.is_member`.

Important policies/guards:

- `claims_select` / `claims_update_own` / `claim_items_*` and the guide policies from `0007`,
  `0022`, `0024`, `0046`.
- `claims_stage_one_relationship_only` is restrictive: only the current stage's decider may move
  a live relationship-stage claim. The raiser of a proxy claim is not exempt, and
  `app.guard_claim_columns` refuses that raiser any stage/status change even during correction.
- `claim_approvals_insert` names each route's decider; a chair cannot close a guide-stage claim.
- `app.require_claim_approval_evidence` (trigger, 0055) refuses `approved` without a matching
  approval row at the closing stage.
- `claim_items` inserts are limited to the claimant or the raiser while the claim is
  `draft`/`submitted`; the action further limits corrections to a returned claim.
- `app.claim_awaiting_correction()` is the single predicate for "returned, not yet resubmitted".
- `sync_claim_total` keeps the header total equal to the sum of items.
- A claims freeze denies writes. The yearly cycle gates **inserts** only; a decision or a
  resubmission on an already-filed claim is not blocked by `closes_on` (0055).

## 6. Notifications and emails

| Event                            | Template            | Who is told                                                                      |
| -------------------------------- | ------------------- | -------------------------------------------------------------------------------- |
| Claim submitted                  | `claim-submitted`   | Claimant; stage-1 approver(s), excluding the actor.                              |
| Claim resubmitted after a return | `claim-resubmitted` | The stage-1 decider (guide/PI/office), with the attempt number in the event key. |
| Decision                         | `claim-decision`    | Claimant on every outcome, with comments.                                        |
| Stage advanced                   | `claim-approval`    | Next stage approver(s).                                                          |

Submission/approval are `workflow`; decisions are `decision`. The outbox key is per record
**transition**, so a return, a resubmission (`claim-resubmitted`, attempt in the key) and the final
decision are distinct messages while a retried action is one row. Recipients come from the shared
seat-aware resolver: the stage-1 guide is the person, an office-routed claim uses the office seat,
and the Chair stage uses the chair seat. Mail for more than five recipients is BCC-only (audience in
`Bcc`, platform identity in `To`); the plan's office/chair seat slot is also resolved into CC by
`src/server/email/cc.ts`, deduplicated against `To` — see
[notifications-and-email.md](./notifications-and-email.md) §6.

There is no signed-email action for claims: decisions happen in the portal. `docs/EMAIL-MATRIX.md`
records this.

## 7. Errors, freeze/window rules and edge cases

| Situation                        | Behaviour                                                                                                                                                                                                                                                     |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| No receipt on a line             | Refused before the claim is created.                                                                                                                                                                                                                          |
| Wrong MIME despite a `.pdf` name | Refused at magic-byte check; a half-created claim is rolled back.                                                                                                                                                                                             |
| Upload or item insert fails      | Claim and already-uploaded files are removed.                                                                                                                                                                                                                 |
| Missing contingency scheme       | Refused with “Name the contingency scheme…”.                                                                                                                                                                                                                  |
| Role outside the claimant set    | Refused; office/super-admin are told to select the member instead.                                                                                                                                                                                            |
| Proxy without a reason           | Refused (≥5 characters).                                                                                                                                                                                                                                      |
| Self-decision                    | Refused in the action and by the stage policy.                                                                                                                                                                                                                |
| Another stage                    | Refused with “This claim is with the office/guide/Chairperson, not with you.”                                                                                                                                                                                 |
| Duplicate decision               | Unique `(claim_id, stage)` → “A decision has already been recorded at this stage.”                                                                                                                                                                            |
| Returned but not resubmitted     | Reviewer decision refused until `resubmitted_at` is at/after `returned_at`; the claimant sees the correction form.                                                                                                                                            |
| Claim freeze                     | `app.is_frozen('claims', claimant)` denies insert/update, including decisions and item corrections.                                                                                                                                                           |
| Contingency cycle closed         | Bills are unaffected; a _new_ contingency needs `claim_window_open` true. No cycle row for the current year means open. A cycle's `frozen_at` still bars new submissions. Decisions and resubmissions on claims already filed are not blocked by `closes_on`. |
| Approval without a trail row     | Refused by the evidence trigger, even for a direct API update.                                                                                                                                                                                                |
| Stale page                       | Updates are guarded on the stage read, so a second reviewer's write matches zero rows and gets a clear refusal. A resubmission is guarded on `(status, attempt)`.                                                                                             |
| MFA                              | A privileged decider needs AAL2; the action refuses otherwise.                                                                                                                                                                                                |

## 8. Known limitations and out of scope

- **Not a settlement system.** There is no payment, accounting entry, budget line, sanction letter
  or reimbursement status beyond approve/reject.
- **Corrections are a full replacement.** A returned claim's line items are replaced as a set; the
  action inserts the replacements before deleting the originals, so a failure leaves the claim as
  it was returned. Individual item history is not preserved (the receipt objects are removed).
- **No withdraw/cancel/delete UI.** Draft and cancellation states and delete policies exist, but no
  action uses them.
- **No draft-saving flow.** Every create submits.
- **No claim decision from email.** The signed-link endpoint is leave-only.
- **No claim verification page.** The PDF QR points at the authenticated `/claims/[id]`, not a
  public verifier.
- **`mtech_coursework` mismatch.** The database insert policy accepts it, but
  `CLAIMANT_ROLES`/`canSubmitClaims` in `src/lib/access.ts` does not, so that role cannot use the
  claim form without a code change.
- **Contingency eligibility is narrower than bills.** M.Tech scholars are excluded from
  contingency by `CONTINGENCY_CLAIMANT_ROLES`.
- **No raw receipt download or `.eml` evidence screen.** Receipts are viewed through short-lived
  signed URLs; the mail ledger has no UI.
- **Currency is fixed to INR** in practice (`claims.currency` defaults to INR and the UI formats
  INR); there is no multi-currency decision path.

## 9. Manual acceptance checks

1. **Bill happy path.** As a PhD scholar submit a bill with two items and a PDF receipt on each.
   The claimant gets a confirmation, the office gets the queue item, and the detail page shows the
   correct total and two signed receipt links. As office, approve it; the status becomes Approved
   and the claimant gets a decision mail.
2. **Receipt required.** Submit an item without a receipt. It must be refused with “Bill N needs a
   receipt.” Upload a `.txt` renamed to `.pdf`; it must be refused by content, not name.
3. **Proxy claim.** As office, choose a scholar and raise a bill without an on-behalf reason; it
   must be refused. Add a reason of 5+ characters; the claim appears under that scholar, not the
   office account.
4. **Contingency routing.** As a PhD scholar submit a contingency claim under a scheme. It must
   appear for the primary guide, then the Chair after guide approval. As a `project_staff` member
   submit one; the PI's single approval must close it with no Chair stage.
5. **Self and stage authority.** As a professor who is also the claimant, confirm no decision form
   is shown. As an unrelated professor, open a guide-stage claim: no decision control. Force the
   action; it must return the “not with you” message.
6. **Return cycle.** Return a claim with a short reason; refused. Use 5+ characters; the claimant
   sees the returned banner and the correction form. Change one bill and its receipt, remove
   another, then resubmit: the total follows the items, the attempt becomes 2, the decider receives
   a new notification, and the decision form returns. A reviewer must be unable to approve before
   the resubmission.
7. **Freeze.** As office set a claims freeze for the claimant (Operations). Submission and decisions
   must be refused with the freeze message; clearing it with a reason restores both.
8. **Yearly cycle.** Set a contingency cycle that closed yesterday for the current year. A new
   contingency claim must be refused while a bill still succeeds. A contingency claim submitted
   before the close must still be decided and resubmitted after it.
9. **Export.** As office, download “Export bills Qn YYYY”. The file must open as a spreadsheet with
   the claim reference, claimant, title, amount, status and date. Repeat with a custom range that
   crosses a quarter boundary.
10. **Record PDF.** Download the claim PDF. The total must equal the items, the approval trail must
    list every recorded decision, the signature lines must name only the guide/office/chair who
    actually approved (no blank `—`, no office named as Chairperson), the org name must be the
    active one, and the QR must open the authenticated claim page for an authorised user (and not
    expose data to an anonymous user).
11. **MFA.** As an office account at AAL1, attempt a claim decision from a stale tab or a direct
    action call; it must be refused with the AAL2 message.
