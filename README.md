# WorkRival

WorkRival is an early, mobile-first professional network for people who work with their hands. Members can show before, process and after videos, join optional challenges, and keep an optional résumé. The WR mark and WorkRival name are current design choices; no domain is connected or purchased.

## Current prototype

- Public work stories and profession-specific community challenges, with optional voting and shareable links.
- Signed-in profiles, an optional open-to-work setting and an owner-only PDF résumé (up to 2 MB).
- An editor that arranges and trims original videos without filters or retouching. The complete uploaded originals, including trimmed-out video and audio, may remain accessible through storage links; hiding does not delete them. Local export re-encodes the video; captions are not burned into the exported file, trims are approximate, and audio or format support depends on the device. Review every export before sharing. Editing cannot prove that footage recorded or edited elsewhere is authentic.
- Uploads are capped at 20 MiB per clip, 40 MiB per account, and 100 MiB across the prototype; failed or incomplete uploads may continue to consume the cap. These limits do not guarantee free operation.
- Device-native sharing and copy-link fallback. Instagram, Facebook, TikTok and YouTube social sign-in, account video import and direct API publishing are **not connected**. A share sheet is not the same as a platform integration.
- Public-page search foundations and social metadata. A public domain is needed before setting `PUBLIC_SITE_URL` to the site's actual HTTPS origin; the app does not infer that origin from request headers.

This is a prototype, not a production-ready hiring or video platform. Project reports can be reviewed and hidden by an admin, but profiles and challenges lack equivalent moderation. Employer search/contact, résumé sharing, permanent media deletion, billing, platform approvals, production security review, and real-device end-to-end testing remain open. Uploading may consume storage and bandwidth; limits do not guarantee free operating costs. See `QUALITY.md` for tested behavior and launch blockers.

## Development

Requires Node.js, `pnpm` 10.18.0, and the project’s configured server, MySQL database, login and object-storage services. Managed environment variables are supplied by the project environment; never commit credentials or real `.env` files. A separately cloned repository needs equivalent services and configuration to run account and upload flows.

```bash
pnpm install --frozen-lockfile
pnpm dev                         # server and app on PORT, default 3000
pnpm check                       # TypeScript
pnpm test                        # server tests
pnpm exec tsx client/src/lib/exportStory.test.ts  # mocked local export checks
pnpm build
```

`pnpm db:migrate` applies checked-in migrations to the configured database. Development and production may share that database: back up data and verify the target before applying any migration. `pnpm db:push` generates and applies migrations; it is not a read-only command.

Project structure: `client/` contains the React application and UI assets; `server/` contains Express, authentication, storage, public SEO responses and tRPC routes; `drizzle/` contains the schema and migrations. See `QUALITY.md` for evidence and open risks, `brand-spec.md` for the visual system, `design-psychology.md` for behavioral rationale and research limits, `authenticity-research.md` for video verification limits, `asset-credits.md` for the example imagery, `domain-research.md` for time-sensitive domain observations, and `social-integrations.md` for platform access constraints.
