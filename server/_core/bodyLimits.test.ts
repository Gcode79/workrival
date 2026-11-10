import express from "express";
import { createServer, request as httpRequest, type Server } from "node:http";
import { once } from "node:events";
import { gzipSync } from "node:zlib";
import { createTRPCProxyClient, httpBatchLink, httpLink, splitLink } from "@trpc/client";
import { createExpressMiddleware } from "@trpc/server/adapters/express";
import superjson from "superjson";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { COOKIE_NAME } from "../../shared/const";
import { isLargeUploadPath } from "../../shared/uploadPaths";

// Nothing in this suite connects to a DB, Redis, storage, or an auth service.
const state = vi.hoisted(() => ({ revoked: false, deleteCalls: 0, upserts: 0 }));
vi.mock("../db", () => ({
  getDb: async () => ({
    select: () => ({ from: () => ({ where: () => ({ limit: async () => state.revoked ? [{ tokenHash: "revoked" }] : [] }) }) }),
    delete: () => ({ where: async () => { state.deleteCalls++; return [{ affectedRows: 1 }]; } }),
  }),
  getUserByOpenId: async (openId: string) => ({ id: 7, openId, name: "Test", email: null, loginMethod: "test", role: "user", createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date() }),
  upsertUser: async () => { state.upserts++; },
}));
vi.mock("../storage", () => ({ storagePut: vi.fn(() => { throw new Error("storage must not be called"); }) }));

import { appRouter, type AppRouter } from "../routers";
import { createContext } from "./context";
import { sdk } from "./sdk";
import { privateNoStore, trpcRequestSecurity } from "./csrf";
import { registerOAuthRoutes } from "./oauth";
import { serveStatic } from "./vite";
import { TRPC_MEDIA_BODY_LIMIT, TRPC_NORMAL_BODY_LIMIT, TRPC_RESUME_BODY_LIMIT, createTrpcBodyLimits } from "./bodyLimits";

let server: Server;
let base: string;
let token: string;
const json = { "Content-Type": "application/json" };
const bearer = () => ({ ...json, Authorization: `Bearer ${token}` });
const body = (value: unknown) => JSON.stringify({ json: value });
const badVideo = (n = 4) => ({ expectedUserId: 7, filename: "test.mp4", mimeType: "video/mp4", base64: "A".repeat(n) });
const badResume = (n = 4) => ({ expectedUserId: 7, filename: "test.pdf", base64: "A".repeat(n) });
const zeroBase64 = (bytes: number) => Buffer.alloc(bytes).toString("base64");
async function post(path: string, value: string, headers: Record<string, string> = json) {
  return fetch(`${base}/api/trpc/${path}`, { method: "POST", headers, body: value });
}
function expectPrivate(response: Response) { expect(response.headers.get("cache-control")).toBe("private, no-store"); }

// Receive the response without ever finishing or sending the declared body.
// A body parser waiting for JSON cannot pass this test.
function responseBeforeBody(path: string, headers: Record<string, string>): Promise<{ status: number; headers: import("node:http").IncomingHttpHeaders }> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(`${base}${path}`, { method: "POST", headers }, response => {
      response.resume();
      response.on("end", () => { clearTimeout(timer); resolve({ status: response.statusCode!, headers: response.headers }); req.destroy(); });
    });
    req.on("error", () => {});
    const timer = setTimeout(() => { req.destroy(); reject(new Error("Response waited for request body")); }, 4000);
    req.flushHeaders();
  });
}

