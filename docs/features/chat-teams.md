# Chat: teams, channels and direct messages

Status: **implemented, pending integration gate** (2026-12-14). This is the in-portal
Microsoft-Teams-style workspace that replaces the retired bridge chat completely: there is no
external group link, phone number, redirect or third-party surface left in `/chat`. The build
contract is [CHAT_TEAMS_REWRITE.md](../CHAT_TEAMS_REWRITE.md); this document describes the same
module for a reviewer. Schema, server actions, queries, UI and copy land together on
`fix/deep-audit-p0` with `0078_chat_teams.sql` and `0079_chat_storage.sql`.

This document does **not** claim that the RLS suite or the Playwright chat flow has been run. Both
gates are named in §10 and in the contract (§8) and run at the integration gate; until then the
honest status is "implemented, pending integration gate".

## 1. Purpose and scope

Chat is one workspace inside the portal, not a separate messaging product:

```
┌───────────────┬────────────────────────────────────────────┬───────────────┐
│ left rail     │ channel header (name · topic · members)    │ thread pane   │
│ Teams         │ tabs: Posts | Files                        │ (when a reply │
│  ▸ Team A     │ posts list (grouped by author/day)         │  root is open)│
│    # General  │  reactions · reply count · pin · menu      │ root + replies│
│    🔒 Private │ composer (format, @mention, attach, send)  │ reply box     │
│ Direct        │                                            │               │
└───────────────┴────────────────────────────────────────────┴───────────────┘
```

A **team** is a workspace (public to the organisation or private to its members); creating one also
creates its `General` channel. A **channel** is a conversation inside a team, either `standard`
(all team members) or `private` (explicit channel members only). A **direct message** is a `dm`
(two people) or `group_dm` (3–20 people); exactly one conversation exists per member set, so
starting an existing set reopens the same conversation. A **post** is a root message; a **reply** points at the root
(`parent_id`) and never nests further, exactly one level like Teams.

In scope: teams, channels, direct messages, one-level threads, reactions, pins, `@mentions`,
attachments, search, read state, mute, archive, presence and typing. Presence is ephemeral
(Realtime), never a stored "online" flag.

Out of scope: calls and meeting links, bots, extra tabs beyond Files, federation, external guests,
and every third-party chat bridge.

## 2. Roles and who can do what

| Capability                                     |        super_admin        |           chair           |           prof            |          office           | scholars / project staff  |   btech / msc / intern    |
| ---------------------------------------------- | :-----------------------: | :-----------------------: | :-----------------------: | :-----------------------: | :-----------------------: | :-----------------------: |
| Open `/chat` and read a public team's channels |        Action only        |            Yes            |            Yes            |            Yes            |            Yes            |    Yes, while assigned    |
| Create a team or channel                       |        Action only        |            Yes            |            Yes            |            Yes            |            Yes            |    Yes, while assigned    |
| Join a public team                             |        Action only        |            Yes            |            Yes            |            Yes            |            Yes            |    Yes, while assigned    |
| Read a private team or private channel         | Only as an invited member | Only as an invited member | Only as an invited member | Only as an invited member | Only as an invited member | Only as an invited member |
| Start a DM / group DM                          |        Action only        |            Yes            |            Yes            |            Yes            |            Yes            |    Yes, while assigned    |
| Post, reply, react, pin, attach in a channel   |        Action only        |            Yes            |            Yes            |            Yes            |            Yes            |    Yes, while assigned    |
| Rename, archive, add or remove channel members |        Action only        |    Channel/team owner     |    Channel/team owner     |    Channel/team owner     |    Channel/team owner     |    Channel/team owner     |
| Edit own post; soft-delete own post            |        Action only        |            Yes            |            Yes            |            Yes            |            Yes            |    Yes, while assigned    |
| Report a post                                  |            No             |            Yes            |            Yes            |            Yes            |            Yes            |    Yes, while assigned    |
| Moderate a reported post                       |            No             |            Yes            |            No             |            Yes            |            No             |            No             |

`super_admin` sits outside the member-only `EVERYONE` route list in `src/lib/access.ts`, so it has
no `/chat` screen; "action only" means the same rule used elsewhere in the portal. A live
office/chair **seat** is not a moderator and gets **no blanket access to private conversations** —
the seat grants routes, not conversation membership.

Authority is derived in Postgres, not from the UI:

