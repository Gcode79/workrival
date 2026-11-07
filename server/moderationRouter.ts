import { TRPCError } from "@trpc/server";
import { and, desc, eq, exists, lt, sql } from "drizzle-orm";
import { z } from "zod";
import { projects, reports } from "../drizzle/schema";
import { getDb } from "./db";
import { ENV } from "./_core/env";
import { adminProcedure, router } from "./_core/trpc";

const id = z.number().int().positive().max(2147483647);

async function requireDb() {
  const db = await getDb();
  if (!db) throw new TRPCError({ code: "SERVICE_UNAVAILABLE", message: "Database unavailable" });
  return db;
}

export const moderationRouter = router({
  // The entry point is owner-only; the moderation endpoints remain admin-only.
  // An unset owner ID never matches any account.
  ownerAccess: adminProcedure.query(({ ctx }) => {
    ctx.res.setHeader("Cache-Control", "private, no-store");
    return Boolean(ENV.ownerOpenId && ctx.user.openId === ENV.ownerOpenId);
  }),

  list: adminProcedure.input(z.object({
    limit: z.number().int().min(1).max(50).default(20),
    cursor: id.optional(),
    direction: z.literal("forward").optional(),
  }).strict().default({ limit: 20 })).query(async ({ ctx, input }) => {
    ctx.res.setHeader("Cache-Control", "private, no-store");
    const db = await requireDb();
    // Return only report context and the project's visibility; no reporter identity,
    // private profile data, or media URLs are needed for this list.
    const rows = await db.select({
      id: reports.id,
      projectId: projects.id,
      projectTitle: projects.title,
      visibility: projects.visibility,
      reason: reports.reason,
      details: reports.details,
      createdAt: reports.createdAt,
    }).from(reports)
      .innerJoin(projects, eq(reports.projectId, projects.id))
      .where(input.cursor ? lt(reports.id, input.cursor) : undefined)
      .orderBy(desc(reports.id))
      .limit(input.limit + 1);
    const items = rows.slice(0, input.limit);
    return { items, nextCursor: rows.length > input.limit ? items[items.length - 1]!.id : null };
  }),

  hideReportedProject: adminProcedure.input(z.object({ reportId: id }).strict()).mutation(async ({ ctx, input }) => {
    ctx.res.setHeader("Cache-Control", "private, no-store");
    const db = await requireDb();
    // The correlated report check and update are one statement, so the action
    // cannot hide an unrelated or unreported project. It never touches media.
    const [result] = await db.update(projects).set({ visibility: "hidden" }).where(and(
      eq(projects.visibility, "public"),
      exists(sql`(select 1 from ${reports} where ${reports.id} = ${input.reportId} and ${reports.projectId} = ${projects.id})`),
    ));
    if (result.affectedRows !== 1) {
      throw new TRPCError({ code: "NOT_FOUND", message: "Report not found or project is already hidden" });
    }
    return { success: true as const, originalFilesDeleted: false as const };
  }),
});
