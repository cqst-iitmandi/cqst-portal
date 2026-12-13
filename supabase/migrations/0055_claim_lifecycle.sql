-- =============================================================================
--  0055 — CLAIM LIFECYCLE AND PROGRESS ATTRIBUTION
-- =============================================================================
-- Fixes the deep-audit P0/P1 findings in the claims and progress domains:
--
--   1. A proxy raiser (``raised_by``) can no longer advance a relationship-stage
--      claim. The 0046 restrictive policy exempted the raiser line-for-line, so
--      an office user could set ``stage = 2`` and then ``approved`` in two
--      writes (audit C1). The exemption is dropped; ``app.guard_claim_columns``
--      refuses the column changes even if a future policy forgets.
--   2. A returned claim can be corrected: the claimant (or the office proxy that
--      raised it) may replace line items while the claim waits for
--      resubmission, then resubmit. ``claims.attempt`` marks the round so the
--      notification and the audit trail distinguish one correction from the
--      next (audit H1/H2).
--   3. The yearly window gates *submissions*, not decisions on a claim that is
--      already in the record. Freezes still gate everything (audit H3).
--   4. No claim reaches ``approved`` without a recorded approval at the stage it
--      was decided (audit H6/M11 support).
--   5. Progress reports carry decision attribution: ``decided_by``,
--      ``decided_at``, ``returned_at``, ``resubmitted_at``, ``attempt`` and a
--      ``progress_report_decisions`` trail. A returned report can be corrected
--      and resubmitted by the scholar (audit H4/H7).
--   6. The DC/APC mapping is stated once, matching the case study: PhD/iPhD/
--      Joint PhD → DC (doctoral body), M.Tech (R)/course-based → APC (audit M8).
--
-- Runs after 0054 and redefines `app.guard_claim_columns()`. The reviewer
-- branches are kept seat-authoritative (`app.is_org_office(old.org_id)` /
-- `app.is_org_chair(old.org_id)` plus super_admin and the guide/PI branches);
-- dropping them would undo 0054's P0 fix for a seat-only office/chair.
--
-- Forward-only. Every new table gets ENABLE/FORCE RLS, explicit grants and one
-- policy per allowed operation; the absence of a policy is a deny.
-- =============================================================================

-- =============================================================================
--  1. ATTEMPT / ROUND MARKERS
-- =============================================================================

alter table public.claims
  add column if not exists attempt smallint not null default 1;

alter table public.claims
  drop constraint if exists claims_attempt_positive;
alter table public.claims
  add constraint claims_attempt_positive check (attempt between 1 and 99);

comment on column public.claims.attempt is
  'Correction round: 1 for the first submission, +1 on every resubmission after a return.';

alter table public.scholar_progress_reports
  add column if not exists attempt smallint not null default 1,
  add column if not exists decided_by uuid
    references public.profiles (id) on delete set null,
  add column if not exists decided_at timestamptz,
  add column if not exists returned_at timestamptz,
  add column if not exists resubmitted_at timestamptz;

alter table public.scholar_progress_reports
  drop constraint if exists progress_reports_attempt_positive;
alter table public.scholar_progress_reports
  add constraint progress_reports_attempt_positive check (attempt between 1 and 99);

comment on column public.scholar_progress_reports.decided_by is
  'The member who last decided (guide, office, chair or administrator). Never the assigned guide by default.';
comment on column public.scholar_progress_reports.returned_at is
  'When the report was last returned; cleared on resubmission.';
comment on column public.scholar_progress_reports.attempt is
  'Correction round: 1 for the first submission, +1 on every resubmission after a return.';

-- =============================================================================
--  2. RETURNED-CLAIM CORRECTION WINDOW
-- =============================================================================

-- A claim is awaiting correction when it was returned and has not been
-- resubmitted since. The same predicate guards the claim header, its line items
-- and the resubmit action; putting it in one function keeps them from drifting.
create or replace function app.claim_awaiting_correction(p_claim uuid)
returns boolean
language sql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
  select exists (
    select 1
    from public.claims c
    where c.id = p_claim
      and c.status = 'submitted'
      and c.returned_at is not null
      and (c.resubmitted_at is null or c.resubmitted_at < c.returned_at)
  );
