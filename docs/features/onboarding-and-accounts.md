# Onboarding and accounts

## 1. Purpose and scope

This domain covers how a new CQST member arrives and how staff accounts are created:

- the public `/join` application with an institute-address (domain) check and a named guide;
- the guide's approve/reject decision;
- the office/chair review and the atomic creation of the identity, profile, role, org membership,
  academic structure and (optionally) a reviewed Linux provisioning record;
- the office's manual account creation and recovery-link flow;
- guide (advisor) assignment.

CQST only. The application form offers CQST and no other school/centre. It creates no mailbox:
an account is a Supabase Auth identity plus a profile. Course-based students and interns are not
on the public form; their accounts and access are handled in
[student-access-mtp-intern.md](./student-access-mtp-intern.md).

## 2. Roles and who can do what

| Capability                            |                                   super_admin                                   |                chair                |         prof          |                    office                    | others |
| ------------------------------------- | :-----------------------------------------------------------------------------: | :---------------------------------: | :-------------------: | :------------------------------------------: | :----: |
| Apply at `/join`                      |                     Public — anyone with an institute email                     |                                     |                       |                                              |        |
| Approve/reject as guide               |                                        —                                        |                  —                  | If named as the guide |                      —                       |   —    |
| Read the application queue            |                                       Yes                                       |                 Yes                 |          No           |                     Yes                      |   No   |
| Approve an application from the queue | Any role below super-admin, plus another super-admin only with an explicit rule | Roles below chair (not super-admin) |          No           | Roles below office (scholars, project staff) |   No   |
| Reject an application                 |                                       Yes                                       |                 Yes                 |          No           |                     Yes                      |   No   |
| Open/close the public form            |                                       Yes                                       |                 No                  |          No           |                      No                      |   No   |
| Create an account manually            |                Any role below 100; super-admin with confirmation                |             Below chair             |          No           |    Below office (scholars, project staff)    |   No   |
| Resend welcome / reset link           |                                       Yes                                       |                 Yes                 |          No           |              Below super-admin               |   No   |
| Assign a scholar's guide              |                                       Yes                                       |                 Yes                 |          No           |                     Yes                      |   No   |
| Delete an application record          |                                       Yes                                       |                 No                  |          No           |                      No                      |   No   |

The office can review an application for a professor only if the office role may create a
professor — which it may not: `canCreateRole(office, 'prof')` is false because `prof` (60) is above
`office` (40). The queue tells the reviewer that a chair or super-admin must decide. This is
deliberate.

`canTogglePublicOnboarding()` is super-admin-only (`src/server/services/onboarding-admin-policy.ts`),
even though the onboarding screen is otherwise an office/chair surface.

## 3. End-to-end flow and states

```
public form ──> guide_pending ──guide approve──> office_review
    │                │                              │
    │                └─guide reject──> rejected     ├─office approve──> approved
    │                                               └─office reject──> rejected
    └─ faculty ──────────────────────────────────> office_review
```

The institute address is the verification: the form accepts only `@iitmandi.ac.in` and
`@students.iitmandi.ac.in`, so there is no emailed code to type. The application is written with
`email_verified_at` set and moves straight to the step that owns it. `email_verification` remains a
valid status and the OTP columns remain in the table so older rows keep working; nothing new enters
that state.

`onboarding_applications.status` also allows `draft`, `withdrawn` and `expired`. No screen creates a
`draft`; the other two are the abandoned-application release path below.

A released application (`withdrawn` by the office, `expired` by the nightly cleanup or by a newer
submission) no longer holds the unique institute-email index, so the person can apply again. The row,
its uploaded files and its audit trail stay.

### 3.1 Submit

- `submitOnboardingAction` (`src/server/actions/onboarding.ts`) is unauthenticated and treats every
  field as hostile.
- The form branch is faculty (`prof`) or a supervised role. The public roles are `prof`, `postdoc`,
  `phd`, `iphd`, `joint_phd`, `mtech`, `mtech_coursework`, `project_staff`. `btech`, `msc` and
  `intern` are absent by design.
- Institute email must be `@iitmandi.ac.in` or `@students.iitmandi.ac.in`. A personal email is
  required as a fallback contact.
