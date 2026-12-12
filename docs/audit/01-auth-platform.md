# Audit 01 — Auth, session, org/seat model, platform console, admin console

Repo: `D:\M.Tech\CQST_Portal` · branch `feature/cqst-standalone` · frozen at `8eff7b9`

Scope read end to end:

- `src/server/auth/**` (`session.ts`, `guard.ts`, `authority.ts`), `src/lib/supabase/**`
  (`server.ts`, `client.ts`, `middleware.ts`), `src/lib/org.ts`, `src/lib/authority.ts`,
  `src/lib/access.ts`, `src/lib/rbac.ts` (as the mirror the whole domain leans on)
- `src/server/actions/{org,org-seat,platform,admin,accounts}.ts`, plus `auth.ts` and the
  onboarding-admin gate where it overlaps the same decisions
- `src/app/(app)/admin/platform/**`, `admin/org/**`, `admin/users/**` (list, detail, new,
  CSV export), `admin/settings`, `admin/audit`, `admin/page.tsx`,
  `src/app/(app)/layout.tsx`, `(auth)/{login,mfa,access-ended}`, `src/proxy.ts`,
  `src/app/auth/callback/route.ts`
- `src/server/queries/{platform,org-context,audit}.ts`, `src/server/services/platform-policy.ts`,
  `src/components/admin/{permissions,types}.ts`, `src/components/layout/nav-config.ts`,
  `src/components/platform/setup-org-wizard.tsx`, `src/components/org/seat-transfer-form.tsx`
- `docs/REQUIREMENTS_CQST_NEXT.md`, `docs/USE_CASES.md`, `docs/MULTI_ORG_SCHEMA.md`,
  `docs/IIT_MANDI_CASE_STUDY.md`
- Migrations `0001`, `0015`, `0021`, `0045`, `0047`, `0049`, `0050`, `0051`, `0052`, `0053`,
  `supabase/seed.sql`
- `graphify-out/GRAPH_REPORT.md` + `graph.json`, and the unit/RLS tests that claim to pin this
  behaviour

Read-only audit. Nothing changed except this file.

**What I could not run.** No Supabase instance was available, so the RLS failure paths below are
derived from the policy text (`0045:1814-1824`, `0053`, `0051`) plus the `audit_log.org_id` default
(`0045:581`), not from a live `42501`. Everything else is static reading of the exact lines cited.
`tests/rls/rls-suite.mjs` has no case at all for `org_units`, `org_memberships`, `org_role_seats`,
`setup_org`, `transfer_org_seat`, `feature_flags` or an audit insert as super_admin, and its one
chair-transfer case asserts an audit action that `0047` renamed (see M11), so the suite either is not
run against this schema or it is already red — it cannot contradict anything below.

---

## 0. Verdict in one paragraph

The session/route layer is careful and mostly correct: one `getSession()` per request, a
seat-wins bridge mirrored between SQL and TypeScript, an AAL2 boundary in the proxy, and a
`requirePageAccess()` on every page. The *authority model underneath it is split in two*, and that
split is where the real defects live. `app.can_manage_org()` / `canManageOrg()` is seat-aware;
`components/admin/permissions.ts` and `accounts.ts` are still global-role-only; `transfer_org_seat()`
never revokes the global role that those two files trust. The result is the exact failure the seat
model was built to prevent: **authority survives a seat transfer**, and the seat-only holder the
migration set out to enable cannot administer accounts at all. On top of that, the platform
console's audit inserts are rejected by its own RLS policy, so every flag toggle and every changelog
publish either lies about failing or leaves an untraceable change; console account creation never
writes an `org_memberships` row, so the people it creates can never hold a seat; and the org switch is
a UI cookie that Postgres cannot see, so a second organisation (which the console can create today)
reads and writes in the wrong tenant. Multi-org is not "scaffolding that switches on": it is
reachable now and half-wired.

---

## 1. Bugs

### Critical

#### C1. Seat transfer does not remove authority — the outgoing office keeps every account power
- `supabase/migrations/0045_multi_org.sql:1008-1014` — `transfer_org_seat()` "Never touches accounts
  or mailboxes"; the body (`:853-1005`) writes only `org_role_seats` and `audit_log`. It does not
  touch `user_roles`.
- `src/server/actions/accounts.ts:58` — `createAccount` gates on
  `session.roles.some(r => ADMIN_ROLES.includes(r))`, i.e. the **live global `office` role**, which
  survives the transfer; `:107-150` then performs the create with `createAdminClient()`
  (service role, no RLS).
- `src/server/actions/admin.ts:223-228` — `writableClient()` returns `createAdminClient()` for any
  actor whose *roles* include office; `:348-359` writes `profiles.status` with it.
- `src/server/actions/accounts.ts:360-379, 465-476` — `resetAccountPassword` /
  `resendWelcomeEmail` gate on the same global role and issue a real credential link via the
  service-role `generateLink`.
- `src/server/actions/accounts.ts:229-348` — `assignAdvisor` gates on the same global role.

Failure path (reproducible with the shipped UI):
1. Office holder A has seat `(CQST,'office')` and global `office`. The design keeps both:
   `docs/MULTI_ORG_SCHEMA.md:322-325` — "The legacy global `chair`/`office` grant remains in
   `user_roles` for the audit trail, but `app.is_org_chair()` / `app.is_org_office()` ignore it once
   a live seat exists".
2. Chair transfers the office seat to B (`/admin/org` → `transferOrgSeatAction` →
   `transfer_org_seat`). A's seat row is closed at `p_effective_on`.
3. `app.is_org_office(CQST)` is now **false** for A (a live seat exists, so the bridge is off —
   `0045:406-427`). Postgres would deny A.
4. A opens `/admin/users/new` (route rule `/admin` → STAFF, `src/lib/access.ts:120`; `getSession`
   still lists `office` because `user_roles` was never touched). `createAccount` passes its own
   check and creates the auth user, profile and role grant with the service role. No policy ever
   evaluates A.
5. Same for blocking/holding any non-super-admin account (`admin.ts:348`), resetting anyone's
   password, and re-pointing any scholar's advisor.

AAL2 mitigates (A must have completed MFA, `accounts.ts:62`), but that is the only remaining
barrier, and it is the barrier the *next* account-holder is supposed to inherit.

Fix: make revocation real. Either (a) `transfer_org_seat()` deletes/expires the outgoing holder's
global `office` row (the mirror of what `transfer_chair()` already does at `0047:245-247`), or (b)
stop trusting the global role anywhere a seat exists: gate `createAccount` /
`resetAccountPassword` / `resendWelcomeEmail` / `assignAdvisor` / `writableClient` on
`canManageOrg(session)` (`src/lib/authority.ts:29-40`) and on `session.isOrgOffice`, not
`session.roles`. (b) is the durable fix and also unblocks H2. Do both for the transition window.

---

### High

