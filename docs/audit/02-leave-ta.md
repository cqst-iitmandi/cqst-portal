# Audit 02 — Leave, approvals and TA duties

- **Repo:** `D:\M.Tech\CQST_Portal`
- **Branch / frozen commit:** `feature/cqst-standalone` @ `8eff7b9`
- **Mode:** read-only adversarial audit. No files outside this report were changed.
- **Evidence:** every listed file was read end to end, plus the migrations that own the
  authority (`0001`, `0002`, `0015`, `0027`, `0032`, `0043`, `0044`, `0045`, `0046`,
  `0050`, `0052`) and the RLS suite (`tests/rls/rls-suite.mjs`). The findings below are
  static/code-path findings; no live database or browser was exercised. Where a finding
  depends on the database's behaviour, the migration text is cited.

**Verdict.** The happy paths work: a scholar goes guide → chair, a project member is
closed by the PI in one stage on the portal, the freeze restrictive policies bite, the
exemption lowers `total_days`, and the printed record carries a verifiable hash chain.
The module is **not** production-auditable yet. The largest problems are not missing
screens; they are (a) the leave *policy* living only in TypeScript while Postgres accepts
the same transitions, (b) at least four independent implementations of who may decide, (c) a
decision-evidence chain that does not bind the decided dates/days and an audit log that
the leave actions never write, and (d) a project-member/single-stage model that the UI
and the printed form still describe as a two-stage scholar chain.

Severity: **P1** = normal use breaks a statutory rule, authority or evidence claim;
**P2** = wrong outcome, dead end or silent gap on a real path; **P3** = polish, dead code,
UI/DB mismatch with a clear error. No P0 (unauthenticated / cross-tenant takeover) found.

---

## 1. Domain completeness

Scored against the contract in `docs/REQUIREMENTS_CQST_NEXT.md` §4–§7,
`docs/IIT_MANDI_CASE_STUDY.md` §4, `docs/ORDINANCE.md` and `docs/USE_CASES.md` §2.

| Area | Weight | Score | What is actually there |
|---|---:|---:|---|
| Authority routing (guide/chair, PI, co-guide, faculty/office, seats) | 20 | 60% | SQL route is right, but four implementations disagree; chair can act at stage 1; primary-guide fallback defeats PI-only; email path has no route at all; seat-only office fails the raise-back trigger. |
| Leave policy (quota, notice, caps, documents, overlap, clubbing, bridge) | 15 | 72% | Pure engine is good and unit-tested, but it is not the database's rule; pro-rata and H1→H2 carry are display-only. |
| Workflow (submit, resubmit, cancel, raise-back, exemption, freeze) | 15 | 65% | Portal transitions work; applicant can bypass validation through PostgREST; proxy raise-back is a dead end; exemption changes a decided total. |
| Evidence & records (hash, audit, print, Dean block, verify, PDF) | 15 | 50% | Chain verifies, but does not cover dates/days; no portal audit rows; `integrity_hash` unused; student-only form; Dean block printed while pending. |
| Freeze / windows | 10 | 70% | Restrictive policies and audited set/clear are real; date-only `ends_at` is UTC midnight; reason optional; emailed decisions bypass freeze. |
| TA duties | 10 | 45% | Allocation + incharge sign-off exist; not linked to leave; no professor check, no self-guard, no overlap/load, non-atomic seat handover. |
| Notifications / email | 5 | 35% | Best-effort portal mail works; PI never notified; TA never notified; subjects double `CQST/`; signed-action route has no producer. |
| UI / copy / time | 5 | 55% | Good visual system; timestamps rendered in UTC without a label; project single-stage mislabelled "Recommend"; chair proxy dead end. |
| Database enforcement | 5 | 60% | RLS/guards are strong on status and fields; they do not enforce the ordinance rules, and `auth.uid()` null disables the guard on every service-role path. |
| **Total** | **100** | **≈60%** | Functional demo ≈85%; auditable production ≈60%. |

---

## 2. Bugs by severity

### P1

#### P1-1 — The leave ordinance is not enforced by Postgres; an applicant can submit around the server action
**Where:** `supabase/migrations/0045_multi_org.sql:1185-1201` (`leave_requests_update_own`),
`supabase/migrations/0046_authority_freeze.sql:607-710` (`guard_leave_request_update`),
`tests/rls/rls-suite.mjs:609-614` (the test uses the bypass as its setup).

**Failure path.** A signed-in applicant inserts a `draft` (allowed by
`leave_requests_insert`, 0045:1164-1183) and then PATCHes the row with
`status='advisor_review', current_stage=1`. The `WITH CHECK` explicitly allows
`submitted`/`advisor_review`; the guard has no branch for `draft → advisor_review`; and
no trigger applies `validateLeaveRequest`. Result: past dates, 0-day notice, 25 days of
Personal Leave (`maxDaysPerInstance = 21`), a medical request with no document, a second
maternity, clubbed different types, and a broken 21-day stretch all become decidable.
Only the 30-day balance survives, because `sync_leave_balance` + the
`leave_balances_within_entitlement` check constraint still run. The RLS suite performs
exactly this update as normal setup, so the behaviour is currently "expected". This is
reachable with the same public anon key the browser client uses
(`src/lib/supabase/client.ts`); the server action is a convenience, not the only writer.

