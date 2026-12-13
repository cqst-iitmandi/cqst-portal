# Identity and access

## 1. Purpose and scope

This domain covers how a person becomes a signed-in member, how the portal decides what they can
open and do, and how their identity surfaces are managed: authentication, TOTP MFA, password
recovery, account lifecycle states, profile, settings, the directory and organisation context.

It is CQST-only. The only organisation seeded is CQST (`supabase/migrations/0045_multi_org.sql`),
and the only external identity provider is Supabase Auth (GoTrue) with email + password. There
is no institute SSO, no LDAP, no self-service signup and no Dean/above account.

Accounts are **invitation-only and created by the office, chair or super-admin**, or by the
public onboarding flow after office approval (see
[onboarding-and-accounts.md](./onboarding-and-accounts.md)). Public signup is disabled in GoTrue.

## 2. Roles and who can do what

| Capability                                       |                             super_admin                             |                                    chair                                     |    prof     |                    office                    | scholars / project staff | btech / msc / intern |
| ------------------------------------------------ | :-----------------------------------------------------------------: | :--------------------------------------------------------------------------: | :---------: | :------------------------------------------: | :----------------------: | :------------------: |
| Sign in, edit own profile, read directory        |                                 Yes                                 |                                     Yes                                      |     Yes     |                     Yes                      |           Yes            | Yes, while assigned  |
| MFA required at AAL2                             |                               Always                                |                                    Always                                    |   Always    |                    Always                    |     Only if enrolled     |   Only if enrolled   |
| Create an account                                | Any role below 100; a second super_admin with explicit confirmation | Roles below chair (prof, resources_manager, office, scholars, project_staff) |     No      | Roles below office (scholars, project_staff) |            No            |          No          |
| Reset another person's password / resend welcome |                                 Yes                                 |                                     Yes                                      |     No      |            Yes, below super_admin            |            No            |          No          |
| Hold / block / reactivate                        |                               Anyone                                |                  Non-admin accounts only; hold/release only                  |     No      |           Anyone below super_admin           |            No            |          No          |
| Grant or revoke a role                           |               Any role except `chair` (transfer-only)               |       Roles in the chair-grantable list below chair, non-admin targets       |     No      |                      No                      |            No            |          No          |
| Transfer the chair role                          |                                 Yes                                 |                                      No                                      |     No      |               Yes (in its org)               |            No            |          No          |
| Transfer the office seat                         |                                 Yes                                 |                               Yes (in its org)                               |     No      |               Yes (in its org)               |            No            |          No          |
| Read audit rows                                  |                                 All                                 |                                  CQST scope                                  | Own actions |                 Own actions                  |            No            |          No          |

Rank is enforced twice: `src/components/admin/permissions.ts` decides what the screen offers, and
`app.can_grant_role()`, `guard_last_super_admin`, `guard_one_live_chair` and the profile triggers
in SQL decide what is stored. A grant may never exceed the grantor's rank, and the last active
super-admin cannot be demoted or suspended.

The database role keys, labels and ranks are in `src/lib/rbac.ts`; the full route table is in
`src/lib/access.ts`.

## 3. End-to-end flow and states

### 3.1 Sign-in

1. `/login` posts email + password to `signInAction` (`src/server/actions/auth.ts`).
2. Failures return one neutral sentence, “Email or password is incorrect.”, for both an unknown
   address and a wrong password. The form cannot be used to enumerate accounts.
3. After a successful password check the profile status is read:
   - `active` → `last_seen_at` is updated and the browser is sent to `/dashboard`.
   - `on_hold` → sign-in succeeds and is sent to `/dashboard?held=1`; the shell shows a read-only
     banner and RLS refuses writes because `app.is_member()` requires `active`.
   - `blocked` / `suspended` → the session is signed out and the login page explains that the
     account is blocked or suspended.
   - no profile row → the session is signed out with “account is not fully set up”.
4. The middleware then refreshes the Supabase cookie, refuses protected paths without a verified
   `getUser()`, and signs out a blocked/suspended account on any later request.
