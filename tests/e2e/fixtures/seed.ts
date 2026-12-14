import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { Client } from 'pg'

import {
  DATABASE_URL,
  E2E_ALLOW_REMOTE_SEED,
  E2E_PASSWORD,
  EMAILS,
  FIXTURE,
  NAMES,
  SUPABASE_SECRET_KEY,
  SUPABASE_URL,
  type E2eRole,
} from './env'

/**
 * Local/test fixture seeding.
 *
 * The suite is stateful (a scholar submits, an advisor decides, the chair
 * closes), so the seed is deterministic and resets only rows it owns: every
 * name it writes starts with `E2E `.
 *
 * This must never run against production. The guard below refuses a non-local
 * Supabase URL unless `E2E_ALLOW_REMOTE_SEED=1` is set for a dedicated test
 * project.
 */

const ROLE_GRANTS: Record<E2eRole, readonly string[]> = {
  superadmin: ['super_admin'],
  office: ['office'],
  chair: ['chair'],
  guide: ['prof'],
  scholar: ['phd'],
  staff: ['project_staff'],
}

const MEMBER_TYPE: Record<E2eRole, string | null> = {
  superadmin: null, // platform-global, no org membership
  office: 'staff',
  chair: 'faculty',
  guide: 'faculty',
  scholar: 'scholar',
  staff: 'project_staff',
}

const ROLE_TITLE: Record<E2eRole, string> = {
  superadmin: 'Platform Super Administrator (E2E)',
  office: 'Office Staff (E2E)',
  chair: 'Chairperson (E2E)',
  guide: 'Faculty Advisor (E2E)',
  scholar: 'PhD Scholar (E2E)',
  staff: 'Project Staff (E2E)',
}

/**
 * The chat workspace the specs navigate (docs/CHAT_TEAMS_REWRITE.md).
 *
 * The team and its two channels use their product names — a backfilled local
 * database already has `CQST` and `General` — so they are created only when
 * absent and then converged, never duplicated. Everything this harness writes
 * inside them (message bodies) starts with `E2E ` and is replaced on every run;
 * other teams, channels and messages are left alone.
 */
export const CHAT_FIXTURE = {
  teamName: 'CQST',
  teamDescription: 'E2E seeded team: the chat flows run here.',
  generalChannel: 'General',
  generalTopic: 'Centre-wide announcements and day-to-day conversation.',
  privateChannel: 'Private Leads',
  privateTopic: 'E2E private channel: the scholar is not a member.',
  postId: '00000000-0000-4000-8000-00000000e2c1',
  replyId: '00000000-0000-4000-8000-00000000e2c2',
  postBody: 'E2E seeded post — quantum error correction run',
  replyBody: 'E2E seeded reply — acknowledged.',
} as const


function assertLocalTarget(): void {
  if (!SUPABASE_SECRET_KEY) {
    throw new Error(
      'E2E_SUPABASE_SECRET_KEY (or SUPABASE_SECRET_KEY) is required to seed the E2E fixtures.',
    )
  }

  let host = ''
  try {
    host = new URL(SUPABASE_URL).hostname
  } catch {
    throw new Error(`E2E_SUPABASE_URL is not a valid URL: ${SUPABASE_URL}`)
  }

  const isLocal =
    host === '127.0.0.1' ||
    host === 'localhost' ||
    host === '::1' ||
    host.endsWith('.local')

  if (!isLocal && !E2E_ALLOW_REMOTE_SEED) {
    throw new Error(
      `Refusing to seed ${SUPABASE_URL}: this is not a local Supabase stack. ` +
        'Set E2E_ALLOW_REMOTE_SEED=1 only for a dedicated, disposable test project.',
    )
  }
}

export interface SeedResult {
  ids: Record<E2eRole, string>
  orgId: string
  projectId: string
  meetingId: string
}

