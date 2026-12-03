import { TRPCError } from "@trpc/server";
import { and, desc, eq, inArray, lt, ne, sql, isNull, type SQL } from "drizzle-orm";
import type { AnyMySqlColumn, MySqlTable } from "drizzle-orm/mysql-core";
import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { challenges, challengeVotes, mediaDeletionQueue, profiles, projectClips, projects, reports, resumes, uploadBudgetLock, uploads } from "../drizzle/schema";
import { getDb } from "./db";
import { uploadPrivateVideo } from "./supabaseMediaStorage";
import { getPrivateTusProgress, MAX_TUS_FILE_BYTES, SUPABASE_TUS_CHUNK_BYTES } from "./supabaseTus";
import { enqueuePrivateMediaDeletion, processPrivateMediaDeletionQueue } from "./privateMediaDeletion";
import { PRIVATE_MEDIA_STORAGE_IMPLEMENTED } from "../shared/uploadPaths";
import { mediaTypes, matchesMediaSignature, type MediaType } from "./mediaValidation";
import { protectedProcedure, publicProcedure, router } from "./_core/trpc";
export { matchesMediaSignature } from "./mediaValidation";

// Example IDs identify prompt templates, not database challenge IDs. A signed-in
// member may explicitly create a real, labeled challenge from a template. There are
// no seeded entries, participants, results, or claims of a real competition.
const EXAMPLE_CHALLENGES = [
  { id: 1, title: "A better built detail", profession: "Carpentry", description: "Example prompt: show a before, process, and after of a carpentry detail you made or improved.", isExample: true as const },
  { id: 2, title: "A refreshed surface", profession: "Painting", description: "Example prompt: share how you prepared and refreshed a surface, from start to finish.", isExample: true as const },
] as const;

const id = z.number().int().positive().max(2147483647);
const filename = z.string().trim().min(1).max(180).refine(value => !/[\\/\x00-\x1f\x7f]/.test(value) && value !== "." && value !== "..", "Use a filename without path separators or control characters");
const mediaExtensions: Record<MediaType, string> = { "video/mp4": "mp4", "video/webm": "webm", "video/quicktime": "mov" };
const uploadIdSchema = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
const privateUploadKey = (userId: number, uploadId: string, extension: string) => `uploads/${userId}/${uploadId}.${extension}`;
const STANDARD_UPLOAD_LIMIT = 6 * 1024 * 1024;
const PROJECT_UPLOAD_BUDGET = 100 * 1024 * 1024;
const USER_UPLOAD_BUDGET = 40 * 1024 * 1024;
const RESUME_LIMIT = 2 * 1024 * 1024;
// Counts of extant rows, not time-based rate limits. Hidden projects, failed
// upload reservations and legacy rows count; deleting a résumé frees its slot.
const QUOTAS = {
  uploads: { total: 100, account: 20 },
  projects: { total: 100, account: 10 },
  clips: { total: 1200, account: 120 },
  challenges: { total: 50, account: 5 },
  reports: { total: 200, account: 20 },
  votes: { total: 500, account: 50 },
  profiles: { total: 100, account: 1 },
  resumes: { total: 25, account: 1 },
} as const;
const PROJECTS_PER_UPLOAD = 3;
const maxBase64Length = (bytes: number) => Math.ceil(bytes / 3) * 4;

// Buffer.from accepts malformed strings; check both grammar and canonical encoding.
function decodeBase64(value: string, maxBytes: number): Buffer {
  if (!value || value.length > maxBase64Length(maxBytes) || value.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(value)) {
    throw new TRPCError({ code: "BAD_REQUEST", message: "Invalid or oversized base64 data" });
  }
  const bytes = Buffer.from(value, "base64");
  if (!bytes.length || bytes.length > maxBytes || bytes.toString("base64") !== value) {
    throw new TRPCError({ code: "BAD_REQUEST", message: "Invalid or oversized base64 data" });
  }
  return bytes;
}

async function requireChallenge(challengeId: number) {
  const db = await requireDb();
  const [challenge] = await db.select({ id: challenges.id }).from(challenges).where(and(eq(challenges.id, challengeId), eq(challenges.visibility, "public"))).limit(1);
  if (!challenge) throw new TRPCError({ code: "NOT_FOUND", message: "Challenge not found" });
  return challenge;
}
async function requireDb() {
  const db = await getDb();
  if (!db) throw new TRPCError({ code: "SERVICE_UNAVAILABLE", message: "Database unavailable" });
  return db;
}

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;
type QuotaTx = Parameters<Parameters<Db["transaction"]>[0]>[0];

// The lock must precede the first consistent read INSIDE each transaction.
// InnoDB REPEATABLE READ then creates its snapshot after the previous holder
// commits. Every writer of a capped table must use this same lock. This assumes
// the affected tables use InnoDB and all application instances run this code.
// External or outdated writers that bypass the lock can violate these limits,
// including the one-currently-public-entry rule; there is no database constraint.
async function lockQuota(tx: QuotaTx) {
  const lock = await tx.select({ id: uploadBudgetLock.id }).from(uploadBudgetLock).where(eq(uploadBudgetLock.id, 1)).for("update");
  if (lock.length !== 1 || lock[0]?.id !== 1) throw new TRPCError({ code: "SERVICE_UNAVAILABLE", message: "Capacity checks unavailable" });
}

