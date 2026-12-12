# 03 — Claims, Progress Reports and Committees: adversarial audit

Repo `D:\M.Tech\CQST_Portal`, branch `feature/cqst-standalone`, frozen commit `8eff7b9`.
Read end-to-end: `src/server/actions/claims.ts`, `src/server/actions/progress.ts`,
`src/components/claims/**`, `src/components/progress/**`,
`src/app/(app)/claims/**`, `src/app/(app)/progress/**`, `src/app/(app)/admin/committees/**`,
`src/server/reports/claim.ts`, `src/server/reports/sheet.tsx`,
migrations 0007/0022/0023/0024/0033/0043/0044/0045/0046/0047/0050/0052 (claims,
`claim_approvals`, `claim_cycles`, `scholar_progress_reports`, `scholar_committees`,
`review_cycles`, `freeze_windows` policies), `docs/REQUIREMENTS_CQST_NEXT.md`,
`docs/USE_CASES.md`, `docs/IIT_MANDI_CASE_STUDY.md`, `tests/unit/claim-routing.test.ts`,
`tests/rls/rls-suite.mjs`, and `graphify-out/graph.json` + `GRAPH_REPORT.md`.

No files were modified. The DC/APC mapping is flagged, not changed, per instruction.

Severity counts: **1 Critical, 7 High, 16 Medium, 10 Low**. Domain completeness **≈ 55 %**.

---

## 0. What is actually correct (checked, so the rest reads as delta)

- Claim creation re-derives claimant, route, stage, status and total from the DB; the client
  cannot set them (`claims.ts:281-302`, trigger `app.sync_claim_total` at `0007:88-107`,
  `app.guard_claim_columns` at `0043:358-424`).
- The browser's file type/size/amount are all re-validated; uploads are magic-byte sniffed
  before the row is written (`claims.ts:124-147, 312-345`).
- Partial-write compensation on create is real and ordered: claim delete (admin) then object
  remove (`claims.ts:347-358`).
- Decision insert is guarded on `(id, stage, status)` so a stale page cannot double-decide
  (`claims.ts:568-575`); a failed move deletes its own trail row (`claims.ts:577-591`).
- Self-decision is blocked in the action (`claims.ts:475-477`) and in every policy path.
- Claim detail, receipt signing and the claim PDF are RLS-scoped with a UUID guard — no IDOR
  found (`[id]/page.tsx:64-128`, `record/pdf/route.ts:21-40`).
- Progress upload cleans its object when the insert is refused (`progress.ts:255-296`), and the
  decision update is status-guarded (`progress.ts:425-448`).
- External committee page exposes only scholar, programme, guide, own role and *approved*
  reports (`committee/[token]/page.tsx:60-171`); 192-bit token, format-checked before the
  service client (`:30, 75`).
- RLS allow/deny for claims, co-guide read vs decide and progress visibility is exercised
  (`tests/rls/rls-suite.mjs:823-884, 1513-1600, 1780-1824`).

---

## 1. Bugs

### CRITICAL

**C1 — The office that raised a proxy claim can approve the guide stage, in two writes.**
`claims_update_own` (rewritten in `0045:1279-1293`) lets `raised_by = auth.uid()` update the row
while `status in ('draft','submitted')`. The restrictive guard meant to stop this,
`claims_stage_one_relationship_only` (`0046:959-980`), explicitly exempts the raiser:
`and raised_by is distinct from auth.uid()` (`0046:969`) — so for a proxy claim the condition is
false and `not(false)` passes. `app.guard_claim_columns` then passes too, because the actor holds
`office` (`0043:405-420`). Result: an office user who raises a contingency for a scholar
(`claims.ts:166-215`, route `guide_chair`) can (1) update `stage = 2` at stage 1 with no
`claim_approvals` row, then (2) update `status = 'approved'` because the guard's
"chair must decide" branch now sees `old.stage = 2` (`0043:395-403`).
The server action and UI never offer this (`canDecideClaim`, `claims/data.ts:176-202`), but the
action is not the authority — PostgREST is reachable with the signed-in JWT.
Impact: financial approval bypass, and a claim whose trail shows no guide recommendation.
Fix direction: drop the `raised_by` exemption, or make it `raised_by = auth.uid() and route = 'office'`.