async function ensureAuthUser(
  admin: SupabaseClient,
  email: string,
  fullName: string,
): Promise<string> {
  const created = await admin.auth.admin.createUser({
    email,
    password: E2E_PASSWORD,
    email_confirm: true,
    user_metadata: { full_name: fullName },
  })

  if (!created.error && created.data.user) {
    return created.data.user.id
  }

  // A re-run or a previously created fixture: find the existing auth user.
  let page = 1
  while (page <= 20) {
    const listed = await admin.auth.admin.listUsers({ page, perPage: 200 })
    if (listed.error) {
      throw new Error(`Could not list auth users: ${listed.error.message}`)
    }

    const match = listed.data.users.find(
      (user) => user.email?.toLowerCase() === email.toLowerCase(),
    )

    if (match) {
      const updated = await admin.auth.admin.updateUserById(match.id, {
        password: E2E_PASSWORD,
        email_confirm: true,
        user_metadata: { full_name: fullName },
      })
      if (updated.error) {
        throw new Error(
          `Could not reset the E2E password for ${email}: ${updated.error.message}`,
        )
      }
      return match.id
    }

    if (listed.data.users.length < 200) break
    page += 1
  }

  throw new Error(
    `Could not create or find the auth user ${email}: ${created.error?.message ?? 'unknown error'}`,
  )
}

function academicYearForNow(): string {
  const now = new Date()
  const year = now.getUTCMonth() >= 7 ? now.getUTCFullYear() : now.getUTCFullYear() - 1
  return `${year}-${String((year + 1) % 100).padStart(2, '0')}`
}

function isDeadlock(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === '40P01'
  )
}

interface ChatSeed {
  teamId: string
  generalChannelId: string
  privateChannelId: string
}

interface ChannelSeedInput {
  orgId: string
  teamId: string
  name: string
  kind: 'standard' | 'private'
  topic: string
  createdBy: string
}

/** Select-or-insert a channel by its natural key `(team_id, name)`. */
async function ensureChatChannel(
  db: Client,
  input: ChannelSeedInput,
): Promise<string> {
  const existing = await db.query<{ id: string }>(
    `select id from public.chat_channels
      where team_id = $1 and name = $2
      order by created_at asc
      limit 1`,
    [input.teamId, input.name],
  )

  const id = existing.rows[0]?.id
  if (id) {
    // Converge a reused backfilled row to the shape the spec expects (a private
    // channel the scholar is not in). Only the kind/topic change.
    await db.query(
      `update public.chat_channels
          set kind = $2,
              topic = $3,
              archived_at = null
        where id = $1`,
      [id, input.kind, input.topic],
    )
    return id
  }

  const inserted = await db.query<{ id: string }>(
    `insert into public.chat_channels
       (org_id, team_id, name, kind, topic, created_by)
     values ($1, $2, $3, $4, $5, $6)
     returning id`,
    [input.orgId, input.teamId, input.name, input.kind, input.topic, input.createdBy],
  )

  const created = inserted.rows[0]?.id
  if (!created) throw new Error(`Could not seed the chat channel ${input.name}.`)
  return created
}

/**
 * One `CQST` team, a standard `General` channel and a private channel the
 * scholar cannot see, with the chair/office/guide/scholar as members and one
 * post plus one reply in General.
 *
 * Idempotent through natural keys: team by `(org_id, name)`, channels by
 * `(team_id, name)`, messages by fixed ids and the `E2E ` body prefix. Rows
 * that belong to someone else are never deleted.
 */
