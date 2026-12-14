# Chat rewrite: in-portal Microsoft Teams-style workspace

Status: **shipped, gates green** (2026-12-14). The schema (`0078`–`0082`),
actions, queries, UI and copy are on `fix/deep-audit-p0`. On a clean database:
`db reset` through `0082`, the chat RLS suite **17/17**, the main RLS suite
**77/77**, and the Playwright suite **19/19** including the four chat flows. This
replaces the retired bridge chat completely. No external chat link, number,
redirect or third-party surface is kept. Everything happens inside the portal.

This document is the single source of truth for the rewrite. Agents own the
files named in §8; anything not listed is out of scope.

---

## 1. Product shape (Teams-like, scoped to CQST)

Three-pane workspace:

```
┌───────────────┬────────────────────────────────────────────┬───────────────┐
│ left rail     │ channel header (name · topic · members)    │ thread pane   │
│               │ tabs: Posts | Files                         │ (when a reply │
│ Teams         │                                            │  root is open)│
│  ▸ Team A     │  posts list (grouped by author/day)        │               │
│    # General  │   · reactions · reply count · pin · menu   │  root + replies│
│    🔒 Private │                                            │  reply box    │
│ Direct        │  composer (format, @mention, attach, send) │               │
│  · Person     │                                            │               │
└───────────────┴────────────────────────────────────────────┴───────────────┘
```

- **Team** = workspace (`chat_teams`). Public (any org member) or private
  (team members only). Creating a team also creates a `General` channel.
- **Channel** = conversation inside a team: `standard` (all team members) or
  `private` (explicit channel members only).
- **Direct message** = `dm` (two people) or `group_dm` (3–20 people). Exactly
  one conversation per member set; starting an existing set reuses it.
- **Post / reply** = one level of threading, like Teams. A reply's `parent_id`
  is the root post; replies do not nest further.
- **Reactions, pins, mentions, attachments, read state, search, mute, archive,
  presence, typing** are in scope. Presence is ephemeral (Realtime), never a
  stored "online" flag.

Out of scope: calls, meeting links, bots, tabs beyond Files, federation,
external guests, and every third-party chat bridge.

## 2. Data model (migration 0078 + 0079)

`0078_chat_teams.sql` — schema, backfill, RLS, realtime.
`0079_chat_storage.sql` — the `chat` storage bucket and its policies.

### New tables

```sql
chat_teams(
  id uuid pk, org_id uuid not null → org_units, name text 2..120,
  description text ≤1000, visibility 'public'|'private' default 'public',
  created_by uuid → profiles, created_at, updated_at, archived_at
)
chat_team_members(
  team_id → chat_teams on delete cascade, user_id → profiles,
  role 'owner'|'member' default 'member', added_by, joined_at,
  primary key (team_id, user_id)
)
chat_reactions(
  id uuid pk, message_id → chat_messages on delete cascade,
  user_id → profiles, emoji text 1..32, created_at,
  unique (message_id, user_id, emoji)
)
chat_pins(
  channel_id → chat_channels on delete cascade, message_id → chat_messages,
  pinned_by, created_at, primary key (channel_id, message_id)
)
chat_attachments(
  id uuid pk, message_id → chat_messages on delete cascade,
  storage_path text, file_name text, mime_type text, size_bytes bigint,
  uploaded_by, created_at
)
chat_mentions(
  message_id → chat_messages on delete cascade, user_id → profiles,
  created_at, primary key (message_id, user_id)
)
```

### `chat_channels` (existing) — add / change

- add `team_id uuid null → chat_teams on delete cascade`
- add `kind text not null default 'standard'` check in
  (`standard`, `private`, `dm`, `group_dm`)
- add `topic text`, `archived_at timestamptz`, `last_message_at timestamptz`
- `name` becomes nullable; check: `kind in ('dm','group_dm') or name is not null`
- backfill: `channel_type = 'direct'` → `kind='dm'`; `'support'`/`'group'` →
  `kind='standard'`; the legacy bridge value → `kind='standard'` (the link
  columns are dropped, not migrated).
- drop `channel_type` and both bridge columns
- index `(team_id, kind, archived_at)`, `(org_id, kind)`, `(last_message_at desc)`

### `chat_channel_members` (existing) — add

- `role text default 'member'` check (`owner`,`member`)
- `last_read_at timestamptz default now()`
- `muted_until timestamptz`
- creator of a channel/team is `owner`; DMs have no owner
  (`role='member'` everywhere)

### `chat_messages` (existing) — add

