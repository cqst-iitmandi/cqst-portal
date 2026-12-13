# 09 — Security pass: the less-audited server actions

Branch `fix/deep-audit-p0`, multi-org 100 % wave. Independent review of the server
actions that the earlier domain audits (01–08) did not open: tickets, resources,
compute, chat, progress, office requests, bug reports and the register exports.
The claim/conference/reimbursement files named in the brief
(`src/server/actions/conference.ts`, `src/server/actions/reimbursements.ts`) do
not exist in this tree — verified with a recursive `Get-ChildItem` for
`*conference*` and `*reimburse*` under `src/` (both empty) — so their actions
live in `claims.ts`, which is outside this pass.

Only the files below were changed. No migration, test, e2e spec,
`tests/rls/rls-suite.mjs` or other audit document was touched.

```
src/server/actions/tickets.ts
src/server/actions/resources.ts
src/server/actions/compute.ts
src/server/actions/chat.ts
src/server/actions/progress.ts
src/server/actions/office-requests.ts
src/server/actions/bug-reports.ts   (reviewed; two fixes)
src/server/actions/exports.ts       (reviewed; no change needed)
docs/audit/09-security-pass.md      (this file)
```

Severity counts: **1 High open (needs a migration), 2 High / 6 Medium / 9 Low
reviewed, 1 informational**. 13 findings fixed in code, 1 requires a migration,
3 findings accepted with a written reason, plus 1 residual hardening note.

Checked against: `src/server/auth/session.ts`, `src/server/auth/authority.ts`,
`src/lib/authority.ts`, `src/lib/rbac.ts`, `src/server/services/audit-writer.ts`,
`src/server/services/compute-runner.ts`, `src/server/email/recipients.ts`,
`src/server/reports/export-guard.ts`, `src/server/reports/export-safety.ts`, and
migrations `0025`, `0026`, `0027`, `0041`, `0045`, `0050`, `0054`, `0060`, `0070`.
The multi-org contract is `docs/MULTI_ORG_SCHEMA.md` (0045–0072).

---

## 0. Findings

| #    | Sev    | File                       | Finding                                                                                                      | Status              |
| ---- | ------ | -------------------------- | ------------------------------------------------------------------------------------------------------------ | ------------------- |
| F1   | High   | `compute.ts` + schema      | `compute_jobs` has no `org_id`; every `resources_manager` sees/schedules/cancels/reads logs of every org's jobs | **needs migration** |
| F2   | High   | tickets/resources/compute/office-requests | Workflow mail resolved from global `user_roles`, so one tenant's staff are mailed another tenant's records | fixed               |
| F3   | Medium | `office-requests.ts:134`   | The CQST gate ignored the *active* org; a request raised while acting as another org was written into that org | fixed               |
| F4   | Medium | progress/office-requests/bug-reports | Audit rows written with the service client lost `org_id` (org-less = platform-only row)                    | fixed               |
| F5   | Medium | `resources.ts:25`          | `resource_url` stored any scheme and was rendered as `href`                                                   | fixed               |
| F6   | Medium | `compute.ts:283,444,525`   | Compute scheduling/cancel/log needed no AAL2; `resources_manager` is not a privileged role for `mfaRequired`   | fixed               |
| F7   | Medium | `chat.ts:94,134,162`       | Chat membership/push could name a user from another org; a group-linked channel was not checked               | fixed               |
| F8   | Low    | `tickets.ts:242`           | A requester closing their own ticket could set `assigned_to` and `resolution_note`                            | fixed               |
| F9   | Low    | `tickets.ts:291`, `bug-reports.ts:272` | An assignee could be a user of another org (mail + dangling assignment)                             | fixed               |
| F10  | Low    | `progress.ts:993`          | `freezeReviewCycleAction` positional payload was unvalidated and `reason` unbounded                           | fixed               |
| F11  | Low    | `progress.ts:287`          | Progress submit uploaded the PDF *before* the window/freeze gate, leaving an orphan object                     | fixed               |
| F12  | Low    | `compute.ts:196`           | `submitComputeJobAction` accepted any `resource_id`                                                            | fixed               |
| F13  | Low    | all seven files            | Raw Postgres messages (`error.message`) returned to the caller                                                 | fixed               |
| F14  | Low    | `progress.ts:1070`         | `setReportFreezeAction.endsAt` was any string                                                                  | fixed               |
| F15  | Low    | `bug-reports.ts`           | Staff triage still gated on global `office`/`chair`, so a seat-only office cannot triage (denial, not a leak)  | accepted (documented gap) |
| F16  | Low    | `progress.ts`              | A freeze's `scopeId` is not verified against the caller's org; the row is inert across orgs (`is_frozen` is org-scoped) | accepted |
| F17  | Info   | `tickets.ts`, `compute.ts` | `TKT-YYYY-NNNN` / `JOB-YYYY-NNNN` are random, not a sequence; a collision fails the insert                    | accepted            |