async function seedChatWorkspace(
  db: Client,
  orgId: string,
  ids: Record<E2eRole, string>,
): Promise<ChatSeed> {
  const fixtures = CHAT_FIXTURE
  const members = [ids.chair, ids.office, ids.guide, ids.scholar]

  // ── Team ────────────────────────────────────────────────────────────────
  let teamId = (
    await db.query<{ id: string }>(
      `select id from public.chat_teams
        where org_id = $1 and name = $2
        order by created_at asc
        limit 1`,
      [orgId, fixtures.teamName],
    )
  ).rows[0]?.id

  if (!teamId) {
    teamId = (
      await db.query<{ id: string }>(
        `insert into public.chat_teams (org_id, name, description, visibility, created_by)
         values ($1, $2, $3, 'public', $4)
         returning id`,
        [orgId, fixtures.teamName, fixtures.teamDescription, ids.chair],
      )
    ).rows[0]?.id
  }

  if (!teamId) throw new Error('Could not seed the E2E chat team.')

  // ── Team members: chair owns it, the other three join ───────────────────
  await db.query(
    `delete from public.chat_team_members
      where team_id = $1 and user_id = any($2::uuid[])`,
    [teamId, members],
  )
  await db.query(
    `insert into public.chat_team_members (org_id, team_id, user_id, role, added_by)
     values ($1, $2, $3, 'owner', $3),
            ($1, $2, $4, 'member', $3),
            ($1, $2, $5, 'member', $3),
            ($1, $2, $6, 'member', $3)`,
    [orgId, teamId, ids.chair, ids.office, ids.guide, ids.scholar],
  )

  // ── Channels ────────────────────────────────────────────────────────────
  const generalChannelId = await ensureChatChannel(db, {
    orgId,
    teamId,
    name: fixtures.generalChannel,
    kind: 'standard',
    topic: fixtures.generalTopic,
    createdBy: ids.chair,
  })

  const privateChannelId = await ensureChatChannel(db, {
    orgId,
    teamId,
    name: fixtures.privateChannel,
    kind: 'private',
    topic: fixtures.privateTopic,
    createdBy: ids.chair,
  })

  // ── Channel members ─────────────────────────────────────────────────────
  // `private` is explicit membership; the scholar is deliberately absent so
  // the E2E suite can prove the channel is hidden from them. `General` gets
  // the same rows so read state is deterministic.
  for (const channelId of [generalChannelId, privateChannelId]) {
    await db.query(
      `delete from public.chat_channel_members
        where channel_id = $1 and user_id = any($2::uuid[])`,
      [channelId, members],
    )
  }

  await db.query(
    `insert into public.chat_channel_members
       (org_id, channel_id, user_id, role, added_by, last_read_at)
     values ($1, $2, $3, 'owner', $3, now()),
            ($1, $2, $4, 'member', $3, now()),
            ($1, $2, $5, 'member', $3, now()),
            ($1, $2, $6, 'member', $3, now())`,
    [orgId, generalChannelId, ids.chair, ids.office, ids.guide, ids.scholar],
  )

  await db.query(
    `insert into public.chat_channel_members
       (org_id, channel_id, user_id, role, added_by, last_read_at)
     values ($1, $2, $3, 'owner', $3, now()),
            ($1, $2, $4, 'member', $3, now()),
            ($1, $2, $5, 'member', $3, now())`,
    [orgId, privateChannelId, ids.chair, ids.office, ids.guide],
  )

  // ── One root post and one reply ─────────────────────────────────────────
  // One statement removes the seeded root and reply; the reply-stats trigger
  // clamps its own counter, so a re-seed cannot leave a negative reply_count.
  await db.query(
    `delete from public.chat_messages
      where channel_id = any($1::uuid[])
        and body like $2`,
    [[generalChannelId, privateChannelId], 'E2E %'],
  )

  await db.query(
    `insert into public.chat_messages
       (id, org_id, channel_id, sender_id, body, created_at)
     values ($1, $2, $3, $4, $5, now() - interval '3 hours')`,
    [fixtures.postId, orgId, generalChannelId, ids.chair, fixtures.postBody],
  )

  await db.query(
    `insert into public.chat_messages
       (id, org_id, channel_id, sender_id, body, parent_id, created_at)
     values ($1, $2, $3, $4, $5, $6, now() - interval '2 hours')`,
    [
      fixtures.replyId,
      orgId,
      generalChannelId,
      ids.guide,
      fixtures.replyBody,
      fixtures.postId,
    ],
  )

  // `reply_count`/`last_reply_at` come from `app.chat_message_reply_stats()`
  // (0078). Only the channel's own ordering timestamp is set here.
  await db.query(
    `update public.chat_channels
        set last_message_at = (
          select max(created_at) from public.chat_messages where channel_id = $1
        )
      where id = $1`,
    [generalChannelId],
  )

  return { teamId, generalChannelId, privateChannelId }
}

/**
 * A shared local database can be busy with another developer or agent. The
 * seed is one transaction, so a deadlock leaves nothing half-written and can
 * be retried safely.
 */
export async function seedE2eDataWithRetry(attempts = 3): Promise<SeedResult> {
  let lastError: unknown = null

  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      return await seedE2eData()
    } catch (error) {
      lastError = error
      if (!isDeadlock(error) || attempt === attempts) break
      await new Promise((resolve) => setTimeout(resolve, 1_000 * attempt))
    }
  }

  throw lastError
}

