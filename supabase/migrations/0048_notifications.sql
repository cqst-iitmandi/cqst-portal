-- =============================================================================
--  CQST Portal - 0048_notifications.sql
--
--  Notification centre, preferences and the digest queue
--  (docs/NOTIFICATIONS_AND_SCALE.md §2, §5).
--
--  What this migration does
--    1. Extends `notifications` with the event envelope: `org_id`, `event_key`,
--       `urgency`, `deep_link`, `record_type`, `record_id`. The 0001 columns
--       (`href`, `entity_type`, `entity_id`, `emailed_at`) are kept so existing
--       reads keep working; the new columns are the ones the policy engine uses.
--    2. `notification_preferences` - one row per (user, category): which
--       channels a person accepts. Self-only RLS.
--    3. `notification_digest_queue` - capped/quiet-hour mail that must not be
--       dropped. Service-role only: no client policy exists, and the grants are
--       revoked, so an authenticated session cannot see another person's queue.
--    4. Seat and role changes emit an in-app security notification from a
--       trigger, so the wire-up cannot be forgotten by an admin screen.
--
--  Deliberate limits
--    * No mailbox, mail identity or org is created here. CQST remains the only
--      seeded org and `cqst.internal@gmail.com` remains the platform identity.
--    * Chat is never notified (policy §2.1).
--    * Notification rows are never readable by office/chair: the only client
--      policy is `user_id = auth.uid()`.
-- =============================================================================

set search_path = public, extensions, pg_temp;

-- =============================================================================
--  1. NOTIFICATION ENVELOPE
-- =============================================================================

alter table public.notifications
  add column if not exists org_id      uuid,
  add column if not exists event_key   text,
  add column if not exists urgency     text,
  add column if not exists deep_link   text,
  add column if not exists record_type text,
  add column if not exists record_id   uuid;

-- Legacy rows: `href` was the link and `entity_*` the record pointer.
update public.notifications
   set deep_link = href
 where deep_link is null
   and href is not null;

update public.notifications
   set record_type = entity_type,
       record_id   = entity_id
 where record_type is null
   and entity_type is not null;

-- Every notification belongs to the recipient's home org. CQST is the only
-- seeded org; a platform super_admin keeps NULL (data-blind by design).
update public.notifications n
   set org_id = coalesce(
         (select p.org_id from public.profiles p where p.id = n.user_id),
         (select o.id from public.org_units o where o.code = 'CQST' limit 1)
       )
 where n.org_id is null;

alter table public.notifications
  alter column urgency set default 'daily';

alter table public.notifications
  alter column org_id set default coalesce(app.active_org_id(), app.default_org_id());

do $$
begin
  if not exists (
    select 1 from pg_constraint
     where conrelid = 'public.notifications'::regclass
       and conname = 'notifications_org_id_fkey'
  ) then
    alter table public.notifications
      add constraint notifications_org_id_fkey
      foreign key (org_id) references public.org_units (id) on delete cascade;
  end if;

  if not exists (
    select 1 from pg_constraint
     where conrelid = 'public.notifications'::regclass
       and conname = 'notifications_urgency_check'
  ) then
    alter table public.notifications
      add constraint notifications_urgency_check
      check (urgency in ('immediate', 'daily', 'weekly'));
  end if;

  if not exists (
    select 1 from pg_constraint
     where conrelid = 'public.notifications'::regclass
       and conname = 'notifications_category_check'
  ) then
    -- `general` is the pre-0048 default and is kept so old rows validate.
    alter table public.notifications
      add constraint notifications_category_check
      check (
        category in (
          'approval', 'decision', 'booking', 'meeting',
          'task', 'announcement', 'security', 'system', 'general'
        )
      );
  end if;
end $$;

create index if not exists notifications_user_read_idx
  on public.notifications (user_id, read_at);

create index if not exists notifications_org_created_idx
  on public.notifications (org_id, created_at desc);

create index if not exists notifications_unread_org_idx
  on public.notifications (org_id, user_id)
  where read_at is null;

-- Idempotency: one row per (recipient, event). A retried action therefore
-- updates nothing instead of duplicating the bell. A NULL `event_key` is
-- exempt: PostgreSQL treats NULLs as distinct, which is what legacy rows want.
do $$
begin
  if not exists (
    select 1 from pg_constraint
     where conrelid = 'public.notifications'::regclass
       and conname = 'notifications_event_unique'
  ) then
    alter table public.notifications
      add constraint notifications_event_unique unique (user_id, event_key);
  end if;