### HIGH

**H1 — A returned claim cannot be corrected, only "resubmitted" unchanged.**
`resubmit-claim-button.tsx:35` tells the claimant "Correct the claim, then confirm", but there is
no claim-item edit path anywhere in `src` (`grep claim_items` finds only insert in
`claims.ts:334`, the two read sites, and types). `resubmitClaimAction` writes
`resubmitted_at` and nothing else (`claims.ts:700-731`), so the reviewer is handed the identical
claim. The DB would allow the edit (`claim_items_write`/`claim_items_delete`, `0045:1920-1931`,
`0007:163-183`) — only the action and UI are missing.

**H2 — Resubmission notifies nobody.**
`resubmitClaimAction` (claims.ts:667-732) sends no mail and inserts no notification, unlike create
(`:364-411`) and decide (`:598-655`). `docs/EMAIL-MATRIX.md:34` still records "no resubmission
action exists yet". The claim returns to "Awaiting decision" with the approver never told.

**H3 — The yearly window blocks *decisions*, not just submissions.**
`decideClaim` refuses when the claimant's window is closed (`claims.ts:479-481`) and RLS denies the
update (`0046:1236-1247`); `decideProgressReportAction` does the same (`progress.ts:403-405`,
`0046:1270-1275`). A contingency claim or DC/APC report submitted a day before `closes_on` can
never be approved after the grace date — the record is stranded mid-chain. The only workaround is
editing the cycle's `closes_on` (`claims.ts:833-845`), which rewrites the calendar as evidence.
Same class of defect as the intended "freeze" but applied to the *decision*, not the *submission*.

**H4 — A "returned" progress report is terminal for the scholar.**
`progress_reports_update` allows only `app.can_manage_org() or app.is_advisor_of(scholar_id)`
(`0052:229-233`); the scholar cannot edit or resubmit, and there is no second submit action, no
"revise" button, and no link from the returned row (`progress/page.tsx:210-224` only renders the
note). The only escape is filing a *new* report for the same period, which duplicates the record
(nothing prevents it — see M16).

