import { createHash } from "node:crypto";
import { MySqlDialect } from "drizzle-orm/mysql-core";
import { decodeJwt, SignJWT } from "jose";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { COOKIE_NAME, OAUTH_STATE_COOKIE, ONE_YEAR_MS, encodeOAuthState } from "../shared/const";
import { revokedSessions } from "../drizzle/schema";
import type { TrpcContext } from "./_core/context";

// Purely in-memory database stub: never connects to or writes a live DB.
const state = vi.hoisted(() => ({
  database: null as any,
  records: new Map<string, number>(),
  reads: [] as any[],
  inserts: [] as any[],
  readError: false,
  writeError: false,
  ambiguousWrite: false,
}));
vi.mock("./db", () => ({
  getDb: async () => state.database,
  getUserByOpenId: async (openId: string) => ({ id: 7, openId, name: "Test", email: null, loginMethod: "test", role: "user", createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date() }),
  upsertUser: async () => {},
}));

import { sdk, SESSION_LIFETIME_MS } from "./_core/sdk";
import { createContext } from "./_core/context";
import { registerOAuthRoutes } from "./_core/oauth";
import { appRouter } from "./routers";

const dialect = new MySqlDialect();
const digest = (token: string) => createHash("sha256").update(token).digest("hex");
const secret = new TextEncoder().encode("test-only-secret-never-used-in-production");

function memoryDb() {
  return {
    select(projection: unknown) {
      return { from(table: unknown) { return { where(condition: any) { return { async limit(limit: number) {
        if (state.readError) throw new Error("synthetic select error (e.g. missing table)");
        const query = dialect.sqlToQuery(condition);
        state.reads.push({ table, projection, query, limit });
        const hash = query.params[0] as string;
        return state.records.has(hash) ? [{ tokenHash: hash }] : [];
      } }; } }; } };
    },
    insert(table: unknown) {
      return { values(values: { tokenHash: string; expiresAt: number }) {
        return { async onDuplicateKeyUpdate(update: unknown) {
          if (state.writeError) throw new Error("synthetic insert error");
          state.inserts.push({ table, values, update });
          state.records.set(values.tokenHash, values.expiresAt);
          if (state.ambiguousWrite) throw new Error("synthetic lost commit response");
        } };
      } };
    },
  };
}

function request({ cookie, bearer, path = "/api/trpc/auth.me" }: { cookie?: string; bearer?: string; path?: string } = {}) {
  const headers: Record<string, string> = {};
  if (cookie !== undefined) headers.cookie = cookie;
  if (bearer !== undefined) headers.authorization = `Bearer ${bearer}`;
  return { headers, path, protocol: "https" } as unknown as TrpcContext["req"];
}
const appCookie = (token: string) => `${COOKIE_NAME}=${token}`;

async function caller(req: TrpcContext["req"]) {
  const clearCookie = vi.fn();
  const res = { clearCookie } as unknown as TrpcContext["res"];
  const ctx = await createContext({ req, res } as never);
  return { ctx, clearCookie, api: appRouter.createCaller(ctx) };
}

async function issue(openId = "user-7", expiresInMs?: number) {
  return sdk.createSessionToken(openId, { name: "Test", ...(expiresInMs === undefined ? {} : { expiresInMs }) });
}
async function hostToken(payload: Record<string, unknown>, expiresAt?: number, signingSecret = secret) {
  const jwt = new SignJWT({ openId: "user-7", appId: "project-test", name: "Test", ...payload })
    .setProtectedHeader({ alg: "HS256", typ: "JWT" });
  if (expiresAt !== undefined) jwt.setExpirationTime(expiresAt);
  return jwt.sign(signingSecret);
}

