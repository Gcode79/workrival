import express from "express";
import { createServer, type Server } from "node:http";
import { once } from "node:events";
import { createTRPCProxyClient, httpBatchLink } from "@trpc/client";
import { createExpressMiddleware, type CreateExpressContextOptions } from "@trpc/server/adapters/express";
import superjson from "superjson";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { COOKIE_NAME } from "../../shared/const";
import { parseTrustedOrigins, privateNoStore, trpcRequestSecurity } from "./csrf";
import type { TrpcContext } from "./context";

const state = vi.hoisted(() => ({ deletes: vi.fn(), getDb: vi.fn() }));
vi.mock("../db", () => ({ getDb: state.getDb }));
import { appRouter } from "../routers";
import type { AppRouter } from "../routers";
import { registerOAuthRoutes } from "./oauth";

const cookie = "fixture_session=authenticated";
const victimOrigin = "https://preview.example.test";
const attackerOrigin = "https://attacker.example.test";
const fakeUser: NonNullable<TrpcContext["user"]> = {
  id: 7, openId: "fixture-user", email: "fixture@example.test", name: "Fixture",
  loginMethod: "manus", role: "user", createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date(),
};

type Running = { server: Server; base: string; contextCalls: () => number };
async function start(guarded: boolean, trustedOrigins = new Set<string>()): Promise<Running> {
  const app = express();
  let calls = 0;
  // Same ordering and adapter as the production server. Context is deliberately
  // fabricated; no real credentials, authentication service, or DB are used.
  if (guarded) app.use("/api/trpc", trpcRequestSecurity(trustedOrigins));
  app.use("/api/oauth/callback", privateNoStore);
  app.use(express.json({ limit: "50mb" }));
  app.use(express.urlencoded({ limit: "50mb", extended: true }));
  registerOAuthRoutes(app);
  app.use("/api/trpc", createExpressMiddleware({
    router: appRouter,
    createContext: ({ req, res }: CreateExpressContextOptions): TrpcContext => {
      calls++;
      return { req, res, user: req.headers.cookie === cookie ? fakeUser : null };
    },
  }));
  const server = createServer(app);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No listening port");
  return { server, base: `http://127.0.0.1:${address.port}`, contextCalls: () => calls };
}

function form() {
  const body = new FormData();
  body.set("input", "{}");
  return body;
}
function jsonHeaders(origin = victimOrigin) {
  return { "Content-Type": "application/json; charset=utf-8", Cookie: cookie, Origin: origin };
}
function noCors(response: Response) {
  expect(response.headers.get("access-control-allow-origin")).toBeNull();
  expect(response.headers.get("access-control-allow-credentials")).toBeNull();
}

let app: Running;
let strict: Running;
let vulnerable: Running;
beforeAll(async () => {
  app = await start(true);
  strict = await start(true, parseTrustedOrigins(`${victimOrigin}, https://www.example.test`));
  // Control demonstrates the exact reported exploit reaches the actual router,
  // but only the fake database and fake session are ever touched.
  vulnerable = await start(false);
});
afterAll(async () => {
  await Promise.all([app, strict, vulnerable].filter(Boolean).map(({ server }) => new Promise<void>((resolve, reject) => {
    server.close(error => error ? reject(error) : resolve());
    server.closeAllConnections();
  })));
});
beforeEach(() => {
  state.deletes.mockReset();
  state.getDb.mockReset().mockResolvedValue({
    delete: () => ({ where: async (condition: unknown) => { state.deletes(condition); return [{ affectedRows: 1 }]; } }),
  });
});

