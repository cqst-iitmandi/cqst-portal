-- =============================================================================
--  CQST Portal - 0023_claim_approval_constraints.sql
--
--  `unique (claim_id, stage)` made a returned claim impossible to decide again
--  at the same stage. Decisions are already append-only evidence, so the
--  uniqueness was wrong. Explicit grants are added because 0022 relied on
--  default privileges.
-- =============================================================================

alter table public.claim_approvals
  drop constraint if exists claim_approvals_claim_id_stage_key;

create index if not exists claim_approvals_claim_stage_idx
  on public.claim_approvals (claim_id, stage, decided_at desc);

grant select, insert on public.claim_approvals to authenticated;
grant all on public.claim_approvals to service_role;
