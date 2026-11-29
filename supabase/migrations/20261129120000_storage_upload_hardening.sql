-- Security Hardening (F-015): Enforce strict MIME allowlists, file size caps,
-- and owner-scoped storage object policies across captain-documents, receipts, and captain-ads.

-- 1. Bucket-level MIME type & file size restrictions
update storage.buckets
set
  public = false,
  file_size_limit = 5242880,
  allowed_mime_types = array['image/jpeg', 'image/png', 'image/webp', 'application/pdf']
where id in ('captain-documents', 'receipts');

update storage.buckets
set
  public = true,
  file_size_limit = 3145728,
  allowed_mime_types = array['image/jpeg', 'image/png', 'image/webp', 'image/gif']
where id = 'captain-ads';

-- 2. Tighten captain-ads insert/update policies (prevent cross-user overwrites & unsafe extensions)
drop policy if exists captain_ads_storage_insert_authenticated on storage.objects;
create policy captain_ads_storage_insert_authenticated
  on storage.objects for insert
  to authenticated
  with check (
    bucket_id = 'captain-ads'
    and (storage.foldername(name))[1] = (select auth.uid())::text
    and position('..' in name) = 0
    and lower(name) ~ '^[^/]+/seat_[0-9]+_[0-9]+(_[a-f0-9-]+)?\.(png|jpe?g|webp|gif)$'
  );

drop policy if exists captain_ads_storage_update_own on storage.objects;
create policy captain_ads_storage_update_own
  on storage.objects for update
  to authenticated
  using (
    bucket_id = 'captain-ads'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  )
  with check (
    bucket_id = 'captain-ads'
    and (storage.foldername(name))[1] = (select auth.uid())::text
    and position('..' in name) = 0
    and lower(name) ~ '^[^/]+/seat_[0-9]+_[0-9]+(_[a-f0-9-]+)?\.(png|jpe?g|webp|gif)$'
  );

-- 3. Tighten captain-documents & receipts upload policies with safe extension & traversal checks
drop policy if exists captain_documents_insert_own on storage.objects;
create policy captain_documents_insert_own
  on storage.objects for insert
  to authenticated
  with check (
    bucket_id = 'captain-documents'
    and (storage.foldername(name))[1] = (select auth.uid())::text
    and position('..' in name) = 0
    and lower(name) ~ '^[^/]+/[a-z0-9._-]+\.(png|jpe?g|webp|pdf)$'
  );

drop policy if exists receipts_upload_own on storage.objects;
create policy receipts_upload_own
  on storage.objects for insert
  to authenticated
  with check (
    bucket_id = 'receipts'
    and (storage.foldername(name))[1] = (select auth.uid())::text
    and position('..' in name) = 0
    and lower(name) ~ '^[^/]+/[a-z0-9._-]+\.(png|jpe?g|webp|pdf)$'
  );