---

## 1. What is already correct (so the rest reads as a delta)

- **Exports are the strongest surface and needed no change.** `buildLeaveExport`
  and `buildClaimsExport` each call `resolveExportScope` inside the `'use server'`
  function (`exports.ts:170-238`, `:354-420`), so a direct POST to the action id
  still meets: active account, unconditional **AAL2** (`export-guard.ts:111-113`),
  office/chair **seat of the target org** or platform admin (`:168-177`), one org
  resolved from membership and never from the body (`:115-166`), range validation
  with a 366-day ceiling and a 2000-01-01 floor (`export-safety.ts:91-121`), an
  explicit 5 000-row limit with a truthful truncation total (`:20`, `:156-162`),
  and an audit row that names the org, window and row counts
  (`export-guard.ts:208-244`). Both DB queries carry a typed
  `.eq('org_id', scope.orgId)` on a service-role client, which is the documented
  service-role contract. CSV defusing lives in `csvCell` (`export-safety.ts:178-188`)
  and is applied by the CSV route; the SpreadsheetML routes emit
  `ss:Type="String"`, which Excel does not evaluate.
- **The one upload is well built.** `submitProgressReportAction` checks a 10 MB
  ceiling, sniffs `%PDF` magic bytes (an extension is not evidence), writes to
  `progress/<session.id>/<uuid>.pdf` (caller-scoped), uploads with the service
  client only after the actor was authorised, and removes the object when the
  insert is refused (`progress.ts:257-330`). F11 was the one ordering gap.
- **IDOR posture is sound.** Every row is read and written with the request-scoped
  user client (RLS is the authority) after an explicit ownership/authority check:
  tickets `:261`, resources `:370`, compute `:297`, chat (RLS
  `chat_messages_insert`), progress `:608`, office requests `:746`, bug reports
  `:403`. No action accepts a `userId`, `org_id`, role, total, status or date from
  the body as the authority.
- **Concurrency guards exist where a stale page could double-decide**:
  `resource_requests` updates are pinned on `.eq('status', request.status)`
  (`resources.ts:403`), progress decisions on `.eq('status', 'submitted')`
  (`progress.ts:502`), office request decisions on `.eq('status', request.status)`
  (`office-requests.ts:656`), resubmission on `.eq('attempt', …)`
  (`progress.ts:651`).
- **No `select('*')`, no `any`, no non-null assertion** in any of the eight files
  after this pass (`Select-String` for `select('*')`, `: any`, `as any`, `!.`).
  Every list is bounded (`limit(...)`) or filtered by an enclosing id set.

---

## 2. Findings, with the fix

### F1 — High — `compute_jobs` is outside the tenant boundary (needs migration)

**Evidence.** `compute_jobs` is absent from the `org_id` backfill in `0045:561-573`
and `0060:74-123`, so it has no `org_id`, no org guard and no restrictive policy.
`0070:425-438` rewrote only the *select* policy and kept the manager branch as the
global `app.has_role('resources_manager')`. `0025:358-373` keeps the update branch
global too. Consequences in a two-org deployment:

- any `resources_manager` of org A reads every org B job (title, free-text
  `command_summary`, manager note, status);
- the same role can move a foreign job to `running` / `scheduled` (dispatch) or
  `cancelled` (kill), and read its Pueue log;
- `resource_id` can point at another org's resource — nothing ties the two.

The action layer had no check either, so a direct POST to the action id reached the
same rows. **This is the one finding a code change cannot close.**