end $$;

comment on column public.notifications.event_key is
  'Stable idempotency key from the event envelope (docs/NOTIFICATIONS_AND_SCALE.md §5).';
comment on column public.notifications.deep_link is
  'In-app path the notification opens; supersedes `href` for new rows.';
comment on column public.notifications.urgency is
  'immediate | daily | weekly. Push is reserved for immediate events.';

-- RLS: own rows only. Office and chair are not allowed to read a personal
-- notification - there is deliberately no role-based branch here.
alter table public.notifications enable row level security;
alter table public.notifications force row level security;

drop policy if exists notifications_select on public.notifications;
create policy notifications_select on public.notifications
  for select to authenticated
  using (
    app.can_access_portal()
    and user_id = auth.uid()
    and (org_id is null or app.is_org_member(org_id))
  );

drop policy if exists notifications_update on public.notifications;
create policy notifications_update on public.notifications
  for update to authenticated
  using (
    app.is_member()
    and user_id = auth.uid()
    and (org_id is null or app.is_org_member(org_id))
  )
  with check (
    app.is_member()
    and user_id = auth.uid()
    and (org_id is null or app.is_org_member(org_id))
  );

drop policy if exists notifications_delete on public.notifications;
create policy notifications_delete on public.notifications
  for delete to authenticated
  using (app.is_member() and user_id = auth.uid());

-- A client may mark its own row read, never insert or delete one: forging a
-- notification or erasing evidence is not a user operation.
revoke insert, delete on public.notifications from authenticated, anon;
grant select, update on public.notifications to authenticated;
grant all on public.notifications to service_role;

-- =============================================================================
--  2. PER-CATEGORY PREFERENCES
-- =============================================================================
-- One row per (user, category). The absence of a row means the defaults in
-- `src/lib/notification-policy.ts`: in-app on, push off, email on, digest on.
-- Statutory, security and decision mail ignores the email flag; only the
-- unsubscribe-able classes honour it.

create table if not exists public.notification_preferences (
  user_id    uuid not null references public.profiles (id) on delete cascade,
  org_id     uuid references public.org_units (id) on delete cascade,
  category   text not null,
  in_app     boolean not null default true,
  push       boolean not null default false,
  email      boolean not null default true,
  digest     boolean not null default true,
  updated_at timestamptz not null default now(),
  primary key (user_id, category),
  constraint notification_preferences_category_check
    check (
      category in (
        'approval', 'decision', 'booking', 'meeting',
        'task', 'announcement', 'security', 'system'
      )
    )
);

alter table public.notification_preferences
  alter column org_id set default coalesce(app.active_org_id(), app.default_org_id());

create index if not exists notification_preferences_org_idx
  on public.notification_preferences (org_id, category);

drop trigger if exists notification_preferences_updated_at
  on public.notification_preferences;
create trigger notification_preferences_updated_at
  before update on public.notification_preferences
  for each row execute function app.set_updated_at();

alter table public.notification_preferences enable row level security;
alter table public.notification_preferences force row level security;

drop policy if exists notification_preferences_select on public.notification_preferences;
create policy notification_preferences_select on public.notification_preferences
  for select to authenticated
  using (app.can_access_portal() and user_id = auth.uid());

drop policy if exists notification_preferences_insert on public.notification_preferences;
create policy notification_preferences_insert on public.notification_preferences
  for insert to authenticated
  with check (app.is_member() and user_id = auth.uid());

drop policy if exists notification_preferences_update on public.notification_preferences;
create policy notification_preferences_update on public.notification_preferences
  for update to authenticated
  using (app.is_member() and user_id = auth.uid())
  with check (app.is_member() and user_id = auth.uid());

drop policy if exists notification_preferences_delete on public.notification_preferences;
create policy notification_preferences_delete on public.notification_preferences
  for delete to authenticated
  using (app.is_member() and user_id = auth.uid());

grant select, insert, update, delete on public.notification_preferences to authenticated;
grant all on public.notification_preferences to service_role;
revoke all on public.notification_preferences from anon;

