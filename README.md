# WorkRival

WorkRival is an early, mobile-first professional network for people who work with their hands. Members can browse the interface, join optional challenges, and keep an optional résumé. Video posting is temporarily disabled for safety. The WR mark and WorkRival name are current design choices; no domain is connected or purchased.

## Current prototype

- Profession-specific community challenges, with optional voting and shareable links. Video uploads and story publication are gated pending end-to-end verification with private storage and deletion.
- Signed-in profiles, an optional open-to-work setting and an owner-only PDF résumé (up to 2 MB).
- The private media path includes access controls and deletion. Legacy storage links may still expose original files and need separate cleanup.
- If video posting is enabled after staging verification, the current caps are 20 MiB per clip, 40 MiB per account, and 100 MiB across the prototype; failed or incomplete uploads may continue to consume the cap. These limits do not guarantee free operation.
- Device-native sharing and copy-link fallback. Instagram, Facebook, TikTok and YouTube social sign-in, account video import and direct API publishing are **not connected**. A share sheet is not the same as a platform integration.
- Public-page search foundations and social metadata. A public domain is needed before setting `PUBLIC_SITE_URL` to the site's actual HTTPS origin; the app does not infer that origin from request headers.

This is a prototype, not a production-ready hiring or video platform. Video uploads and story publication remain blocked pending staging verification. Signed-in members can report public stories, profiles, and challenges. Admins can review reports and hide the reported content. Employer search/contact, résumé sharing, billing, platform approvals, production security review, and real-device end-to-end testing remain open. Hosting and database use may incur costs. See `QUALITY.md` for tested behavior and launch blockers.

## Development

Requires Node.js, `pnpm` 10.18.0, and the project’s configured server, MySQL database, login and object-storage services. Managed environment variables are supplied by the project environment; never commit credentials or real `.env` files. A separately cloned repository needs equivalent services and configuration to run account and upload flows.

```bash
pnpm install --frozen-lockfile
pnpm dev                         # server and app on PORT, default 3000
pnpm check                       # TypeScript
pnpm test                        # server tests
pnpm exec tsx client/src/lib/exportStory.test.ts  # mocked local export checks
pnpm build
pnpm preflight:deploy            # type check, tests, mocked export, and build
```

`pnpm db:migrate` applies checked-in migrations to the configured database. Development and production may share that database: back up data and verify the target before applying any migration. `pnpm db:push` generates and applies migrations; it is not a read-only command.

## Release verification

GitHub Actions builds and boots the production image with disposable MySQL. It checks readiness, the home page and the disabled upload route.

Migration `0011_report_archiving` adds an archive for reviewed reports. Admins can archive open reports from the Reports panel and view them under Archived. Archiving preserves the report and leaves content visibility as set by moderation. The 200 shared and 20 per-account report limits count only open reports.

GitHub Actions passed the deployment preflight with 212 automated tests, six mocked export checks, and a production build. The isolated suite documented in [QUALITY.md](QUALITY.md) passed 86 checks. A separate disposable MySQL upgrade test applied migrations 0006 through 0010 to a schema at 0005. It preserved an existing profile, story report and quota lock, accepted profile and challenge reports, and rejected a report with two targets.

An HTTP check of the built server confirmed that a member can report a public challenge and only an admin can hide it. The public challenge page returned 404 after hiding. Uploads returned 503 and all social providers showed linking disabled.

### Staging checks before routing traffic

1. Back up and verify the target database. Review and apply the migrations it is missing. For a target at `0005`, that is `0006` through `0011`. Use `GET /api/health` for process liveness and `GET /api/ready` for traffic routing. The readiness probe checks the expected schema and quota-lock record. It returned 200 on the migrated test database and 503 on an empty schema.
2. Verify real sign-in, public challenge pages and admin moderation on the staging deployment. Confirm the upload routes stay blocked and leave `SOCIAL_LINKING_ENABLED` unset. Before enabling social linking, verify registered callbacks, token encryption, permissions, account authorization and revocation in staging. Existing connections can still be disconnected while linking is off.
3. Before enabling video, use a real phone and an isolated staging app with a private bucket. Sign in as a creator and upload and publish a synthetic clip through the app. Check playback with the permitted and denied accounts. Delete the clip and verify playback access is revoked and the stored object is removed.

The managed schema, deployed sign-in and integrations, and the real-phone media flow still need verification. Repeat the production image startup check on the target runner.

Project structure: `client/` contains the React application and UI assets; `server/` contains Express, authentication, storage, public SEO responses and tRPC routes; `drizzle/` contains the schema and migrations. See `QUALITY.md` for evidence and open risks, `brand-spec.md` for the visual system, `design-psychology.md` for behavioral rationale and research limits, `authenticity-research.md` for video verification limits, `asset-credits.md` for the example imagery, `domain-research.md` for time-sensitive domain observations, and `social-integrations.md` for platform access constraints.