- `parent_id uuid null → chat_messages on delete cascade`
- `subject text ≤200`, `importance 'normal'|'high'|'urgent' default 'normal'`
- `edited_at`, `deleted_at`, `kind 'message'|'system' default 'message'`
- `reply_count int not null default 0`, `last_reply_at timestamptz`
- body limit becomes 1..8000
- index `(channel_id, parent_id, created_at)`, `(parent_id, created_at)`
- trigger `app.chat_message_reply_stats()` maintains `reply_count` and
  `last_reply_at` on the root for inserts and soft deletes.

Backfill: every existing channel is attached to a per-org `General` team named
`CQST` (created if absent), every existing channel creator becomes
`role='owner'`, and `last_read_at` starts at the member's `joined_at`. No
message is deleted.

## 3. Permission model

Helpers (security definer, pinned `search_path`):

- `app.chat_team_role(team uuid) → text|null` (`owner`/`member` for `auth.uid()`)
- `app.can_view_chat_channel(channel uuid) → boolean`:
  - caller is an active member of the channel's org;
  - `dm`/`group_dm`: caller is a channel member;
  - `private`: caller is a channel member;
  - `standard`: caller is a team member, or the team is `public` and caller is
    an org member;
  - archived channels remain readable by the same audience.
- `app.can_manage_chat_channel(channel uuid) → boolean`: channel `owner`,
  team `owner`, or platform `super_admin`. Office/chair seats do **not** get
  blanket access to private conversations.
- `app.can_post_chat_channel(channel uuid) → boolean`: `can_view` and
  `archived_at is null`.
- `app.can_view_chat_message(message uuid) → boolean` (joins the channel).
- `app.chat_unread_count(channel uuid) → int` (messages after `last_read_at`,
  excluding the caller and deleted rows).

RLS (deny by default, `FORCE ROW LEVEL SECURITY`, explicit grants):

| Table | select | insert | update | delete |
| --- | --- | --- | --- | --- |
| `chat_teams` | org member and (public or team member or SA) | org member, `created_by = auth.uid()`, `org_id = active_org` | team owner or SA | none (archive) |
| `chat_team_members` | can view team | team owner adds; creator inserts own owner row | role by owner | owner removes, self leaves |
| `chat_channels` | `can_view_chat_channel` | org member + team role + `created_by=self` | `can_manage` | none (archive) |
| `chat_channel_members` | `can_view` (member list is visible) | `can_manage` or self-join public team | self: `last_read_at`/`muted_until`; manager: role | self leaves; manager removes |
| `chat_messages` | `can_view_chat_channel(channel_id)` | `can_post` + `sender_id=self` + parent in same channel | author edits content (sender unchanged), manager soft-deletes | none (soft) |
| `chat_reactions` | can view message | own, message visible | none | own |
| `chat_pins` | can view channel | channel member, message in channel | none | any member unpins |
| `chat_attachments` | can view message | uploader = self, message authored by self | none | none |
| `chat_mentions` | can view message | rows written by the sender's insert trigger/action | none | cascade |

Storage `chat` bucket: object name `chat/<channel-uuid>/<uuid>-<safe-name>`;
insert allowed when `can_post_chat_channel(<channel-uuid>)`, select when
`can_view_chat_channel(<channel-uuid>)`; 10 MB cap, MIME allow-list
(images, PDF, text, office, zip). Helper `app.chat_channel_from_path(name)`.

Realtime: add `chat_messages`, `chat_reactions`, `chat_pins`,
`chat_channel_members` to the `supabase_realtime` publication (idempotent).
Presence/typing use Realtime broadcast + presence on
`chat:<org-id>`; no table.

## 4. Server action API

All actions: `'use server'`, `requireUser`-equivalent active check, Zod
`safeParse`, org/authority check, generic error text (never raw SQL), and
`revalidatePath('/chat')` after success. Signatures:

