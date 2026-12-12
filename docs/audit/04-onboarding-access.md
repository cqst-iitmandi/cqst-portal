# Audit 04 — Onboarding, accounts and student access

- **Repo:** `D:\M.Tech\CQST_Portal`
- **Branch / frozen commit:** `feature/cqst-standalone` @ `8eff7b9`
- **Mode:** read-only adversarial audit. No files changed except this report.
- **Coverage:** public `/join` intake, OTP verification, guide decision, office decision,
  office-generated accounts, MTP/internship lifecycle, org/affiliation, profile `org_id`,
  seat authority, exports, migrations 0033/0034/0039/0040/0044/0045/0047/0049/0051/0053,
  `docs/REQUIREMENTS_CQST_NEXT.md`, `docs/IIT_MANDI_CASE_STUDY.md`, `graphify-out/GRAPH_REPORT.md`.

**Headline:** the happy path is genuinely well built — hostile-input parsing, magic-byte
file checks, constant-time OTP compare, a random guide token, an approval lease, RLS-first
org scoping, and a TypeScript mirror of the SQL access predicate. The failures are at the
*edges*: the OTP attempt counter is not atomic, one abandoned application permanently bricks
an institute email, approval is not atomic across two competing staffers, service-role
actions ignore the org plane they claim to honour, and the external-intern path cannot be
completed with an external email address.

---

## Severity legend

| Severity | Meaning |
| --- | --- |
| **Critical** | Trivially exploitable by an unauthenticated attacker, or breaks the core promise of the feature. |
| **High** | Exploitable by a normal authenticated role, or produces a wrong access/account outcome in a normal flow. |
| **Medium** | Data corruption, stranded records, misleading UI, or a latent hole that opens on the second org / seat transfer. |
| **Low** | Copy, defaults, consistency, small correctness drift. |

---

## 1. Bugs

### Critical / High

#### H1 — OTP verification has no rate limit and a non-atomic attempt counter
**Where:** `src/server/actions/onboarding.ts:1222-1301` (especially `1269-1291`).

**Failure path:** `verifyOnboardingEmailAction(ref, code)` is unauthenticated, applies **no
`enforceRateLimit`** (only *submit* and *resend* do — `:971-982`, `:1397`), and the attempt
budget is read-modify-write:

```
const nextAttempts = application.email_otp_attempts + 1   // :1273
... .update(... nextAttempts ...)
    .eq('id', application.id)
    .eq('status','email_verification')
    .eq('email_otp_hash', application.email_otp_hash)      // :1291  (hash is unchanged)
```

The optimistic guard is on the *hash*, which does not change between attempts. N parallel
guesses all read `attempts = 0` and all write `attempts = 1`. The five-attempt budget
therefore becomes ~5 guesses per increment under concurrency, i.e. an effectively unbounded
online brute force of a 10^6 space inside the 15-minute TTL. References are sequential
(`CQST/APP/2026/0001`, minted by `app.set_onboarding_ref()`), so the ref is not a secret:
the attacker only needs the applicant's own ref (it is in every email) or enumerate.

The same path is a DoS: five wrong guesses clear the hash (`:1278-1288`), so anyone holding
a ref can force the legitimate applicant to start over, repeatedly.

**Fix:**
1. `enforceRateLimit('onboarding.verify.ip', address, 10, 900)` and
   `enforceRateLimit('onboarding.verify.ref', reference, 10, 900)` at the top of the action.
2. Make the increment atomic and authoritative:
   `update ... set email_otp_attempts = email_otp_attempts + 1 where id = $1 and status =
   'email_verification' and email_otp_hash = $2 returning email_otp_attempts`, then compare
   the returned value; never write a client-computed count.
3. On exhaustion, **do not null the hash** — leave it until expiry so a resend (already
   rate-limited at `:1397`) is the only reset.

---

#### H2 — One abandoned application permanently blocks that institute email
**Where:** `supabase/migrations/0033_onboarding_and_committees.sql:134-136`;
`src/server/actions/onboarding.ts:1174-1191`; no writer ever sets `withdrawn`/`expired`.

**Failure path:** the uniqueness rule is
`unique (institute_email) where status not in ('withdrawn','rejected','expired')`.
No code path sets `withdrawn` or `expired` (grep: only the CHECK constraint mentions them),
and there is no purge job (`src/app/api/cron/*` never touches `onboarding_applications`).
So a person who submits, loses the verify link, and walks away leaves a row in
`email_verification` forever. Their next submission fails the index with `23505` and the
action returns “An application with this institute email is already in progress”
(`:1184-1190`). Recovery requires a **super_admin** delete (`onboarding-admin.ts:1215`) or
manual SQL. For a centre whose main intake is students, one dropped tab is enough.

**Fix (pick one, all cheap):**
- Add `status = 'expired'` transition driven by `email_otp_expires_at < now() - interval
  '30 days'` in the nightly cron, and exclude it from the index; **or**
- Let a repeat submission from the same institute email *replace* an unverified row
  (`status = 'email_verification'` and `email_verified_at is null`) instead of erroring; **or**
- Give the office (not only super_admin) a “release this email” action that sets
  `withdrawn`, writes an audit row, and preserves the files.

---

