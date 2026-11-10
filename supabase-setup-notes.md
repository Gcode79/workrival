# Supabase Storage setup

Checked November 6, 2026. The owner authorized Storage setup only for the WorkRival main project shown in their screenshot. The target host was checked against that project reference before requests were made. The staging project was not accessed. Supabase Database and Auth were not changed.

## Verified change

Created and read back one bucket, `workrival-private-media`, in the main project. Verified settings: private (`public: false`), 20 MiB per file, and allowed MIME types `video/mp4`, `video/webm`, and `video/quicktime`. No objects were uploaded. No existing bucket was updated or deleted.

The bucket settings match the app's intended video types and maximum. Private buckets require access-controlled reads or time-limited signed URLs; public buckets bypass read controls. Sources: [Supabase bucket fundamentals](https://supabase.com/docs/guides/storage/buckets/fundamentals), [createBucket reference](https://supabase.com/docs/reference/javascript/storage-from-createbucket).

## Current application status

WorkRival now has local server-side code for standard uploads through 6 MiB and TUS uploads above 6 MiB, using fixed 6 MiB chunks and a 20 MiB maximum. It includes opaque upload IDs, an authenticated same-origin TUS relay, private playback authorization, and a durable reference-aware deletion/retry queue. The browser is not sent the service key, Supabase session URL, signed URL, or private object path.

This code passed mocked provider tests and a 63-check isolated MariaDB run applying migrations 0000–0009. Those checks did not contact Supabase. No live Storage API request or object upload/delete has been performed, and `PRIVATE_MEDIA_STORAGE_IMPLEMENTED` remains `false`. Uploads and story publishing remain disabled. Obtain separate approval before any real-object test. Migrations 0006–0009 are application MySQL changes; they have not been applied to the managed database. Existing legacy direct links, if any, may still be accessible and need separate cleanup.

## TUS requirements and sources

Supabase recommends TUS for files above 6 MiB, requires each chunk to be exactly `6 * 1024 * 1024` bytes, and recommends the project's direct `*.storage.supabase.co` hostname. WorkRival uses `tus-js-client` behind its authenticated same-origin relay so the browser never sees the provider upload URL or service-role authorization. The implementation validates owner, total length, offsets, initial signature, and completion length; these are code-level checks, not live provider evidence. Source: [Supabase resumable uploads](https://supabase.com/docs/guides/storage/uploads/resumable-uploads).

Supabase Free-tier storage and egress are limited; viral traffic can exceed included allowances. Do not promise unlimited or guaranteed-$0 delivery. Sources: [billing](https://supabase.com/docs/guides/platform/billing-on-supabase), [storage usage](https://supabase.com/docs/guides/platform/manage-your-usage/storage).