**Fix in code (interim, shipped here).** `sharesOrgWith` (`compute.ts:99`) requires
the acting manager and the job's submitter to share at least one live
`org_memberships` row before `updateComputeJobAction`, `cancelComputeJobAction`
and `readComputeJobLogAction` touch somebody else's job. It is a belt-and-braces
gate, not the boundary; it must be removed once the column exists (the schema is
the authority, not a second query).

**Fix required (migration, not applied).** See §3 for the exact SQL.

### F2 — High — workflow mail was resolved from the global role table

**Evidence.** Four actions selected recipients by role grant alone:

- `tickets.ts` (old lines 77-92): `user_roles … in ('office','resources_manager')`
  then `profiles` by id — every tenant's office and resources managers;
- `resources.ts` (old line 286): `resourceManagerRecipients()`, which is
  `roleRecipients(['resources_manager','super_admin'])` (`recipients.ts:353-359`)
  with no org predicate;
- `compute.ts` (old line 105): `computeManagerRecipients()`, same shape;
- `office-requests.ts` (old line 214): live `office` grants, global.

Each message carries the record's subject/description/purpose/command title, so a
complaint or a procurement estimate in one tenant reached staff of another. RLS
already confines the *rows*; the mail was the hole (the service-role directory read
is not filtered by it).

**Fix.** Each file now resolves its own org's team: the live `office` seat holder
of the org, or — while that seat is vacant — the legacy `office` grant held by a
member of that org, plus the org's `resources_manager` holders
(`tickets.ts:45-105`, `resources.ts:51-99`, `office-requests.ts:227-290`).
`compute.ts:37-97` scopes the `resources_manager` grants to the acting org and
keeps the platform `super_admin` (the compute policies grant it global visibility,
and it owns the workstation). The `org` used is the record's own: `tickets.org_id`
read back after insert (`tickets.ts:107-119`), `resources.org_id`
(`resources.ts:249-276`), `session.orgId` for office requests and compute.

### F3 — Medium — the CQST gate ignored the active org

**Evidence.** `requireCqstMember` accepted *any* CQST membership
(`office-requests.ts:137-139`, old), while `office_requests_insert` writes into
`app.active_org_id()` (`0045:1774-1782`). A person who belongs to CQST and to a
second centre, acting as that centre, could raise a "CQST" request that landed in
the other tenant's ledger, was decided by the other tenant's office, and was
mailed there.

**Fix.** The gate now requires the resolved **active** org to be CQST
(`office-requests.ts:134-158`), with a "switch to CQST" message. Single-org
installs are unaffected (`getActiveOrg` resolves the primary membership, `org.ts:220-235`).
`requireDecider` now uses the seat-aware `canManageOrg` (`office-requests.ts:161`),
matching the 0070 policy, so a live office/chair seat can decide (it could not at
the action layer before).

### F4 — Medium — service-role audit rows lost their org

**Evidence.** `progress.ts`, `office-requests.ts` and `bug-reports.ts` inserted
`audit_log` rows with `createAdminClient()` and no `org_id`. With the service key,
`auth.uid()` is null inside the transaction, so `app.guard_audit_insert()`
(`0060:807-858`) returns early and the row keeps `org_id = null`. The ledger reads
an org-less row as a **platform-only** row: `audit_log_select`
(`0045:1805-1817`) only shows a member a row when `app.is_org_member(org_id)`, and
a null org is visible to `super_admin` alone. The org's own office/chair therefore
could not see the audit trail of its own decisions, and the write bypassed the
guard that 0060 added to stop exactly that.

**Fix.** All three files write through `writeAuditRow` / `public.write_audit`
(`progress.ts:191-220`, `:869-899`; `office-requests.ts:356-384`;
`bug-reports.ts:109-139`). The RPC derives `actor_id` from the request (so it can
no longer be supplied by the action), validates the actor's membership of the org
and stamps it; the legacy insert is used only when the RPC is absent, as designed
in `audit-writer.ts:118-151`.

### F5 — Medium — `resource_url` accepted any scheme