beforeAll(async () => {
  vi.stubEnv("MANUS_PROJECT_ID", "body-test-project");
  vi.stubEnv("MANUS_JWT_SECRET", "body-test-secret-not-for-production");
  token = await sdk.createSessionToken("user-7", { name: "Test" });
  const app = express();
  app.use("/api/trpc", trpcRequestSecurity(new Set()));
  app.use("/api/trpc", createTrpcBodyLimits(true)); // Exercise parser behavior when private media is available.
  app.use("/api/disabled-trpc", createTrpcBodyLimits());
  app.use("/api/oauth/callback", privateNoStore);
  app.get("/api/health", (_req, res) => res.json({ status: "ok" }));
  registerOAuthRoutes(app);
  app.use("/api/trpc", createExpressMiddleware({ router: appRouter, createContext }));
  app.use("/api/disabled-trpc", createExpressMiddleware({ router: appRouter, createContext }));
  serveStatic(app);
  server = createServer(app).listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No port");
  base = `http://127.0.0.1:${address.port}`;
});
afterAll(async () => {
  if (server) { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); }
  vi.unstubAllEnvs();
});
beforeEach(() => { state.revoked = false; state.deleteCalls = 0; state.upserts = 0; });

describe("bounded tRPC body parsing over HTTP", () => {
  it.each(["network.clips.upload", "network.projects.publish"])("fails closed on %s before reading a body when private storage is unavailable", async path => {
    const auth = vi.spyOn(sdk, "authenticateRequest");
    const response = await responseBeforeBody(`/api/disabled-trpc/${path}?batch=1`, { ...bearer(), "Transfer-Encoding": "chunked" });
    expect(response.status).toBe(503);
    expect(response.headers["cache-control"]).toBe("private, no-store");
    expect(auth).not.toHaveBeenCalled();
    auth.mockRestore();
  });

  it.each(["network.clips.upload?batch=1", "network.profile.uploadResume"]) ("rejects anonymous %s before a large body arrives or parses", async path => {
    const response = await responseBeforeBody(`/api/trpc/${path}`, { ...json, "Content-Length": String(TRPC_MEDIA_BODY_LIMIT) });
    expect(response.status).toBe(401);
    expect(response.headers["cache-control"]).toBe("private, no-store");
    expect(state.upserts).toBe(0);
  });

  it("rejects anonymous chunked uploads before a body arrives", async () => {
    const response = await responseBeforeBody("/api/trpc/network.clips.upload?batch=1", { ...json, "Transfer-Encoding": "chunked" });
    expect(response.status).toBe(401);
    expect(response.headers["cache-control"]).toBe("private, no-store");
  });

  it("runs CSRF checks before authentication or body parsing", async () => {
    const auth = vi.spyOn(sdk, "authenticateRequest");
    const response = await responseBeforeBody("/api/trpc/network.clips.upload", { "Content-Type": "text/plain", "Content-Length": "30000000" });
    expect(response.status).toBe(415);
    expect(response.headers["cache-control"]).toBe("private, no-store");
    expect(auth).not.toHaveBeenCalled();
    auth.mockRestore();
  });

  it("accepts real cookie and embedded Preview bearer auth, but not invalid, revoked, or cookie-masked bearer credentials", async () => {
    for (const headers of [bearer(), { ...json, Cookie: `${COOKIE_NAME}=${token}` }]) {
      const response = await post("network.clips.upload?batch=1", JSON.stringify({ 0: { json: badVideo(300_000) } }), headers);
      expect(response.status).toBe(400); // file signature validation reached, not the small parser
      expect((await response.json())[0].error.json.message).toMatch(/File content/);
      expectPrivate(response);
    }
    for (const headers of [json, { ...json, Authorization: "Bearer invalid" }, { ...bearer(), Cookie: `${COOKIE_NAME}=invalid` }]) {
      const response = await post("network.clips.upload", body(badVideo()), headers);
      expect(response.status).toBe(401);
      expectPrivate(response);
    }
    state.revoked = true;
    expect((await post("network.profile.uploadResume", body(badResume()), bearer())).status).toBe(401);
  });

  it.each([
    ["network.clips.upload", TRPC_MEDIA_BODY_LIMIT],
    ["network.profile.uploadResume", TRPC_RESUME_BODY_LIMIT],
  ])("enforces the %s limit for authenticated requests", async (path, limit) => {
    const response = await post(path, body({ base64: "A".repeat(limit + 1) }), bearer());
    expect(response.status).toBe(413);
    expect((await response.json()).error.json.data.code).toBe("PAYLOAD_TOO_LARGE");
    expectPrivate(response);
    // Only pre-parse authentication ran; tRPC context never ran.
    expect(state.upserts).toBe(1);
  });

  it("rejects a standard video above the 6 MiB decoded-file limit", async () => {
    const response = await post("network.clips.upload", body({ ...badVideo(), base64: zeroBase64(6 * 1024 * 1024 + 1) }), bearer());
    expect(response.status).toBe(400);
    const validation = JSON.parse((await response.json()).error.json.message);
    expect(validation[0]).toMatchObject({ code: "too_big", maximum: 8_388_608, path: ["base64"] });
    expectPrivate(response);
  });

  it("allows the 6 MiB single-request video and 2 MiB résumé envelopes through parsing", async () => {
    for (const [path, value] of [
      ["network.clips.upload", { ...badVideo(), base64: zeroBase64(6 * 1024 * 1024) }],
      ["network.profile.uploadResume", { ...badResume(), base64: zeroBase64(2 * 1024 * 1024) }],
    ] as const) {
      const response = await post(path, body(value), bearer());
      expect(response.status).toBe(400); // invalid zeroed file signature, not a parser limit
      const result = await response.json();
      expect(result.error.json.message).toMatch(/(File content|PDF signature)/);
    }
  });

  it("enforces limits on chunked requests without trusting Content-Length", async () => {
    const response = await fetch(`${base}/api/trpc/network.profile.uploadResume`, {
      method: "POST", headers: bearer(), duplex: "half",
      body: (async function* () { yield '{"json":{"base64":"'; for (let i = 0; i < 50; i++) yield "A".repeat(64 * 1024); yield '"}}'; })(),
    } as RequestInit);
    expect(response.status).toBe(413);
    expectPrivate(response);
  });

  it("limits ordinary JSON and rejects compressed or malformed JSON with appropriate status", async () => {
    const oversized = await post("network.challenges.create", body({ description: "A".repeat(TRPC_NORMAL_BODY_LIMIT) }), bearer());
    expect(oversized.status).toBe(413);
    expectPrivate(oversized);
    const malformed = await post("network.challenges.create", "{broken", bearer());
    expect(malformed.status).toBe(400);
    expectPrivate(malformed);
    const zipped = await fetch(`${base}/api/trpc/network.challenges.create`, { method: "POST", headers: { ...bearer(), "Content-Encoding": "gzip" }, body: gzipSync(body({})) });
    expect(zipped.status).toBe(415);
    expectPrivate(zipped);
  });

  it("preserves the actual httpBatchLink for ordinary mutations, GETs, and a one-upload batch", async () => {
    const urls: string[] = [];
    const client = createTRPCProxyClient<AppRouter>({ links: [httpBatchLink({ url: `${base}/api/trpc`, transformer: superjson,
      fetch(input, init) { urls.push(String(input)); const headers = new Headers(init?.headers); headers.set("Authorization", `Bearer ${token}`); return fetch(input, { ...init, headers }); },
    })] });
    const [first, second] = await Promise.all([client.network.profile.deleteResume.mutate(), client.network.profile.deleteResume.mutate()]);
    expect([first, second]).toEqual([{ success: true }, { success: true }]);
    expect(urls).toHaveLength(1);
    expect(urls[0]).toContain("batch=1");
    const me = await client.auth.me.query();
    expect(me?.id).toBe(7);
    await expect(client.network.clips.upload.mutate(badVideo(300_000))).rejects.toMatchObject({ data: { code: "BAD_REQUEST" } });
    await expect(client.network.profile.uploadResume.mutate(badResume(TRPC_RESUME_BODY_LIMIT))).rejects.toMatchObject({ data: { code: "PAYLOAD_TOO_LARGE", httpStatus: 413 } });
    const deletes = state.deleteCalls;
    const before = urls.length;
    const mixed = await Promise.allSettled([client.network.clips.upload.mutate(badVideo()), client.network.profile.deleteResume.mutate()]);
    expect(urls).toHaveLength(before + 1);
    expect(mixed.every(result => result.status === "rejected" && result.reason.data?.code === "BAD_REQUEST")).toBe(true);
    expect(state.deleteCalls).toBe(deletes);
  });

  it("routes simultaneous uploads separately while preserving ordinary batching", async () => {
    const urls: string[] = [];
    const opts = { url: `${base}/api/trpc`, transformer: superjson,
      fetch(input: RequestInfo | URL, init?: RequestInit) { urls.push(String(input)); const headers = new Headers(init?.headers); headers.set("Authorization", `Bearer ${token}`); return fetch(input, { ...init, headers }); },
    };
    const client = createTRPCProxyClient<AppRouter>({ links: [splitLink({
      condition: op => isLargeUploadPath(op.path), true: httpLink(opts), false: httpBatchLink(opts),
    })] });
    const results = await Promise.allSettled([
      client.network.clips.upload.mutate(badVideo()),
      client.network.profile.uploadResume.mutate(badResume()),
      client.network.profile.deleteResume.mutate(),
      client.network.profile.deleteResume.mutate(),
    ]);
    expect(results[0].status).toBe("rejected"); // invalid video signature, not a mixed-batch error
    expect(results[1].status).toBe("rejected"); // invalid PDF signature
    expect(results[2].status).toBe("fulfilled");
    expect(results[3].status).toBe("fulfilled");
    expect(state.deleteCalls).toBe(2);
    expect(urls).toHaveLength(3);
    expect(urls.filter(url => url.includes("batch=1"))).toHaveLength(1);
  });

  it("rejects mixed upload writes and malformed upload batches before any mutation executes", async () => {
    const route = "network.clips.upload,network.profile.deleteResume?batch=1";
    let response = await post(route, JSON.stringify({ 0: { json: badVideo() }, 1: { json: null } }), bearer());
    expect(response.status).toBe(400);
    expect(state.deleteCalls).toBe(0);
    expect(state.upserts).toBe(0); // rejected before authentication and parsing
    for (const value of [
      {},
      { 0: { json: badVideo() }, 1: { json: null }, 2: { json: null } },
      { 0: {} },
    ]) {
      response = await post("network.clips.upload?batch=1", JSON.stringify(value), bearer());
      expect(response.status).toBe(400);
      expect(state.deleteCalls).toBe(0);
    }
    response = await post("network.clips.upload,network.profile.uploadResume?batch=1", JSON.stringify({ 0: { json: badVideo() }, 1: { json: badResume() } }), bearer());
    expect(response.status).toBe(400);
    expect(state.deleteCalls).toBe(0);
  });

  it("classifies paths like the adapter and rejects malformed or ambiguous URLs before parsing", async () => {
    for (const path of ["network%2Eclips%2Eupload?batch=1"]) {
      const response = await responseBeforeBody(`/api/trpc/${path}`, { ...json, "Content-Length": "30000000" });
      expect(response.status).toBe(401);
    }
    for (const path of ["network.clips.upload%ZZ", "network.clips.upload?batch=1&batch=0", "network.clips.upload,,network.profile.deleteResume?batch=1", "network.clips.upload%2Cnetwork.profile.deleteResume?%62atch=%31"]) {
      const response = await post(path, "{broken", bearer());
      expect(response.status).toBe(400);
      expectPrivate(response);
    }
  });

  it("does not alter health, OAuth callback, robots, or tRPC GETs", async () => {
    const health = await fetch(`${base}/api/health`);
    expect(await health.json()).toEqual({ status: "ok" });
    const oauth = await fetch(`${base}/api/oauth/callback`);
    expect(oauth.status).toBe(400); expectPrivate(oauth);
    const robots = await fetch(`${base}/robots.txt`);
    expect(robots.status).toBe(200); expect(await robots.text()).toContain("User-agent: *");
    const query = await fetch(`${base}/api/trpc/network.challenges.examples`);
    expect(query.status).toBe(200); expectPrivate(query);
  });
});
