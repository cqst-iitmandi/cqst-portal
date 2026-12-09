-- =============================================================================
--  CQST Portal - 0009_on_behalf.sql
--  Proxy requests.
--
--  The office may raise a leave request or a bill on behalf of any user; a
--  professor may do so for their own advisees. A proxy request is never
--  disguised as the subject's own: it records who raised it, for whom, and why,
--  and every surface (screen, list, printed record) must show that watermark.
-- =============================================================================

alter table public.leave_requests
  add column if not exists raised_by       uuid references public.profiles (id),
  add column if not exists on_behalf_of   uuid references public.profiles (id),
  add column if not exists raised_by_note text;

alter table public.claims
  add column if not exists raised_by       uuid references public.profiles (id),
  add column if not exists on_behalf_of   uuid references public.profiles (id),
  add column if not exists raised_by_note text;

-- Existing rows were raised by the applicant themselves.
update public.leave_requests
   set raised_by = applicant_id
 where raised_by is null;

update public.leave_requests
   set on_behalf_of = applicant_id
 where on_behalf_of is null;

update public.claims
   set raised_by = claimant_id
 where raised_by is null;

update public.claims
   set on_behalf_of = claimant_id
 where on_behalf_of is null;

alter table public.leave_requests
  alter column raised_by set not null,
  alter column on_behalf_of set not null;

alter table public.claims
  alter column raised_by set not null,
  alter column on_behalf_of set not null;

-- A proxy request must carry a reason. Enforced by the database so a server
-- action cannot forget it.
alter table public.leave_requests
  add constraint leave_proxy_note check (
    raised_by = on_behalf_of
    or (raised_by_note is not null and char_length(btrim(raised_by_note)) >= 5)
  );

alter table public.claims
  add constraint claim_proxy_note check (
    raised_by = on_behalf_of
    or (raised_by_note is not null and char_length(btrim(raised_by_note)) >= 5)
  );

create index if not exists leave_requests_raised_by_idx
  on public.leave_requests (raised_by);

create index if not exists claims_raised_by_idx
  on public.claims (raised_by);

-- ---------------------------------------------------------------------------
--  Claims: allow a permitted proxy to insert and add items.
-- ---------------------------------------------------------------------------
drop policy if exists claims_insert on public.claims;

create policy claims_insert on public.claims
  for insert to authenticated
  with check (
    status in ('draft', 'submitted')
    and raised_by = auth.uid()
    and (
      claimant_id = auth.uid()
      or app.has_any(array['super_admin', 'office'])
      or (app.has_role('prof') and app.is_advisor_of(claimant_id))
    )
  );

drop policy if exists claim_items_write on public.claim_items;

create policy claim_items_write on public.claim_items
  for insert to authenticated
  with check (
    exists (
      select 1 from public.claims c
      where c.id = claim_items.claim_id
        and c.status in ('draft', 'submitted')
        and (
          c.claimant_id = auth.uid()
          or c.raised_by = auth.uid()
        )
    )
  );

COMMENT ON COLUMN public.claims.raised_by IS
  'Who created the record. Equals claimant_id for a self-raised bill.';
COMMENT ON COLUMN public.claims.on_behalf_of IS
  'The person the bill belongs to. Differs from raised_by for proxy entry.';
COMMENT ON COLUMN public.claims.raised_by_note IS
  'Mandatory reason when raised_by <> on_behalf_of. Shown as a watermark.';