#### H3 — Approval can leave a live account and role behind when another staffer rejects
**Where:** `src/server/actions/onboarding-admin.ts:487-502` (claim),
`:967-997` (decision update), `:1086-1120` (reject).

**Failure path:**
1. Staffer A calls approve. The claim update succeeds (`:487-495`).
2. `createUser`, `profiles.upsert`, `user_roles.insert`, advisor/committee rows all succeed.
3. Staffer B calls **reject**. `rejectOnboardingApplication` filters only on
   `.is('office_decision', null)` (`:1118-1120`) — it does **not** check `status =
   'office_review'` and does **not** respect `approval_claim_at`.
4. A's final update `... .eq('status','office_review').is('office_decision', null)`
   (`:980-983`) matches zero rows. A returns “The account was prepared, but another staff
   member closed the application first.”

The result is the worst of both: the application reads **rejected**, the applicant was
emailed a rejection, and an active profile with a live role and a working recovery link
exists. The person can sign in. Nothing rolls the account back.

**Fix:**
- Reject must take the same lease: `.eq('status','office_review').is('office_decision',null)
  .or('approval_claim_at.is.null,approval_claim_at.lt.<stale>')`, or refuse when a fresh
  claim exists (“Someone is approving this; retry in a minute”).
- On the zero-row decision result (`:991-997`), **compensate**: if `createdNewUser`, delete
  the auth user; if not, restore the pre-approval profile snapshot and delete the role grant
  written in this call. Better: move the whole approve step into one
  `app.approve_onboarding(uuid, uuid, text)` plpgsql function so steps 2–5 are a single
  transaction, and keep the claim outside it.

---

#### H4 — Approval silently overwrites an existing user's profile
**Where:** `src/server/actions/onboarding-admin.ts:508-531` (existing-user branch),
`:570-626` (`profiles.upsert`), `:533-535` (`discardNewUser` only for new users).

**Failure path:** if `createUser` reports “already registered”, the action resolves the
existing auth user (`findExistingUserId`, `:282-306`) and proceeds. It then **upserts** a
full profile row derived from the application: `status:'active'`, `full_name`,
`personal_email`, `role_title`, `department`, `affiliation`, `group_code`,
`joined_on: row.joined_on ?? today`, `group_id`, encrypted `phone/address/emergency`, and
`org_id`. Any later failure (`user_roles` insert at `:686-695`, profile error at `:623`)
calls `discardNewUser()`, which is a no-op when `createdNewUser === false` (`:533-535`).
So an application whose institute email collides with an existing staff/student account
rewrites that person's record — and can leave it rewritten with no new role, or with a new
role on top of the old one.

The code's own comment at `:293-296` already admits the orphan-auth-user case exists
(“an earlier approval failed halfway”), which is the same class of partial write.

**Fix:** treat “profile already exists **and** is active with a live role” as a **stop**
condition, like the orphan case at `:523-530`: refuse and tell the office to resolve it in
Accounts. Use `insert` (not `upsert`) for a first approval, and an explicit “merge this
application into account X” action for the collision case, with an audit row.

---

#### H5 — The external-intern path cannot be completed with an external email
**Where:** `src/server/actions/student-access.ts:455-461` (needs an existing active profile);
`src/server/actions/accounts.ts:100-105` (only `ALLOWED_EMAIL_DOMAINS`);
`src/server/actions/onboarding.ts:47-48,183-190` (public path also IIT-only);
`src/lib/env.ts:119-124,160-164`.

**Failure path:** `createInternship(kind:'external')` requires
`findActiveProfile(admin, email)` to return an active profile. The only two account-creation
paths are `createAccount` and onboarding approval, and **both** reject any address outside
`iitmandi.ac.in` / `students.iitmandi.ac.in` (the onboarding schema has the same regex). A
genuine external intern (another university, a summer visitor) has no IIT address, so the
office cannot create the profile, and `createInternship` then answers “No active account
uses that email. Create the account first…” — an instruction that cannot be followed.

This is the one lifecycle `0049` was written for (`0049_student_access.sql:96-99,127-132`)
and it is unreachable for the population it names.

**Fix:** give the office a narrow, audited external-identity path: allow
`createAccount` (or a dedicated `createExternalInternAccount`) to accept a non-IIT address
**only** for `role = 'intern'`, require an end date from a linked internship, set
`must_change_password`, and add a `profiles.email_domain_exempt` audit trail. The database
already supports it (`internships_external_has_end`); only the action gate blocks it.
Also fix the error text so it never points at a flow that will refuse the address.

---

#### H6 — After a seat transfer, the old office holder keeps account and export authority
**Where:** `src/server/actions/accounts.ts:58,236,367` (role-list checks),
`:387-417` (`sendRecoveryEmail` on any profile id),
`src/app/api/export/onboarding/route.ts:182` (role-list check), `:193-198` (service-role read);
`supabase/migrations/0045_multi_org.sql:853-1006` (`transfer_org_seat` does not touch
`user_roles`); `src/lib/authority.ts:29-31` (`canManageOrg` is the seat-aware helper).

**Failure path:** `transfer_org_seat` ends the seat tenure but leaves the outgoing holder's
global `office` grant in place. RLS correctly stops them (`app.is_org_office` returns false
while a live seat exists for someone else), but the action layer never asks RLS for these
three operations:
- `createAccount` gates on `session.roles.includes('office')` and then writes with the
  **service-role** client → the demoted holder can still create accounts with any role below
  office.
