import { ENV } from "./_core/env";
import { PRIVATE_MEDIA_BUCKET } from "./supabaseMediaStorage";

export const SUPABASE_TUS_CHUNK_BYTES = 6 * 1024 * 1024;
export const MAX_TUS_FILE_BYTES = 20 * 1024 * 1024;
const MIN_TUS_FILE_BYTES = SUPABASE_TUS_CHUNK_BYTES + 1;
const KEY_PATTERN = /^uploads\/[1-9]\d*\/[0-9a-f-]{36}\.(?:mp4|webm|mov)$/;
const MEDIA_TYPES = new Set(["video/mp4", "video/webm", "video/quicktime"]);
const TUS_VERSION = "1.0.0";
const STORAGE_TIMEOUT_MS = 5 * 60_000;

type StorageCredentials = { projectRef: string; serviceKey: string };

function credentials(): StorageCredentials {
  const rawUrl = ENV.supabaseUrl;
  const serviceKey = ENV.supabaseServiceRoleKey;
  if (!rawUrl || !serviceKey) throw new Error("Private media storage is unavailable");
  let url: URL;
  try { url = new URL(rawUrl); } catch { throw new Error("Private media storage is unavailable"); }
  const match = /^([a-z0-9][a-z0-9-]*)\.supabase\.co$/i.exec(url.hostname);
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash || !match) {
    throw new Error("Private media storage is unavailable");
  }
  return { projectRef: match[1]!, serviceKey };
}

function tusEndpoint(projectRef: string): URL {
  return new URL(`https://${projectRef}.storage.supabase.co/storage/v1/upload/resumable`);
}

function authHeaders(serviceKey: string): Record<string, string> {
  return { apikey: serviceKey, Authorization: `Bearer ${serviceKey}`, "Tus-Resumable": TUS_VERSION };
}

function assertUpload(key: string, mimeType: string, byteLength: number): void {
  if (!KEY_PATTERN.test(key)) throw new Error("Invalid private media object key");
  if (!MEDIA_TYPES.has(mimeType)) throw new Error("Unsupported private media type");
  if (!Number.isSafeInteger(byteLength) || byteLength < MIN_TUS_FILE_BYTES || byteLength > MAX_TUS_FILE_BYTES) {
    throw new Error("Invalid resumable media length");
  }
}

function safeSessionUrl(raw: string, projectRef: string): URL {
  let url: URL;
  try { url = new URL(raw, tusEndpoint(projectRef)); } catch { throw new Error("Private media session response was invalid"); }
  const prefix = "/storage/v1/upload/resumable/";
  const suffix = url.pathname.startsWith(prefix) ? url.pathname.slice(prefix.length) : "";
  if (url.protocol !== "https:" || url.origin !== `https://${projectRef}.storage.supabase.co` ||
    url.username || url.password || url.search || url.hash || !suffix || suffix.length > 512 ||
    !/^[A-Za-z0-9._-]+$/.test(suffix) || suffix === "." || suffix === "..") {
    throw new Error("Private media session response was invalid");
  }
  return url;
}

function base64(value: string): string { return Buffer.from(value, "utf8").toString("base64"); }
function numericHeader(value: string | null): number | null {
  if (value === null || !/^(0|[1-9]\d*)$/.test(value)) return null;
  const number = Number(value);
  return Number.isSafeInteger(number) ? number : null;
}

async function providerError(response: Response, operation: string): Promise<never> {
  await response.body?.cancel();
  throw new Error(`Private media resumable ${operation} failed (HTTP ${response.status})`);
}

export async function createPrivateTusSession(key: string, mimeType: string, byteLength: number): Promise<string> {
  assertUpload(key, mimeType, byteLength);
  const { projectRef, serviceKey } = credentials();
  const metadata = [
    ["bucketName", PRIVATE_MEDIA_BUCKET],
    ["objectName", key],
    ["contentType", mimeType],
    ["cacheControl", "0"],
  ].map(([name, value]) => `${name} ${base64(value!)}`).join(",");
  const response = await fetch(tusEndpoint(projectRef), {
    method: "POST",
    headers: {
      ...authHeaders(serviceKey),
      "Upload-Length": String(byteLength),
      "Upload-Metadata": metadata,
      "x-upsert": "false",
    },
    signal: AbortSignal.timeout(STORAGE_TIMEOUT_MS),
  });
  if (response.status !== 201) await providerError(response, "session creation");
  const location = response.headers.get("location");
  await response.body?.cancel();
  if (!location) throw new Error("Private media session response was invalid");
  return safeSessionUrl(location, projectRef).toString();
}

function validateSession(rawUrl: string): { url: URL; serviceKey: string } {
  const { projectRef, serviceKey } = credentials();
  return { url: safeSessionUrl(rawUrl, projectRef), serviceKey };
}

export async function getPrivateTusProgress(sessionUrl: string): Promise<{ offset: number; length: number }> {
  const { url, serviceKey } = validateSession(sessionUrl);
  const response = await fetch(url, {
    method: "HEAD",
    headers: authHeaders(serviceKey),
    signal: AbortSignal.timeout(STORAGE_TIMEOUT_MS),
  });
  if (response.status !== 200) await providerError(response, "status check");
  const offset = numericHeader(response.headers.get("upload-offset"));
  const length = numericHeader(response.headers.get("upload-length"));
  await response.body?.cancel();
  if (offset === null || length === null || offset > length || length > MAX_TUS_FILE_BYTES) {
    throw new Error("Private media session status was invalid");
  }
  return { offset, length };
}

export async function patchPrivateTusSession(sessionUrl: string, offset: number, bytes: Uint8Array): Promise<{ status: 204 | 409; offset: number | null }> {
  const { url, serviceKey } = validateSession(sessionUrl);
  if (!Number.isSafeInteger(offset) || offset < 0 || !bytes.byteLength || bytes.byteLength > SUPABASE_TUS_CHUNK_BYTES || offset + bytes.byteLength > MAX_TUS_FILE_BYTES) {
    throw new Error("Invalid resumable media chunk");
  }
  const body = new Uint8Array(bytes.byteLength);
  body.set(bytes);
  const response = await fetch(url, {
    method: "PATCH",
    headers: {
      ...authHeaders(serviceKey),
      "Content-Type": "application/offset+octet-stream",
      "Upload-Offset": String(offset),
    },
    body,
    signal: AbortSignal.timeout(STORAGE_TIMEOUT_MS),
  });
  if (response.status !== 204 && response.status !== 409) await providerError(response, "chunk upload");
  const nextOffset = numericHeader(response.headers.get("upload-offset"));
  await response.body?.cancel();
  if (response.status === 204 && nextOffset !== offset + bytes.byteLength) {
    throw new Error("Private media session offset was invalid");
  }
  return { status: response.status as 204 | 409, offset: nextOffset };
}