- `app.chat_team_role(team)` → `owner` / `member` / null for the caller.
- `app.can_view_chat_channel(channel)` → channel member for `dm`, `group_dm` and `private`; team
  member (or an organisation member when the team is public) for `standard`; always requires a
  live membership of the channel's organisation.
- `app.can_manage_chat_channel(channel)` → channel owner, team owner or platform `super_admin`.
- `app.can_post_chat_channel(channel)` → `can_view` **and** the channel is not archived.
- `app.can_view_chat_message(message)` → joins the message's channel.
- `app.chat_unread_count(channel)` → visible messages after `last_read_at`, excluding the caller
  and soft-deleted rows.

## 3. Workspace shape and states

- **Team** — `public` (any active member of the organisation) or `private` (team members only).
  Creating a team writes the team, its owner row for the creator, a `General` channel and its
  channel membership; the creator is `owner`.
- **Channel** — `standard` or `private`; `owner`/`member` on `chat_channel_members`. A private
  channel's member list is itself only visible to people who can view the channel.
- **Direct message** — no owner; every participant is a `member`. A `dm` is two people and a
  `group_dm` holds 3–20. Starting a member set that already exists reuses the same conversation.
- **Archive** — a team or channel is archived, never deleted. Archived conversations stay readable
  by their existing audience and refuse new posts.
- **Read state** — `chat_channel_members.last_read_at`, advanced by `markChannelReadAction` and by
  opening the channel; the sidebar badge and the nav total come from the same arithmetic.
- **Mute** — `muted_until` for 1 hour, 8 hours, 24 hours, 7 days or until unmuted; a mute stops
  push and the unread badge for that channel, not the records.
- **Edit / delete** — an author edits the content (body, subject, importance; `edited_at` set,
  sender never changes); delete is a soft delete (`deleted_at`) so the thread structure and audit
  survive.

## 4. Conversation features

- **Threads** — one level. A root post shows its reply count and last-reply time, maintained by the
  `app.chat_message_reply_stats()` trigger on insert and soft delete. The thread pane opens from a
  post and closes back to the channel.
- **Reactions** — one emoji per person per message (`unique (message_id, user_id, emoji)`); the bar
  shows counts and the caller's own state.
- **Pins** — any channel member pins or unpins a visible post; pinned posts have their own panel.
- **Mentions** — `@name` resolved against visible channel members and written to `chat_mentions`;
  a mention is what creates a notification. Mention text is rendered, never executed.
- **Attachments** — the private `chat` bucket; object name
  `chat/<channel-uuid>/<uuid>-<safe-name>`; 10 MB cap and a MIME allow-list (images, PDF, text,
  office documents, zip). A message can carry several attachments; the Files tab lists them with
  signed links. Files are never public and never inline HTML.
- **Formatting** — a pure renderer in `src/lib/chat/format.ts` handles `**bold**`, `_italic_`,
  `` `code` ``, bare `https` links (anchored with `rel="noreferrer noopener"`) and newlines. No HTML
  is accepted or injected.
- **Search** — bounded to channels the caller can see, ≤200 results, grouped by channel, with a
  jump to the message. It is a substring query, not a ranked full-text index.
- **Presence and typing** — Realtime broadcast/presence on `chat:<org-id>`; ephemeral, with no
  stored row.
- **Unread total** — `GET /api/chat/unread` returns the caller's own count only, with `ETag`/304.

## 5. UI routes, server actions and queries

`/chat` is the single route; `?channel=`, `?thread=` and `?tab=` select the pane.

| Server action                                                                                  | Purpose                                                               |
| ---------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| `createTeamAction`, `updateTeamAction`, `archiveTeamAction`                                    | Team lifecycle and visibility                                         |
| `addTeamMembersAction`, `removeTeamMemberAction`, `setTeamMemberRoleAction`, `leaveTeamAction` | Team membership and roles                                             |
| `createChannelAction`, `updateChannelAction`, `archiveChannelAction`                           | Channel lifecycle                                                     |
| `addChannelMembersAction`, `removeChannelMemberAction`, `leaveChannelAction`                   | Channel membership                                                    |
| `muteChannelAction`                                                                            | Mute 1/8/24/168 hours or until unmuted                                |
| `startDmAction`                                                                                | Open or reuse a `dm`/`group_dm`                                       |
| `sendChatMessageAction`                                                                        | Root post or reply, with optional subject, importance and attachments |
| `editChatMessageAction`, `deleteChatMessageAction`                                             | Author edit, soft delete                                              |
| `toggleReactionAction`, `pinMessageAction`, `unpinMessageAction`                               | Reactions and pins                                                    |
| `markChannelReadAction`                                                                        | Read state                                                            |
| `uploadChatAttachmentAction`                                                                   | Attachment upload into a draft message                                |
| `searchChatAction`                                                                             | Visible-message search                                                |
| `reportChatMessageAction`                                                                      | Report a post to the office queue                                     |