$$;

comment on function app.claim_awaiting_correction(uuid) is
  'True while a returned claim waits for the claimant to correct and resubmit it.';

-- =============================================================================
--  3. PROXY RAISER CANNOT ADVANCE A RELATIONSHIP-STAGE CLAIM
-- =============================================================================

-- Rewritten from 0046. The old `using` clause exempted the raiser
-- (`raised_by is distinct from auth.uid()`), which made the condition false for
-- a proxy claim and therefore passed `not (...)`. A proxy claim is exactly the
-- case this policy exists for, so the exemption is gone.
--
-- The correction window is the one exception: a returned claim may be corrected
-- by its claimant or by the office that raised it. The guard trigger below
-- forbids those actors from touching stage/route/status, so the exception cannot
-- be used to advance the claim.
drop policy if exists claims_stage_one_relationship_only on public.claims;
create policy claims_stage_one_relationship_only on public.claims
  as restrictive
  for update to authenticated
  using (
    not (
      route in ('guide', 'guide_chair')
      and stage = 1
      and status in ('submitted', 'under_review')
      and claimant_id <> auth.uid()
      and not (
        app.is_primary_guide_of(claimant_id)
        or (
          app.is_project_staff_member(claimant_id)
          and app.is_project_lead_of(auth.uid(), claimant_id)
        )
        or app.has_role('super_admin')
      )
      and not app.claim_awaiting_correction(id)
    )
  )
  with check (true);

-- The column guard is the second lock: RLS decides *which row* may be updated,
-- a trigger decides *which columns*. Recreated in full so the 0043 rules stay in
-- force; the two new blocks are marked NEW.
create or replace function app.guard_claim_columns()
returns trigger
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
begin
  if auth.uid() is null or pg_trigger_depth() > 1 then
    return new;
  end if;

  if new.claimant_id <> old.claimant_id
     or new.raised_by <> old.raised_by
     or new.on_behalf_of <> old.on_behalf_of then
    raise exception 'Claim ownership cannot be changed' using errcode = '42501';
  end if;

  if new.total_amount <> old.total_amount then
    raise exception 'Claim totals are maintained automatically from line items'
      using errcode = '42501';
  end if;

  -- NEW: whoever raised the claim for somebody else never advances it. The
  -- claimant may not rewrite the route after submission either (0043 rule).
  if old.claimant_id <> auth.uid()
     and old.raised_by = auth.uid()
     and old.route in ('guide', 'guide_chair') then
    if new.route is distinct from old.route
       or new.stage is distinct from old.stage
       or new.status is distinct from old.status
       or new.decided_by is distinct from old.decided_by
       or new.decided_at is distinct from old.decided_at
       or new.decision_note is distinct from old.decision_note then
      raise exception 'The person who raised a claim on behalf of another cannot advance or decide it'
        using errcode = '42501';
    end if;
  end if;

  -- Once submitted, the routing is part of the evidence. A claimant may not
  -- rewrite it; a reviewer advancing the stage through the decision action may.
  -- Reviewer authority is the *seat* in the claim's org (0054), not the legacy
  -- global role: a transferred-out office/chair no longer counts, while a
  -- seat-only holder does.
  if old.status <> 'draft'
     and auth.uid() = old.claimant_id
     and not (
       app.has_role('super_admin')
       or app.is_org_office(old.org_id)
       or app.is_org_chair(old.org_id)
     ) then
    if new.route is distinct from old.route
       or new.stage is distinct from old.stage
       or new.kind is distinct from old.kind
       or new.scheme is distinct from old.scheme
       or new.incurred_on is distinct from old.incurred_on then
      raise exception 'Claim routing cannot be changed after submission'
        using errcode = '42501';
    end if;
  end if;

  -- A two-stage guide claim cannot be finalised before the chair sees it.
  if new.status = 'approved'
     and old.status <> 'approved'
     and old.route = 'guide_chair'
     and old.stage < 2
     and not (app.has_role('super_admin') or app.is_org_chair(old.org_id)) then
    raise exception 'The chair must decide a guide-then-chair claim'
      using errcode = '42501';
  end if;

  if auth.uid() = old.claimant_id
     or (
       not (
         app.has_role('super_admin')
         or app.is_org_office(old.org_id)
         or app.is_org_chair(old.org_id)
       )
       and not (
         old.stage = 1
         and old.route in ('guide', 'guide_chair')
         and (
           app.is_advisor_of(old.claimant_id)
           or (
             app.is_project_staff_member(old.claimant_id)
             and app.is_project_lead_of(auth.uid(), old.claimant_id)
           )
         )
       )
     ) then
    if new.decided_by is distinct from old.decided_by
       or new.decided_at is distinct from old.decided_at
       or new.decision_note is distinct from old.decision_note then
      raise exception 'Only an authorised reviewer may set claim decision fields'
        using errcode = '42501';
    end if;
  end if;

  return new;
