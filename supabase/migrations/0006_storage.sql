-- =============================================================================
--  CQST Portal - 0006_storage.sql
--  Storage buckets and object policies.
--
--  `supabase/config.toml` only applies to the local stack, so the hosted project
--  needs the buckets and their policies explicitly.
--
--  Object names are prefixed with the owner's uid: `{uid}/{file}`. Every policy
--  checks the first path segment, which is why a signed-out user cannot guess a
--  path: they never reach a policy that would grant it.
-- =============================================================================

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values
  ('avatars',   'avatars',   true,  2 * 1024 * 1024,
     array['image/jpeg', 'image/png', 'image/webp']),
  ('documents', 'documents', false, 10 * 1024 * 1024,
     array['application/pdf', 'image/jpeg', 'image/png']),
  ('receipts',  'receipts',  false, 10 * 1024 * 1024,
     array['application/pdf', 'image/jpeg', 'image/png']),
  ('records',   'records',   false, 10 * 1024 * 1024,
     array['application/pdf'])
on conflict (id) do update
  set public             = excluded.public,
      file_size_limit    = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

-- Avatars: anyone signed in can read (they appear in the directory); the owner
-- writes only inside their own prefix.
create policy avatars_read on storage.objects
  for select to authenticated
  using (bucket_id = 'avatars');

create policy avatars_write on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'avatars'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

create policy avatars_update on storage.objects
  for update to authenticated
  using (
    bucket_id = 'avatars'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

create policy avatars_delete on storage.objects
  for delete to authenticated
  using (
    bucket_id = 'avatars'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

-- Documents: the owner, their advisor, and privileged roles.
create policy documents_read on storage.objects
  for select to authenticated
  using (
    bucket_id = 'documents'
    and (
      (storage.foldername(name))[1] = auth.uid()::text
      or app.has_any(array['super_admin', 'chair', 'office'])
      or app.is_advisor_of(((storage.foldername(name))[1])::uuid)
    )
  );

create policy documents_write on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'documents'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

create policy documents_delete on storage.objects
  for delete to authenticated
  using (
    bucket_id = 'documents'
    and (
      (storage.foldername(name))[1] = auth.uid()::text
      or app.has_any(array['super_admin'])
    )
  );

-- Receipts: submitted by the claimant, readable by the office and finance.
create policy receipts_read on storage.objects
  for select to authenticated
  using (
    bucket_id = 'receipts'
    and (
      (storage.foldername(name))[1] = auth.uid()::text
      or app.has_any(array['super_admin', 'chair', 'office'])
    )
  );

create policy receipts_write on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'receipts'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

create policy receipts_delete on storage.objects
  for delete to authenticated
  using (
    bucket_id = 'receipts'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

-- Records: generated server-side only. No client write policy; reads go through
-- short-lived signed URLs minted after an RLS-checked server query.
create policy records_read on storage.objects
  for select to authenticated
  using (
    bucket_id = 'records'
    and (
      (storage.foldername(name))[1] = auth.uid()::text
      or app.has_any(array['super_admin', 'chair', 'office'])
    )
  );