Every action is `'use server'`, re-derives the caller from the session, validates with Zod,
re-checks organisation and conversation authority, returns a generic message instead of SQL text,
and revalidates `/chat`.

`src/server/queries/chat.ts` (read helpers, explicit columns, user client so RLS is the authority):

```ts
loadChatSidebar(session)   // teams → channels, DMs, unread counts, last message
loadChannel(channelId)     // header, members, pinned posts, caller role
loadChannelPosts(channelId, { before?, limit = 30 })
loadThread(rootId)
loadChatFiles(channelId)
searchVisibleMessages(query, channelId?)
```

Pagination is keyset on `(created_at, id)`; the sidebar shows the last message, never a transcript.

## 6. Tables, storage and RLS

New in `0078_chat_teams.sql`: `chat_teams`, `chat_team_members`, `chat_reactions`,
`chat_pins`, `chat_attachments`, `chat_mentions`. Existing tables are extended:

- `chat_channels`: `team_id`, `kind` (`standard | private | dm | group_dm`), `topic`,
  `archived_at`, `last_message_at`; `name` is nullable only for DMs; the old channel-type column
  and both bridge columns are dropped.
- `chat_channel_members`: `role` (`owner | member`), `last_read_at`, `muted_until`.
- `chat_messages`: `parent_id`, `subject` (≤200), `importance` (`normal | high | urgent`),
  `edited_at`, `deleted_at`, `kind` (`message | system`), `reply_count`, `last_reply_at`; body
  1–8000 characters.

Every table is `ENABLE` + `FORCE ROW LEVEL SECURITY`, deny by default, with explicit grants and one
policy per allowed operation. Reads are scoped to the channel's organisation as well as the
conversation rule, so a cross-org id returns nothing. `chat_messages`, `chat_reactions`,
`chat_pins` and `chat_channel_members` join the `supabase_realtime` publication idempotently;
presence and typing use broadcast only and write no row.

`0079_chat_storage.sql` creates the private `chat` bucket:

| Bucket | Public | Limit                                           | Read                                                          | Write                                                                           |
| ------ | ------ | ----------------------------------------------- | ------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| `chat` | No     | 10 MB; images, PDF, text, office documents, zip | `app.can_view_chat_channel(app.chat_channel_from_path(name))` | authenticated upload into a channel the caller can post to, owned by the caller |

`app.chat_channel_from_path(name)` parses the channel UUID from the object path, so a signed URL
cannot be minted for a channel the caller cannot view. Uploaded files are served through
short-lived signed links; there is no public chat object and no inline rendering of a stored file.

## 7. Notifications and email

Chat is deliberately email-free:

- A **mention**, a **DM** and a **reply to your post** create an in-app notification and a
  best-effort web push. A channel post that mentions nobody notifies no one.
- Channel posts never email, and no message body, attachment, file name or channel transcript is
  ever placed in a mail body or in a push payload.
- Recipients are filtered to the channel's organisation and re-checked against
  `can_view_chat_channel` at send time, so a removed member stops receiving immediately.
- Mute suppresses push for that channel; the in-app row still exists.
- Chat's delivery class is `chat.activity`: email class `never`, in-app plus best-effort push only,
  and no message body or file name can be mailed.

## 8. Errors, limits and edge cases