- `loadAccountAdministrator` does the same for password-reset links to any profile.
- `/api/export/onboarding` gates on the global role and then reads with the service client →
  the demoted holder can still export every applicant's phone, personal email, DOB, blood
  group and SSH key.

The mirror-image bug is also live: an office holder appointed **only** through
`org_role_seats` (no global role) is blocked by all three, even though the console lets them
in. `session.isOrgOffice` already carries the correct answer; `canManageOrg()` already exists
and is used by `org-seat.ts:86`.

**Fix:** replace every `session.roles.some(ADMIN_ROLES.includes)` in `accounts.ts` and the
role check in the export route with `canManageOrg(session)`, and let RLS refuse the write
rather than the service role pre-empting it. For `sendRecoveryEmail`, require
`canManageOrg` **and** confirm the target is in an org the actor manages.

---

#### H7 — Closing the public form freezes applications already in flight
**Where:** `src/server/actions/onboarding.ts:1226-1228` (verify), `:1387-1389` (resend),
`:1464-1466` (guide decision); flag written at `onboarding-admin.ts:1160-1184`.

**Failure path:** the toggle is documented as “Accept new applications from the public /join
form” (`:1180`, `0033:232-234`). But `onboardingClosed()` is re-checked at the top of
verify, resend and guide-decision. The office closes the form at the end of the admission
window with 30 applications in `email_verification`/`guide_pending`; every one of them now
fails with “The CQST onboarding form is closed right now”, the guide's link is dead, and the
office queue can never see them move. The only way out is to reopen the form.

**Fix:** gate **submission** only. Keep `onboardingClosed()` at `:936` and delete it from
`verifyOnboardingEmailAction`, `resendOnboardingOtpAction` and
`decideOnboardingGuideAction`. If the intent is to freeze the whole intake, add an explicit
second state (e.g. `onboarding.intake_closed`) and show pending applications in the console
as “stranded by closed intake”, with a bulk-withdraw action.

---

#### H8 — Service-role onboarding/assignment reads ignore the org plane (IDOR on org #2)
**Where:** `src/server/queries/onboarding.ts:54-65` (admin client, id only);
`src/server/actions/onboarding-admin.ts:105,416` (page + approve);
`src/server/actions/student-access.ts:585-660,682-752` (extend/end);
`src/app/api/export/onboarding/route.ts:193-199`.

**Failure path:** `requireOnboardingStaff` accepts **any** org's office/chair
(`onboarding-admin.ts:93`) and then `loadOnboardingApplication(applicationId)` reads with the
service-role client and **no `org_id` filter**. `requireStudentAdmin` accepts any org seat
(`student-access.ts:72-78`), and `extendAssignment`/`endAssignment` load the row by id with
the admin client and never compare `row.org_id` to the actor's org. The export reads every
row. RLS already models the correct rule (`0045:1098-1137` scopes `onboarding_read` by
`org_id` and `is_org_office/chair`), so the app is deliberately bypassing a rule the database
already enforces — exactly inverted from the repo's “Postgres is the authority” doctrine.

Today only CQST is seeded, so it is latent; `REQUIREMENTS_CQST_NEXT.md:24` makes “Chair and
office see only their own org's people and records” a non-negotiable.

**Fix:** add a mandatory `orgId` parameter to `loadOnboardingApplication` and filter
`.eq('org_id', orgId)`; in `requireOnboardingStaff`/`requireStudentAdmin` resolve the actor's
managed org ids and refuse when `row.org_id` is not in them (`canManageOrg` +
`session.orgs`). Apply the same predicate to the export query. Add a two-org RLS+action test
(the suite currently has none for these tables).

---

### Medium

#### M1 — An internal internship truncates the person's whole org membership
**Where:** `src/server/actions/student-access.ts:239-289` (`syncMembership` overwrites
`effective_to` on the *single* active membership),
`:523-530` (internal internship passes `kind→'scholar'` and `endsOn`),
`:636-642,730-736` (extend/end do the same).

**Failure path:** membership is per (org, user), not per assignment. Give a PhD student an
internal internship ending 2027-01-31 and their CQST membership now ends that day. When the
internship ends (or is cancelled — `endAssignment` writes `effective_to = today`), the PhD
student's `app.is_org_member()` becomes false. Their role (`phd`) is unconditional, so
`has_active_student_access` still returns true and the shell opens, but every org-scoped read
(profiles, directory, leave, claims, announcements, audit) silently empties. The requirement
says an internal internship “does not change their programme role” (`0049:96-99`).

**Fix:** membership end must be `max(existing effective_to, assignment ends_on)` when the
person holds an unconditional role, and end/cancel must only **shorten** a membership that
the assignment created. Concretely: skip `syncMembership` entirely for `kind='internal'`
unless the person has no membership; for external interns keep the current behaviour.

#### M2 — `endAssignment` ignores membership-sync failure
**Where:** `src/server/actions/student-access.ts:698-704,730-736` (`await syncMembership(...)`
with the result discarded).

