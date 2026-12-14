-- =============================================================================
--  CQST Portal — generated baseline schema
--
--  DO NOT EDIT. Regenerate with:
--    node scripts/build-baseline.mjs --generate
--
--  Applies to a database that has the Supabase-managed schemas (auth, storage,
--  extensions) and no public/app objects. It is the squashed state of every
--  migration at MANIFEST.json.head — not a replay of history.
-- =============================================================================

-- Extensions created by 0001_schema.sql; pg_dump omits them for a schema dump.
create extension if not exists pgcrypto   with schema public;
create extension if not exists citext     with schema public;
create extension if not exists btree_gist with schema public;
create extension if not exists pg_trgm    with schema public;

--
-- PostgreSQL database dump
--

\restrict bwUwFTIen38Z8evB3NzcPeAtKyCdiC5Ysmn0pxs7mB45ul7bU1GfxxOlC35JeEj

-- Dumped from database version 15.20
-- Dumped by pg_dump version 15.20

SET statement_timeout = 0;
SET lock_timeout = 0;
SET idle_in_transaction_session_timeout = 0;
SET client_encoding = 'UTF8';
SET standard_conforming_strings = on;
SELECT pg_catalog.set_config('search_path', '', false);
SET check_function_bodies = false;
SET xmloption = content;
SET client_min_messages = warning;
SET row_security = off;

--
-- Name: app; Type: SCHEMA; Schema: -; Owner: -
--

CREATE SCHEMA app;


--
-- Name: SCHEMA app; Type: COMMENT; Schema: -; Owner: -
--

COMMENT ON SCHEMA app IS 'Helper + trigger functions. All security definer functions pin search_path.';


--
-- Name: public; Type: SCHEMA; Schema: -; Owner: -
--

-- public schema already exists
--
-- Name: SCHEMA public; Type: COMMENT; Schema: -; Owner: -
--

COMMENT ON SCHEMA public IS 'standard public schema';


--
-- Name: claim_status; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.claim_status AS ENUM (
    'draft',
    'submitted',
    'under_review',
    'approved',
    'rejected',
    'cancelled'
);


--
-- Name: email_direction; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.email_direction AS ENUM (
    'inbound',
    'outbound'
);


--
-- Name: email_triage_status; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.email_triage_status AS ENUM (
    'open',
    'resolved',
    'ignored'
);


--
-- Name: leave_decision; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.leave_decision AS ENUM (
    'approve',
    'reject',
    'return',
    'delegate'
);


--
-- Name: leave_status; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.leave_status AS ENUM (
    'draft',
    'submitted',
    'advisor_review',
    'chair_review',
    'approved',
    'rejected',
    'returned',
    'withdrawn',
    'active',
    'completed',
    'cancelled'
);


--
-- Name: outbox_status; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.outbox_status AS ENUM (
    'queued',
    'sending',
    'sent',
    'failed',
    'suppressed'
);


--
-- Name: profile_status; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.profile_status AS ENUM (
    'active',
    'suspended',
    'alumni',
    'on_hold',
    'blocked'
);


--
-- Name: TYPE profile_status; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TYPE public.profile_status IS 'active | on_hold (read-only) | blocked (no sign-in) | suspended (temporary) | alumni';


--
-- Name: academic_half_for(date); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.academic_half_for(p_date date) RETURNS smallint
    LANGUAGE sql IMMUTABLE
    AS $$
  select case
    when extract(month from p_date) >= 8 or extract(month from p_date) = 1 then 1::smallint
    else 2::smallint
  end;
$$;


--
-- Name: academic_year_for(date); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.academic_year_for(p_date date) RETURNS text
    LANGUAGE sql IMMUTABLE
    AS $$
  select case
    when extract(month from p_date) >= 8 then
      extract(year from p_date)::int::text || '-' ||
      lpad(((extract(year from p_date)::int + 1) % 100)::text, 2, '0')
    else
      (extract(year from p_date)::int - 1)::text || '-' ||
      lpad((extract(year from p_date)::int % 100)::text, 2, '0')
  end;
$$;


--
-- Name: active_org_id(); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.active_org_id() RETURNS uuid
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
declare
  v_uid       uuid := auth.uid();
  v_requested uuid;
begin
  if v_uid is null then
    return null;
  end if;

  -- 1. The request's choice, but only inside a live active membership. This is
  --    the whole authorisation for the header: a person cannot name an org they
  --    are not a current member of, and an ended membership stops counting on
  --    its end date.
  v_requested := app.request_org_id();
  if v_requested is not null
     and exists (
       select 1
       from public.org_memberships m
       where m.org_id = v_requested
         and m.user_id = v_uid
         and m.status = 'active'
         and m.effective_from <= current_date
         and (m.effective_to is null or m.effective_to >= current_date)
     ) then
    return v_requested;
  end if;

  -- 2. No header (or a choice that did not validate): the pre-0061 order.
  --    Primary membership first, then the most recent active one.
  if exists (
    select 1 from public.org_memberships m where m.user_id = v_uid
  ) then
    return (
      select m.org_id
      from public.org_memberships m
      where m.user_id = v_uid
        and m.status = 'active'
        and m.effective_from <= current_date
        and (m.effective_to is null or m.effective_to >= current_date)
      order by m.is_primary desc, m.effective_from desc, m.created_at asc
      limit 1
    );
  end if;

  -- 3. Platform role with no membership rows at all is org-less by design.
  if exists (
    select 1
    from public.user_roles ur
    where ur.user_id = v_uid
      and ur.role_key = 'super_admin'
      and (ur.expires_at is null or ur.expires_at > now())
  ) then
    return null;
  end if;

  -- 4. Legacy fallback for a person with no membership rows at all.
  return coalesce(
    (select p.org_id from public.profiles p where p.id = v_uid),
    app.default_org_id()
  );
end;
$$;


--
-- Name: FUNCTION active_org_id(); Type: COMMENT; Schema: app; Owner: -
--

COMMENT ON FUNCTION app.active_org_id() IS 'Org a new row belongs to: the request''s x-org-id when the caller is an active member of it, else the primary/oldest membership, else the profile home org / CQST. NULL for a platform super_admin with no membership.';


--
-- Name: approval_signature(uuid, smallint, integer, uuid, public.leave_decision, text, timestamp with time zone, text); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.approval_signature(p_request uuid, p_stage smallint, p_attempt integer, p_approver uuid, p_decision public.leave_decision, p_comments text, p_decided_at timestamp with time zone, p_prev text) RETURNS text
    LANGUAGE sql IMMUTABLE
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
  select encode(
    digest(
      concat_ws('|',
        coalesce(p_prev, ''),
        p_request::text,
        p_stage::text,
        p_attempt::text,
        p_approver::text,
        p_decision::text,
        coalesce(p_comments, ''),
        to_char(p_decided_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US'),
        p_prev
      ),
      'sha256'
    ),
    'hex'
  );
$$;


--
-- Name: approval_signature_v1(uuid, smallint, integer, uuid, public.leave_decision, text, timestamp with time zone, text); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.approval_signature_v1(p_request uuid, p_stage smallint, p_attempt integer, p_approver uuid, p_decision public.leave_decision, p_comments text, p_decided_at timestamp with time zone, p_prev text) RETURNS text
    LANGUAGE sql IMMUTABLE
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
  select encode(
    digest(
      concat_ws('|',
        coalesce(p_prev, ''),
        p_request::text,
        p_stage::text,
        p_attempt::text,
        p_approver::text,
        p_decision::text,
        coalesce(p_comments, ''),
        to_char(p_decided_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US'),
        p_prev
      ),
      'sha256'
    ),
    'hex'
  );
$$;


--
-- Name: approval_signature_v2(uuid, smallint, integer, uuid, public.leave_decision, text, timestamp with time zone, text, text); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.approval_signature_v2(p_request uuid, p_stage smallint, p_attempt integer, p_approver uuid, p_decision public.leave_decision, p_comments text, p_decided_at timestamp with time zone, p_prev text, p_request_digest text) RETURNS text
    LANGUAGE sql IMMUTABLE
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
  select encode(
    digest(
      concat_ws('|',
        coalesce(p_prev, ''),
        p_request::text,
        p_stage::text,
        p_attempt::text,
        p_approver::text,
        p_decision::text,
        coalesce(p_comments, ''),
        to_char(p_decided_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US'),
        coalesce(p_request_digest, ''),
        p_prev
      ),
      'sha256'
    ),
    'hex'
  );
$$;


--
-- Name: assert_seat_target(uuid, text, uuid, date); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.assert_seat_target(p_org uuid, p_role text, p_holder uuid, p_effective_on date) RETURNS void
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
declare
  v_on date := coalesce(p_effective_on, current_date);
begin
  if p_org is null or p_role is null or p_role not in ('office', 'chair') then
    raise exception 'A valid org and office/chair role are required'
      using errcode = '22023';
  end if;

  if p_holder is null then
    raise exception 'A holder is required' using errcode = '22023';
  end if;

  -- Re-seating the current holder is the idempotent no-op path; the original
  -- function returns the live seat without changing anything.
  if exists (
    select 1
    from public.org_role_seats s
    where s.org_id = p_org
      and s.role_key = p_role
      and s.holder_id = p_holder
      and s.starts_on <= v_on
      and (s.ends_on is null or s.ends_on > v_on)
  ) then
    return;
  end if;

  if p_role = 'chair' then
    if not exists (
      select 1
      from public.user_roles ur
      where ur.user_id = p_holder
        and ur.role_key = 'prof'
        and (ur.expires_at is null or ur.expires_at > now())
    ) then
      raise exception 'The chair must hold the professor role' using errcode = '22023';
    end if;

    if exists (
      select 1
      from public.user_roles ur
      where ur.user_id = p_holder
        and ur.role_key in ('chair', 'super_admin')
        and (ur.expires_at is null or ur.expires_at > now())
    ) then
      raise exception 'The target already holds chair or super_admin' using errcode = '22023';
    end if;
  else
    if not exists (
      select 1
      from public.org_memberships m
      where m.org_id = p_org
        and m.user_id = p_holder
        and m.member_type in ('staff', 'faculty')
        and m.status = 'active'
        and m.effective_from <= v_on
        and (m.effective_to is null or m.effective_to >= v_on)
    ) then
      raise exception 'The office holder must be staff or faculty of the organisation'
        using errcode = '22023';
    end if;
  end if;
end;
$$;


--
-- Name: FUNCTION assert_seat_target(p_org uuid, p_role text, p_holder uuid, p_effective_on date); Type: COMMENT; Schema: app; Owner: -
--

COMMENT ON FUNCTION app.assert_seat_target(p_org uuid, p_role text, p_holder uuid, p_effective_on date) IS 'Chair targets must hold the professor role and not already hold chair/super_admin; office targets must be active staff/faculty of the org (0074).';


--
-- Name: can_access_portal(); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.can_access_portal() RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
  select exists (
    select 1
    from public.profiles p
    where p.id = auth.uid()
      and p.status in ('active', 'on_hold', 'alumni')
  )
  and app.has_active_student_access(auth.uid());
$$;


--
-- Name: FUNCTION can_access_portal(); Type: COMMENT; Schema: app; Owner: -
--

COMMENT ON FUNCTION app.can_access_portal() IS 'A live profile in an allowed lifecycle state, and - for btech/msc/intern - a live MTP or internship.';


--
-- Name: can_approve_conference(uuid); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.can_approve_conference(p_request uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
  select app.is_member() and exists (
    select 1
    from public.conference_requests cr
    where cr.id = p_request
      and cr.applicant_id <> auth.uid()
      and (
        (
          cr.status = 'advisor_review'
          and (
            app.is_advisor_of(cr.applicant_id)
            or app.is_advisor_delegate_for(cr.applicant_id)
            or app.has_role('super_admin')
            or app.is_org_chair(cr.org_id)
          )
        )
        or (
          cr.status = 'chair_review'
          and (
            app.has_role('super_admin')
            or app.is_org_chair(cr.org_id)
            or app.is_chair_delegate()
          )
        )
      )
  );
$$;


--
-- Name: FUNCTION can_approve_conference(p_request uuid); Type: COMMENT; Schema: app; Owner: -
--

COMMENT ON FUNCTION app.can_approve_conference(p_request uuid) IS 'The advisor/delegate or the live chair seat in the request org (0070).';


--
-- Name: can_approve_leave(uuid); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.can_approve_leave(p_request uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
  select app.can_approve_leave_for(p_request, auth.uid());
$$;


--
-- Name: FUNCTION can_approve_leave(p_request uuid); Type: COMMENT; Schema: app; Owner: -
--

COMMENT ON FUNCTION app.can_approve_leave(p_request uuid) IS 'RLS wrapper around app.can_approve_leave_for().';


--
-- Name: can_approve_leave_for(uuid, uuid); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.can_approve_leave_for(p_request uuid, p_actor uuid) RETURNS boolean
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
declare
  v_status public.leave_status;
  v_applicant uuid;
  v_org uuid;
  v_route text;
  v_applicant_chair boolean;
  v_applicant_faculty boolean;
  v_super boolean;
begin
  if p_actor is null or not app.is_member_for(p_actor) then
    return false;
  end if;

  select r.status, r.applicant_id, r.org_id
    into v_status, v_applicant, v_org
    from public.leave_requests r
   where r.id = p_request;

  if not found then
    return false;
  end if;

  -- Never self-approval, at any stage.
  if v_applicant = p_actor then
    return false;
  end if;

  if v_status not in ('advisor_review', 'chair_review') then
    return false;
  end if;

  -- A frozen module is read-only, including for an approver.
  if app.is_frozen('leave', v_applicant) then
    return false;
  end if;

  v_route := app.leave_authority_route(v_applicant);
  v_super := app.has_role_for(p_actor, 'super_admin');
  v_applicant_chair := app.has_role_for(v_applicant, 'chair');
  v_applicant_faculty := app.has_any_for(v_applicant, array['prof', 'office']);

  -- Project members: the PI closes the request in one stage. A primary guide is
  -- a fallback *only* when the project records no lead (P2-3); the chair is not
  -- in this chain at all.
  if v_route = 'project_lead' then
    if v_status <> 'advisor_review' then
      return false;
    end if;

    if app.is_project_lead_of(p_actor, v_applicant) then
      return true;
    end if;

    if app.project_lead_for(v_applicant) is null
       and app.is_primary_guide_of_for(v_applicant, p_actor) then
      return true;
    end if;

    if v_super then
      return true;
    end if;

    return app.has_org_role_for(v_org, 'office', p_actor)
       and app.project_lead_for(v_applicant) is null
       and not app.has_primary_guide(v_applicant);
  end if;

  -- The Chair's own leave is outside the chair's own authority. The office
  -- verifies stage 1; stage 2 is recorded by the platform super-admin (or a
  -- live chair delegate) and the printed record names the Dean (Academics) as
  -- the out-of-scope sanctioning authority. The chair is never the decider.
  if v_applicant_chair then
    if v_status = 'advisor_review' then
      return v_super
          or app.has_org_role_for(v_org, 'office', p_actor);
    end if;

    return v_super
        or app.has_org_role_for(v_org, 'office', p_actor)
        or app.is_chair_delegate_for(p_actor);
  end if;

  if v_status = 'advisor_review' then
    if v_applicant_faculty then
      return v_super
          or app.has_org_role_for(v_org, 'office', p_actor)
          or app.has_org_role_for(v_org, 'chair', p_actor)
          or app.is_chair_delegate_for(p_actor);
    end if;

    return v_super
        or app.has_org_role_for(v_org, 'chair', p_actor)
        or app.is_chair_delegate_for(p_actor)
        or app.is_primary_guide_of_for(v_applicant, p_actor)
        or app.is_advisor_delegate_of(v_applicant, p_actor);
  end if;

  -- Stage 2 (chair_review) belongs to the chair seat, the super-admin override
  -- or a live chair delegate. The applicant was excluded above.
  return v_super
      or app.has_org_role_for(v_org, 'chair', p_actor)
      or app.is_chair_delegate_for(p_actor);
end;
$$;


--
-- Name: FUNCTION can_approve_leave_for(p_request uuid, p_actor uuid); Type: COMMENT; Schema: app; Owner: -
--

COMMENT ON FUNCTION app.can_approve_leave_for(p_request uuid, p_actor uuid) IS 'The only leave decision authority; actor-parameterised for the email path.';


--
-- Name: can_grant_role(text); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.can_grant_role(p_role text) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
  select case
    when not app.is_member() then false
    when app.has_role('super_admin') then true
    when p_role in ('super_admin', 'chair') then false
    when app.is_org_chair(app.active_org_id()) then
      coalesce(
        (select r.rank from public.roles r where r.key = p_role),
        1000
      ) < coalesce(
        (select r.rank from public.roles r where r.key = 'chair'),
        80
      )
    else false
  end;
$$;


--
-- Name: FUNCTION can_grant_role(p_role text); Type: COMMENT; Schema: app; Owner: -
--

COMMENT ON FUNCTION app.can_grant_role(p_role text) IS 'True when the caller (platform super_admin or a live chair seat in the active org) may grant the role. Office seats cannot grant.';


--
-- Name: can_invite_role(text); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.can_invite_role(p_role text) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
  select app.has_role('super_admin')
      or (app.is_org_office(app.active_org_id()) and p_role <> 'super_admin')
      or (
        app.is_org_chair(app.active_org_id())
        and p_role not in ('super_admin', 'chair')
      )
      or (app.has_role('prof') and p_role = 'project_staff');
$$;


--
-- Name: FUNCTION can_invite_role(p_role text); Type: COMMENT; Schema: app; Owner: -
--

COMMENT ON FUNCTION app.can_invite_role(p_role text) IS 'True when the caller may invite the role: super_admin, a live office/chair seat in the active org, or a professor for project staff.';


--
-- Name: can_manage_chat_channel(uuid); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.can_manage_chat_channel(p_channel uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
  select app.can_access_portal()
     and exists (
       select 1
       from public.chat_channels c
       where c.id = p_channel
         and c.org_id is not null
         and (
           app.has_role('super_admin')
           or (
             app.is_org_member(c.org_id)
             and (
               exists (
                 select 1
                 from public.chat_channel_members m
                 where m.channel_id = c.id
                   and m.user_id = auth.uid()
                   and m.role = 'owner'
               )
               or (
                 c.team_id is not null
                 and exists (
                   select 1
                   from public.chat_team_members tm
                   where tm.team_id = c.team_id
                     and tm.user_id = auth.uid()
                     and tm.role = 'owner'
                 )
               )
             )
           )
         )
     );
$$;


--
-- Name: FUNCTION can_manage_chat_channel(p_channel uuid); Type: COMMENT; Schema: app; Owner: -
--

COMMENT ON FUNCTION app.can_manage_chat_channel(p_channel uuid) IS 'The channel owner, the team owner, or the platform super_admin. Office/chair seats get no blanket access to private conversations (0078).';


--
-- Name: can_manage_event(uuid); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.can_manage_event(p_event uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
  select app.is_member() and exists (
    select 1
    from public.events e
    where e.id = p_event
      and (
        e.created_by = auth.uid()
        or app.has_role('super_admin')
        or app.is_org_office(e.org_id)
        or app.is_org_chair(e.org_id)
      )
  );
$$;


--
-- Name: FUNCTION can_manage_event(p_event uuid); Type: COMMENT; Schema: app; Owner: -
--

COMMENT ON FUNCTION app.can_manage_event(p_event uuid) IS 'The event creator or the live office/chair seat in the event org (0070).';


--
-- Name: can_manage_meeting(uuid); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.can_manage_meeting(p_meeting uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
  select app.is_member()
     and exists (
       select 1
       from public.meetings m
       where m.id = p_meeting
         and (
           m.called_by = auth.uid()
           or app.has_role('super_admin')
           or app.is_org_office(m.org_id)
           or app.is_org_chair(m.org_id)
         )
     );
$$;


--
-- Name: FUNCTION can_manage_meeting(p_meeting uuid); Type: COMMENT; Schema: app; Owner: -
--

COMMENT ON FUNCTION app.can_manage_meeting(p_meeting uuid) IS 'The caller or the live office/chair seat in the meeting org (0070).';


--
-- Name: can_manage_org(); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.can_manage_org() RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
  with active as (select app.active_org_id() as id)
  select app.is_member()
     and coalesce(
       app.has_role('super_admin')
       or app.is_org_office((select id from active))
       or app.is_org_chair((select id from active)),
       false
     );
$$;


--
-- Name: FUNCTION can_manage_org(); Type: COMMENT; Schema: app; Owner: -
--

COMMENT ON FUNCTION app.can_manage_org() IS 'Active member who is the platform super_admin or holds a live office/chair seat in the active org (plus the 0045 legacy bridge). Mirrors canManageOrg() in src/lib/authority.ts.';


--
-- Name: can_manage_ta(); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.can_manage_ta() RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
  select app.can_manage_org();
$$;


--
-- Name: FUNCTION can_manage_ta(); Type: COMMENT; Schema: app; Owner: -
--

COMMENT ON FUNCTION app.can_manage_ta() IS 'Office/chair may allocate, edit and close TA duties and incharges. Accepts a live office/chair seat in the active org (0052), not only the legacy global role.';


--
-- Name: can_post_chat_channel(uuid); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.can_post_chat_channel(p_channel uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
  select app.can_view_chat_channel(p_channel)
     and exists (
       select 1
       from public.chat_channels c
       where c.id = p_channel
         and c.archived_at is null
     );
$$;


--
-- Name: FUNCTION can_post_chat_channel(p_channel uuid); Type: COMMENT; Schema: app; Owner: -
--

COMMENT ON FUNCTION app.can_post_chat_channel(p_channel uuid) IS 'Can view the channel and it is not archived (0078).';


--
-- Name: can_view_announcement(uuid); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.can_view_announcement(p_announcement uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $_$
  select exists (
    select 1
    from public.announcements a
    where a.id = p_announcement
      and (
        app.has_role('super_admin')
        or (
          a.org_id is not null
          and app.is_org_member(a.org_id)
          and (
            a.created_by = auth.uid()
            or app.is_org_office(a.org_id)
            or app.is_org_chair(a.org_id)
            or (
              a.status = 'published'
              and (a.published_at is null or a.published_at <= now())
              and (a.expires_at is null or a.expires_at > now())
              and (
                a.audience = 'all'
                or exists (
                  select 1
                  from public.announcement_targets t
                  where t.announcement_id = a.id
                    and (
                      t.target_type = 'all'
                      or (t.target_type = 'role' and app.has_role(t.target_value))
                      or (t.target_type = 'user' and t.target_value = auth.uid()::text)
                      or (
                        t.target_type = 'advisor_group'
                        and t.target_value ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
                        and (
                          t.target_value::uuid = auth.uid()
                          or exists (
                            select 1
                            from public.advisor_assignments aa
                            where aa.advisor_id = t.target_value::uuid
                              and aa.student_id = auth.uid()
                              and aa.effective_from <= current_date
                              and (aa.effective_to is null or aa.effective_to >= current_date)
                          )
                        )
                      )
                      or (
                        t.target_type = 'project'
                        and t.target_value ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
                        and exists (
                          select 1
                          from public.project_members pm
                          where pm.project_id = t.target_value::uuid
                            and pm.user_id = auth.uid()
                            and pm.status = 'active'
                        )
                      )
                    )
                )
              )
            )
          )
        )
      )
  );
$_$;


--
-- Name: FUNCTION can_view_announcement(p_announcement uuid); Type: COMMENT; Schema: app; Owner: -
--

COMMENT ON FUNCTION app.can_view_announcement(p_announcement uuid) IS 'Published notices are org-scoped and honour announcement_targets; authors and the office/chair always see their own org rows.';


--
-- Name: can_view_chat_channel(uuid); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.can_view_chat_channel(p_channel uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
  select app.can_access_portal()
     and exists (
       select 1
       from public.chat_channels c
       where c.id = p_channel
         and c.org_id is not null
         and app.is_org_member(c.org_id)
         and (
           -- The creator always sees the conversation they just opened.
           c.created_by = auth.uid()
           -- An explicit channel membership always grants the read
           -- (DMs, group DMs and private channels depend on it).
           or exists (
             select 1
             from public.chat_channel_members m
             where m.channel_id = c.id
               and m.user_id = auth.uid()
           )
           -- A standard channel is open to its team, and to the whole org when
           -- the team is public.
           or (
             c.kind = 'standard'
             and c.team_id is not null
             and (
               exists (
                 select 1
                 from public.chat_team_members tm
                 where tm.team_id = c.team_id
                   and tm.user_id = auth.uid()
               )
               or exists (
                 select 1
                 from public.chat_teams t
                 where t.id = c.team_id
                   and t.org_id = c.org_id
                   and t.visibility = 'public'
               )
             )
           )
         )
     );
$$;


--
-- Name: FUNCTION can_view_chat_channel(p_channel uuid); Type: COMMENT; Schema: app; Owner: -
--

COMMENT ON FUNCTION app.can_view_chat_channel(p_channel uuid) IS 'Channel visibility: creator, explicit member, team member, or public team in the same org (0082).';


--
-- Name: can_view_chat_message(uuid); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.can_view_chat_message(p_message uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
  select exists (
    select 1
    from public.chat_messages m
    where m.id = p_message
      and app.can_view_chat_channel(m.channel_id)
  );
$$;


--
-- Name: FUNCTION can_view_chat_message(p_message uuid); Type: COMMENT; Schema: app; Owner: -
--

COMMENT ON FUNCTION app.can_view_chat_message(p_message uuid) IS 'The message belongs to a channel the caller can view (0078).';


--
-- Name: can_view_chat_team(uuid); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.can_view_chat_team(p_team uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
  select exists (
    select 1
    from public.chat_teams t
    where t.id = p_team
      and (
        -- The platform super_admin is the matrix's stated exception.
        app.has_role('super_admin')
        or (
          t.org_id is not null
          and app.can_access_portal()
          and app.is_org_member(t.org_id)
          and (
            t.visibility = 'public'
            or app.chat_team_role(t.id) is not null
          )
        )
      )
  );
$$;


--
-- Name: FUNCTION can_view_chat_team(p_team uuid); Type: COMMENT; Schema: app; Owner: -
--

COMMENT ON FUNCTION app.can_view_chat_team(p_team uuid) IS 'A public team in the caller''s org, a team the caller belongs to, or the platform super_admin (0078).';


--
-- Name: can_view_committee(uuid); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.can_view_committee(p_committee uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
  select app.can_access_portal()
     and (
       exists (
         select 1
         from public.scholar_committees c
         where c.id = p_committee
           and (
             app.has_role('super_admin')
             or app.is_org_office(c.org_id)
             or app.is_org_chair(c.org_id)
           )
       )
       or exists (
         select 1
         from public.scholar_committees c
         where c.id = p_committee
           and (c.scholar_id = auth.uid() or app.is_advisor_of(c.scholar_id))
       )
       or app.is_committee_member(p_committee)
     );
$$;


--
-- Name: FUNCTION can_view_committee(p_committee uuid); Type: COMMENT; Schema: app; Owner: -
--

COMMENT ON FUNCTION app.can_view_committee(p_committee uuid) IS 'The scholar, an advisor, a member, or the live office/chair seat in the committee org (0070).';


--
-- Name: can_view_conference(uuid); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.can_view_conference(p_request uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
  select app.can_access_portal() and exists (
    select 1
    from public.conference_requests cr
    where cr.id = p_request
      and (
        cr.applicant_id = auth.uid()
        or app.is_advisor_of(cr.applicant_id)
        or app.has_role('super_admin')
        or app.is_org_office(cr.org_id)
        or app.is_org_chair(cr.org_id)
      )
  );
$$;


--
-- Name: FUNCTION can_view_conference(p_request uuid); Type: COMMENT; Schema: app; Owner: -
--

COMMENT ON FUNCTION app.can_view_conference(p_request uuid) IS 'The applicant, an advisor, or the live office/chair seat in the request org (0070).';


--
-- Name: can_view_email(uuid); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.can_view_email(p_message uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
  select app.can_access_portal() and exists (
    select 1
    from public.email_messages m
    where m.id = p_message
      and (
        app.has_role('super_admin')
        or app.is_org_office(m.org_id)
        or app.is_org_chair(m.org_id)
        or m.from_email = app.my_email()
        or app.my_email() = any (m.to_emails)
        or app.my_email() = any (m.cc_emails)
        or (m.linked_entity_type = 'leave_request' and app.can_view_leave(m.linked_entity_id))
        or (m.linked_entity_type = 'conference_request' and app.can_view_conference(m.linked_entity_id))
      )
  );
$$;


--
-- Name: FUNCTION can_view_email(p_message uuid); Type: COMMENT; Schema: app; Owner: -
--

COMMENT ON FUNCTION app.can_view_email(p_message uuid) IS 'True for a sender/recipient/linked-record viewer, or the live office/chair seat in the message org (0068).';


--
-- Name: can_view_event(uuid); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.can_view_event(p_event uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
  select app.can_access_portal() and exists (
    select 1
    from public.events e
    where e.id = p_event
      and (
        e.status = 'published'
        or e.created_by = auth.uid()
        or app.has_role('super_admin')
        or app.is_org_office(e.org_id)
        or app.is_org_chair(e.org_id)
      )
  );
$$;


--
-- Name: FUNCTION can_view_event(p_event uuid); Type: COMMENT; Schema: app; Owner: -
--

COMMENT ON FUNCTION app.can_view_event(p_event uuid) IS 'A published event, its creator, or the live office/chair seat in the event org (0070).';


--
-- Name: can_view_leave(uuid); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.can_view_leave(p_request uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
  select app.can_access_portal() and exists (
    select 1
    from public.leave_requests r
    where r.id = p_request
      and r.org_id is not null
      and app.is_org_member(r.org_id)
      and (
        app.has_role('super_admin')
        or r.applicant_id = auth.uid()
        or r.raised_by = auth.uid()
        or app.is_advisor_viewer_of(r.applicant_id)
        or app.is_advisor_delegate_for(r.applicant_id)
        or app.is_chair_delegate()
        or app.is_org_office(r.org_id)
        or app.is_org_chair(r.org_id)
        or (
          app.is_project_staff_member(r.applicant_id)
          and app.is_project_lead_of(auth.uid(), r.applicant_id)
        )
      )
  );
$$;


--
-- Name: FUNCTION can_view_leave(p_request uuid); Type: COMMENT; Schema: app; Owner: -
--

COMMENT ON FUNCTION app.can_view_leave(p_request uuid) IS 'True when the caller may read the request: applicant, raiser, advisor/delegate, or an office/chair seat in the request org.';


--
-- Name: can_view_meeting(uuid); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.can_view_meeting(p_meeting uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
  select app.can_access_portal()
     and exists (
       select 1
       from public.meetings m
       where m.id = p_meeting
         and (
           m.called_by = auth.uid()
           or app.has_role('super_admin')
           or app.is_org_office(m.org_id)
           or app.is_org_chair(m.org_id)
           or exists (
             select 1
             from public.meeting_invitees mi
             where mi.meeting_id = m.id and mi.user_id = auth.uid()
           )
         )
     );
$$;


--
-- Name: FUNCTION can_view_meeting(p_meeting uuid); Type: COMMENT; Schema: app; Owner: -
--

COMMENT ON FUNCTION app.can_view_meeting(p_meeting uuid) IS 'The caller, an invitee, or the live office/chair seat in the meeting org (0070).';


--
-- Name: can_view_project(uuid); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.can_view_project(p_project uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
  select app.can_access_portal() and exists (
    select 1
    from public.projects p
    where p.id = p_project
      and (
        p.pi_id = auth.uid()
        or exists (
          select 1
          from public.project_members pm
          where pm.project_id = p_project
            and pm.user_id = auth.uid()
            and pm.status <> 'rejected'
        )
        or app.has_role('super_admin')
        or app.is_org_office(p.org_id)
        or app.is_org_chair(p.org_id)
      )
  );
$$;


--
-- Name: FUNCTION can_view_project(p_project uuid); Type: COMMENT; Schema: app; Owner: -
--

COMMENT ON FUNCTION app.can_view_project(p_project uuid) IS 'The PI, a member, or the live office/chair seat in the project org (0070).';


--
-- Name: cancel_meeting(uuid); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.cancel_meeting(p_meeting_id uuid) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
declare
  v_uid     uuid := auth.uid();
  v_meeting public.meetings%rowtype;
  v_org     uuid;
  v_released int := 0;
begin
  if v_uid is null then
    raise exception 'Not authenticated' using errcode = '28000';
  end if;

  select * into v_meeting
    from public.meetings
   where id = p_meeting_id
   for update;

  if not found then
    raise exception 'That meeting could not be found' using errcode = 'P0002';
  end if;

  v_org := coalesce(v_meeting.org_id, app.active_org_id());

  if v_meeting.called_by <> v_uid
     and not (
       app.has_role('super_admin')
       or app.is_org_office(v_org)
       or app.is_org_chair(v_org)
     ) then
    raise exception 'You cannot cancel this meeting' using errcode = '42501';
  end if;

  if v_meeting.status <> 'scheduled' then
    raise exception 'Only a scheduled meeting can be cancelled' using errcode = '22023';
  end if;

  -- The meeting stops claiming the room first, so the hold guard allows the
  -- release below. Both statements commit or roll back together.
  update public.meetings
     set status = 'cancelled'
   where id = v_meeting.id
     and status = 'scheduled';

  if v_meeting.room_booking_id is not null then
    update public.hall_bookings
       set status = 'cancelled'
     where id = v_meeting.room_booking_id
       and status in ('requested', 'confirmed');

    get diagnostics v_released = row_count;

    -- A hold that had already moved on is fine; a hold that should have been
    -- live and was not updated is a real failure and must not pass silently.
    if v_released = 0 and exists (
      select 1
      from public.hall_bookings b
      where b.id = v_meeting.room_booking_id
        and b.status not in ('cancelled', 'rejected')
    ) then
      raise exception 'The linked room hold could not be released'
        using errcode = 'P0001';
    end if;
  end if;

  return jsonb_build_object(
    'id', v_meeting.id,
    'room_booking_id', v_meeting.room_booking_id,
    'hold_released', v_released
  );
end;
$$;


--
-- Name: FUNCTION cancel_meeting(p_meeting_id uuid); Type: COMMENT; Schema: app; Owner: -
--

COMMENT ON FUNCTION app.cancel_meeting(p_meeting_id uuid) IS 'Cancels a scheduled meeting; the convener branch is personal, office/chair is the live seat in the meeting org (0075).';


--
-- Name: chat_channel_from_path(text); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.chat_channel_from_path(p_name text) RETURNS uuid
    LANGUAGE plpgsql IMMUTABLE
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $_$
declare
  v text;
  v_seg text;
begin
  if p_name is null then
    return null;
  end if;

  v := btrim(p_name, '/');
  if v like 'chat/%' then
    v := substr(v, 6);
  end if;

  v_seg := split_part(v, '/', 1);

  if v_seg ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    return v_seg::uuid;
  end if;

  return null;
exception
  when others then
    return null;
end;
$_$;


--
-- Name: FUNCTION chat_channel_from_path(p_name text); Type: COMMENT; Schema: app; Owner: -
--

COMMENT ON FUNCTION app.chat_channel_from_path(p_name text) IS 'The channel uuid in a `chat` bucket object name, or NULL when the path is not shaped like chat/<channel-uuid>/<uuid>-<name> (0078).';


--
-- Name: chat_creator_membership(); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.chat_creator_membership() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
begin
  if new.created_by is null then
    return new;
  end if;

  insert into public.chat_channel_members (channel_id, user_id, added_by, org_id, role)
  values (
    new.id,
    new.created_by,
    new.created_by,
    new.org_id,
    case when new.kind in ('dm', 'group_dm') then 'member' else 'owner' end
  )
  on conflict (channel_id, user_id) do nothing;

  return new;
end;
$$;


--
-- Name: chat_dm_key(uuid); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.chat_dm_key(p_channel uuid) RETURNS text
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
  select case
    when c.kind not in ('dm', 'group_dm') then null
    else (
      select case
        when count(*) = 0 then null
        else 'dm:' || string_agg(m.user_id::text, ',' order by m.user_id::text)
      end
      from public.chat_channel_members m
      where m.channel_id = c.id
    )
  end
  from public.chat_channels c
  where c.id = p_channel;
$$;


--
-- Name: FUNCTION chat_dm_key(p_channel uuid); Type: COMMENT; Schema: app; Owner: -
--

COMMENT ON FUNCTION app.chat_dm_key(p_channel uuid) IS 'Canonical dm:<sorted member ids> for a direct conversation, NULL otherwise (0080).';


--
-- Name: chat_dm_key_sync(); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.chat_dm_key_sync() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
declare
  v_channel uuid;
  v_key     text;
begin
  v_channel := case tg_op when 'DELETE' then old.channel_id else new.channel_id end;
  v_key := app.chat_dm_key(v_channel);

  update public.chat_channels
     set dm_key = v_key
   where id = v_channel
     and dm_key is distinct from v_key;

  return case tg_op when 'DELETE' then old else new end;
end;
$$;


--
-- Name: chat_message_reply_stats(); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.chat_message_reply_stats() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
begin
  if tg_op = 'INSERT' then
    update public.chat_channels
       set last_message_at = greatest(coalesce(last_message_at, new.created_at), new.created_at)
     where id = new.channel_id;

    if new.parent_id is not null and new.deleted_at is null then
      update public.chat_messages
         set reply_count = reply_count + 1,
             last_reply_at = greatest(coalesce(last_reply_at, new.created_at), new.created_at)
       where id = new.parent_id;
    end if;

    return new;
  end if;

  if tg_op = 'UPDATE' and new.parent_id is not null then
    if old.deleted_at is null and new.deleted_at is not null then
      update public.chat_messages
         set reply_count = greatest(reply_count - 1, 0)
       where id = new.parent_id;
    elsif old.deleted_at is not null and new.deleted_at is null then
      update public.chat_messages
         set reply_count = reply_count + 1
       where id = new.parent_id;
    end if;
  end if;

  return new;
end;
$$;


--
-- Name: chat_team_role(uuid); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.chat_team_role(p_team uuid) RETURNS text
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
  select m.role
  from public.chat_team_members m
  where m.team_id = p_team
    and m.user_id = auth.uid()
  limit 1;
$$;


--
-- Name: FUNCTION chat_team_role(p_team uuid); Type: COMMENT; Schema: app; Owner: -
--

COMMENT ON FUNCTION app.chat_team_role(p_team uuid) IS 'owner/member for the caller in the team, or NULL (0078).';


--
-- Name: chat_unread_count(uuid); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.chat_unread_count(p_channel uuid) RETURNS integer
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
  select case
    when not app.can_view_chat_channel(p_channel) then 0
    else (
      select count(*)::integer
      from public.chat_messages m
      where m.channel_id = p_channel
        and m.deleted_at is null
        and m.sender_id <> auth.uid()
        and m.created_at > coalesce(
          (
            select cm.last_read_at
            from public.chat_channel_members cm
            where cm.channel_id = p_channel
              and cm.user_id = auth.uid()
          ),
          (select c.created_at from public.chat_channels c where c.id = p_channel)
        )
    )
  end;
$$;


--
-- Name: FUNCTION chat_unread_count(p_channel uuid); Type: COMMENT; Schema: app; Owner: -
--

COMMENT ON FUNCTION app.chat_unread_count(p_channel uuid) IS 'Messages after the caller''s last_read_at, excluding their own and deleted rows; 0 when the channel is not visible (0078).';


--
-- Name: claim_awaiting_correction(uuid); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.claim_awaiting_correction(p_claim uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
  select exists (
    select 1
    from public.claims c
    where c.id = p_claim
      and c.status = 'submitted'
      and c.returned_at is not null
      and (c.resubmitted_at is null or c.resubmitted_at < c.returned_at)
  );
$$;


--
-- Name: FUNCTION claim_awaiting_correction(p_claim uuid); Type: COMMENT; Schema: app; Owner: -
--

COMMENT ON FUNCTION app.claim_awaiting_correction(p_claim uuid) IS 'True while a returned claim waits for the claimant to correct and resubmit it.';


--
-- Name: claim_window_open(uuid); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.claim_window_open(p_user uuid DEFAULT NULL::uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
  with ctx as (
    select
      coalesce(p_user, auth.uid()) as uid,
      coalesce(
        (
          select p.org_id
          from public.profiles p
          where p.id = coalesce(p_user, auth.uid())
        ),
        app.active_org_id(),
        app.default_org_id()
      ) as org_id
  ),
  matching as (
    select c.*
    from public.claim_cycles c
    cross join ctx
    where (c.org_id is null or c.org_id = ctx.org_id)
      and (
        c.scope_type = 'org'
        or (c.scope_type = 'individual' and c.scope_id = ctx.uid)
        or (
          c.scope_type = 'group'
          and exists (
            select 1
            from public.profiles p
            where p.id = ctx.uid
              and p.group_id = c.scope_id
          )
        )
      )
  ),
  -- A cycle may open in one year and close in the next: containment, not
  -- `extract(year)`, decides whether it is live. The narrowest scope wins.
  live as (
    select m.*
    from matching m
    where current_date between m.opens_on and coalesce(m.grace_until, m.closes_on)
    order by
      (m.scope_type = 'individual') desc,
      (m.scope_type = 'group') desc,
      m.opens_on desc
    limit 1
  ),
  configured as (
    select m.*
    from matching m
    order by
      (m.scope_type = 'individual') desc,
      (m.scope_type = 'group') desc,
      m.opens_on desc
    limit 1
  )
  select case
    when (select uid from ctx) is null then false
    when not app.is_member() then false
    when app.is_frozen('claims', (select uid from ctx)) then false
    when exists (select 1 from live) then (
      select l.frozen_at is null from live l
    )
    when exists (select 1 from configured) then false
    else coalesce(
      (
        select (s.value #>> '{}') = 'open'
        from public.app_settings s
        where s.key = 'claims.window.unconfigured'
      ),
      true
    )
  end;
$$;


--
-- Name: FUNCTION claim_window_open(p_user uuid); Type: COMMENT; Schema: app; Owner: -
--

COMMENT ON FUNCTION app.claim_window_open(p_user uuid) IS 'True while the claimant''s own org/scope cycle contains today. A configured cycle that does not contain today is closed; no configured cycle follows claims.window.unconfigured.';


--
-- Name: complete_booking(uuid); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.complete_booking(p_booking_id uuid) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
declare
  v_uid      uuid := auth.uid();
  v_booking  public.hall_bookings%rowtype;
  v_org      uuid;
  v_live_meeting text;
begin
  if v_uid is null then
    raise exception 'Not authenticated' using errcode = '28000';
  end if;

  if not app.is_member() then
    raise exception 'Only active members can close a booking' using errcode = '42501';
  end if;

  select * into v_booking
    from public.hall_bookings
   where id = p_booking_id
   for update;

  if not found then
    raise exception 'That booking could not be found' using errcode = 'P0002';
  end if;

  v_org := coalesce(v_booking.org_id, app.active_org_id());

  if v_booking.requested_by <> v_uid
     and not (
       app.has_role('super_admin')
       or app.is_org_office(v_org)
       or app.is_org_chair(v_org)
     ) then
    raise exception 'You cannot close this booking' using errcode = '42501';
  end if;

  if v_booking.status <> 'confirmed' then
    raise exception 'Only a confirmed booking can be marked completed' using errcode = '22023';
  end if;

  if v_booking.ends_at > now() then
    raise exception 'A booking can only be completed after its window has passed' using errcode = '22023';
  end if;

  select m.title into v_live_meeting
    from public.meetings m
   where m.room_booking_id = v_booking.id
     and m.status = 'scheduled'
   limit 1;

  if v_live_meeting is not null then
    raise exception 'This hold is the room for "%"; complete that meeting instead',
      v_live_meeting
      using errcode = '22023';
  end if;

  update public.hall_bookings
     set status = 'completed'
   where id = v_booking.id
     and status = 'confirmed';

  return jsonb_build_object('id', v_booking.id, 'status', 'completed');
end;
$$;


--
-- Name: FUNCTION complete_booking(p_booking_id uuid); Type: COMMENT; Schema: app; Owner: -
--

COMMENT ON FUNCTION app.complete_booking(p_booking_id uuid) IS 'Completes a past confirmed hold; the requester branch is personal, office/chair is the live seat in the booking org (0075).';


--
-- Name: complete_meeting(uuid); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.complete_meeting(p_meeting_id uuid) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
declare
  v_uid      uuid := auth.uid();
  v_meeting  public.meetings%rowtype;
  v_org      uuid;
  v_hold     int := 0;
begin
  if v_uid is null then
    raise exception 'Not authenticated' using errcode = '28000';
  end if;

  if not app.is_member() then
    raise exception 'Only active members can close a meeting' using errcode = '42501';
  end if;

  select * into v_meeting
    from public.meetings
   where id = p_meeting_id
   for update;

  if not found then
    raise exception 'That meeting could not be found' using errcode = 'P0002';
  end if;

  v_org := coalesce(v_meeting.org_id, app.active_org_id());

  if v_meeting.called_by <> v_uid
     and not (
       app.has_role('super_admin')
       or app.is_org_office(v_org)
       or app.is_org_chair(v_org)
     ) then
    raise exception 'You cannot close this meeting' using errcode = '42501';
  end if;

  if v_meeting.status <> 'scheduled' then
    raise exception 'Only a scheduled meeting can be marked completed' using errcode = '22023';
  end if;

  if v_meeting.ends_at > now() then
    raise exception 'A meeting can only be completed after it has ended' using errcode = '22023';
  end if;

  update public.meetings
     set status = 'completed',
         updated_at = now()
   where id = v_meeting.id
     and status = 'scheduled';

  if v_meeting.room_booking_id is not null then
    update public.hall_bookings
       set status = 'completed'
     where id = v_meeting.room_booking_id
       and status in ('requested', 'confirmed');

    get diagnostics v_hold = row_count;
  end if;

  return jsonb_build_object(
    'id', v_meeting.id,
    'room_booking_id', v_meeting.room_booking_id,
    'hold_completed', v_hold
  );
end;
$$;


--
-- Name: FUNCTION complete_meeting(p_meeting_id uuid); Type: COMMENT; Schema: app; Owner: -
--

COMMENT ON FUNCTION app.complete_meeting(p_meeting_id uuid) IS 'Completes an ended meeting; the convener branch is personal, office/chair is the live seat in the meeting org (0075).';


--
-- Name: compute_leave_days(); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.compute_leave_days() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
declare
  v_days    numeric(6, 2);
  v_exempt  numeric(6, 2) := 0;
begin
  if tg_op = 'UPDATE'
     and old.status in ('approved', 'active', 'completed')
     and (new.starts_on <> old.starts_on
          or new.ends_on <> old.ends_on
          or new.half_day_start <> old.half_day_start
          or new.half_day_end <> old.half_day_end) then
    raise exception 'Leave dates are frozen once approved; cancel and raise a new request'
      using errcode = '23514';
  end if;

  if new.starts_on = new.ends_on and (new.half_day_start or new.half_day_end) then
    v_days := 0.5;
  else
    v_days := (new.ends_on - new.starts_on + 1)
              - (case when new.half_day_start then 0.5 else 0 end)
              - (case when new.half_day_end then 0.5 else 0 end);
  end if;

  -- Office acceptance of a weekend / academic-holiday bridge excludes those
  -- days from the chargeable total. Never below half a day, and only when the
  -- office actually accepted the exemption.
  if coalesce(new.office_exempt_weekends, false) then
    v_exempt := least(coalesce(new.exempt_days, 0), greatest(v_days - 0.5, 0));
    v_days := v_days - v_exempt;
  end if;

  new.total_days := v_days;
  new.academic_year := app.academic_year_for(new.starts_on);
  return new;
end;
$$;


--
-- Name: create_meeting(text, text, timestamp with time zone, timestamp with time zone, uuid, text, uuid[]); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.create_meeting(p_title text, p_agenda text, p_starts_at timestamp with time zone, p_ends_at timestamp with time zone, p_room_id uuid, p_join_url text, p_invitees uuid[]) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
declare
  v_uid       uuid := auth.uid();
  v_org       uuid := coalesce(app.active_org_id(), app.default_org_id());
  v_hold_org  uuid;
  v_confirmed boolean;
  v_hold      uuid;
  v_meeting   uuid;
  v_ref       text;
  v_title     text := btrim(coalesce(p_title, ''));
begin
  if v_uid is null then
    raise exception 'Not authenticated' using errcode = '28000';
  end if;

  if not app.is_member() then
    raise exception 'Only active members can call a meeting' using errcode = '42501';
  end if;

  -- `prof` is the personal convener branch (any faculty member may call their
  -- own meeting); office/chair must hold the seat in the org the meeting lands in.
  if not (
       app.has_role('prof')
       or app.has_role('super_admin')
       or app.is_org_office(v_org)
       or app.is_org_chair(v_org)
     ) then
    raise exception 'Only faculty and staff can call a meeting' using errcode = '42501';
  end if;

  if char_length(v_title) < 3 or char_length(v_title) > 200 then
    raise exception 'Give the meeting a title of at least 3 characters' using errcode = '22023';
  end if;

  if p_starts_at is null or p_ends_at is null or p_ends_at <= p_starts_at then
    raise exception 'The end time must be after the start time' using errcode = '22023';
  end if;

  if p_ends_at - p_starts_at > interval '12 hours' then
    raise exception 'A single meeting may run for at most 12 hours' using errcode = '22023';
  end if;

  -- Auto-confirming a hold is an office decision on the room, so the seat that
  -- counts is the one in the room's org (which the caller already belongs to).
  v_hold_org := coalesce(
    (select r.org_id from public.rooms r where r.id = p_room_id),
    v_org
  );
  v_confirmed :=
       app.has_role('super_admin')
    or app.is_org_office(v_hold_org)
    or app.is_org_chair(v_hold_org);

  if p_room_id is not null then
    if not exists (
      select 1
      from public.rooms r
      where r.id = p_room_id
        and r.active
        and (app.has_role('super_admin') or app.is_org_member(r.org_id))
    ) then
      raise exception 'That room is not available' using errcode = '22023';
    end if;

    insert into public.hall_bookings (
      org_id,
      room_id,
      requested_by,
      title,
      purpose,
      starts_at,
      ends_at,
      status,
      decided_by,
      decided_at
    )
    values (
      coalesce(v_org, app.default_org_id()),
      p_room_id,
      v_uid,
      v_title,
      'Meeting',
      p_starts_at,
      p_ends_at,
      case when v_confirmed then 'confirmed' else 'requested' end,
      case when v_confirmed then v_uid else null end,
      case when v_confirmed then now() else null end
    )
    returning id into v_hold;
  end if;

  insert into public.meetings (
    title,
    agenda,
    room_id,
    join_url,
    starts_at,
    ends_at,
    status,
    called_by,
    room_booking_id
  )
  values (
    v_title,
    nullif(btrim(coalesce(p_agenda, '')), ''),
    p_room_id,
    nullif(btrim(coalesce(p_join_url, '')), ''),
    p_starts_at,
    p_ends_at,
    'scheduled',
    v_uid,
    v_hold
  )
  returning id, ref into v_meeting, v_ref;

  if p_invitees is not null and array_length(p_invitees, 1) > 0 then
    insert into public.meeting_invitees (meeting_id, user_id)
    select v_meeting, invitee
    from unnest(p_invitees) as invitee
    where invitee is not null
      and invitee <> v_uid
    on conflict (meeting_id, user_id) do nothing;
  end if;

  return jsonb_build_object(
    'id', v_meeting,
    'ref', v_ref,
    'room_booking_id', v_hold,
    'room_hold_status', case when v_hold is null then null when v_confirmed then 'confirmed' else 'requested' end,
    'invitee_count', coalesce(array_length(p_invitees, 1), 0)
  );
end;
$$;


--
-- Name: FUNCTION create_meeting(p_title text, p_agenda text, p_starts_at timestamp with time zone, p_ends_at timestamp with time zone, p_room_id uuid, p_join_url text, p_invitees uuid[]); Type: COMMENT; Schema: app; Owner: -
--

COMMENT ON FUNCTION app.create_meeting(p_title text, p_agenda text, p_starts_at timestamp with time zone, p_ends_at timestamp with time zone, p_room_id uuid, p_join_url text, p_invitees uuid[]) IS 'Creates a meeting and its room hold; the convener branch is personal, auto-confirmation is the live seat in the room/meeting org (0075).';


--
-- Name: current_roles(); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.current_roles() RETURNS text[]
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
  select app.roles(auth.uid());
$$;


--
-- Name: FUNCTION current_roles(); Type: COMMENT; Schema: app; Owner: -
--

COMMENT ON FUNCTION app.current_roles() IS 'Roles of the calling user at this instant (expired grants excluded).';


--
-- Name: default_entitlement(uuid); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.default_entitlement(p_user uuid) RETURNS numeric
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
    AS $$
  select case
    when exists (
      select 1
      from public.user_roles ur
      where ur.user_id = p_user
        and ur.role_key = 'project_staff'
        and (ur.expires_at is null or ur.expires_at > now())
    )
    and not exists (
      select 1
      from public.user_roles ur
      where ur.user_id = p_user
        and ur.role_key in ('phd', 'mtech', 'postdoc', 'prof', 'office', 'chair', 'super_admin')
        and (ur.expires_at is null or ur.expires_at > now())
    ) then 20
    else 30
  end;
$$;


--
-- Name: default_org_id(); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.default_org_id() RETURNS uuid
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
  select o.id
  from public.org_units o
  where o.code = 'CQST'
  limit 1;
$$;


--
-- Name: FUNCTION default_org_id(); Type: COMMENT; Schema: app; Owner: -
--

COMMENT ON FUNCTION app.default_org_id() IS 'Legacy/fallback org (CQST). Used only when a person has no membership rows at all.';


--
-- Name: defer_ta_incharge_close(); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.defer_ta_incharge_close() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
begin
  if old.ends_on is null
     and new.ends_on is not null
     and new.ends_on >= current_date
     and coalesce(current_setting('app.ta_close', true), '') <> 'on' then
    new.ends_on := null;
  end if;

  return new;
end;
$$;


--
-- Name: enforce_chair_prof_exclusive(); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.enforce_chair_prof_exclusive() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
    AS $$
begin
  if new.role_key = 'chair' then
    if exists (
      select 1 from public.user_roles ur
      where ur.user_id = new.user_id
        and ur.role_key = 'prof'
        and (ur.expires_at is null or ur.expires_at > now())
    ) then
      raise exception 'A chairperson cannot also hold the professor role'
        using errcode = '23514';
    end if;
  end if;

  if new.role_key = 'prof' then
    if exists (
      select 1 from public.user_roles ur
      where ur.user_id = new.user_id
        and ur.role_key = 'chair'
        and (ur.expires_at is null or ur.expires_at > now())
    ) then
      raise exception 'The chairperson cannot also hold the professor role'
        using errcode = '23514';
    end if;
  end if;

  return new;
end;
$$;


--
-- Name: guard_announcement_fields(); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.guard_announcement_fields() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
begin
  if auth.uid() is null then
    return new;
  end if;

  if not (app.has_role('super_admin') or app.is_org_chair(new.org_id)) then
    if new.pinned then
      raise exception 'Only the Chairperson or Super Admin may pin announcements'
        using errcode = '42501';
    end if;
    if not app.is_org_office(new.org_id) and new.audience = 'all' then
      raise exception 'Professors cannot broadcast announcements to the whole centre'
        using errcode = '42501';
    end if;
  end if;

  return new;
end;
$$;


--
-- Name: FUNCTION guard_announcement_fields(); Type: COMMENT; Schema: app; Owner: -
--

COMMENT ON FUNCTION app.guard_announcement_fields() IS 'Pin and broadcast are reserved for the live chair/office seat in the announcement org (0070).';


--
-- Name: guard_audit_insert(); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.guard_audit_insert() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
declare
  v_uid uuid := auth.uid();
begin
  -- Service role and the signed-email/definer path have no JWT. They are the
  -- trusted writers (the email route is already authorised by a signed token).
  if v_uid is null then
    return new;
  end if;

  if new.actor_id is null then
    new.actor_id := v_uid;
  elsif new.actor_id <> v_uid then
    raise exception 'An audit row must be attributed to the signed-in actor'
      using errcode = '42501';
  end if;

  if coalesce(btrim(new.action), '') = '' then
    raise exception 'An audit action is required' using errcode = '22023';
  end if;

  if new.org_id is null then
    -- Force the row into the actor's active org; a member with no resolvable
    -- active org falls back to the default org. The platform super-admin keeps
    -- the org-less row that 0054 defined.
    new.org_id := coalesce(
      app.active_org_id(),
      case
        when app.has_role('super_admin') then null
        else app.default_org_id()
      end
    );
  end if;

  if new.org_id is not null then
    if not (app.has_role('super_admin') or app.is_org_member(new.org_id)) then
      raise exception 'An audit row must belong to the actor''s organisation'
        using errcode = '42501';
    end if;
  elsif not app.has_role('super_admin') then
    raise exception 'Only the platform super-admin may append an org-less audit row'
      using errcode = '42501';
  end if;

  return new;
end;
$$;


--
-- Name: FUNCTION guard_audit_insert(); Type: COMMENT; Schema: app; Owner: -
--

COMMENT ON FUNCTION app.guard_audit_insert() IS 'BEFORE INSERT guard: actor_id is auth.uid(), org_id is an org the actor belongs to, an org-less row is platform-only.';


--
-- Name: guard_audit_org(); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.guard_audit_org() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
begin
  if new.org_id is distinct from old.org_id then
    raise exception 'audit_log.org_id is immutable'
      using errcode = '42501';
  end if;
  return new;
end;
$$;


--
-- Name: guard_chat_channel_member_update(); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.guard_chat_channel_member_update() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
begin
  -- The service role / migration / seed path has no JWT and is trusted.
  if auth.uid() is null then
    return new;
  end if;

  if new.id is distinct from old.id
     or new.channel_id is distinct from old.channel_id
     or new.user_id is distinct from old.user_id
     or new.org_id is distinct from old.org_id
     or new.created_at is distinct from old.created_at then
    raise exception 'A channel membership''s identity is immutable'
      using errcode = '42501';
  end if;

  if old.user_id = auth.uid()
     and not app.can_manage_chat_channel(old.channel_id)
     and new.role is distinct from old.role then
    raise exception 'Only a channel manager may change a role'
      using errcode = '42501';
  end if;

  return new;
end;
$$;


--
-- Name: guard_chat_channel_update(); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.guard_chat_channel_update() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
begin
  -- The service role / migration / seed path has no JWT and is trusted.
  if auth.uid() is null then
    return new;
  end if;

  if (new.team_id is distinct from old.team_id or new.kind is distinct from old.kind)
     and not app.has_role('super_admin') then
    raise exception 'A channel''s team and kind are immutable'
      using errcode = '42501';
  end if;

  return new;
end;
$$;


--
-- Name: guard_chat_dm_key(); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.guard_chat_dm_key() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
begin
  if tg_op = 'INSERT' then
    new.dm_key := null;
    return new;
  end if;

  new.dm_key := app.chat_dm_key(new.id);
  return new;
end;
$$;


--
-- Name: guard_chat_message_update(); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.guard_chat_message_update() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
begin
  -- The service role / migration / seed path has no JWT and is trusted.
  if auth.uid() is null then
    return new;
  end if;

  if new.id is distinct from old.id
     or new.channel_id is distinct from old.channel_id
     or new.sender_id is distinct from old.sender_id
     or new.org_id is distinct from old.org_id
     or new.parent_id is distinct from old.parent_id
     or new.created_at is distinct from old.created_at
     or new.kind is distinct from old.kind then
    raise exception 'A message''s identity, channel and kind are immutable'
      using errcode = '42501';
  end if;

  if old.deleted_at is not null and new.deleted_at is null then
    raise exception 'A deleted message cannot be restored'
      using errcode = '42501';
  end if;

  -- A stats-only update (reply_count/last_reply_at) is the reply trigger's own
  -- write; content and deletion stamps are untouched.
  if new.body is not distinct from old.body
     and new.subject is not distinct from old.subject
     and new.importance is not distinct from old.importance
     and new.edited_at is not distinct from old.edited_at
     and new.deleted_at is not distinct from old.deleted_at then
    return new;
  end if;

  if auth.uid() is not null and old.sender_id = auth.uid() then
    if not app.can_manage_chat_channel(old.channel_id) then
      -- The author may edit the body/subject/importance and stamp edited_at;
      -- removing the message is a separate (manager) operation.
      if new.deleted_at is distinct from old.deleted_at then
        raise exception 'Use the delete action to remove a message'
          using errcode = '42501';
      end if;
    end if;
  elsif auth.uid() is not null and app.can_manage_chat_channel(old.channel_id) then
    -- A manager may only soft-delete; an edit stays the author's.
    if new.body is distinct from old.body
       or new.subject is distinct from old.subject
       or new.importance is distinct from old.importance
       or new.edited_at is distinct from old.edited_at then
      raise exception 'A channel manager may remove a message but not rewrite it'
        using errcode = '42501';
    end if;
  end if;

  return new;
end;
$$;


--
-- Name: guard_claim_columns(); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.guard_claim_columns() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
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


--
-- Name: FUNCTION guard_claim_columns(); Type: COMMENT; Schema: app; Owner: -
--

COMMENT ON FUNCTION app.guard_claim_columns() IS 'BEFORE UPDATE claim guard. Reviewer checks use the office/chair seat in the claim org (0054); 0055 adds the proxy-raiser advance block.';


--
-- Name: guard_compute_job_update(); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.guard_compute_job_update() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
begin
  if auth.uid() is null then
    return new;
  end if;

  if not app.has_any(array['resources_manager', 'super_admin']) then
    if new.runner_account is distinct from old.runner_account
       or new.pueue_task_id is distinct from old.pueue_task_id
       or new.dispatch_error is distinct from old.dispatch_error
       or new.assigned_manager is distinct from old.assigned_manager
       or new.scheduled_start is distinct from old.scheduled_start
       or new.scheduled_end is distinct from old.scheduled_end then
      raise exception 'Only a resources manager may change scheduling fields'
        using errcode = '42501';
    end if;
    if new.status <> 'cancelled' then
      raise exception 'A submitter may only cancel their own job'
        using errcode = '42501';
    end if;
  end if;

  return new;
end;
$$;


--
-- Name: guard_hall_booking_meeting_link(); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.guard_hall_booking_meeting_link() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
declare
  v_live_meeting uuid;
begin
  if new.status is not distinct from old.status then
    return new;
  end if;

  if old.status not in ('requested', 'confirmed') then
    return new;
  end if;

  select m.id
    into v_live_meeting
    from public.meetings m
    where m.room_booking_id = new.id
      and m.status = 'scheduled'
    limit 1;

  if v_live_meeting is null then
    return new;
  end if;

  if new.status = 'cancelled' then
    -- Cancelling the hold would free a room a scheduled meeting still claims.
    -- Cancel the meeting first (app.cancel_meeting does both atomically).
    raise exception 'This hold backs a scheduled meeting; cancel the meeting instead'
      using errcode = '23P01';
  end if;

  if new.status = 'rejected' then
    -- Rejection is a legitimate decision, but the meeting must stop claiming a
    -- room it no longer has. It stays scheduled, keeps the link so the page can
    -- say "room withdrawn", and becomes venue-to-confirm.
    update public.meetings
       set room_id = null
     where id = v_live_meeting
       and status = 'scheduled';
  end if;

  return new;
end;
$$;


--
-- Name: FUNCTION guard_hall_booking_meeting_link(); Type: COMMENT; Schema: app; Owner: -
--

COMMENT ON FUNCTION app.guard_hall_booking_meeting_link() IS 'BEFORE UPDATE guard: a live meeting keeps its room hold; rejecting the hold clears the meeting''s room claim.';


--
-- Name: guard_hall_booking_room_block(); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.guard_hall_booking_room_block() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
begin
  if new.status in ('requested', 'confirmed') then
    if exists (
      select 1
      from public.room_blocks rb
      where rb.room_id = new.room_id
        and tstzrange(rb.starts_at, rb.ends_at, '[)') && tstzrange(new.starts_at, new.ends_at, '[)')
    ) then
      raise exception 'The room is blocked during the requested window'
        using errcode = '23P01';
    end if;
  end if;
  return new;
end;
$$;


--
-- Name: guard_last_super_admin(); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.guard_last_super_admin() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
declare
  v_remaining int;
begin
  if tg_op = 'DELETE' then
    if old.role_key <> 'super_admin' then
      return old;
    end if;
  else
    if old.role_key <> 'super_admin' then
      return new;
    end if;
    -- still a live super_admin grant: no guard needed
    if new.role_key = 'super_admin'
       and (new.expires_at is null or new.expires_at > now()) then
      return new;
    end if;
  end if;

  select count(*) into v_remaining
  from public.user_roles ur
  where ur.role_key = 'super_admin'
    and ur.id <> old.id
    and (ur.expires_at is null or ur.expires_at > now());

  if v_remaining = 0 then
    raise exception 'The last active super_admin cannot be demoted or removed'
      using errcode = '42501';
  end if;

  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end;
$$;


--
-- Name: guard_leave_content_change(); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.guard_leave_content_change() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
begin
  if coalesce(current_setting('app.leave_rpc', true), '') = 'on' then
    return new;
  end if;

  if old.status in ('advisor_review', 'chair_review')
     and (
       new.starts_on is distinct from old.starts_on
       or new.ends_on is distinct from old.ends_on
       or new.total_days is distinct from old.total_days
       or new.office_exempt_weekends is distinct from old.office_exempt_weekends
       or new.exempt_days is distinct from old.exempt_days
     )
     and not exists (
       select 1 from public.leave_approvals a where a.request_id = old.id
     ) then
    -- No decision has been signed yet, so the correction is harmless.
    return new;
  end if;

  if old.status in ('advisor_review', 'chair_review')
     and (
       new.starts_on is distinct from old.starts_on
       or new.ends_on is distinct from old.ends_on
       or new.total_days is distinct from old.total_days
       or new.office_exempt_weekends is distinct from old.office_exempt_weekends
       or new.exempt_days is distinct from old.exempt_days
     ) then
    raise exception 'A signed leave request cannot change dates, days or exemption without reopening the chain'
      using errcode = '42501';
  end if;

  return new;
end;
$$;


--
-- Name: guard_leave_request_insert(); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.guard_leave_request_insert() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    return new;
  end if;

  if v_uid = new.applicant_id
     and not (
       app.has_role('super_admin')
       or app.is_org_office(new.org_id)
       or app.is_org_chair(new.org_id)
     ) then
    new.office_exempt_weekends := false;
    new.exempt_days := 0;
    new.medical_officer_verified := false;
    -- `sanctioning_authority` is derived by the submit action from the leave
    -- type; it is frozen on update but not rewritten here, or medical leave
    -- routed to the Dean would be silently changed to the chair.
  end if;

  return new;
end;
$$;


--
-- Name: FUNCTION guard_leave_request_insert(); Type: COMMENT; Schema: app; Owner: -
--

COMMENT ON FUNCTION app.guard_leave_request_insert() IS 'A self-raised leave cannot pre-set office exemptions unless the caller holds the live seat in the request org (0070).';


--
-- Name: guard_leave_request_update(); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.guard_leave_request_update() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
declare
  v_uid uuid := auth.uid();
  v_rpc boolean := coalesce(current_setting('app.leave_rpc', true), '') = 'on';
  v_office_raise_back boolean := false;
  v_is_privileged boolean := false;
  v_expected public.leave_decision;
begin
  -- Service-role writes that do not use the RPC may not move the workflow
  -- either. Field-level maintenance (a null reason cleanup) stays possible.
  if v_uid is null and not v_rpc then
    if new.status is distinct from old.status
       or new.current_stage is distinct from old.current_stage
       or new.attempt is distinct from old.attempt
       or new.submitted_at is distinct from old.submitted_at
       or new.decided_at is distinct from old.decided_at
       or new.cancelled_at is distinct from old.cancelled_at then
      raise exception 'Leave workflow transitions must use the leave RPCs'
        using errcode = '42501';
    end if;
    return new;
  end if;

  v_is_privileged := v_rpc
    or app.has_role('super_admin')
    or app.has_org_role_for(old.org_id, 'office', v_uid)
    or app.has_org_role_for(old.org_id, 'chair', v_uid);

  if old.status in ('completed', 'rejected', 'withdrawn', 'cancelled') then
    if new.status <> old.status then
      raise exception 'Closed leave requests cannot change status' using errcode = '42501';
    end if;
  end if;

  -- A seat-only office holder is a lawful raiser-back (P2-16). The old check
  -- read the legacy global role and refused the live seat.
  v_office_raise_back :=
    old.status = 'approved'
    and new.status = 'returned'
    and (
      app.has_role('super_admin')
      or app.has_org_role_for(old.org_id, 'office', v_uid)
    );

  if old.status in ('approved', 'active', 'completed', 'rejected', 'withdrawn', 'cancelled')
     and new.status in ('draft', 'submitted', 'advisor_review', 'chair_review', 'returned')
     and not v_office_raise_back then
    raise exception 'Leave requests cannot return to pending or draft states once decided'
      using errcode = '42501';
  end if;

  -- No workflow transition outside the RPCs.
  if not v_rpc
     and (
       new.status is distinct from old.status
       or new.current_stage is distinct from old.current_stage
       or new.attempt is distinct from old.attempt
       or new.submitted_at is distinct from old.submitted_at
       or new.decided_at is distinct from old.decided_at
       or new.cancelled_at is distinct from old.cancelled_at
     ) then
    raise exception 'Leave workflow transitions must use the leave RPCs'
      using errcode = '42501';
  end if;

  -- A decided request must carry its decision row. The RPC inserts the row
  -- before this UPDATE, so the check is satisfiable only inside that
  -- transaction (P1-5).
  if new.status is distinct from old.status
     and new.status in ('approved', 'rejected', 'returned') then
    v_expected := case new.status
      when 'approved' then 'approve'::public.leave_decision
      when 'rejected' then 'reject'::public.leave_decision
      else 'return'::public.leave_decision
    end;

    if not exists (
      select 1
      from public.leave_approvals a
      where a.request_id = new.id
        and a.decision = v_expected
        and a.attempt = new.attempt
        and a.stage in (old.current_stage, new.current_stage)
    ) then
      raise exception 'A leave decision must record a signed approval row'
        using errcode = '42501';
    end if;
  end if;

  if not v_rpc and v_uid = old.applicant_id and not v_is_privileged then
    if new.office_exempt_weekends is distinct from old.office_exempt_weekends
       or new.exempt_days is distinct from old.exempt_days
       or new.sanctioning_authority is distinct from old.sanctioning_authority
       or new.medical_officer_verified is distinct from old.medical_officer_verified
       or new.raised_by is distinct from old.raised_by
       or new.on_behalf_of is distinct from old.on_behalf_of then
      raise exception 'Only the office may change exemption, authority or verification fields'
        using errcode = '42501';
    end if;
  end if;

  -- A single-stage chain may close at stage 1, but only by its own authority.
  if old.status = 'advisor_review' and new.status = 'approved' and not v_rpc then
    if app.leave_authority_route(old.applicant_id) = 'project_lead' then
      if not app.has_role('super_admin') and not app.can_approve_leave(old.id) then
        raise exception 'Only the project PI may close a project member''s leave'
          using errcode = '42501';
      end if;
    elsif not (app.has_role('super_admin') or app.has_org_role_for(old.org_id, 'chair', v_uid)) then
      raise exception 'Stage 1 approvers cannot directly mark a request approved'
        using errcode = '42501';
    end if;
  end if;

  -- RPCs validate the terms they are allowed to change; the old applicant /
  -- approver term locks still apply to every direct (non-RPC) write.
  if not v_rpc and v_uid <> old.applicant_id and not app.has_role('super_admin') then
    if new.applicant_id <> old.applicant_id
       or new.raised_by <> old.raised_by
       or new.on_behalf_of <> old.on_behalf_of
       or new.starts_on <> old.starts_on
       or new.ends_on <> old.ends_on
       or new.half_day_start <> old.half_day_start
       or new.half_day_end <> old.half_day_end
       or new.leave_type <> old.leave_type
       or new.reason <> old.reason then
      raise exception 'Approvers cannot alter the applicant''s leave request terms'
        using errcode = '42501';
    end if;
  end if;

  return new;
end;
$$;


--
-- Name: guard_office_request_status(); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.guard_office_request_status() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
begin
  if old.status in ('fulfilled', 'rejected', 'cancelled')
     and new.status <> old.status then
    raise exception 'A closed office request cannot be re-opened'
      using errcode = '42501';
  end if;

  -- `approved` is a decision, but it may still be marked fulfilled later.
  if old.status = 'approved'
     and new.status not in ('approved', 'fulfilled', 'cancelled') then
    raise exception 'An approved office request can only move to fulfilled or cancelled'
      using errcode = '42501';
  end if;

  if new.status in ('approved', 'fulfilled', 'rejected')
     and old.status not in ('open', 'under_review', 'approved') then
    raise exception 'Only an open request can be decided'
      using errcode = '42501';
  end if;

  -- A decision always carries both a decider and a time.
  if new.status in ('approved', 'fulfilled', 'rejected') and new.decided_at is null then
    new.decided_at := now();
  end if;
  if new.status in ('open', 'under_review') then
    new.decided_by := null;
    new.decided_at := null;
  end if;

  return new;
end;
$$;


--
-- Name: guard_onboarding_columns(); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.guard_onboarding_columns() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    return new;
  end if;

  if new.ref is distinct from old.ref
     or new.institute_email is distinct from old.institute_email
     or new.role_key is distinct from old.role_key
     or new.org_id is distinct from old.org_id
     or new.guide_id is distinct from old.guide_id
     or new.co_guide_id is distinct from old.co_guide_id
     or new.ta_guide_id is distinct from old.ta_guide_id
     or new.email_otp_hash is distinct from old.email_otp_hash
     or new.email_otp_expires_at is distinct from old.email_otp_expires_at
     or new.email_otp_attempts is distinct from old.email_otp_attempts
     or new.email_verified_at is distinct from old.email_verified_at
     or new.guide_token is distinct from old.guide_token
     or new.guide_token_expires_at is distinct from old.guide_token_expires_at
     or new.guide_approved_at is distinct from old.guide_approved_at
     or new.guide_note is distinct from old.guide_note
     or new.created_user_id is distinct from old.created_user_id
     or new.created_at is distinct from old.created_at then
    raise exception 'Only the onboarding action may change the identity, routing or verification fields of an application'
      using errcode = '42501';
  end if;

  if new.status is distinct from old.status then
    if not (
      (old.status = 'draft'
        and new.status in ('email_verification', 'withdrawn', 'expired'))
      or (old.status = 'email_verification'
        and new.status in ('guide_pending', 'office_review', 'rejected', 'withdrawn', 'expired'))
      or (old.status = 'guide_pending'
        and new.status in ('office_review', 'rejected', 'withdrawn', 'expired'))
      or (old.status = 'office_review'
        and new.status in ('approved', 'rejected', 'withdrawn', 'expired'))
    ) then
      raise exception 'The application cannot move from % to %', old.status, new.status
        using errcode = '42501';
    end if;

    if new.status in ('approved', 'rejected', 'withdrawn', 'expired')
       and old.status = 'office_review'
       and old.approval_claim_at is not null
       and old.approval_claim_at > now() - interval '15 minutes' then
      raise exception 'Another staff member is approving this application'
        using errcode = '40001';
    end if;
  end if;

  if new.office_decision is distinct from old.office_decision then
    if not (
      (new.status = 'approved' and new.office_decision = 'approved')
      or (new.status = 'rejected' and new.office_decision = 'rejected')
    ) then
      raise exception 'An office decision must match a final application status'
        using errcode = '42501';
    end if;
  end if;

  if old.status = 'office_review'
     and new.status = 'approved'
     and new.created_user_id is null then
    raise exception 'An application can only be approved through the approval action, which creates the account'
      using errcode = '42501';
  end if;

  return new;
end;
$$;


--
-- Name: FUNCTION guard_onboarding_columns(); Type: COMMENT; Schema: app; Owner: -
--

COMMENT ON FUNCTION app.guard_onboarding_columns() IS 'BEFORE UPDATE guard for onboarding_applications: documented forward transitions only, identity/verification columns (including the guide token and its expiry) frozen, no approval without an account, no decision against a live approval lease. Service-role writes are unrestricted.';


--
-- Name: guard_org_id(); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.guard_org_id() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
begin
  if auth.uid() is null then
    return new;
  end if;

  if new.org_id is distinct from old.org_id
     and not app.has_role('super_admin')
  then
    raise exception 'org_id is immutable; only the platform super-admin may move a row'
      using errcode = '42501';
  end if;

  return new;
end;
$$;


--
-- Name: FUNCTION guard_org_id(); Type: COMMENT; Schema: app; Owner: -
--

COMMENT ON FUNCTION app.guard_org_id() IS 'BEFORE UPDATE guard: org_id is immutable except for the platform super-admin.';


--
-- Name: guard_profile_columns(); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.guard_profile_columns() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    return new;
  end if;

  if v_uid = old.id then
    if not (app.has_role('super_admin') or app.is_org_chair(old.org_id)) then
      if new.status <> old.status
         or new.email <> old.email
         or new.roll_number is distinct from old.roll_number
         or new.joined_on is distinct from old.joined_on
         or new.funding_source is distinct from old.funding_source
         or new.consent_at is distinct from old.consent_at
         or new.group_id is distinct from old.group_id
         or new.affiliation is distinct from old.affiliation
         or new.ta_guide_id is distinct from old.ta_guide_id
         or new.group_admin is distinct from old.group_admin
         or new.employee_id is distinct from old.employee_id
         or new.linux_username is distinct from old.linux_username
         or new.compute_tier is distinct from old.compute_tier then
        raise exception 'Only the office or an administrator may change these profile fields'
          using errcode = '42501';
      end if;
    end if;
  else
    -- A chair may moderate an account (status, title, department) but not read
    -- or rewrite another person's bank, phone, address or identity data.
    if not app.has_role('super_admin') then
      if new.bank_account_enc is distinct from old.bank_account_enc
         or new.bank_ifsc_enc is distinct from old.bank_ifsc_enc
         or new.phone_enc is distinct from old.phone_enc
         or new.address_enc is distinct from old.address_enc
         or new.emergency_contact_enc is distinct from old.emergency_contact_enc
         or new.date_of_birth is distinct from old.date_of_birth
         or new.blood_group is distinct from old.blood_group
         or new.orcid is distinct from old.orcid then
        raise exception 'Only the owner or a super admin may change personal data'
          using errcode = '42501';
      end if;
    end if;
  end if;

  return new;
end;
$$;


--
-- Name: FUNCTION guard_profile_columns(); Type: COMMENT; Schema: app; Owner: -
--

COMMENT ON FUNCTION app.guard_profile_columns() IS 'Self-service profile fields are frozen unless the caller holds the live chair seat in the profile org (0070).';


--
-- Name: guard_profile_status(); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.guard_profile_status() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
declare
  v_remaining int;
begin
  -- Only the active -> not-active transition can strand the centre without an
  -- administrator. Any other edit is irrelevant here.
  if old.status <> 'active' or new.status = 'active' then
    return new;
  end if;

  if not exists (
    select 1 from public.user_roles ur
    where ur.user_id = new.id and ur.role_key = 'super_admin'
  ) then
    return new;
  end if;

  select count(*) into v_remaining
  from public.user_roles ur
  join public.profiles p on p.id = ur.user_id
  where ur.role_key = 'super_admin'
    and p.status = 'active'
    and p.id <> new.id
    and (ur.expires_at is null or ur.expires_at > now());

  if v_remaining = 0 then
    raise exception 'The last active super_admin cannot be suspended'
      using errcode = '42501';
  end if;

  return new;
end;
$$;


--
-- Name: guard_resource_request_status(); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.guard_resource_request_status() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
begin
  if old.status in ('approved', 'rejected')
     and new.status not in (old.status, 'cancelled') then
    raise exception 'A decided resource request cannot be re-opened'
      using errcode = '42501';
  end if;
  return new;
end;
$$;


--
-- Name: guard_room_block_overlap(); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.guard_room_block_overlap() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
begin
  if exists (
    select 1
    from public.hall_bookings b
    where b.room_id = new.room_id
      and b.status in ('requested', 'confirmed')
      and tstzrange(b.starts_at, b.ends_at, '[)')
          && tstzrange(new.starts_at, new.ends_at, '[)')
  ) then
    raise exception 'A booking already occupies this room for that window'
      using errcode = '23P01';
  end if;

  if exists (
    select 1
    from public.meetings m
    where m.room_id = new.room_id
      and m.status = 'scheduled'
      and tstzrange(m.starts_at, m.ends_at, '[)')
          && tstzrange(new.starts_at, new.ends_at, '[)')
  ) then
    raise exception 'A meeting already occupies this room for that window'
      using errcode = '23P01';
  end if;

  return new;
end;
$$;


--
-- Name: guard_ta_duty_update(); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.guard_ta_duty_update() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
begin
  if auth.uid() is null or app.can_manage_ta() then
    return new;
  end if;

  if exists (
    select 1
    from public.ta_incharge_assignments a
    where a.id = old.incharge_id
      and a.holder_id = auth.uid()
  ) then
    if new.scholar_id is distinct from old.scholar_id
       or new.guide_id is distinct from old.guide_id
       or new.incharge_id is distinct from old.incharge_id
       or new.duty_type is distinct from old.duty_type
       or new.title is distinct from old.title
       or new.event_id is distinct from old.event_id
       or new.starts_on is distinct from old.starts_on
       or new.ends_on is distinct from old.ends_on
       or new.hours is distinct from old.hours then
      raise exception 'The TA incharge may only record a sign-off'
        using errcode = '42501';
    end if;
  end if;

  return new;
end;
$$;


--
-- Name: guard_ta_duty_write(); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.guard_ta_duty_write() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
declare
  v_weeks numeric;
  v_rate numeric;
  v_other numeric;
begin
  if new.status in ('proposed', 'approved') then
    if exists (
      select 1
      from public.ta_duties d
      where d.scholar_id = new.scholar_id
        and d.id <> new.id
        and d.status in ('proposed', 'approved')
        and daterange(d.starts_on, d.ends_on, '[]') && daterange(new.starts_on, new.ends_on, '[]')
    ) then
      raise exception 'This scholar already holds an overlapping TA duty for those dates.'
        using errcode = '23505';
    end if;

    v_weeks := greatest(1, ceil((new.ends_on - new.starts_on + 1) / 7.0));
    v_rate := new.hours / v_weeks;

    select coalesce(sum(d.hours / greatest(1, ceil((d.ends_on - d.starts_on + 1) / 7.0))), 0)
      into v_other
    from public.ta_duties d
    where d.scholar_id = new.scholar_id
      and d.id <> new.id
      and d.status in ('proposed', 'approved')
      and daterange(d.starts_on, d.ends_on, '[]') && daterange(new.starts_on, new.ends_on, '[]');

    if v_other + v_rate > 40 then
      raise exception 'This allocation would exceed the 40-hour weekly TA load for the scholar.'
        using errcode = '23514';
    end if;
  end if;

  if new.status = 'approved' then
    if new.approved_by is null then
      raise exception 'A TA duty approval must name the approving incharge.'
        using errcode = '42501';
    end if;

    if new.approved_by = new.scholar_id then
      raise exception 'A scholar cannot approve their own TA duty.' using errcode = '42501';
    end if;

    if not exists (
      select 1
      from public.ta_incharge_assignments a
      where a.id = new.incharge_id
        and a.holder_id = new.approved_by
        and a.starts_on <= current_date
        and (a.ends_on is null or a.ends_on >= current_date)
    ) and not app.has_role('super_admin') then
      raise exception 'Only the live TA incharge may approve this duty.' using errcode = '42501';
    end if;
  end if;

  if new.guide_id is not null then
    if not exists (
      select 1
      from public.user_roles ur
      where ur.user_id = new.guide_id
        and ur.role_key in ('prof', 'chair')
        and (ur.expires_at is null or ur.expires_at > now())
    ) and not exists (
      select 1
      from public.advisor_assignments aa
      where aa.student_id = new.scholar_id
        and aa.advisor_id = new.guide_id
        and aa.status = 'accepted'
        and aa.effective_from <= current_date
        and (aa.effective_to is null or aa.effective_to >= current_date)
    ) then
      raise exception 'The guide on a TA duty must be a professor or an accepted guide of the scholar.'
        using errcode = '42501';
    end if;
  end if;

  return new;
end;
$$;


--
-- Name: guard_ta_incharge_insert(); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.guard_ta_incharge_insert() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
begin
  if not exists (
    select 1
    from public.user_roles ur
    where ur.user_id = new.holder_id
      and ur.role_key in ('prof', 'chair')
      and (ur.expires_at is null or ur.expires_at > now())
  ) then
    raise exception 'The TA incharge must hold a professor or chair role.'
      using errcode = '42501';
  end if;

  perform pg_advisory_xact_lock(hashtext('ta_incharge'));

  -- Allow this close inside the same transaction as the replacement seat; the
  -- defer trigger would otherwise undo it and the unique live index would
  -- reject the insert.
  perform set_config('app.ta_close', 'on', true);

  -- Close only the live row of this org. Without the org filter a handover in
  -- org B would end CQST's incharge.
  update public.ta_incharge_assignments a
     set ends_on = greatest(a.starts_on, new.starts_on - 1)
   where a.id <> new.id
     and a.org_id = new.org_id
     and a.ends_on is null
     and a.starts_on <= new.starts_on;

  return new;
end;
$$;


--
-- Name: guard_workspace_task_columns(); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.guard_workspace_task_columns() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
begin
  if auth.uid() is null then
    return new;
  end if;

  if not (
       app.has_role('super_admin')
       or app.is_org_office(new.org_id)
       or app.is_org_chair(new.org_id)
     )
     and new.created_by is distinct from old.created_by then
    raise exception 'Task ownership cannot be changed' using errcode = '42501';
  end if;

  return new;
end;
$$;


--
-- Name: FUNCTION guard_workspace_task_columns(); Type: COMMENT; Schema: app; Owner: -
--

COMMENT ON FUNCTION app.guard_workspace_task_columns() IS 'Task ownership is frozen unless the caller holds the live office/chair seat in the task org (0070).';


--
-- Name: has_active_student_access(uuid); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.has_active_student_access(p_user uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
  select case
    when p_user is null then false

    -- Every role outside the course-based set keeps the pre-0049 behaviour,
    -- except a tenure-bound role whose recorded appointment has ended.
    when exists (
      select 1
      from public.user_roles ur
      where ur.user_id = p_user
        and ur.role_key in (
          'super_admin', 'chair', 'prof', 'resources_manager', 'office',
          'phd', 'iphd', 'joint_phd', 'mtech', 'mtech_coursework',
          'postdoc', 'project_staff'
        )
        and (ur.expires_at is null or ur.expires_at > now())
    ) then (
      exists (
        select 1
        from public.user_roles ur
        where ur.user_id = p_user
          and ur.role_key in (
            'super_admin', 'chair', 'prof', 'resources_manager', 'office',
            'phd', 'iphd', 'joint_phd', 'mtech', 'mtech_coursework'
          )
          and (ur.expires_at is null or ur.expires_at > now())
      )
      or not exists (
        select 1
        from public.profiles p
        where p.id = p_user
          and p.tenure_end is not null
          and p.tenure_end < current_date
      )
    )

    -- B.Tech / M.Sc: a live MTP (or M.Sc project) or a live internship.
    when exists (
      select 1
      from public.user_roles ur
      where ur.user_id = p_user
        and ur.role_key in ('btech', 'msc')
        and (ur.expires_at is null or ur.expires_at > now())
    ) then (
      exists (
        select 1
        from public.mtp_students m
        where m.student_id = p_user
          and m.status = 'active'
          and m.starts_on <= current_date
          and m.ends_on >= current_date
      )
      or exists (
        select 1
        from public.internships i
        where i.person_id = p_user
          and i.status = 'active'
          and i.starts_on <= current_date
          and (i.ends_on is null or i.ends_on >= current_date)
      )
    )

    -- An intern exists only for the internship. The date check is the expiry:
    -- nothing is deleted when it ends.
    when exists (
      select 1
      from public.user_roles ur
      where ur.user_id = p_user
        and ur.role_key = 'intern'
        and (ur.expires_at is null or ur.expires_at > now())
    ) then exists (
      select 1
      from public.internships i
      where i.person_id = p_user
        and i.status = 'active'
        and i.starts_on <= current_date
        and (i.ends_on is null or i.ends_on >= current_date)
    )

    -- Course role expired or revoked and nothing replaced it: no access. A
    -- person with no grant at all is left to the profile-status gate, so a
    -- newly created account awaiting its first role is not locked out.
    when exists (
      select 1 from public.user_roles ur where ur.user_id = p_user
    ) then false

    else true
  end;
$$;


--
-- Name: FUNCTION has_active_student_access(p_user uuid); Type: COMMENT; Schema: app; Owner: -
--

COMMENT ON FUNCTION app.has_active_student_access(p_user uuid) IS 'Portal boundary: btech/msc need a live MTP or internship, an intern needs a live internship, and a postdoc/project_staff with a recorded past tenure_end loses access unless another live programme/staff role keeps it. Mirrors resolveStudentAccess() in src/lib/access.ts.';


--
-- Name: has_any(text[]); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.has_any(p_roles text[]) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
  select app.can_access_portal()
     and coalesce(app.roles(auth.uid()) && p_roles, false);
$$;


--
-- Name: has_any_for(uuid, text[]); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.has_any_for(p_user uuid, p_roles text[]) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
  select app.is_member_for(p_user)
     and coalesce(app.roles(p_user) && p_roles, false);
$$;


--
-- Name: has_org_role(uuid, text); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.has_org_role(p_org uuid, p_role text) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
  select p_org is not null
     and p_role in ('office', 'chair')
     and exists (
       select 1
       from public.org_memberships m
       where m.org_id = p_org
         and m.user_id = auth.uid()
         and m.status = 'active'
         and m.effective_from <= current_date
         and (m.effective_to is null or m.effective_to >= current_date)
     )
     and exists (
       select 1
       from public.org_role_seats s
       where s.org_id = p_org
         and s.role_key = p_role
         and s.holder_id = auth.uid()
         and s.starts_on <= current_date
         and (s.ends_on is null or s.ends_on > current_date)
     );
$$;


--
-- Name: FUNCTION has_org_role(p_org uuid, p_role text); Type: COMMENT; Schema: app; Owner: -
--

COMMENT ON FUNCTION app.has_org_role(p_org uuid, p_role text) IS 'True when the caller holds a live office/chair seat in the org.';


--
-- Name: has_org_role_for(uuid, text, uuid); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.has_org_role_for(p_org uuid, p_role text, p_user uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
  select p_user is not null and p_org is not null and (
    exists (
      select 1
      from public.org_role_seats s
      where s.org_id = p_org
        and s.role_key = p_role
        and s.holder_id = p_user
        and s.starts_on <= current_date
        and (s.ends_on is null or s.ends_on > current_date)
    )
    or (
      not exists (
        select 1
        from public.org_role_seats s
        where s.org_id = p_org
          and s.role_key = p_role
          and s.starts_on <= current_date
          and (s.ends_on is null or s.ends_on > current_date)
      )
      and exists (
        select 1
        from public.org_memberships m
        where m.user_id = p_user
          and m.org_id = p_org
          and m.status = 'active'
          and m.effective_from <= current_date
          and (m.effective_to is null or m.effective_to >= current_date)
      )
      and p_role = any (app.roles(p_user))
    )
  );
$$;


--
-- Name: FUNCTION has_org_role_for(p_org uuid, p_role text, p_user uuid); Type: COMMENT; Schema: app; Owner: -
--

COMMENT ON FUNCTION app.has_org_role_for(p_org uuid, p_role text, p_user uuid) IS 'Live seat wins; legacy global role only while the org has no seat for that role.';


--
-- Name: has_primary_guide(uuid); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.has_primary_guide(p_student uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
  select coalesce(p_student, auth.uid()) is not null and exists (
    select 1
    from public.advisor_assignments aa
    where aa.student_id = coalesce(p_student, auth.uid())
      and aa.status = 'accepted'
      and aa.is_primary
      and aa.effective_from <= current_date
      and (aa.effective_to is null or aa.effective_to >= current_date)
  );
$$;


--
-- Name: FUNCTION has_primary_guide(p_student uuid); Type: COMMENT; Schema: app; Owner: -
--

COMMENT ON FUNCTION app.has_primary_guide(p_student uuid) IS 'True when the scholar has an accepted primary guide in force today.';


--
-- Name: has_role(text); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.has_role(p_role text) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
  select app.can_access_portal()
     and coalesce(p_role = any (app.roles(auth.uid())), false);
$$;


--
-- Name: has_role_for(uuid, text); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.has_role_for(p_user uuid, p_role text) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
  select app.is_member_for(p_user)
     and coalesce(p_role = any (app.roles(p_user)), false);
$$;


--
-- Name: FUNCTION has_role_for(p_user uuid, p_role text); Type: COMMENT; Schema: app; Owner: -
--

COMMENT ON FUNCTION app.has_role_for(p_user uuid, p_role text) IS 'Live-role check for an explicit actor, mirroring app.has_role().';


--
-- Name: is_advisor_delegate_for(uuid); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.is_advisor_delegate_for(p_student uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
  select app.can_access_portal() and exists (
    select 1
    from public.advisor_assignments aa
    join public.leave_delegations d
      on d.delegator_id = aa.advisor_id
    where aa.student_id = p_student
      and aa.effective_from <= current_date
      and (aa.effective_to is null or aa.effective_to >= current_date)
      and d.delegate_id = auth.uid()
      and d.revoked_at is null
      and d.starts_on <= current_date
      and (d.ends_on is null or d.ends_on >= current_date)
      and (d.scope = '{}'::jsonb or d.scope->>'advisor_group' = p_student::text)
  );
$$;


--
-- Name: is_advisor_delegate_of(uuid, uuid); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.is_advisor_delegate_of(p_student uuid, p_actor uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
  select app.is_member_for(p_actor) and exists (
    select 1
    from public.advisor_assignments aa
    join public.leave_delegations d
      on d.delegator_id = aa.advisor_id
    where aa.student_id = p_student
      and aa.status = 'accepted'
      and aa.effective_from <= current_date
      and (aa.effective_to is null or aa.effective_to >= current_date)
      and d.delegate_id = p_actor
      and d.revoked_at is null
      and d.starts_on <= current_date
      and (d.ends_on is null or d.ends_on >= current_date)
      and (d.scope = '{}'::jsonb or d.scope ->> 'advisor_group' = p_student::text)
  );
$$;


--
-- Name: is_advisor_of(uuid); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.is_advisor_of(p_student uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
  select app.is_primary_guide_of(p_student);
$$;


--
-- Name: is_advisor_viewer_of(uuid); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.is_advisor_viewer_of(p_student uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
  select app.can_access_portal() and exists (
    select 1
    from public.advisor_assignments aa
    where aa.student_id = p_student
      and aa.advisor_id = auth.uid()
      and aa.status = 'accepted'
      and aa.effective_from <= current_date
      and (aa.effective_to is null or aa.effective_to >= current_date)
  );
$$;


--
-- Name: FUNCTION is_advisor_viewer_of(p_student uuid); Type: COMMENT; Schema: app; Owner: -
--

COMMENT ON FUNCTION app.is_advisor_viewer_of(p_student uuid) IS 'Read-only: the caller is any accepted guide or Co-guide of the scholar.';


--
-- Name: is_chair_delegate(); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.is_chair_delegate() RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
  select app.is_member() and exists (
    select 1
    from public.leave_delegations d
    where d.delegate_id = auth.uid()
      and d.revoked_at is null
      and d.starts_on <= current_date
      and (d.ends_on is null or d.ends_on >= current_date)
      and (
        exists (
          select 1
          from public.user_roles ur
          where ur.user_id = d.delegator_id
            and ur.role_key = 'chair'
            and (ur.expires_at is null or ur.expires_at > now())
        )
        or exists (
          select 1
          from public.org_role_seats s
          where s.holder_id = d.delegator_id
            and s.role_key = 'chair'
            and s.org_id = app.active_org_id()
            and s.starts_on <= current_date
            and (s.ends_on is null or s.ends_on > current_date)
        )
      )
  );
$$;


--
-- Name: FUNCTION is_chair_delegate(); Type: COMMENT; Schema: app; Owner: -
--

COMMENT ON FUNCTION app.is_chair_delegate() IS 'True when the caller is an active delegate of the global chair or of a live chair seat in the active org.';


--
-- Name: is_chair_delegate_for(uuid); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.is_chair_delegate_for(p_actor uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
  select app.is_member_for(p_actor) and exists (
    select 1
    from public.leave_delegations d
    join public.user_roles ur
      on ur.user_id = d.delegator_id
     and ur.role_key = 'chair'
     and (ur.expires_at is null or ur.expires_at > now())
    where d.delegate_id = p_actor
      and d.revoked_at is null
      and d.starts_on <= current_date
      and (d.ends_on is null or d.ends_on >= current_date)
      and d.scope = '{}'::jsonb
  );
$$;


--
-- Name: FUNCTION is_chair_delegate_for(p_actor uuid); Type: COMMENT; Schema: app; Owner: -
--

COMMENT ON FUNCTION app.is_chair_delegate_for(p_actor uuid) IS 'Unscoped, live chair delegation held by an explicit actor.';


--
-- Name: is_committee_member(uuid); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.is_committee_member(p_committee uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
    AS $$
  select exists (
    select 1
    from public.scholar_committee_members m
    where m.committee_id = p_committee
      and m.user_id = auth.uid()
  );
$$;


--
-- Name: is_delegate_for(uuid); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.is_delegate_for(p_user uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
  select exists (
    select 1
    from public.leave_delegations d
    where d.delegator_id = p_user
      and d.delegate_id = auth.uid()
      and d.revoked_at is null
      and d.starts_on <= current_date
      and (d.ends_on is null or d.ends_on >= current_date)
  );
$$;


--
-- Name: is_frozen(text, uuid); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.is_frozen(p_module text, p_user uuid DEFAULT NULL::uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
  with target as (
    select
      coalesce(p_user, auth.uid()) as uid,
      coalesce(
        (
          select p.org_id
          from public.profiles p
          where p.id = coalesce(p_user, auth.uid())
        ),
        app.active_org_id(),
        app.default_org_id()
      ) as org_id
  )
  select exists (
    select 1
    from public.freeze_windows w
    cross join target t
    where w.module = p_module
      and w.active
      and w.starts_at <= now()
      and (w.frozen_at is not null or now() >= coalesce(w.grace_until, w.ends_at))
      and (w.org_id is null or w.org_id = t.org_id)
      and (
        w.scope_type = 'org'
        or (w.scope_type = 'individual' and w.scope_id = t.uid)
        or (
          w.scope_type = 'group'
          and exists (
            select 1
            from public.profiles p
            where p.id = t.uid
              and p.group_id = w.scope_id
          )
        )
      )
  );
$$;


--
-- Name: FUNCTION is_frozen(p_module text, p_user uuid); Type: COMMENT; Schema: app; Owner: -
--

COMMENT ON FUNCTION app.is_frozen(p_module text, p_user uuid) IS 'A module is frozen for a person once an active window for that person''s own org has passed its grace period or was frozen explicitly.';


--
-- Name: is_member(); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.is_member() RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
  select exists (
    select 1
    from public.profiles p
    where p.id = auth.uid()
      and p.status = 'active'
  )
  and app.has_active_student_access(auth.uid());
$$;


--
-- Name: FUNCTION is_member(); Type: COMMENT; Schema: app; Owner: -
--

COMMENT ON FUNCTION app.is_member() IS 'An active profile that also passes the course-based student access boundary.';


--
-- Name: is_member_for(uuid); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.is_member_for(p_user uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
  select p_user is not null and exists (
    select 1
    from public.profiles p
    where p.id = p_user
      and p.status = 'active'
  );
$$;


--
-- Name: FUNCTION is_member_for(p_user uuid); Type: COMMENT; Schema: app; Owner: -
--

COMMENT ON FUNCTION app.is_member_for(p_user uuid) IS 'Active profile check for an explicit actor (email path, service role).';


--
-- Name: is_org_chair(uuid); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.is_org_chair(p_org uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
  select app.has_org_role(p_org, 'chair')
      or (
        not exists (
          select 1
          from public.org_role_seats s
          where s.org_id = p_org
            and s.role_key = 'chair'
            and s.starts_on <= current_date
            and (s.ends_on is null or s.ends_on > current_date)
        )
        and app.is_member()
        and app.has_role('chair')
        and (
          exists (
            select 1
            from public.org_memberships m
            where m.org_id = p_org
              and m.user_id = auth.uid()
              and m.is_primary
              and m.status = 'active'
              and m.effective_from <= current_date
              and (m.effective_to is null or m.effective_to >= current_date)
          )
          or (
            not exists (
              select 1
              from public.org_memberships m2
              where m2.user_id = auth.uid()
            )
            and p_org = app.active_org_id()
          )
        )
      );
$$;


--
-- Name: FUNCTION is_org_chair(p_org uuid); Type: COMMENT; Schema: app; Owner: -
--

COMMENT ON FUNCTION app.is_org_chair(p_org uuid) IS 'True for a live chair seat holder, or (transitionally, only when no seat exists and only in the primary/home org) a global chair role.';


--
-- Name: is_org_member(uuid); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.is_org_member(p_org uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
  select p_org is not null
     and auth.uid() is not null
     and (
       exists (
         select 1
         from public.org_memberships m
         where m.org_id = p_org
           and m.user_id = auth.uid()
           and m.status in ('active', 'alumni')
           and m.effective_from <= current_date
           and (m.effective_to is null or m.effective_to >= current_date)
       )
       or (
         -- Only a person with no membership rows at all gets the legacy
         -- fallback. A removed person (inactive rows) does not.
         not exists (
           select 1
           from public.org_memberships m2
           where m2.user_id = auth.uid()
         )
         and not exists (
           select 1
           from public.user_roles ur
           where ur.user_id = auth.uid()
             and ur.role_key = 'super_admin'
             and (ur.expires_at is null or ur.expires_at > now())
         )
         and (
           p_org = (select p.org_id from public.profiles p where p.id = auth.uid())
           or p_org = app.default_org_id()
         )
       )
     );
$$;


--
-- Name: FUNCTION is_org_member(p_org uuid); Type: COMMENT; Schema: app; Owner: -
--

COMMENT ON FUNCTION app.is_org_member(p_org uuid) IS 'True when the caller is an active/alumni member of the org, with a legacy fallback only for people with no membership rows.';


--
-- Name: is_org_office(uuid); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.is_org_office(p_org uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
  select app.has_org_role(p_org, 'office')
      or (
        not exists (
          select 1
          from public.org_role_seats s
          where s.org_id = p_org
            and s.role_key = 'office'
            and s.starts_on <= current_date
            and (s.ends_on is null or s.ends_on > current_date)
        )
        and app.is_member()
        and app.has_role('office')
        and (
          exists (
            select 1
            from public.org_memberships m
            where m.org_id = p_org
              and m.user_id = auth.uid()
              and m.is_primary
              and m.status = 'active'
              and m.effective_from <= current_date
              and (m.effective_to is null or m.effective_to >= current_date)
          )
          or (
            -- A legacy person with no membership rows at all keeps the bridge
            -- in their active/home org, exactly as 0045 defined it.
            not exists (
              select 1
              from public.org_memberships m2
              where m2.user_id = auth.uid()
            )
            and p_org = app.active_org_id()
          )
        )
      );
$$;


--
-- Name: FUNCTION is_org_office(p_org uuid); Type: COMMENT; Schema: app; Owner: -
--

COMMENT ON FUNCTION app.is_org_office(p_org uuid) IS 'True for a live office seat holder, or (transitionally, only when no seat exists and only in the primary/home org) a global office role.';


--
-- Name: is_primary_guide_of(uuid); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.is_primary_guide_of(p_student uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
  select app.can_access_portal() and exists (
    select 1
    from public.advisor_assignments aa
    where aa.student_id = p_student
      and aa.advisor_id = auth.uid()
      and aa.status = 'accepted'
      and aa.is_primary
      and aa.effective_from <= current_date
      and (aa.effective_to is null or aa.effective_to >= current_date)
  );
$$;


--
-- Name: is_primary_guide_of_for(uuid, uuid); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.is_primary_guide_of_for(p_student uuid, p_actor uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
  select app.is_member_for(p_actor) and exists (
    select 1
    from public.advisor_assignments aa
    where aa.student_id = p_student
      and aa.advisor_id = p_actor
      and aa.status = 'accepted'
      and aa.is_primary
      and aa.effective_from <= current_date
      and (aa.effective_to is null or aa.effective_to >= current_date)
  );
$$;


--
-- Name: is_project_lead(uuid); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.is_project_lead(p_project uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
  select app.can_access_portal() and exists (
    select 1
    from public.projects p
    where p.id = p_project
      and (
        p.pi_id = auth.uid()
        or exists (
          select 1
          from public.project_members pm
          where pm.project_id = p_project
            and pm.user_id = auth.uid()
            and pm.status = 'active'
            and pm.member_role in ('pi', 'co_pi')
        )
      )
  );
$$;


--
-- Name: is_project_lead_for(uuid); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.is_project_lead_for(p_user uuid DEFAULT NULL::uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
  select app.can_access_portal() and exists (
    select 1
    from public.projects p
    where p.status = 'active'
      and app.project_lead_of_project(p.id) = coalesce(p_user, auth.uid())
  );
$$;


--
-- Name: FUNCTION is_project_lead_for(p_user uuid); Type: COMMENT; Schema: app; Owner: -
--

COMMENT ON FUNCTION app.is_project_lead_for(p_user uuid) IS 'True when the user is the PI (or the sole Co-PI) of an active project.';


--
-- Name: is_project_lead_of(uuid, uuid); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.is_project_lead_of(p_lead uuid, p_member uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
  select p_lead is not null
    and p_member is not null
    and p_lead <> p_member
    and exists (
      select 1
      from public.projects p
      join public.project_members pm
        on pm.project_id = p.id
       and pm.user_id = p_member
       and pm.status = 'active'
      where p.status = 'active'
        and app.project_lead_of_project(p.id) = p_lead
    );
$$;


--
-- Name: FUNCTION is_project_lead_of(p_lead uuid, p_member uuid); Type: COMMENT; Schema: app; Owner: -
--

COMMENT ON FUNCTION app.is_project_lead_of(p_lead uuid, p_member uuid) IS 'True when p_lead is the resolved PI/Co-PI of an active project p_member belongs to.';


--
-- Name: is_project_staff_member(uuid); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.is_project_staff_member(p_user uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
  select p_user is not null
    and exists (
      select 1
      from public.user_roles ur
      where ur.user_id = p_user
        and ur.role_key = 'project_staff'
        and (ur.expires_at is null or ur.expires_at > now())
    )
    and not exists (
      select 1
      from public.user_roles ur
      where ur.user_id = p_user
        and ur.role_key in (
          'phd', 'iphd', 'joint_phd', 'mtech', 'mtech_coursework', 'postdoc'
        )
        and (ur.expires_at is null or ur.expires_at > now())
    );
$$;


--
-- Name: FUNCTION is_project_staff_member(p_user uuid); Type: COMMENT; Schema: app; Owner: -
--

COMMENT ON FUNCTION app.is_project_staff_member(p_user uuid) IS 'True when the user holds project_staff and no department-scholar role.';


--
-- Name: is_ta_incharge(uuid); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.is_ta_incharge(p_user uuid DEFAULT NULL::uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
  select coalesce(
    (
      select true
      from public.ta_incharge_assignments t
      where t.holder_id = coalesce(p_user, auth.uid())
        and t.org_id = coalesce(
          (
            select p.org_id
            from public.profiles p
            where p.id = coalesce(p_user, auth.uid())
          ),
          app.active_org_id(),
          app.default_org_id()
        )
        and t.starts_on <= current_date
        and (t.ends_on is null or t.ends_on >= current_date)
      limit 1
    ),
    false
  );
$$;


--
-- Name: FUNCTION is_ta_incharge(p_user uuid); Type: COMMENT; Schema: app; Owner: -
--

COMMENT ON FUNCTION app.is_ta_incharge(p_user uuid) IS 'True when the user holds the live TA incharge assignment of their own org (the subject''s home org, with the active org as fallback).';


--
-- Name: ist_end_of_day(date); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.ist_end_of_day(p_date date) RETURNS timestamp with time zone
    LANGUAGE sql IMMUTABLE
    AS $$
  select (p_date::timestamp + time '23:59:59') at time zone 'Asia/Kolkata';
$$;


--
-- Name: FUNCTION ist_end_of_day(p_date date); Type: COMMENT; Schema: app; Owner: -
--

COMMENT ON FUNCTION app.ist_end_of_day(p_date date) IS 'The last instant of an IST calendar day, used for freeze windows.';


--
-- Name: ist_start_of_day(date); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.ist_start_of_day(p_date date) RETURNS timestamp with time zone
    LANGUAGE sql IMMUTABLE
    AS $$
  select p_date::timestamp at time zone 'Asia/Kolkata';
$$;


--
-- Name: leave_authority_route(uuid); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.leave_authority_route(p_applicant uuid) RETURNS text
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
  select case
    when p_applicant is null then 'faculty'
    when exists (
      select 1
      from public.user_roles ur
      where ur.user_id = p_applicant
        and ur.role_key in ('prof', 'office')
        and (ur.expires_at is null or ur.expires_at > now())
    ) then 'faculty'
    when exists (
      select 1
      from public.user_roles ur
      where ur.user_id = p_applicant
        and ur.role_key in (
          'phd', 'iphd', 'joint_phd', 'mtech', 'mtech_coursework', 'postdoc'
        )
        and (ur.expires_at is null or ur.expires_at > now())
    ) then 'guide_chair'
    when exists (
      select 1
      from public.user_roles ur
      where ur.user_id = p_applicant
        and ur.role_key = 'project_staff'
        and (ur.expires_at is null or ur.expires_at > now())
    ) then 'project_lead'
    else 'faculty'
  end;
$$;


--
-- Name: FUNCTION leave_authority_route(p_applicant uuid); Type: COMMENT; Schema: app; Owner: -
--

COMMENT ON FUNCTION app.leave_authority_route(p_applicant uuid) IS 'faculty = office->chair, guide_chair = primary guide->chair, project_lead = PI only.';


--
-- Name: leave_balance_bucket(public.leave_status); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.leave_balance_bucket(p_status public.leave_status) RETURNS text
    LANGUAGE sql IMMUTABLE
    AS $$
  select case
    when p_status in ('submitted', 'advisor_review', 'chair_review') then 'pending'
    when p_status in ('approved', 'active', 'completed') then 'used'
    else 'none'
  end;
$$;


--
-- Name: leave_request_digest(uuid); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.leave_request_digest(p_request uuid) RETURNS text
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
  select encode(
    digest(
      concat_ws('|',
        'leave-v2',
        r.id::text,
        r.leave_type,
        to_char(r.starts_on, 'YYYY-MM-DD'),
        to_char(r.ends_on, 'YYYY-MM-DD'),
        r.half_day_start::text,
        r.half_day_end::text,
        r.total_days::text,
        r.reason,
        coalesce(r.office_exempt_weekends, false)::text,
        coalesce(r.exempt_days, 0)::text
      ),
      'sha256'
    ),
    'hex'
  )
  from public.leave_requests r
  where r.id = p_request;
$$;


--
-- Name: FUNCTION leave_request_digest(p_request uuid); Type: COMMENT; Schema: app; Owner: -
--

COMMENT ON FUNCTION app.leave_request_digest(p_request uuid) IS 'SHA-256 over type, dates, half-days, days, reason and exemption.';


--
-- Name: meeting_is_scheduled(uuid); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.meeting_is_scheduled(p_meeting uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
    AS $$
  select exists (
    select 1 from public.meetings m
    where m.id = p_meeting and m.status = 'scheduled'
  );
$$;


--
-- Name: my_email(); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.my_email() RETURNS text
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
  select p.email::text from public.profiles p where p.id = auth.uid();
$$;


--
-- Name: my_org_ids(); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.my_org_ids() RETURNS uuid[]
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
  select case
    when auth.uid() is null then '{}'::uuid[]

    when exists (
      select 1 from public.org_memberships m where m.user_id = auth.uid()
    ) then coalesce(
      (
        select array_agg(distinct m.org_id)
        from public.org_memberships m
        where m.user_id = auth.uid()
          and m.status = 'active'
          and m.effective_from <= current_date
          and (m.effective_to is null or m.effective_to >= current_date)
      ),
      '{}'::uuid[]
    )

    when exists (
      select 1
      from public.user_roles ur
      where ur.user_id = auth.uid()
        and ur.role_key = 'super_admin'
        and (ur.expires_at is null or ur.expires_at > now())
    ) then '{}'::uuid[]

    else coalesce(
      (
        select array[p.org_id]
        from public.profiles p
        where p.id = auth.uid() and p.org_id is not null
      ),
      case
        when app.default_org_id() is not null then array[app.default_org_id()]
        else '{}'::uuid[]
      end
    )
  end;
$$;


--
-- Name: FUNCTION my_org_ids(); Type: COMMENT; Schema: app; Owner: -
--

COMMENT ON FUNCTION app.my_org_ids() IS 'Active org memberships for the caller. Empty for a platform super_admin.';


--
-- Name: next_ref(text, integer); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.next_ref(p_prefix text, p_year integer) RETURNS text
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
declare
  v_next int;
begin
  perform pg_advisory_xact_lock(hashtext(p_prefix || ':' || p_year::text));

  insert into public.ref_counters (prefix, year, last_value)
  values (p_prefix, p_year, 1)
  on conflict (prefix, year) do update
    set last_value = public.ref_counters.last_value + 1
  returning last_value into v_next;

  return format('%s/%s/%s', p_prefix, p_year, lpad(v_next::text, 4, '0'));
end;
$$;


--
-- Name: notification_for_role_change(); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.notification_for_role_change() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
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


--
-- Name: notification_for_seat_change(); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.notification_for_seat_change() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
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


--
-- Name: notify_security_event(uuid, uuid, text, text, text, text, text, uuid); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.notify_security_event(p_user_id uuid, p_org_id uuid, p_event_key text, p_title text, p_body text, p_deep_link text, p_record_type text, p_record_id uuid) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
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


--
-- Name: FUNCTION notify_security_event(p_user_id uuid, p_org_id uuid, p_event_key text, p_title text, p_body text, p_deep_link text, p_record_type text, p_record_id uuid); Type: COMMENT; Schema: app; Owner: -
--

COMMENT ON FUNCTION app.notify_security_event(p_user_id uuid, p_org_id uuid, p_event_key text, p_title text, p_body text, p_deep_link text, p_record_type text, p_record_id uuid) IS 'Insert one security notification for a person. Trigger helper; not callable directly.';


--
-- Name: org_chair_email(uuid); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.org_chair_email(p_org uuid) RETURNS public.citext
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
  select o.chair_email from public.org_units o where o.id = p_org;
$$;


--
-- Name: FUNCTION org_chair_email(p_org uuid); Type: COMMENT; Schema: app; Owner: -
--

COMMENT ON FUNCTION app.org_chair_email(p_org uuid) IS 'Configured chair mailbox for the org, or NULL. Never a personal email address.';


--
-- Name: org_office_email(uuid); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.org_office_email(p_org uuid) RETURNS public.citext
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
  select o.office_email from public.org_units o where o.id = p_org;
$$;


--
-- Name: FUNCTION org_office_email(p_org uuid); Type: COMMENT; Schema: app; Owner: -
--

COMMENT ON FUNCTION app.org_office_email(p_org uuid) IS 'Configured office mailbox for the org, or NULL. Never a personal email address.';


--
-- Name: platform_break_glass_active(); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.platform_break_glass_active() RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
  with latest_start as (
    select
      a.created_at,
      coalesce((a.after ->> 'minutes')::int, 0) as minutes
    from public.audit_log a
    where a.actor_id = auth.uid()
      and a.action = 'platform.break_glass.start'
    order by a.created_at desc, a.id desc
    limit 1
  ),
  latest_end as (
    select a.created_at
    from public.audit_log a
    where a.actor_id = auth.uid()
      and a.action = 'platform.break_glass.end'
    order by a.created_at desc, a.id desc
    limit 1
  )
  select exists (
    select 1
    from latest_start s
    where s.minutes > 0
      and now() < s.created_at + make_interval(mins => s.minutes)
      and not exists (
        select 1
        from latest_end e
        where e.created_at >= s.created_at
      )
  );
$$;


--
-- Name: FUNCTION platform_break_glass_active(); Type: COMMENT; Schema: app; Owner: -
--

COMMENT ON FUNCTION app.platform_break_glass_active() IS 'True while the caller has an unexpired platform break-glass grant that has not been ended early. The grant is identified by action and actor, so it works whether the audit guard stamped an org or left the row platform-wide.';


--
-- Name: primary_role_for(uuid); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.primary_role_for(p_user uuid) RETURNS text
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
  select ur.role_key
  from public.user_roles ur
  join public.roles r on r.key = ur.role_key
  where ur.user_id = p_user
    and (ur.expires_at is null or ur.expires_at > now())
  order by r.rank desc, ur.role_key
  limit 1;
$$;


--
-- Name: project_lead_for(uuid); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.project_lead_for(p_member uuid) RETURNS uuid
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
  select s.lead
  from (
    select app.project_lead_of_project(p.id) as lead,
           p.starts_on,
           p.created_at
    from public.projects p
    where p.status = 'active'
      and (
        p.pi_id = p_member
        or exists (
          select 1
          from public.project_members pm
          where pm.project_id = p.id
            and pm.user_id = p_member
            and pm.status = 'active'
        )
      )
  ) s
  where s.lead is not null
  order by s.starts_on nulls last, s.created_at
  limit 1;
$$;


--
-- Name: FUNCTION project_lead_for(p_member uuid); Type: COMMENT; Schema: app; Owner: -
--

COMMENT ON FUNCTION app.project_lead_for(p_member uuid) IS 'The live project lead (PI, else Co-PI when there is no PI) for a member.';


--
-- Name: project_lead_of_project(uuid); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.project_lead_of_project(p_project uuid) RETURNS uuid
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
  select case
    when p.pi_id is not null then p.pi_id
    else (
      select pm.user_id
      from public.project_members pm
      where pm.project_id = p.id
        and pm.status = 'active'
        and pm.member_role in ('pi', 'co_pi')
      -- A `pi` member outranks a `co_pi` member.
      order by (pm.member_role = 'pi') desc, pm.created_at
      limit 1
    )
  end
  from public.projects p
  where p.id = p_project
    and p.status = 'active';
$$;


--
-- Name: FUNCTION project_lead_of_project(p_project uuid); Type: COMMENT; Schema: app; Owner: -
--

COMMENT ON FUNCTION app.project_lead_of_project(p_project uuid) IS 'Resolved project lead: the PI, else a live pi/co_pi member when the project has no PI.';


--
-- Name: queue_security_email(uuid, uuid, text, text, text, text); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.queue_security_email(p_user_id uuid, p_org_id uuid, p_event_key text, p_title text, p_body text, p_deep_link text) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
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


--
-- Name: rank(); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.rank() RETURNS integer
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
  select case
    when not app.can_access_portal() then 0
    else coalesce(
      (
        select max(r.rank)
        from public.user_roles ur
        join public.roles r on r.key = ur.role_key
        where ur.user_id = auth.uid()
          and (ur.expires_at is null or ur.expires_at > now())
      ),
      0
    )
  end;
$$;


--
-- Name: report_cycle_open(uuid); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.report_cycle_open(p_scholar uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
  with ctx as (
    select
      p_scholar as scholar_id,
      coalesce(
        (select p.org_id from public.profiles p where p.id = p_scholar),
        app.default_org_id()
      ) as org_id
  ),
  matching as (
    select r.*
    from public.review_cycles r
    cross join ctx
    where r.kind = app.review_kind_for(p_scholar)
      and (r.org_id is null or r.org_id = ctx.org_id)
  ),
  live as (
    select m.*
    from matching m
    where current_date between m.opens_on and coalesce(m.grace_until, m.closes_on)
    order by m.opens_on desc
    limit 1
  ),
  configured as (
    select m.*
    from matching m
    order by m.opens_on desc
    limit 1
  )
  select case
    when p_scholar is null then false
    when not app.is_member() then false
    when app.is_frozen('reports', p_scholar) then false
    when exists (select 1 from live) then (
      select l.frozen_at is null from live l
    )
    when exists (select 1 from configured) then false
    else coalesce(
      (
        select (s.value #>> '{}') = 'open'
        from public.app_settings s
        where s.key = 'reports.window.unconfigured'
      ),
      true
    )
  end;
$$;


--
-- Name: FUNCTION report_cycle_open(p_scholar uuid); Type: COMMENT; Schema: app; Owner: -
--

COMMENT ON FUNCTION app.report_cycle_open(p_scholar uuid) IS 'True while the scholar''s own org DC/APC cycle contains today; the guide''s decision uses the scholar''s calendar.';


--
-- Name: request_org_id(); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.request_org_id() RETURNS uuid
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
declare
  v_headers text;
  v_raw     text;
begin
  v_headers := current_setting('request.headers', true);

  if v_headers is null or btrim(v_headers) = '' then
    return null;
  end if;

  begin
    -- Header names are case-insensitive on the wire; PostgREST keeps the case it
    -- received, so accept the canonical spelling either way.
    v_raw := coalesce(
      btrim(v_headers::jsonb ->> 'x-org-id'),
      btrim(v_headers::jsonb ->> 'X-Org-Id')
    );
  exception when others then
    return null;
  end;

  if v_raw is null or v_raw = '' then
    return null;
  end if;

  begin
    return v_raw::uuid;
  exception when others then
    return null;
  end;
end;
$$;


--
-- Name: FUNCTION request_org_id(); Type: COMMENT; Schema: app; Owner: -
--

COMMENT ON FUNCTION app.request_org_id() IS 'The org the request selected (proxy header x-org-id), or NULL when absent or malformed. A choice only — app.active_org_id() validates membership.';


--
-- Name: require_claim_approval_evidence(); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.require_claim_approval_evidence() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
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


--
-- Name: FUNCTION require_claim_approval_evidence(); Type: COMMENT; Schema: app; Owner: -
--

COMMENT ON FUNCTION app.require_claim_approval_evidence() IS 'Refuses a transition to approved unless claim_approvals holds an approve row at the closing stage.';


--
-- Name: review_kind_for(uuid); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.review_kind_for(p_scholar uuid) RETURNS text
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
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


--
-- Name: FUNCTION review_kind_for(p_scholar uuid); Type: COMMENT; Schema: app; Owner: -
--

COMMENT ON FUNCTION app.review_kind_for(p_scholar uuid) IS 'DC for PhD/iPhD/Joint PhD (doctoral body); APC for M.Tech (R), course-based and other taught degrees.';


--
-- Name: review_window_open(text); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.review_window_open(p_kind text) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
  with ctx as (
    select
      auth.uid() as uid,
      coalesce(
        (select p.org_id from public.profiles p where p.id = auth.uid()),
        app.active_org_id(),
        app.default_org_id()
      ) as org_id
  ),
  matching as (
    select r.*
    from public.review_cycles r
    cross join ctx
    where r.kind = p_kind
      and (r.org_id is null or r.org_id = ctx.org_id)
  ),
  live as (
    select m.*
    from matching m
    where current_date between m.opens_on and coalesce(m.grace_until, m.closes_on)
    order by m.opens_on desc
    limit 1
  ),
  configured as (
    select m.*
    from matching m
    order by m.opens_on desc
    limit 1
  )
  select case
    when p_kind is null or p_kind not in ('dc', 'apc') then false
    when not app.is_member() then false
    when app.is_frozen('reports', auth.uid()) then false
    when exists (select 1 from live) then (
      select l.frozen_at is null from live l
    )
    when exists (select 1 from configured) then false
    else coalesce(
      (
        select (s.value #>> '{}') = 'open'
        from public.app_settings s
        where s.key = 'reports.window.unconfigured'
      ),
      true
    )
  end;
$$;


--
-- Name: FUNCTION review_window_open(p_kind text); Type: COMMENT; Schema: app; Owner: -
--

COMMENT ON FUNCTION app.review_window_open(p_kind text) IS 'True while the caller''s own org DC/APC cycle contains today. A configured cycle that does not contain today is closed.';


--
-- Name: roles(uuid); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.roles(p_user uuid DEFAULT NULL::uuid) RETURNS text[]
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
  select case
    when auth.uid() is not null and not app.can_access_portal() then '{}'::text[]
    else coalesce(
      (
        select array_agg(distinct ur.role_key order by ur.role_key)
        from public.user_roles ur
        join public.profiles p on p.id = ur.user_id
        where ur.user_id = coalesce(p_user, auth.uid())
          and p.status in ('active', 'on_hold', 'alumni')
          and (ur.expires_at is null or ur.expires_at > now())
      ),
      '{}'::text[]
    )
  end;
$$;


--
-- Name: set_approval_signature(); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.set_approval_signature() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
declare
  v_prev text;
begin
  perform pg_advisory_xact_lock(hashtext('leave_approval:' || new.request_id::text));

  if new.request_digest is null then
    new.request_digest := app.leave_request_digest(new.request_id);
  end if;

  select a.signature_hash
    into v_prev
    from public.leave_approvals a
   where a.request_id = new.request_id
   order by a.seq desc
   limit 1;

  new.prev_chain_hash := v_prev;
  new.signature_hash := app.approval_signature_v2(
    new.request_id, new.stage, new.attempt, new.approver_id,
    new.decision, new.comments, new.decided_at, v_prev, new.request_digest
  );
  return new;
end;
$$;


--
-- Name: set_audit_hash(); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.set_audit_hash() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
declare
  v_prev text;
begin
  perform pg_advisory_xact_lock(hashtext('audit_log:chain'));

  select a.hash into v_prev from public.audit_log a order by a.id desc limit 1;

  new.prev_hash := v_prev;
  new.hash := encode(
    digest(
      concat_ws('|',
        coalesce(v_prev, ''),
        coalesce(new.org_id::text, ''),
        coalesce(new.actor_id::text, ''),
        coalesce(new.actor_role, ''),
        new.action,
        new.entity_type,
        coalesce(new.entity_id, ''),
        coalesce(new.before::text, ''),
        coalesce(new.after::text, ''),
        to_char(new.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US')
      ),
      'sha256'
    ),
    'hex'
  );
  return new;
end;
$$;


--
-- Name: FUNCTION set_audit_hash(); Type: COMMENT; Schema: app; Owner: -
--

COMMENT ON FUNCTION app.set_audit_hash() IS 'Hash chain now includes org_id. Rows written before 0050 remain valid as chain links; a future verifier must treat org_id as a versioned field.';


--
-- Name: set_bug_report_ref(); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.set_bug_report_ref() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
begin
  if new.ref is null then
    new.ref := app.next_ref('CQST/BUG', extract(year from now())::int);
  end if;
  new.updated_at := now();
  return new;
end;
$$;


--
-- Name: set_claim_ref(); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.set_claim_ref() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
    AS $$
begin
  if new.ref is null then
    new.ref := app.next_ref('CQST/CLM', extract(year from coalesce(new.incurred_on, current_date))::int);
  end if;
  return new;
end;
$$;


--
-- Name: set_email_hash(); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.set_email_hash() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
declare
  v_prev text;
begin
  perform pg_advisory_xact_lock(hashtext('email_messages:chain'));

  select m.hash into v_prev from public.email_messages m order by m.seq desc limit 1;

  new.prev_hash := v_prev;
  new.hash := encode(
    digest(
      concat_ws('|',
        coalesce(v_prev, ''),
        new.message_id,
        new.direction::text,
        coalesce(new.from_email::text, ''),
        array_to_string(new.to_emails, ','),
        array_to_string(new.cc_emails, ','),
        coalesce(new.subject, ''),
        coalesce(new.raw_sha256, encode(digest(coalesce(new.text_body, ''), 'sha256'), 'hex')),
        coalesce(new.linked_entity_type, ''),
        coalesce(new.linked_entity_id::text, ''),
        coalesce(new.classification, ''),
        to_char(new.received_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US')
      ),
      'sha256'
    ),
    'hex'
  );
  return new;
end;
$$;


--
-- Name: set_hall_ref(); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.set_hall_ref() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
    AS $$
begin
  if new.ref is null then
    new.ref := app.next_ref('CQST/HBK', extract(year from new.starts_at)::int);
  end if;
  return new;
end;
$$;


--
-- Name: set_leave_balance_entitlement(); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.set_leave_balance_entitlement() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
    AS $$
begin
  -- A manual override (recorded with a reason and an approver) is authoritative.
  if new.override_reason is null and new.entitled_days = 30 then
    new.entitled_days := app.default_entitlement(new.user_id);
  end if;
  return new;
end;
$$;


--
-- Name: set_leave_ref(); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.set_leave_ref() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
begin
  if new.ref is null then
    new.ref := app.next_ref('CQST/LV', extract(year from coalesce(new.created_at, now()))::int);
  end if;
  return new;
end;
$$;


--
-- Name: set_meeting_ref(); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.set_meeting_ref() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
    AS $$
begin
  if new.ref is null then
    new.ref := app.next_ref('CQST/MTG', extract(year from new.starts_at)::int);
  end if;
  return new;
end;
$$;


--
-- Name: set_office_request_ref(); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.set_office_request_ref() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
begin
  if new.ref is null then
    new.ref := app.next_ref('CQST/REQ', extract(year from now())::int);
  end if;
  new.updated_at := now();
  return new;
end;
$$;


--
-- Name: set_onboarding_ref(); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.set_onboarding_ref() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
begin
  if new.ref is null then
    new.ref := app.next_ref('CQST/APP', extract(year from now())::int);
  end if;
  new.updated_at := now();
  return new;
end;
$$;


--
-- Name: FUNCTION set_onboarding_ref(); Type: COMMENT; Schema: app; Owner: -
--

COMMENT ON FUNCTION app.set_onboarding_ref() IS 'BEFORE INSERT trigger: mints CQST/APP/YYYY/NNNN when ref is null and stamps updated_at.';


--
-- Name: set_updated_at(); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.set_updated_at() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
begin
  new.updated_at := now();
  return new;
end;
$$;


--
-- Name: FUNCTION set_updated_at(); Type: COMMENT; Schema: app; Owner: -
--

COMMENT ON FUNCTION app.set_updated_at() IS 'BEFORE UPDATE trigger: stamps updated_at.';


--
-- Name: sync_claim_total(); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.sync_claim_total() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
    AS $$
declare
  v_claim uuid := coalesce(new.claim_id, old.claim_id);
begin
  update public.claims c
     set total_amount = coalesce((select sum(i.amount) from public.claim_items i where i.claim_id = v_claim), 0)
   where c.id = v_claim;
  return null;
end;
$$;


--
-- Name: sync_leave_balance(); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.sync_leave_balance() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
declare
  v_old_counts boolean := false;
  v_new_counts boolean := false;
  v_old_bucket text := 'none';
  v_new_bucket text := 'none';
  v_year text;
  v_old_org uuid;
  v_new_org uuid;
begin
  -- A legacy request with no org still has to land in a real ledger.
  v_new_org := coalesce(new.org_id, app.default_org_id());

  if tg_op = 'INSERT' then
    select coalesce(lt.counts_against_quota, true)
      into v_new_counts
      from public.leave_types lt
     where lt.key = new.leave_type;

    v_new_bucket := case
      when coalesce(v_new_counts, true) then app.leave_balance_bucket(new.status)
      else 'none'
    end;

    if v_new_bucket = 'none' then
      return new;
    end if;

    v_year := coalesce(new.academic_year, app.academic_year_for(new.starts_on));
    insert into public.leave_balances (org_id, user_id, academic_year)
    values (v_new_org, new.applicant_id, v_year)
    on conflict (org_id, user_id, academic_year) do nothing;

    update public.leave_balances
       set pending_days = pending_days
                          + case when v_new_bucket = 'pending' then new.total_days else 0 end,
           used_days = used_days
                          + case when v_new_bucket = 'used' then new.total_days else 0 end,
           updated_at = now()
     where org_id = v_new_org
       and user_id = new.applicant_id
       and academic_year = v_year;

    return new;
  end if;

  v_old_org := coalesce(old.org_id, app.default_org_id());

  select coalesce(lt.counts_against_quota, true)
    into v_old_counts
    from public.leave_types lt
   where lt.key = old.leave_type;

  select coalesce(lt.counts_against_quota, true)
    into v_new_counts
    from public.leave_types lt
   where lt.key = new.leave_type;

  v_old_bucket := case
    when coalesce(v_old_counts, true) then app.leave_balance_bucket(old.status)
    else 'none'
  end;

  v_new_bucket := case
    when coalesce(v_new_counts, true) then app.leave_balance_bucket(new.status)
    else 'none'
  end;

  if v_old_bucket = v_new_bucket
     and old.total_days = new.total_days
     and old.academic_year is not distinct from new.academic_year
     and old.applicant_id = new.applicant_id
     and old.org_id is not distinct from new.org_id then
    return new;
  end if;

  if v_old_bucket <> 'none' then
    update public.leave_balances
       set pending_days = greatest(
             pending_days - case when v_old_bucket = 'pending' then old.total_days else 0 end,
             0),
           used_days = greatest(
             used_days - case when v_old_bucket = 'used' then old.total_days else 0 end,
             0),
           updated_at = now()
     where org_id = v_old_org
       and user_id = old.applicant_id
       and academic_year = coalesce(old.academic_year, app.academic_year_for(old.starts_on));
  end if;

  if v_new_bucket <> 'none' then
    v_year := coalesce(new.academic_year, app.academic_year_for(new.starts_on));
    insert into public.leave_balances (org_id, user_id, academic_year)
    values (v_new_org, new.applicant_id, v_year)
    on conflict (org_id, user_id, academic_year) do nothing;

    update public.leave_balances
       set pending_days = pending_days
                          + case when v_new_bucket = 'pending' then new.total_days else 0 end,
           used_days = used_days
                          + case when v_new_bucket = 'used' then new.total_days else 0 end,
           updated_at = now()
     where org_id = v_new_org
       and user_id = new.applicant_id
       and academic_year = v_year;
  end if;

  return new;
end;
$$;


--
-- Name: FUNCTION sync_leave_balance(); Type: COMMENT; Schema: app; Owner: -
--

COMMENT ON FUNCTION app.sync_leave_balance() IS 'Maintains the pending/used days of the request''s own org (0072): one ledger per (org, person, academic year).';


--
-- Name: sync_legacy_seat_marker(uuid, text, uuid, uuid, uuid[]); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.sync_legacy_seat_marker(p_org uuid, p_role text, p_holder uuid, p_actor uuid, p_outgoing uuid[] DEFAULT '{}'::uuid[]) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
declare
  v_out uuid;
begin
  if p_org is null or p_holder is null then
    return;
  end if;

  -- The global marker is a single-org bridge. A second org's seat never edits it.
  if p_org is distinct from app.default_org_id() then
    return;
  end if;

  if p_role = 'office' then
    delete from public.user_roles ur
     where ur.role_key = 'office'
       and ur.user_id <> p_holder;

    insert into public.user_roles (user_id, role_key, scope, granted_by)
    values (p_holder, 'office', '{}'::jsonb, p_actor)
    on conflict (user_id, role_key, coalesce(scope, '{}'::jsonb)) do update
      set expires_at = null,
          granted_by = excluded.granted_by,
          granted_at = now();
    return;
  end if;

  if p_role = 'chair' then
    -- 0021 keeps chair and prof mutually exclusive: the marker moves exactly as
    -- the pre-seat implementation moved it.
    delete from public.user_roles ur
     where ur.role_key = 'chair'
       and ur.user_id <> p_holder;

    delete from public.user_roles ur
     where ur.user_id = p_holder
       and ur.role_key = 'prof';

    foreach v_out in array coalesce(p_outgoing, '{}'::uuid[]) loop
      if v_out is distinct from p_holder then
        insert into public.user_roles (user_id, role_key, scope, granted_by)
        values (v_out, 'prof', '{}'::jsonb, p_actor)
        on conflict (user_id, role_key, coalesce(scope, '{}'::jsonb)) do update
          set expires_at = null,
              granted_by = excluded.granted_by,
              granted_at = now();
      end if;
    end loop;

    insert into public.user_roles (user_id, role_key, scope, granted_by)
    values (p_holder, 'chair', '{}'::jsonb, p_actor)
    on conflict (user_id, role_key, coalesce(scope, '{}'::jsonb)) do update
      set expires_at = null,
          granted_by = excluded.granted_by,
          granted_at = now();
    return;
  end if;
end;
$$;


--
-- Name: FUNCTION sync_legacy_seat_marker(p_org uuid, p_role text, p_holder uuid, p_actor uuid, p_outgoing uuid[]); Type: COMMENT; Schema: app; Owner: -
--

COMMENT ON FUNCTION app.sync_legacy_seat_marker(p_org uuid, p_role text, p_holder uuid, p_actor uuid, p_outgoing uuid[]) IS 'Moves the single CQST global office/chair marker with a seat transfer. Never touches accounts, passwords or mailboxes.';


--
-- Name: sync_student_membership_end(); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.sync_student_membership_end() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
declare
  v_person uuid;
  v_live   bigint;
  v_open   boolean;
  v_end    date;
  v_start  date;
begin
  if tg_table_name = 'mtp_students' then
    v_person := new.student_id;
  else
    v_person := new.person_id;
  end if;

  -- Any live non-course role keeps the pre-0049 membership: an assignment is
  -- additive and must never shorten a scholar's or staff member's tenure.
  if exists (
    select 1
    from public.user_roles ur
    where ur.user_id = v_person
      and ur.role_key in (
        'super_admin', 'chair', 'prof', 'resources_manager', 'office',
        'phd', 'iphd', 'joint_phd', 'mtech', 'mtech_coursework',
        'postdoc', 'project_staff'
      )
      and (ur.expires_at is null or ur.expires_at > now())
  ) then
    return new;
  end if;

  select count(*), bool_or(x.ends_on is null), max(x.ends_on), min(x.starts_on)
    into v_live, v_open, v_end, v_start
  from (
    select m.starts_on, m.ends_on
    from public.mtp_students m
    where m.student_id = v_person
      and m.org_id = new.org_id
      and m.status = 'active'
      and m.ends_on >= current_date
    union all
    select i.starts_on, i.ends_on
    from public.internships i
    where i.person_id = v_person
      and i.org_id = new.org_id
      and i.status = 'active'
      and (i.ends_on is null or i.ends_on >= current_date)
  ) x;

  if coalesce(v_live, 0) = 0 then
    v_end := current_date;
  elsif v_open then
    v_end := null;
  end if;

  update public.org_memberships m
     set effective_to = v_end,
         effective_from = least(m.effective_from, coalesce(v_start, m.effective_from))
   where m.user_id = v_person
     and m.org_id = new.org_id
     and m.status = 'active';

  return new;
end;
$$;


--
-- Name: FUNCTION sync_student_membership_end(); Type: COMMENT; Schema: app; Owner: -
--

COMMENT ON FUNCTION app.sync_student_membership_end() IS 'Recomputes an org membership end from every live MTP/internship in the org. A person with a live programme/staff role is left untouched, so an internal internship never shortens a scholar membership. Never deletes an account or a role.';


--
-- Name: update_meeting(uuid, text, text, timestamp with time zone, timestamp with time zone, uuid, text, uuid[]); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.update_meeting(p_meeting_id uuid, p_title text, p_agenda text, p_starts_at timestamp with time zone, p_ends_at timestamp with time zone, p_room_id uuid, p_join_url text, p_invitees uuid[]) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
declare
  v_uid              uuid := auth.uid();
  v_meeting          public.meetings%rowtype;
  v_org              uuid;
  v_hold_org         uuid;
  v_confirmed        boolean;
  v_title            text := btrim(coalesce(p_title, ''));
  v_invitees         uuid[] := coalesce(p_invitees, '{}'::uuid[]);
  v_old_hold         uuid;
  v_old_hold_status  text;
  v_new_hold         uuid;
  v_added            uuid[] := '{}'::uuid[];
  v_removed          uuid[] := '{}'::uuid[];
  v_bad_invitees     int;
begin
  if v_uid is null then
    raise exception 'Not authenticated' using errcode = '28000';
  end if;

  if not app.is_member() then
    raise exception 'Only active members can change a meeting' using errcode = '42501';
  end if;

  select * into v_meeting
    from public.meetings
   where id = p_meeting_id
   for update;

  if not found then
    raise exception 'That meeting could not be found' using errcode = 'P0002';
  end if;

  v_org := coalesce(v_meeting.org_id, app.active_org_id());

  if v_meeting.called_by <> v_uid
     and not (
       app.has_role('super_admin')
       or app.is_org_office(v_org)
       or app.is_org_chair(v_org)
     ) then
    raise exception 'You cannot change this meeting' using errcode = '42501';
  end if;

  if v_meeting.status <> 'scheduled' then
    raise exception 'Only a scheduled meeting can be changed' using errcode = '22023';
  end if;

  if char_length(v_title) < 3 or char_length(v_title) > 200 then
    raise exception 'Give the meeting a title of at least 3 characters' using errcode = '22023';
  end if;

  if p_starts_at is null or p_ends_at is null or p_ends_at <= p_starts_at then
    raise exception 'The end time must be after the start time' using errcode = '22023';
  end if;

  if p_ends_at - p_starts_at > interval '12 hours' then
    raise exception 'A single meeting may run for at most 12 hours' using errcode = '22023';
  end if;

  if p_room_id is not null then
    if not exists (
      select 1
      from public.rooms r
      where r.id = p_room_id
        and r.active
        and (app.has_role('super_admin') or app.is_org_member(r.org_id))
    ) then
      raise exception 'That room is not available' using errcode = '22023';
    end if;
  end if;

  -- The guest list is a set. Rejecting an unknown id here keeps a typo from
  -- writing a dangling RSVP row; the action already gives a sentence for this.
  v_invitees := array(
    select distinct x
    from unnest(v_invitees) as x
    where x is not null
      and x <> v_meeting.called_by
  );

  select count(*)
    into v_bad_invitees
    from unnest(v_invitees) as x
   where not exists (
     select 1 from public.profiles p where p.id = x and p.status = 'active'
   );

  if v_bad_invitees > 0 then
    raise exception 'One or more invitees are no longer active members'
      using errcode = '22023';
  end if;

  if array_length(v_invitees, 1) > 200 then
    raise exception 'Invite at most 200 people' using errcode = '22023';
  end if;

  -- A hold on a room is confirmed by the seat in that room's org; otherwise the
  -- meeting's own org seat decides.
  v_hold_org := coalesce(
    (select r.org_id from public.rooms r where r.id = p_room_id),
    v_org
  );
  v_confirmed :=
       app.has_role('super_admin')
    or app.is_org_office(v_hold_org)
    or app.is_org_chair(v_hold_org);
  v_old_hold := v_meeting.room_booking_id;

  if v_old_hold is not null then
    select b.status into v_old_hold_status
      from public.hall_bookings b
     where b.id = v_old_hold
     for update;
  end if;

  if p_room_id is null then
    if v_old_hold is not null then
      -- Clear the claim first: the 0059 guard refuses to release a hold that a
      -- scheduled meeting still points at.
      update public.meetings
         set room_booking_id = null
       where id = v_meeting.id;

      update public.hall_bookings
         set status = 'cancelled'
       where id = v_old_hold
         and status in ('requested', 'confirmed');
    end if;

    v_new_hold := null;
  elsif v_old_hold is not null
        and v_old_hold_status in ('requested', 'confirmed')
        and v_meeting.room_id = p_room_id then
    -- Same room: keep the same hold and its status (and therefore its decision).
    update public.hall_bookings
       set starts_at = p_starts_at,
           ends_at   = p_ends_at,
           title     = v_title
     where id = v_old_hold;

    v_new_hold := v_old_hold;
  else
    if v_old_hold is not null then
      update public.meetings
         set room_booking_id = null
       where id = v_meeting.id;

      update public.hall_bookings
         set status = 'cancelled'
       where id = v_old_hold
         and status in ('requested', 'confirmed');
    end if;

    insert into public.hall_bookings (
      org_id,
      room_id,
      requested_by,
      title,
      purpose,
      starts_at,
      ends_at,
      status,
      decided_by,
      decided_at
    )
    values (
      coalesce(v_meeting.org_id, app.active_org_id(), app.default_org_id()),
      p_room_id,
      v_meeting.called_by,
      v_title,
      'Meeting',
      p_starts_at,
      p_ends_at,
      case when v_confirmed then 'confirmed' else 'requested' end,
      case when v_confirmed then v_uid else null end,
      case when v_confirmed then now() else null end
    )
    returning id into v_new_hold;
  end if;

  update public.meetings
     set title           = v_title,
         agenda          = nullif(btrim(coalesce(p_agenda, '')), ''),
         starts_at       = p_starts_at,
         ends_at         = p_ends_at,
         room_id         = p_room_id,
         join_url        = nullif(btrim(coalesce(p_join_url, '')), ''),
         room_booking_id = v_new_hold,
         updated_at      = now()
   where id = v_meeting.id;

  -- Invitee diff. Unchanged guests keep their RSVP; removed guests lose the
  -- row; new guests get a fresh pending invitation.
  select coalesce(array_agg(mi.user_id), '{}'::uuid[])
    into v_removed
    from public.meeting_invitees mi
   where mi.meeting_id = v_meeting.id
     and not (mi.user_id = any (v_invitees));

  select coalesce(array_agg(x), '{}'::uuid[])
    into v_added
    from unnest(v_invitees) as x
   where not exists (
     select 1
       from public.meeting_invitees mi
      where mi.meeting_id = v_meeting.id
        and mi.user_id = x
   );

  if array_length(v_removed, 1) > 0 then
    delete from public.meeting_invitees
     where meeting_id = v_meeting.id
       and user_id = any (v_removed);
  end if;

  if array_length(v_added, 1) > 0 then
    insert into public.meeting_invitees (meeting_id, user_id)
    select v_meeting.id, x
      from unnest(v_added) as x
    on conflict (meeting_id, user_id) do nothing;
  end if;

  return jsonb_build_object(
    'id', v_meeting.id,
    'ref', v_meeting.ref,
    'room_booking_id', v_new_hold,
    'room_hold_status',
      case
        when v_new_hold is null then null
        when v_new_hold = v_old_hold then v_old_hold_status
        when v_confirmed then 'confirmed'
        else 'requested'
      end,
    'added', to_jsonb(v_added),
    'removed', to_jsonb(v_removed)
  );
end;
$$;


--
-- Name: FUNCTION update_meeting(p_meeting_id uuid, p_title text, p_agenda text, p_starts_at timestamp with time zone, p_ends_at timestamp with time zone, p_room_id uuid, p_join_url text, p_invitees uuid[]); Type: COMMENT; Schema: app; Owner: -
--

COMMENT ON FUNCTION app.update_meeting(p_meeting_id uuid, p_title text, p_agenda text, p_starts_at timestamp with time zone, p_ends_at timestamp with time zone, p_room_id uuid, p_join_url text, p_invitees uuid[]) IS 'Edits a meeting and its holds; the convener branch is personal, office/chair is the live seat in the meeting or room org (0075).';


--
-- Name: user_org_id(uuid); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.user_org_id(p_user uuid) RETURNS uuid
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
  select p.org_id from public.profiles p where p.id = p_user;
$$;


--
-- Name: FUNCTION user_org_id(p_user uuid); Type: COMMENT; Schema: app; Owner: -
--

COMMENT ON FUNCTION app.user_org_id(p_user uuid) IS 'Home org of a person, for policies on tables that carry no org_id of their own (0070). Read-only resolver, never an authority test.';


--
-- Name: validate_leave_submission(uuid); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.validate_leave_submission(p_request uuid) RETURNS void
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
declare
  r public.leave_requests;
  lt public.leave_types;
  v_today date := (now() at time zone 'Asia/Kolkata')::date;
  v_roles text[];
  v_year text;
  v_entitled numeric(6, 2);
  v_used numeric(6, 2) := 0;
  v_pending numeric(6, 2) := 0;
  v_carry numeric(6, 2) := 0;
  v_found boolean := false;
  v_other public.leave_requests;
  v_run_start date;
  v_run_end date;
  v_run_days numeric(8, 2);
  v_prev_start date;
  v_prev_end date;
  v_stretch_cap numeric(5, 2);
  v_type_total numeric(8, 2);
  v_notice int;
  v_exempt boolean;
begin
  select * into r from public.leave_requests where id = p_request;
  if not found then
    raise exception 'That leave request no longer exists.' using errcode = 'P0001';
  end if;

  if r.status not in ('draft', 'returned') then
    raise exception 'Only a draft or a returned request can be submitted.' using errcode = '42501';
  end if;

  select * into lt from public.leave_types where key = r.leave_type;
  if not found or not coalesce(lt.active, true) then
    raise exception 'That leave type is not available.' using errcode = 'P0001';
  end if;

  if not exists (
    select 1 from public.profiles p where p.id = r.applicant_id and p.status = 'active'
  ) then
    raise exception 'The applicant account is not active and cannot submit leave.' using errcode = 'P0001';
  end if;

  v_roles := app.roles(r.applicant_id);

  if lt.applicable_roles is not null
     and not (v_roles && lt.applicable_roles) then
    raise exception 'That leave type is not available to this applicant.' using errcode = 'P0001';
  end if;

  if r.half_day_start or r.half_day_end then
    raise exception 'Half-day leave is no longer offered.' using errcode = 'P0001';
  end if;

  if r.starts_on < v_today then
    raise exception 'Leave cannot start before today.' using errcode = 'P0001';
  end if;

  if not r.prior_sanction_acknowledged then
    raise exception 'The prior-sanction declaration (Clause 1) must be acknowledged.' using errcode = 'P0001';
  end if;

  v_notice := coalesce(lt.advance_notice_days, 0);
  if v_notice > 0
     and r.starts_on < v_today + v_notice
     and not (
       r.emergency_exception
       and char_length(coalesce(r.emergency_reason, '')) >= 10
     ) then
    raise exception 'IIT Mandi Clause 1 requires at least % days'' advance notice. Tick the emergency exception with a reason if urgent.', v_notice
      using errcode = 'P0001';
  end if;

  if lt.max_days_per_instance is not null
     and r.total_days > lt.max_days_per_instance then
    raise exception 'This leave type cannot exceed % days in one request.', lt.max_days_per_instance
      using errcode = 'P0001';
  end if;

  if lt.requires_document
     and not exists (
       select 1 from public.leave_attachments a where a.request_id = r.id
     ) then
    raise exception 'A supporting document is required for this leave type.' using errcode = 'P0001';
  end if;

  -- Once per tenure: maternity and paternity. A rejected/withdrawn request does
  -- not consume the tenure slot.
  if r.leave_type in ('maternity', 'paternity') then
    select exists (
      select 1
      from public.leave_requests o
      where o.applicant_id = r.applicant_id
        and o.leave_type = r.leave_type
        and o.id <> r.id
        and o.status not in ('draft', 'rejected', 'withdrawn', 'cancelled')
    ) into v_exempt;

    if v_exempt then
      raise exception 'This leave type may be taken only once during the tenure.' using errcode = 'P0001';
    end if;
  end if;

  -- Overlap with any live request.
  select o.* into v_other
  from public.leave_requests o
  where o.applicant_id = r.applicant_id
    and o.id <> r.id
    and o.status in ('submitted', 'advisor_review', 'chair_review', 'approved', 'active', 'returned')
    and daterange(o.starts_on, o.ends_on, '[]') && daterange(r.starts_on, r.ends_on, '[]')
  limit 1;

  if found then
    raise exception 'There is already a live leave request (%) for % to %.', coalesce(v_other.ref, v_other.id::text), v_other.starts_on, v_other.ends_on
      using errcode = 'P0001';
  end if;

  -- Clause 11: no clubbing of different types on strictly adjacent days.
  select o.* into v_other
  from public.leave_requests o
  where o.applicant_id = r.applicant_id
    and o.id <> r.id
    and o.leave_type <> r.leave_type
    and o.status in ('submitted', 'advisor_review', 'chair_review', 'approved', 'active', 'returned')
    and (
      o.ends_on + 1 = r.starts_on
      or r.ends_on + 1 = o.starts_on
    )
  limit 1;

  if found then
    raise exception 'Different leave types cannot be clubbed on consecutive days (IIT Mandi Clause 11): adjacent to % (%).', coalesce(v_other.ref, v_other.id::text), v_other.leave_type
      using errcode = 'P0001';
  end if;

  -- Clause 4: a continuous stretch of the same type cannot exceed the cap.
  v_stretch_cap := lt.continuous_stretch_cap;
  if v_stretch_cap is not null then
    v_run_start := r.starts_on;
    v_run_end := r.ends_on;
    v_run_days := r.total_days;

    loop
      v_prev_start := v_run_start;
      v_prev_end := v_run_end;

      select min(least(o.starts_on, v_run_start)),
             max(greatest(o.ends_on, v_run_end))
        into v_run_start, v_run_end
      from public.leave_requests o
      where o.applicant_id = r.applicant_id
        and o.id <> r.id
        and o.leave_type = r.leave_type
        and o.status in ('submitted', 'advisor_review', 'chair_review', 'approved', 'active', 'returned')
        and app.academic_year_for(o.starts_on) = app.academic_year_for(r.starts_on)
        and app.academic_half_for(o.starts_on) = app.academic_half_for(r.starts_on)
        and o.starts_on <= v_run_end + 1
        and o.ends_on >= v_run_start - 1;

      exit when v_run_start is null or (v_run_start = v_prev_start and v_run_end = v_prev_end);

      select r.total_days + coalesce(sum(o.total_days), 0)
        into v_run_days
      from public.leave_requests o
      where o.applicant_id = r.applicant_id
        and o.id <> r.id
        and o.leave_type = r.leave_type
        and o.status in ('submitted', 'advisor_review', 'chair_review', 'approved', 'active', 'returned')
        and app.academic_year_for(o.starts_on) = app.academic_year_for(r.starts_on)
        and app.academic_half_for(o.starts_on) = app.academic_half_for(r.starts_on)
        and o.starts_on <= v_run_end
        and o.ends_on >= v_run_start;

      v_run_start := coalesce(v_run_start, r.starts_on);
      v_run_end := coalesce(v_run_end, r.ends_on);
    end loop;

    if v_run_days > v_stretch_cap then
      raise exception 'A continuous stretch of % cannot exceed % days in a semester (this stretch totals % days).', lt.label, v_stretch_cap, v_run_days
        using errcode = 'P0001';
    end if;
  end if;

  v_year := coalesce(r.academic_year, app.academic_year_for(r.starts_on));

  -- Sub-cap (per academic year, chargeable types only).
  if lt.sub_cap_days is not null then
    select coalesce(sum(o.total_days), 0) into v_type_total
    from public.leave_requests o
    where o.applicant_id = r.applicant_id
      and o.leave_type = r.leave_type
      and o.id <> r.id
      and coalesce(o.academic_year, app.academic_year_for(o.starts_on)) = v_year
      and o.status in ('submitted', 'advisor_review', 'chair_review', 'approved', 'active', 'completed');

    if v_type_total + r.total_days > lt.sub_cap_days then
      raise exception '% is capped at % days in an academic year (already used %).', lt.label, lt.sub_cap_days, v_type_total
        using errcode = 'P0001';
    end if;
  end if;

  -- Quota. `leave_balances` holds pending/used days; a draft/returned request
  -- holds none, so the candidate days are added explicitly.
  if lt.counts_against_quota then
    select b.entitled_days, b.used_days, b.pending_days, b.carry_forward_days
      into v_entitled, v_used, v_pending, v_carry
    from public.leave_balances b
    where b.user_id = r.applicant_id
      and b.academic_year = v_year
      -- 0072: the request's org owns the ledger; select ... into would pick an
      -- arbitrary row when a dual-org member has two.
      and b.org_id = coalesce(r.org_id, app.default_org_id());

    v_found := found;

    if not v_found then
      v_entitled := case when app.is_project_staff_member(r.applicant_id) then 20 else 30 end;
      v_used := 0;
      v_pending := 0;
      v_carry := 0;
    end if;

    if v_used + v_pending + r.total_days > v_entitled + v_carry then
      raise exception 'Leave balance is insufficient: % used + % pending + % requested = % against % days.', v_used, v_pending, r.total_days, v_used + v_pending + r.total_days, v_entitled + v_carry
        using errcode = 'P0001';
    end if;
  end if;

  -- A route that needs a person must have one. `has_primary_guide` requires an
  -- accepted primary assignment (P2-5).
  if app.leave_authority_route(r.applicant_id) = 'guide_chair'
     and not app.has_primary_guide(r.applicant_id) then
    raise exception 'No accepted primary Faculty Advisor is assigned to this scholar. Contact the CQST office.'
      using errcode = 'P0001';
  end if;

  if app.leave_authority_route(r.applicant_id) = 'project_lead'
     and app.project_lead_for(r.applicant_id) is null
     and not app.has_primary_guide(r.applicant_id) then
    raise exception 'No active project PI or primary Faculty Advisor is recorded for this project member. Contact the CQST office.'
      using errcode = 'P0001';
  end if;
end;
$$;


--
-- Name: FUNCTION validate_leave_submission(p_request uuid); Type: COMMENT; Schema: app; Owner: -
--

COMMENT ON FUNCTION app.validate_leave_submission(p_request uuid) IS 'The IIT Mandi leave ordinance (notice, caps, documents, clubbing, stretch, tenure, quota) in Postgres.';


--
-- Name: write_leave_audit(uuid, text, uuid, uuid, jsonb, jsonb, text, text); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.write_leave_audit(p_actor uuid, p_action text, p_request uuid, p_org uuid, p_before jsonb, p_after jsonb, p_ip_hash text DEFAULT NULL::text, p_ua_hash text DEFAULT NULL::text) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
begin
  insert into public.audit_log (
    actor_id, actor_role, action, entity_type, entity_id,
    before, after, org_id, ip_hash, ua_hash
  ) values (
    p_actor,
    app.primary_role_for(p_actor),
    p_action,
    'leave_request',
    p_request::text,
    p_before,
    p_after,
    p_org,
    p_ip_hash,
    p_ua_hash
  );
end;
$$;


--
-- Name: app_transfer_org_seat(uuid, text, uuid, date, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.app_transfer_org_seat(p_org uuid, p_role text, p_holder uuid, p_effective_on date DEFAULT CURRENT_DATE, p_reason text DEFAULT NULL::text) RETURNS uuid
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
declare
  v_uid        uuid := auth.uid();
  v_actor_role text;
  v_seat       public.org_role_seats%rowtype;
  v_new_id     uuid;
  v_before     jsonb;
  v_outgoing   uuid[] := '{}'::uuid[];
begin
  if v_uid is null then
    raise exception 'Not authenticated' using errcode = '28000';
  end if;

  if not app.is_member() then
    raise exception 'Forbidden' using errcode = '42501';
  end if;

  if p_org is null or p_role is null or p_role not in ('office', 'chair') then
    raise exception 'A valid org and office/chair role are required'
      using errcode = '22023';
  end if;

  if p_effective_on is null then
    raise exception 'An effective date is required' using errcode = '22023';
  end if;

  if p_holder is null then
    raise exception 'A holder is required' using errcode = '22023';
  end if;

  if p_role = 'chair' then
    if not (app.has_role('super_admin') or app.is_org_chair(p_org)) then
      raise exception 'Only the chair or a platform super_admin may transfer the chair seat'
        using errcode = '42501';
    end if;
  else
    if not (
      app.has_role('super_admin')
      or app.is_org_office(p_org)
      or app.is_org_chair(p_org)
    ) then
      raise exception 'Only office/chair or a platform super_admin may transfer the office seat'
        using errcode = '42501';
    end if;
  end if;

  if not exists (
    select 1
    from public.profiles p
    where p.id = p_holder
      and p.status = 'active'
  ) then
    raise exception 'The new holder must have an active profile'
      using errcode = '22023';
  end if;

  if not exists (
    select 1
    from public.org_memberships m
    where m.org_id = p_org
      and m.user_id = p_holder
      and m.status = 'active'
      and m.effective_from <= p_effective_on
      and (m.effective_to is null or m.effective_to >= p_effective_on)
  ) then
    raise exception 'The new holder must be an active member of the org'
      using errcode = '22023';
  end if;

  -- Freeze the actor's role before the seat changes.
  v_actor_role := case
    when app.has_role('super_admin') then 'super_admin'
    when app.is_org_chair(p_org) then 'chair'
    else 'office'
  end;

  -- Close every seat that overlaps the effective date, plus any future seat.
  for v_seat in
    select *
    from public.org_role_seats s
    where s.org_id = p_org
      and s.role_key = p_role
      and (s.ends_on is null or s.ends_on > p_effective_on)
    for update
  loop
    if v_seat.holder_id = p_holder
       and v_seat.starts_on <= p_effective_on
       and (v_seat.ends_on is null or v_seat.ends_on > p_effective_on) then
      perform app.sync_legacy_seat_marker(p_org, p_role, p_holder, v_uid, '{}'::uuid[]);
      return v_seat.id;
    end if;

    if v_seat.holder_id is not null then
      v_outgoing := array_append(v_outgoing, v_seat.holder_id);
    end if;

    v_before := jsonb_build_object(
      'holder_id', v_seat.holder_id,
      'starts_on', v_seat.starts_on,
      'ends_on', v_seat.ends_on
    );

    if v_seat.starts_on >= p_effective_on then
      update public.org_role_seats
         set ends_on = v_seat.starts_on,
             updated_at = now()
       where id = v_seat.id;
    else
      update public.org_role_seats
         set ends_on = p_effective_on,
             updated_at = now()
       where id = v_seat.id;
    end if;
  end loop;

  insert into public.org_role_seats (
    org_id, role_key, holder_id, starts_on, created_by
  ) values (
    p_org, p_role, p_holder, p_effective_on, v_uid
  )
  returning id into v_new_id;

  perform app.sync_legacy_seat_marker(p_org, p_role, p_holder, v_uid, v_outgoing);

  insert into public.audit_log (
    actor_id, actor_role, action, entity_type, entity_id,
    before, after, org_id
  ) values (
    v_uid,
    v_actor_role,
    'org.seat.transfer',
    'org_role_seat',
    v_new_id::text,
    v_before,
    jsonb_build_object(
      'org_id', p_org,
      'role_key', p_role,
      'holder_id', p_holder,
      'starts_on', p_effective_on,
      'reason', nullif(btrim(coalesce(p_reason, '')), '')
    ),
    p_org
  );

  return v_new_id;
end;
$$;


--
-- Name: FUNCTION app_transfer_org_seat(p_org uuid, p_role text, p_holder uuid, p_effective_on date, p_reason text); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.app_transfer_org_seat(p_org uuid, p_role text, p_holder uuid, p_effective_on date, p_reason text) IS 'Ends the current office/chair tenure, installs the new holder and moves the CQST legacy marker. Never touches accounts, passwords or mailboxes.';


--
-- Name: apply_leave_exemption(uuid, numeric); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.apply_leave_exemption(p_request uuid, p_exempt_days numeric) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
declare
  v_actor uuid := auth.uid();
  r public.leave_requests;
  v_had_approval boolean;
  v_attempt int;
  v_total numeric(6, 2);
begin
  if v_actor is null then
    raise exception 'Not authenticated' using errcode = '28000';
  end if;

  select * into r from public.leave_requests where id = p_request for update;
  if not found then
    raise exception 'Leave request not found.' using errcode = 'P0001';
  end if;

  if not (app.has_role_for(v_actor, 'super_admin')
          or app.has_org_role_for(r.org_id, 'office', v_actor)
          or app.has_org_role_for(r.org_id, 'chair', v_actor)) then
    raise exception 'Only the office or chair can grant weekend/holiday exemptions.'
      using errcode = '42501';
  end if;

  if r.status not in ('submitted', 'advisor_review', 'chair_review') then
    raise exception 'An exemption can only be applied while the request is still under review.'
      using errcode = 'P0001';
  end if;

  if r.office_exempt_weekends then
    raise exception 'Weekend/holiday exemption was already applied.' using errcode = 'P0001';
  end if;

  if p_exempt_days is null or p_exempt_days <= 0 then
    raise exception 'This request does not qualify as a consecutive weekend/holiday bridge leave.'
      using errcode = 'P0001';
  end if;

  if r.total_days - p_exempt_days < 0.5 then
    raise exception 'The exemption covers the whole request; at least half a day must remain chargeable.'
      using errcode = 'P0001';
  end if;

  v_had_approval := exists (
    select 1 from public.leave_approvals a
    where a.request_id = r.id and a.attempt = r.attempt
  );
  v_attempt := case when v_had_approval then r.attempt + 1 else r.attempt end;

  perform set_config('app.leave_rpc', 'on', true);

  update public.leave_requests
     set bridge_exempt_requested = true,
         office_exempt_weekends = true,
         exempt_days = p_exempt_days,
         attempt = v_attempt,
         -- A stage-1 signature over the old total must not stay in force.
         status = case when r.status = 'submitted' then 'submitted'::public.leave_status else 'advisor_review' end,
         current_stage = 1,
         decided_at = null
   where id = r.id
   returning total_days into v_total;

  -- Re-seal the corrected content so the request-level hash matches the days
  -- the chain will now decide.
  update public.leave_requests
     set integrity_hash = app.leave_request_digest(id)
   where id = r.id;

  perform app.write_leave_audit(
    v_actor,
    'leave.exemption.grant',
    r.id,
    r.org_id,
    jsonb_build_object('total_days', r.total_days, 'exempt_days', r.exempt_days, 'attempt', r.attempt),
    jsonb_build_object(
      'total_days', v_total,
      'exempt_days', p_exempt_days,
      'attempt', v_attempt,
      'reopened_stage', 1
    )
  );

  perform set_config('app.leave_rpc', '', true);

  return jsonb_build_object(
    'id', r.id,
    'exempt_days', p_exempt_days,
    'total_days', v_total,
    'attempt', v_attempt
  );
end;
$$;


--
-- Name: FUNCTION apply_leave_exemption(p_request uuid, p_exempt_days numeric); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.apply_leave_exemption(p_request uuid, p_exempt_days numeric) IS 'Office bridge exemption that reopens the chain instead of editing a signed total.';


--
-- Name: assign_ta_guide(uuid, uuid, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.assign_ta_guide(p_scholar uuid, p_guide uuid, p_reason text) RETURNS uuid
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
declare
  v_uid uuid := auth.uid();
  v_org uuid;
  v_actor_role text;
  v_history_id uuid;
begin
  if v_uid is null then
    raise exception 'Not authenticated' using errcode = '28000';
  end if;

  -- The seat that may assign is the one in the scholar's org; a legacy row with
  -- no home org falls back to the caller's active org.
  v_org := coalesce(
    (select p.org_id from public.profiles p where p.id = p_scholar),
    app.active_org_id()
  );

  if not (
       app.is_member()
       and (
         app.has_role('super_admin')
         or app.is_org_office(v_org)
         or app.is_org_chair(v_org)
       )
     ) then
    raise exception 'Forbidden' using errcode = '42501';
  end if;

  if not exists (select 1 from public.profiles p where p.id = p_scholar) then
    raise exception 'Scholar not found' using errcode = '22023';
  end if;

  if not exists (
    select 1 from public.user_roles ur
    where ur.user_id = p_guide
      and ur.role_key = 'prof'
      and (ur.expires_at is null or ur.expires_at > now())
  ) then
    raise exception 'The TA guide must hold a live professor role' using errcode = '22023';
  end if;

  update public.ta_guide_history
     set effective_to = current_date
   where scholar_id = p_scholar
     and effective_to is null;

  insert into public.ta_guide_history (
    scholar_id, ta_guide_id, effective_from, changed_by, reason
  ) values (
    p_scholar, p_guide, current_date, v_uid, nullif(btrim(coalesce(p_reason, '')), '')
  )
  returning id into v_history_id;

  update public.profiles
     set ta_guide_id = p_guide,
         updated_at = now()
   where id = p_scholar;

  v_actor_role := case
    when app.has_role('super_admin') then 'super_admin'
    when app.is_org_chair(v_org) then 'chair'
    else 'office'
  end;

  insert into public.audit_log (
    actor_id, actor_role, action, entity_type, entity_id, before, after, org_id
  ) values (
    v_uid,
    v_actor_role,
    'ta.guide.assign',
    'profile',
    p_scholar::text,
    null,
    jsonb_build_object('ta_guide_id', p_guide, 'reason', p_reason),
    v_org
  );

  return v_history_id;
end;
$$;


--
-- Name: FUNCTION assign_ta_guide(p_scholar uuid, p_guide uuid, p_reason text); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.assign_ta_guide(p_scholar uuid, p_guide uuid, p_reason text) IS 'Assigns a TA guide; the authority is the live office/chair seat in the scholar org (0075).';


--
-- Name: assign_ta_incharge(uuid, date, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.assign_ta_incharge(p_holder uuid, p_starts_on date DEFAULT CURRENT_DATE, p_notes text DEFAULT NULL::text) RETURNS uuid
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
declare
  v_actor uuid := auth.uid();
  v_org   uuid := coalesce(app.active_org_id(), app.default_org_id());
  v_id    uuid;
begin
  if v_actor is null then
    raise exception 'Not authenticated' using errcode = '28000';
  end if;
  if not (app.can_manage_ta() or app.has_role_for(v_actor, 'super_admin')) then
    raise exception 'Only the office, chair or platform super-admin may hand over the TA incharge seat.'
      using errcode = '42501';
  end if;

  insert into public.ta_incharge_assignments (
    holder_id, starts_on, created_by, notes, org_id
  )
  values (
    p_holder, coalesce(p_starts_on, current_date), v_actor, p_notes, v_org
  )
  returning id into v_id;

  insert into public.audit_log (
    actor_id, actor_role, action, entity_type, entity_id, after, org_id
  ) values (
    v_actor,
    app.primary_role_for(v_actor),
    'ta.incharge.assign',
    'ta_incharge_assignment',
    v_id::text,
    jsonb_build_object('holder_id', p_holder, 'starts_on', coalesce(p_starts_on, current_date)),
    v_org
  );

  return v_id;
end;
$$;


--
-- Name: can_decide_leave(uuid, uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.can_decide_leave(p_request uuid, p_actor uuid DEFAULT NULL::uuid) RETURNS boolean
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
declare
  v_uid uuid := auth.uid();
  v_actor uuid := coalesce(p_actor, auth.uid());
begin
  if v_uid is not null and p_actor is not null and p_actor <> v_uid then
    return false;
  end if;
  return app.can_approve_leave_for(p_request, v_actor);
end;
$$;


--
-- Name: FUNCTION can_decide_leave(p_request uuid, p_actor uuid); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.can_decide_leave(p_request uuid, p_actor uuid) IS 'True when the actor may decide the request at its current stage right now.';


--
-- Name: can_manage_org(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.can_manage_org() RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
  select app.can_manage_org();
$$;


--
-- Name: FUNCTION can_manage_org(); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.can_manage_org() IS 'PostgREST wrapper for app.can_manage_org(). Same answer as the server action gate.';


--
-- Name: can_manage_ta(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.can_manage_ta() RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
  select app.can_manage_ta();
$$;


--
-- Name: cancel_meeting(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.cancel_meeting(p_meeting_id uuid) RETURNS jsonb
    LANGUAGE sql SECURITY DEFINER
    SET search_path TO 'public', 'app', 'extensions', 'pg_temp'
    AS $$ select app.cancel_meeting(p_meeting_id) $$;


--
-- Name: FUNCTION cancel_meeting(p_meeting_id uuid); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.cancel_meeting(p_meeting_id uuid) IS 'PostgREST-facing wrapper for app.cancel_meeting (0077).';


--
-- Name: chat_unread_count(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.chat_unread_count(p_channel uuid) RETURNS integer
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public', 'app', 'extensions', 'pg_temp'
    AS $$
  select app.chat_unread_count(p_channel);
$$;


--
-- Name: FUNCTION chat_unread_count(p_channel uuid); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.chat_unread_count(p_channel uuid) IS 'PostgREST-facing wrapper for app.chat_unread_count (0080).';


--
-- Name: claim_window_open(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.claim_window_open(p_user uuid DEFAULT NULL::uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
  select app.claim_window_open(coalesce(p_user, auth.uid()));
$$;


--
-- Name: complete_booking(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.complete_booking(p_booking_id uuid) RETURNS jsonb
    LANGUAGE sql SECURITY DEFINER
    SET search_path TO 'public', 'app', 'extensions', 'pg_temp'
    AS $$ select app.complete_booking(p_booking_id) $$;


--
-- Name: FUNCTION complete_booking(p_booking_id uuid); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.complete_booking(p_booking_id uuid) IS 'PostgREST-facing wrapper for app.complete_booking (0077).';


--
-- Name: complete_meeting(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.complete_meeting(p_meeting_id uuid) RETURNS jsonb
    LANGUAGE sql SECURITY DEFINER
    SET search_path TO 'public', 'app', 'extensions', 'pg_temp'
    AS $$ select app.complete_meeting(p_meeting_id) $$;


--
-- Name: FUNCTION complete_meeting(p_meeting_id uuid); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.complete_meeting(p_meeting_id uuid) IS 'PostgREST-facing wrapper for app.complete_meeting (0077).';


--
-- Name: consume_rate_limit(text, text, integer, integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.consume_rate_limit(p_bucket text, p_key text, p_limit integer, p_window_seconds integer) RETURNS boolean
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
    AS $$
declare
  v_window timestamptz :=
    to_timestamp(floor(extract(epoch from now()) / greatest(p_window_seconds, 1)) * greatest(p_window_seconds, 1));
  v_count int;
begin
  if p_limit <= 0 or p_window_seconds <= 0 then
    return false;
  end if;

  insert into public.rate_limits (bucket, key_hash, window_start, count, expires_at)
  values (
    p_bucket,
    md5(p_key),
    v_window,
    1,
    v_window + make_interval(secs => p_window_seconds)
  )
  on conflict (bucket, key_hash, window_start)
  do update set count = rate_limits.count + 1
  returning count into v_count;

  delete from public.rate_limits where expires_at < now() - interval '1 day';

  return v_count <= p_limit;
end;
$$;


--
-- Name: create_meeting(text, text, timestamp with time zone, timestamp with time zone, uuid, text, uuid[]); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.create_meeting(p_title text, p_agenda text, p_starts_at timestamp with time zone, p_ends_at timestamp with time zone, p_room_id uuid, p_join_url text, p_invitees uuid[]) RETURNS jsonb
    LANGUAGE sql SECURITY DEFINER
    SET search_path TO 'public', 'app', 'extensions', 'pg_temp'
    AS $$ select app.create_meeting(p_title, p_agenda, p_starts_at, p_ends_at, p_room_id, p_join_url, p_invitees) $$;


--
-- Name: FUNCTION create_meeting(p_title text, p_agenda text, p_starts_at timestamp with time zone, p_ends_at timestamp with time zone, p_room_id uuid, p_join_url text, p_invitees uuid[]); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.create_meeting(p_title text, p_agenda text, p_starts_at timestamp with time zone, p_ends_at timestamp with time zone, p_room_id uuid, p_join_url text, p_invitees uuid[]) IS 'PostgREST-facing wrapper for app.create_meeting (0077).';


--
-- Name: dashboard_summary(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.dashboard_summary(p_user uuid DEFAULT NULL::uuid) RETURNS json
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
declare
  v_uid        uuid := auth.uid();
  v_user       uuid := coalesce(p_user, auth.uid());
  v_org        uuid;
  v_year       text;
  v_balance    json;
  v_pending    int;
  v_upcoming   int;
  v_unread     int;
  v_open_own   int;
  v_roles      text[];
begin
  if v_uid is null then
    raise exception 'Not authenticated' using errcode = '28000';
  end if;

  if not app.can_access_portal() then
    raise exception 'Forbidden' using errcode = '42501';
  end if;

  v_org := coalesce(app.user_org_id(v_user), app.active_org_id());

  if v_user <> v_uid
     and not (
       app.has_role('super_admin')
       or app.is_org_office(v_org)
       or app.is_org_chair(v_org)
     ) then
    raise exception 'Not authorised to read this dashboard' using errcode = '42501';
  end if;

  v_year := app.academic_year_for(current_date);
  v_balance := public.leave_balance_for(v_user, v_year);
  v_roles := app.roles(v_user);

  select count(*) into v_open_own
  from public.leave_requests r
  where r.applicant_id = v_user
    and r.status in ('submitted', 'advisor_review', 'chair_review');

  select count(*) into v_pending
  from public.leave_requests r
  where r.status in ('submitted', 'advisor_review', 'chair_review')
    and app.can_approve_leave(r.id);

  -- The count is a tenant fact, so it follows the caller's own memberships: a
  -- member never learns how busy another organisation is. The platform
  -- super-admin keeps the platform-wide view it had before.
  select count(*) into v_upcoming
  from public.events e
  where e.status = 'published'
    and e.starts_at >= now()
    and e.starts_at < now() + interval '30 days'
    and (app.has_role('super_admin') or app.is_org_member(e.org_id));

  select count(*) into v_unread
  from public.notifications n
  where n.user_id = v_user and n.read_at is null;

  return json_build_object(
    'user_id', v_user,
    'academic_year', v_year,
    'roles', to_json(v_roles),
    'rank', app.rank(),
    'balance', v_balance,
    'open_own_requests', v_open_own,
    'pending_approvals', v_pending,
    'upcoming_events', v_upcoming,
    'unread_notifications', v_unread,
    'generated_at', now()
  );
end;
$$;


--
-- Name: FUNCTION dashboard_summary(p_user uuid); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.dashboard_summary(p_user uuid) IS 'Dashboard counts; another person''s dashboard needs the live office/chair seat in their org, and event counts follow the caller''s memberships (0075).';


--
-- Name: decide_leave(uuid, text, text, text, uuid, text, text, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.decide_leave(p_request uuid, p_decision text, p_comments text DEFAULT ''::text, p_source text DEFAULT 'portal'::text, p_actor uuid DEFAULT NULL::uuid, p_ip_hash text DEFAULT NULL::text, p_ua_hash text DEFAULT NULL::text, p_nonce text DEFAULT NULL::text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
declare
  v_uid uuid := auth.uid();
  v_actor uuid := coalesce(p_actor, auth.uid());
  r public.leave_requests;
  v_decision public.leave_decision;
  v_comments text := nullif(btrim(coalesce(p_comments, '')), '');
  v_route text;
  v_stage smallint;
  v_attempt int;
  v_raise_back boolean := false;
  v_new_status public.leave_status;
  v_new_stage smallint;
  v_decided_at timestamptz := now();
  v_digest text;
  v_approval uuid;
  v_signature text;
  v_role text;
  v_year text;
  v_entitled numeric(6, 2);
  v_used numeric(6, 2);
  v_pending numeric(6, 2);
  v_carry numeric(6, 2);
  v_counts boolean;
  v_closes boolean;
  v_verb text;
begin
  if v_uid is not null and p_actor is not null and p_actor <> v_uid then
    raise exception 'A signed-in caller cannot decide as another person.' using errcode = '42501';
  end if;
  if v_actor is null then
    raise exception 'Not authenticated' using errcode = '28000';
  end if;
  if p_source not in ('portal', 'email', 'system') then
    raise exception 'Unknown decision source.' using errcode = '22023';
  end if;
  if p_decision not in ('approve', 'return', 'reject') then
    raise exception 'Unknown decision.' using errcode = '22023';
  end if;

  v_decision := p_decision::public.leave_decision;

  select * into r from public.leave_requests where id = p_request for update;
  if not found then
    raise exception 'That leave request no longer exists.' using errcode = 'P0001';
  end if;

  if r.applicant_id = v_actor then
    raise exception 'You cannot approve, return, or reject your own leave request.'
      using errcode = '42501';
  end if;

  if app.is_frozen('leave', r.applicant_id) then
    raise exception 'Leave is frozen for this person. The CQST office must reopen the window first.'
      using errcode = '42501';
  end if;

  v_route := app.leave_authority_route(r.applicant_id);

  v_raise_back :=
    v_decision = 'return'::public.leave_decision
    and r.status in ('advisor_review', 'chair_review', 'approved')
    and (
      app.has_role_for(v_actor, 'super_admin')
      or app.has_org_role_for(r.org_id, 'office', v_actor)
    );

  if v_raise_back then
    if char_length(coalesce(v_comments, '')) < 15 then
      raise exception 'Raising a leave request back from the office requires a strong reason (at least 15 characters).'
        using errcode = 'P0001';
    end if;
    v_stage := case when r.current_stage between 1 and 2 then r.current_stage::smallint else 1::smallint end;
    v_attempt := r.attempt + 1;
  else
    if r.status not in ('advisor_review', 'chair_review') then
      raise exception 'This request is no longer awaiting a decision.' using errcode = 'P0001';
    end if;
    if r.current_stage not between 1 and 2 then
      raise exception 'This request is not at a decidable stage.' using errcode = 'P0001';
    end if;
    if not app.can_approve_leave_for(r.id, v_actor) then
      if v_route = 'project_lead' then
        raise exception 'This request is waiting on the project PI.' using errcode = '42501';
      elsif r.current_stage = 1 then
        raise exception 'This request is not waiting on you at the first stage.' using errcode = '42501';
      else
        raise exception 'Only the Chairperson (or an authorised delegate) can record the final decision.'
          using errcode = '42501';
      end if;
    end if;
    v_stage := r.current_stage::smallint;
    v_attempt := r.attempt;
  end if;

  if v_decision <> 'return'::public.leave_decision
     and char_length(coalesce(v_comments, '')) = 0
     and p_decision = 'reject' then
    raise exception 'Give a short reason so the applicant knows what to correct.' using errcode = 'P0001';
  end if;

  v_closes := v_decision = 'approve'::public.leave_decision
    and (v_stage = 2 or v_route = 'project_lead');

  -- The chair cannot close a request the database says is over quota. The
  -- pending days include this request, so `used + requested` is the check.
  if v_closes then
    select coalesce(lt.counts_against_quota, true) into v_counts
    from public.leave_types lt where lt.key = r.leave_type;

    if coalesce(v_counts, true) then
      v_year := coalesce(r.academic_year, app.academic_year_for(r.starts_on));

      select b.entitled_days, b.used_days, b.pending_days, b.carry_forward_days
        into v_entitled, v_used, v_pending, v_carry
      from public.leave_balances b
      where b.user_id = r.applicant_id
        and b.academic_year = v_year
        -- 0072: the request's org owns the ledger; select ... into would pick
        -- an arbitrary row when a dual-org member has two.
        and b.org_id = coalesce(r.org_id, app.default_org_id());

      if not found then
        v_entitled := case when app.is_project_staff_member(r.applicant_id) then 20 else 30 end;
        v_used := 0;
        v_pending := 0;
        v_carry := 0;
      end if;

      if v_used + r.total_days > v_entitled + v_carry then
        raise exception 'The applicant does not have enough available quota to approve this request.'
          using errcode = 'P0001';
      end if;
    end if;
  end if;

  v_digest := app.leave_request_digest(r.id);
  v_role := app.primary_role_for(v_actor);

  perform set_config('app.leave_rpc', 'on', true);

  insert into public.leave_approvals (
    request_id, stage, attempt, approver_id, approver_role,
    decision, comments, decided_at, ip_hash, ua_hash, source, request_digest
  ) values (
    r.id, v_stage, v_attempt, v_actor, v_role,
    v_decision, v_comments, v_decided_at, p_ip_hash, p_ua_hash, p_source, v_digest
  )
  returning id, signature_hash into v_approval, v_signature;

  if v_decision = 'approve'::public.leave_decision then
    if v_closes then
      v_new_status := 'approved';
      v_new_stage := v_stage;
      v_verb := 'approved';
    else
      v_new_status := 'chair_review';
      v_new_stage := 2;
      v_verb := 'recommended to the Chairperson';
    end if;
  elsif v_decision = 'return'::public.leave_decision then
    v_new_status := 'returned';
    v_new_stage := 0;
    v_verb := 'returned for revision';
  else
    v_new_status := 'rejected';
    v_new_stage := v_stage;
    v_verb := 'rejected';
  end if;

  update public.leave_requests
     set status = v_new_status,
         current_stage = v_new_stage,
         attempt = v_attempt,
         decided_at = case
           when v_new_status in ('approved', 'rejected') then v_decided_at
           else null
         end
   where id = r.id;

  perform app.write_leave_audit(
    v_actor,
    case when p_source = 'email' then 'leave.decide.email' else 'leave.decide' end,
    r.id,
    r.org_id,
    jsonb_build_object('status', r.status, 'current_stage', r.current_stage, 'attempt', r.attempt),
    jsonb_build_object(
      'status', v_new_status,
      'current_stage', v_new_stage,
      'attempt', v_attempt,
      'decision', p_decision,
      'stage', v_stage,
      'approval_id', v_approval,
      'approval_signature', v_signature,
      'request_digest', v_digest,
      'nonce', p_nonce
    ),
    p_ip_hash,
    p_ua_hash
  );

  perform set_config('app.leave_rpc', '', true);

  return jsonb_build_object(
    'id', r.id,
    'ref', r.ref,
    'status', v_new_status,
    'current_stage', v_new_stage,
    'attempt', v_attempt,
    'decision', p_decision,
    'verb', v_verb,
    'stage', v_stage,
    'approval_id', v_approval,
    'signature', v_signature,
    'request_digest', v_digest
  );
end;
$$;


--
-- Name: FUNCTION decide_leave(p_request uuid, p_decision text, p_comments text, p_source text, p_actor uuid, p_ip_hash text, p_ua_hash text, p_nonce text); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.decide_leave(p_request uuid, p_decision text, p_comments text, p_source text, p_actor uuid, p_ip_hash text, p_ua_hash text, p_nonce text) IS 'The single leave decision path: authority, freeze, evidence, audit and stage advance.';


--
-- Name: end_platform_break_glass(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.end_platform_break_glass() RETURNS timestamp with time zone
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
declare
  v_uid   uuid := auth.uid();
  v_ended timestamptz := now();
begin
  if v_uid is null then
    raise exception 'Not authenticated' using errcode = '28000';
  end if;

  if not app.has_role('super_admin') then
    raise exception 'Only the platform administrator may end break-glass access'
      using errcode = '42501';
  end if;

  -- Idempotent: ending when nothing is live is not an error, and writes no row.
  if not app.platform_break_glass_active() then
    return null;
  end if;

  insert into public.audit_log (
    actor_id, actor_role, action, entity_type, entity_id, after, org_id
  ) values (
    v_uid,
    'super_admin',
    'platform.break_glass.end',
    'platform',
    null,
    jsonb_build_object('ended_at', v_ended),
    null
  );

  return v_ended;
end;
$$;


--
-- Name: FUNCTION end_platform_break_glass(); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.end_platform_break_glass() IS 'Ends the caller''s live platform break-glass grant early and audits the end.';


--
-- Name: expire_abandoned_onboarding(interval); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.expire_abandoned_onboarding(p_older_than interval DEFAULT '30 days'::interval) RETURNS integer
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
declare
  v_older_than interval := coalesce(p_older_than, interval '30 days');
  v_count integer;
begin
  if v_older_than < interval '1 day' then
    raise exception 'Abandoned onboarding may only be released after at least one day'
      using errcode = '22023';
  end if;

  update public.onboarding_applications a
     set status = 'expired',
         email_otp_hash = null,
         email_otp_expires_at = null,
         guide_token = null,
         guide_token_expires_at = null,
         office_note = coalesce(
           a.office_note,
           'Expired automatically: no verification or office decision within the retention window.'
         )
   where a.status in ('draft', 'email_verification', 'guide_pending', 'office_review')
     and a.office_decision is null
     and a.created_at < now() - v_older_than
     and (a.approval_claim_at is null or a.approval_claim_at < now() - v_older_than);

  get diagnostics v_count = row_count;
  return v_count;
end;
$$;


--
-- Name: FUNCTION expire_abandoned_onboarding(p_older_than interval); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.expire_abandoned_onboarding(p_older_than interval) IS 'Release abandoned applications as `expired` so the unique institute email index admits a new application. Clears the OTP and both guide-token fields. Minimum window: one day.';


--
-- Name: expire_abandoned_onboarding(interval, uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.expire_abandoned_onboarding(p_older_than interval, p_org uuid) RETURNS integer
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
declare
  v_older_than interval := coalesce(p_older_than, interval '30 days');
  v_count integer;
begin
  if v_older_than < interval '1 day' then
    raise exception 'Abandoned onboarding may only be released after at least one day'
      using errcode = '22023';
  end if;

  update public.onboarding_applications a
     set status = 'expired',
         email_otp_hash = null,
         email_otp_expires_at = null,
         guide_token = null,
         guide_token_expires_at = null,
         office_note = coalesce(
           a.office_note,
           'Expired automatically: no verification or office decision within the retention window.'
         )
   where a.org_id = p_org
     and a.status in ('draft', 'email_verification', 'guide_pending', 'office_review')
     and a.office_decision is null
     and a.created_at < now() - v_older_than
     and (a.approval_claim_at is null or a.approval_claim_at < now() - v_older_than);

  get diagnostics v_count = row_count;
  return v_count;
end;
$$;


--
-- Name: FUNCTION expire_abandoned_onboarding(p_older_than interval, p_org uuid); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.expire_abandoned_onboarding(p_older_than interval, p_org uuid) IS 'Expires abandoned applications in one organisation only; the service-role caller bypasses RLS, so the org filter is mandatory for multi-org.';


--
-- Name: is_frozen(text, uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.is_frozen(p_module text, p_user uuid DEFAULT NULL::uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
  select app.is_frozen(p_module, coalesce(p_user, auth.uid()));
$$;


--
-- Name: is_project_lead_of(uuid, uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.is_project_lead_of(p_lead uuid, p_member uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
  select app.is_project_lead_of(p_lead, p_member);
$$;


--
-- Name: is_ta_incharge(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.is_ta_incharge(p_user uuid DEFAULT NULL::uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
  select app.is_ta_incharge(coalesce(p_user, auth.uid()));
$$;


--
-- Name: leave_applicant_is_faculty(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.leave_applicant_is_faculty(p_user uuid) RETURNS boolean
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
declare
  v_org uuid;
begin
  if auth.uid() is null then
    raise exception 'Not authenticated' using errcode = '28000';
  end if;

  if not app.can_access_portal() then
    raise exception 'Forbidden' using errcode = '42501';
  end if;

  if p_user is null then
    return false;
  end if;

  v_org := coalesce(app.user_org_id(p_user), app.active_org_id());

  if p_user <> auth.uid()
     and not (
       app.has_role('super_admin')
       or app.is_org_office(v_org)
       or app.is_org_chair(v_org)
       or app.is_advisor_viewer_of(p_user)
       or app.is_advisor_delegate_for(p_user)
       or app.is_project_lead_of(auth.uid(), p_user)
     ) then
    raise exception 'Forbidden' using errcode = '42501';
  end if;

  return exists (
    select 1
    from public.user_roles ur
    where ur.user_id = p_user
      and ur.role_key in ('prof', 'office')
      and (ur.expires_at is null or ur.expires_at > now())
  );
end;
$$;


--
-- Name: FUNCTION leave_applicant_is_faculty(p_user uuid); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.leave_applicant_is_faculty(p_user uuid) IS 'True when the applicant holds a live professor/office role; readable by the seat in the applicant org (0075).';


--
-- Name: leave_authority_route(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.leave_authority_route(p_user uuid) RETURNS text
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
  select app.leave_authority_route(p_user);
$$;


--
-- Name: leave_balance_for(uuid, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.leave_balance_for(p_user uuid DEFAULT NULL::uuid, p_year text DEFAULT NULL::text) RETURNS json
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
declare
  v_uid   uuid := auth.uid();
  v_user  uuid := coalesce(p_user, auth.uid());
  v_year  text := coalesce(p_year, app.academic_year_for(current_date));
  v_org   uuid;
  v_row   public.leave_balances%rowtype;
  v_days  numeric(6, 2);
begin
  if v_uid is null then
    raise exception 'Not authenticated' using errcode = '28000';
  end if;

  if not app.can_access_portal() then
    raise exception 'Forbidden' using errcode = '42501';
  end if;

  -- The balance row's own org first, then the subject's home org, then the
  -- caller's active org for a person with no org at all.
  v_org := coalesce(
    (
      select b.org_id
      from public.leave_balances b
      where b.user_id = v_user
        and b.academic_year = v_year
    ),
    app.user_org_id(v_user),
    app.active_org_id()
  );

  if v_user <> v_uid
     and not (
       app.is_advisor_viewer_of(v_user)
       or app.is_advisor_delegate_for(v_user)
       or app.is_project_lead_of(v_uid, v_user)
       or app.has_role('super_admin')
       or app.is_org_office(v_org)
       or app.is_org_chair(v_org)
     ) then
    raise exception 'Not authorised to read this balance' using errcode = '42501';
  end if;

  select * into v_row
  from public.leave_balances b
  where b.user_id = v_user and b.academic_year = v_year;

  if not found then
    -- No row yet: report the same default the balance trigger will write, so a
    -- project staff member sees 20 rather than 30 before the first submission.
    v_days := app.default_entitlement(v_user);
    return jsonb_build_object(
      'user_id', v_user,
      'academic_year', v_year,
      'entitled_days', v_days,
      'used_days', 0,
      'pending_days', 0,
      'carry_forward_days', 0,
      'available_days', v_days,
      'had_record', false
    );
  end if;

  return jsonb_build_object(
    'user_id', v_row.user_id,
    'academic_year', v_row.academic_year,
    'entitled_days', v_row.entitled_days,
    'used_days', v_row.used_days,
    'pending_days', v_row.pending_days,
    'carry_forward_days', v_row.carry_forward_days,
    'available_days',
      v_row.entitled_days + v_row.carry_forward_days - v_row.used_days - v_row.pending_days,
    'had_record', true
  );
end;
$$;


--
-- Name: FUNCTION leave_balance_for(p_user uuid, p_year text); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.leave_balance_for(p_user uuid, p_year text) IS 'Leave balance for the subject, their advisor/delegate/project lead, the platform super-admin, or the live office/chair seat in the subject org (0075).';


--
-- Name: leave_concurrences_for(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.leave_concurrences_for(p_request uuid) RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
declare
  v_result jsonb;
begin
  if not app.can_view_leave(p_request) then
    raise exception 'Not authorised to read this request.' using errcode = '42501';
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
           'kind', c.kind,
           'person_id', c.person_id,
           'decision', c.decision,
           'comments', c.comments,
           'source', c.source,
           'recorded_at', c.recorded_at
         ) order by c.recorded_at), '[]'::jsonb)
    into v_result
    from public.leave_concurrences c
   where c.request_id = p_request;

  return v_result;
end;
$$;


--
-- Name: leave_faculty_ids(uuid[]); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.leave_faculty_ids(p_users uuid[]) RETURNS uuid[]
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
declare
  v_result uuid[];
begin
  if auth.uid() is null then
    raise exception 'Not authenticated' using errcode = '28000';
  end if;

  if not app.can_access_portal() then
    raise exception 'Forbidden' using errcode = '42501';
  end if;

  if p_users is null or coalesce(array_length(p_users, 1), 0) = 0 then
    return '{}'::uuid[];
  end if;

  select coalesce(array_agg(distinct ur.user_id), '{}'::uuid[])
    into v_result
    from public.user_roles ur
   where ur.user_id = any (p_users)
     and ur.role_key in ('prof', 'office')
     and (ur.expires_at is null or ur.expires_at > now())
     and (
       ur.user_id = auth.uid()
       or app.has_role('super_admin')
       or app.is_org_office(coalesce(app.user_org_id(ur.user_id), app.active_org_id()))
       or app.is_org_chair(coalesce(app.user_org_id(ur.user_id), app.active_org_id()))
       or app.is_advisor_viewer_of(ur.user_id)
       or app.is_advisor_delegate_for(ur.user_id)
       or app.is_project_lead_of(auth.uid(), ur.user_id)
     );

  return v_result;
end;
$$;


--
-- Name: FUNCTION leave_faculty_ids(p_users uuid[]); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.leave_faculty_ids(p_users uuid[]) IS 'Filters candidates to live professor/office holders; the caller sees a candidate only in their own org seat or through a personal relationship (0075).';


--
-- Name: leave_routes_for(uuid[]); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.leave_routes_for(p_users uuid[]) RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
declare
  v_result jsonb;
begin
  if not app.can_access_portal() then
    raise exception 'Forbidden' using errcode = '42501';
  end if;

  select coalesce(
           jsonb_object_agg(
             u::text,
             jsonb_build_object(
               'route', app.leave_authority_route(u),
               'chair', app.has_role_for(u, 'chair')
             )
           ),
           '{}'::jsonb
         )
    into v_result
    from unnest(coalesce(p_users, '{}'::uuid[])) as u;

  return v_result;
end;
$$;


--
-- Name: project_lead_for(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.project_lead_for(p_member uuid) RETURNS uuid
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
  select app.project_lead_for(p_member);
$$;


--
-- Name: record_leave_concurrence(uuid, text, text, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.record_leave_concurrence(p_request uuid, p_kind text DEFAULT 'ta_supervisor'::text, p_decision text DEFAULT 'concur'::text, p_comments text DEFAULT ''::text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
declare
  v_actor uuid := auth.uid();
  r public.leave_requests;
  v_comments text := nullif(btrim(coalesce(p_comments, '')), '');
  v_source text := 'portal';
begin
  if v_actor is null then
    raise exception 'Not authenticated' using errcode = '28000';
  end if;
  if p_kind <> 'ta_supervisor' then
    raise exception 'Unknown concurrence kind.' using errcode = '22023';
  end if;
  if p_decision not in ('concur', 'object') then
    raise exception 'Unknown concurrence decision.' using errcode = '22023';
  end if;

  select * into r from public.leave_requests where id = p_request for update;
  if not found then
    raise exception 'That leave request no longer exists.' using errcode = 'P0001';
  end if;

  if not r.ta_duty_held then
    raise exception 'No TA duty is recorded on this request.' using errcode = 'P0001';
  end if;

  if r.applicant_id = v_actor then
    raise exception 'The applicant cannot record their own TA concurrence.' using errcode = '42501';
  end if;

  if r.status not in ('submitted', 'advisor_review', 'chair_review') then
    raise exception 'TA concurrence can only be recorded while the request is under review.'
      using errcode = 'P0001';
  end if;

  if not (
    (r.ta_supervisor_id is not null and r.ta_supervisor_id = v_actor)
    or app.is_ta_incharge(v_actor)
    or app.is_project_lead_of(v_actor, r.applicant_id)
    or app.has_org_role_for(r.org_id, 'office', v_actor)
    or app.has_role_for(v_actor, 'super_admin')
  ) then
    raise exception 'Only the named TA supervisor, the TA incharge, the guide or the office can record concurrence.'
      using errcode = '42501';
  end if;

  if not (r.ta_supervisor_id = v_actor or app.is_ta_incharge(v_actor)) then
    v_source := 'office';
  end if;

  perform set_config('app.leave_rpc', 'on', true);

  insert into public.leave_concurrences (
    request_id, kind, person_id, decision, comments, source
  ) values (
    r.id, p_kind, v_actor, p_decision, v_comments, v_source
  );

  perform app.write_leave_audit(
    v_actor,
    'leave.concurrence.record',
    r.id,
    r.org_id,
    null,
    jsonb_build_object('kind', p_kind, 'decision', p_decision, 'source', v_source)
  );

  perform set_config('app.leave_rpc', '', true);

  return jsonb_build_object(
    'id', r.id,
    'kind', p_kind,
    'decision', p_decision,
    'person_id', v_actor
  );
end;
$$;


--
-- Name: FUNCTION record_leave_concurrence(p_request uuid, p_kind text, p_decision text, p_comments text); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.record_leave_concurrence(p_request uuid, p_kind text, p_decision text, p_comments text) IS 'Records TA supervisor/incharge concurrence without adding an approval stage.';


--
-- Name: register_onboarding_otp_attempt(uuid, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.register_onboarding_otp_attempt(p_id uuid, p_hash text) RETURNS integer
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
declare
  v_attempts integer;
begin
  if p_id is null or p_hash is null or p_hash = '' then
    return null;
  end if;

  update public.onboarding_applications a
     set email_otp_attempts = a.email_otp_attempts + 1,
         email_otp_hash = case
           when a.email_otp_attempts + 1 >= 5 then null
           else a.email_otp_hash
         end,
         email_otp_expires_at = case
           when a.email_otp_attempts + 1 >= 5 then null
           else a.email_otp_expires_at
         end
   where a.id = p_id
     and a.status = 'email_verification'
     and a.email_otp_hash is not null
     and a.email_otp_hash = p_hash
     and a.email_otp_attempts < 5
  returning a.email_otp_attempts into v_attempts;

  return v_attempts;
end;
$$;


--
-- Name: FUNCTION register_onboarding_otp_attempt(p_id uuid, p_hash text); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.register_onboarding_otp_attempt(p_id uuid, p_hash text) IS 'Atomic failed-OTP counter for the public verify action. Increments in one UPDATE and returns the new value (NULL when the code moved on); five failures clear the hash. Mirrors MAX_OTP_ATTEMPTS in src/server/actions/onboarding.ts.';


--
-- Name: report_cycle_open(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.report_cycle_open(p_scholar uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
  select app.report_cycle_open(p_scholar);
$$;


--
-- Name: request_platform_break_glass(text, integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.request_platform_break_glass(p_reason text, p_minutes integer DEFAULT 15) RETURNS timestamp with time zone
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
declare
  v_uid     uuid := auth.uid();
  v_reason  text := btrim(coalesce(p_reason, ''));
  v_minutes integer := coalesce(p_minutes, 15);
  v_expires timestamptz;
begin
  if v_uid is null then
    raise exception 'Not authenticated' using errcode = '28000';
  end if;

  if not app.has_role('super_admin') then
    raise exception 'Only the platform administrator may request break-glass access'
      using errcode = '42501';
  end if;

  if char_length(v_reason) < 10 then
    raise exception 'Give a reason of at least 10 characters' using errcode = '22023';
  end if;

  if v_minutes < 5 or v_minutes > 120 then
    raise exception 'Break-glass lasts between 5 and 120 minutes' using errcode = '22023';
  end if;

  v_expires := now() + make_interval(mins => v_minutes);

  insert into public.audit_log (
    actor_id, actor_role, action, entity_type, entity_id, after, org_id
  ) values (
    v_uid,
    'super_admin',
    'platform.break_glass.start',
    'platform',
    null,
    jsonb_build_object('reason', v_reason, 'minutes', v_minutes, 'expires_at', v_expires),
    null
  );

  return v_expires;
end;
$$;


--
-- Name: FUNCTION request_platform_break_glass(p_reason text, p_minutes integer); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.request_platform_break_glass(p_reason text, p_minutes integer) IS 'Records an audited, time-bounded super-admin break-glass grant and returns its expiry.';


--
-- Name: review_window_open(text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.review_window_open(p_kind text) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
  select app.review_window_open(p_kind);
$$;


--
-- Name: set_account_status(uuid, public.profile_status, text, public.profile_status); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.set_account_status(p_user uuid, p_status public.profile_status, p_reason text DEFAULT NULL::text, p_expected_status public.profile_status DEFAULT NULL::public.profile_status) RETURNS public.profile_status
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
declare
  v_uid            uuid := auth.uid();
  v_reason         text := btrim(coalesce(p_reason, ''));
  v_target         public.profiles%rowtype;
  v_org            uuid;
  v_updated        uuid;
  v_is_sa          boolean;
  v_is_office      boolean;
  v_is_chair       boolean;
  v_target_is_sa   boolean;
  v_target_is_chair boolean;
  v_target_is_office boolean;
  v_other_sa       integer;
  v_actor_role     text;
begin
  if v_uid is null then
    raise exception 'Not authenticated' using errcode = '28000';
  end if;

  if not app.is_member() then
    raise exception 'Forbidden' using errcode = '42501';
  end if;

  if p_user is null then
    raise exception 'Choose an account' using errcode = '22023';
  end if;

  if p_user = v_uid then
    raise exception 'You cannot change your own account status' using errcode = '42501';
  end if;

  if p_status is null
     or p_status not in ('active', 'on_hold', 'blocked', 'suspended', 'alumni') then
    raise exception 'Choose a valid account status' using errcode = '22023';
  end if;

  select *
    into v_target
    from public.profiles p
   where p.id = p_user;

  if not found then
    raise exception 'That account no longer exists' using errcode = '22023';
  end if;

  -- Compare-and-set: an audit `before` must describe the row that was changed.
  if p_expected_status is not null and v_target.status <> p_expected_status then
    raise exception 'This account changed while you were editing it'
      using errcode = '40001';
  end if;

  if v_target.status = 'alumni' then
    raise exception 'An alumni account is terminal and cannot change status'
      using errcode = '42501';
  end if;

  if v_target.status = 'blocked' and p_status <> 'active' then
    raise exception 'A blocked account can only be reactivated'
      using errcode = '22023';
  end if;

  if v_target.status = 'suspended' and p_status <> 'active' then
    raise exception 'A suspended account can only be reactivated'
      using errcode = '22023';
  end if;

  if p_status <> 'active' and char_length(v_reason) < 5 then
    raise exception 'Give a reason of at least 5 characters' using errcode = '22023';
  end if;

  v_org := coalesce(v_target.org_id, app.active_org_id(), app.default_org_id());

  v_is_sa := app.has_role('super_admin');
  v_is_office := app.is_org_office(v_org);
  v_is_chair := app.is_org_chair(v_org);

  if not (v_is_sa or v_is_office or v_is_chair) then
    raise exception 'You cannot change this account''s status'
      using errcode = '42501';
  end if;

  select exists (
    select 1
    from public.user_roles ur
    where ur.user_id = p_user
      and ur.role_key = 'super_admin'
      and (ur.expires_at is null or ur.expires_at > now())
  ) into v_target_is_sa;

  -- A live chair seat anywhere is the chair's authority; the legacy global role
  -- is the bridge only while the target's org has no live seat for it. Checking
  -- every org means an office in org A cannot block a person who chairs org B.
  select exists (
    select 1
    from public.org_role_seats s
    where s.role_key = 'chair'
      and s.holder_id = p_user
      and s.starts_on <= current_date
      and (s.ends_on is null or s.ends_on > current_date)
  ) or (
    not exists (
      select 1
      from public.org_role_seats s
      where s.org_id = v_org
        and s.role_key = 'chair'
        and s.starts_on <= current_date
        and (s.ends_on is null or s.ends_on > current_date)
    )
    and exists (
      select 1
      from public.user_roles ur
      where ur.user_id = p_user
        and ur.role_key = 'chair'
        and (ur.expires_at is null or ur.expires_at > now())
    )
  ) into v_target_is_chair;

  select exists (
    select 1
    from public.org_role_seats s
    where s.role_key = 'office'
      and s.holder_id = p_user
      and s.starts_on <= current_date
      and (s.ends_on is null or s.ends_on > current_date)
  ) or (
    not exists (
      select 1
      from public.org_role_seats s
      where s.org_id = v_org
        and s.role_key = 'office'
        and s.starts_on <= current_date
        and (s.ends_on is null or s.ends_on > current_date)
    )
    and exists (
      select 1
      from public.user_roles ur
      where ur.user_id = p_user
        and ur.role_key = 'office'
        and (ur.expires_at is null or ur.expires_at > now())
    )
  ) into v_target_is_office;

  -- A super administrator account is the platform role's own; only a platform
  -- super administrator may act on it.
  if v_target_is_sa and not v_is_sa then
    raise exception 'Only a platform super administrator may change a super administrator account'
      using errcode = '42501';
  end if;

  -- The chair seat is the org's final authority. The office may not act on it.
  if v_target_is_chair and not v_is_sa then
    raise exception 'Only a platform super administrator may change the chair''s account status'
      using errcode = '42501';
  end if;

  -- Office seat: hold, block and release; suspension is platform-only.
  if v_is_office and not v_is_sa then
    if p_status = 'suspended' then
      raise exception 'Only a platform super administrator may suspend an account'
        using errcode = '42501';
    end if;
  end if;

  -- Chair seat only: hold an active account, release an on_hold account.
  if v_is_chair and not v_is_sa and not v_is_office then
    if v_target_is_chair or v_target_is_sa then
      raise exception 'The chair may only hold or release a non-admin account'
        using errcode = '42501';
    end if;

    if not (
      (p_status = 'on_hold' and v_target.status = 'active')
      or (p_status = 'active' and v_target.status = 'on_hold')
    ) then
      raise exception 'The chair may only hold or release an on-hold account'
        using errcode = '42501';
    end if;
  end if;

  -- Alumni is a graduation, not a removal: it starts from active, and a seat
  -- must be handed over first so the org never silently loses its authority.
  if p_status = 'alumni' then
    if v_target.status <> 'active' then
      raise exception 'Only an active account can become alumni'
        using errcode = '22023';
    end if;

    if v_target_is_chair or v_target_is_office then
      raise exception 'Transfer the office and chair seats before marking this account alumni'
        using errcode = '22023';
    end if;
  end if;

  -- The last active super administrator is never held, blocked or suspended.
  if v_target_is_sa and p_status <> 'active' then
    select count(distinct ur.user_id)::int
      into v_other_sa
      from public.user_roles ur
      join public.profiles p on p.id = ur.user_id
     where ur.role_key = 'super_admin'
       and (ur.expires_at is null or ur.expires_at > now())
       and p.status = 'active'
       and ur.user_id <> p_user;

    if v_other_sa = 0 then
      raise exception 'The last active super administrator cannot be held, blocked or suspended'
        using errcode = '42501';
    end if;
  end if;

  update public.profiles p
     set status = p_status,
         updated_at = now()
   where p.id = p_user
     and p.status = v_target.status
  returning p.id into v_updated;

  if v_updated is null then
    raise exception 'This account changed while you were editing it'
      using errcode = '40001';
  end if;

  -- Alumni also ends the live memberships, so the person no longer holds org
  -- authority after graduation. The seat refusal above guarantees there is no
  -- live seat to strand.
  if p_status = 'alumni' then
    update public.org_memberships m
       set status = 'alumni',
           effective_to = greatest(
             m.effective_from,
             least(coalesce(m.effective_to, current_date), current_date)
           ),
           updated_at = now()
     where m.user_id = p_user
       and m.status = 'active';
  end if;

  v_actor_role := case
    when v_is_sa then 'super_admin'
    when v_is_office then 'office'
    else 'chair'
  end;

  insert into public.audit_log (
    actor_id, actor_role, action, entity_type, entity_id, before, after, org_id
  ) values (
    v_uid,
    v_actor_role,
    'account.status.change',
    'profile',
    p_user::text,
    jsonb_build_object('status', v_target.status),
    jsonb_build_object(
      'status', p_status,
      'reason', nullif(v_reason, ''),
      'target_email', v_target.email
    ),
    v_org
  );

  return p_status;
end;
$$;


--
-- Name: FUNCTION set_account_status(p_user uuid, p_status public.profile_status, p_reason text, p_expected_status public.profile_status); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.set_account_status(p_user uuid, p_status public.profile_status, p_reason text, p_expected_status public.profile_status) IS 'The single writer of profiles.status: five-state lifecycle, compare-and-set, chair protection, last-super-admin guard and the account.status.change audit row in one transaction.';


--
-- Name: set_org_active(uuid, boolean, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.set_org_active(p_org uuid, p_active boolean, p_reason text) RETURNS boolean
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
declare
  v_uid    uuid := auth.uid();
  v_reason text := btrim(coalesce(p_reason, ''));
  v_org    public.org_units%rowtype;
  v_action text;
begin
  if v_uid is null then
    raise exception 'Not authenticated' using errcode = '28000';
  end if;

  if not app.has_role('super_admin') then
    raise exception 'Only the platform super administrator may change an organisation''s state'
      using errcode = '42501';
  end if;

  if p_org is null then
    raise exception 'Choose an organisation' using errcode = '22023';
  end if;

  if p_active is null then
    raise exception 'Choose whether the organisation is active' using errcode = '22023';
  end if;

  if char_length(v_reason) < 5 then
    raise exception 'Give a reason of at least 5 characters' using errcode = '22023';
  end if;

  select *
    into v_org
    from public.org_units o
   where o.id = p_org;

  if not found then
    raise exception 'That organisation does not exist' using errcode = '22023';
  end if;

  if not p_active and p_org = app.default_org_id() then
    raise exception 'The home organisation cannot be deactivated'
      using errcode = '22023';
  end if;

  if v_org.active = p_active then
    return false;
  end if;

  update public.org_units
     set active = p_active,
         updated_at = now()
   where id = p_org;

  v_action := case when p_active then 'org.activate' else 'org.deactivate' end;

  insert into public.audit_log (
    actor_id, actor_role, action, entity_type, entity_id, before, after, org_id
  ) values (
    v_uid,
    'super_admin',
    v_action,
    'org_unit',
    p_org::text,
    jsonb_build_object('active', v_org.active, 'code', v_org.code),
    jsonb_build_object('active', p_active, 'code', v_org.code, 'reason', v_reason),
    p_org
  );

  return true;
end;
$$;


--
-- Name: FUNCTION set_org_active(p_org uuid, p_active boolean, p_reason text); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.set_org_active(p_org uuid, p_active boolean, p_reason text) IS 'Activates or deactivates one organisation with a reason and an audit row. Never touches accounts, passwords or mailboxes.';


--
-- Name: setup_org(text, text, text, uuid, text, uuid, uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.setup_org(p_code text, p_name text, p_kind text, p_parent uuid, p_logo_path text, p_office_holder uuid, p_chair_holder uuid) RETURNS uuid
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $_$
declare
  v_uid            uuid := auth.uid();
  v_code           text := btrim(coalesce(p_code, ''));
  v_name           text := btrim(coalesce(p_name, ''));
  v_logo           text := nullif(btrim(coalesce(p_logo_path, '')), '');
  v_org            uuid;
  v_existing_id    uuid;
  v_holder         uuid;
  v_member_type    text;
begin
  if v_uid is null then
    raise exception 'Not authenticated' using errcode = '28000';
  end if;

  -- Platform administration is outside the org plane: only a super_admin.
  if not app.has_role('super_admin') then
    raise exception 'Only the platform super administrator may set up an organisation'
      using errcode = '42501';
  end if;

  if v_code !~ '^[A-Za-z0-9][A-Za-z0-9_-]{1,23}$' then
    raise exception 'Use 2-24 letters, digits, hyphens or underscores, starting with a letter or digit'
      using errcode = '22023';
  end if;

  if char_length(v_name) < 2 or char_length(v_name) > 160 then
    raise exception 'The organisation name must be between 2 and 160 characters'
      using errcode = '22023';
  end if;

  if p_kind is null or p_kind not in ('school', 'centre', 'institute') then
    raise exception 'The kind must be school, centre or institute'
      using errcode = '22023';
  end if;

  if v_logo is not null and char_length(v_logo) > 400 then
    raise exception 'The logo path is too long' using errcode = '22023';
  end if;

  if p_parent is not null
     and not exists (select 1 from public.org_units o where o.id = p_parent) then
    raise exception 'The parent organisation does not exist' using errcode = '22023';
  end if;

  if p_office_holder is null or p_chair_holder is null then
    raise exception 'Both the office holder and the chair holder are required'
      using errcode = '22023';
  end if;

  if p_office_holder = p_chair_holder then
    raise exception 'The office and chair seats must be held by different people'
      using errcode = '22023';
  end if;

  -- A duplicate code is refused; so is a second setup of a code that already
  -- completed one (the message tells the operator which case they hit).
  select o.id
    into v_existing_id
    from public.org_units o
   where o.code = v_code::citext
   limit 1;

  if v_existing_id is not null then
    if exists (
      select 1
        from public.org_units o
       where o.code = v_code::citext
         and o.setup_completed_at is not null
    ) then
      raise exception 'Organisation % already completed setup and cannot be set up again', v_code
        using errcode = '55000';
    end if;

    raise exception 'An organisation with code % already exists', v_code
      using errcode = '23505';
  end if;

  if not exists (
    select 1 from public.profiles p
     where p.id = p_office_holder and p.status = 'active'
  ) then
    raise exception 'The office holder must have an active profile'
      using errcode = '22023';
  end if;

  if not exists (
    select 1 from public.profiles p
     where p.id = p_chair_holder and p.status = 'active'
  ) then
    raise exception 'The chair holder must have an active profile'
      using errcode = '22023';
  end if;

  if not exists (
    select 1
      from public.user_roles ur
     where ur.user_id = p_chair_holder
       and ur.role_key = 'prof'
       and (ur.expires_at is null or ur.expires_at > now())
  ) then
    raise exception 'The chair holder must hold the professor role'
      using errcode = '22023';
  end if;

  insert into public.org_units (code, name, kind, parent_id, logo_path)
  values (v_code, v_name, p_kind, p_parent, v_logo)
  returning id into v_org;

  -- Memberships are what grant org-scoped reads; a profile home org is not
  -- authority. The first live membership of a holder stays primary.
  foreach v_holder in array array[p_office_holder, p_chair_holder]
  loop
    if not exists (
      select 1
        from public.org_memberships m
       where m.org_id = v_org
         and m.user_id = v_holder
         and m.status = 'active'
    ) then
      v_member_type := case
        when exists (
          select 1 from public.user_roles ur
           where ur.user_id = v_holder
             and ur.role_key in ('prof', 'chair')
             and (ur.expires_at is null or ur.expires_at > now())
        ) then 'faculty'
        when exists (
          select 1 from public.user_roles ur
           where ur.user_id = v_holder
             and ur.role_key in ('office', 'super_admin')
             and (ur.expires_at is null or ur.expires_at > now())
        ) then 'staff'
        when exists (
          select 1 from public.user_roles ur
           where ur.user_id = v_holder
             and ur.role_key in (
               'phd', 'iphd', 'joint_phd', 'mtech', 'mtech_coursework', 'btech', 'msc'
             )
             and (ur.expires_at is null or ur.expires_at > now())
        ) then 'scholar'
        when exists (
          select 1 from public.user_roles ur
           where ur.user_id = v_holder
             and ur.role_key = 'project_staff'
             and (ur.expires_at is null or ur.expires_at > now())
        ) then 'project_staff'
        when exists (
          select 1 from public.user_roles ur
           where ur.user_id = v_holder
             and ur.role_key = 'intern'
             and (ur.expires_at is null or ur.expires_at > now())
        ) then 'intern'
        else 'staff'
      end;

      insert into public.org_memberships (
        org_id, user_id, member_type, is_primary, status, effective_from
      ) values (
        v_org,
        v_holder,
        v_member_type,
        not exists (
          select 1
            from public.org_memberships m
           where m.user_id = v_holder
             and m.is_primary
             and m.status = 'active'
             and m.effective_to is null
        ),
        'active',
        current_date
      );
    end if;
  end loop;

  -- One live seat per (org, role), enforced by the exclusion constraint and the
  -- one-open-seat index; a new org has neither row yet.
  insert into public.org_role_seats (org_id, role_key, holder_id, starts_on, created_by)
  values
    (v_org, 'office', p_office_holder, current_date, v_uid),
    (v_org, 'chair',  p_chair_holder,  current_date, v_uid);

  update public.org_units
     set setup_completed_at = now(),
         setup_by = v_uid,
         updated_at = now()
   where id = v_org;

  insert into public.audit_log (
    actor_id, actor_role, action, entity_type, entity_id, after, org_id
  ) values (
    v_uid,
    'super_admin',
    'org.setup',
    'org_unit',
    v_org::text,
    jsonb_build_object(
      'code', v_code,
      'name', v_name,
      'kind', p_kind,
      'parent_id', p_parent,
      'logo_path', v_logo,
      'office_holder', p_office_holder,
      'chair_holder', p_chair_holder,
      'mailbox_created', false,
      'account_created', false
    ),
    v_org
  );

  return v_org;
end;
$_$;


--
-- Name: FUNCTION setup_org(p_code text, p_name text, p_kind text, p_parent uuid, p_logo_path text, p_office_holder uuid, p_chair_holder uuid); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.setup_org(p_code text, p_name text, p_kind text, p_parent uuid, p_logo_path text, p_office_holder uuid, p_chair_holder uuid) IS 'One-time organisation setup: org row, office/chair seats and holder memberships. Never creates an account, password or mailbox.';


--
-- Name: submit_leave(uuid, date, date, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.submit_leave(p_request uuid, p_starts_on date DEFAULT NULL::date, p_ends_on date DEFAULT NULL::date, p_reason text DEFAULT NULL::text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
declare
  v_actor uuid := auth.uid();
  r public.leave_requests;
  v_attempt int;
  v_status public.leave_status;
  v_chair_applicant boolean;
  v_digest text;
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
begin
  if v_actor is null then
    raise exception 'Not authenticated' using errcode = '28000';
  end if;

  select * into r from public.leave_requests where id = p_request for update;
  if not found then
    raise exception 'That leave request no longer exists.' using errcode = 'P0001';
  end if;

  if v_actor <> r.applicant_id
     and not app.has_role_for(v_actor, 'super_admin')
     and not app.has_org_role_for(r.org_id, 'office', v_actor) then
    raise exception 'Only the applicant or the CQST office may submit this request.'
      using errcode = '42501';
  end if;

  if app.is_frozen('leave', r.applicant_id) then
    raise exception 'Leave is frozen for this person. The CQST office must reopen the window first.'
      using errcode = '42501';
  end if;

  -- A correction carries the new terms. Only a returned request may change
  -- them; a draft was written in one go by the form. Half-days are retired.
  perform set_config('app.leave_rpc', 'on', true);

  if r.status = 'returned' then
    if p_starts_on is null or p_ends_on is null then
      raise exception 'Choose the corrected dates before resubmitting.' using errcode = 'P0001';
    end if;
    if p_ends_on < p_starts_on then
      raise exception 'The end date cannot be before the start date.' using errcode = 'P0001';
    end if;

    update public.leave_requests
       set starts_on = p_starts_on,
           ends_on = p_ends_on,
           half_day_start = false,
           half_day_end = false,
           reason = coalesce(v_reason, reason)
     where id = r.id;

    select * into r from public.leave_requests where id = r.id;
  end if;

  perform app.validate_leave_submission(p_request);

  v_status := r.status;
  v_attempt := case when r.status = 'returned' then r.attempt + 1 else r.attempt end;
  v_chair_applicant := app.has_role_for(r.applicant_id, 'chair');

  perform set_config('app.leave_rpc', 'on', true);

  update public.leave_requests
     set status = 'advisor_review',
         current_stage = 1,
         submitted_at = now(),
         attempt = v_attempt,
         decided_at = null,
         cancelled_at = null,
         cancellation_reason = null,
         sanctioning_authority = case
           when v_chair_applicant then 'dean_academics'
           when r.leave_type in ('personal', 'casual', 'vacation') then 'chair'
           else 'dean_academics'
         end
   where id = r.id;

  -- The days trigger runs above this statement, so seal the row afterwards.
  update public.leave_requests
     set integrity_hash = app.leave_request_digest(id)
   where id = r.id
  returning integrity_hash into v_digest;

  perform app.write_leave_audit(
    v_actor,
    case when v_status = 'returned' then 'leave.resubmit' else 'leave.submit' end,
    r.id,
    r.org_id,
    jsonb_build_object('status', v_status, 'attempt', r.attempt),
    jsonb_build_object(
      'status', 'advisor_review',
      'attempt', v_attempt,
      'submitted_digest', v_digest
    )
  );

  -- Do not leave the workflow flag set: it is transaction-local, and a later
  -- direct write in the same transaction (a batch job or a test harness) must
  -- still be refused by the guard above.
  perform set_config('app.leave_rpc', '', true);

  return jsonb_build_object(
    'id', r.id,
    'ref', r.ref,
    'status', 'advisor_review',
    'current_stage', 1,
    'attempt', v_attempt,
    'integrity_hash', v_digest
  );
end;
$$;


--
-- Name: FUNCTION submit_leave(p_request uuid, p_starts_on date, p_ends_on date, p_reason text); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.submit_leave(p_request uuid, p_starts_on date, p_ends_on date, p_reason text) IS 'Validate and submit (or correct and resubmit) a request; writes the audit row and integrity hash.';


--
-- Name: transfer_chair(uuid, text, uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.transfer_chair(p_target uuid, p_reason text, p_org uuid DEFAULT NULL::uuid) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
declare
  v_uid         uuid := auth.uid();
  v_reason      text := btrim(coalesce(p_reason, ''));
  v_org         uuid;
  v_org_code    text;
  v_target_stat public.profile_status;
  v_seat        public.org_role_seats%rowtype;
  v_seat_id     uuid;
  v_outgoing    uuid[] := '{}'::uuid[];
  v_actor_role  text;
begin
  if v_uid is null then
    raise exception 'Not authenticated' using errcode = '28000';
  end if;

  if not app.is_member() then
    raise exception 'Forbidden' using errcode = '42501';
  end if;

  -- Argument validation first: an actor may not move the chair onto itself, and
  -- the move always carries a written reason.
  if p_target is null or p_target = v_uid then
    raise exception 'Cannot transfer the chair role to yourself'
      using errcode = '22023';
  end if;

  if char_length(v_reason) < 5 then
    raise exception 'Reason must be at least 5 characters'
      using errcode = '22023';
  end if;

  -- Resolve the org whose chair moves: the named org, else the target's primary
  -- active membership, else the caller's active/default org.
  if p_org is not null then
    select o.id, o.code
      into v_org, v_org_code
      from public.org_units o
     where o.id = p_org
       and o.active;

    if v_org is null then
      raise exception 'That organisation is not active' using errcode = '22023';
    end if;
  else
    select m.org_id
      into v_org
      from public.org_memberships m
     where m.user_id = p_target
       and m.status = 'active'
       and m.effective_from <= current_date
       and (m.effective_to is null or m.effective_to >= current_date)
     order by m.is_primary desc, m.effective_from desc, m.created_at asc
     limit 1;

    v_org := coalesce(v_org, app.active_org_id(), app.default_org_id());

    select o.code into v_org_code
      from public.org_units o
     where o.id = v_org;
  end if;

  if v_org is null then
    raise exception 'No organisation resolved for the chair transfer'
      using errcode = '22023';
  end if;

  -- ── M1 ────────────────────────────────────────────────────────────────────
  -- The chair seat is the chair's to move. The office helper is deliberately
  -- absent from this gate: the office keeps the office seat, through
  -- `transfer_org_seat(..., 'office', ...)`. This runs before the target checks
  -- so an unauthorised caller cannot learn the target's rank or status from the
  -- error it gets, and cannot reach the no-op early return below.
  if not coalesce(app.has_role('super_admin') or app.is_org_chair(v_org), false) then
    raise exception 'The chair seat may only be transferred by the current chair of % or a platform super_admin',
      coalesce(v_org_code, 'that organisation')
      using errcode = '42501';
  end if;

  select p.status into v_target_stat
    from public.profiles p
   where p.id = p_target;

  if not found or v_target_stat <> 'active' then
    raise exception 'Target account must be active' using errcode = '22023';
  end if;

  if not exists (
    select 1
    from public.org_memberships m
    where m.org_id = v_org
      and m.user_id = p_target
      and m.status = 'active'
      and m.effective_from <= current_date
      and (m.effective_to is null or m.effective_to >= current_date)
  ) then
    raise exception 'The new chair must be an active member of %',
      coalesce(v_org_code, 'the organisation')
      using errcode = '22023';
  end if;

  if not exists (
    select 1
    from public.user_roles ur
    where ur.user_id = p_target
      and ur.role_key = 'prof'
      and (ur.expires_at is null or ur.expires_at > now())
  ) then
    raise exception 'Target must hold the professor role' using errcode = '22023';
  end if;

  if exists (
    select 1
    from public.user_roles ur
    where ur.user_id = p_target
      and ur.role_key in ('chair', 'super_admin')
      and (ur.expires_at is null or ur.expires_at > now())
  ) then
    raise exception 'Target already holds chair or super_admin' using errcode = '22023';
  end if;

  if exists (
    select 1
    from public.org_role_seats s
    where s.org_id = v_org
      and s.role_key = 'chair'
      and s.holder_id = p_target
      and s.starts_on <= current_date
      and (s.ends_on is null or s.ends_on > current_date)
  ) then
    return;
  end if;

  v_actor_role := case
    when app.has_role('super_admin') then 'super_admin'
    else 'chair'
  end;

  -- A chair held through the legacy marker has no seat row to close, so the
  -- seat loop cannot record it. The acting chair is the outgoing holder; add it
  -- so `sync_legacy_seat_marker` gives it `prof` back (0021 exclusivity).
  if app.is_org_chair(v_org) then
    v_outgoing := array_append(v_outgoing, v_uid);
  end if;

  for v_seat in
    select *
    from public.org_role_seats s
    where s.org_id = v_org
      and s.role_key = 'chair'
      and (s.ends_on is null or s.ends_on > current_date)
    for update
  loop
    if v_seat.holder_id is not null then
      v_outgoing := array_append(v_outgoing, v_seat.holder_id);
    end if;

    update public.org_role_seats
       set ends_on = case
             when v_seat.starts_on >= current_date then v_seat.starts_on
             else current_date
           end,
           updated_at = now()
     where id = v_seat.id;
  end loop;

  insert into public.org_role_seats (
    org_id, role_key, holder_id, starts_on, created_by
  ) values (
    v_org, 'chair', p_target, current_date, v_uid
  )
  returning id into v_seat_id;

  -- CQST only: the global `chair` marker follows the seat and the outgoing
  -- holder regains `prof`. A second org's chair never edits the CQST marker.
  perform app.sync_legacy_seat_marker(v_org, 'chair', p_target, v_uid, v_outgoing);

  insert into public.audit_log (
    actor_id, actor_role, action, entity_type, entity_id,
    before, after, org_id
  ) values (
    v_uid,
    v_actor_role,
    'org.seat.transfer',
    'org_role_seat',
    v_seat_id::text,
    jsonb_build_object(
      'org_id', v_org,
      'org_code', v_org_code,
      'role_key', 'chair',
      'outgoing_holder_ids', to_jsonb(v_outgoing)
    ),
    jsonb_build_object(
      'org_id', v_org,
      'org_code', v_org_code,
      'role_key', 'chair',
      'incoming_holder_id', p_target,
      'outgoing_holder_ids', to_jsonb(v_outgoing),
      'reason', v_reason
    ),
    v_org
  );
end;
$$;


--
-- Name: FUNCTION transfer_chair(p_target uuid, p_reason text, p_org uuid); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.transfer_chair(p_target uuid, p_reason text, p_org uuid) IS 'Moves the chair seat of one org. Only the live chair of that org or a platform super_admin may call it (0071: an office seat no longer may); the office moves the office seat through transfer_org_seat(). Keeps the CQST legacy marker, professor retention and the audit row in the same transaction. Never touches accounts, passwords or mailboxes.';


--
-- Name: transfer_org_seat(uuid, text, uuid, date, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.transfer_org_seat(p_org uuid, p_role text, p_holder uuid, p_effective_on date DEFAULT CURRENT_DATE, p_reason text DEFAULT NULL::text) RETURNS uuid
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
begin
  perform app.assert_seat_target(p_org, p_role, p_holder, p_effective_on);
  return public.app_transfer_org_seat(p_org, p_role, p_holder, p_effective_on, p_reason);
end;
$$;


--
-- Name: FUNCTION transfer_org_seat(p_org uuid, p_role text, p_holder uuid, p_effective_on date, p_reason text); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.transfer_org_seat(p_org uuid, p_role text, p_holder uuid, p_effective_on date, p_reason text) IS 'Validates the incoming holder against the seat eligibility rule, then runs the atomic 0054 transfer (0074).';


--
-- Name: update_meeting(uuid, text, text, timestamp with time zone, timestamp with time zone, uuid, text, uuid[]); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.update_meeting(p_meeting_id uuid, p_title text, p_agenda text, p_starts_at timestamp with time zone, p_ends_at timestamp with time zone, p_room_id uuid, p_join_url text, p_invitees uuid[]) RETURNS jsonb
    LANGUAGE sql SECURITY DEFINER
    SET search_path TO 'public', 'app', 'extensions', 'pg_temp'
    AS $$ select app.update_meeting(p_meeting_id, p_title, p_agenda, p_starts_at, p_ends_at, p_room_id, p_join_url, p_invitees) $$;


--
-- Name: FUNCTION update_meeting(p_meeting_id uuid, p_title text, p_agenda text, p_starts_at timestamp with time zone, p_ends_at timestamp with time zone, p_room_id uuid, p_join_url text, p_invitees uuid[]); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.update_meeting(p_meeting_id uuid, p_title text, p_agenda text, p_starts_at timestamp with time zone, p_ends_at timestamp with time zone, p_room_id uuid, p_join_url text, p_invitees uuid[]) IS 'PostgREST-facing wrapper for app.update_meeting (0077).';


--
-- Name: verify_approval_chain(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.verify_approval_chain(p_request uuid) RETURNS TABLE(ok boolean, broken_at uuid)
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
declare
  v_uid      uuid := auth.uid();
  v_prev     text;
  v_expected text;
  v_legacy   text;
  v_row      record;
begin
  if v_uid is null then
    raise exception 'Not authenticated' using errcode = '28000';
  end if;

  if not app.can_access_portal() then
    raise exception 'Forbidden' using errcode = '42501';
  end if;

  if not app.can_view_leave(p_request) then
    raise exception 'Not authorised to verify this request' using errcode = '42501';
  end if;

  v_prev := null;

  for v_row in
    select a.id,
           a.request_id,
           a.stage,
           a.attempt,
           a.approver_id,
           a.decision,
           a.comments,
           a.decided_at,
           a.signature_hash,
           a.prev_chain_hash,
           a.request_digest
    from public.leave_approvals a
    where a.request_id = p_request
    order by a.seq asc
  loop
    v_legacy := app.approval_signature_v1(
      v_row.request_id, v_row.stage, v_row.attempt, v_row.approver_id,
      v_row.decision, v_row.comments, v_row.decided_at, v_prev
    );

    v_expected := app.approval_signature_v2(
      v_row.request_id, v_row.stage, v_row.attempt, v_row.approver_id,
      v_row.decision, v_row.comments, v_row.decided_at, v_prev, v_row.request_digest
    );

    if (v_expected is distinct from v_row.signature_hash
        and v_legacy is distinct from v_row.signature_hash)
       or v_row.prev_chain_hash is distinct from v_prev then
      return query select false, v_row.id;
      return;
    end if;

    v_prev := v_row.signature_hash;
  end loop;

  return query select true, null::uuid;
end;
$$;


--
-- Name: FUNCTION verify_approval_chain(p_request uuid); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.verify_approval_chain(p_request uuid) IS 'Recomputes the approval hash chain for a leave request (PLAN §4.2.3).';


--
-- Name: withdraw_leave(uuid, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.withdraw_leave(p_request uuid, p_reason text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
declare
  v_actor uuid := auth.uid();
  r public.leave_requests;
  v_reason text := btrim(coalesce(p_reason, ''));
begin
  if v_actor is null then
    raise exception 'Not authenticated' using errcode = '28000';
  end if;
  if char_length(v_reason) < 5 then
    raise exception 'Say why you are withdrawing the request.' using errcode = 'P0001';
  end if;

  select * into r from public.leave_requests where id = p_request for update;
  if not found then
    raise exception 'That request no longer exists.' using errcode = 'P0001';
  end if;

  if r.applicant_id <> v_actor then
    raise exception 'Only the applicant can withdraw a request.' using errcode = '42501';
  end if;

  if app.is_frozen('leave', r.applicant_id) then
    raise exception 'Leave is frozen for this person. The CQST office must reopen the window first.'
      using errcode = '42501';
  end if;

  if r.status not in ('draft', 'returned', 'advisor_review') then
    if r.status = 'chair_review' then
      raise exception 'A request already with the Chairperson cannot be withdrawn from the portal. Contact the CQST office.'
        using errcode = 'P0001';
    end if;
    raise exception 'Only a draft, a returned request or one with your advisor can be withdrawn.'
      using errcode = 'P0001';
  end if;

  perform set_config('app.leave_rpc', 'on', true);

  update public.leave_requests
     set status = 'withdrawn',
         current_stage = 0,
         cancelled_at = now(),
         cancellation_reason = v_reason
   where id = r.id;

  perform app.write_leave_audit(
    v_actor,
    'leave.withdraw',
    r.id,
    r.org_id,
    jsonb_build_object('status', r.status, 'current_stage', r.current_stage),
    jsonb_build_object('status', 'withdrawn', 'reason', v_reason)
  );

  perform set_config('app.leave_rpc', '', true);

  return jsonb_build_object('id', r.id, 'status', 'withdrawn');
end;
$$;


--
-- Name: FUNCTION withdraw_leave(p_request uuid, p_reason text); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.withdraw_leave(p_request uuid, p_reason text) IS 'Applicant withdrawal with the audit row in the same transaction.';


--
-- Name: write_audit(text, text, text, jsonb, jsonb, uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.write_audit(p_action text, p_entity_type text, p_entity_id text DEFAULT NULL::text, p_before jsonb DEFAULT NULL::jsonb, p_after jsonb DEFAULT NULL::jsonb, p_org_id uuid DEFAULT NULL::uuid) RETURNS bigint
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'extensions', 'pg_temp'
    AS $$
declare
  v_uid uuid := auth.uid();
  v_org uuid;
  v_id  bigint;
begin
  if v_uid is null then
    raise exception 'Not authenticated' using errcode = '28000';
  end if;

  if coalesce(btrim(p_action), '') = '' then
    raise exception 'An audit action is required' using errcode = '22023';
  end if;

  if coalesce(btrim(p_entity_type), '') = '' then
    raise exception 'An audit entity type is required' using errcode = '22023';
  end if;

  if p_org_id is not null
     and not (app.has_role('super_admin') or app.is_org_member(p_org_id)) then
    raise exception 'You cannot write an audit row for that organisation'
      using errcode = '42501';
  end if;

  v_org := coalesce(
    p_org_id,
    app.active_org_id(),
    case
      when app.has_role('super_admin') then null
      else app.default_org_id()
    end
  );

  insert into public.audit_log (
    actor_id, actor_role, action, entity_type, entity_id,
    before, after, org_id
  ) values (
    v_uid,
    app.primary_role_for(v_uid),
    btrim(p_action),
    btrim(p_entity_type),
    p_entity_id,
    p_before,
    p_after,
    v_org
  )
  returning id into v_id;

  return v_id;
end;
$$;


--
-- Name: FUNCTION write_audit(p_action text, p_entity_type text, p_entity_id text, p_before jsonb, p_after jsonb, p_org_id uuid); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.write_audit(p_action text, p_entity_type text, p_entity_id text, p_before jsonb, p_after jsonb, p_org_id uuid) IS 'The supported client-facing audit writer: derives actor_id = auth.uid(), stamps the org and validates the actor''s membership.';


SET default_tablespace = '';

SET default_table_access_method = heap;

--
-- Name: academic_calendar_items; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.academic_calendar_items (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    item_type text NOT NULL,
    title text NOT NULL,
    description text,
    starts_on date NOT NULL,
    ends_on date NOT NULL,
    target_group_id uuid,
    target_roles text[] DEFAULT '{}'::text[] NOT NULL,
    notify_email boolean DEFAULT true NOT NULL,
    created_by uuid NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    org_id uuid DEFAULT COALESCE(app.active_org_id(), app.default_org_id()),
    CONSTRAINT academic_calendar_items_check CHECK ((ends_on >= starts_on)),
    CONSTRAINT academic_calendar_items_item_type_check CHECK ((item_type = ANY (ARRAY['holiday'::text, 'deadline'::text, 'exam'::text, 'notice'::text]))),
    CONSTRAINT academic_calendar_items_title_check CHECK (((char_length(TRIM(BOTH FROM title)) >= 2) AND (char_length(title) <= 200)))
);

ALTER TABLE ONLY public.academic_calendar_items FORCE ROW LEVEL SECURITY;


--
-- Name: advisor_assignments; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.advisor_assignments (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    student_id uuid NOT NULL,
    advisor_id uuid NOT NULL,
    is_primary boolean DEFAULT false NOT NULL,
    effective_from date DEFAULT CURRENT_DATE NOT NULL,
    effective_to date,
    created_by uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    status text DEFAULT 'accepted'::text NOT NULL,
    responded_at timestamp with time zone,
    requested_by uuid,
    CONSTRAINT advisor_assignments_status_check CHECK ((status = ANY (ARRAY['pending'::text, 'accepted'::text, 'declined'::text]))),
    CONSTRAINT advisor_effective_range CHECK (((effective_to IS NULL) OR (effective_to >= effective_from))),
    CONSTRAINT advisor_not_self CHECK ((student_id <> advisor_id))
);

ALTER TABLE ONLY public.advisor_assignments FORCE ROW LEVEL SECURITY;


--
-- Name: announcement_reads; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.announcement_reads (
    announcement_id uuid NOT NULL,
    user_id uuid NOT NULL,
    read_at timestamp with time zone DEFAULT now() NOT NULL
);

ALTER TABLE ONLY public.announcement_reads FORCE ROW LEVEL SECURITY;


--
-- Name: announcement_targets; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.announcement_targets (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    announcement_id uuid NOT NULL,
    target_type text NOT NULL,
    target_value text,
    CONSTRAINT announcement_targets_type CHECK ((target_type = ANY (ARRAY['all'::text, 'role'::text, 'user'::text, 'advisor_group'::text, 'project'::text])))
);

ALTER TABLE ONLY public.announcement_targets FORCE ROW LEVEL SECURITY;


--
-- Name: announcements; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.announcements (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    slug text,
    title text NOT NULL,
    body_md text NOT NULL,
    kind text DEFAULT 'news'::text NOT NULL,
    audience text DEFAULT 'all'::text NOT NULL,
    cover_path text,
    pinned boolean DEFAULT false NOT NULL,
    status text DEFAULT 'draft'::text NOT NULL,
    published_at timestamp with time zone,
    expires_at timestamp with time zone,
    created_by uuid NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    org_id uuid DEFAULT COALESCE(app.active_org_id(), app.default_org_id()),
    CONSTRAINT announcements_audience CHECK ((audience = ANY (ARRAY['all'::text, 'role'::text, 'advisor_group'::text, 'project'::text, 'list'::text]))),
    CONSTRAINT announcements_kind CHECK ((kind = ANY (ARRAY['news'::text, 'notice'::text, 'urgent'::text, 'digest'::text, 'changelog'::text]))),
    CONSTRAINT announcements_status CHECK ((status = ANY (ARRAY['draft'::text, 'scheduled'::text, 'published'::text, 'archived'::text])))
);

ALTER TABLE ONLY public.announcements FORCE ROW LEVEL SECURITY;


--
-- Name: CONSTRAINT announcements_kind ON announcements; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON CONSTRAINT announcements_kind ON public.announcements IS 'Announcement kinds. `changelog` is reserved for the platform console.';


--
-- Name: app_settings; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.app_settings (
    key text NOT NULL,
    value jsonb NOT NULL,
    description text,
    updated_by uuid,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);

ALTER TABLE ONLY public.app_settings FORCE ROW LEVEL SECURITY;


--
-- Name: audit_log; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.audit_log (
    id bigint NOT NULL,
    actor_id uuid,
    actor_role text,
    action text NOT NULL,
    entity_type text NOT NULL,
    entity_id text,
    before jsonb,
    after jsonb,
    ip_hash text,
    ua_hash text,
    request_id text,
    prev_hash text,
    hash text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    org_id uuid DEFAULT COALESCE(app.active_org_id(), app.default_org_id())
);

ALTER TABLE ONLY public.audit_log FORCE ROW LEVEL SECURITY;


--
-- Name: audit_log_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.audit_log_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: audit_log_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.audit_log_id_seq OWNED BY public.audit_log.id;


--
-- Name: auth_events; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.auth_events (
    id bigint NOT NULL,
    user_id uuid,
    email public.citext,
    event text NOT NULL,
    outcome text DEFAULT 'success'::text NOT NULL,
    ip_hash text,
    ua_hash text,
    request_id text,
    metadata jsonb DEFAULT '{}'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

ALTER TABLE ONLY public.auth_events FORCE ROW LEVEL SECURITY;


--
-- Name: auth_events_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.auth_events_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: auth_events_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.auth_events_id_seq OWNED BY public.auth_events.id;


--
-- Name: booking_invites; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.booking_invites (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    booking_id uuid NOT NULL,
    guest_name text NOT NULL,
    guest_email text NOT NULL,
    invite_role text DEFAULT 'outsider'::text NOT NULL,
    qr_token text DEFAULT encode(public.gen_random_bytes(16), 'hex'::text) NOT NULL,
    checked_in_at timestamp with time zone,
    checked_in_by uuid,
    invited_by uuid NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    org_id uuid DEFAULT COALESCE(app.active_org_id(), app.default_org_id()),
    CONSTRAINT booking_invites_guest_name_check CHECK (((char_length(TRIM(BOTH FROM guest_name)) >= 2) AND (char_length(guest_name) <= 160))),
    CONSTRAINT booking_invites_invite_role_check CHECK ((invite_role = ANY (ARRAY['outsider'::text, 'viewer'::text, 'speaker'::text, 'dc'::text])))
);

ALTER TABLE ONLY public.booking_invites FORCE ROW LEVEL SECURITY;


--
-- Name: bug_reports; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.bug_reports (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    ref text,
    title text NOT NULL,
    description text NOT NULL,
    category text DEFAULT 'bug'::text NOT NULL,
    severity text DEFAULT 'normal'::text NOT NULL,
    page_url text,
    browser_info text,
    status text DEFAULT 'open'::text NOT NULL,
    created_by uuid NOT NULL,
    assigned_to uuid,
    resolution_note text,
    resolved_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    org_id uuid DEFAULT COALESCE(app.active_org_id(), app.default_org_id()),
    CONSTRAINT bug_reports_category_check CHECK ((category = ANY (ARRAY['bug'::text, 'feature'::text, 'performance'::text, 'access'::text, 'other'::text]))),
    CONSTRAINT bug_reports_description_check CHECK (((char_length(TRIM(BOTH FROM description)) >= 10) AND (char_length(description) <= 8000))),
    CONSTRAINT bug_reports_severity_check CHECK ((severity = ANY (ARRAY['low'::text, 'normal'::text, 'high'::text, 'critical'::text]))),
    CONSTRAINT bug_reports_status_check CHECK ((status = ANY (ARRAY['open'::text, 'triaged'::text, 'in_progress'::text, 'resolved'::text, 'closed'::text]))),
    CONSTRAINT bug_reports_title_check CHECK (((char_length(TRIM(BOTH FROM title)) >= 3) AND (char_length(title) <= 200)))
);

ALTER TABLE ONLY public.bug_reports FORCE ROW LEVEL SECURITY;


--
-- Name: calendar_subscriptions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.calendar_subscriptions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    token_hash text NOT NULL,
    label text,
    scope jsonb DEFAULT '{}'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    last_used_at timestamp with time zone,
    revoked_at timestamp with time zone
);

ALTER TABLE ONLY public.calendar_subscriptions FORCE ROW LEVEL SECURITY;


--
-- Name: chat_attachments; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.chat_attachments (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    message_id uuid NOT NULL,
    org_id uuid DEFAULT COALESCE(app.active_org_id(), app.default_org_id()) NOT NULL,
    storage_path text NOT NULL,
    file_name text NOT NULL,
    mime_type text NOT NULL,
    size_bytes bigint NOT NULL,
    uploaded_by uuid NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT chat_attachments_file_name_check CHECK (((char_length(file_name) >= 1) AND (char_length(file_name) <= 255))),
    CONSTRAINT chat_attachments_mime_type_check CHECK (((char_length(mime_type) >= 3) AND (char_length(mime_type) <= 160))),
    CONSTRAINT chat_attachments_size_bytes_check CHECK (((size_bytes >= 0) AND (size_bytes <= 10485760))),
    CONSTRAINT chat_attachments_storage_path_check CHECK (((char_length(btrim(storage_path)) >= 1) AND (char_length(btrim(storage_path)) <= 1024)))
);

ALTER TABLE ONLY public.chat_attachments FORCE ROW LEVEL SECURITY;


--
-- Name: chat_channel_members; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.chat_channel_members (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    channel_id uuid NOT NULL,
    user_id uuid NOT NULL,
    added_by uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    org_id uuid DEFAULT COALESCE(app.active_org_id(), app.default_org_id()),
    role text DEFAULT 'member'::text NOT NULL,
    last_read_at timestamp with time zone DEFAULT now(),
    muted_until timestamp with time zone,
    CONSTRAINT chat_channel_members_role_check CHECK ((role = ANY (ARRAY['owner'::text, 'member'::text])))
);

ALTER TABLE ONLY public.chat_channel_members FORCE ROW LEVEL SECURITY;


--
-- Name: chat_channels; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.chat_channels (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    name text,
    description text,
    group_id uuid,
    created_by uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    org_id uuid DEFAULT COALESCE(app.active_org_id(), app.default_org_id()),
    team_id uuid,
    kind text DEFAULT 'standard'::text NOT NULL,
    topic text,
    archived_at timestamp with time zone,
    last_message_at timestamp with time zone,
    dm_key text,
    CONSTRAINT chat_channels_dm_key_check CHECK (((dm_key IS NULL) OR (kind = ANY (ARRAY['dm'::text, 'group_dm'::text])))),
    CONSTRAINT chat_channels_kind_check CHECK ((kind = ANY (ARRAY['standard'::text, 'private'::text, 'dm'::text, 'group_dm'::text]))),
    CONSTRAINT chat_channels_kind_name_check CHECK (((kind = ANY (ARRAY['dm'::text, 'group_dm'::text])) OR (name IS NOT NULL))),
    CONSTRAINT chat_channels_name_check CHECK (((name IS NULL) OR ((char_length(btrim(name)) >= 2) AND (char_length(btrim(name)) <= 160)))),
    CONSTRAINT chat_channels_topic_check CHECK (((topic IS NULL) OR (char_length(topic) <= 500)))
);

ALTER TABLE ONLY public.chat_channels FORCE ROW LEVEL SECURITY;


--
-- Name: COLUMN chat_channels.dm_key; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.chat_channels.dm_key IS 'Canonical DM member-set key (dm:<sorted user ids>); NULL for team channels. Unique when present (0080).';


--
-- Name: chat_mentions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.chat_mentions (
    message_id uuid NOT NULL,
    user_id uuid NOT NULL,
    org_id uuid DEFAULT COALESCE(app.active_org_id(), app.default_org_id()) NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

ALTER TABLE ONLY public.chat_mentions FORCE ROW LEVEL SECURITY;


--
-- Name: chat_messages; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.chat_messages (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    channel_id uuid NOT NULL,
    sender_id uuid NOT NULL,
    body text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    org_id uuid DEFAULT COALESCE(app.active_org_id(), app.default_org_id()),
    parent_id uuid,
    subject text,
    importance text DEFAULT 'normal'::text NOT NULL,
    edited_at timestamp with time zone,
    deleted_at timestamp with time zone,
    kind text DEFAULT 'message'::text NOT NULL,
    reply_count integer DEFAULT 0 NOT NULL,
    last_reply_at timestamp with time zone,
    CONSTRAINT chat_messages_body_check CHECK (((char_length(btrim(body)) >= 1) AND (char_length(btrim(body)) <= 8000))),
    CONSTRAINT chat_messages_importance_check CHECK ((importance = ANY (ARRAY['normal'::text, 'high'::text, 'urgent'::text]))),
    CONSTRAINT chat_messages_kind_check CHECK ((kind = ANY (ARRAY['message'::text, 'system'::text]))),
    CONSTRAINT chat_messages_reply_count_check CHECK ((reply_count >= 0)),
    CONSTRAINT chat_messages_subject_check CHECK (((subject IS NULL) OR (char_length(subject) <= 200))),
    CONSTRAINT chat_messages_thread_check CHECK (((parent_id IS NULL) OR (parent_id <> id)))
);

ALTER TABLE ONLY public.chat_messages FORCE ROW LEVEL SECURITY;


--
-- Name: chat_pins; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.chat_pins (
    channel_id uuid NOT NULL,
    message_id uuid NOT NULL,
    org_id uuid DEFAULT COALESCE(app.active_org_id(), app.default_org_id()) NOT NULL,
    pinned_by uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

ALTER TABLE ONLY public.chat_pins FORCE ROW LEVEL SECURITY;


--
-- Name: chat_reactions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.chat_reactions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    message_id uuid NOT NULL,
    user_id uuid NOT NULL,
    org_id uuid DEFAULT COALESCE(app.active_org_id(), app.default_org_id()) NOT NULL,
    emoji text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT chat_reactions_emoji_check CHECK (((char_length(emoji) >= 1) AND (char_length(emoji) <= 32)))
);

ALTER TABLE ONLY public.chat_reactions FORCE ROW LEVEL SECURITY;


--
-- Name: chat_reports; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.chat_reports (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    message_id uuid NOT NULL,
    reporter_id uuid NOT NULL,
    reason text NOT NULL,
    status text DEFAULT 'open'::text NOT NULL,
    actioned_by uuid,
    actioned_at timestamp with time zone,
    action text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    org_id uuid DEFAULT COALESCE(app.active_org_id(), app.default_org_id()),
    CONSTRAINT chat_reports_reason_check CHECK (((char_length(TRIM(BOTH FROM reason)) >= 10) AND (char_length(TRIM(BOTH FROM reason)) <= 2000))),
    CONSTRAINT chat_reports_status_check CHECK ((status = ANY (ARRAY['open'::text, 'actioned'::text, 'dismissed'::text])))
);

ALTER TABLE ONLY public.chat_reports FORCE ROW LEVEL SECURITY;


--
-- Name: chat_team_members; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.chat_team_members (
    team_id uuid NOT NULL,
    user_id uuid NOT NULL,
    org_id uuid DEFAULT COALESCE(app.active_org_id(), app.default_org_id()) NOT NULL,
    role text DEFAULT 'member'::text NOT NULL,
    added_by uuid,
    joined_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT chat_team_members_role_check CHECK ((role = ANY (ARRAY['owner'::text, 'member'::text])))
);

ALTER TABLE ONLY public.chat_team_members FORCE ROW LEVEL SECURITY;


--
-- Name: chat_teams; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.chat_teams (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    org_id uuid DEFAULT COALESCE(app.active_org_id(), app.default_org_id()) NOT NULL,
    name text NOT NULL,
    description text,
    visibility text DEFAULT 'public'::text NOT NULL,
    created_by uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    archived_at timestamp with time zone,
    CONSTRAINT chat_teams_description_check CHECK (((description IS NULL) OR (char_length(description) <= 1000))),
    CONSTRAINT chat_teams_name_check CHECK (((char_length(btrim(name)) >= 2) AND (char_length(btrim(name)) <= 120))),
    CONSTRAINT chat_teams_visibility_check CHECK ((visibility = ANY (ARRAY['public'::text, 'private'::text])))
);

ALTER TABLE ONLY public.chat_teams FORCE ROW LEVEL SECURITY;


--
-- Name: claim_approvals; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.claim_approvals (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    claim_id uuid NOT NULL,
    stage smallint NOT NULL,
    approver_id uuid NOT NULL,
    decision text NOT NULL,
    comments text,
    decided_at timestamp with time zone DEFAULT now() NOT NULL,
    org_id uuid DEFAULT COALESCE(app.active_org_id(), app.default_org_id()),
    CONSTRAINT claim_approvals_decision_check CHECK ((decision = ANY (ARRAY['approve'::text, 'reject'::text, 'return'::text])))
);

ALTER TABLE ONLY public.claim_approvals FORCE ROW LEVEL SECURITY;


--
-- Name: claim_cycles; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.claim_cycles (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    year integer NOT NULL,
    opens_on date NOT NULL,
    closes_on date NOT NULL,
    grace_until date,
    frozen_at timestamp with time zone,
    scope_type text DEFAULT 'org'::text NOT NULL,
    scope_id uuid,
    created_by uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    org_id uuid DEFAULT COALESCE(app.active_org_id(), app.default_org_id()),
    CONSTRAINT claim_cycles_grace CHECK (((grace_until IS NULL) OR (grace_until >= closes_on))),
    CONSTRAINT claim_cycles_range CHECK ((closes_on >= opens_on)),
    CONSTRAINT claim_cycles_scope CHECK ((((scope_type = 'org'::text) AND (scope_id IS NULL)) OR ((scope_type = ANY (ARRAY['individual'::text, 'group'::text])) AND (scope_id IS NOT NULL)))),
    CONSTRAINT claim_cycles_scope_type_check CHECK ((scope_type = ANY (ARRAY['individual'::text, 'group'::text, 'org'::text]))),
    CONSTRAINT claim_cycles_year_check CHECK (((year >= 2000) AND (year <= 2100)))
);

ALTER TABLE ONLY public.claim_cycles FORCE ROW LEVEL SECURITY;


--
-- Name: claim_items; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.claim_items (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    claim_id uuid NOT NULL,
    description text NOT NULL,
    category text DEFAULT 'other'::text NOT NULL,
    amount numeric(12,2) NOT NULL,
    receipt_path text,
    receipt_mime text,
    receipt_size integer,
    receipt_sha256 text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT claim_items_amount_check CHECK ((amount > (0)::numeric)),
    CONSTRAINT claim_items_description_len CHECK (((char_length(description) >= 2) AND (char_length(description) <= 300))),
    CONSTRAINT claim_items_receipt_mime_check CHECK (((receipt_mime IS NULL) OR (receipt_mime = ANY (ARRAY['image/jpeg'::text, 'image/png'::text, 'application/pdf'::text])))),
    CONSTRAINT claim_items_receipt_size_check CHECK (((receipt_size IS NULL) OR ((receipt_size >= 1) AND (receipt_size <= 10485760))))
);

ALTER TABLE ONLY public.claim_items FORCE ROW LEVEL SECURITY;


--
-- Name: claims; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.claims (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    ref text,
    claimant_id uuid NOT NULL,
    title text NOT NULL,
    purpose text,
    incurred_on date NOT NULL,
    total_amount numeric(12,2) DEFAULT 0 NOT NULL,
    currency text DEFAULT 'INR'::text NOT NULL,
    status public.claim_status DEFAULT 'draft'::public.claim_status NOT NULL,
    submitted_at timestamp with time zone,
    decided_at timestamp with time zone,
    decided_by uuid,
    decision_note text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    raised_by uuid NOT NULL,
    on_behalf_of uuid NOT NULL,
    raised_by_note text,
    kind text DEFAULT 'bill'::text NOT NULL,
    scheme text,
    stage smallint DEFAULT 1 NOT NULL,
    route text DEFAULT 'office'::text NOT NULL,
    returned_at timestamp with time zone,
    resubmitted_at timestamp with time zone,
    org_id uuid DEFAULT COALESCE(app.active_org_id(), app.default_org_id()),
    attempt smallint DEFAULT 1 NOT NULL,
    CONSTRAINT claim_proxy_note CHECK (((raised_by = on_behalf_of) OR ((raised_by_note IS NOT NULL) AND (char_length(btrim(raised_by_note)) >= 5)))),
    CONSTRAINT claims_attempt_positive CHECK (((attempt >= 1) AND (attempt <= 99))),
    CONSTRAINT claims_kind_check CHECK ((kind = ANY (ARRAY['bill'::text, 'contingency'::text]))),
    CONSTRAINT claims_route_check CHECK ((route = ANY (ARRAY['office'::text, 'guide'::text, 'guide_chair'::text]))),
    CONSTRAINT claims_title_len CHECK (((char_length(title) >= 3) AND (char_length(title) <= 200))),
    CONSTRAINT claims_total_amount_check CHECK ((total_amount >= (0)::numeric))
);

ALTER TABLE ONLY public.claims FORCE ROW LEVEL SECURITY;


--
-- Name: TABLE claims; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.claims IS 'Bill submission. Office/chair decide; there is no reimbursement settlement module.';


--
-- Name: COLUMN claims.raised_by; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.claims.raised_by IS 'Who created the record. Equals claimant_id for a self-raised bill.';


--
-- Name: COLUMN claims.on_behalf_of; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.claims.on_behalf_of IS 'The person the bill belongs to. Differs from raised_by for proxy entry.';


--
-- Name: COLUMN claims.raised_by_note; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.claims.raised_by_note IS 'Mandatory reason when raised_by <> on_behalf_of. Shown as a watermark.';


--
-- Name: COLUMN claims.attempt; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.claims.attempt IS 'Correction round: 1 for the first submission, +1 on every resubmission after a return.';


--
-- Name: compute_jobs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.compute_jobs (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    ref text,
    submitted_by uuid NOT NULL,
    resource_id uuid,
    title text NOT NULL,
    command_summary text NOT NULL,
    cpu_cores integer DEFAULT 4 NOT NULL,
    gpu_count integer DEFAULT 0 NOT NULL,
    memory_gb integer DEFAULT 16 NOT NULL,
    estimated_hours numeric(6,2) DEFAULT 2 NOT NULL,
    scheduled_start timestamp with time zone,
    scheduled_end timestamp with time zone,
    priority text DEFAULT 'normal'::text NOT NULL,
    status text DEFAULT 'queued'::text NOT NULL,
    assigned_manager uuid,
    manager_note text,
    started_at timestamp with time zone,
    finished_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    runner_account text,
    pueue_task_id text,
    dispatch_error text,
    org_id uuid DEFAULT COALESCE(app.active_org_id(), app.default_org_id()) NOT NULL,
    CONSTRAINT compute_jobs_command_summary_check CHECK (((char_length(TRIM(BOTH FROM command_summary)) >= 3) AND (char_length(command_summary) <= 2000))),
    CONSTRAINT compute_jobs_cpu_cores_check CHECK (((cpu_cores >= 1) AND (cpu_cores <= 256))),
    CONSTRAINT compute_jobs_estimated_hours_check CHECK (((estimated_hours > (0)::numeric) AND (estimated_hours <= (720)::numeric))),
    CONSTRAINT compute_jobs_gpu_count_check CHECK (((gpu_count >= 0) AND (gpu_count <= 16))),
    CONSTRAINT compute_jobs_memory_gb_check CHECK (((memory_gb >= 1) AND (memory_gb <= 2048))),
    CONSTRAINT compute_jobs_priority_check CHECK ((priority = ANY (ARRAY['low'::text, 'normal'::text, 'high'::text]))),
    CONSTRAINT compute_jobs_runner_account_check CHECK (((runner_account IS NULL) OR (runner_account = ANY (ARRAY['cqst_prof'::text, 'cqst_student'::text])))),
    CONSTRAINT compute_jobs_status_check CHECK ((status = ANY (ARRAY['queued'::text, 'scheduled'::text, 'running'::text, 'completed'::text, 'failed'::text, 'cancelled'::text]))),
    CONSTRAINT compute_jobs_title_check CHECK (((char_length(TRIM(BOTH FROM title)) >= 3) AND (char_length(title) <= 200)))
);

ALTER TABLE ONLY public.compute_jobs FORCE ROW LEVEL SECURITY;


--
-- Name: COLUMN compute_jobs.runner_account; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.compute_jobs.runner_account IS 'Linux login account that owns the Pueue daemon which ran this job.';


--
-- Name: COLUMN compute_jobs.pueue_task_id; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.compute_jobs.pueue_task_id IS 'Pueue task id returned by pueue add --print-task-id.';


--
-- Name: COLUMN compute_jobs.dispatch_error; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.compute_jobs.dispatch_error IS 'Last dispatch failure, shown to the submitter and the resources manager.';


--
-- Name: conference_approvals; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.conference_approvals (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    request_id uuid NOT NULL,
    stage text NOT NULL,
    attempt integer DEFAULT 1 NOT NULL,
    approver_id uuid NOT NULL,
    decision public.leave_decision NOT NULL,
    comments text,
    decided_at timestamp with time zone DEFAULT now() NOT NULL,
    ip_hash text,
    ua_hash text,
    signature_hash text,
    prev_chain_hash text,
    superseded_by uuid,
    source text DEFAULT 'portal'::text NOT NULL,
    org_id uuid DEFAULT COALESCE(app.active_org_id(), app.default_org_id()),
    CONSTRAINT conference_approvals_stage CHECK ((stage = ANY (ARRAY['advisor'::text, 'chair'::text, 'financial'::text])))
);

ALTER TABLE ONLY public.conference_approvals FORCE ROW LEVEL SECURITY;


--
-- Name: conference_budget_lines; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.conference_budget_lines (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    request_id uuid NOT NULL,
    category text NOT NULL,
    description text,
    amount numeric(12,2) NOT NULL,
    sort_order integer DEFAULT 0 NOT NULL,
    org_id uuid DEFAULT COALESCE(app.active_org_id(), app.default_org_id()),
    CONSTRAINT conference_budget_lines_amount CHECK ((amount >= (0)::numeric))
);

ALTER TABLE ONLY public.conference_budget_lines FORCE ROW LEVEL SECURITY;


--
-- Name: conference_requests; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.conference_requests (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    ref text,
    applicant_id uuid NOT NULL,
    conference_name text NOT NULL,
    venue text,
    country text,
    paper_title text,
    paper_status text,
    starts_on date NOT NULL,
    ends_on date NOT NULL,
    status text DEFAULT 'draft'::text NOT NULL,
    current_stage smallint DEFAULT 0 NOT NULL,
    funding_source text,
    estimated_cost numeric(12,2),
    currency text DEFAULT 'INR'::text NOT NULL,
    purpose text,
    submitted_at timestamp with time zone,
    decided_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    org_id uuid DEFAULT COALESCE(app.active_org_id(), app.default_org_id()),
    CONSTRAINT conference_requests_cost CHECK (((estimated_cost IS NULL) OR (estimated_cost >= (0)::numeric))),
    CONSTRAINT conference_requests_dates CHECK ((ends_on >= starts_on)),
    CONSTRAINT conference_requests_paper_status CHECK (((paper_status IS NULL) OR (paper_status = ANY (ARRAY['accepted'::text, 'submitted'::text, 'invited'::text, 'none'::text])))),
    CONSTRAINT conference_requests_stage_range CHECK (((current_stage >= 0) AND (current_stage <= 3))),
    CONSTRAINT conference_requests_status CHECK ((status = ANY (ARRAY['draft'::text, 'submitted'::text, 'advisor_review'::text, 'chair_review'::text, 'approved'::text, 'rejected'::text, 'returned'::text, 'withdrawn'::text, 'travel_booked'::text, 'advance_paid'::text, 'completed'::text, 'settled'::text, 'cancelled'::text])))
);

ALTER TABLE ONLY public.conference_requests FORCE ROW LEVEL SECURITY;


--
-- Name: consent_records; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.consent_records (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    kind text DEFAULT 'privacy_policy'::text NOT NULL,
    version text NOT NULL,
    accepted_at timestamp with time zone DEFAULT now() NOT NULL,
    ip_hash text,
    ua_hash text,
    text_sha256 text
);

ALTER TABLE ONLY public.consent_records FORCE ROW LEVEL SECURITY;


--
-- Name: digest_preferences; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.digest_preferences (
    user_id uuid NOT NULL,
    daily_enabled boolean DEFAULT true NOT NULL,
    weekly_enabled boolean DEFAULT true NOT NULL,
    categories jsonb DEFAULT '{}'::jsonb NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);

ALTER TABLE ONLY public.digest_preferences FORCE ROW LEVEL SECURITY;


--
-- Name: digests; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.digests (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    kind text DEFAULT 'daily'::text NOT NULL,
    period_start date NOT NULL,
    period_end date NOT NULL,
    payload jsonb DEFAULT '{}'::jsonb NOT NULL,
    sent_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    org_id uuid DEFAULT COALESCE(app.active_org_id(), app.default_org_id()),
    CONSTRAINT digests_kind CHECK ((kind = ANY (ARRAY['daily'::text, 'weekly'::text]))),
    CONSTRAINT digests_period CHECK ((period_end >= period_start))
);

ALTER TABLE ONLY public.digests FORCE ROW LEVEL SECURITY;


--
-- Name: profiles; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.profiles (
    id uuid NOT NULL,
    email public.citext NOT NULL,
    full_name text NOT NULL,
    display_name text,
    role_title text,
    department text,
    roll_number text,
    phone_enc text,
    avatar_path text,
    status public.profile_status DEFAULT 'active'::public.profile_status NOT NULL,
    consent_at timestamp with time zone,
    last_seen_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    joined_on date,
    funding_source text,
    group_id uuid,
    gender text,
    blood_group text,
    date_of_birth date,
    address_enc text,
    emergency_contact_enc text,
    bank_account_enc text,
    bank_ifsc_enc text,
    bank_name_enc text,
    personal_email public.citext,
    employee_id text,
    academic_rank text,
    affiliation text DEFAULT 'cqst'::text NOT NULL,
    affiliation_other text,
    research_domains text[] DEFAULT '{}'::text[] NOT NULL,
    office_location text,
    webpage text,
    group_code text,
    linux_username text,
    ssh_public_key text,
    compute_tier text,
    tools text[] DEFAULT '{}'::text[] NOT NULL,
    lab_desk text,
    photo_path text,
    id_card_path text,
    tenure_end date,
    ta_guide_id uuid,
    group_admin boolean DEFAULT false NOT NULL,
    current_residence text,
    prior_institution text,
    highest_degree text,
    orcid text,
    google_scholar text,
    software_other text,
    org_id uuid DEFAULT COALESCE(app.active_org_id(), app.default_org_id()),
    CONSTRAINT profiles_blood_group_check CHECK (((blood_group IS NULL) OR (blood_group = ANY (ARRAY['A+'::text, 'A-'::text, 'B+'::text, 'B-'::text, 'AB+'::text, 'AB-'::text, 'O+'::text, 'O-'::text])))),
    CONSTRAINT profiles_email_shape CHECK ((email OPERATOR(public.~) '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$'::public.citext)),
    CONSTRAINT profiles_gender_check CHECK (((gender IS NULL) OR (gender = ANY (ARRAY['female'::text, 'male'::text, 'other'::text, 'prefer_not_to_say'::text])))),
    CONSTRAINT profiles_name_len CHECK (((char_length(full_name) >= 1) AND (char_length(full_name) <= 160)))
);

ALTER TABLE ONLY public.profiles FORCE ROW LEVEL SECURITY;


--
-- Name: COLUMN profiles.phone_enc; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.profiles.phone_enc IS 'AES-256-GCM ciphertext. Never selected into a client payload in plaintext.';


--
-- Name: COLUMN profiles.joined_on; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.profiles.joined_on IS 'Date of joining the programme.';


--
-- Name: COLUMN profiles.funding_source; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.profiles.funding_source IS 'Funding source, e.g. HTRA or a project.';


--
-- Name: COLUMN profiles.affiliation; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.profiles.affiliation IS 'Lower-cased org_units.code for display only. Authority is org_memberships, never this field.';


--
-- Name: directory; Type: VIEW; Schema: public; Owner: -
--

CREATE VIEW public.directory WITH (security_invoker='false') AS
 SELECT p.id,
    (p.email)::text AS email,
    p.full_name,
    p.display_name,
    p.role_title,
    p.department,
    p.avatar_path
   FROM public.profiles p
  WHERE ((p.status = 'active'::public.profile_status) AND (p.org_id IS NOT NULL) AND app.is_org_member(p.org_id) AND app.is_member() AND app.has_active_student_access(auth.uid()));


--
-- Name: VIEW directory; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON VIEW public.directory IS 'Institutional directory of active members, scoped to the caller''s orgs and the course-based student access boundary. Excludes phone, roll number and status.';


--
-- Name: email_action_tokens; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.email_action_tokens (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    nonce text NOT NULL,
    request_id uuid NOT NULL,
    stage smallint NOT NULL,
    approver_id uuid NOT NULL,
    decision public.leave_decision NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    used_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    org_id uuid DEFAULT COALESCE(app.active_org_id(), app.default_org_id()),
    CONSTRAINT email_action_tokens_stage_range CHECK (((stage >= 1) AND (stage <= 3)))
);

ALTER TABLE ONLY public.email_action_tokens FORCE ROW LEVEL SECURITY;


--
-- Name: email_attachments; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.email_attachments (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    message_id uuid NOT NULL,
    file_name text NOT NULL,
    mime_type text NOT NULL,
    size_bytes bigint NOT NULL,
    storage_path text NOT NULL,
    sha256 text NOT NULL,
    scan_status text DEFAULT 'pending'::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    org_id uuid DEFAULT COALESCE(app.active_org_id(), app.default_org_id()),
    CONSTRAINT email_attachments_scan CHECK ((scan_status = ANY (ARRAY['pending'::text, 'clean'::text, 'infected'::text, 'failed'::text]))),
    CONSTRAINT email_attachments_size CHECK ((size_bytes > 0))
);

ALTER TABLE ONLY public.email_attachments FORCE ROW LEVEL SECURITY;


--
-- Name: COLUMN email_attachments.message_id; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.email_attachments.message_id IS 'FK to email_messages.id (not the RFC Message-ID, which is email_messages.message_id).';


--
-- Name: email_events; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.email_events (
    id bigint NOT NULL,
    outbox_id bigint,
    org_id uuid,
    to_email public.citext NOT NULL,
    event text NOT NULL,
    template text,
    provider_id text,
    detail jsonb DEFAULT '{}'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT email_events_event_check CHECK ((event = ANY (ARRAY['queued'::text, 'sent'::text, 'failed'::text, 'bounced'::text, 'complained'::text, 'suppressed'::text, 'unsubscribed'::text, 'deferred'::text])))
);

ALTER TABLE ONLY public.email_events FORCE ROW LEVEL SECURITY;


--
-- Name: TABLE email_events; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.email_events IS 'Delivery ledger: one row per provider outcome, service-role only (docs/NOTIFICATIONS_AND_SCALE.md §5).';


--
-- Name: COLUMN email_events.event; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.email_events.event IS 'sent | failed | bounced | complained | suppressed | unsubscribed | deferred | queued.';


--
-- Name: email_events_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.email_events_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: email_events_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.email_events_id_seq OWNED BY public.email_events.id;


--
-- Name: email_messages; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.email_messages (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    direction public.email_direction NOT NULL,
    provider text DEFAULT 'gmail'::text NOT NULL,
    provider_id text,
    message_id text NOT NULL,
    in_reply_to text,
    "references" text[] DEFAULT '{}'::text[] NOT NULL,
    thread_id uuid,
    from_email public.citext NOT NULL,
    from_name text,
    to_emails public.citext[] DEFAULT '{}'::public.citext[] NOT NULL,
    cc_emails public.citext[] DEFAULT '{}'::public.citext[] NOT NULL,
    subject text,
    text_body text,
    html_body text,
    raw_path text,
    raw_sha256 text,
    attachment_manifest jsonb DEFAULT '[]'::jsonb NOT NULL,
    spf text,
    dkim text,
    dmarc text,
    spam_score numeric(6,3),
    received_at timestamp with time zone DEFAULT now() NOT NULL,
    linked_entity_type text,
    linked_entity_id uuid,
    classification text,
    confidence numeric(4,3),
    action_taken text,
    action_ref text,
    status text DEFAULT 'received'::text NOT NULL,
    prev_hash text,
    hash text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    seq bigint NOT NULL,
    org_id uuid DEFAULT COALESCE(app.active_org_id(), app.default_org_id()),
    CONSTRAINT email_messages_confidence CHECK (((confidence IS NULL) OR ((confidence >= (0)::numeric) AND (confidence <= (1)::numeric)))),
    CONSTRAINT email_messages_manifest_array CHECK ((jsonb_typeof(attachment_manifest) = 'array'::text))
);

ALTER TABLE ONLY public.email_messages FORCE ROW LEVEL SECURITY;


--
-- Name: email_messages_seq_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.email_messages_seq_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: email_messages_seq_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.email_messages_seq_seq OWNED BY public.email_messages.seq;


--
-- Name: email_outbox; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.email_outbox (
    id bigint NOT NULL,
    template text NOT NULL,
    to_email public.citext NOT NULL,
    subject text NOT NULL,
    payload jsonb DEFAULT '{}'::jsonb NOT NULL,
    idempotency_key text,
    status public.outbox_status DEFAULT 'queued'::public.outbox_status NOT NULL,
    attempts integer DEFAULT 0 NOT NULL,
    scheduled_for timestamp with time zone DEFAULT now() NOT NULL,
    sent_at timestamp with time zone,
    last_error text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    claimed_at timestamp with time zone,
    claimed_by text,
    org_id uuid DEFAULT COALESCE(app.active_org_id(), app.default_org_id()),
    CONSTRAINT email_outbox_attempts CHECK ((attempts >= 0))
);

ALTER TABLE ONLY public.email_outbox FORCE ROW LEVEL SECURITY;


--
-- Name: email_outbox_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.email_outbox_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: email_outbox_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.email_outbox_id_seq OWNED BY public.email_outbox.id;


--
-- Name: email_suppressions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.email_suppressions (
    email public.citext NOT NULL,
    reason text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    org_id uuid,
    source text,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);

ALTER TABLE ONLY public.email_suppressions FORCE ROW LEVEL SECURITY;


--
-- Name: COLUMN email_suppressions.org_id; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.email_suppressions.org_id IS 'Org that observed the bounce; NULL means the suppression applies to every org.';


--
-- Name: COLUMN email_suppressions.source; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.email_suppressions.source IS 'hard_bounce | complaint | manual | inbound_probe.';


--
-- Name: email_threads; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.email_threads (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    subject_key text,
    linked_entity_type text,
    linked_entity_id uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    org_id uuid DEFAULT COALESCE(app.active_org_id(), app.default_org_id())
);

ALTER TABLE ONLY public.email_threads FORCE ROW LEVEL SECURITY;


--
-- Name: email_triage; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.email_triage (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    message_id uuid NOT NULL,
    reason text NOT NULL,
    status public.email_triage_status DEFAULT 'open'::public.email_triage_status NOT NULL,
    resolved_by uuid,
    resolved_at timestamp with time zone,
    note text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    org_id uuid DEFAULT COALESCE(app.active_org_id(), app.default_org_id())
);

ALTER TABLE ONLY public.email_triage FORCE ROW LEVEL SECURITY;


--
-- Name: email_unsubscribes; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.email_unsubscribes (
    email public.citext NOT NULL,
    user_id uuid,
    scope text DEFAULT 'routine'::text NOT NULL,
    reason text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT email_unsubscribes_scope_check CHECK ((scope = 'routine'::text))
);

ALTER TABLE ONLY public.email_unsubscribes FORCE ROW LEVEL SECURITY;


--
-- Name: TABLE email_unsubscribes; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.email_unsubscribes IS 'A recipient''s durable opt-out from routine email (one-click link). Decision, security and statutory mail is unaffected.';


--
-- Name: COLUMN email_unsubscribes.scope; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.email_unsubscribes.scope IS 'Only routine today. A future per-stream unsubscribe adds a value here, not a new table.';


--
-- Name: COLUMN email_unsubscribes.reason; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.email_unsubscribes.reason IS 'Human-readable origin of the opt-out; never contains message content.';


--
-- Name: event_occurrences; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.event_occurrences (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    event_id uuid NOT NULL,
    starts_at timestamp with time zone NOT NULL,
    ends_at timestamp with time zone,
    is_cancelled boolean DEFAULT false NOT NULL,
    org_id uuid DEFAULT COALESCE(app.active_org_id(), app.default_org_id()),
    CONSTRAINT event_occurrences_time_order CHECK (((ends_at IS NULL) OR (ends_at >= starts_at)))
);

ALTER TABLE ONLY public.event_occurrences FORCE ROW LEVEL SECURITY;


--
-- Name: event_registrations; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.event_registrations (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    event_id uuid NOT NULL,
    user_id uuid,
    occurrence_id uuid,
    status text DEFAULT 'registered'::text NOT NULL,
    registered_at timestamp with time zone DEFAULT now() NOT NULL,
    cancelled_at timestamp with time zone,
    guest_name text,
    guest_email text,
    invite_role text DEFAULT 'viewer'::text NOT NULL,
    qr_token text DEFAULT encode(public.gen_random_bytes(16), 'hex'::text),
    checked_in_at timestamp with time zone,
    checked_in_by uuid,
    org_id uuid DEFAULT COALESCE(app.active_org_id(), app.default_org_id()),
    CONSTRAINT event_registrations_invite_role_check CHECK ((invite_role = ANY (ARRAY['viewer'::text, 'public'::text, 'speaker'::text, 'dc'::text]))),
    CONSTRAINT event_registrations_status CHECK ((status = ANY (ARRAY['registered'::text, 'waitlisted'::text, 'cancelled'::text, 'attended'::text])))
);

ALTER TABLE ONLY public.event_registrations FORCE ROW LEVEL SECURITY;


--
-- Name: event_reminders; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.event_reminders (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    event_id uuid NOT NULL,
    offset_minutes integer NOT NULL,
    channel text DEFAULT 'email'::text NOT NULL,
    enabled boolean DEFAULT true NOT NULL,
    org_id uuid DEFAULT COALESCE(app.active_org_id(), app.default_org_id()),
    CONSTRAINT event_reminders_channel CHECK ((channel = ANY (ARRAY['email'::text, 'inapp'::text, 'ics'::text]))),
    CONSTRAINT event_reminders_offset CHECK ((offset_minutes >= 0))
);

ALTER TABLE ONLY public.event_reminders FORCE ROW LEVEL SECURITY;


--
-- Name: event_speakers; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.event_speakers (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    event_id uuid NOT NULL,
    name text NOT NULL,
    affiliation text,
    profile_id uuid,
    bio text,
    photo_path text,
    sort_order integer DEFAULT 0 NOT NULL,
    org_id uuid DEFAULT COALESCE(app.active_org_id(), app.default_org_id())
);

ALTER TABLE ONLY public.event_speakers FORCE ROW LEVEL SECURITY;


--
-- Name: events; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.events (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    slug text NOT NULL,
    title text NOT NULL,
    summary text,
    description_md text,
    kind text DEFAULT 'talk'::text NOT NULL,
    audience text DEFAULT 'all'::text NOT NULL,
    location text,
    join_url text,
    cover_path text,
    starts_at timestamp with time zone NOT NULL,
    ends_at timestamp with time zone,
    all_day boolean DEFAULT false NOT NULL,
    timezone text DEFAULT 'Asia/Kolkata'::text NOT NULL,
    rrule text,
    capacity integer,
    registration_required boolean DEFAULT false NOT NULL,
    registration_opens_at timestamp with time zone,
    registration_closes_at timestamp with time zone,
    status text DEFAULT 'draft'::text NOT NULL,
    created_by uuid NOT NULL,
    published_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    audience_role text,
    org_id uuid DEFAULT COALESCE(app.active_org_id(), app.default_org_id()),
    CONSTRAINT events_audience CHECK ((audience = ANY (ARRAY['all'::text, 'role'::text, 'advisor_group'::text, 'project'::text, 'list'::text, 'public'::text]))),
    CONSTRAINT events_audience_role CHECK (((audience_role IS NULL) OR (audience_role = ANY (ARRAY['phd'::text, 'prof'::text, 'office'::text, 'project_staff'::text])))),
    CONSTRAINT events_capacity CHECK (((capacity IS NULL) OR (capacity >= 0))),
    CONSTRAINT events_kind CHECK ((kind = ANY (ARRAY['talk'::text, 'seminar'::text, 'defence'::text, 'workshop'::text, 'conference'::text, 'holiday'::text, 'exam'::text, 'meeting'::text, 'other'::text]))),
    CONSTRAINT events_status CHECK ((status = ANY (ARRAY['draft'::text, 'scheduled'::text, 'published'::text, 'cancelled'::text]))),
    CONSTRAINT events_time_order CHECK (((ends_at IS NULL) OR (ends_at >= starts_at)))
);

ALTER TABLE ONLY public.events FORCE ROW LEVEL SECURITY;


--
-- Name: feature_flags; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.feature_flags (
    key text NOT NULL,
    enabled boolean DEFAULT false NOT NULL,
    description text,
    rollout jsonb DEFAULT '{}'::jsonb NOT NULL,
    updated_by uuid,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);

ALTER TABLE ONLY public.feature_flags FORCE ROW LEVEL SECURITY;


--
-- Name: TABLE feature_flags; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.feature_flags IS 'Portal switches. Only a super_admin may write: onboarding.enabled controls the public /join form.';


--
-- Name: freeze_windows; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.freeze_windows (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    scope_type text DEFAULT 'org'::text NOT NULL,
    scope_id uuid,
    module text NOT NULL,
    starts_at timestamp with time zone DEFAULT now() NOT NULL,
    ends_at timestamp with time zone NOT NULL,
    grace_until timestamp with time zone,
    frozen_at timestamp with time zone,
    active boolean DEFAULT true NOT NULL,
    created_by uuid,
    notes text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    org_id uuid DEFAULT COALESCE(app.active_org_id(), app.default_org_id()),
    CONSTRAINT freeze_windows_grace CHECK (((grace_until IS NULL) OR (grace_until >= ends_at))),
    CONSTRAINT freeze_windows_module_check CHECK ((module = ANY (ARRAY['leave'::text, 'claims'::text, 'reports'::text]))),
    CONSTRAINT freeze_windows_range CHECK ((ends_at >= starts_at)),
    CONSTRAINT freeze_windows_scope CHECK ((((scope_type = 'org'::text) AND (scope_id IS NULL)) OR ((scope_type = ANY (ARRAY['individual'::text, 'group'::text])) AND (scope_id IS NOT NULL)))),
    CONSTRAINT freeze_windows_scope_type_check CHECK ((scope_type = ANY (ARRAY['individual'::text, 'group'::text, 'org'::text])))
);

ALTER TABLE ONLY public.freeze_windows FORCE ROW LEVEL SECURITY;


--
-- Name: hall_bookings; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.hall_bookings (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    ref text,
    room_id uuid NOT NULL,
    requested_by uuid NOT NULL,
    title text NOT NULL,
    purpose text,
    starts_at timestamp with time zone NOT NULL,
    ends_at timestamp with time zone NOT NULL,
    status text DEFAULT 'requested'::text NOT NULL,
    decided_by uuid,
    decided_at timestamp with time zone,
    decision_note text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    recurrence_rule text DEFAULT 'none'::text NOT NULL,
    recurrence_count integer DEFAULT 1 NOT NULL,
    parent_booking_id uuid,
    org_id uuid DEFAULT COALESCE(app.active_org_id(), app.default_org_id()),
    CONSTRAINT hall_bookings_recurrence_count_check CHECK (((recurrence_count >= 1) AND (recurrence_count <= 26))),
    CONSTRAINT hall_bookings_recurrence_rule_check CHECK ((recurrence_rule = ANY (ARRAY['none'::text, 'daily'::text, 'weekly'::text, 'monthly'::text]))),
    CONSTRAINT hall_bookings_status_check CHECK ((status = ANY (ARRAY['requested'::text, 'confirmed'::text, 'rejected'::text, 'cancelled'::text, 'completed'::text]))),
    CONSTRAINT hall_title_len CHECK (((char_length(title) >= 3) AND (char_length(title) <= 200))),
    CONSTRAINT hall_window CHECK ((ends_at > starts_at))
);

ALTER TABLE ONLY public.hall_bookings FORCE ROW LEVEL SECURITY;


--
-- Name: hall_booking_directory; Type: VIEW; Schema: public; Owner: -
--

CREATE VIEW public.hall_booking_directory WITH (security_invoker='false') AS
 SELECT b.id,
        CASE
            WHEN ((b.requested_by = auth.uid()) OR app.has_role('super_admin'::text) OR app.is_org_office(b.org_id) OR app.is_org_chair(b.org_id)) THEN b.ref
            ELSE NULL::text
        END AS ref,
    b.room_id,
    b.requested_by,
        CASE
            WHEN ((b.requested_by = auth.uid()) OR app.has_role('super_admin'::text) OR app.is_org_office(b.org_id) OR app.is_org_chair(b.org_id) OR app.is_advisor_of(b.requested_by)) THEN b.title
            ELSE 'Booked'::text
        END AS title,
    b.starts_at,
    b.ends_at,
    b.status,
    b.created_at
   FROM public.hall_bookings b
  WHERE ((b.status = ANY (ARRAY['requested'::text, 'confirmed'::text])) AND (app.has_role('super_admin'::text) OR app.is_org_member(b.org_id)));


--
-- Name: internships; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.internships (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    org_id uuid DEFAULT COALESCE(app.active_org_id(), app.default_org_id()) NOT NULL,
    person_id uuid NOT NULL,
    kind text NOT NULL,
    supervisor_id uuid,
    project_id uuid,
    title text NOT NULL,
    starts_on date DEFAULT CURRENT_DATE NOT NULL,
    ends_on date,
    status text DEFAULT 'active'::text NOT NULL,
    stipend_amount numeric(12,2),
    notes text,
    created_by uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT internships_external_has_end CHECK (((kind <> 'external'::text) OR (ends_on IS NOT NULL))),
    CONSTRAINT internships_kind_check CHECK ((kind = ANY (ARRAY['external'::text, 'internal'::text]))),
    CONSTRAINT internships_range CHECK (((ends_on IS NULL) OR (ends_on >= starts_on))),
    CONSTRAINT internships_status_check CHECK ((status = ANY (ARRAY['active'::text, 'completed'::text, 'cancelled'::text]))),
    CONSTRAINT internships_stipend_amount_check CHECK (((stipend_amount IS NULL) OR (stipend_amount >= (0)::numeric))),
    CONSTRAINT internships_title_check CHECK (((char_length(btrim(title)) >= 3) AND (char_length(btrim(title)) <= 300)))
);

ALTER TABLE ONLY public.internships FORCE ROW LEVEL SECURITY;


--
-- Name: TABLE internships; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.internships IS 'External/internal research internship. For an external intern this row plus an expiring intern role and an org membership is the whole account lifecycle; no mailbox is created.';


--
-- Name: COLUMN internships.ends_on; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.internships.ends_on IS 'Last day the internship (and therefore portal access for an intern) is live, inclusive. Required for external interns.';


--
-- Name: COLUMN internships.stipend_amount; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.internships.stipend_amount IS 'Optional internship stipend. Course-based MTP students still have no monthly stipend; this is the internship allowance only.';


--
-- Name: invitations; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.invitations (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    email public.citext NOT NULL,
    role_key text NOT NULL,
    scope jsonb DEFAULT '{}'::jsonb NOT NULL,
    token_hash text NOT NULL,
    invited_by uuid NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    accepted_at timestamp with time zone,
    revoked_at timestamp with time zone,
    note text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    org_id uuid DEFAULT COALESCE(app.active_org_id(), app.default_org_id()),
    CONSTRAINT invitations_scope_object CHECK ((jsonb_typeof(scope) = 'object'::text))
);

ALTER TABLE ONLY public.invitations FORCE ROW LEVEL SECURITY;


--
-- Name: job_runs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.job_runs (
    id bigint NOT NULL,
    job text NOT NULL,
    status text DEFAULT 'running'::text NOT NULL,
    started_at timestamp with time zone DEFAULT now() NOT NULL,
    finished_at timestamp with time zone,
    duration_ms integer,
    processed integer DEFAULT 0 NOT NULL,
    error text,
    detail jsonb DEFAULT '{}'::jsonb NOT NULL,
    CONSTRAINT job_runs_processed CHECK ((processed >= 0)),
    CONSTRAINT job_runs_status CHECK ((status = ANY (ARRAY['running'::text, 'success'::text, 'failed'::text, 'skipped'::text])))
);

ALTER TABLE ONLY public.job_runs FORCE ROW LEVEL SECURITY;


--
-- Name: job_runs_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.job_runs_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: job_runs_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.job_runs_id_seq OWNED BY public.job_runs.id;


--
-- Name: leave_approvals; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.leave_approvals (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    request_id uuid NOT NULL,
    stage smallint NOT NULL,
    attempt integer DEFAULT 1 NOT NULL,
    approver_id uuid NOT NULL,
    approver_role text,
    decision public.leave_decision NOT NULL,
    comments text,
    decided_at timestamp with time zone DEFAULT now() NOT NULL,
    ip_hash text,
    ua_hash text,
    signature_hash text NOT NULL,
    prev_chain_hash text,
    superseded_by uuid,
    source text DEFAULT 'portal'::text NOT NULL,
    seq bigint NOT NULL,
    request_digest text,
    CONSTRAINT leave_approvals_source CHECK ((source = ANY (ARRAY['portal'::text, 'email'::text, 'system'::text]))),
    CONSTRAINT leave_approvals_stage_range CHECK (((stage >= 1) AND (stage <= 3)))
);

ALTER TABLE ONLY public.leave_approvals FORCE ROW LEVEL SECURITY;


--
-- Name: COLUMN leave_approvals.request_digest; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.leave_approvals.request_digest IS 'The request content digest this decision was signed over (0058).';


--
-- Name: leave_approvals_seq_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.leave_approvals_seq_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: leave_approvals_seq_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.leave_approvals_seq_seq OWNED BY public.leave_approvals.seq;


--
-- Name: leave_attachments; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.leave_attachments (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    request_id uuid NOT NULL,
    storage_path text NOT NULL,
    file_name text NOT NULL,
    mime_type text NOT NULL,
    size_bytes bigint NOT NULL,
    sha256 text NOT NULL,
    uploaded_by uuid NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    org_id uuid DEFAULT COALESCE(app.active_org_id(), app.default_org_id()),
    CONSTRAINT leave_attachments_size CHECK (((size_bytes > 0) AND (size_bytes <= 10485760)))
);

ALTER TABLE ONLY public.leave_attachments FORCE ROW LEVEL SECURITY;


--
-- Name: leave_balances; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.leave_balances (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    academic_year text NOT NULL,
    entitled_days numeric(6,2) DEFAULT 30 NOT NULL,
    used_days numeric(6,2) DEFAULT 0 NOT NULL,
    pending_days numeric(6,2) DEFAULT 0 NOT NULL,
    carry_forward_days numeric(6,2) DEFAULT 0 NOT NULL,
    override_reason text,
    override_by uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    org_id uuid DEFAULT COALESCE(app.active_org_id(), app.default_org_id()) NOT NULL,
    CONSTRAINT leave_balances_non_negative CHECK (((entitled_days >= (0)::numeric) AND (used_days >= (0)::numeric) AND (pending_days >= (0)::numeric) AND (carry_forward_days >= (0)::numeric))),
    CONSTRAINT leave_balances_within_entitlement CHECK (((used_days + pending_days) <= (entitled_days + carry_forward_days))),
    CONSTRAINT leave_balances_year_shape CHECK ((academic_year ~ '^\d{4}-\d{2}$'::text))
);

ALTER TABLE ONLY public.leave_balances FORCE ROW LEVEL SECURITY;


--
-- Name: leave_comments; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.leave_comments (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    request_id uuid NOT NULL,
    author_id uuid NOT NULL,
    body text NOT NULL,
    visibility text DEFAULT 'participants'::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    org_id uuid DEFAULT COALESCE(app.active_org_id(), app.default_org_id()),
    CONSTRAINT leave_comments_body_len CHECK (((char_length(body) >= 1) AND (char_length(body) <= 4000))),
    CONSTRAINT leave_comments_visibility CHECK ((visibility = ANY (ARRAY['participants'::text, 'office'::text, 'private'::text])))
);

ALTER TABLE ONLY public.leave_comments FORCE ROW LEVEL SECURITY;


--
-- Name: leave_concurrences; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.leave_concurrences (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    request_id uuid NOT NULL,
    kind text DEFAULT 'ta_supervisor'::text NOT NULL,
    person_id uuid NOT NULL,
    decision text DEFAULT 'concur'::text NOT NULL,
    comments text,
    source text DEFAULT 'portal'::text NOT NULL,
    recorded_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT leave_concurrences_decision_check CHECK ((decision = ANY (ARRAY['concur'::text, 'object'::text]))),
    CONSTRAINT leave_concurrences_kind_check CHECK ((kind = 'ta_supervisor'::text)),
    CONSTRAINT leave_concurrences_source_check CHECK ((source = ANY (ARRAY['portal'::text, 'email'::text, 'office'::text])))
);

ALTER TABLE ONLY public.leave_concurrences FORCE ROW LEVEL SECURITY;


--
-- Name: leave_delegations; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.leave_delegations (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    delegator_id uuid NOT NULL,
    delegate_id uuid NOT NULL,
    scope jsonb DEFAULT '{}'::jsonb NOT NULL,
    starts_on date DEFAULT CURRENT_DATE NOT NULL,
    ends_on date,
    reason text,
    created_by uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    revoked_at timestamp with time zone,
    org_id uuid DEFAULT COALESCE(app.active_org_id(), app.default_org_id()),
    CONSTRAINT leave_delegations_not_self CHECK ((delegator_id <> delegate_id)),
    CONSTRAINT leave_delegations_range CHECK (((ends_on IS NULL) OR (ends_on >= starts_on)))
);

ALTER TABLE ONLY public.leave_delegations FORCE ROW LEVEL SECURITY;


--
-- Name: leave_requests; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.leave_requests (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    ref text,
    applicant_id uuid NOT NULL,
    leave_type text NOT NULL,
    academic_year text,
    starts_on date NOT NULL,
    ends_on date NOT NULL,
    half_day_start boolean DEFAULT false NOT NULL,
    half_day_end boolean DEFAULT false NOT NULL,
    total_days numeric(6,2) DEFAULT 0 NOT NULL,
    reason text NOT NULL,
    destination text,
    contact_during_leave text,
    status public.leave_status DEFAULT 'draft'::public.leave_status NOT NULL,
    current_stage smallint DEFAULT 0 NOT NULL,
    submitted_at timestamp with time zone,
    decided_at timestamp with time zone,
    cancelled_at timestamp with time zone,
    cancellation_reason text,
    integrity_hash text,
    attempt integer DEFAULT 1 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    raised_by uuid NOT NULL,
    on_behalf_of uuid NOT NULL,
    raised_by_note text,
    leaving_station boolean DEFAULT false NOT NULL,
    ta_duty_held boolean DEFAULT false NOT NULL,
    ta_supervisor_name text,
    ta_arrangement text,
    apc_dc_note text,
    medical_officer_verified boolean DEFAULT false NOT NULL,
    fitness_certificate_submitted boolean DEFAULT false NOT NULL,
    emergency_exception boolean DEFAULT false NOT NULL,
    emergency_reason text,
    sanctioning_authority text DEFAULT 'chair'::text NOT NULL,
    prior_sanction_acknowledged boolean DEFAULT true NOT NULL,
    public_token text DEFAULT replace((gen_random_uuid())::text, '-'::text, ''::text),
    bridge_exempt_requested boolean DEFAULT false NOT NULL,
    office_exempt_weekends boolean DEFAULT false NOT NULL,
    exempt_days numeric(4,1) DEFAULT 0 NOT NULL,
    org_id uuid DEFAULT COALESCE(app.active_org_id(), app.default_org_id()),
    ta_supervisor_id uuid,
    CONSTRAINT leave_proxy_note CHECK (((raised_by = on_behalf_of) OR ((raised_by_note IS NOT NULL) AND (char_length(btrim(raised_by_note)) >= 5)))),
    CONSTRAINT leave_requests_date_order CHECK ((ends_on >= starts_on)),
    CONSTRAINT leave_requests_days_non_negative CHECK ((total_days >= (0)::numeric)),
    CONSTRAINT leave_requests_days_required CHECK (((status = 'draft'::public.leave_status) OR (total_days > (0)::numeric))),
    CONSTRAINT leave_requests_halfday_span CHECK (((NOT (half_day_start AND half_day_end)) OR (starts_on = ends_on))),
    CONSTRAINT leave_requests_reason_len CHECK (((char_length(reason) >= 3) AND (char_length(reason) <= 4000))),
    CONSTRAINT leave_requests_sanctioning_authority_check CHECK ((sanctioning_authority = ANY (ARRAY['chair'::text, 'dean_academics'::text]))),
    CONSTRAINT leave_requests_stage_range CHECK (((current_stage >= 0) AND (current_stage <= 3)))
);

ALTER TABLE ONLY public.leave_requests FORCE ROW LEVEL SECURITY;


--
-- Name: COLUMN leave_requests.ta_supervisor_id; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.leave_requests.ta_supervisor_id IS 'Resolved TA supervisor/incharge person; concurrence is recorded in leave_concurrences.';


--
-- Name: leave_types; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.leave_types (
    key text NOT NULL,
    label text NOT NULL,
    requires_document boolean DEFAULT false NOT NULL,
    document_required_above_days numeric(5,2),
    max_days_per_instance numeric(5,2),
    sub_cap_days numeric(5,2),
    counts_against_quota boolean DEFAULT true NOT NULL,
    sort_order integer DEFAULT 0 NOT NULL,
    active boolean DEFAULT true NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    continuous_stretch_cap numeric(5,2),
    advance_notice_days integer DEFAULT 0 NOT NULL,
    applicable_roles text[],
    CONSTRAINT leave_types_advance_notice CHECK ((advance_notice_days >= 0)),
    CONSTRAINT leave_types_instance_cap CHECK (((max_days_per_instance IS NULL) OR (max_days_per_instance > (0)::numeric))),
    CONSTRAINT leave_types_stretch_cap CHECK (((continuous_stretch_cap IS NULL) OR (continuous_stretch_cap > (0)::numeric))),
    CONSTRAINT leave_types_sub_cap CHECK (((sub_cap_days IS NULL) OR (sub_cap_days >= (0)::numeric)))
);

ALTER TABLE ONLY public.leave_types FORCE ROW LEVEL SECURITY;


--
-- Name: meeting_invitees; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.meeting_invitees (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    meeting_id uuid NOT NULL,
    user_id uuid NOT NULL,
    response text DEFAULT 'pending'::text NOT NULL,
    responded_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    org_id uuid DEFAULT COALESCE(app.active_org_id(), app.default_org_id()),
    CONSTRAINT meeting_invitees_response_check CHECK ((response = ANY (ARRAY['pending'::text, 'accepted'::text, 'declined'::text, 'tentative'::text])))
);

ALTER TABLE ONLY public.meeting_invitees FORCE ROW LEVEL SECURITY;


--
-- Name: meeting_minutes; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.meeting_minutes (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    meeting_id uuid,
    event_id uuid,
    submitted_by uuid NOT NULL,
    summary text NOT NULL,
    decisions text,
    action_items text,
    status text DEFAULT 'pending_approval'::text NOT NULL,
    approved_by uuid,
    approved_at timestamp with time zone,
    approval_note text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    version integer DEFAULT 1 NOT NULL,
    org_id uuid DEFAULT COALESCE(app.active_org_id(), app.default_org_id()),
    revises_id uuid,
    CONSTRAINT meeting_minutes_check CHECK ((((meeting_id IS NOT NULL) AND (event_id IS NULL)) OR ((meeting_id IS NULL) AND (event_id IS NOT NULL)))),
    CONSTRAINT meeting_minutes_status_check CHECK ((status = ANY (ARRAY['pending_approval'::text, 'approved'::text, 'rejected'::text]))),
    CONSTRAINT meeting_minutes_summary_check CHECK (((char_length(TRIM(BOTH FROM summary)) >= 10) AND (char_length(summary) <= 10000)))
);

ALTER TABLE ONLY public.meeting_minutes FORCE ROW LEVEL SECURITY;


--
-- Name: meetings; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.meetings (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    ref text,
    title text NOT NULL,
    agenda text,
    room_id uuid,
    join_url text,
    starts_at timestamp with time zone NOT NULL,
    ends_at timestamp with time zone NOT NULL,
    status text DEFAULT 'scheduled'::text NOT NULL,
    called_by uuid NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    room_booking_id uuid,
    org_id uuid DEFAULT COALESCE(app.active_org_id(), app.default_org_id()),
    CONSTRAINT meeting_window CHECK ((ends_at > starts_at)),
    CONSTRAINT meetings_status_check CHECK ((status = ANY (ARRAY['scheduled'::text, 'cancelled'::text, 'completed'::text])))
);

ALTER TABLE ONLY public.meetings FORCE ROW LEVEL SECURITY;


--
-- Name: mtp_students; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.mtp_students (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    org_id uuid DEFAULT COALESCE(app.active_org_id(), app.default_org_id()) NOT NULL,
    student_id uuid NOT NULL,
    guide_id uuid,
    project_id uuid,
    term text NOT NULL,
    title text NOT NULL,
    starts_on date DEFAULT CURRENT_DATE NOT NULL,
    ends_on date NOT NULL,
    status text DEFAULT 'active'::text NOT NULL,
    created_by uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT mtp_students_range CHECK ((ends_on >= starts_on)),
    CONSTRAINT mtp_students_status_check CHECK ((status = ANY (ARRAY['active'::text, 'completed'::text, 'cancelled'::text]))),
    CONSTRAINT mtp_students_term_check CHECK (((char_length(btrim(term)) >= 2) AND (char_length(btrim(term)) <= 40))),
    CONSTRAINT mtp_students_title_check CHECK (((char_length(btrim(title)) >= 3) AND (char_length(btrim(title)) <= 300)))
);

ALTER TABLE ONLY public.mtp_students FORCE ROW LEVEL SECURITY;


--
-- Name: TABLE mtp_students; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.mtp_students IS 'Supervised MTP / M.Sc project assignment. Access to the portal for a btech/msc student exists only while one row is active and covers today.';


--
-- Name: COLUMN mtp_students.ends_on; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.mtp_students.ends_on IS 'Last day the assignment (and therefore portal access) is live, inclusive.';


--
-- Name: COLUMN mtp_students.status; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.mtp_students.status IS 'active | completed | cancelled. Cancelling ends access immediately; the row is kept for the record.';


--
-- Name: my_guides; Type: VIEW; Schema: public; Owner: -
--

CREATE VIEW public.my_guides AS
 SELECT p.id,
    p.full_name,
    p.display_name,
    p.role_title,
    aa.is_primary,
    aa.status,
    aa.effective_from
   FROM (public.profiles p
     JOIN public.advisor_assignments aa ON ((aa.advisor_id = p.id)))
  WHERE ((aa.student_id = auth.uid()) AND (aa.effective_to IS NULL) AND (aa.status = 'accepted'::text));


--
-- Name: VIEW my_guides; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON VIEW public.my_guides IS 'The signed-in scholar''s accepted guides, limited to name, title and assignment state.';


--
-- Name: notification_digest_queue; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.notification_digest_queue (
    id bigint NOT NULL,
    user_id uuid NOT NULL,
    org_id uuid,
    event_key text NOT NULL,
    channel text DEFAULT 'digest'::text NOT NULL,
    payload jsonb DEFAULT '{}'::jsonb NOT NULL,
    scheduled_for timestamp with time zone DEFAULT now() NOT NULL,
    sent_at timestamp with time zone,
    attempts integer DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT notification_digest_queue_attempts_check CHECK ((attempts >= 0)),
    CONSTRAINT notification_digest_queue_channel_check CHECK ((channel = ANY (ARRAY['email'::text, 'push'::text, 'digest'::text])))
);

ALTER TABLE ONLY public.notification_digest_queue FORCE ROW LEVEL SECURITY;


--
-- Name: TABLE notification_digest_queue; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.notification_digest_queue IS 'Deferred/digest mail held for quiet hours or a per-user cap. Service role only; the outbox dispatcher drains it.';


--
-- Name: notification_digest_queue_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.notification_digest_queue_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: notification_digest_queue_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.notification_digest_queue_id_seq OWNED BY public.notification_digest_queue.id;


--
-- Name: notification_preferences; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.notification_preferences (
    user_id uuid NOT NULL,
    org_id uuid DEFAULT COALESCE(app.active_org_id(), app.default_org_id()),
    category text NOT NULL,
    in_app boolean DEFAULT true NOT NULL,
    push boolean DEFAULT false NOT NULL,
    email boolean DEFAULT true NOT NULL,
    digest boolean DEFAULT true NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT notification_preferences_category_check CHECK ((category = ANY (ARRAY['approval'::text, 'decision'::text, 'booking'::text, 'meeting'::text, 'task'::text, 'announcement'::text, 'security'::text, 'system'::text])))
);

ALTER TABLE ONLY public.notification_preferences FORCE ROW LEVEL SECURITY;


--
-- Name: notifications; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.notifications (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    category text DEFAULT 'general'::text NOT NULL,
    title text NOT NULL,
    body text,
    href text,
    entity_type text,
    entity_id uuid,
    read_at timestamp with time zone,
    emailed_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    org_id uuid DEFAULT COALESCE(app.active_org_id(), app.default_org_id()),
    event_key text,
    urgency text DEFAULT 'daily'::text,
    deep_link text,
    record_type text,
    record_id uuid,
    CONSTRAINT notifications_category_check CHECK ((category = ANY (ARRAY['approval'::text, 'decision'::text, 'booking'::text, 'meeting'::text, 'task'::text, 'announcement'::text, 'security'::text, 'system'::text, 'general'::text]))),
    CONSTRAINT notifications_urgency_check CHECK ((urgency = ANY (ARRAY['immediate'::text, 'daily'::text, 'weekly'::text])))
);

ALTER TABLE ONLY public.notifications FORCE ROW LEVEL SECURITY;


--
-- Name: COLUMN notifications.event_key; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.notifications.event_key IS 'Stable idempotency key from the event envelope (docs/NOTIFICATIONS_AND_SCALE.md §5).';


--
-- Name: COLUMN notifications.urgency; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.notifications.urgency IS 'immediate | daily | weekly. Push is reserved for immediate events.';


--
-- Name: COLUMN notifications.deep_link; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.notifications.deep_link IS 'In-app path the notification opens; supersedes `href` for new rows.';


--
-- Name: office_request_supporters; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.office_request_supporters (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    request_id uuid NOT NULL,
    user_id uuid NOT NULL,
    comment text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT office_request_supporters_comment_check CHECK (((comment IS NULL) OR (char_length(comment) <= 1000)))
);

ALTER TABLE ONLY public.office_request_supporters FORCE ROW LEVEL SECURITY;


--
-- Name: office_requests; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.office_requests (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    ref text,
    title text NOT NULL,
    description text NOT NULL,
    category text DEFAULT 'arrangement'::text NOT NULL,
    requested_by uuid NOT NULL,
    needed_by date,
    estimated_cost numeric(12,2),
    currency text DEFAULT 'INR'::text NOT NULL,
    justification text,
    status text DEFAULT 'open'::text NOT NULL,
    office_note text,
    decided_by uuid,
    decided_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    org_id uuid DEFAULT COALESCE(app.active_org_id(), app.default_org_id()),
    CONSTRAINT office_requests_category_check CHECK ((category = ANY (ARRAY['arrangement'::text, 'procurement'::text, 'maintenance'::text, 'it'::text, 'other'::text]))),
    CONSTRAINT office_requests_currency_check CHECK ((char_length(currency) = 3)),
    CONSTRAINT office_requests_description_check CHECK (((char_length(TRIM(BOTH FROM description)) >= 10) AND (char_length(description) <= 8000))),
    CONSTRAINT office_requests_estimated_cost_check CHECK (((estimated_cost IS NULL) OR (estimated_cost >= (0)::numeric))),
    CONSTRAINT office_requests_status_check CHECK ((status = ANY (ARRAY['open'::text, 'under_review'::text, 'approved'::text, 'rejected'::text, 'fulfilled'::text, 'cancelled'::text]))),
    CONSTRAINT office_requests_title_check CHECK (((char_length(TRIM(BOTH FROM title)) >= 3) AND (char_length(title) <= 200)))
);

ALTER TABLE ONLY public.office_requests FORCE ROW LEVEL SECURITY;


--
-- Name: onboarding_applications; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.onboarding_applications (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    ref text,
    status text DEFAULT 'draft'::text NOT NULL,
    full_name text NOT NULL,
    institute_email public.citext NOT NULL,
    personal_email public.citext NOT NULL,
    phone text NOT NULL,
    role_key text NOT NULL,
    affiliation text DEFAULT 'cqst'::text NOT NULL,
    affiliation_other text,
    emergency_name text,
    emergency_relation text,
    emergency_phone text,
    employee_id text,
    academic_rank text,
    group_name text,
    group_code text,
    research_domains text[] DEFAULT '{}'::text[] NOT NULL,
    office_location text,
    webpage text,
    projects jsonb DEFAULT '[]'::jsonb NOT NULL,
    group_admin boolean DEFAULT false NOT NULL,
    roll_number text,
    joined_on date,
    tenure_end date,
    guide_id uuid,
    co_guide_id uuid,
    group_id uuid,
    project_id uuid,
    funding_source text,
    date_of_birth date,
    gender text,
    blood_group text,
    current_residence text,
    requested_resources text[] DEFAULT '{}'::text[] NOT NULL,
    linux_username text,
    ssh_public_key text,
    compute_tier text,
    tools text[] DEFAULT '{}'::text[] NOT NULL,
    lab_desk text,
    photo_path text,
    id_card_path text,
    safety_accepted boolean DEFAULT false NOT NULL,
    data_policy_accepted boolean DEFAULT false NOT NULL,
    email_otp_hash text,
    email_otp_expires_at timestamp with time zone,
    email_verified_at timestamp with time zone,
    guide_token text,
    guide_approved_at timestamp with time zone,
    guide_note text,
    office_decision text,
    office_note text,
    decided_by uuid,
    decided_at timestamp with time zone,
    created_user_id uuid,
    provisioning_status text DEFAULT 'none'::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    ta_guide_id uuid,
    email_otp_attempts integer DEFAULT 0 NOT NULL,
    prior_institution text,
    highest_degree text,
    orcid text,
    google_scholar text,
    software_other text,
    approval_claim_at timestamp with time zone,
    approval_claim_by uuid,
    org_id uuid DEFAULT COALESCE(app.active_org_id(), app.default_org_id()),
    guide_token_expires_at timestamp with time zone,
    CONSTRAINT onboarding_applications_affiliation_check CHECK ((affiliation ~* '^[a-z0-9][a-z0-9_-]{1,23}$'::text)),
    CONSTRAINT onboarding_applications_compute_tier_check CHECK ((compute_tier = ANY (ARRAY['cpu'::text, 'gpu'::text, 'high_memory'::text]))),
    CONSTRAINT onboarding_applications_full_name_check CHECK ((char_length(TRIM(BOTH FROM full_name)) >= 2)),
    CONSTRAINT onboarding_applications_gender_check CHECK ((gender = ANY (ARRAY['male'::text, 'female'::text, 'non_binary'::text, 'prefer_not_to_say'::text]))),
    CONSTRAINT onboarding_applications_office_decision_check CHECK ((office_decision = ANY (ARRAY['approved'::text, 'rejected'::text]))),
    CONSTRAINT onboarding_applications_provisioning_status_check CHECK ((provisioning_status = ANY (ARRAY['none'::text, 'pending'::text, 'scripted'::text, 'applied'::text, 'failed'::text]))),
    CONSTRAINT onboarding_applications_status_check CHECK ((status = ANY (ARRAY['draft'::text, 'email_verification'::text, 'guide_pending'::text, 'office_review'::text, 'approved'::text, 'rejected'::text, 'withdrawn'::text, 'expired'::text])))
);

ALTER TABLE ONLY public.onboarding_applications FORCE ROW LEVEL SECURITY;


--
-- Name: TABLE onboarding_applications; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.onboarding_applications IS 'Public applications. Released/expired/rejected rows do not block the institute email index; expire_abandoned_onboarding() is the cleanup path and files are retained with the row.';


--
-- Name: COLUMN onboarding_applications.affiliation; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.onboarding_applications.affiliation IS 'Lower-cased org_units.code of the applicant''s unit (CQST today). The old five-value enum is retired; the free-text "other" answer stays in affiliation_other.';


--
-- Name: COLUMN onboarding_applications.email_otp_attempts; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.onboarding_applications.email_otp_attempts IS 'Failed OTP attempts for the current code; reset on issue and on success.';


--
-- Name: COLUMN onboarding_applications.guide_token_expires_at; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.onboarding_applications.guide_token_expires_at IS 'Last instant the emailed guide link may be used. Set with the token on verify/resend; cleared with the token on any decision. Mirrors GUIDE_TOKEN_TTL_MS in src/server/services/onboarding-admin-policy.ts.';


--
-- Name: org_memberships; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.org_memberships (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    org_id uuid NOT NULL,
    user_id uuid NOT NULL,
    member_type text NOT NULL,
    is_primary boolean DEFAULT false NOT NULL,
    status text DEFAULT 'active'::text NOT NULL,
    effective_from date DEFAULT CURRENT_DATE NOT NULL,
    effective_to date,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT org_memberships_dates CHECK (((effective_to IS NULL) OR (effective_to >= effective_from))),
    CONSTRAINT org_memberships_member_type_check CHECK ((member_type = ANY (ARRAY['faculty'::text, 'staff'::text, 'scholar'::text, 'project_staff'::text, 'intern'::text]))),
    CONSTRAINT org_memberships_status_check CHECK ((status = ANY (ARRAY['active'::text, 'inactive'::text, 'alumni'::text, 'suspended'::text])))
);

ALTER TABLE ONLY public.org_memberships FORCE ROW LEVEL SECURITY;


--
-- Name: TABLE org_memberships; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.org_memberships IS 'Person-to-organisation membership. Membership is the authority for org scoping; profiles.org_id is only the home/default org.';


--
-- Name: COLUMN org_memberships.is_primary; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.org_memberships.is_primary IS 'The default org for a person. At most one live primary membership per user is enforced by a partial unique index.';


--
-- Name: COLUMN org_memberships.effective_to; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.org_memberships.effective_to IS 'Last day of membership, inclusive. NULL means open-ended.';


--
-- Name: org_role_seats; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.org_role_seats (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    org_id uuid NOT NULL,
    role_key text NOT NULL,
    holder_id uuid,
    starts_on date DEFAULT CURRENT_DATE NOT NULL,
    ends_on date,
    created_by uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT org_role_seats_dates CHECK (((ends_on IS NULL) OR (ends_on >= starts_on))),
    CONSTRAINT org_role_seats_role_key_check CHECK ((role_key = ANY (ARRAY['office'::text, 'chair'::text])))
);

ALTER TABLE ONLY public.org_role_seats FORCE ROW LEVEL SECURITY;


--
-- Name: TABLE org_role_seats; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.org_role_seats IS 'Dated office/chair seats. One live holder per (org_id, role_key) is enforced by the exclusion constraint plus the one-open-seat unique index; there is no institute-wide chair rule.';


--
-- Name: COLUMN org_role_seats.holder_id; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.org_role_seats.holder_id IS 'Seat holder. Becomes NULL if the auth user is deleted; the office appoints a successor through transfer_org_seat().';


--
-- Name: COLUMN org_role_seats.ends_on; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.org_role_seats.ends_on IS 'Exclusive end date: the first day the holder no longer holds the seat. NULL means open-ended.';


--
-- Name: org_units; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.org_units (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    code public.citext NOT NULL,
    name text NOT NULL,
    kind text NOT NULL,
    parent_id uuid,
    logo_path text,
    office_email public.citext,
    chair_email public.citext,
    active boolean DEFAULT true NOT NULL,
    timezone text DEFAULT 'Asia/Kolkata'::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    setup_completed_at timestamp with time zone,
    setup_by uuid,
    CONSTRAINT org_units_code_shape CHECK ((code OPERATOR(public.~) '^[A-Za-z0-9][A-Za-z0-9_-]{1,23}$'::public.citext)),
    CONSTRAINT org_units_kind_check CHECK ((kind = ANY (ARRAY['school'::text, 'centre'::text, 'institute'::text]))),
    CONSTRAINT org_units_name_len CHECK (((char_length(TRIM(BOTH FROM name)) >= 2) AND (char_length(TRIM(BOTH FROM name)) <= 160))),
    CONSTRAINT org_units_no_self_parent CHECK (((parent_id IS NULL) OR (parent_id <> id)))
);

ALTER TABLE ONLY public.org_units FORCE ROW LEVEL SECURITY;


--
-- Name: TABLE org_units; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.org_units IS 'IIT Mandi schools, centres and the institute. CQST is an independent centre; schools and centres are peers.';


--
-- Name: COLUMN org_units.office_email; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.org_units.office_email IS 'Functional office mailbox for the unit. NULL until a mailbox is explicitly created; this migration creates none.';


--
-- Name: COLUMN org_units.chair_email; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.org_units.chair_email IS 'Functional chair mailbox for the unit. NULL until a mailbox is explicitly created; this migration creates none.';


--
-- Name: COLUMN org_units.timezone; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.org_units.timezone IS 'Display/calendar timezone for the unit. Not a substitute for the session timezone.';


--
-- Name: COLUMN org_units.setup_completed_at; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.org_units.setup_completed_at IS 'When the one-time setup finished. Backfilled to created_at for the seeded CQST row so the console does not show a permanent pending state.';


--
-- Name: COLUMN org_units.setup_by; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.org_units.setup_by IS 'The super administrator who ran the one-time setup. Becomes NULL if that account is deleted.';


--
-- Name: org_units_public; Type: VIEW; Schema: public; Owner: -
--

CREATE VIEW public.org_units_public WITH (security_invoker='false') AS
 SELECT o.id,
    o.code,
    o.name,
    o.kind,
    o.logo_path
   FROM public.org_units o
  WHERE app.can_access_portal();


--
-- Name: VIEW org_units_public; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON VIEW public.org_units_public IS 'Narrow organisation directory: id, code, name, kind, logo_path. Excludes office_email/chair_email and the setup bookkeeping (0081).';


--
-- Name: prof_groups; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.prof_groups (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    name text NOT NULL,
    advisor_id uuid NOT NULL,
    description text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    code text,
    org_id uuid DEFAULT COALESCE(app.active_org_id(), app.default_org_id()) NOT NULL
);

ALTER TABLE ONLY public.prof_groups FORCE ROW LEVEL SECURITY;


--
-- Name: TABLE prof_groups; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.prof_groups IS 'One research group per professor. Scholars join through profiles.group_id.';


--
-- Name: COLUMN prof_groups.org_id; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.prof_groups.org_id IS 'Owning organisation. A research group is never visible outside its org (0081).';


--
-- Name: progress_report_decisions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.progress_report_decisions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    report_id uuid NOT NULL,
    actor_id uuid NOT NULL,
    decision text NOT NULL,
    note text,
    attempt smallint DEFAULT 1 NOT NULL,
    decided_at timestamp with time zone DEFAULT now() NOT NULL,
    org_id uuid DEFAULT COALESCE(app.active_org_id(), app.default_org_id()),
    CONSTRAINT progress_report_decisions_attempt_check CHECK ((attempt >= 1)),
    CONSTRAINT progress_report_decisions_decision_check CHECK ((decision = ANY (ARRAY['approved'::text, 'returned'::text])))
);

ALTER TABLE ONLY public.progress_report_decisions FORCE ROW LEVEL SECURITY;


--
-- Name: TABLE progress_report_decisions; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.progress_report_decisions IS 'Append-only decision trail for a progress report: actor, decision, note and round.';


--
-- Name: project_members; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.project_members (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    project_id uuid NOT NULL,
    user_id uuid NOT NULL,
    member_role text DEFAULT 'staff'::text NOT NULL,
    stipend numeric(12,2),
    joined_on date,
    left_on date,
    status text DEFAULT 'pending'::text NOT NULL,
    approved_by uuid,
    approved_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    org_id uuid DEFAULT COALESCE(app.active_org_id(), app.default_org_id()),
    CONSTRAINT project_members_dates CHECK (((left_on IS NULL) OR (joined_on IS NULL) OR (left_on >= joined_on))),
    CONSTRAINT project_members_role CHECK ((member_role = ANY (ARRAY['pi'::text, 'co_pi'::text, 'jrf'::text, 'srf'::text, 'ra'::text, 'staff'::text]))),
    CONSTRAINT project_members_status CHECK ((status = ANY (ARRAY['pending'::text, 'active'::text, 'inactive'::text, 'rejected'::text])))
);

ALTER TABLE ONLY public.project_members FORCE ROW LEVEL SECURITY;


--
-- Name: projects; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.projects (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    code text NOT NULL,
    title text NOT NULL,
    agency text,
    sanctioned_amount numeric(14,2),
    starts_on date,
    ends_on date,
    status text DEFAULT 'active'::text NOT NULL,
    pi_id uuid,
    description text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    org_id uuid DEFAULT COALESCE(app.active_org_id(), app.default_org_id()),
    CONSTRAINT projects_amount CHECK (((sanctioned_amount IS NULL) OR (sanctioned_amount >= (0)::numeric))),
    CONSTRAINT projects_dates CHECK (((ends_on IS NULL) OR (starts_on IS NULL) OR (ends_on >= starts_on))),
    CONSTRAINT projects_status CHECK ((status = ANY (ARRAY['planned'::text, 'active'::text, 'completed'::text, 'suspended'::text])))
);

ALTER TABLE ONLY public.projects FORCE ROW LEVEL SECURITY;


--
-- Name: push_subscriptions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.push_subscriptions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    endpoint text NOT NULL,
    p256dh text NOT NULL,
    auth text NOT NULL,
    user_agent text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    last_seen_at timestamp with time zone DEFAULT now() NOT NULL
);

ALTER TABLE ONLY public.push_subscriptions FORCE ROW LEVEL SECURITY;


--
-- Name: TABLE push_subscriptions; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.push_subscriptions IS 'One row per browser/device. Endpoint is unique so re-subscribing updates in place.';


--
-- Name: rate_limits; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.rate_limits (
    bucket text NOT NULL,
    key_hash text NOT NULL,
    window_start timestamp with time zone NOT NULL,
    count integer DEFAULT 0 NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    CONSTRAINT rate_limits_count CHECK ((count >= 0))
);

ALTER TABLE ONLY public.rate_limits FORCE ROW LEVEL SECURITY;


--
-- Name: ref_counters; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ref_counters (
    prefix text NOT NULL,
    year integer NOT NULL,
    last_value integer DEFAULT 0 NOT NULL,
    CONSTRAINT ref_counters_non_negative CHECK ((last_value >= 0))
);

ALTER TABLE ONLY public.ref_counters FORCE ROW LEVEL SECURITY;


--
-- Name: reimbursements; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.reimbursements (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    ref text,
    request_id uuid NOT NULL,
    claimant_id uuid NOT NULL,
    claimed_amount numeric(12,2) NOT NULL,
    approved_amount numeric(12,2),
    status text DEFAULT 'submitted'::text NOT NULL,
    verified_by uuid,
    verified_at timestamp with time zone,
    settled_at timestamp with time zone,
    bank_account_enc text,
    notes text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    org_id uuid DEFAULT COALESCE(app.active_org_id(), app.default_org_id()),
    CONSTRAINT reimbursements_approved CHECK (((approved_amount IS NULL) OR (approved_amount >= (0)::numeric))),
    CONSTRAINT reimbursements_claimed CHECK ((claimed_amount >= (0)::numeric)),
    CONSTRAINT reimbursements_status CHECK ((status = ANY (ARRAY['submitted'::text, 'verified'::text, 'settled'::text, 'rejected'::text])))
);

ALTER TABLE ONLY public.reimbursements FORCE ROW LEVEL SECURITY;


--
-- Name: resource_requests; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.resource_requests (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    resource_id uuid NOT NULL,
    requester_id uuid NOT NULL,
    purpose text NOT NULL,
    starts_at timestamp with time zone NOT NULL,
    ends_at timestamp with time zone NOT NULL,
    status text DEFAULT 'pending'::text NOT NULL,
    decided_by uuid,
    decided_at timestamp with time zone,
    decision_note text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT resource_requests_check CHECK ((ends_at > starts_at)),
    CONSTRAINT resource_requests_purpose_check CHECK (((char_length(TRIM(BOTH FROM purpose)) >= 5) AND (char_length(purpose) <= 1000))),
    CONSTRAINT resource_requests_status_check CHECK ((status = ANY (ARRAY['pending'::text, 'approved'::text, 'rejected'::text, 'cancelled'::text])))
);

ALTER TABLE ONLY public.resource_requests FORCE ROW LEVEL SECURITY;


--
-- Name: resources; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.resources (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    code text NOT NULL,
    name text NOT NULL,
    category text NOT NULL,
    description text,
    access_scope text DEFAULT 'common'::text NOT NULL,
    allowed_roles text[] DEFAULT '{}'::text[] NOT NULL,
    allowed_user_ids uuid[] DEFAULT '{}'::uuid[] NOT NULL,
    requires_approval boolean DEFAULT false NOT NULL,
    active boolean DEFAULT true NOT NULL,
    managed_by uuid,
    created_by uuid NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    resource_url text,
    metadata jsonb DEFAULT '{}'::jsonb NOT NULL,
    org_id uuid DEFAULT COALESCE(app.active_org_id(), app.default_org_id()),
    CONSTRAINT resources_access_scope_check CHECK ((access_scope = ANY (ARRAY['common'::text, 'role_based'::text, 'user_specific'::text]))),
    CONSTRAINT resources_category_check CHECK ((category = ANY (ARRAY['lab_equipment'::text, 'server'::text, 'room_asset'::text, 'software'::text, 'book'::text, 'pdf'::text, 'dataset'::text, 'document'::text, 'other'::text]))),
    CONSTRAINT resources_name_check CHECK (((char_length(TRIM(BOTH FROM name)) >= 2) AND (char_length(name) <= 160)))
);

ALTER TABLE ONLY public.resources FORCE ROW LEVEL SECURITY;


--
-- Name: review_cycles; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.review_cycles (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    year integer NOT NULL,
    kind text NOT NULL,
    opens_on date NOT NULL,
    closes_on date NOT NULL,
    grace_until date,
    frozen_at timestamp with time zone,
    created_by uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    org_id uuid DEFAULT COALESCE(app.active_org_id(), app.default_org_id()),
    CONSTRAINT review_cycles_grace CHECK (((grace_until IS NULL) OR (grace_until >= closes_on))),
    CONSTRAINT review_cycles_kind_check CHECK ((kind = ANY (ARRAY['dc'::text, 'apc'::text]))),
    CONSTRAINT review_cycles_range CHECK ((closes_on >= opens_on)),
    CONSTRAINT review_cycles_year_check CHECK (((year >= 2000) AND (year <= 2100)))
);

ALTER TABLE ONLY public.review_cycles FORCE ROW LEVEL SECURITY;


--
-- Name: roles; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.roles (
    key text NOT NULL,
    label text NOT NULL,
    rank integer NOT NULL,
    description text,
    is_system boolean DEFAULT true NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT roles_key_shape CHECK ((key ~ '^[a-z][a-z0-9_]{1,39}$'::text)),
    CONSTRAINT roles_rank_range CHECK (((rank >= 0) AND (rank <= 1000)))
);

ALTER TABLE ONLY public.roles FORCE ROW LEVEL SECURITY;


--
-- Name: COLUMN roles.rank; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.roles.rank IS 'Authority 0-1000. A grant may never exceed the grantor''s rank.';


--
-- Name: room_blocks; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.room_blocks (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    room_id uuid NOT NULL,
    starts_at timestamp with time zone NOT NULL,
    ends_at timestamp with time zone NOT NULL,
    reason text NOT NULL,
    created_by uuid NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT room_block_window CHECK ((ends_at > starts_at))
);

ALTER TABLE ONLY public.room_blocks FORCE ROW LEVEL SECURITY;


--
-- Name: rooms; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.rooms (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    name text NOT NULL,
    capacity integer,
    buffer_minutes integer DEFAULT 15 NOT NULL,
    active boolean DEFAULT true NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    org_id uuid DEFAULT COALESCE(app.active_org_id(), app.default_org_id())
);

ALTER TABLE ONLY public.rooms FORCE ROW LEVEL SECURITY;


--
-- Name: scholar_committee_members; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.scholar_committee_members (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    committee_id uuid NOT NULL,
    user_id uuid,
    external_name text,
    external_email public.citext,
    external_affiliation text,
    external_title text,
    member_role text DEFAULT 'member'::text NOT NULL,
    access_token text DEFAULT encode(public.gen_random_bytes(24), 'hex'::text),
    token_expires_at timestamp with time zone,
    added_by uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    org_id uuid DEFAULT COALESCE(app.active_org_id(), app.default_org_id()),
    CONSTRAINT scholar_committee_members_check CHECK (((user_id IS NOT NULL) OR (external_email IS NOT NULL))),
    CONSTRAINT scholar_committee_members_member_role_check CHECK ((member_role = ANY (ARRAY['chair'::text, 'member'::text, 'co_guide'::text, 'guide'::text])))
);

ALTER TABLE ONLY public.scholar_committee_members FORCE ROW LEVEL SECURITY;


--
-- Name: scholar_committees; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.scholar_committees (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    scholar_id uuid NOT NULL,
    kind text NOT NULL,
    status text DEFAULT 'active'::text NOT NULL,
    created_by uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    org_id uuid DEFAULT COALESCE(app.active_org_id(), app.default_org_id()),
    CONSTRAINT scholar_committees_kind_check CHECK ((kind = ANY (ARRAY['dc'::text, 'apc'::text]))),
    CONSTRAINT scholar_committees_status_check CHECK ((status = ANY (ARRAY['active'::text, 'closed'::text])))
);

ALTER TABLE ONLY public.scholar_committees FORCE ROW LEVEL SECURITY;


--
-- Name: scholar_progress_reports; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.scholar_progress_reports (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    scholar_id uuid NOT NULL,
    period_label text NOT NULL,
    period_start date,
    period_end date,
    summary text NOT NULL,
    file_path text,
    status text DEFAULT 'submitted'::text NOT NULL,
    guide_id uuid,
    guide_note text,
    approved_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    review_cycle_id uuid,
    committee_id uuid,
    review_outcome text,
    attempt smallint DEFAULT 1 NOT NULL,
    decided_by uuid,
    decided_at timestamp with time zone,
    returned_at timestamp with time zone,
    resubmitted_at timestamp with time zone,
    org_id uuid DEFAULT COALESCE(app.active_org_id(), app.default_org_id()),
    CONSTRAINT progress_reports_attempt_positive CHECK (((attempt >= 1) AND (attempt <= 99))),
    CONSTRAINT scholar_progress_reports_review_outcome_check CHECK (((review_outcome IS NULL) OR (review_outcome = ANY (ARRAY['accepted'::text, 'minor_revision'::text, 'major_revision'::text, 'rejected'::text, 'deferred'::text])))),
    CONSTRAINT scholar_progress_reports_status_check CHECK ((status = ANY (ARRAY['submitted'::text, 'approved'::text, 'returned'::text]))),
    CONSTRAINT scholar_progress_reports_summary_check CHECK ((char_length(TRIM(BOTH FROM summary)) >= 10))
);

ALTER TABLE ONLY public.scholar_progress_reports FORCE ROW LEVEL SECURITY;


--
-- Name: COLUMN scholar_progress_reports.attempt; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.scholar_progress_reports.attempt IS 'Correction round: 1 for the first submission, +1 on every resubmission after a return.';


--
-- Name: COLUMN scholar_progress_reports.decided_by; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.scholar_progress_reports.decided_by IS 'The member who last decided (guide, office, chair or administrator). Never the assigned guide by default.';


--
-- Name: COLUMN scholar_progress_reports.returned_at; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.scholar_progress_reports.returned_at IS 'When the report was last returned; cleared on resubmission.';


--
-- Name: server_provisioning; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.server_provisioning (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    application_id uuid,
    linux_username text NOT NULL,
    ssh_public_key text,
    compute_tier text,
    requested_resources text[] DEFAULT '{}'::text[] NOT NULL,
    tools text[] DEFAULT '{}'::text[] NOT NULL,
    status text DEFAULT 'pending'::text NOT NULL,
    script text,
    applied_by uuid,
    applied_at timestamp with time zone,
    notes text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    org_id uuid DEFAULT COALESCE(app.active_org_id(), app.default_org_id()),
    CONSTRAINT server_provisioning_compute_tier_check CHECK ((compute_tier = ANY (ARRAY['cpu'::text, 'gpu'::text, 'high_memory'::text]))),
    CONSTRAINT server_provisioning_status_check CHECK ((status = ANY (ARRAY['pending'::text, 'scripted'::text, 'applied'::text, 'failed'::text])))
);

ALTER TABLE ONLY public.server_provisioning FORCE ROW LEVEL SECURITY;


--
-- Name: ta_duties; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ta_duties (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    scholar_id uuid NOT NULL,
    guide_id uuid,
    incharge_id uuid,
    duty_type text DEFAULT 'semester'::text NOT NULL,
    title text NOT NULL,
    event_id uuid,
    starts_on date NOT NULL,
    ends_on date NOT NULL,
    hours numeric(6,1) DEFAULT 0 NOT NULL,
    status text DEFAULT 'proposed'::text NOT NULL,
    approved_by uuid,
    approved_at timestamp with time zone,
    notes text,
    created_by uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    org_id uuid DEFAULT COALESCE(app.active_org_id(), app.default_org_id()),
    CONSTRAINT ta_duties_duty_type_check CHECK ((duty_type = ANY (ARRAY['semester'::text, 'event'::text]))),
    CONSTRAINT ta_duties_event_link CHECK (((duty_type <> 'event'::text) OR (event_id IS NOT NULL))),
    CONSTRAINT ta_duties_hours_check CHECK ((hours >= (0)::numeric)),
    CONSTRAINT ta_duties_range CHECK ((ends_on >= starts_on)),
    CONSTRAINT ta_duties_status_check CHECK ((status = ANY (ARRAY['proposed'::text, 'approved'::text, 'completed'::text, 'cancelled'::text]))),
    CONSTRAINT ta_duties_title_check CHECK (((char_length(TRIM(BOTH FROM title)) >= 3) AND (char_length(TRIM(BOTH FROM title)) <= 200)))
);

ALTER TABLE ONLY public.ta_duties FORCE ROW LEVEL SECURITY;


--
-- Name: ta_guide_history; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ta_guide_history (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    scholar_id uuid NOT NULL,
    ta_guide_id uuid NOT NULL,
    effective_from date DEFAULT CURRENT_DATE NOT NULL,
    effective_to date,
    changed_by uuid,
    reason text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    org_id uuid DEFAULT COALESCE(app.active_org_id(), app.default_org_id())
);

ALTER TABLE ONLY public.ta_guide_history FORCE ROW LEVEL SECURITY;


--
-- Name: ta_incharge_assignments; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ta_incharge_assignments (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    holder_id uuid NOT NULL,
    starts_on date DEFAULT CURRENT_DATE NOT NULL,
    ends_on date,
    created_by uuid,
    notes text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    org_id uuid DEFAULT COALESCE(app.active_org_id(), app.default_org_id()),
    CONSTRAINT ta_incharge_range CHECK (((ends_on IS NULL) OR (ends_on >= starts_on)))
);

ALTER TABLE ONLY public.ta_incharge_assignments FORCE ROW LEVEL SECURITY;


--
-- Name: ticket_comments; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ticket_comments (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    ticket_id uuid NOT NULL,
    author_id uuid NOT NULL,
    body text NOT NULL,
    is_internal boolean DEFAULT false NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT ticket_comments_body_check CHECK (((char_length(TRIM(BOTH FROM body)) >= 2) AND (char_length(body) <= 4000)))
);

ALTER TABLE ONLY public.ticket_comments FORCE ROW LEVEL SECURITY;


--
-- Name: tickets; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.tickets (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    ref text,
    created_by uuid NOT NULL,
    category text NOT NULL,
    priority text DEFAULT 'normal'::text NOT NULL,
    subject text NOT NULL,
    description text NOT NULL,
    status text DEFAULT 'open'::text NOT NULL,
    assigned_to uuid,
    resolution_note text,
    resolved_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    org_id uuid DEFAULT COALESCE(app.active_org_id(), app.default_org_id()),
    CONSTRAINT tickets_category_check CHECK ((category = ANY (ARRAY['complaint'::text, 'improvement'::text, 'maintenance'::text, 'it_support'::text, 'other'::text]))),
    CONSTRAINT tickets_description_check CHECK (((char_length(TRIM(BOTH FROM description)) >= 10) AND (char_length(description) <= 5000))),
    CONSTRAINT tickets_priority_check CHECK ((priority = ANY (ARRAY['low'::text, 'normal'::text, 'high'::text, 'urgent'::text]))),
    CONSTRAINT tickets_status_check CHECK ((status = ANY (ARRAY['open'::text, 'in_progress'::text, 'resolved'::text, 'closed'::text]))),
    CONSTRAINT tickets_subject_check CHECK (((char_length(TRIM(BOTH FROM subject)) >= 3) AND (char_length(subject) <= 200)))
);

ALTER TABLE ONLY public.tickets FORCE ROW LEVEL SECURITY;


--
-- Name: travel_itineraries; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.travel_itineraries (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    request_id uuid NOT NULL,
    mode text,
    carrier text,
    reference text,
    from_place text,
    to_place text,
    departs_at timestamp with time zone,
    arrives_at timestamp with time zone,
    sort_order integer DEFAULT 0 NOT NULL,
    org_id uuid DEFAULT COALESCE(app.active_org_id(), app.default_org_id())
);

ALTER TABLE ONLY public.travel_itineraries FORCE ROW LEVEL SECURITY;


--
-- Name: user_roles; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.user_roles (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    role_key text NOT NULL,
    scope jsonb DEFAULT '{}'::jsonb NOT NULL,
    granted_by uuid,
    granted_at timestamp with time zone DEFAULT now() NOT NULL,
    expires_at timestamp with time zone,
    CONSTRAINT user_roles_expiry_after_grant CHECK (((expires_at IS NULL) OR (expires_at > granted_at))),
    CONSTRAINT user_roles_scope_object CHECK ((jsonb_typeof(scope) = 'object'::text))
);

ALTER TABLE ONLY public.user_roles FORCE ROW LEVEL SECURITY;


--
-- Name: workspace_tasks; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.workspace_tasks (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    title text NOT NULL,
    description text,
    category text DEFAULT 'task'::text NOT NULL,
    status text DEFAULT 'todo'::text NOT NULL,
    priority text DEFAULT 'normal'::text NOT NULL,
    due_at timestamp with time zone,
    group_id uuid,
    project_id uuid,
    assigned_to uuid,
    submission_note text,
    submission_url text,
    submitted_at timestamp with time zone,
    created_by uuid NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    org_id uuid DEFAULT COALESCE(app.active_org_id(), app.default_org_id()),
    CONSTRAINT workspace_tasks_category_check CHECK ((category = ANY (ARRAY['task'::text, 'deadline'::text, 'submission'::text, 'reading'::text, 'assignment'::text]))),
    CONSTRAINT workspace_tasks_priority_check CHECK ((priority = ANY (ARRAY['low'::text, 'normal'::text, 'high'::text, 'urgent'::text]))),
    CONSTRAINT workspace_tasks_status_check CHECK ((status = ANY (ARRAY['todo'::text, 'in_progress'::text, 'review'::text, 'done'::text]))),
    CONSTRAINT workspace_tasks_title_check CHECK (((char_length(TRIM(BOTH FROM title)) >= 2) AND (char_length(title) <= 200)))
);

ALTER TABLE ONLY public.workspace_tasks FORCE ROW LEVEL SECURITY;


--
-- Name: audit_log id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.audit_log ALTER COLUMN id SET DEFAULT nextval('public.audit_log_id_seq'::regclass);


--
-- Name: auth_events id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.auth_events ALTER COLUMN id SET DEFAULT nextval('public.auth_events_id_seq'::regclass);


--
-- Name: email_events id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.email_events ALTER COLUMN id SET DEFAULT nextval('public.email_events_id_seq'::regclass);


--
-- Name: email_messages seq; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.email_messages ALTER COLUMN seq SET DEFAULT nextval('public.email_messages_seq_seq'::regclass);


--
-- Name: email_outbox id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.email_outbox ALTER COLUMN id SET DEFAULT nextval('public.email_outbox_id_seq'::regclass);


--
-- Name: job_runs id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.job_runs ALTER COLUMN id SET DEFAULT nextval('public.job_runs_id_seq'::regclass);


--
-- Name: leave_approvals seq; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.leave_approvals ALTER COLUMN seq SET DEFAULT nextval('public.leave_approvals_seq_seq'::regclass);


--
-- Name: notification_digest_queue id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.notification_digest_queue ALTER COLUMN id SET DEFAULT nextval('public.notification_digest_queue_id_seq'::regclass);


--
-- Name: academic_calendar_items academic_calendar_items_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.academic_calendar_items
    ADD CONSTRAINT academic_calendar_items_pkey PRIMARY KEY (id);


--
-- Name: advisor_assignments advisor_assignments_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.advisor_assignments
    ADD CONSTRAINT advisor_assignments_pkey PRIMARY KEY (id);


--
-- Name: announcement_reads announcement_reads_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.announcement_reads
    ADD CONSTRAINT announcement_reads_pkey PRIMARY KEY (announcement_id, user_id);


--
-- Name: announcement_targets announcement_targets_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.announcement_targets
    ADD CONSTRAINT announcement_targets_pkey PRIMARY KEY (id);


--
-- Name: announcements announcements_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.announcements
    ADD CONSTRAINT announcements_pkey PRIMARY KEY (id);


--
-- Name: app_settings app_settings_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.app_settings
    ADD CONSTRAINT app_settings_pkey PRIMARY KEY (key);


--
-- Name: audit_log audit_log_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.audit_log
    ADD CONSTRAINT audit_log_pkey PRIMARY KEY (id);


--
-- Name: auth_events auth_events_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.auth_events
    ADD CONSTRAINT auth_events_pkey PRIMARY KEY (id);


--
-- Name: booking_invites booking_invites_booking_id_guest_email_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.booking_invites
    ADD CONSTRAINT booking_invites_booking_id_guest_email_key UNIQUE (booking_id, guest_email);


--
-- Name: booking_invites booking_invites_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.booking_invites
    ADD CONSTRAINT booking_invites_pkey PRIMARY KEY (id);


--
-- Name: booking_invites booking_invites_qr_token_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.booking_invites
    ADD CONSTRAINT booking_invites_qr_token_key UNIQUE (qr_token);


--
-- Name: bug_reports bug_reports_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bug_reports
    ADD CONSTRAINT bug_reports_pkey PRIMARY KEY (id);


--
-- Name: bug_reports bug_reports_ref_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bug_reports
    ADD CONSTRAINT bug_reports_ref_key UNIQUE (ref);


--
-- Name: calendar_subscriptions calendar_subscriptions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.calendar_subscriptions
    ADD CONSTRAINT calendar_subscriptions_pkey PRIMARY KEY (id);


--
-- Name: calendar_subscriptions calendar_subscriptions_token_hash_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.calendar_subscriptions
    ADD CONSTRAINT calendar_subscriptions_token_hash_key UNIQUE (token_hash);


--
-- Name: chat_attachments chat_attachments_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_attachments
    ADD CONSTRAINT chat_attachments_pkey PRIMARY KEY (id);


--
-- Name: chat_channel_members chat_channel_members_channel_id_user_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_channel_members
    ADD CONSTRAINT chat_channel_members_channel_id_user_id_key UNIQUE (channel_id, user_id);


--
-- Name: chat_channel_members chat_channel_members_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_channel_members
    ADD CONSTRAINT chat_channel_members_pkey PRIMARY KEY (id);


--
-- Name: chat_channels chat_channels_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_channels
    ADD CONSTRAINT chat_channels_pkey PRIMARY KEY (id);


--
-- Name: chat_mentions chat_mentions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_mentions
    ADD CONSTRAINT chat_mentions_pkey PRIMARY KEY (message_id, user_id);


--
-- Name: chat_messages chat_messages_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_messages
    ADD CONSTRAINT chat_messages_pkey PRIMARY KEY (id);


--
-- Name: chat_pins chat_pins_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_pins
    ADD CONSTRAINT chat_pins_pkey PRIMARY KEY (channel_id, message_id);


--
-- Name: chat_reactions chat_reactions_message_id_user_id_emoji_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_reactions
    ADD CONSTRAINT chat_reactions_message_id_user_id_emoji_key UNIQUE (message_id, user_id, emoji);


--
-- Name: chat_reactions chat_reactions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_reactions
    ADD CONSTRAINT chat_reactions_pkey PRIMARY KEY (id);


--
-- Name: chat_reports chat_reports_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_reports
    ADD CONSTRAINT chat_reports_pkey PRIMARY KEY (id);


--
-- Name: chat_team_members chat_team_members_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_team_members
    ADD CONSTRAINT chat_team_members_pkey PRIMARY KEY (team_id, user_id);


--
-- Name: chat_teams chat_teams_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_teams
    ADD CONSTRAINT chat_teams_pkey PRIMARY KEY (id);


--
-- Name: claim_approvals claim_approvals_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.claim_approvals
    ADD CONSTRAINT claim_approvals_pkey PRIMARY KEY (id);


--
-- Name: claim_cycles claim_cycles_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.claim_cycles
    ADD CONSTRAINT claim_cycles_pkey PRIMARY KEY (id);


--
-- Name: claim_items claim_items_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.claim_items
    ADD CONSTRAINT claim_items_pkey PRIMARY KEY (id);


--
-- Name: claims claims_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.claims
    ADD CONSTRAINT claims_pkey PRIMARY KEY (id);


--
-- Name: claims claims_ref_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.claims
    ADD CONSTRAINT claims_ref_key UNIQUE (ref);


--
-- Name: compute_jobs compute_jobs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.compute_jobs
    ADD CONSTRAINT compute_jobs_pkey PRIMARY KEY (id);


--
-- Name: compute_jobs compute_jobs_ref_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.compute_jobs
    ADD CONSTRAINT compute_jobs_ref_key UNIQUE (ref);


--
-- Name: conference_approvals conference_approvals_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.conference_approvals
    ADD CONSTRAINT conference_approvals_pkey PRIMARY KEY (id);


--
-- Name: conference_approvals conference_approvals_request_id_stage_attempt_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.conference_approvals
    ADD CONSTRAINT conference_approvals_request_id_stage_attempt_key UNIQUE (request_id, stage, attempt);


--
-- Name: conference_budget_lines conference_budget_lines_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.conference_budget_lines
    ADD CONSTRAINT conference_budget_lines_pkey PRIMARY KEY (id);


--
-- Name: conference_requests conference_requests_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.conference_requests
    ADD CONSTRAINT conference_requests_pkey PRIMARY KEY (id);


--
-- Name: conference_requests conference_requests_ref_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.conference_requests
    ADD CONSTRAINT conference_requests_ref_key UNIQUE (ref);


--
-- Name: consent_records consent_records_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.consent_records
    ADD CONSTRAINT consent_records_pkey PRIMARY KEY (id);


--
-- Name: consent_records consent_records_user_id_kind_version_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.consent_records
    ADD CONSTRAINT consent_records_user_id_kind_version_key UNIQUE (user_id, kind, version);


--
-- Name: digest_preferences digest_preferences_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.digest_preferences
    ADD CONSTRAINT digest_preferences_pkey PRIMARY KEY (user_id);


--
-- Name: digests digests_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.digests
    ADD CONSTRAINT digests_pkey PRIMARY KEY (id);


--
-- Name: email_action_tokens email_action_tokens_nonce_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.email_action_tokens
    ADD CONSTRAINT email_action_tokens_nonce_key UNIQUE (nonce);


--
-- Name: email_action_tokens email_action_tokens_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.email_action_tokens
    ADD CONSTRAINT email_action_tokens_pkey PRIMARY KEY (id);


--
-- Name: email_attachments email_attachments_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.email_attachments
    ADD CONSTRAINT email_attachments_pkey PRIMARY KEY (id);


--
-- Name: email_events email_events_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.email_events
    ADD CONSTRAINT email_events_pkey PRIMARY KEY (id);


--
-- Name: email_messages email_messages_message_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.email_messages
    ADD CONSTRAINT email_messages_message_id_key UNIQUE (message_id);


--
-- Name: email_messages email_messages_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.email_messages
    ADD CONSTRAINT email_messages_pkey PRIMARY KEY (id);


--
-- Name: email_outbox email_outbox_idempotency_key_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.email_outbox
    ADD CONSTRAINT email_outbox_idempotency_key_key UNIQUE (idempotency_key);


--
-- Name: email_outbox email_outbox_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.email_outbox
    ADD CONSTRAINT email_outbox_pkey PRIMARY KEY (id);


--
-- Name: email_suppressions email_suppressions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.email_suppressions
    ADD CONSTRAINT email_suppressions_pkey PRIMARY KEY (email);


--
-- Name: email_threads email_threads_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.email_threads
    ADD CONSTRAINT email_threads_pkey PRIMARY KEY (id);


--
-- Name: email_triage email_triage_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.email_triage
    ADD CONSTRAINT email_triage_pkey PRIMARY KEY (id);


--
-- Name: email_unsubscribes email_unsubscribes_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.email_unsubscribes
    ADD CONSTRAINT email_unsubscribes_pkey PRIMARY KEY (email);


--
-- Name: event_occurrences event_occurrences_event_id_starts_at_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.event_occurrences
    ADD CONSTRAINT event_occurrences_event_id_starts_at_key UNIQUE (event_id, starts_at);


--
-- Name: event_occurrences event_occurrences_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.event_occurrences
    ADD CONSTRAINT event_occurrences_pkey PRIMARY KEY (id);


--
-- Name: event_registrations event_registrations_event_id_user_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.event_registrations
    ADD CONSTRAINT event_registrations_event_id_user_id_key UNIQUE (event_id, user_id);


--
-- Name: event_registrations event_registrations_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.event_registrations
    ADD CONSTRAINT event_registrations_pkey PRIMARY KEY (id);


--
-- Name: event_registrations event_registrations_qr_token_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.event_registrations
    ADD CONSTRAINT event_registrations_qr_token_key UNIQUE (qr_token);


--
-- Name: event_reminders event_reminders_event_id_offset_minutes_channel_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.event_reminders
    ADD CONSTRAINT event_reminders_event_id_offset_minutes_channel_key UNIQUE (event_id, offset_minutes, channel);


--
-- Name: event_reminders event_reminders_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.event_reminders
    ADD CONSTRAINT event_reminders_pkey PRIMARY KEY (id);


--
-- Name: event_speakers event_speakers_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.event_speakers
    ADD CONSTRAINT event_speakers_pkey PRIMARY KEY (id);


--
-- Name: events events_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.events
    ADD CONSTRAINT events_pkey PRIMARY KEY (id);


--
-- Name: feature_flags feature_flags_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.feature_flags
    ADD CONSTRAINT feature_flags_pkey PRIMARY KEY (key);


--
-- Name: freeze_windows freeze_windows_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.freeze_windows
    ADD CONSTRAINT freeze_windows_pkey PRIMARY KEY (id);


--
-- Name: hall_bookings hall_bookings_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.hall_bookings
    ADD CONSTRAINT hall_bookings_pkey PRIMARY KEY (id);


--
-- Name: hall_bookings hall_bookings_ref_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.hall_bookings
    ADD CONSTRAINT hall_bookings_ref_key UNIQUE (ref);


--
-- Name: hall_bookings hall_no_overlap; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.hall_bookings
    ADD CONSTRAINT hall_no_overlap EXCLUDE USING gist (room_id WITH =, tstzrange(starts_at, ends_at, '[)'::text) WITH &&) WHERE ((status = ANY (ARRAY['requested'::text, 'confirmed'::text])));


--
-- Name: internships internships_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.internships
    ADD CONSTRAINT internships_pkey PRIMARY KEY (id);


--
-- Name: invitations invitations_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invitations
    ADD CONSTRAINT invitations_pkey PRIMARY KEY (id);


--
-- Name: invitations invitations_token_hash_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invitations
    ADD CONSTRAINT invitations_token_hash_key UNIQUE (token_hash);


--
-- Name: job_runs job_runs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.job_runs
    ADD CONSTRAINT job_runs_pkey PRIMARY KEY (id);


--
-- Name: leave_approvals leave_approvals_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.leave_approvals
    ADD CONSTRAINT leave_approvals_pkey PRIMARY KEY (id);


--
-- Name: leave_approvals leave_approvals_request_id_stage_attempt_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.leave_approvals
    ADD CONSTRAINT leave_approvals_request_id_stage_attempt_key UNIQUE (request_id, stage, attempt);


--
-- Name: leave_attachments leave_attachments_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.leave_attachments
    ADD CONSTRAINT leave_attachments_pkey PRIMARY KEY (id);


--
-- Name: leave_attachments leave_attachments_request_id_sha256_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.leave_attachments
    ADD CONSTRAINT leave_attachments_request_id_sha256_key UNIQUE (request_id, sha256);


--
-- Name: leave_balances leave_balances_org_user_year_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.leave_balances
    ADD CONSTRAINT leave_balances_org_user_year_key UNIQUE (org_id, user_id, academic_year);


--
-- Name: CONSTRAINT leave_balances_org_user_year_key ON leave_balances; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON CONSTRAINT leave_balances_org_user_year_key ON public.leave_balances IS 'One leave ledger per (org, person, academic year). Replaced (user_id, academic_year) in 0072 so a dual-org member keeps two balances.';


--
-- Name: leave_balances leave_balances_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.leave_balances
    ADD CONSTRAINT leave_balances_pkey PRIMARY KEY (id);


--
-- Name: leave_comments leave_comments_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.leave_comments
    ADD CONSTRAINT leave_comments_pkey PRIMARY KEY (id);


--
-- Name: leave_concurrences leave_concurrences_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.leave_concurrences
    ADD CONSTRAINT leave_concurrences_pkey PRIMARY KEY (id);


--
-- Name: leave_concurrences leave_concurrences_request_id_kind_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.leave_concurrences
    ADD CONSTRAINT leave_concurrences_request_id_kind_key UNIQUE (request_id, kind);


--
-- Name: leave_delegations leave_delegations_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.leave_delegations
    ADD CONSTRAINT leave_delegations_pkey PRIMARY KEY (id);


--
-- Name: leave_requests leave_requests_no_overlap; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.leave_requests
    ADD CONSTRAINT leave_requests_no_overlap EXCLUDE USING gist (applicant_id WITH =, daterange(starts_on, ends_on, '[]'::text) WITH &&) WHERE ((status = ANY (ARRAY['submitted'::public.leave_status, 'advisor_review'::public.leave_status, 'chair_review'::public.leave_status, 'approved'::public.leave_status, 'active'::public.leave_status])));


--
-- Name: leave_requests leave_requests_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.leave_requests
    ADD CONSTRAINT leave_requests_pkey PRIMARY KEY (id);


--
-- Name: leave_requests leave_requests_public_token_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.leave_requests
    ADD CONSTRAINT leave_requests_public_token_key UNIQUE (public_token);


--
-- Name: leave_requests leave_requests_ref_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.leave_requests
    ADD CONSTRAINT leave_requests_ref_key UNIQUE (ref);


--
-- Name: leave_types leave_types_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.leave_types
    ADD CONSTRAINT leave_types_pkey PRIMARY KEY (key);


--
-- Name: meeting_invitees meeting_invitees_meeting_id_user_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.meeting_invitees
    ADD CONSTRAINT meeting_invitees_meeting_id_user_id_key UNIQUE (meeting_id, user_id);


--
-- Name: meeting_invitees meeting_invitees_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.meeting_invitees
    ADD CONSTRAINT meeting_invitees_pkey PRIMARY KEY (id);


--
-- Name: meeting_minutes meeting_minutes_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.meeting_minutes
    ADD CONSTRAINT meeting_minutes_pkey PRIMARY KEY (id);


--
-- Name: meetings meetings_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.meetings
    ADD CONSTRAINT meetings_pkey PRIMARY KEY (id);


--
-- Name: meetings meetings_ref_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.meetings
    ADD CONSTRAINT meetings_ref_key UNIQUE (ref);


--
-- Name: mtp_students mtp_students_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.mtp_students
    ADD CONSTRAINT mtp_students_pkey PRIMARY KEY (id);


--
-- Name: notification_digest_queue notification_digest_queue_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.notification_digest_queue
    ADD CONSTRAINT notification_digest_queue_pkey PRIMARY KEY (id);


--
-- Name: notification_preferences notification_preferences_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.notification_preferences
    ADD CONSTRAINT notification_preferences_pkey PRIMARY KEY (user_id, category);


--
-- Name: notifications notifications_org_event_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.notifications
    ADD CONSTRAINT notifications_org_event_unique UNIQUE (org_id, user_id, event_key);


--
-- Name: CONSTRAINT notifications_org_event_unique ON notifications; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON CONSTRAINT notifications_org_event_unique ON public.notifications IS 'One in-app row per (org, recipient, event key). Replaced (user_id, event_key) in 0072 so the same event in two orgs is two notifications.';


--
-- Name: notifications notifications_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.notifications
    ADD CONSTRAINT notifications_pkey PRIMARY KEY (id);


--
-- Name: office_request_supporters office_request_supporters_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.office_request_supporters
    ADD CONSTRAINT office_request_supporters_pkey PRIMARY KEY (id);


--
-- Name: office_request_supporters office_request_supporters_request_id_user_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.office_request_supporters
    ADD CONSTRAINT office_request_supporters_request_id_user_id_key UNIQUE (request_id, user_id);


--
-- Name: office_requests office_requests_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.office_requests
    ADD CONSTRAINT office_requests_pkey PRIMARY KEY (id);


--
-- Name: office_requests office_requests_ref_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.office_requests
    ADD CONSTRAINT office_requests_ref_key UNIQUE (ref);


--
-- Name: onboarding_applications onboarding_applications_guide_token_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.onboarding_applications
    ADD CONSTRAINT onboarding_applications_guide_token_key UNIQUE (guide_token);


--
-- Name: onboarding_applications onboarding_applications_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.onboarding_applications
    ADD CONSTRAINT onboarding_applications_pkey PRIMARY KEY (id);


--
-- Name: onboarding_applications onboarding_applications_ref_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.onboarding_applications
    ADD CONSTRAINT onboarding_applications_ref_key UNIQUE (ref);


--
-- Name: org_memberships org_memberships_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.org_memberships
    ADD CONSTRAINT org_memberships_pkey PRIMARY KEY (id);


--
-- Name: org_role_seats org_role_seats_no_overlap; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.org_role_seats
    ADD CONSTRAINT org_role_seats_no_overlap EXCLUDE USING gist (org_id WITH =, role_key WITH =, daterange(starts_on, ends_on, '[)'::text) WITH &&);


--
-- Name: org_role_seats org_role_seats_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.org_role_seats
    ADD CONSTRAINT org_role_seats_pkey PRIMARY KEY (id);


--
-- Name: org_units org_units_code_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.org_units
    ADD CONSTRAINT org_units_code_key UNIQUE (code);


--
-- Name: org_units org_units_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.org_units
    ADD CONSTRAINT org_units_pkey PRIMARY KEY (id);


--
-- Name: prof_groups prof_groups_advisor_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.prof_groups
    ADD CONSTRAINT prof_groups_advisor_id_key UNIQUE (advisor_id);


--
-- Name: prof_groups prof_groups_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.prof_groups
    ADD CONSTRAINT prof_groups_pkey PRIMARY KEY (id);


--
-- Name: profiles profiles_email_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.profiles
    ADD CONSTRAINT profiles_email_key UNIQUE (email);


--
-- Name: profiles profiles_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.profiles
    ADD CONSTRAINT profiles_pkey PRIMARY KEY (id);


--
-- Name: progress_report_decisions progress_report_decisions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.progress_report_decisions
    ADD CONSTRAINT progress_report_decisions_pkey PRIMARY KEY (id);


--
-- Name: project_members project_members_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.project_members
    ADD CONSTRAINT project_members_pkey PRIMARY KEY (id);


--
-- Name: project_members project_members_project_id_user_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.project_members
    ADD CONSTRAINT project_members_project_id_user_id_key UNIQUE (project_id, user_id);


--
-- Name: projects projects_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.projects
    ADD CONSTRAINT projects_pkey PRIMARY KEY (id);


--
-- Name: push_subscriptions push_subscriptions_endpoint_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.push_subscriptions
    ADD CONSTRAINT push_subscriptions_endpoint_key UNIQUE (endpoint);


--
-- Name: push_subscriptions push_subscriptions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.push_subscriptions
    ADD CONSTRAINT push_subscriptions_pkey PRIMARY KEY (id);


--
-- Name: rate_limits rate_limits_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.rate_limits
    ADD CONSTRAINT rate_limits_pkey PRIMARY KEY (bucket, key_hash, window_start);


--
-- Name: ref_counters ref_counters_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ref_counters
    ADD CONSTRAINT ref_counters_pkey PRIMARY KEY (prefix, year);


--
-- Name: reimbursements reimbursements_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.reimbursements
    ADD CONSTRAINT reimbursements_pkey PRIMARY KEY (id);


--
-- Name: reimbursements reimbursements_ref_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.reimbursements
    ADD CONSTRAINT reimbursements_ref_key UNIQUE (ref);


--
-- Name: resource_requests resource_requests_no_overlap; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.resource_requests
    ADD CONSTRAINT resource_requests_no_overlap EXCLUDE USING gist (resource_id WITH =, tstzrange(starts_at, ends_at, '[)'::text) WITH &&) WHERE ((status = 'approved'::text));


--
-- Name: resource_requests resource_requests_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.resource_requests
    ADD CONSTRAINT resource_requests_pkey PRIMARY KEY (id);


--
-- Name: resources resources_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.resources
    ADD CONSTRAINT resources_pkey PRIMARY KEY (id);


--
-- Name: review_cycles review_cycles_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.review_cycles
    ADD CONSTRAINT review_cycles_pkey PRIMARY KEY (id);


--
-- Name: roles roles_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.roles
    ADD CONSTRAINT roles_pkey PRIMARY KEY (key);


--
-- Name: room_blocks room_blocks_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.room_blocks
    ADD CONSTRAINT room_blocks_pkey PRIMARY KEY (id);


--
-- Name: rooms rooms_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.rooms
    ADD CONSTRAINT rooms_pkey PRIMARY KEY (id);


--
-- Name: scholar_committee_members scholar_committee_members_access_token_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scholar_committee_members
    ADD CONSTRAINT scholar_committee_members_access_token_key UNIQUE (access_token);


--
-- Name: scholar_committee_members scholar_committee_members_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scholar_committee_members
    ADD CONSTRAINT scholar_committee_members_pkey PRIMARY KEY (id);


--
-- Name: scholar_committees scholar_committees_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scholar_committees
    ADD CONSTRAINT scholar_committees_pkey PRIMARY KEY (id);


--
-- Name: scholar_progress_reports scholar_progress_reports_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scholar_progress_reports
    ADD CONSTRAINT scholar_progress_reports_pkey PRIMARY KEY (id);


--
-- Name: server_provisioning server_provisioning_linux_username_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.server_provisioning
    ADD CONSTRAINT server_provisioning_linux_username_key UNIQUE (linux_username);


--
-- Name: server_provisioning server_provisioning_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.server_provisioning
    ADD CONSTRAINT server_provisioning_pkey PRIMARY KEY (id);


--
-- Name: ta_duties ta_duties_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ta_duties
    ADD CONSTRAINT ta_duties_pkey PRIMARY KEY (id);


--
-- Name: ta_guide_history ta_guide_history_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ta_guide_history
    ADD CONSTRAINT ta_guide_history_pkey PRIMARY KEY (id);


--
-- Name: ta_incharge_assignments ta_incharge_assignments_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ta_incharge_assignments
    ADD CONSTRAINT ta_incharge_assignments_pkey PRIMARY KEY (id);


--
-- Name: ticket_comments ticket_comments_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ticket_comments
    ADD CONSTRAINT ticket_comments_pkey PRIMARY KEY (id);


--
-- Name: tickets tickets_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tickets
    ADD CONSTRAINT tickets_pkey PRIMARY KEY (id);


--
-- Name: tickets tickets_ref_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tickets
    ADD CONSTRAINT tickets_ref_key UNIQUE (ref);


--
-- Name: travel_itineraries travel_itineraries_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.travel_itineraries
    ADD CONSTRAINT travel_itineraries_pkey PRIMARY KEY (id);


--
-- Name: user_roles user_roles_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_roles
    ADD CONSTRAINT user_roles_pkey PRIMARY KEY (id);


--
-- Name: workspace_tasks workspace_tasks_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workspace_tasks
    ADD CONSTRAINT workspace_tasks_pkey PRIMARY KEY (id);


--
-- Name: academic_calendar_dates_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX academic_calendar_dates_idx ON public.academic_calendar_items USING btree (starts_on, ends_on);


--
-- Name: academic_calendar_items_org_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX academic_calendar_items_org_id_idx ON public.academic_calendar_items USING btree (org_id);


--
-- Name: advisor_assignments_advisor_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX advisor_assignments_advisor_idx ON public.advisor_assignments USING btree (advisor_id) WHERE (effective_to IS NULL);


--
-- Name: advisor_assignments_primary_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX advisor_assignments_primary_idx ON public.advisor_assignments USING btree (student_id, advisor_id) WHERE (is_primary AND (status = 'accepted'::text));


--
-- Name: announcement_reads_user_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX announcement_reads_user_idx ON public.announcement_reads USING btree (user_id);


--
-- Name: announcement_targets_announcement_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX announcement_targets_announcement_idx ON public.announcement_targets USING btree (announcement_id);


--
-- Name: announcements_changelog_published_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX announcements_changelog_published_idx ON public.announcements USING btree (published_at DESC) WHERE ((kind = 'changelog'::text) AND (status = 'published'::text));


--
-- Name: announcements_created_by_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX announcements_created_by_idx ON public.announcements USING btree (created_by);


--
-- Name: announcements_org_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX announcements_org_id_idx ON public.announcements USING btree (org_id);


--
-- Name: announcements_org_slug_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX announcements_org_slug_idx ON public.announcements USING btree (org_id, slug) WHERE (org_id IS NOT NULL);


--
-- Name: INDEX announcements_org_slug_idx; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON INDEX public.announcements_org_slug_idx IS '0069: an announcement slug is unique inside its org.';


--
-- Name: announcements_platform_slug_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX announcements_platform_slug_idx ON public.announcements USING btree (slug) WHERE (org_id IS NULL);


--
-- Name: INDEX announcements_platform_slug_idx; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON INDEX public.announcements_platform_slug_idx IS '0069: a platform changelog (org_id is null) keeps a globally unique slug.';


--
-- Name: announcements_published_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX announcements_published_idx ON public.announcements USING btree (published_at DESC) WHERE (status = 'published'::text);


--
-- Name: audit_log_actor_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX audit_log_actor_idx ON public.audit_log USING btree (actor_id, created_at DESC);


--
-- Name: audit_log_break_glass_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX audit_log_break_glass_idx ON public.audit_log USING btree (actor_id, created_at DESC, id DESC) WHERE (action = ANY (ARRAY['platform.break_glass.start'::text, 'platform.break_glass.end'::text]));


--
-- Name: audit_log_entity_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX audit_log_entity_idx ON public.audit_log USING btree (entity_type, entity_id, created_at DESC);


--
-- Name: audit_log_org_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX audit_log_org_id_idx ON public.audit_log USING btree (org_id);


--
-- Name: audit_log_org_time_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX audit_log_org_time_idx ON public.audit_log USING btree (org_id, created_at DESC, id DESC);


--
-- Name: audit_log_time_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX audit_log_time_idx ON public.audit_log USING btree (created_at DESC);


--
-- Name: auth_events_event_time_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX auth_events_event_time_idx ON public.auth_events USING btree (event, created_at DESC);


--
-- Name: auth_events_user_time_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX auth_events_user_time_idx ON public.auth_events USING btree (user_id, created_at DESC);


--
-- Name: booking_invites_booking_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX booking_invites_booking_idx ON public.booking_invites USING btree (booking_id);


--
-- Name: booking_invites_org_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX booking_invites_org_id_idx ON public.booking_invites USING btree (org_id);


--
-- Name: booking_invites_token_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX booking_invites_token_idx ON public.booking_invites USING btree (qr_token);


--
-- Name: bug_reports_creator_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX bug_reports_creator_idx ON public.bug_reports USING btree (created_by);


--
-- Name: bug_reports_org_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX bug_reports_org_id_idx ON public.bug_reports USING btree (org_id);


--
-- Name: bug_reports_status_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX bug_reports_status_idx ON public.bug_reports USING btree (status, created_at DESC);


--
-- Name: calendar_subscriptions_user_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX calendar_subscriptions_user_idx ON public.calendar_subscriptions USING btree (user_id) WHERE (revoked_at IS NULL);


--
-- Name: chat_attachments_message_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX chat_attachments_message_idx ON public.chat_attachments USING btree (message_id);


--
-- Name: chat_attachments_org_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX chat_attachments_org_idx ON public.chat_attachments USING btree (org_id);


--
-- Name: chat_channel_members_org_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX chat_channel_members_org_id_idx ON public.chat_channel_members USING btree (org_id);


--
-- Name: chat_channel_members_user_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX chat_channel_members_user_idx ON public.chat_channel_members USING btree (user_id);


--
-- Name: chat_channels_dm_key_unique_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX chat_channels_dm_key_unique_idx ON public.chat_channels USING btree (dm_key) WHERE (dm_key IS NOT NULL);


--
-- Name: chat_channels_last_message_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX chat_channels_last_message_idx ON public.chat_channels USING btree (last_message_at DESC);


--
-- Name: chat_channels_org_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX chat_channels_org_id_idx ON public.chat_channels USING btree (org_id);


--
-- Name: chat_channels_org_kind_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX chat_channels_org_kind_idx ON public.chat_channels USING btree (org_id, kind);


--
-- Name: chat_channels_team_kind_archived_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX chat_channels_team_kind_archived_idx ON public.chat_channels USING btree (team_id, kind, archived_at);


--
-- Name: chat_mentions_org_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX chat_mentions_org_idx ON public.chat_mentions USING btree (org_id);


--
-- Name: chat_mentions_user_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX chat_mentions_user_idx ON public.chat_mentions USING btree (user_id);


--
-- Name: chat_messages_channel_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX chat_messages_channel_idx ON public.chat_messages USING btree (channel_id, created_at);


--
-- Name: chat_messages_channel_parent_created_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX chat_messages_channel_parent_created_idx ON public.chat_messages USING btree (channel_id, parent_id, created_at);


--
-- Name: chat_messages_org_created_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX chat_messages_org_created_idx ON public.chat_messages USING btree (org_id, created_at DESC);


--
-- Name: chat_messages_org_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX chat_messages_org_id_idx ON public.chat_messages USING btree (org_id);


--
-- Name: chat_messages_parent_created_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX chat_messages_parent_created_idx ON public.chat_messages USING btree (parent_id, created_at);


--
-- Name: chat_pins_message_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX chat_pins_message_idx ON public.chat_pins USING btree (message_id);


--
-- Name: chat_pins_org_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX chat_pins_org_idx ON public.chat_pins USING btree (org_id);


--
-- Name: chat_reactions_message_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX chat_reactions_message_idx ON public.chat_reactions USING btree (message_id);


--
-- Name: chat_reactions_org_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX chat_reactions_org_idx ON public.chat_reactions USING btree (org_id);


--
-- Name: chat_reactions_user_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX chat_reactions_user_idx ON public.chat_reactions USING btree (user_id);


--
-- Name: chat_reports_message_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX chat_reports_message_idx ON public.chat_reports USING btree (message_id);


--
-- Name: chat_reports_org_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX chat_reports_org_id_idx ON public.chat_reports USING btree (org_id);


--
-- Name: chat_reports_reporter_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX chat_reports_reporter_idx ON public.chat_reports USING btree (reporter_id);


--
-- Name: chat_reports_status_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX chat_reports_status_idx ON public.chat_reports USING btree (status, created_at DESC);


--
-- Name: chat_team_members_org_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX chat_team_members_org_idx ON public.chat_team_members USING btree (org_id);


--
-- Name: chat_team_members_user_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX chat_team_members_user_idx ON public.chat_team_members USING btree (user_id);


--
-- Name: chat_teams_org_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX chat_teams_org_idx ON public.chat_teams USING btree (org_id);


--
-- Name: chat_teams_org_visibility_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX chat_teams_org_visibility_idx ON public.chat_teams USING btree (org_id, visibility) WHERE (archived_at IS NULL);


--
-- Name: claim_approvals_approver_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX claim_approvals_approver_idx ON public.claim_approvals USING btree (approver_id);


--
-- Name: claim_approvals_claim_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX claim_approvals_claim_idx ON public.claim_approvals USING btree (claim_id);


--
-- Name: claim_approvals_claim_stage_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX claim_approvals_claim_stage_idx ON public.claim_approvals USING btree (claim_id, stage, decided_at DESC);


--
-- Name: claim_approvals_org_claim_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX claim_approvals_org_claim_idx ON public.claim_approvals USING btree (org_id, claim_id, stage);


--
-- Name: claim_approvals_org_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX claim_approvals_org_id_idx ON public.claim_approvals USING btree (org_id);


--
-- Name: claim_approvals_stage_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX claim_approvals_stage_idx ON public.claim_approvals USING btree (claim_id, stage, decided_at DESC);


--
-- Name: claim_cycles_live_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX claim_cycles_live_idx ON public.claim_cycles USING btree (year, scope_type);


--
-- Name: claim_cycles_org_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX claim_cycles_org_id_idx ON public.claim_cycles USING btree (org_id);


--
-- Name: claim_cycles_unique_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX claim_cycles_unique_idx ON public.claim_cycles USING btree (org_id, year, scope_type, COALESCE(scope_id, '00000000-0000-0000-0000-000000000000'::uuid));


--
-- Name: claim_cycles_year_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX claim_cycles_year_idx ON public.claim_cycles USING btree (year, opens_on);


--
-- Name: claim_items_claim_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX claim_items_claim_idx ON public.claim_items USING btree (claim_id);


--
-- Name: claims_attempt_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX claims_attempt_idx ON public.claims USING btree (claimant_id, attempt);


--
-- Name: claims_claimant_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX claims_claimant_idx ON public.claims USING btree (claimant_id);


--
-- Name: claims_created_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX claims_created_idx ON public.claims USING btree (created_at DESC);


--
-- Name: claims_kind_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX claims_kind_idx ON public.claims USING btree (kind);


--
-- Name: claims_org_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX claims_org_id_idx ON public.claims USING btree (org_id);


--
-- Name: claims_org_status_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX claims_org_status_idx ON public.claims USING btree (org_id, status, incurred_on);


--
-- Name: claims_raised_by_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX claims_raised_by_idx ON public.claims USING btree (raised_by);


--
-- Name: claims_status_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX claims_status_idx ON public.claims USING btree (status);


--
-- Name: committee_members_committee_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX committee_members_committee_idx ON public.scholar_committee_members USING btree (committee_id);


--
-- Name: compute_jobs_org_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX compute_jobs_org_idx ON public.compute_jobs USING btree (org_id, created_at DESC);


--
-- Name: compute_jobs_pueue_task_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX compute_jobs_pueue_task_idx ON public.compute_jobs USING btree (pueue_task_id) WHERE (pueue_task_id IS NOT NULL);


--
-- Name: compute_jobs_status_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX compute_jobs_status_idx ON public.compute_jobs USING btree (status, scheduled_start);


--
-- Name: compute_jobs_user_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX compute_jobs_user_idx ON public.compute_jobs USING btree (submitted_by, created_at DESC);


--
-- Name: conference_approvals_org_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX conference_approvals_org_id_idx ON public.conference_approvals USING btree (org_id);


--
-- Name: conference_approvals_request_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX conference_approvals_request_idx ON public.conference_approvals USING btree (request_id, decided_at);


--
-- Name: conference_budget_lines_org_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX conference_budget_lines_org_id_idx ON public.conference_budget_lines USING btree (org_id);


--
-- Name: conference_budget_lines_request_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX conference_budget_lines_request_idx ON public.conference_budget_lines USING btree (request_id, sort_order);


--
-- Name: conference_requests_applicant_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX conference_requests_applicant_idx ON public.conference_requests USING btree (applicant_id, starts_on DESC);


--
-- Name: conference_requests_org_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX conference_requests_org_id_idx ON public.conference_requests USING btree (org_id);


--
-- Name: conference_requests_org_status_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX conference_requests_org_status_idx ON public.conference_requests USING btree (org_id, status, starts_on);


--
-- Name: conference_requests_status_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX conference_requests_status_idx ON public.conference_requests USING btree (status, starts_on);


--
-- Name: digests_org_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX digests_org_id_idx ON public.digests USING btree (org_id);


--
-- Name: digests_org_kind_period_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX digests_org_kind_period_idx ON public.digests USING btree (org_id, kind, period_start);


--
-- Name: email_action_tokens_approver_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX email_action_tokens_approver_idx ON public.email_action_tokens USING btree (approver_id);


--
-- Name: email_action_tokens_org_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX email_action_tokens_org_id_idx ON public.email_action_tokens USING btree (org_id);


--
-- Name: email_action_tokens_request_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX email_action_tokens_request_idx ON public.email_action_tokens USING btree (request_id);


--
-- Name: email_action_tokens_unused_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX email_action_tokens_unused_idx ON public.email_action_tokens USING btree (nonce) WHERE (used_at IS NULL);


--
-- Name: email_attachments_message_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX email_attachments_message_idx ON public.email_attachments USING btree (message_id);


--
-- Name: email_attachments_org_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX email_attachments_org_id_idx ON public.email_attachments USING btree (org_id);


--
-- Name: email_events_org_created_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX email_events_org_created_idx ON public.email_events USING btree (org_id, created_at DESC);


--
-- Name: email_events_outbox_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX email_events_outbox_idx ON public.email_events USING btree (outbox_id);


--
-- Name: email_events_recipient_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX email_events_recipient_idx ON public.email_events USING btree (to_email, created_at DESC);


--
-- Name: email_messages_entity_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX email_messages_entity_idx ON public.email_messages USING btree (linked_entity_type, linked_entity_id, received_at);


--
-- Name: email_messages_from_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX email_messages_from_idx ON public.email_messages USING btree (from_email, received_at DESC);


--
-- Name: email_messages_org_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX email_messages_org_id_idx ON public.email_messages USING btree (org_id);


--
-- Name: email_messages_org_received_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX email_messages_org_received_idx ON public.email_messages USING btree (org_id, received_at DESC);


--
-- Name: email_messages_status_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX email_messages_status_idx ON public.email_messages USING btree (status, received_at DESC);


--
-- Name: email_messages_thread_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX email_messages_thread_idx ON public.email_messages USING btree (thread_id, received_at);


--
-- Name: email_outbox_due_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX email_outbox_due_idx ON public.email_outbox USING btree (scheduled_for) WHERE (status = 'queued'::public.outbox_status);


--
-- Name: email_outbox_org_due_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX email_outbox_org_due_idx ON public.email_outbox USING btree (org_id, scheduled_for) WHERE (status = ANY (ARRAY['queued'::public.outbox_status, 'failed'::public.outbox_status]));


--
-- Name: email_outbox_org_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX email_outbox_org_id_idx ON public.email_outbox USING btree (org_id);


--
-- Name: email_outbox_recipient_created_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX email_outbox_recipient_created_idx ON public.email_outbox USING btree (to_email, created_at DESC);


--
-- Name: email_outbox_recipient_status_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX email_outbox_recipient_status_idx ON public.email_outbox USING btree (to_email, status) WHERE (status = ANY (ARRAY['queued'::public.outbox_status, 'failed'::public.outbox_status]));


--
-- Name: email_outbox_status_due_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX email_outbox_status_due_idx ON public.email_outbox USING btree (status, scheduled_for, attempts) WHERE (status = ANY (ARRAY['queued'::public.outbox_status, 'failed'::public.outbox_status]));


--
-- Name: email_suppressions_org_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX email_suppressions_org_idx ON public.email_suppressions USING btree (org_id, email);


--
-- Name: email_threads_entity_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX email_threads_entity_idx ON public.email_threads USING btree (linked_entity_type, linked_entity_id);


--
-- Name: email_threads_org_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX email_threads_org_id_idx ON public.email_threads USING btree (org_id);


--
-- Name: email_triage_open_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX email_triage_open_idx ON public.email_triage USING btree (message_id) WHERE (status = 'open'::public.email_triage_status);


--
-- Name: email_triage_org_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX email_triage_org_id_idx ON public.email_triage USING btree (org_id);


--
-- Name: email_unsubscribes_user_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX email_unsubscribes_user_idx ON public.email_unsubscribes USING btree (user_id);


--
-- Name: event_occurrences_org_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX event_occurrences_org_id_idx ON public.event_occurrences USING btree (org_id);


--
-- Name: event_occurrences_start_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX event_occurrences_start_idx ON public.event_occurrences USING btree (starts_at);


--
-- Name: event_registrations_guest_email_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX event_registrations_guest_email_idx ON public.event_registrations USING btree (event_id, lower(guest_email)) WHERE (guest_email IS NOT NULL);


--
-- Name: event_registrations_org_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX event_registrations_org_id_idx ON public.event_registrations USING btree (org_id);


--
-- Name: event_registrations_qr_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX event_registrations_qr_idx ON public.event_registrations USING btree (qr_token) WHERE (qr_token IS NOT NULL);


--
-- Name: event_registrations_user_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX event_registrations_user_idx ON public.event_registrations USING btree (user_id);


--
-- Name: event_reminders_org_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX event_reminders_org_id_idx ON public.event_reminders USING btree (org_id);


--
-- Name: event_speakers_event_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX event_speakers_event_idx ON public.event_speakers USING btree (event_id, sort_order);


--
-- Name: event_speakers_org_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX event_speakers_org_id_idx ON public.event_speakers USING btree (org_id);


--
-- Name: events_created_by_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX events_created_by_idx ON public.events USING btree (created_by);


--
-- Name: events_org_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX events_org_id_idx ON public.events USING btree (org_id);


--
-- Name: events_org_slug_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX events_org_slug_idx ON public.events USING btree (org_id, slug) WHERE (org_id IS NOT NULL);


--
-- Name: INDEX events_org_slug_idx; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON INDEX public.events_org_slug_idx IS '0069: an event slug is unique inside its org (the tenant URL namespace).';


--
-- Name: events_org_start_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX events_org_start_idx ON public.events USING btree (org_id, starts_at) WHERE (status = 'published'::text);


--
-- Name: events_platform_slug_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX events_platform_slug_idx ON public.events USING btree (slug) WHERE (org_id IS NULL);


--
-- Name: INDEX events_platform_slug_idx; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON INDEX public.events_platform_slug_idx IS '0069: a platform (org-less) event keeps a globally unique slug.';


--
-- Name: events_slug_trgm_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX events_slug_trgm_idx ON public.events USING gin (slug public.gin_trgm_ops);


--
-- Name: events_starts_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX events_starts_idx ON public.events USING btree (starts_at) WHERE (status = 'published'::text);


--
-- Name: freeze_windows_live_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX freeze_windows_live_idx ON public.freeze_windows USING btree (module, ends_at) WHERE active;


--
-- Name: freeze_windows_module_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX freeze_windows_module_idx ON public.freeze_windows USING btree (module, starts_at, ends_at);


--
-- Name: freeze_windows_org_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX freeze_windows_org_id_idx ON public.freeze_windows USING btree (org_id);


--
-- Name: freeze_windows_scope_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX freeze_windows_scope_idx ON public.freeze_windows USING btree (scope_type, scope_id);


--
-- Name: hall_bookings_decided_by_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX hall_bookings_decided_by_idx ON public.hall_bookings USING btree (decided_by);


--
-- Name: hall_bookings_ends_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX hall_bookings_ends_idx ON public.hall_bookings USING btree (ends_at) WHERE (status = 'confirmed'::text);


--
-- Name: hall_bookings_org_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX hall_bookings_org_id_idx ON public.hall_bookings USING btree (org_id);


--
-- Name: hall_bookings_org_start_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX hall_bookings_org_start_idx ON public.hall_bookings USING btree (org_id, starts_at);


--
-- Name: hall_bookings_parent_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX hall_bookings_parent_idx ON public.hall_bookings USING btree (parent_booking_id);


--
-- Name: hall_bookings_requester_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX hall_bookings_requester_idx ON public.hall_bookings USING btree (requested_by);


--
-- Name: hall_bookings_room_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX hall_bookings_room_idx ON public.hall_bookings USING btree (room_id, starts_at);


--
-- Name: internships_live_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX internships_live_idx ON public.internships USING btree (person_id, ends_on) WHERE (status = 'active'::text);


--
-- Name: internships_one_active_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX internships_one_active_idx ON public.internships USING btree (org_id, person_id) WHERE (status = 'active'::text);


--
-- Name: internships_org_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX internships_org_idx ON public.internships USING btree (org_id, status);


--
-- Name: internships_person_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX internships_person_idx ON public.internships USING btree (person_id, starts_on DESC);


--
-- Name: internships_project_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX internships_project_idx ON public.internships USING btree (project_id) WHERE (project_id IS NOT NULL);


--
-- Name: internships_supervisor_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX internships_supervisor_idx ON public.internships USING btree (supervisor_id, starts_on DESC);


--
-- Name: invitations_email_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX invitations_email_idx ON public.invitations USING btree (email);


--
-- Name: invitations_open_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX invitations_open_idx ON public.invitations USING btree (expires_at) WHERE ((accepted_at IS NULL) AND (revoked_at IS NULL));


--
-- Name: invitations_org_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX invitations_org_id_idx ON public.invitations USING btree (org_id);


--
-- Name: job_runs_job_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX job_runs_job_idx ON public.job_runs USING btree (job, started_at DESC);


--
-- Name: leave_approvals_approver_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX leave_approvals_approver_idx ON public.leave_approvals USING btree (approver_id, decided_at DESC);


--
-- Name: leave_approvals_request_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX leave_approvals_request_idx ON public.leave_approvals USING btree (request_id, decided_at);


--
-- Name: leave_attachments_org_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX leave_attachments_org_id_idx ON public.leave_attachments USING btree (org_id);


--
-- Name: leave_balances_org_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX leave_balances_org_id_idx ON public.leave_balances USING btree (org_id);


--
-- Name: leave_balances_year_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX leave_balances_year_idx ON public.leave_balances USING btree (academic_year);


--
-- Name: leave_comments_org_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX leave_comments_org_id_idx ON public.leave_comments USING btree (org_id);


--
-- Name: leave_comments_org_request_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX leave_comments_org_request_idx ON public.leave_comments USING btree (org_id, request_id, created_at);


--
-- Name: leave_comments_request_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX leave_comments_request_idx ON public.leave_comments USING btree (request_id, created_at);


--
-- Name: leave_concurrences_person_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX leave_concurrences_person_idx ON public.leave_concurrences USING btree (person_id, recorded_at DESC);


--
-- Name: leave_delegations_active_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX leave_delegations_active_idx ON public.leave_delegations USING btree (delegator_id) WHERE (revoked_at IS NULL);


--
-- Name: leave_delegations_delegate_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX leave_delegations_delegate_idx ON public.leave_delegations USING btree (delegate_id) WHERE (revoked_at IS NULL);


--
-- Name: leave_delegations_org_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX leave_delegations_org_id_idx ON public.leave_delegations USING btree (org_id);


--
-- Name: leave_requests_academic_year_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX leave_requests_academic_year_idx ON public.leave_requests USING btree (academic_year);


--
-- Name: leave_requests_applicant_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX leave_requests_applicant_idx ON public.leave_requests USING btree (applicant_id, starts_on DESC);


--
-- Name: leave_requests_open_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX leave_requests_open_idx ON public.leave_requests USING btree (starts_on) WHERE (status = ANY (ARRAY['submitted'::public.leave_status, 'advisor_review'::public.leave_status, 'chair_review'::public.leave_status]));


--
-- Name: leave_requests_org_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX leave_requests_org_id_idx ON public.leave_requests USING btree (org_id);


--
-- Name: leave_requests_org_status_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX leave_requests_org_status_idx ON public.leave_requests USING btree (org_id, status, starts_on);


--
-- Name: leave_requests_raised_by_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX leave_requests_raised_by_idx ON public.leave_requests USING btree (raised_by);


--
-- Name: leave_requests_ref_trgm_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX leave_requests_ref_trgm_idx ON public.leave_requests USING gin (ref public.gin_trgm_ops);


--
-- Name: leave_requests_status_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX leave_requests_status_idx ON public.leave_requests USING btree (status, starts_on);


--
-- Name: meeting_invitees_org_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX meeting_invitees_org_id_idx ON public.meeting_invitees USING btree (org_id);


--
-- Name: meeting_invitees_user_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX meeting_invitees_user_idx ON public.meeting_invitees USING btree (user_id);


--
-- Name: meeting_minutes_event_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX meeting_minutes_event_idx ON public.meeting_minutes USING btree (event_id);


--
-- Name: meeting_minutes_event_version_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX meeting_minutes_event_version_idx ON public.meeting_minutes USING btree (event_id, version) WHERE (event_id IS NOT NULL);


--
-- Name: meeting_minutes_meeting_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX meeting_minutes_meeting_idx ON public.meeting_minutes USING btree (meeting_id);


--
-- Name: meeting_minutes_meeting_version_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX meeting_minutes_meeting_version_idx ON public.meeting_minutes USING btree (meeting_id, version) WHERE (meeting_id IS NOT NULL);


--
-- Name: meeting_minutes_org_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX meeting_minutes_org_id_idx ON public.meeting_minutes USING btree (org_id);


--
-- Name: meeting_minutes_revises_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX meeting_minutes_revises_idx ON public.meeting_minutes USING btree (revises_id) WHERE (revises_id IS NOT NULL);


--
-- Name: meetings_ends_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX meetings_ends_idx ON public.meetings USING btree (ends_at) WHERE (status = 'scheduled'::text);


--
-- Name: meetings_org_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX meetings_org_id_idx ON public.meetings USING btree (org_id);


--
-- Name: meetings_org_start_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX meetings_org_start_idx ON public.meetings USING btree (org_id, starts_at);


--
-- Name: meetings_room_booking_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX meetings_room_booking_idx ON public.meetings USING btree (room_booking_id) WHERE (room_booking_id IS NOT NULL);


--
-- Name: meetings_room_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX meetings_room_idx ON public.meetings USING btree (room_id, starts_at);


--
-- Name: meetings_sched_start_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX meetings_sched_start_idx ON public.meetings USING btree (starts_at) WHERE (status = 'scheduled'::text);


--
-- Name: mtp_students_guide_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX mtp_students_guide_idx ON public.mtp_students USING btree (guide_id, starts_on DESC);


--
-- Name: mtp_students_live_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX mtp_students_live_idx ON public.mtp_students USING btree (student_id, ends_on) WHERE (status = 'active'::text);


--
-- Name: mtp_students_one_active_per_term_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX mtp_students_one_active_per_term_idx ON public.mtp_students USING btree (org_id, student_id, term) WHERE (status = 'active'::text);


--
-- Name: mtp_students_org_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX mtp_students_org_idx ON public.mtp_students USING btree (org_id, status);


--
-- Name: mtp_students_project_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX mtp_students_project_idx ON public.mtp_students USING btree (project_id) WHERE (project_id IS NOT NULL);


--
-- Name: mtp_students_student_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX mtp_students_student_idx ON public.mtp_students USING btree (student_id, starts_on DESC);


--
-- Name: notification_digest_queue_due_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX notification_digest_queue_due_idx ON public.notification_digest_queue USING btree (scheduled_for) WHERE (sent_at IS NULL);


--
-- Name: notification_digest_queue_unique_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX notification_digest_queue_unique_idx ON public.notification_digest_queue USING btree (user_id, event_key, channel) WHERE (sent_at IS NULL);


--
-- Name: notification_digest_queue_user_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX notification_digest_queue_user_idx ON public.notification_digest_queue USING btree (user_id, sent_at);


--
-- Name: notification_preferences_org_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX notification_preferences_org_idx ON public.notification_preferences USING btree (org_id, category);


--
-- Name: notifications_org_created_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX notifications_org_created_idx ON public.notifications USING btree (org_id, created_at DESC);


--
-- Name: notifications_unread_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX notifications_unread_idx ON public.notifications USING btree (user_id) WHERE (read_at IS NULL);


--
-- Name: notifications_unread_org_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX notifications_unread_org_idx ON public.notifications USING btree (org_id, user_id) WHERE (read_at IS NULL);


--
-- Name: notifications_user_created_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX notifications_user_created_idx ON public.notifications USING btree (user_id, created_at DESC, id);


--
-- Name: notifications_user_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX notifications_user_idx ON public.notifications USING btree (user_id, created_at DESC);


--
-- Name: notifications_user_read_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX notifications_user_read_idx ON public.notifications USING btree (user_id, read_at);


--
-- Name: office_request_supporters_request_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX office_request_supporters_request_idx ON public.office_request_supporters USING btree (request_id, created_at);


--
-- Name: office_requests_org_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX office_requests_org_id_idx ON public.office_requests USING btree (org_id);


--
-- Name: office_requests_requester_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX office_requests_requester_idx ON public.office_requests USING btree (requested_by);


--
-- Name: office_requests_status_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX office_requests_status_idx ON public.office_requests USING btree (status, created_at DESC);


--
-- Name: onboarding_applications_org_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX onboarding_applications_org_id_idx ON public.onboarding_applications USING btree (org_id);


--
-- Name: onboarding_guide_token_expires_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX onboarding_guide_token_expires_idx ON public.onboarding_applications USING btree (guide_token_expires_at) WHERE (guide_token IS NOT NULL);


--
-- Name: onboarding_institute_email_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX onboarding_institute_email_idx ON public.onboarding_applications USING btree (institute_email) WHERE (status <> ALL (ARRAY['withdrawn'::text, 'rejected'::text, 'expired'::text]));


--
-- Name: onboarding_status_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX onboarding_status_idx ON public.onboarding_applications USING btree (status, created_at DESC);


--
-- Name: onboarding_ta_guide_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX onboarding_ta_guide_idx ON public.onboarding_applications USING btree (ta_guide_id) WHERE (ta_guide_id IS NOT NULL);


--
-- Name: one_primary_advisor_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX one_primary_advisor_idx ON public.advisor_assignments USING btree (student_id) WHERE (is_primary AND (effective_to IS NULL));


--
-- Name: org_memberships_one_active_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX org_memberships_one_active_idx ON public.org_memberships USING btree (org_id, user_id) WHERE (status = 'active'::text);


--
-- Name: org_memberships_one_primary_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX org_memberships_one_primary_idx ON public.org_memberships USING btree (user_id) WHERE (is_primary AND (status = 'active'::text) AND (effective_to IS NULL));


--
-- Name: org_memberships_org_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX org_memberships_org_idx ON public.org_memberships USING btree (org_id, status);


--
-- Name: org_memberships_org_status_effective_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX org_memberships_org_status_effective_idx ON public.org_memberships USING btree (org_id, status, effective_to);


--
-- Name: org_memberships_primary_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX org_memberships_primary_idx ON public.org_memberships USING btree (user_id) WHERE (is_primary AND (effective_to IS NULL));


--
-- Name: org_memberships_user_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX org_memberships_user_idx ON public.org_memberships USING btree (user_id, status);


--
-- Name: org_role_seats_holder_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX org_role_seats_holder_idx ON public.org_role_seats USING btree (holder_id, role_key);


--
-- Name: org_role_seats_one_open_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX org_role_seats_one_open_idx ON public.org_role_seats USING btree (org_id, role_key) WHERE (ends_on IS NULL);


--
-- Name: org_role_seats_org_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX org_role_seats_org_idx ON public.org_role_seats USING btree (org_id, role_key, starts_on DESC);


--
-- Name: org_units_active_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX org_units_active_idx ON public.org_units USING btree (active);


--
-- Name: org_units_kind_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX org_units_kind_idx ON public.org_units USING btree (kind, active);


--
-- Name: org_units_parent_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX org_units_parent_idx ON public.org_units USING btree (parent_id);


--
-- Name: org_units_setup_pending_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX org_units_setup_pending_idx ON public.org_units USING btree (created_at) WHERE (setup_completed_at IS NULL);


--
-- Name: prof_groups_code_uidx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX prof_groups_code_uidx ON public.prof_groups USING btree (upper(code)) WHERE (code IS NOT NULL);


--
-- Name: prof_groups_org_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX prof_groups_org_id_idx ON public.prof_groups USING btree (org_id);


--
-- Name: prof_groups_org_name_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX prof_groups_org_name_idx ON public.prof_groups USING btree (org_id, name);


--
-- Name: profiles_department_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX profiles_department_idx ON public.profiles USING btree (department);


--
-- Name: profiles_full_name_trgm_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX profiles_full_name_trgm_idx ON public.profiles USING gin (full_name public.gin_trgm_ops);


--
-- Name: profiles_linux_username_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX profiles_linux_username_idx ON public.profiles USING btree (lower(linux_username)) WHERE (linux_username IS NOT NULL);


--
-- Name: profiles_org_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX profiles_org_id_idx ON public.profiles USING btree (org_id);


--
-- Name: profiles_org_status_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX profiles_org_status_idx ON public.profiles USING btree (org_id, status);


--
-- Name: profiles_status_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX profiles_status_idx ON public.profiles USING btree (status);


--
-- Name: progress_decisions_report_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX progress_decisions_report_idx ON public.progress_report_decisions USING btree (report_id, decided_at DESC);


--
-- Name: progress_report_decisions_org_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX progress_report_decisions_org_id_idx ON public.progress_report_decisions USING btree (org_id);


--
-- Name: progress_reports_committee_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX progress_reports_committee_idx ON public.scholar_progress_reports USING btree (committee_id);


--
-- Name: progress_reports_cycle_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX progress_reports_cycle_idx ON public.scholar_progress_reports USING btree (review_cycle_id);


--
-- Name: progress_reports_decided_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX progress_reports_decided_idx ON public.scholar_progress_reports USING btree (decided_by);


--
-- Name: progress_reports_org_scholar_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX progress_reports_org_scholar_idx ON public.scholar_progress_reports USING btree (org_id, scholar_id, created_at DESC);


--
-- Name: progress_reports_scholar_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX progress_reports_scholar_idx ON public.scholar_progress_reports USING btree (scholar_id, period_end DESC);


--
-- Name: project_members_lead_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX project_members_lead_idx ON public.project_members USING btree (project_id, status, member_role);


--
-- Name: project_members_org_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX project_members_org_id_idx ON public.project_members USING btree (org_id);


--
-- Name: project_members_pending_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX project_members_pending_idx ON public.project_members USING btree (project_id) WHERE (status = 'pending'::text);


--
-- Name: project_members_user_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX project_members_user_idx ON public.project_members USING btree (user_id);


--
-- Name: projects_org_code_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX projects_org_code_idx ON public.projects USING btree (org_id, code) WHERE (org_id IS NOT NULL);


--
-- Name: INDEX projects_org_code_idx; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON INDEX public.projects_org_code_idx IS '0069: a project code is unique inside its org.';


--
-- Name: projects_org_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX projects_org_id_idx ON public.projects USING btree (org_id);


--
-- Name: projects_org_status_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX projects_org_status_idx ON public.projects USING btree (org_id, status);


--
-- Name: projects_pi_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX projects_pi_idx ON public.projects USING btree (pi_id);


--
-- Name: projects_platform_code_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX projects_platform_code_idx ON public.projects USING btree (code) WHERE (org_id IS NULL);


--
-- Name: INDEX projects_platform_code_idx; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON INDEX public.projects_platform_code_idx IS '0069: an org-less (pre-backfill) project keeps a globally unique code.';


--
-- Name: projects_status_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX projects_status_idx ON public.projects USING btree (status);


--
-- Name: projects_status_pi_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX projects_status_pi_idx ON public.projects USING btree (status, pi_id);


--
-- Name: push_subscriptions_user_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX push_subscriptions_user_idx ON public.push_subscriptions USING btree (user_id);


--
-- Name: rate_limits_expiry_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX rate_limits_expiry_idx ON public.rate_limits USING btree (expires_at);


--
-- Name: reimbursements_claimant_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX reimbursements_claimant_idx ON public.reimbursements USING btree (claimant_id, created_at DESC);


--
-- Name: reimbursements_org_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX reimbursements_org_id_idx ON public.reimbursements USING btree (org_id);


--
-- Name: reimbursements_org_status_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX reimbursements_org_status_idx ON public.reimbursements USING btree (org_id, status, created_at DESC);


--
-- Name: reimbursements_request_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX reimbursements_request_idx ON public.reimbursements USING btree (request_id);


--
-- Name: resource_requests_requester_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX resource_requests_requester_idx ON public.resource_requests USING btree (requester_id);


--
-- Name: resource_requests_resource_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX resource_requests_resource_idx ON public.resource_requests USING btree (resource_id, starts_at);


--
-- Name: resources_org_code_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX resources_org_code_idx ON public.resources USING btree (org_id, code) WHERE (org_id IS NOT NULL);


--
-- Name: INDEX resources_org_code_idx; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON INDEX public.resources_org_code_idx IS '0069: a resource code is unique inside its org.';


--
-- Name: resources_org_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX resources_org_id_idx ON public.resources USING btree (org_id);


--
-- Name: resources_platform_code_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX resources_platform_code_idx ON public.resources USING btree (code) WHERE (org_id IS NULL);


--
-- Name: INDEX resources_platform_code_idx; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON INDEX public.resources_platform_code_idx IS '0069: an org-less (pre-backfill) resource keeps a globally unique code.';


--
-- Name: review_cycles_kind_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX review_cycles_kind_idx ON public.review_cycles USING btree (kind, year, opens_on);


--
-- Name: review_cycles_live_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX review_cycles_live_idx ON public.review_cycles USING btree (year, kind, opens_on DESC);


--
-- Name: review_cycles_org_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX review_cycles_org_id_idx ON public.review_cycles USING btree (org_id);


--
-- Name: room_blocks_room_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX room_blocks_room_idx ON public.room_blocks USING btree (room_id, starts_at);


--
-- Name: rooms_org_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX rooms_org_id_idx ON public.rooms USING btree (org_id);


--
-- Name: rooms_org_name_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX rooms_org_name_idx ON public.rooms USING btree (org_id, name);


--
-- Name: scholar_committee_members_org_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX scholar_committee_members_org_id_idx ON public.scholar_committee_members USING btree (org_id);


--
-- Name: scholar_committees_one_active_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX scholar_committees_one_active_idx ON public.scholar_committees USING btree (scholar_id, kind) WHERE (status = 'active'::text);


--
-- Name: scholar_committees_org_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX scholar_committees_org_id_idx ON public.scholar_committees USING btree (org_id);


--
-- Name: scholar_progress_reports_org_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX scholar_progress_reports_org_id_idx ON public.scholar_progress_reports USING btree (org_id);


--
-- Name: server_provisioning_application_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX server_provisioning_application_idx ON public.server_provisioning USING btree (application_id);


--
-- Name: server_provisioning_org_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX server_provisioning_org_id_idx ON public.server_provisioning USING btree (org_id);


--
-- Name: server_provisioning_status_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX server_provisioning_status_idx ON public.server_provisioning USING btree (status, created_at DESC);


--
-- Name: server_provisioning_user_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX server_provisioning_user_idx ON public.server_provisioning USING btree (user_id);


--
-- Name: ta_duties_event_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ta_duties_event_idx ON public.ta_duties USING btree (event_id) WHERE (event_id IS NOT NULL);


--
-- Name: ta_duties_guide_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ta_duties_guide_idx ON public.ta_duties USING btree (guide_id);


--
-- Name: ta_duties_incharge_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ta_duties_incharge_idx ON public.ta_duties USING btree (incharge_id);


--
-- Name: ta_duties_org_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ta_duties_org_id_idx ON public.ta_duties USING btree (org_id);


--
-- Name: ta_duties_period_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ta_duties_period_idx ON public.ta_duties USING btree (starts_on, ends_on);


--
-- Name: ta_duties_scholar_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ta_duties_scholar_idx ON public.ta_duties USING btree (scholar_id, starts_on DESC);


--
-- Name: ta_duties_status_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ta_duties_status_idx ON public.ta_duties USING btree (status, starts_on DESC);


--
-- Name: ta_guide_history_org_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ta_guide_history_org_id_idx ON public.ta_guide_history USING btree (org_id);


--
-- Name: ta_guide_history_scholar_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ta_guide_history_scholar_idx ON public.ta_guide_history USING btree (scholar_id, effective_from DESC);


--
-- Name: ta_incharge_assignments_org_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ta_incharge_assignments_org_id_idx ON public.ta_incharge_assignments USING btree (org_id);


--
-- Name: ta_incharge_holder_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ta_incharge_holder_idx ON public.ta_incharge_assignments USING btree (holder_id, starts_on DESC);


--
-- Name: ta_incharge_one_live_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX ta_incharge_one_live_idx ON public.ta_incharge_assignments USING btree (org_id) WHERE (ends_on IS NULL);


--
-- Name: ticket_comments_ticket_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ticket_comments_ticket_idx ON public.ticket_comments USING btree (ticket_id, created_at);


--
-- Name: tickets_created_by_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX tickets_created_by_idx ON public.tickets USING btree (created_by);


--
-- Name: tickets_org_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX tickets_org_id_idx ON public.tickets USING btree (org_id);


--
-- Name: tickets_status_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX tickets_status_idx ON public.tickets USING btree (status, created_at DESC);


--
-- Name: travel_itineraries_org_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX travel_itineraries_org_id_idx ON public.travel_itineraries USING btree (org_id);


--
-- Name: travel_itineraries_request_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX travel_itineraries_request_idx ON public.travel_itineraries USING btree (request_id, sort_order);


--
-- Name: user_roles_role_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX user_roles_role_idx ON public.user_roles USING btree (role_key);


--
-- Name: user_roles_unique_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX user_roles_unique_idx ON public.user_roles USING btree (user_id, role_key, COALESCE(scope, '{}'::jsonb));


--
-- Name: user_roles_user_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX user_roles_user_idx ON public.user_roles USING btree (user_id);


--
-- Name: workspace_tasks_group_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX workspace_tasks_group_idx ON public.workspace_tasks USING btree (group_id);


--
-- Name: workspace_tasks_org_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX workspace_tasks_org_id_idx ON public.workspace_tasks USING btree (org_id);


--
-- Name: workspace_tasks_status_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX workspace_tasks_status_idx ON public.workspace_tasks USING btree (status, due_at);


--
-- Name: academic_calendar_items academic_calendar_items_org_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER academic_calendar_items_org_guard BEFORE UPDATE ON public.academic_calendar_items FOR EACH ROW EXECUTE FUNCTION app.guard_org_id();


--
-- Name: announcements announcements_org_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER announcements_org_guard BEFORE UPDATE ON public.announcements FOR EACH ROW EXECUTE FUNCTION app.guard_org_id();


--
-- Name: audit_log audit_log_insert_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER audit_log_insert_guard BEFORE INSERT ON public.audit_log FOR EACH ROW EXECUTE FUNCTION app.guard_audit_insert();


--
-- Name: audit_log audit_log_org_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER audit_log_org_guard BEFORE UPDATE ON public.audit_log FOR EACH ROW EXECUTE FUNCTION app.guard_org_id();


--
-- Name: audit_log audit_log_org_immutable; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER audit_log_org_immutable BEFORE UPDATE ON public.audit_log FOR EACH ROW EXECUTE FUNCTION app.guard_audit_org();


--
-- Name: booking_invites booking_invites_org_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER booking_invites_org_guard BEFORE UPDATE ON public.booking_invites FOR EACH ROW EXECUTE FUNCTION app.guard_org_id();


--
-- Name: bug_reports bug_reports_org_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER bug_reports_org_guard BEFORE UPDATE ON public.bug_reports FOR EACH ROW EXECUTE FUNCTION app.guard_org_id();


--
-- Name: bug_reports bug_reports_ref; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER bug_reports_ref BEFORE INSERT ON public.bug_reports FOR EACH ROW EXECUTE FUNCTION app.set_bug_report_ref();


--
-- Name: bug_reports bug_reports_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER bug_reports_updated_at BEFORE UPDATE ON public.bug_reports FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();


--
-- Name: chat_attachments chat_attachments_org_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER chat_attachments_org_guard BEFORE UPDATE ON public.chat_attachments FOR EACH ROW EXECUTE FUNCTION app.guard_org_id();


--
-- Name: chat_channel_members chat_channel_members_org_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER chat_channel_members_org_guard BEFORE UPDATE ON public.chat_channel_members FOR EACH ROW EXECUTE FUNCTION app.guard_org_id();


--
-- Name: chat_channels chat_channels_org_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER chat_channels_org_guard BEFORE UPDATE ON public.chat_channels FOR EACH ROW EXECUTE FUNCTION app.guard_org_id();


--
-- Name: chat_mentions chat_mentions_org_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER chat_mentions_org_guard BEFORE UPDATE ON public.chat_mentions FOR EACH ROW EXECUTE FUNCTION app.guard_org_id();


--
-- Name: chat_messages chat_messages_org_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER chat_messages_org_guard BEFORE UPDATE ON public.chat_messages FOR EACH ROW EXECUTE FUNCTION app.guard_org_id();


--
-- Name: chat_pins chat_pins_org_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER chat_pins_org_guard BEFORE UPDATE ON public.chat_pins FOR EACH ROW EXECUTE FUNCTION app.guard_org_id();


--
-- Name: chat_reactions chat_reactions_org_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER chat_reactions_org_guard BEFORE UPDATE ON public.chat_reactions FOR EACH ROW EXECUTE FUNCTION app.guard_org_id();


--
-- Name: chat_reports chat_reports_org_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER chat_reports_org_guard BEFORE UPDATE ON public.chat_reports FOR EACH ROW EXECUTE FUNCTION app.guard_org_id();


--
-- Name: chat_team_members chat_team_members_org_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER chat_team_members_org_guard BEFORE UPDATE ON public.chat_team_members FOR EACH ROW EXECUTE FUNCTION app.guard_org_id();


--
-- Name: chat_teams chat_teams_org_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER chat_teams_org_guard BEFORE UPDATE ON public.chat_teams FOR EACH ROW EXECUTE FUNCTION app.guard_org_id();


--
-- Name: claim_approvals claim_approvals_org_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER claim_approvals_org_guard BEFORE UPDATE ON public.claim_approvals FOR EACH ROW EXECUTE FUNCTION app.guard_org_id();


--
-- Name: claim_cycles claim_cycles_org_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER claim_cycles_org_guard BEFORE UPDATE ON public.claim_cycles FOR EACH ROW EXECUTE FUNCTION app.guard_org_id();


--
-- Name: claim_cycles claim_cycles_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER claim_cycles_updated_at BEFORE UPDATE ON public.claim_cycles FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();


--
-- Name: claim_items claim_items_total; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER claim_items_total AFTER INSERT OR DELETE OR UPDATE ON public.claim_items FOR EACH ROW EXECUTE FUNCTION app.sync_claim_total();


--
-- Name: claims claims_column_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER claims_column_guard BEFORE UPDATE ON public.claims FOR EACH ROW EXECUTE FUNCTION app.guard_claim_columns();


--
-- Name: claims claims_org_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER claims_org_guard BEFORE UPDATE ON public.claims FOR EACH ROW EXECUTE FUNCTION app.guard_org_id();


--
-- Name: claims claims_require_approval_evidence; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER claims_require_approval_evidence BEFORE UPDATE ON public.claims FOR EACH ROW EXECUTE FUNCTION app.require_claim_approval_evidence();


--
-- Name: claims claims_set_ref; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER claims_set_ref BEFORE INSERT ON public.claims FOR EACH ROW EXECUTE FUNCTION app.set_claim_ref();


--
-- Name: claims claims_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER claims_updated_at BEFORE UPDATE ON public.claims FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();


--
-- Name: compute_jobs compute_jobs_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER compute_jobs_guard BEFORE UPDATE ON public.compute_jobs FOR EACH ROW EXECUTE FUNCTION app.guard_compute_job_update();


--
-- Name: compute_jobs compute_jobs_org_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER compute_jobs_org_guard BEFORE UPDATE ON public.compute_jobs FOR EACH ROW EXECUTE FUNCTION app.guard_org_id();


--
-- Name: conference_approvals conference_approvals_org_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER conference_approvals_org_guard BEFORE UPDATE ON public.conference_approvals FOR EACH ROW EXECUTE FUNCTION app.guard_org_id();


--
-- Name: conference_budget_lines conference_budget_lines_org_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER conference_budget_lines_org_guard BEFORE UPDATE ON public.conference_budget_lines FOR EACH ROW EXECUTE FUNCTION app.guard_org_id();


--
-- Name: conference_requests conference_requests_org_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER conference_requests_org_guard BEFORE UPDATE ON public.conference_requests FOR EACH ROW EXECUTE FUNCTION app.guard_org_id();


--
-- Name: digests digests_org_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER digests_org_guard BEFORE UPDATE ON public.digests FOR EACH ROW EXECUTE FUNCTION app.guard_org_id();


--
-- Name: email_action_tokens email_action_tokens_org_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER email_action_tokens_org_guard BEFORE UPDATE ON public.email_action_tokens FOR EACH ROW EXECUTE FUNCTION app.guard_org_id();


--
-- Name: email_attachments email_attachments_org_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER email_attachments_org_guard BEFORE UPDATE ON public.email_attachments FOR EACH ROW EXECUTE FUNCTION app.guard_org_id();


--
-- Name: email_messages email_messages_org_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER email_messages_org_guard BEFORE UPDATE ON public.email_messages FOR EACH ROW EXECUTE FUNCTION app.guard_org_id();


--
-- Name: email_outbox email_outbox_org_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER email_outbox_org_guard BEFORE UPDATE ON public.email_outbox FOR EACH ROW EXECUTE FUNCTION app.guard_org_id();


--
-- Name: email_threads email_threads_org_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER email_threads_org_guard BEFORE UPDATE ON public.email_threads FOR EACH ROW EXECUTE FUNCTION app.guard_org_id();


--
-- Name: email_triage email_triage_org_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER email_triage_org_guard BEFORE UPDATE ON public.email_triage FOR EACH ROW EXECUTE FUNCTION app.guard_org_id();


--
-- Name: email_unsubscribes email_unsubscribes_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER email_unsubscribes_updated_at BEFORE UPDATE ON public.email_unsubscribes FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();


--
-- Name: event_occurrences event_occurrences_org_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER event_occurrences_org_guard BEFORE UPDATE ON public.event_occurrences FOR EACH ROW EXECUTE FUNCTION app.guard_org_id();


--
-- Name: event_registrations event_registrations_org_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER event_registrations_org_guard BEFORE UPDATE ON public.event_registrations FOR EACH ROW EXECUTE FUNCTION app.guard_org_id();


--
-- Name: event_reminders event_reminders_org_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER event_reminders_org_guard BEFORE UPDATE ON public.event_reminders FOR EACH ROW EXECUTE FUNCTION app.guard_org_id();


--
-- Name: event_speakers event_speakers_org_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER event_speakers_org_guard BEFORE UPDATE ON public.event_speakers FOR EACH ROW EXECUTE FUNCTION app.guard_org_id();


--
-- Name: events events_org_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER events_org_guard BEFORE UPDATE ON public.events FOR EACH ROW EXECUTE FUNCTION app.guard_org_id();


--
-- Name: freeze_windows freeze_windows_org_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER freeze_windows_org_guard BEFORE UPDATE ON public.freeze_windows FOR EACH ROW EXECUTE FUNCTION app.guard_org_id();


--
-- Name: freeze_windows freeze_windows_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER freeze_windows_updated_at BEFORE UPDATE ON public.freeze_windows FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();


--
-- Name: hall_bookings hall_booking_meeting_link_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER hall_booking_meeting_link_guard BEFORE UPDATE ON public.hall_bookings FOR EACH ROW EXECUTE FUNCTION app.guard_hall_booking_meeting_link();


--
-- Name: hall_bookings hall_bookings_org_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER hall_bookings_org_guard BEFORE UPDATE ON public.hall_bookings FOR EACH ROW EXECUTE FUNCTION app.guard_org_id();


--
-- Name: hall_bookings hall_guard_room_block; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER hall_guard_room_block BEFORE INSERT OR UPDATE ON public.hall_bookings FOR EACH ROW EXECUTE FUNCTION app.guard_hall_booking_room_block();


--
-- Name: hall_bookings hall_set_ref; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER hall_set_ref BEFORE INSERT ON public.hall_bookings FOR EACH ROW EXECUTE FUNCTION app.set_hall_ref();


--
-- Name: hall_bookings hall_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER hall_updated_at BEFORE UPDATE ON public.hall_bookings FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();


--
-- Name: internships internships_membership_end; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER internships_membership_end AFTER INSERT OR UPDATE OF ends_on, status ON public.internships FOR EACH ROW EXECUTE FUNCTION app.sync_student_membership_end();


--
-- Name: internships internships_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER internships_updated_at BEFORE UPDATE ON public.internships FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();


--
-- Name: invitations invitations_org_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER invitations_org_guard BEFORE UPDATE ON public.invitations FOR EACH ROW EXECUTE FUNCTION app.guard_org_id();


--
-- Name: leave_attachments leave_attachments_org_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER leave_attachments_org_guard BEFORE UPDATE ON public.leave_attachments FOR EACH ROW EXECUTE FUNCTION app.guard_org_id();


--
-- Name: leave_balances leave_balances_org_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER leave_balances_org_guard BEFORE UPDATE ON public.leave_balances FOR EACH ROW EXECUTE FUNCTION app.guard_org_id();


--
-- Name: leave_comments leave_comments_org_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER leave_comments_org_guard BEFORE UPDATE ON public.leave_comments FOR EACH ROW EXECUTE FUNCTION app.guard_org_id();


--
-- Name: leave_delegations leave_delegations_org_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER leave_delegations_org_guard BEFORE UPDATE ON public.leave_delegations FOR EACH ROW EXECUTE FUNCTION app.guard_org_id();


--
-- Name: leave_requests leave_requests_org_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER leave_requests_org_guard BEFORE UPDATE ON public.leave_requests FOR EACH ROW EXECUTE FUNCTION app.guard_org_id();


--
-- Name: meeting_invitees meeting_invitees_org_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER meeting_invitees_org_guard BEFORE UPDATE ON public.meeting_invitees FOR EACH ROW EXECUTE FUNCTION app.guard_org_id();


--
-- Name: meeting_minutes meeting_minutes_org_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER meeting_minutes_org_guard BEFORE UPDATE ON public.meeting_minutes FOR EACH ROW EXECUTE FUNCTION app.guard_org_id();


--
-- Name: meetings meeting_set_ref; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER meeting_set_ref BEFORE INSERT ON public.meetings FOR EACH ROW EXECUTE FUNCTION app.set_meeting_ref();


--
-- Name: meetings meeting_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER meeting_updated_at BEFORE UPDATE ON public.meetings FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();


--
-- Name: meetings meetings_org_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER meetings_org_guard BEFORE UPDATE ON public.meetings FOR EACH ROW EXECUTE FUNCTION app.guard_org_id();


--
-- Name: mtp_students mtp_students_membership_end; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER mtp_students_membership_end AFTER INSERT OR UPDATE OF ends_on, status ON public.mtp_students FOR EACH ROW EXECUTE FUNCTION app.sync_student_membership_end();


--
-- Name: mtp_students mtp_students_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER mtp_students_updated_at BEFORE UPDATE ON public.mtp_students FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();


--
-- Name: notification_preferences notification_preferences_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER notification_preferences_updated_at BEFORE UPDATE ON public.notification_preferences FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();


--
-- Name: office_requests office_requests_org_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER office_requests_org_guard BEFORE UPDATE ON public.office_requests FOR EACH ROW EXECUTE FUNCTION app.guard_org_id();


--
-- Name: office_requests office_requests_ref; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER office_requests_ref BEFORE INSERT ON public.office_requests FOR EACH ROW EXECUTE FUNCTION app.set_office_request_ref();


--
-- Name: office_requests office_requests_status_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER office_requests_status_guard BEFORE UPDATE ON public.office_requests FOR EACH ROW EXECUTE FUNCTION app.guard_office_request_status();


--
-- Name: office_requests office_requests_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER office_requests_updated_at BEFORE UPDATE ON public.office_requests FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();


--
-- Name: onboarding_applications onboarding_applications_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER onboarding_applications_guard BEFORE UPDATE ON public.onboarding_applications FOR EACH ROW EXECUTE FUNCTION app.guard_onboarding_columns();


--
-- Name: onboarding_applications onboarding_applications_org_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER onboarding_applications_org_guard BEFORE UPDATE ON public.onboarding_applications FOR EACH ROW EXECUTE FUNCTION app.guard_org_id();


--
-- Name: onboarding_applications onboarding_applications_ref; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER onboarding_applications_ref BEFORE INSERT ON public.onboarding_applications FOR EACH ROW EXECUTE FUNCTION app.set_onboarding_ref();


--
-- Name: onboarding_applications onboarding_applications_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER onboarding_applications_updated_at BEFORE UPDATE ON public.onboarding_applications FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();


--
-- Name: org_memberships org_memberships_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER org_memberships_updated_at BEFORE UPDATE ON public.org_memberships FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();


--
-- Name: org_role_seats org_role_seats_notify; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER org_role_seats_notify AFTER INSERT OR UPDATE OF holder_id ON public.org_role_seats FOR EACH ROW EXECUTE FUNCTION app.notification_for_seat_change();


--
-- Name: org_role_seats org_role_seats_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER org_role_seats_updated_at BEFORE UPDATE ON public.org_role_seats FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();


--
-- Name: org_units org_units_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER org_units_updated_at BEFORE UPDATE ON public.org_units FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();


--
-- Name: prof_groups prof_groups_org_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER prof_groups_org_guard BEFORE UPDATE ON public.prof_groups FOR EACH ROW EXECUTE FUNCTION app.guard_org_id();


--
-- Name: prof_groups prof_groups_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER prof_groups_updated_at BEFORE UPDATE ON public.prof_groups FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();


--
-- Name: profiles profiles_org_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER profiles_org_guard BEFORE UPDATE ON public.profiles FOR EACH ROW EXECUTE FUNCTION app.guard_org_id();


--
-- Name: progress_report_decisions progress_report_decisions_org_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER progress_report_decisions_org_guard BEFORE UPDATE ON public.progress_report_decisions FOR EACH ROW EXECUTE FUNCTION app.guard_org_id();


--
-- Name: project_members project_members_org_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER project_members_org_guard BEFORE UPDATE ON public.project_members FOR EACH ROW EXECUTE FUNCTION app.guard_org_id();


--
-- Name: projects projects_org_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER projects_org_guard BEFORE UPDATE ON public.projects FOR EACH ROW EXECUTE FUNCTION app.guard_org_id();


--
-- Name: reimbursements reimbursements_org_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER reimbursements_org_guard BEFORE UPDATE ON public.reimbursements FOR EACH ROW EXECUTE FUNCTION app.guard_org_id();


--
-- Name: resource_requests resource_requests_status_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER resource_requests_status_guard BEFORE UPDATE ON public.resource_requests FOR EACH ROW EXECUTE FUNCTION app.guard_resource_request_status();


--
-- Name: resources resources_org_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER resources_org_guard BEFORE UPDATE ON public.resources FOR EACH ROW EXECUTE FUNCTION app.guard_org_id();


--
-- Name: review_cycles review_cycles_org_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER review_cycles_org_guard BEFORE UPDATE ON public.review_cycles FOR EACH ROW EXECUTE FUNCTION app.guard_org_id();


--
-- Name: review_cycles review_cycles_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER review_cycles_updated_at BEFORE UPDATE ON public.review_cycles FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();


--
-- Name: room_blocks room_blocks_overlap_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER room_blocks_overlap_guard BEFORE INSERT OR UPDATE ON public.room_blocks FOR EACH ROW EXECUTE FUNCTION app.guard_room_block_overlap();


--
-- Name: rooms rooms_org_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER rooms_org_guard BEFORE UPDATE ON public.rooms FOR EACH ROW EXECUTE FUNCTION app.guard_org_id();


--
-- Name: rooms rooms_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER rooms_updated_at BEFORE UPDATE ON public.rooms FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();


--
-- Name: scholar_committee_members scholar_committee_members_org_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER scholar_committee_members_org_guard BEFORE UPDATE ON public.scholar_committee_members FOR EACH ROW EXECUTE FUNCTION app.guard_org_id();


--
-- Name: scholar_committees scholar_committees_org_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER scholar_committees_org_guard BEFORE UPDATE ON public.scholar_committees FOR EACH ROW EXECUTE FUNCTION app.guard_org_id();


--
-- Name: scholar_progress_reports scholar_progress_reports_org_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER scholar_progress_reports_org_guard BEFORE UPDATE ON public.scholar_progress_reports FOR EACH ROW EXECUTE FUNCTION app.guard_org_id();


--
-- Name: server_provisioning server_provisioning_org_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER server_provisioning_org_guard BEFORE UPDATE ON public.server_provisioning FOR EACH ROW EXECUTE FUNCTION app.guard_org_id();


--
-- Name: ta_duties ta_duties_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER ta_duties_guard BEFORE UPDATE ON public.ta_duties FOR EACH ROW EXECUTE FUNCTION app.guard_ta_duty_update();


--
-- Name: ta_duties ta_duties_org_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER ta_duties_org_guard BEFORE UPDATE ON public.ta_duties FOR EACH ROW EXECUTE FUNCTION app.guard_org_id();


--
-- Name: ta_duties ta_duties_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER ta_duties_updated_at BEFORE UPDATE ON public.ta_duties FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();


--
-- Name: ta_duties ta_duties_write_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER ta_duties_write_guard BEFORE INSERT OR UPDATE ON public.ta_duties FOR EACH ROW EXECUTE FUNCTION app.guard_ta_duty_write();


--
-- Name: ta_guide_history ta_guide_history_org_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER ta_guide_history_org_guard BEFORE UPDATE ON public.ta_guide_history FOR EACH ROW EXECUTE FUNCTION app.guard_org_id();


--
-- Name: ta_incharge_assignments ta_incharge_assignments_org_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER ta_incharge_assignments_org_guard BEFORE UPDATE ON public.ta_incharge_assignments FOR EACH ROW EXECUTE FUNCTION app.guard_org_id();


--
-- Name: ta_incharge_assignments ta_incharge_assignments_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER ta_incharge_assignments_updated_at BEFORE UPDATE ON public.ta_incharge_assignments FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();


--
-- Name: ta_incharge_assignments ta_incharge_atomic_handover; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER ta_incharge_atomic_handover BEFORE INSERT ON public.ta_incharge_assignments FOR EACH ROW EXECUTE FUNCTION app.guard_ta_incharge_insert();


--
-- Name: ta_incharge_assignments ta_incharge_defer_close; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER ta_incharge_defer_close BEFORE UPDATE ON public.ta_incharge_assignments FOR EACH ROW EXECUTE FUNCTION app.defer_ta_incharge_close();


--
-- Name: tickets tickets_org_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER tickets_org_guard BEFORE UPDATE ON public.tickets FOR EACH ROW EXECUTE FUNCTION app.guard_org_id();


--
-- Name: travel_itineraries travel_itineraries_org_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER travel_itineraries_org_guard BEFORE UPDATE ON public.travel_itineraries FOR EACH ROW EXECUTE FUNCTION app.guard_org_id();


--
-- Name: announcements trg_announcements_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_announcements_guard BEFORE INSERT OR UPDATE ON public.announcements FOR EACH ROW EXECUTE FUNCTION app.guard_announcement_fields();


--
-- Name: announcements trg_announcements_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_announcements_updated_at BEFORE UPDATE ON public.announcements FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();


--
-- Name: app_settings trg_app_settings_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_app_settings_updated_at BEFORE UPDATE ON public.app_settings FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();


--
-- Name: audit_log trg_audit_log_hash; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_audit_log_hash BEFORE INSERT ON public.audit_log FOR EACH ROW EXECUTE FUNCTION app.set_audit_hash();


--
-- Name: chat_channel_members trg_chat_channel_members_dm_key; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_chat_channel_members_dm_key AFTER INSERT OR DELETE ON public.chat_channel_members FOR EACH ROW EXECUTE FUNCTION app.chat_dm_key_sync();


--
-- Name: chat_channel_members trg_chat_channel_members_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_chat_channel_members_guard BEFORE UPDATE ON public.chat_channel_members FOR EACH ROW EXECUTE FUNCTION app.guard_chat_channel_member_update();


--
-- Name: chat_channels trg_chat_channels_creator; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_chat_channels_creator AFTER INSERT ON public.chat_channels FOR EACH ROW EXECUTE FUNCTION app.chat_creator_membership();


--
-- Name: chat_channels trg_chat_channels_dm_key; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_chat_channels_dm_key BEFORE INSERT OR UPDATE ON public.chat_channels FOR EACH ROW EXECUTE FUNCTION app.guard_chat_dm_key();


--
-- Name: chat_channels trg_chat_channels_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_chat_channels_guard BEFORE UPDATE ON public.chat_channels FOR EACH ROW EXECUTE FUNCTION app.guard_chat_channel_update();


--
-- Name: chat_messages trg_chat_message_reply_stats; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_chat_message_reply_stats AFTER INSERT OR UPDATE OF deleted_at ON public.chat_messages FOR EACH ROW EXECUTE FUNCTION app.chat_message_reply_stats();


--
-- Name: chat_messages trg_chat_messages_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_chat_messages_guard BEFORE UPDATE ON public.chat_messages FOR EACH ROW EXECUTE FUNCTION app.guard_chat_message_update();


--
-- Name: conference_requests trg_conference_requests_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_conference_requests_updated_at BEFORE UPDATE ON public.conference_requests FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();


--
-- Name: digest_preferences trg_digest_preferences_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_digest_preferences_updated_at BEFORE UPDATE ON public.digest_preferences FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();


--
-- Name: email_messages trg_email_messages_hash; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_email_messages_hash BEFORE INSERT ON public.email_messages FOR EACH ROW EXECUTE FUNCTION app.set_email_hash();


--
-- Name: email_threads trg_email_threads_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_email_threads_updated_at BEFORE UPDATE ON public.email_threads FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();


--
-- Name: events trg_events_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_events_updated_at BEFORE UPDATE ON public.events FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();


--
-- Name: feature_flags trg_feature_flags_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_feature_flags_updated_at BEFORE UPDATE ON public.feature_flags FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();


--
-- Name: leave_approvals trg_leave_approvals_signature; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_leave_approvals_signature BEFORE INSERT ON public.leave_approvals FOR EACH ROW EXECUTE FUNCTION app.set_approval_signature();


--
-- Name: leave_balances trg_leave_balances_entitlement; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_leave_balances_entitlement BEFORE INSERT ON public.leave_balances FOR EACH ROW EXECUTE FUNCTION app.set_leave_balance_entitlement();


--
-- Name: leave_balances trg_leave_balances_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_leave_balances_updated_at BEFORE UPDATE ON public.leave_balances FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();


--
-- Name: leave_requests trg_leave_requests_01_ref; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_leave_requests_01_ref BEFORE INSERT ON public.leave_requests FOR EACH ROW EXECUTE FUNCTION app.set_leave_ref();


--
-- Name: leave_requests trg_leave_requests_01a_insert_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_leave_requests_01a_insert_guard BEFORE INSERT ON public.leave_requests FOR EACH ROW EXECUTE FUNCTION app.guard_leave_request_insert();


--
-- Name: leave_requests trg_leave_requests_01b_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_leave_requests_01b_guard BEFORE UPDATE ON public.leave_requests FOR EACH ROW EXECUTE FUNCTION app.guard_leave_request_update();


--
-- Name: leave_requests trg_leave_requests_01c_content_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_leave_requests_01c_content_guard BEFORE UPDATE ON public.leave_requests FOR EACH ROW EXECUTE FUNCTION app.guard_leave_content_change();


--
-- Name: leave_requests trg_leave_requests_02_days; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_leave_requests_02_days BEFORE INSERT OR UPDATE ON public.leave_requests FOR EACH ROW EXECUTE FUNCTION app.compute_leave_days();


--
-- Name: leave_requests trg_leave_requests_03_balance; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_leave_requests_03_balance BEFORE INSERT OR UPDATE ON public.leave_requests FOR EACH ROW EXECUTE FUNCTION app.sync_leave_balance();


--
-- Name: leave_requests trg_leave_requests_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_leave_requests_updated_at BEFORE UPDATE ON public.leave_requests FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();


--
-- Name: leave_types trg_leave_types_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_leave_types_updated_at BEFORE UPDATE ON public.leave_types FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();


--
-- Name: profiles trg_profiles_column_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_profiles_column_guard BEFORE UPDATE ON public.profiles FOR EACH ROW EXECUTE FUNCTION app.guard_profile_columns();


--
-- Name: profiles trg_profiles_status_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_profiles_status_guard BEFORE UPDATE OF status ON public.profiles FOR EACH ROW EXECUTE FUNCTION app.guard_profile_status();


--
-- Name: profiles trg_profiles_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_profiles_updated_at BEFORE UPDATE ON public.profiles FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();


--
-- Name: project_members trg_project_members_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_project_members_updated_at BEFORE UPDATE ON public.project_members FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();


--
-- Name: projects trg_projects_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_projects_updated_at BEFORE UPDATE ON public.projects FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();


--
-- Name: reimbursements trg_reimbursements_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_reimbursements_updated_at BEFORE UPDATE ON public.reimbursements FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();


--
-- Name: user_roles trg_user_roles_last_admin; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_user_roles_last_admin BEFORE DELETE OR UPDATE ON public.user_roles FOR EACH ROW EXECUTE FUNCTION app.guard_last_super_admin();


--
-- Name: user_roles user_roles_chair_prof_exclusive; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER user_roles_chair_prof_exclusive BEFORE INSERT OR UPDATE ON public.user_roles FOR EACH ROW EXECUTE FUNCTION app.enforce_chair_prof_exclusive();


--
-- Name: user_roles user_roles_notify_delete; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER user_roles_notify_delete AFTER DELETE ON public.user_roles FOR EACH ROW EXECUTE FUNCTION app.notification_for_role_change();


--
-- Name: user_roles user_roles_notify_insert; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER user_roles_notify_insert AFTER INSERT ON public.user_roles FOR EACH ROW EXECUTE FUNCTION app.notification_for_role_change();


--
-- Name: workspace_tasks workspace_tasks_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER workspace_tasks_guard BEFORE UPDATE ON public.workspace_tasks FOR EACH ROW EXECUTE FUNCTION app.guard_workspace_task_columns();


--
-- Name: workspace_tasks workspace_tasks_org_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER workspace_tasks_org_guard BEFORE UPDATE ON public.workspace_tasks FOR EACH ROW EXECUTE FUNCTION app.guard_org_id();


--
-- Name: academic_calendar_items academic_calendar_items_created_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.academic_calendar_items
    ADD CONSTRAINT academic_calendar_items_created_by_fkey FOREIGN KEY (created_by) REFERENCES public.profiles(id) ON DELETE CASCADE;


--
-- Name: academic_calendar_items academic_calendar_items_org_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.academic_calendar_items
    ADD CONSTRAINT academic_calendar_items_org_id_fkey FOREIGN KEY (org_id) REFERENCES public.org_units(id) ON DELETE RESTRICT;


--
-- Name: academic_calendar_items academic_calendar_items_target_group_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.academic_calendar_items
    ADD CONSTRAINT academic_calendar_items_target_group_id_fkey FOREIGN KEY (target_group_id) REFERENCES public.prof_groups(id) ON DELETE SET NULL;


--
-- Name: advisor_assignments advisor_assignments_advisor_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.advisor_assignments
    ADD CONSTRAINT advisor_assignments_advisor_id_fkey FOREIGN KEY (advisor_id) REFERENCES public.profiles(id) ON DELETE CASCADE;


--
-- Name: advisor_assignments advisor_assignments_created_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.advisor_assignments
    ADD CONSTRAINT advisor_assignments_created_by_fkey FOREIGN KEY (created_by) REFERENCES public.profiles(id) ON DELETE SET NULL;


--
-- Name: advisor_assignments advisor_assignments_requested_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.advisor_assignments
    ADD CONSTRAINT advisor_assignments_requested_by_fkey FOREIGN KEY (requested_by) REFERENCES public.profiles(id);


--
-- Name: advisor_assignments advisor_assignments_student_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.advisor_assignments
    ADD CONSTRAINT advisor_assignments_student_id_fkey FOREIGN KEY (student_id) REFERENCES public.profiles(id) ON DELETE CASCADE;


--
-- Name: announcement_reads announcement_reads_announcement_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.announcement_reads
    ADD CONSTRAINT announcement_reads_announcement_id_fkey FOREIGN KEY (announcement_id) REFERENCES public.announcements(id) ON DELETE CASCADE;


--
-- Name: announcement_reads announcement_reads_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.announcement_reads
    ADD CONSTRAINT announcement_reads_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.profiles(id) ON DELETE CASCADE;


--
-- Name: announcement_targets announcement_targets_announcement_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.announcement_targets
    ADD CONSTRAINT announcement_targets_announcement_id_fkey FOREIGN KEY (announcement_id) REFERENCES public.announcements(id) ON DELETE CASCADE;


--
-- Name: announcements announcements_created_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.announcements
    ADD CONSTRAINT announcements_created_by_fkey FOREIGN KEY (created_by) REFERENCES public.profiles(id) ON DELETE CASCADE;


--
-- Name: announcements announcements_org_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.announcements
    ADD CONSTRAINT announcements_org_id_fkey FOREIGN KEY (org_id) REFERENCES public.org_units(id) ON DELETE RESTRICT;


--
-- Name: app_settings app_settings_updated_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.app_settings
    ADD CONSTRAINT app_settings_updated_by_fkey FOREIGN KEY (updated_by) REFERENCES public.profiles(id) ON DELETE SET NULL;


--
-- Name: audit_log audit_log_actor_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.audit_log
    ADD CONSTRAINT audit_log_actor_id_fkey FOREIGN KEY (actor_id) REFERENCES public.profiles(id) ON DELETE SET NULL;


--
-- Name: audit_log audit_log_org_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.audit_log
    ADD CONSTRAINT audit_log_org_id_fkey FOREIGN KEY (org_id) REFERENCES public.org_units(id) ON DELETE RESTRICT;


--
-- Name: auth_events auth_events_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.auth_events
    ADD CONSTRAINT auth_events_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.profiles(id) ON DELETE SET NULL;


--
-- Name: booking_invites booking_invites_booking_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.booking_invites
    ADD CONSTRAINT booking_invites_booking_id_fkey FOREIGN KEY (booking_id) REFERENCES public.hall_bookings(id) ON DELETE CASCADE;


--
-- Name: booking_invites booking_invites_checked_in_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.booking_invites
    ADD CONSTRAINT booking_invites_checked_in_by_fkey FOREIGN KEY (checked_in_by) REFERENCES public.profiles(id) ON DELETE SET NULL;


--
-- Name: booking_invites booking_invites_invited_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.booking_invites
    ADD CONSTRAINT booking_invites_invited_by_fkey FOREIGN KEY (invited_by) REFERENCES public.profiles(id) ON DELETE CASCADE;


--
-- Name: booking_invites booking_invites_org_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.booking_invites
    ADD CONSTRAINT booking_invites_org_id_fkey FOREIGN KEY (org_id) REFERENCES public.org_units(id) ON DELETE RESTRICT;


--
-- Name: bug_reports bug_reports_assigned_to_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bug_reports
    ADD CONSTRAINT bug_reports_assigned_to_fkey FOREIGN KEY (assigned_to) REFERENCES public.profiles(id) ON DELETE SET NULL;


--
-- Name: bug_reports bug_reports_created_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bug_reports
    ADD CONSTRAINT bug_reports_created_by_fkey FOREIGN KEY (created_by) REFERENCES public.profiles(id) ON DELETE CASCADE;


--
-- Name: bug_reports bug_reports_org_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bug_reports
    ADD CONSTRAINT bug_reports_org_id_fkey FOREIGN KEY (org_id) REFERENCES public.org_units(id) ON DELETE RESTRICT;


--
-- Name: calendar_subscriptions calendar_subscriptions_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.calendar_subscriptions
    ADD CONSTRAINT calendar_subscriptions_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.profiles(id) ON DELETE CASCADE;


--
-- Name: chat_attachments chat_attachments_message_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_attachments
    ADD CONSTRAINT chat_attachments_message_id_fkey FOREIGN KEY (message_id) REFERENCES public.chat_messages(id) ON DELETE CASCADE;


--
-- Name: chat_attachments chat_attachments_org_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_attachments
    ADD CONSTRAINT chat_attachments_org_id_fkey FOREIGN KEY (org_id) REFERENCES public.org_units(id) ON DELETE RESTRICT;


--
-- Name: chat_attachments chat_attachments_uploaded_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_attachments
    ADD CONSTRAINT chat_attachments_uploaded_by_fkey FOREIGN KEY (uploaded_by) REFERENCES public.profiles(id) ON DELETE CASCADE;


--
-- Name: chat_channel_members chat_channel_members_added_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_channel_members
    ADD CONSTRAINT chat_channel_members_added_by_fkey FOREIGN KEY (added_by) REFERENCES public.profiles(id) ON DELETE SET NULL;


--
-- Name: chat_channel_members chat_channel_members_channel_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_channel_members
    ADD CONSTRAINT chat_channel_members_channel_id_fkey FOREIGN KEY (channel_id) REFERENCES public.chat_channels(id) ON DELETE CASCADE;


--
-- Name: chat_channel_members chat_channel_members_org_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_channel_members
    ADD CONSTRAINT chat_channel_members_org_id_fkey FOREIGN KEY (org_id) REFERENCES public.org_units(id) ON DELETE RESTRICT;


--
-- Name: chat_channel_members chat_channel_members_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_channel_members
    ADD CONSTRAINT chat_channel_members_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.profiles(id) ON DELETE CASCADE;


--
-- Name: chat_channels chat_channels_created_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_channels
    ADD CONSTRAINT chat_channels_created_by_fkey FOREIGN KEY (created_by) REFERENCES public.profiles(id) ON DELETE CASCADE;


--
-- Name: chat_channels chat_channels_group_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_channels
    ADD CONSTRAINT chat_channels_group_id_fkey FOREIGN KEY (group_id) REFERENCES public.prof_groups(id) ON DELETE SET NULL;


--
-- Name: chat_channels chat_channels_org_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_channels
    ADD CONSTRAINT chat_channels_org_id_fkey FOREIGN KEY (org_id) REFERENCES public.org_units(id) ON DELETE RESTRICT;


--
-- Name: chat_channels chat_channels_team_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_channels
    ADD CONSTRAINT chat_channels_team_id_fkey FOREIGN KEY (team_id) REFERENCES public.chat_teams(id) ON DELETE CASCADE;


--
-- Name: chat_mentions chat_mentions_message_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_mentions
    ADD CONSTRAINT chat_mentions_message_id_fkey FOREIGN KEY (message_id) REFERENCES public.chat_messages(id) ON DELETE CASCADE;


--
-- Name: chat_mentions chat_mentions_org_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_mentions
    ADD CONSTRAINT chat_mentions_org_id_fkey FOREIGN KEY (org_id) REFERENCES public.org_units(id) ON DELETE RESTRICT;


--
-- Name: chat_mentions chat_mentions_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_mentions
    ADD CONSTRAINT chat_mentions_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.profiles(id) ON DELETE CASCADE;


--
-- Name: chat_messages chat_messages_channel_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_messages
    ADD CONSTRAINT chat_messages_channel_id_fkey FOREIGN KEY (channel_id) REFERENCES public.chat_channels(id) ON DELETE CASCADE;


--
-- Name: chat_messages chat_messages_org_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_messages
    ADD CONSTRAINT chat_messages_org_id_fkey FOREIGN KEY (org_id) REFERENCES public.org_units(id) ON DELETE RESTRICT;


--
-- Name: chat_messages chat_messages_parent_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_messages
    ADD CONSTRAINT chat_messages_parent_id_fkey FOREIGN KEY (parent_id) REFERENCES public.chat_messages(id) ON DELETE CASCADE;


--
-- Name: chat_messages chat_messages_sender_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_messages
    ADD CONSTRAINT chat_messages_sender_id_fkey FOREIGN KEY (sender_id) REFERENCES public.profiles(id) ON DELETE CASCADE;


--
-- Name: chat_pins chat_pins_channel_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_pins
    ADD CONSTRAINT chat_pins_channel_id_fkey FOREIGN KEY (channel_id) REFERENCES public.chat_channels(id) ON DELETE CASCADE;


--
-- Name: chat_pins chat_pins_message_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_pins
    ADD CONSTRAINT chat_pins_message_id_fkey FOREIGN KEY (message_id) REFERENCES public.chat_messages(id) ON DELETE CASCADE;


--
-- Name: chat_pins chat_pins_org_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_pins
    ADD CONSTRAINT chat_pins_org_id_fkey FOREIGN KEY (org_id) REFERENCES public.org_units(id) ON DELETE RESTRICT;


--
-- Name: chat_pins chat_pins_pinned_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_pins
    ADD CONSTRAINT chat_pins_pinned_by_fkey FOREIGN KEY (pinned_by) REFERENCES public.profiles(id) ON DELETE SET NULL;


--
-- Name: chat_reactions chat_reactions_message_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_reactions
    ADD CONSTRAINT chat_reactions_message_id_fkey FOREIGN KEY (message_id) REFERENCES public.chat_messages(id) ON DELETE CASCADE;


--
-- Name: chat_reactions chat_reactions_org_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_reactions
    ADD CONSTRAINT chat_reactions_org_id_fkey FOREIGN KEY (org_id) REFERENCES public.org_units(id) ON DELETE RESTRICT;


--
-- Name: chat_reactions chat_reactions_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_reactions
    ADD CONSTRAINT chat_reactions_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.profiles(id) ON DELETE CASCADE;


--
-- Name: chat_reports chat_reports_actioned_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_reports
    ADD CONSTRAINT chat_reports_actioned_by_fkey FOREIGN KEY (actioned_by) REFERENCES public.profiles(id) ON DELETE SET NULL;


--
-- Name: chat_reports chat_reports_message_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_reports
    ADD CONSTRAINT chat_reports_message_id_fkey FOREIGN KEY (message_id) REFERENCES public.chat_messages(id) ON DELETE CASCADE;


--
-- Name: chat_reports chat_reports_org_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_reports
    ADD CONSTRAINT chat_reports_org_id_fkey FOREIGN KEY (org_id) REFERENCES public.org_units(id) ON DELETE RESTRICT;


--
-- Name: chat_reports chat_reports_reporter_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_reports
    ADD CONSTRAINT chat_reports_reporter_id_fkey FOREIGN KEY (reporter_id) REFERENCES public.profiles(id) ON DELETE CASCADE;


--
-- Name: chat_team_members chat_team_members_added_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_team_members
    ADD CONSTRAINT chat_team_members_added_by_fkey FOREIGN KEY (added_by) REFERENCES public.profiles(id) ON DELETE SET NULL;


--
-- Name: chat_team_members chat_team_members_org_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_team_members
    ADD CONSTRAINT chat_team_members_org_id_fkey FOREIGN KEY (org_id) REFERENCES public.org_units(id) ON DELETE RESTRICT;


--
-- Name: chat_team_members chat_team_members_team_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_team_members
    ADD CONSTRAINT chat_team_members_team_id_fkey FOREIGN KEY (team_id) REFERENCES public.chat_teams(id) ON DELETE CASCADE;


--
-- Name: chat_team_members chat_team_members_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_team_members
    ADD CONSTRAINT chat_team_members_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.profiles(id) ON DELETE CASCADE;


--
-- Name: chat_teams chat_teams_created_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_teams
    ADD CONSTRAINT chat_teams_created_by_fkey FOREIGN KEY (created_by) REFERENCES public.profiles(id) ON DELETE SET NULL;


--
-- Name: chat_teams chat_teams_org_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_teams
    ADD CONSTRAINT chat_teams_org_id_fkey FOREIGN KEY (org_id) REFERENCES public.org_units(id) ON DELETE RESTRICT;


--
-- Name: claim_approvals claim_approvals_approver_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.claim_approvals
    ADD CONSTRAINT claim_approvals_approver_id_fkey FOREIGN KEY (approver_id) REFERENCES public.profiles(id) ON DELETE CASCADE;


--
-- Name: claim_approvals claim_approvals_claim_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.claim_approvals
    ADD CONSTRAINT claim_approvals_claim_id_fkey FOREIGN KEY (claim_id) REFERENCES public.claims(id) ON DELETE CASCADE;


--
-- Name: claim_approvals claim_approvals_org_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.claim_approvals
    ADD CONSTRAINT claim_approvals_org_id_fkey FOREIGN KEY (org_id) REFERENCES public.org_units(id) ON DELETE RESTRICT;


--
-- Name: claim_cycles claim_cycles_created_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.claim_cycles
    ADD CONSTRAINT claim_cycles_created_by_fkey FOREIGN KEY (created_by) REFERENCES public.profiles(id) ON DELETE SET NULL;


--
-- Name: claim_cycles claim_cycles_org_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.claim_cycles
    ADD CONSTRAINT claim_cycles_org_id_fkey FOREIGN KEY (org_id) REFERENCES public.org_units(id) ON DELETE RESTRICT;


--
-- Name: claim_items claim_items_claim_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.claim_items
    ADD CONSTRAINT claim_items_claim_id_fkey FOREIGN KEY (claim_id) REFERENCES public.claims(id) ON DELETE CASCADE;


--
-- Name: claims claims_claimant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.claims
    ADD CONSTRAINT claims_claimant_id_fkey FOREIGN KEY (claimant_id) REFERENCES public.profiles(id) ON DELETE CASCADE;


--
-- Name: claims claims_decided_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.claims
    ADD CONSTRAINT claims_decided_by_fkey FOREIGN KEY (decided_by) REFERENCES public.profiles(id) ON DELETE SET NULL;


--
-- Name: claims claims_on_behalf_of_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.claims
    ADD CONSTRAINT claims_on_behalf_of_fkey FOREIGN KEY (on_behalf_of) REFERENCES public.profiles(id) ON DELETE SET NULL;


--
-- Name: claims claims_org_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.claims
    ADD CONSTRAINT claims_org_id_fkey FOREIGN KEY (org_id) REFERENCES public.org_units(id) ON DELETE RESTRICT;


--
-- Name: claims claims_raised_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.claims
    ADD CONSTRAINT claims_raised_by_fkey FOREIGN KEY (raised_by) REFERENCES public.profiles(id) ON DELETE SET NULL;


--
-- Name: compute_jobs compute_jobs_assigned_manager_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.compute_jobs
    ADD CONSTRAINT compute_jobs_assigned_manager_fkey FOREIGN KEY (assigned_manager) REFERENCES public.profiles(id) ON DELETE SET NULL;


--
-- Name: compute_jobs compute_jobs_org_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.compute_jobs
    ADD CONSTRAINT compute_jobs_org_id_fkey FOREIGN KEY (org_id) REFERENCES public.org_units(id) ON DELETE RESTRICT;


--
-- Name: compute_jobs compute_jobs_resource_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.compute_jobs
    ADD CONSTRAINT compute_jobs_resource_id_fkey FOREIGN KEY (resource_id) REFERENCES public.resources(id) ON DELETE SET NULL;


--
-- Name: compute_jobs compute_jobs_submitted_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.compute_jobs
    ADD CONSTRAINT compute_jobs_submitted_by_fkey FOREIGN KEY (submitted_by) REFERENCES public.profiles(id) ON DELETE CASCADE;


--
-- Name: conference_approvals conference_approvals_approver_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.conference_approvals
    ADD CONSTRAINT conference_approvals_approver_id_fkey FOREIGN KEY (approver_id) REFERENCES public.profiles(id) ON DELETE CASCADE;


--
-- Name: conference_approvals conference_approvals_org_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.conference_approvals
    ADD CONSTRAINT conference_approvals_org_id_fkey FOREIGN KEY (org_id) REFERENCES public.org_units(id) ON DELETE RESTRICT;


--
-- Name: conference_approvals conference_approvals_request_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.conference_approvals
    ADD CONSTRAINT conference_approvals_request_id_fkey FOREIGN KEY (request_id) REFERENCES public.conference_requests(id) ON DELETE CASCADE;


--
-- Name: conference_approvals conference_approvals_superseded_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.conference_approvals
    ADD CONSTRAINT conference_approvals_superseded_by_fkey FOREIGN KEY (superseded_by) REFERENCES public.conference_approvals(id) ON DELETE SET NULL;


--
-- Name: conference_budget_lines conference_budget_lines_org_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.conference_budget_lines
    ADD CONSTRAINT conference_budget_lines_org_id_fkey FOREIGN KEY (org_id) REFERENCES public.org_units(id) ON DELETE RESTRICT;


--
-- Name: conference_budget_lines conference_budget_lines_request_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.conference_budget_lines
    ADD CONSTRAINT conference_budget_lines_request_id_fkey FOREIGN KEY (request_id) REFERENCES public.conference_requests(id) ON DELETE CASCADE;


--
-- Name: conference_requests conference_requests_applicant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.conference_requests
    ADD CONSTRAINT conference_requests_applicant_id_fkey FOREIGN KEY (applicant_id) REFERENCES public.profiles(id) ON DELETE CASCADE;


--
-- Name: conference_requests conference_requests_org_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.conference_requests
    ADD CONSTRAINT conference_requests_org_id_fkey FOREIGN KEY (org_id) REFERENCES public.org_units(id) ON DELETE RESTRICT;


--
-- Name: consent_records consent_records_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.consent_records
    ADD CONSTRAINT consent_records_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.profiles(id) ON DELETE CASCADE;


--
-- Name: digest_preferences digest_preferences_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.digest_preferences
    ADD CONSTRAINT digest_preferences_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.profiles(id) ON DELETE CASCADE;


--
-- Name: digests digests_org_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.digests
    ADD CONSTRAINT digests_org_id_fkey FOREIGN KEY (org_id) REFERENCES public.org_units(id) ON DELETE RESTRICT;


--
-- Name: email_action_tokens email_action_tokens_approver_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.email_action_tokens
    ADD CONSTRAINT email_action_tokens_approver_id_fkey FOREIGN KEY (approver_id) REFERENCES public.profiles(id) ON DELETE CASCADE;


--
-- Name: email_action_tokens email_action_tokens_org_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.email_action_tokens
    ADD CONSTRAINT email_action_tokens_org_id_fkey FOREIGN KEY (org_id) REFERENCES public.org_units(id) ON DELETE RESTRICT;


--
-- Name: email_action_tokens email_action_tokens_request_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.email_action_tokens
    ADD CONSTRAINT email_action_tokens_request_id_fkey FOREIGN KEY (request_id) REFERENCES public.leave_requests(id) ON DELETE CASCADE;


--
-- Name: email_attachments email_attachments_message_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.email_attachments
    ADD CONSTRAINT email_attachments_message_id_fkey FOREIGN KEY (message_id) REFERENCES public.email_messages(id) ON DELETE CASCADE;


--
-- Name: email_attachments email_attachments_org_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.email_attachments
    ADD CONSTRAINT email_attachments_org_id_fkey FOREIGN KEY (org_id) REFERENCES public.org_units(id) ON DELETE RESTRICT;


--
-- Name: email_events email_events_org_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.email_events
    ADD CONSTRAINT email_events_org_id_fkey FOREIGN KEY (org_id) REFERENCES public.org_units(id) ON DELETE SET NULL;


--
-- Name: email_events email_events_outbox_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.email_events
    ADD CONSTRAINT email_events_outbox_id_fkey FOREIGN KEY (outbox_id) REFERENCES public.email_outbox(id) ON DELETE SET NULL;


--
-- Name: email_messages email_messages_org_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.email_messages
    ADD CONSTRAINT email_messages_org_id_fkey FOREIGN KEY (org_id) REFERENCES public.org_units(id) ON DELETE RESTRICT;


--
-- Name: email_messages email_messages_thread_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.email_messages
    ADD CONSTRAINT email_messages_thread_id_fkey FOREIGN KEY (thread_id) REFERENCES public.email_threads(id) ON DELETE SET NULL;


--
-- Name: email_outbox email_outbox_org_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.email_outbox
    ADD CONSTRAINT email_outbox_org_id_fkey FOREIGN KEY (org_id) REFERENCES public.org_units(id) ON DELETE RESTRICT;


--
-- Name: email_suppressions email_suppressions_org_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.email_suppressions
    ADD CONSTRAINT email_suppressions_org_id_fkey FOREIGN KEY (org_id) REFERENCES public.org_units(id) ON DELETE SET NULL;


--
-- Name: email_threads email_threads_org_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.email_threads
    ADD CONSTRAINT email_threads_org_id_fkey FOREIGN KEY (org_id) REFERENCES public.org_units(id) ON DELETE RESTRICT;


--
-- Name: email_triage email_triage_message_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.email_triage
    ADD CONSTRAINT email_triage_message_id_fkey FOREIGN KEY (message_id) REFERENCES public.email_messages(id) ON DELETE CASCADE;


--
-- Name: email_triage email_triage_org_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.email_triage
    ADD CONSTRAINT email_triage_org_id_fkey FOREIGN KEY (org_id) REFERENCES public.org_units(id) ON DELETE RESTRICT;


--
-- Name: email_triage email_triage_resolved_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.email_triage
    ADD CONSTRAINT email_triage_resolved_by_fkey FOREIGN KEY (resolved_by) REFERENCES public.profiles(id) ON DELETE SET NULL;


--
-- Name: email_unsubscribes email_unsubscribes_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.email_unsubscribes
    ADD CONSTRAINT email_unsubscribes_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.profiles(id) ON DELETE SET NULL;


--
-- Name: event_occurrences event_occurrences_event_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.event_occurrences
    ADD CONSTRAINT event_occurrences_event_id_fkey FOREIGN KEY (event_id) REFERENCES public.events(id) ON DELETE CASCADE;


--
-- Name: event_occurrences event_occurrences_org_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.event_occurrences
    ADD CONSTRAINT event_occurrences_org_id_fkey FOREIGN KEY (org_id) REFERENCES public.org_units(id) ON DELETE RESTRICT;


--
-- Name: event_registrations event_registrations_checked_in_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.event_registrations
    ADD CONSTRAINT event_registrations_checked_in_by_fkey FOREIGN KEY (checked_in_by) REFERENCES public.profiles(id) ON DELETE SET NULL;


--
-- Name: event_registrations event_registrations_event_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.event_registrations
    ADD CONSTRAINT event_registrations_event_id_fkey FOREIGN KEY (event_id) REFERENCES public.events(id) ON DELETE CASCADE;


--
-- Name: event_registrations event_registrations_occurrence_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.event_registrations
    ADD CONSTRAINT event_registrations_occurrence_id_fkey FOREIGN KEY (occurrence_id) REFERENCES public.event_occurrences(id) ON DELETE SET NULL;


--
-- Name: event_registrations event_registrations_org_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.event_registrations
    ADD CONSTRAINT event_registrations_org_id_fkey FOREIGN KEY (org_id) REFERENCES public.org_units(id) ON DELETE RESTRICT;


--
-- Name: event_registrations event_registrations_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.event_registrations
    ADD CONSTRAINT event_registrations_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.profiles(id) ON DELETE CASCADE;


--
-- Name: event_reminders event_reminders_event_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.event_reminders
    ADD CONSTRAINT event_reminders_event_id_fkey FOREIGN KEY (event_id) REFERENCES public.events(id) ON DELETE CASCADE;


--
-- Name: event_reminders event_reminders_org_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.event_reminders
    ADD CONSTRAINT event_reminders_org_id_fkey FOREIGN KEY (org_id) REFERENCES public.org_units(id) ON DELETE RESTRICT;


--
-- Name: event_speakers event_speakers_event_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.event_speakers
    ADD CONSTRAINT event_speakers_event_id_fkey FOREIGN KEY (event_id) REFERENCES public.events(id) ON DELETE CASCADE;


--
-- Name: event_speakers event_speakers_org_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.event_speakers
    ADD CONSTRAINT event_speakers_org_id_fkey FOREIGN KEY (org_id) REFERENCES public.org_units(id) ON DELETE RESTRICT;


--
-- Name: event_speakers event_speakers_profile_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.event_speakers
    ADD CONSTRAINT event_speakers_profile_id_fkey FOREIGN KEY (profile_id) REFERENCES public.profiles(id) ON DELETE SET NULL;


--
-- Name: events events_created_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.events
    ADD CONSTRAINT events_created_by_fkey FOREIGN KEY (created_by) REFERENCES public.profiles(id) ON DELETE CASCADE;


--
-- Name: events events_org_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.events
    ADD CONSTRAINT events_org_id_fkey FOREIGN KEY (org_id) REFERENCES public.org_units(id) ON DELETE RESTRICT;


--
-- Name: feature_flags feature_flags_updated_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.feature_flags
    ADD CONSTRAINT feature_flags_updated_by_fkey FOREIGN KEY (updated_by) REFERENCES public.profiles(id) ON DELETE SET NULL;


--
-- Name: freeze_windows freeze_windows_created_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.freeze_windows
    ADD CONSTRAINT freeze_windows_created_by_fkey FOREIGN KEY (created_by) REFERENCES public.profiles(id) ON DELETE SET NULL;


--
-- Name: freeze_windows freeze_windows_org_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.freeze_windows
    ADD CONSTRAINT freeze_windows_org_id_fkey FOREIGN KEY (org_id) REFERENCES public.org_units(id) ON DELETE RESTRICT;


--
-- Name: hall_bookings hall_bookings_decided_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.hall_bookings
    ADD CONSTRAINT hall_bookings_decided_by_fkey FOREIGN KEY (decided_by) REFERENCES public.profiles(id) ON DELETE SET NULL;


--
-- Name: hall_bookings hall_bookings_org_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.hall_bookings
    ADD CONSTRAINT hall_bookings_org_id_fkey FOREIGN KEY (org_id) REFERENCES public.org_units(id) ON DELETE RESTRICT;


--
-- Name: hall_bookings hall_bookings_parent_booking_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.hall_bookings
    ADD CONSTRAINT hall_bookings_parent_booking_id_fkey FOREIGN KEY (parent_booking_id) REFERENCES public.hall_bookings(id) ON DELETE SET NULL;


--
-- Name: hall_bookings hall_bookings_requested_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.hall_bookings
    ADD CONSTRAINT hall_bookings_requested_by_fkey FOREIGN KEY (requested_by) REFERENCES public.profiles(id) ON DELETE CASCADE;


--
-- Name: hall_bookings hall_bookings_room_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.hall_bookings
    ADD CONSTRAINT hall_bookings_room_id_fkey FOREIGN KEY (room_id) REFERENCES public.rooms(id);


--
-- Name: internships internships_created_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.internships
    ADD CONSTRAINT internships_created_by_fkey FOREIGN KEY (created_by) REFERENCES public.profiles(id) ON DELETE SET NULL;


--
-- Name: internships internships_org_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.internships
    ADD CONSTRAINT internships_org_id_fkey FOREIGN KEY (org_id) REFERENCES public.org_units(id) ON DELETE RESTRICT;


--
-- Name: internships internships_person_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.internships
    ADD CONSTRAINT internships_person_id_fkey FOREIGN KEY (person_id) REFERENCES public.profiles(id) ON DELETE CASCADE;


--
-- Name: internships internships_project_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.internships
    ADD CONSTRAINT internships_project_id_fkey FOREIGN KEY (project_id) REFERENCES public.projects(id) ON DELETE SET NULL;


--
-- Name: internships internships_supervisor_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.internships
    ADD CONSTRAINT internships_supervisor_id_fkey FOREIGN KEY (supervisor_id) REFERENCES public.profiles(id) ON DELETE SET NULL;


--
-- Name: invitations invitations_invited_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invitations
    ADD CONSTRAINT invitations_invited_by_fkey FOREIGN KEY (invited_by) REFERENCES public.profiles(id) ON DELETE CASCADE;


--
-- Name: invitations invitations_org_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invitations
    ADD CONSTRAINT invitations_org_id_fkey FOREIGN KEY (org_id) REFERENCES public.org_units(id) ON DELETE RESTRICT;


--
-- Name: invitations invitations_role_key_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invitations
    ADD CONSTRAINT invitations_role_key_fkey FOREIGN KEY (role_key) REFERENCES public.roles(key) ON UPDATE CASCADE ON DELETE RESTRICT;


--
-- Name: leave_approvals leave_approvals_approver_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.leave_approvals
    ADD CONSTRAINT leave_approvals_approver_id_fkey FOREIGN KEY (approver_id) REFERENCES public.profiles(id) ON DELETE CASCADE;


--
-- Name: leave_approvals leave_approvals_approver_role_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.leave_approvals
    ADD CONSTRAINT leave_approvals_approver_role_fkey FOREIGN KEY (approver_role) REFERENCES public.roles(key) ON DELETE SET NULL;


--
-- Name: leave_approvals leave_approvals_request_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.leave_approvals
    ADD CONSTRAINT leave_approvals_request_id_fkey FOREIGN KEY (request_id) REFERENCES public.leave_requests(id) ON DELETE CASCADE;


--
-- Name: leave_approvals leave_approvals_superseded_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.leave_approvals
    ADD CONSTRAINT leave_approvals_superseded_by_fkey FOREIGN KEY (superseded_by) REFERENCES public.leave_approvals(id) ON DELETE SET NULL;


--
-- Name: leave_attachments leave_attachments_org_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.leave_attachments
    ADD CONSTRAINT leave_attachments_org_id_fkey FOREIGN KEY (org_id) REFERENCES public.org_units(id) ON DELETE RESTRICT;


--
-- Name: leave_attachments leave_attachments_request_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.leave_attachments
    ADD CONSTRAINT leave_attachments_request_id_fkey FOREIGN KEY (request_id) REFERENCES public.leave_requests(id) ON DELETE CASCADE;


--
-- Name: leave_attachments leave_attachments_uploaded_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.leave_attachments
    ADD CONSTRAINT leave_attachments_uploaded_by_fkey FOREIGN KEY (uploaded_by) REFERENCES public.profiles(id) ON DELETE CASCADE;


--
-- Name: leave_balances leave_balances_org_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.leave_balances
    ADD CONSTRAINT leave_balances_org_id_fkey FOREIGN KEY (org_id) REFERENCES public.org_units(id) ON DELETE RESTRICT;


--
-- Name: leave_balances leave_balances_override_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.leave_balances
    ADD CONSTRAINT leave_balances_override_by_fkey FOREIGN KEY (override_by) REFERENCES public.profiles(id) ON DELETE SET NULL;


--
-- Name: leave_balances leave_balances_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.leave_balances
    ADD CONSTRAINT leave_balances_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.profiles(id) ON DELETE CASCADE;


--
-- Name: leave_comments leave_comments_author_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.leave_comments
    ADD CONSTRAINT leave_comments_author_id_fkey FOREIGN KEY (author_id) REFERENCES public.profiles(id) ON DELETE CASCADE;


--
-- Name: leave_comments leave_comments_org_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.leave_comments
    ADD CONSTRAINT leave_comments_org_id_fkey FOREIGN KEY (org_id) REFERENCES public.org_units(id) ON DELETE RESTRICT;


--
-- Name: leave_comments leave_comments_request_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.leave_comments
    ADD CONSTRAINT leave_comments_request_id_fkey FOREIGN KEY (request_id) REFERENCES public.leave_requests(id) ON DELETE CASCADE;


--
-- Name: leave_concurrences leave_concurrences_person_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.leave_concurrences
    ADD CONSTRAINT leave_concurrences_person_id_fkey FOREIGN KEY (person_id) REFERENCES public.profiles(id) ON DELETE CASCADE;


--
-- Name: leave_concurrences leave_concurrences_request_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.leave_concurrences
    ADD CONSTRAINT leave_concurrences_request_id_fkey FOREIGN KEY (request_id) REFERENCES public.leave_requests(id) ON DELETE CASCADE;


--
-- Name: leave_delegations leave_delegations_created_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.leave_delegations
    ADD CONSTRAINT leave_delegations_created_by_fkey FOREIGN KEY (created_by) REFERENCES public.profiles(id) ON DELETE SET NULL;


--
-- Name: leave_delegations leave_delegations_delegate_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.leave_delegations
    ADD CONSTRAINT leave_delegations_delegate_id_fkey FOREIGN KEY (delegate_id) REFERENCES public.profiles(id) ON DELETE CASCADE;


--
-- Name: leave_delegations leave_delegations_delegator_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.leave_delegations
    ADD CONSTRAINT leave_delegations_delegator_id_fkey FOREIGN KEY (delegator_id) REFERENCES public.profiles(id) ON DELETE CASCADE;


--
-- Name: leave_delegations leave_delegations_org_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.leave_delegations
    ADD CONSTRAINT leave_delegations_org_id_fkey FOREIGN KEY (org_id) REFERENCES public.org_units(id) ON DELETE RESTRICT;


--
-- Name: leave_requests leave_requests_applicant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.leave_requests
    ADD CONSTRAINT leave_requests_applicant_id_fkey FOREIGN KEY (applicant_id) REFERENCES public.profiles(id) ON DELETE CASCADE;


--
-- Name: leave_requests leave_requests_leave_type_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.leave_requests
    ADD CONSTRAINT leave_requests_leave_type_fkey FOREIGN KEY (leave_type) REFERENCES public.leave_types(key) ON UPDATE CASCADE ON DELETE RESTRICT;


--
-- Name: leave_requests leave_requests_on_behalf_of_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.leave_requests
    ADD CONSTRAINT leave_requests_on_behalf_of_fkey FOREIGN KEY (on_behalf_of) REFERENCES public.profiles(id) ON DELETE SET NULL;


--
-- Name: leave_requests leave_requests_org_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.leave_requests
    ADD CONSTRAINT leave_requests_org_id_fkey FOREIGN KEY (org_id) REFERENCES public.org_units(id) ON DELETE RESTRICT;


--
-- Name: leave_requests leave_requests_raised_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.leave_requests
    ADD CONSTRAINT leave_requests_raised_by_fkey FOREIGN KEY (raised_by) REFERENCES public.profiles(id) ON DELETE SET NULL;


--
-- Name: leave_requests leave_requests_ta_supervisor_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.leave_requests
    ADD CONSTRAINT leave_requests_ta_supervisor_id_fkey FOREIGN KEY (ta_supervisor_id) REFERENCES public.profiles(id) ON DELETE SET NULL;


--
-- Name: meeting_invitees meeting_invitees_meeting_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.meeting_invitees
    ADD CONSTRAINT meeting_invitees_meeting_id_fkey FOREIGN KEY (meeting_id) REFERENCES public.meetings(id) ON DELETE CASCADE;


--
-- Name: meeting_invitees meeting_invitees_org_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.meeting_invitees
    ADD CONSTRAINT meeting_invitees_org_id_fkey FOREIGN KEY (org_id) REFERENCES public.org_units(id) ON DELETE RESTRICT;


--
-- Name: meeting_invitees meeting_invitees_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.meeting_invitees
    ADD CONSTRAINT meeting_invitees_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.profiles(id) ON DELETE CASCADE;


--
-- Name: meeting_minutes meeting_minutes_approved_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.meeting_minutes
    ADD CONSTRAINT meeting_minutes_approved_by_fkey FOREIGN KEY (approved_by) REFERENCES public.profiles(id) ON DELETE SET NULL;


--
-- Name: meeting_minutes meeting_minutes_event_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.meeting_minutes
    ADD CONSTRAINT meeting_minutes_event_id_fkey FOREIGN KEY (event_id) REFERENCES public.events(id) ON DELETE CASCADE;


--
-- Name: meeting_minutes meeting_minutes_meeting_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.meeting_minutes
    ADD CONSTRAINT meeting_minutes_meeting_id_fkey FOREIGN KEY (meeting_id) REFERENCES public.meetings(id) ON DELETE CASCADE;


--
-- Name: meeting_minutes meeting_minutes_org_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.meeting_minutes
    ADD CONSTRAINT meeting_minutes_org_id_fkey FOREIGN KEY (org_id) REFERENCES public.org_units(id) ON DELETE RESTRICT;


--
-- Name: meeting_minutes meeting_minutes_revises_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.meeting_minutes
    ADD CONSTRAINT meeting_minutes_revises_id_fkey FOREIGN KEY (revises_id) REFERENCES public.meeting_minutes(id) ON DELETE SET NULL;


--
-- Name: meeting_minutes meeting_minutes_submitted_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.meeting_minutes
    ADD CONSTRAINT meeting_minutes_submitted_by_fkey FOREIGN KEY (submitted_by) REFERENCES public.profiles(id) ON DELETE CASCADE;


--
-- Name: meetings meetings_called_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.meetings
    ADD CONSTRAINT meetings_called_by_fkey FOREIGN KEY (called_by) REFERENCES public.profiles(id) ON DELETE CASCADE;


--
-- Name: meetings meetings_org_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.meetings
    ADD CONSTRAINT meetings_org_id_fkey FOREIGN KEY (org_id) REFERENCES public.org_units(id) ON DELETE RESTRICT;


--
-- Name: meetings meetings_room_booking_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.meetings
    ADD CONSTRAINT meetings_room_booking_id_fkey FOREIGN KEY (room_booking_id) REFERENCES public.hall_bookings(id) ON DELETE SET NULL;


--
-- Name: meetings meetings_room_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.meetings
    ADD CONSTRAINT meetings_room_id_fkey FOREIGN KEY (room_id) REFERENCES public.rooms(id);


--
-- Name: mtp_students mtp_students_created_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.mtp_students
    ADD CONSTRAINT mtp_students_created_by_fkey FOREIGN KEY (created_by) REFERENCES public.profiles(id) ON DELETE SET NULL;


--
-- Name: mtp_students mtp_students_guide_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.mtp_students
    ADD CONSTRAINT mtp_students_guide_id_fkey FOREIGN KEY (guide_id) REFERENCES public.profiles(id) ON DELETE SET NULL;


--
-- Name: mtp_students mtp_students_org_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.mtp_students
    ADD CONSTRAINT mtp_students_org_id_fkey FOREIGN KEY (org_id) REFERENCES public.org_units(id) ON DELETE RESTRICT;


--
-- Name: mtp_students mtp_students_project_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.mtp_students
    ADD CONSTRAINT mtp_students_project_id_fkey FOREIGN KEY (project_id) REFERENCES public.projects(id) ON DELETE SET NULL;


--
-- Name: mtp_students mtp_students_student_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.mtp_students
    ADD CONSTRAINT mtp_students_student_id_fkey FOREIGN KEY (student_id) REFERENCES public.profiles(id) ON DELETE CASCADE;


--
-- Name: notification_digest_queue notification_digest_queue_org_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.notification_digest_queue
    ADD CONSTRAINT notification_digest_queue_org_id_fkey FOREIGN KEY (org_id) REFERENCES public.org_units(id) ON DELETE CASCADE;


--
-- Name: notification_digest_queue notification_digest_queue_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.notification_digest_queue
    ADD CONSTRAINT notification_digest_queue_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.profiles(id) ON DELETE CASCADE;


--
-- Name: notification_preferences notification_preferences_org_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.notification_preferences
    ADD CONSTRAINT notification_preferences_org_id_fkey FOREIGN KEY (org_id) REFERENCES public.org_units(id) ON DELETE CASCADE;


--
-- Name: notification_preferences notification_preferences_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.notification_preferences
    ADD CONSTRAINT notification_preferences_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.profiles(id) ON DELETE CASCADE;


--
-- Name: notifications notifications_org_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.notifications
    ADD CONSTRAINT notifications_org_id_fkey FOREIGN KEY (org_id) REFERENCES public.org_units(id) ON DELETE CASCADE;


--
-- Name: notifications notifications_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.notifications
    ADD CONSTRAINT notifications_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.profiles(id) ON DELETE CASCADE;


--
-- Name: office_request_supporters office_request_supporters_request_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.office_request_supporters
    ADD CONSTRAINT office_request_supporters_request_id_fkey FOREIGN KEY (request_id) REFERENCES public.office_requests(id) ON DELETE CASCADE;


--
-- Name: office_request_supporters office_request_supporters_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.office_request_supporters
    ADD CONSTRAINT office_request_supporters_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.profiles(id) ON DELETE CASCADE;


--
-- Name: office_requests office_requests_decided_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.office_requests
    ADD CONSTRAINT office_requests_decided_by_fkey FOREIGN KEY (decided_by) REFERENCES public.profiles(id) ON DELETE SET NULL;


--
-- Name: office_requests office_requests_org_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.office_requests
    ADD CONSTRAINT office_requests_org_id_fkey FOREIGN KEY (org_id) REFERENCES public.org_units(id) ON DELETE RESTRICT;


--
-- Name: office_requests office_requests_requested_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.office_requests
    ADD CONSTRAINT office_requests_requested_by_fkey FOREIGN KEY (requested_by) REFERENCES public.profiles(id) ON DELETE CASCADE;


--
-- Name: onboarding_applications onboarding_applications_approval_claim_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.onboarding_applications
    ADD CONSTRAINT onboarding_applications_approval_claim_by_fkey FOREIGN KEY (approval_claim_by) REFERENCES public.profiles(id) ON DELETE SET NULL;


--
-- Name: onboarding_applications onboarding_applications_co_guide_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.onboarding_applications
    ADD CONSTRAINT onboarding_applications_co_guide_id_fkey FOREIGN KEY (co_guide_id) REFERENCES public.profiles(id) ON DELETE SET NULL;


--
-- Name: onboarding_applications onboarding_applications_created_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.onboarding_applications
    ADD CONSTRAINT onboarding_applications_created_user_id_fkey FOREIGN KEY (created_user_id) REFERENCES public.profiles(id) ON DELETE SET NULL;


--
-- Name: onboarding_applications onboarding_applications_decided_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.onboarding_applications
    ADD CONSTRAINT onboarding_applications_decided_by_fkey FOREIGN KEY (decided_by) REFERENCES public.profiles(id) ON DELETE SET NULL;


--
-- Name: onboarding_applications onboarding_applications_group_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.onboarding_applications
    ADD CONSTRAINT onboarding_applications_group_id_fkey FOREIGN KEY (group_id) REFERENCES public.prof_groups(id) ON DELETE SET NULL;


--
-- Name: onboarding_applications onboarding_applications_guide_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.onboarding_applications
    ADD CONSTRAINT onboarding_applications_guide_id_fkey FOREIGN KEY (guide_id) REFERENCES public.profiles(id) ON DELETE SET NULL;


--
-- Name: onboarding_applications onboarding_applications_org_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.onboarding_applications
    ADD CONSTRAINT onboarding_applications_org_id_fkey FOREIGN KEY (org_id) REFERENCES public.org_units(id) ON DELETE RESTRICT;


--
-- Name: onboarding_applications onboarding_applications_project_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.onboarding_applications
    ADD CONSTRAINT onboarding_applications_project_id_fkey FOREIGN KEY (project_id) REFERENCES public.projects(id) ON DELETE SET NULL;


--
-- Name: onboarding_applications onboarding_applications_role_key_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.onboarding_applications
    ADD CONSTRAINT onboarding_applications_role_key_fkey FOREIGN KEY (role_key) REFERENCES public.roles(key) ON UPDATE CASCADE;


--
-- Name: onboarding_applications onboarding_applications_ta_guide_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.onboarding_applications
    ADD CONSTRAINT onboarding_applications_ta_guide_id_fkey FOREIGN KEY (ta_guide_id) REFERENCES public.profiles(id) ON DELETE SET NULL;


--
-- Name: org_memberships org_memberships_org_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.org_memberships
    ADD CONSTRAINT org_memberships_org_id_fkey FOREIGN KEY (org_id) REFERENCES public.org_units(id) ON DELETE CASCADE;


--
-- Name: org_memberships org_memberships_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.org_memberships
    ADD CONSTRAINT org_memberships_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.profiles(id) ON DELETE CASCADE;


--
-- Name: org_role_seats org_role_seats_created_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.org_role_seats
    ADD CONSTRAINT org_role_seats_created_by_fkey FOREIGN KEY (created_by) REFERENCES public.profiles(id) ON DELETE SET NULL;


--
-- Name: org_role_seats org_role_seats_holder_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.org_role_seats
    ADD CONSTRAINT org_role_seats_holder_id_fkey FOREIGN KEY (holder_id) REFERENCES public.profiles(id) ON DELETE SET NULL;


--
-- Name: org_role_seats org_role_seats_org_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.org_role_seats
    ADD CONSTRAINT org_role_seats_org_id_fkey FOREIGN KEY (org_id) REFERENCES public.org_units(id) ON DELETE CASCADE;


--
-- Name: org_units org_units_parent_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.org_units
    ADD CONSTRAINT org_units_parent_id_fkey FOREIGN KEY (parent_id) REFERENCES public.org_units(id) ON DELETE RESTRICT;


--
-- Name: org_units org_units_setup_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.org_units
    ADD CONSTRAINT org_units_setup_by_fkey FOREIGN KEY (setup_by) REFERENCES public.profiles(id) ON DELETE SET NULL;


--
-- Name: prof_groups prof_groups_advisor_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.prof_groups
    ADD CONSTRAINT prof_groups_advisor_id_fkey FOREIGN KEY (advisor_id) REFERENCES public.profiles(id) ON DELETE CASCADE;


--
-- Name: prof_groups prof_groups_org_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.prof_groups
    ADD CONSTRAINT prof_groups_org_id_fkey FOREIGN KEY (org_id) REFERENCES public.org_units(id) ON DELETE RESTRICT;


--
-- Name: profiles profiles_group_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.profiles
    ADD CONSTRAINT profiles_group_id_fkey FOREIGN KEY (group_id) REFERENCES public.prof_groups(id) ON DELETE SET NULL;


--
-- Name: profiles profiles_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.profiles
    ADD CONSTRAINT profiles_id_fkey FOREIGN KEY (id) REFERENCES auth.users(id) ON DELETE CASCADE;


--
-- Name: profiles profiles_org_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.profiles
    ADD CONSTRAINT profiles_org_id_fkey FOREIGN KEY (org_id) REFERENCES public.org_units(id) ON DELETE RESTRICT;


--
-- Name: profiles profiles_ta_guide_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.profiles
    ADD CONSTRAINT profiles_ta_guide_id_fkey FOREIGN KEY (ta_guide_id) REFERENCES public.profiles(id) ON DELETE SET NULL;


--
-- Name: progress_report_decisions progress_report_decisions_actor_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.progress_report_decisions
    ADD CONSTRAINT progress_report_decisions_actor_id_fkey FOREIGN KEY (actor_id) REFERENCES public.profiles(id) ON DELETE CASCADE;


--
-- Name: progress_report_decisions progress_report_decisions_org_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.progress_report_decisions
    ADD CONSTRAINT progress_report_decisions_org_id_fkey FOREIGN KEY (org_id) REFERENCES public.org_units(id) ON DELETE RESTRICT;


--
-- Name: progress_report_decisions progress_report_decisions_report_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.progress_report_decisions
    ADD CONSTRAINT progress_report_decisions_report_id_fkey FOREIGN KEY (report_id) REFERENCES public.scholar_progress_reports(id) ON DELETE CASCADE;


--
-- Name: project_members project_members_approved_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.project_members
    ADD CONSTRAINT project_members_approved_by_fkey FOREIGN KEY (approved_by) REFERENCES public.profiles(id) ON DELETE SET NULL;


--
-- Name: project_members project_members_org_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.project_members
    ADD CONSTRAINT project_members_org_id_fkey FOREIGN KEY (org_id) REFERENCES public.org_units(id) ON DELETE RESTRICT;


--
-- Name: project_members project_members_project_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.project_members
    ADD CONSTRAINT project_members_project_id_fkey FOREIGN KEY (project_id) REFERENCES public.projects(id) ON DELETE CASCADE;


--
-- Name: project_members project_members_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.project_members
    ADD CONSTRAINT project_members_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.profiles(id) ON DELETE CASCADE;


--
-- Name: projects projects_org_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.projects
    ADD CONSTRAINT projects_org_id_fkey FOREIGN KEY (org_id) REFERENCES public.org_units(id) ON DELETE RESTRICT;


--
-- Name: projects projects_pi_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.projects
    ADD CONSTRAINT projects_pi_id_fkey FOREIGN KEY (pi_id) REFERENCES public.profiles(id) ON DELETE SET NULL;


--
-- Name: push_subscriptions push_subscriptions_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.push_subscriptions
    ADD CONSTRAINT push_subscriptions_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.profiles(id) ON DELETE CASCADE;


--
-- Name: reimbursements reimbursements_claimant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.reimbursements
    ADD CONSTRAINT reimbursements_claimant_id_fkey FOREIGN KEY (claimant_id) REFERENCES public.profiles(id) ON DELETE CASCADE;


--
-- Name: reimbursements reimbursements_org_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.reimbursements
    ADD CONSTRAINT reimbursements_org_id_fkey FOREIGN KEY (org_id) REFERENCES public.org_units(id) ON DELETE RESTRICT;


--
-- Name: reimbursements reimbursements_request_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.reimbursements
    ADD CONSTRAINT reimbursements_request_id_fkey FOREIGN KEY (request_id) REFERENCES public.conference_requests(id) ON DELETE CASCADE;


--
-- Name: reimbursements reimbursements_verified_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.reimbursements
    ADD CONSTRAINT reimbursements_verified_by_fkey FOREIGN KEY (verified_by) REFERENCES public.profiles(id) ON DELETE SET NULL;


--
-- Name: resource_requests resource_requests_decided_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.resource_requests
    ADD CONSTRAINT resource_requests_decided_by_fkey FOREIGN KEY (decided_by) REFERENCES public.profiles(id) ON DELETE SET NULL;


--
-- Name: resource_requests resource_requests_requester_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.resource_requests
    ADD CONSTRAINT resource_requests_requester_id_fkey FOREIGN KEY (requester_id) REFERENCES public.profiles(id) ON DELETE CASCADE;


--
-- Name: resource_requests resource_requests_resource_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.resource_requests
    ADD CONSTRAINT resource_requests_resource_id_fkey FOREIGN KEY (resource_id) REFERENCES public.resources(id) ON DELETE CASCADE;


--
-- Name: resources resources_created_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.resources
    ADD CONSTRAINT resources_created_by_fkey FOREIGN KEY (created_by) REFERENCES public.profiles(id) ON DELETE CASCADE;


--
-- Name: resources resources_managed_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.resources
    ADD CONSTRAINT resources_managed_by_fkey FOREIGN KEY (managed_by) REFERENCES public.profiles(id) ON DELETE SET NULL;


--
-- Name: resources resources_org_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.resources
    ADD CONSTRAINT resources_org_id_fkey FOREIGN KEY (org_id) REFERENCES public.org_units(id) ON DELETE RESTRICT;


--
-- Name: review_cycles review_cycles_created_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.review_cycles
    ADD CONSTRAINT review_cycles_created_by_fkey FOREIGN KEY (created_by) REFERENCES public.profiles(id) ON DELETE SET NULL;


--
-- Name: review_cycles review_cycles_org_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.review_cycles
    ADD CONSTRAINT review_cycles_org_id_fkey FOREIGN KEY (org_id) REFERENCES public.org_units(id) ON DELETE RESTRICT;


--
-- Name: room_blocks room_blocks_created_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.room_blocks
    ADD CONSTRAINT room_blocks_created_by_fkey FOREIGN KEY (created_by) REFERENCES public.profiles(id) ON DELETE CASCADE;


--
-- Name: room_blocks room_blocks_room_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.room_blocks
    ADD CONSTRAINT room_blocks_room_id_fkey FOREIGN KEY (room_id) REFERENCES public.rooms(id) ON DELETE CASCADE;


--
-- Name: rooms rooms_org_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.rooms
    ADD CONSTRAINT rooms_org_id_fkey FOREIGN KEY (org_id) REFERENCES public.org_units(id) ON DELETE RESTRICT;


--
-- Name: scholar_committee_members scholar_committee_members_added_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scholar_committee_members
    ADD CONSTRAINT scholar_committee_members_added_by_fkey FOREIGN KEY (added_by) REFERENCES public.profiles(id) ON DELETE SET NULL;


--
-- Name: scholar_committee_members scholar_committee_members_committee_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scholar_committee_members
    ADD CONSTRAINT scholar_committee_members_committee_id_fkey FOREIGN KEY (committee_id) REFERENCES public.scholar_committees(id) ON DELETE CASCADE;


--
-- Name: scholar_committee_members scholar_committee_members_org_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scholar_committee_members
    ADD CONSTRAINT scholar_committee_members_org_id_fkey FOREIGN KEY (org_id) REFERENCES public.org_units(id) ON DELETE RESTRICT;


--
-- Name: scholar_committee_members scholar_committee_members_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scholar_committee_members
    ADD CONSTRAINT scholar_committee_members_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.profiles(id) ON DELETE CASCADE;


--
-- Name: scholar_committees scholar_committees_created_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scholar_committees
    ADD CONSTRAINT scholar_committees_created_by_fkey FOREIGN KEY (created_by) REFERENCES public.profiles(id) ON DELETE SET NULL;


--
-- Name: scholar_committees scholar_committees_org_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scholar_committees
    ADD CONSTRAINT scholar_committees_org_id_fkey FOREIGN KEY (org_id) REFERENCES public.org_units(id) ON DELETE RESTRICT;


--
-- Name: scholar_committees scholar_committees_scholar_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scholar_committees
    ADD CONSTRAINT scholar_committees_scholar_id_fkey FOREIGN KEY (scholar_id) REFERENCES public.profiles(id) ON DELETE CASCADE;


--
-- Name: scholar_progress_reports scholar_progress_reports_committee_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scholar_progress_reports
    ADD CONSTRAINT scholar_progress_reports_committee_id_fkey FOREIGN KEY (committee_id) REFERENCES public.scholar_committees(id) ON DELETE SET NULL;


--
-- Name: scholar_progress_reports scholar_progress_reports_decided_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scholar_progress_reports
    ADD CONSTRAINT scholar_progress_reports_decided_by_fkey FOREIGN KEY (decided_by) REFERENCES public.profiles(id) ON DELETE SET NULL;


--
-- Name: scholar_progress_reports scholar_progress_reports_guide_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scholar_progress_reports
    ADD CONSTRAINT scholar_progress_reports_guide_id_fkey FOREIGN KEY (guide_id) REFERENCES public.profiles(id) ON DELETE SET NULL;


--
-- Name: scholar_progress_reports scholar_progress_reports_org_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scholar_progress_reports
    ADD CONSTRAINT scholar_progress_reports_org_id_fkey FOREIGN KEY (org_id) REFERENCES public.org_units(id) ON DELETE RESTRICT;


--
-- Name: scholar_progress_reports scholar_progress_reports_review_cycle_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scholar_progress_reports
    ADD CONSTRAINT scholar_progress_reports_review_cycle_id_fkey FOREIGN KEY (review_cycle_id) REFERENCES public.review_cycles(id) ON DELETE SET NULL;


--
-- Name: scholar_progress_reports scholar_progress_reports_scholar_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scholar_progress_reports
    ADD CONSTRAINT scholar_progress_reports_scholar_id_fkey FOREIGN KEY (scholar_id) REFERENCES public.profiles(id) ON DELETE CASCADE;


--
-- Name: server_provisioning server_provisioning_application_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.server_provisioning
    ADD CONSTRAINT server_provisioning_application_id_fkey FOREIGN KEY (application_id) REFERENCES public.onboarding_applications(id) ON DELETE SET NULL;


--
-- Name: server_provisioning server_provisioning_applied_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.server_provisioning
    ADD CONSTRAINT server_provisioning_applied_by_fkey FOREIGN KEY (applied_by) REFERENCES public.profiles(id) ON DELETE SET NULL;


--
-- Name: server_provisioning server_provisioning_org_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.server_provisioning
    ADD CONSTRAINT server_provisioning_org_id_fkey FOREIGN KEY (org_id) REFERENCES public.org_units(id) ON DELETE RESTRICT;


--
-- Name: server_provisioning server_provisioning_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.server_provisioning
    ADD CONSTRAINT server_provisioning_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.profiles(id) ON DELETE CASCADE;


--
-- Name: ta_duties ta_duties_approved_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ta_duties
    ADD CONSTRAINT ta_duties_approved_by_fkey FOREIGN KEY (approved_by) REFERENCES public.profiles(id) ON DELETE SET NULL;


--
-- Name: ta_duties ta_duties_created_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ta_duties
    ADD CONSTRAINT ta_duties_created_by_fkey FOREIGN KEY (created_by) REFERENCES public.profiles(id) ON DELETE SET NULL;


--
-- Name: ta_duties ta_duties_event_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ta_duties
    ADD CONSTRAINT ta_duties_event_id_fkey FOREIGN KEY (event_id) REFERENCES public.events(id) ON DELETE SET NULL;


--
-- Name: ta_duties ta_duties_guide_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ta_duties
    ADD CONSTRAINT ta_duties_guide_id_fkey FOREIGN KEY (guide_id) REFERENCES public.profiles(id) ON DELETE SET NULL;


--
-- Name: ta_duties ta_duties_incharge_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ta_duties
    ADD CONSTRAINT ta_duties_incharge_id_fkey FOREIGN KEY (incharge_id) REFERENCES public.ta_incharge_assignments(id) ON DELETE SET NULL;


--
-- Name: ta_duties ta_duties_org_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ta_duties
    ADD CONSTRAINT ta_duties_org_id_fkey FOREIGN KEY (org_id) REFERENCES public.org_units(id) ON DELETE RESTRICT;


--
-- Name: ta_duties ta_duties_scholar_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ta_duties
    ADD CONSTRAINT ta_duties_scholar_id_fkey FOREIGN KEY (scholar_id) REFERENCES public.profiles(id) ON DELETE CASCADE;


--
-- Name: ta_guide_history ta_guide_history_changed_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ta_guide_history
    ADD CONSTRAINT ta_guide_history_changed_by_fkey FOREIGN KEY (changed_by) REFERENCES public.profiles(id) ON DELETE SET NULL;


--
-- Name: ta_guide_history ta_guide_history_org_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ta_guide_history
    ADD CONSTRAINT ta_guide_history_org_id_fkey FOREIGN KEY (org_id) REFERENCES public.org_units(id) ON DELETE RESTRICT;


--
-- Name: ta_guide_history ta_guide_history_scholar_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ta_guide_history
    ADD CONSTRAINT ta_guide_history_scholar_id_fkey FOREIGN KEY (scholar_id) REFERENCES public.profiles(id) ON DELETE CASCADE;


--
-- Name: ta_guide_history ta_guide_history_ta_guide_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ta_guide_history
    ADD CONSTRAINT ta_guide_history_ta_guide_id_fkey FOREIGN KEY (ta_guide_id) REFERENCES public.profiles(id) ON DELETE CASCADE;


--
-- Name: ta_incharge_assignments ta_incharge_assignments_created_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ta_incharge_assignments
    ADD CONSTRAINT ta_incharge_assignments_created_by_fkey FOREIGN KEY (created_by) REFERENCES public.profiles(id) ON DELETE SET NULL;


--
-- Name: ta_incharge_assignments ta_incharge_assignments_holder_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ta_incharge_assignments
    ADD CONSTRAINT ta_incharge_assignments_holder_id_fkey FOREIGN KEY (holder_id) REFERENCES public.profiles(id) ON DELETE CASCADE;


--
-- Name: ta_incharge_assignments ta_incharge_assignments_org_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ta_incharge_assignments
    ADD CONSTRAINT ta_incharge_assignments_org_id_fkey FOREIGN KEY (org_id) REFERENCES public.org_units(id) ON DELETE RESTRICT;


--
-- Name: ticket_comments ticket_comments_author_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ticket_comments
    ADD CONSTRAINT ticket_comments_author_id_fkey FOREIGN KEY (author_id) REFERENCES public.profiles(id) ON DELETE CASCADE;


--
-- Name: ticket_comments ticket_comments_ticket_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ticket_comments
    ADD CONSTRAINT ticket_comments_ticket_id_fkey FOREIGN KEY (ticket_id) REFERENCES public.tickets(id) ON DELETE CASCADE;


--
-- Name: tickets tickets_assigned_to_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tickets
    ADD CONSTRAINT tickets_assigned_to_fkey FOREIGN KEY (assigned_to) REFERENCES public.profiles(id) ON DELETE SET NULL;


--
-- Name: tickets tickets_created_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tickets
    ADD CONSTRAINT tickets_created_by_fkey FOREIGN KEY (created_by) REFERENCES public.profiles(id) ON DELETE CASCADE;


--
-- Name: tickets tickets_org_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tickets
    ADD CONSTRAINT tickets_org_id_fkey FOREIGN KEY (org_id) REFERENCES public.org_units(id) ON DELETE RESTRICT;


--
-- Name: travel_itineraries travel_itineraries_org_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.travel_itineraries
    ADD CONSTRAINT travel_itineraries_org_id_fkey FOREIGN KEY (org_id) REFERENCES public.org_units(id) ON DELETE RESTRICT;


--
-- Name: travel_itineraries travel_itineraries_request_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.travel_itineraries
    ADD CONSTRAINT travel_itineraries_request_id_fkey FOREIGN KEY (request_id) REFERENCES public.conference_requests(id) ON DELETE CASCADE;


--
-- Name: user_roles user_roles_granted_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_roles
    ADD CONSTRAINT user_roles_granted_by_fkey FOREIGN KEY (granted_by) REFERENCES public.profiles(id) ON DELETE SET NULL;


--
-- Name: user_roles user_roles_role_key_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_roles
    ADD CONSTRAINT user_roles_role_key_fkey FOREIGN KEY (role_key) REFERENCES public.roles(key) ON UPDATE CASCADE ON DELETE RESTRICT;


--
-- Name: user_roles user_roles_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_roles
    ADD CONSTRAINT user_roles_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.profiles(id) ON DELETE CASCADE;


--
-- Name: workspace_tasks workspace_tasks_assigned_to_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workspace_tasks
    ADD CONSTRAINT workspace_tasks_assigned_to_fkey FOREIGN KEY (assigned_to) REFERENCES public.profiles(id) ON DELETE SET NULL;


--
-- Name: workspace_tasks workspace_tasks_created_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workspace_tasks
    ADD CONSTRAINT workspace_tasks_created_by_fkey FOREIGN KEY (created_by) REFERENCES public.profiles(id) ON DELETE CASCADE;


--
-- Name: workspace_tasks workspace_tasks_group_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workspace_tasks
    ADD CONSTRAINT workspace_tasks_group_id_fkey FOREIGN KEY (group_id) REFERENCES public.prof_groups(id) ON DELETE SET NULL;


--
-- Name: workspace_tasks workspace_tasks_org_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workspace_tasks
    ADD CONSTRAINT workspace_tasks_org_id_fkey FOREIGN KEY (org_id) REFERENCES public.org_units(id) ON DELETE RESTRICT;


--
-- Name: workspace_tasks workspace_tasks_project_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workspace_tasks
    ADD CONSTRAINT workspace_tasks_project_id_fkey FOREIGN KEY (project_id) REFERENCES public.projects(id) ON DELETE SET NULL;


--
-- Name: academic_calendar_items; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.academic_calendar_items ENABLE ROW LEVEL SECURITY;

--
-- Name: academic_calendar_items academic_calendar_items_org_scope; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY academic_calendar_items_org_scope ON public.academic_calendar_items AS RESTRICTIVE TO authenticated USING ((app.has_role('super_admin'::text) OR ((org_id IS NOT NULL) AND app.is_org_member(org_id)))) WITH CHECK ((app.has_role('super_admin'::text) OR (app.is_member() AND (org_id = app.active_org_id()))));


--
-- Name: academic_calendar_items academic_calendar_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY academic_calendar_select ON public.academic_calendar_items FOR SELECT TO authenticated USING (app.can_access_portal());


--
-- Name: academic_calendar_items academic_calendar_write; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY academic_calendar_write ON public.academic_calendar_items TO authenticated USING ((app.is_member() AND (app.has_role('super_admin'::text) OR app.is_org_office(org_id) OR app.is_org_chair(org_id)))) WITH CHECK ((app.is_member() AND (app.has_role('super_admin'::text) OR app.is_org_office(org_id) OR app.is_org_chair(org_id))));


--
-- Name: advisor_assignments; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.advisor_assignments ENABLE ROW LEVEL SECURITY;

--
-- Name: advisor_assignments advisor_assignments_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY advisor_assignments_select ON public.advisor_assignments FOR SELECT TO authenticated USING ((app.can_access_portal() AND ((student_id = auth.uid()) OR (advisor_id = auth.uid()) OR app.has_role('super_admin'::text) OR (app.is_org_member(COALESCE(app.user_org_id(student_id), app.user_org_id(advisor_id))) AND (app.is_org_office(COALESCE(app.user_org_id(student_id), app.user_org_id(advisor_id))) OR app.is_org_chair(COALESCE(app.user_org_id(student_id), app.user_org_id(advisor_id))))))));


--
-- Name: advisor_assignments advisor_assignments_write; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY advisor_assignments_write ON public.advisor_assignments TO authenticated USING ((app.is_member() AND (app.has_role('super_admin'::text) OR (app.is_org_member(COALESCE(app.user_org_id(student_id), app.user_org_id(advisor_id))) AND (app.is_org_office(COALESCE(app.user_org_id(student_id), app.user_org_id(advisor_id))) OR app.is_org_chair(COALESCE(app.user_org_id(student_id), app.user_org_id(advisor_id)))))))) WITH CHECK ((app.is_member() AND (app.has_role('super_admin'::text) OR (app.is_org_member(COALESCE(app.user_org_id(student_id), app.user_org_id(advisor_id))) AND (app.is_org_office(COALESCE(app.user_org_id(student_id), app.user_org_id(advisor_id))) OR app.is_org_chair(COALESCE(app.user_org_id(student_id), app.user_org_id(advisor_id))))))));


--
-- Name: announcement_reads; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.announcement_reads ENABLE ROW LEVEL SECURITY;

--
-- Name: announcement_reads announcement_reads_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY announcement_reads_insert ON public.announcement_reads FOR INSERT TO authenticated WITH CHECK ((app.is_member() AND (user_id = auth.uid()) AND app.can_view_announcement(announcement_id)));


--
-- Name: announcement_reads announcement_reads_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY announcement_reads_select ON public.announcement_reads FOR SELECT TO authenticated USING ((app.can_access_portal() AND ((user_id = auth.uid()) OR (EXISTS ( SELECT 1
   FROM public.announcements a
  WHERE ((a.id = announcement_reads.announcement_id) AND (app.has_role('super_admin'::text) OR (app.is_org_member(a.org_id) AND ((a.created_by = auth.uid()) OR app.is_org_chair(a.org_id))))))))));


--
-- Name: announcement_targets; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.announcement_targets ENABLE ROW LEVEL SECURITY;

--
-- Name: announcement_targets announcement_targets_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY announcement_targets_select ON public.announcement_targets FOR SELECT TO authenticated USING (app.can_view_announcement(announcement_id));


--
-- Name: announcement_targets announcement_targets_write; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY announcement_targets_write ON public.announcement_targets TO authenticated USING ((app.is_member() AND (app.has_role('super_admin'::text) OR (EXISTS ( SELECT 1
   FROM public.announcements a
  WHERE ((a.id = announcement_targets.announcement_id) AND app.is_org_member(a.org_id) AND ((a.created_by = auth.uid()) OR app.is_org_chair(a.org_id)))))))) WITH CHECK ((app.is_member() AND (app.has_role('super_admin'::text) OR (EXISTS ( SELECT 1
   FROM public.announcements a
  WHERE ((a.id = announcement_targets.announcement_id) AND app.is_org_member(a.org_id) AND ((a.created_by = auth.uid()) OR app.is_org_chair(a.org_id))))))));


--
-- Name: announcements; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.announcements ENABLE ROW LEVEL SECURITY;

--
-- Name: announcements announcements_changelog_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY announcements_changelog_insert ON public.announcements FOR INSERT TO authenticated WITH CHECK ((app.has_role('super_admin'::text) AND (kind = 'changelog'::text)));


--
-- Name: announcements announcements_changelog_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY announcements_changelog_select ON public.announcements FOR SELECT TO authenticated USING ((app.can_access_portal() AND (kind = 'changelog'::text) AND (status = 'published'::text)));


--
-- Name: announcements announcements_changelog_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY announcements_changelog_update ON public.announcements FOR UPDATE TO authenticated USING ((app.has_role('super_admin'::text) AND (kind = 'changelog'::text))) WITH CHECK ((app.has_role('super_admin'::text) AND (kind = 'changelog'::text)));


--
-- Name: announcements announcements_delete; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY announcements_delete ON public.announcements FOR DELETE TO authenticated USING ((app.is_member() AND app.is_org_member(org_id) AND (((created_by = auth.uid()) AND (status = 'draft'::text)) OR app.has_role('super_admin'::text))));


--
-- Name: announcements announcements_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY announcements_insert ON public.announcements FOR INSERT TO authenticated WITH CHECK ((app.is_member() AND app.is_org_member(org_id) AND (org_id = app.active_org_id()) AND (created_by = auth.uid()) AND (app.has_role('super_admin'::text) OR app.is_org_chair(org_id) OR (app.is_org_office(org_id) AND (pinned = false)) OR (app.has_role('prof'::text) AND (audience <> 'all'::text) AND (pinned = false)))));


--
-- Name: announcements announcements_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY announcements_select ON public.announcements FOR SELECT TO authenticated USING ((app.has_role('super_admin'::text) OR ((org_id IS NOT NULL) AND app.is_org_member(org_id) AND ((created_by = auth.uid()) OR app.can_view_announcement(id)))));


--
-- Name: announcements announcements_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY announcements_update ON public.announcements FOR UPDATE TO authenticated USING ((app.is_member() AND app.is_org_member(org_id) AND ((created_by = auth.uid()) OR app.has_role('super_admin'::text) OR app.is_org_chair(org_id)))) WITH CHECK ((app.is_member() AND app.is_org_member(org_id) AND (org_id = app.active_org_id()) AND (app.has_role('super_admin'::text) OR app.is_org_chair(org_id) OR ((created_by = auth.uid()) AND (pinned = false) AND (app.is_org_office(org_id) OR (app.has_role('prof'::text) AND (audience <> 'all'::text)))))));


--
-- Name: app_settings; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.app_settings ENABLE ROW LEVEL SECURITY;

--
-- Name: app_settings app_settings_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY app_settings_select ON public.app_settings FOR SELECT TO authenticated USING (app.can_access_portal());


--
-- Name: app_settings app_settings_write; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY app_settings_write ON public.app_settings TO authenticated USING ((app.is_member() AND app.has_role('super_admin'::text))) WITH CHECK ((app.is_member() AND app.has_role('super_admin'::text)));


--
-- Name: audit_log; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.audit_log ENABLE ROW LEVEL SECURITY;

--
-- Name: audit_log audit_log_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY audit_log_insert ON public.audit_log FOR INSERT TO authenticated WITH CHECK (((actor_id = auth.uid()) AND app.is_member() AND (((org_id IS NOT NULL) AND (app.is_org_member(org_id) OR (app.has_role('super_admin'::text) AND (action ~~ 'org.%'::text)))) OR ((org_id IS NULL) AND app.has_role('super_admin'::text)))));


--
-- Name: POLICY audit_log_insert ON audit_log; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON POLICY audit_log_insert ON public.audit_log IS 'A member may append to a ledger of an org they belong to; the platform super-admin may append a platform or org.* row. Direct client inserts are revoked; rows arrive through SECURITY DEFINER functions or public.write_audit().';


--
-- Name: audit_log audit_log_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY audit_log_select ON public.audit_log FOR SELECT TO authenticated USING ((app.can_access_portal() AND (app.has_role('super_admin'::text) OR ((org_id IS NOT NULL) AND app.is_org_member(org_id) AND (app.is_org_office(org_id) OR app.is_org_chair(org_id) OR (actor_id = auth.uid()))))));


--
-- Name: POLICY audit_log_select ON audit_log; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON POLICY audit_log_select ON public.audit_log IS 'Office and chair read their own org ledger; super_admin reads as a platform override; every actor reads their own rows. Chain integrity is enforced on insert and by the update/delete revoke.';


--
-- Name: auth_events; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.auth_events ENABLE ROW LEVEL SECURITY;

--
-- Name: auth_events auth_events_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY auth_events_select ON public.auth_events FOR SELECT TO authenticated USING ((app.can_access_portal() AND ((user_id = auth.uid()) OR app.has_role('super_admin'::text) OR (app.is_org_member(app.user_org_id(user_id)) AND app.is_org_chair(app.user_org_id(user_id))))));


--
-- Name: booking_invites; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.booking_invites ENABLE ROW LEVEL SECURITY;

--
-- Name: booking_invites booking_invites_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY booking_invites_insert ON public.booking_invites FOR INSERT TO authenticated WITH CHECK ((app.is_member() AND (invited_by = auth.uid()) AND (app.has_role('super_admin'::text) OR app.is_org_office(org_id) OR app.is_org_chair(org_id) OR (EXISTS ( SELECT 1
   FROM public.hall_bookings b
  WHERE ((b.id = booking_invites.booking_id) AND (b.requested_by = auth.uid())))))));


--
-- Name: booking_invites booking_invites_org_scope; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY booking_invites_org_scope ON public.booking_invites AS RESTRICTIVE TO authenticated USING ((app.has_role('super_admin'::text) OR ((org_id IS NOT NULL) AND app.is_org_member(org_id)))) WITH CHECK ((app.has_role('super_admin'::text) OR (app.is_member() AND (org_id = app.active_org_id()))));


--
-- Name: booking_invites booking_invites_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY booking_invites_select ON public.booking_invites FOR SELECT TO authenticated USING ((app.can_access_portal() AND ((invited_by = auth.uid()) OR app.has_role('super_admin'::text) OR app.is_org_office(org_id) OR app.is_org_chair(org_id) OR app.has_role('resources_manager'::text) OR (EXISTS ( SELECT 1
   FROM public.hall_bookings b
  WHERE ((b.id = booking_invites.booking_id) AND (b.requested_by = auth.uid())))))));


--
-- Name: booking_invites booking_invites_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY booking_invites_update ON public.booking_invites FOR UPDATE TO authenticated USING ((app.is_member() AND ((invited_by = auth.uid()) OR app.has_role('super_admin'::text) OR app.is_org_office(org_id) OR app.is_org_chair(org_id) OR app.has_role('resources_manager'::text)))) WITH CHECK ((app.is_member() AND ((invited_by = auth.uid()) OR app.has_role('super_admin'::text) OR app.is_org_office(org_id) OR app.is_org_chair(org_id) OR app.has_role('resources_manager'::text))));


--
-- Name: bug_reports; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.bug_reports ENABLE ROW LEVEL SECURITY;

--
-- Name: bug_reports bug_reports_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY bug_reports_insert ON public.bug_reports FOR INSERT TO authenticated WITH CHECK ((app.is_member() AND (created_by = auth.uid()) AND (status = 'open'::text) AND (app.has_role('super_admin'::text) OR (org_id = app.active_org_id()))));


--
-- Name: bug_reports bug_reports_org_scope; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY bug_reports_org_scope ON public.bug_reports AS RESTRICTIVE TO authenticated USING ((app.has_role('super_admin'::text) OR ((org_id IS NOT NULL) AND app.is_org_member(org_id)))) WITH CHECK ((app.has_role('super_admin'::text) OR (app.is_member() AND (org_id = app.active_org_id()))));


--
-- Name: bug_reports bug_reports_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY bug_reports_read ON public.bug_reports FOR SELECT TO authenticated USING (((created_by = auth.uid()) OR (assigned_to = auth.uid()) OR app.has_role('super_admin'::text) OR app.is_org_office(org_id) OR app.is_org_chair(org_id)));


--
-- Name: bug_reports bug_reports_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY bug_reports_update ON public.bug_reports FOR UPDATE TO authenticated USING ((app.is_member() AND ((created_by = auth.uid()) OR (assigned_to = auth.uid()) OR app.has_role('super_admin'::text) OR app.is_org_office(org_id) OR app.is_org_chair(org_id)))) WITH CHECK ((app.is_member() AND ((created_by = auth.uid()) OR (assigned_to = auth.uid()) OR app.has_role('super_admin'::text) OR app.is_org_office(org_id) OR app.is_org_chair(org_id))));


--
-- Name: calendar_subscriptions; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.calendar_subscriptions ENABLE ROW LEVEL SECURITY;

--
-- Name: calendar_subscriptions calendar_subscriptions_delete; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY calendar_subscriptions_delete ON public.calendar_subscriptions FOR DELETE TO authenticated USING ((app.is_member() AND (user_id = auth.uid())));


--
-- Name: calendar_subscriptions calendar_subscriptions_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY calendar_subscriptions_insert ON public.calendar_subscriptions FOR INSERT TO authenticated WITH CHECK ((app.is_member() AND (user_id = auth.uid())));


--
-- Name: calendar_subscriptions calendar_subscriptions_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY calendar_subscriptions_select ON public.calendar_subscriptions FOR SELECT TO authenticated USING ((app.can_access_portal() AND (user_id = auth.uid())));


--
-- Name: calendar_subscriptions calendar_subscriptions_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY calendar_subscriptions_update ON public.calendar_subscriptions FOR UPDATE TO authenticated USING ((app.is_member() AND (user_id = auth.uid()))) WITH CHECK ((app.is_member() AND (user_id = auth.uid())));


--
-- Name: chat_attachments; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.chat_attachments ENABLE ROW LEVEL SECURITY;

--
-- Name: chat_attachments chat_attachments_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY chat_attachments_insert ON public.chat_attachments FOR INSERT TO authenticated WITH CHECK (((uploaded_by = auth.uid()) AND (EXISTS ( SELECT 1
   FROM (public.chat_messages m
     JOIN public.chat_channels c ON ((c.id = m.channel_id)))
  WHERE ((m.id = chat_attachments.message_id) AND (m.sender_id = auth.uid()) AND (m.deleted_at IS NULL) AND (c.org_id = chat_attachments.org_id) AND app.can_post_chat_channel(c.id) AND (app.chat_channel_from_path(chat_attachments.storage_path) = c.id))))));


--
-- Name: chat_attachments chat_attachments_org_scope; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY chat_attachments_org_scope ON public.chat_attachments AS RESTRICTIVE TO authenticated USING ((app.has_role('super_admin'::text) OR ((org_id IS NOT NULL) AND app.is_org_member(org_id)))) WITH CHECK ((app.has_role('super_admin'::text) OR (app.is_member() AND (org_id = app.active_org_id()))));


--
-- Name: chat_attachments chat_attachments_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY chat_attachments_select ON public.chat_attachments FOR SELECT TO authenticated USING (app.can_view_chat_message(message_id));


--
-- Name: chat_channel_members; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.chat_channel_members ENABLE ROW LEVEL SECURITY;

--
-- Name: chat_channel_members chat_channel_members_delete; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY chat_channel_members_delete ON public.chat_channel_members FOR DELETE TO authenticated USING (((user_id = auth.uid()) OR app.can_manage_chat_channel(channel_id)));


--
-- Name: chat_channel_members chat_channel_members_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY chat_channel_members_insert ON public.chat_channel_members FOR INSERT TO authenticated WITH CHECK (((EXISTS ( SELECT 1
   FROM public.chat_channels c
  WHERE ((c.id = chat_channel_members.channel_id) AND (c.org_id = chat_channel_members.org_id)))) AND (app.can_manage_chat_channel(channel_id) OR ((user_id = auth.uid()) AND app.is_member() AND (EXISTS ( SELECT 1
   FROM (public.chat_channels c
     JOIN public.chat_teams t ON ((t.id = c.team_id)))
  WHERE ((c.id = chat_channel_members.channel_id) AND (c.kind = 'standard'::text) AND (c.archived_at IS NULL) AND (t.visibility = 'public'::text) AND (t.org_id = c.org_id) AND app.is_org_member(t.org_id))))) OR ((EXISTS ( SELECT 1
   FROM public.chat_channels c
  WHERE ((c.id = chat_channel_members.channel_id) AND (c.kind = ANY (ARRAY['dm'::text, 'group_dm'::text])) AND (c.created_by = auth.uid())))) AND app.can_view_chat_channel(channel_id)))));


--
-- Name: chat_channel_members chat_channel_members_org_scope; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY chat_channel_members_org_scope ON public.chat_channel_members AS RESTRICTIVE TO authenticated USING ((app.has_role('super_admin'::text) OR ((org_id IS NOT NULL) AND app.is_org_member(org_id)))) WITH CHECK ((app.has_role('super_admin'::text) OR (app.is_member() AND (org_id = app.active_org_id()))));


--
-- Name: chat_channel_members chat_channel_members_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY chat_channel_members_select ON public.chat_channel_members FOR SELECT TO authenticated USING ((app.can_view_chat_channel(channel_id) OR (user_id = auth.uid())));


--
-- Name: chat_channel_members chat_channel_members_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY chat_channel_members_update ON public.chat_channel_members FOR UPDATE TO authenticated USING (((user_id = auth.uid()) OR app.can_manage_chat_channel(channel_id))) WITH CHECK (((EXISTS ( SELECT 1
   FROM public.chat_channels c
  WHERE ((c.id = chat_channel_members.channel_id) AND (c.org_id = chat_channel_members.org_id)))) AND ((user_id = auth.uid()) OR app.can_manage_chat_channel(channel_id))));


--
-- Name: chat_channels; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.chat_channels ENABLE ROW LEVEL SECURITY;

--
-- Name: chat_channels chat_channels_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY chat_channels_insert ON public.chat_channels FOR INSERT TO authenticated WITH CHECK ((app.is_member() AND (created_by = auth.uid()) AND (org_id = app.active_org_id()) AND app.is_org_member(org_id) AND (((kind = ANY (ARRAY['dm'::text, 'group_dm'::text])) AND (team_id IS NULL)) OR ((kind = ANY (ARRAY['standard'::text, 'private'::text])) AND (team_id IS NOT NULL) AND (app.chat_team_role(team_id) IS NOT NULL) AND (EXISTS ( SELECT 1
   FROM public.chat_teams t
  WHERE ((t.id = chat_channels.team_id) AND (t.org_id = chat_channels.org_id))))))));


--
-- Name: chat_channels chat_channels_org_scope; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY chat_channels_org_scope ON public.chat_channels AS RESTRICTIVE TO authenticated USING ((app.has_role('super_admin'::text) OR ((org_id IS NOT NULL) AND app.is_org_member(org_id)))) WITH CHECK ((app.has_role('super_admin'::text) OR (app.is_member() AND (org_id = app.active_org_id()))));


--
-- Name: chat_channels chat_channels_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY chat_channels_select ON public.chat_channels FOR SELECT TO authenticated USING ((app.can_view_chat_channel(id) OR (created_by = auth.uid())));


--
-- Name: chat_channels chat_channels_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY chat_channels_update ON public.chat_channels FOR UPDATE TO authenticated USING (app.can_manage_chat_channel(id)) WITH CHECK ((app.can_manage_chat_channel(id) AND app.is_org_member(org_id)));


--
-- Name: chat_mentions; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.chat_mentions ENABLE ROW LEVEL SECURITY;

--
-- Name: chat_mentions chat_mentions_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY chat_mentions_insert ON public.chat_mentions FOR INSERT TO authenticated WITH CHECK ((EXISTS ( SELECT 1
   FROM (public.chat_messages m
     JOIN public.chat_channels c ON ((c.id = m.channel_id)))
  WHERE ((m.id = chat_mentions.message_id) AND (m.sender_id = auth.uid()) AND (m.deleted_at IS NULL) AND (c.org_id = chat_mentions.org_id) AND app.is_org_member(c.org_id)))));


--
-- Name: chat_mentions chat_mentions_org_scope; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY chat_mentions_org_scope ON public.chat_mentions AS RESTRICTIVE TO authenticated USING ((app.has_role('super_admin'::text) OR ((org_id IS NOT NULL) AND app.is_org_member(org_id)))) WITH CHECK ((app.has_role('super_admin'::text) OR (app.is_member() AND (org_id = app.active_org_id()))));


--
-- Name: chat_mentions chat_mentions_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY chat_mentions_select ON public.chat_mentions FOR SELECT TO authenticated USING (app.can_view_chat_message(message_id));


--
-- Name: chat_messages; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.chat_messages ENABLE ROW LEVEL SECURITY;

--
-- Name: chat_messages chat_messages_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY chat_messages_insert ON public.chat_messages FOR INSERT TO authenticated WITH CHECK ((app.can_post_chat_channel(channel_id) AND (sender_id = auth.uid()) AND (deleted_at IS NULL) AND (edited_at IS NULL) AND (reply_count = 0) AND (last_reply_at IS NULL) AND (EXISTS ( SELECT 1
   FROM public.chat_channels c
  WHERE ((c.id = chat_messages.channel_id) AND (c.org_id = chat_messages.org_id)))) AND ((parent_id IS NULL) OR (EXISTS ( SELECT 1
   FROM public.chat_messages p
  WHERE ((p.id = chat_messages.parent_id) AND (p.channel_id = chat_messages.channel_id) AND (p.parent_id IS NULL) AND (p.deleted_at IS NULL)))))));


--
-- Name: chat_messages chat_messages_org_scope; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY chat_messages_org_scope ON public.chat_messages AS RESTRICTIVE TO authenticated USING ((app.has_role('super_admin'::text) OR ((org_id IS NOT NULL) AND app.is_org_member(org_id)))) WITH CHECK ((app.has_role('super_admin'::text) OR (app.is_member() AND (org_id = app.active_org_id()))));


--
-- Name: chat_messages chat_messages_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY chat_messages_select ON public.chat_messages FOR SELECT TO authenticated USING (app.can_view_chat_channel(channel_id));


--
-- Name: chat_messages chat_messages_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY chat_messages_update ON public.chat_messages FOR UPDATE TO authenticated USING ((((sender_id = auth.uid()) AND (deleted_at IS NULL)) OR app.can_manage_chat_channel(channel_id))) WITH CHECK ((((sender_id = auth.uid()) AND (deleted_at IS NULL)) OR app.can_manage_chat_channel(channel_id)));


--
-- Name: chat_pins; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.chat_pins ENABLE ROW LEVEL SECURITY;

--
-- Name: chat_pins chat_pins_delete; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY chat_pins_delete ON public.chat_pins FOR DELETE TO authenticated USING (app.can_view_chat_channel(channel_id));


--
-- Name: chat_pins chat_pins_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY chat_pins_insert ON public.chat_pins FOR INSERT TO authenticated WITH CHECK (((pinned_by = auth.uid()) AND app.can_post_chat_channel(channel_id) AND (EXISTS ( SELECT 1
   FROM (public.chat_messages m
     JOIN public.chat_channels c ON ((c.id = m.channel_id)))
  WHERE ((m.id = chat_pins.message_id) AND (m.channel_id = chat_pins.channel_id) AND (m.deleted_at IS NULL) AND (c.org_id = chat_pins.org_id))))));


--
-- Name: chat_pins chat_pins_org_scope; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY chat_pins_org_scope ON public.chat_pins AS RESTRICTIVE TO authenticated USING ((app.has_role('super_admin'::text) OR ((org_id IS NOT NULL) AND app.is_org_member(org_id)))) WITH CHECK ((app.has_role('super_admin'::text) OR (app.is_member() AND (org_id = app.active_org_id()))));


--
-- Name: chat_pins chat_pins_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY chat_pins_select ON public.chat_pins FOR SELECT TO authenticated USING (app.can_view_chat_channel(channel_id));


--
-- Name: chat_reactions; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.chat_reactions ENABLE ROW LEVEL SECURITY;

--
-- Name: chat_reactions chat_reactions_delete; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY chat_reactions_delete ON public.chat_reactions FOR DELETE TO authenticated USING ((user_id = auth.uid()));


--
-- Name: chat_reactions chat_reactions_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY chat_reactions_insert ON public.chat_reactions FOR INSERT TO authenticated WITH CHECK (((user_id = auth.uid()) AND app.can_view_chat_message(message_id) AND (EXISTS ( SELECT 1
   FROM (public.chat_messages m
     JOIN public.chat_channels c ON ((c.id = m.channel_id)))
  WHERE ((m.id = chat_reactions.message_id) AND (m.deleted_at IS NULL) AND (c.org_id = chat_reactions.org_id))))));


--
-- Name: chat_reactions chat_reactions_org_scope; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY chat_reactions_org_scope ON public.chat_reactions AS RESTRICTIVE TO authenticated USING ((app.has_role('super_admin'::text) OR ((org_id IS NOT NULL) AND app.is_org_member(org_id)))) WITH CHECK ((app.has_role('super_admin'::text) OR (app.is_member() AND (org_id = app.active_org_id()))));


--
-- Name: chat_reactions chat_reactions_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY chat_reactions_select ON public.chat_reactions FOR SELECT TO authenticated USING (app.can_view_chat_message(message_id));


--
-- Name: chat_reports; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.chat_reports ENABLE ROW LEVEL SECURITY;

--
-- Name: chat_reports chat_reports_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY chat_reports_insert ON public.chat_reports FOR INSERT TO authenticated WITH CHECK ((app.is_member() AND (org_id = app.active_org_id()) AND (reporter_id = auth.uid()) AND (status = 'open'::text) AND (actioned_by IS NULL) AND (actioned_at IS NULL) AND (EXISTS ( SELECT 1
   FROM public.chat_messages m
  WHERE ((m.id = chat_reports.message_id) AND app.can_view_chat_channel(m.channel_id))))));


--
-- Name: chat_reports chat_reports_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY chat_reports_read ON public.chat_reports FOR SELECT TO authenticated USING ((app.is_org_member(org_id) AND ((reporter_id = auth.uid()) OR app.is_org_office(org_id) OR app.is_org_chair(org_id))));


--
-- Name: chat_reports chat_reports_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY chat_reports_update ON public.chat_reports FOR UPDATE TO authenticated USING (((org_id = app.active_org_id()) AND (app.is_org_office(org_id) OR app.is_org_chair(org_id)))) WITH CHECK (((org_id = app.active_org_id()) AND (app.is_org_office(org_id) OR app.is_org_chair(org_id)) AND (status = ANY (ARRAY['open'::text, 'actioned'::text, 'dismissed'::text]))));


--
-- Name: chat_team_members; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.chat_team_members ENABLE ROW LEVEL SECURITY;

--
-- Name: chat_team_members chat_team_members_delete; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY chat_team_members_delete ON public.chat_team_members FOR DELETE TO authenticated USING (((user_id = auth.uid()) OR (app.chat_team_role(team_id) = 'owner'::text)));


--
-- Name: chat_team_members chat_team_members_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY chat_team_members_insert ON public.chat_team_members FOR INSERT TO authenticated WITH CHECK (((EXISTS ( SELECT 1
   FROM public.chat_teams t
  WHERE ((t.id = chat_team_members.team_id) AND (t.org_id = chat_team_members.org_id)))) AND ((app.chat_team_role(team_id) = 'owner'::text) OR ((user_id = auth.uid()) AND (role = 'owner'::text) AND (EXISTS ( SELECT 1
   FROM public.chat_teams t
  WHERE ((t.id = chat_team_members.team_id) AND (t.created_by = auth.uid()))))))));


--
-- Name: chat_team_members chat_team_members_org_scope; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY chat_team_members_org_scope ON public.chat_team_members AS RESTRICTIVE TO authenticated USING ((app.has_role('super_admin'::text) OR ((org_id IS NOT NULL) AND app.is_org_member(org_id)))) WITH CHECK ((app.has_role('super_admin'::text) OR (app.is_member() AND (org_id = app.active_org_id()))));


--
-- Name: chat_team_members chat_team_members_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY chat_team_members_select ON public.chat_team_members FOR SELECT TO authenticated USING ((app.can_view_chat_team(team_id) OR (user_id = auth.uid())));


--
-- Name: chat_team_members chat_team_members_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY chat_team_members_update ON public.chat_team_members FOR UPDATE TO authenticated USING ((app.chat_team_role(team_id) = 'owner'::text)) WITH CHECK (((app.chat_team_role(team_id) = 'owner'::text) AND (role = ANY (ARRAY['owner'::text, 'member'::text]))));


--
-- Name: chat_teams; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.chat_teams ENABLE ROW LEVEL SECURITY;

--
-- Name: chat_teams chat_teams_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY chat_teams_insert ON public.chat_teams FOR INSERT TO authenticated WITH CHECK ((app.is_member() AND (created_by = auth.uid()) AND (org_id = app.active_org_id()) AND app.is_org_member(org_id) AND (archived_at IS NULL)));


--
-- Name: chat_teams chat_teams_org_scope; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY chat_teams_org_scope ON public.chat_teams AS RESTRICTIVE TO authenticated USING ((app.has_role('super_admin'::text) OR ((org_id IS NOT NULL) AND app.is_org_member(org_id)))) WITH CHECK ((app.has_role('super_admin'::text) OR (app.is_member() AND (org_id = app.active_org_id()))));


--
-- Name: chat_teams chat_teams_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY chat_teams_select ON public.chat_teams FOR SELECT TO authenticated USING ((app.can_view_chat_team(id) OR (created_by = auth.uid())));


--
-- Name: chat_teams chat_teams_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY chat_teams_update ON public.chat_teams FOR UPDATE TO authenticated USING (((app.chat_team_role(id) = 'owner'::text) OR app.has_role('super_admin'::text))) WITH CHECK (((app.chat_team_role(id) = 'owner'::text) OR app.has_role('super_admin'::text)));


--
-- Name: claim_approvals; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.claim_approvals ENABLE ROW LEVEL SECURITY;

--
-- Name: claim_approvals claim_approvals_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY claim_approvals_insert ON public.claim_approvals FOR INSERT TO authenticated WITH CHECK ((app.is_member() AND (approver_id = auth.uid()) AND (EXISTS ( SELECT 1
   FROM public.claims c
  WHERE ((c.id = claim_approvals.claim_id) AND (c.claimant_id <> auth.uid()) AND (c.stage = claim_approvals.stage) AND (c.status = ANY (ARRAY['submitted'::public.claim_status, 'under_review'::public.claim_status])) AND
        CASE c.route
            WHEN 'office'::text THEN (app.has_role('super_admin'::text) OR app.is_org_office(c.org_id) OR app.is_org_chair(c.org_id))
            WHEN 'guide'::text THEN ((c.stage = 1) AND (app.is_primary_guide_of(c.claimant_id) OR (app.is_project_staff_member(c.claimant_id) AND app.is_project_lead_of(auth.uid(), c.claimant_id)) OR app.has_role('super_admin'::text)))
            WHEN 'guide_chair'::text THEN (((c.stage = 1) AND (app.is_primary_guide_of(c.claimant_id) OR app.has_role('super_admin'::text))) OR ((c.stage = 2) AND (app.is_org_chair(c.org_id) OR app.has_role('super_admin'::text))))
            ELSE false
        END)))));


--
-- Name: POLICY claim_approvals_insert ON claim_approvals; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON POLICY claim_approvals_insert ON public.claim_approvals IS 'Each route names its decider; office/chair authority is the live seat in the claim org (0055).';


--
-- Name: claim_approvals claim_approvals_org_scope; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY claim_approvals_org_scope ON public.claim_approvals AS RESTRICTIVE TO authenticated USING ((app.has_role('super_admin'::text) OR ((org_id IS NOT NULL) AND app.is_org_member(org_id)))) WITH CHECK ((app.has_role('super_admin'::text) OR (app.is_member() AND (org_id = app.active_org_id()))));


--
-- Name: claim_approvals claim_approvals_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY claim_approvals_read ON public.claim_approvals FOR SELECT TO authenticated USING ((EXISTS ( SELECT 1
   FROM public.claims c
  WHERE ((c.id = claim_approvals.claim_id) AND app.is_org_member(c.org_id) AND ((c.claimant_id = auth.uid()) OR (c.raised_by = auth.uid()) OR app.is_advisor_of(c.claimant_id) OR app.is_org_office(c.org_id) OR app.is_org_chair(c.org_id) OR app.has_role('super_admin'::text))))));


--
-- Name: POLICY claim_approvals_read ON claim_approvals; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON POLICY claim_approvals_read ON public.claim_approvals IS 'The claimant, raiser, guide, or the live office/chair seat in the claim org may read the decision trail (0067).';


--
-- Name: claim_approvals claim_approvals_read_co_advisor; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY claim_approvals_read_co_advisor ON public.claim_approvals FOR SELECT TO authenticated USING ((EXISTS ( SELECT 1
   FROM public.claims c
  WHERE ((c.id = claim_approvals.claim_id) AND (app.is_advisor_viewer_of(c.claimant_id) OR (app.is_project_staff_member(c.claimant_id) AND app.is_project_lead_of(auth.uid(), c.claimant_id)))))));


--
-- Name: claim_approvals claim_approvals_window_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY claim_approvals_window_insert ON public.claim_approvals AS RESTRICTIVE FOR INSERT TO authenticated WITH CHECK ((EXISTS ( SELECT 1
   FROM public.claims c
  WHERE ((c.id = claim_approvals.claim_id) AND (NOT app.is_frozen('claims'::text, c.claimant_id))))));


--
-- Name: claim_cycles; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.claim_cycles ENABLE ROW LEVEL SECURITY;

--
-- Name: claim_cycles claim_cycles_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY claim_cycles_insert ON public.claim_cycles FOR INSERT TO authenticated WITH CHECK ((app.is_member() AND (org_id = app.active_org_id()) AND (app.is_org_office(org_id) OR app.is_org_chair(org_id)) AND (created_by = auth.uid())));


--
-- Name: claim_cycles claim_cycles_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY claim_cycles_read ON public.claim_cycles FOR SELECT TO authenticated USING ((app.can_access_portal() AND app.is_org_member(org_id)));


--
-- Name: claim_cycles claim_cycles_super_admin_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY claim_cycles_super_admin_insert ON public.claim_cycles FOR INSERT TO authenticated WITH CHECK ((app.has_role('super_admin'::text) AND (created_by = auth.uid())));


--
-- Name: claim_cycles claim_cycles_super_admin_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY claim_cycles_super_admin_update ON public.claim_cycles FOR UPDATE TO authenticated USING (app.has_role('super_admin'::text)) WITH CHECK (app.has_role('super_admin'::text));


--
-- Name: claim_cycles claim_cycles_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY claim_cycles_update ON public.claim_cycles FOR UPDATE TO authenticated USING ((app.is_member() AND (org_id = app.active_org_id()) AND (app.is_org_office(org_id) OR app.is_org_chair(org_id)))) WITH CHECK ((app.is_member() AND (org_id = app.active_org_id()) AND (app.is_org_office(org_id) OR app.is_org_chair(org_id))));


--
-- Name: claim_items; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.claim_items ENABLE ROW LEVEL SECURITY;

--
-- Name: claim_items claim_items_delete; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY claim_items_delete ON public.claim_items FOR DELETE TO authenticated USING ((app.is_member() AND (EXISTS ( SELECT 1
   FROM public.claims c
  WHERE ((c.id = claim_items.claim_id) AND (c.status = ANY (ARRAY['draft'::public.claim_status, 'submitted'::public.claim_status])) AND ((c.claimant_id = auth.uid()) OR (c.raised_by = auth.uid())) AND app.is_org_member(c.org_id))))));


--
-- Name: claim_items claim_items_freeze_delete; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY claim_items_freeze_delete ON public.claim_items AS RESTRICTIVE FOR DELETE TO authenticated USING ((EXISTS ( SELECT 1
   FROM public.claims c
  WHERE ((c.id = claim_items.claim_id) AND (NOT app.is_frozen('claims'::text, c.claimant_id))))));


--
-- Name: claim_items claim_items_freeze_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY claim_items_freeze_insert ON public.claim_items AS RESTRICTIVE FOR INSERT TO authenticated WITH CHECK ((EXISTS ( SELECT 1
   FROM public.claims c
  WHERE ((c.id = claim_items.claim_id) AND (NOT app.is_frozen('claims'::text, c.claimant_id))))));


--
-- Name: claim_items claim_items_freeze_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY claim_items_freeze_update ON public.claim_items AS RESTRICTIVE FOR UPDATE TO authenticated USING ((EXISTS ( SELECT 1
   FROM public.claims c
  WHERE ((c.id = claim_items.claim_id) AND (NOT app.is_frozen('claims'::text, c.claimant_id)))))) WITH CHECK ((EXISTS ( SELECT 1
   FROM public.claims c
  WHERE ((c.id = claim_items.claim_id) AND (NOT app.is_frozen('claims'::text, c.claimant_id))))));


--
-- Name: claim_items claim_items_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY claim_items_select ON public.claim_items FOR SELECT TO authenticated USING ((app.can_access_portal() AND (EXISTS ( SELECT 1
   FROM public.claims c
  WHERE ((c.id = claim_items.claim_id) AND (app.has_role('super_admin'::text) OR (app.is_org_member(c.org_id) AND ((c.claimant_id = auth.uid()) OR (c.raised_by = auth.uid()) OR app.is_advisor_of(c.claimant_id) OR app.is_org_office(c.org_id) OR app.is_org_chair(c.org_id)))))))));


--
-- Name: claim_items claim_items_select_co_advisor; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY claim_items_select_co_advisor ON public.claim_items FOR SELECT TO authenticated USING ((EXISTS ( SELECT 1
   FROM public.claims c
  WHERE ((c.id = claim_items.claim_id) AND (app.is_advisor_viewer_of(c.claimant_id) OR (app.is_project_staff_member(c.claimant_id) AND app.is_project_lead_of(auth.uid(), c.claimant_id)))))));


--
-- Name: claim_items claim_items_write; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY claim_items_write ON public.claim_items FOR INSERT TO authenticated WITH CHECK ((app.is_member() AND (EXISTS ( SELECT 1
   FROM public.claims c
  WHERE ((c.id = claim_items.claim_id) AND (c.status = ANY (ARRAY['draft'::public.claim_status, 'submitted'::public.claim_status])) AND ((c.claimant_id = auth.uid()) OR (c.raised_by = auth.uid())) AND app.is_org_member(c.org_id))))));


--
-- Name: claims; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.claims ENABLE ROW LEVEL SECURITY;

--
-- Name: claims claims_delete_own_draft; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY claims_delete_own_draft ON public.claims FOR DELETE TO authenticated USING ((app.is_member() AND app.is_org_member(org_id) AND ((claimant_id = auth.uid()) OR (raised_by = auth.uid())) AND (status = 'draft'::public.claim_status)));


--
-- Name: claims claims_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY claims_insert ON public.claims FOR INSERT TO authenticated WITH CHECK ((app.is_member() AND (org_id = app.active_org_id()) AND (status = ANY (ARRAY['draft'::public.claim_status, 'submitted'::public.claim_status])) AND (raised_by = auth.uid()) AND (on_behalf_of = claimant_id) AND (((claimant_id = auth.uid()) AND app.has_any(ARRAY['phd'::text, 'iphd'::text, 'joint_phd'::text, 'mtech'::text, 'mtech_coursework'::text, 'postdoc'::text, 'project_staff'::text, 'prof'::text])) OR ((claimant_id <> auth.uid()) AND (app.has_role('super_admin'::text) OR app.is_org_office(org_id) OR app.is_org_chair(org_id))))));


--
-- Name: claims claims_platform_break_glass; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY claims_platform_break_glass ON public.claims AS RESTRICTIVE TO authenticated USING (((NOT app.has_role('super_admin'::text)) OR app.platform_break_glass_active())) WITH CHECK (((NOT app.has_role('super_admin'::text)) OR app.platform_break_glass_active()));


--
-- Name: claims claims_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY claims_select ON public.claims FOR SELECT TO authenticated USING ((app.can_access_portal() AND (app.has_role('super_admin'::text) OR ((org_id IS NOT NULL) AND app.is_org_member(org_id) AND ((claimant_id = auth.uid()) OR (raised_by = auth.uid()) OR app.is_advisor_of(claimant_id) OR app.is_org_office(org_id) OR app.is_org_chair(org_id))))));


--
-- Name: claims claims_select_co_advisor; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY claims_select_co_advisor ON public.claims FOR SELECT TO authenticated USING (app.is_advisor_viewer_of(claimant_id));


--
-- Name: claims claims_select_project_lead; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY claims_select_project_lead ON public.claims FOR SELECT TO authenticated USING ((app.is_project_staff_member(claimant_id) AND app.is_project_lead_of(auth.uid(), claimant_id)));


--
-- Name: claims claims_stage_one_relationship_only; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY claims_stage_one_relationship_only ON public.claims AS RESTRICTIVE FOR UPDATE TO authenticated USING ((NOT ((route = ANY (ARRAY['guide'::text, 'guide_chair'::text])) AND (stage = 1) AND (status = ANY (ARRAY['submitted'::public.claim_status, 'under_review'::public.claim_status])) AND (claimant_id <> auth.uid()) AND (NOT (app.is_primary_guide_of(claimant_id) OR (app.is_project_staff_member(claimant_id) AND app.is_project_lead_of(auth.uid(), claimant_id)) OR app.has_role('super_admin'::text))) AND (NOT app.claim_awaiting_correction(id))))) WITH CHECK (true);


--
-- Name: claims claims_update_decision; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY claims_update_decision ON public.claims FOR UPDATE TO authenticated USING ((app.is_member() AND app.is_org_member(org_id) AND (app.has_role('super_admin'::text) OR app.is_org_office(org_id) OR app.is_org_chair(org_id)) AND (claimant_id <> auth.uid()))) WITH CHECK ((app.is_member() AND app.is_org_member(org_id) AND (app.has_role('super_admin'::text) OR app.is_org_office(org_id) OR app.is_org_chair(org_id)) AND (claimant_id <> auth.uid()) AND (status = ANY (ARRAY['submitted'::public.claim_status, 'under_review'::public.claim_status, 'approved'::public.claim_status, 'rejected'::public.claim_status, 'cancelled'::public.claim_status]))));


--
-- Name: claims claims_update_guide; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY claims_update_guide ON public.claims FOR UPDATE TO authenticated USING ((app.is_member() AND app.is_org_member(org_id) AND (claimant_id <> auth.uid()) AND (route = ANY (ARRAY['guide'::text, 'guide_chair'::text])) AND (stage = 1) AND (status = 'submitted'::public.claim_status) AND (app.is_advisor_of(claimant_id) OR app.has_role('super_admin'::text)))) WITH CHECK ((app.is_member() AND app.is_org_member(org_id) AND (claimant_id <> auth.uid()) AND (app.is_advisor_of(claimant_id) OR app.has_role('super_admin'::text)) AND (status = ANY (ARRAY['submitted'::public.claim_status, 'under_review'::public.claim_status, 'approved'::public.claim_status, 'rejected'::public.claim_status]))));


--
-- Name: claims claims_update_own; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY claims_update_own ON public.claims FOR UPDATE TO authenticated USING ((app.is_member() AND app.is_org_member(org_id) AND ((claimant_id = auth.uid()) OR (raised_by = auth.uid())) AND (status = ANY (ARRAY['draft'::public.claim_status, 'submitted'::public.claim_status])))) WITH CHECK ((app.is_member() AND app.is_org_member(org_id) AND ((claimant_id = auth.uid()) OR (raised_by = auth.uid())) AND (status = ANY (ARRAY['draft'::public.claim_status, 'submitted'::public.claim_status, 'cancelled'::public.claim_status]))));


--
-- Name: claims claims_update_project_lead; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY claims_update_project_lead ON public.claims FOR UPDATE TO authenticated USING ((app.is_member() AND (claimant_id <> auth.uid()) AND (route = 'guide'::text) AND (stage = 1) AND (status = ANY (ARRAY['submitted'::public.claim_status, 'under_review'::public.claim_status])) AND app.is_project_staff_member(claimant_id) AND app.is_project_lead_of(auth.uid(), claimant_id))) WITH CHECK ((app.is_member() AND (claimant_id <> auth.uid()) AND app.is_project_lead_of(auth.uid(), claimant_id) AND (status = ANY (ARRAY['submitted'::public.claim_status, 'under_review'::public.claim_status, 'approved'::public.claim_status, 'rejected'::public.claim_status]))));


--
-- Name: claims claims_window_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY claims_window_insert ON public.claims AS RESTRICTIVE FOR INSERT TO authenticated WITH CHECK (((NOT app.is_frozen('claims'::text, claimant_id)) AND ((kind <> 'contingency'::text) OR app.claim_window_open(claimant_id))));


--
-- Name: claims claims_window_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY claims_window_update ON public.claims AS RESTRICTIVE FOR UPDATE TO authenticated USING ((NOT app.is_frozen('claims'::text, claimant_id))) WITH CHECK ((NOT app.is_frozen('claims'::text, claimant_id)));


--
-- Name: scholar_committee_members committee_members_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY committee_members_read ON public.scholar_committee_members FOR SELECT TO authenticated USING (app.can_view_committee(committee_id));


--
-- Name: scholar_committee_members committee_members_write; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY committee_members_write ON public.scholar_committee_members TO authenticated USING ((app.has_role('super_admin'::text) OR app.is_org_office(org_id) OR app.is_org_chair(org_id) OR (EXISTS ( SELECT 1
   FROM public.scholar_committees c
  WHERE ((c.id = scholar_committee_members.committee_id) AND app.is_advisor_of(c.scholar_id)))))) WITH CHECK ((app.has_role('super_admin'::text) OR app.is_org_office(org_id) OR app.is_org_chair(org_id) OR (EXISTS ( SELECT 1
   FROM public.scholar_committees c
  WHERE ((c.id = scholar_committee_members.committee_id) AND app.is_advisor_of(c.scholar_id))))));


--
-- Name: scholar_committees committees_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY committees_read ON public.scholar_committees FOR SELECT TO authenticated USING (app.can_view_committee(id));


--
-- Name: scholar_committees committees_read_co_advisor; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY committees_read_co_advisor ON public.scholar_committees FOR SELECT TO authenticated USING (app.is_advisor_viewer_of(scholar_id));


--
-- Name: scholar_committees committees_write; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY committees_write ON public.scholar_committees TO authenticated USING ((app.has_role('super_admin'::text) OR app.is_org_office(org_id) OR app.is_org_chair(org_id) OR app.is_advisor_of(scholar_id))) WITH CHECK ((app.has_role('super_admin'::text) OR app.is_org_office(org_id) OR app.is_org_chair(org_id) OR app.is_advisor_of(scholar_id)));


--
-- Name: compute_jobs; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.compute_jobs ENABLE ROW LEVEL SECURITY;

--
-- Name: compute_jobs compute_jobs_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY compute_jobs_insert ON public.compute_jobs FOR INSERT TO authenticated WITH CHECK ((app.is_member() AND (submitted_by = auth.uid()) AND (status = 'queued'::text) AND (org_id = app.active_org_id()) AND ((resource_id IS NULL) OR (EXISTS ( SELECT 1
   FROM public.resources r
  WHERE ((r.id = compute_jobs.resource_id) AND (r.org_id = compute_jobs.org_id)))))));


--
-- Name: compute_jobs compute_jobs_org_scope; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY compute_jobs_org_scope ON public.compute_jobs AS RESTRICTIVE TO authenticated USING ((app.has_role('super_admin'::text) OR ((org_id IS NOT NULL) AND app.is_org_member(org_id)))) WITH CHECK ((app.has_role('super_admin'::text) OR (app.is_member() AND (org_id = app.active_org_id()))));


--
-- Name: compute_jobs compute_jobs_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY compute_jobs_select ON public.compute_jobs FOR SELECT TO authenticated USING ((app.can_access_portal() AND ((submitted_by = auth.uid()) OR app.is_advisor_of(submitted_by) OR app.is_org_office(org_id) OR app.is_org_chair(org_id) OR app.has_role('resources_manager'::text) OR app.has_role('super_admin'::text))));


--
-- Name: compute_jobs compute_jobs_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY compute_jobs_update ON public.compute_jobs FOR UPDATE TO authenticated USING ((app.is_member() AND app.is_org_member(org_id) AND (((submitted_by = auth.uid()) AND (status = ANY (ARRAY['queued'::text, 'scheduled'::text]))) OR app.has_role('resources_manager'::text) OR app.has_role('super_admin'::text)))) WITH CHECK ((app.is_member() AND (org_id = app.active_org_id()) AND (((submitted_by = auth.uid()) AND (status = 'cancelled'::text)) OR app.has_role('resources_manager'::text) OR app.has_role('super_admin'::text))));


--
-- Name: conference_approvals; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.conference_approvals ENABLE ROW LEVEL SECURITY;

--
-- Name: conference_approvals conference_approvals_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY conference_approvals_insert ON public.conference_approvals FOR INSERT TO authenticated WITH CHECK ((app.is_member() AND (approver_id = auth.uid()) AND app.can_approve_conference(request_id) AND (EXISTS ( SELECT 1
   FROM public.conference_requests cr
  WHERE ((cr.id = conference_approvals.request_id) AND (cr.org_id = conference_approvals.org_id))))));


--
-- Name: conference_approvals conference_approvals_org_scope; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY conference_approvals_org_scope ON public.conference_approvals AS RESTRICTIVE TO authenticated USING ((app.has_role('super_admin'::text) OR ((org_id IS NOT NULL) AND app.is_org_member(org_id)))) WITH CHECK ((app.has_role('super_admin'::text) OR (app.is_member() AND (org_id = app.active_org_id()))));


--
-- Name: conference_approvals conference_approvals_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY conference_approvals_select ON public.conference_approvals FOR SELECT TO authenticated USING (app.can_view_conference(request_id));


--
-- Name: conference_budget_lines; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.conference_budget_lines ENABLE ROW LEVEL SECURITY;

--
-- Name: conference_budget_lines conference_budget_lines_org_scope; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY conference_budget_lines_org_scope ON public.conference_budget_lines AS RESTRICTIVE TO authenticated USING ((app.has_role('super_admin'::text) OR ((org_id IS NOT NULL) AND app.is_org_member(org_id)))) WITH CHECK ((app.has_role('super_admin'::text) OR (app.is_member() AND (org_id = app.active_org_id()))));


--
-- Name: conference_budget_lines conference_budget_lines_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY conference_budget_lines_select ON public.conference_budget_lines FOR SELECT TO authenticated USING (app.can_view_conference(request_id));


--
-- Name: conference_budget_lines conference_budget_lines_write; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY conference_budget_lines_write ON public.conference_budget_lines TO authenticated USING ((app.is_member() AND (app.has_role('super_admin'::text) OR app.is_org_chair(org_id) OR (EXISTS ( SELECT 1
   FROM public.conference_requests cr
  WHERE ((cr.id = conference_budget_lines.request_id) AND (cr.applicant_id = auth.uid()))))))) WITH CHECK ((app.is_member() AND (app.has_role('super_admin'::text) OR app.is_org_chair(org_id) OR (EXISTS ( SELECT 1
   FROM public.conference_requests cr
  WHERE ((cr.id = conference_budget_lines.request_id) AND (cr.applicant_id = auth.uid())))))));


--
-- Name: conference_requests; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.conference_requests ENABLE ROW LEVEL SECURITY;

--
-- Name: conference_requests conference_requests_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY conference_requests_insert ON public.conference_requests FOR INSERT TO authenticated WITH CHECK ((app.is_member() AND (applicant_id = auth.uid()) AND (status = 'draft'::text)));


--
-- Name: conference_requests conference_requests_org_scope; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY conference_requests_org_scope ON public.conference_requests AS RESTRICTIVE TO authenticated USING ((app.has_role('super_admin'::text) OR ((org_id IS NOT NULL) AND app.is_org_member(org_id)))) WITH CHECK ((app.has_role('super_admin'::text) OR (app.is_member() AND (org_id = app.active_org_id()))));


--
-- Name: conference_requests conference_requests_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY conference_requests_select ON public.conference_requests FOR SELECT TO authenticated USING (((applicant_id = auth.uid()) OR app.can_view_conference(id)));


--
-- Name: conference_requests conference_requests_update_decision; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY conference_requests_update_decision ON public.conference_requests FOR UPDATE TO authenticated USING ((app.is_member() AND (app.has_role('super_admin'::text) OR app.is_org_chair(org_id)) AND (applicant_id <> auth.uid()))) WITH CHECK ((app.is_member() AND (app.has_role('super_admin'::text) OR app.is_org_chair(org_id)) AND (applicant_id <> auth.uid())));


--
-- Name: conference_requests conference_requests_update_own; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY conference_requests_update_own ON public.conference_requests FOR UPDATE TO authenticated USING ((app.is_member() AND (applicant_id = auth.uid()) AND (status = ANY (ARRAY['draft'::text, 'returned'::text])))) WITH CHECK ((app.is_member() AND (applicant_id = auth.uid()) AND (status = ANY (ARRAY['draft'::text, 'returned'::text, 'submitted'::text, 'withdrawn'::text])) AND ((status <> 'submitted'::text) OR (current_stage = 1))));


--
-- Name: consent_records; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.consent_records ENABLE ROW LEVEL SECURITY;

--
-- Name: consent_records consent_records_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY consent_records_insert ON public.consent_records FOR INSERT TO authenticated WITH CHECK ((app.is_member() AND (user_id = auth.uid())));


--
-- Name: consent_records consent_records_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY consent_records_select ON public.consent_records FOR SELECT TO authenticated USING ((app.can_access_portal() AND ((user_id = auth.uid()) OR app.has_role('super_admin'::text) OR (app.is_org_member(app.user_org_id(user_id)) AND app.is_org_chair(app.user_org_id(user_id))))));


--
-- Name: digest_preferences; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.digest_preferences ENABLE ROW LEVEL SECURITY;

--
-- Name: digest_preferences digest_preferences_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY digest_preferences_insert ON public.digest_preferences FOR INSERT TO authenticated WITH CHECK ((app.is_member() AND (user_id = auth.uid())));


--
-- Name: digest_preferences digest_preferences_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY digest_preferences_select ON public.digest_preferences FOR SELECT TO authenticated USING ((app.can_access_portal() AND (user_id = auth.uid())));


--
-- Name: digest_preferences digest_preferences_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY digest_preferences_update ON public.digest_preferences FOR UPDATE TO authenticated USING ((app.is_member() AND (user_id = auth.uid()))) WITH CHECK ((app.is_member() AND (user_id = auth.uid())));


--
-- Name: digests; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.digests ENABLE ROW LEVEL SECURITY;

--
-- Name: digests digests_org_scope; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY digests_org_scope ON public.digests AS RESTRICTIVE TO authenticated USING ((app.has_role('super_admin'::text) OR ((org_id IS NOT NULL) AND app.is_org_member(org_id)))) WITH CHECK ((app.has_role('super_admin'::text) OR (app.is_member() AND (org_id = app.active_org_id()))));


--
-- Name: digests digests_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY digests_select ON public.digests FOR SELECT TO authenticated USING ((app.can_access_portal() AND (app.has_role('super_admin'::text) OR app.is_org_office(org_id) OR app.is_org_chair(org_id))));


--
-- Name: email_action_tokens; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.email_action_tokens ENABLE ROW LEVEL SECURITY;

--
-- Name: email_action_tokens email_action_tokens_org_scope; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY email_action_tokens_org_scope ON public.email_action_tokens AS RESTRICTIVE TO authenticated USING ((app.has_role('super_admin'::text) OR ((org_id IS NOT NULL) AND app.is_org_member(org_id)))) WITH CHECK ((app.has_role('super_admin'::text) OR (app.is_member() AND (org_id = app.active_org_id()))));


--
-- Name: email_action_tokens email_action_tokens_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY email_action_tokens_select ON public.email_action_tokens FOR SELECT TO authenticated USING ((app.can_access_portal() AND ((approver_id = auth.uid()) OR app.has_role('super_admin'::text) OR app.is_org_chair(org_id))));


--
-- Name: email_attachments; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.email_attachments ENABLE ROW LEVEL SECURITY;

--
-- Name: email_attachments email_attachments_org_scope; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY email_attachments_org_scope ON public.email_attachments AS RESTRICTIVE TO authenticated USING ((app.has_role('super_admin'::text) OR ((org_id IS NOT NULL) AND app.is_org_member(org_id)))) WITH CHECK ((app.has_role('super_admin'::text) OR (app.is_member() AND (org_id = app.active_org_id()))));


--
-- Name: email_attachments email_attachments_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY email_attachments_select ON public.email_attachments FOR SELECT TO authenticated USING (app.can_view_email(message_id));


--
-- Name: email_events; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.email_events ENABLE ROW LEVEL SECURITY;

--
-- Name: email_messages; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.email_messages ENABLE ROW LEVEL SECURITY;

--
-- Name: email_messages email_messages_org_scope; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY email_messages_org_scope ON public.email_messages AS RESTRICTIVE TO authenticated USING ((app.has_role('super_admin'::text) OR ((org_id IS NOT NULL) AND app.is_org_member(org_id)))) WITH CHECK ((app.has_role('super_admin'::text) OR (app.is_member() AND (org_id = app.active_org_id()))));


--
-- Name: email_messages email_messages_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY email_messages_select ON public.email_messages FOR SELECT TO authenticated USING (app.can_view_email(id));


--
-- Name: email_outbox; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.email_outbox ENABLE ROW LEVEL SECURITY;

--
-- Name: email_outbox email_outbox_org_scope; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY email_outbox_org_scope ON public.email_outbox AS RESTRICTIVE TO authenticated USING ((app.has_role('super_admin'::text) OR ((org_id IS NOT NULL) AND app.is_org_member(org_id)))) WITH CHECK ((app.has_role('super_admin'::text) OR (app.is_member() AND (org_id = app.active_org_id()))));


--
-- Name: email_outbox email_outbox_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY email_outbox_select ON public.email_outbox FOR SELECT TO authenticated USING ((app.can_access_portal() AND (app.has_role('super_admin'::text) OR app.is_org_office(org_id) OR app.is_org_chair(org_id))));


--
-- Name: email_suppressions; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.email_suppressions ENABLE ROW LEVEL SECURITY;

--
-- Name: email_suppressions email_suppressions_org_scope; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY email_suppressions_org_scope ON public.email_suppressions AS RESTRICTIVE TO authenticated USING ((app.has_role('super_admin'::text) OR (org_id IS NULL) OR app.is_org_member(org_id))) WITH CHECK ((app.has_role('super_admin'::text) OR (app.is_member() AND ((org_id IS NULL) OR (org_id = app.active_org_id())))));


--
-- Name: email_suppressions email_suppressions_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY email_suppressions_select ON public.email_suppressions FOR SELECT TO authenticated USING ((app.can_access_portal() AND (app.has_role('super_admin'::text) OR app.is_org_office(COALESCE(org_id, app.active_org_id())) OR app.is_org_chair(COALESCE(org_id, app.active_org_id())))));


--
-- Name: email_suppressions email_suppressions_write; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY email_suppressions_write ON public.email_suppressions TO authenticated USING ((app.is_member() AND app.has_role('super_admin'::text))) WITH CHECK ((app.is_member() AND app.has_role('super_admin'::text)));


--
-- Name: email_threads; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.email_threads ENABLE ROW LEVEL SECURITY;

--
-- Name: email_threads email_threads_org_scope; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY email_threads_org_scope ON public.email_threads AS RESTRICTIVE TO authenticated USING ((app.has_role('super_admin'::text) OR ((org_id IS NOT NULL) AND app.is_org_member(org_id)))) WITH CHECK ((app.has_role('super_admin'::text) OR (app.is_member() AND (org_id = app.active_org_id()))));


--
-- Name: email_threads email_threads_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY email_threads_select ON public.email_threads FOR SELECT TO authenticated USING ((app.can_access_portal() AND (app.has_role('super_admin'::text) OR app.is_org_office(org_id) OR app.is_org_chair(org_id))));


--
-- Name: email_triage; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.email_triage ENABLE ROW LEVEL SECURITY;

--
-- Name: email_triage email_triage_org_scope; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY email_triage_org_scope ON public.email_triage AS RESTRICTIVE TO authenticated USING ((app.has_role('super_admin'::text) OR ((org_id IS NOT NULL) AND app.is_org_member(org_id)))) WITH CHECK ((app.has_role('super_admin'::text) OR (app.is_member() AND (org_id = app.active_org_id()))));


--
-- Name: email_triage email_triage_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY email_triage_select ON public.email_triage FOR SELECT TO authenticated USING ((app.can_access_portal() AND (app.has_role('super_admin'::text) OR app.is_org_office(org_id) OR app.is_org_chair(org_id))));


--
-- Name: email_triage email_triage_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY email_triage_update ON public.email_triage FOR UPDATE TO authenticated USING ((app.is_member() AND (app.has_role('super_admin'::text) OR app.is_org_office(org_id) OR app.is_org_chair(org_id)))) WITH CHECK ((app.is_member() AND (app.has_role('super_admin'::text) OR app.is_org_office(org_id) OR app.is_org_chair(org_id))));


--
-- Name: email_unsubscribes; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.email_unsubscribes ENABLE ROW LEVEL SECURITY;

--
-- Name: email_unsubscribes email_unsubscribes_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY email_unsubscribes_select ON public.email_unsubscribes FOR SELECT TO authenticated USING ((app.can_access_portal() AND app.has_any(ARRAY['office'::text, 'chair'::text, 'super_admin'::text])));


--
-- Name: event_occurrences; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.event_occurrences ENABLE ROW LEVEL SECURITY;

--
-- Name: event_occurrences event_occurrences_org_scope; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY event_occurrences_org_scope ON public.event_occurrences AS RESTRICTIVE TO authenticated USING ((app.has_role('super_admin'::text) OR ((org_id IS NOT NULL) AND app.is_org_member(org_id)))) WITH CHECK ((app.has_role('super_admin'::text) OR (app.is_member() AND (org_id = app.active_org_id()))));


--
-- Name: event_occurrences event_occurrences_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY event_occurrences_select ON public.event_occurrences FOR SELECT TO authenticated USING (app.can_view_event(event_id));


--
-- Name: event_occurrences event_occurrences_write; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY event_occurrences_write ON public.event_occurrences TO authenticated USING ((app.is_member() AND app.can_manage_event(event_id))) WITH CHECK ((app.is_member() AND app.can_manage_event(event_id)));


--
-- Name: event_registrations; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.event_registrations ENABLE ROW LEVEL SECURITY;

--
-- Name: event_registrations event_registrations_delete; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY event_registrations_delete ON public.event_registrations FOR DELETE TO authenticated USING ((app.is_member() AND ((user_id = auth.uid()) OR app.can_manage_event(event_id))));


--
-- Name: event_registrations event_registrations_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY event_registrations_insert ON public.event_registrations FOR INSERT TO authenticated WITH CHECK ((app.is_member() AND (user_id = auth.uid()) AND app.can_view_event(event_id)));


--
-- Name: event_registrations event_registrations_org_scope; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY event_registrations_org_scope ON public.event_registrations AS RESTRICTIVE TO authenticated USING ((app.has_role('super_admin'::text) OR ((org_id IS NOT NULL) AND app.is_org_member(org_id)))) WITH CHECK ((app.has_role('super_admin'::text) OR (app.is_member() AND (org_id = app.active_org_id()))));


--
-- Name: event_registrations event_registrations_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY event_registrations_select ON public.event_registrations FOR SELECT TO authenticated USING ((app.can_access_portal() AND ((user_id = auth.uid()) OR app.can_manage_event(event_id))));


--
-- Name: event_registrations event_registrations_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY event_registrations_update ON public.event_registrations FOR UPDATE TO authenticated USING ((app.is_member() AND ((user_id = auth.uid()) OR app.can_manage_event(event_id)))) WITH CHECK ((app.is_member() AND ((user_id = auth.uid()) OR app.can_manage_event(event_id))));


--
-- Name: event_reminders; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.event_reminders ENABLE ROW LEVEL SECURITY;

--
-- Name: event_reminders event_reminders_org_scope; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY event_reminders_org_scope ON public.event_reminders AS RESTRICTIVE TO authenticated USING ((app.has_role('super_admin'::text) OR ((org_id IS NOT NULL) AND app.is_org_member(org_id)))) WITH CHECK ((app.has_role('super_admin'::text) OR (app.is_member() AND (org_id = app.active_org_id()))));


--
-- Name: event_reminders event_reminders_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY event_reminders_select ON public.event_reminders FOR SELECT TO authenticated USING (app.can_view_event(event_id));


--
-- Name: event_reminders event_reminders_write; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY event_reminders_write ON public.event_reminders TO authenticated USING ((app.is_member() AND app.can_manage_event(event_id))) WITH CHECK ((app.is_member() AND app.can_manage_event(event_id)));


--
-- Name: event_speakers; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.event_speakers ENABLE ROW LEVEL SECURITY;

--
-- Name: event_speakers event_speakers_org_scope; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY event_speakers_org_scope ON public.event_speakers AS RESTRICTIVE TO authenticated USING ((app.has_role('super_admin'::text) OR ((org_id IS NOT NULL) AND app.is_org_member(org_id)))) WITH CHECK ((app.has_role('super_admin'::text) OR (app.is_member() AND (org_id = app.active_org_id()))));


--
-- Name: event_speakers event_speakers_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY event_speakers_select ON public.event_speakers FOR SELECT TO authenticated USING (app.can_view_event(event_id));


--
-- Name: event_speakers event_speakers_write; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY event_speakers_write ON public.event_speakers TO authenticated USING ((app.is_member() AND app.can_manage_event(event_id))) WITH CHECK ((app.is_member() AND app.can_manage_event(event_id)));


--
-- Name: events; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.events ENABLE ROW LEVEL SECURITY;

--
-- Name: events events_delete; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY events_delete ON public.events FOR DELETE TO authenticated USING ((app.is_member() AND (((created_by = auth.uid()) AND (status = 'draft'::text)) OR app.has_role('super_admin'::text))));


--
-- Name: events events_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY events_insert ON public.events FOR INSERT TO authenticated WITH CHECK ((app.is_member() AND (created_by = auth.uid()) AND (app.has_role('super_admin'::text) OR app.has_role('prof'::text) OR app.is_org_office(org_id) OR app.is_org_chair(org_id)) AND ((status <> 'published'::text) OR (audience <> ALL (ARRAY['all'::text, 'public'::text])) OR app.has_role('super_admin'::text) OR app.is_org_office(org_id) OR app.is_org_chair(org_id))));


--
-- Name: events events_org_scope; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY events_org_scope ON public.events AS RESTRICTIVE TO authenticated USING ((app.has_role('super_admin'::text) OR ((org_id IS NOT NULL) AND app.is_org_member(org_id)))) WITH CHECK ((app.has_role('super_admin'::text) OR (app.is_member() AND (org_id = app.active_org_id()))));


--
-- Name: POLICY events_org_scope ON events; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON POLICY events_org_scope ON public.events IS 'Restrictive tenant boundary: an event is readable only inside its org. Additive permissive policies still decide what a member may do.';


--
-- Name: events events_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY events_select ON public.events FOR SELECT TO authenticated USING (((created_by = auth.uid()) OR app.can_view_event(id)));


--
-- Name: events events_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY events_update ON public.events FOR UPDATE TO authenticated USING ((app.is_member() AND ((created_by = auth.uid()) OR app.has_role('super_admin'::text) OR app.is_org_office(org_id) OR app.is_org_chair(org_id)))) WITH CHECK ((app.is_member() AND app.can_manage_event(id) AND ((status <> 'published'::text) OR (audience <> ALL (ARRAY['all'::text, 'public'::text])) OR app.has_role('super_admin'::text) OR app.is_org_office(org_id) OR app.is_org_chair(org_id))));


--
-- Name: feature_flags; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.feature_flags ENABLE ROW LEVEL SECURITY;

--
-- Name: feature_flags feature_flags_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY feature_flags_select ON public.feature_flags FOR SELECT TO authenticated USING (app.can_access_portal());


--
-- Name: feature_flags feature_flags_write; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY feature_flags_write ON public.feature_flags TO authenticated USING (app.has_role('super_admin'::text)) WITH CHECK (app.has_role('super_admin'::text));


--
-- Name: freeze_windows; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.freeze_windows ENABLE ROW LEVEL SECURITY;

--
-- Name: freeze_windows freeze_windows_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY freeze_windows_insert ON public.freeze_windows FOR INSERT TO authenticated WITH CHECK ((app.is_member() AND (org_id = app.active_org_id()) AND (app.is_org_office(org_id) OR app.is_org_chair(org_id)) AND (created_by = auth.uid())));


--
-- Name: freeze_windows freeze_windows_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY freeze_windows_read ON public.freeze_windows FOR SELECT TO authenticated USING ((app.can_access_portal() AND app.is_org_member(org_id)));


--
-- Name: freeze_windows freeze_windows_super_admin_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY freeze_windows_super_admin_insert ON public.freeze_windows FOR INSERT TO authenticated WITH CHECK ((app.has_role('super_admin'::text) AND (created_by = auth.uid())));


--
-- Name: freeze_windows freeze_windows_super_admin_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY freeze_windows_super_admin_update ON public.freeze_windows FOR UPDATE TO authenticated USING (app.has_role('super_admin'::text)) WITH CHECK (app.has_role('super_admin'::text));


--
-- Name: freeze_windows freeze_windows_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY freeze_windows_update ON public.freeze_windows FOR UPDATE TO authenticated USING ((app.is_member() AND (org_id = app.active_org_id()) AND (app.is_org_office(org_id) OR app.is_org_chair(org_id)))) WITH CHECK ((app.is_member() AND (org_id = app.active_org_id()) AND (app.is_org_office(org_id) OR app.is_org_chair(org_id))));


--
-- Name: hall_bookings; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.hall_bookings ENABLE ROW LEVEL SECURITY;

--
-- Name: hall_bookings hall_bookings_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY hall_bookings_insert ON public.hall_bookings FOR INSERT TO authenticated WITH CHECK ((app.is_member() AND app.is_org_member(org_id) AND (org_id = app.active_org_id()) AND (requested_by = auth.uid()) AND ((status = 'requested'::text) OR ((status = 'confirmed'::text) AND (decided_by = auth.uid()) AND (app.has_role('super_admin'::text) OR app.is_org_office(org_id) OR app.is_org_chair(org_id))))));


--
-- Name: hall_bookings hall_bookings_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY hall_bookings_read ON public.hall_bookings FOR SELECT TO authenticated USING ((app.can_access_portal() AND (app.has_role('super_admin'::text) OR ((org_id IS NOT NULL) AND app.is_org_member(org_id) AND ((requested_by = auth.uid()) OR app.is_advisor_of(requested_by) OR app.is_org_office(org_id) OR app.is_org_chair(org_id))))));


--
-- Name: hall_bookings hall_bookings_update_advisor; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY hall_bookings_update_advisor ON public.hall_bookings FOR UPDATE TO authenticated USING ((app.is_member() AND app.is_org_member(org_id) AND (status = 'requested'::text) AND (EXISTS ( SELECT 1
   FROM public.advisor_assignments aa
  WHERE ((aa.student_id = hall_bookings.requested_by) AND (aa.advisor_id = auth.uid()) AND (aa.status = 'accepted'::text) AND (aa.effective_to IS NULL)))))) WITH CHECK ((app.is_org_member(org_id) AND (status = ANY (ARRAY['requested'::text, 'confirmed'::text, 'rejected'::text]))));


--
-- Name: hall_bookings hall_bookings_update_meeting; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY hall_bookings_update_meeting ON public.hall_bookings FOR UPDATE TO authenticated USING ((app.is_member() AND app.is_org_member(org_id) AND (EXISTS ( SELECT 1
   FROM public.meetings m
  WHERE ((m.room_booking_id = hall_bookings.id) AND (m.called_by = auth.uid())))))) WITH CHECK ((app.is_org_member(org_id) AND (status = ANY (ARRAY['requested'::text, 'confirmed'::text, 'cancelled'::text]))));


--
-- Name: hall_bookings hall_bookings_update_office; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY hall_bookings_update_office ON public.hall_bookings FOR UPDATE TO authenticated USING ((app.is_member() AND app.is_org_member(org_id) AND (app.is_org_office(org_id) OR app.is_org_chair(org_id)))) WITH CHECK ((app.is_member() AND app.is_org_member(org_id) AND (app.is_org_office(org_id) OR app.is_org_chair(org_id))));


--
-- Name: hall_bookings hall_bookings_update_own; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY hall_bookings_update_own ON public.hall_bookings FOR UPDATE TO authenticated USING ((app.is_member() AND app.is_org_member(org_id) AND (requested_by = auth.uid()) AND (status = ANY (ARRAY['requested'::text, 'confirmed'::text])))) WITH CHECK ((app.is_member() AND app.is_org_member(org_id) AND (requested_by = auth.uid()) AND (status = 'cancelled'::text)));


--
-- Name: internships; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.internships ENABLE ROW LEVEL SECURITY;

--
-- Name: internships internships_delete; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY internships_delete ON public.internships FOR DELETE TO authenticated USING (app.has_role('super_admin'::text));


--
-- Name: internships internships_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY internships_insert ON public.internships FOR INSERT TO authenticated WITH CHECK (((org_id = app.active_org_id()) AND app.is_member() AND (app.has_role('super_admin'::text) OR app.is_org_office(org_id) OR app.is_org_chair(org_id))));


--
-- Name: internships internships_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY internships_select ON public.internships FOR SELECT TO authenticated USING ((app.can_access_portal() AND (app.has_role('super_admin'::text) OR (person_id = auth.uid()) OR (supervisor_id = auth.uid()) OR ((org_id IS NOT NULL) AND app.is_org_member(org_id) AND (app.is_org_office(org_id) OR app.is_org_chair(org_id))))));


--
-- Name: internships internships_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY internships_update ON public.internships FOR UPDATE TO authenticated USING ((app.is_member() AND (app.has_role('super_admin'::text) OR app.is_org_office(org_id) OR app.is_org_chair(org_id)))) WITH CHECK ((app.is_member() AND (app.has_role('super_admin'::text) OR app.is_org_office(org_id) OR app.is_org_chair(org_id))));


--
-- Name: invitations; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.invitations ENABLE ROW LEVEL SECURITY;

--
-- Name: invitations invitations_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY invitations_insert ON public.invitations FOR INSERT TO authenticated WITH CHECK ((app.is_member() AND (invited_by = auth.uid()) AND app.can_invite_role(role_key)));


--
-- Name: invitations invitations_org_scope; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY invitations_org_scope ON public.invitations AS RESTRICTIVE TO authenticated USING ((app.has_role('super_admin'::text) OR ((org_id IS NOT NULL) AND app.is_org_member(org_id)))) WITH CHECK ((app.has_role('super_admin'::text) OR (app.is_member() AND (org_id = app.active_org_id()))));


--
-- Name: invitations invitations_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY invitations_select ON public.invitations FOR SELECT TO authenticated USING ((app.can_access_portal() AND ((invited_by = auth.uid()) OR app.has_role('super_admin'::text) OR app.is_org_office(org_id) OR app.is_org_chair(org_id) OR ((email)::text = app.my_email()))));


--
-- Name: invitations invitations_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY invitations_update ON public.invitations FOR UPDATE TO authenticated USING ((app.is_member() AND app.can_invite_role(role_key) AND ((invited_by = auth.uid()) OR app.has_role('super_admin'::text) OR app.is_org_office(org_id) OR app.is_org_chair(org_id)))) WITH CHECK ((app.is_member() AND app.can_invite_role(role_key) AND ((invited_by = auth.uid()) OR app.has_role('super_admin'::text) OR app.is_org_office(org_id) OR app.is_org_chair(org_id))));


--
-- Name: job_runs; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.job_runs ENABLE ROW LEVEL SECURITY;

--
-- Name: job_runs job_runs_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY job_runs_select ON public.job_runs FOR SELECT TO authenticated USING ((app.can_access_portal() AND app.has_any(ARRAY['chair'::text, 'super_admin'::text])));


--
-- Name: leave_approvals; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.leave_approvals ENABLE ROW LEVEL SECURITY;

--
-- Name: leave_approvals leave_approvals_freeze_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY leave_approvals_freeze_insert ON public.leave_approvals AS RESTRICTIVE FOR INSERT TO authenticated WITH CHECK ((EXISTS ( SELECT 1
   FROM public.leave_requests r
  WHERE ((r.id = leave_approvals.request_id) AND (NOT app.is_frozen('leave'::text, r.applicant_id))))));


--
-- Name: leave_approvals leave_approvals_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY leave_approvals_insert ON public.leave_approvals FOR INSERT TO authenticated WITH CHECK ((app.is_member() AND (approver_id = auth.uid()) AND (EXISTS ( SELECT 1
   FROM public.leave_requests r
  WHERE ((r.id = leave_approvals.request_id) AND app.is_org_member(r.org_id)))) AND (app.can_approve_leave(request_id) OR ((decision = 'return'::public.leave_decision) AND (app.has_role('super_admin'::text) OR app.is_org_office(( SELECT r.org_id
   FROM public.leave_requests r
  WHERE (r.id = leave_approvals.request_id)))) AND (EXISTS ( SELECT 1
   FROM public.leave_requests r
  WHERE ((r.id = leave_approvals.request_id) AND (r.applicant_id <> auth.uid()) AND (r.status = ANY (ARRAY['advisor_review'::public.leave_status, 'chair_review'::public.leave_status, 'approved'::public.leave_status])))))))));


--
-- Name: leave_approvals leave_approvals_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY leave_approvals_select ON public.leave_approvals FOR SELECT TO authenticated USING ((app.can_access_portal() AND ((approver_id = auth.uid()) OR (EXISTS ( SELECT 1
   FROM public.leave_requests r
  WHERE ((r.id = leave_approvals.request_id) AND ((r.applicant_id = auth.uid()) OR (r.raised_by = auth.uid()) OR app.is_advisor_of(r.applicant_id) OR app.is_advisor_delegate_for(r.applicant_id) OR app.is_chair_delegate() OR app.has_role('super_admin'::text) OR app.is_org_office(r.org_id) OR app.is_org_chair(r.org_id))))))));


--
-- Name: leave_approvals leave_approvals_select_co_advisor; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY leave_approvals_select_co_advisor ON public.leave_approvals FOR SELECT TO authenticated USING ((EXISTS ( SELECT 1
   FROM public.leave_requests r
  WHERE ((r.id = leave_approvals.request_id) AND (app.is_advisor_viewer_of(r.applicant_id) OR (app.is_project_staff_member(r.applicant_id) AND app.is_project_lead_of(auth.uid(), r.applicant_id)))))));


--
-- Name: leave_attachments; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.leave_attachments ENABLE ROW LEVEL SECURITY;

--
-- Name: leave_attachments leave_attachments_delete; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY leave_attachments_delete ON public.leave_attachments FOR DELETE TO authenticated USING (((uploaded_by = auth.uid()) AND (EXISTS ( SELECT 1
   FROM public.leave_requests r
  WHERE ((r.id = leave_attachments.request_id) AND (r.applicant_id = auth.uid()) AND (r.status = ANY (ARRAY['draft'::public.leave_status, 'returned'::public.leave_status])) AND app.is_org_member(r.org_id))))));


--
-- Name: leave_attachments leave_attachments_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY leave_attachments_insert ON public.leave_attachments FOR INSERT TO authenticated WITH CHECK ((app.is_member() AND (uploaded_by = auth.uid()) AND (EXISTS ( SELECT 1
   FROM public.leave_requests r
  WHERE ((r.id = leave_attachments.request_id) AND (r.status = ANY (ARRAY['draft'::public.leave_status, 'returned'::public.leave_status])) AND ((r.applicant_id = auth.uid()) OR (r.raised_by = auth.uid())))))));


--
-- Name: leave_attachments leave_attachments_org_scope; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY leave_attachments_org_scope ON public.leave_attachments AS RESTRICTIVE TO authenticated USING ((app.has_role('super_admin'::text) OR ((org_id IS NOT NULL) AND app.is_org_member(org_id)))) WITH CHECK ((app.has_role('super_admin'::text) OR (app.is_member() AND (org_id = app.active_org_id()))));


--
-- Name: leave_attachments leave_attachments_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY leave_attachments_select ON public.leave_attachments FOR SELECT TO authenticated USING ((app.can_access_portal() AND app.can_view_leave(request_id)));


--
-- Name: leave_balances; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.leave_balances ENABLE ROW LEVEL SECURITY;

--
-- Name: leave_balances leave_balances_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY leave_balances_insert ON public.leave_balances FOR INSERT TO authenticated WITH CHECK ((app.is_member() AND app.has_role('super_admin'::text)));


--
-- Name: leave_balances leave_balances_org_scope; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY leave_balances_org_scope ON public.leave_balances AS RESTRICTIVE TO authenticated USING ((app.has_role('super_admin'::text) OR ((org_id IS NOT NULL) AND app.is_org_member(org_id)))) WITH CHECK ((app.has_role('super_admin'::text) OR (app.is_member() AND (org_id = app.active_org_id()))));


--
-- Name: leave_balances leave_balances_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY leave_balances_select ON public.leave_balances FOR SELECT TO authenticated USING ((app.can_access_portal() AND ((user_id = auth.uid()) OR app.is_advisor_of(user_id) OR app.is_advisor_delegate_for(user_id) OR app.has_role('super_admin'::text) OR app.is_org_office(org_id) OR app.is_org_chair(org_id))));


--
-- Name: leave_balances leave_balances_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY leave_balances_update ON public.leave_balances FOR UPDATE TO authenticated USING ((app.is_member() AND app.has_role('super_admin'::text))) WITH CHECK ((app.is_member() AND app.has_role('super_admin'::text)));


--
-- Name: leave_comments; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.leave_comments ENABLE ROW LEVEL SECURITY;

--
-- Name: leave_comments leave_comments_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY leave_comments_insert ON public.leave_comments FOR INSERT TO authenticated WITH CHECK ((app.is_member() AND (author_id = auth.uid()) AND app.can_view_leave(request_id) AND ((visibility = 'participants'::text) OR app.has_role('super_admin'::text) OR app.is_org_office(org_id) OR app.is_org_chair(org_id))));


--
-- Name: leave_comments leave_comments_org_scope; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY leave_comments_org_scope ON public.leave_comments AS RESTRICTIVE TO authenticated USING ((app.has_role('super_admin'::text) OR ((org_id IS NOT NULL) AND app.is_org_member(org_id)))) WITH CHECK ((app.has_role('super_admin'::text) OR (app.is_member() AND (org_id = app.active_org_id()))));


--
-- Name: leave_comments leave_comments_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY leave_comments_select ON public.leave_comments FOR SELECT TO authenticated USING ((app.can_access_portal() AND app.can_view_leave(request_id) AND ((visibility = 'participants'::text) OR app.has_role('super_admin'::text) OR app.is_org_office(org_id) OR app.is_org_chair(org_id))));


--
-- Name: leave_concurrences; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.leave_concurrences ENABLE ROW LEVEL SECURITY;

--
-- Name: leave_concurrences leave_concurrences_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY leave_concurrences_select ON public.leave_concurrences FOR SELECT TO authenticated USING (app.can_view_leave(request_id));


--
-- Name: leave_delegations; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.leave_delegations ENABLE ROW LEVEL SECURITY;

--
-- Name: leave_delegations leave_delegations_org_scope; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY leave_delegations_org_scope ON public.leave_delegations AS RESTRICTIVE TO authenticated USING ((app.has_role('super_admin'::text) OR ((org_id IS NOT NULL) AND app.is_org_member(org_id)))) WITH CHECK ((app.has_role('super_admin'::text) OR (app.is_member() AND (org_id = app.active_org_id()))));


--
-- Name: leave_delegations leave_delegations_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY leave_delegations_select ON public.leave_delegations FOR SELECT TO authenticated USING ((app.can_access_portal() AND ((delegator_id = auth.uid()) OR (delegate_id = auth.uid()) OR app.has_role('super_admin'::text) OR app.is_org_chair(org_id))));


--
-- Name: leave_delegations leave_delegations_write; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY leave_delegations_write ON public.leave_delegations TO authenticated USING ((app.is_member() AND (((delegator_id = auth.uid()) AND (app.has_role('prof'::text) OR app.has_role('super_admin'::text) OR app.is_org_chair(org_id))) OR app.has_role('super_admin'::text) OR app.is_org_chair(org_id)))) WITH CHECK ((app.is_member() AND (((delegator_id = auth.uid()) AND (app.has_role('prof'::text) OR app.has_role('super_admin'::text) OR app.is_org_chair(org_id))) OR app.has_role('super_admin'::text) OR app.is_org_chair(org_id))));


--
-- Name: leave_requests; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.leave_requests ENABLE ROW LEVEL SECURITY;

--
-- Name: leave_requests leave_requests_freeze_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY leave_requests_freeze_insert ON public.leave_requests AS RESTRICTIVE FOR INSERT TO authenticated WITH CHECK ((NOT app.is_frozen('leave'::text, applicant_id)));


--
-- Name: leave_requests leave_requests_freeze_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY leave_requests_freeze_update ON public.leave_requests AS RESTRICTIVE FOR UPDATE TO authenticated USING ((NOT app.is_frozen('leave'::text, applicant_id))) WITH CHECK ((NOT app.is_frozen('leave'::text, applicant_id)));


--
-- Name: leave_requests leave_requests_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY leave_requests_insert ON public.leave_requests FOR INSERT TO authenticated WITH CHECK ((app.is_member() AND (org_id = app.active_org_id()) AND (status = 'draft'::public.leave_status) AND (raised_by = auth.uid()) AND (on_behalf_of = applicant_id) AND (((applicant_id = auth.uid()) AND (app.has_any(ARRAY['phd'::text, 'iphd'::text, 'joint_phd'::text, 'mtech'::text, 'mtech_coursework'::text, 'postdoc'::text, 'project_staff'::text, 'prof'::text]) OR app.is_org_office(org_id)) AND (NOT app.has_role('chair'::text))) OR app.has_role('super_admin'::text) OR app.is_org_office(org_id))));


--
-- Name: leave_requests leave_requests_insert_org_office; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY leave_requests_insert_org_office ON public.leave_requests FOR INSERT TO authenticated WITH CHECK ((app.is_member() AND (org_id = app.active_org_id()) AND (status = 'draft'::public.leave_status) AND (raised_by = auth.uid()) AND (on_behalf_of = applicant_id) AND app.is_org_office(org_id) AND (EXISTS ( SELECT 1
   FROM public.profiles p
  WHERE ((p.id = leave_requests.applicant_id) AND (p.status = 'active'::public.profile_status))))));


--
-- Name: leave_requests leave_requests_platform_break_glass; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY leave_requests_platform_break_glass ON public.leave_requests AS RESTRICTIVE TO authenticated USING (((NOT app.has_role('super_admin'::text)) OR app.platform_break_glass_active())) WITH CHECK (((NOT app.has_role('super_admin'::text)) OR app.platform_break_glass_active()));


--
-- Name: leave_requests leave_requests_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY leave_requests_select ON public.leave_requests FOR SELECT TO authenticated USING ((app.can_access_portal() AND (app.has_role('super_admin'::text) OR ((org_id IS NOT NULL) AND app.is_org_member(org_id) AND ((applicant_id = auth.uid()) OR (raised_by = auth.uid()) OR app.is_advisor_of(applicant_id) OR app.is_advisor_delegate_for(applicant_id) OR app.is_chair_delegate() OR app.is_org_office(org_id) OR app.is_org_chair(org_id))))));


--
-- Name: leave_requests leave_requests_select_co_advisor; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY leave_requests_select_co_advisor ON public.leave_requests FOR SELECT TO authenticated USING (app.is_advisor_viewer_of(applicant_id));


--
-- Name: leave_requests leave_requests_select_project_lead; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY leave_requests_select_project_lead ON public.leave_requests FOR SELECT TO authenticated USING ((app.is_project_staff_member(applicant_id) AND app.is_project_lead_of(auth.uid(), applicant_id)));


--
-- Name: leave_requests leave_requests_update_decision; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY leave_requests_update_decision ON public.leave_requests FOR UPDATE TO authenticated USING ((app.is_member() AND app.is_org_member(org_id) AND (app.can_approve_leave(id) OR ((app.is_org_office(org_id) OR app.has_role('super_admin'::text)) AND (applicant_id <> auth.uid()) AND (status = ANY (ARRAY['advisor_review'::public.leave_status, 'chair_review'::public.leave_status, 'approved'::public.leave_status])))))) WITH CHECK ((app.is_member() AND app.is_org_member(org_id) AND (applicant_id <> auth.uid()) AND (status = ANY (ARRAY['advisor_review'::public.leave_status, 'chair_review'::public.leave_status, 'approved'::public.leave_status, 'returned'::public.leave_status, 'rejected'::public.leave_status])) AND (app.is_org_chair(org_id) OR app.is_org_office(org_id) OR app.is_advisor_delegate_for(applicant_id) OR app.is_chair_delegate() OR app.has_role('super_admin'::text) OR app.has_role('prof'::text))));


--
-- Name: leave_requests leave_requests_update_own; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY leave_requests_update_own ON public.leave_requests FOR UPDATE TO authenticated USING ((app.is_member() AND app.is_org_member(org_id) AND (applicant_id = auth.uid()) AND (status = ANY (ARRAY['draft'::public.leave_status, 'returned'::public.leave_status, 'advisor_review'::public.leave_status])))) WITH CHECK ((app.is_member() AND app.is_org_member(org_id) AND (applicant_id = auth.uid()) AND (status = ANY (ARRAY['draft'::public.leave_status, 'returned'::public.leave_status, 'submitted'::public.leave_status, 'advisor_review'::public.leave_status, 'withdrawn'::public.leave_status])) AND ((status <> 'submitted'::public.leave_status) OR (current_stage = 1)) AND ((status <> 'withdrawn'::public.leave_status) OR (current_stage = 0))));


--
-- Name: leave_requests leave_requests_update_project_lead; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY leave_requests_update_project_lead ON public.leave_requests FOR UPDATE TO authenticated USING ((app.is_member() AND app.can_approve_leave(id) AND (app.leave_authority_route(applicant_id) = 'project_lead'::text) AND app.is_project_lead_of(auth.uid(), applicant_id))) WITH CHECK ((app.is_member() AND (applicant_id <> auth.uid()) AND (status = ANY (ARRAY['advisor_review'::public.leave_status, 'returned'::public.leave_status, 'rejected'::public.leave_status, 'approved'::public.leave_status])) AND app.is_project_lead_of(auth.uid(), applicant_id)));


--
-- Name: leave_types; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.leave_types ENABLE ROW LEVEL SECURITY;

--
-- Name: leave_types leave_types_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY leave_types_select ON public.leave_types FOR SELECT TO authenticated USING (app.can_access_portal());


--
-- Name: leave_types leave_types_write; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY leave_types_write ON public.leave_types TO authenticated USING ((app.is_member() AND app.has_role('super_admin'::text))) WITH CHECK ((app.is_member() AND app.has_role('super_admin'::text)));


--
-- Name: meeting_invitees; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.meeting_invitees ENABLE ROW LEVEL SECURITY;

--
-- Name: meeting_invitees meeting_invitees_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY meeting_invitees_insert ON public.meeting_invitees FOR INSERT TO authenticated WITH CHECK (app.can_manage_meeting(meeting_id));


--
-- Name: meeting_invitees meeting_invitees_org_scope; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY meeting_invitees_org_scope ON public.meeting_invitees AS RESTRICTIVE TO authenticated USING ((app.has_role('super_admin'::text) OR ((org_id IS NOT NULL) AND app.is_org_member(org_id)))) WITH CHECK ((app.has_role('super_admin'::text) OR (app.is_member() AND (org_id = app.active_org_id()))));


--
-- Name: meeting_invitees meeting_invitees_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY meeting_invitees_read ON public.meeting_invitees FOR SELECT TO authenticated USING ((app.can_access_portal() AND ((user_id = auth.uid()) OR app.can_manage_meeting(meeting_id))));


--
-- Name: meeting_invitees meeting_invitees_respond; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY meeting_invitees_respond ON public.meeting_invitees FOR UPDATE TO authenticated USING ((app.is_member() AND (user_id = auth.uid()) AND app.meeting_is_scheduled(meeting_id))) WITH CHECK ((app.is_member() AND (user_id = auth.uid()) AND app.meeting_is_scheduled(meeting_id)));


--
-- Name: meeting_minutes; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.meeting_minutes ENABLE ROW LEVEL SECURITY;

--
-- Name: meeting_minutes meeting_minutes_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY meeting_minutes_insert ON public.meeting_minutes FOR INSERT TO authenticated WITH CHECK ((app.is_member() AND (submitted_by = auth.uid()) AND (status = 'pending_approval'::text) AND (((meeting_id IS NOT NULL) AND (EXISTS ( SELECT 1
   FROM public.meetings m
  WHERE ((m.id = meeting_minutes.meeting_id) AND (m.status = ANY (ARRAY['scheduled'::text, 'completed'::text])) AND (m.ends_at <= now()) AND ((m.called_by = auth.uid()) OR (EXISTS ( SELECT 1
           FROM public.meeting_invitees mi
          WHERE ((mi.meeting_id = m.id) AND (mi.user_id = auth.uid())))) OR app.has_role('super_admin'::text) OR app.has_role('prof'::text) OR app.is_org_office(m.org_id) OR app.is_org_chair(m.org_id)))))) OR ((event_id IS NOT NULL) AND (EXISTS ( SELECT 1
   FROM public.events e
  WHERE ((e.id = meeting_minutes.event_id) AND (e.status = 'published'::text) AND (COALESCE(e.ends_at, e.starts_at) <= now()) AND ((e.created_by = auth.uid()) OR (EXISTS ( SELECT 1
           FROM public.event_registrations er
          WHERE ((er.event_id = e.id) AND (er.user_id = auth.uid())))) OR app.has_role('super_admin'::text) OR app.has_role('prof'::text) OR app.is_org_office(e.org_id) OR app.is_org_chair(e.org_id)))))))));


--
-- Name: meeting_minutes meeting_minutes_org_scope; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY meeting_minutes_org_scope ON public.meeting_minutes AS RESTRICTIVE TO authenticated USING ((app.has_role('super_admin'::text) OR ((org_id IS NOT NULL) AND app.is_org_member(org_id)))) WITH CHECK ((app.has_role('super_admin'::text) OR (app.is_member() AND (org_id = app.active_org_id()))));


--
-- Name: meeting_minutes meeting_minutes_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY meeting_minutes_select ON public.meeting_minutes FOR SELECT TO authenticated USING ((app.can_access_portal() AND ((status = 'approved'::text) OR (submitted_by = auth.uid()) OR app.has_role('super_admin'::text) OR app.is_org_office(org_id) OR app.is_org_chair(org_id) OR (EXISTS ( SELECT 1
   FROM public.meetings m
  WHERE ((m.id = meeting_minutes.meeting_id) AND ((m.called_by = auth.uid()) OR (EXISTS ( SELECT 1
           FROM public.meeting_invitees mi
          WHERE ((mi.meeting_id = m.id) AND (mi.user_id = auth.uid())))))))) OR (EXISTS ( SELECT 1
   FROM public.events e
  WHERE ((e.id = meeting_minutes.event_id) AND (e.created_by = auth.uid())))))));


--
-- Name: meeting_minutes meeting_minutes_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY meeting_minutes_update ON public.meeting_minutes FOR UPDATE TO authenticated USING ((app.is_member() AND (((submitted_by = auth.uid()) AND (status = 'pending_approval'::text)) OR (EXISTS ( SELECT 1
   FROM public.meetings m
  WHERE ((m.id = meeting_minutes.meeting_id) AND (m.called_by = auth.uid())))) OR (EXISTS ( SELECT 1
   FROM public.events e
  WHERE ((e.id = meeting_minutes.event_id) AND (e.created_by = auth.uid())))) OR app.has_role('super_admin'::text) OR app.is_org_chair(org_id)))) WITH CHECK ((app.is_member() AND (((submitted_by = auth.uid()) AND (status = 'pending_approval'::text)) OR (EXISTS ( SELECT 1
   FROM public.meetings m
  WHERE ((m.id = meeting_minutes.meeting_id) AND (m.called_by = auth.uid())))) OR (EXISTS ( SELECT 1
   FROM public.events e
  WHERE ((e.id = meeting_minutes.event_id) AND (e.created_by = auth.uid())))) OR app.has_role('super_admin'::text) OR app.is_org_chair(org_id))));


--
-- Name: meetings; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.meetings ENABLE ROW LEVEL SECURITY;

--
-- Name: meetings meetings_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY meetings_insert ON public.meetings FOR INSERT TO authenticated WITH CHECK ((app.is_member() AND (called_by = auth.uid()) AND (app.has_role('super_admin'::text) OR app.has_role('prof'::text) OR app.is_org_office(org_id) OR app.is_org_chair(org_id))));


--
-- Name: meetings meetings_org_scope; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY meetings_org_scope ON public.meetings AS RESTRICTIVE TO authenticated USING ((app.has_role('super_admin'::text) OR ((org_id IS NOT NULL) AND app.is_org_member(org_id)))) WITH CHECK ((app.has_role('super_admin'::text) OR (app.is_member() AND (org_id = app.active_org_id()))));


--
-- Name: meetings meetings_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY meetings_read ON public.meetings FOR SELECT TO authenticated USING (((called_by = auth.uid()) OR app.can_view_meeting(id)));


--
-- Name: meetings meetings_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY meetings_update ON public.meetings FOR UPDATE TO authenticated USING ((app.is_member() AND ((called_by = auth.uid()) OR app.has_role('super_admin'::text) OR app.is_org_office(org_id) OR app.is_org_chair(org_id)))) WITH CHECK ((app.is_member() AND ((called_by = auth.uid()) OR app.has_role('super_admin'::text) OR app.is_org_office(org_id) OR app.is_org_chair(org_id))));


--
-- Name: mtp_students; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.mtp_students ENABLE ROW LEVEL SECURITY;

--
-- Name: mtp_students mtp_students_delete; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY mtp_students_delete ON public.mtp_students FOR DELETE TO authenticated USING (app.has_role('super_admin'::text));


--
-- Name: mtp_students mtp_students_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY mtp_students_insert ON public.mtp_students FOR INSERT TO authenticated WITH CHECK (((org_id = app.active_org_id()) AND app.is_member() AND (app.has_role('super_admin'::text) OR app.is_org_office(org_id) OR app.is_org_chair(org_id))));


--
-- Name: mtp_students mtp_students_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY mtp_students_select ON public.mtp_students FOR SELECT TO authenticated USING ((app.can_access_portal() AND (app.has_role('super_admin'::text) OR (student_id = auth.uid()) OR (guide_id = auth.uid()) OR ((org_id IS NOT NULL) AND app.is_org_member(org_id) AND (app.is_org_office(org_id) OR app.is_org_chair(org_id))))));


--
-- Name: mtp_students mtp_students_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY mtp_students_update ON public.mtp_students FOR UPDATE TO authenticated USING ((app.is_member() AND (app.has_role('super_admin'::text) OR app.is_org_office(org_id) OR app.is_org_chair(org_id)))) WITH CHECK ((app.is_member() AND (app.has_role('super_admin'::text) OR app.is_org_office(org_id) OR app.is_org_chair(org_id))));


--
-- Name: notification_digest_queue; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.notification_digest_queue ENABLE ROW LEVEL SECURITY;

--
-- Name: notification_preferences; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.notification_preferences ENABLE ROW LEVEL SECURITY;

--
-- Name: notification_preferences notification_preferences_delete; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY notification_preferences_delete ON public.notification_preferences FOR DELETE TO authenticated USING ((app.is_member() AND (user_id = auth.uid())));


--
-- Name: notification_preferences notification_preferences_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY notification_preferences_insert ON public.notification_preferences FOR INSERT TO authenticated WITH CHECK ((app.is_member() AND (user_id = auth.uid())));


--
-- Name: notification_preferences notification_preferences_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY notification_preferences_select ON public.notification_preferences FOR SELECT TO authenticated USING ((app.can_access_portal() AND (user_id = auth.uid())));


--
-- Name: notification_preferences notification_preferences_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY notification_preferences_update ON public.notification_preferences FOR UPDATE TO authenticated USING ((app.is_member() AND (user_id = auth.uid()))) WITH CHECK ((app.is_member() AND (user_id = auth.uid())));


--
-- Name: notifications; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.notifications ENABLE ROW LEVEL SECURITY;

--
-- Name: notifications notifications_delete; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY notifications_delete ON public.notifications FOR DELETE TO authenticated USING ((app.is_member() AND (user_id = auth.uid()) AND ((org_id IS NULL) OR app.is_org_member(org_id))));


--
-- Name: notifications notifications_org_scope; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY notifications_org_scope ON public.notifications AS RESTRICTIVE TO authenticated USING ((app.has_role('super_admin'::text) OR (org_id IS NULL) OR app.is_org_member(org_id))) WITH CHECK ((app.has_role('super_admin'::text) OR (app.is_member() AND ((org_id IS NULL) OR (org_id = app.active_org_id())))));


--
-- Name: notifications notifications_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY notifications_select ON public.notifications FOR SELECT TO authenticated USING ((app.can_access_portal() AND (user_id = auth.uid()) AND ((org_id IS NULL) OR app.is_org_member(org_id))));


--
-- Name: notifications notifications_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY notifications_update ON public.notifications FOR UPDATE TO authenticated USING ((app.is_member() AND (user_id = auth.uid()) AND ((org_id IS NULL) OR app.is_org_member(org_id)))) WITH CHECK ((app.is_member() AND (user_id = auth.uid()) AND ((org_id IS NULL) OR app.is_org_member(org_id))));


--
-- Name: office_request_supporters; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.office_request_supporters ENABLE ROW LEVEL SECURITY;

--
-- Name: office_request_supporters office_request_supporters_delete; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY office_request_supporters_delete ON public.office_request_supporters FOR DELETE TO authenticated USING ((app.is_member() AND (EXISTS ( SELECT 1
   FROM public.office_requests r
  WHERE ((r.id = office_request_supporters.request_id) AND (app.has_role('super_admin'::text) OR (app.is_org_member(r.org_id) AND ((office_request_supporters.user_id = auth.uid()) OR app.is_org_office(r.org_id) OR app.is_org_chair(r.org_id)))))))));


--
-- Name: office_request_supporters office_request_supporters_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY office_request_supporters_insert ON public.office_request_supporters FOR INSERT TO authenticated WITH CHECK ((app.is_member() AND (user_id = auth.uid()) AND (EXISTS ( SELECT 1
   FROM public.office_requests r
  WHERE ((r.id = office_request_supporters.request_id) AND app.is_org_member(r.org_id))))));


--
-- Name: office_request_supporters office_request_supporters_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY office_request_supporters_read ON public.office_request_supporters FOR SELECT TO authenticated USING ((app.can_access_portal() AND (EXISTS ( SELECT 1
   FROM public.office_requests r
  WHERE ((r.id = office_request_supporters.request_id) AND (app.has_role('super_admin'::text) OR app.is_org_member(r.org_id)))))));


--
-- Name: office_requests; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.office_requests ENABLE ROW LEVEL SECURITY;

--
-- Name: office_requests office_requests_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY office_requests_insert ON public.office_requests FOR INSERT TO authenticated WITH CHECK ((app.is_member() AND (org_id = app.active_org_id()) AND (requested_by = auth.uid()) AND (status = 'open'::text)));


--
-- Name: office_requests office_requests_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY office_requests_read ON public.office_requests FOR SELECT TO authenticated USING ((app.can_access_portal() AND (app.has_role('super_admin'::text) OR app.is_org_member(org_id))));


--
-- Name: office_requests office_requests_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY office_requests_update ON public.office_requests FOR UPDATE TO authenticated USING ((app.is_member() AND app.is_org_member(org_id) AND (((requested_by = auth.uid()) AND (status = ANY (ARRAY['open'::text, 'under_review'::text]))) OR app.has_role('super_admin'::text) OR app.is_org_office(org_id) OR app.is_org_chair(org_id)))) WITH CHECK ((app.is_member() AND app.is_org_member(org_id) AND (org_id = app.active_org_id()) AND (((requested_by = auth.uid()) AND (status = ANY (ARRAY['open'::text, 'cancelled'::text]))) OR app.has_role('super_admin'::text) OR app.is_org_office(org_id) OR app.is_org_chair(org_id))));


--
-- Name: onboarding_applications; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.onboarding_applications ENABLE ROW LEVEL SECURITY;

--
-- Name: onboarding_applications onboarding_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY onboarding_read ON public.onboarding_applications FOR SELECT TO authenticated USING ((app.has_role('super_admin'::text) OR ((org_id IS NOT NULL) AND app.is_org_member(org_id) AND (app.is_org_office(org_id) OR app.is_org_chair(org_id)))));


--
-- Name: onboarding_applications onboarding_write; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY onboarding_write ON public.onboarding_applications FOR UPDATE TO authenticated USING ((app.has_role('super_admin'::text) OR ((org_id IS NOT NULL) AND app.is_org_member(org_id) AND (app.is_org_office(org_id) OR app.is_org_chair(org_id))))) WITH CHECK ((app.has_role('super_admin'::text) OR ((org_id IS NOT NULL) AND app.is_org_member(org_id) AND (app.is_org_office(org_id) OR app.is_org_chair(org_id)))));


--
-- Name: org_memberships; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.org_memberships ENABLE ROW LEVEL SECURITY;

--
-- Name: org_memberships org_memberships_delete; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY org_memberships_delete ON public.org_memberships FOR DELETE TO authenticated USING ((app.is_member() AND (app.has_role('super_admin'::text) OR app.is_org_office(org_id) OR app.is_org_chair(org_id))));


--
-- Name: org_memberships org_memberships_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY org_memberships_insert ON public.org_memberships FOR INSERT TO authenticated WITH CHECK ((app.is_member() AND (app.has_role('super_admin'::text) OR app.is_org_office(org_id) OR app.is_org_chair(org_id))));


--
-- Name: org_memberships org_memberships_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY org_memberships_select ON public.org_memberships FOR SELECT TO authenticated USING ((app.can_access_portal() AND ((user_id = auth.uid()) OR app.has_role('super_admin'::text) OR app.is_org_office(org_id) OR app.is_org_chair(org_id))));


--
-- Name: org_memberships org_memberships_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY org_memberships_update ON public.org_memberships FOR UPDATE TO authenticated USING ((app.is_member() AND (app.has_role('super_admin'::text) OR app.is_org_office(org_id) OR app.is_org_chair(org_id)))) WITH CHECK ((app.is_member() AND (app.has_role('super_admin'::text) OR app.is_org_office(org_id) OR app.is_org_chair(org_id))));


--
-- Name: org_role_seats; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.org_role_seats ENABLE ROW LEVEL SECURITY;

--
-- Name: org_role_seats org_role_seats_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY org_role_seats_select ON public.org_role_seats FOR SELECT TO authenticated USING ((app.can_access_portal() AND (app.has_role('super_admin'::text) OR app.is_org_member(org_id))));


--
-- Name: org_units; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.org_units ENABLE ROW LEVEL SECURITY;

--
-- Name: org_units org_units_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY org_units_select ON public.org_units FOR SELECT TO authenticated USING ((app.can_access_portal() AND (app.has_role('super_admin'::text) OR app.is_org_member(id))));


--
-- Name: POLICY org_units_select ON org_units; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON POLICY org_units_select ON public.org_units IS 'A unit is readable only by its own members and the platform super admin; mailbox columns never reach another org (0081).';


--
-- Name: org_units org_units_write; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY org_units_write ON public.org_units TO authenticated USING ((app.is_member() AND app.has_role('super_admin'::text))) WITH CHECK ((app.is_member() AND app.has_role('super_admin'::text)));


--
-- Name: prof_groups; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.prof_groups ENABLE ROW LEVEL SECURITY;

--
-- Name: prof_groups prof_groups_org_scope; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY prof_groups_org_scope ON public.prof_groups AS RESTRICTIVE TO authenticated USING ((app.has_role('super_admin'::text) OR ((org_id IS NOT NULL) AND app.is_org_member(org_id)))) WITH CHECK ((app.has_role('super_admin'::text) OR (app.is_member() AND (org_id = app.active_org_id()))));


--
-- Name: POLICY prof_groups_org_scope ON prof_groups; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON POLICY prof_groups_org_scope ON public.prof_groups IS 'Restrictive tenant boundary: a research group is readable only inside its org and writable only into the caller''s active org (0081).';


--
-- Name: prof_groups prof_groups_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY prof_groups_read ON public.prof_groups FOR SELECT TO authenticated USING ((app.has_role('super_admin'::text) OR ((org_id IS NOT NULL) AND app.is_org_member(org_id))));


--
-- Name: prof_groups prof_groups_write; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY prof_groups_write ON public.prof_groups TO authenticated USING ((app.has_role('super_admin'::text) OR ((org_id = app.active_org_id()) AND ((advisor_id = auth.uid()) OR ((app.is_org_office(org_id) OR app.is_org_chair(org_id)) AND ((app.user_org_id(advisor_id) IS NULL) OR (app.user_org_id(advisor_id) = org_id))))))) WITH CHECK ((app.has_role('super_admin'::text) OR ((org_id = app.active_org_id()) AND ((advisor_id = auth.uid()) OR ((app.is_org_office(org_id) OR app.is_org_chair(org_id)) AND ((app.user_org_id(advisor_id) IS NULL) OR (app.user_org_id(advisor_id) = org_id)))))));


--
-- Name: profiles; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;

--
-- Name: profiles profiles_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY profiles_select ON public.profiles FOR SELECT TO authenticated USING ((app.can_access_portal() AND ((id = auth.uid()) OR app.has_role('super_admin'::text) OR ((org_id IS NOT NULL) AND app.is_org_member(org_id) AND (app.is_advisor_of(id) OR app.is_org_office(org_id) OR app.is_org_chair(org_id))))));


--
-- Name: profiles profiles_select_co_advisor; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY profiles_select_co_advisor ON public.profiles FOR SELECT TO authenticated USING ((app.can_access_portal() AND app.is_advisor_viewer_of(id)));


--
-- Name: profiles profiles_update_admin; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY profiles_update_admin ON public.profiles FOR UPDATE TO authenticated USING ((app.is_member() AND (app.has_role('super_admin'::text) OR ((org_id IS NOT NULL) AND app.is_org_chair(org_id) AND (NOT (EXISTS ( SELECT 1
   FROM public.user_roles ur
  WHERE ((ur.user_id = profiles.id) AND (ur.role_key = 'super_admin'::text) AND ((ur.expires_at IS NULL) OR (ur.expires_at > now())))))))))) WITH CHECK ((app.is_member() AND (app.has_role('super_admin'::text) OR ((org_id IS NOT NULL) AND app.is_org_chair(org_id) AND (NOT (EXISTS ( SELECT 1
   FROM public.user_roles ur
  WHERE ((ur.user_id = profiles.id) AND (ur.role_key = 'super_admin'::text) AND ((ur.expires_at IS NULL) OR (ur.expires_at > now()))))))))));


--
-- Name: profiles profiles_update_self; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY profiles_update_self ON public.profiles FOR UPDATE TO authenticated USING ((app.is_member() AND (id = auth.uid()) AND ((org_id IS NULL) OR app.is_org_member(org_id)))) WITH CHECK ((app.is_member() AND (id = auth.uid()) AND ((org_id IS NULL) OR app.is_org_member(org_id))));


--
-- Name: progress_report_decisions progress_decisions_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY progress_decisions_insert ON public.progress_report_decisions FOR INSERT TO authenticated WITH CHECK (((actor_id = auth.uid()) AND (EXISTS ( SELECT 1
   FROM public.scholar_progress_reports r
  WHERE ((r.id = progress_report_decisions.report_id) AND (app.can_manage_org() OR app.is_advisor_of(r.scholar_id)))))));


--
-- Name: progress_report_decisions progress_decisions_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY progress_decisions_read ON public.progress_report_decisions FOR SELECT TO authenticated USING ((EXISTS ( SELECT 1
   FROM public.scholar_progress_reports r
  WHERE ((r.id = progress_report_decisions.report_id) AND (app.can_manage_org() OR (r.scholar_id = auth.uid()) OR app.is_advisor_of(r.scholar_id))))));


--
-- Name: progress_report_decisions; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.progress_report_decisions ENABLE ROW LEVEL SECURITY;

--
-- Name: progress_report_decisions progress_report_decisions_org_scope; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY progress_report_decisions_org_scope ON public.progress_report_decisions AS RESTRICTIVE TO authenticated USING ((app.has_role('super_admin'::text) OR ((org_id IS NOT NULL) AND app.is_org_member(org_id)))) WITH CHECK ((app.has_role('super_admin'::text) OR (app.is_member() AND (org_id = app.active_org_id()))));


--
-- Name: scholar_progress_reports progress_reports_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY progress_reports_insert ON public.scholar_progress_reports FOR INSERT TO authenticated WITH CHECK ((app.is_member() AND (scholar_id = auth.uid()) AND (status = 'submitted'::text)));


--
-- Name: scholar_progress_reports progress_reports_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY progress_reports_read ON public.scholar_progress_reports FOR SELECT TO authenticated USING ((app.can_manage_org() OR (scholar_id = auth.uid()) OR app.is_advisor_of(scholar_id) OR ((status = 'approved'::text) AND (EXISTS ( SELECT 1
   FROM (public.scholar_committee_members m
     JOIN public.scholar_committees c ON ((c.id = m.committee_id)))
  WHERE ((c.scholar_id = scholar_progress_reports.scholar_id) AND (m.user_id = auth.uid())))))));


--
-- Name: scholar_progress_reports progress_reports_read_co_advisor; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY progress_reports_read_co_advisor ON public.scholar_progress_reports FOR SELECT TO authenticated USING (app.is_advisor_viewer_of(scholar_id));


--
-- Name: scholar_progress_reports progress_reports_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY progress_reports_update ON public.scholar_progress_reports FOR UPDATE TO authenticated USING ((app.can_manage_org() OR app.is_advisor_of(scholar_id))) WITH CHECK ((app.can_manage_org() OR app.is_advisor_of(scholar_id)));


--
-- Name: scholar_progress_reports progress_reports_update_scholar_returned; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY progress_reports_update_scholar_returned ON public.scholar_progress_reports FOR UPDATE TO authenticated USING (((scholar_id = auth.uid()) AND (status = 'returned'::text))) WITH CHECK (((scholar_id = auth.uid()) AND (status = ANY (ARRAY['returned'::text, 'submitted'::text]))));


--
-- Name: scholar_progress_reports progress_reports_window_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY progress_reports_window_insert ON public.scholar_progress_reports AS RESTRICTIVE FOR INSERT TO authenticated WITH CHECK (app.report_cycle_open(scholar_id));


--
-- Name: scholar_progress_reports progress_reports_window_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY progress_reports_window_update ON public.scholar_progress_reports AS RESTRICTIVE FOR UPDATE TO authenticated USING ((NOT app.is_frozen('reports'::text, scholar_id))) WITH CHECK ((NOT app.is_frozen('reports'::text, scholar_id)));


--
-- Name: project_members; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.project_members ENABLE ROW LEVEL SECURITY;

--
-- Name: project_members project_members_delete; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY project_members_delete ON public.project_members FOR DELETE TO authenticated USING ((app.is_member() AND (app.is_project_lead(project_id) OR app.has_role('super_admin'::text) OR app.is_org_chair(org_id))));


--
-- Name: project_members project_members_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY project_members_insert ON public.project_members FOR INSERT TO authenticated WITH CHECK ((app.is_member() AND (app.is_project_lead(project_id) OR app.has_role('super_admin'::text) OR app.is_org_chair(org_id) OR (app.is_org_office(org_id) AND (status = 'pending'::text) AND (approved_by IS NULL) AND (approved_at IS NULL)))));


--
-- Name: project_members project_members_org_scope; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY project_members_org_scope ON public.project_members AS RESTRICTIVE TO authenticated USING ((app.has_role('super_admin'::text) OR ((org_id IS NOT NULL) AND app.is_org_member(org_id)))) WITH CHECK ((app.has_role('super_admin'::text) OR (app.is_member() AND (org_id = app.active_org_id()))));


--
-- Name: project_members project_members_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY project_members_select ON public.project_members FOR SELECT TO authenticated USING ((app.can_access_portal() AND ((user_id = auth.uid()) OR app.can_view_project(project_id))));


--
-- Name: project_members project_members_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY project_members_update ON public.project_members FOR UPDATE TO authenticated USING ((app.is_member() AND (app.is_project_lead(project_id) OR app.has_role('super_admin'::text) OR app.is_org_chair(org_id)))) WITH CHECK ((app.is_member() AND (app.is_project_lead(project_id) OR app.has_role('super_admin'::text) OR app.is_org_chair(org_id))));


--
-- Name: projects; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.projects ENABLE ROW LEVEL SECURITY;

--
-- Name: projects projects_delete; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY projects_delete ON public.projects FOR DELETE TO authenticated USING ((app.is_member() AND app.has_role('super_admin'::text)));


--
-- Name: projects projects_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY projects_insert ON public.projects FOR INSERT TO authenticated WITH CHECK ((app.is_member() AND (app.has_role('super_admin'::text) OR app.has_role('prof'::text) OR app.is_org_office(org_id) OR app.is_org_chair(org_id)) AND ((pi_id = auth.uid()) OR app.has_role('super_admin'::text) OR app.is_org_office(org_id) OR app.is_org_chair(org_id))));


--
-- Name: projects projects_org_scope; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY projects_org_scope ON public.projects AS RESTRICTIVE TO authenticated USING ((app.has_role('super_admin'::text) OR ((org_id IS NOT NULL) AND app.is_org_member(org_id)))) WITH CHECK ((app.has_role('super_admin'::text) OR (app.is_member() AND (org_id = app.active_org_id()))));


--
-- Name: projects projects_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY projects_select ON public.projects FOR SELECT TO authenticated USING (((pi_id = auth.uid()) OR app.can_view_project(id)));


--
-- Name: projects projects_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY projects_update ON public.projects FOR UPDATE TO authenticated USING ((app.is_member() AND (app.is_project_lead(id) OR app.has_role('super_admin'::text) OR app.is_org_office(org_id) OR app.is_org_chair(org_id)))) WITH CHECK ((app.is_member() AND (app.is_project_lead(id) OR app.has_role('super_admin'::text) OR app.is_org_office(org_id) OR app.is_org_chair(org_id))));


--
-- Name: server_provisioning provisioning_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY provisioning_read ON public.server_provisioning FOR SELECT TO authenticated USING ((app.has_role('super_admin'::text) OR app.has_role('resources_manager'::text) OR app.is_org_office(org_id) OR app.is_org_chair(org_id)));


--
-- Name: server_provisioning provisioning_write; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY provisioning_write ON public.server_provisioning TO authenticated USING ((app.has_role('super_admin'::text) OR app.has_role('resources_manager'::text) OR app.is_org_office(org_id) OR app.is_org_chair(org_id))) WITH CHECK ((app.has_role('super_admin'::text) OR app.has_role('resources_manager'::text) OR app.is_org_office(org_id) OR app.is_org_chair(org_id)));


--
-- Name: push_subscriptions push_delete_own; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY push_delete_own ON public.push_subscriptions FOR DELETE TO authenticated USING ((app.is_member() AND (user_id = auth.uid())));


--
-- Name: push_subscriptions push_insert_own; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY push_insert_own ON public.push_subscriptions FOR INSERT TO authenticated WITH CHECK ((app.is_member() AND (user_id = auth.uid())));


--
-- Name: push_subscriptions push_select_own; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY push_select_own ON public.push_subscriptions FOR SELECT TO authenticated USING ((app.can_access_portal() AND (user_id = auth.uid())));


--
-- Name: push_subscriptions; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.push_subscriptions ENABLE ROW LEVEL SECURITY;

--
-- Name: push_subscriptions push_update_own; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY push_update_own ON public.push_subscriptions FOR UPDATE TO authenticated USING ((app.is_member() AND (user_id = auth.uid()))) WITH CHECK ((app.is_member() AND (user_id = auth.uid())));


--
-- Name: rate_limits; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.rate_limits ENABLE ROW LEVEL SECURITY;

--
-- Name: ref_counters; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.ref_counters ENABLE ROW LEVEL SECURITY;

--
-- Name: reimbursements; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.reimbursements ENABLE ROW LEVEL SECURITY;

--
-- Name: reimbursements reimbursements_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY reimbursements_insert ON public.reimbursements FOR INSERT TO authenticated WITH CHECK ((app.is_member() AND (claimant_id = auth.uid()) AND app.can_view_conference(request_id) AND (app.has_role('super_admin'::text) OR (org_id = app.active_org_id()))));


--
-- Name: reimbursements reimbursements_org_scope; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY reimbursements_org_scope ON public.reimbursements AS RESTRICTIVE TO authenticated USING ((app.has_role('super_admin'::text) OR ((org_id IS NOT NULL) AND app.is_org_member(org_id)))) WITH CHECK ((app.has_role('super_admin'::text) OR (app.is_member() AND (org_id = app.active_org_id()))));


--
-- Name: reimbursements reimbursements_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY reimbursements_select ON public.reimbursements FOR SELECT TO authenticated USING ((app.can_access_portal() AND ((claimant_id = auth.uid()) OR app.is_advisor_of(claimant_id) OR app.has_role('super_admin'::text) OR app.is_org_office(org_id) OR app.is_org_chair(org_id))));


--
-- Name: reimbursements reimbursements_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY reimbursements_update ON public.reimbursements FOR UPDATE TO authenticated USING ((app.is_member() AND (app.has_role('super_admin'::text) OR app.is_org_office(org_id) OR app.is_org_chair(org_id)) AND (claimant_id <> auth.uid()))) WITH CHECK ((app.is_member() AND (app.has_role('super_admin'::text) OR app.is_org_office(org_id) OR app.is_org_chair(org_id)) AND (claimant_id <> auth.uid())));


--
-- Name: resource_requests; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.resource_requests ENABLE ROW LEVEL SECURITY;

--
-- Name: resource_requests resource_requests_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY resource_requests_insert ON public.resource_requests FOR INSERT TO authenticated WITH CHECK ((app.is_member() AND (requester_id = auth.uid()) AND (EXISTS ( SELECT 1
   FROM public.resources r
  WHERE ((r.id = resource_requests.resource_id) AND (r.active = true) AND (app.has_role('super_admin'::text) OR app.is_org_member(r.org_id)) AND (app.has_any(ARRAY['resources_manager'::text, 'super_admin'::text]) OR (r.access_scope = 'common'::text) OR ((r.access_scope = 'role_based'::text) AND app.has_any(r.allowed_roles)) OR ((r.access_scope = 'user_specific'::text) AND (auth.uid() = ANY (r.allowed_user_ids)))))))));


--
-- Name: resource_requests resource_requests_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY resource_requests_select ON public.resource_requests FOR SELECT TO authenticated USING ((app.can_access_portal() AND (EXISTS ( SELECT 1
   FROM public.resources r
  WHERE ((r.id = resource_requests.resource_id) AND (app.has_role('super_admin'::text) OR app.is_org_member(r.org_id))))) AND ((requester_id = auth.uid()) OR app.is_org_office(( SELECT r.org_id
   FROM public.resources r
  WHERE (r.id = resource_requests.resource_id))) OR app.is_org_chair(( SELECT r.org_id
   FROM public.resources r
  WHERE (r.id = resource_requests.resource_id))) OR app.has_any(ARRAY['resources_manager'::text, 'super_admin'::text]))));


--
-- Name: resource_requests resource_requests_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY resource_requests_update ON public.resource_requests FOR UPDATE TO authenticated USING ((app.is_member() AND (EXISTS ( SELECT 1
   FROM public.resources r
  WHERE ((r.id = resource_requests.resource_id) AND (app.has_role('super_admin'::text) OR app.is_org_member(r.org_id))))) AND (((requester_id = auth.uid()) AND (status = 'pending'::text)) OR app.has_role('resources_manager'::text) OR app.has_role('super_admin'::text) OR app.is_org_chair(( SELECT r.org_id
   FROM public.resources r
  WHERE (r.id = resource_requests.resource_id)))))) WITH CHECK ((app.is_member() AND (EXISTS ( SELECT 1
   FROM public.resources r
  WHERE ((r.id = resource_requests.resource_id) AND (app.has_role('super_admin'::text) OR app.is_org_member(r.org_id))))) AND (((requester_id = auth.uid()) AND (status = 'cancelled'::text)) OR app.has_role('resources_manager'::text) OR app.has_role('super_admin'::text) OR app.is_org_chair(( SELECT r.org_id
   FROM public.resources r
  WHERE (r.id = resource_requests.resource_id))))));


--
-- Name: resources; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.resources ENABLE ROW LEVEL SECURITY;

--
-- Name: resources resources_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY resources_select ON public.resources FOR SELECT TO authenticated USING ((app.can_access_portal() AND (app.has_role('super_admin'::text) OR app.is_org_member(org_id)) AND (app.has_role('resources_manager'::text) OR app.has_role('super_admin'::text) OR app.is_org_office(org_id) OR app.is_org_chair(org_id) OR (access_scope = 'common'::text) OR ((access_scope = 'role_based'::text) AND app.has_any(allowed_roles)) OR ((access_scope = 'user_specific'::text) AND (auth.uid() = ANY (allowed_user_ids))))));


--
-- Name: resources resources_write; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY resources_write ON public.resources TO authenticated USING ((app.is_member() AND app.is_org_member(org_id) AND (org_id = app.active_org_id()) AND (app.has_role('resources_manager'::text) OR app.has_role('super_admin'::text) OR app.is_org_chair(org_id)))) WITH CHECK ((app.is_member() AND app.is_org_member(org_id) AND (org_id = app.active_org_id()) AND (app.has_role('resources_manager'::text) OR app.has_role('super_admin'::text) OR app.is_org_chair(org_id))));


--
-- Name: review_cycles; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.review_cycles ENABLE ROW LEVEL SECURITY;

--
-- Name: review_cycles review_cycles_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY review_cycles_insert ON public.review_cycles FOR INSERT TO authenticated WITH CHECK ((app.is_member() AND (org_id = app.active_org_id()) AND (app.is_org_office(org_id) OR app.is_org_chair(org_id)) AND (created_by = auth.uid())));


--
-- Name: review_cycles review_cycles_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY review_cycles_read ON public.review_cycles FOR SELECT TO authenticated USING ((app.can_access_portal() AND app.is_org_member(org_id)));


--
-- Name: review_cycles review_cycles_super_admin_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY review_cycles_super_admin_insert ON public.review_cycles FOR INSERT TO authenticated WITH CHECK ((app.has_role('super_admin'::text) AND (created_by = auth.uid())));


--
-- Name: review_cycles review_cycles_super_admin_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY review_cycles_super_admin_update ON public.review_cycles FOR UPDATE TO authenticated USING (app.has_role('super_admin'::text)) WITH CHECK (app.has_role('super_admin'::text));


--
-- Name: review_cycles review_cycles_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY review_cycles_update ON public.review_cycles FOR UPDATE TO authenticated USING ((app.is_member() AND (org_id = app.active_org_id()) AND (app.is_org_office(org_id) OR app.is_org_chair(org_id)))) WITH CHECK ((app.is_member() AND (org_id = app.active_org_id()) AND (app.is_org_office(org_id) OR app.is_org_chair(org_id))));


--
-- Name: roles; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.roles ENABLE ROW LEVEL SECURITY;

--
-- Name: roles roles_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY roles_select ON public.roles FOR SELECT TO authenticated USING (app.can_access_portal());


--
-- Name: roles roles_write; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY roles_write ON public.roles TO authenticated USING ((app.is_member() AND app.has_role('super_admin'::text))) WITH CHECK ((app.is_member() AND app.has_role('super_admin'::text)));


--
-- Name: room_blocks; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.room_blocks ENABLE ROW LEVEL SECURITY;

--
-- Name: room_blocks room_blocks_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY room_blocks_read ON public.room_blocks FOR SELECT TO authenticated USING ((app.can_access_portal() AND (EXISTS ( SELECT 1
   FROM public.rooms r
  WHERE ((r.id = room_blocks.room_id) AND (app.has_role('super_admin'::text) OR app.is_org_member(r.org_id)))))));


--
-- Name: room_blocks room_blocks_write; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY room_blocks_write ON public.room_blocks TO authenticated USING ((app.can_access_portal() AND (EXISTS ( SELECT 1
   FROM public.rooms r
  WHERE ((r.id = room_blocks.room_id) AND (app.has_role('super_admin'::text) OR ((r.org_id = app.active_org_id()) AND app.is_org_office(r.org_id)) OR ((r.org_id = app.active_org_id()) AND app.is_org_chair(r.org_id)))))))) WITH CHECK ((app.can_access_portal() AND (created_by = auth.uid()) AND (EXISTS ( SELECT 1
   FROM public.rooms r
  WHERE ((r.id = room_blocks.room_id) AND (app.has_role('super_admin'::text) OR ((r.org_id = app.active_org_id()) AND app.is_org_office(r.org_id)) OR ((r.org_id = app.active_org_id()) AND app.is_org_chair(r.org_id))))))));


--
-- Name: rooms; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.rooms ENABLE ROW LEVEL SECURITY;

--
-- Name: rooms rooms_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY rooms_read ON public.rooms FOR SELECT TO authenticated USING ((app.can_access_portal() AND (app.has_role('super_admin'::text) OR ((org_id IS NOT NULL) AND app.is_org_member(org_id)))));


--
-- Name: rooms rooms_write; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY rooms_write ON public.rooms TO authenticated USING ((app.can_access_portal() AND (app.has_role('super_admin'::text) OR ((org_id IS NOT NULL) AND app.is_org_member(org_id) AND (app.is_org_office(org_id) OR app.is_org_chair(org_id)))))) WITH CHECK ((app.can_access_portal() AND (app.has_role('super_admin'::text) OR ((org_id = app.active_org_id()) AND (app.is_org_office(org_id) OR app.is_org_chair(org_id))))));


--
-- Name: scholar_committee_members; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.scholar_committee_members ENABLE ROW LEVEL SECURITY;

--
-- Name: scholar_committee_members scholar_committee_members_org_scope; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY scholar_committee_members_org_scope ON public.scholar_committee_members AS RESTRICTIVE TO authenticated USING ((app.has_role('super_admin'::text) OR ((org_id IS NOT NULL) AND app.is_org_member(org_id)))) WITH CHECK ((app.has_role('super_admin'::text) OR (app.is_member() AND (org_id = app.active_org_id()))));


--
-- Name: scholar_committees; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.scholar_committees ENABLE ROW LEVEL SECURITY;

--
-- Name: scholar_committees scholar_committees_org_scope; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY scholar_committees_org_scope ON public.scholar_committees AS RESTRICTIVE TO authenticated USING ((app.has_role('super_admin'::text) OR ((org_id IS NOT NULL) AND app.is_org_member(org_id)))) WITH CHECK ((app.has_role('super_admin'::text) OR (app.is_member() AND (org_id = app.active_org_id()))));


--
-- Name: scholar_progress_reports; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.scholar_progress_reports ENABLE ROW LEVEL SECURITY;

--
-- Name: scholar_progress_reports scholar_progress_reports_org_scope; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY scholar_progress_reports_org_scope ON public.scholar_progress_reports AS RESTRICTIVE TO authenticated USING ((app.has_role('super_admin'::text) OR ((org_id IS NOT NULL) AND app.is_org_member(org_id)))) WITH CHECK ((app.has_role('super_admin'::text) OR (app.is_member() AND (org_id = app.active_org_id()))));


--
-- Name: server_provisioning; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.server_provisioning ENABLE ROW LEVEL SECURITY;

--
-- Name: server_provisioning server_provisioning_org_scope; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY server_provisioning_org_scope ON public.server_provisioning AS RESTRICTIVE TO authenticated USING ((app.has_role('super_admin'::text) OR ((org_id IS NOT NULL) AND app.is_org_member(org_id)))) WITH CHECK ((app.has_role('super_admin'::text) OR (app.is_member() AND (org_id = app.active_org_id()))));


--
-- Name: ta_duties; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.ta_duties ENABLE ROW LEVEL SECURITY;

--
-- Name: ta_duties ta_duties_incharge_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ta_duties_incharge_update ON public.ta_duties FOR UPDATE TO authenticated USING (((status = 'proposed'::text) AND (EXISTS ( SELECT 1
   FROM public.ta_incharge_assignments a
  WHERE ((a.id = ta_duties.incharge_id) AND (a.holder_id = auth.uid()) AND (a.starts_on <= CURRENT_DATE) AND ((a.ends_on IS NULL) OR (a.ends_on >= CURRENT_DATE))))))) WITH CHECK (((status = ANY (ARRAY['approved'::text, 'cancelled'::text])) AND (approved_by = auth.uid()) AND (EXISTS ( SELECT 1
   FROM public.ta_incharge_assignments a
  WHERE ((a.id = ta_duties.incharge_id) AND (a.holder_id = auth.uid()) AND (a.starts_on <= CURRENT_DATE) AND ((a.ends_on IS NULL) OR (a.ends_on >= CURRENT_DATE)))))));


--
-- Name: ta_duties ta_duties_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ta_duties_insert ON public.ta_duties FOR INSERT TO authenticated WITH CHECK ((app.can_manage_ta() AND (org_id = app.active_org_id()) AND (app.is_org_office(org_id) OR app.is_org_chair(org_id)) AND (created_by = auth.uid()) AND (status = 'proposed'::text)));


--
-- Name: ta_duties ta_duties_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ta_duties_read ON public.ta_duties FOR SELECT TO authenticated USING ((app.can_access_portal() AND app.is_org_member(org_id) AND ((scholar_id = auth.uid()) OR (guide_id = auth.uid()) OR app.is_advisor_of(scholar_id) OR app.is_ta_incharge(auth.uid()) OR app.is_org_office(org_id) OR app.is_org_chair(org_id))));


--
-- Name: ta_duties ta_duties_super_admin_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ta_duties_super_admin_insert ON public.ta_duties FOR INSERT TO authenticated WITH CHECK ((app.has_role('super_admin'::text) AND (created_by = auth.uid()) AND (status = 'proposed'::text)));


--
-- Name: ta_duties ta_duties_super_admin_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ta_duties_super_admin_update ON public.ta_duties FOR UPDATE TO authenticated USING (app.has_role('super_admin'::text)) WITH CHECK (app.has_role('super_admin'::text));


--
-- Name: ta_duties ta_duties_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ta_duties_update ON public.ta_duties FOR UPDATE TO authenticated USING ((app.can_manage_ta() AND (org_id = app.active_org_id()) AND (app.is_org_office(org_id) OR app.is_org_chair(org_id)))) WITH CHECK ((app.can_manage_ta() AND (org_id = app.active_org_id()) AND (app.is_org_office(org_id) OR app.is_org_chair(org_id))));


--
-- Name: ta_guide_history; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.ta_guide_history ENABLE ROW LEVEL SECURITY;

--
-- Name: ta_guide_history ta_guide_history_org_scope; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ta_guide_history_org_scope ON public.ta_guide_history AS RESTRICTIVE TO authenticated USING ((app.has_role('super_admin'::text) OR ((org_id IS NOT NULL) AND app.is_org_member(org_id)))) WITH CHECK ((app.has_role('super_admin'::text) OR (app.is_member() AND (org_id = app.active_org_id()))));


--
-- Name: ta_guide_history ta_guide_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ta_guide_read ON public.ta_guide_history FOR SELECT TO authenticated USING ((app.has_role('super_admin'::text) OR app.is_org_office(org_id) OR app.is_org_chair(org_id) OR (scholar_id = auth.uid()) OR (ta_guide_id = auth.uid()) OR app.is_advisor_of(scholar_id)));


--
-- Name: ta_guide_history ta_guide_write; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ta_guide_write ON public.ta_guide_history TO authenticated USING ((app.has_role('super_admin'::text) OR app.has_role('prof'::text) OR app.is_org_office(org_id) OR app.is_org_chair(org_id))) WITH CHECK ((app.has_role('super_admin'::text) OR app.has_role('prof'::text) OR app.is_org_office(org_id) OR app.is_org_chair(org_id)));


--
-- Name: ta_incharge_assignments; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.ta_incharge_assignments ENABLE ROW LEVEL SECURITY;

--
-- Name: ta_incharge_assignments ta_incharge_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ta_incharge_insert ON public.ta_incharge_assignments FOR INSERT TO authenticated WITH CHECK ((app.can_manage_ta() AND (org_id = app.active_org_id()) AND (app.is_org_office(org_id) OR app.is_org_chair(org_id)) AND (created_by = auth.uid())));


--
-- Name: ta_incharge_assignments ta_incharge_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ta_incharge_read ON public.ta_incharge_assignments FOR SELECT TO authenticated USING ((app.can_access_portal() AND app.is_org_member(org_id)));


--
-- Name: ta_incharge_assignments ta_incharge_super_admin_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ta_incharge_super_admin_insert ON public.ta_incharge_assignments FOR INSERT TO authenticated WITH CHECK ((app.has_role('super_admin'::text) AND (created_by = auth.uid())));


--
-- Name: ta_incharge_assignments ta_incharge_super_admin_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ta_incharge_super_admin_update ON public.ta_incharge_assignments FOR UPDATE TO authenticated USING (app.has_role('super_admin'::text)) WITH CHECK (app.has_role('super_admin'::text));


--
-- Name: ta_incharge_assignments ta_incharge_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ta_incharge_update ON public.ta_incharge_assignments FOR UPDATE TO authenticated USING ((app.can_manage_ta() AND (org_id = app.active_org_id()) AND (app.is_org_office(org_id) OR app.is_org_chair(org_id)))) WITH CHECK ((app.can_manage_ta() AND (org_id = app.active_org_id()) AND (app.is_org_office(org_id) OR app.is_org_chair(org_id))));


--
-- Name: ticket_comments; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.ticket_comments ENABLE ROW LEVEL SECURITY;

--
-- Name: ticket_comments ticket_comments_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ticket_comments_insert ON public.ticket_comments FOR INSERT TO authenticated WITH CHECK ((app.is_member() AND (author_id = auth.uid()) AND (EXISTS ( SELECT 1
   FROM public.tickets t
  WHERE ((t.id = ticket_comments.ticket_id) AND (app.has_role('super_admin'::text) OR (app.is_org_member(t.org_id) AND ((t.created_by = auth.uid()) OR (t.assigned_to = auth.uid()) OR app.is_org_office(t.org_id) OR app.is_org_chair(t.org_id) OR app.has_role('resources_manager'::text)))))))));


--
-- Name: ticket_comments ticket_comments_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ticket_comments_select ON public.ticket_comments FOR SELECT TO authenticated USING ((app.can_access_portal() AND (EXISTS ( SELECT 1
   FROM public.tickets t
  WHERE ((t.id = ticket_comments.ticket_id) AND (app.has_role('super_admin'::text) OR (app.is_org_member(t.org_id) AND (((t.created_by = auth.uid()) AND (NOT ticket_comments.is_internal)) OR (t.assigned_to = auth.uid()) OR app.is_org_office(t.org_id) OR app.is_org_chair(t.org_id) OR app.has_role('resources_manager'::text)))))))));


--
-- Name: tickets; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.tickets ENABLE ROW LEVEL SECURITY;

--
-- Name: tickets tickets_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tickets_insert ON public.tickets FOR INSERT TO authenticated WITH CHECK ((app.is_member() AND (org_id = app.active_org_id()) AND (created_by = auth.uid()) AND (status = 'open'::text)));


--
-- Name: tickets tickets_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tickets_select ON public.tickets FOR SELECT TO authenticated USING ((app.can_access_portal() AND (app.has_role('super_admin'::text) OR app.is_org_member(org_id)) AND ((created_by = auth.uid()) OR (assigned_to = auth.uid()) OR app.has_role('resources_manager'::text) OR app.has_role('super_admin'::text) OR app.is_org_office(org_id) OR app.is_org_chair(org_id))));


--
-- Name: tickets tickets_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tickets_update ON public.tickets FOR UPDATE TO authenticated USING ((app.is_member() AND app.is_org_member(org_id) AND ((created_by = auth.uid()) OR (assigned_to = auth.uid()) OR app.has_role('resources_manager'::text) OR app.has_role('super_admin'::text) OR app.is_org_office(org_id) OR app.is_org_chair(org_id)))) WITH CHECK ((app.is_member() AND app.is_org_member(org_id) AND (org_id = app.active_org_id()) AND ((created_by = auth.uid()) OR (assigned_to = auth.uid()) OR app.has_role('resources_manager'::text) OR app.has_role('super_admin'::text) OR app.is_org_office(org_id) OR app.is_org_chair(org_id))));


--
-- Name: travel_itineraries; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.travel_itineraries ENABLE ROW LEVEL SECURITY;

--
-- Name: travel_itineraries travel_itineraries_org_scope; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY travel_itineraries_org_scope ON public.travel_itineraries AS RESTRICTIVE TO authenticated USING ((app.has_role('super_admin'::text) OR ((org_id IS NOT NULL) AND app.is_org_member(org_id)))) WITH CHECK ((app.has_role('super_admin'::text) OR (app.is_member() AND (org_id = app.active_org_id()))));


--
-- Name: travel_itineraries travel_itineraries_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY travel_itineraries_select ON public.travel_itineraries FOR SELECT TO authenticated USING (app.can_view_conference(request_id));


--
-- Name: travel_itineraries travel_itineraries_write; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY travel_itineraries_write ON public.travel_itineraries TO authenticated USING ((app.is_member() AND (app.has_role('super_admin'::text) OR app.is_org_chair(org_id) OR (EXISTS ( SELECT 1
   FROM public.conference_requests cr
  WHERE ((cr.id = travel_itineraries.request_id) AND (cr.applicant_id = auth.uid()))))))) WITH CHECK ((app.is_member() AND (app.has_role('super_admin'::text) OR app.is_org_chair(org_id) OR (EXISTS ( SELECT 1
   FROM public.conference_requests cr
  WHERE ((cr.id = travel_itineraries.request_id) AND (cr.applicant_id = auth.uid())))))));


--
-- Name: user_roles; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.user_roles ENABLE ROW LEVEL SECURITY;

--
-- Name: user_roles user_roles_delete; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY user_roles_delete ON public.user_roles FOR DELETE TO authenticated USING ((app.is_member() AND (user_id <> auth.uid()) AND app.can_grant_role(role_key) AND (app.has_role('super_admin'::text) OR (NOT (EXISTS ( SELECT 1
   FROM public.user_roles ur
  WHERE ((ur.user_id = user_roles.user_id) AND (ur.role_key = 'super_admin'::text) AND ((ur.expires_at IS NULL) OR (ur.expires_at > now())))))))));


--
-- Name: user_roles user_roles_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY user_roles_insert ON public.user_roles FOR INSERT TO authenticated WITH CHECK ((app.is_member() AND (user_id <> auth.uid()) AND app.can_grant_role(role_key) AND ((granted_by IS NULL) OR (granted_by = auth.uid())) AND (app.has_role('super_admin'::text) OR (NOT (EXISTS ( SELECT 1
   FROM public.user_roles ur
  WHERE ((ur.user_id = user_roles.user_id) AND (ur.role_key = 'super_admin'::text) AND ((ur.expires_at IS NULL) OR (ur.expires_at > now())))))))));


--
-- Name: user_roles user_roles_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY user_roles_select ON public.user_roles FOR SELECT TO authenticated USING ((app.can_access_portal() AND ((user_id = auth.uid()) OR app.has_role('super_admin'::text) OR (app.is_org_member(app.user_org_id(user_id)) AND app.is_org_chair(app.user_org_id(user_id))))));


--
-- Name: user_roles user_roles_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY user_roles_update ON public.user_roles FOR UPDATE TO authenticated USING ((app.is_member() AND (user_id <> auth.uid()) AND app.can_grant_role(role_key) AND (app.has_role('super_admin'::text) OR (NOT (EXISTS ( SELECT 1
   FROM public.user_roles ur
  WHERE ((ur.user_id = user_roles.user_id) AND (ur.role_key = 'super_admin'::text) AND ((ur.expires_at IS NULL) OR (ur.expires_at > now()))))))))) WITH CHECK ((app.is_member() AND (user_id <> auth.uid()) AND app.can_grant_role(role_key) AND (app.has_role('super_admin'::text) OR (NOT (EXISTS ( SELECT 1
   FROM public.user_roles ur
  WHERE ((ur.user_id = user_roles.user_id) AND (ur.role_key = 'super_admin'::text) AND ((ur.expires_at IS NULL) OR (ur.expires_at > now())))))))));


--
-- Name: workspace_tasks; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.workspace_tasks ENABLE ROW LEVEL SECURITY;

--
-- Name: workspace_tasks workspace_tasks_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY workspace_tasks_insert ON public.workspace_tasks FOR INSERT TO authenticated WITH CHECK ((app.is_member() AND app.is_org_member(org_id) AND (org_id = app.active_org_id()) AND (created_by = auth.uid()) AND (app.has_role('super_admin'::text) OR app.is_org_office(org_id) OR app.is_org_chair(org_id) OR ((group_id IS NOT NULL) AND ((EXISTS ( SELECT 1
   FROM public.profiles p
  WHERE ((p.id = auth.uid()) AND (p.group_id = workspace_tasks.group_id)))) OR (EXISTS ( SELECT 1
   FROM public.prof_groups pg
  WHERE ((pg.id = workspace_tasks.group_id) AND (pg.advisor_id = auth.uid())))))) OR ((project_id IS NOT NULL) AND ((EXISTS ( SELECT 1
   FROM public.project_members pm
  WHERE ((pm.project_id = workspace_tasks.project_id) AND (pm.user_id = auth.uid()) AND (pm.status = 'active'::text)))) OR (EXISTS ( SELECT 1
   FROM public.projects pr
  WHERE ((pr.id = workspace_tasks.project_id) AND (pr.pi_id = auth.uid())))))) OR ((group_id IS NULL) AND (project_id IS NULL) AND ((assigned_to IS NULL) OR (assigned_to = auth.uid()))))));


--
-- Name: workspace_tasks workspace_tasks_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY workspace_tasks_select ON public.workspace_tasks FOR SELECT TO authenticated USING ((app.can_access_portal() AND (app.has_role('super_admin'::text) OR app.is_org_member(org_id)) AND ((created_by = auth.uid()) OR (assigned_to = auth.uid()) OR app.has_role('super_admin'::text) OR app.is_org_office(org_id) OR app.is_org_chair(org_id) OR ((group_id IS NOT NULL) AND ((EXISTS ( SELECT 1
   FROM public.profiles p
  WHERE ((p.id = auth.uid()) AND (p.group_id = workspace_tasks.group_id)))) OR (EXISTS ( SELECT 1
   FROM public.prof_groups pg
  WHERE ((pg.id = workspace_tasks.group_id) AND (pg.advisor_id = auth.uid())))))) OR ((project_id IS NOT NULL) AND ((EXISTS ( SELECT 1
   FROM public.project_members pm
  WHERE ((pm.project_id = workspace_tasks.project_id) AND (pm.user_id = auth.uid()) AND (pm.status = 'active'::text)))) OR (EXISTS ( SELECT 1
   FROM public.projects pr
  WHERE ((pr.id = workspace_tasks.project_id) AND (pr.pi_id = auth.uid())))))))));


--
-- Name: workspace_tasks workspace_tasks_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY workspace_tasks_update ON public.workspace_tasks FOR UPDATE TO authenticated USING ((app.is_member() AND (app.has_role('super_admin'::text) OR app.is_org_member(org_id)) AND ((created_by = auth.uid()) OR (assigned_to = auth.uid()) OR app.has_role('super_admin'::text) OR app.is_org_office(org_id) OR app.is_org_chair(org_id) OR ((group_id IS NOT NULL) AND ((EXISTS ( SELECT 1
   FROM public.profiles p
  WHERE ((p.id = auth.uid()) AND (p.group_id = workspace_tasks.group_id)))) OR (EXISTS ( SELECT 1
   FROM public.prof_groups pg
  WHERE ((pg.id = workspace_tasks.group_id) AND (pg.advisor_id = auth.uid())))))) OR ((project_id IS NOT NULL) AND (EXISTS ( SELECT 1
   FROM public.project_members pm
  WHERE ((pm.project_id = workspace_tasks.project_id) AND (pm.user_id = auth.uid()) AND (pm.status = 'active'::text)))))))) WITH CHECK ((app.is_member() AND app.is_org_member(org_id) AND (org_id = app.active_org_id()) AND (app.has_role('super_admin'::text) OR app.is_org_office(org_id) OR app.is_org_chair(org_id) OR (created_by = auth.uid()) OR (assigned_to = auth.uid()) OR ((group_id IS NOT NULL) AND ((EXISTS ( SELECT 1
   FROM public.profiles p
  WHERE ((p.id = auth.uid()) AND (p.group_id = workspace_tasks.group_id)))) OR (EXISTS ( SELECT 1
   FROM public.prof_groups pg
  WHERE ((pg.id = workspace_tasks.group_id) AND (pg.advisor_id = auth.uid())))))) OR ((project_id IS NOT NULL) AND (EXISTS ( SELECT 1
   FROM public.project_members pm
  WHERE ((pm.project_id = workspace_tasks.project_id) AND (pm.user_id = auth.uid()) AND (pm.status = 'active'::text))))))));


--
-- Name: SCHEMA app; Type: ACL; Schema: -; Owner: -
--

GRANT USAGE ON SCHEMA app TO anon;
GRANT USAGE ON SCHEMA app TO authenticated;
GRANT USAGE ON SCHEMA app TO service_role;


--
-- Name: SCHEMA public; Type: ACL; Schema: -; Owner: -
--

GRANT USAGE ON SCHEMA public TO anon;
GRANT USAGE ON SCHEMA public TO authenticated;
GRANT USAGE ON SCHEMA public TO service_role;


--
-- Name: FUNCTION academic_half_for(p_date date); Type: ACL; Schema: app; Owner: -
--

REVOKE ALL ON FUNCTION app.academic_half_for(p_date date) FROM PUBLIC;
GRANT ALL ON FUNCTION app.academic_half_for(p_date date) TO authenticated;
GRANT ALL ON FUNCTION app.academic_half_for(p_date date) TO service_role;


--
-- Name: FUNCTION academic_year_for(p_date date); Type: ACL; Schema: app; Owner: -
--

REVOKE ALL ON FUNCTION app.academic_year_for(p_date date) FROM PUBLIC;
GRANT ALL ON FUNCTION app.academic_year_for(p_date date) TO authenticated;
GRANT ALL ON FUNCTION app.academic_year_for(p_date date) TO service_role;


--
-- Name: FUNCTION active_org_id(); Type: ACL; Schema: app; Owner: -
--

REVOKE ALL ON FUNCTION app.active_org_id() FROM PUBLIC;
GRANT ALL ON FUNCTION app.active_org_id() TO authenticated;
GRANT ALL ON FUNCTION app.active_org_id() TO service_role;


--
-- Name: FUNCTION approval_signature(p_request uuid, p_stage smallint, p_attempt integer, p_approver uuid, p_decision public.leave_decision, p_comments text, p_decided_at timestamp with time zone, p_prev text); Type: ACL; Schema: app; Owner: -
--

REVOKE ALL ON FUNCTION app.approval_signature(p_request uuid, p_stage smallint, p_attempt integer, p_approver uuid, p_decision public.leave_decision, p_comments text, p_decided_at timestamp with time zone, p_prev text) FROM PUBLIC;
GRANT ALL ON FUNCTION app.approval_signature(p_request uuid, p_stage smallint, p_attempt integer, p_approver uuid, p_decision public.leave_decision, p_comments text, p_decided_at timestamp with time zone, p_prev text) TO authenticated;
GRANT ALL ON FUNCTION app.approval_signature(p_request uuid, p_stage smallint, p_attempt integer, p_approver uuid, p_decision public.leave_decision, p_comments text, p_decided_at timestamp with time zone, p_prev text) TO service_role;


--
-- Name: FUNCTION approval_signature_v1(p_request uuid, p_stage smallint, p_attempt integer, p_approver uuid, p_decision public.leave_decision, p_comments text, p_decided_at timestamp with time zone, p_prev text); Type: ACL; Schema: app; Owner: -
--

REVOKE ALL ON FUNCTION app.approval_signature_v1(p_request uuid, p_stage smallint, p_attempt integer, p_approver uuid, p_decision public.leave_decision, p_comments text, p_decided_at timestamp with time zone, p_prev text) FROM PUBLIC;


--
-- Name: FUNCTION approval_signature_v2(p_request uuid, p_stage smallint, p_attempt integer, p_approver uuid, p_decision public.leave_decision, p_comments text, p_decided_at timestamp with time zone, p_prev text, p_request_digest text); Type: ACL; Schema: app; Owner: -
--

REVOKE ALL ON FUNCTION app.approval_signature_v2(p_request uuid, p_stage smallint, p_attempt integer, p_approver uuid, p_decision public.leave_decision, p_comments text, p_decided_at timestamp with time zone, p_prev text, p_request_digest text) FROM PUBLIC;


--
-- Name: FUNCTION assert_seat_target(p_org uuid, p_role text, p_holder uuid, p_effective_on date); Type: ACL; Schema: app; Owner: -
--

REVOKE ALL ON FUNCTION app.assert_seat_target(p_org uuid, p_role text, p_holder uuid, p_effective_on date) FROM PUBLIC;
GRANT ALL ON FUNCTION app.assert_seat_target(p_org uuid, p_role text, p_holder uuid, p_effective_on date) TO service_role;


--
-- Name: FUNCTION can_access_portal(); Type: ACL; Schema: app; Owner: -
--

REVOKE ALL ON FUNCTION app.can_access_portal() FROM PUBLIC;
GRANT ALL ON FUNCTION app.can_access_portal() TO authenticated;
GRANT ALL ON FUNCTION app.can_access_portal() TO service_role;


--
-- Name: FUNCTION can_approve_conference(p_request uuid); Type: ACL; Schema: app; Owner: -
--

REVOKE ALL ON FUNCTION app.can_approve_conference(p_request uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION app.can_approve_conference(p_request uuid) TO authenticated;
GRANT ALL ON FUNCTION app.can_approve_conference(p_request uuid) TO service_role;


--
-- Name: FUNCTION can_approve_leave(p_request uuid); Type: ACL; Schema: app; Owner: -
--

REVOKE ALL ON FUNCTION app.can_approve_leave(p_request uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION app.can_approve_leave(p_request uuid) TO authenticated;
GRANT ALL ON FUNCTION app.can_approve_leave(p_request uuid) TO service_role;


--
-- Name: FUNCTION can_approve_leave_for(p_request uuid, p_actor uuid); Type: ACL; Schema: app; Owner: -
--

REVOKE ALL ON FUNCTION app.can_approve_leave_for(p_request uuid, p_actor uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION app.can_approve_leave_for(p_request uuid, p_actor uuid) TO authenticated;
GRANT ALL ON FUNCTION app.can_approve_leave_for(p_request uuid, p_actor uuid) TO service_role;


--
-- Name: FUNCTION can_grant_role(p_role text); Type: ACL; Schema: app; Owner: -
--

REVOKE ALL ON FUNCTION app.can_grant_role(p_role text) FROM PUBLIC;
GRANT ALL ON FUNCTION app.can_grant_role(p_role text) TO authenticated;
GRANT ALL ON FUNCTION app.can_grant_role(p_role text) TO service_role;


--
-- Name: FUNCTION can_manage_chat_channel(p_channel uuid); Type: ACL; Schema: app; Owner: -
--

REVOKE ALL ON FUNCTION app.can_manage_chat_channel(p_channel uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION app.can_manage_chat_channel(p_channel uuid) TO authenticated;
GRANT ALL ON FUNCTION app.can_manage_chat_channel(p_channel uuid) TO service_role;


--
-- Name: FUNCTION can_manage_event(p_event uuid); Type: ACL; Schema: app; Owner: -
--

REVOKE ALL ON FUNCTION app.can_manage_event(p_event uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION app.can_manage_event(p_event uuid) TO authenticated;
GRANT ALL ON FUNCTION app.can_manage_event(p_event uuid) TO service_role;


--
-- Name: FUNCTION can_manage_org(); Type: ACL; Schema: app; Owner: -
--

REVOKE ALL ON FUNCTION app.can_manage_org() FROM PUBLIC;
GRANT ALL ON FUNCTION app.can_manage_org() TO authenticated;
GRANT ALL ON FUNCTION app.can_manage_org() TO service_role;


--
-- Name: FUNCTION can_post_chat_channel(p_channel uuid); Type: ACL; Schema: app; Owner: -
--

REVOKE ALL ON FUNCTION app.can_post_chat_channel(p_channel uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION app.can_post_chat_channel(p_channel uuid) TO authenticated;
GRANT ALL ON FUNCTION app.can_post_chat_channel(p_channel uuid) TO service_role;


--
-- Name: FUNCTION can_view_announcement(p_announcement uuid); Type: ACL; Schema: app; Owner: -
--

REVOKE ALL ON FUNCTION app.can_view_announcement(p_announcement uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION app.can_view_announcement(p_announcement uuid) TO authenticated;
GRANT ALL ON FUNCTION app.can_view_announcement(p_announcement uuid) TO service_role;


--
-- Name: FUNCTION can_view_chat_channel(p_channel uuid); Type: ACL; Schema: app; Owner: -
--

REVOKE ALL ON FUNCTION app.can_view_chat_channel(p_channel uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION app.can_view_chat_channel(p_channel uuid) TO authenticated;
GRANT ALL ON FUNCTION app.can_view_chat_channel(p_channel uuid) TO service_role;


--
-- Name: FUNCTION can_view_chat_message(p_message uuid); Type: ACL; Schema: app; Owner: -
--

REVOKE ALL ON FUNCTION app.can_view_chat_message(p_message uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION app.can_view_chat_message(p_message uuid) TO authenticated;
GRANT ALL ON FUNCTION app.can_view_chat_message(p_message uuid) TO service_role;


--
-- Name: FUNCTION can_view_chat_team(p_team uuid); Type: ACL; Schema: app; Owner: -
--

REVOKE ALL ON FUNCTION app.can_view_chat_team(p_team uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION app.can_view_chat_team(p_team uuid) TO authenticated;
GRANT ALL ON FUNCTION app.can_view_chat_team(p_team uuid) TO service_role;


--
-- Name: FUNCTION can_view_conference(p_request uuid); Type: ACL; Schema: app; Owner: -
--

REVOKE ALL ON FUNCTION app.can_view_conference(p_request uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION app.can_view_conference(p_request uuid) TO authenticated;
GRANT ALL ON FUNCTION app.can_view_conference(p_request uuid) TO service_role;


--
-- Name: FUNCTION can_view_email(p_message uuid); Type: ACL; Schema: app; Owner: -
--

REVOKE ALL ON FUNCTION app.can_view_email(p_message uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION app.can_view_email(p_message uuid) TO authenticated;
GRANT ALL ON FUNCTION app.can_view_email(p_message uuid) TO service_role;


--
-- Name: FUNCTION can_view_event(p_event uuid); Type: ACL; Schema: app; Owner: -
--

REVOKE ALL ON FUNCTION app.can_view_event(p_event uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION app.can_view_event(p_event uuid) TO authenticated;
GRANT ALL ON FUNCTION app.can_view_event(p_event uuid) TO service_role;


--
-- Name: FUNCTION can_view_leave(p_request uuid); Type: ACL; Schema: app; Owner: -
--

REVOKE ALL ON FUNCTION app.can_view_leave(p_request uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION app.can_view_leave(p_request uuid) TO authenticated;
GRANT ALL ON FUNCTION app.can_view_leave(p_request uuid) TO service_role;


--
-- Name: FUNCTION can_view_project(p_project uuid); Type: ACL; Schema: app; Owner: -
--

REVOKE ALL ON FUNCTION app.can_view_project(p_project uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION app.can_view_project(p_project uuid) TO authenticated;
GRANT ALL ON FUNCTION app.can_view_project(p_project uuid) TO service_role;


--
-- Name: FUNCTION cancel_meeting(p_meeting_id uuid); Type: ACL; Schema: app; Owner: -
--

REVOKE ALL ON FUNCTION app.cancel_meeting(p_meeting_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION app.cancel_meeting(p_meeting_id uuid) TO authenticated;
GRANT ALL ON FUNCTION app.cancel_meeting(p_meeting_id uuid) TO service_role;


--
-- Name: FUNCTION chat_channel_from_path(p_name text); Type: ACL; Schema: app; Owner: -
--

REVOKE ALL ON FUNCTION app.chat_channel_from_path(p_name text) FROM PUBLIC;
GRANT ALL ON FUNCTION app.chat_channel_from_path(p_name text) TO authenticated;
GRANT ALL ON FUNCTION app.chat_channel_from_path(p_name text) TO service_role;


--
-- Name: FUNCTION chat_team_role(p_team uuid); Type: ACL; Schema: app; Owner: -
--

REVOKE ALL ON FUNCTION app.chat_team_role(p_team uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION app.chat_team_role(p_team uuid) TO authenticated;
GRANT ALL ON FUNCTION app.chat_team_role(p_team uuid) TO service_role;


--
-- Name: FUNCTION chat_unread_count(p_channel uuid); Type: ACL; Schema: app; Owner: -
--

REVOKE ALL ON FUNCTION app.chat_unread_count(p_channel uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION app.chat_unread_count(p_channel uuid) TO authenticated;
GRANT ALL ON FUNCTION app.chat_unread_count(p_channel uuid) TO service_role;


--
-- Name: FUNCTION complete_booking(p_booking_id uuid); Type: ACL; Schema: app; Owner: -
--

REVOKE ALL ON FUNCTION app.complete_booking(p_booking_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION app.complete_booking(p_booking_id uuid) TO authenticated;
GRANT ALL ON FUNCTION app.complete_booking(p_booking_id uuid) TO service_role;


--
-- Name: FUNCTION complete_meeting(p_meeting_id uuid); Type: ACL; Schema: app; Owner: -
--

REVOKE ALL ON FUNCTION app.complete_meeting(p_meeting_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION app.complete_meeting(p_meeting_id uuid) TO authenticated;
GRANT ALL ON FUNCTION app.complete_meeting(p_meeting_id uuid) TO service_role;


--
-- Name: FUNCTION compute_leave_days(); Type: ACL; Schema: app; Owner: -
--

REVOKE ALL ON FUNCTION app.compute_leave_days() FROM PUBLIC;
GRANT ALL ON FUNCTION app.compute_leave_days() TO authenticated;
GRANT ALL ON FUNCTION app.compute_leave_days() TO service_role;


--
-- Name: FUNCTION create_meeting(p_title text, p_agenda text, p_starts_at timestamp with time zone, p_ends_at timestamp with time zone, p_room_id uuid, p_join_url text, p_invitees uuid[]); Type: ACL; Schema: app; Owner: -
--

REVOKE ALL ON FUNCTION app.create_meeting(p_title text, p_agenda text, p_starts_at timestamp with time zone, p_ends_at timestamp with time zone, p_room_id uuid, p_join_url text, p_invitees uuid[]) FROM PUBLIC;
GRANT ALL ON FUNCTION app.create_meeting(p_title text, p_agenda text, p_starts_at timestamp with time zone, p_ends_at timestamp with time zone, p_room_id uuid, p_join_url text, p_invitees uuid[]) TO authenticated;
GRANT ALL ON FUNCTION app.create_meeting(p_title text, p_agenda text, p_starts_at timestamp with time zone, p_ends_at timestamp with time zone, p_room_id uuid, p_join_url text, p_invitees uuid[]) TO service_role;


--
-- Name: FUNCTION current_roles(); Type: ACL; Schema: app; Owner: -
--

REVOKE ALL ON FUNCTION app.current_roles() FROM PUBLIC;
GRANT ALL ON FUNCTION app.current_roles() TO authenticated;
GRANT ALL ON FUNCTION app.current_roles() TO service_role;


--
-- Name: FUNCTION default_org_id(); Type: ACL; Schema: app; Owner: -
--

REVOKE ALL ON FUNCTION app.default_org_id() FROM PUBLIC;
GRANT ALL ON FUNCTION app.default_org_id() TO authenticated;
GRANT ALL ON FUNCTION app.default_org_id() TO service_role;


--
-- Name: FUNCTION guard_last_super_admin(); Type: ACL; Schema: app; Owner: -
--

REVOKE ALL ON FUNCTION app.guard_last_super_admin() FROM PUBLIC;
GRANT ALL ON FUNCTION app.guard_last_super_admin() TO authenticated;
GRANT ALL ON FUNCTION app.guard_last_super_admin() TO service_role;


--
-- Name: FUNCTION guard_profile_columns(); Type: ACL; Schema: app; Owner: -
--

REVOKE ALL ON FUNCTION app.guard_profile_columns() FROM PUBLIC;
GRANT ALL ON FUNCTION app.guard_profile_columns() TO authenticated;
GRANT ALL ON FUNCTION app.guard_profile_columns() TO service_role;


--
-- Name: FUNCTION guard_profile_status(); Type: ACL; Schema: app; Owner: -
--

REVOKE ALL ON FUNCTION app.guard_profile_status() FROM PUBLIC;
GRANT ALL ON FUNCTION app.guard_profile_status() TO authenticated;
GRANT ALL ON FUNCTION app.guard_profile_status() TO service_role;


--
-- Name: FUNCTION has_active_student_access(p_user uuid); Type: ACL; Schema: app; Owner: -
--

REVOKE ALL ON FUNCTION app.has_active_student_access(p_user uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION app.has_active_student_access(p_user uuid) TO authenticated;
GRANT ALL ON FUNCTION app.has_active_student_access(p_user uuid) TO service_role;


--
-- Name: FUNCTION has_any(p_roles text[]); Type: ACL; Schema: app; Owner: -
--

REVOKE ALL ON FUNCTION app.has_any(p_roles text[]) FROM PUBLIC;
GRANT ALL ON FUNCTION app.has_any(p_roles text[]) TO authenticated;
GRANT ALL ON FUNCTION app.has_any(p_roles text[]) TO service_role;


--
-- Name: FUNCTION has_any_for(p_user uuid, p_roles text[]); Type: ACL; Schema: app; Owner: -
--

REVOKE ALL ON FUNCTION app.has_any_for(p_user uuid, p_roles text[]) FROM PUBLIC;
GRANT ALL ON FUNCTION app.has_any_for(p_user uuid, p_roles text[]) TO authenticated;
GRANT ALL ON FUNCTION app.has_any_for(p_user uuid, p_roles text[]) TO service_role;


--
-- Name: FUNCTION has_org_role(p_org uuid, p_role text); Type: ACL; Schema: app; Owner: -
--

REVOKE ALL ON FUNCTION app.has_org_role(p_org uuid, p_role text) FROM PUBLIC;
GRANT ALL ON FUNCTION app.has_org_role(p_org uuid, p_role text) TO authenticated;
GRANT ALL ON FUNCTION app.has_org_role(p_org uuid, p_role text) TO service_role;


--
-- Name: FUNCTION has_org_role_for(p_org uuid, p_role text, p_user uuid); Type: ACL; Schema: app; Owner: -
--

REVOKE ALL ON FUNCTION app.has_org_role_for(p_org uuid, p_role text, p_user uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION app.has_org_role_for(p_org uuid, p_role text, p_user uuid) TO authenticated;
GRANT ALL ON FUNCTION app.has_org_role_for(p_org uuid, p_role text, p_user uuid) TO service_role;


--
-- Name: FUNCTION has_role(p_role text); Type: ACL; Schema: app; Owner: -
--

REVOKE ALL ON FUNCTION app.has_role(p_role text) FROM PUBLIC;
GRANT ALL ON FUNCTION app.has_role(p_role text) TO authenticated;
GRANT ALL ON FUNCTION app.has_role(p_role text) TO service_role;


--
-- Name: FUNCTION has_role_for(p_user uuid, p_role text); Type: ACL; Schema: app; Owner: -
--

REVOKE ALL ON FUNCTION app.has_role_for(p_user uuid, p_role text) FROM PUBLIC;
GRANT ALL ON FUNCTION app.has_role_for(p_user uuid, p_role text) TO authenticated;
GRANT ALL ON FUNCTION app.has_role_for(p_user uuid, p_role text) TO service_role;


--
-- Name: FUNCTION is_advisor_delegate_for(p_student uuid); Type: ACL; Schema: app; Owner: -
--

REVOKE ALL ON FUNCTION app.is_advisor_delegate_for(p_student uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION app.is_advisor_delegate_for(p_student uuid) TO authenticated;
GRANT ALL ON FUNCTION app.is_advisor_delegate_for(p_student uuid) TO service_role;


--
-- Name: FUNCTION is_advisor_delegate_of(p_student uuid, p_actor uuid); Type: ACL; Schema: app; Owner: -
--

REVOKE ALL ON FUNCTION app.is_advisor_delegate_of(p_student uuid, p_actor uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION app.is_advisor_delegate_of(p_student uuid, p_actor uuid) TO authenticated;
GRANT ALL ON FUNCTION app.is_advisor_delegate_of(p_student uuid, p_actor uuid) TO service_role;


--
-- Name: FUNCTION is_advisor_of(p_student uuid); Type: ACL; Schema: app; Owner: -
--

REVOKE ALL ON FUNCTION app.is_advisor_of(p_student uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION app.is_advisor_of(p_student uuid) TO authenticated;
GRANT ALL ON FUNCTION app.is_advisor_of(p_student uuid) TO service_role;


--
-- Name: FUNCTION is_chair_delegate(); Type: ACL; Schema: app; Owner: -
--

REVOKE ALL ON FUNCTION app.is_chair_delegate() FROM PUBLIC;
GRANT ALL ON FUNCTION app.is_chair_delegate() TO authenticated;
GRANT ALL ON FUNCTION app.is_chair_delegate() TO service_role;


--
-- Name: FUNCTION is_chair_delegate_for(p_actor uuid); Type: ACL; Schema: app; Owner: -
--

REVOKE ALL ON FUNCTION app.is_chair_delegate_for(p_actor uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION app.is_chair_delegate_for(p_actor uuid) TO authenticated;
GRANT ALL ON FUNCTION app.is_chair_delegate_for(p_actor uuid) TO service_role;


--
-- Name: FUNCTION is_delegate_for(p_user uuid); Type: ACL; Schema: app; Owner: -
--

REVOKE ALL ON FUNCTION app.is_delegate_for(p_user uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION app.is_delegate_for(p_user uuid) TO authenticated;
GRANT ALL ON FUNCTION app.is_delegate_for(p_user uuid) TO service_role;


--
-- Name: FUNCTION is_member(); Type: ACL; Schema: app; Owner: -
--

REVOKE ALL ON FUNCTION app.is_member() FROM PUBLIC;
GRANT ALL ON FUNCTION app.is_member() TO authenticated;
GRANT ALL ON FUNCTION app.is_member() TO service_role;


--
-- Name: FUNCTION is_member_for(p_user uuid); Type: ACL; Schema: app; Owner: -
--

REVOKE ALL ON FUNCTION app.is_member_for(p_user uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION app.is_member_for(p_user uuid) TO authenticated;
GRANT ALL ON FUNCTION app.is_member_for(p_user uuid) TO service_role;


--
-- Name: FUNCTION is_org_chair(p_org uuid); Type: ACL; Schema: app; Owner: -
--

REVOKE ALL ON FUNCTION app.is_org_chair(p_org uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION app.is_org_chair(p_org uuid) TO authenticated;
GRANT ALL ON FUNCTION app.is_org_chair(p_org uuid) TO service_role;


--
-- Name: FUNCTION is_org_member(p_org uuid); Type: ACL; Schema: app; Owner: -
--

REVOKE ALL ON FUNCTION app.is_org_member(p_org uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION app.is_org_member(p_org uuid) TO authenticated;
GRANT ALL ON FUNCTION app.is_org_member(p_org uuid) TO service_role;


--
-- Name: FUNCTION is_org_office(p_org uuid); Type: ACL; Schema: app; Owner: -
--

REVOKE ALL ON FUNCTION app.is_org_office(p_org uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION app.is_org_office(p_org uuid) TO authenticated;
GRANT ALL ON FUNCTION app.is_org_office(p_org uuid) TO service_role;


--
-- Name: FUNCTION is_primary_guide_of_for(p_student uuid, p_actor uuid); Type: ACL; Schema: app; Owner: -
--

REVOKE ALL ON FUNCTION app.is_primary_guide_of_for(p_student uuid, p_actor uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION app.is_primary_guide_of_for(p_student uuid, p_actor uuid) TO authenticated;
GRANT ALL ON FUNCTION app.is_primary_guide_of_for(p_student uuid, p_actor uuid) TO service_role;


--
-- Name: FUNCTION is_project_lead(p_project uuid); Type: ACL; Schema: app; Owner: -
--

REVOKE ALL ON FUNCTION app.is_project_lead(p_project uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION app.is_project_lead(p_project uuid) TO authenticated;
GRANT ALL ON FUNCTION app.is_project_lead(p_project uuid) TO service_role;


--
-- Name: FUNCTION ist_end_of_day(p_date date); Type: ACL; Schema: app; Owner: -
--

REVOKE ALL ON FUNCTION app.ist_end_of_day(p_date date) FROM PUBLIC;
GRANT ALL ON FUNCTION app.ist_end_of_day(p_date date) TO authenticated;
GRANT ALL ON FUNCTION app.ist_end_of_day(p_date date) TO service_role;


--
-- Name: FUNCTION ist_start_of_day(p_date date); Type: ACL; Schema: app; Owner: -
--

REVOKE ALL ON FUNCTION app.ist_start_of_day(p_date date) FROM PUBLIC;
GRANT ALL ON FUNCTION app.ist_start_of_day(p_date date) TO authenticated;
GRANT ALL ON FUNCTION app.ist_start_of_day(p_date date) TO service_role;


--
-- Name: FUNCTION leave_balance_bucket(p_status public.leave_status); Type: ACL; Schema: app; Owner: -
--

REVOKE ALL ON FUNCTION app.leave_balance_bucket(p_status public.leave_status) FROM PUBLIC;
GRANT ALL ON FUNCTION app.leave_balance_bucket(p_status public.leave_status) TO authenticated;
GRANT ALL ON FUNCTION app.leave_balance_bucket(p_status public.leave_status) TO service_role;


--
-- Name: FUNCTION leave_request_digest(p_request uuid); Type: ACL; Schema: app; Owner: -
--

REVOKE ALL ON FUNCTION app.leave_request_digest(p_request uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION app.leave_request_digest(p_request uuid) TO authenticated;
GRANT ALL ON FUNCTION app.leave_request_digest(p_request uuid) TO service_role;


--
-- Name: FUNCTION my_email(); Type: ACL; Schema: app; Owner: -
--

REVOKE ALL ON FUNCTION app.my_email() FROM PUBLIC;
GRANT ALL ON FUNCTION app.my_email() TO authenticated;
GRANT ALL ON FUNCTION app.my_email() TO service_role;


--
-- Name: FUNCTION my_org_ids(); Type: ACL; Schema: app; Owner: -
--

REVOKE ALL ON FUNCTION app.my_org_ids() FROM PUBLIC;
GRANT ALL ON FUNCTION app.my_org_ids() TO authenticated;
GRANT ALL ON FUNCTION app.my_org_ids() TO service_role;


--
-- Name: FUNCTION next_ref(p_prefix text, p_year integer); Type: ACL; Schema: app; Owner: -
--

REVOKE ALL ON FUNCTION app.next_ref(p_prefix text, p_year integer) FROM PUBLIC;
GRANT ALL ON FUNCTION app.next_ref(p_prefix text, p_year integer) TO authenticated;
GRANT ALL ON FUNCTION app.next_ref(p_prefix text, p_year integer) TO service_role;


--
-- Name: FUNCTION notify_security_event(p_user_id uuid, p_org_id uuid, p_event_key text, p_title text, p_body text, p_deep_link text, p_record_type text, p_record_id uuid); Type: ACL; Schema: app; Owner: -
--

REVOKE ALL ON FUNCTION app.notify_security_event(p_user_id uuid, p_org_id uuid, p_event_key text, p_title text, p_body text, p_deep_link text, p_record_type text, p_record_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION app.notify_security_event(p_user_id uuid, p_org_id uuid, p_event_key text, p_title text, p_body text, p_deep_link text, p_record_type text, p_record_id uuid) TO authenticated;
GRANT ALL ON FUNCTION app.notify_security_event(p_user_id uuid, p_org_id uuid, p_event_key text, p_title text, p_body text, p_deep_link text, p_record_type text, p_record_id uuid) TO service_role;


--
-- Name: FUNCTION org_chair_email(p_org uuid); Type: ACL; Schema: app; Owner: -
--

REVOKE ALL ON FUNCTION app.org_chair_email(p_org uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION app.org_chair_email(p_org uuid) TO authenticated;
GRANT ALL ON FUNCTION app.org_chair_email(p_org uuid) TO service_role;


--
-- Name: FUNCTION org_office_email(p_org uuid); Type: ACL; Schema: app; Owner: -
--

REVOKE ALL ON FUNCTION app.org_office_email(p_org uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION app.org_office_email(p_org uuid) TO authenticated;
GRANT ALL ON FUNCTION app.org_office_email(p_org uuid) TO service_role;


--
-- Name: FUNCTION platform_break_glass_active(); Type: ACL; Schema: app; Owner: -
--

REVOKE ALL ON FUNCTION app.platform_break_glass_active() FROM PUBLIC;
GRANT ALL ON FUNCTION app.platform_break_glass_active() TO authenticated;
GRANT ALL ON FUNCTION app.platform_break_glass_active() TO service_role;


--
-- Name: FUNCTION primary_role_for(p_user uuid); Type: ACL; Schema: app; Owner: -
--

REVOKE ALL ON FUNCTION app.primary_role_for(p_user uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION app.primary_role_for(p_user uuid) TO authenticated;
GRANT ALL ON FUNCTION app.primary_role_for(p_user uuid) TO service_role;


--
-- Name: FUNCTION queue_security_email(p_user_id uuid, p_org_id uuid, p_event_key text, p_title text, p_body text, p_deep_link text); Type: ACL; Schema: app; Owner: -
--

REVOKE ALL ON FUNCTION app.queue_security_email(p_user_id uuid, p_org_id uuid, p_event_key text, p_title text, p_body text, p_deep_link text) FROM PUBLIC;
GRANT ALL ON FUNCTION app.queue_security_email(p_user_id uuid, p_org_id uuid, p_event_key text, p_title text, p_body text, p_deep_link text) TO authenticated;
GRANT ALL ON FUNCTION app.queue_security_email(p_user_id uuid, p_org_id uuid, p_event_key text, p_title text, p_body text, p_deep_link text) TO service_role;


--
-- Name: FUNCTION rank(); Type: ACL; Schema: app; Owner: -
--

REVOKE ALL ON FUNCTION app.rank() FROM PUBLIC;
GRANT ALL ON FUNCTION app.rank() TO authenticated;
GRANT ALL ON FUNCTION app.rank() TO service_role;


--
-- Name: FUNCTION request_org_id(); Type: ACL; Schema: app; Owner: -
--

REVOKE ALL ON FUNCTION app.request_org_id() FROM PUBLIC;
GRANT ALL ON FUNCTION app.request_org_id() TO authenticated;
GRANT ALL ON FUNCTION app.request_org_id() TO service_role;


--
-- Name: FUNCTION roles(p_user uuid); Type: ACL; Schema: app; Owner: -
--

REVOKE ALL ON FUNCTION app.roles(p_user uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION app.roles(p_user uuid) TO authenticated;
GRANT ALL ON FUNCTION app.roles(p_user uuid) TO service_role;


--
-- Name: FUNCTION set_approval_signature(); Type: ACL; Schema: app; Owner: -
--

REVOKE ALL ON FUNCTION app.set_approval_signature() FROM PUBLIC;
GRANT ALL ON FUNCTION app.set_approval_signature() TO authenticated;
GRANT ALL ON FUNCTION app.set_approval_signature() TO service_role;


--
-- Name: FUNCTION set_audit_hash(); Type: ACL; Schema: app; Owner: -
--

REVOKE ALL ON FUNCTION app.set_audit_hash() FROM PUBLIC;
GRANT ALL ON FUNCTION app.set_audit_hash() TO authenticated;
GRANT ALL ON FUNCTION app.set_audit_hash() TO service_role;


--
-- Name: FUNCTION set_email_hash(); Type: ACL; Schema: app; Owner: -
--

REVOKE ALL ON FUNCTION app.set_email_hash() FROM PUBLIC;
GRANT ALL ON FUNCTION app.set_email_hash() TO authenticated;
GRANT ALL ON FUNCTION app.set_email_hash() TO service_role;


--
-- Name: FUNCTION set_leave_ref(); Type: ACL; Schema: app; Owner: -
--

REVOKE ALL ON FUNCTION app.set_leave_ref() FROM PUBLIC;
GRANT ALL ON FUNCTION app.set_leave_ref() TO authenticated;
GRANT ALL ON FUNCTION app.set_leave_ref() TO service_role;


--
-- Name: FUNCTION set_updated_at(); Type: ACL; Schema: app; Owner: -
--

REVOKE ALL ON FUNCTION app.set_updated_at() FROM PUBLIC;
GRANT ALL ON FUNCTION app.set_updated_at() TO authenticated;
GRANT ALL ON FUNCTION app.set_updated_at() TO service_role;


--
-- Name: FUNCTION sync_leave_balance(); Type: ACL; Schema: app; Owner: -
--

REVOKE ALL ON FUNCTION app.sync_leave_balance() FROM PUBLIC;
GRANT ALL ON FUNCTION app.sync_leave_balance() TO authenticated;
GRANT ALL ON FUNCTION app.sync_leave_balance() TO service_role;


--
-- Name: FUNCTION sync_legacy_seat_marker(p_org uuid, p_role text, p_holder uuid, p_actor uuid, p_outgoing uuid[]); Type: ACL; Schema: app; Owner: -
--

REVOKE ALL ON FUNCTION app.sync_legacy_seat_marker(p_org uuid, p_role text, p_holder uuid, p_actor uuid, p_outgoing uuid[]) FROM PUBLIC;


--
-- Name: FUNCTION update_meeting(p_meeting_id uuid, p_title text, p_agenda text, p_starts_at timestamp with time zone, p_ends_at timestamp with time zone, p_room_id uuid, p_join_url text, p_invitees uuid[]); Type: ACL; Schema: app; Owner: -
--

REVOKE ALL ON FUNCTION app.update_meeting(p_meeting_id uuid, p_title text, p_agenda text, p_starts_at timestamp with time zone, p_ends_at timestamp with time zone, p_room_id uuid, p_join_url text, p_invitees uuid[]) FROM PUBLIC;
GRANT ALL ON FUNCTION app.update_meeting(p_meeting_id uuid, p_title text, p_agenda text, p_starts_at timestamp with time zone, p_ends_at timestamp with time zone, p_room_id uuid, p_join_url text, p_invitees uuid[]) TO authenticated;
GRANT ALL ON FUNCTION app.update_meeting(p_meeting_id uuid, p_title text, p_agenda text, p_starts_at timestamp with time zone, p_ends_at timestamp with time zone, p_room_id uuid, p_join_url text, p_invitees uuid[]) TO service_role;


--
-- Name: FUNCTION user_org_id(p_user uuid); Type: ACL; Schema: app; Owner: -
--

REVOKE ALL ON FUNCTION app.user_org_id(p_user uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION app.user_org_id(p_user uuid) TO authenticated;
GRANT ALL ON FUNCTION app.user_org_id(p_user uuid) TO service_role;


--
-- Name: FUNCTION validate_leave_submission(p_request uuid); Type: ACL; Schema: app; Owner: -
--

REVOKE ALL ON FUNCTION app.validate_leave_submission(p_request uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION app.validate_leave_submission(p_request uuid) TO authenticated;
GRANT ALL ON FUNCTION app.validate_leave_submission(p_request uuid) TO service_role;


--
-- Name: FUNCTION write_leave_audit(p_actor uuid, p_action text, p_request uuid, p_org uuid, p_before jsonb, p_after jsonb, p_ip_hash text, p_ua_hash text); Type: ACL; Schema: app; Owner: -
--

REVOKE ALL ON FUNCTION app.write_leave_audit(p_actor uuid, p_action text, p_request uuid, p_org uuid, p_before jsonb, p_after jsonb, p_ip_hash text, p_ua_hash text) FROM PUBLIC;


--
-- Name: FUNCTION app_transfer_org_seat(p_org uuid, p_role text, p_holder uuid, p_effective_on date, p_reason text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.app_transfer_org_seat(p_org uuid, p_role text, p_holder uuid, p_effective_on date, p_reason text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.app_transfer_org_seat(p_org uuid, p_role text, p_holder uuid, p_effective_on date, p_reason text) TO service_role;


--
-- Name: FUNCTION apply_leave_exemption(p_request uuid, p_exempt_days numeric); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.apply_leave_exemption(p_request uuid, p_exempt_days numeric) FROM PUBLIC;
GRANT ALL ON FUNCTION public.apply_leave_exemption(p_request uuid, p_exempt_days numeric) TO authenticated;
GRANT ALL ON FUNCTION public.apply_leave_exemption(p_request uuid, p_exempt_days numeric) TO service_role;


--
-- Name: FUNCTION assign_ta_guide(p_scholar uuid, p_guide uuid, p_reason text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.assign_ta_guide(p_scholar uuid, p_guide uuid, p_reason text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.assign_ta_guide(p_scholar uuid, p_guide uuid, p_reason text) TO authenticated;
GRANT ALL ON FUNCTION public.assign_ta_guide(p_scholar uuid, p_guide uuid, p_reason text) TO service_role;


--
-- Name: FUNCTION assign_ta_incharge(p_holder uuid, p_starts_on date, p_notes text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.assign_ta_incharge(p_holder uuid, p_starts_on date, p_notes text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.assign_ta_incharge(p_holder uuid, p_starts_on date, p_notes text) TO authenticated;
GRANT ALL ON FUNCTION public.assign_ta_incharge(p_holder uuid, p_starts_on date, p_notes text) TO service_role;


--
-- Name: FUNCTION can_decide_leave(p_request uuid, p_actor uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.can_decide_leave(p_request uuid, p_actor uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.can_decide_leave(p_request uuid, p_actor uuid) TO authenticated;
GRANT ALL ON FUNCTION public.can_decide_leave(p_request uuid, p_actor uuid) TO service_role;


--
-- Name: FUNCTION can_manage_org(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.can_manage_org() FROM PUBLIC;
GRANT ALL ON FUNCTION public.can_manage_org() TO authenticated;
GRANT ALL ON FUNCTION public.can_manage_org() TO service_role;


--
-- Name: FUNCTION can_manage_ta(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.can_manage_ta() FROM PUBLIC;
GRANT ALL ON FUNCTION public.can_manage_ta() TO authenticated;
GRANT ALL ON FUNCTION public.can_manage_ta() TO service_role;


--
-- Name: FUNCTION cancel_meeting(p_meeting_id uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.cancel_meeting(p_meeting_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.cancel_meeting(p_meeting_id uuid) TO authenticated;
GRANT ALL ON FUNCTION public.cancel_meeting(p_meeting_id uuid) TO service_role;


--
-- Name: FUNCTION chat_unread_count(p_channel uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.chat_unread_count(p_channel uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.chat_unread_count(p_channel uuid) TO authenticated;
GRANT ALL ON FUNCTION public.chat_unread_count(p_channel uuid) TO service_role;


--
-- Name: FUNCTION claim_window_open(p_user uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.claim_window_open(p_user uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.claim_window_open(p_user uuid) TO authenticated;
GRANT ALL ON FUNCTION public.claim_window_open(p_user uuid) TO service_role;


--
-- Name: FUNCTION complete_booking(p_booking_id uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.complete_booking(p_booking_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.complete_booking(p_booking_id uuid) TO authenticated;
GRANT ALL ON FUNCTION public.complete_booking(p_booking_id uuid) TO service_role;


--
-- Name: FUNCTION complete_meeting(p_meeting_id uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.complete_meeting(p_meeting_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.complete_meeting(p_meeting_id uuid) TO authenticated;
GRANT ALL ON FUNCTION public.complete_meeting(p_meeting_id uuid) TO service_role;


--
-- Name: FUNCTION consume_rate_limit(p_bucket text, p_key text, p_limit integer, p_window_seconds integer); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.consume_rate_limit(p_bucket text, p_key text, p_limit integer, p_window_seconds integer) FROM PUBLIC;
GRANT ALL ON FUNCTION public.consume_rate_limit(p_bucket text, p_key text, p_limit integer, p_window_seconds integer) TO service_role;


--
-- Name: FUNCTION create_meeting(p_title text, p_agenda text, p_starts_at timestamp with time zone, p_ends_at timestamp with time zone, p_room_id uuid, p_join_url text, p_invitees uuid[]); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.create_meeting(p_title text, p_agenda text, p_starts_at timestamp with time zone, p_ends_at timestamp with time zone, p_room_id uuid, p_join_url text, p_invitees uuid[]) FROM PUBLIC;
GRANT ALL ON FUNCTION public.create_meeting(p_title text, p_agenda text, p_starts_at timestamp with time zone, p_ends_at timestamp with time zone, p_room_id uuid, p_join_url text, p_invitees uuid[]) TO authenticated;
GRANT ALL ON FUNCTION public.create_meeting(p_title text, p_agenda text, p_starts_at timestamp with time zone, p_ends_at timestamp with time zone, p_room_id uuid, p_join_url text, p_invitees uuid[]) TO service_role;


--
-- Name: FUNCTION dashboard_summary(p_user uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.dashboard_summary(p_user uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.dashboard_summary(p_user uuid) TO authenticated;
GRANT ALL ON FUNCTION public.dashboard_summary(p_user uuid) TO service_role;


--
-- Name: FUNCTION decide_leave(p_request uuid, p_decision text, p_comments text, p_source text, p_actor uuid, p_ip_hash text, p_ua_hash text, p_nonce text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.decide_leave(p_request uuid, p_decision text, p_comments text, p_source text, p_actor uuid, p_ip_hash text, p_ua_hash text, p_nonce text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.decide_leave(p_request uuid, p_decision text, p_comments text, p_source text, p_actor uuid, p_ip_hash text, p_ua_hash text, p_nonce text) TO authenticated;
GRANT ALL ON FUNCTION public.decide_leave(p_request uuid, p_decision text, p_comments text, p_source text, p_actor uuid, p_ip_hash text, p_ua_hash text, p_nonce text) TO service_role;


--
-- Name: FUNCTION end_platform_break_glass(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.end_platform_break_glass() FROM PUBLIC;
GRANT ALL ON FUNCTION public.end_platform_break_glass() TO authenticated;
GRANT ALL ON FUNCTION public.end_platform_break_glass() TO service_role;


--
-- Name: FUNCTION expire_abandoned_onboarding(p_older_than interval); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.expire_abandoned_onboarding(p_older_than interval) FROM PUBLIC;
GRANT ALL ON FUNCTION public.expire_abandoned_onboarding(p_older_than interval) TO service_role;


--
-- Name: FUNCTION expire_abandoned_onboarding(p_older_than interval, p_org uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.expire_abandoned_onboarding(p_older_than interval, p_org uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.expire_abandoned_onboarding(p_older_than interval, p_org uuid) TO service_role;


--
-- Name: FUNCTION is_frozen(p_module text, p_user uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.is_frozen(p_module text, p_user uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.is_frozen(p_module text, p_user uuid) TO authenticated;
GRANT ALL ON FUNCTION public.is_frozen(p_module text, p_user uuid) TO service_role;


--
-- Name: FUNCTION is_project_lead_of(p_lead uuid, p_member uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.is_project_lead_of(p_lead uuid, p_member uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.is_project_lead_of(p_lead uuid, p_member uuid) TO authenticated;
GRANT ALL ON FUNCTION public.is_project_lead_of(p_lead uuid, p_member uuid) TO service_role;


--
-- Name: FUNCTION is_ta_incharge(p_user uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.is_ta_incharge(p_user uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.is_ta_incharge(p_user uuid) TO authenticated;
GRANT ALL ON FUNCTION public.is_ta_incharge(p_user uuid) TO service_role;


--
-- Name: FUNCTION leave_applicant_is_faculty(p_user uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.leave_applicant_is_faculty(p_user uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.leave_applicant_is_faculty(p_user uuid) TO authenticated;
GRANT ALL ON FUNCTION public.leave_applicant_is_faculty(p_user uuid) TO service_role;


--
-- Name: FUNCTION leave_authority_route(p_user uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.leave_authority_route(p_user uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.leave_authority_route(p_user uuid) TO authenticated;
GRANT ALL ON FUNCTION public.leave_authority_route(p_user uuid) TO service_role;


--
-- Name: FUNCTION leave_balance_for(p_user uuid, p_year text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.leave_balance_for(p_user uuid, p_year text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.leave_balance_for(p_user uuid, p_year text) TO authenticated;
GRANT ALL ON FUNCTION public.leave_balance_for(p_user uuid, p_year text) TO service_role;


--
-- Name: FUNCTION leave_concurrences_for(p_request uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.leave_concurrences_for(p_request uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.leave_concurrences_for(p_request uuid) TO authenticated;
GRANT ALL ON FUNCTION public.leave_concurrences_for(p_request uuid) TO service_role;


--
-- Name: FUNCTION leave_faculty_ids(p_users uuid[]); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.leave_faculty_ids(p_users uuid[]) FROM PUBLIC;
GRANT ALL ON FUNCTION public.leave_faculty_ids(p_users uuid[]) TO authenticated;
GRANT ALL ON FUNCTION public.leave_faculty_ids(p_users uuid[]) TO service_role;


--
-- Name: FUNCTION leave_routes_for(p_users uuid[]); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.leave_routes_for(p_users uuid[]) FROM PUBLIC;
GRANT ALL ON FUNCTION public.leave_routes_for(p_users uuid[]) TO authenticated;
GRANT ALL ON FUNCTION public.leave_routes_for(p_users uuid[]) TO service_role;


--
-- Name: FUNCTION project_lead_for(p_member uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.project_lead_for(p_member uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.project_lead_for(p_member uuid) TO authenticated;
GRANT ALL ON FUNCTION public.project_lead_for(p_member uuid) TO service_role;


--
-- Name: FUNCTION record_leave_concurrence(p_request uuid, p_kind text, p_decision text, p_comments text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.record_leave_concurrence(p_request uuid, p_kind text, p_decision text, p_comments text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.record_leave_concurrence(p_request uuid, p_kind text, p_decision text, p_comments text) TO authenticated;
GRANT ALL ON FUNCTION public.record_leave_concurrence(p_request uuid, p_kind text, p_decision text, p_comments text) TO service_role;


--
-- Name: FUNCTION register_onboarding_otp_attempt(p_id uuid, p_hash text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.register_onboarding_otp_attempt(p_id uuid, p_hash text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.register_onboarding_otp_attempt(p_id uuid, p_hash text) TO service_role;


--
-- Name: FUNCTION report_cycle_open(p_scholar uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.report_cycle_open(p_scholar uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.report_cycle_open(p_scholar uuid) TO authenticated;
GRANT ALL ON FUNCTION public.report_cycle_open(p_scholar uuid) TO service_role;


--
-- Name: FUNCTION request_platform_break_glass(p_reason text, p_minutes integer); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.request_platform_break_glass(p_reason text, p_minutes integer) FROM PUBLIC;
GRANT ALL ON FUNCTION public.request_platform_break_glass(p_reason text, p_minutes integer) TO authenticated;
GRANT ALL ON FUNCTION public.request_platform_break_glass(p_reason text, p_minutes integer) TO service_role;


--
-- Name: FUNCTION review_window_open(p_kind text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.review_window_open(p_kind text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.review_window_open(p_kind text) TO authenticated;
GRANT ALL ON FUNCTION public.review_window_open(p_kind text) TO service_role;


--
-- Name: FUNCTION set_account_status(p_user uuid, p_status public.profile_status, p_reason text, p_expected_status public.profile_status); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.set_account_status(p_user uuid, p_status public.profile_status, p_reason text, p_expected_status public.profile_status) FROM PUBLIC;
GRANT ALL ON FUNCTION public.set_account_status(p_user uuid, p_status public.profile_status, p_reason text, p_expected_status public.profile_status) TO authenticated;
GRANT ALL ON FUNCTION public.set_account_status(p_user uuid, p_status public.profile_status, p_reason text, p_expected_status public.profile_status) TO service_role;


--
-- Name: FUNCTION set_org_active(p_org uuid, p_active boolean, p_reason text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.set_org_active(p_org uuid, p_active boolean, p_reason text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.set_org_active(p_org uuid, p_active boolean, p_reason text) TO authenticated;
GRANT ALL ON FUNCTION public.set_org_active(p_org uuid, p_active boolean, p_reason text) TO service_role;


--
-- Name: FUNCTION setup_org(p_code text, p_name text, p_kind text, p_parent uuid, p_logo_path text, p_office_holder uuid, p_chair_holder uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.setup_org(p_code text, p_name text, p_kind text, p_parent uuid, p_logo_path text, p_office_holder uuid, p_chair_holder uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.setup_org(p_code text, p_name text, p_kind text, p_parent uuid, p_logo_path text, p_office_holder uuid, p_chair_holder uuid) TO authenticated;
GRANT ALL ON FUNCTION public.setup_org(p_code text, p_name text, p_kind text, p_parent uuid, p_logo_path text, p_office_holder uuid, p_chair_holder uuid) TO service_role;


--
-- Name: FUNCTION submit_leave(p_request uuid, p_starts_on date, p_ends_on date, p_reason text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.submit_leave(p_request uuid, p_starts_on date, p_ends_on date, p_reason text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.submit_leave(p_request uuid, p_starts_on date, p_ends_on date, p_reason text) TO authenticated;
GRANT ALL ON FUNCTION public.submit_leave(p_request uuid, p_starts_on date, p_ends_on date, p_reason text) TO service_role;


--
-- Name: FUNCTION transfer_chair(p_target uuid, p_reason text, p_org uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.transfer_chair(p_target uuid, p_reason text, p_org uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.transfer_chair(p_target uuid, p_reason text, p_org uuid) TO authenticated;
GRANT ALL ON FUNCTION public.transfer_chair(p_target uuid, p_reason text, p_org uuid) TO service_role;


--
-- Name: FUNCTION transfer_org_seat(p_org uuid, p_role text, p_holder uuid, p_effective_on date, p_reason text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.transfer_org_seat(p_org uuid, p_role text, p_holder uuid, p_effective_on date, p_reason text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.transfer_org_seat(p_org uuid, p_role text, p_holder uuid, p_effective_on date, p_reason text) TO authenticated;
GRANT ALL ON FUNCTION public.transfer_org_seat(p_org uuid, p_role text, p_holder uuid, p_effective_on date, p_reason text) TO service_role;


--
-- Name: FUNCTION update_meeting(p_meeting_id uuid, p_title text, p_agenda text, p_starts_at timestamp with time zone, p_ends_at timestamp with time zone, p_room_id uuid, p_join_url text, p_invitees uuid[]); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.update_meeting(p_meeting_id uuid, p_title text, p_agenda text, p_starts_at timestamp with time zone, p_ends_at timestamp with time zone, p_room_id uuid, p_join_url text, p_invitees uuid[]) FROM PUBLIC;
GRANT ALL ON FUNCTION public.update_meeting(p_meeting_id uuid, p_title text, p_agenda text, p_starts_at timestamp with time zone, p_ends_at timestamp with time zone, p_room_id uuid, p_join_url text, p_invitees uuid[]) TO authenticated;
GRANT ALL ON FUNCTION public.update_meeting(p_meeting_id uuid, p_title text, p_agenda text, p_starts_at timestamp with time zone, p_ends_at timestamp with time zone, p_room_id uuid, p_join_url text, p_invitees uuid[]) TO service_role;


--
-- Name: FUNCTION verify_approval_chain(p_request uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.verify_approval_chain(p_request uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.verify_approval_chain(p_request uuid) TO authenticated;
GRANT ALL ON FUNCTION public.verify_approval_chain(p_request uuid) TO service_role;


--
-- Name: FUNCTION withdraw_leave(p_request uuid, p_reason text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.withdraw_leave(p_request uuid, p_reason text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.withdraw_leave(p_request uuid, p_reason text) TO authenticated;
GRANT ALL ON FUNCTION public.withdraw_leave(p_request uuid, p_reason text) TO service_role;


--
-- Name: FUNCTION write_audit(p_action text, p_entity_type text, p_entity_id text, p_before jsonb, p_after jsonb, p_org_id uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.write_audit(p_action text, p_entity_type text, p_entity_id text, p_before jsonb, p_after jsonb, p_org_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.write_audit(p_action text, p_entity_type text, p_entity_id text, p_before jsonb, p_after jsonb, p_org_id uuid) TO authenticated;
GRANT ALL ON FUNCTION public.write_audit(p_action text, p_entity_type text, p_entity_id text, p_before jsonb, p_after jsonb, p_org_id uuid) TO service_role;


--
-- Name: TABLE academic_calendar_items; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.academic_calendar_items TO authenticated;
GRANT ALL ON TABLE public.academic_calendar_items TO service_role;


--
-- Name: TABLE advisor_assignments; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.advisor_assignments TO authenticated;
GRANT ALL ON TABLE public.advisor_assignments TO service_role;


--
-- Name: TABLE announcement_reads; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.announcement_reads TO authenticated;
GRANT ALL ON TABLE public.announcement_reads TO service_role;


--
-- Name: TABLE announcement_targets; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.announcement_targets TO authenticated;
GRANT ALL ON TABLE public.announcement_targets TO service_role;


--
-- Name: TABLE announcements; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.announcements TO authenticated;
GRANT ALL ON TABLE public.announcements TO service_role;


--
-- Name: TABLE app_settings; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.app_settings TO authenticated;
GRANT ALL ON TABLE public.app_settings TO service_role;


--
-- Name: TABLE audit_log; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT ON TABLE public.audit_log TO authenticated;
GRANT ALL ON TABLE public.audit_log TO service_role;


--
-- Name: SEQUENCE audit_log_id_seq; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,USAGE ON SEQUENCE public.audit_log_id_seq TO authenticated;
GRANT ALL ON SEQUENCE public.audit_log_id_seq TO service_role;


--
-- Name: TABLE auth_events; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT ON TABLE public.auth_events TO authenticated;
GRANT ALL ON TABLE public.auth_events TO service_role;


--
-- Name: SEQUENCE auth_events_id_seq; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,USAGE ON SEQUENCE public.auth_events_id_seq TO authenticated;
GRANT ALL ON SEQUENCE public.auth_events_id_seq TO service_role;


--
-- Name: TABLE booking_invites; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,UPDATE ON TABLE public.booking_invites TO authenticated;
GRANT ALL ON TABLE public.booking_invites TO service_role;


--
-- Name: TABLE bug_reports; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,UPDATE ON TABLE public.bug_reports TO authenticated;
GRANT ALL ON TABLE public.bug_reports TO service_role;


--
-- Name: TABLE calendar_subscriptions; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.calendar_subscriptions TO authenticated;
GRANT ALL ON TABLE public.calendar_subscriptions TO service_role;


--
-- Name: TABLE chat_attachments; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT ON TABLE public.chat_attachments TO authenticated;
GRANT ALL ON TABLE public.chat_attachments TO service_role;


--
-- Name: TABLE chat_channel_members; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.chat_channel_members TO service_role;
GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.chat_channel_members TO authenticated;


--
-- Name: TABLE chat_channels; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.chat_channels TO service_role;
GRANT SELECT,INSERT,UPDATE ON TABLE public.chat_channels TO authenticated;


--
-- Name: TABLE chat_mentions; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT ON TABLE public.chat_mentions TO authenticated;
GRANT ALL ON TABLE public.chat_mentions TO service_role;


--
-- Name: TABLE chat_messages; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.chat_messages TO service_role;
GRANT SELECT,INSERT,UPDATE ON TABLE public.chat_messages TO authenticated;


--
-- Name: TABLE chat_pins; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE ON TABLE public.chat_pins TO authenticated;
GRANT ALL ON TABLE public.chat_pins TO service_role;


--
-- Name: TABLE chat_reactions; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE ON TABLE public.chat_reactions TO authenticated;
GRANT ALL ON TABLE public.chat_reactions TO service_role;


--
-- Name: TABLE chat_reports; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,UPDATE ON TABLE public.chat_reports TO authenticated;
GRANT ALL ON TABLE public.chat_reports TO service_role;


--
-- Name: TABLE chat_team_members; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.chat_team_members TO authenticated;
GRANT ALL ON TABLE public.chat_team_members TO service_role;


--
-- Name: TABLE chat_teams; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,UPDATE ON TABLE public.chat_teams TO authenticated;
GRANT ALL ON TABLE public.chat_teams TO service_role;


--
-- Name: TABLE claim_approvals; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT ON TABLE public.claim_approvals TO authenticated;
GRANT ALL ON TABLE public.claim_approvals TO service_role;


--
-- Name: TABLE claim_cycles; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,UPDATE ON TABLE public.claim_cycles TO authenticated;
GRANT ALL ON TABLE public.claim_cycles TO service_role;


--
-- Name: TABLE compute_jobs; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,UPDATE ON TABLE public.compute_jobs TO authenticated;
GRANT ALL ON TABLE public.compute_jobs TO service_role;


--
-- Name: TABLE conference_approvals; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.conference_approvals TO authenticated;
GRANT ALL ON TABLE public.conference_approvals TO service_role;


--
-- Name: TABLE conference_budget_lines; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.conference_budget_lines TO authenticated;
GRANT ALL ON TABLE public.conference_budget_lines TO service_role;


--
-- Name: TABLE conference_requests; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.conference_requests TO authenticated;
GRANT ALL ON TABLE public.conference_requests TO service_role;


--
-- Name: TABLE consent_records; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT ON TABLE public.consent_records TO authenticated;
GRANT ALL ON TABLE public.consent_records TO service_role;


--
-- Name: TABLE digest_preferences; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.digest_preferences TO authenticated;
GRANT ALL ON TABLE public.digest_preferences TO service_role;


--
-- Name: TABLE digests; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.digests TO authenticated;
GRANT ALL ON TABLE public.digests TO service_role;


--
-- Name: TABLE profiles; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.profiles TO authenticated;
GRANT ALL ON TABLE public.profiles TO service_role;


--
-- Name: TABLE directory; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT ON TABLE public.directory TO authenticated;
GRANT SELECT ON TABLE public.directory TO service_role;


--
-- Name: TABLE email_action_tokens; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT ON TABLE public.email_action_tokens TO authenticated;
GRANT ALL ON TABLE public.email_action_tokens TO service_role;


--
-- Name: TABLE email_attachments; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT ON TABLE public.email_attachments TO authenticated;
GRANT ALL ON TABLE public.email_attachments TO service_role;


--
-- Name: TABLE email_events; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.email_events TO service_role;


--
-- Name: SEQUENCE email_events_id_seq; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,USAGE ON SEQUENCE public.email_events_id_seq TO service_role;


--
-- Name: TABLE email_messages; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT ON TABLE public.email_messages TO authenticated;
GRANT ALL ON TABLE public.email_messages TO service_role;


--
-- Name: SEQUENCE email_messages_seq_seq; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,USAGE ON SEQUENCE public.email_messages_seq_seq TO authenticated;
GRANT ALL ON SEQUENCE public.email_messages_seq_seq TO service_role;


--
-- Name: TABLE email_outbox; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT ON TABLE public.email_outbox TO authenticated;
GRANT ALL ON TABLE public.email_outbox TO service_role;


--
-- Name: SEQUENCE email_outbox_id_seq; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,USAGE ON SEQUENCE public.email_outbox_id_seq TO authenticated;
GRANT ALL ON SEQUENCE public.email_outbox_id_seq TO service_role;


--
-- Name: TABLE email_suppressions; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.email_suppressions TO authenticated;
GRANT ALL ON TABLE public.email_suppressions TO service_role;


--
-- Name: TABLE email_threads; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.email_threads TO authenticated;
GRANT ALL ON TABLE public.email_threads TO service_role;


--
-- Name: TABLE email_triage; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.email_triage TO authenticated;
GRANT ALL ON TABLE public.email_triage TO service_role;


--
-- Name: TABLE email_unsubscribes; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT ON TABLE public.email_unsubscribes TO authenticated;
GRANT ALL ON TABLE public.email_unsubscribes TO service_role;


--
-- Name: TABLE event_occurrences; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.event_occurrences TO authenticated;
GRANT ALL ON TABLE public.event_occurrences TO service_role;


--
-- Name: TABLE event_registrations; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.event_registrations TO authenticated;
GRANT ALL ON TABLE public.event_registrations TO service_role;


--
-- Name: TABLE event_reminders; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.event_reminders TO authenticated;
GRANT ALL ON TABLE public.event_reminders TO service_role;


--
-- Name: TABLE event_speakers; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.event_speakers TO authenticated;
GRANT ALL ON TABLE public.event_speakers TO service_role;


--
-- Name: TABLE events; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.events TO authenticated;
GRANT ALL ON TABLE public.events TO service_role;


--
-- Name: TABLE feature_flags; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.feature_flags TO authenticated;
GRANT ALL ON TABLE public.feature_flags TO service_role;


--
-- Name: TABLE freeze_windows; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,UPDATE ON TABLE public.freeze_windows TO authenticated;
GRANT ALL ON TABLE public.freeze_windows TO service_role;


--
-- Name: TABLE hall_booking_directory; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT ON TABLE public.hall_booking_directory TO authenticated;
GRANT SELECT ON TABLE public.hall_booking_directory TO service_role;


--
-- Name: TABLE internships; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.internships TO authenticated;
GRANT ALL ON TABLE public.internships TO service_role;


--
-- Name: TABLE invitations; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.invitations TO authenticated;
GRANT ALL ON TABLE public.invitations TO service_role;


--
-- Name: TABLE job_runs; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.job_runs TO authenticated;
GRANT ALL ON TABLE public.job_runs TO service_role;


--
-- Name: SEQUENCE job_runs_id_seq; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,USAGE ON SEQUENCE public.job_runs_id_seq TO authenticated;
GRANT ALL ON SEQUENCE public.job_runs_id_seq TO service_role;


--
-- Name: TABLE leave_approvals; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT ON TABLE public.leave_approvals TO authenticated;
GRANT ALL ON TABLE public.leave_approvals TO service_role;


--
-- Name: SEQUENCE leave_approvals_seq_seq; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,USAGE ON SEQUENCE public.leave_approvals_seq_seq TO authenticated;
GRANT ALL ON SEQUENCE public.leave_approvals_seq_seq TO service_role;


--
-- Name: TABLE leave_attachments; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.leave_attachments TO authenticated;
GRANT ALL ON TABLE public.leave_attachments TO service_role;


--
-- Name: TABLE leave_balances; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.leave_balances TO authenticated;
GRANT ALL ON TABLE public.leave_balances TO service_role;


--
-- Name: TABLE leave_comments; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.leave_comments TO authenticated;
GRANT ALL ON TABLE public.leave_comments TO service_role;


--
-- Name: TABLE leave_concurrences; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT ON TABLE public.leave_concurrences TO authenticated;
GRANT ALL ON TABLE public.leave_concurrences TO service_role;


--
-- Name: TABLE leave_delegations; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.leave_delegations TO authenticated;
GRANT ALL ON TABLE public.leave_delegations TO service_role;


--
-- Name: TABLE leave_requests; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.leave_requests TO authenticated;
GRANT ALL ON TABLE public.leave_requests TO service_role;


--
-- Name: TABLE leave_types; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.leave_types TO authenticated;
GRANT ALL ON TABLE public.leave_types TO service_role;


--
-- Name: TABLE meeting_minutes; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,UPDATE ON TABLE public.meeting_minutes TO authenticated;
GRANT ALL ON TABLE public.meeting_minutes TO service_role;


--
-- Name: TABLE mtp_students; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.mtp_students TO authenticated;
GRANT ALL ON TABLE public.mtp_students TO service_role;


--
-- Name: TABLE my_guides; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT ON TABLE public.my_guides TO authenticated;


--
-- Name: TABLE notification_digest_queue; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.notification_digest_queue TO service_role;


--
-- Name: SEQUENCE notification_digest_queue_id_seq; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,USAGE ON SEQUENCE public.notification_digest_queue_id_seq TO service_role;


--
-- Name: TABLE notification_preferences; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.notification_preferences TO authenticated;
GRANT ALL ON TABLE public.notification_preferences TO service_role;


--
-- Name: TABLE notifications; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,UPDATE ON TABLE public.notifications TO authenticated;
GRANT ALL ON TABLE public.notifications TO service_role;


--
-- Name: TABLE office_request_supporters; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE ON TABLE public.office_request_supporters TO authenticated;
GRANT ALL ON TABLE public.office_request_supporters TO service_role;


--
-- Name: TABLE office_requests; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,UPDATE ON TABLE public.office_requests TO authenticated;
GRANT ALL ON TABLE public.office_requests TO service_role;


--
-- Name: TABLE org_memberships; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.org_memberships TO authenticated;
GRANT ALL ON TABLE public.org_memberships TO service_role;


--
-- Name: TABLE org_role_seats; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT ON TABLE public.org_role_seats TO authenticated;
GRANT ALL ON TABLE public.org_role_seats TO service_role;


--
-- Name: TABLE org_units; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.org_units TO authenticated;
GRANT ALL ON TABLE public.org_units TO service_role;


--
-- Name: TABLE org_units_public; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT ON TABLE public.org_units_public TO authenticated;
GRANT SELECT ON TABLE public.org_units_public TO service_role;


--
-- Name: TABLE progress_report_decisions; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT ON TABLE public.progress_report_decisions TO authenticated;


--
-- Name: TABLE project_members; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.project_members TO authenticated;
GRANT ALL ON TABLE public.project_members TO service_role;


--
-- Name: TABLE projects; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.projects TO authenticated;
GRANT ALL ON TABLE public.projects TO service_role;


--
-- Name: TABLE rate_limits; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.rate_limits TO service_role;


--
-- Name: TABLE ref_counters; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.ref_counters TO service_role;


--
-- Name: TABLE reimbursements; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.reimbursements TO authenticated;
GRANT ALL ON TABLE public.reimbursements TO service_role;


--
-- Name: TABLE resource_requests; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,UPDATE ON TABLE public.resource_requests TO authenticated;
GRANT ALL ON TABLE public.resource_requests TO service_role;


--
-- Name: TABLE resources; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,UPDATE ON TABLE public.resources TO authenticated;
GRANT ALL ON TABLE public.resources TO service_role;


--
-- Name: TABLE review_cycles; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,UPDATE ON TABLE public.review_cycles TO authenticated;
GRANT ALL ON TABLE public.review_cycles TO service_role;


--
-- Name: TABLE roles; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.roles TO authenticated;
GRANT ALL ON TABLE public.roles TO service_role;


--
-- Name: TABLE ta_duties; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,UPDATE ON TABLE public.ta_duties TO authenticated;
GRANT ALL ON TABLE public.ta_duties TO service_role;


--
-- Name: TABLE ta_incharge_assignments; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,UPDATE ON TABLE public.ta_incharge_assignments TO authenticated;
GRANT ALL ON TABLE public.ta_incharge_assignments TO service_role;


--
-- Name: TABLE ticket_comments; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT ON TABLE public.ticket_comments TO authenticated;
GRANT ALL ON TABLE public.ticket_comments TO service_role;


--
-- Name: TABLE tickets; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,UPDATE ON TABLE public.tickets TO authenticated;
GRANT ALL ON TABLE public.tickets TO service_role;


--
-- Name: TABLE travel_itineraries; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.travel_itineraries TO authenticated;
GRANT ALL ON TABLE public.travel_itineraries TO service_role;


--
-- Name: TABLE user_roles; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.user_roles TO authenticated;
GRANT ALL ON TABLE public.user_roles TO service_role;


--
-- Name: TABLE workspace_tasks; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.workspace_tasks TO authenticated;
GRANT ALL ON TABLE public.workspace_tasks TO service_role;


--
-- PostgreSQL database dump complete
--

\unrestrict bwUwFTIen38Z8evB3NzcPeAtKyCdiC5Ysmn0pxs7mB45ul7bU1GfxxOlC35JeEj

