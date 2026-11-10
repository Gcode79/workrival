import type { Express, Request, Response } from "express";
import { and, eq, isNull } from "drizzle-orm";
import { createHash } from "node:crypto";
import { uploads } from "../../drizzle/schema";
import { getDb } from "../db";
import { sdk } from "./sdk";
import { PRIVATE_MEDIA_STORAGE_IMPLEMENTED } from "@shared/uploadPaths";
import { matchesMediaSignature } from "../mediaValidation";
import {
  createPrivateTusSession,
  getPrivateTusProgress,
  MAX_TUS_FILE_BYTES,
  patchPrivateTusSession,
  SUPABASE_TUS_CHUNK_BYTES,
} from "../supabaseTus";

const TUS_VERSION = "1.0.0";
const UPLOAD_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MAX_METADATA_BYTES = 1024;
const PATCH_TIMEOUT_MS = 2 * 60_000;

type TusUser = { id: number };
type TusRouteDependencies = {
  mediaReady?: () => boolean;
  authenticate?: (req: Parameters<typeof sdk.authenticateRequest>[0]) => Promise<TusUser>;
  database?: typeof getDb;
  createSession?: typeof createPrivateTusSession;
  progress?: typeof getPrivateTusProgress;
  patch?: typeof patchPrivateTusSession;
};

type UploadRow = {
  userId: number;
  uploadId: string | null;
  storageKey: string;
  mimeType: "video/mp4" | "video/webm" | "video/quicktime";
  byteLength: number;
  status: "reserved" | "completed" | "deleting" | "deleted";
  tusSessionUrl: string | null;
  tusSignatureVerified: boolean;
  tusFirstChunkSha256: string | null;
};

function privateHeaders(res: Response) {
  res.setHeader("Cache-Control", "private, no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Tus-Resumable", TUS_VERSION);
}

function fail(req: Request, res: Response, status: number, message: string) {
  privateHeaders(res);
  if ((req.method === "POST" || req.method === "PATCH") && !req.complete) {
    res.setHeader("Connection", "close");
    res.once("finish", () => req.destroy());
  }
  res.status(status).json({ error: message });
}

function sameOriginFetch(req: Request): boolean {
  const site = req.headers["sec-fetch-site"];
  return site === undefined || site === "same-origin";
}

function requiredHeader(req: Request, name: string): string | null {
  const value = req.headers[name.toLowerCase()];
  return typeof value === "string" && value.length <= 4096 ? value : null;
}

function headerNumber(req: Request, name: string): number | null {
  const raw = requiredHeader(req, name);
  if (raw === null || !/^(0|[1-9]\d*)$/.test(raw)) return null;
  const value = Number(raw);
  return Number.isSafeInteger(value) ? value : null;
}

function parseUploadIdMetadata(raw: string | null): string | null {
  if (!raw || Buffer.byteLength(raw, "utf8") > MAX_METADATA_BYTES) return null;
  let found: string | null = null;
  for (const field of raw.split(",")) {
    const match = /^([A-Za-z][A-Za-z0-9_-]*) ([A-Za-z0-9+/]+={0,2})$/.exec(field.trim());
    if (!match || match[1] !== "uploadId" || found !== null) return null;
    let decoded: string;
    try { decoded = Buffer.from(match[2]!, "base64").toString("utf8"); } catch { return null; }
    if (Buffer.from(decoded, "utf8").toString("base64") !== match[2]) return null;
    found = decoded;
  }
  return found && UPLOAD_ID_PATTERN.test(found) ? found : null;
}

function uploadIdFromPath(req: Request): string | null {
  const raw = req.params.uploadId;
  return typeof raw === "string" && UPLOAD_ID_PATTERN.test(raw) ? raw : null;
}

async function authenticate(req: Request, res: Response, deps: TusRouteDependencies): Promise<TusUser | null> {
  try {
    const user = await (deps.authenticate ?? sdk.authenticateRequest)(req);
    if (!Number.isSafeInteger(user.id) || user.id <= 0) throw new Error("unauthorized");
    return user;
  } catch {
    fail(req, res, 401, "Authentication required");
    return null;
  }
}

async function findUpload(db: { select: (...args: any[]) => any }, userId: number, uploadId: string) {
  const [row] = await db.select({
    userId: uploads.userId,
    uploadId: uploads.uploadId,
    storageKey: uploads.storageKey,
    mimeType: uploads.mimeType,
    byteLength: uploads.byteLength,
    status: uploads.status,
    tusSessionUrl: uploads.tusSessionUrl,
    tusSignatureVerified: uploads.tusSignatureVerified,
    tusFirstChunkSha256: uploads.tusFirstChunkSha256,
  }).from(uploads).where(and(eq(uploads.userId, userId), eq(uploads.uploadId, uploadId))).limit(1);
  return row as UploadRow | undefined;
}