**Fix.** Put the gate in the database, not only in `submitLeaveRequest`/`resubmitLeave`:
either (a) replace the direct `update_own` path with a `SECURITY DEFINER`
`app.submit_leave(p_request)` / `app.resubmit_leave(...)` that calls a SQL
`app.validate_leave_request(...)` before changing status, or (b) add a `BEFORE UPDATE`
guard that refuses `draft|returned → advisor_review` unless an `app.leave_validation`
record exists for the same attempt. Keep the TypeScript validator for the live calculator;
it should not be the only authority. Update the RLS suite to assert the deny.

#### P1-2 — Emailed decisions would violate several core 0046 authority rules (latent; the token table has no writer)
**Where:** `src/app/api/action/route.ts:293-309` (stage-1 authority),
`:446-452` (expected status), `:721-752` (balance), `:839-847` (advance); no writer of
`email_action_tokens` anywhere in `src/` or `supabase/`.

**Failure path.** `checkApproverAuthority` is a fifth authority implementation. At stage 1
it accepts **any** live advisor (`advisor_assignments` with no `is_primary` and no
`status='accepted'`, lines 297-305) and the **chair** (293-295). It never calls
`app.leave_authority_route`, never checks a project PI, and never checks
`app.is_frozen('leave', applicant)`. On approve it always writes
`status='chair_review', current_stage=2` (839-842), so even a legitimate PI approval is
sent on for a chair decision the model says does not exist. Because the route uses
`createAdminClient()`, `auth.uid()` is null and `guard_leave_request_update` returns
early (0046:618-620): no trigger, no RLS, no freeze policy. Today the route is
unreachable because nothing inserts an `email_action_tokens` row; the moment a producer
is added, a co-guide or the chair can approve a scholar's request and a project member's
request is forced through a phantom stage 2.

**Fix.** Either remove the route and the "decide from email" copy (`rbac.ts:168`,
`PLAN.md:342`) or rewrite it as a thin wrapper over one authority RPC
(`app.can_decide_leave(request, stage)` = `can_approve_leave` + route + freeze), with
stage-1 advance conditional on `leave_authority_route`, `source='email'` audit, and a
named producer. Add `is_primary`, `status='accepted'` and `is_frozen` to the checks in
the meantime.

#### P1-3 — The Chairperson's own leave can never be approved
**Where:** `src/server/actions/leave.ts:333-343` (chair cannot self-submit, office must
raise), `:909-914` (nobody may decide their own request), `data.ts:1063-1068`
(chair routes as `faculty`), `0052`/`0046` `can_approve_leave` stage 2 = chair only.

**Failure path.** The office raises leave for the chair (`canRaiseFor` allows office;
`readApplicantMeta` sees an active applicant). Route = faculty → office stage 1 → chair
stage 2. The office verifies stage 1, then the only stage-2 decider is the chair, who is
the applicant and is refused. The office can only raise the request back, never approve.
The request is permanently stuck unless the platform `super_admin` intervenes. This is
the open item flagged in `USE_CASES.md:108-110` ("do not invent one in code") — but the
code does invent a dead end.

**Fix.** Define the missing chain explicitly. The least surprising options are: office
stage 1 → a live chair **delegate** (if one exists), else a second chair seat, else
`super_admin` with a mandatory reason; or declare the chair's leave out of portal scope
and refuse the proxy with a clear message before the draft is created. Do not leave a
row that no one can close.

#### P1-4 — A proxy request returned by the office can never be corrected
**Where:** `src/server/actions/leave.ts:670-683` (`resubmitLeave` requires
`applicant_id = session.id` and `raised_by = on_behalf_of`), no office resubmit action;
office raise-back at `:929-961`, `:1019-1021`.

**Failure path.** The office raises leave for a scholar
(`on_behalf_of = scholar`, `raised_by = office`). Later the office raises it back
(`status='returned'`, `current_stage=0`). The scholar opens the returned record: the
resubmit card is shown (`leave/[ref]/page.tsx:390-405`) but `resubmitLeave` refuses with
"Ask the office to correct it". The office has no resubmit action. The only exit is the
scholar withdrawing (`cancelLeave` allows `returned`), which loses the request. If the
scholar is not the one who needs to change it, the record is simply stuck.

**Fix.** Allow `canActAsOrgOffice(session)` to resubmit a proxy row (re-validate, bump the
attempt, keep `raised_by`/`on_behalf_of`, add `raised_by_note`), or add an explicit
"office correction" action that reopens the draft. Add an RLS/action test for the
returned-proxy path.

#### P1-5 — A request can be marked approved with no approval row, so the "hash chain" can be empty
**Where:** `supabase/migrations/0046_authority_freeze.sql:679-691` (the guard allows
`advisor_review → approved` for a PI/chair without requiring an approval insert),
`tests/rls/rls-suite.mjs:1763-1777` (the PI test closes the request with **no**
`leave_approvals` row).

**Failure path.** `status='approved'` is a row update. Nothing in Postgres requires a
matching `leave_approvals` row for `approved`, `rejected` or `returned`. A direct
PostgREST update (or a partial server action failure where the insert was skipped) can
produce a closed request with an empty trail. The printed record then says
"No signed decision has been recorded yet" while the status stamp says Approved
(`reports/leave.ts:203, 324-341`). The hash chain proves only the rows that exist.