**Evidence.** `createResourceAction` stored `resourceUrl` as an arbitrary string
≤ 1000 chars (`resources.ts:34`, old) and `/resources` renders it unchanged as
`<a href={r.resource_url} target="_blank">`
(`src/app/(app)/resources/page.tsx:112-118`). A `javascript:` or `data:` value is
stored for every future reader; modern browsers mitigate top-level navigation to
both, which is why this is Medium and not High, but there is no reason to store it.

**Fix.** `HTTP_URL` (`resources.ts:25`) accepts only `http(s)://`, applied by a
preprocessed schema field (`:124-134`); an empty field still means "no link".

### F6 — Medium — compute scheduling without a step-up session

**Evidence.** `resources_manager` is deliberately not in `isPrivileged`
(`rbac.ts:619-622`), so `getSession` does not set `mfaRequired` for a manager who
has not enrolled. `updateComputeJobAction` accepted any active session
(`compute.ts:270`, old) and, on `running`/`scheduled`, dispatches the submitter's
command to the workstation (`:383-395`). `readComputeJobLogAction` returned
another person's output on the same AAL1 session, and `cancelComputeJobAction`
could kill a foreign job.

**Fix.** A manager path requires `hasStrictAal2` — unconditional AAL2, the same
rule exports use — before scheduling/running (`compute.ts:283`), before cancelling
somebody else's job (`:444`) and before reading somebody else's log (`:525`). A
submitter cancelling their own queued job still needs only an active session.

### F7 — Medium — chat membership and push crossed the tenant

**Evidence.** `chat_channel_members_insert` (`0027:418-424`) only asks whether the
caller may manage the channel, so the creator can name any profile id. The row is
written into the creator's org (`0060` restrictive policy), but the foreign user is
still a member, and `sendChatMessageAction` read members with the **service role**
and pushed a 120-character body preview to all of them (`chat.ts:281-306`, old).
The restrictive policy blocks the foreign user from opening the channel, not from
receiving the preview. A `group_id` could also name a group the creator does not
belong to, making the channel visible to that group.

**Fix.** Named members must be active members of the caller's org
(`chat.ts:150-164`); a group-linked channel requires the caller to be the group's
advisor or a member of it (`:167-192`); the push fan-out is filtered to the channel
org's active members (`channelPushRecipients`, `:94-125`); and the compensating
delete is now pinned to `id` **and** `created_by` (`:59-73`) so the service role
can never remove a row this action did not create.

### F8 — Low — a requester could write the office's assignment and resolution

**Evidence.** `updateTicketStatusAction` let a non-manager through when
`status === 'closed'` and then passed `assignedTo` and `resolutionNote` straight
into the update (`tickets.ts:151-176`, old). RLS allowed it because
`created_by = auth.uid()` (`0070:1424-1451`). The creator could therefore assign
their own complaint to a colleague and record a "resolution".

**Fix.** A non-manager may only close a ticket they raised or were assigned
(`tickets.ts:238-277`); assignment and a resolution note are manager-only
(`:247-259`).

### F9 — Low — an assignee from another org

**Evidence.** `assignedTo` / `assigned_to` were any UUID (`tickets.ts:33`,
`bug-reports.ts:72`). The restrictive org policy stops the foreign user reading the
row, but the assignment still mails them the record and leaves a dangling pointer.

**Fix.** The assignee must be an active member of the record's org
(`tickets.ts:281-293`, `bug-reports.ts:258-274`).

### F10 — Low — `freezeReviewCycleAction` skipped the schema layer

**Evidence.** Positional arguments were trusted: `cycleId` was format-checked,
`frozen` was not checked at all, and `reason` had a minimum but no maximum — an
oversized string reached the audit row (`progress.ts:955-1011`, old).

**Fix.** `freezeCycleSchema` (`progress.ts:993-1001`) validates all three and caps
the reason at 300 characters; the signature is unchanged so the existing button
keeps working, and the test that pins `canManageOrg(session)` in this file still
passes.

### F11 — Low — an upload that no row could ever reference

**Evidence.** `submitProgressReportAction` uploaded the PDF and only then asked
`reportWindowOpen`; on a closed window it returned without removing the object
(`progress.ts:271-305`, old). Repeated attempts left orphan objects in
`documents`. The freeze was not checked before the upload either.

**Fix.** Both gates run before the object is written (`progress.ts:286-296`); a
closed window or a freeze now costs no storage. The insert-failure cleanup is
unchanged.