- Faculty complete rank, research domains, group name/code, projects, office location, webpage and
  consent declarations. Scholars/postdocs/project staff complete roll/join/tenure, guide, optional
  co-guide, group, project, funding, personal details, academic record, ORCID/Scholar, skills,
  emergency contact, and optional photo/ID uploads.
- Photo ≤2 MB (JPEG/PNG); ID ≤10 MB (JPEG/PNG/PDF); both magic-byte checked. These are the
  action's limits; the framework's Server Action body limit is 1 MB by default and is not raised
  in `next.config.ts`, so a file above ~1 MB is rejected before the action.
- The institute domain is the verification, so there is no code mail and no resend step. Public
  submission is rate-limited through `consume_rate_limit`.
- A duplicate live institute email is refused; withdrawn/rejected/expired rows do not block a new
  application. A row left in the legacy `email_verification` state (no `email_verified_at`) is
  released as `expired` so the address admits the new application.
- The row is inserted with `email_verified_at` set and reference `CQST/APP/YYYY/NNNN`, and in the
  same call:
  - faculty → `office_review` with no guide token; the existing fast path then creates the account
    and emails the temporary password, or the row waits in the office queue;
  - everyone else with a named guide → `guide_pending`, with a `guide_token` of 24 random bytes
    (48 hex characters) and a 30-day expiry, and the invitation mail goes to the guide;
  - everyone else with no guide to ask → `office_review`.
- A guide invitation whose mail fails routes the row to `office_review` instead of leaving it in
  `guide_pending` with a link nobody received.
- A receipt with the reference and the next step is queued to the personal address. A missing mail
  provider does not lose the application: the row exists and the office can act on it.

### 3.2 Verification

- There is no separate verification step. `email_verified_at` is written at submission because only
  the two IIT Mandi institute domains pass the schema and the action.
- `/join/verify` survives as a redirect to `/join` so links in mail sent before the change do not
  dead-end. Legacy rows still in `email_verification` are advanced from the office console with
  **Mark email verified**.

### 3.3 Guide decision

- The guide page is public and token-only. It shows the applicant's name, position, affiliation,
  guide, dates, project and optional photo — no email, phone, file or portal record.
- The token is valid for 30 days (`guide_token_expires_at`, 0065). After a decision or expiry the
  page returns 404 rather than rendering the applicant again, so a forwarded mail is not a
  permanent read.
- A signed-in professor who is named as the guide also sees the application in **Approvals** and
  can decide there without the link. The portal action requires `guide_id = session.id` and a live
  professor grant.
- The office can re-issue a lost or expired invitation from the application page. The old token
  stops working the moment the new one is written; the resend is audited.
- `decideOnboardingGuideAction(token, decision, note)`:
  - `approve` → `office_review`, `guide_approved_at` set, office notified by mail;
  - `reject` → `rejected` with a mandatory ≥5-character note, applicant notified.
- Both paths clear `guide_token` and `guide_token_expires_at`, and both are guarded on
  `status = guide_pending` and `guide_approved_at is null`. A concurrent second decision fails.

### 3.3a Guide invitation mail failure

If the invitation mail throws, the application is routed to `office_review` with no token and the
office is notified. It does not sit in `guide_pending` with a link nobody received. The resend
action recovers a link that was lost later.

### 3.4 Office review

`approveOnboardingApplication` (`src/server/actions/onboarding-admin.ts`) performs a guarded,
multi-step transaction-like flow:

1. Re-check staff authority (office/chair seat or legacy role, AAL2, active account).
2. Require `status = office_review`, email verified, no existing office decision, a known role.
3. Refuse `btech`/`msc`/`intern`: those are created under Administration → Students with an
   assignment.
4. Enforce the role hierarchy; a super-admin application needs a super-admin reviewer.
5. Check the provisioning preflight and that every named guide still holds a live `prof` role. The
   Chair responsibility account cannot guide.
6. Claim the application with `approval_claim_at`/`approval_claim_by`, guarded on
   `status = office_review` and no decision; a stale claim older than 15 minutes is reclaimable.
   This prevents two staffers creating two accounts.
7. Create the GoTrue user (`email_confirm: true`, full name metadata). If the email is already
   registered the action resolves the existing user: an account with a live role is refused, and a
   profile-less or role-less account is attached without rewriting its authority.
