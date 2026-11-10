import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPrivateVideoSignedUrl, deletePrivateVideo, uploadPrivateVideo } from "./supabaseMediaStorage";

const objectKey = "uploads/7/123e4567-e89b-12d3-a456-426614174000.mp4";
const configuredUrl = "https://project-ref.supabase.co";
const serviceKey = "test-server-secret-never-print";

beforeEach(() => {
  vi.stubEnv("SUPABASE_URL", configuredUrl);
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", serviceKey);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("private Supabase media storage adapter", () => {
  it("uploads bytes to the private bucket without overwrite and with server-only auth", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const bytes = Buffer.from("video-fixture");
    await uploadPrivateVideo(objectKey, bytes, "video/mp4");
    const [url, request] = fetchMock.mock.calls[0] as [URL, RequestInit];
    expect(url.toString()).toBe(`https://project-ref.supabase.co/storage/v1/object/workrival-private-media/${objectKey}`);
    expect(request.method).toBe("POST");
    expect(new Headers(request.headers).get("apikey")).toBe(serviceKey);
    expect(new Headers(request.headers).get("authorization")).toBe(`Bearer ${serviceKey}`);
    expect(new Headers(request.headers).get("content-type")).toBe("video/mp4");
    expect(new Headers(request.headers).has("x-upsert")).toBe(false);
    expect(Buffer.from(request.body as Uint8Array)).toEqual(bytes);
  });

  it("accepts only an in-project, short-lived signed URL response", async () => {
    const fetchMock = vi.fn().mockResolvedValue(Response.json({ signedURL: `/object/sign/workrival-private-media/${objectKey}?token=ephemeral` }));
    vi.stubGlobal("fetch", fetchMock);
    await expect(createPrivateVideoSignedUrl(objectKey, 30)).resolves.toBe(`https://project-ref.supabase.co/storage/v1/object/sign/workrival-private-media/${objectKey}?token=ephemeral`);
    expect(JSON.parse((fetchMock.mock.calls[0]?.[1] as RequestInit).body as string)).toEqual({ expiresIn: 30 });
  });

  it("deletes one exact object path, never a prefix or bucket", async () => {
    const fetchMock = vi.fn().mockResolvedValue(Response.json({ message: "success" }));
    vi.stubGlobal("fetch", fetchMock);
    await deletePrivateVideo(objectKey);
    const [url, request] = fetchMock.mock.calls[0] as [URL, RequestInit];
    expect(url.toString()).toBe("https://project-ref.supabase.co/storage/v1/object/workrival-private-media");
    expect(request.method).toBe("DELETE");
    expect(JSON.parse(request.body as string)).toEqual({ prefixes: [objectKey] });
  });

  it("rejects malformed paths, unsupported types, unsafe expiry, and external signed URLs before another request", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    await expect(uploadPrivateVideo("uploads/7/../../other.mp4", Buffer.from("x"), "video/mp4")).rejects.toThrow("Invalid private media object key");
    await expect(uploadPrivateVideo(objectKey, Buffer.from("x"), "video/avi")).rejects.toThrow("Unsupported private media type");
    await expect(createPrivateVideoSignedUrl(objectKey, 301)).rejects.toThrow("Invalid private media link lifetime");
    fetchMock.mockResolvedValueOnce(Response.json({ signedURL: "https://attacker.invalid/object/sign/workrival-private-media/a?token=x" }));
    await expect(createPrivateVideoSignedUrl(objectKey, 30)).rejects.toThrow("Private media signing response was invalid");
    fetchMock.mockResolvedValueOnce(Response.json({ signedURL: "/object/sign/workrival-private-media/uploads/7/00000000-0000-4000-8000-000000000001.mp4?token=x" }));
    await expect(createPrivateVideoSignedUrl(objectKey, 30)).rejects.toThrow("Private media signing response was invalid");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("does not leak provider error bodies or credential strings", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response("sensitive object path and token", { status: 500 }));
    vi.stubGlobal("fetch", fetchMock);
    await expect(uploadPrivateVideo(objectKey, Buffer.from("x"), "video/mp4")).rejects.toThrow("Private media upload failed (HTTP 500)");
  });
});
