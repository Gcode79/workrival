# Hands-on skills network — implementation plan

## Product

Build the mobile-first web app described in the approved proposal. It is one professional network for hands-on work. People can enjoy watching and showing off their craft even when they are not looking for a job. The core unit is a real work story: before, the work in progress, and the finished result. Users may add their role, profession, general location, and whether work is client work or practice. Credentials can be listed but are not the main attraction.

The owner selected **WorkRival** as the name and requested a **WR** logo. Neither workrival.com nor workrival.app has been purchased or definitively selected; do not imply otherwise or commit to a public origin before it exists.

An optional PDF résumé may be added to a profile. It must be private by default, including when the member is open to work. Never expose a résumé through a public storage URL. Until an explicit permission-based employer-sharing mechanism exists, only its owner can access it.

The heart of participation is voluntary profession-specific competition: a challenge page, entries, and a community choice vote. A vote is recognition, not an objective quality score or a qualification. People can share work and challenges without competing. Career discovery is opt-in, off by default. Employer tools must never claim that social votes prove competence.

Build a deliberately small, legible app: Discover, Challenges, Create, and Profile. Visitors can browse; real accounts are needed to post or vote. Store real projects and profiles rather than presenting invented social activity as real. Explicitly label any instructional/sample visual as illustrative. Establish a simple direct share flow, and provide a clear status for the requested Instagram, TikTok, Facebook, YouTube, LinkedIn, X, Pinterest, and Snapchat integration goals: social login, importing the member’s own videos, and publishing to connected accounts. Official platform access, developer credentials, review, account permissions and cost limits must be checked; never simulate a connection or silently substitute a share link for a completed publishing integration. Do not use paid services or make purchases under the $0 budget.

The owner clarified: Instagram, Facebook, TikTok and YouTube are essential priorities; if an integration costs money, leave it out. Do not activate a paid API, require a paid third-party subscription, enter payment details, or imply that an unverified-cost API is confirmed free. In particular, omit X API-based integration under the $0 constraint; ordinary device-native sharing is a separate feature. It remains acceptable to explain that optional account connections are unavailable, rather than charge or misrepresent them.

## The honest editor

The editor organizes original footage in Before, Process and After. Let creators select clips, trim start and end times, order the stages, add a description/captions and preview the result. Store original uploads and the edit instructions, rather than applying filters, retouching, brightness/contrast changes, AI enhancement or alterations to the finished work. Explain that cuts and captions can still leave out context and that the app cannot verify the authenticity of footage edited before upload. For now the native viewer can play the selected portions consecutively; an exported file for direct social publishing requires an appropriate rendering/export implementation and provider access. Include permission and truthful-work attestations before posting.

Honesty is a core product rule: the work and results must be real. Require a separate, recorded creator attestation that footage is not AI-generated and does not misrepresent the work or result; preserve legitimate trims and captions. Publicly distinguish the creator's pledge from independent verification, and retain reporting for suspected fabrication. Do not promise AI-free videos or label content verified based only on a declaration or an imperfect detector. Research free provenance tools, their compatibility, and their limits before integrating them.

## Implementation and structure