**Fix.** Enforce the invariant in the database: a `BEFORE UPDATE` branch that refuses a
decision transition unless a `leave_approvals` row exists for `(id, current_stage,
attempt, decision)` (or make the whole decision one `SECURITY DEFINER` RPC that inserts
and updates atomically). Add an RLS test that a bare `set status='approved'` is denied.

#### P1-6 — Portal submissions/decisions write no audit row; every audit write is best-effort
**Where:** `src/server/actions/leave.ts` (no `audit_log` in
`submitLeaveRequest`, `resubmitLeave`, `decideLeave`, `cancelLeave`; only
`:1343-1355` exemption and `:1432-1452` freeze), `src/server/actions/ta.ts:74-96`,
`PLAN.md:736`.

**Failure path.** The append-only, hash-chained `audit_log` is the evidence the PLAN
promises for every action. The main leave mutations never write it. Exemption/freeze/TA
writes log and then `console.error` on failure, so the business row can commit with no
audit row. The result is a ledger that contains freeze and exemption events but not the
submission, the recommendation, the chair sanction or the withdrawal — exactly the
events an auditor asks for. `audit_log_insert` also lets any active member insert a
self-attributed row (`0045:1814-1824`), so the ledger is not independently trustworthy
either.

**Fix.** Make the audit part of the same transaction (a SQL trigger on the domain table,
or an outbox row written in the same RPC), or fail the action when the audit insert
fails. Restrict `audit_log_insert` to `service_role` (actions already use the admin
client) or to a `SECURITY DEFINER` `app.audit(...)` with a pinned action vocabulary.

#### P1-7 — Single-stage project leave is displayed and printed as a two-stage scholar chain
**Where:** `src/app/(app)/leave/[ref]/page.tsx:111` (`chainFor(faculty)` — the
`projectLead` argument is never passed), `:238-245` ("with the faculty advisor"),
`src/server/reports/leave.ts:204-240` (always "Thesis Advisor" + "Chairperson"),
`src/app/(app)/approvals/page.tsx:160-169` (finalStage only when stage 2).

**Failure path.** A `project_staff` member's request is correctly closed by the PI in one
stage (`leave.ts:1011-1015`), but the detail page renders "Faculty Advisor → Chairperson",
marks the chair stage "Not reached", and the printed official record has a "Thesis
Advisor" signature row (which is the PI's name, mislabelled) and a "Chairperson — Pending
sanction" row for a request that needs no chair. In the queue the PI's approve button
says **"Recommend"** and `finalStage=false`, yet pressing it closes the request. An
auditor reading the record cannot tell that the PI was the final authority.

**Fix.** Derive the chain once: `leaveAuthorityRoute(applicantMeta.roles)` →
`faculty | guide_chair | project_lead`; pass it to `chainFor`, the timeline, the queue
label and `buildLeaveRecordDocument`. For `project_lead` print "Project PI — final" and
omit the chair row; for `faculty` print "Office verification" and "Chairperson". Set
`finalStage` for a single-stage route and use "Approve — final".

#### P1-8 — `approval_signature` does not cover the decided content; `integrity_hash` is never written
**Where:** `supabase/migrations/0001_schema.sql:1220-1250` (signature inputs),
`PLAN.md:505` ("over the canonical request summary, the approver, the timestamp, the
comment, and the previous decision's hash"), `0001:257` (`integrity_hash` column, no
writer), `leave.ts:1315-1326` (office can change `total_days` after a stage-1 decision).

**Failure path.** The signature covers `request_id, stage, attempt, approver, decision,
comments, decided_at, prev` — but **not** `starts_on`, `ends_on`, `total_days`,
`leave_type` or `reason`. The office bridge exemption changes `total_days` while the
request is at `advisor_review`/`chair_review` without bumping the attempt, so the stage-1
signature remains "valid" over a request whose chargeable days are now different. The
same is true of any future office edit. The public verifier therefore proves "this person
clicked approve at this time", not "this person approved these dates and this many days".
`integrity_hash` is dead, so there is no request-level seal either.

**Fix.** Compute a canonical request digest (type, dates, half-days, total, reason) and
include it in `app.approval_signature` (or store it in `leave_approvals` and include it),
recompute it in `verify_approval_chain` and the public verifier, and write
`leave_requests.integrity_hash`. An exemption that changes the total after a signature
must bump the attempt and re-open the prior stage.

### P2

#### P2-1 — A self-declared medical verification is silently discarded
`request-form.tsx:794-802` offers "Institute Medical Officer verification obtained" and
sends `medicalOfficerVerified`; `0043_audit_hardening.sql:191-199` forces it to `false`
for a self-applicant on insert. The record then prints "Medical Officer verified:
Pending" forever (`leave/[ref]/page.tsx:519-529`), and no office action can set it. The
applicant's checkbox is a lie either way. **Fix:** add an office verification action
(or drop the checkbox and state that the certificate is the only evidence), and print
the office's verification with actor/time.

#### P2-2 — The weekend/holiday exemption is invisible on the record and can change a decided total
`LEAVE_COLUMNS` (`data.ts:87-95`) and `LeaveRecord` omit `office_exempt_weekends`,
`exempt_days` and `bridge_exempt_requested`; `grantBridgeExemptionAction`
(`leave.ts:1315-1326`) reduces `total_days` and audits it, but the record/print only show
the reduced total. The "Quota" line on the printed form even says the days are drawn from
the 30-day pool (`reports/leave.ts:171-177`) with no exempt-day explanation, and the
office controls keep offering "Accept exemption" after it was applied. **Fix:** select and
render `exempt_days`, show "N weekend/holiday day(s) exempted" on screen and print, and
hide/disable the control once `office_exempt_weekends` is true.