end;
$$;

comment on function app.guard_claim_columns() is
  'BEFORE UPDATE claim guard. Reviewer checks use the office/chair seat in the claim org (0054); 0055 adds the proxy-raiser advance block.';

-- The approval trail insert is the actual decision. 0046 named the deciders but
-- asked the legacy global `office`/`chair` role, so a seat-only office/chair
-- could pass the trigger and the update policy but still fail to record the
-- decision (and therefore fail the evidence trigger in section 4). Recreated
-- with the same route rules and the org-seat helpers.
drop policy if exists claim_approvals_insert on public.claim_approvals;
create policy claim_approvals_insert on public.claim_approvals
  for insert to authenticated
  with check (
    app.is_member()
    and approver_id = auth.uid()
    and exists (
      select 1
      from public.claims c
      where c.id = claim_approvals.claim_id
        and c.claimant_id <> auth.uid()
        and c.stage = claim_approvals.stage
        and c.status in ('submitted', 'under_review')
        and (
          case c.route
            when 'office' then
              app.has_role('super_admin')
              or app.is_org_office(c.org_id)
              or app.is_org_chair(c.org_id)
            when 'guide' then
              c.stage = 1
              and (
                app.is_primary_guide_of(c.claimant_id)
                or (
                  app.is_project_staff_member(c.claimant_id)
                  and app.is_project_lead_of(auth.uid(), c.claimant_id)
                )
                or app.has_role('super_admin')
              )
            when 'guide_chair' then
              (
                c.stage = 1
                and (app.is_primary_guide_of(c.claimant_id) or app.has_role('super_admin'))
              )
              or (
                c.stage = 2
                and (app.is_org_chair(c.org_id) or app.has_role('super_admin'))
              )
            else false
          end
        )
    )
  );

comment on policy claim_approvals_insert on public.claim_approvals is
  'Each route names its decider; office/chair authority is the live seat in the claim org (0055).';

-- =============================================================================
--  4. APPROVAL EVIDENCE GUARD
-- =============================================================================

-- A claim may only move to `approved` when the most recent decision recorded at
-- the stage being closed is an `approve`, by the same member the claim names in
-- `decided_by`. The decision action already inserts the trail row before moving
-- the claim; this trigger makes a direct PostgREST update fail instead of
-- producing an approved claim with no recommendation behind it.
create or replace function app.require_claim_approval_evidence()
returns trigger
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_decision text;
  v_approver uuid;
begin
  if new.status = 'approved' and old.status is distinct from 'approved' then
    select a.decision, a.approver_id
      into v_decision, v_approver
      from public.claim_approvals a
      where a.claim_id = old.id
        and a.stage = old.stage
      order by a.decided_at desc, a.id desc
      limit 1;

    if v_decision is distinct from 'approve' then
      raise exception 'A claim cannot be approved without a recorded approval at its current stage'
        using errcode = '42501';
    end if;

    if new.decided_by is null or v_approver is distinct from new.decided_by then
      raise exception 'The recorded approver does not match the claim decider'
        using errcode = '42501';
    end if;
  end if;

  return new;
