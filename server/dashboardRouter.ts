import { TRPCError } from "@trpc/server";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { challengeVotes, projects } from "../drizzle/schema";
import { getDb } from "./db";
import { protectedProcedure, router } from "./_core/trpc";

/** The authenticated owner is the only possible scope; callers supply no user ID. */
export const dashboardRouter = router({
  overview: protectedProcedure.input(z.void()).query(async ({ ctx }) => {
    // Also applies to database failures after authentication.
    ctx.res.setHeader("Cache-Control", "private, no-store");
    const db = await getDb();
    if (!db) throw new TRPCError({ code: "SERVICE_UNAVAILABLE", message: "Dashboard unavailable" });

    // One aggregate query avoids multiplying story counts by the number of votes.
    // The all-time correlated count includes every recorded vote on each currently
    // public story, regardless of whether its associated challenge is now hidden.
    // Compose qualified identifiers explicitly: Drizzle's single-table SELECT
    // compilation otherwise strips direct column qualifiers inside the subquery.
    const [counts] = await db.select({
      publicStories: sql<number>`count(*)`.mapWith(Number),
      publicChallengeEntries: sql<number>`count(${projects.challengeId})`.mapWith(Number),
      communityChoiceVotes: sql<number>`coalesce(sum((select count(*) from ${challengeVotes} where ${challengeVotes}.${sql.identifier(challengeVotes.projectId.name)} = ${projects}.${sql.identifier(projects.id.name)})), 0)`.mapWith(Number),
    }).from(projects).where(and(eq(projects.userId, ctx.user.id), eq(projects.visibility, "public")));

    // A missing/invalid result is an error, not an invented zero.
    if (!counts || ![counts.publicStories, counts.publicChallengeEntries, counts.communityChoiceVotes].every(value => Number.isSafeInteger(value) && value >= 0)
      || counts.publicChallengeEntries > counts.publicStories) {
      throw new TRPCError({ code: "SERVICE_UNAVAILABLE", message: "Dashboard unavailable" });
    }
    return counts;
  }),
});
