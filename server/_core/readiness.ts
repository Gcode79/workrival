import type { Express } from "express";
import { eq } from "drizzle-orm";
import {
  challenges, challengeVotes, mediaDeletionQueue, profiles, projectClips,
  projects, reports, resumes, revokedSessions, socialConnections,
  socialOAuthStates, uploadBudgetLock, uploads, users,
} from "../../drizzle/schema";
import { getDb } from "../db";

const tables = [
  users, revokedSessions, profiles, resumes, uploads, mediaDeletionQueue,
  socialConnections, socialOAuthStates, challenges, projects, projectClips,
  challengeVotes, reports,
];

async function databaseReady() {
  try {
    const db = await getDb();
    if (!db) return false;
    for (const table of tables) await db.select().from(table).limit(0);
    const [lock] = await db.select({ id: uploadBudgetLock.id }).from(uploadBudgetLock)
      .where(eq(uploadBudgetLock.id, 1)).limit(1);
    return lock?.id === 1;
  } catch {
    return false;
  }
}

export function registerReadinessRoute(app: Express) {
  let databaseCheck: Promise<boolean> | undefined;
  app.get("/api/ready", async (_req, res) => {
    databaseCheck ??= databaseReady().finally(() => { databaseCheck = undefined; });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<false>(resolve => { timer = setTimeout(() => resolve(false), 3_000); });
    const ready = await Promise.race([databaseCheck, timeout]);
    clearTimeout(timer);
    res.set("Cache-Control", "no-store").status(ready ? 200 : 503)
      .json({ status: ready ? "ready" : "not_ready" });
  });
}
