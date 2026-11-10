import { and, eq, inArray } from "drizzle-orm";
import type { Express, RequestHandler } from "express";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { projectClips, projects, uploads } from "../../drizzle/schema";
import { getDb } from "../db";
import { createPrivateVideoSignedUrl } from "../supabaseMediaStorage";

const videoTypes = ["video/mp4", "video/webm", "video/quicktime"] as const;
type PublicMediaLookup = (projectId: number, clipId: number) => Promise<string | null>;

export async function lookupPublicVideo(projectId: number, clipId: number, database?: any): Promise<string | null> {
  const db = database ?? await getDb();
  if (!db) throw new Error("Media database unavailable");
  const [row] = await db.select({ storageKey: projectClips.storageKey })
    .from(projectClips)
    .innerJoin(projects, eq(projects.id, projectClips.projectId))
    .innerJoin(uploads, eq(uploads.storageKey, projectClips.storageKey))
    .where(and(
      eq(projects.id, projectId),
      eq(projectClips.id, clipId),
      eq(projects.visibility, "public"),
      eq(uploads.status, "completed"),
      inArray(uploads.mimeType, videoTypes),
    ))
    .limit(1);
  return row?.storageKey ?? null;
}

export function createPrivateMediaHandler(lookup: PublicMediaLookup = async (projectId, clipId) => {
  const key = await lookupPublicVideo(projectId, clipId);
  return key ? createPrivateVideoSignedUrl(key, 30) : null;
}): RequestHandler {
  return async (req, res) => {
    res.setHeader("Cache-Control", "private, no-store");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Frame-Options", "DENY");
    const projectId = Number(req.params.projectId);
    const clipId = Number(req.params.clipId);
    if (!Number.isSafeInteger(projectId) || projectId < 1 || !Number.isSafeInteger(clipId) || clipId < 1) {
      res.status(404).json({ error: "Media not found" });
      return;
    }
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      const signedUrl = await lookup(projectId, clipId);
      if (!signedUrl) {
        res.status(404).json({ error: "Media not found" });
        return;
      }
      const range = req.get("range");
      const ifRange = req.get("if-range");
      const headers = new Headers();
      if (range) headers.set("Range", range);
      if (ifRange) headers.set("If-Range", ifRange);
      const controller = new AbortController();
      timeout = setTimeout(() => controller.abort(), 15 * 60_000);
      timeout.unref();
      res.on("close", () => controller.abort());
      const upstream = await fetch(signedUrl, { method: req.method === "HEAD" ? "HEAD" : "GET", headers, signal: controller.signal });
      if (!upstream.ok || (req.method !== "HEAD" && !upstream.body)) {
        await upstream.body?.cancel();
        res.status(upstream.status === 404 ? 404 : 503).json({ error: "Media is temporarily unavailable" });
        return;
      }
      for (const name of ["content-type", "content-length", "content-range", "accept-ranges", "etag"]) {
        const value = upstream.headers.get(name);
        if (value) res.setHeader(name, value);
      }
      res.status(upstream.status);
      if (req.method === "HEAD") { await upstream.body?.cancel(); res.end(); return; }
      await pipeline(Readable.fromWeb(upstream.body as never), res);
    } catch {
      if (res.headersSent) res.destroy();
      else res.status(503).json({ error: "Media is temporarily unavailable" });
    } finally {
      if (timeout) clearTimeout(timeout);
    }
  };
}

export function registerPrivateMediaRoutes(app: Express): void {
  app.get("/api/network/media/:projectId/:clipId", createPrivateMediaHandler());
}
