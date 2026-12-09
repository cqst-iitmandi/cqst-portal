-- =============================================================================
--  CQST Portal - 0007_claims.sql
--  Bill submission (receipts), not full reimbursement settlement.
--
--  A claim is a set of line items with a receipt each. Receipts live in the
--  private `receipts` bucket under `{uid}/{claim}/{uuid}.{ext}` and are viewed
--  through short-lived signed URLs, never public links.
-- =============================================================================

do $$
begin
  if not exists (select 1 from pg_type where typname = 'claim_status') then
    create type public.claim_status as enum (
      'draft', 'submitted', 'under_review', 'approved', 'rejected', 'cancelled'
    );
  end if;
end
$$;

create table if not exists public.claims (
  id             uuid primary key default gen_random_uuid(),
  ref            text unique,
  claimant_id    uuid not null references public.profiles (id) on delete cascade,
  title          text not null,
  purpose        text,
  incurred_on    date not null,
  total_amount   numeric(12, 2) not null default 0 check (total_amount >= 0),
  currency       text not null default 'INR',
  status         public.claim_status not null default 'draft',
  submitted_at   timestamptz,
  decided_at     timestamptz,
  decided_by     uuid references public.profiles (id),
  decision_note  text,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  constraint claims_title_len check (char_length(title) between 3 and 200)
);

create index if not exists claims_claimant_idx on public.claims (claimant_id);
create index if not exists claims_status_idx on public.claims (status);
create index if not exists claims_created_idx on public.claims (created_at desc);

create table if not exists public.claim_items (
  id             uuid primary key default gen_random_uuid(),
  claim_id       uuid not null references public.claims (id) on delete cascade,
  description    text not null,
  category       text not null default 'other',
  amount         numeric(12, 2) not null check (amount > 0),
  receipt_path   text,
  receipt_mime   text check (
                   receipt_mime is null
                   or receipt_mime in ('image/jpeg', 'image/png', 'application/pdf')
                 ),
  receipt_size   int check (receipt_size is null or receipt_size between 1 and 10485760),
  receipt_sha256 text,
  created_at     timestamptz not null default now(),
  constraint claim_items_description_len check (char_length(description) between 2 and 300)
);

create index if not exists claim_items_claim_idx on public.claim_items (claim_id);

-- Reference: CQST/CLM/2026/0001
create or replace function app.set_claim_ref()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if new.ref is null then
    new.ref := app.next_ref('CQST/CLM', extract(year from coalesce(new.incurred_on, current_date))::int);
  end if;
  return new;
end;
$$;

drop trigger if exists claims_set_ref on public.claims;
create trigger claims_set_ref
  before insert on public.claims
  for each row execute function app.set_claim_ref();

drop trigger if exists claims_updated_at on public.claims;
create trigger claims_updated_at
  before update on public.claims
  for each row execute function app.set_updated_at();

-- Keep the header total in step with its items, so a client cannot understate it.
create or replace function app.sync_claim_total()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_claim uuid := coalesce(new.claim_id, old.claim_id);
begin
  update public.claims c
     set total_amount = coalesce((select sum(i.amount) from public.claim_items i where i.claim_id = v_claim), 0)
   where c.id = v_claim;
  return null;
end;
$$;

drop trigger if exists claim_items_total on public.claim_items;
create trigger claim_items_total
  after insert or update or delete on public.claim_items
  for each row execute function app.sync_claim_total();

-- ---------------------------------------------------------------------------
--  RLS
-- ---------------------------------------------------------------------------
alter table public.claims enable row level security;
alter table public.claims force row level security;
alter table public.claim_items enable row level security;
alter table public.claim_items force row level security;

create policy claims_select on public.claims
  for select to authenticated
  using (
    claimant_id = auth.uid()
    or app.is_advisor_of(claimant_id)
    or app.has_any(array['super_admin', 'chair', 'office'])
  );

create policy claims_insert on public.claims
  for insert to authenticated
  with check (
    claimant_id = auth.uid()
    and status in ('draft', 'submitted')
  );

create policy claims_update_own on public.claims
  for update to authenticated
  using (
    (claimant_id = auth.uid() and status in ('draft', 'submitted'))
    or app.has_any(array['super_admin', 'chair', 'office'])
    or (app.is_advisor_of(claimant_id) and status in ('submitted', 'under_review'))
  )
  with check (
    (claimant_id = auth.uid() and status in ('draft', 'submitted', 'cancelled'))
    or app.has_any(array['super_admin', 'chair', 'office'])
    or (app.is_advisor_of(claimant_id) and status in ('submitted', 'under_review', 'approved', 'rejected'))
  );

create policy claims_delete_own_draft on public.claims
  for delete to authenticated
  using (claimant_id = auth.uid() and status = 'draft');

create policy claim_items_select on public.claim_items
  for select to authenticated
  using (
    exists (
      select 1 from public.claims c
      where c.id = claim_items.claim_id
        and (
          c.claimant_id = auth.uid()
          or app.is_advisor_of(c.claimant_id)
          or app.has_any(array['super_admin', 'chair', 'office'])
        )
    )
  );

create policy claim_items_write on public.claim_items
  for insert to authenticated
  with check (
    exists (
      select 1 from public.claims c
      where c.id = claim_items.claim_id
        and c.claimant_id = auth.uid()
        and c.status in ('draft', 'submitted')
    )
  );

create policy claim_items_delete on public.claim_items
  for delete to authenticated
  using (
    exists (
      select 1 from public.claims c
      where c.id = claim_items.claim_id
        and c.claimant_id = auth.uid()
        and c.status in ('draft', 'submitted')
    )
  );

comment on table public.claims is
  'Bill submission. Office/chair decide; there is no reimbursement settlement module.';