5. If MFA is required and the session is AAL1, every protected path and API call is redirected
   to `/mfa` (API gets `403` JSON).

Account lifecycle states are `profiles.status`: `active`, `on_hold`, `blocked`, `suspended`,
`alumni` (`0001_schema.sql` plus `0008_profile_states.sql`). All five are reachable from the admin
console since 0066: `public.set_account_status()` is the single writer, applies the transition
matrix, the last-super-admin guard, the "office may not act on the chair" rule and the GoTrue
sign-in ban, and writes `account.status.change` in the same transaction (see
[onboarding-and-accounts.md](./onboarding-and-accounts.md) §3.5a). `alumni` is terminal.

### 3.2 TOTP MFA

- Required when `feature_flags['policy.mfa_required'].enabled` is true (the default) **and** the
  person holds `super_admin`, `chair`, `prof` or `office`, holds a live office/chair **seat**, or
  has enrolled a TOTP factor (`requiresMfa()` in `src/lib/authority.ts`; the same rule is applied
  in `src/server/auth/session.ts` and at the proxy boundary in `src/lib/supabase/middleware.ts`).
  A seat-only office holder is therefore gated even when the portal role list is not privileged.
- `/mfa` lists factors. With no verified TOTP factor it enrols one, shows the QR and secret, and
  verifies the six-digit code; with a verified factor it challenges it. The client calls
  `supabase.auth.mfa.challengeAndVerify` (`src/components/auth/mfa-form.tsx`).
- AAL2 is checked at the boundary for page loads, server-action POSTs and API routes, not only on
  the page that renders a decision form.

### 3.3 Password recovery and change

- `/forgot-password` → `requestPasswordResetAction` always returns success, whether or not the
  address exists. For an existing account it calls `auth.admin.generateLink({type:'recovery'})`
  and sends the single-use link through `queueAndSendEmail` using the `password-reset` template.
- `/reset-password` is where the Supabase recovery redirect lands; `updatePasswordAction` accepts
  a password of at least 12 characters and then sends the person to `/dashboard`.
- A signed-in person can change their password from `/settings` (`ChangePasswordForm`), which
  calls the same `updatePasswordAction`.
- Office/chair/super-admin can issue another person's reset link from the account screen
  (`resetAccountPassword` / `resendWelcomeEmail` in `src/server/actions/accounts.ts`). No password
  is ever generated, displayed or emailed.

### 3.4 Account administration

The Administration → Accounts screens (`/admin/users`, `/admin/users/new`, `/admin/users/[id]`)
call `src/server/actions/accounts.ts` and `src/server/actions/admin.ts`:

- **Create** (`createAccount`): domain allowlist, role below the actor's rank, auth user, profile,
  role grant, audit row, then a welcome recovery link. A super-admin creating another super-admin
  must tick an explicit confirmation. Office/chair authority is the live seat; a transferred-out
  holder keeps the legacy role row for the audit trail but cannot act.
- **Status** (`setAccountStatus`): calls `public.set_account_status()` (0066) with the five states
  `active`, `on_hold`, `blocked`, `suspended` and `alumni`; a mandatory reason for anything other
  than activation, a compare-and-set on the state the actor saw, the transition/authority guards,
  and one audit row in the same transaction. `blocked`, `suspended` and `alumni` apply the GoTrue
  sign-in ban; `active` lifts it.
- **Grant / revoke** (`grantRole`, `revokeRole`): chairs grant only the chair-grantable set to
  non-admin targets; super-admin grants any role except `chair`; nobody grants themselves.
- **Transfer chair** (`transferChair`): one atomic RPC (`transfer_chair`) ends the old tenure,
  installs the new Chair, enforces professor-ness and the one-live-chair rule, audits it, and
  globally signs out the affected sessions. `transferOrgSeatAction` moves the office/chair seat in
  an org (0054); the legacy global marker follows the seat.
- **Assign advisor** (`assignAdvisor`): ends the current primary `advisor_assignments` row and
  inserts a new accepted one, so exactly one primary guide is live.