### F12 — Low — an arbitrary `resource_id` on a job

**Evidence.** `submitComputeJobAction` inserted whatever UUID the body carried
(`compute.ts:86`, old); the insert policy does not tie it to the caller.

**Fix.** A named resource must be one the caller can read and that is active
(`compute.ts:187-199`). After F1's migration the policy should also require the
resource's org to equal the job's.

### F13 — Low — database messages reached the browser

**Evidence.** `error.message` was returned from inserts and updates in tickets
(3×), resources (3×), compute (2×), chat (2×) and bug reports (3×), naming
constraints and columns.

**Fix.** Every path logs `code`/`message` server-side and returns a generic
sentence. The export builders already did this (`exports.ts:200-204`, `:383-386`)
and `office-requests.ts` already had `databaseMessage`.

### F14 — Low — a freeze end that was not a date

**Fix.** `endsAt` is now trimmed, capped at 40 chars and must parse as an instant
(`progress.ts:1070-1081`).

---

## 3. Migration required for F1 (exact SQL, not applied)

Write this as `supabase/migrations/0073_compute_jobs_org.sql` (UTC timestamp,
forward-only). It follows the 0060 §1/§3 pattern: column, default, FK, index, org
guard, restrictive boundary. `compute_jobs` is small (one workstation's queue), so
the backfill and `NOT NULL` are safe in one transaction.

```sql
-- 0073 — put compute_jobs inside the tenant boundary (audit 09 F1).
--
-- `compute_jobs` was the one job table that never joined the org plane: 0045
-- and 0060 both skip it, so the global `resources_manager` role in the select
-- (0070 §8) and update (0025 §4) policies reached every tenant's queue and logs.

alter table public.compute_jobs add column if not exists org_id uuid;

alter table public.compute_jobs
  alter column org_id set default coalesce(app.active_org_id(), app.default_org_id());

do $$
declare
  v_org uuid;
begin
  select id into v_org from public.org_units where code = 'CQST' limit 1;
  if v_org is null then
    raise exception 'CQST org row is missing; cannot backfill compute_jobs.org_id';
  end if;
  update public.compute_jobs set org_id = v_org where org_id is null;
end $$;

alter table public.compute_jobs alter column org_id set not null;

alter table public.compute_jobs
  add constraint compute_jobs_org_id_fkey
  foreign key (org_id) references public.org_units (id) on delete restrict;

create index if not exists compute_jobs_org_idx
  on public.compute_jobs (org_id, created_at desc);

alter table public.compute_jobs enable row level security;
alter table public.compute_jobs force row level security;

drop trigger if exists compute_jobs_org_guard on public.compute_jobs;
create trigger compute_jobs_org_guard
  before update on public.compute_jobs
  for each row execute function app.guard_org_id();

-- The tenant boundary: ANDed with every permissive rule, so the global
-- manager branch below can only ever match a row in an org the caller belongs
-- to, and a write can only land in the org the caller is acting in.
drop policy if exists compute_jobs_org_scope on public.compute_jobs;
create policy compute_jobs_org_scope on public.compute_jobs
  as restrictive for all to authenticated
  using (app.has_role('super_admin') or (org_id is not null and app.is_org_member(org_id)))
  with check (app.has_role('super_admin') or (app.is_member() and org_id = app.active_org_id()));

-- The submitter pins the row to the active org, and to a resource in that org.
drop policy if exists compute_jobs_insert on public.compute_jobs;
create policy compute_jobs_insert on public.compute_jobs
  for insert to authenticated
  with check (
    app.is_member()
    and submitted_by = auth.uid()
    and status = 'queued'
    and org_id = app.active_org_id()
    and (
      resource_id is null
      or exists (
        select 1 from public.resources r
        where r.id = compute_jobs.resource_id
          and r.org_id = compute_jobs.org_id
      )
    )
  );

-- Replace 0070 §8: staff authority is now the row's own org, not the
-- submitter's home org.
drop policy if exists compute_jobs_select on public.compute_jobs;
create policy compute_jobs_select on public.compute_jobs
  for select to authenticated
  using (
    app.can_access_portal()
    and (
      submitted_by = auth.uid()
      or app.is_advisor_of(submitted_by)
      or app.is_org_office(org_id)
      or app.is_org_chair(org_id)
      or app.has_role('resources_manager')
      or app.has_role('super_admin')
    )
  );

-- Keep 0025's status rules; add the org predicate the restrictive policy
-- already enforces, so the intent is readable in the policy itself.
drop policy if exists compute_jobs_update on public.compute_jobs;
create policy compute_jobs_update on public.compute_jobs
  for update to authenticated
  using (
    app.is_member()
    and app.is_org_member(org_id)
    and (
      (submitted_by = auth.uid() and status in ('queued', 'scheduled'))
      or app.has_role('resources_manager')
      or app.has_role('super_admin')
    )
  )
  with check (
    app.is_member()
    and org_id = app.active_org_id()
    and (
      (submitted_by = auth.uid() and status = 'cancelled')
      or app.has_role('resources_manager')
      or app.has_role('super_admin')
    )
  );
```

Follow-ups that the same change should carry (each is a file not owned here):

1. `src/lib/supabase` types: add `org_id: string | null` to `ComputeJobRow`
   (`src/types/database.ts:1156`), then read it directly in `compute.ts`.
2. `compute.ts`: delete `sharesOrgWith` and pass `job.org_id` to
   `computeManagersForOrg`; the interim gate's comment names this task.
3. `tests/rls/rls-suite.mjs`: add the deny case — an org-1 `resources_manager`
   cannot select, update or cancel an org-2 job, and neither can read its log.
4. `docs/MULTI_ORG_SCHEMA.md` §4: move `compute_jobs` from "deferred" to the
   `org_id` list, and drop it from the §8 authority-parity gap if the seat
   branches above are accepted.

Until this is applied, F1 stays open; the action-layer `sharesOrgWith` gate only
covers the server actions, not a direct PostgREST call with the user's JWT.

---

## 4. Per-action verification matrix

Legend: session = `getSession` plus active-status check; roles = authority check
(seat-aware where 0070 makes the policy seat-aware); zod = `safeParse` on every
payload; IDOR = row read/written with the user client and an ownership/authority
predicate; cols = explicit column list; audit = ledger write where the domain
needs one.

| Action (file:line)                         | Session | Roles                    | Zod        | IDOR            | Cols | Audit          |
| ------------------------------------------ | ------- | ------------------------ | ---------- | --------------- | ---- | -------------- |
| `createTicketAction`                       | yes     | active member            | yes        | n/a (own insert)| yes  | n/a (domain)   |
| `updateTicketStatusAction`                 | yes     | seat office/chair + RM   | yes        | creator/assignee or manager | yes | n/a |
| `addTicketCommentAction`                   | yes     | `is_internal` manager-only | yes      | RLS `ticket_comments` | yes | n/a      |
| `createResourceAction`                     | yes     | seat chair + RM          | yes        | own insert      | yes  | n/a            |
| `requestResourceAction`                    | yes     | active member            | yes        | resource visible to caller (RLS) | yes | n/a |
| `decideResourceRequestAction`              | yes     | seat chair + RM          | yes        | requester-only cancel / manager decide | yes | n/a |
| `submitComputeJobAction`                   | yes     | active member            | yes        | named resource visible to caller | yes | n/a |
| `updateComputeJobAction`                   | yes     | RM + strict AAL2         | yes        | own job or shared-org manager | yes | n/a |
| `cancelComputeJobAction`                   | yes     | own job; manager + AAL2  | UUID guard | own job or shared-org manager | yes | n/a |
| `readComputeJobLogAction`                  | yes     | own job; manager + AAL2  | UUID guard | own job or shared-org manager | yes | n/a |
| `createChatChannelAction`                  | yes     | active member + org      | yes        | org members / group the caller can see | yes | n/a |
| `sendChatMessageAction`                    | yes     | RLS membership           | yes        | RLS `can_view_chat_channel` | yes | n/a |
| `submitProgressReportAction`               | yes     | scholar role             | yes        | own scholar id  | yes  | yes            |
| `decideProgressReportAction`               | yes     | guide/office/chair + AAL2| yes        | RLS report read | yes  | yes            |
| `resubmitProgressReportAction`             | yes     | scholar role             | yes        | own scholar id  | yes  | yes            |
| `setReviewCycleAction`                     | yes     | `canManageOrg` (session AAL)| yes       | RLS             | yes  | yes            |
| `freezeReviewCycleAction`                  | yes     | `canManageOrg`           | yes (F10)  | RLS             | yes  | yes            |
| `setReportFreezeAction`                    | yes     | `canManageOrg`           | yes (F14)  | RLS             | yes  | yes            |
| `createOfficeRequestAction`                | yes     | active org is CQST (F3)  | yes        | own insert      | yes  | yes            |
| `supportOfficeRequestAction`               | yes     | active org is CQST       | yes        | RLS request read| yes  | n/a            |
| `withdrawSupportAction`                    | yes     | active org is CQST       | yes        | `.eq(user_id, self)` | yes | n/a        |
| `decideOfficeRequestAction`                | yes     | seat office/chair (F3)   | yes        | RLS + status guard | yes | yes         |
| `cancelOwnRequestAction`                   | yes     | active org is CQST       | yes        | requester check + `.eq(requested_by)` | yes | n/a |
| `createBugReportAction`                    | yes     | active member            | yes        | own insert      | yes  | n/a            |
| `updateBugReportAction`                    | yes     | global office/chair (F15)| yes       | RLS + state machine | yes | yes         |
| `reopenOwnBugAction`                       | yes     | active member            | yes        | `created_by` check | yes | n/a         |
| `buildLeaveExport` / `buildClaimsExport`   | yes     | export guard: AAL2 + seat| range guard| typed org predicate + limit | yes | yes |

Note on `setReviewCycleAction`: it is gated by `canManageOrg` but not by an
explicit AAL2 check. `getSession` sets `mfaRequired` for a seat holder, and the
page guard denies an AAL1 session that needs MFA; the action still relies on that
session flag rather than the unconditional `hasStrictAal2` exports use. It is
recorded below as a residual hardening item (raise it to `hasStrictAal2` if the
window write is treated as an authority transfer; it is a calendar edit today).

---

## 5. Accepted risks

- **F15 — bug-report triage is still global-role.** `0041`/`0070` never made the
  staff branch seat-aware, and `MULTI_ORG_SCHEMA.md` §8 already records this as a
  known gap: a seat-only second-org office reads zero reports of its own org. It
  is a denial, not an over-grant; closing it needs a policy change (replace
  `app.has_any(['office','chair','super_admin'])` in the `bug_reports` policies
  with `app.is_org_office(org_id) or app.is_org_chair(org_id) or
  app.has_role('super_admin')`), not an action change.
- **F16 — a freeze scope id is not org-validated.** `setReportFreezeAction` can
  name a person or group from another org. The row is inert there: `app.is_frozen`
  (0060:548-594) only matches a window whose `org_id` is null or the target's own
  org, and the insert default stamps the actor's org. No cross-org effect; a
  validation query would only improve the error message.
- **F17 — human-readable refs are random 4-digit strings.** `TKT-2026-1234` and
  `JOB-2026-1234` come from `Math.random()` against a unique column. A collision
  is a failed insert (now with a generic message), not a security issue; the fix
  is the `ref_counters` table `0043` already introduced for other domains, and it
  belongs with a reference-numbering change, not this pass.
- **Residual — the review-window write relies on the session AAL flag.** See the
  note under the matrix in §4. Not a finding against the action's ownership or org
  checks; recorded so the next authority pass can decide without re-deriving it.

---

## 6. Verification run

```
npm run typecheck   # tsc --noEmit: clean
npx eslint src/server/actions/tickets.ts src/server/actions/resources.ts \
  src/server/actions/compute.ts src/server/actions/chat.ts \
  src/server/actions/progress.ts src/server/actions/office-requests.ts \
  src/server/actions/bug-reports.ts src/server/actions/exports.ts   # no output
npm test             # 68 files, 1075 passed, 1 skipped
```

The RLS suite was **not** run: it needs `supabase start` + `supabase db reset`
(`docs/E2E.md`), and this pass adds no policy. The F1 migration in §3 is the change
that needs the new allow/deny cases listed there before it can be called done.
