import { and, asc, eq, isNull, lt, lte, or, sql } from "drizzle-orm";
import { mediaDeletionQueue, uploads } from "../drizzle/schema";
import { getDb } from "./db";
import { ENV } from "./_core/env";
import { deletePrivateVideo } from "./supabaseMediaStorage";
import { PRIVATE_MEDIA_STORAGE_IMPLEMENTED } from "../shared/uploadPaths";

const BATCH_SIZE = 10;
const LEASE_MS = 60_000;
const MAX_RETRY_MS = 24 * 60 * 60_000;

export async function enqueuePrivateMediaDeletion(tx: any, storageKey: string): Promise<boolean> {
  const [changed] = await tx.update(uploads)
    .set({ status: "deleting" })
    .where(and(eq(uploads.storageKey, storageKey), eq(uploads.status, "completed")));
  if (!changed?.affectedRows) return false;
  await tx.insert(mediaDeletionQueue).values({ storageKey }).onDuplicateKeyUpdate({ set: { nextAttemptAt: new Date(), leaseUntil: null } });
  return true;
}

export async function processPrivateMediaDeletionQueue(options?: { db?: any; enabled?: boolean; deleteObject?: typeof deletePrivateVideo }): Promise<{ deleted: number; pending: number }> {
  const enabled = options?.enabled ?? PRIVATE_MEDIA_STORAGE_IMPLEMENTED;
  if (!enabled || (!options?.deleteObject && (!ENV.supabaseUrl || !ENV.supabaseServiceRoleKey))) return { deleted: 0, pending: 0 };
  const db = options?.db ?? await getDb();
  if (!db) return { deleted: 0, pending: 0 };
  const deleteObject = options?.deleteObject ?? deletePrivateVideo;
  const now = new Date();
  const due = await db.select({ storageKey: mediaDeletionQueue.storageKey })
    .from(mediaDeletionQueue)
    .where(and(lte(mediaDeletionQueue.nextAttemptAt, now), or(isNull(mediaDeletionQueue.leaseUntil), lt(mediaDeletionQueue.leaseUntil, now))))
    .orderBy(asc(mediaDeletionQueue.nextAttemptAt))
    .limit(BATCH_SIZE);
  let deleted = 0;
  for (const candidate of due) {
    const claimed = await db.transaction(async (tx: any) => {
      const [job] = await tx.select().from(mediaDeletionQueue).where(eq(mediaDeletionQueue.storageKey, candidate.storageKey)).for("update");
      const claimTime = new Date();
      if (!job || job.nextAttemptAt > claimTime || (job.leaseUntil && job.leaseUntil > claimTime)) return null;
      const attempts = job.attempts + 1;
      await tx.update(mediaDeletionQueue).set({ attempts, leaseUntil: new Date(claimTime.getTime() + LEASE_MS) }).where(eq(mediaDeletionQueue.storageKey, candidate.storageKey));
      return { storageKey: job.storageKey as string, attempts };
    });
    if (!claimed) continue;
    try {
      await deleteObject(claimed.storageKey);
      await db.transaction(async (tx: any) => {
        await tx.update(uploads).set({ status: "deleted" }).where(and(eq(uploads.storageKey, claimed.storageKey), eq(uploads.status, "deleting")));
        await tx.delete(mediaDeletionQueue).where(eq(mediaDeletionQueue.storageKey, claimed.storageKey));
      });
      deleted++;
    } catch {
      const delay = Math.min(MAX_RETRY_MS, 1000 * 2 ** Math.min(claimed.attempts, 16));
      await db.update(mediaDeletionQueue).set({
        lastError: "storage_delete_failed",
        leaseUntil: null,
        nextAttemptAt: new Date(Date.now() + delay),
      }).where(eq(mediaDeletionQueue.storageKey, claimed.storageKey));
    }
  }
  const [pending] = await db.select({ count: sql<number>`count(*)`.mapWith(Number) }).from(mediaDeletionQueue);
  return { deleted, pending: pending?.count ?? 0 };
}

export function startPrivateMediaDeletionWorker(): void {
  if (!PRIVATE_MEDIA_STORAGE_IMPLEMENTED || !ENV.supabaseUrl || !ENV.supabaseServiceRoleKey) return;
  let running = false;
  const run = async () => {
    if (running) return;
    running = true;
    try { await processPrivateMediaDeletionQueue(); } catch { /* Keep object names and provider details out of logs. Retry next tick. */ }
    finally { running = false; }
  };
  const timer = setInterval(() => { void run(); }, 30_000);
  timer.unref();
  void run();
}
