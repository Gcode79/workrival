import { beforeEach, describe, expect, it, vi } from "vitest";
import { MySqlDialect } from "drizzle-orm/mysql-core";
import { projects, reports } from "../drizzle/schema";
import type { TrpcContext } from "./_core/context";

const state = vi.hoisted(() => ({
  db: null as any,
  dbCalls: 0,
  reportRows: [] as any[],
  projectRows: [] as any[],
  queries: [] as any[],
  updates: [] as any[],
}));
vi.mock("./db", () => ({ getDb: async () => { state.dbCalls++; return state.db; } }));
import { appRouter } from "./routers";

const dialect = new MySqlDialect();
function fakeDb() {
  return {
    select(projection: any) {
      const q: any = { projection };
      const builder: any = {
        from(table: any) { q.table = table; return builder; },
        innerJoin(table: any, condition: any) { q.join = { table, condition }; return builder; },
        where(condition: any) { q.condition = condition; return builder; },
        orderBy(order: any) { q.order = order; return builder; },
        limit(limit: number) { q.limit = limit; return builder; },
        then(resolve: any, reject: any) {
          state.queries.push(q);
          return Promise.resolve().then(() => {
            const query = dialect.sqlToQuery(q.condition);
            const cursor = query.params[0] as number | undefined;
            const archived = query.sql.includes("is not null");
            const rows = state.reportRows
              .filter(row => Boolean(row.archivedAt) === archived && (cursor === undefined || row.id < cursor))
              .sort((a, b) => b.id - a.id)
              .flatMap(row => {
                const project = state.projectRows.find(project => project.id === row.projectId);
                if (!project) return [];
                const joined = { ...row, projectTitle: project.title, visibility: project.visibility };
                return [Object.fromEntries(Object.keys(projection).map(key => [key, joined[key]]))];
              }).slice(0, q.limit);
            return rows;
          }).then(resolve, reject);
        },
      };
      return builder;
    },
    update(table: any) {
      return { set(values: any) { return { async where(condition: any) {
        const query = dialect.sqlToQuery(condition);
        state.updates.push({ table, values, condition, query });
        // This fake only models the targeted update; SQL structure is asserted below.
        const reportId = query.params.find(value => typeof value === "number");
        const report = state.reportRows.find(row => row.id === reportId && !row.archivedAt);
        if (table === reports) {
          if (!report) return [{ affectedRows: 0 }];
          report.archivedAt = date;
          return [{ affectedRows: 1 }];
        }
        const project = report && state.projectRows.find(row => row.id === report.projectId && row.visibility === "public");
        if (!project) return [{ affectedRows: 0 }];
        Object.assign(project, values);
        return [{ affectedRows: 1 }];
      } }; } };
    },
  };
}
function context(role: "admin" | "user" | null): TrpcContext {
  return {
    user: role === null ? null : { id: 7, openId: "account", email: "private@example.test", name: "Test", loginMethod: "manus", role, createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date() },
    req: {} as TrpcContext["req"],
    res: { setHeader: vi.fn() } as unknown as TrpcContext["res"],
  };
}
const date = new Date("2026-01-01T00:00:00.000Z");

beforeEach(() => {
  vi.unstubAllEnvs();
  state.dbCalls = 0;
  state.queries = [];
  state.updates = [];
  state.projectRows = [
    { id: 101, title: "A project", visibility: "public" },
    { id: 102, title: "Another project", visibility: "public" },
    { id: 103, title: "Hidden project", visibility: "hidden" },
  ];
  state.reportRows = [
    { id: 10, projectId: 101, reporterId: 1, reason: "Concern", details: "Details supplied by member", createdAt: date },
    { id: 9, projectId: 101, reporterId: 2, reason: "Other concern", details: null, createdAt: date },
    { id: 8, projectId: 103, reporterId: 3, reason: "Concern", details: null, createdAt: date },
  ];
  state.db = fakeDb();
});