end;
$$;

comment on function app.require_claim_approval_evidence() is
  'Refuses a transition to approved unless claim_approvals holds an approve row at the closing stage.';

drop trigger if exists claims_require_approval_evidence on public.claims;
create trigger claims_require_approval_evidence
  before update on public.claims
  for each row execute function app.require_claim_approval_evidence();

-- The guard reads the latest row per stage on every approval; make that cheap.
create index if not exists claim_approvals_stage_idx
  on public.claim_approvals (claim_id, stage, decided_at desc);

-- =============================================================================
--  5. LINE-ITEM CORRECTION POLICIES
-- =============================================================================

-- The 0007/0045 insert and delete policies already admit both the claimant and
-- the raiser while a claim is `draft`/`submitted`, so a proxy claim can be
-- corrected by the office that raised it. The action narrows that to a returned
-- claim (`isAwaitingCorrection`); the database's job here is the freeze below.
--
-- A claim freeze blocks every write to its bills, not only the header. The
-- claim form, the correction form and the create rollback all pass through
-- here, so an item can never be swapped while the record is frozen. Kept to the
-- write commands: a freeze stops changes, not the reading of a historic claim.
drop policy if exists claim_items_freeze_insert on public.claim_items;
create policy claim_items_freeze_insert on public.claim_items
  as restrictive
  for insert to authenticated
  with check (
    exists (
      select 1
      from public.claims c
      where c.id = claim_items.claim_id
        and not app.is_frozen('claims', c.claimant_id)
    )
  );

drop policy if exists claim_items_freeze_update on public.claim_items;
create policy claim_items_freeze_update on public.claim_items
  as restrictive
  for update to authenticated
  using (
    exists (
      select 1
      from public.claims c
      where c.id = claim_items.claim_id
        and not app.is_frozen('claims', c.claimant_id)
    )
  )
  with check (
    exists (
      select 1
      from public.claims c
      where c.id = claim_items.claim_id
        and not app.is_frozen('claims', c.claimant_id)
    )
  );

drop policy if exists claim_items_freeze_delete on public.claim_items;
create policy claim_items_freeze_delete on public.claim_items
  as restrictive
  for delete to authenticated
  using (
    exists (
      select 1
      from public.claims c
      where c.id = claim_items.claim_id
        and not app.is_frozen('claims', c.claimant_id)
    )
  );

-- =============================================================================
--  6. WINDOW GATES SUBMISSION, NOT DECISION
-- =============================================================================

-- 0046 made the update policy (and the approval insert policy) depend on
-- `app.claim_window_open`. A claim submitted a day before `closes_on` then
-- could never be approved: the record was stranded mid-chain. Only an explicit
-- freeze may stop a decision now. `claims_window_insert` keeps the cycle check,
-- because that is the submission gate.
drop policy if exists claims_window_update on public.claims;
create policy claims_window_update on public.claims
  as restrictive
  for update to authenticated
  using (not app.is_frozen('claims', claimant_id))
  with check (not app.is_frozen('claims', claimant_id));

drop policy if exists claim_approvals_window_insert on public.claim_approvals;
create policy claim_approvals_window_insert on public.claim_approvals
  as restrictive
  for insert to authenticated
  with check (
    exists (
      select 1
      from public.claims c
      where c.id = claim_approvals.claim_id
        and not app.is_frozen('claims', c.claimant_id)
    )
  );

-- Same split for progress: the insert policy still asks for the scholar's
-- DC/APC cycle; the update policy only asks that reports are not frozen, so a
-- returned report can be corrected and a submitted report decided after the
-- cycle closes.
drop policy if exists progress_reports_window_update on public.scholar_progress_reports;
create policy progress_reports_window_update on public.scholar_progress_reports
  as restrictive
  for update to authenticated
  using (not app.is_frozen('reports', scholar_id))
  with check (not app.is_frozen('reports', scholar_id));

-- =============================================================================
--  7. PROGRESS: SCHOLAR CORRECTION AND DECISION ATTRIBUTION
-- =============================================================================