export async function seedE2eData(): Promise<SeedResult> {
  assertLocalTarget()

  const admin = createClient(SUPABASE_URL, SUPABASE_SECRET_KEY, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  })

  const roles = Object.keys(EMAILS) as E2eRole[]
  const ids = {} as Record<E2eRole, string>

  for (const role of roles) {
    ids[role] = await ensureAuthUser(admin, EMAILS[role], NAMES[role])
  }

  const allIds = Object.values(ids)
  const year = academicYearForNow()

  const db = new Client({ connectionString: DATABASE_URL })
  await db.connect()

  try {
    await db.query('begin')

    const org = await db.query<{ id: string }>(
      `select id from public.org_units where code = 'CQST' limit 1`,
    )
    const orgId = org.rows[0]?.id
    if (!orgId) {
      throw new Error('CQST is not seeded in public.org_units; run `supabase db reset`.')
    }

    // ── Remove rows this harness created on earlier runs ───────────────────
    await db.query('delete from public.meetings where title like $1', ['E2E %'])
    await db.query('delete from public.hall_bookings where title like $1', ['E2E %'])
    await db.query('delete from public.claims where title like $1', ['E2E %'])
    await db.query('delete from public.leave_requests where reason like $1', ['E2E %'])
    await db.query('delete from public.onboarding_applications where full_name like $1', [
      'E2E %',
    ])
    await db.query('delete from public.notifications where title like $1', ['E2E %'])

    // ── Identity ────────────────────────────────────────────────────────────
    for (const role of roles) {
      const id = ids[role]
      await db.query(
        `insert into public.profiles (id, email, full_name, role_title, status)
         values ($1, $2, $3, $4, 'active')
         on conflict (id) do update
           set email = excluded.email,
               full_name = excluded.full_name,
               role_title = excluded.role_title,
               status = 'active',
               updated_at = now()`,
        [id, EMAILS[role], NAMES[role], ROLE_TITLE[role]],
      )
    }

    // Never delete the last super_admin: a database trigger forbids it. Remove
    // only grants the fixture no longer wants, then insert the wanted ones.
    for (const role of roles) {
      const keep = ROLE_GRANTS[role]
      await db.query(
        `delete from public.user_roles
          where user_id = $1
            and role_key <> all($2::text[])`,
        [ids[role], keep],
      )
      for (const roleKey of keep) {
        await db.query(
          `insert into public.user_roles (user_id, role_key, granted_by)
           values ($1, $2, $3)
           on conflict do nothing`,
          [ids[role], roleKey, ids.superadmin],
        )
      }
    }

    // ── CQST membership and the office/chair seats ──────────────────────────
    await db.query('delete from public.org_memberships where user_id = any($1::uuid[])', [
      allIds,
    ])
    for (const role of roles) {
      const memberType = MEMBER_TYPE[role]
      if (!memberType) continue
      await db.query(
        `insert into public.org_memberships
           (org_id, user_id, member_type, is_primary, status, effective_from)
         values ($1, $2, $3, true, 'active', current_date)`,
        [orgId, ids[role], memberType],
      )
    }

    // A dedicated E2E stack may already have a manual seat from a demo.
    // 1. Remove our own previous seat (a same-day row cannot be "closed").
    await db.query(
      `delete from public.org_role_seats where holder_id = any($1::uuid[])`,
      [allIds],
    )
    // 2. Remove any other same-day or future seat; it cannot be closed without
    //    violating the date-range check.
    await db.query(
      `delete from public.org_role_seats
        where org_id = $1
          and role_key in ('office', 'chair')
          and starts_on >= current_date`,
      [orgId],
    )
    // 3. Close an older live seat so the exclusion constraint accepts ours.
    await db.query(
      `update public.org_role_seats
          set ends_on = current_date - 1
        where org_id = $1
          and role_key in ('office', 'chair')
          and ends_on is null
          and starts_on < current_date`,
      [orgId],
    )
    await db.query(
      `insert into public.org_role_seats
         (org_id, role_key, holder_id, starts_on, created_by)
       values ($1, 'office', $2, current_date, $3),
              ($1, 'chair', $4, current_date, $3)`,
      [orgId, ids.office, ids.superadmin, ids.chair],
    )

    // ── Advisor relationship: the guide recommends the scholar's leave ──────
    await db.query('delete from public.advisor_assignments where student_id = $1', [
      ids.scholar,
    ])
    await db.query(
      `insert into public.advisor_assignments
         (student_id, advisor_id, is_primary, status, effective_from, created_by)
       values ($1, $2, true, 'accepted', current_date - 30, $3)`,
      [ids.scholar, ids.guide, ids.superadmin],
    )

    // ── Project with one member awaiting the PI's final approval ────────────
    const project = await db.query<{ id: string }>(
      `insert into public.projects (org_id, code, title, agency, pi_id, status, starts_on)
       values (app.default_org_id(), $1, $2, 'E2E Agency', $3, 'active', current_date - 60)
       on conflict (org_id, code) where org_id is not null do update
         set title = excluded.title,
             pi_id = excluded.pi_id,
             status = 'active',
             updated_at = now()
       returning id`,
      [FIXTURE.projectCode, FIXTURE.projectTitle, ids.guide],
    )
    const projectId = project.rows[0]?.id
    if (!projectId) throw new Error('Could not seed the E2E project.')

    await db.query('delete from public.project_members where project_id = $1', [
      projectId,
    ])
    await db.query(
      `insert into public.project_members
         (project_id, user_id, member_role, status, joined_on)
       values ($1, $2, 'jrf', 'pending', current_date)`,
      [projectId, ids.staff],
    )

    // ── Leave balance, MFA off, public onboarding open ──────────────────────
    await db.query(
      `insert into public.leave_balances
         (org_id, user_id, academic_year, entitled_days, used_days, pending_days, carry_forward_days)
       values (app.default_org_id(), $1, $2, 30, 0, 0, 0)
       on conflict (org_id, user_id, academic_year) do update
         set entitled_days = 30,
             used_days = 0,
             pending_days = 0,
             carry_forward_days = 0,
             updated_at = now()`,
      [ids.scholar, year],
    )

    await db.query(
      `insert into public.feature_flags (key, enabled, description)
       values ('policy.mfa_required', false, 'E2E: keep seeded accounts at AAL1.'),
              ('onboarding.enabled', true, 'E2E: exercise the public application form.')
       on conflict (key) do update
         set enabled = excluded.enabled,
             updated_at = now()`,
    )

    // ── A meeting that has already happened, so minutes can be filed ────────
    const meeting = await db.query<{ id: string }>(
      `insert into public.meetings
         (id, title, agenda, starts_at, ends_at, status, called_by)
       values ($1, $2, 'E2E agenda: review the seeded fixture.',
               now() - interval '2 hours', now() - interval '1 hour',
               'scheduled', $3)
       returning id`,
      [FIXTURE.meetingId, FIXTURE.meetingTitle, ids.guide],
    )
    const meetingId = meeting.rows[0]?.id
    if (!meetingId) throw new Error('Could not seed the E2E meeting.')

    await db.query(
      `insert into public.meeting_invitees (meeting_id, user_id, response)
       values ($1, $2, 'accepted'), ($1, $3, 'accepted')
       on conflict (meeting_id, user_id) do nothing`,
      [meetingId, ids.guide, ids.chair],
    )

    // ── Chat workspace: team, standard + private channel, post and reply ────
    await seedChatWorkspace(db, orgId, ids)

    // ── One unread notification, so the bell has a known state ─────────────
    // `org_id` is explicitly NULL: the platform super admin has no org
    // membership, and the select policy hides an org-scoped notification from
    // a non-member.
    await db.query(
      `insert into public.notifications (user_id, org_id, category, title, body, href, deep_link)
       values ($1, null, 'general', $2, 'Seeded by the E2E suite.', '/notifications', '/notifications')`,
      [ids.superadmin, FIXTURE.notificationTitle],
    )

    await db.query('commit')

    return { ids, orgId, projectId, meetingId }
  } catch (error) {
    await db.query('rollback').catch(() => undefined)
    throw error
  } finally {
    await db.end()
  }
}
