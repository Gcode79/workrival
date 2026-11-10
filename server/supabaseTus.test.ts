import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPrivateTusSession, getPrivateTusProgress, patchPrivateTusSession, SUPABASE_TUS_CHUNK_BYTES } from "./supabaseTus";

const objectKey = "uploads/7/123e4567-e89b-42d3-a456-426614174000.mp4";
const endpoint = "https://project-ref.storage.supabase.co/storage/v1/upload/resumable";
const sessionUrl = `${endpoint}/session-123`;
const serverKey = "server-only-test-key";

beforeEach(() => {
  vi.stubEnv("SUPABASE_URL", "https://project-ref.supabase.co");
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", serverKey);
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

function requestHeaders(init: RequestInit) { return new Headers(init.headers); }

describe("Supabase TUS adapter", () => {
  it("creates a non-overwriting session on the direct storage hostname with server-only metadata", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 201, headers: { Location: sessionUrl } }));
    vi.stubGlobal("fetch", fetchMock);
    await expect(createPrivateTusSession(objectKey, "video/mp4", 7 * 1024 * 1024)).resolves.toBe(sessionUrl);
    const [url, init] = fetchMock.mock.calls[0] as [URL, RequestInit];
    expect(url.toString()).toBe(endpoint);
    expect(init.method).toBe("POST");
    const headers = requestHeaders(init);
    expect(headers.get("authorization")).toBe(`Bearer ${serverKey}`);
    expect(headers.get("apikey")).toBe(serverKey);
    expect(headers.get("tus-resumable")).toBe("1.0.0");
    expect(headers.get("upload-length")).toBe(String(7 * 1024 * 1024));
    expect(headers.get("x-upsert")).toBe("false");
    const metadata = Object.fromEntries((headers.get("upload-metadata") ?? "").split(",").map(item => {
      const [name, encoded] = item.split(" ");
      return [name!, Buffer.from(encoded!, "base64").toString("utf8")];
    }));
    expect(metadata).toEqual({ bucketName: "workrival-private-media", objectName: objectKey, contentType: "video/mp4", cacheControl: "0" });
  });

  it("uses exactly Supabase's 6 MiB fixed chunk limit and verifies the provider's next offset", async () => {
    expect(SUPABASE_TUS_CHUNK_BYTES).toBe(6 * 1024 * 1024);
    const chunk = new Uint8Array(32).fill(7);
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 204, headers: { "Upload-Offset": String(chunk.length) } }));
    vi.stubGlobal("fetch", fetchMock);
    await expect(patchPrivateTusSession(sessionUrl, 0, chunk)).resolves.toEqual({ status: 204, offset: chunk.length });
    const [, init] = fetchMock.mock.calls[0] as [URL, RequestInit];
    const headers = requestHeaders(init);
    expect(init.method).toBe("PATCH");
    expect(headers.get("upload-offset")).toBe("0");
    expect(headers.get("content-type")).toBe("application/offset+octet-stream");
    expect(headers.get("authorization")).toBe(`Bearer ${serverKey}`);
    expect(Buffer.from(init.body as Uint8Array)).toEqual(Buffer.from(chunk));
  });

  it("reads progress and rejects inconsistent or oversized provider offsets", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(null, { status: 200, headers: { "Upload-Offset": "6", "Upload-Length": "7" } }))
      .mockResolvedValueOnce(new Response(null, { status: 200, headers: { "Upload-Offset": "8", "Upload-Length": "7" } }));
    vi.stubGlobal("fetch", fetchMock);
    await expect(getPrivateTusProgress(sessionUrl)).resolves.toEqual({ offset: 6, length: 7 });
    await expect(getPrivateTusProgress(sessionUrl)).rejects.toThrow("Private media session status was invalid");
  });

  it("rejects unsafe keys, small/oversized lengths, external session URLs, and provider errors without echoing bodies", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    await expect(createPrivateTusSession("uploads/7/../../x.mp4", "video/mp4", 7 * 1024 * 1024)).rejects.toThrow("Invalid private media object key");
    await expect(createPrivateTusSession(objectKey, "video/mp4", 6 * 1024 * 1024)).rejects.toThrow("Invalid resumable media length");
    await expect(createPrivateTusSession(objectKey, "video/mp4", 21 * 1024 * 1024)).rejects.toThrow("Invalid resumable media length");
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 201, headers: { Location: "https://attacker.invalid/storage/v1/upload/resumable/session" } }));
    await expect(createPrivateTusSession(objectKey, "video/mp4", 7 * 1024 * 1024)).rejects.toThrow("Private media session response was invalid");
    fetchMock.mockResolvedValueOnce(new Response("sensitive upload key and service token", { status: 500 }));
    await expect(createPrivateTusSession(objectKey, "video/mp4", 7 * 1024 * 1024)).rejects.toThrow("Private media resumable session creation failed (HTTP 500)");
  });

  it("rejects offset conflicts without claiming progress", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 409, headers: { "Upload-Offset": "3" } }));
    vi.stubGlobal("fetch", fetchMock);
    await expect(patchPrivateTusSession(sessionUrl, 0, new Uint8Array([1, 2, 3]))).resolves.toEqual({ status: 409, offset: 3 });
  });
});