describe("internal report moderation", () => {
  it.each([null, "user"] as const)("rejects %s before any database access", async role => {
    const caller = appRouter.createCaller(context(role));
    await expect(caller.moderation.ownerAccess()).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(caller.moderation.list()).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(caller.moderation.archive({ reportId: 10 })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(caller.moderation.hideReportedProject({ reportId: 10 })).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(state.dbCalls).toBe(0);
    expect(state.updates).toHaveLength(0);
  });

  it("only exposes the settings entry to the configured owner with an admin role", async () => {
    const ctx = context("admin");
    const caller = appRouter.createCaller(ctx);
    vi.stubEnv("OWNER_OPEN_ID", "");
    expect(await caller.moderation.ownerAccess()).toBe(false);
    vi.stubEnv("OWNER_OPEN_ID", "someone-else");
    expect(await caller.moderation.ownerAccess()).toBe(false);
    vi.stubEnv("OWNER_OPEN_ID", "account");
    expect(await caller.moderation.ownerAccess()).toBe(true);
    expect(ctx.res.setHeader).toHaveBeenCalledWith("Cache-Control", "private, no-store");
    expect(state.dbCalls).toBe(0);
  });

  it("archives a report without changing the project and excludes it from the open queue", async () => {
    const caller = appRouter.createCaller(context("admin"));
    await expect(caller.moderation.archive({ reportId: 10 })).resolves.toEqual({ success: true });
    expect(state.updates[0].table).toBe(reports);
    expect(state.updates[0].query.sql).toContain("archivedAt");
    await expect(caller.moderation.archive({ reportId: 10 })).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect((await caller.moderation.list()).items.map(item => item.id)).toEqual([9, 8]);
    expect((await caller.moderation.list({ archived: true })).items).toEqual([
      { id: 10, projectId: 101, projectTitle: "A project", visibility: "public", reason: "Concern", details: "Details supplied by member", createdAt: date },
    ]);
  });

  it("paginates real joined reports newest-first with only the required fields and no-store", async () => {
    const ctx = context("admin");
    const caller = appRouter.createCaller(ctx);
    const first = await caller.moderation.list({ limit: 2, direction: "forward" });
    expect(first.items.map(item => item.id)).toEqual([10, 9]);
    expect(first.nextCursor).toBe(9);
    expect(first.items[0]).toEqual({ id: 10, projectId: 101, projectTitle: "A project", visibility: "public", reason: "Concern", details: "Details supplied by member", createdAt: date });
    expect(first.items[0]).not.toHaveProperty("reporterId");
    expect(first.items[0]).not.toHaveProperty("email");
    expect(first.items[0]).not.toHaveProperty("storageKey");
    const second = await caller.moderation.list({ limit: 2, cursor: first.nextCursor! });
    expect(second.items.map(item => item.id)).toEqual([8]);
    expect(second.items[0].visibility).toBe("hidden");
    expect(second.nextCursor).toBeNull();
    expect(ctx.res.setHeader).toHaveBeenCalledWith("Cache-Control", "private, no-store");
    expect(state.queries[0].table).toBe(reports);
    expect(state.queries[0].join.table).toBe(projects);
    expect(Object.keys(state.queries[0].projection).sort()).toEqual(["createdAt", "details", "id", "projectId", "projectTitle", "reason", "visibility"].sort());
    expect(dialect.sqlToQuery(state.queries[0].join.condition).sql).toMatch(/projectId.*=.*id/i);
    expect(dialect.sqlToQuery(state.queries[0].order).sql).toMatch(/id.*desc/i);
    expect(state.queries[0].limit).toBe(3);
    expect(dialect.sqlToQuery(state.queries[1].condition).params).toEqual([9]);
    expect(dialect.sqlToQuery(state.queries[1].condition).sql).toMatch(/id.*</i);
  });

  it("returns an honest empty page and validates pagination and action input", async () => {
    const caller = appRouter.createCaller(context("admin"));
    state.reportRows = [];
    expect(await caller.moderation.list()).toEqual({ items: [], nextCursor: null });
    for (const input of [{ limit: 0 }, { limit: 51 }, { cursor: 0 }, { cursor: 2147483648 }, { limit: 2, extra: true }]) {
      await expect(caller.moderation.list(input as any)).rejects.toMatchObject({ code: "BAD_REQUEST" });
    }
    for (const input of [{ reportId: 0 }, { reportId: -1 }, { reportId: 10, projectId: 102 }, {}]) {
      await expect(caller.moderation.hideReportedProject(input as any)).rejects.toMatchObject({ code: "BAD_REQUEST" });
    }
    expect(state.updates).toHaveLength(0);
  });

  it("hides only a reported public project in one update, leaving media and unrelated projects untouched", async () => {
    const ctx = context("admin");
    const caller = appRouter.createCaller(ctx);
    expect(await caller.moderation.hideReportedProject({ reportId: 10 })).toEqual({ success: true, originalFilesDeleted: false });
    expect(ctx.res.setHeader).toHaveBeenCalledWith("Cache-Control", "private, no-store");
    expect(state.updates).toHaveLength(1);
    const update = state.updates[0];
    expect(update.table).toBe(projects);
    expect(update.values).toEqual({ visibility: "hidden" });
    expect(update.query.params).toEqual(expect.arrayContaining(["public", 10]));
    expect(update.query.sql).toMatch(/visibility.*=.*\?/i);
    expect(update.query.sql).toMatch(/exists\s*\(select 1 from `network_reports`/i);
    expect(update.query.sql).toMatch(/`network_reports`\.`id`\s*=\s*\?/i);
    expect(update.query.sql).toMatch(/`network_reports`\.`projectId`\s*=\s*`network_projects`\.`id`/i);
    expect(state.projectRows).toMatchObject([{ id: 101, visibility: "hidden" }, { id: 102, visibility: "public" }, { id: 103, visibility: "hidden" }]);
    expect((await caller.moderation.list()).items.filter(item => item.projectId === 101).map(item => item.visibility)).toEqual(["hidden", "hidden"]);
  });

  it("rejects missing reports and already-hidden projects without changing unrelated projects", async () => {
    const caller = appRouter.createCaller(context("admin"));
    await expect(caller.moderation.hideReportedProject({ reportId: 999 })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(caller.moderation.hideReportedProject({ reportId: 8 })).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(state.projectRows).toMatchObject([{ id: 101, visibility: "public" }, { id: 102, visibility: "public" }, { id: 103, visibility: "hidden" }]);
    await caller.moderation.hideReportedProject({ reportId: 10 });
    await expect(caller.moderation.hideReportedProject({ reportId: 9 })).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("fails closed when the database is unavailable", async () => {
    state.db = null;
    const caller = appRouter.createCaller(context("admin"));
    await expect(caller.moderation.list()).rejects.toMatchObject({ code: "SERVICE_UNAVAILABLE" });
    await expect(caller.moderation.hideReportedProject({ reportId: 10 })).rejects.toMatchObject({ code: "SERVICE_UNAVAILABLE" });
  });
});
