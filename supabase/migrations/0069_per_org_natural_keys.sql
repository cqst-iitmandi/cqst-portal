-- ============================================================================
--  CQST Portal - 0069_per_org_natural_keys.sql
--
--  Makes the tenant URL/code namespaces per organisation. 0060 §8 lists
--  `events.slug`, `announcements.slug` and `projects.code` as "deliberately
--  global", so a second org could not reuse a natural key the first org already
--  uses. `resources.code` has the same shape (0045 put `org_id` on `resources`)
--  and is fixed here too: every org may own its own "HPC-01".
--
--  Contract
--    * A natural key is unique per org: `(org_id, key)`.
--    * A NULL `org_id` is a platform row, not a tenant row. The changelog
--      announcement published by 0053 is exactly that (`org_id = null`), so the
--      platform namespace keeps a global unique key of its own. NULLs are
--      distinct inside a btree unique index; a single `unique (org_id, key)`
--      would therefore let two platform rows share a slug. Two partial indexes
--      express both rules instead:
--        unique (org_id, key) where org_id is not null   -- per tenant
--        unique (key)         where org_id is null       -- platform rows
--    * None of these keys is an `ON CONFLICT` target in SQL or TypeScript, so
--      no upsert has to change with the index.
--
--  No data is rewritten: every existing key was globally unique, which already
--  implies per-org uniqueness. CQST keeps every row, every slug and every code.
--  Inserts keep working: the `org_id` column default from 0060
--  (`coalesce(app.active_org_id(), app.default_org_id())`) still stamps the
--  active org before the index is checked.
--
--  Forward-only and idempotent (constraint/index drops are `if exists`, index
--  creates are `if not exists`).
-- ============================================================================

set search_path = public, extensions, pg_temp;

-- ============================================================================
--  1. EVENTS: ONE SLUG NAMESPACE PER ORG
-- ============================================================================
-- 0001 created `events.slug text not null unique`.
alter table public.events drop constraint if exists events_slug_key;
drop index if exists public.events_slug_key;

create unique index if not exists events_org_slug_idx
  on public.events (org_id, slug)
  where org_id is not null;

create unique index if not exists events_platform_slug_idx
  on public.events (slug)
  where org_id is null;

comment on index public.events_org_slug_idx is
  '0069: an event slug is unique inside its org (the tenant URL namespace).';
comment on index public.events_platform_slug_idx is
  '0069: a platform (org-less) event keeps a globally unique slug.';

-- ============================================================================
--  2. ANNOUNCEMENTS: ONE SLUG NAMESPACE PER ORG
-- ============================================================================
-- 0001 created `announcements.slug text unique` (nullable). A platform
-- changelog (0053) is `org_id = null`, so the NULL-org index is required, not
-- decorative: it is what keeps two platform changelogs from claiming one slug.
alter table public.announcements drop constraint if exists announcements_slug_key;
drop index if exists public.announcements_slug_key;

create unique index if not exists announcements_org_slug_idx
  on public.announcements (org_id, slug)
  where org_id is not null;

create unique index if not exists announcements_platform_slug_idx
  on public.announcements (slug)
  where org_id is null;

comment on index public.announcements_org_slug_idx is
  '0069: an announcement slug is unique inside its org.';
comment on index public.announcements_platform_slug_idx is
  '0069: a platform changelog (org_id is null) keeps a globally unique slug.';

-- ============================================================================
--  3. PROJECTS: ONE CODE NAMESPACE PER ORG
-- ============================================================================
-- 0001 created `projects.code text not null unique`. Projects always belong to
-- an org (0060 backfilled every row), so the NULL-org index only guards a
-- pre-backfill database from a surprise; it is kept for symmetry and safety.
alter table public.projects drop constraint if exists projects_code_key;
drop index if exists public.projects_code_key;

create unique index if not exists projects_org_code_idx
  on public.projects (org_id, code)
  where org_id is not null;

create unique index if not exists projects_platform_code_idx
  on public.projects (code)
  where org_id is null;

comment on index public.projects_org_code_idx is
  '0069: a project code is unique inside its org.';
comment on index public.projects_platform_code_idx is
  '0069: an org-less (pre-backfill) project keeps a globally unique code.';

-- ============================================================================
--  4. RESOURCES: ONE CODE NAMESPACE PER ORG
-- ============================================================================
-- 0025 created `resources.code text not null unique`; 0045 put `org_id` on the
-- table and left the code global. The resource row is resolved by id in the
-- app, but the code is the human key and the office of a second org must be
-- able to name its own equipment "HPC-01".
alter table public.resources drop constraint if exists resources_code_key;
drop index if exists public.resources_code_key;

create unique index if not exists resources_org_code_idx
  on public.resources (org_id, code)
  where org_id is not null;

create unique index if not exists resources_platform_code_idx
  on public.resources (code)
  where org_id is null;

comment on index public.resources_org_code_idx is
  '0069: a resource code is unique inside its org.';
comment on index public.resources_platform_code_idx is
  '0069: an org-less (pre-backfill) resource keeps a globally unique code.';

-- ============================================================================
--  NOT CHANGED ON PURPOSE
-- ============================================================================
-- `org_units.code` is the org's own identifier and stays globally unique.
-- `email_messages.message_id`, `email_outbox.idempotency_key`,
-- `email_suppressions.email` and `server_provisioning.linux_username` are
-- delivery identity, not a per-tenant namespace (0060 §8); `leave_balances`
-- and `notifications` keep the keys their `ON CONFLICT` targets name.