#### H1. The platform console's audit rows are rejected by its own RLS policy — writes succeed, the action reports failure, notifications never send
- `src/server/actions/platform.ts:219-227` inserts into `audit_log` **without `org_id`**;
  `:229-236` reports `ok: false` if the insert failed.
- `src/server/actions/platform.ts:365-379` — same for `platform.changelog.publish`; `:381-386`
  returns before `notifyChangelogPublished()` (`:388-392`).
- `supabase/migrations/0045_multi_org.sql:581` — every data table's `org_id` defaults to
  `coalesce(app.active_org_id(), app.default_org_id())`.
- `supabase/migrations/0045_multi_org.sql:1814-1824` — `audit_log_insert` requires
  `audit_log.org_id = app.active_org_id()` **or** (`org_id is null` **and** `super_admin`).

Failure path: the design mandates that a platform `super_admin` has no membership rows and
`profiles.org_id IS NULL` (`docs/MULTI_ORG_SCHEMA.md:33-42`), so `app.active_org_id()` returns NULL
(`0045:239-258`) and the default resolves to `default_org_id()` = CQST (`0045:209-220`). The row
therefore lands with `org_id = <CQST>`, the first branch compares CQST to NULL (NULL), the second
requires NULL (false) ⇒ `WITH CHECK` NULL ⇒ **42501**. Consequences:
- every `setFeatureFlagAction` saves the flag and then returns
  `"The flag was saved, but the audit row failed: new row violates row-level security policy for table "audit_log"` (raw message leaked, see M9). The operator believes the toggle failed and toggles it back — two unaudited changes;
- every `publishPlatformChangelogAction` publishes a live announcement with `org_id = null`, then
  returns `ok:false`, skips `revalidatePlatform()`/`revalidatePath('/announcements')`, and skips the
  fan-out. Retrying mints a second announcement (fresh `randomUUID` slug, `platform.ts:344-345`).
- requirement §5 ("every super-admin data access is an explicit, audited break-glass action") is
  unreachable for the console's own writes.

The team already knows this class of failure: `src/server/actions/admin.ts:286-300` retries the same
row with the service role, and `onboarding-admin.ts:1188-1201` writes its audit through the admin
client. `platform.ts` is the only action that does neither.

Fix: write the audit row with the admin client in `platform.ts` (or pass `org_id` explicitly with a
policy that accepts an explicit non-null platform row), and make the audit a hard precondition: if
it fails, roll the flag/announcement back instead of returning a half-applied state. Then add the
`tests/rls` case that asserts an org-less super-admin can write `audit_log` — the absence of that
test is why this shipped.

#### H2. The seat-only office/chair — the persona 0052 exists for — cannot administer accounts, while the stale global role can
- `src/server/actions/admin.ts:126-134` — `loadActor` accepts `session.orgs.some(o => o.office || o.chair)`, i.e. seats.
- `src/components/admin/permissions.ts:95-101, 160-180, 187-204` — `canSetStatus` / `canGrant` /
  `canRevoke` branch on `isOffice(actor) === actor.roles.includes('office')` and
  `isChair(actor) === actor.roles.includes('chair')`. A seat-only office answers **false** to all of them.
- `src/app/(app)/admin/users/page.tsx:60-72` and `admin/users/[id]/page.tsx:82-101` build the actor
  from `session.roles` + `session.orgs` only; the seat flags (`isOrgOffice`/`isOrgChair`) are never
  passed into `accountCapabilities`.
- `src/server/actions/accounts.ts:58, 236, 367` — `ADMIN_ROLES = ['super_admin','office','chair']`
  checked against `session.roles`.
- `src/app/(app)/admin/users/new/page.tsx:14` — `creatableRoles(session.roles)`; for a seat-only
  office (say `prof` + office seat) the list collapses to `intern`.

Failure path: create a future office exactly as `0052` documents — a live office **seat**, no global
`office` role (e.g. `transfer_org_seat` to a professor, which no longer touches `user_roles`).
1. `/admin/users` opens (route `/admin` → STAFF via `session.isOrgOffice`, `lib/access.ts:156-158`).
2. `AccountActions` receives `canHold:false, canBlock:false, canActivate:false, grantableRoles:[]`
   — the console is read-only.
3. `/admin/users/new` shows only `intern`.
4. `createAccount` returns "You cannot create accounts."

Meanwhile C1's stale office keeps full power. The permission model is inverted against its own
design intent.

Fix: thread `isOrgOffice`/`isOrgChair` into `AdminActorShape` and branch the capability matrix on
`actor.isOrgOffice || actor.isOrgChair` (exactly as `canTransferChair` already does via
`managesTargetOrg`, `permissions.ts:134-148` — which is why chair transfer is the *one* admin
function a seat-only office can already use). Replace `ADMIN_ROLES` checks in `accounts.ts` with
`canManageOrg`/`canActAsOrgOffice`.

#### H3. No AAL2 check on seat transfer, and a server action is not path-bound — an AAL1 session can move office/chair authority
- `src/server/actions/org-seat.ts:66-91` — `transferOrgSeatAction` checks session presence, `status === 'active'` and `canManageOrg`. It never checks `session.mfaRequired` / `session.aal`, unlike every sibling admin action (`accounts.ts:32-40`, `admin.ts:101-109`, `platform.ts:82-91`, `onboarding-admin.ts:69-77`, `student-access.ts:55-62`).
- `src/lib/supabase/middleware.ts:171-209` — the AAL2 gate is `isProtectedPath(pathname)`
  (`:65-69`, list at `:28-53`). Server Actions are POSTs to any URL and are resolved by action id,
  not by route; `/join/**` is excluded from the proxy matcher entirely (`src/proxy.ts:27`).

Failure path: an attacker holds a password-only (AAL1) session for a seat holder. They read the
action id from the `/admin/org` client chunk and `POST` it to `/join` (or any unprotected path) with
the `Next-Action` header and the crafted payload `{role:'chair', holderId:<attacker profile>,
effectiveOn:today, reason:'…'}`. The proxy never sees a protected path, so no AAL redirect; the
action's own gate passes; `transfer_chair` moves the chair seat **and** the global `chair` role to
the attacker. The single thing MFA was bought for is bypassed.

Fix: one shared `requireAal2(session)` helper (see L9) called at the top of every privileged action,
starting with `transferOrgSeatAction`; treat the proxy gate as defence in depth, never as the gate.
Then extend `tests/rls`/unit coverage to assert every exported action declares an AAL check.