- The managed web-db-user starter supplies React, TypeScript, Vite, Express, tRPC, Drizzle/MySQL, and Manus OAuth. `client/src/pages` contains app screens, `client/src/components` shared cards/editor, and `client/src/index.css` the design system. Wouter handles routes. `client/public/manus-routes.json` lists actual page routes.
- `drizzle/schema.ts` owns application tables for profiles, projects/stages, challenges, challenge entries and votes. `server` owns validation, permissions, public reads, authenticated mutations and storage upload handling. Use stable `/manus-storage/` URLs in database records; don't expose server keys. Only accept bounded uploads from authenticated users. The managed storage runtime cannot physically delete uploaded objects, so do not promise deletion of the original files; if a post is hidden, say that clearly.
- The existing starter implements an authenticated session via Manus OAuth; requested additional social sign-ins need provider-side apps and credentials. Keep external accounts separate from application identities and do not imply a connection before an approved OAuth flow completes. Never place social credentials or tokens in client code.
- The share flow sends the actual project/challenge URL via the Web Share API on supported devices and falls back to copying a link. This is distinct from direct API publishing.
- Member dashboard: build a concise, mobile-first overview within the existing Profile workspace, using clearly defined, real, server-aggregated account data only. Provide useful empty/loading/error states and obvious paths to existing actions; do not invent trends, engagement, hiring results, or revenue. Show public story and challenge-entry counts and community-choice votes only if the backend can count them correctly, scope every query to the authenticated user, and describe that votes are not a qualification. Keep owner report review separate and admin-only. Apply accessibility, security, privacy and maintainability practices across the app.
- Search discoverability: provide useful, crawler-visible initial HTML and route-specific title, description and social preview metadata for the public home page and public work/challenge pages. Publish no private résumés or account data. Serve a real 404/noindex for missing public records, and align robots and sitemap with public content. Do not generate canonical URLs from internal host headers: wait for a real public domain/origin before emitting canonical and sitemap absolute URLs. SEO is a foundation, not a guarantee of rankings or virality.
- Render the live app on the configured port 3000. Preserve the existing health endpoint and deploy configuration. No Redis, paid media generation, domain purchase, payment processor activation, or unapproved third-party accounts. Because video storage and playback may incur costs or exceed included limits, caps and a later cost review are required before public launch; do not promise unlimited free operation.

## Design direction

Design read: greenfield mobile-first professional community for tradespeople and viewers; energetic editorial utility; variance 6/10, motion 3/10, density 4/10, asset dependence 7/10, existing-brand fidelity 1/10. Phone is the primary viewing distance. The feed should foreground work, with controls familiar enough to use quickly. No reference was supplied; this temporary design system does not reduce the quality of the final app and can be changed.

Candidate directions: (0.06) workshop editorial with ink, paper and safety orange; (0.04) spare modernist utility with porcelain and cobalt; (0.08) high-contrast sports-broadcast black and acid yellow. Select workshop editorial.

- **Movement:** contemporary editorial sports coverage mixed with practical workshop labeling.
- **Principles:** show the work first; one obvious next action; feel proud without feeling corporate; make competition inviting and optional.
- **Color:** warm paper `#f7f5ef`, near-ink `#252722`, muted stone `#e6e4dc`, and signature safety orange `#e96b3e`. Orange signals action and craft; it never indicates a measured quality score.
- **Layout:** on mobile, edge-to-edge photo/video cards and a fixed bottom navigation; on desktop, a slim navigation rail and an asymmetrical content column with a compact challenge sidebar. Avoid an undifferentiated card grid.
- **Signature elements:** small uppercase workshop labels, a split-rule before / process / after indicator, and quiet fine-line dividers. Real imagery or clearly labeled examples; no invented professional outcomes.
- **Interaction:** straightforward tap targets, clear states, and progressive disclosure. The Create action is visually prominent. Respect keyboard navigation and 44px mobile touch targets.
- **Animation:** short 150–220ms feedback and subtle state changes only; no distracting autoplay transitions; honor reduced-motion settings.
- **Typography:** condensed `Barlow Condensed` for large editorial headlines; `DM Sans` for body and interface text. Strong hierarchy with legible 16px body text.
- **Brand essence:** a place where hands-on professionals show the work behind their craft; confident, honest, energizing.
- **Brand voice:** concise, human, and direct. Example: “Show the work.” “Your craft deserves a stage.”
- **Wordmark:** WORKRIVAL in condensed uppercase, with RIVAL in safety orange. Pair it with the bespoke WR monogram asset, `client/public/workrival-mark.svg`. The app name is selected but the domain is not.

### Premium refinement

Mode: redesign while preserving the current WorkRival identity. Preserve the WR mark, paper/ink/safety-orange palette, four primary navigation items, real-data and privacy claims, page routes, editor behavior, and social-integration disclosures. Improve typography, spacing, contrast, mobile touch targets, quiet state feedback, the primary action and the competition invitation. Remove decorative or repetitive copy only where doing so does not weaken consent or privacy text. The design should feel like a premium editorial workshop, not a crowded dashboard or a feature-heavy marketing site. Apply meaningful motion only for interaction feedback and honor reduced-motion preferences. Design read: mobile-first working-professional community; variance 5, motion 3, density 5, asset dependence 6, brand fidelity 9. No paid assets or invented members, activity, claims or testimonials.
- **Signature brand color:** safety orange, used sparingly for active states and the primary action.
