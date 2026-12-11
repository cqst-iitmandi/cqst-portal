-- ============================================================================
--  CQST Portal - 0039_onboarding_extra_fields.sql
--
--  More applicant detail requested by the centre, plus the server software
--  inventory (the cluster/lab/NAS request checkboxes are retired from the
--  public form; software usage is still collected for licensing and setup).
-- ============================================================================

alter table public.onboarding_applications
  add column if not exists prior_institution text,
  add column if not exists highest_degree text,
  add column if not exists orcid text,
  add column if not exists google_scholar text,
  add column if not exists software_other text;

alter table public.profiles
  add column if not exists prior_institution text,
  add column if not exists highest_degree text,
  add column if not exists orcid text,
  add column if not exists google_scholar text,
  add column if not exists software_other text;
