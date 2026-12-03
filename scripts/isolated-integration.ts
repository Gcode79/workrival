/*
 * Opt-in isolated integration test. NEVER run against project or user databases.
 *
 * Usage: start your own disposable MariaDB/MySQL instance on 127.0.0.1:45173
 * with a fresh datadir /tmp/workrival-mariadb-*, create the EMPTY database
 * workrival_sandbox_test and a database-scoped user named workrival_test with a
 * strong temporary password. Set explicitly BOTH DATABASE_URL and
 * ISOLATED_DATABASE_URL to the same mysql://workrival_test:...@127.0.0.1:45173/
 * workrival_sandbox_test URL (no query parameters) and set
 * WORKRIVAL_TEST_DATA_DIR to the instance's exact data directory. Example:
 *   DATABASE_URL="$local_url" ISOLATED_DATABASE_URL="$local_url" \
 *     WORKRIVAL_TEST_DATA_DIR="$temporary_datadir" pnpm exec tsx scripts/isolated-integration.ts
 * The script refuses all other hosts/ports/database names, usernames, datadirs,
 * and nonempty databases. It applies migrations and intentionally writes
 * synthetic test data. Always destroy the disposable server/datadir afterward.
 * Storage is a build-time mock and fetch is blocked; no object uploads occur.
 * This is deliberately NOT part of the default project test command.
 */
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, realpath, rm } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import mysql from "mysql2/promise";
import { build } from "esbuild";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
let phase = "configuration";
let checks = 0;
let failures = 0;
let connection: mysql.Connection | undefined;
let lockConnection: mysql.Connection | undefined;
let bundleDir: string | undefined;
let appPool: any;

function guard(): { url: string; datadir: string } {
  const url = process.env.DATABASE_URL;
  const explicit = process.env.ISOLATED_DATABASE_URL;
  const datadir = process.env.WORKRIVAL_TEST_DATA_DIR;
  if (!url || !explicit || url !== explicit || !datadir) throw new Error("Explicit matching local DATABASE_URL, ISOLATED_DATABASE_URL and WORKRIVAL_TEST_DATA_DIR are required");
  let parsed: URL;
  try { parsed = new URL(url); } catch { throw new Error("Invalid isolated DATABASE_URL"); }
  if (parsed.protocol !== "mysql:" || parsed.hostname !== "127.0.0.1" || parsed.port !== "45173" || parsed.pathname !== "/workrival_sandbox_test" || parsed.username !== "workrival_test" || parsed.password.length < 20 || parsed.search || parsed.hash) {
    throw new Error("Refusing non-isolated host, port, database, account or URL options");
  }
  if (!/^\/tmp\/workrival-mariadb-[A-Za-z0-9]+\/data\/?$/.test(datadir)) throw new Error("Refusing non-temporary data directory");
  return { url, datadir };
}

function check(condition: unknown, label: string) {
  checks++;
  if (!condition) throw new Error(`Assertion failed: ${label}`);
  console.log(`PASS ${label}`);
}
function finding(condition: unknown, label: string) {
  checks++;
  if (!condition) { failures++; console.log(`FAIL ${label}`); }
  else console.log(`PASS ${label}`);
}
async function rejection(fn: () => Promise<unknown>, code: string, label: string) {
  let actual: unknown;
  try { await fn(); } catch (error) { actual = (error as { code?: string }).code; }
  check(actual === code, label);
}

async function migrationSnapshot() {
  const dir = join(ROOT, "drizzle");
  const journal = await readFile(join(dir, "meta/_journal.json"), "utf8");
  const parsed = JSON.parse(journal) as { entries: Array<{ tag: string }> };
  const names = (await readdir(dir)).filter(name => /^\d{4}_.+\.sql$/.test(name)).sort();
  const expected = parsed.entries.map(e => `${e.tag}.sql`);
  assert.deepEqual(names, expected, "Migration files and journal must agree");
  check(["0000", "0001", "0002", "0003", "0004", "0005", "0006", "0007", "0008", "0009", "0010", "0011"].every((prefix, i) => names[i]?.startsWith(prefix + "_")), "migrations 0000–0011 are present in journal order");
  const contents = await Promise.all(names.map(name => readFile(join(dir, name), "utf8")));
  const digest = createHash("sha256").update(journal + contents.join("\n")).digest("hex");
  return { names, contents, digest };
}

