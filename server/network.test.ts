import { beforeEach, describe, expect, it, vi } from "vitest";
import { MySqlDialect, getTableConfig } from "drizzle-orm/mysql-core";
import { getTableName } from "drizzle-orm";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { TrpcContext } from "./_core/context";
import { challengeVotes, challenges, profiles, projectClips, projects, reports, resumes, uploadBudgetLock, uploads } from "../drizzle/schema";
import { Composer, createDraftPublishGuard } from "../client/src/components/NetworkViews";
import { ChallengesView, DiscoverView } from "../client/src/pages/Home";

const state = vi.hoisted(() => ({
  db: null as any,
  results: [] as any[][],
  conditions: [] as any[],
  projections: [] as any[],
  inserted: [] as any[],
  deleted: [] as any[],
  updated: [] as any[],
  events: [] as string[],
  locks: [] as string[],
  insertError: null as any,
  updateError: null as any,
  transactionError: null as any,
  put: vi.fn(),
}));
const composer = vi.hoisted(() => ({ submit: null as null | ((draft: any) => Promise<void>), upload: vi.fn(), reserve: vi.fn(), resume: vi.fn(), complete: vi.fn(), publish: vi.fn(), invalidate: vi.fn() }));
vi.mock("@/_core/hooks/useAuth", () => ({ useAuth: () => ({}) }));
vi.mock("@/lib/trpc", () => ({ trpc: {
  useUtils: () => ({ network: { projects: { list: { invalidate: composer.invalidate } }, challenges: { entries: { invalidate: composer.invalidate } } } }),
  network: { clips: {
    upload: { useMutation: () => ({ mutateAsync: composer.upload }) },
    reserve: { useMutation: () => ({ mutateAsync: composer.reserve }) },
    resume: { fetch: composer.resume },
    complete: { useMutation: () => ({ mutateAsync: composer.complete }) },
  }, projects: { publish: { useMutation: () => ({ mutateAsync: composer.publish }) } } },
} }));
vi.mock("../client/src/components/StoryEditor", () => ({ default: (props: { onPublish: (draft: any) => Promise<void> }) => { composer.submit = props.onPublish; return null; } }));
vi.mock("./db", () => ({ getDb: async () => state.db }));
vi.mock("./supabaseMediaStorage", () => ({ uploadPrivateVideo: state.put }));
import { appRouter } from "./routers";

function makeDb() {
  function builder(rows: any[]) {
    let table: any;
    const obj: any = {
      from: (value: any) => { table = value; return obj; },
      leftJoin: () => obj,
      innerJoin: () => obj,
      where: (condition: any) => { state.conditions.push(condition); return obj; },
      orderBy: () => obj,
      groupBy: () => obj,
      limit: () => obj,
      for: (strength: string) => { if (table === uploadBudgetLock) { state.locks.push(strength); state.events.push("lock"); } else if (table === challenges) state.events.push("challenge-lock"); else state.events.push("project-lock"); return obj; },
      then: (resolve: any, reject: any) => Promise.resolve(rows).then(resolve, reject),
    };
    return obj;
  }
  const db: any = {
    select: (projection?: any) => { state.projections.push(projection); return builder(state.results.shift() ?? []); },
    insert: (table: any) => ({ values: (values: any) => {
      state.inserted.push({ table, values });
      state.events.push("insert");
      const result: any = state.insertError ? Promise.reject(state.insertError) : Promise.resolve([{ insertId: 17 }]);
      result.onDuplicateKeyUpdate = () => result;
      return result;
    } }),
    update: (table: any) => ({ set: (values: any) => ({ where: async (condition: any) => { state.updated.push({ table, values, condition }); state.events.push("update"); if (state.updateError) throw state.updateError; return [{ affectedRows: 1 }]; } }) }),
    delete: (table: any) => ({ where: async (condition: any) => { state.deleted.push({ table, condition }); return [{ affectedRows: 1 }]; } }),
    transaction: async (fn: (tx: any) => any) => { state.events.push("begin"); const result = await fn(db); if (state.transactionError) throw state.transactionError; state.events.push("commit"); return result; },
  };
  return db;
}
function context(userId: number | null = 7): TrpcContext {
  return {
    user: userId == null ? null : { id: userId, openId: "account", email: "private@example.test", name: "Test", loginMethod: "manus", role: "user", createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date() },
    req: {} as TrpcContext["req"],
    res: { setHeader: vi.fn() } as unknown as TrpcContext["res"],
  };
}
const dialect = new MySqlDialect();
function where(index: number) { return dialect.sqlToQuery(state.conditions[index]); }
const uploadId = "00000000-0000-4000-8000-000000000001";
const storedKey = (userId: number, id = uploadId, extension = "mp4") => `uploads/${userId}/${id}.${extension}`;
const clip = { stage: "before" as const, uploadId, start: 0, end: 1, caption: "" };
const keyFor = (n: number) => n.toString(16).padStart(32, "0");
const project = { expectedUserId: 7, idempotencyKey: keyFor(1), title: "A work story", description: "Details", profession: "Carpentry", workType: "practice" as const, rightsConsent: true as const, truthfulWork: true as const, authenticityAttestation: true as const, clips: [clip] };
const mp4 = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from("ftypisom"), Buffer.alloc(4), Buffer.from("isommp42")]);
const video = { expectedUserId: 7, filename: "a.mp4", mimeType: "video/mp4" as const, base64: mp4.toString("base64") };
const totals = (total = 0, userTotal = 0, count = 0, userCount = 0) => [{ total, userTotal, invalid: 0, count, userCount }];
const counts = (total = 0, account = 0) => [{ total, account }];

// Models transaction serialization and persisted rows; it is not a real MySQL integration test.
function reservationDb(initial: Array<{ userId: number; storageKey: string; mimeType: string; byteLength: number; status: string }>) {
  const rows = initial.map(row => ({ ...row }));
  let tail: Promise<void> = Promise.resolve();
  const db: any = {
    select: (projection: any) => {
      let table: any;
      let condition: any;
      const query: any = {
        from: (value: any) => { table = value; return query; },
        where: (value: any) => { condition = value; return query; },
        limit: () => query,
        for: (strength: string) => { if (table === uploadBudgetLock) state.locks.push(strength); return query; },
        then: (resolve: any, reject: any) => Promise.resolve().then(() => {
          if (table === uploadBudgetLock) return [{ id: 1 }];
          if (table === projects) return [];
          if (table !== uploads) throw new Error("unexpected table");
          if (projection.total) {
            const userId = dialect.sqlToQuery(projection.userTotal).params[0];
            return [{
              total: rows.reduce((sum, row) => sum + row.byteLength, 0),
              userTotal: rows.filter(row => row.userId === userId).reduce((sum, row) => sum + row.byteLength, 0),
              invalid: rows.filter(row => row.byteLength <= 0).length,
              count: rows.length,
              userCount: rows.filter(row => row.userId === userId).length,
            }];
          }
          const { sql, params } = dialect.sqlToQuery(condition);
          const keys = params.filter((value: any) => typeof value === "string" && value.startsWith("uploads/"));
          const types = params.filter((value: any) => typeof value === "string" && value.startsWith("video/"));
          return rows.filter(row => params.includes(row.userId) && keys.includes(row.storageKey)
            && (!sql.includes("status") || row.status === "completed")
            && (!sql.includes("mimeType") || types.includes(row.mimeType))).map(row => ({ key: row.storageKey }));
        }).then(resolve, reject),
      };
      return query;
    },
    insert: (table: any) => ({ values: async (value: any) => {
      if (table !== uploads) throw new Error("unexpected insert");
      rows.push({ ...value });
      return [{ insertId: rows.length }];
    } }),
    update: (table: any) => ({ set: (values: any) => ({ where: async (condition: any) => {
      if (table !== uploads) throw new Error("unexpected update");
      const { params } = dialect.sqlToQuery(condition);
      const row = rows.find(item => params.includes(item.userId) && params.includes(item.storageKey) && item.status === "reserved");
      if (!row) return [{ affectedRows: 0 }];
      Object.assign(row, values);
      return [{ affectedRows: 1 }];
    } }) }),
    transaction: async (fn: (tx: any) => Promise<any>) => {
      const previous = tail;
      let release!: () => void;
      tail = new Promise<void>(resolve => { release = resolve; });
      await previous;
      const snapshot = rows.map(row => ({ ...row }));
      try { return await fn(db); }
      catch (error) { rows.splice(0, rows.length, ...snapshot); throw error; }
      finally { release(); }
    },
  };
  return { db, rows };
}