**Failure path:** the assignment is marked completed/cancelled, the action returns success,
and the membership (and therefore org scoping) still says active. For an external intern the
role is expired at `:738-746`, so portal access still closes; for btech/msc the assignment
predicate closes it. But `is_org_member` stays true, so the former student keeps org-scoped
reads that do not call `has_active_student_access` (org directory names, org units, audit rows
they authored). The other two call sites (`:606,643`) do check.

**Fix:** capture the result and return `failure('Could not close the org membership', …)`
before writing the status, or write status and membership in one `app.end_assignment()`
function.

#### M3 — A failed guide invitation silently strands the application
**Where:** `src/server/actions/onboarding.ts:1347-1364`.

**Failure path:**
```
await sendGuideInviteEmail({...}).catch(() => {})
guideSent = true                     // set even when the send threw
```
The applicant is told “Your guide has been asked to approve”; the office gets a “verified”
notification; the row sits in `guide_pending` with a token nobody received. There is no
resend action for the guide invite (only the OTP resend exists), so the office cannot recover
it from the console at all. Contrast the deliberate fallback for the missing-guide case at
`:1366-1376`.

**Fix:** set `guideSent` only on success; on failure, fall through to the same
`office_review` + `guide_token = null` path used for the missing guide, and push a warning to
the office. Add a `resendGuideInvitationAction` that re-mints the token (and clears the old
one) for an application in `guide_pending`.

#### M4 — The database does not enforce onboarding state transitions
**Where:** `supabase/migrations/0045_multi_org.sql:1113-1137` (`onboarding_write` is a plain
`UPDATE` policy, no column guard); `0033:256-260`.

**Failure path:** any authenticated office/chair can call PostgREST directly with their JWT
and `PATCH onboarding_applications set status='approved', office_decision='approved'` (or set
`guide_approved_at`, `email_verified_at`, `institute_email`, `created_user_id`) without the
server action. It cannot mint an auth account, but it can falsify the record the office and
audit log rely on, and it lets an office user approve an application that never passed guide
review. The action's own header comment (`onboarding.ts:38-41`) claims “the stored status must
still be the one that permits the transition” — true for the action, not for the table.

**Fix:** add `app.guard_onboarding_columns()` (same pattern as `app.guard_profile_columns()`
in `0043:280-332`): allow only the documented forward transitions
(`email_verification→guide_pending|office_review|rejected`,
`guide_pending→office_review|rejected`, `office_review→approved|rejected`) and freeze
`institute_email`, `guide_id`, `role_key`, `email_verified_at`, `guide_approved_at`,
`created_user_id` after insert. Service-role writes (no `auth.uid()`) stay unrestricted, so
the actions keep working.

#### M5 — The “legacy admin” fallback is unreachable, so office-created accounts lose staff actions
**Where:** `src/server/actions/onboarding-admin.ts:94-98`; `student-access.ts:74-78`;
`src/server/auth/session.ts:225-230` + `src/lib/org.ts:210-231`; `accounts.ts:111-150` (no
`org_memberships` insert).

**Failure path:** the fallback requires
`session.orgs.length === 0 && session.orgId === null`. But `getActiveOrg()` returns the CQST
`fallbackOrg()` whenever `listMyOrgs()` is empty (for any non-super_admin), so
`session.orgId` is **never** null for a normal user. `listMyOrgs()` is empty precisely for
accounts created by `createAccount`, which inserts a profile and a role but no membership.
Net effect: chair creates an office account through “New account”; the account can open
`/admin/onboarding` (route guard is role-based) but every decision returns “Only the office,
the chair or an administrator may decide applications”, and `/admin/students` writes are
denied the same way. The fallback branch is dead code, so the comment that it protects
pre-0045 databases is also wrong.

**Fix:** in `createAccount`, insert the `org_memberships` row (resolve the actor's org, or
CQST) in the same block as the profile, and treat a membership failure as a rollback
condition. Separately, delete the unreachable `legacyAdmin` branches and rely on
`canManageOrg(session)`.

#### M6 — Four different guide-eligibility rules
**Where:** `onboarding.ts:596-627` (`prof` only), `onboarding-admin.ts:162-174` (`prof`
only), `accounts.ts:271-304` (`prof` **or** `chair`), `student-access.ts:168-179` (`prof`
**or** `chair`).

**Failure path:** the taxonomy is explicit that the responsibility chair account is
chair-only and “cannot guide” (`onboarding-admin.ts:158-161`,
`src/app/(app)/guide/server/page.tsx:353-355`). Yet `assignAdvisor` and `isLiveFaculty` accept
a live `chair` grant, so an office user can attach the chaircqst account as an MTP guide or
academic advisor through `/admin/advisees` or `/admin/students`, while the public form will
reject the same person. Two screens disagree about the same rule.

**Fix:** one exported predicate, e.g. `isEligibleGuide(roleKeys)` in `src/lib/onboarding.ts`,
used by all four sites, `prof`-only (a chair who also holds `prof` continues to work, because
the chair transfer in `0047:245-267` re-grants `prof` to outgoing chairs).

#### M7 — The guide token never expires and keeps exposing the applicant after a decision
**Where:** `src/server/actions/onboarding.ts:1519-1532` (approve/reject does not clear
`guide_token`); `src/app/join/guide/[token]/page.tsx:50-85`.

