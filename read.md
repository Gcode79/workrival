# WorkRival — current project status

Last updated: November 6, 2026. WorkRival is an early mobile-first professional network concept for hands-on workers. This file supplements `README.md`; it does not claim the product is deployed or ready for public launch.

## What is implemented

The app includes public browsing, profession-focused challenges, optional participation and community voting, member profiles, an optional private PDF résumé, a before/process/after story editor, creator authenticity attestations, reporting and limited admin review, a member dashboard, and search-friendly public page metadata. The interface supports device-native link sharing and a copy-link fallback.

## Important limits

- Video upload and story publication are deliberately blocked in the current build. The existing app storage path can expose original footage and does not provide the deletion controls needed for safe posting.
- A private Supabase Storage bucket, `workrival-private-media`, has been created and verified in the owner-designated main project. It has a 20 MiB per-file limit and accepts MP4, WebM, and QuickTime video types. No objects were uploaded; the app is not yet connected to this bucket. Staging, Supabase Database, and Supabase Auth were not changed.
- Instagram, Facebook, TikTok, and YouTube account connections, sign-in, imports, and direct video publishing are not implemented. Link sharing is not a substitute for those integrations.
- The creator attestation is a pledge, not independent verification. The app cannot reliably prove a video is not AI-generated.
- A domain has not been purchased or connected. This prototype has not been deployed. Hosting, storage, egress, and database usage may incur costs; free-tier limits are not a guarantee of unlimited or zero-cost operation.

## Test evidence

`QUALITY.md` records the last checks and their limits: TypeScript, automated tests, isolated database tests, mocked video-export checks, a production build, and dependency scanning. Those checks do not establish real-device video behavior, working social integrations, production security, or launch readiness.

- On November 6, a screenshot exposed a public-feed error: tRPC infinite queries send `direction: "forward"`, which the app’s strict list schemas rejected. The feed, challenge, challenge-entry, and moderation list inputs now accept that expected field while remaining strict for other unknown keys. User-facing list errors no longer display raw validator details. TypeScript passed; 176 automated tests across 14 files passed; six video-export checks passed; the production build succeeded with existing bundling/chunk-size warnings; and a read-only local HTTP check returned 200 for health, route manifest, and the public feed (zero stories currently returned). No deployment occurred.

## Next work

Connect the server to the private bucket, add authorization and deletion behavior, and validate the resulting media flow before re-enabling posting. Then address the provider-specific integration prerequisites, moderation coverage, account/session checks, cost controls, real-device testing, and the owner's launch-domain decision. Keep deployment off unless the owner explicitly requests it.

## Deployment blockers

These gaps must be resolved before the app is considered deployment-ready for a public audience:

1. **Video Integration**: The server is not yet wired to the private `workrival-private-media` Supabase bucket. Uploads and publication remain disabled to prevent privacy leaks and ensure safe deletion behavior.
2. **Social Connections**: Official API integrations for Instagram, Facebook, TikTok, and YouTube (sign-in, importing, and direct publishing) are not implemented. Developer credentials and platform approvals are prerequisites.
3. **Moderation Coverage**: While stories can be reported, profiles and challenge text lack equivalent reporting and admin-hide controls.
4. **Abuse and Cost Controls**: Multi-instance request-rate limits, egress monitoring, and shared budget controls are missing. The $0 budget cannot be guaranteed without these.
5. **Operational Testing**: End-to-end session behavior, cross-site cookies, and media playback have not been validated on real mobile devices outside the sandbox.
6. **Infrastructure**: A production domain has not been selected or connected, and SEO configurations (sitemap, canonicals) are pending that decision.