beforeEach(() => {
  vi.stubEnv("MANUS_PROJECT_ID", "project-test");
  vi.stubEnv("MANUS_JWT_SECRET", "test-only-secret-never-used-in-production");
  state.records.clear(); state.reads = []; state.inserts = [];
  state.readError = false; state.writeError = false; state.ambiguousWrite = false;
  state.database = memoryDb();
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

describe("targeted server-side session revocation", () => {
  it("revokes a copied OAuth cookie also presented as a Preview bearer and keeps a fresh login working", async () => {
    const token = await issue();
    const fresh = await issue();
    expect(fresh).not.toBe(token); // even when signed in the same second
    const oldCookie = request({ cookie: appCookie(token) });
    const copiedBearer = request({ bearer: token });
    expect((await caller(oldCookie)).ctx.user?.openId).toBe("user-7");
    expect((await caller(copiedBearer)).ctx.user?.openId).toBe("user-7");

    const signingOut = await caller(oldCookie);
    expect(await signingOut.api.auth.logout()).toEqual({ success: true });
    expect(signingOut.clearCookie).toHaveBeenCalledOnce();
    expect(signingOut.clearCookie).toHaveBeenCalledWith(COOKIE_NAME, expect.objectContaining({ maxAge: -1, secure: true, httpOnly: true, sameSite: "none", path: "/" }));
    expect((await caller(oldCookie)).ctx.user).toBeNull();
    expect((await caller(copiedBearer)).ctx.user).toBeNull();
    await expect(sdk.authenticateRequest(copiedBearer)).rejects.toThrow("Session revoked");
    expect((await caller(request({ bearer: fresh }))).ctx.user?.openId).toBe("user-7");
    const afterLogout = await issue();
    expect(afterLogout).not.toBe(token);
    expect((await caller(request({ bearer: afterLogout }))).ctx.user?.openId).toBe("user-7");
    expect(state.inserts).toHaveLength(1);
    expect(state.inserts[0].table).toBe(revokedSessions);
    expect(state.inserts[0].values).toEqual({ tokenHash: digest(token), expiresAt: decodeJwt(token).exp });
    expect(JSON.stringify(state.inserts[0].values)).not.toContain(token);
    expect(state.reads.every(read => read.table === revokedSessions && read.limit === 1)).toBe(true);
    expect(state.reads[0].query.sql).toContain("`revoked_sessions`.`tokenHash`");
  });

  it("revokes a bearer-only Preview token and leaves independent sessions valid", async () => {
    const token = await issue();
    const other = await issue();
    const req = request({ bearer: token });
    const signingOut = await caller(req);
    expect(signingOut.ctx.user).not.toBeNull();
    await signingOut.api.auth.logout();
    expect((await caller(request({ cookie: appCookie(token) }))).ctx.user).toBeNull();
    expect((await caller(req)).ctx.user).toBeNull();
    expect((await caller(request({ bearer: other }))).ctx.user).not.toBeNull();
  });

  it("binds logout to cookie precedence, not a different bearer, and is idempotent", async () => {
    const cookieToken = await issue();
    const bearerToken = await issue();
    const req = request({ cookie: appCookie(cookieToken), bearer: bearerToken });
    const signingOut = await caller(req);
    await signingOut.api.auth.logout();
    expect(state.records.has(digest(cookieToken))).toBe(true);
    expect(state.records.has(digest(bearerToken))).toBe(false);
    // A revoked cookie does not fall back to a separate valid bearer.
    expect((await caller(req)).ctx.user).toBeNull();
    expect((await caller(request({ bearer: bearerToken }))).ctx.user).not.toBeNull();
    await (await caller(req)).api.auth.logout();
    expect(state.records.size).toBe(1);
  });

  it("accepts legacy/host-issued JWTs without new claims and records their actual long expiry", async () => {
    const expiry = Math.floor((Date.now() + ONE_YEAR_MS) / 1000);
    const legacy = await hostToken({}, expiry);
    expect(decodeJwt(legacy).jti).toBeUndefined();
    expect((await caller(request({ bearer: legacy }))).ctx.user).not.toBeNull();
    await (await caller(request({ bearer: legacy }))).api.auth.logout();
    expect(state.records.get(digest(legacy))).toBe(expiry);
    expect((await caller(request({ bearer: legacy }))).ctx.user).toBeNull();
    const fresh = await issue();
    const lifetimeSeconds = (decodeJwt(fresh).exp! - Math.floor(Date.now() / 1000));
    expect(lifetimeSeconds).toBeLessThanOrEqual(SESSION_LIFETIME_MS / 1000);
    expect(lifetimeSeconds).toBeGreaterThan(6 * 24 * 60 * 60);
  });

  it("rounds fractional expiry up so a revocation is never eligible for early cleanup", async () => {
    const expiry = Math.floor(Date.now() / 1000) + 3600.5;
    const legacy = await hostToken({}, expiry);
    await (await caller(request({ bearer: legacy }))).api.auth.logout();
    expect(state.records.get(digest(legacy))).toBe(Math.ceil(expiry));
  });

  it("reports ambiguous write failure without clearing the cookie and permits an idempotent retry", async () => {
    const token = await issue();
    const req = request({ cookie: appCookie(token) });
    const first = await caller(req);
    state.ambiguousWrite = true;
    await expect(first.api.auth.logout()).rejects.toMatchObject({ code: "SERVICE_UNAVAILABLE" });
    expect(first.clearCookie).not.toHaveBeenCalled();
    expect((await caller(request({ bearer: token }))).ctx.user).toBeNull();
    state.ambiguousWrite = false;
    const retry = await caller(req);
    expect(retry.ctx.user).toBeNull();
    expect(await retry.api.auth.logout()).toEqual({ success: true });
    expect(retry.clearCookie).toHaveBeenCalledOnce();
    expect(state.records.size).toBe(1);
  });

  it("fails closed on a missing database, query error, and insert error without clearing the cookie", async () => {
    const token = await issue();
    const req = request({ cookie: appCookie(token) });
    state.database = null;
    const missing = await caller(req);
    expect(missing.ctx.user).toBeNull();
    await expect(missing.api.auth.logout()).rejects.toMatchObject({ code: "SERVICE_UNAVAILABLE" });
    expect(missing.clearCookie).not.toHaveBeenCalled();

    state.database = memoryDb(); state.readError = true;
    const brokenRead = await caller(req);
    expect(brokenRead.ctx.user).toBeNull();
    await expect(sdk.authenticateRequest(req)).rejects.toThrow("synthetic select error");
    state.readError = false; state.writeError = true;
    const brokenWrite = await caller(req);
    expect(brokenWrite.ctx.user).not.toBeNull();
    await expect(brokenWrite.api.auth.logout()).rejects.toMatchObject({ code: "SERVICE_UNAVAILABLE" });
    expect(brokenWrite.clearCookie).not.toHaveBeenCalled();
    expect(state.records.size).toBe(0);
  });

  it("rejects malformed, expired, unsigned/missing-exp, wrong-project, and wrongly signed tokens without DB writes", async () => {
    const expired = await issue("user-7", -1000);
    const missingExpiry = await hostToken({});
    const wrongProject = await hostToken({ appId: "other-project" }, Math.floor(Date.now() / 1000) + 3600);
    const wrongKey = await hostToken({}, Math.floor(Date.now() / 1000) + 3600, new TextEncoder().encode("wrong-secret"));
    for (const token of ["bad.jwt", expired, missingExpiry, wrongProject, wrongKey]) {
      const req = request({ cookie: appCookie(token) });
      const current = await caller(req);
      expect(current.ctx.user).toBeNull();
      await expect(current.api.auth.logout()).rejects.toMatchObject({ code: "UNAUTHORIZED" });
      expect(current.clearCookie).not.toHaveBeenCalled();
    }
    expect(state.inserts).toHaveLength(0);
    expect(state.reads).toHaveLength(0);
  });

  it("rejects an invalid cookie instead of silently selecting and revoking a valid bearer", async () => {
    const bearer = await issue();
    const current = await caller(request({ cookie: appCookie("invalid"), bearer }));
    expect(current.ctx.user).toBeNull();
    await expect(current.api.auth.logout()).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    expect(current.clearCookie).not.toHaveBeenCalled();
    expect(state.records.size).toBe(0);
    expect((await caller(request({ bearer }))).ctx.user).not.toBeNull();
  });

  it("preserves scheduled identity ticket selection while applying the same revocation check", async () => {
    const cron = await issue("cron_test");
    vi.spyOn(sdk, "getUserInfoWithJwt").mockResolvedValue({ openId: "cron_test", name: "Scheduled", taskUid: "task-1" } as never);
    const req = request({ cookie: `app_session_id=${cron}`, path: "/api/scheduled/run" });
    expect(await sdk.authenticateRequest(req)).toMatchObject({ isCron: true, taskUid: "task-1" });
    await sdk.revokeRequestSession(req);
    await expect(sdk.authenticateRequest(req)).rejects.toThrow("Session revoked");
    expect(state.records.get(digest(cron))).toBe(decodeJwt(cron).exp);
  });

  it("retains the OAuth nonce guard and aligns the new cookie with the seven-day JWT", async () => {
    let callback!: (req: any, res: any) => Promise<void>;
    registerOAuthRoutes({ get: (_path: string, handler: typeof callback) => { callback = handler; } } as never);
    const exchange = vi.spyOn(sdk, "exchangeCodeForToken").mockResolvedValue({ accessToken: "test-access" } as never);
    vi.spyOn(sdk, "getUserInfo").mockResolvedValue({ openId: "user-7", name: "Test" } as never);
    const stateValue = encodeOAuthState({ redirectUri: "https://example.test/callback", nonce: "nonce-one" });
    const response = () => {
      const res: any = { status: vi.fn(), json: vi.fn(), clearCookie: vi.fn(), cookie: vi.fn(), redirect: vi.fn() };
      res.status.mockReturnValue(res);
      return res;
    };
    for (const cookie of ["", `${OAUTH_STATE_COOKIE}=wrong`]) {
      const res = response();
      await callback({ query: { code: "code", state: stateValue }, headers: { cookie } }, res);
      expect(res.status).toHaveBeenCalledWith(403);
      expect(res.cookie).not.toHaveBeenCalled();
    }
    expect(exchange).not.toHaveBeenCalled();
    const res = response();
    await callback({ query: { code: "code", state: stateValue }, headers: { cookie: `${OAUTH_STATE_COOKIE}=nonce-one` } }, res);
    expect(res.clearCookie).toHaveBeenCalledWith(OAUTH_STATE_COOKIE, expect.any(Object));
    expect(res.cookie).toHaveBeenCalledWith(COOKIE_NAME, expect.any(String), expect.objectContaining({ maxAge: SESSION_LIFETIME_MS }));
    const token = res.cookie.mock.calls[0][1] as string;
    expect(decodeJwt(token).exp! - Math.floor(Date.now() / 1000)).toBeLessThanOrEqual(SESSION_LIFETIME_MS / 1000);
    expect(res.redirect).toHaveBeenCalledWith(302, "/");
  });
});
