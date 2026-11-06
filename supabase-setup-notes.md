# Supabase Storage setup

Checked November 6, 2026. The owner authorized Storage setup only for the WorkRival main project shown in their screenshot. The target host was checked against that project reference before requests were made. The staging project was not accessed. Supabase Database and Auth were not changed.

## Verified change

Created and read back one new bucket, `workrival-private-media`, in the main project. The verified settings are: private (`public: false`), 20 MiB per file, and allowed MIME types `video/mp4`, `video/webm`, and `video/quicktime`. No objects were uploaded. No existing bucket was updated or deleted.

The 20 MiB size limit and three allowed video types match the current server upload limits and validation. Source for bucket settings: [Supabase JavaScript Storage `createBucket`](https://supabase.com/docs/reference/javascript/storage-from-createbucket). Supabase also documents that private buckets require access-controlled reads or time-limited signed URLs, while public buckets bypass read access controls: [bucket fundamentals](https://supabase.com/docs/guides/storage/buckets/fundamentals).

## Important remaining work

This is infrastructure setup, not application integration. The app code has not been connected to this bucket. Video upload and story publication must remain disabled until the server uses the private bucket, serves media only after authorization and public-visibility checks, and handles deletion safely. Do not expose the server key or private object paths to browsers. No Supabase database migration or authentication change is needed for a Storage-only integration.

Supabase's Free plan currently includes 1 GB of file storage and limited egress; viral video traffic can exceed those allowances. Do not promise unlimited or guaranteed-$0 operation. Sources: [billing](https://supabase.com/docs/guides/platform/billing-on-supabase) and [storage usage](https://supabase.com/docs/guides/platform/manage-your-usage/storage).