**Failure path:** after approval or rejection the token row remains, and the public page
still renders the applicant's name, photograph (signed URL), position, affiliation, dates and
project id. A forwarded mail, a shared inbox or a browser history entry therefore remains a
permanent read of the applicant's photo and details. `scholar_committee_members` has
`token_expires_at` (`0033:163`); `guide_token` does not.

**Fix:** `update ... set guide_token = null` in the decision update, and have the page render
`notFound()` for a consumed token (it already renders a “closed” panel, but only after
fetching and showing the applicant). If a view-after-decision is wanted, keep a separate
non-identifying status token.

#### M8 — MFA / step-up is keyed on global roles, not on seat authority
**Where:** `src/server/auth/session.ts:251` (`mfaRequired = mfaFlagEnabled &&
isPrivileged(roles)`), consumed by `onboarding-admin.ts:69-78`, `accounts.ts:32-40`,
`student-access.ts:55-63`, `export/onboarding/route.ts:187`.

**Failure path:** `isPrivileged` checks `super_admin|chair|prof|office` in
`session.roles`. An office holder appointed only through `org_role_seats` has no global
`office` role, so `mfaRequired` is false and they can approve applications, create accounts
and export PII without second-factor step-up — while a legacy office holder must complete
AAL2. The seat is the authority; the MFA gate is not.

**Fix:** `mfaRequired = mfaFlagEnabled && (isPrivileged(roles) || isOrgOffice || isOrgChair
|| isSuperAdmin)`.

#### M9 — The onboarding export is unaudited, org-blind and wider than any screen
**Where:** `src/app/api/export/onboarding/route.ts:173-198,227-292`.

**Failure path:** a single `GET` returns up to 5000 rows of name, institute email, personal
email, phone, DOB, blood group, emergency contact, residence, SSH public key and the office
note, for **all** orgs, with no `audit_log` row. `REQUIREMENTS_CQST_NEXT.md:245` requires
“Every staff view of another person's sensitive data is access-controlled and audited”, and
`STRUCTURE_GAP_ANALYSIS.md:108` already lists “audit the export” as missing.

**Fix:** add `.eq('org_id', actorOrgId)`, write `action:'onboarding.export'` with row count
and filter to `audit_log` before returning, and drop the SSH key / emergency contact columns
from the default export (make them an explicit “sensitive fields” toggle that is itself
audited).

#### M10 — Project staff are recorded as generic `staff` members
**Where:** `src/server/actions/onboarding-admin.ts:812-826`
(`member_role: 'staff'` for every non-faculty applicant).

**Failure path:** `project_members.member_role` distinguishes `pi, co_pi, jrf, srf, ra,
staff` (`0001_schema.sql:879`). A JRF/SRF/RA approved through onboarding becomes `staff`, so
any view or policy that keys on `jrf|srf|ra` (project staff lists, PI views) will not show
them, and the funding source collected at `onboarding.ts:1146` is discarded for project
membership.

**Fix:** map `funding_source` (`project_jrf_srf` → `jrf`/`srf`) and `role_key =
project_staff` to the correct `member_role`; default only to `staff` when unknown.

#### M11 — A failed approval holds the lease for 15 minutes
**Where:** `src/server/actions/onboarding-admin.ts:487-502` + early returns at `:520,525-529,
545-550,624-626,680-683,692-695`.

**Failure path:** the claim is written before any account step, and none of the early
returns clears `approval_claim_at`. A validation failure (`createUser` error, Linux username
clash, profile error, role error) leaves “Another staff member is already approving this
application” for the next 15 minutes, with no “release” control and no visibility into who
holds it.

**Fix:** a `try/finally` that clears `approval_claim_at/by` on every non-success path (guarded
on `approval_claim_by = gate.session.id`), and surface the holder/time on the detail page.

#### M12 — The detail page offers an Approve button the action will always reject
**Where:** `src/app/(app)/admin/onboarding/[id]/page.tsx:167-174` vs
`onboarding-admin.ts:440-441,460-477`.

**Failure path:** `canApproveRole` only considers `canCreateRole`. For a legacy
`btech`/`msc`/`intern` application in `office_review`, `canCreateRole` is true, so the UI
enables “Approve and create account”. The action then returns the
`legacyRoleApprovalDenial` message (or the “guide no longer holds a live professor role”
message) — both invisible on the page. The office reads this as a broken button.

**Fix:** compute the page gate from the same `legacyRoleApprovalDenial(row.role_key)` and
guide-liveness checks the action uses, and render the reason.

#### M13 — A guide-rejected application shows “not decided” on its detail page
**Where:** `onboarding.ts:1514-1517` (`status:'rejected'`, `office_decision` left null);
`[id]/page.tsx:163,207-211,514-525`.

**Failure path:** `decided = row.office_decision !== null` is false, `ready` is false, so the
Decision card says “The application moves here once the applicant verifies their email and
the guide approves” for an application the guide already rejected and the applicant was
already emailed about.

**Fix:** treat `status === 'rejected'` as decided and render the guide note as the recorded
reason (or set `office_decision` in the guide-rejection path with a distinct
`decided_by`/note).

#### M14 — `resend` is a status oracle over sequential references
**Where:** `src/server/actions/onboarding.ts:1410-1418`.