#### P2-3 — The PI/scholar authority fallback lets a guide close a project member's request
`0046:563-564` returns true for `app.is_primary_guide_of(v_applicant)` even when a project
lead exists, despite the comment saying the guide is a fallback; `data.ts:726-732`
reaches `isProf && isAdvisee` for the same person. So a project member who also has a
primary guide can be closed by either the PI or the guide, contradicting "PI is final /
PI outranks Co-PI". **Fix:** in the `project_lead` branch, allow the guide only when
`app.project_lead_for(v_applicant) is null`; mirror that in `mayDecide`.

#### P2-4 — The queue shows the chair a decision the database will refuse for a project member
`data.ts:711-733` returns true for `isChair` at every stage, while
`0046:558-570` excludes the chair from the project route. Note: the audit brief names a
`leave_requires_chair` function; **no such function exists** in 0043–0052. The "chair is
required" rule is inlined in `can_approve_leave` (`0046:601-602`) and the trigger
(`0046:687`), which is exactly why the TypeScript mirror can drift from it.
`loadLeaveQueue` therefore puts
a project member's request in the chair's "Awaiting your decision"; the chair fills the
form and gets a raw RLS error from `decideLeave` (`leave.ts:999-1006`). **Fix:** pass the
route into `mayDecide` (or call `can_approve_leave`/a route RPC), and make the chair a
read-only viewer for project requests.

#### P2-5 — `hasActivePrimaryAdvisor` ignores `status='accepted'`, creating a parkable request
`readApplicantMeta` (`data.ts:507-520`) counts a primary assignment regardless of
`status`; the decider path `applicantFacts` (`data.ts:794-808`) and SQL
`has_primary_guide` (`0046:42-58`) require `status='accepted'`. A pending/declined
primary assignment lets the scholar submit, then the guide cannot decide and the request
parks at `advisor_review` (the chair can advance it, silently replacing the guide).
`loadLeaveQueue` has the same omission (`data.ts:942-956`, `:971-975`) and can show the
guide a decidable item the action will deny. **Fix:** add `status='accepted'` everywhere
`is_primary` is read, or make the submit action refuse when no *accepted* primary exists.

#### P2-6 — Resubmit validation over-releases days (`HOLDING_STATUSES` is not the balance bucket)
`leave.ts:114-121` includes `returned`, but `app.leave_balance_bucket`
(`0001:1119-1129`) maps `returned` to `none`. `resubmitLeave` therefore subtracts the
returned request's `total_days` from `pending` and from `typeUsedDays`
(`:734-756`), understating the baseline. A larger corrected request can pass validation
and only fail later on the `used + pending <= entitled` constraint, with the generic
"balance or dates could not hold" message. **Fix:** delete `returned` from
`HOLDING_STATUSES` (the set should mirror the bucket exactly), and pass the real balance.

#### P2-7 — Freeze windows use date-only values as UTC instants; the reason is optional and is overwritten on lift
`freeze-form.tsx:116-135` sends `YYYY-MM-DD`; `leave.ts:1474-1487` binds it to
`timestamptz`, i.e. 00:00 UTC. `is_frozen` (`0044:258-278`) activates at
`now() >= ends_at` unless `frozen_at` is set, so a freeze ending "20 Dec" lifts at
05:30 IST on the 20th; with `freezeNow=false` and `ends_at` = today it never activates.
`notes` is optional (`leave.ts:1409`), contradicting the comment at `:1391-1393`, and
`clearLeaveFreezeAction` overwrites the original `notes` with the lift reason
(`:1544`). **Fix:** store `ends_at` as end-of-day IST (or a `date` plus an explicit
instant), require a reason (min 5) to set, preserve the original reason and record the
lift in the audit row.

#### P2-8 — PI and TA recipients are wrong in every leave email
`leaveStageRecipients` (`src/server/email/notify.ts:618-628`) returns the primary
advisor(s) or, when none, the **office**. A pure `project_staff` member usually has no
advisor assignment, so the office is told "awaiting your recommendation" while the PI —
the only decider — is never emailed. The TA supervisor/incharge is never resolved or
notified at all, although `REQUIREMENTS:96-98` and `IIT_MANDI_CASE_STUDY:143` require the
TA Supervisor as a named recommender. **Fix:** make the recipient function route-aware:
`project_lead` → `projectLeadFor(applicant)`; `guide_chair` → primary accepted guide;
`faculty` → office. Add a TA recommender notification/record.

#### P2-9 — Every leave email subject is tagged `[CQST/CQST/LV/...]`
`refLabel = draft.ref` is already `CQST/LV/2026/0042` (`0001:1077-1078`), and the subject
is built as `` `[CQST/${refLabel}]` `` (`leave.ts:581, 604, 815, 837, 1073, 1099, 1221,
1367`). **Fix:** use the bare reference in the subject (`[${refLabel}]`) or strip the
prefix.