```ts
createTeamAction({ name, description?, visibility, memberIds? })
  → { ok: true, teamId, channelId } | { ok: false, message }
updateTeamAction({ teamId, name?, description?, visibility? })
archiveTeamAction({ teamId })
addTeamMembersAction({ teamId, userIds })
removeTeamMemberAction({ teamId, userId })
setTeamMemberRoleAction({ teamId, userId, role })
leaveTeamAction({ teamId })

createChannelAction({ teamId, name, topic?, kind: 'standard'|'private', memberIds? })
updateChannelAction({ channelId, name?, topic? })
archiveChannelAction({ channelId })
addChannelMembersAction({ channelId, userIds })
removeChannelMemberAction({ channelId, userId })
leaveChannelAction({ channelId })
muteChannelAction({ channelId, muted: boolean, hours?: 1|8|24|168|0 })

startDmAction({ userIds })  // 1..19 others; reuses an exact member set
sendChatMessageAction({ channelId, body, parentId?, subject?, importance?, attachmentIds? })
editChatMessageAction({ messageId, body })
deleteChatMessageAction({ messageId })          // soft
toggleReactionAction({ messageId, emoji })
pinMessageAction({ messageId })
unpinMessageAction({ messageId })
markChannelReadAction({ channelId })
uploadChatAttachmentAction(formData)             // file + channelId draft row
searchChatAction({ query, channelId? })          // ≤200 results, visible channels
reportChatMessageAction({ messageId, reason })   // chat_reports
```

Notifications: a mention, a DM, and a reply to your post create an in-app
notification (existing `notifications` table) and a best-effort push. Channel
posts do not email. Never email message bodies. Recipients are filtered to the
channel org and to members who can still see the channel.

## 5. Queries (server-only)

`src/server/queries/chat.ts`:

```ts
loadChatSidebar(session)  // teams → channels, DMs, unread counts, last message
loadChannel(channelId)    // header, members, pinned, caller role
loadChannelPosts(channelId, { before?, limit=30 })
loadThread(rootId)
loadChatFiles(channelId)
searchVisibleMessages(query, channelId?)
```

Every read is org-scoped and uses the user client (RLS is the authority), with
explicit columns only. Pagination is keyset on `(created_at, id)`.

## 6. UI files (client components under `src/components/chat/`)

| File | Responsibility |
| --- | --- |
| `page.tsx` | server page: sidebar + active channel + thread, search params `channel`, `thread`, `tab` |
| `chat-shell.tsx` | client layout, selection state, mounts realtime provider |
| `sidebar.tsx` | teams accordion, channels, DMs, unread badges, create buttons |
| `channel-view.tsx` | header, tabs, posts/files, composer, thread toggle |
| `message-list.tsx` | grouped posts, day dividers, load older |
| `message-item.tsx` | author, time, body (safe formatting), reactions, reply count, pin/menu |
| `composer.tsx` | textarea, bold/italic/code/link, @mention list, attachment, send |
| `thread-pane.tsx` | root + replies, reply composer, close |
| `reaction-bar.tsx` | emoji picker + counts |
| `create-team-dialog.tsx` | name, description, visibility, member picker |
| `create-channel-dialog.tsx` | name, topic, standard/private, members |
| `dm-dialog.tsx` | one or more people, opens/reuses DM |
| `members-panel.tsx` | members, roles, add/remove, leave |
| `channel-settings.tsx` | rename/topic/archive/mute |
| `search-dialog.tsx` | query, results grouped by channel, jump |
| `pinned-panel.tsx` | pinned posts |
| `attachment-picker.tsx` | file input, progress, list |
| `use-chat-realtime.ts` | subscribe messages/reactions/pins, presence, typing |
| `presence-indicator.tsx` | online dot, "typing…" |

Formatting: a tiny pure renderer (`src/lib/chat/format.ts`) for `**bold**`,
`_italic_`, `` `code` ``, bare https links (rendered as anchors with
`rel="noreferrer noopener"`), @mentions, and newlines. No HTML injection.

## 7. Navigation and copy

- Sidebar label stays **Chat**; page title **Chat**.
- Unread total badge on the nav item, from `GET /api/chat/unread`
  (ETag/304, own rows only).
- Remove every legacy bridge string, field, doc reference and test.
- `docs/features/chat-teams.md` replaces the old chat section; `FEATURES.md`,
  `DOCS_INDEX.md`, `AS-BUILT.md`, `USE_CASES.md`, `ROLES.md` updated.

## 8. Definition of done

All gates below were run on a clean `db reset` through `0082` on 2026-12-14.

- `npx supabase db reset` applies `0078`–`0082` from empty.
- RLS: allow + deny for public/private team, standard/private channel, DM,
  cross-org, non-member, archived read; unread count; reactions/pins/mentions;
  attachments path. Live, rolled back.
- Unit: formatting/mentions, unread arithmetic, DM dedupe key, action source
  contracts.
- E2E: create team → channel → post → thread reply → reaction → mention;
  DM from sidebar; private channel hidden from non-member; search finds a post.
- `npm test`, `typecheck`, `lint`, `build` green; `test:e2e:list` loads.
- No bridge symbol, link or column remains.