#### H4. The org switch is a cookie Postgres cannot see — a second org reads and writes in the wrong tenant
- `src/lib/org.ts:210-231` — `getActiveOrg()` resolves `co_org` against the caller's memberships and returns it; `:241-269` writes it. The comment at `:17-21` is correct that "nothing here grants access", but it does not say the choice is invisible to the database.
- `src/server/auth/session.ts:205, 213-241` — `orgRoles`/`isOrgOffice`/`isOrgChair` are computed for that cookie org.
- `supabase/migrations/0045_multi_org.sql:229-265` — `app.active_org_id()` ignores the cookie: primary membership, else oldest, else home org, else CQST.
- `supabase/migrations/0045_multi_org.sql:581` + the write predicates of the org redefinitions (`org_id = app.active_org_id()`, e.g. `announcements_insert` `:1486-1496`, `leave_requests_insert`, `claims_insert`).

Failure path (reachable today, because `setupOrgAction` lets a super-admin create a second org —
see gap 4 in §2): a person is primary in CQST and a member of `SPACE`. They switch the chrome to
SPACE (`setActiveOrgAction`). Every insert they make — booking, ticket, leave, claim, task — takes
its default `org_id` from `app.active_org_id()` = **CQST**, while the UI, the branding, the empty
states and the "SPACE office" contact all say SPACE. Reads are worse and doubly wrong:
`is_org_member` is true for both orgs, and **no read in this domain filters by the active org** —
`listAccounts` (`admin/_lib/data.ts:129-174`) and the overview counts (`admin/page.tsx:20-34`) apply
no `org_id` predicate at all, so a chair who belongs to two orgs gets one merged list of both orgs'
people under either org's chrome, while the switcher suggests the list changed. Meanwhile authority
diverges in both directions:
- A holds an office **seat** in SPACE (non-primary) but the cookie is on CQST:
  `session.isOrgOffice` is false (`session.ts:205, 243, 289-290` — the flags are read off the cookie
  org) ⇒ the action denies a command that `app.can_manage_org()` would allow. Set the cookie to SPACE
  and the action allows while `app.can_manage_org()` (active org = CQST) denies — a guaranteed
  confusing `42501` for the exact persona 0052 targets.
- `session.ts:223-228` gates the legacy bridge on `org.isPrimary`; `app.is_org_office()` gates it on
  `p_org = app.active_org_id()`, which is "primary **else oldest**". A person with no `is_primary`
  membership (permitted — the unique index only constrains live primaries,
  `MULTI_ORG_SCHEMA.md:87-88`) is bridge-denied by the action and bridge-allowed by the DB.

Fix: either declare the switch unsupported and remove it while one org is seeded (with a
`session.orgs.length > 1` guard that refuses instead of pretending), or carry the selection into
the database: a per-request GUC set by the server (`set local app.active_org = …`) read by
`app.active_org_id()`, so policies and the UI agree. Until then, `setupOrgAction` must be gated on
"no second org" or the switch must be hidden.

#### H5. `transfer_chair` strips the incoming chair's `prof` role — the chair loses their own project rights, and every later eligibility check disagrees about who a chair is
- `supabase/migrations/0047_org_admin_fixes.sql:245-267` — deletes every global `chair` row, deletes
  the **target's** `prof` row, re-grants `prof` to the outgoing holders, inserts `chair` for the target.
- `supabase/migrations/0021_chair_prof_exclusive.sql:9-48` — the trigger that forces the trade
  (chair XOR prof).
- `src/components/admin/permissions.ts:220-230` — `canTransferChair` requires
  `target.roles.includes('prof')`; `src/app/(app)/admin/org/page.tsx:150-160` filters chair
  candidates on `roles.includes('prof') && !roles.includes('chair')`.

Two consequences:
1. Requirement §3 says "**chair** — head of the org … **Also holds `prof`** for their own research
   group, students and projects". After one transfer the chair holds `chair` and no `prof`, and
   `ROLE_PERMISSIONS` gives the two roles different capability sets: `prof` carries
   `projects.create` and `projects.manage.own` (`src/lib/rbac.ts:353-354`), while the `chair` block
   (`:279-316`) carries neither. So the professor who becomes chair **loses the ability to create and
   manage their own projects and group** — the exact thing §3 says they keep — and regains it the
   moment they hand the seat on (the outgoing holder is re-granted `prof`, `0047:253-260`). Authority
   over one's own group therefore flips with every chair handover.
2. `setup_org()` (`0053:165-174`) *requires* the chair holder to hold `prof` and then never touches
   `user_roles`, so an org set up through the console has a chair **with** `prof`; after the first
   handover it has a chair **without** it. The *eligibility* filter (`prof` required, `chair`
   forbidden) and the *postcondition* (chair has no `prof`, has `chair`) now describe different
   people, which is why the same predicate cannot be reused for "is this person a valid chair
   candidate" and "is this person the chair".

Fix: decide which model wins (pick: seat = authority, `prof` stays). Then make `transfer_chair` stop
deleting `prof` and retire `app.enforce_chair_prof_exclusive()` in a forward migration once the
global `chair` marker is no longer load-bearing (it is only load-bearing because of
`app.is_org_chair`'s bridge and `canAccessPath`'s `isOrgChair` fallback). If the exclusivity is
kept, then requirement §3 must be amended — the two cannot both be true.

#### H6. `createAccount` is service-role from top to bottom and creates no org membership — console-created people can never hold a seat
- `src/server/actions/accounts.ts:107` `createAdminClient()`; `:111-119` `auth.admin.createUser`;
  `:123-134` profile upsert **with no `org_id`**; `:141-150` role grant.
- `supabase/migrations/0045_multi_org.sql:581` — with no `auth.uid()` (service role) the default is
  `default_org_id()` = CQST. So every console-created account is homed in CQST regardless of who
  created it or which org the console was showing.
- `supabase/migrations/0045_multi_org.sql:910-931` — `transfer_org_seat` requires the new holder to
  have an active `org_memberships` row. `createAccount` writes none.