async function quotaTransaction<T>(db: Db, fn: (tx: QuotaTx) => Promise<T>): Promise<T> {
  try {
    return await db.transaction(async tx => {
      await lockQuota(tx);
      return fn(tx);
    });
  } catch (error) {
    if (error instanceof TRPCError) throw error;
    throw new TRPCError({ code: "SERVICE_UNAVAILABLE", message: "Capacity checks unavailable", cause: error });
  }
}

type Counts = { total: number; account: number };
function validateCounts(counts: Counts | undefined): asserts counts is Counts {
  if (!counts || !Number.isSafeInteger(counts.total) || !Number.isSafeInteger(counts.account)
    || counts.total < 0 || counts.account < 0 || counts.account > counts.total) {
    throw new TRPCError({ code: "SERVICE_UNAVAILABLE", message: "Capacity checks unavailable" });
  }
}
async function countRows(tx: QuotaTx, table: MySqlTable, owner: AnyMySqlColumn, userId: number, condition?: SQL): Promise<Counts> {
  const query = tx.select({
    total: sql<number>`count(*)`.mapWith(Number),
    account: sql<number>`coalesce(sum(case when ${owner} = ${userId} then 1 else 0 end), 0)`.mapWith(Number),
  }).from(table);
  const [counts] = await (condition ? query.where(condition) : query);
  validateCounts(counts);
  return counts;
}
function checkCount(counts: Counts, quota: { total: number; account: number }, label: string, add = 1) {
  validateCounts(counts);
  if (counts.total + add > quota.total) throw new TRPCError({ code: "TOO_MANY_REQUESTS", message: `Total ${label} capacity reached` });
  if (counts.account + add > quota.account) throw new TRPCError({ code: "TOO_MANY_REQUESTS", message: `Account ${label} capacity reached` });
}
// Primary-keyed rows may still be updated at capacity. Delete operations only
// decrease the count, so they cannot cause concurrent creates to exceed it.
async function checkSingleton(tx: QuotaTx, table: MySqlTable, owner: AnyMySqlColumn, userId: number, quota: { total: number; account: number }, label: string) {
  const counts = await countRows(tx, table, owner, userId);
  if (counts.account > 1) throw new TRPCError({ code: "SERVICE_UNAVAILABLE", message: "Capacity checks unavailable" });
  if (counts.account === 0) checkCount(counts, quota, label);
}

// Serialize every check and insert on the same InnoDB row. The aggregate is the
// first consistent read in the transaction, AFTER acquiring the lock, so under
// MySQL REPEATABLE READ it sees the previous lock holder's committed reservation.
// All rows count, including legacy, reserved, failed, and completed uploads.
async function reserveUpload(userId: number, uploadId: string, key: string, mimeType: MediaType, byteLength: number) {
  try {
    const db = await requireDb();
    await db.transaction(async tx => {
      await lockQuota(tx);
      const [totals] = await tx.select({
        total: sql<number>`coalesce(sum(${uploads.byteLength}), 0)`.mapWith(Number),
        userTotal: sql<number>`coalesce(sum(case when ${uploads.userId} = ${userId} then ${uploads.byteLength} else 0 end), 0)`.mapWith(Number),
        invalid: sql<number>`coalesce(sum(case when ${uploads.byteLength} <= 0 then 1 else 0 end), 0)`.mapWith(Number),
        count: sql<number>`count(*)`.mapWith(Number),
        userCount: sql<number>`coalesce(sum(case when ${uploads.userId} = ${userId} then 1 else 0 end), 0)`.mapWith(Number),
      }).from(uploads);
      if (!totals || !Number.isSafeInteger(totals.total) || !Number.isSafeInteger(totals.userTotal) || totals.total < 0 || totals.userTotal < 0 || totals.userTotal > totals.total || totals.invalid !== 0) {
        throw new TRPCError({ code: "SERVICE_UNAVAILABLE", message: "Upload budget unavailable; no file was uploaded" });
      }
      checkCount({ total: totals.count, account: totals.userCount }, QUOTAS.uploads, "upload count");
      if (totals.total + byteLength > PROJECT_UPLOAD_BUDGET) throw new TRPCError({ code: "TOO_MANY_REQUESTS", message: "Project upload capacity reached; no file was uploaded" });
      if (totals.userTotal + byteLength > USER_UPLOAD_BUDGET) throw new TRPCError({ code: "TOO_MANY_REQUESTS", message: "Account upload capacity reached; no file was uploaded" });
      await tx.insert(uploads).values({ userId, uploadId, storageKey: key, mimeType, byteLength, status: "reserved" });
    });
    return db;
  } catch (error) {
    if (error instanceof TRPCError) throw error;
    throw new TRPCError({ code: "SERVICE_UNAVAILABLE", message: "Upload budget unavailable; no file was uploaded", cause: error });
  }
}

