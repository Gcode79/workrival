# WorkRival: test evidence and launch blockers

This is an early prototype, not a production-ready public service. The record below describes checks performed on November 5, 2026; it is not a guarantee that the software is defect-free or secure in every environment.

## Checks performed

- The TypeScript check passed, and **150 automated tests in 13 files passed**. The test suite includes security, privacy, session, challenge, dashboard and search tests. Many use mocks or in-memory test doubles rather than a real user account or browser.
- An isolated, loopback-only MariaDB 10.11 test used synthetic identities, a fresh temporary database and mocked object storage. It applied the project migrations and exercised profile and résumé isolation, creator attestations, challenge entries and votes, dashboard totals, reporting and hide behavior, and concurrent quota reservations. The final run passed **53 checks**. The disposable database and daemon were removed after testing. MariaDB is not identical to the managed MySQL deployment, and this test did not exercise real object storage.
- A production-dependency scan returned **zero advisory matches** at the time of the scan after unused starter code and its dependency were removed. An advisory scan is not a penetration test and does not rule out vulnerabilities in application code or future advisories.
- Local HTTP checks found the preview health and declared routes available, missing project and challenge routes returning 404, and a form-encoded sign-out attempt rejected with 415. These are limited checks, not end-to-end account or media testing.
- Six local video-export checks passed using mocked browser media APIs. They are not evidence of successful encoding or audio playback on a real phone.

The reproducible opt-in isolated test and its strict local-database guards are in `scripts/isolated-integration.ts`. Do not run it on the managed project database. For normal checks, use `pnpm check`, `pnpm test`, `pnpm exec tsx client/src/lib/exportStory.test.ts`, `pnpm build`, and `pnpm audit --prod`.

## Known gaps before public launch

1. **Social connections:** Instagram, Facebook, TikTok and YouTube account connection, social login, importing, and direct API publishing are not implemented. Native sharing and copying a link are not equivalent. Developer credentials, supported permissions, provider review and a verified free usage path are prerequisites; some requested operations may not be supported for every account type. See `social-integrations.md`.
2. **Video privacy and deletion:** The app uploads the full original video and audio. People with its storage URL may access footage omitted by playback trims; hiding a story does not remove original files. Users are warned and must consent, but durable private source storage, physical deletion, retention and takedown remain unresolved. Do not upload sensitive footage.
3. **Authenticity:** Creators attest to real, non-AI-generated footage and honest results. The app does not verify that claim or reliably detect all AI-generated or edited videos. A report is an allegation, not proof. See `authenticity-research.md`.
4. **Moderation:** Members can report public work stories, and an admin can review those reports and hide a reported story. Profiles and challenge text do not yet have equivalent reporting and hiding controls. Abuse response, appeals, escalation and object deletion need work.
5. **Abuse and cost:** The prototype caps record counts and uploaded bytes, but has no proven multi-instance request-rate or concurrency control, and multiple accounts can exhaust quotas. Uploads, bandwidth, database use and hosting can still incur costs. The budget cannot be guaranteed at zero by these caps.
6. **Login and operational rollout:** Session revocation and CSRF protections have automated tests, but the actual embedded Preview login, cross-tab behavior and account switching have not been tested end-to-end on real devices. A session already accepted by the server before logout may finish. A separately copied, distinct session remains valid until it is revoked or expires; legacy tokens may still exist. All server instances must be updated together when deploying auth changes.
7. **Product and integrations:** Employer search/contact, sharing résumés with employers, payment, launch-domain configuration, production observability, full accessibility review, real-device editing/playback and provider approvals remain open. Retry after a lost publish response can create duplicate standalone stories; a server-enforced idempotency key is not implemented.

One currently public entry per account is allowed in each challenge; hiding the old entry allows a new one. The limit is serialized by the app's database lock and assumes all writers run the updated code. One account is not proof of one person. Community votes are appreciation, not professional qualification.
