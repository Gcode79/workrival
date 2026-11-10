import express, { type Request, type RequestHandler, type Response } from "express";
import { TRPC_ERROR_CODES_BY_KEY, type TRPC_ERROR_CODE_KEY } from "@trpc/server/rpc";
import { sdk } from "./sdk";
import { PRIVATE_MEDIA_STORAGE_IMPLEMENTED } from "@shared/uploadPaths";

// Keep these in sync with networkRouter's decoded file limits. The allowance
// covers the superjson envelope and a filename.
const normalBodyBytes = 256 * 1024;
const base64Bytes = (bytes: number) => Math.ceil(bytes / 3) * 4;
export const TRPC_NORMAL_BODY_LIMIT = normalBodyBytes;
export const TRPC_MEDIA_BODY_LIMIT = base64Bytes(6 * 1024 * 1024) + normalBodyBytes;
export const TRPC_RESUME_BODY_LIMIT = base64Bytes(2 * 1024 * 1024) + normalBodyBytes;

const largeProcedures = new Map<string, number>([
  ["network.clips.upload", TRPC_MEDIA_BODY_LIMIT],
  ["network.profile.uploadResume", TRPC_RESUME_BODY_LIMIT],
]);
const unbatchableProcedures = new Set([
  "network.clips.upload", "network.clips.reserve", "network.clips.resume", "network.clips.complete",
  "network.projects.publish", "network.profile.uploadResume",
]);
const privateMediaWrites = new Set([
  "network.clips.upload", "network.clips.reserve", "network.clips.resume", "network.clips.complete", "network.projects.publish",
]);
const ordinaryJson = express.json({ limit: TRPC_NORMAL_BODY_LIMIT, inflate: false });
const mediaJson = express.json({ limit: TRPC_MEDIA_BODY_LIMIT, inflate: false });
const resumeJson = express.json({ limit: TRPC_RESUME_BODY_LIMIT, inflate: false });

function failure(res: Response, status: number, code: TRPC_ERROR_CODE_KEY, message: string) {
  // Same superjson error envelope used by the app's tRPC transformer. A single
  // request-level error is expanded to all operations by httpBatchLink.
  res.setHeader("Cache-Control", "private, no-store");
  res.status(status).json({ error: { json: { message, code: TRPC_ERROR_CODES_BY_KEY[code], data: { code, httpStatus: status } } } });
}

function getRoute(req: Request): { paths: string[]; batch: boolean } {
  // Match the installed Express adapter: take the last *raw* path segment,
  // decode it once, then split commas only when the first batch value is 1.
  // In particular, query input, encoded commas, and encoded path delimiters
  // must not accidentally grant the larger parser to unrelated procedures.
  const rawPath = req.path.slice(req.path.lastIndexOf("/") + 1);
  const path = decodeURIComponent(rawPath);
  const url = new URL(req.url, "http://localhost");
  const batchValues = url.searchParams.getAll("batch");
  if (batchValues.length > 1) throw new Error("Ambiguous batch parameter");
  const batch = batchValues[0] === "1";
  return { paths: batch ? path.split(",") : [path], batch };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function validUploadBatch(body: unknown): boolean {
  // A normal httpBatchLink single-operation request has exactly index 0.
  return isRecord(body) && Object.keys(body).length === 1 &&
    Object.hasOwn(body, "0") && isRecord(body["0"]) && Object.hasOwn(body["0"], "json");
}

/**
 * Mount on /api/trpc AFTER trpcRequestSecurity and BEFORE the adapter, with no
 * earlier body parser. Only POST is parsed here; health, OAuth, SEO and GET tRPC
 * are untouched. The SDK enforces cookie-first auth, Preview Bearer fallback,
 * JWT validity, and revocation; no client-supplied user ID is trusted. Context
 * authenticates again after parsing, preserving its existing revocation check.
 * Ordinary batches and single-upload batches work; combining an upload with
 * any other operation is rejected, since tRPC writes are not atomic. Clients
 * that concurrently batch such writes must retry them separately.
 *
 * This bounds parsed bytes per request, not request rate, concurrency, or total
 * bandwidth. An authenticated or compromised account can repeatedly send large
 * requests; slow clients and authentication work also consume resources. There
 * is no shared/multi-instance quota or Redis. Use independently configured edge
 * limits/timeouts and, where needed, shared rate/concurrency controls; neither
 * this middleware nor per-process limits alone provide full abuse protection.
 */
export function createTrpcBodyLimits(privateMediaReady = PRIVATE_MEDIA_STORAGE_IMPLEMENTED): RequestHandler {
  return (req, res, next) => {
  if (req.method !== "POST") return next();

  let route: ReturnType<typeof getRoute>;
  try {
    route = getRoute(req);
  } catch {
    res.setHeader("Connection", "close");
    failure(res, 400, "BAD_REQUEST", "Invalid tRPC request path or batch parameter");
    return;
  }
  const indexes = route.paths.flatMap((path, index) => unbatchableProcedures.has(path) ? [index] : []);
  if (!privateMediaReady && route.paths.some(path => privateMediaWrites.has(path))) {
    res.setHeader("Connection", "close");
    failure(res, 503, "SERVICE_UNAVAILABLE", "Video publishing is paused until private media storage is ready");
    return;
  }
  if (indexes.length && route.paths.length !== 1) {
    res.setHeader("Connection", "close");
    failure(res, 400, "BAD_REQUEST", "Uploads must be sent in a separate request");
    return;
  }

  const parse = (parser: RequestHandler, largeIndex?: number) => {
    parser(req, res, error => {
      if (error) {
        const type = (error as { type?: string }).type;
        if (type === "entity.too.large") failure(res, 413, "PAYLOAD_TOO_LARGE", "Request body is too large");
        else if (type === "encoding.unsupported" || type === "charset.unsupported") failure(res, 415, "UNSUPPORTED_MEDIA_TYPE", "Unsupported request encoding");
        else failure(res, 400, "BAD_REQUEST", "Invalid request body");
        return;
      }
      if (largeIndex !== undefined && route.batch && !validUploadBatch(req.body))
        return failure(res, 400, "BAD_REQUEST", "Invalid upload batch");
      next();
    });
  };

  if (!indexes.length) return parse(ordinaryJson);
  const bodyLimit = largeProcedures.get(route.paths[indexes[0]!]!);
  if (bodyLimit === undefined) return parse(ordinaryJson);
  // Do not read, buffer, or parse the body before the full existing auth check.
  // Close on early denial rather than keep a connection with an unread body.
  void sdk.authenticateRequest(req).then(user => {
    if (!user) throw new Error("Unauthenticated");
    parse(bodyLimit === TRPC_MEDIA_BODY_LIMIT ? mediaJson : resumeJson, indexes[0]);
  }).catch(() => {
    if (res.headersSent) return;
    res.setHeader("Connection", "close");
    failure(res, 401, "UNAUTHORIZED", "Authentication required");
  });
  };
}

export const trpcBodyLimits = createTrpcBodyLimits();