describe("tRPC CSRF protection through the real HTTP adapter", () => {
  it.each(["network.profile.deleteResume", "auth.logout"])("demonstrates and then blocks a multipart HTML-form attack on %s", async procedure => {
    const control = await fetch(`${vulnerable.base}/api/trpc/${procedure}`, {
      method: "POST", headers: { Cookie: cookie, Origin: attackerOrigin }, body: form(),
    });
    expect(control.status).toBe(200);
    if (procedure.endsWith("deleteResume")) expect(state.deletes).toHaveBeenCalledTimes(1);
    else expect(control.headers.get("set-cookie")).toContain(COOKIE_NAME);

    state.deletes.mockClear();
    const contextCalls = app.contextCalls();
    const response = await fetch(`${app.base}/api/trpc/${procedure}`, {
      method: "POST", headers: { Cookie: cookie, Origin: attackerOrigin }, body: form(),
    });
    expect(response.status).toBe(415);
    expect(await response.json()).toEqual({ error: "tRPC POST requests require application/json" });
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(response.headers.get("set-cookie")).toBeNull();
    expect(app.contextCalls()).toBe(contextCalls);
    expect(state.deletes).not.toHaveBeenCalled();
    noCors(response);
  });

  it.each(["application/x-www-form-urlencoded", "text/plain", "multipart/form-data; boundary=attack", "application/jsonp", "application/problem+json", ""])(
    "rejects a %s POST before reaching tRPC", async contentType => {
      const headers: Record<string, string> = { Cookie: cookie, Origin: attackerOrigin };
      if (contentType) headers["Content-Type"] = contentType;
      const calls = app.contextCalls();
      const response = await fetch(`${app.base}/api/trpc/network.profile.deleteResume`, {
        method: "POST", headers, body: contentType.startsWith("multipart")
          ? "--attack\r\nContent-Disposition: form-data; name=\"input\"\r\n\r\n{}\r\n--attack--\r\n"
          : Buffer.from("input=%7B%7D"),
      });
      expect(response.status).toBe(415);
      expect(app.contextCalls()).toBe(calls);
      expect(state.deletes).not.toHaveBeenCalled();
      noCors(response);
    },
  );

  it("allows the normal JSON batch of real delete and logout procedures", async () => {
    const response = await fetch(`${app.base}/api/trpc/network.profile.deleteResume,auth.logout?batch=1`, {
      method: "POST", headers: jsonHeaders(), body: JSON.stringify({ 0: { json: null }, 1: { json: null } }),
    });
    expect(response.status).toBe(200);
    const result = await response.json();
    expect(result[0].result.data.json).toEqual({ success: true });
    expect(result[1].result.data.json).toEqual({ success: true });
    expect(state.deletes).toHaveBeenCalledTimes(1);
    expect(response.headers.get("set-cookie")).toContain(COOKIE_NAME);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    noCors(response);
  });

  it("accepts the browser's real superjson httpBatchLink mutation transport", async () => {
    const requests: string[] = [];
    const client = createTRPCProxyClient<AppRouter>({
      links: [httpBatchLink({
        url: `${app.base}/api/trpc`, transformer: superjson,
        fetch(input, init) {
          requests.push(String(input));
          const headers = new Headers(init?.headers);
          headers.set("Cookie", cookie);
          headers.set("Origin", victimOrigin);
          return fetch(input, { ...init, headers });
        },
      })],
    });
    expect(await Promise.all([client.network.profile.deleteResume.mutate(), client.auth.logout.mutate()]))
      .toEqual([{ success: true }, { success: true }]);
    expect(requests).toHaveLength(1);
    expect(requests[0]).toContain("batch=1");
    expect(state.deletes).toHaveBeenCalledTimes(1);
  });

  it("does not infer a Preview origin from headers when no origin list is configured", async () => {
    // A non-browser client can forge Origin and send JSON directly; browsers
    // must first obtain the denied CORS preflight. This is not token-theft protection.
    for (const origin of [attackerOrigin, ""]) {
      const headers: Record<string, string> = { "Content-Type": "application/json", Cookie: cookie };
      if (origin) headers.Origin = origin;
      const response = await fetch(`${app.base}/api/trpc/auth.logout`, { method: "POST", headers, body: '{"json":null}' });
      expect(response.status).toBe(200);
      noCors(response);
    }
  });

  it("does not weaken authentication for a valid JSON mutation", async () => {
    const response = await fetch(`${app.base}/api/trpc/network.profile.deleteResume`, {
      method: "POST", headers: { "Content-Type": "application/json", Origin: victimOrigin }, body: '{"json":null}',
    });
    expect(response.status).toBe(401);
    expect(state.deletes).not.toHaveBeenCalled();
    expect(response.headers.get("cache-control")).toBe("private, no-store");
  });

  it("preserves normal and batched GET queries and marks identity responses private", async () => {
    const single = await fetch(`${app.base}/api/trpc/auth.me`, { headers: { Cookie: cookie } });
    expect(single.status).toBe(200);
    expect((await single.json()).result.data.json).toMatchObject({ id: 7, email: fakeUser.email });
    expect(single.headers.get("cache-control")).toBe("private, no-store");
    noCors(single);
    const batch = await fetch(`${app.base}/api/trpc/auth.me,network.challenges.examples?batch=1`, { headers: { Cookie: cookie, Origin: attackerOrigin } });
    expect(batch.status).toBe(200);
    const data = await batch.json();
    expect(data[0].result.data.json.id).toBe(7);
    expect(data[1].result.data.json).toHaveLength(2);
    expect(batch.headers.get("cache-control")).toBe("private, no-store");
    noCors(batch);
  });

  it("keeps the OAuth callback separate and non-cacheable", async () => {
    const response = await fetch(`${app.base}/api/oauth/callback`, { redirect: "manual" });
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "code and state are required" });
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    const badState = await fetch(`${app.base}/api/oauth/callback?code=fixture&state=invalid`, { redirect: "manual" });
    expect(badState.status).toBe(403);
    expect(await badState.json()).toEqual({ error: "invalid oauth state" });
    expect(badState.headers.get("cache-control")).toBe("private, no-store");
  });

  it.each([attackerOrigin, victimOrigin])( "denies all CORS preflights, including %s", async origin => {
    const response = await fetch(`${app.base}/api/trpc/auth.logout`, {
      method: "OPTIONS", headers: { Origin: origin, "Access-Control-Request-Method": "POST", "Access-Control-Request-Headers": "content-type,authorization" },
    });
    expect(response.status).toBe(403);
    noCors(response);
    expect(response.headers.get("access-control-allow-methods")).toBeNull();
    expect(response.headers.get("access-control-allow-headers")).toBeNull();
  });

  it("denies preflights even for a configured trusted origin", async () => {
    const response = await fetch(`${strict.base}/api/trpc/auth.logout`, {
      method: "OPTIONS", headers: { Origin: victimOrigin, "Access-Control-Request-Method": "POST", "Access-Control-Request-Headers": "content-type" },
    });
    expect(response.status).toBe(403);
    noCors(response);
  });

  it("rejects other unsafe methods and does not allow GET to invoke a mutation", async () => {
    const put = await fetch(`${app.base}/api/trpc/auth.logout`, { method: "PUT", headers: jsonHeaders(), body: '{"json":null}' });
    expect(put.status).toBe(405);
    const get = await fetch(`${app.base}/api/trpc/auth.logout`, { headers: { Cookie: cookie } });
    expect(get.status).toBe(405);
    expect(get.headers.get("set-cookie")).toBeNull();
    const head = await fetch(`${app.base}/api/trpc/network.profile.deleteResume`, { method: "HEAD", headers: { Cookie: cookie } });
    expect(head.status).toBe(204);
    expect(state.deletes).not.toHaveBeenCalled();
  });

  it("enforces configured exact origins on JSON POST without trusting forwarded headers", async () => {
    for (const origin of [attackerOrigin, "null", "https://preview.example.test.attacker.test", ""]) {
      const headers: Record<string, string> = { "Content-Type": "application/json", Cookie: cookie, Host: "preview.example.test", "X-Forwarded-Host": "preview.example.test", "X-Forwarded-Proto": "https" };
      if (origin) headers.Origin = origin;
      const response = await fetch(`${strict.base}/api/trpc/auth.logout`, { method: "POST", headers, body: '{"json":null}' });
      expect(response.status).toBe(403);
      expect(response.headers.get("set-cookie")).toBeNull();
      noCors(response);
    }
    for (const origin of [victimOrigin, "https://www.example.test"]) {
      const response = await fetch(`${strict.base}/api/trpc/auth.logout`, { method: "POST", headers: jsonHeaders(origin), body: '{"json":null}' });
      expect(response.status).toBe(200);
      expect(response.headers.get("set-cookie")).toContain(COOKIE_NAME);
      noCors(response);
    }
    const read = await fetch(`${strict.base}/api/trpc/auth.me`, { headers: { Cookie: cookie, Origin: attackerOrigin } });
    expect(read.status).toBe(200);
    noCors(read);
  });

  it("rejects invalid configured origins instead of silently disabling origin checks", () => {
    for (const value of ["*", "http://example.test", "https://*.example.test", "https://example.test/path", "https://user:pass@example.test", `${victimOrigin},`]) {
      expect(() => parseTrustedOrigins(value)).toThrow();
    }
    expect([...parseTrustedOrigins(undefined)]).toEqual([]);
    expect([...parseTrustedOrigins("https://PREVIEW.example.test/")]).toEqual([victimOrigin]);
  });
});