// Test double, not MySQL: models the shared mutex, committed rows and rollback.
// Counts are evaluated only when the query is awaited, after acquiring the mutex.
function recordDb(seed: Array<[any, any[]]> = [], failInsertTable?: any) {
  const data = new Map<any, any[]>(seed.map(([table, rows]) => [table, rows.map(row => ({ ...row }))]));
  const rows = (table: any) => {
    if (!data.has(table)) data.set(table, []);
    return data.get(table)!;
  };
  let tail: Promise<void> = Promise.resolve();
  let nextId = 10000;
  const db: any = {
    select: (projection?: any) => {
      let table: any;
      let condition: any;
      let grouped = false;
      let locked = false;
      const q: any = {
        from: (value: any) => { table = value; return q; },
        where: (value: any) => { condition = value; return q; },
        innerJoin: () => q,
        leftJoin: () => q,
        orderBy: () => q,
        limit: () => q,
        groupBy: () => { grouped = true; return q; },
        for: (strength: string) => { if (table === uploadBudgetLock) { state.locks.push(strength); state.events.push("lock"); } else state.events.push("project-lock"); locked = true; return q; },
        then: (resolve: any, reject: any) => Promise.resolve().then(() => {
          if (table === uploadBudgetLock) return [{ id: 1 }];
          if (!locked) state.events.push(`read:${getTableName(table)}`);
          const params = condition ? dialect.sqlToQuery(condition).params : [];
          if (table === projects && projection?.fingerprint) {
            const [userId, publishKey] = params;
            return rows(projects).filter(row => row.userId === userId && row.publishKey === publishKey)
              .map(row => ({ id: row.id, fingerprint: row.publishFingerprint, visibility: row.visibility ?? "public" }));
          }
          if (table === projects && projection?.count && condition) {
            state.events.push("read:public-challenge-entries");
            const [userId, challengeId, visibility] = params;
            return [{ count: rows(projects).filter(row => row.userId === userId && row.challengeId === challengeId
              && (row.visibility ?? "public") === visibility).length }];
          }
          if (table === projectClips && grouped) {
            return [...new Set(rows(projectClips).filter(row => params.includes(row.storageKey)).map(row => row.storageKey))]
              .map(key => ({ key, count: new Set(rows(projectClips).filter(row => row.storageKey === key).map(row => row.projectId)).size }));
          }
          if (projection?.total && projection?.account) {
            const userId = dialect.sqlToQuery(projection.account).params[0];
            const matching = table === projectClips
              ? rows(projectClips).filter(row => rows(projects).some(p => p.id === row.projectId && p.userId === userId))
              : rows(table).filter(row => (row.userId ?? row.creatorId ?? row.reporterId) === userId);
            return [{ total: rows(table).length, account: matching.length }];
          }
          if (table === uploads) {
            return rows(uploads).filter(row => params.includes(row.userId) && params.includes(row.storageKey)
              && row.status === "completed" && params.includes(row.mimeType)).map(row => ({ key: row.storageKey }));
          }
          const found = rows(table).filter(row => params.length === 0 || params.includes(row.id ?? row.userId))
            .filter(row => !params.includes("public") || (row.visibility ?? "public") === "public");
          return found;
        }).then(resolve, reject),
      };
      return q;
    },
    insert: (table: any) => ({ values: (value: any) => {
      if (table === failInsertTable) throw new Error("simulated insert failure");
      const incoming = Array.isArray(value) ? value : [value];
      const firstId = nextId;
      for (const item of incoming) {
        if (table === profiles || table === resumes) {
          const previous = rows(table).find(row => row.userId === item.userId);
          if (previous) { Object.assign(previous, item); continue; }
        }
        rows(table).push({ id: nextId++, ...item });
      }
      state.events.push(`insert:${getTableName(table)}`);
      const result: any = Promise.resolve([{ insertId: firstId }]);
      result.onDuplicateKeyUpdate = () => result;
      return result;
    } }),
    update: (table: any) => ({ set: (values: any) => ({ where: async (condition: any) => {
      if (table !== projects) throw new Error("unexpected update");
      const [projectId, userId, visibility] = dialect.sqlToQuery(condition).params;
      const row = rows(projects).find(item => item.id === projectId && item.userId === userId
        && (item.visibility ?? "public") === visibility);
      if (!row) return [{ affectedRows: 0 }];
      Object.assign(row, values);
      return [{ affectedRows: 1 }];
    } }) }),
    transaction: async (fn: (tx: any) => Promise<any>) => {
      const previous = tail;
      let release!: () => void;
      tail = new Promise<void>(resolve => { release = resolve; });
      await previous;
      state.events.push("begin");
      const snapshot = [...data].map(([table, values]) => [table, values.map(row => ({ ...row }))] as [any, any[]]);
      try { const value = await fn(db); state.events.push("commit"); return value; }
      catch (error) { data.clear(); for (const [table, values] of snapshot) data.set(table, values); state.events.push("rollback"); throw error; }
      finally { release(); }
    },
  };
  return { db, rows };
}

beforeEach(() => {
  state.results = [];
  state.conditions = [];
  state.projections = [];
  state.inserted = [];
  state.deleted = [];
  state.updated = [];
  state.events = [];
  state.locks = [];
  state.insertError = null;
  state.updateError = null;
  state.transactionError = null;
  state.put.mockReset().mockImplementation(async (key: string) => {
    state.events.push("put");
  });
  state.db = makeDb();
});