#### P2-10 — The printed official form is hard-coded for an M.S./Ph.D. scholar
`reports/leave.ts:152-161` prints "Name of student / Roll number / Programme / Thesis
advisor (guide)" for everyone; `:203-240` always prints a "Thesis Advisor" signature and
a "Chairperson" sanction row; `:326` always titles the form "Leave Form for M.S./Ph.D.
Scholars". A professor's or project staff member's record therefore calls them a
student, leaves the guide blank, and labels the office verifier "Thesis Advisor". The
project-staff form fields (`ORDINANCE.md:36-45`: Project No., PI Name, submitted to SRIC)
and the resumption date (`ORDINANCE.md:40, 66`) are absent. **Fix:** branch the document
on the applicant type/route; add the project and resumption fields.

#### P2-11 — The Dean block claims an endorsement that has not happened, and the balance block is not frozen at decision time
`reports/leave.ts:373-379` adds the "Dean (Academics)" block whenever
`sanctioning_authority='dean_academics'`, even for a draft/returned request, with the note
"Chair endorsement recorded; institute sanction pending/attached". For a pending medical
request that is false. Separately, `:312-321` labels the current balance "Balance at the
Time of Decision"; `officeRow` (`:242-250`) uses the current available days, not the
balance at the moment of sanction. `ORDINANCE.md:69-70` lists this as gap 4. **Fix:**
print the Dean block only after the chair stage is recorded (or print "not yet endorsed");
snapshot the balance when the request is decided (or compute it from the ledger for that
instant) and print that.

#### P2-12 — The pro-rata entitlement and H1→H2 carry are display-only
`proratedEntitlement` (`leave-policy.ts:270-291`) is shown as "informational" and the form
explicitly notes the DB cap is 30 (`request-form.tsx:971-977`); `checkQuota`
(`:501-529`) uses `balance.entitled` (30 from the DB) and `carryForward`, and
`leave_balances` is per academic year with no half-year split. A mid-year joiner can draw
the full 30 days, and the H1 balance never carries to H2, contrary to Clause 3 and the
form's own `balanceHint` (`copy.ts:18-19`). **Fix:** write the pro-rata entitlement into
the balance on onboarding/first request (or compute it in `checkQuota`), and model the
H1 carry explicitly (a half-year balance or a carry row) before claiming it in copy.

#### P2-13 — The TA seat handover is not atomic; the sign-off has no role or self guard
`assignTaInchargeAction` (`ta.ts:164-201`) closes the live seat and then inserts the new
one. If the insert fails (unique index race, lint, network), the centre is left with **no
live incharge**. It also accepts any active profile as holder although the UI calls them
"professors" (`:151-159`), and `decideTaDutyAction` (`:336-363`) checks only
`is_ta_incharge(session.id)` globally, not `duty.incharge_id` (the DB policy does bind it,
so the action fails late) and does not prevent the incharge from approving a duty for
themselves. `allocateTaDutyAction` (`:259-293`) accepts any active account and any guide
id; the RLS test even allocates two overlapping duties to one scholar
(`rls-suite:1933-1940`). **Fix:** perform the handover in one transaction/RPC; require
`prof`/`chair` for the holder (and reject self); bind the decision to `duty.incharge_id`;
add an overlap check and a minimum/maximum load check (`8 h/week` per
`IIT_MANDI_CASE_STUDY:311`).

#### P2-14 — The leave record's correspondence pane is a permanent placeholder
`leave/[ref]/page.tsx:446-460` always renders "No messages yet", although the action
sends mail through `sendPortalEmail` and the email ledger exists
(`email_messages`/`email_outbox`). **Fix:** read the ledger for the request and render the
messages, or remove the card so the record does not imply nothing was sent.

#### P2-15 — `getLeaveByRef` resolves a bare serial ambiguously
`data.ts:383-385` looks up `ref like 'CQST/LV/%/<serial>'` with no year and `limit 1`; the
app links records by `ref.split('/').pop()` (`leave/page.tsx:340, 387`). Two years with
serial 0042 can open the wrong record (or a record the caller cannot read, yielding
`notFound`). **Fix:** link the full reference or the UUID, and make the lookup require the
full `ref` (or year + serial) when the input is not a UUID.

#### P2-16 — Seat-only office cannot raise back an approved request
`decideLeave` accepts `canActAsOrgOffice` (`leave.ts:929-934`), RLS accepts
`app.is_org_office(org_id)` (`0045:1212`), but the trigger's `v_office_raise_back` and
`v_is_privileged` still use the legacy roles (`0046:622, 630-633`). A seat-only office
gets `42501` "Leave requests cannot return to pending or draft states once decided". The
same trigger also fails to recognise a seat-only chair for the `advisor_review →
approved` branch (`0046:687`). **Fix:** switch the trigger to
`app.is_org_office(old.org_id)` / `app.is_org_chair(old.org_id)` / `app.can_manage_org()`
with the same fallback as 0052, and add a seat-only RLS test.