**Failure path:** `verifyOnboardingEmailAction` deliberately returns one neutral message for
unknown/closed/already-verified (`:1248-1255`), but resend distinguishes “not valid”, “already
moved past email verification”, and “a code was just sent”. With sequential
`CQST/APP/YYYY/NNNN` refs, anyone can walk the range and map which applications exist and
which have advanced — the exact enumeration the verify comment says it prevents. It also
lets an attacker probe whether a specific person applied.

**Fix:** return the same message for unknown and advanced; only reveal the wait-minute hint
for a row in `email_verification` (the attacker already proved the ref is valid there).

#### M15 — The public join page ships every group and project to anonymous visitors
**Where:** `src/app/join/page.tsx:78-109`; consumed by `onboarding-form.tsx:165-166`.

**Failure path:** the page fetches **all** `prof_groups` and **all** `projects`
(`id, code, title, agency, pi_id`) with the service client and passes them as RSC props. The
client only *displays* the ones matching the selected guide, but the full list is in the HTML
payload: every project code, title and funding agency in the centre, visible to anyone who
views source, before choosing a guide. The filter is presentation, not disclosure control.

**Fix:** fetch projects/groups only for the applicant's chosen guide via a small
authenticated-by-flag server action after guide selection, or filter to the listed faculty
server-side and accept that the list is identical either way — but do not send rows the form
cannot show.

---

### Low

| ID | Location | Issue | Fix |
| --- | --- | --- | --- |
| L1 | `src/app/(app)/admin/students/page.tsx:53` | `row.expires_at > now` compares ISO strings (`+00:00` vs `.000Z`); lexicographic compare is wrong at the boundary, so a recently-expiring faculty grant can be filtered in or out incorrectly. Every other site uses `Date.parse` (`join/page.tsx:23-27`, `session.ts:77-81`). | Reuse one `isLiveGrant()` helper. |
| L2 | `src/app/(app)/admin/onboarding/page.tsx:162,167` | Toggle renders `flag?.enabled ?? true`; the server fails **closed** (`onboarding.ts:521-534`). A missing flag shows “Accepting new applications” while submissions are refused. | Default to `false` in the UI, matching the server. |
| L3 | `src/app/(app)/admin/users/new/page.tsx:28`, `src/components/admin/create-account-form.tsx:71,165` | Copy promises “a temporary password … emailed” and “Create account and email password”; the action never sets or emails a password (`accounts.ts:16-21,110-115,387-417`). | “A single-use link to choose a password”. |
| L4 | `src/components/onboarding/copy.ts:95-96` | `verifiedFaculty` claims “your professor account has been created”. Dead branch (`autoApproved` is always false) but wrong if ever wired. | Remove the branch or make it say “the office will review”. |
| L5 | `src/server/auth/session.ts:163` | `primaryRole = roles[0] ?? 'phd'` labels a role-less account `phd` in `audit_log.actor_role` while `roleLabel` says “Awaiting role assignment”. | Use a nullable `primaryRole` or a `'none'` sentinel and write `null` to the audit. |
| L6 | `src/server/actions/onboarding.ts:374-393` | `joinedOn`/`tenureEnd` are validated as dates but not against today; a past-ended tenure is accepted and stored, and nothing expires access from `profiles.tenure_end` for phd/postdoc/project_staff. | Require `joinedOn <= today` and, if tenure is enforced, `tenureEnd >= today`; otherwise label the field “as declared” and stop implying expiry. |
| L7 | `src/server/actions/onboarding-admin.ts:1215-1240` | Deleting an application frees the email index while the account remains; a later re-application re-enters the `findExistingUserId` overwrite path (H4). | Block delete for `approved` rows, or require the account to be resolved first. |
| L8 | `src/server/actions/onboarding-admin.ts:660-670` | Avatar copy is best-effort `upsert` into a **public** bucket with no scan; the original 2 MB photo is also retained in the private `documents` bucket forever. | Acceptable, but document retention and consider re-encoding to strip EXIF. |

---

## 2. Must-have gaps

1. **Guide approval is email-only.** No in-portal queue, no resend, no expiry, no
   “guide unreachable” escalation except the narrow no-guide branch (`onboarding.ts:1366`).
   A lost mail = an application that cannot move. Requirements assume the guide is the first
   gate; the portal never lets a signed-in professor perform it.
2. **External intern identity.** See H5 — the external path cannot be exercised with an
   external address, so the headline capability of `0049` is not demonstrable end-to-end.
3. **Atomic approval.** H3/H4/M11: the account, role, membership, advisor rows and the
   decision are five independent writes with no transaction and no compensation for an
   existing user.
4. **Onboarding state machine in the database.** M4 — the repo's own doctrine (“Postgres is
   the authority”) is not applied to this table, although it is applied to profiles, claims
   and TA duties.
5. **Retention / deletion.** No purge for abandoned applications, no TTL on OTP hashes, no
   deletion of `documents/onboarding/<id>/*` even when the record is deleted
   (`onboarding-admin.ts:1233-1238` keeps files by design), no policy for rejected
   applicants' ID scans. `REQUIREMENTS_CQST_NEXT.md:309` (Phase 6) is unstarted.
6. **RLS/action tests for this domain.** `tests/rls/rls-suite.mjs` has **zero** assertions
   for `mtp_students`, `internships`, `org_memberships`, and only one read-only onboarding
   check (`:1513-1535`). No deny tests for a lapsed student, no cross-org test, no write
   test. This is a direct breach of the repo's definition of done (“allow **and** deny cases
   for the affected tables/roles”).