-- =============================================================================
--  3. DIGEST QUEUE
-- =============================================================================
-- Mail that the policy engine would otherwise drop: capped for the day, or
-- held outside quiet hours (20:00-08:00 IST). `channel` is the delivery the row
-- will use: `email` for a single deferred message, `digest` for the daily /
-- weekly batch. The dispatcher drains it into `email_outbox`, which remains the
-- only sender.

create table if not exists public.notification_digest_queue (
  id            bigserial primary key,
  user_id       uuid not null references public.profiles (id) on delete cascade,
  org_id        uuid references public.org_units (id) on delete cascade,
  event_key     text not null,
  channel       text not null default 'digest',
  payload       jsonb not null default '{}'::jsonb,
  scheduled_for timestamptz not null default now(),
  sent_at       timestamptz,
  attempts      int not null default 0,
  created_at    timestamptz not null default now(),
  constraint notification_digest_queue_channel_check
    check (channel in ('email', 'push', 'digest')),
  constraint notification_digest_queue_attempts_check check (attempts >= 0)
);

create index if not exists notification_digest_queue_due_idx
  on public.notification_digest_queue (scheduled_for)
  where sent_at is null;

create index if not exists notification_digest_queue_user_idx
  on public.notification_digest_queue (user_id, sent_at);

-- A retried action queues once, not once per retry.
create unique index if not exists notification_digest_queue_unique_idx
  on public.notification_digest_queue (user_id, event_key, channel)
  where sent_at is null;

alter table public.notification_digest_queue enable row level security;
alter table public.notification_digest_queue force row level security;

-- No policy on purpose: this is worker plumbing. Client roles cannot read or
-- write it even if a future grant is added by mistake.
revoke all on public.notification_digest_queue from public, anon, authenticated;
grant all on public.notification_digest_queue to service_role;
grant usage, select on sequence public.notification_digest_queue_id_seq to service_role;

comment on table public.notification_digest_queue is
  'Deferred/digest mail held for quiet hours or a per-user cap. Service role only; the outbox dispatcher drains it.';

-- =============================================================================
--  4. SEAT / ROLE CHANGE NOTIFICATIONS
-- =============================================================================
-- A seat or role change is a security event (policy §2.1). The admin screens
-- call `transfer_org_seat()` / grant roles directly, so the notification is
-- emitted by a trigger instead of an application call site that could be
-- missed. The trigger function is SECURITY DEFINER and turns row security off
-- for its own insert (the table is FORCE RLS, so the owner would otherwise be
-- filtered too); it is a trigger function, so it cannot be called directly.

create or replace function app.notify_security_event(
  p_user_id    uuid,
  p_org_id     uuid,
  p_event_key  text,
  p_title      text,
  p_body       text,
  p_deep_link  text,
  p_record_type text,
  p_record_id  uuid
)
returns void
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_previous text := current_setting('row_security', true);
begin
  if p_user_id is null then
    return;
  end if;

  -- The table is FORCE RLS, so even its owner is filtered. Turn the check off
  -- for this insert only, then put the caller's setting back: the GUC is
  -- transaction-local and would otherwise leak into the rest of the statement.
  perform set_config('row_security', 'off', true);

  insert into public.notifications (
    user_id, org_id, event_key, category, urgency,
    title, body, deep_link, record_type, record_id
  )
  values (
    p_user_id,
    p_org_id,
    p_event_key,
    'security',
    'immediate',
    p_title,
    p_body,
    p_deep_link,
    p_record_type,
    p_record_id
  )
  on conflict do nothing;

  perform set_config('row_security', coalesce(v_previous, 'on'), true);
exception
  when others then
    -- A notification must never roll back the seat/role change itself.
    perform set_config('row_security', coalesce(v_previous, 'on'), true);
    return;
end;
$$;

comment on function app.notify_security_event(uuid, uuid, text, text, text, text, text, uuid) is
  'Insert one security notification for a person. Trigger helper; not callable directly.';

revoke all on function app.notify_security_event(uuid, uuid, text, text, text, text, text, uuid)
  from public, anon;
grant execute on function app.notify_security_event(uuid, uuid, text, text, text, text, text, uuid)
  to authenticated, service_role;

-- Security mail cannot be switched off and must not wait for the routine
-- digest, so the trigger writes a single `channel = email` row that the outbox
-- dispatcher drains on its next run.
create or replace function app.queue_security_email(
  p_user_id   uuid,
  p_org_id    uuid,
  p_event_key text,
  p_title     text,
  p_body      text,
  p_deep_link text
)
returns void
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_email    text;
  v_previous text := current_setting('row_security', true);