-- 0052 restricted every update to `can_manage_org()` or the guide. A returned
-- report was therefore terminal for the scholar (audit H4). This adds the
-- narrow path they need: their own report, and only while it is returned. The
-- action sets it back to `submitted`.
drop policy if exists progress_reports_update_scholar_returned
  on public.scholar_progress_reports;
create policy progress_reports_update_scholar_returned
  on public.scholar_progress_reports
  for update to authenticated
  using (scholar_id = auth.uid() and status = 'returned')
  with check (scholar_id = auth.uid() and status in ('returned', 'submitted'));

-- One row per decision, mirroring `claim_approvals`. Immutable by design: there
-- is no update or delete grant, so a later actor cannot rewrite the record.
create table if not exists public.progress_report_decisions (
  id         uuid primary key default gen_random_uuid(),
  report_id  uuid not null
             references public.scholar_progress_reports (id) on delete cascade,
  actor_id   uuid not null references public.profiles (id) on delete cascade,
  decision   text not null check (decision in ('approved', 'returned')),
  note       text,
  attempt    smallint not null default 1 check (attempt >= 1),
  decided_at timestamptz not null default now()
);

create index if not exists progress_decisions_report_idx
  on public.progress_report_decisions (report_id, decided_at desc);

alter table public.progress_report_decisions enable row level security;
alter table public.progress_report_decisions force row level security;

grant select, insert on public.progress_report_decisions to authenticated;

drop policy if exists progress_decisions_read on public.progress_report_decisions;
create policy progress_decisions_read on public.progress_report_decisions
  for select to authenticated
  using (
    exists (
      select 1
      from public.scholar_progress_reports r
      where r.id = progress_report_decisions.report_id
        and (
          app.can_manage_org()
          or r.scholar_id = auth.uid()
          or app.is_advisor_of(r.scholar_id)
        )
    )
  );

drop policy if exists progress_decisions_insert on public.progress_report_decisions;
create policy progress_decisions_insert on public.progress_report_decisions
  for insert to authenticated
  with check (
    actor_id = auth.uid()
    and exists (
      select 1
      from public.scholar_progress_reports r
      where r.id = progress_report_decisions.report_id
        and (app.can_manage_org() or app.is_advisor_of(r.scholar_id))
    )
  );

comment on table public.progress_report_decisions is
  'Append-only decision trail for a progress report: actor, decision, note and round.';

-- =============================================================================
--  8. DC / APC MAPPING — ONE STATEMENT, CASE-STUDY ORDER
-- =============================================================================

-- The case study (§4.3) names the Departmental Committee (DC) as the doctoral
-- body and the Academic Progress Committee (APC) as the M.Tech (Research) and
-- course-based body. `src/components/committees/format.ts` said the opposite;
-- both sides now state the same mapping and `tests/unit/review-kind.test.ts`
-- pins them together by reading this migration.
create or replace function app.review_kind_for(p_scholar uuid)
returns text
language sql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
  select case
    when p_scholar is null then 'dc'
    when exists (
      select 1
      from public.user_roles ur
      where ur.user_id = p_scholar
        and ur.role_key in ('phd', 'iphd', 'joint_phd')
        and (ur.expires_at is null or ur.expires_at > now())
    ) then 'dc'
    when exists (
      select 1
      from public.user_roles ur
      where ur.user_id = p_scholar
        and ur.role_key in ('mtech', 'mtech_coursework', 'msc', 'btech')
        and (ur.expires_at is null or ur.expires_at > now())
    ) then 'apc'
    else 'dc'
  end;
$$;

comment on function app.review_kind_for(uuid) is
  'DC for PhD/iPhD/Joint PhD (doctoral body); APC for M.Tech (R), course-based and other taught degrees.';

-- =============================================================================
--  9. INDEXES FOR THE NEW READ PATHS
-- =============================================================================

create index if not exists claims_attempt_idx
  on public.claims (claimant_id, attempt);

create index if not exists progress_reports_decided_idx
  on public.scholar_progress_reports (decided_by);
