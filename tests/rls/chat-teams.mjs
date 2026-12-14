#!/usr/bin/env node
/**
 * Live RLS proof for the Teams-style chat data plane (0078/0079).
 *
 * Standalone: its own connection, one transaction, `BEGIN ... ROLLBACK`, so the
 * shared database (and the committed E2E fixtures on it) is never mutated.
 *
 * Proves the §3 matrix of docs/CHAT_TEAMS_REWRITE.md:
 *   - a public team is visible to an org member, a private team is not;
 *   - a standard channel is visible to a team member, a private channel is not;
 *   - a DM is invisible to a third party; a cross-org channel is invisible;
 *   - an archived channel stays readable but is not postable;
 *   - read/unread arithmetic through `app.chat_unread_count`;
 *   - reactions, pins, mentions and attachments allow the audience and deny the
 *     rest (including the attachment path helper);
 *   - `can_manage` belongs to the team owner, not to an office seat;
 *   - a platform super_admin only gets what the matrix states.
 *
 * Run: node tests/rls/chat-teams.mjs
 *      DATABASE_URL=postgresql://... node tests/rls/chat-teams.mjs
 */
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import pg from 'pg'

const { Client } = pg

const url =
  process.env.DATABASE_URL ?? 'postgresql://postgres:postgres@127.0.0.1:54322/postgres'

const client = new Client({
  connectionString: url,
  ssl: /127\.0\.0\.1|localhost/.test(url) ? undefined : { rejectUnauthorized: true },
})

let passed = 0
let failed = 0
let savepointSeq = 0
let lastStatement = ''