begin
  if p_user_id is null then
    return;
  end if;

  select p.email::text into v_email
    from public.profiles p
   where p.id = p_user_id
     and p.status = 'active';

  if v_email is null then
    return;
  end if;

  perform set_config('row_security', 'off', true);

  insert into public.notification_digest_queue (
    user_id, org_id, event_key, channel, payload, scheduled_for
  )
  values (
    p_user_id,
    p_org_id,
    p_event_key,
    'email',
    jsonb_build_object(
      'title', p_title,
      'body', p_body,
      'deepLink', p_deep_link,
      'to', v_email,
      'subject', p_title,
      'template', 'security-alert'
    ),
    now()
  );

  perform set_config('row_security', coalesce(v_previous, 'on'), true);
exception
  when others then
    perform set_config('row_security', coalesce(v_previous, 'on'), true);
    return;
end;
$$;

revoke all on function app.queue_security_email(uuid, uuid, text, text, text, text)
  from public, anon;
grant execute on function app.queue_security_email(uuid, uuid, text, text, text, text)
  to authenticated, service_role;

create or replace function app.notification_for_seat_change()
returns trigger
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_old_holder uuid;
begin
  if tg_op = 'UPDATE' then
    v_old_holder := old.holder_id;
  end if;

  if new.holder_id is not null then
    perform app.notify_security_event(
      new.holder_id,
      new.org_id,
      format('security.seat-change.%s', new.id),
      format('You now hold the %s seat', new.role_key),
      'If you did not expect this change, contact the CQST office.',
      '/settings',
      'org_role_seats',
      new.id
    );

    perform app.queue_security_email(
      new.holder_id,
      new.org_id,
      format('security.seat-change.%s', new.id),
      format('You now hold the %s seat', new.role_key),
      'If you did not expect this change, contact the CQST office.',
      '/settings'
    );
  end if;

  if v_old_holder is not null and v_old_holder is distinct from new.holder_id then
    perform app.notify_security_event(
      v_old_holder,
      new.org_id,
      format('security.seat-transfer.%s.%s', new.id, v_old_holder),
      format('The %s seat has been transferred', new.role_key),
      'You no longer hold this seat. Your other access is unchanged.',
      '/settings',
      'org_role_seats',
      new.id
    );

    perform app.queue_security_email(
      v_old_holder,
      new.org_id,
      format('security.seat-transfer.%s.%s', new.id, v_old_holder),
      format('The %s seat has been transferred', new.role_key),
      'You no longer hold this seat. Your other access is unchanged.',
      '/settings'
    );
  end if;

  return new;
end;
$$;

drop trigger if exists org_role_seats_notify on public.org_role_seats;
create trigger org_role_seats_notify
  after insert or update of holder_id on public.org_role_seats
  for each row execute function app.notification_for_seat_change();

create or replace function app.notification_for_role_change()
returns trigger
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_row public.user_roles%rowtype;
  v_verb text;
begin
  if tg_op = 'DELETE' then
    v_row := old;
    v_verb := 'removed';
  else
    v_row := new;
    v_verb := 'granted';
  end if;

  perform app.notify_security_event(
    v_row.user_id,
    coalesce(
      (select p.org_id from public.profiles p where p.id = v_row.user_id),
      app.default_org_id()
    ),
    format('security.role-%s.%s', v_verb, v_row.id),
    format('Portal role %s: %s', v_verb, v_row.role_key),
    'If you did not expect this change, contact the CQST office.',
    '/settings',
    'user_roles',
    v_row.id
  );

  perform app.queue_security_email(
    v_row.user_id,
    coalesce(
      (select p.org_id from public.profiles p where p.id = v_row.user_id),
      app.default_org_id()
    ),
    format('security.role-%s.%s', v_verb, v_row.id),
    format('Portal role %s: %s', v_verb, v_row.role_key),
    'If you did not expect this change, contact the CQST office.',
    '/settings'
  );

  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end;
$$;

drop trigger if exists user_roles_notify_insert on public.user_roles;
create trigger user_roles_notify_insert
  after insert on public.user_roles
  for each row execute function app.notification_for_role_change();

drop trigger if exists user_roles_notify_delete on public.user_roles;
create trigger user_roles_notify_delete
  after delete on public.user_roles
  for each row execute function app.notification_for_role_change();
