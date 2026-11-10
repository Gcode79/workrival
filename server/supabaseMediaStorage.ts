import { ENV } from "./_core/env";

export const PRIVATE_MEDIA_BUCKET = "workrival-private-media";
const MEDIA_KEY = /^uploads\/[1-9]\d*\/[0-9a-f-]{36}\.(?:mp4|webm|mov)$/;
const ALLOWED_TYPES = new Set(["video/mp4", "video/webm", "video/quicktime"]);
const REQUEST_TIMEOUT_MS = 30_000;

type SupabaseStorageConfig = { baseUrl: URL; serviceKey: string };

function config(): SupabaseStorageConfig {
  const url = ENV.supabaseUrl;
  const serviceKey = ENV.supabaseServiceRoleKey;
  if (!url || !serviceKey) throw new Error("Private media storage is unavailable");
  let baseUrl: URL;
  try {
    baseUrl = new URL(url);
  } catch {
    throw new Error("Private media storage is unavailable");
  }
  if (baseUrl.protocol !== "https:" || baseUrl.username || baseUrl.password || baseUrl.search || baseUrl.hash) {
    throw new Error("Private media storage is unavailable");
  }
  return { baseUrl, serviceKey };
}

function assertMediaKey(key: string): void {
  if (!MEDIA_KEY.test(key)) throw new Error("Invalid private media object key");
}

function encodedPath(key: string): string {
  assertMediaKey(key);
  return key.split("/").map(encodeURIComponent).join("/");
}

function storageEndpoint(baseUrl: URL, path: string): URL {
  const prefix = baseUrl.pathname.replace(/\/+$/, "");
  return new URL(`${prefix}/storage/v1/${path}`, baseUrl.origin);
}

function authHeaders(serviceKey: string): Record<string, string> {
  return { apikey: serviceKey, Authorization: `Bearer ${serviceKey}` };
}

async function responseError(response: Response, operation: string): Promise<never> {
  // Provider bodies may contain object names or request details. Keep them out of
  // logs and user-facing errors; status codes are enough for diagnosis.
  throw new Error(`Private media ${operation} failed (HTTP ${response.status})`);
}

export async function uploadPrivateVideo(key: string, bytes: Buffer, mimeType: string): Promise<void> {
  assertMediaKey(key);
  if (!ALLOWED_TYPES.has(mimeType)) throw new Error("Unsupported private media type");
  const { baseUrl, serviceKey } = config();
  const url = storageEndpoint(baseUrl, `object/${PRIVATE_MEDIA_BUCKET}/${encodedPath(key)}`);
  const body = new Uint8Array(bytes.byteLength);
  body.set(bytes);
  const response = await fetch(url, {
    method: "POST",
    headers: { ...authHeaders(serviceKey), "Content-Type": mimeType, "Cache-Control": "max-age=0" },
    body,
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!response.ok) await responseError(response, "upload");
}

export async function createPrivateVideoSignedUrl(key: string, expiresInSeconds = 60): Promise<string> {
  assertMediaKey(key);
  if (!Number.isInteger(expiresInSeconds) || expiresInSeconds < 30 || expiresInSeconds > 300) {
    throw new Error("Invalid private media link lifetime");
  }
  const { baseUrl, serviceKey } = config();
  const url = storageEndpoint(baseUrl, `object/sign/${PRIVATE_MEDIA_BUCKET}/${encodedPath(key)}`);
  const response = await fetch(url, {
    method: "POST",
    headers: { ...authHeaders(serviceKey), "Content-Type": "application/json" },
    body: JSON.stringify({ expiresIn: expiresInSeconds }),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!response.ok) await responseError(response, "signing");
  const data = await response.json() as { signedURL?: unknown; signedUrl?: unknown };
  const signed = typeof data.signedURL === "string" ? data.signedURL : data.signedUrl;
  if (typeof signed !== "string" || !signed) throw new Error("Private media signing response was invalid");
  const storagePrefix = `${baseUrl.pathname.replace(/\/+$/, "")}/storage/v1`;
  let signedUrl: URL;
  try {
    if (/^https:\/\//i.test(signed)) signedUrl = new URL(signed);
    else if (signed.startsWith("/storage/v1/")) signedUrl = new URL(`${baseUrl.pathname.replace(/\/+$/, "")}${signed}`, baseUrl.origin);
    else if (signed.startsWith("/object/")) signedUrl = new URL(`${storagePrefix}${signed}`, baseUrl.origin);
    else throw new Error("Invalid signed URL path");
  } catch {
    throw new Error("Private media signing response was invalid");
  }
  const expectedPath = `${storagePrefix}/object/sign/${PRIVATE_MEDIA_BUCKET}/${encodedPath(key)}`;
  if (signedUrl.origin !== baseUrl.origin || signedUrl.pathname !== expectedPath || !signedUrl.searchParams.has("token")) {
    throw new Error("Private media signing response was invalid");
  }
  return signedUrl.toString();
}

export async function deletePrivateVideo(key: string): Promise<void> {
  assertMediaKey(key);
  const { baseUrl, serviceKey } = config();
  const url = storageEndpoint(baseUrl, `object/${PRIVATE_MEDIA_BUCKET}`);
  const response = await fetch(url, {
    method: "DELETE",
    headers: { ...authHeaders(serviceKey), "Content-Type": "application/json" },
    body: JSON.stringify({ prefixes: [key] }),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!response.ok) await responseError(response, "deletion");
}
