# Audit 10 — Second-organisation proof (independent verifier)

Repo: `D:\M.Tech\CQST_Portal` · branch `fix/deep-audit-p0` · head **`0074`**
Probe database: `cqst_probe_org2` (a private clone; dropped at the end)
Shared database `postgres`: **never written to**

Read-only proof. The only file this report changes is itself. No application
code, no existing migration, no test and no other document was edited, and no
`0073` fix was needed (see §14 for why the two remaining gaps are deliberately
not SQL-only fixes).

---

## 0. Verdict

**Pass, 158 of 158 checks, at head `0074`.** A real second organisation was
created through the shipped platform path (`setup_org`), completed, populated
with an office seat, a chair seat, a guide, a scholar and project staff, and then
driven through every requested lifecycle as those actors: onboarding → guide →
office approval, leave → guide → chair, claim → office, hall booking → office,
meeting + minutes, notification insert/read, export org filter, audit org
stamping, per-org natural keys, and a chair handover.

Every allow-path works **because of the live seat**, not a global role: the
organisation-2 office holds **no** `user_roles` row at all (check `F7`) and still
reads, decides and writes its own org's rows. Every cross-org direction is
denied, in both directions, with the exact SQLSTATE or row count recorded below.
The single-home organisation is byte-identical at the end (`Z1`–`Z8`).

No defect was found that requires a SQL fix from this probe. Three non-isolation
observations are recorded in §14; none is a cross-tenant leak and none can be
closed correctly in SQL alone.

| # | Flow | Checks | Result |
|---|------|--------|--------|
| 1 | Organisation lifecycle (`setup_org` + `set_org_active`) | 10 + 13 | Pass |
| 2 | Onboarding application → guide → office approve | 17 | Pass |
| 3 | Leave submit → guide → chair | 18 | Pass |
| 4 | Claim submit → office decide (+ project staff) | 10 + 4 | Pass |
| 5 | Hall booking → office decide | 7 | Pass |
| 6 | Meeting + minutes | 17 | Pass |
| 7 | Notifications insert + read | 10 | Pass |
| 8 | Export org filter + audit org stamping | 4 + 13 | Pass |
| 9 | Per-org natural keys (`0069`, `0072`) | 9 | Pass |
| 10 | Seat transfer authority (`0071`, `0074`) | 16 | Pass |
| 11 | CQST untouched | 10 | Pass |
|   | **Total** | **158** | **158 pass, 0 fail** |

---

## 1. What this proof is, and what it is not

It is a **SQL / authority** proof. Every statement below ran inside
`cqst_probe_org2` on head `0074`, in the same role and with the same request
headers PostgREST would supply (`set role authenticated`, `request.jwt.claims`,
`request.headers -> 'x-org-id'`). It proves what Postgres permits and refuses.

It is not a browser test. Where the shipped action uses the service role after an
RLS-gated read (onboarding approval, notification fan-out), the probe says so and
tests the authority gate itself — in the onboarding case by additionally running
the decision as the seat holder, which is *stricter* than the shipped path.

The tree moved while this ran (`0069`–`0074` were added by other sessions); the
probe was rebuilt and re-run after each move, so the numbers below are from a
single pristine pass at `0074`.

---

## 2. Method

### 2.1 Why a private clone

The constraint was: prove a real second org without leaving a persistent org,
account or mailbox in the shared database. The probe therefore:

1. `pg_dump` of the shared database → `createdb cqst_probe_org2` →
   `pg_restore`.
2. Apply `0068`–`0074` inside the clone only, and record them in
   `supabase_migrations.schema_migrations` so the clone reports head `0074`.
3. Run every fixture and flow in the clone.
4. `dropdb cqst_probe_org2` at the end.

No `supabase db reset` / `start`, no DDL, no row in `postgres`.

### 2.2 The ACL trap (worth recording)

The first clone used `pg_restore --no-acl`. Every `authenticated` statement then
failed with `42501 permission denied for table …` **before RLS was evaluated**, so
the first lifecycle run produced answers for the wrong reason (and one "deny" for
a table the probe could not read at all) before the cause was found. A
tenant-isolation probe that drops the ACLs proves nothing but the GRANTs.

The clone in this report was restored with ACLs intact, and the first assertion
is the one that caught it:

```sql
select has_table_privilege('authenticated', 'public.org_units', 'select'),
       has_table_privilege('authenticated', 'public.onboarding_applications', 'select'),
       has_table_privilege('authenticated', 'public.leave_requests', 'insert');
-- t | t | t
```

### 2.3 How an actor is simulated

```sql
reset role;
select set_config('request.jwt.claims',
                  json_build_object('sub', :user_id, 'role', 'authenticated')::text, false);
select set_config('request.headers',
                  json_build_object('x-org-id', :org_id)::text, false);
set role authenticated;
-- … the statement under test …
reset role;
```

`auth.uid()` reads `request.jwt.claims`; `app.request_org_id()` reads
`request.headers ->> 'x-org-id'`; `app.active_org_id()` accepts that header only
when the caller holds a live membership (`0061`). This is exactly what the proxy
stamps, so a write policy of the form `org_id = app.active_org_id()` is exercised
as a real request.

Expectations are recorded and compared in a scratch table (`probe.results`), so a
pass/fail is computed by Postgres, not by reading the transcript.

