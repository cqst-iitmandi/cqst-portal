-- Richer security email for role grants/removals.
-- The subject previously carried the role key while the body only said
-- "If you did not expect this change...". Include the role label and meaning,
-- the account, who made the change, when, expiry and the member's current roles.

create or replace function app.notification_for_role_change()
returns trigger
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_row public.user_roles%rowtype;
  v_verb text;
  v_label text;
  v_description text;
  v_profile_name text;
  v_profile_email text;
  v_org uuid;
  v_actor text;
  v_expiry text;
  v_current_roles text;
  v_body text;
  v_title text;
begin
  if tg_op = 'DELETE' then
    v_row := old;
    v_verb := 'removed';
  else
    v_row := new;
    v_verb := 'granted';
  end if;

  select coalesce(r.label, v_row.role_key),
         coalesce(r.description, '')
    into v_label, v_description
    from public.roles r
   where r.key = v_row.role_key;
  v_label := coalesce(v_label, v_row.role_key);
  v_description := coalesce(v_description, '');

  select p.full_name,
         p.email::text,
         coalesce(p.org_id, app.default_org_id())
    into v_profile_name, v_profile_email, v_org
    from public.profiles p
   where p.id = v_row.user_id;

  if v_row.granted_by is not null then
    select coalesce(nullif(trim(p.full_name), ''), p.email::text)
      into v_actor
      from public.profiles p
     where p.id = v_row.granted_by;
  end if;

  if tg_op = 'DELETE' then
    v_expiry := null;
  elsif v_row.expires_at is not null then
    v_expiry := format(
      'Expires: %s IST',
      to_char(v_row.expires_at at time zone 'Asia/Kolkata', 'FMDD Mon YYYY, FMHH24:MI')
    );
  else
    v_expiry := 'Expires: no expiry';
  end if;

  select string_agg(coalesce(r.label, ur.role_key), ', ' order by r.rank desc nulls last)
    into v_current_roles
    from public.user_roles ur
    left join public.roles r on r.key = ur.role_key
   where ur.user_id = v_row.user_id
     and (ur.expires_at is null or ur.expires_at > now());

  v_title := format('Portal role %s: %s (%s)', v_verb, v_label, v_row.role_key);

  v_body := concat_ws(
    E'\n',
    format('Hello %s,', coalesce(nullif(trim(v_profile_name), ''), 'member')),
    '',
    format('Your portal role has been %s.', v_verb),
    format('Role: %s (%s)', v_label, v_row.role_key),
    case when v_description <> '' then format('What this role allows: %s', v_description) else null end,
    format('Account: %s', coalesce(v_profile_email, 'your account')),
    case when v_actor is not null and tg_op <> 'DELETE' then format('Granted by: %s', v_actor) else null end,
    format(
      '%s: %s IST',
      case when tg_op = 'DELETE' then 'Changed on' else 'Granted on' end,
      to_char(
        case when tg_op = 'DELETE' then now() else coalesce(v_row.granted_at, now()) end
          at time zone 'Asia/Kolkata',
        'FMDD Mon YYYY, FMHH24:MI'
      )
    ),
    v_expiry,
    format('Current active roles: %s', coalesce(nullif(v_current_roles, ''), 'none')),
    '',
    'If you did not expect this change, contact the CQST office immediately.'
  );

  perform app.notify_security_event(
    v_row.user_id,
    v_org,
    format('security.role-%s.%s', v_verb, v_row.id),
    v_title,
    v_body,
    '/settings',
    'user_roles',
    v_row.id
  );

  perform app.queue_security_email(
    v_row.user_id,
    v_org,
    format('security.role-%s.%s', v_verb, v_row.id),
    v_title,
    v_body,
    '/settings'
  );

  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end;
$$;

revoke all on function app.notification_for_role_change() from public, anon;
grant execute on function app.notification_for_role_change() to authenticated, service_role;