**H5 — The report freeze is one-way and has no UI.**
`setReportFreezeAction` inserts a `freeze_windows` row (`progress.ts:809-823`) and nothing ever
sets `active = false`; `app.is_frozen` treats a row as frozen once
`now() >= coalesce(grace_until, ends_at)` (`0044:258-264`). There is no reopen action comparable
to `clearLeaveFreezeAction` (`leave.ts:1513`) and no importer of the action at all (the operations
console only wires `setLeaveFreezeAction`, `freeze-form.tsx:11,50`). Once `ends_at` passes, reports
are frozen for that scope permanently — the copy on `progress.ts:44` ("The CQST office must reopen
it") describes a capability that does not exist. Likewise there is no per-person/group freeze UI
for `claims` or `reports`, only `leave`.

**H6 — The printed claim record is not evidence of approval.**
`buildClaimRecordDocument` prints four signature blocks (`claim.ts:245-263`) and an office-use block
(`:376-405`), but the route passes only claimant name/programme, items, totals and `decided_by`
(`record/pdf/route.ts:70-102`). Consequences:
- `Guide / Supervisor` is always `—` (`claim.ts:247-251`) because `advisorName` is never supplied,
  even for a guide-approved contingency claim.
- `Dealing Assistant … "Bills verified with receipts"` is pre-filled with `CQST Office` even when no
  office member acted — a claim of verification that did not happen.
- The `Chairperson` line prints `decidedBy` (`claim.ts:258-262`), so an **office** decider is
  printed as the Chairperson.
- The approval trail (`claim_approvals`) never reaches the PDF, and `chainHead`/`sanctionedAmount`
  are declared (`claim.ts:69-77`) but never populated, so the footer hash and the "Sanctioned"
  line are inert.
Given that this PDF is the settlement artefact, the record cannot show who recommended, who
approved, or when.

**H7 — Progress decisions have no approval evidence at all.**
`scholar_progress_reports` has `guide_id` (pre-assigned at submit, `progress.ts:283`) and
`guide_note`, `approved_at` — no `decided_by`, no trail table (`0033:173-188`). When the office or
chair approves, `guide_id: actorIsGuide ? session.id : (report.guide_id ?? null)`
(`progress.ts:429`) leaves the *guide's* name on a decision the guide never made, and
`approved_at` is the only witness. A return writes no timestamp at all (only `guide_note`).

### MEDIUM

**M1 — `CLAIMANT_ROLES` and the `/claims/new` route disagree (documented as gap G1, still open).**
`access.ts:74-76` admits `iphd`, `joint_phd`, `mtech_coursework`; `access.ts:163-169` omits them, so
`canSubmitClaims()` is false. `NewClaimPage` still renders the full form whenever
`session.status === 'active'` (`claims/new/page.tsx:53-66`) and `requireOnBehalfOf` is false
(`:16`), so those three roles fill a form and are refused at submit (`claims.ts:205-212`).
`docs/USE_CASES.md:124-126` records the mismatch as unresolved.

**M2 — Project-staff claim notifications go to the wrong person, or to a decider who cannot decide.**
`claimStageRecipients` for route `guide` returns `advisorRecipients(claimantId)`, else
`officeRecipients()` (`notify.ts:635-645`). For a `project_staff` claimant the decider is the PI
(`0046:910-919`), who is not their advisor; and with no advisor the *office* is mailed
"Claim awaiting your decision" for a claim `canDecideClaim` and RLS both refuse to them
(`claims/data.ts:194-199`).

**M3 — The chair may decide a bill in the database but is excluded from every bill surface.**
`claim_approvals_insert` permits `office` **or `chair`** for `route = 'office'` (`0046:907-909`),
while `canDecideClaim` (`claims/data.ts:184-186`) and `loadClaimQueue` (`:300-311`) allow only
office/super_admin, and `docs/USE_CASES.md:127-129` says office-stage claims are outside the chair
signature. Three layers, two answers; a chair can close any pending bill via the API with no trail
of intent.

**M4 — Seat-aware authority is half-wired.** Server actions ask `canManageOrg()` (seat-aware, 0052),
but the pages that gate the same work are role-only: `progress/page.tsx:29,49` and
`admin/committees/page.tsx:24,49-50`, `[scholarId]/page.tsx:36,92`, plus
`canDecideClaims`/`canDecideClaim` (`access.ts:186-188`, `claims/data.ts:184-190`). A future
seat-only office/chair reaches the route (the guard accepts seats, `guard.ts:41-47`) and then sees
"No scholar is available to you" or the locked committee message, and no claim decision controls —
while RLS would have allowed the write.

**M5 — `isAdvisorOf` exists three times with three different meanings.**
- `admin/committees/_lib/data.ts:147-160`: no `status` and no `is_primary` filter → a **pending or
  rejected** guide passes the page gate at `[scholarId]/page.tsx:93-97` and reads the scholar's
  name, email, `ta_guide_id` and TA history via the service client.
- `server/actions/committees.ts:94-109`: any accepted advisor (no `is_primary`) → a co-guide passes
  `mayManageScholar`, then the DB refuses the write (`committees_write` uses primary-only
  `app.is_advisor_of`, `0046:85-93`).
- `server/actions/progress.ts:95-112`: primary + accepted + effective dates (correct).
- `components/claims/data.ts:99-115` omits `effective_from <= today`, so a guide starting tomorrow
  sees the approve form and is then denied by RLS (`0046:77-79`).
The graph confirms the duplication: three separate `isAdvisorOf()` nodes in communities c4, c32 and
c67 (see §6).

**M6 — Co-PI resolution differs between TS and SQL.**
`isProjectLeadOf` treats *any* active `co_pi` of a PI-less project as the lead
(`claims/data.ts:152-160`), and `loadClaimQueue` assigns the first co-PI row it sees, unordered
(`:278-291`); Postgres resolves the lead to the earliest-created `pi`/`co_pi`
(`0046:132-143`). With two Co-PIs, the UI can show the approve form to the wrong one (RLS denial) and
hide the queue row from the real lead.

**M7 — A `project_staff` claimant with no active project produces an undecidable claim.**
`claimRouteFor` returns `guide` purely from the role (`routing.ts:79`); `claim_approvals_insert`
then requires `is_project_lead_of(auth.uid(), claimant)` (`0046:914-917`), which is false if the
person has left the project or the project is not `active`. The claim is created, emails the office,
and no human can ever move it. Nothing at create time checks that a decider exists
(`claims.ts:281-300`).

**M8 — DC/APC is inverted between TypeScript and SQL (flagged, not changed).**
`components/committees/format.ts:59-66` maps `mtech → 'dc'`, `phd/iphd/joint_phd → 'apc'`.
`app.review_kind_for` maps `mtech/mtech_coursework/msc/btech → 'apc'`, everything else `'dc'`
(`0046:313-333`). The committee a scholar is shown (`kindForScholarRoles`) and the review window
that actually gates their report (`report_cycle_open → review_kind_for`, `0046:418-446`) therefore
disagree for both M.Tech (R) and PhD. The case study says the **APC is the M.Tech (R) body** and the
**DC is the doctoral body** (`IIT_MANDI_CASE_STUDY.md:188-195`), which matches `0046` and
contradicts `format.ts`; `docs/USE_CASES.md:36,90` says M.Tech (R) has "DC instead of APC", which
contradicts the case study. Three documents/sources, two mappings. **Resolution needs a domain
decision; no code was changed.** Consequence today: an M.Tech scholar's "DC" report is silently
gated by the office's APC window, and vice-versa.

**M9 — Review cycles can be duplicated and one silently wins.**
`review_cycles` has no unique key (`0044:230-246`) and `setReviewCycleAction` keys on
`(year, kind, opens_on)` (`progress.ts:665-679`), so editing `opens_on` forks the record instead of
updating it; `report_cycle_open` then takes `order by opens_on desc limit 1` (`0046:437-441`) and
ignores the other. `claim_cycles` *is* unique — but the index predates `org_id` and omits it
(`0044:218-223`), so two orgs cannot hold the same year/scope.

**M10 — Progress mail bypasses the notification layer.**
`submitProgressReportAction` and `notifyCommittee` build HTML by hand and call
`queueAndSendEmail` (`progress.ts:316-343, 568-591`), so no in-app notification row is created, no
preference/digest/quiet-hours policy applies, and the template is not in the registry used by
`sendPortalEmail` (`notify.ts:119-166`). Claim mail goes through `sendPortalEmail`. A guide whose
bell is empty has no in-app signal that a report is waiting.

**M11 — Return/resubmit history is invisible and the trail can contradict the header.**
`listClaimApprovals` orders by `stage` only (`claims/data.ts:69-73`); the detail page collapses to
`new Map(approvals.map(a => [a.stage, a]))` (`[id]/page.tsx:130`), keeping one row per stage, and
never renders `returned_at`/`resubmitted_at` (`:106-111` is the only use). After a return (stage
reset to 1, `claims.ts:548-558`) and a resubmit, the table still shows the *previous* stage-1
"Approved" while the header says "awaiting the guide" (`:340-383`). Rounds are not modelled.

**M12 — `incurredOn` is unbounded and the "yearly once" rule is absent.**
`headerSchema` only checks the date shape (`claims.ts:55`), so a future date is accepted, and
`app.set_claim_ref` takes the reference *year* from `incurred_on` (`0007:63-75`) — a claim dated
2030 gets `CQST/CLM/2030/…` and lands in the 2030 export quarter (`exports.ts:323-325`). Nothing
enforces REQUIREMENTS §7 "submitted yearly once, as an entire list"
(`REQUIREMENTS_CQST_NEXT.md:196-204`): unlimited contingency claims per scholar per window, no
aggregate, no scheme balance.

**M13 — The claims export is service-role and org-blind.**
`buildClaimsExport` uses `createAdminClient()` with `hasAnyRole(['super_admin','chair','office'])`
and no `org_id` filter (`exports.ts:302-330`). In the multi-org model introduced by 0045 (claims
carry `org_id`, `0045:1234-1277`), any CQST office exports every tenant's claims with names, roll
numbers and amounts. The gate is also role-only, ignoring the seat work of 0052.

**M14 — Committee review tokens never expire by default.**
`access_token` defaults with `token_expires_at` null (`0033:162-163`); the page's `tokenExpired`
returns false for null (`committee/[token]/page.tsx:54-58`), and the admin list shows the link as
live when `token_expires_at is null` (`[scholarId]/page.tsx:309-313`). Only closing or rotating
revokes. A reviewer who left the committee keeps a standing, unauthenticated URL to every approved
report and its PDF (900-second signed URLs minted with the service client, `:182-188`).

**M15 — Closing a committee cannot be undone from the UI.**
`creatable` excludes every kind that already has a row, closed or not (`[scholarId]/page.tsx:172-180`);
`createCommitteeAction` looks up `(scholar_id, kind)` without a status filter and returns
"already formed" (`committees.ts:348-362`). 0043 deliberately replaced the unique key with a
partial `one_active_idx` to allow replacements (`0043:1007-1012`), so the database supports
re-forming and the app does not.

**M16 — Progress reports have no period discipline.**
No unique or overlap constraint on `(scholar_id, period_start, period_end)` (`0033:173-191`), no
check that the period lies inside the open cycle, no `period_end <= today` check
(`progress.ts:194-213`), and no `submitted_at` (the page shows `created_at`). A scholar can file
several reports for the same period and the committee sees all approved ones.

### LOW

**L1 — UTC vs IST date boundary in read paths.** `progress/data.ts:47-49` and
`_lib/data.ts:37-39` use `toISOString().slice(0,10)` (UTC) while the actions use Asia/Kolkata
(`progress.ts:61-68`, `committees.ts:48-55`). For 5 h 30 m each day the page gate and the action
disagree about whether a guide assignment is live — the page can open a scholar the action (and RLS,
which uses `current_date` in the DB's timezone) will refuse.

**L2 — `isLiveGrant` is copied 12 times** (`graphify` confirms 12 nodes, communities c4/c16/c21/c22/
c24/c32/c37/c51/c63/c67), including one inside `claims.ts:84-88`, with different NaN handling.

**L3 — `amountInWords` can print "and  Paise".** `paise = Math.round((amount - rupees) * 100)` can
reach 100, and `underHundred(100)` returns `''` (`claim.ts:170-193`).

**L4 — `/claims` statistics are computed from the first 100 rows.** `limit(100)` then
`rows.length`, `pending.length`, and a sum of `total_amount` (`claims/page.tsx:97-103, 150-163`) —
the "Awaiting approval" figure silently truncates and there is no total count or pagination.

**L5 — Money is float in the form and rounded in the DB.** The running total is
`Number(item.amount)` summed in JS (`claim-form.tsx:80`); `amount` accepts any positive number
(`claims.ts:48`) while the column is `numeric(12,2)` (`0007:48`), so the header total can differ by
a paise from the sum of stored items.

**L6 — The window is open by default.** `claim_window_open`/`report_cycle_open` return
`coalesce(<cycle answer>, true)` (`0046:379, 443`), so a fresh deployment has no yearly window at all.

**L7 — `setReportFreezeAction` does not validate `endsAt`.** `z.string().trim().min(1)`
(`progress.ts:778`) forwards any text to `timestamptz`, surfacing a raw Postgres cast error to the
office.

**L8 — No step-up UI on the claim detail page.** `decideClaim` requires AAL2 (`claims.ts:443-448`)
but the page renders the form regardless (`[id]/page.tsx:210-231`); the user types a comment and is
then refused. `/approvals` has an explicit `mfaBlocked` state (`approvals/page.tsx:65`).

**L9 — The `23505` branch in `decideClaim` is dead and misleading.** `0023:10-11` dropped
`unique (claim_id, stage)` precisely so a returned claim could be decided again; the message at
`claims.ts:531-532` can therefore never fire, and a duplicate decision at one stage is silently
accepted (which M11 then hides).

**L10 — Inconsistent signed-URL lifetimes and a dead verification claim.** Claim receipts 60 s
(`[id]/page.tsx:124`), progress 300 s (`progress/data.ts:201`), committee 900 s
(`committee/[token]/page.tsx:184`). The claim PDF footer says "The verification seal is a zero-PII
check of the recorded claim" (`claim.ts:410`) but the QR only opens `/claims/<id>`, which requires a
login — a third party holding the printed form cannot verify anything.

---

## 2. Must-have gaps against the stated domain

Ordered by how much of the written requirement they leave unimplemented. Citations are to
`docs/REQUIREMENTS_CQST_NEXT.md` (R), `docs/IIT_MANDI_CASE_STUDY.md` (C) and `docs/USE_CASES.md` (U).

1. **Contingency chain is one actor short.** R §7: "Submitted yearly once, as an entire list, to
   the office **with guide and chair**" (R:196-204). Implemented: `guide → chair` for scholars
   (no office) and `office` alone for faculty (no chair) — `routing.ts:51-82`. R §5 (R:169-170) also
   puts faculty/office claims under the chair.
2. **"Yearly once, as an entire list" is not enforced and not modelled.** No per-year uniqueness, no
   aggregation into one submission, no draft list (M12). `claim_cycles` only gates the date range.
3. **No money/tracking summary.** R:199 asks the scholar to see a summary; the app shows a running
   total in the form and a truncated pending sum on the list (`claims.ts:80`, `claims/page.tsx:150-163`).
   No scheme consumed/sanctioned/remaining, no sanction reference.
4. **No sanctioned amount, so no partial settlement.** `claims` has no `sanctioned_amount`; the guard
   forbids any change to `total_amount` (`0043:375-378`); the PDF's "Amount sanctioned" can only
   equal the claim (`claim.ts:243`). An office that sanctions less than claimed has no field to say so.
5. **No office correction window (open item A4).** R:204 and U:135-136 ask for "office may correct
   records inside its edit window"; there is no action, no window field, and after approval the row is
   read-only for everyone but a direct update.
6. **Remittance data never reaches the claim record.** The PDF reserves a masked account block
   (`claim.ts:221-231`) and the bucket/comment says finance sees full details, but the route never
   supplies `account` (`record/pdf/route.ts:70-102`), so every printed claim says "Not provided on
   this claim" although encrypted bank fields exist (`profile.ts:245-248`, `0001:723-728`).
7. **Committee never records a review.** C §4.4: "Majority decisions, minority views recorded"; R §4:
   the committee "records/closes the review". `scholar_committee_members` has no decision/vote/outcome
   columns (`0033:152-167`), the token page is read-only (`committee/[token]/page.tsx:225-281`), and
   the only decision is the guide's (`progress.ts:374-476`). R open item A7 is still open (R:332-333).
8. **No review count, next review date, or two-failure consequence.** C:197-201: annual for five
   years, then biannual; "two unsatisfactory performances cancel registration". No column, no counter,
   no schedule — the progress table carries only a free-text `period_label`.
9. **No DC/APC schedule or constitution deadline.** C:190-195 (DC within 4 weeks of guide allotment).
   `scholar_committees` has `created_at` and nothing else (`0033:141-150`); no due date, no Dean
   nomination path.
10. **Windows are not in the calendar and send no reminders.** R §8 wants "office-generated
    deadlines" in the one calendar (R:220-231); the claim/report windows exist only in
    `claim_cycles`/`review_cycles` and the operations console.
11. **Progress decision attribution.** No `decided_by`, no trail (H7) — the one thing an audit of an
    academic review needs.

---

## 3. Improvements (concrete, scoped)

1. **Model rounds.** Add `round smallint` to `claim_approvals` (or a `claim_events` table with
   `kind in ('submit','return','resubmit','approve','reject')`), and render a chronological timeline
   instead of a stage-indexed map (`[id]/page.tsx:130`). This fixes M11 and makes H1/H2 auditable.
2. **One authority function, not four mirrors.** `app.claim_decider(claim_id) returns uuid[]`
   covering office/chair/guide/PI, then use it in the queue, the detail page and the action. Delete
   `canDecideClaim`'s role branches and the three `isAdvisorOf` copies (M5), or centralise them in
   `src/lib/authority.ts` with the SQL as the spec.
3. **Separate "window" from "freeze".** Gate *submission* on the cycle dates; gate *decisions* only on
   an explicit freeze with an audited office override. This is the single change that unblocks H3.
4. **Make return a real loop.** Reuse the claim form in "correct" mode for a returned claim (status
   `submitted`, `returned_at` set, `resubmitted_at` null) and add the equivalent for progress
   (a scholar update policy limited to `status = 'returned'`).
5. **Print the trail.** Add the `claim_approvals` rows (stage, actor, decision, timestamp, comment) to
   `ReportDocument` as a table section and pass `advisorName`, `sanctionedAmount` and a real chain hash
   into `buildClaimRecordDocument`. Fix the `Chairperson` label to name the actual decider role.
6. **Progress evidence table.** `progress_decisions(id, report_id, actor_id, decision, note,
   decided_at)` mirroring `claim_approvals`, and drop the write-to-`guide_id` trick.
7. **Freeze lifecycle.** Add `setReportFreezeAction`'s missing siblings: `clearFreeze(windowId,
   reason)` and a `active=false` path, and use `CycleRowActions`-style controls in the operations
   console. Add the per-person/group freeze form for `claims` and `reports`.
8. **Notification parity.** Send progress mail through `sendPortalEmail` with registered templates so
   the bell, preferences and quiet hours apply (M10), and notify the stage-1 approver on resubmission.
9. **Validate deciders at creation.** Before inserting a `guide`-route claim, resolve the PI (or
   primary guide) and refuse with a clear sentence if there is none (M7). Same for progress: resolve
   the guide or warn (the code already warns after the fact, `progress.ts:352-358`).
10. **Make the export org-scoped and seat-aware.** `canManageOrg(session)` plus
    `.eq('org_id', await activeOrgId())` in `buildClaimsExport` (M13).
11. **Resolve the DC/APC question once.** One mapping table (or a single SQL function read by TS
    through `types/database.ts`) so `format.ts`, `review_kind_for` and the docs cannot disagree (M8).
    Per instruction this is flagged, not changed.
12. **Retire the vestigial module.** `reimbursements`/`conference_requests` (`0001:717-740`) and the
    `reimbursements.*` permission keys (`rbac.ts:205-206, 268`) are dead but still grantable; claims
    have no `claims.*` permission at all. Either delete or map them, otherwise the permission matrix
    documents a capability nobody enforces.

---

## 4. Optimizations

1. **`admin/committees/[scholarId]/page.tsx` is a ~9-query waterfall.** Scholar (`84-88`) → roles
   (`99`) → `Promise.all` of committees/history/guides/faculty (`104-118`) → members (`123-132`) →
   `internalPeople` (`142-145`) → **serial** `taGuide` (`151-159`) → `historyPeople` (`163-166`).
   Hoist `taGuide` into the first `Promise.all` and fetch `historyPeople` with `guidesFor`; two stages
   instead of five.
2. **`loadClaimQueue` runs the project graph for every viewer.** `claims/data.ts:256-292` queries
   `project_members` and `projects` even when the caller is the office or has no advisees. Early-return
   when `rows` contains no `guide`/`guide_chair` stage-1 row, and push the route/stage predicate into
   the query instead of filtering 200 rows in JS (`:300-312`).
3. **`/claims` stats need two aggregate queries, not 100 rows.** Use `count: 'exact', head: true` plus
   `sum(total_amount)` filtered by status (Supabase RPC or a view), then paginate the table. Add a
   composite index `claims(status, submitted_at)` — only `claims_status_idx` exists (`0007:40`).
4. **`loadCommittees` fetches every member row to count.** `admin/committees/page.tsx:236-250` pulls
   all `scholar_committee_members` for the page's committees; a `group by committee_id` count (or a
   `committee_member_counts` view) removes the transfer entirely.
5. **Sign receipts per click, not per page.** `[id]/page.tsx:119-128` mints 60-second URLs for every
   receipt on render; a reviewer opening the second receipt after a minute gets "Receipt unavailable".
   A route `/claims/[id]/receipt/[itemId]` that authorises and redirects to a fresh 60-second URL
   fixes both the UX and the over-signing.
6. **Do not sign every progress PDF on every render.** `progress/data.ts:199-205` signs all of a
   scholar's reports for 300 s on each visit; sign on demand behind a route, as above.
7. **Fold role grants once.** `progress/data.ts:57-74` and `_lib/data.ts:48-68` both read `user_roles`
   with the service client and fold in JS; one query with `bool_or`/`array_agg` (or a
   `live_user_roles` view) replaces the loop and the 12 `isLiveGrant` copies.
8. **`loadScholarProgress` N+1 on guides.** `guideNameFor` (`progress/data.ts:129-153`) does two
   queries per scholar; `guidesFor` already exists in `_lib/data.ts:182-214` and does it in two
   queries for the whole page.

---

## 5. Domain completeness

Scored against R §4/§7, C §4.4 and the authority matrix (C §6), weighted equally.

| Area | Score | Basis |
|---|---:|---|
| Claim creation with receipts | 85 % | Strong validation and rollback; no date bound, no yearly-once, no bank block (M12, gap 6) |
| Routing (office / guide / PI / chair) | 75 % | Chain matches U:86-92; no chair for bills/faculty, PI mail wrong, no-guide dead end (M2, M3, M7) |
| Decision state machine | 55 % | Stage guard is good; no rounds, window blocks decisions, no sanction (H3, M11, gap 4) |
| Return / resubmit / correction | 20 % | Resubmit is a timestamp only; no edit anywhere (H1, H2) |
| Claim evidence and print record | 40 % | Trail in DB but absent from the PDF; mislabelled signatories (H6) |
| Yearly window / freeze / grace | 60 % | UI + RLS exist; one-way report freeze, no per-person UI, no reminder (H5, L6, gap 10) |
| Progress submission | 70 % | Upload, audit, cleanup good; no period discipline (M16) |
| Progress decision | 45 % | Guide/office only, no attribution, no committee, return is terminal (H4, H7) |
| Committee management | 70 % | Create/add/rotate/close are careful; close is irreversible in UI; tokens never expire (M14, M15) |
| Committee review (external/internal) | 35 % | Read-only page; no majority, no outcome, no review count (gap 7, 8) |
| DC/APC mapping and schedule | 30 % | Mapping inverted in TS vs SQL; no schedule or deadline (M8, gap 9) |
| Multi-org / seat correctness in this domain | 40 % | Seat-aware actions, role-only pages, org-blind export (M4, M13) |

**Weighted completeness ≈ 55 %.**

Reading: the *plumbing* (RLS, receipts, upload validation, atomic create, stage guards) is better
than average; the *record* — what a reviewer, the office or an auditor can later prove — is the weak
half. Every High finding except H5 shares that shape: a state change happens, and the evidence or the
next step does not.

---

## 6. Graph insight

From `graphify-out/graph.json` (3 834 nodes, 12 782 edges) and `GRAPH_REPORT.md`:

- **Two hubs, twelve communities.** `src/server/actions/claims.ts` (degree 55, c51) and
  `src/server/actions/progress.ts` (degree 56, c67) are the highest-degree nodes of the domain, but
  no consumer shares their community: forms are c10, claim detail + PDF route c65, claims list c88,
  claim data/routing c53, report builder c78, committee/progress presentation + data c4, progress page
  c6, committee actions c32, committee forms c12, cycle actions c68. One business domain is spread
  over twelve communities, which is why the same rule exists in three to twelve copies.
- **The duplication is measurable.** three `isAdvisorOf()` nodes (c4, c32, c67) with three different
  predicates; twelve `isLiveGrant()`; eight `todayISO()`; three `isCentre()`; three `mfaPending()`.
  The graph drew them as separate nodes because they *are* separate code — M5 and L2 are the same fact
  seen from code and from graph.
- **`components/claims/routing.ts` (c53) is the only cross-layer contract** in the domain: it is
  referenced by both claim actions, four UI files and two test files, and by nothing in
  `progress.ts` or `committees.ts`. That is exactly why claim routing can be tested and correct
  (`tests/unit/claim-routing.test.ts`) while progress routing is decided a second time in SQL
  (`review_kind_for`) and a third time in `format.ts` — the graph has no edge that would have forced
  them to agree (M8).
- **Cohesion supports the read above.** c4 (committees + progress data, 66 nodes, cohesion 0.07) is a
  presentation-and-read cluster; the write path (`progress.ts`, c67) is elsewhere. The claim detail
  page cluster c65 has cohesion 0.16 and holds both the page and the PDF route — the two places that
  must agree on what counts as evidence, and currently do not (H6).
- **Practical consequence:** any change to "who may decide" touches c51, c53, c65, c67, c32 and c4 —
  six communities, two languages, and (after 0046) one SQL definition that outvotes all of them. A
  single `app.claim_decider`/`app.report_decider` pair, consumed by TS through generated types, would
  collapse c53 + the role branches of c51/c67 into one node and make C1, M5 and M6 structurally
  impossible.