7. **Office-generated accounts create no membership.** M5 — and no test catches it because
   there is no action-level test for `createAccount`.
8. **Seat authority is not used consistently.** H6/M8: pages and RLS are seat-aware;
   `accounts.ts`, the export route and MFA are not.
9. **Tenure-based expiry for postdoc/project\_staff.** `profiles.tenure_end` is collected,
   displayed and never enforced; `has_active_student_access` exempts those roles. A postdoc
   who left two years ago keeps a live portal account until the office blocks it manually.
10. **Export auditing.** M9 — the single widest PII read in the domain writes no audit row.

---

## 3. Improvements

- **One place for guide eligibility.** `src/lib/onboarding.ts` already owns role taxonomy;
  add `isEligibleGuide(roleKeys)` and `isEligibleSupervisor(roleKeys)` and delete the four
  copies (M6).
- **`canManageOrg` everywhere.** Grep shows `ADMIN_ROLES.includes` in three actions; replace
  with the seat-aware helper and add a lint rule or a unit test that fails when
  `hasAnyRole(..., ['office'])` appears in `src/server/actions/`.
- **Return the lease holder in the UI.** The detail page has `approval_claim_at/by` in
  `loadOnboardingApplication`'s column list but never renders it; showing “A. is approving
  (started 2 min ago)” removes the confusing duplicate-button race.
- **Server-side filtering in the console.** `admin/onboarding/page.tsx:54-81` loads 500 rows
  and filters in memory. Move `q`/`status` into `.or('full_name.ilike…,institute_email.ilike…,
  ref.ilike…')` with pagination; the export already pages at 5000.
- **Reuse the email outbox for decision mail.** `onboarding-admin.ts:322,353,385` calls
  `getEmailProvider().send` directly while the intake uses `queueAndSendEmail`. Approval and
  rejection mail is therefore absent from the ledger and has no retry; the intake comment at
  `onboarding.ts:1206-1208` explains why the outbox matters.
- **Surface applicant-facing state.** A rejected applicant whose guide rejected the
  application cannot see the guide's note on any page (only the email at
  `onboarding.ts:872-907`). Add `/join/status?ref=` behind the OTP, or at least say so in the
  rejection mail.
- **Withdrawal.** No applicant-initiated withdraw exists, which is also the cheapest fix for
  H2. A signed link (`/join/withdraw?ref&token`) that sets `withdrawn` closes both the email
  lock and the retention question.
- **Normalise the two “other” branches.** `affiliation === 'other'` and
  `ONBOARDING_ORG_UNITS` are unreachable in the form (`onboarding-form.tsx:552-581` has one
  option; `onboarding.ts:280-286` still handles it). Either delete the dead branch or add
  “Other institution” back as an explicit office-reviewed choice.
- **Make `requested_resources` meaningful.** The form hard-codes `['portal']`
  (`onboarding-form.tsx:221`) but still renders “Software you use on the server”
  (`:1086-1092`) and the approval keeps a full provisioning branch
  (`onboarding-admin.ts:902-964`) that can never run for a new application. Either offer the
  compute/NAS request (and require the Linux fields the preflight expects) or drop the
  server section and mark the provisioning code legacy-only.

## 4. Optimizations

- `onboarding-form.tsx` is a 1274-line client component holding every branch's state; only
  one branch renders. Split into `<IdentityStep>`, `<FacultyStep>`, `<ScholarStep>`,
  `<FilesStep>` and keep the payload builder in a shared module; the current form re-renders
  20+ controlled fields on every keystroke in the identity section.
- `findExistingUserId` (`onboarding-admin.ts:282-306`) can scan 20 × 1000 auth users on every
  approval of an existing address. Cache the result per request and short-circuit with the
  `profiles.email` lookup (which already exists at `:285-291`); only fall through to
  `listUsers` when the profile row is missing, which is the orphan case it was written for.
- `officeRecipients` (`onboarding.ts:547-589`) fetches every office grant and filters in JS;
  add `.or('expires_at.is.null,expires_at.gt.now')` and `.limit(MAX_OFFICE_RECIPIENTS)` in
  SQL.
- `loadOnboardingApplication` selects 68 columns including `email_otp_hash` and `guide_token`
  for every page render. Split into a list projection and a detail projection; the hash and
  token have no business leaving the row.
- The `/join` page uses the service client for three queries it could serve from one joined
  read of live-prof profiles + their groups/projects, or from `org_units`.

---

## 5. Domain completeness

Judgment against `REQUIREMENTS_CQST_NEXT.md` §4–§6 and the `0049` comment block. Weights
reflect what the domain is for (getting the right person in, and only for as long as they
belong).