| Case                                            | Behaviour                                                                                         |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| Two people start the same DM at once            | The action sorts the member set and reuses an existing conversation; the second caller reopens it |
| Posting to an archived channel                  | Refused by `can_post_chat_channel`; the channel stays readable                                    |
| Reading a private channel without membership    | RLS returns nothing; the UI shows the channel as unavailable, not "empty"                         |
| A user is removed from a channel                | Their past rows remain for the record; they lose read, post, reaction and file access immediately |
| Attachment over 10 MB or a disallowed MIME type | Rejected by the bucket policy and the action before a message is written                          |
| Edited post                                     | Content changes, `edited_at` is set, the author cannot change; the reader sees "edited"           |
| Deleted root with replies                       | Soft delete keeps the thread readable; deleting a reply decrements the root's reply count         |
| Search across an invisible channel              | Impossible: the query is filtered by `can_view_chat_channel`                                      |
| Cross-org channel id                            | Denied by the org-scope policy; a foreign UUID is indistinguishable from a missing one            |
| Team archived                                   | Read-only; no new channels or posts                                                               |
| Session becomes `blocked`/`suspended`/`alumni`  | `app.is_member()` refuses writes; page access follows the normal profile gate                     |

## 9. Known limitations and not-included

- No calls, meeting joins, screen share or voice notes.
- No bots, apps, extra tabs beyond Files, or workflow cards inside a post.
- No federation, external guests or cross-organisation conversations: chat never leaves the org.
- No third-party bridge of any kind; the old link/number columns are gone, not hidden.
- No nested replies beyond one level, and no per-message read receipts (read state is per channel).
- Search is substring-based; there is no ranked full-text index or command palette.
- Push, like every other push in this build, is best-effort; the in-app row is the record.

## 10. Gates and manual acceptance checks

The gates are described, not claimed as run by this document. The integration gate runs:

```bash
npx supabase db reset                          # 0078 and 0079 apply from empty
npm run test:rls                               # chat allow + deny cases
EMAIL_PROVIDER=smtp npm run test:e2e           # seeded stack; no real mail
npm test
npm run typecheck
npm run lint
npm run build
```

RLS cases that must pass, live and rolled back: public vs private team, standard vs private
channel, DM and group DM, cross-org channel id, non-member read, archived read **and** refused
post, unread arithmetic, reaction/pin/mention policies, attachment path parsing and a signed-URL
denial for a non-member.

Playwright flow: create team → create channel → post → reply in the thread → react → mention a
member; open a DM from the sidebar; confirm a private channel is absent for a non-member; search
finds a post.

Manual checks a reviewer can run against a seeded stack:

1. Create a private team with one other person; confirm it is absent for a third member, and that
   a chair or office account that is not a member cannot open it by URL.
2. Post a message with two attachments; confirm both open through signed links and that no link
   works after removal from the channel.
3. Mention a member; confirm they receive one in-app notification and no email.
4. Archive a channel; confirm it stays readable, its composer is disabled, and a reply is refused.
5. Open `/chat` in a second session and confirm presence and typing appear, then disappear without
   a stored row.

## 11. File map

The contract ([CHAT_TEAMS_REWRITE.md](../CHAT_TEAMS_REWRITE.md) §6) is the intended set; this
list follows the files in the tree and both are reconciled at the integration gate (the read
helpers and the pure formatter are the last two landing).

- **Database** — `supabase/migrations/0078_chat_teams.sql` and `0079_chat_storage.sql`.
- **Read queries** — `src/server/queries/chat.ts` (sidebar, channel, posts, thread, files, search)
  and `src/server/queries/chat-unread.ts` (badge).
- **Server actions** — `src/server/actions/chat.ts`.
- **Routes** — `src/app/(app)/chat/page.tsx`, `src/app/api/chat/unread/route.ts`, and
  `src/components/layout/chat-nav-badge.tsx`.
- **Client UI** — `src/components/chat/`: `chat-shell.tsx`, `sidebar.tsx`, `channel-view.tsx`,
  `message-list.tsx`, `message-item.tsx`, `message-actions.tsx`, `composer.tsx`, `thread-pane.tsx`,
  `reaction-bar.tsx`, `create-team-dialog.tsx`, `create-channel-dialog.tsx`, `dm-dialog.tsx`,
  `members-panel.tsx`, `channel-settings.tsx`, `search-dialog.tsx`, `pinned-panel.tsx`,
  `attachment-picker.tsx`, `use-chat-realtime.ts`, `presence-indicator.tsx`, `types.ts`.
- **Copy** — `src/components/chat/copy.ts`: the typed `chatCopy` for the sidebar, channel,
  composer, thread, dialogs, search, files and members.
- **Formatting** — `src/lib/chat/format.ts`: pure, no HTML injection.