function privateResponse(res: { setHeader: (name: string, value: string) => unknown }) {
  res.setHeader("Cache-Control", "private, no-store");
}
function isDuplicate(error: unknown): boolean {
  let current: unknown = error;
  for (let i = 0; i < 4 && current && typeof current === "object"; i++) {
    const obj = current as { code?: string; errno?: number; cause?: unknown };
    if (obj.code === "ER_DUP_ENTRY" || obj.errno === 1062) return true;
    current = obj.cause;
  }
  return false;
}

const profileInput = z.object({
  displayName: z.string().trim().min(1).max(80),
  profession: z.string().trim().min(1).max(100),
  location: z.string().trim().max(150).nullable().optional(),
  bio: z.string().trim().max(3000).nullable().optional(),
  openToWork: z.boolean().optional(),
  isPublic: z.boolean().optional(),
}).strict();
const clipInput = z.object({
  stage: z.enum(["before", "process", "after"]),
  uploadId: uploadIdSchema,
  start: z.number().finite().min(0).max(86400),
  end: z.number().finite().positive().max(86400),
  caption: z.string().trim().max(500),
}).strict().refine(clip => clip.end > clip.start, { message: "Clip end must be after start", path: ["end"] });
const reportFields = {
  reason: z.string().trim().min(1).max(200),
  details: z.string().trim().max(2000).nullable().optional(),
};

const reportInput = z.union([
  z.object({ projectId: id, ...reportFields }).strict(),
  z.object({ profileUserId: id, ...reportFields }).strict(),
  z.object({ challengeId: id, ...reportFields }).strict(),
]);

const publishInput = z.object({
  expectedUserId: id,
  idempotencyKey: z.string().regex(/^[0-9a-f]{32}$/),
  title: z.string().trim().min(1).max(160),
  description: z.string().trim().min(1).max(3000),
  profession: z.string().trim().min(1).max(100),
  workType: z.enum(["client", "practice"]),
  clips: z.array(clipInput).min(1).max(12),
  challengeId: id.nullable().optional(),
  rightsConsent: z.literal(true),
  truthfulWork: z.literal(true),
  authenticityAttestation: z.literal(true),
}).strict();

// Versioned, explicit field order, after Zod normalization. Clip order is
// significant; omitted challengeId and null have identical stored semantics.
function publishFingerprint(input: z.infer<typeof publishInput>): string {
  const canonical = [1, input.expectedUserId, input.title, input.description,
    input.profession, input.workType, input.challengeId ?? null,
    input.clips.map(clip => [clip.stage, clip.uploadId, clip.start, clip.end, clip.caption]),
    input.rightsConsent, input.truthfulWork, input.authenticityAttestation];
  return createHash("sha256").update(JSON.stringify(canonical), "utf8").digest("hex");
}
const listInput = z.object({
  limit: z.number().int().min(1).max(50).default(20),
  cursor: id.optional(),
  direction: z.literal("forward").optional(),
  userId: id.optional(),
  challengeId: id.optional(),
}).strict().default({ limit: 20 });

/** Shared public projection: no user table/email and no private profile fields. */
async function readProjects(input: { limit: number; cursor?: number; userId?: number; challengeId?: number; projectId?: number }) {
  const db = await requireDb();
  const clauses = [eq(projects.visibility, "public")];
  if (input.cursor) clauses.push(lt(projects.id, input.cursor));
  if (input.userId) clauses.push(eq(projects.userId, input.userId));
  if (input.challengeId) clauses.push(eq(projects.challengeId, input.challengeId));
  if (input.projectId) clauses.push(eq(projects.id, input.projectId));
  const rows = await db.select({
    id: projects.id, userId: projects.userId, title: projects.title,
    description: projects.description, profession: projects.profession,
    workType: projects.workType, challengeId: projects.challengeId, createdAt: projects.createdAt,
    authorName: profiles.displayName,
    authenticityAttestedAt: projects.authenticityAttestedAt,
  }).from(projects)
    .leftJoin(profiles, and(eq(profiles.userId, projects.userId), eq(profiles.isPublic, true), eq(profiles.moderationHidden, false)))
    .where(and(...clauses)).orderBy(desc(projects.id)).limit(input.limit + 1);
  const hasMore = rows.length > input.limit;
  const page = rows.slice(0, input.limit);
  const ids = page.map(row => row.id);
  const clips = ids.length ? await db.select({
    id: projectClips.id, projectId: projectClips.projectId, stage: projectClips.stage, storageKey: projectClips.storageKey,
    start: projectClips.start, end: projectClips.end, caption: projectClips.caption,
    position: projectClips.position, mimeType: uploads.mimeType,
  }).from(projectClips).innerJoin(uploads, eq(projectClips.storageKey, uploads.storageKey))
    .where(inArray(projectClips.projectId, ids)).orderBy(projectClips.position) : [];
  const items = page.map(({ authorName, authenticityAttestedAt, ...project }) => ({
    ...project,
    creatorAuthenticityAttested: authenticityAttestedAt != null,
    author: { userId: project.userId, displayName: authorName ?? "Member" },
    clips: clips.filter(clip => clip.projectId === project.id).map(({ projectId: _projectId, position: _position, storageKey: _storageKey, id: clipId, ...clip }) => ({ ...clip, id: clipId, url: `/api/network/media/${project.id}/${clipId}` })),
  }));
  return { items, nextCursor: hasMore ? page[page.length - 1]!.id : null };
}