describe("network security and contracts", () => {
  it("accepts the forward direction sent by tRPC infinite queries", async () => {
    state.results.push([], [], [{ id: 1 }], []);
    const caller = appRouter.createCaller(context());
    expect(await caller.network.projects.list({ limit: 20, direction: "forward" })).toEqual({ items: [], nextCursor: null });
    expect(await caller.network.challenges.list({ limit: 20, direction: "forward" })).toEqual({ items: [], nextCursor: null });
    expect(await caller.network.challenges.entries({ challengeId: 1, limit: 20, direction: "forward" })).toEqual({ items: [], nextCursor: null });
  });

  it("does not expose private object keys in public story responses", async () => {
    state.results.push(
      [{ id: 12, userId: 7, title: "Story", description: "Work", profession: "Carpentry", workType: "practice", challengeId: null, createdAt: new Date(), authorName: "Member", authenticityAttestedAt: new Date() }],
      [{ id: 34, projectId: 12, stage: "after", storageKey: "uploads/7/123e4567-e89b-12d3-a456-426614174000.mp4", start: 0, end: 1, caption: "", position: 0, mimeType: "video/mp4" }],
    );
    const result = await appRouter.createCaller(context(null)).network.projects.list({ limit: 20 });
    expect(result.items[0]?.clips[0]).toMatchObject({ id: 34, url: "/api/network/media/12/34" });
    expect(result.items[0]?.clips[0]).not.toHaveProperty("storageKey");
  });

  it("shows a retry message instead of exposing raw validation details in feed errors", () => {
    const raw = '[{"code":"unrecognized_keys","keys":["direction"],"message":"Unrecognized key: \\"direction\\""}]';
    const discover = renderToStaticMarkup(React.createElement(DiscoverView, { projects: [], onNavigate: () => {}, error: raw }));
    const challengeList = renderToStaticMarkup(React.createElement(ChallengesView, { challenges: [], error: raw }));
    for (const markup of [discover, challengeList]) {
      expect(markup).toContain("Try again");
      expect(markup).not.toContain("unrecognized_keys");
      expect(markup).not.toContain("Unrecognized key");
    }
  });

  it("requires real authentication for every write and private read", async () => {
    const caller = appRouter.createCaller(context(null));
    const actions = [
      () => caller.network.profile.me(),
      () => caller.network.profile.upsert({ displayName: "A", profession: "B" }),
      () => caller.network.profile.uploadResume({ expectedUserId: 7, filename: "a.pdf", base64: "JVBERi0=" }),
      () => caller.network.profile.getResume(),
      () => caller.network.profile.deleteResume(),
      () => caller.network.clips.upload({ ...video, base64: "AAAA" }),
      () => caller.network.projects.publish(project),
      () => caller.network.projects.hide({ id: 1 }),
      () => caller.network.challenges.create({ exampleId: 1 }),
      () => caller.network.challenges.vote({ challengeId: 1, projectId: 1 }),
      () => caller.network.reports.create({ projectId: 1, reason: "issue" }),
    ];
    for (const action of actions) await expect(action()).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    expect(state.inserted).toHaveLength(0);
  });

  it("keeps résumé reads/deletes scoped to the authenticated ID and disables caching", async () => {
    const ctx = context(7);
    state.results.push([{ filename: "mine.pdf", contentBase64: "JVBERi0=", byteLength: 5, updatedAt: new Date() }]);
    const caller = appRouter.createCaller(ctx);
    expect((await caller.network.profile.getResume())?.filename).toBe("mine.pdf");
    expect(where(0).params).toContain(7);
    expect(ctx.res.setHeader).toHaveBeenCalledWith("Cache-Control", "private, no-store");
    await caller.network.profile.deleteResume();
    expect(dialect.sqlToQuery(state.deleted[0].condition).params).toContain(7);
  });

  it("rejects invalid, malformed and oversized résumé PDFs", async () => {
    const caller = appRouter.createCaller(context());
    await expect(caller.network.profile.uploadResume({ expectedUserId: 7, filename: "x.pdf", base64: Buffer.from("not a pdf").toString("base64") })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(caller.network.profile.uploadResume({ expectedUserId: 7, filename: "../x.pdf", base64: "JVBERi0=" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(caller.network.profile.uploadResume({ expectedUserId: 7, filename: "x.pdf", base64: "a!!!" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(caller.network.profile.uploadResume({ expectedUserId: 7, filename: "x.pdf", base64: Buffer.alloc(2 * 1024 * 1024 + 1).toString("base64") })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(state.inserted).toHaveLength(0);
  });

  it("rejects a résumé selected under a different account before storing it", async () => {
    const caller = appRouter.createCaller(context(8));
    await expect(caller.network.profile.uploadResume({ expectedUserId: 7, filename: "resume.pdf", base64: "JVBERi0=" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(state.inserted).toHaveLength(0);
  });

  it("rejects invalid and oversized media and rejects images even with valid signatures", async () => {
    const caller = appRouter.createCaller(context());
    await expect(caller.network.clips.upload({ ...video, base64: Buffer.from("not video").toString("base64") })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(caller.network.clips.upload({ ...video, base64: Buffer.alloc(20 * 1024 * 1024 + 1).toString("base64") })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(caller.network.clips.upload({ ...video, filename: "../a.mp4" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
    await expect(caller.network.clips.upload({ filename: "a.png", mimeType: "image/png", base64: png.toString("base64") } as any)).rejects.toMatchObject({ code: "BAD_REQUEST" });
    const avif = Buffer.concat([Buffer.from([0, 0, 0, 20]), Buffer.from("ftypavif"), Buffer.alloc(4), Buffer.from("mif1")]);
    await expect(caller.network.clips.upload({ ...video, base64: avif.toString("base64") })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(state.inserted).toHaveLength(0);
    expect(state.put).not.toHaveBeenCalled();
  });

  it("commits an owned, actual-byte reservation under the lock before storage and completes only afterward", async () => {
    state.results.push([{ id: 1 }], totals());
    const ctx = context();
    const result = await appRouter.createCaller(ctx).network.clips.upload(video);
    expect(state.locks).toEqual(["update"]);
    expect(state.events).toEqual(["begin", "lock", "insert", "commit", "put", "update"]);
    expect(ctx.res.setHeader).toHaveBeenCalledWith("Cache-Control", "private, no-store");
    expect(dialect.sqlToQuery(state.projections[1].total).sql).not.toContain("status");
    expect(dialect.sqlToQuery(state.projections[1].userTotal).params).toContain(7);
    expect(result.uploadId).toMatch(/^[0-9a-f-]{36}$/i);
    expect(result).not.toHaveProperty("key");
    expect(JSON.stringify(result)).not.toContain("uploads/");
    expect(state.inserted[0]).toMatchObject({ table: uploads, values: { userId: 7, mimeType: "video/mp4", byteLength: mp4.length, status: "reserved" } });
    expect(state.inserted[0].values.storageKey).toBe(storedKey(7, result.uploadId));
    expect(state.updated[0].values).toEqual({ status: "completed" });
    expect(dialect.sqlToQuery(state.updated[0].condition).params).toEqual(expect.arrayContaining([7, state.inserted[0].values.storageKey, "reserved"]));
  });

  it("enforces both project and account caps, including exact-limit uploads", async () => {
    const caller = appRouter.createCaller(context());
    const mb = 1024 * 1024;
    state.results.push([{ id: 1 }], totals(100 * mb - mp4.length + 1, 0));
    await expect(caller.network.clips.upload(video)).rejects.toMatchObject({ code: "TOO_MANY_REQUESTS", message: expect.stringContaining("Project upload capacity") });
    state.results.push([{ id: 1 }], totals(40 * mb - mp4.length + 1, 40 * mb - mp4.length + 1));
    await expect(caller.network.clips.upload(video)).rejects.toMatchObject({ code: "TOO_MANY_REQUESTS", message: expect.stringContaining("Account upload capacity") });
    expect(state.put).not.toHaveBeenCalled();
    expect(state.inserted).toHaveLength(0);
    state.results.push([{ id: 1 }], totals(100 * mb - mp4.length, 40 * mb - mp4.length));
    await expect(caller.network.clips.upload(video)).resolves.toMatchObject({ byteLength: mp4.length });
  });

  it("fails closed for missing DB, lock, malformed totals, insert or commit failure", async () => {
    const caller = appRouter.createCaller(context());
    state.db = null;
    await expect(caller.network.clips.upload(video)).rejects.toMatchObject({ code: "SERVICE_UNAVAILABLE" });
    state.db = makeDb();
    state.results.push([]);
    await expect(caller.network.clips.upload(video)).rejects.toMatchObject({ code: "SERVICE_UNAVAILABLE" });
    state.results.push([{ id: 1 }], [{ total: 0, userTotal: 0, invalid: 1 }]);
    await expect(caller.network.clips.upload(video)).rejects.toMatchObject({ code: "SERVICE_UNAVAILABLE" });
    state.insertError = new Error("database down");
    state.results.push([{ id: 1 }], totals());
    await expect(caller.network.clips.upload(video)).rejects.toMatchObject({ code: "SERVICE_UNAVAILABLE" });
    state.insertError = null;
    state.transactionError = new Error("ambiguous commit");
    state.results.push([{ id: 1 }], totals());
    await expect(caller.network.clips.upload(video)).rejects.toMatchObject({ code: "SERVICE_UNAVAILABLE" });
    expect(state.put).not.toHaveBeenCalled();
  });

  it("never releases reservations when storage or completion recording fails", async () => {
    const caller = appRouter.createCaller(context());
    state.results.push([{ id: 1 }], totals());
    state.put.mockRejectedValueOnce(new Error("PUT failed or response lost"));
    await expect(caller.network.clips.upload(video)).rejects.toMatchObject({ code: "SERVICE_UNAVAILABLE", message: expect.stringContaining("reserved capacity remains held") });
    expect(state.inserted[0].values.status).toBe("reserved");
    expect(state.updated).toHaveLength(0);
    state.results.push([{ id: 1 }], totals(mp4.length, mp4.length));
    state.updateError = new Error("database down after PUT");
    await expect(caller.network.clips.upload(video)).rejects.toMatchObject({ code: "SERVICE_UNAVAILABLE", message: expect.stringContaining("could not be confirmed") });
    expect(state.inserted[1].values.status).toBe("reserved");
    expect(state.deleted).toHaveLength(0);
  });

  it.each(["account", "project"])("serializes concurrent %s quota reservations", async scope => {
    const mb = 1024 * 1024;
    const initial = scope === "account"
      ? [{ userId: 7, storageKey: "uploads/7/legacy.mp4", mimeType: "video/mp4", byteLength: 40 * mb - mp4.length, status: "completed" }]
      : [{ userId: 9, storageKey: "uploads/9/legacy.mp4", mimeType: "video/mp4", byteLength: 100 * mb - mp4.length, status: "completed" }];
    const fake = reservationDb(initial);
    state.db = fake.db;
    const first = appRouter.createCaller(context(7)).network.clips.upload(video);
    const second = appRouter.createCaller(context(scope === "account" ? 7 : 8)).network.clips.upload({ ...video, expectedUserId: scope === "account" ? 7 : 8 });
    const results = await Promise.allSettled([first, second]);
    expect(results.filter(result => result.status === "fulfilled")).toHaveLength(1);
    const rejected = results.find(result => result.status === "rejected") as PromiseRejectedResult;
    expect(rejected.reason).toMatchObject({ code: "TOO_MANY_REQUESTS" });
    expect(state.put).toHaveBeenCalledTimes(1);
    expect(state.locks).toEqual(["update", "update"]);
    expect(fake.rows).toHaveLength(2);
  });

  it("continues counting a failed upload on a later request", async () => {
    const fake = reservationDb([{ userId: 7, storageKey: "uploads/7/legacy.mp4", mimeType: "video/mp4", byteLength: 40 * 1024 * 1024 - mp4.length, status: "completed" }]);
    state.db = fake.db;
    const caller = appRouter.createCaller(context());
    state.put.mockRejectedValueOnce(new Error("timeout"));
    await expect(caller.network.clips.upload(video)).rejects.toMatchObject({ code: "SERVICE_UNAVAILABLE" });
    expect(fake.rows[1]).toMatchObject({ userId: 7, byteLength: mp4.length, status: "reserved" });
    await expect(caller.network.clips.upload(video)).rejects.toMatchObject({ code: "TOO_MANY_REQUESTS" });
    expect(state.put).toHaveBeenCalledTimes(1);
  });

  it("rejects persisted incomplete video and completed legacy image rows at publish", async () => {
    const pendingId = "00000000-0000-4000-8000-000000000002";
    const imageId = "00000000-0000-4000-8000-000000000003";
    const fake = reservationDb([
      { userId: 7, storageKey: storedKey(7, pendingId), mimeType: "video/mp4", byteLength: 12, status: "reserved" },
      { userId: 7, storageKey: storedKey(7, imageId, "png"), mimeType: "image/png", byteLength: 8, status: "completed" },
    ]);
    state.db = fake.db;
    const caller = appRouter.createCaller(context());
    await expect(caller.network.projects.publish({ ...project, clips: [{ ...clip, uploadId: pendingId }] })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(caller.network.projects.publish({ ...project, clips: [{ ...clip, uploadId: imageId }] })).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("requires completed owned video uploads, not merely a user-looking path or pending reservation", async () => {
    const caller = appRouter.createCaller(context());
    state.results.push([{ id: 1 }], [], []);
    await expect(caller.network.projects.publish({ ...project, clips: [{ ...clip, uploadId: "00000000-0000-4000-8000-000000000004" }] })).rejects.toMatchObject({ code: "FORBIDDEN" });
    state.results.push([{ id: 1 }], [], []);
    await expect(caller.network.projects.publish(project)).rejects.toMatchObject({ code: "FORBIDDEN" });
    const predicate = where(5);
    expect(predicate.sql).toContain("status");
    expect(predicate.sql).toContain("mimeType");
    expect(predicate.params).toEqual(expect.arrayContaining([7, storedKey(7), "completed", "video/mp4", "video/webm", "video/quicktime"]));
    expect(predicate.params).not.toContain("image/png");
    expect(state.inserted).toHaveLength(0);
    state.events = [];
    state.results.push([{ id: 1 }], [], [{ key: storedKey(7) }], counts(), counts(), []);
    expect(await caller.network.projects.publish(project)).toEqual({ id: 17 });
    expect(state.inserted).toHaveLength(2);
    expect(dialect.sqlToQuery(state.projections.at(-1).count).sql.toLowerCase()).toContain("count(distinct");
    expect(dialect.sqlToQuery(state.projections.at(-3).account).sql).toContain("userId");
    expect(state.events).toEqual(["begin", "lock", "project-lock", "insert", "insert", "commit"]);
    expect(state.inserted[0]).toMatchObject({ table: projects, values: {
      rightsAttestedAt: expect.any(Date), truthfulAttestedAt: expect.any(Date), authenticityAttestedAt: expect.any(Date),
    } });
  });

  it("checks the public-entry count for the authenticated account and challenge under the lock and returns conflict", async () => {
    state.results.push([{ id: 1 }], [], [{ id: 5 }], [{ key: storedKey(7) }], [{ count: 2 }]);
    await expect(appRouter.createCaller(context()).network.projects.publish({ ...project, challengeId: 5 }))
      .rejects.toMatchObject({ code: "CONFLICT", message: expect.stringContaining("Hide the previous entry") });
    const predicate = where(4);
    expect(predicate.sql).toContain("`network_projects`.`userId`");
    expect(predicate.sql).toContain("`network_projects`.`challengeId`");
    expect(predicate.sql).toContain("`network_projects`.`visibility`");
    expect(predicate.params).toEqual([7, 5, "public"]);
    expect(dialect.sqlToQuery(state.projections[4].count).sql.toLowerCase()).toContain("count(*)");
    expect(state.events).toEqual(["begin", "lock", "project-lock", "challenge-lock"]);
    expect(state.inserted).toHaveLength(0);
  });

  it("fails closed when the challenge-entry count is unavailable or malformed", async () => {
    const caller = appRouter.createCaller(context());
    for (const result of [[], [{ count: Number.NaN }], [{ count: -1 }], [{ count: 0.5 }]]) {
      state.results.push([{ id: 1 }], [], [{ id: 5 }], [{ key: storedKey(7) }], result);
      await expect(caller.network.projects.publish({ ...project, challengeId: 5 }))
        .rejects.toMatchObject({ code: "SERVICE_UNAVAILABLE", message: "Challenge entry check unavailable" });
    }
    expect(state.inserted).toHaveLength(0);
  });

  it("serializes simultaneous entries for the same account and challenge in the modeled database", async () => {
    const fake = recordDb([
      [challenges, [{ id: 5, visibility: "public" }]],
      [uploads, [{ userId: 7, storageKey: storedKey(7), mimeType: "video/mp4", status: "completed" }]],
    ]);
    state.db = fake.db;
    const caller = appRouter.createCaller(context());
    const outcomes = await Promise.allSettled([
      caller.network.projects.publish({ ...project, challengeId: 5, title: "First" }),
      caller.network.projects.publish({ ...project, idempotencyKey: keyFor(2), challengeId: 5, title: "Second" }),
    ]);
    expect(outcomes.filter(outcome => outcome.status === "fulfilled")).toHaveLength(1);
    expect((outcomes.find(outcome => outcome.status === "rejected") as PromiseRejectedResult).reason)
      .toMatchObject({ code: "CONFLICT" });
    expect(fake.rows(projects)).toHaveLength(1);
    expect(fake.rows(projectClips)).toHaveLength(1);
    expect(state.locks).toEqual(["update", "update"]);
    const transactions = state.events.flatMap((event, index) => event === "begin" ? [index] : []);
    expect(transactions).toHaveLength(2);
    for (let i = 0; i < transactions.length; i++) {
      const events = state.events.slice(transactions[i], transactions[i + 1] ?? state.events.length);
      expect(events[1]).toBe("lock");
      expect(events).toContain("read:public-challenge-entries");
      const insert = events.indexOf("insert:network_projects");
      if (insert !== -1) expect(events.indexOf("read:public-challenge-entries")).toBeLessThan(insert);
    }
  });

  it("permits a new entry after hiding an old one without deleting its uploads or clip rows", async () => {
    const fake = recordDb([
      [challenges, [{ id: 5, visibility: "public" }]],
      [uploads, [{ userId: 7, storageKey: storedKey(7), mimeType: "video/mp4", status: "completed" }]],
      [projects, [{ id: 11, userId: 7, challengeId: 5, visibility: "public" }]],
      [projectClips, [{ projectId: 11, storageKey: storedKey(7) }]],
    ]);
    state.db = fake.db;
    const caller = appRouter.createCaller(context());
    await expect(caller.network.projects.publish({ ...project, challengeId: 5 })).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(caller.network.projects.hide({ id: 11 })).resolves.toEqual({ success: true, cleanup: { enabled: false, deleted: 0, pending: 0, retainedShared: 0 } });
    await expect(caller.network.projects.publish({ ...project, challengeId: 5 })).resolves.toHaveProperty("id");
    expect(fake.rows(projects)).toHaveLength(2);
    expect(fake.rows(projects).find(row => row.id === 11)?.visibility).toBe("hidden");
    expect(fake.rows(projectClips).some(row => row.projectId === 11)).toBe(true);
    expect(fake.rows(uploads)).toHaveLength(1);
    await expect(caller.network.projects.publish({ ...project, idempotencyKey: keyFor(2), challengeId: 5 })).rejects.toMatchObject({ code: "CONFLICT" });
  });

  it("scopes the rule by challenge and account and does not apply it to standalone stories", async () => {
    const fake = recordDb([
      [challenges, [{ id: 5, visibility: "public" }, { id: 6, visibility: "public" }]],
      [uploads, [7, 8].map(userId => ({ userId, storageKey: `${storedKey(userId)}`, mimeType: "video/mp4", status: "completed" }))],
      [projects, [{ id: 11, userId: 7, challengeId: 5, visibility: "public" }, { id: 12, userId: 8, challengeId: 6, visibility: "public" }]],
    ]);
    state.db = fake.db;
    const a = appRouter.createCaller(context(7)).network.projects;
    const b = appRouter.createCaller(context(8)).network.projects;
    await expect(a.publish({ ...project, challengeId: 6 })).resolves.toHaveProperty("id");
    await expect(b.publish({ ...project, expectedUserId: 8, challengeId: 5, clips: [{ ...clip }] })).resolves.toHaveProperty("id");
    await expect(a.publish({ ...project, idempotencyKey: keyFor(2) })).resolves.toHaveProperty("id");
    expect(fake.rows(projects)).toHaveLength(5);
    expect(fake.rows(projects).filter(row => row.userId === 7 && row.challengeId === 6)).toHaveLength(1);
    expect(fake.rows(projects).filter(row => row.userId === 8 && row.challengeId === 5)).toHaveLength(1);
  });

  it("still counts hidden entries against the existing project quota", async () => {
    const fake = recordDb([
      [challenges, [{ id: 5, visibility: "public" }]],
      [uploads, [{ userId: 7, storageKey: storedKey(7), mimeType: "video/mp4", status: "completed" }]],
      [projects, Array.from({ length: 10 }, (_, i) => ({ id: i + 1, userId: 7, challengeId: 5, visibility: "hidden" }))],
    ]);
    state.db = fake.db;
    await expect(appRouter.createCaller(context()).network.projects.publish({ ...project, challengeId: 5 }))
      .rejects.toMatchObject({ code: "TOO_MANY_REQUESTS", message: "Account project capacity reached" });
    expect(fake.rows(projects)).toHaveLength(10);
  });

  it("requires both rights and truthful-work consent", async () => {
    const caller = appRouter.createCaller(context());
    await expect(caller.network.projects.publish({ ...project, truthfulWork: false as true })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(caller.network.projects.publish({ ...project, rightsConsent: false as true })).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });

  it("requires a separate explicit boolean authenticity affirmation, even when older consents are true", async () => {
    const caller = appRouter.createCaller(context());
    const { authenticityAttestation: _omitted, ...oldInput } = project;
    for (const input of [oldInput, { ...oldInput, authenticityAttestation: false }, { ...oldInput, authenticityAttestation: null }, { ...oldInput, authenticityAttestation: "true" }, { ...oldInput, authenticityAttestation: 1 }]) {
      await expect(caller.network.projects.publish(input as any)).rejects.toMatchObject({ code: "BAD_REQUEST" });
    }
    expect(state.projections).toHaveLength(0);
    expect(state.inserted).toHaveLength(0);
  });

  it("projects creator attestation separately for current and older stories, never as independent verification", async () => {
    const caller = appRouter.createCaller(context(null));
    const base = { userId: 7, description: "Context", profession: "Carpentry", workType: "practice", challengeId: null, createdAt: new Date(), authorName: "Member" };
    const current = { ...base, id: 10, title: "Current", authenticityAttestedAt: new Date() };
    const legacy = { ...base, id: 9, title: "Older", authenticityAttestedAt: null };
    state.results.push([current, legacy], []);
    const list = await caller.network.projects.list();
    expect(state.projections[0].authenticityAttestedAt).toBe(projects.authenticityAttestedAt);
    expect(state.projections[0]).not.toHaveProperty("truthfulAttestedAt");
    expect(list.items.map(item => item.creatorAuthenticityAttested)).toEqual([true, false]);
    for (const item of list.items) {
      expect(item).not.toHaveProperty("authenticityAttestedAt");
      expect(item).not.toHaveProperty("independentlyVerified");
    }
    state.results.push([legacy], []);
    expect(await caller.network.projects.get({ id: 9 })).toMatchObject({ id: 9, creatorAuthenticityAttested: false });
    state.results.push([current], []);
    expect(await caller.network.projects.get({ id: 10 })).toMatchObject({ id: 10, creatorAuthenticityAttested: true });
  });

  it("allows a signed-in member to report suspected fabricated or misleading work", async () => {
    state.results.push([{ id: 1 }], [{ id: 9 }], counts());
    await expect(appRouter.createCaller(context(8)).network.reports.create({ projectId: 9, reason: "Suspected fabricated or misleading work" })).resolves.toEqual({ success: true });
    expect(state.inserted[0]).toMatchObject({ table: reports, values: { reporterId: 8, projectId: 9, reason: "Suspected fabricated or misleading work" } });
  });

  it("applies public-only predicates and never projects email or résumé fields", async () => {
    const caller = appRouter.createCaller(context(null));
    state.results.push([]);
    expect(await caller.network.profile.get({ userId: 7 })).toBeNull();
    expect(where(0).sql).toContain("isPublic");
    expect(where(0).params).toContain(true);
    expect(Object.keys(state.projections[0])).not.toContain("email");
    expect(Object.keys(state.projections[0])).not.toContain("contentBase64");
    state.results.push([]);
    expect(await caller.network.projects.list()).toEqual({ items: [], nextCursor: null });
    expect(where(1).sql).toContain("visibility");
    expect(where(1).params).toContain("public");
  });

  it("does not reset private or work-discovery settings when they are omitted from an update", async () => {
    state.results.push([{ id: 1 }], counts(1, 1), [{ userId: 7, displayName: "A", profession: "B", isPublic: false, openToWork: true }]);
    await appRouter.createCaller(context()).network.profile.upsert({ displayName: "A", profession: "B" });
    expect(state.inserted[0].values).not.toHaveProperty("isPublic");
    expect(state.inserted[0].values).not.toHaveProperty("openToWork");
  });

  it("only hides the owner's public project and reports private cleanup as disabled", async () => {
    const result = await appRouter.createCaller(context()).network.projects.hide({ id: 9 });
    expect(result).toEqual({ success: true, cleanup: { enabled: false, deleted: 0, pending: 0, retainedShared: 0 } });
    const query = dialect.sqlToQuery(state.updated[0].condition);
    expect(query.params).toEqual(expect.arrayContaining([7, 9, "public"]));
  });

  it("enforces a database unique challenge/user index and maps duplicate votes to conflict", async () => {
    const indexes = getTableConfig(challengeVotes).indexes;
    const unique = indexes.find(index => index.config.name === "network_vote_challenge_user_uq");
    expect(unique?.config.unique).toBe(true);
    expect(unique?.config.columns.map((column: any) => column.name)).toEqual(["challengeId", "userId"]);
    state.results.push([{ id: 1 }], [{ id: 3 }], [{ id: 9 }], counts());
    state.insertError = { cause: { code: "ER_DUP_ENTRY", errno: 1062 } };
    await expect(appRouter.createCaller(context()).network.challenges.vote({ challengeId: 3, projectId: 9 })).rejects.toMatchObject({ code: "CONFLICT" });
    expect(state.inserted[0].values).toEqual({ challengeId: 3, projectId: 9, userId: 7 });
  });

  it("returns labeled suggestions separately from persisted challenges", async () => {
    const caller = appRouter.createCaller(context(null));
    const examples = await caller.network.challenges.examples();
    expect(examples).toHaveLength(2);
    expect(examples.every(item => item.isExample)).toBe(true);
    expect(examples.every(item => !('id' in item))).toBe(true);
    state.results.push([]);
    expect(await caller.network.challenges.list()).toEqual({ items: [], nextCursor: null });
  });

  it("returns actual entry IDs and database vote counts without seeded social activity", async () => {
    state.results.push(
      [{ id: 3 }],
      [{ id: 9, userId: 7, title: "Work", description: "Context", profession: "Carpentry", workType: "practice", challengeId: 3, createdAt: new Date(), authorName: "Member" }],
      [],
      [{ projectId: 9, count: 4 }],
    );
    const result = await appRouter.createCaller(context(null)).network.challenges.entries({ challengeId: 3 });
    expect(result.items).toHaveLength(1);
    expect(result.items[0]).toMatchObject({ id: 9, challengeId: 3, voteCount: 4 });
    expect(where(1).params).toEqual(expect.arrayContaining(["public", 3]));
    expect(where(3).params).toEqual(expect.arrayContaining([3, 9]));
  });

  it("rejects account mismatches before work and binds opaque upload IDs to their owner", async () => {
    const caller = appRouter.createCaller(context(8));
    await expect(caller.network.clips.upload(video)).rejects.toMatchObject({ code: "FORBIDDEN", message: expect.stringContaining("Account changed") });
    await expect(caller.network.projects.publish(project)).rejects.toMatchObject({ code: "FORBIDDEN", message: expect.stringContaining("Account changed") });
    const { expectedUserId: _videoId, ...oldVideo } = video;
    const { expectedUserId: _projectId, ...oldProject } = project;
    await expect(caller.network.clips.upload(oldVideo as any)).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(caller.network.projects.publish(oldProject as any)).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(caller.network.clips.upload({ ...video, expectedUserId: 0 })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    // Supplying B's ID cannot make A's upload owned by B.
    state.results.push([{ id: 1 }], [], []);
    await expect(caller.network.projects.publish({ ...project, expectedUserId: 8 })).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(state.put).not.toHaveBeenCalled();
    expect(state.inserted).toHaveLength(0);
  });

  it("caps tiny signature-only payloads by object count, not a minimum byte size", async () => {
    // This is deliberately NOT a valid video; the existing signature check alone
    // cannot establish that. The count quota is independent of that limitation.
    const ftypOnly = Buffer.concat([Buffer.from([0, 0, 0, 16]), Buffer.from("ftypisom"), Buffer.alloc(4)]);
    const tiny = { ...video, base64: ftypOnly.toString("base64") };
    const caller = appRouter.createCaller(context());
    state.results.push([{ id: 1 }], totals(100 * ftypOnly.length, 0, 100, 0));
    await expect(caller.network.clips.upload(tiny)).rejects.toMatchObject({ code: "TOO_MANY_REQUESTS", message: "Total upload count capacity reached" });
    state.results.push([{ id: 1 }], totals(20 * ftypOnly.length, 20 * ftypOnly.length, 20, 20));
    await expect(caller.network.clips.upload(tiny)).rejects.toMatchObject({ code: "TOO_MANY_REQUESTS", message: "Account upload count capacity reached" });
    expect(state.put).not.toHaveBeenCalled();
    state.results.push([{ id: 1 }], totals(19 * ftypOnly.length, 19 * ftypOnly.length, 19, 19));
    await expect(caller.network.clips.upload(tiny)).resolves.toMatchObject({ byteLength: 16 });
  });

  it.each(["account", "total"])("serializes concurrent tiny uploads at the %s object-count boundary", async scope => {
    const size = scope === "account" ? 19 : 99;
    const initial = Array.from({ length: size }, (_, i) => ({ userId: scope === "account" ? 7 : 9, storageKey: `uploads/9/${i}.mp4`, mimeType: "video/mp4", byteLength: 16, status: i % 2 ? "reserved" : "completed" }));
    const fake = reservationDb(initial);
    state.db = fake.db;
    const short = { ...video, base64: Buffer.concat([Buffer.from([0, 0, 0, 16]), Buffer.from("ftypisom"), Buffer.alloc(4)]).toString("base64") };
    const otherId = scope === "account" ? 7 : 8;
    const results = await Promise.allSettled([
      appRouter.createCaller(context(7)).network.clips.upload(short),
      appRouter.createCaller(context(otherId)).network.clips.upload({ ...short, expectedUserId: otherId }),
    ]);
    expect(results.filter(result => result.status === "fulfilled")).toHaveLength(1);
    expect((results.find(result => result.status === "rejected") as PromiseRejectedResult).reason).toMatchObject({ code: "TOO_MANY_REQUESTS" });
    expect(fake.rows).toHaveLength(size + 1);
    expect(state.put).toHaveBeenCalledTimes(1);
    expect(state.locks).toEqual(["update", "update"]);
  });

  it.each([
    ["challenge", challenges, "creatorId", 5, 50],
    ["report", reports, "reporterId", 20, 200],
    ["project", projects, "userId", 10, 100],
    ["vote", challengeVotes, "userId", 50, 500],
  ] as const)("serializes %s record creation at both account and total limits", async (kind, table, ownerField, accountLimit, totalLimit) => {
    for (const scope of ["account", "total"] as const) {
      state.events = []; state.locks = [];
      const initialCount = scope === "account" ? accountLimit - 1 : totalLimit - 1;
      const initial = Array.from({ length: initialCount }, (_, i) => ({ id: i + 1, [ownerField]: scope === "account" ? 7 : 9, visibility: "hidden" }));
      const seed: Array<[any, any[]]> = [[table, initial]];
      if (kind === "report" || kind === "vote") seed.push([projects, [{ id: 900, userId: 9, visibility: "public", challengeId: 5 }]]);
      if (kind === "vote") seed.push([challenges, [{ id: 5, creatorId: 9, visibility: "public" }]]);
      if (kind === "project") seed.push([uploads, [7, 8].map(userId => ({ userId, storageKey: `${storedKey(userId)}`, mimeType: "video/mp4", status: "completed" }))]);
      const fake = recordDb(seed);
      state.db = fake.db;
      let sequence = 0;
      const create = (userId: number) => {
        const network = appRouter.createCaller(context(userId)).network;
        if (kind === "challenge") return network.challenges.create({ exampleId: 1 });
        if (kind === "report") return network.reports.create({ projectId: 900, reason: "issue" });
        if (kind === "vote") return network.challenges.vote({ challengeId: 5, projectId: 900 });
        return network.projects.publish({ ...project, idempotencyKey: keyFor(++sequence), expectedUserId: userId, clips: [{ ...clip }] });
      };
      const outcomes = await Promise.allSettled([create(7), create(scope === "account" ? 7 : 8)]);
      expect(outcomes.filter(outcome => outcome.status === "fulfilled")).toHaveLength(1);
      expect((outcomes.find(outcome => outcome.status === "rejected") as PromiseRejectedResult).reason).toMatchObject({ code: "TOO_MANY_REQUESTS", message: expect.stringContaining(kind) });
      expect(fake.rows(table)).toHaveLength(initialCount + 1);
      expect(state.locks).toEqual(["update", "update"]);
      // Each transaction obtains the locking/current read before any aggregate
      // consistent read. This ordering is essential under REPEATABLE READ.
      for (const i of state.events.flatMap((event, index) => event === "begin" ? [index] : [])) expect(state.events[i + 1]).toBe("lock");
    }
  });

  it("limits reuse to three distinct projects per upload, including hidden projects and simultaneous publishes", async () => {
    const key = storedKey(7);
    const fake = recordDb([
      [uploads, [{ userId: 7, storageKey: key, mimeType: "video/mp4", status: "completed" }]],
      [projects, [{ id: 1, userId: 7, visibility: "hidden" }, { id: 2, userId: 7, visibility: "public" }]],
      [projectClips, [{ projectId: 1, storageKey: key }, { projectId: 1, storageKey: key }, { projectId: 2, storageKey: key }]],
    ]);
    state.db = fake.db;
    const caller = appRouter.createCaller(context());
    const outcomes = await Promise.allSettled([
      caller.network.projects.publish({ ...project, clips: [clip, clip] }),
      caller.network.projects.publish({ ...project, idempotencyKey: keyFor(2), clips: [clip, clip] }),
    ]);
    expect(outcomes.filter(outcome => outcome.status === "fulfilled")).toHaveLength(1);
    expect((outcomes.find(outcome => outcome.status === "rejected") as PromiseRejectedResult).reason).toMatchObject({ code: "TOO_MANY_REQUESTS", message: expect.stringContaining("reuse") });
    expect(fake.rows(projects)).toHaveLength(3);
    expect(fake.rows(projectClips)).toHaveLength(5);
    await expect(caller.network.projects.publish({ ...project, idempotencyKey: keyFor(3) })).rejects.toMatchObject({ code: "TOO_MANY_REQUESTS", message: expect.stringContaining("reuse") });
  });

  it("rolls back the project if its clip rows cannot be inserted", async () => {
    const fake = recordDb([[uploads, [{ userId: 7, storageKey: storedKey(7), mimeType: "video/mp4", status: "completed" }]]], projectClips);
    state.db = fake.db;
    await expect(appRouter.createCaller(context()).network.projects.publish(project)).rejects.toMatchObject({ code: "SERVICE_UNAVAILABLE" });
    expect(fake.rows(projects)).toHaveLength(0);
    expect(fake.rows(projectClips)).toHaveLength(0);
    expect(state.events).toContain("rollback");
  });

  it("enforces global and account clip-row limits independently of project count", async () => {
    const caller = appRouter.createCaller(context());
    state.results.push([{ id: 1 }], [], [{ key: storedKey(7) }], counts(), counts(1200, 0));
    await expect(caller.network.projects.publish(project)).rejects.toMatchObject({ code: "TOO_MANY_REQUESTS", message: "Total project clip capacity reached" });
    state.results.push([{ id: 1 }], [], [{ key: storedKey(7) }], counts(), counts(120, 120));
    await expect(caller.network.projects.publish(project)).rejects.toMatchObject({ code: "TOO_MANY_REQUESTS", message: "Account project clip capacity reached" });
    expect(state.inserted).toHaveLength(0);
  });

  it.each([
    ["profile", profiles, 100],
    ["résumé", resumes, 25],
  ] as const)("caps new %s rows, serializes last-slot creates, and permits existing updates", async (kind, table, max) => {
    const initial = Array.from({ length: max - 1 }, (_, i) => ({ userId: i + 100, displayName: "old", profession: "old", filename: "old.pdf", byteLength: 5 }));
    const fake = recordDb([[table, initial]]);
    state.db = fake.db;
    const write = (userId: number) => {
      const network = appRouter.createCaller(context(userId)).network;
      return kind === "profile" ? network.profile.upsert({ displayName: "New", profession: "A" })
        : network.profile.uploadResume({ expectedUserId: userId, filename: "new.pdf", base64: "JVBERi0=" });
    };
    const outcomes = await Promise.allSettled([write(7), write(8)]);
    expect(outcomes.filter(outcome => outcome.status === "fulfilled")).toHaveLength(1);
    expect((outcomes.find(outcome => outcome.status === "rejected") as PromiseRejectedResult).reason).toMatchObject({ code: "TOO_MANY_REQUESTS", message: expect.stringContaining(kind) });
    expect(fake.rows(table)).toHaveLength(max);
    await expect(write(100)).resolves.toBeTruthy();
    expect(fake.rows(table)).toHaveLength(max);
    expect(state.locks).toEqual(["update", "update", "update"]);
  });

  it("fails closed on missing locks and invalid counts for record creation", async () => {
    const caller = appRouter.createCaller(context());
    state.results.push([]);
    await expect(caller.network.challenges.create({ exampleId: 1 })).rejects.toMatchObject({ code: "SERVICE_UNAVAILABLE" });
    state.results.push([{ id: 1 }], counts(0, 1));
    await expect(caller.network.challenges.create({ exampleId: 1 })).rejects.toMatchObject({ code: "SERVICE_UNAVAILABLE" });
    state.results.push([{ id: 1 }], counts(Number.NaN, 0));
    await expect(caller.network.challenges.create({ exampleId: 1 })).rejects.toMatchObject({ code: "SERVICE_UNAVAILABLE" });
    state.transactionError = new Error("uncertain commit");
    state.results.push([{ id: 1 }], counts());
    await expect(caller.network.challenges.create({ exampleId: 1 })).rejects.toMatchObject({ code: "SERVICE_UNAVAILABLE" });
  });

});

describe("publish idempotency", () => {
  const seed = () => recordDb([
    [challenges, [{ id: 5, visibility: "public" }]],
    [uploads, [7, 8].map(userId => ({ userId, storageKey: `${storedKey(userId)}`, mimeType: "video/mp4", status: "completed" }))],
  ]);

  it("enforces a nullable legacy-compatible per-user unique key", () => {
    const index = getTableConfig(projects).indexes.find(index => index.config.name === "network_project_user_publish_key_uq");
    expect(index?.config.unique).toBe(true);
    expect(index?.config.columns.map((column: any) => column.name)).toEqual(["userId", "publishKey"]);
    expect(projects.publishKey.notNull).toBe(false);
    expect(projects.publishFingerprint.notNull).toBe(false);
  });

  it("rejects missing and malformed keys without database work", async () => {
    const caller = appRouter.createCaller(context());
    for (const key of [undefined, "", "abc", "A".repeat(32), "g".repeat(32), "a".repeat(33)]) {
      await expect(caller.network.projects.publish({ ...project, idempotencyKey: key } as any)).rejects.toMatchObject({ code: "BAD_REQUEST" });
    }
    expect(state.projections).toHaveLength(0);
  });

  it("returns one project for concurrent and later exact retries, even at quota or with a hidden challenge", async () => {
    const fake = seed(); state.db = fake.db;
    const ctx = context();
    const caller = appRouter.createCaller(ctx).network.projects;
    const input = { ...project, challengeId: 5 };
    const [a, b] = await Promise.all([caller.publish(input), caller.publish(input)]);
    expect(a).toEqual(b);
    expect(fake.rows(projects)).toHaveLength(1);
    expect(fake.rows(projectClips)).toHaveLength(1);
    expect(fake.rows(projects)[0].publishFingerprint).toMatch(/^[0-9a-f]{64}$/);
    fake.rows(challenges)[0].visibility = "hidden";
    fake.rows(uploads)[0].status = "reserved";
    for (let i = 0; i < 10; i++) fake.rows(projects).push({ id: 200 + i, userId: 7, visibility: "hidden" });
    await expect(caller.publish({ ...input, title: ` ${input.title} ` })).resolves.toEqual(a);
    expect(ctx.res.setHeader).toHaveBeenCalledWith("Cache-Control", "private, no-store");
    expect(fake.rows(projects)).toHaveLength(11);
    await caller.hide({ id: a.id });
    await expect(caller.publish(input)).resolves.toEqual({ id: a.id, hidden: true });
    expect(fake.rows(projects)[0].visibility).toBe("hidden");
  });

  it("rejects changed content for the same key and scopes keys to the authenticated user", async () => {
    const fake = seed(); state.db = fake.db;
    const a = appRouter.createCaller(context(7)).network.projects;
    const b = appRouter.createCaller(context(8)).network.projects;
    const first = await a.publish(project);
    for (const changed of [
      { ...project, title: "Changed" }, { ...project, description: "Changed" },
      { ...project, profession: "Changed" }, { ...project, workType: "client" as const },
      { ...project, challengeId: 5 }, { ...project, clips: [{ ...clip, caption: "Changed" }] },
      { ...project, clips: [{ ...clip, start: 0.1 }] }, { ...project, clips: [clip, clip] },
    ]) await expect(a.publish(changed)).rejects.toMatchObject({ code: "CONFLICT" });
    const other = await b.publish({ ...project, expectedUserId: 8, clips: [{ ...clip }] });
    expect(other.id).not.toBe(first.id);
    expect(fake.rows(projects)).toHaveLength(2);
    expect(fake.rows(projectClips)).toHaveLength(2);
  });

  it("serializes concurrent changed payloads and rolls back the key with failed clip inserts", async () => {
    const fake = seed(); state.db = fake.db;
    const caller = appRouter.createCaller(context()).network.projects;
    const results = await Promise.allSettled([caller.publish(project), caller.publish({ ...project, title: "Different" })]);
    expect(results.filter(x => x.status === "fulfilled")).toHaveLength(1);
    expect((results.find(x => x.status === "rejected") as PromiseRejectedResult).reason).toMatchObject({ code: "CONFLICT" });
    expect(fake.rows(projects)).toHaveLength(1);
    const failing = recordDb([[uploads, [{ userId: 7, storageKey: storedKey(7), mimeType: "video/mp4", status: "completed" }]]], projectClips);
    state.db = failing.db;
    await expect(caller.publish(project)).rejects.toMatchObject({ code: "SERVICE_UNAVAILABLE" });
    expect(failing.rows(projects)).toHaveLength(0);
  });

  it("holds one secure random key across retries, rejects edits after an attempt, and fails closed without randomness", () => {
    const random = { getRandomValues: vi.fn((bytes: Uint8Array) => { bytes.fill(0xab); return bytes; }) };
    const guard = createDraftPublishGuard(random as any);
    const file = { name: "clip.mp4" } as File;
    const draft = { title: "Test", description: "Details", profession: "Trade", workType: "practice" as const, rightsAttested: true, authenticityAttested: true, clips: [{ stage: "before" as const, file, start: 0, end: 1, duration: 1, caption: "" }] };
    expect(guard.prepare(draft)).toBe("ab".repeat(16));
    expect(guard.prepare({ ...draft, title: "Edited before publish" })).toBe("ab".repeat(16));
    guard.markPublishStarted(draft);
    expect(guard.prepare({ ...draft, title: " Test " })).toBe("ab".repeat(16));
    expect(() => guard.prepare({ ...draft, title: "Changed" })).toThrow("Restore the exact draft");
    expect(() => guard.prepare({ ...draft, clips: [{ ...draft.clips[0], file: {} as File }] })).toThrow("Restore the exact draft");
    expect(random.getRandomValues).toHaveBeenCalledTimes(1);
    expect(() => createDraftPublishGuard({} as any).prepare(draft)).toThrow("Secure randomness is unavailable");
    expect(() => createDraftPublishGuard({ getRandomValues: () => { throw new Error("unavailable"); } } as any).prepare(draft)).toThrow("Secure randomness is unavailable");
  });
});

it("composer reuses its draft key and cached upload after a lost publish response, never claims a hidden replay, and fails closed without crypto", async () => {
  vi.stubGlobal("React", React);
  vi.stubGlobal("crypto", { getRandomValues: (bytes: Uint8Array) => { bytes.fill(0x37); return bytes; } });
  vi.stubGlobal("FileReader", class {
    result = "data:video/mp4;base64,YQ==";
    onload?: () => void;
    readAsDataURL() { this.onload?.(); }
  });
  const auth = { isAuthenticated: true, loading: false, userId: 7, onRetry: () => {}, onSignIn: () => {} };
  const draft = { title: "Test", description: "Details", profession: "Trade", workType: "practice", rightsAttested: true, authenticityAttested: true, clips: [{ file: { name: "clip.mp4", type: "video/mp4", size: 1 }, stage: "before", start: 0, end: 1, caption: "" }] };
  const mount = () => { renderToStaticMarkup(React.createElement(Composer, { auth, onBack: () => {}, navigate: () => {} })); return composer.submit!; };
  try {
    composer.invalidate.mockReset().mockResolvedValue(undefined);
    composer.upload.mockReset().mockRejectedValueOnce(new Error("upload response lost")).mockResolvedValue({ uploadId: "00000000-0000-4000-8000-000000000005" });
    composer.publish.mockReset().mockRejectedValueOnce(new Error("publish response lost")).mockResolvedValue({ id: 12 });
    const submit = mount();
    await expect(submit(draft)).rejects.toThrow("reserved capacity");
    await expect(submit(draft)).rejects.toThrow("publish may have succeeded");
    await expect(submit({ ...draft, title: "Changed" })).rejects.toThrow("Restore the exact draft");
    await submit(draft);
    expect(composer.upload).toHaveBeenCalledTimes(2);
    expect(composer.publish).toHaveBeenCalledTimes(2);
    expect(composer.publish.mock.calls[0][0].idempotencyKey).toBe("37".repeat(16));
    expect(composer.publish.mock.calls[1][0]).toEqual(composer.publish.mock.calls[0][0]);
    composer.publish.mockReset().mockResolvedValue({ id: 12, hidden: true });
    await expect(mount()(draft)).rejects.toThrow("now hidden");
    composer.upload.mockClear(); composer.publish.mockClear();
    vi.stubGlobal("crypto", {});
    await expect(mount()(draft)).rejects.toThrow("Secure randomness is unavailable");
    expect(composer.upload).not.toHaveBeenCalled();
    expect(composer.publish).not.toHaveBeenCalled();
  } finally { vi.unstubAllGlobals(); }
});
