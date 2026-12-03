import { TRPCError } from "@trpc/server";
import { and, desc, eq, exists, isNotNull, isNull, lt, or, sql } from "drizzle-orm";
import { z } from "zod";
import { challenges, profiles, projects, reports } from "../drizzle/schema";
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
    archived: z.boolean().optional(),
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
      .where(and(
        input.archived ? isNotNull(reports.archivedAt) : isNull(reports.archivedAt),
        input.cursor ? lt(reports.id, input.cursor) : undefined,
      ))
      .orderBy(desc(reports.id))
      .limit(input.limit + 1);
    const items = rows.slice(0, input.limit);
    return { items, nextCursor: rows.length > input.limit ? items[items.length - 1]!.id : null };
  }),

  listContent: adminProcedure.input(z.object({
    limit: z.number().int().min(1).max(50).default(20),
    cursor: id.optional(),
    direction: z.literal("forward").optional(),
    archived: z.boolean().optional(),
  }).strict().default({ limit: 20 })).query(async ({ ctx, input }) => {
    ctx.res.setHeader("Cache-Control", "private, no-store");
    const db = await requireDb();
    const rows = await db.select({
      id: reports.id,
      profileUserId: profiles.userId,
      displayName: profiles.displayName,
      profileBio: profiles.bio,
      profilePublic: profiles.isPublic,
      profileHidden: profiles.moderationHidden,
      challengeId: challenges.id,
      challengeTitle: challenges.title,
      challengeDescription: challenges.description,
      challengeVisibility: challenges.visibility,
      reason: reports.reason,
      details: reports.details,
      createdAt: reports.createdAt,
    }).from(reports)
      .leftJoin(profiles, eq(reports.profileUserId, profiles.userId))
      .leftJoin(challenges, eq(reports.challengeId, challenges.id))
      .where(and(
        or(isNotNull(reports.profileUserId), isNotNull(reports.challengeId)),
        input.archived ? isNotNull(reports.archivedAt) : isNull(reports.archivedAt),
        input.cursor ? lt(reports.id, input.cursor) : undefined,
      ))
      .orderBy(desc(reports.id))
      .limit(input.limit + 1);
    const items = rows.slice(0, input.limit).map(row => {
      const { id, reason, details, createdAt } = row;
      const profileVisible = Boolean(row.profilePublic && !row.profileHidden);
      const challengeVisible = row.challengeVisibility === "public";
      return {
        id, reason, details, createdAt,
        target: row.profileUserId != null
          ? {
            type: "profile" as const, id: row.profileUserId,
            title: profileVisible ? row.displayName! : "Member profile",
            description: profileVisible ? row.profileBio : null,
            visible: profileVisible, hiddenByModerator: Boolean(row.profileHidden),
          }
          : {
            type: "challenge" as const, id: row.challengeId!, title: row.challengeTitle!,
            description: row.challengeDescription, visible: challengeVisible,
            hiddenByModerator: row.challengeVisibility === "hidden",
          },
      };
    });
    return { items, nextCursor: rows.length > input.limit ? items[items.length - 1]!.id : null };
  }),

  archive: adminProcedure.input(z.object({ reportId: id }).strict()).mutation(async ({ ctx, input }) => {
    ctx.res.setHeader("Cache-Control", "private, no-store");
    const db = await requireDb();
    const [result] = await db.update(reports).set({ archivedAt: sql`CURRENT_TIMESTAMP` })
      .where(and(eq(reports.id, input.reportId), isNull(reports.archivedAt)));
    if (result.affectedRows !== 1) {
      throw new TRPCError({ code: "NOT_FOUND", message: "Report is missing or already archived" });
    }
    return { success: true as const };
  }),

  hideReportedContent: adminProcedure.input(z.object({ reportId: id, type: z.enum(["profile", "challenge"]) }).strict()).mutation(async ({ ctx, input }) => {
    ctx.res.setHeader("Cache-Control", "private, no-store");
    const db = await requireDb();
    const [result] = input.type === "profile"
      ? await db.update(profiles).set({ moderationHidden: true }).where(and(
        eq(profiles.moderationHidden, false),
        exists(sql`(select 1 from ${reports} where ${reports.id} = ${input.reportId} and ${reports.archivedAt} is null and ${reports.profileUserId} = ${profiles.userId})`),
      ))
      : await db.update(challenges).set({ visibility: "hidden" }).where(and(
        eq(challenges.visibility, "public"),
        exists(sql`(select 1 from ${reports} where ${reports.id} = ${input.reportId} and ${reports.archivedAt} is null and ${reports.challengeId} = ${challenges.id})`),
      ));
    if (result.affectedRows !== 1) throw new TRPCError({ code: "NOT_FOUND", message: "Report not found or content is already hidden" });
    return { success: true as const };
  }),

  hideReportedProject: adminProcedure.input(z.object({ reportId: id }).strict()).mutation(async ({ ctx, input }) => {
    ctx.res.setHeader("Cache-Control", "private, no-store");
    const db = await requireDb();
    // The correlated report check and update are one statement, so the action
    // cannot hide an unrelated or unreported project. It never touches media.
    const [result] = await db.update(projects).set({ visibility: "hidden" }).where(and(
      eq(projects.visibility, "public"),
      exists(sql`(select 1 from ${reports} where ${reports.id} = ${input.reportId} and ${reports.archivedAt} is null and ${reports.projectId} = ${projects.id})`),
    ));
    if (result.affectedRows !== 1) {
      throw new TRPCError({ code: "NOT_FOUND", message: "Report not found or project is already hidden" });
    }
    return { success: true as const, originalFilesDeleted: false as const };
  }),
});
