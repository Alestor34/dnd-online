-- ============================================================================
-- 0002: portrait storage bucket + policies
-- ============================================================================

insert into storage.buckets (id, name, public)
values ('portraits', 'portraits', true)
on conflict (id) do nothing;

-- Public read (portraits render for the whole party).
create policy "portraits public read" on storage.objects
  for select to public using (bucket_id = 'portraits');

-- Authenticated users may upload only under their own user-id folder,
-- and only replace/delete their own files.
create policy "portraits own insert" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'portraits' and (storage.foldername(name))[1] = auth.uid()::text);

create policy "portraits own update" on storage.objects
  for update to authenticated
  using (bucket_id = 'portraits' and (storage.foldername(name))[1] = auth.uid()::text);

create policy "portraits own delete" on storage.objects
  for delete to authenticated
  using (bucket_id = 'portraits' and (storage.foldername(name))[1] = auth.uid()::text);
