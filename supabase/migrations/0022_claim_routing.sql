-- =============================================================================
--  CQST Portal - 0022_claim_routing.sql
--
--  Contingency claims follow a chain, bills do not:
--    prof            -> office (single stage)
--    project staff   -> guide (single stage)
--    phd/mtech/postdoc -> guide, then chair
-- =============================================================================

alter table public.claims
  add column if not exists stage smallint not null default 1,
  add column if not exists route text not null default 'office'
    check (route in ('office', 'guide', 'guide_chair'));

create table if not exists public.claim_approvals (
  id          uuid primary key default gen_random_uuid(),
  claim_id    uuid not null references public.claims (id) on delete cascade,
  stage       smallint not null,
  approver_id uuid not null references public.profiles (id),
  decision    text not null check (decision in ('approve', 'reject', 'return')),
  comments    text,
  decided_at  timestamptz not null default now(),
  unique (claim_id, stage)
);

create index if not exists claim_approvals_claim_idx on public.claim_approvals (claim_id);

alter table public.claim_approvals enable row level security;
alter table public.claim_approvals force row level security;

create policy claim_approvals_read on public.claim_approvals
  for select to authenticated
  using (
    exists (
      select 1 from public.claims c
      where c.id = claim_approvals.claim_id
        and (
          c.claimant_id = auth.uid()
          or c.raised_by = auth.uid()
          or app.is_advisor_of(c.claimant_id)
          or app.has_any(array['office', 'chair', 'super_admin'])
        )
    )
  );

create policy claim_approvals_insert on public.claim_approvals
  for insert to authenticated
  with check (
    approver_id = auth.uid()
    and exists (
      select 1 from public.claims c
      where c.id = claim_approvals.claim_id
        and c.stage = claim_approvals.stage
        and c.status in ('submitted', 'under_review')
    )
  );

-- The guide may advance a claim while it sits with them.
drop policy if exists claims_update_guide on public.claims;

create policy claims_update_guide on public.claims
  for update to authenticated
  using (
    status in ('submitted', 'under_review')
    and exists (
      select 1 from public.advisor_assignments aa
      where aa.student_id = claims.claimant_id
        and aa.advisor_id = auth.uid()
        and aa.status = 'accepted'
        and aa.effective_to is null
    )
  )
  with check (status in ('submitted', 'under_review', 'approved', 'rejected'));