---

## 3. The actors

| Key | Account | Global roles | Membership | Seat |
|-----|---------|--------------|------------|------|
| `cqst_super` | e2e.superadmin@local.test | `super_admin` | CQST | — |
| `cqst_office` | e2e.office@local.test | `office` | CQST | CQST office |
| `cqst_chair` | e2e.chair@local.test | `chair` | CQST | CQST chair |
| `cqst_guide` | e2e.guide@local.test | `prof` | CQST | — |
| `cqst_scholar` | e2e.scholar@local.test | `phd` | CQST | — |
| `org2_office` | probe.org2.office@local.test | **none** | PROBE2 (staff) | PROBE2 office |
| `org2_chair` | probe.org2.chair@local.test | `prof` | PROBE2 (faculty) | PROBE2 chair |
| `org2_admin` | probe.org2.admin@local.test | **none** | PROBE2 (staff) | — (takes the office seat in T15) |
| `org2_guide` | probe.org2.guide@local.test | `prof` | PROBE2 (faculty) | — |
| `org2_scholar` | probe.org2.scholar@local.test | `phd` | PROBE2 (scholar) | — |
| `org2_staff` | probe.org2.staff@local.test | `project_staff` | PROBE2 (project_staff) | — |

The org-2 office is deliberately **role-less**: it has no `user_roles` row at all
(`F7`), so every allow-path it exercises is seat authority. The chair also holds
only `prof` (the rank `setup_org` requires), never the global `chair` marker.

Organisation ids in this run:

```
CQST   e1ed764d-8560-4ea9-b6cb-9d3e1104ff6b
PROBE2 8f2f10ea-db1d-46e3-a5f2-e0de39a53db6
```

---

## 4. Flow 1 — organisation lifecycle, through the shipped path

`0053` ships `public.setup_org()`, which writes the `org_units` row, both seats,
both holder memberships, `setup_completed_at` and the `org.setup` audit row in one
transaction. `0066` ships `public.set_org_active()`, the only lifecycle switch.

```sql
-- as cqst_super, no x-org-id header
select public.setup_org(
  'PROBE2', 'Probe Second Centre', 'centre',
  null, null,
  '…org2_office…'::uuid,   -- p_office_holder
  '…org2_chair…'::uuid     -- p_chair_holder
);
```

`set_org_active` was then driven in both directions and against the home org:

```sql
-- L1 seat-only office tries it            -> 42501
select public.set_org_active(probe.org('org2'), false, 'probe attempt');
-- L2 the home org cannot be retired      -> 22023
select public.set_org_active(probe.org('cqst'), false, 'probe attempt');
-- L3 unknown org                         -> 22023
select public.set_org_active('0000…00aa', false, 'probe attempt');
-- L4 / L7 the platform role may flip it  -> true / true
select public.set_org_active(probe.org('org2'), false, 'probe deactivation');
select public.set_org_active(probe.org('org2'), true,  'probe reactivation');
```

| Check | Expected | Actual | Pass |
|-------|----------|--------|------|
| F1 setup_org created exactly one second org | 2 | 2 | t |
| F2 org2 setup_completed_at is set | true | true | t |
| F3 org2 has exactly two live seats | 2 | 2 | t |
| F4 org2 office seat holder is the seeded office | true | true | t |
| F5 org2 chair seat holder is the seeded chair | true | true | t |
| F6 org2 has six active memberships | 6 | 6 | t |
| F7 **org2 office holds no global role (pure seat authority)** | 0 | 0 | t |
| F8 org2 chair holds only prof globally | prof | prof | t |
| F9 org.setup audit row stamped org2 | 1 | 1 | t |
| F10 CQST org row unchanged | `94a58c3e…` | `94a58c3e…` | t |
| L1 org2 seat-only office may not deactivate an org | 42501 | 42501 | t |
| L2 home organisation cannot be deactivated | 22023 | 22023 | t |
| L3 unknown organisation is refused | 22023 | 22023 | t |
| L4 super-admin deactivates org2 | true | true | t |
| L5 org2 is now inactive | false | false | t |
| L6 org.deactivate audit row stamped org2 | 1 | 1 | t |
| L7 super-admin reactivates org2 | true | true | t |
| L8 org2 is active again | true | true | t |
| L9 org.activate audit row stamped org2 | 1 | 1 | t |
| L10 lifecycle left no CQST-stamped audit row | 0 | 0 | t |
| L11 CQST office may read the org directory row (by design) | 1 | 1 | t |
| L12 CQST office cannot read org2 memberships | 0 | 0 | t |
| L13 CQST office cannot read org2 seats | 0 | 0 | t |

`L11` is correct behaviour, not a leak: `org_units_select` is
`app.can_access_portal() and (active or super_admin or is_org_office(id) or
is_org_chair(id))` — the **name, kind and logo of an active org are a public
directory** (the join form lists them). Membership and seat rows are not, and
`L12`/`L13` confirm it.

---

## 5. Flow 2 — onboarding application → guide → office approve

Four steps, each run by the actor the shipped path uses:

1. **Submit** — the public form writes the row with an explicit `org_id`
   (`src/server/actions/onboarding.ts:1135`, `org_id: orgUnit.id`) through the
   service role. Reproduced as a service-role insert.