8. Insert the profile on a first approval. On an existing profile, write only the descriptive fields
   (title, department, roll, academic metadata); status, email, name, org, group, dates, encrypted
   contact data and the existing role set are preserved. The action never upserts a full row.
9. Insert or update the `org_memberships` row; a new account must get one, and any failure other
   than "already a member" aborts the approval and rolls the account back.
10. Copy the application photo into the public `avatars` bucket and set `profiles.avatar_path`;
    the original stays in `documents`.
11. Grant `user_roles` (idempotent: an existing grant is not duplicated).
12. Build the academic structure:
    - faculty: create/match the `prof_groups` row and code, apply the group admin flag;
    - scholars/postdocs/project staff: accepted primary `advisor_assignments` for the guide and,
      if recorded, a co-guide; project membership where a project was chosen (a JRF/SRF/RA gets the
      matching `project_members.member_role`, not generic `staff`); TA guide where distinct; assign
      the profile's group;
    - create an empty `scholar_committees` shell for committee-bearing degrees.
13. If a Linux username was requested, generate a per-user provisioning script through
    `buildProvisioningScript()` and store it in `server_provisioning` with status `scripted`.
    **The portal never executes it.** A username collision is a warning, not a silent overwrite.
14. Set application `status = approved`, `office_decision = approved`, `decided_by/at`,
    `created_user_id`, `provisioning_status` and the org id; write the audit row. The update is
    guarded on the approval lease held by this staffer, and the row count is checked: if another
    staffer closed the application first, the account work is rolled back instead of left live.
15. Email the applicant a single-use recovery link (no password) and any warnings to the office.
    The lease is released on every path, including a failure.

`rejectOnboardingApplication` requires a reason, honours the same lease, sets `status = rejected`,
records the office decision/note and emails the applicant. It checks the affected row count.

`releaseOnboardingApplication` and `expireAbandonedApplicationsAction` close a row the applicant
abandoned: `withdrawn` with a recorded reason, or `expired` after a retention window. Either frees
the unique institute email and keeps the record and files.

`removeOnboardingApplication` is super-admin-only: it deletes the **application row** (not the
created account or files) and audits the before-state.

### 3.5 Manual account creation and recovery

`createAccount` (`src/server/actions/accounts.ts`) is the office/chair/super-admin shortcut:

- Role must be strictly below the actor's rank; a second super-admin needs explicit confirmation.
- Email must be in `ALLOWED_EMAIL_DOMAINS` (default `iitmandi.ac.in,students.iitmandi.ac.in`).
- Creates the auth user, profile (`status = active`, role title, optional department), role grant,
  `org_memberships` row (so the person can read their org under RLS and hold a seat later) and the
  `account.create` audit row. Group and guide assignment remain separate screens.
- Sends a welcome recovery link. No password is generated or transmitted.
- If the welcome mail fails, the account still exists and the screen says to use Reset password.

`resetAccountPassword` and `resendWelcomeEmail` issue a fresh single-use recovery link through
`auth.admin.generateLink({type:'recovery'})`. The action never sees or sets the password; the
issuance is audited as `account.credential.reset` / `.welcome`.

### 3.5a Account lifecycle

`setAccountStatus` (`src/server/actions/admin.ts`) calls `public.set_account_status()` (0066), the
single writer of `profiles.status`:

```
active ──hold/block/suspend/graduate──> on_hold | blocked | suspended | alumni
on_hold ──activate/block/suspend/graduate──> active | blocked | suspended | alumni
blocked ──activate──> active
suspended ──activate──> active
alumni  (terminal: no transition, no role grant)
```

- The call carries the state the actor saw. A mismatch raises `40001` and the console asks for a
  reload instead of overwriting a concurrent change.
- Only a super-admin may suspend; only an active account can become alumni, never the holder of a
  live office/chair seat (transfer first), and alumni ends the live `org_memberships` rows.
