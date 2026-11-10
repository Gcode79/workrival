# WorkRival — current project status

Last updated: November 10, 2026. WorkRival is an early mobile-first professional network prototype. Its build pipeline is prepared and passes local preflight, but this is not a claim that the service is production-ready or deployed.

## What is implemented

The app includes public browsing, profession-focused challenges, voting, member profiles, a private-by-default résumé, a before/process/after story editor, creator authenticity attestations, reporting and limited admin review, a member dashboard, public-page metadata, and native link sharing with copy-link fallback.

The application has local code for private Supabase Storage, opaque upload IDs, an authenticated same-origin TUS relay, an access-checked media proxy, and durable reference-aware deletion/retry. Uploads of up to 6 MiB use the server adapter; larger files use TUS with fixed 6 MiB chunks and a 20 MiB maximum. The implementation keeps the service key, provider session URL, signed URL, and private object path server-side. Public playback checks current story visibility, clip membership, and completed-upload state.

Provider-specific account-link start/callback/status/disconnect code exists for Instagram, Facebook, TikTok, and YouTube. Tokens are encrypted server-side, and OAuth state is bound to the initiating member and session. This is account linking only: video import and direct publishing are not implemented. YouTube linking currently requires a Google account with exactly one channel; the UI discloses that limitation before OAuth.

## Important limits

- **Video remains fail-closed.** `PRIVATE_MEDIA_STORAGE_IMPLEMENTED` is still `false`; uploads and story publishing remain disabled before large request bodies are parsed. No live Supabase Storage request or object upload/delete has been performed. The private bucket is configured in the designated main project (20 MiB, MP4/WebM/QuickTime); staging, Supabase Database, and Supabase Auth were not changed.
- TUS and private media behavior are validated with mocks and a local isolated database only. Do not enable the media gate until real provider behavior is separately approved and verified. Any real object test still needs separate approval. Previously shared legacy direct storage links, if any, may remain accessible.
- The four social integrations are not live: provider app credentials, registered callbacks, permission grants, app review, and real account authorization are not configured or verified. See [`social-integrations.md`](/home/ubuntu/workstory/social-integrations.md).
- WorkRival sign-in is separate from these provider connections. Creator attestation is not independent verification; the platform cannot reliably prove a video was not AI-generated or previously altered.
- The application code requires migrations 0006–0009. Those migrations passed only in a disposable local database and have **not** been applied to the managed project database.
- The Dockerfile, health route, no-cost preflight command, and manual Webdev deployment declaration are prepared. `publishing.auto_publish` is `false`. No deployment occurred. A public domain/origin is not selected, and hosting, storage, egress, and database use are not guaranteed to remain free.

## Latest validation evidence

On November 10, `pnpm preflight:deploy` passed sequentially: TypeScript check, **210 automated tests across 21 files**, **6 mocked video-export checks**, and the production client/server build. The build produces `dist/public/index.html` and `dist/index.js`. Vite still reports two non-blocking warnings: the runtime platform-config script is deliberately external, and the JavaScript bundle is above 500 kB (about 618 kB raw / 180 kB gzip). A local HTTP smoke check returned 200 for `/api/health` and `/manus-routes.json`; TUS creation returned 503 while the fail-closed gate was off.

A guarded isolated MariaDB 10.11 run applied migrations 0000–0009 and passed **63 checks**. The disposable loopback database and datadir were removed. Supabase calls were mocked and external fetch was blocked; the managed database and live storage were not used. An independent read-only code review found one YouTube eligibility gap; the member UI now discloses the single-channel restriction before OAuth. See [`QUALITY.md`](/home/ubuntu/workstory/QUALITY.md) for detailed evidence and limits.

## Remaining launch blockers

1. **Private media:** Obtain separate approval for live storage validation, verify TUS upload/playback/deletion against the real private bucket, and keep the gate off until then.
2. **Database rollout:** Review and apply migrations 0006–0009 to the managed database through an explicit controlled step before any deployment using this code.
3. **Social providers:** Supply provider app credentials, configure fixed HTTPS callbacks, obtain any required permissions/reviews, and validate real account flows. Import and direct publishing remain separate unimplemented features.
4. **Safety and operations:** Broader moderation/appeals, real-device session and media testing, multi-instance abuse and egress controls, observability, and a cost plan remain open. A strict $0 budget cannot guarantee $0 hosting or viral video delivery.
5. **Public launch:** Choose and verify a public domain/origin and complete any required canonical, sitemap, provider callback, and deployment setup. Deployment remains on hold.