const rawQuery = client.query.bind(client)
client.query = (...args) => {
  const first = args[0]
  const text =
    typeof first === 'string' ? first : (first && typeof first === 'object' && first.text) || ''
  if (
    text &&
    !/^\s*(savepoint|release savepoint|rollback to savepoint|reset role|select set_config\('request\.jwt\.claims')/i.test(
      text,
    )
  ) {
    lastStatement = text
  }
  return rawQuery(...args)
}

function nextSp() {
  savepointSeq += 1
  return `chat_sp_${savepointSeq}`
}

async function test(name, fn) {
  try {
    await fn()
    passed += 1
    process.stdout.write(`  PASS  ${name}\n`)
  } catch (err) {
    failed += 1
    console.error(`  FAIL  ${name}`)
    console.error('       ', err instanceof Error ? err.message : err)
    if (lastStatement) {
      console.error('        statement:', lastStatement.replace(/\s+/g, ' ').slice(0, 220))
    }
  }
}

async function withSavepoint(fn) {
  const sp = nextSp()
  await client.query(`savepoint ${sp}`)
  try {
    const result = await fn()
    await client.query(`release savepoint ${sp}`)
    return result
  } catch (err) {
    await client.query(`rollback to savepoint ${sp}`)
    await client.query(`release savepoint ${sp}`)
    throw err
  }
}

async function asUser(userId, fn) {
  const sp = nextSp()
  await client.query(`savepoint ${sp}`)
  try {
    await client.query(`select set_config('request.jwt.claims', $1, true)`, [
      JSON.stringify({ sub: userId, role: 'authenticated' }),
    ])
    await client.query('set local role authenticated')
    const result = await fn()
    await client.query('reset role')
    await client.query(`select set_config('request.jwt.claims', '', true)`)
    await client.query(`release savepoint ${sp}`)
    return result
  } catch (err) {
    await client.query(`rollback to savepoint ${sp}`)
    await client.query(`release savepoint ${sp}`)
    await client.query('reset role')
    await client.query(`select set_config('request.jwt.claims', '', true)`)
    throw err
  }
}

async function expectDeny(fn, expectedCodes = ['42501', '23514', '22023']) {
  let threw = false
  try {
    await withSavepoint(fn)
  } catch (err) {
    threw = true
    const code = err && typeof err === 'object' ? err.code : undefined
    assert.ok(
      expectedCodes.includes(code),
      `Expected a denial in [${expectedCodes.join(', ')}], got ${code}: ${err.message}`,
    )
  }
  assert.ok(
    threw,
    `Expected the statement to be refused, but it succeeded: ${lastStatement.replace(/\s+/g, ' ').slice(0, 200)}`,
  )
}

async function expectNoRows(fn) {
  const result = await fn()
  assert.equal(
    result?.rowCount,
    0,
    `Expected no row to be affected, but ${result?.rowCount} were`,
  )
  return result
}

async function seedUser(email, fullName, roles) {
  const id = randomUUID()
  await client.query(
    `insert into auth.users (id, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, aud, role)
     values ($1, $2, 'test-hash', now(), '{}'::jsonb, '{}'::jsonb, 'authenticated', 'authenticated')`,
    [id, email],
  )
  await client.query(
    `insert into public.profiles (id, email, full_name, status) values ($1, $2, $3, 'active')`,
    [id, email, fullName],
  )
  for (const roleKey of roles) {
    await client.query(`insert into public.user_roles (user_id, role_key) values ($1, $2)`, [
      id,
      roleKey,
    ])
  }
  return id
}

async function one(sql, params) {
  const { rows } = await client.query(sql, params)
  return rows[0]
}

const nonce = randomUUID().slice(0, 8)

try {
  await client.connect()
  await client.query('begin')

  // ── Fixtures ──────────────────────────────────────────────────────────────
  const cqst = await one(`select id from public.org_units where code = 'CQST'`)
  assert.ok(cqst, 'the CQST org must exist (apply 0045 and the seed)')

  const org2 = await one(
    `insert into public.org_units (code, name, kind)
     values ($1, 'RLS Chat Extended Centre', 'centre')
     returning id`,
    [`RLS-CHAT-${nonce}`],
  )

  const owner = await seedUser(`chat-rls-owner-${nonce}@local.test`, 'Chat RLS Owner', [])
  const member = await seedUser(`chat-rls-member-${nonce}@local.test`, 'Chat RLS Member', [
    'phd',
  ])
  const outsider = await seedUser(`chat-rls-outsider-${nonce}@local.test`, 'Chat RLS Outsider', [
    'mtech',
  ])
  const officeSeat = await seedUser(`chat-rls-office-${nonce}@local.test`, 'Chat RLS Office Seat', [
    'office',
  ])
  const peer = await seedUser(`chat-rls-peer-${nonce}@local.test`, 'Chat RLS Peer', ['phd'])
  const superAdmin = await seedUser(`chat-rls-sa-${nonce}@local.test`, 'Chat RLS Super Admin', [
    'super_admin',
  ])

  await client.query(
    `update public.profiles set org_id = $1 where id = any($2::uuid[])`,
    [cqst.id, [owner, member, outsider, officeSeat]],
  )
  await client.query(`update public.profiles set org_id = $1 where id = $2`, [org2.id, peer])

  for (const [userId, memberType] of [
    [owner, 'staff'],
    [member, 'scholar'],
    [outsider, 'scholar'],
    [officeSeat, 'staff'],
  ]) {
    await client.query(
      `insert into public.org_memberships
         (org_id, user_id, member_type, is_primary, status, effective_from)
       values ($1, $2, $3, true, 'active', current_date)`,
      [cqst.id, userId, memberType],
    )
  }
  await client.query(
    `insert into public.org_memberships
       (org_id, user_id, member_type, is_primary, status, effective_from)
     values ($1, $2, 'scholar', true, 'active', current_date)`,
    [org2.id, peer],
  )

  // The office seat is what disables the legacy global-role bridge. A live
  // fixture on the shared database would collide with the exclusion constraint,
  // so close it inside this rolled-back transaction and give our actor the seat.
  await client.query(
    `delete from public.org_role_seats
     where org_id = $1 and role_key = 'office'
       and (ends_on is null or ends_on > current_date)`,
    [cqst.id],
  )
  await client.query(
    `insert into public.org_role_seats (org_id, role_key, holder_id, starts_on)
     values ($1, 'office', $2, current_date - 1)`,
    [cqst.id, officeSeat],
  )

  const publicTeam = await one(
    `insert into public.chat_teams (org_id, name, description, visibility, created_by)
     values ($1, 'RLS Public Team', 'Visible to the whole org.', 'public', $2) returning id`,
    [cqst.id, owner],
  )
  const privateTeam = await one(
    `insert into public.chat_teams (org_id, name, description, visibility, created_by)
     values ($1, 'RLS Private Team', 'Members only.', 'private', $2) returning id`,
    [cqst.id, owner],
  )
  const org2Team = await one(
    `insert into public.chat_teams (org_id, name, visibility, created_by)
     values ($1, 'RLS Other Org Team', 'public', $2) returning id`,
    [org2.id, peer],
  )

  await client.query(
    `insert into public.chat_team_members (org_id, team_id, user_id, role, added_by)
     values ($1, $2, $3, 'owner', $3), ($1, $2, $4, 'member', $3)`,
    [cqst.id, publicTeam.id, owner, member],
  )
  await client.query(
    `insert into public.chat_team_members (org_id, team_id, user_id, role, added_by)
     values ($1, $2, $3, 'owner', $3)`,
    [cqst.id, privateTeam.id, owner],
  )
  await client.query(
    `insert into public.chat_team_members (org_id, team_id, user_id, role, added_by)
     values ($1, $2, $3, 'owner', $3)`,
    [org2.id, org2Team.id, peer],
  )

  async function channel({ org, team, kind, name, createdBy, archivedAt = null }) {
    return one(
      `insert into public.chat_channels (org_id, team_id, kind, name, created_by, archived_at)
       values ($1, $2, $3, $4, $5, $6) returning id`,
      [org, team, kind, name, createdBy, archivedAt],
    )
  }

  const general = await channel({
    org: cqst.id,
    team: publicTeam.id,
    kind: 'standard',
    name: 'General',
    createdBy: owner,
  })
  const secret = await channel({
    org: cqst.id,
    team: publicTeam.id,
    kind: 'private',
    name: 'Secret',
    createdBy: owner,
  })
  const archive = await channel({
    org: cqst.id,
    team: publicTeam.id,
    kind: 'standard',
    name: 'Archive',
    createdBy: owner,
    archivedAt: new Date().toISOString(),
  })
  const direct = await channel({
    org: cqst.id,
    team: null,
    kind: 'dm',
    name: null,
    createdBy: member,
  })
  const org2Channel = await channel({
    org: org2.id,
    team: org2Team.id,
    kind: 'standard',
    name: 'Other Org General',
    createdBy: peer,
  })
  const unreadChannel = await channel({
    org: cqst.id,
    team: publicTeam.id,
    kind: 'standard',
    name: 'Unread',
    createdBy: owner,
  })

  // The creator trigger added `owner` to every channel and `member` to the DM.
  // Private/secret needs only the owner; the DM needs both participants.
  await client.query(
    `insert into public.chat_channel_members (org_id, channel_id, user_id, added_by)
     values ($1, $2, $3, $4)`,
    [cqst.id, direct.id, owner, member],
  )

  const msgGeneral = await one(
    `insert into public.chat_messages (org_id, channel_id, sender_id, body)
     values ($1, $2, $3, 'Public general message') returning id`,
    [cqst.id, general.id, owner],
  )
  const msgSecret = await one(
    `insert into public.chat_messages (org_id, channel_id, sender_id, body)
     values ($1, $2, $3, 'Private secret message') returning id`,
    [cqst.id, secret.id, owner],
  )
  const msgArchive = await one(
    `insert into public.chat_messages (org_id, channel_id, sender_id, body)
     values ($1, $2, $3, 'Archived message') returning id`,
    [cqst.id, archive.id, owner],
  )
  const msgDirect = await one(
    `insert into public.chat_messages (org_id, channel_id, sender_id, body)
     values ($1, $2, $3, 'Direct message') returning id`,
    [cqst.id, direct.id, member],
  )
  const msgOrg2 = await one(
    `insert into public.chat_messages (org_id, channel_id, sender_id, body)
     values ($1, $2, $3, 'Other org message') returning id`,
    [org2.id, org2Channel.id, peer],
  )

  // Three messages at distinct instants for the unread arithmetic. The channel
  // is aged first so the "never read" fallback (channel.created_at) sits before
  // them.
  await client.query(
    `update public.chat_channels set created_at = now() - interval '1 hour' where id = $1`,
    [unreadChannel.id],
  )
  const unreadBodies = ['unread one', 'unread two', 'unread three']
  const unreadIds = []
  for (const [index, body] of unreadBodies.entries()) {
    const row = await one(
      `insert into public.chat_messages (org_id, channel_id, sender_id, body, created_at)
       values ($1, $2, $3, $4, now() - ($5 || ' seconds')::interval) returning id, created_at`,
      [cqst.id, unreadChannel.id, owner, body, String(30 - index * 10)],
    )
    unreadIds.push(row)
  }

  process.stdout.write('\nRunning chat teams RLS suite...\n\n')

  // ── Helpers ───────────────────────────────────────────────────────────────
  await test('helpers: team role resolves, path helper parses the channel uuid', async () => {
    const role = await asUser(member, async () => {
      const { rows } = await client.query(`select app.chat_team_role($1) as role`, [
        publicTeam.id,
      ])
      return rows[0].role
    })
    assert.equal(role, 'member')

    const none = await asUser(outsider, async () => {
      const { rows } = await client.query(`select app.chat_team_role($1) as role`, [
        publicTeam.id,
      ])
      return rows[0].role
    })
    assert.equal(none, null)

    const { rows: paths } = await asUser(member, () =>
      client.query(
        `select
           app.chat_channel_from_path('chat/' || $1 || '/' || $2 || '-notes.pdf') as direct,
           app.chat_channel_from_path($1 || '/' || $2 || '-notes.pdf') as unprefixed,
           app.chat_channel_from_path('chat/not-a-uuid/file.pdf') as bad`,
        [general.id, randomUUID()],
      ),
    )
    assert.equal(paths[0].direct, general.id)
    assert.equal(paths[0].unprefixed, general.id)
    assert.equal(paths[0].bad, null)
  })

  // ── Team visibility ───────────────────────────────────────────────────────
  await test('teams: public team visible to an org member, private team hidden from a non-member', async () => {
    const publicSeen = await asUser(outsider, async () => {
      const { rows } = await client.query(`select id from public.chat_teams where id = $1`, [
        publicTeam.id,
      ])
      return rows.length
    })
    assert.equal(publicSeen, 1, 'an org member who is not in the team still sees a public team')

    const privateSeen = await asUser(outsider, async () => {
      const { rows } = await client.query(`select id from public.chat_teams where id = $1`, [
        privateTeam.id,
      ])
      return rows.length
    })
    assert.equal(privateSeen, 0, 'a private team must stay hidden from a non-member')

    const memberPrivate = await asUser(member, async () => {
      const { rows } = await client.query(`select id from public.chat_teams where id = $1`, [
        privateTeam.id,
      ])
      return rows.length
    })
    assert.equal(memberPrivate, 0, 'a public-team member is not a private-team member')

    const ownerPrivate = await asUser(owner, async () => {
      const { rows } = await client.query(`select id from public.chat_teams where id = $1`, [
        privateTeam.id,
      ])
      return rows.length
    })
    assert.equal(ownerPrivate, 1)

    const saPublic = await asUser(superAdmin, async () => {
      const { rows } = await client.query(`select id from public.chat_teams where id = $1`, [
        publicTeam.id,
      ])
      return rows.length
    })
    assert.equal(saPublic, 1, 'the matrix grants the platform super_admin team visibility')
  })

  // ── Channel visibility ────────────────────────────────────────────────────
  await test('channels: standard visible to a team member, private hidden from a team member outside it', async () => {
    const standard = await asUser(member, async () => {
      const { rows } = await client.query(`select id from public.chat_channels where id = $1`, [
        general.id,
      ])
      return rows.length
    })
    assert.equal(standard, 1, 'a team member reads a standard channel')

    const privateHidden = await asUser(member, async () => {
      const { rows } = await client.query(`select id from public.chat_channels where id = $1`, [
        secret.id,
      ])
      return rows.length
    })
    assert.equal(privateHidden, 0, 'a private channel is members-only')

    const privateOwner = await asUser(owner, async () => {
      const { rows } = await client.query(`select id from public.chat_channels where id = $1`, [
        secret.id,
      ])
      return rows.length
    })
    assert.equal(privateOwner, 1)

    const orgWide = await asUser(outsider, async () => {
      const { rows } = await client.query(`select id from public.chat_channels where id = $1`, [
        general.id,
      ])
      return rows.length
    })
    assert.equal(orgWide, 1, 'a public team standard channel is org-wide')

    const orgWidePrivate = await asUser(outsider, async () => {
      const { rows } = await client.query(`select id from public.chat_channels where id = $1`, [
        secret.id,
      ])
      return rows.length
    })
    assert.equal(orgWidePrivate, 0)
  })

  await test('DM hidden from a third party and from the platform super_admin', async () => {
    for (const [label, userId] of [
      ['participant', member],
      ['other participant', owner],
    ]) {
      const seen = await asUser(userId, async () => {
        const { rows } = await client.query(`select id from public.chat_channels where id = $1`, [
          direct.id,
        ])
        return rows.length
      })
      assert.equal(seen, 1, `${label} reads the DM`)
    }

    for (const [label, userId] of [
      ['third party', outsider],
      ['office seat', officeSeat],
      ['platform super_admin', superAdmin],
    ]) {
      const seen = await asUser(userId, async () => {
        const { rows } = await client.query(`select id from public.chat_channels where id = $1`, [
          direct.id,
        ])
        return rows.length
      })
      assert.equal(seen, 0, `${label} must not read the DM`)
    }

    const dmMessage = await asUser(outsider, async () => {
      const { rows } = await client.query(`select id from public.chat_messages where id = $1`, [
        msgDirect.id,
      ])
      return rows.length
    })
    assert.equal(dmMessage, 0, 'a DM message is invisible to a third party')
  })

  await test('cross-org: neither org reads or writes the other channel', async () => {
    const cqstSeesOrg2 = await asUser(outsider, async () => {
      const { rows } = await client.query(`select id from public.chat_channels where id = $1`, [
        org2Channel.id,
      ])
      return rows.length
    })
    assert.equal(cqstSeesOrg2, 0)

    const org2SeesCqst = await asUser(peer, async () => {
      const { rows } = await client.query(`select id from public.chat_channels where id = $1`, [
        general.id,
      ])
      return rows.length
    })
    assert.equal(org2SeesCqst, 0)

    const org2Message = await asUser(outsider, async () => {
      const { rows } = await client.query(`select id from public.chat_messages where id = $1`, [
        msgOrg2.id,
      ])
      return rows.length
    })
    assert.equal(org2Message, 0)

    await expectDeny(() =>
      asUser(peer, () =>
        client.query(
          `insert into public.chat_messages (channel_id, sender_id, body) values ($1, $2, 'intruder')`,
          [general.id, peer],
        ),
      ),
    )
    await expectDeny(() =>
      asUser(member, () =>
        client.query(
          `insert into public.chat_messages (channel_id, sender_id, body) values ($1, $2, 'intruder')`,
          [org2Channel.id, member],
        ),
      ),
    )
  })

  // ── Archived ──────────────────────────────────────────────────────────────
  await test('archived channel stays readable by its audience but is not postable', async () => {
    const readable = await asUser(member, async () => {
      const { rows } = await client.query(`select id from public.chat_channels where id = $1`, [
        archive.id,
      ])
      return rows.length
    })
    assert.equal(readable, 1)

    const messageReadable = await asUser(member, async () => {
      const { rows } = await client.query(`select id from public.chat_messages where id = $1`, [
        msgArchive.id,
      ])
      return rows.length
    })
    assert.equal(messageReadable, 1, 'an archived channel keeps its history readable')

    const { rows: flags } = await asUser(member, () =>
      client.query(
        `select app.can_view_chat_channel($1) as view, app.can_post_chat_channel($1) as post`,
        [archive.id],
      ),
    )
    assert.equal(flags[0].view, true)
    assert.equal(flags[0].post, false)

    await expectDeny(() =>
      asUser(member, () =>
        client.query(
          `insert into public.chat_messages (channel_id, sender_id, body) values ($1, $2, 'late post')`,
          [archive.id, member],
        ),
      ),
    )
  })

  // ── Read state and unread arithmetic ─────────────────────────────────────
  await test('read state: self-join a public standard channel, mark read, count unread', async () => {
    const before = await asUser(member, async () => {
      const { rows } = await client.query(`select app.chat_unread_count($1) as n`, [
        unreadChannel.id,
      ])
      return rows[0].n
    })
    assert.equal(before, 3, 'a viewer who has never read sees every message from someone else')

    const joined = await asUser(member, () =>
      client.query(
        `insert into public.chat_channel_members (channel_id, user_id) values ($1, $2)`,
        [unreadChannel.id, member],
      ),
    )
    assert.equal(joined.rowCount, 1, 'a member may self-join a standard channel of a public team')

    const marked = await asUser(member, () =>
      client.query(
        `update public.chat_channel_members
            set last_read_at = (select created_at from public.chat_messages where id = $3)
          where channel_id = $1 and user_id = $2`,
        [unreadChannel.id, member, unreadIds[1].id],
      ),
    )
    assert.equal(marked.rowCount, 1, 'a member may move their own last_read_at')

    const after = await asUser(member, async () => {
      const { rows } = await client.query(`select app.chat_unread_count($1) as n`, [
        unreadChannel.id,
      ])
      return rows[0].n
    })
    assert.equal(after, 1, 'only the message after last_read_at is unread')

    // The caller's own message never counts.
    await client.query(
      `insert into public.chat_messages (org_id, channel_id, sender_id, body, created_at)
       values ($1, $2, $3, 'my own message', now())`,
      [cqst.id, unreadChannel.id, member],
    )
    const withOwn = await asUser(member, async () => {
      const { rows } = await client.query(`select app.chat_unread_count($1) as n`, [
        unreadChannel.id,
      ])
      return rows[0].n
    })
    assert.equal(withOwn, 1, 'your own message is never unread')

    // A member may not promote themselves to owner through the read update.
    await expectDeny(() =>
      asUser(member, () =>
        client.query(
          `update public.chat_channel_members set role = 'owner'
            where channel_id = $1 and user_id = $2`,
          [unreadChannel.id, member],
        ),
      ),
    )
  })

  // ── Threading and soft delete ────────────────────────────────────────────
  await test('threads: a reply bumps the root stats and a manager soft delete decrements them', async () => {
    const root = await asUser(member, async () => {
      const { rows } = await client.query(
        `insert into public.chat_messages (channel_id, sender_id, body) values ($1, $2, 'root post') returning id`,
        [general.id, member],
      )
      return rows[0].id
    })

    const reply = await asUser(owner, async () => {
      const { rows } = await client.query(
        `insert into public.chat_messages (channel_id, sender_id, body, parent_id)
         values ($1, $2, 'first reply', $3) returning id`,
        [general.id, owner, root],
      )
      return rows[0].id
    })

    const { rows: stats } = await asUser(member, () =>
      client.query(`select reply_count, last_reply_at from public.chat_messages where id = $1`, [
        root,
      ]),
    )
    assert.equal(stats[0].reply_count, 1)
    assert.ok(stats[0].last_reply_at, 'the root records when it was last replied to')

    const { rows: channelStamp } = await client.query(
      `select last_message_at from public.chat_channels where id = $1`,
      [general.id],
    )
    assert.ok(channelStamp[0].last_message_at, 'the channel records its last message')

    // A reply must point at a live root in the same channel.
    await expectDeny(() =>
      asUser(owner, () =>
        client.query(
          `insert into public.chat_messages (channel_id, sender_id, body, parent_id)
           values ($1, $2, 'cross-channel reply', $3)`,
          [direct.id, owner, root],
        ),
      ),
    )

    // The author may not soft-delete their own post through an update.
    await expectDeny(() =>
      asUser(member, () =>
        client.query(`update public.chat_messages set deleted_at = now() where id = $1`, [root]),
      ),
    )

    // The author edits only their own body.
    const edited = await asUser(member, () =>
      client.query(
        `update public.chat_messages set body = 'root post (edited)', edited_at = now() where id = $1`,
        [root],
      ),
    )
    assert.equal(edited.rowCount, 1)

    await expectNoRows(() =>
      asUser(outsider, () =>
        client.query(`update public.chat_messages set body = 'hijack' where id = $1`, [root]),
      ),
    )

    // The team owner (manager) soft-deletes the reply.
    const removed = await asUser(owner, () =>
      client.query(`update public.chat_messages set deleted_at = now() where id = $1`, [reply]),
    )
    assert.equal(removed.rowCount, 1)

    const { rows: afterDelete } = await client.query(
      `select reply_count from public.chat_messages where id = $1`,
      [root],
    )
    assert.equal(afterDelete[0].reply_count, 0, 'a soft-deleted reply leaves the count')

    // No hard delete for a client: the DELETE grant is withheld from
    // `authenticated` (the matrix says "none (soft)").
    await expectDeny(() =>
      asUser(owner, () => client.query(`delete from public.chat_messages where id = $1`, [reply])),
      ['42501', '42000'],
    )
  })

  // ── Reactions ─────────────────────────────────────────────────────────────
  await test('reactions: the audience may react, a stranger may not; only the author removes', async () => {
    const reacted = await asUser(owner, () =>
      client.query(
        `insert into public.chat_reactions (message_id, user_id, emoji) values ($1, $2, '👍') returning id`,
        [msgGeneral.id, owner],
      ),
    )
    assert.equal(reacted.rowCount, 1)
    const reactionId = reacted.rows[0].id

    await expectDeny(() =>
      asUser(peer, () =>
        client.query(
          `insert into public.chat_reactions (message_id, user_id, emoji) values ($1, $2, '👍')`,
          [msgGeneral.id, peer],
        ),
      ),
    )
    await expectDeny(() =>
      asUser(member, () =>
        client.query(
          `insert into public.chat_reactions (message_id, user_id, emoji) values ($1, $2, '🔥')`,
          [msgSecret.id, member],
        ),
      ),
    )

    // A duplicate emoji is one row per person (§2 unique key).
    await expectDeny(() =>
      asUser(owner, () =>
        client.query(
          `insert into public.chat_reactions (message_id, user_id, emoji) values ($1, $2, '👍')`,
          [msgGeneral.id, owner],
        ),
      ),
      ['23505'],
    )

    await expectNoRows(() =>
      asUser(member, () => client.query(`delete from public.chat_reactions where id = $1`, [reactionId])),
    )
    const own = await asUser(owner, () =>
      client.query(`delete from public.chat_reactions where id = $1`, [reactionId]),
    )
    assert.equal(own.rowCount, 1, 'a person removes their own reaction')
  })

  // ── Pins ──────────────────────────────────────────────────────────────────
  await test('pins: a member of the channel pins, a non-member cannot, any member unpins', async () => {
    await expectDeny(() =>
      asUser(member, () =>
        client.query(
          `insert into public.chat_pins (channel_id, message_id, pinned_by) values ($1, $2, $3)`,
          [secret.id, msgSecret.id, member],
        ),
      ),
    )

    const pinned = await asUser(owner, () =>
      client.query(
        `insert into public.chat_pins (channel_id, message_id, pinned_by) values ($1, $2, $3)`,
        [general.id, msgGeneral.id, owner],
      ),
    )
    assert.equal(pinned.rowCount, 1)

    await expectDeny(() =>
      asUser(owner, () =>
        client.query(
          `insert into public.chat_pins (channel_id, message_id, pinned_by) values ($1, $2, $3)`,
          [general.id, msgSecret.id, owner],
        ),
      ),
    )

    const seenByMember = await asUser(member, async () => {
      const { rows } = await client.query(`select 1 from public.chat_pins where channel_id = $1`, [
        general.id,
      ])
      return rows.length
    })
    assert.equal(seenByMember, 1)

    const unpinned = await asUser(member, () =>
      client.query(`delete from public.chat_pins where channel_id = $1 and message_id = $2`, [
        general.id,
        msgGeneral.id,
      ]),
    )
    assert.equal(unpinned.rowCount, 1, 'any viewer of the channel may unpin')
  })

  // ── Mentions ──────────────────────────────────────────────────────────────
  await test('mentions: the sender writes them, a third party cannot', async () => {
    const mentioned = await asUser(owner, () =>
      client.query(
        `insert into public.chat_mentions (message_id, user_id) values ($1, $2)`,
        [msgGeneral.id, member],
      ),
    )
    assert.equal(mentioned.rowCount, 1)

    await expectDeny(() =>
      asUser(member, () =>
        client.query(`insert into public.chat_mentions (message_id, user_id) values ($1, $2)`, [
          msgGeneral.id,
          outsider,
        ]),
      ),
      ['42501'],
    )
    await expectDeny(() =>
      asUser(peer, () =>
        client.query(`insert into public.chat_mentions (message_id, user_id) values ($1, $2)`, [
          msgGeneral.id,
          peer,
        ]),
      ),
    )

    const visible = await asUser(member, async () => {
      const { rows } = await client.query(
        `select user_id from public.chat_mentions where message_id = $1`,
        [msgGeneral.id],
      )
      return rows.length
    })
    assert.equal(visible, 1)

    const hidden = await asUser(peer, async () => {
      const { rows } = await client.query(
        `select user_id from public.chat_mentions where message_id = $1`,
        [msgGeneral.id],
      )
      return rows.length
    })
    assert.equal(hidden, 0)
  })

  // ── Attachments ───────────────────────────────────────────────────────────
  await test('attachments: path helper binds the upload to its channel; only the author uploads', async () => {
    const path = `chat/${general.id}/${randomUUID()}-notes.pdf`
    const attached = await asUser(owner, () =>
      client.query(
        `insert into public.chat_attachments
           (message_id, storage_path, file_name, mime_type, size_bytes, uploaded_by)
         values ($1, $2, 'notes.pdf', 'application/pdf', 1024, $3)`,
        [msgGeneral.id, path, owner],
      ),
    )
    assert.equal(attached.rowCount, 1)

    // A path from another channel is refused even though the caller can post.
    await expectDeny(() =>
      asUser(owner, () =>
        client.query(
          `insert into public.chat_attachments
             (message_id, storage_path, file_name, mime_type, size_bytes, uploaded_by)
           values ($1, $2, 'x.pdf', 'application/pdf', 10, $3)`,
          [msgGeneral.id, `chat/${secret.id}/${randomUUID()}-x.pdf`, owner],
        ),
      ),
    )

    await expectDeny(() =>
      asUser(member, () =>
        client.query(
          `insert into public.chat_attachments
             (message_id, storage_path, file_name, mime_type, size_bytes, uploaded_by)
           values ($1, $2, 'x.pdf', 'application/pdf', 10, $3)`,
          [msgGeneral.id, `chat/${general.id}/${randomUUID()}-x.pdf`, member],
        ),
      ),
    )

    const readable = await asUser(member, async () => {
      const { rows } = await client.query(
        `select id from public.chat_attachments where message_id = $1`,
        [msgGeneral.id],
      )
      return rows.length
    })
    assert.equal(readable, 1)

    // The bucket itself: private, 10 MB, PDF allowed (0079).
    const bucket = await one(
      `select public, file_size_limit, allowed_mime_types from storage.buckets where id = 'chat'`,
    )
    assert.equal(bucket.public, false)
    assert.equal(Number(bucket.file_size_limit), 10485760)
    assert.ok(bucket.allowed_mime_types.includes('application/pdf'))
  })

  // ── Manage authority ──────────────────────────────────────────────────────
  await test('manage: the team owner manages, an office seat does not get private access', async () => {
    const { rows: roles } = await asUser(owner, () =>
      client.query(
        `select app.chat_team_role($1) as owner_role,
                app.can_manage_chat_channel($2) as manages`,
        [publicTeam.id, secret.id],
      ),
    )
    assert.equal(roles[0].owner_role, 'owner')
    assert.equal(roles[0].manages, true)

    for (const [label, userId] of [
      ['a team member', member],
      ['an office seat', officeSeat],
      ['a third party', outsider],
    ]) {
      const { rows } = await asUser(userId, () =>
        client.query(`select app.can_manage_chat_channel($1) as manages`, [secret.id]),
      )
      assert.equal(rows[0].manages, false, `${label} must not manage a private channel`)
    }

    const officeRead = await asUser(officeSeat, async () => {
      const { rows } = await client.query(`select id from public.chat_channels where id = $1`, [
        secret.id,
      ])
      return rows.length
    })
    assert.equal(officeRead, 0, 'the office seat does not read a private conversation')

    await expectNoRows(() =>
      asUser(officeSeat, () =>
        client.query(`update public.chat_channels set topic = 'office was here' where id = $1`, [
          secret.id,
        ]),
      ),
    )

    const renamed = await asUser(owner, () =>
      client.query(`update public.chat_channels set topic = 'Owner topic' where id = $1`, [
        secret.id,
      ]),
    )
    assert.equal(renamed.rowCount, 1, 'the team owner manages the channel')

    await expectDeny(() =>
      asUser(member, () =>
        client.query(
          `insert into public.chat_channel_members (channel_id, user_id) values ($1, $2)`,
          [secret.id, member],
        ),
      ),
    )

    const sa = await asUser(superAdmin, async () => {
      const { rows } = await client.query(`select app.can_manage_chat_channel($1) as m`, [
        secret.id,
      ])
      return rows[0].m
    })
    assert.equal(sa, true, 'the matrix states the platform super_admin may manage')

    const teamUpdated = await asUser(owner, () =>
      client.query(`update public.chat_teams set description = 'Owner update' where id = $1`, [
        privateTeam.id,
      ]),
    )
    assert.equal(teamUpdated.rowCount, 1, 'the team owner updates the team')

    await expectNoRows(() =>
      asUser(member, () =>
        client.query(`update public.chat_teams set description = 'Member update' where id = $1`, [
          privateTeam.id,
        ]),
      ),
    )
  })

  // ── Team membership ───────────────────────────────────────────────────────
  await test('team roster: the owner adds members, a member cannot promote themselves', async () => {
    const added = await asUser(owner, () =>
      client.query(
        `insert into public.chat_team_members (team_id, user_id, role) values ($1, $2, 'member')`,
        [privateTeam.id, outsider],
      ),
    )
    assert.equal(added.rowCount, 1)

    await expectDeny(() =>
      asUser(member, () =>
        client.query(
          `insert into public.chat_team_members (team_id, user_id, role) values ($1, $2, 'owner')`,
          [privateTeam.id, member],
        ),
      ),
    )

    await expectNoRows(() =>
      asUser(member, () =>
        client.query(`update public.chat_team_members set role = 'owner' where team_id = $1`, [
          privateTeam.id,
        ]),
      ),
    )

    const afterAdd = await asUser(outsider, async () => {
      const { rows } = await client.query(`select id from public.chat_teams where id = $1`, [
        privateTeam.id,
      ])
      return rows.length
    })
    assert.equal(afterAdd, 1, 'a newly added member now sees the private team')

    const left = await asUser(outsider, () =>
      client.query(
        `delete from public.chat_team_members where team_id = $1 and user_id = $2`,
        [privateTeam.id, outsider],
      ),
    )
    assert.equal(left.rowCount, 1, 'a member may leave a team')
  })

  // ── Channel creation rules ────────────────────────────────────────────────
  await test('channel insert: team role required for a team channel, DM needs no team', async () => {
    const created = await asUser(member, async () => {
      const { rows } = await client.query(
        `insert into public.chat_channels (team_id, kind, name, created_by)
         values ($1, 'standard', 'Member Channel', $2) returning id`,
        [publicTeam.id, member],
      )
      return rows[0].id
    })
    assert.ok(created, 'a team member creates a team channel')

    await expectDeny(() =>
      asUser(outsider, () =>
        client.query(
          `insert into public.chat_channels (team_id, kind, name, created_by)
           values ($1, 'standard', 'Outsider Channel', $2)`,
          [publicTeam.id, outsider],
        ),
      ),
    )

    const dm = await asUser(member, async () => {
      const { rows } = await client.query(
        `insert into public.chat_channels (kind, created_by) values ('dm', $1) returning id`,
        [member],
      )
      return rows[0].id
    })
    assert.ok(dm, 'a member starts a DM without a team')

    const dmMember = await client.query(
      `select role from public.chat_channel_members where channel_id = $1 and user_id = $2`,
      [dm, member],
    )
    assert.equal(dmMember.rows[0].role, 'member', 'a DM has no owner')
  })

  // ── DM dedupe key ─────────────────────────────────────────────────────────
  await test('DM dedupe: dm_key is canonical, unique and recomputed on a member change', async () => {
    const expectedPair = 'dm:' + [member, owner].sort().join(',')
    const { rows: fixtureKey } = await client.query(
      `select dm_key from public.chat_channels where id = $1`,
      [direct.id],
    )
    assert.equal(fixtureKey[0].dm_key, expectedPair, 'the member set yields the canonical key')

    const { rows: standardKey } = await client.query(
      `select dm_key from public.chat_channels where id = $1`,
      [general.id],
    )
    assert.equal(standardKey[0].dm_key, null, 'a standard channel never carries a key')

    // The DM created in the previous check holds one member, so its key is the
    // singleton set.
    const { rows: singleton } = await client.query(
      `select id, dm_key from public.chat_channels where dm_key = $1`,
      ['dm:' + member],
    )
    assert.equal(singleton.length, 1)

    // Completing that set with `owner` would recreate an existing conversation.
    await expectDeny(
      () =>
        asUser(member, () =>
          client.query(
            `insert into public.chat_channel_members (channel_id, user_id) values ($1, $2)`,
            [singleton[0].id, owner],
          ),
        ),
      ['23505'],
    )

    // A member change re-derives the key from the remaining set.
    const { rows: groupRows } = await client.query(
      `insert into public.chat_channels (kind, created_by) values ('group_dm', $1) returning id`,
      [owner],
    )
    const groupDm = groupRows[0].id
    await client.query(
      `insert into public.chat_channel_members (channel_id, user_id)
       values ($1, $2), ($1, $3)`,
      [groupDm, officeSeat, outsider],
    )
    const { rows: groupKey } = await client.query(
      `select dm_key from public.chat_channels where id = $1`,
      [groupDm],
    )
    assert.equal(groupKey[0].dm_key, 'dm:' + [owner, officeSeat, outsider].sort().join(','))

    await client.query(
      `delete from public.chat_channel_members where channel_id = $1 and user_id = $2`,
      [groupDm, officeSeat],
    )
    const { rows: groupAfter } = await client.query(
      `select dm_key from public.chat_channels where id = $1`,
      [groupDm],
    )
    assert.equal(
      groupAfter[0].dm_key,
      'dm:' + [owner, outsider].sort().join(','),
      'removing a member recomputes the key',
    )
  })

  // ── Creation flow through RLS ────────────────────────────────────────────
  await test('creation: a private team, its owner row and its channel are created under RLS', async () => {
    const teamId = await asUser(owner, async () => {
      const { rows } = await client.query(
        `insert into public.chat_teams (name, description, visibility, created_by)
         values ('RLS Created Team', 'Created under RLS', 'private', $1) returning id`,
        [owner],
      )
      return rows[0].id
    })
    assert.ok(teamId, 'the creator reads back the private team they inserted')

    const ownerRow = await asUser(owner, () =>
      client.query(
        `insert into public.chat_team_members (team_id, user_id, role) values ($1, $2, 'owner') returning team_id`,
        [teamId, owner],
      ),
    )
    assert.equal(ownerRow.rowCount, 1)

    const channelId = await asUser(owner, async () => {
      const { rows } = await client.query(
        `insert into public.chat_channels (team_id, kind, name, created_by)
         values ($1, 'private', 'Created Channel', $2) returning id`,
        [teamId, owner],
      )
      return rows[0].id
    })
    assert.ok(channelId)

    const { rows: creatorRole } = await asUser(owner, () =>
      client.query(
        `select role from public.chat_channel_members where channel_id = $1 and user_id = $2`,
        [channelId, owner],
      ),
    )
    assert.equal(creatorRole[0].role, 'owner', 'the trigger makes the creator owner')

    const added = await asUser(owner, () =>
      client.query(
        `insert into public.chat_channel_members (channel_id, user_id) values ($1, $2)`,
        [channelId, member],
      ),
    )
    assert.equal(added.rowCount, 1)

    const seen = await asUser(member, async () => {
      const { rows } = await client.query(`select id from public.chat_channels where id = $1`, [
        channelId,
      ])
      return rows.length
    })
    assert.equal(seen, 1)

    const outsiderSees = await asUser(outsider, async () => {
      const { rows } = await client.query(`select id from public.chat_channels where id = $1`, [
        channelId,
      ])
      return rows.length
    })
    assert.equal(outsiderSees, 0)

    // Leaving a private channel (DELETE ... RETURNING) still reads its own row.
    const left = await asUser(member, () =>
      client.query(
        `delete from public.chat_channel_members where channel_id = $1 and user_id = $2 returning channel_id`,
        [channelId, member],
      ),
    )
    assert.equal(left.rowCount, 1, 'a member leaves a private channel')
  })
} catch (err) {
  failed += 1
  console.error('\nFATAL:', err instanceof Error ? err.stack : err)
} finally {
  await client.query('rollback').catch(() => {})
  await client.end().catch(() => {})
}

process.stdout.write(`\nChat teams RLS summary: ${passed} passed, ${failed} failed\n\n`)
if (failed > 0) process.exit(1)