export const networkRouter = router({
  profile: router({
    me: protectedProcedure.query(async ({ ctx }) => {
      privateResponse(ctx.res);
      const db = await requireDb();
      return (await db.select().from(profiles).where(eq(profiles.userId, ctx.user.id)).limit(1))[0] ?? null;
    }),
    upsert: protectedProcedure.input(profileInput).mutation(async ({ ctx, input }) => {
      const db = await requireDb();
      const values = { displayName: input.displayName, profession: input.profession, location: input.location || null, bio: input.bio || null };
      const settings = { ...(input.openToWork !== undefined && { openToWork: input.openToWork }), ...(input.isPublic !== undefined && { isPublic: input.isPublic }) };
      await quotaTransaction(db, async tx => {
        await checkSingleton(tx, profiles, profiles.userId, ctx.user.id, QUOTAS.profiles, "profile");
        await tx.insert(profiles).values({ userId: ctx.user.id, ...values, ...settings }).onDuplicateKeyUpdate({ set: { ...values, ...settings } });
      });
      return (await db.select().from(profiles).where(eq(profiles.userId, ctx.user.id)).limit(1))[0]!;
    }),
    get: publicProcedure.input(z.object({ userId: id }).strict()).query(async ({ input }) => {
      const db = await requireDb();
      return (await db.select({ userId: profiles.userId, displayName: profiles.displayName, profession: profiles.profession, location: profiles.location, bio: profiles.bio, openToWork: profiles.openToWork, createdAt: profiles.createdAt, updatedAt: profiles.updatedAt })
        .from(profiles).where(and(eq(profiles.userId, input.userId), eq(profiles.isPublic, true), eq(profiles.moderationHidden, false))).limit(1))[0] ?? null;
    }),
    uploadResume: protectedProcedure.input(z.object({ expectedUserId: id, filename: filename.refine(value => /\.pdf$/i.test(value), "Résumé must be a PDF"), base64: z.string().max(maxBase64Length(RESUME_LIMIT)) }).strict()).mutation(async ({ ctx, input }) => {
      privateResponse(ctx.res);
      if (input.expectedUserId !== ctx.user.id) throw new TRPCError({ code: "FORBIDDEN", message: "Account changed; choose the résumé again with the current account" });
      const bytes = decodeBase64(input.base64, RESUME_LIMIT);
      if (bytes.length < 5 || bytes.toString("ascii", 0, 5) !== "%PDF-") throw new TRPCError({ code: "BAD_REQUEST", message: "Invalid PDF signature" });
      const db = await requireDb();
      const values = { filename: input.filename, contentBase64: input.base64, byteLength: bytes.length };
      await quotaTransaction(db, async tx => {
        await checkSingleton(tx, resumes, resumes.userId, ctx.user.id, QUOTAS.resumes, "résumé");
        await tx.insert(resumes).values({ userId: ctx.user.id, ...values }).onDuplicateKeyUpdate({ set: { ...values, updatedAt: new Date() } });
      });
      const [row] = await db.select({ filename: resumes.filename, byteLength: resumes.byteLength, updatedAt: resumes.updatedAt }).from(resumes).where(eq(resumes.userId, ctx.user.id)).limit(1);
      return row!;
    }),
    getResume: protectedProcedure.query(async ({ ctx }) => {
      privateResponse(ctx.res);
      const db = await requireDb();
      return (await db.select({ filename: resumes.filename, contentBase64: resumes.contentBase64, byteLength: resumes.byteLength, updatedAt: resumes.updatedAt }).from(resumes).where(eq(resumes.userId, ctx.user.id)).limit(1))[0] ?? null;
    }),
    deleteResume: protectedProcedure.mutation(async ({ ctx }) => {
      privateResponse(ctx.res);
      const db = await requireDb();
      await db.delete(resumes).where(eq(resumes.userId, ctx.user.id));
      return { success: true as const };
    }),
  }),
  clips: router({
    upload: protectedProcedure.input(z.object({ expectedUserId: id, filename, mimeType: z.enum(mediaTypes), base64: z.string().max(maxBase64Length(STANDARD_UPLOAD_LIMIT)) }).strict()).mutation(async ({ ctx, input }) => {
      privateResponse(ctx.res);
      if (input.expectedUserId !== ctx.user.id) throw new TRPCError({ code: "FORBIDDEN", message: "Account changed; start again with the current account" });
      const bytes = decodeBase64(input.base64, STANDARD_UPLOAD_LIMIT);
      if (!matchesMediaSignature(bytes, input.mimeType)) throw new TRPCError({ code: "BAD_REQUEST", message: "File content does not match the declared media type" });
      const uploadId = randomUUID();
      const key = privateUploadKey(ctx.user.id, uploadId, mediaExtensions[input.mimeType]);
      // Commit the owned reservation before even requesting a storage PUT URL.
      const db = await reserveUpload(ctx.user.id, uploadId, key, input.mimeType, bytes.length);
      try {
        await uploadPrivateVideo(key, bytes, input.mimeType);
      } catch (error) {
        // The PUT may have succeeded despite an error; never release the reservation.
        throw new TRPCError({ code: "SERVICE_UNAVAILABLE", message: "Upload failed; its reserved capacity remains held", cause: error });
      }
      try {
        const [result] = await db.update(uploads).set({ status: "completed" }).where(and(eq(uploads.userId, ctx.user.id), eq(uploads.storageKey, key), eq(uploads.status, "reserved")));
        if (result.affectedRows !== 1) throw new Error("Reservation not found");
      } catch (error) {
        // The object may exist, but cannot be published until its completion is recorded.
        throw new TRPCError({ code: "SERVICE_UNAVAILABLE", message: "Upload could not be confirmed; its reserved capacity remains held", cause: error });
      }
      return { uploadId, mimeType: input.mimeType, byteLength: bytes.length };
    }),
    reserve: protectedProcedure.input(z.object({ expectedUserId: id, filename, mimeType: z.enum(mediaTypes), byteLength: z.number().int().min(SUPABASE_TUS_CHUNK_BYTES + 1).max(MAX_TUS_FILE_BYTES) }).strict()).mutation(async ({ ctx, input }) => {
      privateResponse(ctx.res);
      if (input.expectedUserId !== ctx.user.id) throw new TRPCError({ code: "FORBIDDEN", message: "Account changed; start again with the current account" });
      const uploadId = randomUUID();
      const key = privateUploadKey(ctx.user.id, uploadId, mediaExtensions[input.mimeType]);
      await reserveUpload(ctx.user.id, uploadId, key, input.mimeType, input.byteLength);
      return { uploadId, mimeType: input.mimeType, byteLength: input.byteLength, chunkSize: SUPABASE_TUS_CHUNK_BYTES };
    }),
    resume: protectedProcedure.input(z.object({ expectedUserId: id, uploadId: uploadIdSchema, byteLength: z.number().int().min(1).max(MAX_TUS_FILE_BYTES), mimeType: z.enum(mediaTypes) }).strict()).query(async ({ ctx, input }) => {
      privateResponse(ctx.res);
      if (input.expectedUserId !== ctx.user.id) throw new TRPCError({ code: "FORBIDDEN", message: "Account changed; reopen the upload with the current account" });
      const db = await requireDb();
      const [row] = await db.select({ uploadId: uploads.uploadId, byteLength: uploads.byteLength, mimeType: uploads.mimeType, status: uploads.status, tusSessionUrl: uploads.tusSessionUrl })
        .from(uploads).where(and(eq(uploads.userId, ctx.user.id), eq(uploads.uploadId, input.uploadId))).limit(1);
      if (!row || row.byteLength !== input.byteLength || row.mimeType !== input.mimeType) throw new TRPCError({ code: "NOT_FOUND", message: "Resumable upload not found" });
      if (row.status === "completed") return { uploadId: input.uploadId, completed: true as const };
      if (row.status !== "reserved" || !row.tusSessionUrl) throw new TRPCError({ code: "CONFLICT", message: "Resumable upload is not available" });
      return { uploadId: input.uploadId, completed: false as const };
    }),
    complete: protectedProcedure.input(z.object({ expectedUserId: id, uploadId: uploadIdSchema }).strict()).mutation(async ({ ctx, input }) => {
      privateResponse(ctx.res);
      if (input.expectedUserId !== ctx.user.id) throw new TRPCError({ code: "FORBIDDEN", message: "Account changed; reopen the upload with the current account" });
      const db = await requireDb();
      const [row] = await db.select({ byteLength: uploads.byteLength, status: uploads.status, tusSessionUrl: uploads.tusSessionUrl, tusSignatureVerified: uploads.tusSignatureVerified, tusFirstChunkSha256: uploads.tusFirstChunkSha256 })
        .from(uploads).where(and(eq(uploads.userId, ctx.user.id), eq(uploads.uploadId, input.uploadId))).limit(1);
      if (!row) throw new TRPCError({ code: "NOT_FOUND", message: "Upload not found" });
      if (row.status === "completed") return { uploadId: input.uploadId, completed: true as const };
      if (row.status !== "reserved" || !row.tusSessionUrl || !row.tusSignatureVerified || !row.tusFirstChunkSha256) throw new TRPCError({ code: "CONFLICT", message: "Upload is not complete" });
      let progress: { offset: number; length: number };
      try { progress = await getPrivateTusProgress(row.tusSessionUrl); }
      catch { throw new TRPCError({ code: "SERVICE_UNAVAILABLE", message: "Upload completion could not be confirmed" }); }
      if (progress.length !== row.byteLength || progress.offset !== row.byteLength) throw new TRPCError({ code: "CONFLICT", message: "Upload is not complete" });
      const [updated] = await db.update(uploads).set({ status: "completed", tusSessionUrl: null })
        .where(and(eq(uploads.userId, ctx.user.id), eq(uploads.uploadId, input.uploadId), eq(uploads.status, "reserved"), eq(uploads.tusSignatureVerified, true)));
      if (updated?.affectedRows !== 1) throw new TRPCError({ code: "CONFLICT", message: "Upload completion could not be confirmed" });
      return { uploadId: input.uploadId, completed: true as const };
    }),
  }),
  projects: router({
    publish: protectedProcedure.input(publishInput).mutation(async ({ ctx, input }) => {
      privateResponse(ctx.res);
      if (input.expectedUserId !== ctx.user.id) throw new TRPCError({ code: "FORBIDDEN", message: "Account changed; start again with the current account" });
      const db = await requireDb();
      const uploadIds = [...new Set(input.clips.map(clip => clip.uploadId))];
      const candidates = uploadIds.flatMap(uploadId => Object.values(mediaExtensions).map(extension => ({ uploadId, storageKey: privateUploadKey(ctx.user.id, uploadId, extension) })));
      const fingerprint = publishFingerprint(input);
      return quotaTransaction(db, async tx => {
        // A current read also synchronizes with hide operations on this row.
        // The global quota lock is acquired first, before any consistent read.
        const [previous] = await tx.select({ id: projects.id, fingerprint: projects.publishFingerprint, visibility: projects.visibility })
          .from(projects).where(and(eq(projects.userId, ctx.user.id), eq(projects.publishKey, input.idempotencyKey))).limit(1).for("update");
        if (previous) {
          if (previous.fingerprint !== fingerprint) throw new TRPCError({ code: "CONFLICT", message: "This publish key was already used for different story content. Restore the original draft to retry; check your stories before starting a new one." });
          if (!Number.isSafeInteger(previous.id) || previous.id <= 0 || (previous.visibility !== "public" && previous.visibility !== "hidden")) throw new TRPCError({ code: "SERVICE_UNAVAILABLE", message: "Previous publication could not be confirmed" });
          // Never republish or claim that a hidden story is live.
          return previous.visibility === "hidden" ? { id: previous.id, hidden: true as const } : { id: previous.id };
        }
        if (input.challengeId != null) {
          const [challenge] = await tx.select({ id: challenges.id }).from(challenges).where(and(eq(challenges.id, input.challengeId), eq(challenges.visibility, "public"))).for("update").limit(1);
          if (!challenge) throw new TRPCError({ code: "NOT_FOUND", message: "Challenge not found" });
        }
        const owned = await tx.select({ key: uploads.storageKey }).from(uploads).where(and(eq(uploads.userId, ctx.user.id), inArray(uploads.storageKey, candidates.map(candidate => candidate.storageKey)), eq(uploads.status, "completed"), inArray(uploads.mimeType, mediaTypes)));
        const ownedKeys = new Set(owned.map(row => row.key));
        const matches = candidates.filter(candidate => ownedKeys.has(candidate.storageKey));
        const storageKeyByUploadId = new Map(matches.map(candidate => [candidate.uploadId, candidate.storageKey]));
        if (matches.length !== uploadIds.length || storageKeyByUploadId.size !== uploadIds.length) throw new TRPCError({ code: "FORBIDDEN", message: "A clip is not a completed owned video upload" });
        const keys = [...storageKeyByUploadId.values()];
        if (input.challengeId != null) {
          // All publish writers must take the singleton lock before this read.
          // Hidden entries do not block re-entry, but still count toward quotas.
          const [active] = await tx.select({ count: sql<number>`count(*)`.mapWith(Number) }).from(projects)
            .where(and(eq(projects.userId, ctx.user.id), eq(projects.challengeId, input.challengeId), eq(projects.visibility, "public")));
          if (!active || !Number.isSafeInteger(active.count) || active.count < 0) throw new TRPCError({ code: "SERVICE_UNAVAILABLE", message: "Challenge entry check unavailable" });
          if (active.count > 0) throw new TRPCError({ code: "CONFLICT", message: "Your account already has a public entry in this challenge. Hide the previous entry before entering again." });
        }
        checkCount(await countRows(tx, projects, projects.userId, ctx.user.id), QUOTAS.projects, "project");
        const [clipCounts] = await tx.select({
          total: sql<number>`count(*)`.mapWith(Number),
          account: sql<number>`coalesce(sum(case when ${projects.userId} = ${ctx.user.id} then 1 else 0 end), 0)`.mapWith(Number),
        }).from(projectClips).leftJoin(projects, eq(projectClips.projectId, projects.id));
        validateCounts(clipCounts);
        checkCount(clipCounts, QUOTAS.clips, "project clip", input.clips.length);
        // Count distinct projects, so multiple clips from one upload in one
        // project count once; hidden and legacy projects still consume capacity.
        const uses = await tx.select({ key: projectClips.storageKey, count: sql<number>`count(distinct ${projectClips.projectId})`.mapWith(Number) })
          .from(projectClips).where(inArray(projectClips.storageKey, keys)).groupBy(projectClips.storageKey);
        if (uses.some(row => !Number.isSafeInteger(row.count) || row.count < 0)) throw new TRPCError({ code: "SERVICE_UNAVAILABLE", message: "Capacity checks unavailable" });
        if (uses.some(row => row.count >= PROJECTS_PER_UPLOAD)) throw new TRPCError({ code: "TOO_MANY_REQUESTS", message: "An upload has reached its project reuse capacity" });
        const now = new Date();
        const [result] = await tx.insert(projects).values({ userId: ctx.user.id, title: input.title, description: input.description, profession: input.profession, workType: input.workType, challengeId: input.challengeId ?? null, rightsAttestedAt: now, truthfulAttestedAt: now, authenticityAttestedAt: now, publishKey: input.idempotencyKey, publishFingerprint: fingerprint });
        const newId = result.insertId;
        if (!Number.isSafeInteger(newId) || newId <= 0) throw new TRPCError({ code: "SERVICE_UNAVAILABLE", message: "Publication could not be confirmed" });
        await tx.insert(projectClips).values(input.clips.map((clip, position) => ({ stage: clip.stage, storageKey: storageKeyByUploadId.get(clip.uploadId)!, start: clip.start, end: clip.end, caption: clip.caption, projectId: newId, position })));
        return { id: newId };
      });
    }),
    list: publicProcedure.input(listInput).query(async ({ input }) => {
      if (input.challengeId) await requireChallenge(input.challengeId);
      return readProjects(input);
    }),
    get: publicProcedure.input(z.object({ id }).strict()).query(async ({ input }) => {
      const result = await readProjects({ projectId: input.id, limit: 1 });
      if (!result.items[0]) throw new TRPCError({ code: "NOT_FOUND", message: "Project not found" });
      return result.items[0];
    }),
    hide: protectedProcedure.input(z.object({ id }).strict()).mutation(async ({ ctx, input }) => {
      const db = await requireDb();
      if (PRIVATE_MEDIA_STORAGE_IMPLEMENTED) {
        const outcome = await quotaTransaction(db, async tx => {
          const [result] = await tx.update(projects).set({ visibility: "hidden" }).where(and(eq(projects.id, input.id), eq(projects.userId, ctx.user.id), eq(projects.visibility, "public")));
          if (!result?.affectedRows) throw new TRPCError({ code: "NOT_FOUND", message: "Project not found" });
          const linked = await tx.select({ storageKey: projectClips.storageKey }).from(projectClips).where(eq(projectClips.projectId, input.id));
          const keys = [...new Set(linked.map(row => row.storageKey))];
          const queued: string[] = [];
          let retainedShared = 0;
          for (const storageKey of keys) {
            const [publicUse] = await tx.select({ id: projects.id })
              .from(projectClips)
              .innerJoin(projects, eq(projects.id, projectClips.projectId))
              .where(and(eq(projectClips.storageKey, storageKey), eq(projects.visibility, "public"), ne(projects.id, input.id)))
              .limit(1);
            if (publicUse) { retainedShared++; continue; }
            if (await enqueuePrivateMediaDeletion(tx, storageKey)) queued.push(storageKey);
          }
          return { queued, retainedShared };
        });
        await processPrivateMediaDeletionQueue();
        const pending = outcome.queued.length
          ? await db.select({ storageKey: mediaDeletionQueue.storageKey }).from(mediaDeletionQueue).where(inArray(mediaDeletionQueue.storageKey, outcome.queued))
          : [];
        return { success: true as const, cleanup: { enabled: true as const, deleted: outcome.queued.length - pending.length, pending: pending.length, retainedShared: outcome.retainedShared } };
      }
      const [result] = await db.update(projects).set({ visibility: "hidden" }).where(and(eq(projects.id, input.id), eq(projects.userId, ctx.user.id), eq(projects.visibility, "public")));
      if (!result.affectedRows) throw new TRPCError({ code: "NOT_FOUND", message: "Project not found" });
      return { success: true as const, cleanup: { enabled: false as const, deleted: 0, pending: 0, retainedShared: 0 } };
    }),
  }),
  challenges: router({
    examples: publicProcedure.query(() => EXAMPLE_CHALLENGES.map(({ id, ...example }) => ({ exampleId: id, ...example }))),
    list: publicProcedure.input(z.object({
      limit: z.number().int().min(1).max(50).default(20),
      cursor: id.optional(),
      direction: z.literal("forward").optional(),
    }).strict().default({ limit: 20 })).query(async ({ input }) => {
      const db = await requireDb();
      const conditions = [eq(challenges.visibility, "public")];
      if (input.cursor) conditions.push(lt(challenges.id, input.cursor));
      const rows = await db.select({ id: challenges.id, creatorId: challenges.creatorId, title: challenges.title, profession: challenges.profession, description: challenges.description, isExample: challenges.isExample, createdAt: challenges.createdAt }).from(challenges).where(and(...conditions)).orderBy(desc(challenges.id)).limit(input.limit + 1);
      const items = rows.slice(0, input.limit);
      return { items, nextCursor: rows.length > input.limit ? items[items.length - 1]!.id : null };
    }),
    get: publicProcedure.input(z.object({ id }).strict()).query(async ({ input }) => {
      const db = await requireDb();
      const [challenge] = await db.select({
        id: challenges.id, creatorId: challenges.creatorId, title: challenges.title,
        profession: challenges.profession, description: challenges.description,
        isExample: challenges.isExample, createdAt: challenges.createdAt,
      }).from(challenges).where(and(eq(challenges.id, input.id), eq(challenges.visibility, "public"))).limit(1);
      return challenge ?? null;
    }),
    create: protectedProcedure.input(z.union([
      z.object({ exampleId: z.union([z.literal(1), z.literal(2)]) }).strict(),
      z.object({ title: z.string().trim().min(1).max(160), profession: z.string().trim().min(1).max(100), description: z.string().trim().min(1).max(3000) }).strict(),
    ])).mutation(async ({ ctx, input }) => {
      const db = await requireDb();
      const example = "exampleId" in input ? EXAMPLE_CHALLENGES.find(item => item.id === input.exampleId) : undefined;
      const values = example ? { title: example.title, profession: example.profession, description: example.description, isExample: true } : { ...(input as { title: string; profession: string; description: string }), isExample: false };
      const challengeId = await quotaTransaction(db, async tx => {
        checkCount(await countRows(tx, challenges, challenges.creatorId, ctx.user.id), QUOTAS.challenges, "challenge");
        const [result] = await tx.insert(challenges).values({ creatorId: ctx.user.id, ...values });
        return result.insertId;
      });
      return { id: challengeId };
    }),
    entries: publicProcedure.input(z.object({
      challengeId: id,
      limit: z.number().int().min(1).max(50).default(20),
      cursor: id.optional(),
      direction: z.literal("forward").optional(),
    }).strict()).query(async ({ input }) => {
      await requireChallenge(input.challengeId);
      const page = await readProjects(input);
      const ids = page.items.map(item => item.id);
      const db = await requireDb();
      const counts = ids.length ? await db.select({ projectId: challengeVotes.projectId, count: sql<number>`count(*)`.mapWith(Number) }).from(challengeVotes)
        .where(and(eq(challengeVotes.challengeId, input.challengeId), inArray(challengeVotes.projectId, ids))).groupBy(challengeVotes.projectId) : [];
      const countByProject = new Map(counts.map(row => [row.projectId, row.count]));
      return { items: page.items.map(item => ({ ...item, voteCount: countByProject.get(item.id) ?? 0 })), nextCursor: page.nextCursor };
    }),
    vote: protectedProcedure.input(z.object({ challengeId: id, projectId: id }).strict()).mutation(async ({ ctx, input }) => {
      const db = await requireDb();
      try {
        await quotaTransaction(db, async tx => {
          const [challenge] = await tx.select({ id: challenges.id }).from(challenges)
            .where(and(eq(challenges.id, input.challengeId), eq(challenges.visibility, "public"))).for("update").limit(1);
          if (!challenge) throw new TRPCError({ code: "NOT_FOUND", message: "Challenge not found" });
          const [entry] = await tx.select({ id: projects.id }).from(projects)
            .where(and(eq(projects.id, input.projectId), eq(projects.challengeId, input.challengeId), eq(projects.visibility, "public"))).limit(1);
          if (!entry) throw new TRPCError({ code: "NOT_FOUND", message: "Public challenge entry not found" });
          checkCount(await countRows(tx, challengeVotes, challengeVotes.userId, ctx.user.id), QUOTAS.votes, "vote");
          try {
            await tx.insert(challengeVotes).values({ challengeId: input.challengeId, projectId: input.projectId, userId: ctx.user.id });
          } catch (error) {
            if (isDuplicate(error)) throw new TRPCError({ code: "CONFLICT", message: "You have already voted in this challenge" });
            throw error;
          }
        });
      } catch (error) {
        if (isDuplicate(error)) throw new TRPCError({ code: "CONFLICT", message: "You have already voted in this challenge" });
        throw error;
      }
      return { success: true as const };
    }),
  }),
  reports: router({
    create: protectedProcedure.input(reportInput).mutation(async ({ ctx, input }) => {
      privateResponse(ctx.res);
      const db = await requireDb();
      const { reason, details, ...target } = input;
      await quotaTransaction(db, async tx => {
        if ("projectId" in target) {
          const [project] = await tx.select({ id: projects.id }).from(projects)
            .where(and(eq(projects.id, target.projectId), eq(projects.visibility, "public"))).for("update").limit(1);
          if (!project) throw new TRPCError({ code: "NOT_FOUND", message: "Project not found" });
        } else if ("profileUserId" in target) {
          const [profile] = await tx.select({ id: profiles.userId }).from(profiles).where(and(
            eq(profiles.userId, target.profileUserId), eq(profiles.isPublic, true), eq(profiles.moderationHidden, false),
          )).for("update").limit(1);
          if (!profile) throw new TRPCError({ code: "NOT_FOUND", message: "Public profile not found" });
        } else {
          const [challenge] = await tx.select({ id: challenges.id }).from(challenges)
            .where(and(eq(challenges.id, target.challengeId), eq(challenges.visibility, "public"))).for("update").limit(1);
          if (!challenge) throw new TRPCError({ code: "NOT_FOUND", message: "Challenge not found" });
        }
        checkCount(await countRows(tx, reports, reports.reporterId, ctx.user.id, isNull(reports.archivedAt)), QUOTAS.reports, "report");
        await tx.insert(reports).values({ ...target, reporterId: ctx.user.id, reason, details: details || null });
      });
      return { success: true as const };
    }),
  }),
});
