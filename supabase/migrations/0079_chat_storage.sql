-- =============================================================================
--  CQST Portal - 0079_chat_storage.sql
--
--  The `chat` storage bucket for message attachments
--  (docs/CHAT_TEAMS_REWRITE.md §3).
--
--  Object name: chat/<channel-uuid>/<uuid>-<safe-name>
--  Write allowed when `app.can_post_chat_channel(<channel-uuid>)`.
--  Read allowed when `app.can_view_chat_channel(<channel-uuid>)`.
--  10 MB cap, MIME allow-list: images, PDF, plain text, office documents, zip.
--  No update or delete policy: an attachment is immutable once uploaded, and
--  an orphaned upload is cleaned up by the service role.
--
--  Forward-only and idempotent.
-- =============================================================================

set search_path = public, extensions, pg_temp;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'chat',
  'chat',
  false,
  10 * 1024 * 1024,
  array[
    'image/jpeg',
    'image/png',
    'image/webp',
    'image/gif',
    'application/pdf',
    'text/plain',
    'text/csv',
    'text/markdown',
    'application/msword',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.ms-excel',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'application/vnd.ms-powerpoint',
    'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    'application/zip',
    'application/x-zip-compressed'
  ]
)
on conflict (id) do update
  set public             = excluded.public,
      file_size_limit    = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists chat_storage_read on storage.objects;
create policy chat_storage_read on storage.objects
  for select to authenticated
  using (
    bucket_id = 'chat'
    and app.can_view_chat_channel(app.chat_channel_from_path(name))
  );

drop policy if exists chat_storage_write on storage.objects;
create policy chat_storage_write on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'chat'
    and app.can_post_chat_channel(app.chat_channel_from_path(name))
  );

comment on policy chat_storage_read on storage.objects is
  'Chat attachment readable only by someone who can view its channel (0079).';
comment on policy chat_storage_write on storage.objects is
  'Chat attachment uploadable only into a channel the caller can post in (0079).';