- The office may not act on the chair (the org's final authority) or on a super-admin; the chair may
  only hold an active account or release an on-hold one.
- The last active super-admin cannot be held, blocked or suspended.
- The status row and its `account.status.change` audit row are written in the same transaction;
  `blocked`, `suspended` and `alumni` additionally apply the GoTrue sign-in ban, and `active` lifts it.

### 3.6 Guide assignment

`assignAdvisor` (`accounts.ts`) requires a scholar, an advisor and a reason of at least 5
characters. It ends the current primary `advisor_assignments` row and inserts an accepted primary
row, so exactly one primary guide is live. The audit row records the before/after.

The research-group screens also support guide requests (`requestGuide`, `respondToGuideRequest`,
`syncAdviseeGroup` in `src/server/actions/groups.ts`).

## 4. UI routes and server actions

| Route                                 | Purpose                                                                                                                  | Actions / reads                                                                                              |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------ |
| `/join` — `src/app/join/page.tsx`     | Public application form; reads `onboarding.enabled` and the live professor/group/project options with the service client | `submitOnboardingAction`                                                                                     |
| `/join/verify`                        | Retired: redirects to `/join`                                                                                            | —                                                                                                            |
| `/join/guide/[token]`                 | Public guide decision page (30-day token)                                                                                | `decideOnboardingGuideAction`                                                                                |
| `/approvals`                          | Guide's onboarding queue alongside leave/claim approvals                                                                | `decideOnboardingGuideInPortalAction`                                                                        |
| `/admin/onboarding`                   | Queue, search, status filter, Excel export, open/close switch                                                            | `src/server/queries/onboarding.ts`; `toggleOnboardingAction`                                                 |
| `/admin/onboarding/[id]`              | Full application, approve/reject, script panel, remove (super-admin)                                                     | `approveOnboardingApplication`, `rejectOnboardingApplication`, `removeOnboardingApplication`                 |
| `/api/export/onboarding`              | Org-scoped, audited application Excel export                                                                             | `src/app/api/export/onboarding/route.ts`; `resolveExportScope`/`auditExport`                                 |
| `/admin/users`                        | Account list                                                                                                             | `src/server/actions/admin.ts` reads and account components                                                   |
| `/admin/users/new`                    | Manual account creation                                                                                                  | `createAccount`                                                                                              |
| `/admin/users/[id]`                   | Status, roles, reset, transfer chair                                                                                     | `setAccountStatus`, `grantRole`, `revokeRole`, `transferChair`, `resetAccountPassword`, `resendWelcomeEmail` |
| `/admin/advisees`                     | Guide assignment                                                                                                         | `assignAdvisor`; group screens use `src/server/actions/groups.ts`                                            |
| `/admin/groups`, `/admin/groups/[id]` | Research groups and guide requests                                                                                       | `groups.ts`                                                                                                  |

## 5. Data tables and RLS helpers

| Object                                                                      | Role                                                                                                                             |
| --------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `onboarding_applications`                                                   | The full application, status, legacy OTP columns, guide token, office decision, created user, provisioning status, org id. |
| `profiles`                                                                  | Created/updated by approval and manual creation.                                                                                 |
| `user_roles`                                                                | Role grant at approval/creation; expiry supported.                                                                               |
| `org_memberships`                                                           | Dated membership; created by onboarding and student-access flows.                                                                |
| `prof_groups`, `advisor_assignments`, `project_members`, `ta_guide_history` | Academic structure written at approval.                                                                                          |
| `scholar_committees`                                                        | Empty committee shell for committee-bearing degrees.                                                                             |
| `server_provisioning`                                                       | Stored script and status; never executed by the portal.                                                                          |
| `feature_flags`                                                             | `onboarding.enabled`.                                                                                                            |
| `audit_log`                                                                 | Approval, rejection, removal, manual account actions, guide assignment.                                                          |
| `documents`, `avatars`                                                      | Application photo/ID and directory avatar.                                                                                       |

RLS:

- `onboarding_read` / `onboarding_write` are org-scoped to live office/chair seats
  (`0045`); the public form never writes as `anon` — it uses a service-role server action.
- `feature_flags` writes are super-admin-only (`0051`).
- `app.guard_onboarding_columns` (`0056`, extended by `0065`) allows only the documented status
  transitions, freezes the identity and verification columns (including the guide token and its
  expiry), refuses `approved` without a created user, and refuses a decision while a fresh
  approval lease is held. Service-role writes are unrestricted, so the actions above are
  unaffected.
- `register_onboarding_otp_attempt` (`0056`) is the atomic counter the retired verify action used;
  it stays for the rows created before the domain check so the SQL invariant is unchanged.
- `profiles_select/update` are self-or-privileged; the service client is used for cross-user
  creation.
- `app.can_grant_role`, `guard_profile_columns`, `guard_profile_status`, `guard_last_super_admin`
  and the role triggers remain the database authority.
- `app.is_org_office`/`is_org_chair` accept a live seat, with the legacy bridge.

## 6. Notifications and emails

| Event                                | Template                         | Recipient                                                    |
| ------------------------------------ | -------------------------------- | ------------------------------------------------------------ |
| Application received                 | `onboarding-received`            | Personal address; transactional, so it survives caps and quiet hours (0064 policy) |
| Guide invitation                     | `onboarding-guide-invite`        | Named guide, with the token link                             |
| Guide approved                       | `onboarding-office-review`       | Office recipients                                            |
| Applicant rejected by guide / office | `onboarding-decision`            | Applicant, with the reason                                   |
| Approved                             | welcome/recovery mail            | Applicant; single-use recovery link                          |
| Manual account                       | welcome/recovery mail            | Account holder                                               |
| Password reset                       | `password-reset`                 | Account holder.                                              |

The office review notice is addressed to the **office seat** through the shared recipient resolver,
so a seat transfer moves it and a vacant seat falls back to the legacy office holders plus an in-app
vacancy notice. An applicant with no portal account still gets the transactional receipt and the
welcome/recovery link; other onboarding events are in-app when the applicant has an account.
Transactional recovery and receipt mail go only to the holder and are exempt from caps, quiet hours
and coalescing. Control of the rotation/release lifecycle is on the application row; the
notification follows it. Mail bodies carry references and links, never a code in the ledger or a
password.
The "application received" acknowledgement is transactional (the applicant may have no account
yet, and the message is their proof of arrival), and the office-review notice is `workflow` mail to
the office seat; neither is in-app only. Both were corrected in the notification policy and are
recorded here as runtime behaviour. See
[notifications-and-email.md](./notifications-and-email.md) §3.2.

## 7. Errors, freeze/window rules and edge cases

| Situation                          | Behaviour                                                                                                                                                                                                                     |
| ---------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Form closed                        | `/join` shows the closed notice and submit is refused. The guide decision and the office decision keep working for applications already in flight.                                                                           |
| Non-institute email                | Refused by the public form and its action. An external **intern** may still get an account through Administration → Students with a name, an institution and an internship end date (no mailbox).                             |
| Duplicate live application         | A row left in the legacy `email_verification` state is released (`expired`) and the new submission proceeds. A verified or decided one is refused; the applicant is told to contact the office.                              |
| Abandoned application              | Office/chair/super-admin can release it (`withdrawn`) with a reason; the onboarding console also offers a bulk “older than N days” release. Either way the email is free and the record is kept.                              |
| Legacy unverified row              | The office advances it with **Mark email verified**; the application then follows the normal forward transitions.                                                                                                             |
| Guide token invalid / expired / already used | Neutral refusal or 404; no data disclosed. The office can resend, and the guide can decide from Approvals.                                                                                                                        |
| Guide rejects                      | Application ends `rejected`; applicant is emailed.                                                                                                                                                                            |
| Approver lacks rank                | Refused; “A chairperson or super admin must decide this one.”                                                                                                                                                                 |
| `btech`/`msc`/`intern` application | Refused from the queue; use Student access.                                                                                                                                                                                   |
| Guide no longer a live professor   | Approval refused with the guide message.                                                                                                                                                                                      |
| Concurrent approvals               | One wins the 15-minute claim; the other gets “another staff member is already approving.” A rejection honours the same lease. If the final decision loses a race, the account work is rolled back.                            |
| Auth user already exists           | A profile with a live role is a stop condition: the application is not merged and the office resolves it in Accounts. A role-less or blocked profile receives only the descriptive fields.                                    |
| Provisioning username collision    | Warning; the existing record is not overwritten.                                                                                                                                                                              |
| Mail provider down                 | The row is kept; the receipt or guide invitation is retryable from the console, and account creation reports the welcome-mail failure and suggests Reset password.                                                             |
| Application removal                | Super-admin only; the application row goes, the account and files stay.                                                                                                                                                       |
| Student access ended               | Not an onboarding state; the shell redirects to `/access-ended`.                                                                                                                                                              |

There is no freeze window on onboarding. The public form's `onboarding.enabled` flag is the
equivalent switch.

## 8. Known limitations and out of scope

- **No mailbox is created.** The account is portal-only; the `org_units.office_email` /
  `chair_email` columns stay NULL.
- **No self-service application editing or withdrawal UI.** `draft`, `withdrawn` and `expired` exist
  in the status constraint. The office releases a row from the console; an applicant-side
  `/join/withdraw` link is still out of scope.
- **No guide-token rotation control beyond resend.** Re-issuing the invitation mints a new 30-day
  token and invalidates the old one; there is no separate “revoke only” button.
- **Cleanup is a function, not a scheduler.** `public.expire_abandoned_onboarding(interval)` releases
  undecided applications older than the window (default 30 days) and is safe to call from a nightly
  job; 0068 adds an org argument so a service-role sweep can be scoped to one tenant, and the
  one-argument form stays for cron/single-org. The console button calls it; this repo wires no cron
  for it. Deleted/released rows keep their uploaded files — a retention sweep that removes
  `documents/onboarding/<id>/*` is still out of scope.
- **No “external” exception on the public form.** `/join` accepts only the two IIT Mandi domains. The
  office Students screen is the one path that creates an `intern` identity on a non-IIT address, and
  only together with the internship that dates the access.
- **No bulk import screen.** `scripts/bulk-create-students.mjs` is the roster import path.
- **No password is ever issued.** The UI copy on the create-account form still says “temporary
  password”; the action sends a recovery link.
- **Manual account creation is still a shortcut.** It creates the account, profile, role and
  `org_memberships` row, but not a guide, group or project. Those remain separate actions.
- **Provisioning is a script, not execution.** An operator must review and run the generated
  per-user script on the server; the portal cannot SSH.
- **No `.eml`/mail-thread viewer.** Application correspondence is not browsable in the portal.
- **No Dean/above role in the approval chain.** Applications are approved at Centre level only.

## 9. Manual acceptance checks

1. **Public form closed.** As super-admin close the form from the onboarding screen. Open `/join`
   in a private window: the form must be replaced by the closed notice, and a direct submit must
   be refused.
2. **Submission.** Submit a scholar application with a named guide. No code mail is sent; the row
   must be `guide_pending` with `email_verified_at` set and the guide must receive the invitation.
   Submit a faculty application: no guide is needed and the account is created (or the row waits in
   `office_review` if the fast path declined). An address outside the two institute domains must be
   refused.
3. **Guide approval.** Open the guide link from the mail in a private window. Approve without a
   note; the office queue must show the application. Re-open the same link: it must 404 rather than
   show the applicant again. Open **Approvals** as the guide and decide a second application there
   without the link.
4. **Guide rejection.** Submit a second application and reject it as guide with no note; refused.
   Add a 5+ character note; the applicant must receive the rejection and the row must read
   Rejected.
5. **Office rank limit.** As office, open an application for a professor. The Approve control must
   refuse with the “chairperson or super admin” message. As chair, approve it and confirm the
   account is created.
6. **Approval side effects.** After an approval, confirm: the person can sign in via the welcome
   link; their profile is active; the role appears on `/admin/users/[id]`; a guide assignment
   exists for a scholar; the committee shell exists; the application reads Approved with the
   deciding staff name and time.
7. **Guide still valid.** Deactivate the named guide's professor role (or block the account), then
   approve the application. It must refuse before creating anything.
8. **Double approval.** Open the same application in two staff browsers and press Approve in both.
   One must create the account; the other must refuse with the “already approving” message.
9. **Course-based refusal.** Craft or seed an application with `role_key = 'btech'` in
   `office_review`; approve it. It must be refused and point to Student access.
10. **Manual account and reset.** As office create a PhD account. The welcome mail must contain a
    recovery link, not a password. Sign in through it, choose a 12+ character password, and
    confirm the account works. Use Reset password and confirm the old link is no longer usable.
11. **Advisor reassignment.** As office assign a new primary guide with a reason. The old guide
    must lose advisee-stage decisions and the new guide must see the scholar's queue; the audit log
    must show the change.
12. **Export.** Download the onboarding Excel export as the office. It must include the application
    reference, applicant, role, status, guide and dates for the rows in that org only, and the
    audit log must gain an `export.onboarding` row with the row count.