2. **Verify** — OTP moves `email_verification → guide_pending` and mints the guide
   token (service role).
3. **Guide** — the token page records the decision. The
   `app.guard_onboarding_columns()` trigger refuses an authenticated change to
   `guide_id/guide_approved_at/guide_token/...`, so this step is service-role in
   production and is reproduced as such.
4. **Office approve** — the action creates the account (service role) and then
   records the decision. The probe does the same two writes but records the
   decision **as the org-2 office**, which also exercises `onboarding_write` and
   the approval guard.

```sql
-- 1 submit (service role, explicit org)
insert into public.onboarding_applications (
  id, org_id, status, full_name, institute_email, personal_email, phone,
  role_key, affiliation, guide_id, safety_accepted, data_policy_accepted
) values ('1000…0001', probe.org('org2'), 'email_verification', …, 'phd',
          'probe2', probe.actor('org2_guide'), true, true);

-- 2 verify
update public.onboarding_applications
   set status = 'guide_pending', email_verified_at = now(),
       guide_token = 'probe-guide-token',
       guide_token_expires_at = now() + interval '30 days'
 where id = '1000…0001';

-- 3 guide (service role)
update public.onboarding_applications
   set status = 'office_review', guide_approved_at = now(),
       guide_token = null, guide_token_expires_at = null
 where id = '1000…0001';

-- 4 office approve, as the seat holder, with the account already created
update public.onboarding_applications
   set status = 'approved', office_decision = 'approved',
       decided_by = probe.actor('org2_office'), decided_at = now()
 where id = '1000…0001' and status = 'office_review' and office_decision is null;
```

| Check | Expected | Actual | Pass |
|-------|----------|--------|------|
| O1 application stamped with org2 | `8f2f10ea…` | `8f2f10ea…` | t |
| O2 application moved to guide_pending | guide_pending | guide_pending | t |
| O3 org2 seat-only office reads its own application | 1 | 1 | t |
| O4 org2 seat-only office may annotate its own application | 1 | 1 | t |
| O5 CQST office cannot read the org2 application | 0 | 0 | t |
| O6 CQST office cannot write the org2 application | 0 | 0 | t |
| O7 CQST chair cannot read the org2 application | 0 | 0 | t |
| O8 guide decision moved the application to office_review | office_review | office_review | t |
| **O9 approval without created_user_id is refused** | 42501 | 42501 | t |
| O10 org2 seat-only office records the approval | 1 | 1 | t |
| O11 the decided application is approved in org2 | `approved\|approved\|org2` | `approved\|approved\|org2` | t |
| O12 the decision is stamped with the org2 office as decider | `15d261e5…` | `15d261e5…` | t |
| O13 org2 office cannot read a CQST application | 0 | 0 | t |
| O14 org2 office cannot write a CQST application | 0 | 0 | t |
| O15 org-scoped abandoned sweep expires only the org2 row | 1 | 1 | t |
| O16 the stale CQST application is untouched | email_verification | email_verification | t |
| O17 the stale org2 application is expired | expired | expired | t |

`O15`–`O17` exercise the one thing `0068` adds to this flow — the two-argument
`expire_abandoned_onboarding(interval, uuid)` sweep, called as `service_role`:

```sql
set role service_role;
select public.expire_abandoned_onboarding(interval '1 day', '…org2…'::uuid);
-- 1
```

Two stale applications (`created_at = now() - 40 days`) existed, one per org; only
the org-2 row expired.

---

## 6. Flow 3 — leave: submit → guide → chair

```sql
-- as org2_scholar, x-org-id = org2 (RLS insert path)
insert into public.leave_requests (
  id, applicant_id, leave_type, starts_on, ends_on, reason,
  status, current_stage, raised_by, on_behalf_of
) values ('3000…0001', probe.actor('org2_scholar'), 'personal',
          current_date + 30, current_date + 31, 'Probe org2 personal leave',
          'draft', 0, probe.actor('org2_scholar'), probe.actor('org2_scholar'));

-- as org2_scholar
select public.submit_leave('3000…0001');          -- advisor_review / stage 1
-- as org2_guide
select public.decide_leave('3000…0001', 'approve', 'probe guide recommendation');
-- as org2_chair
select public.decide_leave('3000…0001', 'approve', 'probe chair approval');
```

| Check | Expected | Actual | Pass |
|-------|----------|--------|------|
| K1 org2 scholar opens a draft | 1 | 1 | t |
| K2 the draft carries org2 | `8f2f10ea…` | `8f2f10ea…` | t |
| **K3 a draft cannot be stamped into CQST** | 42501 | 42501 | t |
| K4 submit_leave moved the request to advisor_review | `advisor_review\|1` | `advisor_review\|1` | t |
| K5 leave.submit audit row stamped org2 | 1 | 1 | t |
| K6 the submitted request carries an integrity digest | true | true | t |
| **K7 CQST guide cannot decide an org2 request** | 42501 | 42501 | t |
| **K8 CQST chair cannot decide an org2 request** | 42501 | 42501 | t |
| K9 org2 guide approves stage 1 | `chair_review\|2` | `chair_review\|2` | t |
| K10 stage 1 approval row names the org2 guide | `…guide…\|approve\|1` | `…guide…\|approve\|1` | t |
| **K11 CQST chair cannot decide stage 2 of an org2 request** | 42501 | 42501 | t |
| K12 org2 chair approves stage 2 | approved | approved | t |
| K13 two signed approvals are recorded | 2 | 2 | t |
| K14 the balance child row is stamped org2 | `8f2f10ea…` | `8f2f10ea…` | t |
| K15 CQST office cannot read the org2 leave request | 0 | 0 | t |
| K16 CQST office cannot read the org2 approval rows | 0 | 0 | t |
| K17 org2 office reads no CQST leave request | 0 | 0 | t |
| K18 org2 scholar reads no CQST leave request | 0 | 0 | t |