- Contrast `src/server/actions/onboarding-admin.ts:628-657`, which *does* insert the membership (and
  calls out exactly why: "Recording the membership here is what lets the new account read its org
  under RLS **and hold a seat later**").

Failure path: office creates an account for the new chair candidate (or the successor office). Later
`/admin/org` offers them as a chair candidate (the page filters on roles/status only, not
membership, `admin/org/page.tsx:150-160`), the transfer runs, and `transfer_org_seat` /
`transfer_chair` fail with "The new holder must be an active member of the organisation"
(`0045:929-930`) or "The new chair must be an active member" (`0047:148-150`) — with no way in the
UI to add the membership. In multi-org the same account is silently parked in CQST.

Fix: insert the `org_memberships` row in the same block as the profile upsert (org from the caller's
`session.orgId`, member_type from the role), treat failure as fatal like onboarding does, and set
`org_id` explicitly instead of relying on a default evaluated with a null `auth.uid()`.

---

### Medium

#### M1. `auth.admin.signOut(userId, 'global')` is the wrong call — session revocation is a silent no-op
- `src/server/actions/admin.ts:361-367` (block) and `:629-638` (chair transfer).
- `node_modules/@supabase/auth-js/dist/main/GoTrueAdminApi.js` — `async signOut(jwt, scope)` posts
  `/logout?scope=…` with `jwt` as the bearer token. A user **id** is not a JWT; GoTrue answers 401/403
  and the method *returns* `{error}` instead of throwing, so `setAccountStatus`'s `try/catch`
  (`:362-366`) never logs and `Promise.allSettled` (`:631-633`) reports fulfilment.

Impact: "block" does not terminate live sessions (the proxy's blocked check covers web navigation
on the next request, `middleware.ts:117-162`, so this is contained); "force session refresh for both
outgoing and incoming chairs" does not happen at all, and the comment at `admin.ts:629` is false.

Fix: `auth.admin.updateUserById(id, { ban_duration: '876000h' })` for block (and unban on activate),
and for chair transfer accept that RLS re-evaluation is the mechanism — or revoke refresh tokens via
`admin.signOut` only with a real JWT. Do not leave a call that returns `{error}` unchecked.

#### M2. Advisor assignment is end-then-insert with no transaction — a failed insert leaves the scholar with no advisor
- `src/server/actions/accounts.ts:308-315` closes the current primary (`effective_to = today`);
  `:317-325` inserts the new one and returns on error.

Failure path: any insert failure (constraint, RLS, transient) leaves zero live primary advisors.
`getAccountDetail`/guide pages then show "no guide", and the exact-one-guide invariant the comment
at `:225-228` promises is broken. Fix: a `SECURITY DEFINER` RPC that closes and opens in one
statement, or `rpc('assign_primary_advisor', …)`; barring that, re-open the old row on failure.

#### M3. Status changes are read-modify-write with no compare-and-set
- `src/server/actions/admin.ts:327-359` loads the target, decides, then
  `.update({status}).eq('id', target.id)` with no `.eq('status', target.status)`.

Two admins (office + chair) acting at once produce a lost update and an audit `before` that never
existed. Fix: add `.eq('status', target.status)` and treat `0 rows` as "changed meanwhile, reload".

#### M4. The console cannot suspend or graduate an account, and its comment says otherwise
- `src/components/admin/types.ts:3-4` — "`suspended` and `alumni` are set elsewhere."
- `src/server/actions/admin.ts:36-40` — Zod enum is only `active | on_hold | blocked`.
- Nothing in `src/server/**` writes `'suspended'` or `'alumni'` (grep: only reads at
  `session.ts:254`, `guard.ts:25`, `auth.ts:80`, `exports.ts:138,309`).

So two of the five lifecycle states are unreachable except by hand-written SQL, the middleware's
suspended branch is effectively dead, and `statusReason` (`session.ts:253-270`) can only ever fire
for `on_hold`. Requirement §5 gives the office "account lifecycle". Fix: add the two transitions with
explicit guards (only super_admin may suspend; alumni only from active and only by office/chair
within the org), or delete the states from the UI filters so the console stops advertising them.

#### M5. `revokeRole` deletes every scope of a role, while the console claims to manage only global grants
- `src/server/actions/admin.ts:511-517` — `delete().eq('user_id').eq('role_key')`, no scope filter.
- `src/server/actions/admin.ts:83-87` — `isEmptyScope` exists and is used only on the grant path
  (`:426`), with the comment "The console only grants global roles; scoped grants are left to their
  module."
- `supabase/migrations/0001_schema.sql:112-116` — the unique index is
  `(user_id, role_key, coalesce(scope,'{}'))`, i.e. scoped grants are a supported, distinct row.

Today no module writes a scoped grant (grep for `scope: {`), so this is latent; the moment one does
(e.g. project-scoped `prof`), a chair clicking "revoke professor" wipes the project grant too, and
the audit row claims a global revoke. Fix: `.filter('scope', 'eq', '{}')` (or
`is('scope','null')`) plus an explicit "N scoped grants of this role were left in place" message.

#### M6. Seat transfers accept any past or future effective date
- `src/server/actions/org-seat.ts:30-35` and `:128` — `effectiveOn` is any `YYYY-MM-DD` the client sends.
- `supabase/migrations/0045_multi_org.sql:944-975` closes every seat overlapping that date.

A backdated transfer closes the current tenure *in the past*, so the seat history is rewritten to
say someone else held authority on dates when decisions were actually taken — and
`org_role_seats` is the evidence table the audit page points at (`admin/audit/page.tsx:77-78`).
Future dates schedule a change with no way to cancel it from the UI. Fix: reject
`effectiveOn < todayIST()` unless the actor is `super_admin`, and cap `effectiveOn` at today + 90
days; audit the bound.

#### M7. Seat eligibility is "active membership", nothing else — a scholar can be made office
- `src/app/(app)/admin/org/page.tsx:141-160` — office candidates = active + member; chair candidates
  additionally need `prof`.
- `supabase/migrations/0045_multi_org.sql:910-931` — the only holder checks are active profile +
  active membership. `setup_org` (`0053:149-174`) is the same, plus `prof` for the chair.

Requirement §2/§5 make the office a *staff* function with "entire operational control". A B.Tech
student with a live MTP membership is a valid office candidate in the UI and passes the function.
Fix: require `member_type in ('staff','faculty')` for office (and `faculty` for chair) in both the
candidate query and the SQL function; expose the member type in the picker.

#### M8. The office can block the chairperson; there is no last-chair guard
- `src/components/admin/permissions.ts:170` — office: `!isAdminAccount(target)`, i.e. anything
  except super_admin, **including the chair**.
- `src/server/actions/admin.ts:344-346` — the only "last one" guard is for `super_admin`
  (`isLastActiveSuperAdmin`, `:261-266`).

Requirement §3 makes the chair the org's final authority; the operational role can disable it. The
org can recover (office or SA can transfer the seat to another `prof`), but there is a window with
no chair and no `prof` to promote if the office is also unavailable. Fix: never let office target
the live chair seat holder; require SA for that, and add an `isLastLiveChair` guard symmetrical to
the super-admin one.

#### M9. Raw database and provider messages are returned to the console
- `src/server/actions/platform.ts:159-161, 203, 217, 234` (RPC text, RLS text)
- `src/server/actions/org-seat.ts:120, 135` (`error.message`)
- `src/server/actions/admin.ts:626` (`rpcError.message`)
- `src/server/actions/accounts.ts:118, 138, 149, 315, 325` (GoTrue/Postgres text — including
  "A user with this email address has already been registered", an account-existence oracle for any
  office user)

The audience is privileged, so this is not a public leak, but it exposes policy names, constraint
names and table names, and it makes H1's failure look like a user error. Fix: map known codes
(`42501` → the same denial the gate would give — `isAuthorityDenial` already exists in
`src/lib/authority.ts:54-56` and is unused by `platform.ts`/`org-seat.ts`; `23505`; `22023`) and log
the raw text.

#### M10. Audit rows are missing or racy on four account paths
- `src/server/actions/accounts.ts:152-172` — `account.create` audit is a floating `.then()`; the
  action returns before (and regardless of) the insert. On a serverless runtime the promise can be
  dropped after the response.
- `src/server/actions/accounts.ts:327-345` — same pattern for `advisor.assign`.
- `src/server/actions/accounts.ts:387-462` — `sendRecoveryEmail` writes **no** audit row at all, for
  either `reset` or `welcome`. A credential link is issued with no trace of who issued it or for whom.
- `src/server/actions/onboarding-admin.ts:1188-1201` — same floating `.then()` for
  `onboarding.toggle`.

Requirement §9 ("every staff view of another person's sensitive data is access-controlled and
audited") and the audit-fix release both assume these rows exist. Fix: `await` the insert (and treat
failure as a warning in the returned message, as `admin.ts:69-71` already does), and add an audit row
to `sendRecoveryEmail` (`account.credential.reset` / `.welcome`, `entity_type: 'profile'`).

#### M11. The only seat-related RLS test asserts an audit action that `0047` renamed — it cannot pass on this schema
- `tests/rls/rls-suite.mjs:1981-2005` — calls `public.transfer_chair($1, '…')` (two positional args)
  and then asserts exactly one `audit_log` row with `action = 'chair.transfer'`.
- `supabase/migrations/0047_org_admin_fixes.sql:52` drops `public.transfer_chair(uuid, text)` and
  `:269-293` writes the audit row as **`org.seat.transfer`**.
- `supabase/migrations/0043_audit_hardening.sql:826-831` is where `chair.transfer` came from; that
  function no longer exists.

Failure path: on a database built from all migrations the test fails twice over.
1. `0047`'s `transfer_chair` requires a real `org_memberships` row for the target
   (`0047:139-151`) and has no legacy home-org fallback, while the suite never inserts any
   `org_memberships` row (grep: 0 hits). The RPC raises "The new chair must be an active member of …"
   before the role assertions run.
2. Even if it got past that, the audit assertion at `rls-suite.mjs:2001-2004` looks for
   `chair.transfer`, and the row is now `org.seat.transfer`, so `assert.equal(0, 1)` fails.

So the one test that claims "transfer_chair is atomic with prof retention + audit_log" is stale, and
because it is the only chair/seat case in the suite it is also the reason the missing
`org_role_seats`, `org_memberships`, `setup_org`, `transfer_org_seat` and `feature_flags` cases went
unnoticed. Either the suite is not run in CI or the gate is red.

Fix: create the membership in the fixture, update the call to the 3-arg form and the assertion to
`org.seat.transfer`, then add the deny cases (office transferring the *chair* seat, a holder with no
membership, a backdated transfer) and the org/membership/feature-flag cases from gap 5.

---

### Low

- **L1. The AAL2 policy can switch itself off.** `session.ts:250-251` and `middleware.ts:195-196`
  treat `policy.mfa_required = false` as "no AAL2 anywhere", including the platform console, and the
  flag is toggled by H1's audit-failing action. Acceptable by design, but the toggle should require
  AAL2 *and* a typed confirmation, and should leave a durable record.
- **L2. Two "today"s.** `session.ts:95` and `lib/org.ts:69-71` use UTC (`toISOString().slice(0,10)`);
  the student boundary uses `todayIST()` (`session.ts:200`). Between 00:00 and 05:30 IST the seat and
  membership filters are on the previous day while the access boundary is on the current one. Align
  on one helper (`todayIST`) at every comparison, or state UTC in the schema doc.
- **L3. Three drifting route lists.** `middleware.ts:28-53` (`PROTECTED_PREFIXES`), `lib/access.ts:64-121`
  (`ROUTE_ACCESS`) and `nav-config.ts` are maintained separately. `/notifications`, `/supervision`,
  `/assignment` are absent from the proxy list (each page guards itself, so no open door — but no
  proxy AAL gate either, which is what H3 exploits). Derive the proxy matcher from `ROUTE_ACCESS`.
- **L4. `/admin/settings` has two gates and neither is the route table.** `lib/access.ts:120` says
  `/admin` → STAFF, so office/chair pass the route rule; `admin/settings/page.tsx:56-60` then
  redirects non-super-admins, and `admin/page.tsx:43` hides the card. Add
  `{ prefix: '/admin/settings', roles: ['super_admin'] }` to `ROUTE_ACCESS` so the three layers agree.
- **L5. `/admin/org` is hard-coded to CQST and gates its form on the raw role.** `admin/org/page.tsx:46, 64`
  resolve CQST by code; `:162-167` shows the transfer card for `roles.includes('office'|'chair')`
  even when the seat is gone (the action then denies, H2/C1). The same hardcode is in
  `org-seat.ts:97-106`, so a second org's seats cannot be transferred from the UI at all.
- **L6. Silent truncation in candidate lists.** `admin/_lib/data.ts:148-152` caps accounts at 200
  (seat candidates, `admin/org/page.tsx:141`), `queries/platform.ts:199-208` caps setup holders at
  500 and filters chair candidates from a second query with no pagination. A realistic cohort
  silently loses candidates. Fix: server-side search or an explicit "refine" state.
- **L7. `next` is dropped after sign-in.** `middleware.ts:165-168` sets `?next=`; `login/page.tsx`
  reads only `error`; `auth.ts:105` always redirects to `/dashboard`. A deep link always lands on the
  dashboard. Reuse `safeNextPath` (`mfa/page.tsx:12-15`) in the login form and action.
- **L8. `setup_completed_at` is never backfilled.** `0053:31-44` adds the columns; the seeded CQST
  row (created by `0045`) stays `NULL`, so the console paints CQST as "Setup incomplete"
  (`admin/platform/page.tsx:197-233`) forever, and the pending index
  (`0053:42-44`) never clears. `setup_org` then refuses the code via the `23505` branch
  (`0053:134-147`) rather than the "already completed" branch, and there is no "complete setup" path
  for an org that exists without seats. Backfill `setup_completed_at` for CQST in `0053` (or a 0054)
  and add a repair path.
- **L9. `hasRequiredAal` exists five times, plus two inline re-implementations, and its fallback
  branch is dead in all of them.**
  `accounts.ts:32-40`, `admin.ts:101-109`, `platform.ts:82-91`, `onboarding-admin.ts:69-77`,
  `student-access.ts:55-62`, then inline at `middleware.ts:175-196` and `guard.ts:29-31`. Every copy
  starts `if (session.mfaRequired !== undefined)` and `SessionUser.mfaRequired` is a non-optional
  boolean (`session.ts:53`), so the fallback (`isPrivileged` + live AAL read) is dead code
  everywhere — harmless, but it means nobody has re-read the rule since it was written, which is how
  H3 happened. Collapse to one `requireAal2()` in `src/server/auth/`.
- **L10. `isLastActiveSuperAdmin` would answer wrongly for an office actor.** `admin.ts:230-258`
  reads `user_roles` with the **user** client and comments "Only a super admin can reach this check" —
  false: `setAccountStatus` is reachable by office. The office's RLS-limited read
  (`user_roles_select`, `0015:1362-1367`) sees only its own rows, so the function would report
  "last super admin" for any super-admin target. Currently unreachable only because `canSetStatus`
  rejects super-admin targets first (`permissions.ts:170`). Read it with the admin client, or assert
  the actor is SA.
- **L11. `getSession` treats every seat/role read failure as "nothing".** `session.ts:103-135` never
  inspects `error` for `roleRows`/`seatRows`; a transient failure yields `roles: []` and no seats,
  which makes `isOrgOffice` fall back to the *legacy bridge* and can show an office seat holder as a
  global office (the opposite of fail-closed). RLS still denies the write, so this is a hint bug;
  log and fail closed (`isOrgOffice = false`) instead.
- **L12. Four server actions begin with a page guard, so a lapsed session "redirects" instead of
  returning an error.** `accounts.ts:52, 194, 230, 361` call `requirePageAccess(...)` inside a
  `'use server'` action; `guard.ts:21-48` answers with `redirect()`, which throws `NEXT_REDIRECT` and
  makes the action respond with a redirect rather than the `{ ok: false, message }` its caller
  destructures (`create-account-form.tsx`, `account-actions.tsx`). The form shows nothing and the
  page may navigate under the user. Actions should take a session and return a typed denial; keep
  `redirect()` for pages only.

---

## 2. Must-have gaps against the requirements

Ordered by the requirement they break. "Must-have" = a release blocker under
`docs/REQUIREMENTS_CQST_NEXT.md` §1/§5 or a "Known gap" in `docs/USE_CASES.md` that is still open.

1. **Break-glass does not exist.** Requirement §1 ("`super_admin` … is **not** a data superuser: it
   does not get academic queues or org records by default") and §5 ("every super-admin data access
   is an explicit, audited break-glass action"). Evidence: `lib/access.ts:43-59` puts `super_admin`
   in `EVERYONE`, so `/leave`, `/claims`, `/progress`, `/tasks`, `/bookings`, `/requests`, `/bugs`,
   `/dashboard` all open (`:64-121`); `0045:1146` and `0045:1240` return every leave request and
   claim to the platform role across all orgs; `nav-config.ts:79-96` shows every student and staff
   section. There is no "reason" field, no elevation step and no audit row on any of these reads.
   That is USE_CASES gap G4, still open, and it is the single largest requirement violation in this
   domain.
2. **The seat model is not the authority for account administration.** Requirement §2 ("one office
   seat, one chair seat … changing the holder is a seat transfer") and §5 (office runs accounts)
   versus C1/H2: the office seat is decorative for `/admin/users` and fully decorative for
   `createAccount`, while the *former* holder keeps the power. Two contradictory definitions of
   "office" coexist in one release.
3. **The chair cannot hold `prof`.** Requirement §3 (chair "also holds `prof` for their own research
   group, students and projects") versus H5/`0021`. Either the constraint or the requirement must
   go; right now the code silently strips the role on every transfer.
4. **Multi-org is not gated and not safe.** Requirement §10 ("Multi-org readiness (not active this
   cycle)"), `MULTI_ORG_SCHEMA.md` §7 ("Do not activate a second org until the deferred list is
   closed") and §8. Yet `setupOrgAction` lets a super-admin create a second org today
   (`platform.ts:123-173`, `0053:57-284`), and H4 shows the switch then mis-scopes every write. The
   deferred list is also still open on the tables this domain owns: `user_roles` grants are global
   and org-unscoped (`0015:1362-1395`; `app.can_grant_role` is rank-only, `0015:119-136`), so a
   direct PostgREST call by a chair can grant `office`/`prof` to a person in another org, bypassing
   the action-layer `sharesOrg` check (`permissions.ts:115-128`) entirely. RLS is the authority;
   this policy is not org-aware.
5. **There is no two-org RLS suite, and the one seat test is stale.** Requirement §11 Phase 7
   ("Two-org RLS suite (allow + deny) even though only CQST is seeded") and `MULTI_ORG_SCHEMA.md` §9.
   `tests/rls/rls-suite.mjs` has no `org_units`, `org_memberships`, `org_role_seats`, `setup_org`,
   `transfer_org_seat`, `feature_flags` or super-admin-audit-insert case, and its single chair-transfer
   case asserts a renamed audit action (M11), so it cannot be green against this schema. Every High
   finding above except H5 would have been caught by one of those cases.
6. **No account lifecycle beyond hold/block.** Requirement §5 ("account lifecycle") and the
   middleware's own suspended branch: M4.
7. **No org administration UI for a second org.** Requirement §10 + Phase 4 ("Office approval queue
   per org", "booking/resource/seat administration per org"). There is no screen to add a
   membership, change a member type, retire an org, set `office_email`/`chair_email`, or transfer a
   seat in an org other than CQST (L5/H6).
8. **Platform console is not a complete platform surface.** `docs/REQUIREMENTS_CQST_NEXT.md` §2
   ("seat transfer does not create an account, change a password, or change an address"; mailboxes
   future) is honoured — good — but the console offers no org edit/retire, no membership management,
   no audit view of its own actions (H1), and 8 of its 10 writable flags are read nowhere in
   `src/**` (`module.leave|events|announcements|directory|conferences|projects|digests|email_inbound`
   appear only in `platform-policy.ts:32-43`), so "feature flags" is largely a UI placebo.
9. **No audit of credential issuance or export.** Requirement §9 + `rbac.ts` `reports.export` /
   `accounts.reset_password` permissions. `sendRecoveryEmail` writes nothing (M10), and
   `/admin/users/export` (`admin/users/export/route.ts:26-75`) neither checks `reports.export` nor
   writes an audit row.
10. **Docs vs code drift on the console's own promises.** `MULTI_ORG_SCHEMA.md:354-357` says "A
    session-level active-org switch is not implemented", but `co_org` *is* implemented as a
    session-level switch (`lib/org.ts:31, 210-269`, `actions/org.ts`) — it just is not wired to
    Postgres. `components/admin/types.ts:3` says suspended/alumni "are set elsewhere"; nothing sets
    them. `admin.ts:629` says the chair transfer forces a session refresh; it does not (M1).

---

## 3. Improvements

1. **One authority module, two consumers.** `src/lib/authority.ts` already answers the only question
   that matters (`canManageOrg`, `canActAsOrgOffice`). Make `components/admin/permissions.ts` consume
   it by adding `isOrgOffice`/`isOrgChair` to `AdminActorShape` and treating them as the office/chair
   predicate; then `accounts.ts` can import the same thing. That single change closes C1's read side
   and H2 together, and it is where the graph shows the split (see §6).
2. **Make the audit write a precondition, not a courtesy.** One helper
   `writeAudit(supabase | admin, row)` in `src/server/`, used by every action, that (a) prefers the
   user client, (b) falls back to the admin client, (c) returns a typed `audited: boolean`, and (d)
   is `await`ed. `admin.ts:276-305` is 80% of it; lift it out and delete the five local copies of
   `hasRequiredAal` at the same time.
3. **`requireAal2()` in the auth module**, called by every privileged action, with a unit test that
   enumerates the exported actions (a `readFileSync` + regex test is enough and matches the style
   already used in `tests/unit/authority-seats.test.ts:205-241`).
4. **State the org-selection contract in one place.** Either `getActiveOrg()` is presentation and the
   DB is primary (then remove the switcher while one org is seeded and gate `setupOrgAction`), or the
   selection is a real session fact (then set a GUC and read it in `app.active_org_id()`). Half-way
   is H4.
5. **A "who may hold this seat" predicate in SQL and TS.** Requirement §2/§5 make office a staff
   role; encode `member_type` in `transfer_org_seat`/`setup_org` and in the candidate query (M7). Add
   a `seat_eligibility` view so the support page can explain a refusal.
6. **Bind the effective date.** M6 is cheap to fix and protects the audit narrative, which is the
   whole point of `org_role_seats` as the history table.
7. **Make `/admin/platform` self-documenting about its own audit state.** A banner computed from
   `audit_log` for the last 24h (`action like 'platform.%'`) would have made H1 obvious on day one.
8. **Replace the RLS-suite gaps with a two-org fixture.** One fixture (`CQST` + `SPACE`, one office
   seat each, one shared person) unlocks allow/deny coverage for seats, grants, audit insert, org
   scoping and the platform console — see gap 5.

---

## 4. Optimizations

1. **The session is resolved twice per navigation.** `middleware.ts:107` (`getUser`) + `:120`
   (profile) + `:176` (roles) + `:177` (AAL) + `:182` (flag) runs the same five reads that
   `getSession()` repeats (`session.ts:99-135`). Per authenticated page that is ~2 `getUser`
   round-trips (3 when `listMyOrgs`/`getActiveOrg` re-resolve the user, `lib/org.ts:77-84, 226`),
   ~10 PostgREST calls, plus `todayIST()` work. Options, cheapest first: (a) have the proxy stamp a
   short-lived internal header/cookie with `{userId, status, roles[], aal, mfaRequired, activeOrg}`
   that `getSession` trusts for the request and revalidates on the next one; (b) drop the proxy's
   role/AAL read for paths that are not in a "privileged" subset and rely on the page guard (safe
   because H3's fix moves the real gate into actions); (c) at minimum, reuse the `getUser()` result:
   `listMyOrgs`/`getActiveOrg` should accept the already-known `userId` instead of calling
   `auth.getUser()` again.
2. **Three queries where one join suffices.** `listMyOrgs` (`lib/org.ts:100-122`) reads
   `org_memberships` then `org_units`; `getActiveOrg` then re-reads `user_roles` for the super-admin
   case (`:154-164`) and `org_units` again in `fallbackOrg` (`:176-181`). A single PostgREST embed
   (`org_memberships?select=…,org_units(…)`) removes two round-trips on every page of the app.
3. **`createAdminClient()` is constructed per call.** It has degree 210 in the graph (`createAdminClient()`
   is the #3 god node) and builds a fresh `SupabaseClient` each time — e.g. `admin/_lib/data.ts` can
   call it twice in one render (`:112`, `:192`) and `getAccountDetail` adds a third. Memoise per
   request (`cache()` around a module-level factory) exactly as `getSession` is memoised.
4. **`/admin/users` reads every role and every membership for the page it is about to truncate.**
   `listAccounts` (`_lib/data.ts:129-174`) fetches 200 profiles, then all their `user_roles`, then all
   their `org_memberships` (service role, `org-context.ts:44-49`) — three queries with an `IN` list
   that grows with the page. For the list view, a single embedded select or a count-first pagination
   would cut the payload by an order of magnitude. The CSV export (`export/route.ts:36`) repeats the
   whole thing and is unaudited.
5. **`listPlatformOrgs` is called twice per console render** (`platform/page.tsx:70-71`:
   `listPlatformOrgs()` and `listPlatformOrgChoices()`, which internally calls `listPlatformOrgs()`
   again, `queries/platform.ts:110-115`). Wrap in `cache()` or compute choices from the first result.
6. **The AAL check exists five times, plus two inline.** Beyond the bug (L9), each copy does a
   live `getAuthenticatorAssuranceLevel()` when its dead fallback branch is ever revived — 2 network
   calls per action. One memoised helper.
7. **`activeRecipientIds()` pages profiles in 1000s up to 20 pages** (`platform.ts:259-278`) then
   chunks notifications at 500 (`:299-313`). For a portal of 20k that is 20 reads + 40 notification
   batches inside one request. Move the fan-out to the existing cron/outbox path (the email layer
   already has one) instead of doing it inline in the publish action.

---

## 5. Domain completeness

Measured against `docs/USE_CASES.md` §1 plus `REQUIREMENTS_CQST_NEXT.md` §1-§6 and §11 for the
auth/org/platform/admin slice. 30 discrete requirements; `done` = correct in code **and** enforced by
Postgres; `partial` = works on one path and not another. Audit completeness is deducted separately
below, because two rows are functionally correct but untraceable.

| # | Requirement | State | Evidence |
|---|---|---|---|
| 1 | Password sign-in with neutral errors | done | `actions/auth.ts:30-49` |
| 2 | blocked/suspended refused at sign-in, proxy and guard | done | `auth.ts:80-89`, `middleware.ts:153-162`, `guard.ts:25-27` |
| 3 | on_hold/alumni read-only | partial | banner only; writes fail via `is_member()` (`0049:274-288`) with raw errors |
| 4 | MFA enrolment + AAL2 for privileged roles | partial | `session.ts:245-251`; H3, L1, L9 |
| 5 | AAL2 at the request boundary for actions/API | partial | `middleware.ts:198-208` is path-based (H3) |
| 6 | Password reset via single-use link | done (unaudited) | `auth.ts:122-164`, `accounts.ts:387-462` |
| 7 | Self-service password change | done | `auth.ts:168-190` |
| 8 | Org model: units, memberships, dated seats | done | `0045:209-499, 759-847`, `MULTI_ORG_SCHEMA.md` |
| 9 | Active-org selection | partial | UI-only (H4) |
| 10 | Seat transfer: atomic, one-live-seat, audited | done | `0045:853-1014`, exclusion + one-open index |
| 11 | Seat revocation removes authority | partial | chair yes (`0047`), office **no** (C1) |
| 12 | Seat-only office/chair can run every office command | partial | 0052 covers TA/freeze/cycles/reports; console does not (H2) |
| 13 | Seat eligibility (office=staff, chair=faculty) | partial | chair needs `prof`; office needs nothing (M7) |
| 14 | Chair also holds `prof` (req §3) | **missing** | H5, `0021` |
| 15 | One-time org setup: org+seats+memberships, no account/mailbox | done | `0053:57-292`, `platform.ts:123-173` |
| 16 | Second-org administration (members, seats, settings, retire) | **missing** | no screen; CQST hardcodes at L5 |
| 17 | Account creation records the org membership | **missing** | H6 |
| 18 | Seat history listed with state | done | `admin/org/page.tsx:281-347` |
| 19 | Platform console isolated to `super_admin` | done | `access.ts:119`, `platform.ts:93-113` |
| 20 | Feature-flag governance (allowlist + audit) | partial | allowlist done; audit fails (H1); 8/10 inert |
| 21 | Changelog publish + notify | partial | publishes, audit fails, notify skipped (H1) |
| 22 | Org list + setup bookkeeping | partial | no backfill (L8), no edit/retire/logo/mailbox |
| 23 | Account creation (invite, no password) | partial | works, but C1/H6 |
| 24 | Status moderation | partial | hold/block/activate only (M4) |
| 25 | Role grant/revoke with hierarchy | partial | global-only, org-unscoped, scope-blind (M5, gap 4) |
| 26 | Credential reset / resend welcome | partial | works; no audit (M10) |
| 27 | Advisor assignment | partial | non-atomic (M2), floating audit |
| 28 | Chair transfer | partial | strips `prof` (H5), dead signOut (M1) |
| 29 | Account export | done (unaudited) | `export/route.ts:26-75` |
| 30 | Break-glass for super-admin data access | **missing** | gap 1 |

**Completeness: 10 done, 16 partial, 4 missing → (10 + 8) / 30 = 60%.**

Two deductions make the release-ready number lower. First, two of the "done" rows (6, 29) are
functionally complete but write no audit row at all, which the requirements make part of "done";
counting them as partial gives (8 + 18 × 0.5) / 30 ≈ 57%. Second, five rows (11, 12, 23, 25, 28)
are only half-true because the seat and the global role disagree (C1/H2/H5); each of those loses its
half-step, which lands around **45-50%** for "correct, enforced in Postgres, and audited" — the
definition `docs/USE_CASES.md:20-22` actually uses. The single highest-leverage fix is H2+C1 (one
authority module): it moves rows 11, 12, 23, 25 and 28 from partial toward done at once.

---

## 6. Graph insight (`graphify-out/GRAPH_REPORT.md`, `graph.json`)

Degrees/communities below are read from `graph.json` (3834 nodes, 12782 edges, 153 communities).

**God nodes in this domain.** `requirePageAccess()` (community 21, degree 180) and `getSession`
(community 16, degree 138) are the two hubs every guarded page passes through; `createClient()`
(281) and `createAdminClient()` (210, community 50) are the hubs of the *data* plane. The shape is
correct for the route layer and dangerous for the authority layer: the two nodes that decide *who*
may do something — `canManageOrg()` in community 68 and `accountCapabilities()` in community 52 —
have **no edge between them**. The graph is telling you exactly what C1/H2 are: two authority
models, one seat-aware (`src/server/auth/authority.ts:27`, degree 18) and one role-aware
(`components/admin/permissions.ts:232`, degree 10), with nothing forcing them to agree.

**Communities that matter.**
- **68 "authority"** (24 nodes): `canManageOrg()`, `canActAsOrgOffice()`, `isAuthorityDenial`,
  `RLS_DENIED`, plus the TA/freeze/cycle actions and the seat contract test. This is the good model —
  and it is a policy-module island: it reaches the leave/claims/progress actions but not the admin
  console.
- **52 "admin permissions"** (29 nodes): `canSetStatus`, `canGrant`, `canRevoke`, `canTransferChair`,
  `sharesOrg`, `managesTargetOrg`. Pure, well-tested, and blind to seats. Its only link to the org
  plane is a plain `orgIds` array.
- **56 "admin actions"** (27 nodes): `loadActor`, `loadTarget`, `grantRole`, `revokeRole`,
  `setAccountStatus`, `transferChair`, `writeAudit`, and its own `hasRequiredAal()`. This is where
  the two models meet — and where the seat-aware gate immediately hands off to the role-only
  capability functions, i.e. the seam in H2.
- **58 "admin reads"** (25 nodes): `getAccountDetail`, `listAccounts`, `loadOrgsForUsers`, plus its own
  `isLive()` and `todayIso()`. Those two rules are re-implemented at least four times across this
  domain (`session.ts:77-81`, `admin.ts:73-77`, `_lib/data.ts:65-69`, `lib/org.ts:73-75`,
  `org-context.ts:27-35`), which is exactly how L2 drifted.
- **70 "org"** (23 nodes): `getActiveOrg`, `setActiveOrg`, `listMyOrgs`, `ORG_COOKIE` (degree **1** —
  the leaf that H4 is about), `fallbackOrg`, `isLiveSuperAdmin`.
- **115 "middleware"** (9 nodes): `updateSession`, `isProtectedPath`, `PROTECTED_PREFIXES`, `proxy`.
  It has **no edge to community 70 or 68**: the proxy has no concept of org, seat or `canManageOrg`.
  That isolation is the structural reason H3 exists — the only global gate it can apply is a path
  prefix and a role list.
- **119 "seat transfer"** (8 nodes): `transferOrgSeatAction`, `SeatDatabase`, `onSubmit`, `todayIso`.
  Degree 8, and **no edge to any `hasRequiredAal()`** — the five copies sit in communities 2, 20, 45,
  56 and 77. A leaf component that never learned about MFA.

**Orphans and thin spots.** `ORG_COOKIE` (degree 1) and `resolveStudentAccess` (degree 5) are the
two lowest-degree symbols that carry a whole security contract. The 27 omitted thin communities and
the 1244 nodes with ≤1 connection include almost all of `src/server/services/platform-policy.ts`'s
constants; `PLATFORM_AAL_DENIAL` has degree 2. Nothing in the graph represents SQL at all — the
migration files are not parsed — so `app.is_org_office`, `transfer_org_seat`, `setup_org`,
`audit_log_insert` and `can_grant_role` are **invisible** despite being the actual authority. That is
the graph's most important limitation for this audit: it can see that the TypeScript has two
authority models, and it cannot see that Postgres has three (global role, seat, legacy bridge).

**Reading the graph as a roadmap.** The three lowest-cost, highest-value edges to add are
`accountCapabilities → canManageOrg` (fixes H2), `transferOrgSeatAction → requireAal2` (fixes H3),
and `updateSession → getActiveOrg` (makes the proxy org-aware, which is the prerequisite for H4).
Each is a single import, and each would visibly merge two communities that currently only meet
through a type.