### 3.5 Profile, settings, directory and org context

- `/profile` edits full name, display name, department and role title. The database trigger
  `guard_profile_columns` prevents a person from changing their own status or org/role-shaped
  columns.
- `/settings` holds password change, MFA state/link, **Sign out everywhere** (which also deletes
  this account's browser push endpoints) and the per-category notification channel matrix
  (in-app / push / email / digest). There is one preference table, `notification_preferences`; the
  older digest card is gone. See [notifications-and-email.md](./notifications-and-email.md) §3–4.
- `/directory` reads the `directory` view, not `profiles`: name, display name, role title,
  department, email and avatar only; it excludes phone, roll number and status
  (`0049_student_access.sql`). Since 0067 the view exposes **active people only**: `on_hold`,
  `blocked` and `alumni` profiles are not in the institutional lookup. Search strips PostgREST
  metacharacters before building the filter.
- The org switcher in the shell calls `setActiveOrgAction` (`src/server/actions/org.ts`). The
  cookie carries an org **code**, never an id or a grant, and `getActiveOrg()` re-resolves it
  against live `org_memberships` (`src/lib/org.ts`). With only CQST seeded the switcher hides for
  a single-org member.
- The active org is also a **request fact**. The proxy discards any inbound `x-org-id`, re-resolves
  the member's pick and stamps the validated id on the request; `app.active_org_id()` (0061)
  accepts it only when the caller holds a live active membership in that org. The header is a
  choice, never a grant: a forged or stale value falls back to the primary membership. Reads still
  union every live membership, while writes and `org_id` defaults follow the active org, and the
  legacy global `office`/`chair` bridge is pinned to the **primary** membership so a CQST-era
  marker cannot confer power in every additional org.

## 4. UI routes and server actions

| Route / component                                       | Server action or read                                                                                                                                                       |
| ------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/login` — `src/app/(auth)/login/page.tsx`              | `signInAction` (`src/server/actions/auth.ts`)                                                                                                                               |
| `/forgot-password`                                      | `requestPasswordResetAction` (`auth.ts`)                                                                                                                                    |
| `/reset-password`                                       | `updatePasswordAction` (`auth.ts`)                                                                                                                                          |
| `/mfa` — `src/app/(auth)/mfa/page.tsx`                  | Supabase Auth TOTP client calls in `src/components/auth/mfa-form.tsx`                                                                                                       |
| `/access-ended`                                         | read-only; `src/app/(auth)/access-ended/page.tsx`                                                                                                                           |
| `/profile`                                              | `readOwnProfile`, `updateOwnProfile`, `signOutEverywhereAction` (`src/server/actions/profile.ts`)                                                                           |
| `/settings`                                             | `readNotificationPreferences` / `updateNotificationPreferences` (`src/server/actions/notifications.ts`), `updatePasswordAction`, `signOutEverywhereAction` (`profile.ts`)   |
| `/directory`                                            | direct `directory` view read in `src/app/(app)/directory/page.tsx`                                                                                                          |
| `/admin/users`, `/admin/users/new`, `/admin/users/[id]` | `createAccount`, `resetAccountPassword`, `resendWelcomeEmail`, `assignAdvisor` (`accounts.ts`); `setAccountStatus`, `grantRole`, `revokeRole`, `transferChair` (`admin.ts`) |
| `/admin/advisees`                                       | `assignAdvisor` (`accounts.ts`) and group guide actions (`src/server/actions/groups.ts`)                                                                                    |
| shell org switcher                                      | `setActiveOrgAction` (`src/server/actions/org.ts`)                                                                                                                          |
| `/api/export/users`                                     | account export route (`src/app/(app)/admin/users/export/route.ts`)                                                                                                          |

## 5. Data tables and RLS helpers

| Table / view                                     | Purpose                                                                                  |
| ------------------------------------------------ | ---------------------------------------------------------------------------------------- |
| `auth.users`                                     | GoTrue identity; profile is keyed to it and cascades on delete.                          |
| `profiles`                                       | Name, email, role title, department, status, encrypted phone/address, home org, consent. |
| `user_roles`                                     | Role grant with optional expiry, grantor and timestamp; one row per (user, role).        |
| `roles`                                          | Role key → label/rank reference table.                                                   |
| `org_units`, `org_memberships`, `org_role_seats` | Organisation, dated membership, office/chair seat tenure.                                |
| `advisor_assignments`                            | Primary/co-guide relationship with effective dates and `accepted` status.                |
| `directory` view                                 | Safe columns for every active member, org-scoped.                                        |
| `audit_log`                                      | Append-only, hash-chained record of account and role actions.                            |
| `feature_flags`                                  | `policy.mfa_required`, onboarding and module flags.                                      |
| `auth_events`                                    | Authentication event ledger (read by operations/security, not by a user screen).         |

RLS helpers involved (`supabase/migrations/0002_rls.sql`, `0015`, `0043`, `0045`, `0049`, `0050`,
`0052`):

- `app.can_access_portal()` — active/on-hold/alumni profile plus the course-student boundary.
- `app.is_member()` — `active` profile plus the student boundary; required for writes.
- `app.is_org_member(org)`, `app.is_org_office(org)`, `app.is_org_chair(org)` — seat-aware
  authority with the legacy bridge.
- `app.has_role`, `app.has_any`, `app.rank`, `app.can_grant_role`, `app.current_roles`.
- `app.guard_profile_columns`, `guard_profile_status`, `guard_last_super_admin`,
  `guard_one_live_chair`, `guard_org_id`.
- `app.set_audit_hash` (see [data-and-security.md](./data-and-security.md)).

## 6. Notifications and emails

- **Password reset / welcome:** `password-reset` template, transactional class; bypasses quiet
  hours and daily caps; never copied into the notification centre (`queue.ts` skips
  `account.otp`/`account.recovery`).
- **Account created:** the account action sends a single-use recovery link; no password is sent.
- **Security events:** a role/seat change enqueues the `security-alert` template from the SQL
  trigger, which maps to the exempt `security.alert` class (it does not consume the person's daily
  routine allowance); `sendSecurityAlert` gives every call a fresh event instance so two alerts are
  two messages. The DB functions `notification_for_role_change` and `notification_for_seat_change`
  exist in `0048`.
- **Push sign-out:** `signOutAction` deletes the person's `push_subscriptions` rows before ending
  the session, so a shared lab machine does not keep receiving the previous account's decisions.
- **Audit:** account creation, status change, grant, revoke and chair transfer each attempt an
  `audit_log` row. A failed audit write is reported to the actor or logged, never silently
  swallowed.

CC/BCC policy for this domain is in [notifications-and-email.md](./notifications-and-email.md)
§6. Recovery mail is addressed to the account holder only; a bulk security or account notice is
BCC-only.

## 7. Errors, freeze/window rules and edge cases

| Situation                              | Behaviour                                                                                     |
| -------------------------------------- | --------------------------------------------------------------------------------------------- |
| Unknown email or wrong password        | Same neutral message; no account disclosure.                                                  |
| No profile row                         | Signed out, “account is not fully set up. Contact the CQST office.”                           |
| `on_hold`                              | Sign-in allowed, banner shown, all writes denied by `is_member()`.                            |
| `blocked` / `suspended`                | Sign-in refused; existing session globally signed out on the next request.                    |
| Last active super-admin targeted       | Status/role change refused by the action and the DB guard.                                    |
| Chair role                             | Never granted directly; only `transfer_chair`/`transfer_org_seat`. One live holder per org.   |
| Self action                            | No self status change, self role grant or self chair transfer.                                |
| AAL1 session                           | Redirect to `/mfa` for pages; `403` for API/server actions.                                   |
| Email domain outside allowlist         | `createAccount` refuses. Default allowlist is `iitmandi.ac.in` and `students.iitmandi.ac.in`. |
| Course student with no live assignment | Redirect to `/access-ended`, not a generic denial.                                            |
| Password under 12 characters           | Refused in the client schema and in `updatePasswordAction`.                                   |
| Invite/recovery mail fails             | The account still exists; the office can resend a link.                                       |

This domain has no freeze window. Account status is the equivalent control, and it is audited with
a mandatory reason for hold/block.

## 8. Known limitations and out of scope

- **No self-service MFA recovery UI.** A lost authenticator is reset by an administrator through
  Supabase Auth, not from a portal screen. Recovery codes are not surfaced.
- **No email change flow.** The institutional email is the account key; a change is an
  administrative action outside the current screens.
- **No self-registration.** `/join` is an application form, not signup; public GoTrue signup is
  disabled.
- **No external-domain exception on the account form.** `createAccount` allows only
  `ALLOWED_EMAIL_DOMAINS`; the one external-address path is the Student access external-intern
  flow, which creates an `intern` identity plus its dated assignment.
- **Break-glass needs no approval step.** A super-admin requests it from `/admin/platform` with a
  reason and a 5–120 minute window; the audited grant is hash-chained, shown as a banner, and can
  be ended early. It is a time-boxed read grant, not a second role (0066).
- **No account deletion / data erasure screen.** The service-role auth delete is used only to roll
  back a failed creation. A subject-erasure request is an operational procedure, not a feature.
- **No SSO, passkeys or hardware keys.** TOTP only.
- **No full-text search or command palette.** Directory search is a simple `ilike` search.
- **No session list.** “Sign out everywhere” exists; per-device session management does not.
- **The create-account form copy says “temporary password”** while the action actually sends a
  recovery link and never creates a password. Treat the action as authoritative.
- **Organisation switching is visually inert with one org.** The code path exists and is scoped,
  but CQST is the only seeded org, so a member sees no switcher.

## 9. Manual acceptance checks

1. **Neutral sign-in failure.** Sign out, open `/login`, enter a known email with a wrong password,
   then an unknown email with any password. Both must show exactly “Email or password is
   incorrect.”
2. **On-hold is read-only.** As office, open an account and set it to **On hold** with a reason.
   Sign in as that person: the dashboard opens with a hold banner; submitting leave or a booking
   is refused. Reactivate, sign in again, and confirm submission works.
3. **Block kills the session.** Sign in as a test scholar in one browser, then block the account
   as office in another. On the scholar's next navigation they must land on `/login?error=blocked`
   and the old session must not work.
4. **AAL2 gate.** As a professor or office account with a fresh AAL1 password session, open
   `/approvals` directly. You must be sent to `/mfa`; after a valid TOTP code you return to the
   queue. An API export called while AAL1 must return `403`, not data.
5. **Recovery link.** Use `/forgot-password` for an existing account. The email must contain a
   single-use link that lands on `/reset-password`; a second use must fail. Repeat with an unknown
   address and confirm the screen still says the request was accepted.
6. **Password policy.** Try a 10-character password on `/settings`; it must be refused. Use 12+
   characters and confirm the new password works at the next sign-in.
7. **Rank ceiling.** As office, open `/admin/users/new`: professor, chair and super-admin must not
   be offered. As chair, professor and office are offered but super-admin and chair are not.
8. **Chair transfer.** As office or super-admin, transfer the chair role to an active professor.
   The old Chair loses chair-stage decisions and the new Chair gains them; the audit log records
   the before/after state, and the affected sessions are signed out as the action describes.
9. **Last super-admin guard.** Attempt to block or demote the only active super-admin. The action
   must refuse and the guard must leave the account intact.
10. **Directory privacy.** Open `/directory` as a scholar. You must see names, titles, departments,
    institutional emails and avatars, and must not see phone numbers, roll numbers or status.
11. **Course boundary redirect.** Sign in as a btech/msc account whose MTP `ends_on` is yesterday.
    Any app route must land on `/access-ended`; the account must still be able to sign out. Extend
    the assignment as office and confirm access returns on the next navigation.