The decision authority is `app.can_approve_leave_for(request, actor)`, which reads
the request's own `org_id` and asks `app.has_org_role_for(org_id, 'chair'|'office',
actor)` — the seat, not the global role. `K7`/`K8`/`K11` are the same function
answering "no" for a CQST seat on an org-2 row, with `42501` from `decide_leave`.

`K14` covers `0072`: `sync_leave_balance()` now writes the **request's** org, so
the scholar's ledger row is `(PROBE2, scholar, year)`, not CQST's.

---

## 7. Flow 4 — claim: submit → office decide

`kind = 'bill'` routes to the office (`claimRouteFor` in
`src/components/claims/routing.ts:55`), one stage, decided by the office seat.

```sql
-- as org2_scholar
insert into public.claims (
  id, claimant_id, raised_by, on_behalf_of, title, incurred_on, kind,
  total_amount, status, route, stage, submitted_at
) values ('4000…0001', probe.actor('org2_scholar'), probe.actor('org2_scholar'),
          probe.actor('org2_scholar'), 'Probe org2 contingency bill',
          current_date - 3, 'bill', 0, 'submitted', 'office', 1, now());

-- as org2_office: the signed approval row, then the decision (the app's order)
insert into public.claim_approvals (claim_id, stage, approver_id, decision, comments, decided_at)
values ('4000…0001', 1, probe.actor('org2_office'), 'approve', 'probe office approval', now());

update public.claims set status = 'approved', decided_by = probe.actor('org2_office'),
       decided_at = now(), decision_note = 'probe office approval'
 where id = '4000…0001' and status in ('submitted', 'under_review');
```

| Check | Expected | Actual | Pass |
|-------|----------|--------|------|
| M1 org2 scholar files a claim | 1 | 1 | t |
| M2 the claim carries org2 | `8f2f10ea…` | `8f2f10ea…` | t |
| **M3 CQST office cannot decide an org2 claim** | 0 rows | 0 | t |
| M4 org2 office records the claim approval row | 1 | 1 | t |
| M5 org2 seat-only office decides its own org claim | 1 | 1 | t |
| M6 the claim approval child row is stamped org2 | `8f2f10ea…` | `8f2f10ea…` | t |
| M7 the claim is approved with the org2 office as decider | `approved\|office` | `approved\|office` | t |
| M8 org2 office reads no CQST claim | 0 | 0 | t |
| M9 org2 office cannot decide a CQST claim | 0 | 0 | t |
| M10 CQST office reads no org2 claim | 0 | 0 | t |

The project-staff member (the fifth org-2 account) is real and scoped:

| Check | Expected | Actual | Pass |
|-------|----------|--------|------|
| S1 org2 project staff reads its own project | 1 | 1 | t |
| S2 the project membership row is visible to its holder | 1 | 1 | t |
| S3 org2 project staff reads no peer leave request | 0 | 0 | t |
| S4 org2 project staff reads no CQST project | 0 | 0 | t |

---

## 8. Flow 5 — hall booking: request → office decide

```sql
-- as org2_scholar
insert into public.hall_bookings (
  id, room_id, requested_by, title, purpose, starts_at, ends_at, status
) values ('4100…0001', probe.room('Probe Org2 Seminar Hall'),
          probe.actor('org2_scholar'), 'Probe org2 booking', 'probe purpose',
          now() + interval '3 days', now() + interval '3 days 2 hours', 'requested');

-- as org2_office
update public.hall_bookings
   set status = 'confirmed', decided_by = probe.actor('org2_office'),
       decided_at = now(), decision_note = 'probe confirmed'
 where id = '4100…0001' and status = 'requested';
```

| Check | Expected | Actual | Pass |
|-------|----------|--------|------|
| H1 org2 scholar requests the org2 hall | 1 | 1 | t |
| H2 the booking carries org2 | `8f2f10ea…` | `8f2f10ea…` | t |
| **H3 CQST office cannot confirm an org2 booking** | 0 rows | 0 | t |
| H4 org2 seat-only office confirms its own booking | 1 | 1 | t |
| **H5 a booking cannot be filed into CQST** | 42501 | 42501 | t |
| H6 org2 office reads no CQST booking | 0 | 0 | t |
| H7 org2 office cannot confirm a CQST booking | 0 | 0 | t |

Note the two denial shapes: an **update** against another org's row returns `0
rows` (the restrictive `*_org_scope` filters it before the permissive policy can
match), while an **insert** with the wrong `org_id` raises `42501` ("new row
violates row-level security policy" from the `with check`). Both are correct; the
report records which one each statement produced.

---

## 9. Flow 6 — meeting + minutes

At head `0070` the meeting plane follows the seat, so the office seat can convene
and the chair seat can decide. The flow uses three actors, which is how the
product actually works: the office convenes and invites, the invited guide files
the minutes, the chair decides.

```sql
-- as org2_guide: convener
insert into public.meetings (id, title, agenda, room_id, starts_at, ends_at, status, called_by)
values ('5000…0001', 'Probe org2 review', 'probe agenda',
        probe.room('Probe Org2 Seminar Hall'),
        now() - interval '2 hours', now() - interval '1 hour', 'scheduled',
        probe.actor('org2_guide'));

-- as org2_office: seat-only convener, then invite the guide
insert into public.meetings (id, title, starts_at, ends_at, status, called_by)
values ('5000…0002', 'Probe org2 office meeting',
        now() - interval '5 hours', now() - interval '4 hours', 'scheduled',
        probe.actor('org2_office'));
insert into public.meeting_invitees (meeting_id, user_id)
values ('5000…0002', probe.actor('org2_guide'));

-- as org2_guide: invitee files the minutes
insert into public.meeting_minutes (id, meeting_id, submitted_by, summary, status)
values ('5000…0012', '5000…0002', probe.actor('org2_guide'),
        'Probe minutes of the office session', 'pending_approval');

-- as org2_chair: the seat decides
update public.meeting_minutes
   set status = 'approved', approved_by = probe.actor('org2_chair'), approved_at = now()
 where id = '5000…0012' and status = 'pending_approval';
```

| Check | Expected | Actual | Pass |
|-------|----------|--------|------|
| V1 org2 convener creates a meeting | 1 | 1 | t |
| V2 the meeting carries org2 | `8f2f10ea…` | `8f2f10ea…` | t |
| V3 org2 convener files the minutes | 1 | 1 | t |
| V4 the minutes child row is stamped org2 | `8f2f10ea…` | `8f2f10ea…` | t |
| **V5 CQST chair cannot approve org2 minutes** | 0 rows | 0 | t |
| **V6 CQST chair cannot read the org2 meeting** | 0 rows | 0 | t |
| V7 org2 convener approves the minutes | 1 | 1 | t |
| **V8 org2 office reads no CQST meeting** | 0 rows | 0 | t |
| V9 **org2 seat-only office convenes a meeting in its own org** | 1 | 1 | t |
| V10 **org2 seat-only office reads a meeting it did not convene** | 1 | 1 | t |
| **V11 a meeting cannot be filed into CQST** | 42501 | 42501 | t |
| V12 **org2 seat-only office invites the guide to its meeting** | 1 | 1 | t |
| V13 the invited guide reads the office meeting | 1 | 1 | t |
| V14 the invited guide files the minutes | 1 | 1 | t |
| V15 **org2 seat-only chair decides the minutes** | 1 | 1 | t |
| V16 the chair decision is stamped with the org2 chair | `d9f35326…` | `d9f35326…` | t |
| V17 the CQST chair never decided it | 0 | 0 | t |

V9/V10/V15 rest on the `0070` fix, observed live: the same probe run against
head `0068` (before `0070` was written) returned `42501` for "seat-only office
convenes a meeting" and `0 rows` for "seat-only office reads its own meeting" and
"seat-only chair decides minutes". At `0074` all three are allowed. The seat, not
the global role, is now the authority. `V12` (inviting as the office) was not
probed at `0068`, so no claim is made about it there.

A narrower behaviour is intentional and worth knowing: `app.can_view_meeting()`
(`0070`) is convener / super-admin / office seat / chair seat / invitee. A
professor who is neither the convener nor invited **cannot** read a meeting in
their own org. That is the meeting's privacy model, not an isolation defect; the
first attempt at V14 failed `42501` until the guide was actually invited, which
is the correct answer.

---

## 10. Flow 7 — notifications

The in-app ledger has no `INSERT` policy for `authenticated`; rows are written by
the service role and by `SECURITY DEFINER` triggers, and read by the recipient.

```sql
-- as org2_scholar: refused
insert into public.notifications (id, user_id, category, title, body, org_id)
values ('5100…0099', probe.actor('org2_scholar'), 'system', 'Probe', 'probe',
        probe.org('org2'));                                  -- 42501

-- service role: the notifier's shape
insert into public.notifications (
  id, user_id, org_id, category, title, body, href, event_key, urgency, deep_link
) values ('5100…0001', '…org2_scholar…', probe.org('org2'), 'decision',
          'Probe org2 leave notice', 'Your leave was decided.', '/leave',
          'probe.org2.leave.decided', 'daily', '/leave/3000…0001');

-- as org2_scholar
update public.notifications set read_at = now() where id = '5100…0001';
```

| Check | Expected | Actual | Pass |
|-------|----------|--------|------|
| **N0 a member cannot insert a notification** | 42501 | 42501 | t |
| N1 the notification is stamped org2 | `8f2f10ea…` | `8f2f10ea…` | t |
| N2 the org2 recipient reads the notification | 1 | 1 | t |
| N3 the org2 recipient marks it read | 1 | 1 | t |
| N4 the org2 recipient reads no CQST notification | 0 | 0 | t |
| N5 the notification is marked read | true | true | t |
| N6 the CQST scholar cannot read the org2 notification | 0 | 0 | t |
| N7 the org2 scholar cannot touch a CQST notification | 0 | 0 | t |
| **N8 setup_org's seat notifications are stamped org2** | 2 | 2 | t |
| N9 the seat notifications went to the org2 seat holders | 2 | 2 | t |

`N8`/`N9` are the `notification_for_seat_change()` trigger firing inside
`setup_org`: two `security.seat-change.*` rows, correctly stamped `org_id = PROBE2`
and addressed to the two new seat holders. The org stamping of the notifier works
without the caller supplying an org.

---

## 11. Flow 8 — export org filter and audit org stamping

The exports are table reads under RLS (`src/server/actions/exports.ts` selects the
register and lets Postgres filter it), so the org filter is the `*_org_scope`
policy, not a `WHERE` clause in TypeScript.

```sql
-- as org2_office
select (select count(*) from public.leave_requests),
       (select count(*) from public.leave_requests where org_id = probe.org('cqst'));
-- 1 | 0
```

| Check | Expected | Actual | Pass |
|-------|----------|--------|------|
| E1 org2 office export: own leave rows only | `1\|0` | `1\|0` | t |
| E2 org2 office export: own claims only | `1\|0` | `1\|0` | t |
| E3 org2 office export: own bookings only | `1\|0` | `1\|0` | t |
| E4 CQST office export: own leave rows only | `1\|0` | `1\|0` | t |
| A1 write_audit stamps the active org | `8f2f10ea…` | `8f2f10ea…` | t |
| **A2 write_audit refuses a CQST row for an org2 office** | 42501 | 42501 | t |
| **A3 a member cannot append directly to the ledger** | 42501 | 42501 | t |
| A4 the CQST office audit row stays in CQST | `e1ed764d…` | `e1ed764d…` | t |
| A5 the org2 workflow audit rows are all stamped org2 | 0 anomalies | 0 | t |
| A6 the probe wrote audit rows in org2 | true | true | t |
| A7 the org2 office wrote no probe row in CQST | 0 | 0 | t |
| A8 no org2 workflow audit row landed org-less | 0 | 0 | t |

Audit rows written by the org-2 flows, grouped:

```
action              actor_role     rows  all org2
leave.decide        prof              2  t
leave.submit        phd               1  t
org.activate        super_admin       1  t
org.deactivate      super_admin       1  t
org.setup           super_admin       1  t
```

(The two `org.seat.transfer` rows from §13 are also org-2 stamped:
`chair`/`office`, one each.)

`write_audit` (`0060`) derives `actor_id = auth.uid()`, takes the org from
`app.active_org_id()` and refuses a `p_org_id` the caller is not a member of
(`A2`, `42501`). Direct inserts are revoked (`A3`, `42501`), so the only paths are
definer functions and the RPC.

---

## 12. Flow 9 — per-org natural keys (`0069`, `0072`)

Both migrations were present at the final head. The probe proves the key is per
org **and** still unique inside one org.

```sql
-- the same natural key in two orgs
insert into public.projects (org_id, code, title, status, pi_id)
values (probe.org('org2'), 'PROBE-ORG2-01', 'Probe Org2 Project', 'active', …);
insert into public.projects (org_id, code, title, status, pi_id)
values (probe.org('cqst'), 'PROBE-ORG2-01', 'Probe CQST same code, other org', 'active', …);
-- accepted
```

| Check | Expected | Actual | Pass |
|-------|----------|--------|------|
| P0 the scratch database records head 0074 | 0074 | 0074 | t |
| P1 the per-org key migrations 0069 and 0072 are applied | 2 | 2 | t |
| P2 the same project code is accepted in a second org (0069) | accepted | accepted | t |
| P3 the same event slug is accepted in a second org (0069) | accepted | accepted | t |
| P4 the same announcement slug is accepted in a second org (0069) | accepted | accepted | t |
| P5 the scholar has one balance row in the org2 ledger | 1 | 1 | t |
| P6 a second-org balance row is accepted (0072) | accepted | accepted | t |
| P7 the same event_key is accepted for a second org (0072) | accepted | accepted | t |
| **P8 the same project code is still unique inside one org** | 23505 | 23505 | t |

`P8` matters as much as P2–P4: dropping the global unique and forgetting the
per-org one would let two projects share a code inside one org. It does not.

At head `0068` the five key probes (P2, P3, P4, P6, P7) returned `23505`, i.e. a
second org could not reuse any of these keys. This probe caught that before
`0069`/`0072` were written; the table above is the state at `0074`.

---

## 13. Flow 10 — seat transfer authority (`0071`, `0074`)

`0071` narrows `public.transfer_chair()` so the office seat cannot install a
chair. `0074` closes the same hole on the generic `public.transfer_org_seat()`:
before it, any active member (a scholar) could be installed as chair or office.
The probe moves the org-2 chair from `org2_chair` to `org2_guide` (both `prof`),
then moves the office seat to a staff member, and checks the seats, the history,
the audit rows and that **no global role marker moved anywhere**.

```sql
-- T1 as org2_office -> 42501
select public.transfer_chair(probe.actor('org2_guide'), 'probe office attempt', probe.org('org2'));
-- T2 as org2_chair, target without prof -> 22023
select public.transfer_chair(probe.actor('org2_staff'), 'probe chair attempt', probe.org('org2'));
-- T3 as org2_chair -> ok
select public.transfer_chair(probe.actor('org2_guide'), 'probe chair handover', probe.org('org2'));

-- 0074: the generic path validates the incoming holder too
select public.transfer_org_seat(probe.org('org2'), 'chair',  probe.actor('org2_scholar'), …); -- 22023
select public.transfer_org_seat(probe.org('org2'), 'office', probe.actor('org2_scholar'), …); -- 22023
select public.transfer_org_seat(probe.org('org2'), 'office', probe.actor('org2_staff'),  …); -- 22023
select public.transfer_org_seat(probe.org('org2'), 'office', probe.actor('org2_admin'),  …); -- ok
```

| Check | Expected | Actual | Pass |
|-------|----------|--------|------|
| **T1 org2 seat-only office cannot install a chair** | 42501 | 42501 | t |
| **T2 the chair cannot install a non-professor** | 22023 | 22023 | t |
| T3 org2 seat-only chair hands the chair to the org2 professor | 1 | 1 | t |
| T4 the outgoing chair seat is closed on the handover date | 1 | 1 | t |
| T5 exactly one live chair seat remains in org2 | 1 | 1 | t |
| T6 the chair handover wrote an org2-stamped audit row | 1 | 1 | t |
| T7 the outgoing chair no longer holds chair authority | false | false | t |
| T8 the incoming chair holds chair authority | true | true | t |
| **T9 the CQST chair seat did not move** | `9010dde1…` | `9010dde1…` | t |
| **T10 no global role marker changed anywhere** | `26a75075…` | `26a75075…` | t |
| **T11 transfer_org_seat refuses a scholar as chair** | 22023 | 22023 | t |
| **T12 transfer_org_seat refuses a scholar as office** | 22023 | 22023 | t |
| **T13 transfer_org_seat refuses project staff as office** | 22023 | 22023 | t |
| T14 re-seating the current chair returns the live seat, not a new one | `5c25708f…` | `5c25708f…` | t |
| T15 the office seat moves to an active staff member | 1 | 1 | t |
| T16 the office handover is org2-stamped in the ledger | 1 | 1 | t |

`T9`/`T10` are the point of `0071`'s "CQST-only legacy marker sync": moving a
second org's chair must not edit `user_roles`, and the CQST `chair` marker must
stay exactly where it was. Both hold.

`T11`–`T13` are `0074`: a scholar holds neither `prof` (chair target) nor a
staff/faculty membership (office target), and a `project_staff` membership is not
`staff` or `faculty`, so all three are refused `22023` before any seat moves.
`T15`/`T16` then show the allowed path still works: an org-2 staff member takes
the office seat, and the ledger records it in org 2.

---

## 14. Findings

### 14.1 No isolation defect

Every cross-org read returned `0 rows`, every cross-org update returned `0 rows`,
and every attempt to write a row into the other tenant raised `42501` from the
restrictive `with check`. There is no direction in which org 2 can see or move
CQST data, and none in which CQST can see or move org 2 data. That is the whole
of the multi-org contract, and it holds for every requested flow.

### 14.2 Observation — the audit row records the global role, not the seat

`write_audit` stores `app.primary_role_for(actor)` in `audit_log.actor_role`. A
seat-only office holder has no `user_roles` row, so the column is `NULL`:

```
action             actor_id present  actor_role
probe.audit-noorg  t                 (null)
probe.audit-cqst   t                 office
```

The seat-transfer functions do better — they compute the acting seat and record
`chair` / `office` (see §11) — so the gap is specific to the generic client RPC,
not to the ledger as a whole. `org_id` is correct in every row and the row is
attributable through `actor_id`, so this is a display/forensics gap, not an
authority gap: through `write_audit` the ledger cannot say *by what authority* a
role-less seat holder acted. Fixing it means choosing between "primary role" and
"acting seat" as the column's meaning, which is a product decision over an
existing, hash-chained ledger — not a safe single-migration change, and out of
scope for this proof.

### 14.3 Observation — `leave_approvals` has no `org_id`

The approval row is a child of `leave_requests` and carries no org column:

```sql
select exists (select 1 from information_schema.columns
               where table_schema='public' and table_name='leave_approvals'
                 and column_name='org_id');   -- false
```

Isolation still holds because `leave_approvals_select` (`0070`) resolves the
parent request's org through RLS (`K16` = 0 rows for the CQST office), and the
insert policy requires `app.is_org_member(r.org_id)`. But the row is not
self-describing: a future export or a definer function that reads
`leave_approvals` without joining the parent has no org to filter on. Worth
putting on the same follow-up list as §14.2; not urgent, and not a leak today.

### 14.4 Observation — the two seat-transfer audit payloads differ

`transfer_chair()` (`0071`) records the incoming holder as
`after ->> 'incoming_holder_id'`; the generic `transfer_org_seat()` (`0054`, now
behind the `0074` wrapper) records `after ->> 'holder_id'`:

```
{"role_key":"chair","incoming_holder_id":"…","outgoing_holder_ids":["…"], …}
{"role_key":"office","holder_id":"…","starts_on":"2026-12-13", …}
```

Both are org-stamped and both name the role, so the ledger is correct, but a
consumer that reads one key silently misses the other action's rows. That is an
audit-schema inconsistency worth one follow-up line, not a migration this probe
should attempt.

### 14.5 No fix migration was needed from this probe

The three observations above are the only gaps the probe found, and none is an
isolation defect. A migration could add `org_id` to `leave_approvals`, a seat
resolver to `actor_role`, and one payload shape for the seat transfer, but:

- `leave_approvals` is append-only evidence with a hash chain. Adding a nullable
  `org_id` without backfilling it from the parent leaves it NULL for history; a
  backfill is data migration on signed evidence.
- `actor_role` feeds the UI and the audit hash (`app.set_audit_hash` covers the
  row). Changing what it stores changes the hash of every new row and creates a
  fork between the two meanings that a reader cannot distinguish.
- Renaming an audit key breaks any reader that already relies on it.

All three are better done as a designed change with the app, not as a drive-by
migration from a verifier who does not own the audit UI. Nothing in the requested
lifecycles fails at `0074`. (`0074` itself was written by another session while
this probe ran; it is verified here, not authored here.)

---

## 15. CQST untouched

A byte-level snapshot of every marker a second org could plausibly move was
taken **before** the fixture and compared **after** the last flow (and again at
the end, `Z`):

| Marker | Before | After |
|--------|--------|-------|
| CQST `org_units` row (whole row) | `94a58c3e947055b99c355c330cd474f3` | same |
| CQST `org_role_seats` rows | `9010dde1aad1c34ef0c170dab50f903f` | same |
| CQST `org_memberships` rows | `61915b95861f89e56b093d410cfee18b` | same |
| `user_roles` for the six CQST accounts | `8c1cbf368a0f176ab297bba9fb146e1c` | same |
| CQST profile id/email/status/org | `d57b902e043bb34d66310a02dceccedb` | same |
| CQST leave rows | 1 | 1 |
| CQST claim rows | 1 | 1 |
| CQST audit rows (excluding the probe's own CQST actor row) | 2 | 2 |

```sql
select md5(o::text) from public.org_units o where o.code = 'CQST';
select coalesce(md5(string_agg(s::text,'|' order by s.id)),'none')
  from public.org_role_seats s join public.org_units o on o.id = s.org_id
 where o.code = 'CQST';
```

Final state: `Z1`–`Z10` all pass, `org_units` holds exactly two rows (CQST and
PROBE2), and PROBE2 is `active` with `setup_completed_at` set.

The probe does add a handful of **CQST-labelled fixture rows** of its own, all
inside the disposable clone: one project, one event, one announcement and one
notification sharing a natural key with org 2 (the `0069`/`0072` proof), plus one
audit row written *by the CQST office* (`A4`, to show the actor's own org wins
over any header). None of them is a legacy marker, none is in the shared
database, and the audit row is named and excluded by action in `Z8`. The mirror
fixtures used to prove the read direction (`O13/O14`, `M8–M10`, `H6/H7`) were
deleted before the final comparison.

---

## 16. Cleanup

```sql
-- as a superuser, after the transcript was captured
drop database cqst_probe_org2;
```

The shared database was checked afterwards:

```
shared orgs=1
shared profiles=6
shared probe rows=0
```

No organisation, account, mailbox, seat, membership, role or notification from
this probe exists outside the dropped database.

---

## 17. Reproducing

The probe is a plain psql script set:

```
reset.sh                  drop/create the clone, restore the dump, apply 0068..0074
00_fixture.sql            actors, CQST snapshot, setup_org, org-2 substrate
10_lifecycle.sql          set_org_active allow/deny
20_onboarding.sql         submit -> verify -> guide -> office approve, scoped sweep
30_leave.sql              draft -> submit -> guide -> chair, both directions
40_claims_bookings.sql    claim + claim approval; hall booking; project staff
50_meetings_notifications.sql  meeting, invitee minutes, chair decision, notifications
60_audit_export.sql       write_audit stamping, export filter, CQST markers
70_keys.sql               per-org natural keys (0069) and ledgers (0072)
75_transfer.sql           transfer_chair (0071) and transfer_org_seat (0074) authority
80_final.sql              final CQST snapshot + tally
```

Each script ends with `select name, expected, actual, pass from probe.results`
and a failure count, so a regression names the exact statement. The role-switch
boilerplate in §2.3 is the only shared mechanism; no test framework, no app
server and no browser are involved.

---

## 18. Summary

| Question | Answer |
|----------|--------|
| Can a real second org be created through the shipped path? | Yes — `setup_org`, `F1`–`F9` |
| Does it complete setup? | Yes — `setup_completed_at`, seats, memberships, audit |
| Does a seat-only office work in its own org? | Yes, on every flow — `O3/O4/O10`, `M4/M5`, `H4`, `V9/V10/V12/V15`, `E1–E3` |
| Is every cross-org direction denied? | Yes — 45 deny assertions (18 raised `42501`/`22023`, 27 returned `0 rows`), plus one uniqueness check (`23505`) |
| Is every child row stamped with the right `org_id`? | Yes — onboarding, leave, balance, claim approval, booking, meeting, minutes, notification, audit |
| Did any CQST legacy marker move? | No — `Z1`–`Z8`, `T9`, `T10` |
| Were the per-org key migrations included? | Yes — `0069`, `0072`, `P2`–`P8` |
| Is a SQL fix needed? | No — no isolation defect; three observations recorded in §14 for a designed change |