async function readChunk(req: Request): Promise<Buffer | null> {
  req.setTimeout(PATCH_TIMEOUT_MS, () => req.destroy());
  const declared = req.headers["content-length"];
  if (declared !== undefined && (typeof declared !== "string" || !/^(0|[1-9]\d*)$/.test(declared) || Number(declared) > SUPABASE_TUS_CHUNK_BYTES)) return null;
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const part of req) {
    const chunk = Buffer.isBuffer(part) ? part : Buffer.from(part);
    size += chunk.byteLength;
    if (size > SUPABASE_TUS_CHUNK_BYTES) {
      req.pause();
      return null;
    }
    chunks.push(chunk);
  }
  return size > 0 ? Buffer.concat(chunks, size) : null;
}

export function registerTusRoutes(app: Express, deps: TusRouteDependencies = {}) {
  const isReady = deps.mediaReady ?? (() => PRIVATE_MEDIA_STORAGE_IMPLEMENTED);
  const database = deps.database ?? getDb;
  const createSession = deps.createSession ?? createPrivateTusSession;
  const getProgress = deps.progress ?? getPrivateTusProgress;
  const patch = deps.patch ?? patchPrivateTusSession;

  app.post("/api/network/uploads", async (req, res) => {
    privateHeaders(res);
    if (!isReady()) return fail(req, res, 503, "Video uploads are paused until private media storage is ready");
    if (!sameOriginFetch(req)) return fail(req, res, 403, "Cross-site resumable uploads are not allowed");
    if (requiredHeader(req, "tus-resumable") !== TUS_VERSION) return fail(req, res, 412, "Unsupported resumable upload version");
    if ((req.headers["content-length"] !== undefined && req.headers["content-length"] !== "0") || req.headers["transfer-encoding"] !== undefined) {
      return fail(req, res, 400, "Resumable upload creation must not include a body");
    }
    const uploadId = parseUploadIdMetadata(requiredHeader(req, "upload-metadata"));
    const byteLength = headerNumber(req, "upload-length");
    if (!uploadId || byteLength === null || byteLength <= SUPABASE_TUS_CHUNK_BYTES || byteLength > MAX_TUS_FILE_BYTES) {
      return fail(req, res, 400, "Invalid resumable upload metadata");
    }
    const user = await authenticate(req, res, deps);
    if (!user) return;
    const db = await database();
    if (!db) return fail(req, res, 503, "Private media storage is unavailable");

    try {
      await db.transaction(async tx => {
        const row = await findUpload(tx, user.id, uploadId);
        if (!row || row.status !== "reserved" || row.byteLength !== byteLength) throw new Error("upload_unavailable");
        if (row.tusSessionUrl) return;
        // Lock the empty reservation across provider session creation so a lost
        // POST response can safely be retried without creating another session.
        const locked = await tx.select({ uploadId: uploads.uploadId })
          .from(uploads).where(and(eq(uploads.userId, user.id), eq(uploads.uploadId, uploadId), isNull(uploads.tusSessionUrl))).for("update").limit(1);
        if (!locked.length) {
          const refreshed = await findUpload(tx, user.id, uploadId);
          if (refreshed?.status === "reserved" && refreshed.byteLength === byteLength && refreshed.tusSessionUrl) return;
          throw new Error("upload_unavailable");
        }
        const sessionUrl = await createSession(row.storageKey, row.mimeType, row.byteLength);
        const [updated] = await tx.update(uploads).set({ tusSessionUrl: sessionUrl, tusSignatureVerified: false, tusFirstChunkSha256: null })
          .where(and(eq(uploads.userId, user.id), eq(uploads.uploadId, uploadId), eq(uploads.status, "reserved"), isNull(uploads.tusSessionUrl)));
        if (updated?.affectedRows !== 1) throw new Error("upload_unavailable");
      });
      // The provider session URL is never returned; the browser sees only its
      // authenticated opaque-ID resource on this same origin.
      res.status(201).setHeader("Upload-Offset", "0");
      res.setHeader("Location", `/api/network/uploads/${encodeURIComponent(uploadId)}`);
      res.end();
    } catch {
      fail(req, res, 409, "Resumable upload is unavailable");
    }
  });

  app.head("/api/network/uploads/:uploadId", async (req, res) => {
    privateHeaders(res);
    if (!isReady()) return fail(req, res, 503, "Video uploads are paused until private media storage is ready");
    if (requiredHeader(req, "tus-resumable") !== TUS_VERSION) return fail(req, res, 412, "Unsupported resumable upload version");
    const uploadId = uploadIdFromPath(req);
    if (!uploadId) return fail(req, res, 404, "Resumable upload not found");
    const user = await authenticate(req, res, deps);
    if (!user) return;
    const db = await database();
    if (!db) return fail(req, res, 503, "Private media storage is unavailable");
    try {
      const row = await findUpload(db, user.id, uploadId);
      if (!row || row.status !== "reserved" || !row.tusSessionUrl) return fail(req, res, 404, "Resumable upload not found");
      const progress = await getProgress(row.tusSessionUrl);
      if (progress.length !== row.byteLength || progress.offset > row.byteLength || (progress.offset > 0 && (!row.tusSignatureVerified || !row.tusFirstChunkSha256))) {
        return fail(req, res, 502, "Resumable upload status is unavailable");
      }
      res.status(200).setHeader("Upload-Length", String(row.byteLength));
      res.setHeader("Upload-Offset", String(progress.offset));
      res.end();
    } catch {
      fail(req, res, 503, "Resumable upload status is unavailable");
    }
  });

  app.patch("/api/network/uploads/:uploadId", async (req, res) => {
    privateHeaders(res);
    if (!isReady()) return fail(req, res, 503, "Video uploads are paused until private media storage is ready");
    if (!sameOriginFetch(req)) return fail(req, res, 403, "Cross-site resumable uploads are not allowed");
    if (requiredHeader(req, "tus-resumable") !== TUS_VERSION) return fail(req, res, 412, "Unsupported resumable upload version");
    if (requiredHeader(req, "content-type")?.split(";", 1)[0]?.trim().toLowerCase() !== "application/offset+octet-stream") return fail(req, res, 415, "Unsupported resumable upload content type");
    const uploadId = uploadIdFromPath(req);
    const offset = headerNumber(req, "upload-offset");
    if (!uploadId || offset === null) return fail(req, res, 400, "Invalid resumable upload request");
    const user = await authenticate(req, res, deps);
    if (!user) return;
    const db = await database();
    if (!db) return fail(req, res, 503, "Private media storage is unavailable");

    try {
      const row = await findUpload(db, user.id, uploadId);
      if (!row || row.status !== "reserved" || !row.tusSessionUrl) return fail(req, res, 404, "Resumable upload not found");
      if (offset > row.byteLength) return fail(req, res, 400, "Invalid resumable upload offset");
      const bytes = await readChunk(req);
      if (!bytes) return fail(req, res, 413, "Resumable upload chunk is too large or empty");
      const current = await getProgress(row.tusSessionUrl);
      if (current.length !== row.byteLength || current.offset > row.byteLength) return fail(req, res, 502, "Resumable upload status is unavailable");
      if (offset !== current.offset) {
        res.status(409).setHeader("Upload-Offset", String(current.offset));
        return res.end();
      }
      if (current.offset > 0 && (!row.tusSignatureVerified || !row.tusFirstChunkSha256)) return fail(req, res, 409, "Resumable upload verification is incomplete");
      const remaining = row.byteLength - current.offset;
      const expectedChunk = Math.min(SUPABASE_TUS_CHUNK_BYTES, remaining);
      if (remaining <= 0) return fail(req, res, 409, "Resumable upload is already complete");
      if (bytes.byteLength !== expectedChunk) return fail(req, res, 400, "Resumable upload chunks must use fixed 6 MiB offsets");

      if (current.offset === 0) {
        if (!matchesMediaSignature(bytes, row.mimeType)) return fail(req, res, 415, "File content does not match the declared media type");
        const firstChunkHash = createHash("sha256").update(bytes).digest("hex");
        if (row.tusFirstChunkSha256 && row.tusFirstChunkSha256 !== firstChunkHash) return fail(req, res, 409, "A different first chunk was already reserved");
        if (!row.tusSignatureVerified || !row.tusFirstChunkSha256) {
          // Persist the exact validated bytes before the remote PATCH. If the
          // provider accepts a chunk but its response is lost, a retry can only
          // replay these same bytes at offset zero.
          const [updated] = await db.update(uploads).set({ tusSignatureVerified: true, tusFirstChunkSha256: firstChunkHash })
            .where(and(eq(uploads.userId, user.id), eq(uploads.uploadId, uploadId), eq(uploads.status, "reserved"), eq(uploads.tusSessionUrl, row.tusSessionUrl), eq(uploads.tusSignatureVerified, false), isNull(uploads.tusFirstChunkSha256)));
          if (updated?.affectedRows !== 1) {
            const refreshed = await findUpload(db, user.id, uploadId);
            if (!refreshed || !refreshed.tusSignatureVerified || refreshed.tusFirstChunkSha256 !== firstChunkHash) return fail(req, res, 409, "Resumable upload verification is incomplete");
          }
        }
      }

      const result = await patch(row.tusSessionUrl, current.offset, bytes);
      if (result.status === 409) {
        const currentOffset = result.offset ?? (await getProgress(row.tusSessionUrl)).offset;
        res.status(409).setHeader("Upload-Offset", String(currentOffset));
        return res.end();
      }
      res.status(204).setHeader("Upload-Offset", String(result.offset));
      res.end();
    } catch {
      fail(req, res, 503, "Resumable upload could not be completed");
    }
  });
}