async function main() {
  const safe = guard();
  // Guard BEFORE any network connection or application module initialization.
  check(true, "explicit local URL/host/port/database/account/datadir guard");
  phase = "server identity";
  const expectedDataDir = await realpath(safe.datadir);
  if (!/^\/tmp\/workrival-mariadb-[A-Za-z0-9]+\/data$/.test(expectedDataDir)) throw new Error("Unsafe resolved datadir");
  connection = await mysql.createConnection(safe.url);
  const [identity] = await connection.query<any[]>("SELECT @@datadir AS datadir, @@port AS port, @@bind_address AS bindAddress, DATABASE() AS db, VERSION() AS version");
  check(await realpath(identity[0].datadir) === expectedDataDir && Number(identity[0].port) === 45173 && identity[0].bindAddress === "127.0.0.1" && identity[0].db === "workrival_sandbox_test", "server identity matches private loopback-only temporary datadir");
  console.log(`Server: ${String(identity[0].version).replace(/[^A-Za-z0-9.\-]/g, "")}`);
  const [isolation] = await connection.query<any[]>("SHOW VARIABLES WHERE Variable_name IN ('tx_isolation', 'transaction_isolation')");
  check(isolation.some(row => String(row.Value).toUpperCase() === "REPEATABLE-READ"), "server transaction isolation is REPEATABLE-READ");
  const [existing] = await connection.query<any[]>("SHOW TABLES");
  check(existing.length === 0, "database is empty before migrations (no destructive reset)");
  const [objects] = await connection.query<any[]>("SELECT (SELECT COUNT(*) FROM information_schema.ROUTINES WHERE ROUTINE_SCHEMA = DATABASE()) + (SELECT COUNT(*) FROM information_schema.EVENTS WHERE EVENT_SCHEMA = DATABASE()) AS n");
  check(Number(objects[0].n) === 0, "database contains no existing stored routines or events");
  phase = "migration stability";
  const first = await migrationSnapshot();
  await sleep(2500);
  const second = await migrationSnapshot();
  check(first.digest === second.digest, "migration journal and files stable during observation");
  phase = "migrations";
  for (let i = 0; i < second.names.length; i++) {
    const statements = second.contents[i].split("--> statement-breakpoint").map(s => s.trim()).filter(Boolean);
    for (const statement of statements) await connection.query(statement);
    console.log(`APPLIED ${second.names[i]} (${statements.length} statement(s))`);
  }
  const [engines] = await connection.query<any[]>("SELECT TABLE_NAME, ENGINE FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME LIKE 'network_%'");
  check(engines.length > 0 && engines.every(row => row.ENGINE === "InnoDB"), "all network tables use transactional InnoDB");

  phase = "bundle and storage mock";
  // Removing these also prevents accidental future helpers from resolving project storage.
  delete process.env.MANUS_API_URL; delete process.env.MANUS_API_KEY;
  process.env.OWNER_OPEN_ID = "sandbox-admin";
  (globalThis as any).__isolatedStorage = { calls: 0 };
  globalThis.fetch = async () => { throw new Error("Network fetch blocked by isolated test"); };
  await mkdir(join(ROOT, "node_modules/.cache"), { recursive: true });
  bundleDir = await mkdtemp(join(ROOT, "node_modules/.cache/workrival-isolated-"));
  const output = join(bundleDir, "bundle.mjs");
  await build({
    absWorkingDir: ROOT, outfile: output, bundle: true, platform: "node", format: "esm", packages: "external", logLevel: "silent",
    stdin: { contents: `export { networkRouter } from ${JSON.stringify(join(ROOT, "server/networkRouter.ts"))};\nexport { dashboardRouter } from ${JSON.stringify(join(ROOT, "server/dashboardRouter.ts"))};\nexport { moderationRouter } from ${JSON.stringify(join(ROOT, "server/moderationRouter.ts"))};\nexport { lookupPublicVideo } from ${JSON.stringify(join(ROOT, "server/_core/mediaRoutes.ts"))};\nexport { enqueuePrivateMediaDeletion, processPrivateMediaDeletionQueue } from ${JSON.stringify(join(ROOT, "server/privateMediaDeletion.ts"))};\nexport { getDb } from ${JSON.stringify(join(ROOT, "server/db.ts"))};\nexport { projects, challengeVotes } from ${JSON.stringify(join(ROOT, "drizzle/schema.ts"))};\nexport { sql, eq, and } from 'drizzle-orm';`, resolveDir: ROOT, loader: "ts" },
    plugins: [{ name: "force-storage-mock", setup(b) {
      b.onResolve({ filter: /^\.\/storage$/ }, args => args.resolveDir === join(ROOT, "server") ? { path: "storage", namespace: "isolated-storage" } : undefined);
      b.onLoad({ filter: /.*/, namespace: "isolated-storage" }, () => ({ loader: "js", contents: `export async function storagePut(key, _bytes, _type) { globalThis.__isolatedStorage.calls++; const dot = key.lastIndexOf('.'); const stored = key.slice(0,dot) + '_1234abcd' + key.slice(dot); return { key: stored, url: '/mock-storage/' + stored }; }` }));
      b.onResolve({ filter: /^(?:\.\/|\.\.\/)?supabaseMediaStorage$/ }, args => [join(ROOT, "server"), join(ROOT, "server/_core")].includes(args.resolveDir) ? { path: "supabase-media-storage", namespace: "isolated-supabase" } : undefined);
      b.onLoad({ filter: /.*/, namespace: "isolated-supabase" }, () => ({ loader: "js", contents: `export const PRIVATE_MEDIA_BUCKET = 'workrival-private-media'; export async function uploadPrivateVideo() { globalThis.__isolatedStorage.calls++; } export async function createPrivateVideoSignedUrl() { throw new Error('Live Supabase access is blocked in isolated tests'); } export async function deletePrivateVideo() { throw new Error('Live Supabase access is blocked in isolated tests'); }` }));
      b.onResolve({ filter: /^\.\.\/shared\/uploadPaths$/ }, args => args.resolveDir === join(ROOT, "server") ? { path: "upload-paths", namespace: "isolated-media-gate" } : undefined);
      b.onLoad({ filter: /.*/, namespace: "isolated-media-gate" }, () => ({ loader: "js", contents: `export const PRIVATE_MEDIA_STORAGE_IMPLEMENTED = true;` }));
    } }],
  });
  const { networkRouter, dashboardRouter, moderationRouter, lookupPublicVideo, enqueuePrivateMediaDeletion, processPrivateMediaDeletionQueue, getDb, projects, challengeVotes, sql, eq, and } = await import(pathToFileURL(output).href);
  const db = await getDb(); appPool = db?.$client;
  check(Boolean(appPool), "actual application DB adapter initialized with guarded local URL");
  const storage = (globalThis as any).__isolatedStorage as { calls: number };

  phase = "synthetic users";
  async function user(openId: string, role: "user" | "admin" = "user") {
    const [result] = await connection!.execute<any>("INSERT INTO users (openId, name, role, loginMethod) VALUES (?, ?, ?, 'synthetic')", [openId, openId, role]);
    return { id: result.insertId, openId, name: openId, email: null, loginMethod: "synthetic", role, createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date() };
  }
  const alice = await user("sandbox-alice"), bob = await user("sandbox-bob"), cara = await user("sandbox-cara"), admin = await user("sandbox-admin", "admin"), quota = await user("sandbox-quota"), bytesUser = await user("sandbox-bytes");
  function context(who: typeof alice | null) { return { user: who, req: {}, res: { headers: {} as Record<string,string>, setHeader(name: string, value: string) { this.headers[name] = value; } } }; }
  const aCtx = context(alice), bCtx = context(bob), anonCtx = context(null), adminCtx = context(admin);
  const A = networkRouter.createCaller(aCtx as any), B = networkRouter.createCaller(bCtx as any), C = networkRouter.createCaller(context(cara) as any), N = networkRouter.createCaller(anonCtx as any), Q = networkRouter.createCaller(context(quota) as any), U = networkRouter.createCaller(context(bytesUser) as any);
  const ADM = moderationRouter.createCaller(adminCtx as any), nonAdmin = moderationRouter.createCaller(bCtx as any);
  const DA = dashboardRouter.createCaller(aCtx as any), DB = dashboardRouter.createCaller(bCtx as any), DN = dashboardRouter.createCaller(anonCtx as any);

  phase = "profile isolation and resumes";
  await A.profile.upsert({ displayName: "Private Alice", profession: "Carpentry", bio: "Synthetic private bio", isPublic: false });
  await B.profile.upsert({ displayName: "Public Bob", profession: "Painting", isPublic: true });
  check((await A.profile.me()).displayName === "Private Alice" && (await B.profile.me()).displayName === "Public Bob", "profile.me returns each authenticated account's own row");
  check(await N.profile.get({ userId: alice.id }) === null && (await N.profile.get({ userId: bob.id })).displayName === "Public Bob", "private profile hidden and public profile visible");
  await rejection(() => N.profile.me(), "UNAUTHORIZED", "anonymous profile.me rejected");
  const alicePdf = Buffer.from("%PDF-1.4\nsynthetic Alice resume\n%%EOF").toString("base64");
  const bobPdf = Buffer.from("%PDF-1.4\nsynthetic Bob resume\n%%EOF").toString("base64");
  await rejection(() => B.profile.uploadResume({ expectedUserId: alice.id, filename: "alice.pdf", base64: alicePdf }), "FORBIDDEN", "résumé upload rejects an account switch before storing the file");
  await A.profile.uploadResume({ expectedUserId: alice.id, filename: "alice.pdf", base64: alicePdf });
  check((await A.profile.getResume()).contentBase64 === alicePdf && await B.profile.getResume() === null, "résumé content available to its owner, not another member");
  await B.profile.deleteResume();
  check((await A.profile.getResume()).contentBase64 === alicePdf, "another member cannot delete the owner's résumé");
  await B.profile.uploadResume({ expectedUserId: bob.id, filename: "bob.pdf", base64: bobPdf });
  check((await B.profile.getResume()).contentBase64 === bobPdf && (await A.profile.getResume()).contentBase64 === alicePdf, "two résumé rows remain account-isolated");
  await rejection(() => N.profile.getResume(), "UNAUTHORIZED", "anonymous résumé access rejected");
  check(aCtx.res.headers["Cache-Control"] === "private, no-store", "private profile/résumé responses set no-store header");

  phase = "uploads and attestations";
  const mp4 = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from("ftypisom"), Buffer.alloc(4), Buffer.from("isommp42")]);
  const upload = (who: number) => ({ expectedUserId: who, filename: "synthetic.mp4", mimeType: "video/mp4" as const, base64: mp4.toString("base64") });
  await rejection(() => A.clips.upload(upload(bob.id)), "FORBIDDEN", "upload bound to authenticated identity");
  const au = await A.clips.upload(upload(alice.id)), bu = await B.clips.upload(upload(bob.id));
  check(storage.calls === 2, "only the mocked Supabase adapter was called for synthetic uploads");
  const privateKey = (who: number, uploadId: string) => `uploads/${who}/${uploadId}.mp4`;
  const clip = (uploadId: string) => [{ stage: "before" as const, uploadId, start: 0, end: 1, caption: "" }];
  const draft = (who: number, uploadId: string, title: string, challengeId?: number) => ({ expectedUserId: who, idempotencyKey: randomBytes(16).toString("hex"), title, description: "Synthetic project", profession: "Carpentry", workType: "practice" as const, clips: clip(uploadId), challengeId, rightsConsent: true as const, truthfulWork: true as const, authenticityAttestation: true as const });
  const mainChallenge = await A.challenges.create({ title: "Synthetic challenge", profession: "Carpentry", description: "Test" });
  const withoutAttestation: any = draft(alice.id, au.uploadId, "Missing attestation", mainChallenge.id); delete withoutAttestation.authenticityAttestation;
  await rejection(() => A.projects.publish(withoutAttestation), "BAD_REQUEST", "missing creator authenticity attestation rejected");
  await rejection(() => B.projects.publish(draft(bob.id, au.uploadId, "Foreign upload", mainChallenge.id)), "FORBIDDEN", "publishing another member's upload rejected");
  const apDraft = draft(alice.id, au.uploadId, "Alice challenge", mainChallenge.id);
  const [ap, apRetry] = await Promise.all([A.projects.publish(apDraft), A.projects.publish(apDraft)]);
  const [replayRows] = await connection.execute<any[]>("SELECT COUNT(*) AS n FROM network_projects WHERE userId = ? AND publishKey = ?", [alice.id, apDraft.idempotencyKey]);
  check(ap.id === apRetry.id && Number(replayRows[0].n) === 1, "concurrent identical publishes return one persisted project");
  await rejection(() => A.projects.publish({ ...apDraft, title: "Changed" }), "CONFLICT", "same key and changed content rejected");
  const standalone = await A.projects.publish(draft(alice.id, au.uploadId, "Alice standalone"));
  const bp = await B.projects.publish(draft(bob.id, bu.uploadId, "Bob challenge", mainChallenge.id));
  const [att] = await connection.execute<any[]>("SELECT rightsAttestedAt, truthfulAttestedAt, authenticityAttestedAt FROM network_projects WHERE id = ?", [ap.id]);
  check(Boolean(att[0]?.rightsAttestedAt && att[0]?.truthfulAttestedAt && att[0]?.authenticityAttestedAt), "all three creator attestations persisted in SQL");
  const publicProject = await N.projects.get({ id: ap.id });
  check(publicProject.creatorAuthenticityAttested === true && publicProject.author.displayName === "Member", "public project shows attestation and masks private profile name");
  phase = "private media read authorization";
  const [mediaClip] = await connection.execute<any[]>("SELECT id FROM network_project_clips WHERE projectId = ? ORDER BY position LIMIT 1", [ap.id]);
  check(await lookupPublicVideo(ap.id, Number(mediaClip[0].id), db) === privateKey(alice.id, au.uploadId), "public clip resolves only its completed upload key for server-side streaming");
  check(await lookupPublicVideo(ap.id, Number(mediaClip[0].id) + 100000, db) === null, "clip ID from another or missing story cannot be substituted");
  await connection.execute("UPDATE network_projects SET visibility = 'hidden' WHERE id = ?", [ap.id]);
  check(await lookupPublicVideo(ap.id, Number(mediaClip[0].id), db) === null, "hidden story immediately fails new media authorization");
  await connection.execute("UPDATE network_projects SET visibility = 'public' WHERE id = ?", [ap.id]);
  await connection.execute("UPDATE network_uploads SET status = 'deleting' WHERE storageKey = ?", [privateKey(alice.id, au.uploadId)]);
  check(await lookupPublicVideo(ap.id, Number(mediaClip[0].id), db) === null, "revoked upload cannot be streamed while deletion is pending");
  await connection.execute("UPDATE network_uploads SET status = 'completed' WHERE storageKey = ?", [privateKey(alice.id, au.uploadId)]);
  const [legacy] = await connection.execute<any>("INSERT INTO network_projects (userId, title, description, profession, workType, rightsAttestedAt, truthfulAttestedAt, authenticityAttestedAt) VALUES (?, 'Legacy synthetic', 'Test', 'Carpentry', 'practice', NOW(), NOW(), NULL)", [alice.id]);
  check((await N.projects.get({ id: legacy.insertId })).creatorAuthenticityAttested === false, "legacy null attestation is not claimed as attested");

  phase = "challenge entries and votes";
  const challenge2 = await B.challenges.create({ title: "Synthetic second", profession: "Carpentry", description: "Test" });
  const ap2 = await A.projects.publish(draft(alice.id, au.uploadId, "Alice second challenge", challenge2.id));
  await B.challenges.vote({ challengeId: mainChallenge.id, projectId: ap.id });
  await C.challenges.vote({ challengeId: mainChallenge.id, projectId: ap.id });
  await rejection(() => B.challenges.vote({ challengeId: mainChallenge.id, projectId: bp.id }), "CONFLICT", "one vote per account per challenge, even for different entry");
  await A.challenges.vote({ challengeId: mainChallenge.id, projectId: bp.id });
  await C.challenges.vote({ challengeId: challenge2.id, projectId: ap2.id });
  const entries = await N.challenges.entries({ challengeId: mainChallenge.id, limit: 20 });
  check(entries.items.find((x: any) => x.id === ap.id)?.voteCount === 2 && entries.items.find((x: any) => x.id === bp.id)?.voteCount === 1, "challenge entry vote counts match persisted SQL");
  const duplicateChallenge = await B.challenges.create({ title: "Duplicate entry test", profession: "Painting", description: "Test" });
  const duplicate1 = await B.projects.publish(draft(bob.id, bu.uploadId, "First Bob entry", duplicateChallenge.id));
  let duplicate2: { id: number } | undefined;
  let duplicateCode: string | undefined;
  try { duplicate2 = await B.projects.publish(draft(bob.id, bu.uploadId, "Second Bob entry", duplicateChallenge.id)); } catch (err) { duplicateCode = (err as any).code; }
  const [duplicateRows] = await connection.execute<any[]>("SELECT COUNT(*) AS n FROM network_projects WHERE userId = ? AND challengeId = ?", [bob.id, duplicateChallenge.id]);
  finding(Number(duplicateRows[0].n) === 1 && duplicateCode === "CONFLICT", "one challenge entry per account (actual SQL count must remain 1)");
  console.log(`OBSERVED duplicate-entry rows=${Number(duplicateRows[0].n)} rejection=${duplicateCode ?? "none"}`);
  check(Boolean(duplicate1.id), "first challenge entry persisted");

  phase = "member dashboard aggregation";
  await connection.execute("UPDATE network_challenges SET visibility = 'hidden' WHERE id = ?", [challenge2.id]);
  const aliceDashboard = await DA.overview();
  console.log(`OBSERVED Alice dashboard ${JSON.stringify(aliceDashboard)}`);
  const [baseline] = await connection.execute<any[]>("SELECT COUNT(*) AS stories, COUNT(p.challengeId) AS entries, COALESCE(SUM((SELECT COUNT(*) FROM network_challenge_votes v WHERE v.projectId = p.id)), 0) AS votes FROM network_projects p WHERE p.userId = ? AND p.visibility = 'public'", [alice.id]);
  console.log(`OBSERVED independent SQL baseline stories=${Number(baseline[0].stories)} entries=${Number(baseline[0].entries)} votes=${Number(baseline[0].votes)}`);
  check(Number(baseline[0].stories) === 4 && Number(baseline[0].entries) === 2 && Number(baseline[0].votes) === 3, "independent aliased SQL establishes expected dashboard counts");
  // Reproduce the originally observed expression for diagnosis. This is not
  // instrumented from the router and may differ if the router is later fixed.
  const generated = db.select({ publicStories: sql`count(*)`, publicChallengeEntries: sql`count(${projects.challengeId})`, communityChoiceVotes: sql`coalesce(sum((select count(*) from ${challengeVotes} where ${challengeVotes.projectId} = ${projects.id})), 0)` }).from(projects).where(and(eq(projects.userId, alice.id), eq(projects.visibility, "public"))).toSQL();
  console.log(`OBSERVED diagnostic original-expression SQL ${generated.sql}`);
  // These raw fragments are hardcoded identifiers, NOT untrusted values; they
  // demonstrate a concrete remedy without changing the application source.
  const fixedQuery = db.select({ votes: sql`coalesce(sum((select count(*) from ${challengeVotes} where ${sql.raw("`network_challenge_votes`.`projectId`")} = ${sql.raw("`network_projects`.`id`")})), 0)`.mapWith(Number) }).from(projects).where(and(eq(projects.userId, alice.id), eq(projects.visibility, "public")));
  const [fixed] = await fixedQuery;
  check(fixed.votes === 3, "candidate qualified-column SQL produces the correct vote total on real MariaDB");
  finding(JSON.stringify(aliceDashboard) === JSON.stringify({ publicStories: 4, publicChallengeEntries: 2, communityChoiceVotes: 3 }), "dashboard counts owner's public stories and votes, including hidden challenge");
  const bobDashboard = await DB.overview();
  console.log(`OBSERVED Bob dashboard ${JSON.stringify(bobDashboard)}`);
  finding(bobDashboard.publicStories === Number(duplicateRows[0].n) + 1 && bobDashboard.publicChallengeEntries === Number(duplicateRows[0].n) + 1 && bobDashboard.communityChoiceVotes === 1, "dashboard isolates another owner and does not multiply story counts by votes");
  await rejection(() => DN.overview(), "UNAUTHORIZED", "anonymous dashboard rejected");
  await rejection(() => DA.overview({ userId: bob.id } as any), "BAD_REQUEST", "dashboard rejects caller-supplied user scope");

  phase = "report and admin moderation";
  await C.reports.create({ projectId: ap.id, reason: "Synthetic test report", details: "Synthetic detail" });
  await rejection(() => nonAdmin.list(), "FORBIDDEN", "non-admin moderation list denied");
  await rejection(() => nonAdmin.hideReportedProject({ reportId: 1 }), "FORBIDDEN", "non-admin hide denied");
  const reportList = await ADM.list();
  const report = reportList.items.find((item: any) => item.projectId === ap.id);
  check(Boolean(report) && !("reporterId" in report), "admin report listing joins reported project without reporter identity");
  await rejection(() => ADM.hideReportedProject({ reportId: 2147483647 }), "NOT_FOUND", "admin cannot hide unreported project");
  const hidden = await ADM.hideReportedProject({ reportId: report.id });
  check(hidden.success && hidden.originalFilesDeleted === false, "admin hides reported project without claiming media deletion");
  const hiddenRetry = await A.projects.publish(apDraft);
  check(hiddenRetry.id === ap.id && hiddenRetry.hidden === true, "retry of hidden publication returns its id and hidden status without republishing");
  await rejection(() => N.projects.get({ id: ap.id }), "NOT_FOUND", "admin-hidden story absent from public project endpoint");
  const afterHide = await DA.overview();
  console.log(`OBSERVED Alice dashboard after hide ${JSON.stringify(afterHide)}`);
  finding(JSON.stringify(afterHide) === JSON.stringify({ publicStories: 3, publicChallengeEntries: 1, communityChoiceVotes: 1 }), "dashboard excludes hidden story and its votes after admin hide");
  check((await N.projects.get({ id: standalone.id })).id === standalone.id, "unreported project remains public");
  await rejection(() => ADM.hideReportedProject({ reportId: report.id }), "NOT_FOUND", "repeat hide rejected");

  phase = "profile and challenge moderation";
  const flaggedChallenge = await B.challenges.create({ title: "Flagged challenge", profession: "Painting", description: "Synthetic challenge text" });
  await rejection(() => N.reports.create({ challengeId: flaggedChallenge.id, reason: "Synthetic" }), "UNAUTHORIZED", "anonymous member cannot report a challenge");
  await rejection(() => C.reports.create({ profileUserId: alice.id, reason: "Synthetic" }), "NOT_FOUND", "a private profile cannot be reported");
  await C.reports.create({ profileUserId: bob.id, reason: "Synthetic profile report" });
  await C.reports.create({ challengeId: flaggedChallenge.id, reason: "Synthetic challenge report" });
  await rejection(() => nonAdmin.listContent(), "FORBIDDEN", "non-admin cannot list profile or challenge reports");
  const contentReports = (await ADM.listContent()).items;
  const profileReport = contentReports.find((item: any) => item.target.type === "profile" && item.target.id === bob.id);
  const challengeReport = contentReports.find((item: any) => item.target.type === "challenge" && item.target.id === flaggedChallenge.id);
  check(profileReport?.target.visible && challengeReport?.target.description === "Synthetic challenge text" && !("reporterId" in profileReport), "admin sees reported public text and no reporter identity");
  await rejection(() => nonAdmin.hideReportedContent({ reportId: profileReport.id, type: "profile" }), "FORBIDDEN", "non-admin cannot hide a profile");
  await rejection(() => ADM.hideReportedContent({ reportId: profileReport.id, type: "challenge" }), "NOT_FOUND", "a profile report cannot hide a challenge");
  check((await ADM.hideReportedContent({ reportId: profileReport.id, type: "profile" })).success, "admin can hide a reported profile");
  await B.profile.upsert({ displayName: "Edited Bob", profession: "Painting", isPublic: true });
  check(await N.profile.get({ userId: bob.id }) === null && (await B.profile.me()).moderationHidden, "owner edits and public setting cannot reverse a moderator hide");
  check((await N.projects.list({ userId: bob.id })).items.every((item: any) => item.author.displayName === "Member"), "hidden profile name is removed from public attribution");
  check((await ADM.hideReportedContent({ reportId: challengeReport.id, type: "challenge" })).success, "admin can hide a reported challenge");
  check(await N.challenges.get({ id: flaggedChallenge.id }) === null && !(await N.challenges.list()).items.some((item: any) => item.id === flaggedChallenge.id), "hidden challenge is absent from public detail and listings");
  await rejection(() => N.challenges.entries({ challengeId: flaggedChallenge.id }), "NOT_FOUND", "hidden challenge entries are inaccessible through the challenge route");
  await rejection(() => C.challenges.vote({ challengeId: flaggedChallenge.id, projectId: ap.id }), "NOT_FOUND", "voting on a hidden challenge is rejected");

  phase = "report archiving and capacity";
  await rejection(() => nonAdmin.archive({ reportId: report.id }), "FORBIDDEN", "non-admin cannot archive a report");
  check((await ADM.archive({ reportId: report.id })).success, "admin can archive a story report");
  check(!(await ADM.list()).items.some((item: any) => item.id === report.id) &&
    (await ADM.list({ archived: true })).items.some((item: any) => item.id === report.id && item.details === "Synthetic detail"),
    "archived report leaves the open queue and retains its evidence");
  await rejection(() => ADM.archive({ reportId: report.id }), "NOT_FOUND", "repeat archive leaves the record untouched");

  for (let index = 0; index < 18; index++) {
    await C.reports.create({ projectId: standalone.id, reason: "Synthetic capacity report" });
  }
  await rejection(() => C.reports.create({ projectId: standalone.id, reason: "Above member capacity" }), "TOO_MANY_REQUESTS", "open reports still enforce the member cap");
  check((await ADM.archive({ reportId: challengeReport.id })).success &&
    (await ADM.listContent({ archived: true })).items.some((item: any) => item.id === challengeReport.id),
    "admin can archive and find a challenge report");
  check((await C.reports.create({ projectId: standalone.id, reason: "Capacity freed by archive" })).success,
    "archiving frees a member report slot");

  const [[openReports]] = await connection.query<any[]>("SELECT COUNT(*) AS count FROM network_reports WHERE archivedAt IS NULL");
  for (let count = Number(openReports.count); count < 200; count++) {
    await connection.execute("INSERT INTO network_reports (reporterId, projectId, reason) VALUES (?, ?, ?)", [alice.id, standalone.id, "Synthetic global capacity report"]);
  }
  await rejection(() => B.reports.create({ projectId: standalone.id, reason: "Above shared capacity" }), "TOO_MANY_REQUESTS", "open reports still enforce the shared cap");
  await ADM.archive({ reportId: profileReport.id });
  check((await B.reports.create({ projectId: standalone.id, reason: "Capacity freed for another member" })).success,
    "archiving frees a shared report slot");
  await rejection(() => ADM.hideReportedProject({ reportId: report.id }), "NOT_FOUND", "archived report cannot authorize a new hide");

  phase = "simultaneous votes";
  const voteRace = await Promise.allSettled([Q.challenges.vote({ challengeId: duplicateChallenge.id, projectId: duplicate1.id }), Q.challenges.vote({ challengeId: duplicateChallenge.id, projectId: duplicate2?.id ?? duplicate1.id })]);
  const [voteRows] = await connection.execute<any[]>("SELECT COUNT(*) AS n FROM network_challenge_votes WHERE challengeId = ? AND userId = ?", [duplicateChallenge.id, quota.id]);
  check(voteRace.filter(r => r.status === "fulfilled").length === 1 && voteRace.filter(r => r.status === "rejected" && (r.reason as any).code === "CONFLICT").length === 1 && Number(voteRows[0].n) === 1, "concurrent same-account votes yield one persisted vote and one conflict");

  phase = "simultaneous challenge quota transactions";
  for (let i = 0; i < 4; i++) await Q.challenges.create({ title: `quota-${i}`, profession: "Test", description: "Synthetic" });
  lockConnection = await mysql.createConnection(safe.url);
  await lockConnection.beginTransaction();
  await lockConnection.query("SELECT id FROM network_upload_budget_lock WHERE id = 1 FOR UPDATE");
  let settled = 0;
  const makeChallenge = (n: number) => Q.challenges.create({ title: `quota-race-${n}`, profession: "Test", description: "Synthetic" }).finally(() => { settled++; });
  const race = Promise.allSettled([makeChallenge(1), makeChallenge(2)]);
  await sleep(250);
  check(settled === 0, "simultaneous quota requests wait on real held InnoDB lock");
  await lockConnection.commit();
  const raceResults = await race;
  const [quotaRows] = await connection.execute<any[]>("SELECT COUNT(*) AS n FROM network_challenges WHERE creatorId = ?", [quota.id]);
  check(raceResults.filter(r => r.status === "fulfilled").length === 1 && raceResults.filter(r => r.status === "rejected" && (r.reason as any).code === "TOO_MANY_REQUESTS").length === 1 && Number(quotaRows[0].n) === 5, "two competing transactions produce one success, one quota denial, and exactly five rows");

  phase = "simultaneous upload-byte reservation transactions";
  await connection.execute("INSERT INTO network_uploads (userId, storageKey, mimeType, byteLength, status) VALUES (?, ?, 'video/mp4', ?, 'reserved')", [bytesUser.id, `uploads/${bytesUser.id}/synthetic-reservation.mp4`, 40 * 1024 * 1024 - mp4.length]);
  const oldCalls = storage.calls;
  await lockConnection.beginTransaction();
  await lockConnection.query("SELECT id FROM network_upload_budget_lock WHERE id = 1 FOR UPDATE");
  let uploadSettled = 0;
  const uploadRace = Promise.allSettled([U.clips.upload(upload(bytesUser.id)).finally(() => { uploadSettled++; }), U.clips.upload(upload(bytesUser.id)).finally(() => { uploadSettled++; })]);
  await sleep(250);
  check(uploadSettled === 0, "simultaneous upload reservations wait on real held InnoDB lock");
  await lockConnection.commit();
  const uploadResults = await uploadRace;
  const [budget] = await connection.execute<any[]>("SELECT SUM(byteLength) AS bytes, COUNT(*) AS n FROM network_uploads WHERE userId = ?", [bytesUser.id]);
  check(uploadResults.filter(r => r.status === "fulfilled").length === 1 && uploadResults.filter(r => r.status === "rejected" && (r.reason as any).code === "TOO_MANY_REQUESTS").length === 1 && Number(budget[0].bytes) === 40 * 1024 * 1024 && Number(budget[0].n) === 2 && storage.calls === oldCalls + 1, "competing uploads reserve exactly remaining budget and call mock only once");

  phase = "fail-closed lock";
  await connection.query("DELETE FROM network_upload_budget_lock WHERE id = 1");
  await rejection(() => A.challenges.create({ title: "No lock", profession: "Test", description: "Test" }), "SERVICE_UNAVAILABLE", "missing quota lock fails closed");
  await connection.query("INSERT INTO network_upload_budget_lock (id) VALUES (1)");
  phase = "private media deletion queue";
  const cleanupKey = `uploads/${bytesUser.id}/aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee.mp4`;
  await connection.execute("INSERT INTO network_uploads (userId, storageKey, mimeType, byteLength, status) VALUES (?, ?, 'video/mp4', 123, 'completed')", [bytesUser.id, cleanupKey]);
  const queued = await db.transaction((tx: any) => enqueuePrivateMediaDeletion(tx, cleanupKey));
  const [queuedUpload] = await connection.execute<any[]>("SELECT status FROM network_uploads WHERE storageKey = ?", [cleanupKey]);
  const [queuedCount] = await connection.execute<any[]>("SELECT COUNT(*) AS n FROM network_media_deletion_queue WHERE storageKey = ?", [cleanupKey]);
  check(queued && queuedUpload[0].status === "deleting" && Number(queuedCount[0].n) === 1, "revocation and exact-object cleanup queue insert commit together");
  const failedDelete = await processPrivateMediaDeletionQueue({ db, enabled: true, deleteObject: async () => { throw new Error("mock storage failure"); } });
  const [retryState] = await connection.execute<any[]>("SELECT attempts, lastError, nextAttemptAt > NOW() AS retryScheduled FROM network_media_deletion_queue WHERE storageKey = ?", [cleanupKey]);
  check(failedDelete.deleted === 0 && failedDelete.pending === 1 && Number(retryState[0].attempts) === 1 && retryState[0].lastError === "storage_delete_failed" && Number(retryState[0].retryScheduled) === 1 && queuedUpload[0].status === "deleting", "storage failure keeps media revoked and schedules a durable retry");
  await connection.execute("UPDATE network_media_deletion_queue SET nextAttemptAt = NOW() WHERE storageKey = ?", [cleanupKey]);
  let deletedKey = "";
  const successfulDelete = await processPrivateMediaDeletionQueue({ db, enabled: true, deleteObject: async (key: string) => { deletedKey = key; } });
  const [deletedUpload] = await connection.execute<any[]>("SELECT status FROM network_uploads WHERE storageKey = ?", [cleanupKey]);
  const [remainingJobs] = await connection.execute<any[]>("SELECT COUNT(*) AS n FROM network_media_deletion_queue WHERE storageKey = ?", [cleanupKey]);
  check(successfulDelete.deleted === 1 && successfulDelete.pending === 0 && deletedKey === cleanupKey && deletedUpload[0].status === "deleted" && Number(remainingJobs[0].n) === 0, "successful retry marks the upload deleted and clears its durable job");
  const finalSnapshot = await migrationSnapshot();
  check(second.digest === finalSnapshot.digest, "migration files did not change during test");
  console.log(`SUMMARY checks=${checks} failed=${failures} mockedStorageCalls=${storage.calls}`);
  if (failures) process.exitCode = 1;
}

try { await main(); }
catch (error) {
  // Do not print exception strings, URLs, SQL parameter values, credentials or environment.
  const safeCode = typeof (error as any)?.code === "string" && /^[A-Z_0-9]{2,50}$/.test((error as any).code) ? (error as any).code : "";
  const msg = error instanceof Error && (error.message.startsWith("Assertion failed:") || phase === "configuration") ? error.message : "unexpected error (details suppressed)";
  console.error(`ERROR phase=${phase} ${msg}${safeCode ? ` code=${safeCode}` : ""}`);
  process.exitCode = 1;
}
finally {
  try { if (lockConnection) { try { await lockConnection.rollback(); } catch {} await lockConnection.end(); } } catch {}
  try { if (appPool) await new Promise<void>(resolve => appPool.end(() => resolve())); } catch {}
  try { if (connection) await connection.end(); } catch {}
  try { if (bundleDir) await rm(bundleDir, { recursive: true, force: true }); } catch {}
}