#### P2-17 — Cross-org proxy entry and org-wide freeze are not org-scoped
`listActivePeople`/`canRaiseFor` let an office raise for any directory person
(`leave/new/page.tsx:37`, `leave.ts:315-346`); the inserted row takes
`org_id = app.active_org_id()` (`0045:1164-1183`), so an office in org A can create an
org-A leave for a person in org B, and org A's chair can decide it. `app.is_frozen` treats
every `scope_type='org'` window as global (`0044:265-267`) even though `freeze_windows`
now has `org_id` (0045), so org A's freeze blocks org B. **Fix:** require the applicant's
org membership to match the active org in `submitLeaveRequest`/the insert policy, and add
`w.org_id = app.active_org_id()` (or the applicant's org) to `is_frozen`.

#### P2-18 — `prior_sanction_acknowledged` defaults to `true` in the schema
`leave-policy.ts:1038` uses `.default(true)` while the form initialises it to `false` and
the UI makes it mandatory. A payload that omits the field is stored as acknowledged
without the declaration. The DB column has no constraint either. **Fix:** default
`false`, and require it in the action (the DB insert guard should also force `false` for a
self-insert without a recorded acknowledgement).

### P3

- **Dead state machine.** `canTransition`/`isFinal`/`STAGE_LABELS`/`APPROVAL_STAGES`
  (`leave-policy.ts:322-379`) are used only by tests; the tests assert the stale
  "always ends at the chair" rule (`leave-policy.test.ts:761-764`) that 0046 replaced.
  `TRANSITIONS.returned` says `['submitted','withdrawn']`, but `resubmitLeave` writes
  `advisor_review`. Delete or align; otherwise the documented machine is wrong.
- **`isScholar` misses three scholar roles.** `request-form.tsx:202-204` omits `iphd`,
  `joint_phd`, `mtech_coursework`; those users do not get the "no advisor" gate/label and
  the success screen says "Stage 1 (Office)" (`:475`). The server is correct; the UI is
  not. Also a `project_staff` member is told "Faculty Advisor" although the decider is
  the PI.
- **Raw database errors reach users.** `draftError?.message` (`leave.ts:493`),
  `advanceError?.message` (`:565`), `error?.message` (`:797, 1005, 1046, 1200, 1496,
  1554`), and `ta.ts:184, 200, 298, 428` surface Postgres constraint/RLS text. The repo
  convention puts user strings in `copy.ts`; wrap these in a domain message and log the
  raw error.
- **`isLeaveFrozen` fails open.** `leave.ts:102-107` returns "not frozen" on any RPC
  error. For the proxy path the advance uses the admin client (`:548`), so a transient
  RPC failure plus a concurrent freeze permits the write. Fail closed or use the
  restrictive policy as the only path.
- **Timestamps are printed in UTC with no zone label.** `copy.ts:156-169` deliberately
  renders UTC; `admin/format.ts:20-30` renders the server's local zone. Every screen and
  the printed record shows a time that is 5.5 h off for the users. Render IST and label
  it, or show both.
- **Three definitions of "today" in TA.** `ta.ts:104-112` uses IST, `admin/operations:30-32`
  uses `toISOString()` (UTC), SQL uses `current_date`. Around 00:00–05:30 IST the page's
  "live incharge" and the action's seat can disagree. Use one `todayIST()`.
- **Operations page authority is not the action's.** `admin/operations:97-105` builds
  `canOperate` from legacy roles/`isOrgOffice`/`isOrgChair` but not `isSuperAdmin`; a
  platform super-admin sees "Read-only" while the actions would accept them. `canSignOff`
  is global, not per-duty, so the incharge sees sign-off buttons on duties they cannot
  sign (`ta-duty-actions.tsx:68`); the action then errors.
- **`TA_SCHOLAR_ROLES` excludes `project_staff`/`mtech_coursework`** (`admin/operations:28`),
  so the form cannot allocate a duty to a project-funded TA, although the action accepts
  any active account.
- **`readAllTypeUsage` swallows errors** (`data.ts:282`), so the live calculator may show
  "ready" for a sub-cap/lifetime violation that the submit action then rejects.
- **List/queue truncation.** `leave/page.tsx:102-109` fetches 100/200 rows and filters in
  JS, so filter counts and "All" are wrong beyond the cap; `loadInchargeAssignments` is
  `limit 20` (`operations.ts:85-95`) and `listAccounts` is `limit 200` with no search, so a
  large org cannot reach a scholar when allocating a TA duty.
- **`leave_requests_select` + `LEAVE_COLUMNS` over-fetch** 40 columns for a list that uses
  8; `readApplicantMeta` makes 3 admin queries plus two name lookups per call and is called
  again on the detail/record pages. Optimise per §5.
- **`leave_attachments` allows insert/delete only in `draft|returned`** (`0015:1728-1741`) but
  the resubmit form has no upload/delete (`resubmit-form.tsx:68-146`). A return asking for
  a *new* certificate cannot be satisfied in the UI.
- **The `delegate` decision and stage 3 are unreachable.** `leave_decision` includes
  `delegate` and `stage` allows 3 (`0001:48, 310`), but no action writes them; a direct
  API can consume the `(request, stage, attempt)` slot with a `delegate` row and stall the
  request. Restrict the enum/policy to the decisions the workflow uses.
- **The contract documents disagree with the code on the chain.** `docs/USE_CASES.md:88`
  says professor/office leave is "office decides — 1 stage" while `REQUIREMENTS:169-170`
  and the code make it office → chair; `USE_CASES:249-251` says the TA incharge "cannot
  approve" although `0044:556-581` now grants exactly that; `PLAN.md:470` says "every
  request goes advisor → chair" although `0046:558-570` gives project members a
  single-stage PI; `IIT_MANDI_CASE_STUDY:261` says project-staff leave is "PI recommends,
  office forwards to SRIC" while the code makes the PI final. These are not harmless:
  P1-7 and P2-13 are implementations of the stale two-stage assumption. Reconcile the
  docs in the same change that fixes the chain.

---

## 3. Must-have gaps (features the contract requires, not bugs in existing code)

1. **TA Supervisor / TA incharge concurrence on leave.**
   `REQUIREMENTS:96-98` ("If a TA supervisor/incharge is named, they are notified and
   their approval is recorded"), `IIT_MANDI_CASE_STUDY:143, 281-282`,
   `ORDINANCE.md:21, 65` (gap 1). Today the name is free text
   (`request-form.tsx:745-773`), not resolved to a person, not notified, not recorded, and
   not printed as a signed concurrence. This is the single most explicit unimplemented
   requirement in the module.
2. **APC/DC recommendation.** The case-study application lists "APC/DC" as a recommender;
   the portal stores only an optional `apcDcNote` (`request-form.tsx:775-785`) and never
   resolves the committee or records a decision.
3. **Medical Officer verification.** The ordinance requires the Medical Officer; the
   portal offers a self-checkbox that the DB discards (P2-1). No office action records the
   verification or the half-rate scholarship consequence.
4. **Project-staff form and SRIC forwarding.** `ORDINANCE.md:31-47` requires Project No.,
   PI name, "Submitted to SRIC Office", and a date of resumption; none is stored or
   printed. `IIT_MANDI_CASE_STUDY:261` says the office forwards to SRIC; the portal closes
   at the PI with no forwarding record.
5. **Chair's own leave chain.** Explicitly open in `USE_CASES:108-110`; currently a dead
   end (P1-3). Decide and document the chain.
6. **H1 → H2 carry and pro-rata enforcement.** Clause 3 and the form's own copy promise
   it; the balance model does not implement it (P2-12).
7. **Duty resumption date and post-leave closure.** `ORDINANCE.md:40, 66`; the status
   machine has `active`/`completed` but nothing transitions an approved request to
   `active`/`completed`, and no resumption date exists. The record can stay `approved`
   forever and the "on leave/completed" statuses are dead.
8. **Signed-action email producer.** `email_action_tokens` has no writer; the templates
   preview `/api/action?t=preview-token` (`emails/leave-request.tsx:150`) but every real
   action email links to `/approvals` instead. Either implement issuance (with the P1-2
   fixes) or remove the claim and the dead route.
9. **Correspondence on the record.** The email ledger is not surfaced (P2-14), so an
   official record cannot show what was sent to whom.
10. **Exemption reversal / visibility.** No un-exempt action and no record field (P2-2);
    an office mistake is permanent.
11. **Delegation management.** `leave_delegations` is read by the decision path and RLS
    (`data.ts:751-766`, `api/action:190-215`) but there is no action/UI to create or revoke
    a delegation. The capability exists only in SQL.
12. **Freeze scheduling and post-hoc grace.** The form has no `startsAt`
    (`freeze-form.tsx:31-174`) and no action to extend grace after a freeze; the
    "scheduled" state in `windowState` is unreachable.
13. **Per-decision audit export.** `audit_log` exists and the admin viewer reads it, but
    leave decisions do not write to it (P1-6), so there is nothing to export for the
    events that matter.

---

## 4. Improvements (design-level, ordered by payoff)

1. **One authority function, one chain.** Add `app.leave_route(uuid)` and
   `app.can_decide_leave(uuid, int)`; have `leaveAuthorityRoute`, `mayDecide`,
   `chainFor` and `checkApproverAuthority` all call/derive from it (or delete the
   duplicates). The current four implementations are the root cause of P1-2, P1-7,
   P2-3 and P2-4.
2. **Decision as an RPC.** `app.decide_leave(request, decision, comments, source)` should
   insert the approval, update the request, write the audit row and bump the attempt in
   one transaction, after `can_decide_leave` and `is_frozen`. The server action becomes a
   session/format wrapper. This closes P1-5, P1-6, the decision half of P1-8 and the
   rollback-delete in `decideLeave`.
3. **A `leave_events` / outbox table.** Submission, resubmission, withdrawal, exemption,
   freeze and decision are domain events; writing them in the same transaction gives the
   audit, the email ledger and the record's correspondence one source.
4. **Canonical request digest.** Store `integrity_hash` at submission and include it in
   every approval signature; print a short digest on the record next to the seal. An
   auditor can then verify "the same dates/days/reason were approved" from the QR.
5. **Split "operational" from "academic" authority in the form.** The applicant should
   choose the leave type; the system should derive the route, the sanctioning authority,
   the document requirement and the TA recommender. Never trust
   `sanctioning_authority` from the browser (currently a direct insert can set
   `chair` for medical; `0043:196-198` deliberately does not reset it).
6. **Make time a domain concept.** One `todayIST()`, `endOfDayIST(date)` for freezes, and
   an IST formatter for every timestamp. Use `date` columns for date-only inputs and
   `timestamptz` only for instants.
7. **Record templates per applicant type.** Scholar, project staff, faculty/office and
   chair each have different fields and signature blocks; one `buildLeaveRecordDocument`
   with a `kind` discriminator (and a test per kind) prevents the "student" label on a
   professor's sanction.
8. **Treat the RLS suite as the specification.** Add deny tests for:
   `draft → advisor_review` without validation; a bare `approved` with no approval row;
   a co-guide/chair on a project request; a seat-only office raise-back; the chair proxy
   path; the freeze date boundary; the TA handover race. Today the suite's PI test
   *demonstrates* P1-5 rather than catching it.

---

## 5. Optimizations (concrete)

- **Collapse the applicant-context reads.** `readApplicantMeta` (3 admin queries +
  `personName` + `projectLeadFor` = up to 7), `readBalance` (RPC), `readLiveWindows`,
  `readAllTypeUsage`, `isFacultyApplicant` (RPC) are called together on
  `/leave`, `/leave/new`, `/leave/[ref]` and the record. One
  `app.leave_applicant_context(p_user, p_year)` returning roles, status, primary guide,
  project lead, balance, live windows and type usage would cut a page from ~10 round
  trips to 1–2. `readApplicantMeta` is `createAdminClient` per call and should be
  `cache()`d per request regardless.
- **Narrow the list query.** `listLeaveRequests` selects 40 columns for a table that uses
  ref, type, dates, total, status, applicant and submitted. Add a `LIST_COLUMNS` (8) and
  keep `LEAVE_COLUMNS` for the detail/record. This also lets the list page filter
  `status` in SQL rather than fetching 200 rows and filtering in JS
  (`leave/page.tsx:102-119`).
- **Index the chain read.** `listApprovals` orders by `seq`; the indexes are
  `(request_id, decided_at)` and `(approver_id, decided_at)`. Add
  `(request_id, seq)` (or order by `decided_at, seq`) so the record/verify query is an
  index scan.
- **Queue authority in one query.** `loadLeaveQueue` does `namesFor` +
  `leave_faculty_ids` + advisor + delegations + `membersLedBy` (projects + co-PIs) = 6
  round trips. Either keep the bulk sets or add a `public.leave_queue()` RPC returning
  `(request, decidable)` computed by `can_approve_leave`; one authority implementation
  and one round trip.
- **Operations console pickers.** `listAccounts` loads 200 profiles and all their roles,
  then builds `professorOptions`/`scholarOptions` in JS. Add a role-filtered query/search
  (`profiles` + `user_roles` where role in …) so the office can find any scholar and the
  page transfers only the options it shows.
- **Freeze lookups.** `is_frozen` is called per row in policies and per action; with the
  new `org_id` predicate add `(org_id, module, active, ends_at)` and keep the partial
  `where active` index. `windowState` can use the same `is_frozen` RPC instead of
  reimplementing the date comparison in JS.
- **Email idempotency.** `sendPortalEmail` uses one `idempotencyKey` per event/record for
  all recipient batches (`notify.ts:259-263`); with >40 recipients the second batch can
  collide with the first. Include the batch index or the recipient set hash.
- **Static import for the bridge calculator.** `leave.ts:1297` dynamically imports
  `computeBridgeExemption` that is already in the same module graph; remove the dynamic
  import to keep the action bundle small and the type check honest.

---

## 6. Graph insight (from `graphify-out/GRAPH_REPORT.md`)

The graph has 3,834 nodes and 12,782 edges across 153 communities. Three measurements
match the findings above and suggest where to spend the refactor:

1. **The email authority is an orphan.** `checkApproverAuthority()` has exactly one
   inferred edge, to `isRoleKey()` (report line 178-179), and no edge to
   `leaveAuthorityRoute`, `mayDecide` or `canDecideNow`. That is the structural signature
   of P1-2: the fifth authority implementation was never connected to the other four.
   A "god node" for authority is missing; the fix is to make one function the hub.
2. **`createAdminClient()` is the #3 god node (210 edges).** The leave/TA/email paths use
   it for the proxy advance (`leave.ts:548`), applicant metadata, balances, attachments,
   audit and the entire `/api/action` route. Every one of those calls runs with
   `auth.uid() = null`, which makes `guard_leave_request_update` return early
   (0046:618-620) and skips every restrictive policy. The graph explains why the
   service-role paths are invisible to the RLS suite: they are not RLS edges at all.
   Replace the scattered client with one `app.actor_id`-setting wrapper (or a
   `SECURITY DEFINER` RPC) so triggers still run.
3. **Five leave communities, no shared domain hub.** Leave policy (community 304),
   leave data/actions (368/384), records/reports (296), the email action (448) and the
   operations console (244) are separate clusters; the only cross-links are generic hubs
   (`createClient`, `createAdminClient`, `StatusStamp`, `formatMoment`). The "chain"
   concept is duplicated in `approvalChainFor`, `chainFor`, SQL `leave_authority_route`
   and `checkApproverAuthority`, and the "today/live seat" concept in
   `ta.ts:104-112`, `admin/operations:30-44` and SQL `current_date`. The graph predicts
   exactly the drift found in P1-7, P2-3 and P2-4. A `src/server/leave/domain.ts` +
   `app.leave_*` SQL cluster would collapse four of the five communities into one
   testable hub.

---

## 7. What I did not test / residual risk

- No live database, so the findings are from migration text and code; the P1-1 bypass is
  confirmed by the RLS suite's own setup, not by executing it here.
- The email path is unreachable today (no token producer); treat P1-2 as a pre-condition
  for enabling that feature, not a live exploit.
- The `audit_log` forgery (any member can insert a self-attributed row,
  `0045:1814-1824`) is adjacent to this module but is not exercised by it; it matters
  because the leave actions would rely on the same ledger once P1-6 is fixed.
- RLS tests cover the status/field guards and the PI/freeze/TA basics, but not the
  ordinance rules (notice, caps, documents, clubbing, pro-rata, carry) or the seat-only
  and proxy paths. Those are the gaps to add before calling the module auditable.
