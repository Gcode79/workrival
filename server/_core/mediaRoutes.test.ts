import { afterEach, describe, expect, it, vi } from "vitest";
import express from "express";
import { createServer, get } from "node:http";
import type { IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";
import { createPrivateMediaHandler } from "./mediaRoutes";

async function request(handler: ReturnType<typeof createPrivateMediaHandler>, path: string, range?: string) {
  const app = express();
  app.get("/api/network/media/:projectId/:clipId", handler);
  const server = createServer(app);
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  try {
    return await new Promise<{ status: number; headers: IncomingHttpHeaders; body: string }>((resolve, reject) => {
      const req = get({ hostname: "127.0.0.1", port, path, headers: range ? { Range: range } : {} }, res => {
        const chunks: Buffer[] = [];
        res.on("data", chunk => chunks.push(Buffer.from(chunk)));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString("utf8") }));
        res.on("error", reject);
      });
      req.on("error", reject);
    });
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
}

afterEach(() => vi.unstubAllGlobals());

describe("private media streaming route", () => {
  it("streams only authorized media through the same-origin route and forwards byte ranges", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(new ReadableStream({ start(controller) { controller.enqueue(new TextEncoder().encode("abc")); controller.close(); } }), {
      status: 206,
      headers: { "content-type": "video/mp4", "content-range": "bytes 0-2/10", "content-length": "3", "accept-ranges": "bytes" },
    }));
    vi.stubGlobal("fetch", fetchMock);
    const response = await request(createPrivateMediaHandler(async (projectId, clipId) => projectId === 12 && clipId === 34 ? "https://project-ref.supabase.co/storage/v1/object/sign/workrival-private-media/x?token=secret" : null), "/api/network/media/12/34", "bytes=0-2");
    expect(response.status).toBe(206);
    expect(response.body).toBe("abc");
    expect(response.headers["cache-control"]).toBe("private, no-store");
    expect(response.headers["referrer-policy"]).toBe("no-referrer");
    expect(response.headers["content-range"]).toBe("bytes 0-2/10");
    expect(response.headers.location).toBeUndefined();
    expect(response.body).not.toContain("token=secret");
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain("token=secret");
    expect(new Headers((fetchMock.mock.calls[0]?.[1] as RequestInit).headers).get("range")).toBe("bytes=0-2");
  });

  it("does not contact Supabase or issue a URL for a hidden or missing story", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const response = await request(createPrivateMediaHandler(async () => null), "/api/network/media/12/34");
    expect(response.status).toBe(404);
    expect(response.headers["cache-control"]).toBe("private, no-store");
    expect(response.body).not.toContain("storage");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects malformed IDs before running the authorization lookup", async () => {
    const lookup = vi.fn(async () => null);
    const response = await request(createPrivateMediaHandler(lookup), "/api/network/media/0/34");
    expect(response.status).toBe(404);
    expect(lookup).not.toHaveBeenCalled();
  });
});