| Capability | Weight | Score | Why |
| --- | --- | --- | --- |
| Public intake & validation | 15% | 90% | Hostile-input parsing, magic-byte files, size caps, role/affiliation resolution, IIT-only addresses. Loses points for the dead `other` branch and the wide anonymous project/group payload (M15). |
| Email OTP verification | 10% | 55% | Correct hash, constant-time compare, TTL, resend proxy. Destroyed by H1 (no rate limit, non-atomic counter) and M14. |
| Guide approval | 10% | 45% | Token flow works and is privacy-scoped. No portal queue, no resend, no expiry, no mail-failure recovery (M3/M7). |
| Office decision & account creation | 20% | 50% | Complete happy path with a lease and audit. Non-atomic (H3), destructive on collision (H4), lease not released (M11), state machine unenforced (M4), org-blind (H8). |
| Office-only MTP / internship lifecycle | 15% | 50% | Tables, dates, extend/end and the access predicate are right. External interns unreachable (H5), membership truncation (M1), silent sync failure (M2), no milestones/evaluation/certificate (`STRUCTURE_GAP_ANALYSIS.md:101` W5). |
| Access expiry | 10% | 80% | The SQL predicate and its TS mirror agree and are unit-tested; inclusive end dates, cancel-instant. Gaps: tenure not enforced for postdoc/project\_staff, membership drift (M1/M2). |
| Org / affiliation fidelity | 10% | 40% | Correct single-org seed and shape. Service-role actions bypass the org plane (H8), seats ignored by actions/MFA/export (H6/M8), no second-org test. |
| Audit & retention | 5% | 35% | Approve/reject/toggle are audited with before/after. Export and document reads are not; no retention or cleanup (H2). |
| Tests | 5% | 50% | Strong pure-rule unit tests (`student-access`, `onboarding-affiliation`, `onboarding-admin-policy`). Zero RLS coverage for 0049/onboarding writes/org, zero action tests. |
| **Weighted** | **100%** | **≈58%** | Working single-org happy path, weak at failure modes, org boundaries and lifecycle edge cases. |

---

## 6. Graph insight

From `graphify-out/GRAPH_REPORT.md` (3834 nodes / 12782 edges, no import cycles):

- **`createAdminClient()` is the #3 god node (210 edges) and the highest-blast-radius
  surface in this domain.** Every write in `onboarding-admin.ts` and `student-access.ts`,
  and every read in `queries/onboarding.ts` and the export route, goes through the
  service-role client. That is exactly why H3/H4/H6/H8 exist: once the action holds the
  service client, RLS — the thing the repo calls the authority — is no longer in the path.
  The graph shows this structurally: community **20** merges the onboarding admin actions
  with provisioning and email, and community **45** merges the student-access actions with
  the admin forms; both are adjacent to `createAdminClient` rather than to the policy layer.
  Treat “service client + hand-rolled check” as the review hotspot, not the SQL.
- **`requirePageAccess()` is #5 (180 edges) and is the only guard.** The seat-authority bug
  (H6/M5) is visible as a graph shape: `accounts.ts` (community **77**) sits behind
  `requirePageAccess` but does **not** connect to `canManageOrg` (community **68**/
  `authority.ts`). Pages and `org-seat.ts` do. The edge that is missing is the bug.
- **Community 19 (“VerifyEmailPage, VerifyEmailForm, decide, onResend”) has no edge into the
  auth/session community**, which confirms the design intent (public, unauthenticated) and
  also explains H1: no session means no role gate, and the only protection left is the
  attempt counter. Community **90** (`GuideDecisionPage`) is likewise isolated — correct, but
  it has no edge to an expiry or revocation concept either (M7).
- **Community 43 (`AdminOnboardingApplicationPage`) reads through community 20's
  service-role loader**, not through the `onboarding_read` policy node, which is the
  structural signature of H8.
- **The test graph has no edge from `tests/rls/rls-suite.mjs` to `mtp_students` /
  `internships` / `org_memberships`.** The only onboarding test node is a zero-inside-
  transaction read check. That absence is the clearest signal that the 0049 access boundary
  is specified and unit-mirrored but never exercised against the database.

---

## 7. Verified correct (so the fixes above stay scoped)

- Public form cannot submit `btech`/`msc`/`intern`: rejected three times
  (`onboarding.ts:197-202`, `:953-959`, `lib/onboarding.ts:84-89`).
- `onboarding.enabled` is super-admin-only at all three layers: UI
  (`admin/onboarding/page.tsx:50,161-173`), action (`onboarding-admin.ts:1168-1170`),
  policy (`0051:26-30`).
- File type is decided by magic bytes, not the MIME header or extension
  (`onboarding.ts:119-142,1054-1070`); failed inserts clean up uploads (`:1182-1184`).
- OTP is a SHA-256 hash compared in constant time; the raw code is never stored, and the
  mail ledger redacts it (`:719-729`).
- Guide/co-guide/TA-guide must be distinct and live, and both the public submit and the
  office approve re-check liveness (`onboarding.ts:1031-1051`,
  `onboarding-admin.ts:460-477`).
- Faculty are not auto-approved despite the self-declared role
  (`onboarding.ts:1334-1340`).
- Access ends by predicate, not deletion, and the TS mirror matches the SQL exactly
  (`0049:165-239` vs `src/lib/access.ts:206-278`), with cancel-instant and inclusive
  end-of-day behaviour covered by tests.
- `org_memberships` is the read authority in RLS, and `profiles.org_id` cannot be used to
  escalate: `profiles_update_self` re-checks `is_org_member` on the new row (`0045:1045-1057`)
  and `app.guard_profile_columns()` freezes `affiliation`/`group_id`/identity fields
  (`0043:280-310`).
- Super-admin deletion of an application is audited with the row snapshot
  (`onboarding-admin.ts:1242-1261`).
