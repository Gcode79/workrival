import { afterEach, describe, expect, it, vi } from "vitest";
import express from "express";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { registerTusRoutes } from "./tusRoutes";
import { MAX_TUS_FILE_BYTES, SUPABASE_TUS_CHUNK_BYTES } from "../supabaseTus";

const uploadId = "123e4567-e89b-42d3-a456-426614174000";
const sessionUrl = "https://project-ref.storage.supabase.co/storage/v1/upload/resumable/session-private";
const byteLength = SUPABASE_TUS_CHUNK_BYTES + 1;

type TestRow = {
  userId: number;
  uploadId: string;
  storageKey: string;
  mimeType: "video/mp4";
  byteLength: number;
  status: "reserved" | "completed" | "deleting" | "deleted";
  tusSessionUrl: string | null;
  tusSignatureVerified: boolean;
  tusFirstChunkSha256: string | null;
};

function makeRow(overrides: Partial<TestRow> = {}): TestRow {
  return {
    userId: 7,
    uploadId,
    storageKey: `uploads/7/${uploadId}.mp4`,
    mimeType: "video/mp4",
    byteLength,
    status: "reserved",
    tusSessionUrl: sessionUrl,
    tusSignatureVerified: false,
    tusFirstChunkSha256: null,
    ...overrides,
  };
}

function makeDatabase(row: TestRow, visibleToQueryOwner = true) {
  const builder = {
    from() { return this; },
    where() { return this; },
    for() { return this; },
    async limit() { return visibleToQueryOwner ? [row] : []; },
  };
  const database: any = {};
  Object.assign(database, {
    select: vi.fn(() => builder),
    update: vi.fn(() => ({
      set(values: Partial<TestRow>) {
        Object.assign(row, values);
        return { where: async () => [{ affectedRows: 1 }] };
      },
    })),
    transaction: async (fn: (tx: any) => Promise<unknown>) => fn(database),
  });
  return database;
}

async function withServer<T>(deps: Parameters<typeof registerTusRoutes>[1], run: (origin: string) => Promise<T>) {
  const app = express();
  registerTusRoutes(app, deps);
  const server = createServer(app);
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try { return await run(origin); }
  finally { await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); }
}

function firstMp4Chunk(): Uint8Array {
  const bytes = new Uint8Array(SUPABASE_TUS_CHUNK_BYTES);
  bytes[3] = 24;
  bytes.set([0x66, 0x74, 0x79, 0x70], 4); // ftyp
  bytes.set([0x69, 0x73, 0x6f, 0x6d], 8); // isom
  bytes.set([0x69, 0x73, 0x6f, 0x6d], 16);
  return bytes;
}

function tusHeaders(extra: Record<string, string> = {}) {
  return { "Tus-Resumable": "1.0.0", "Sec-Fetch-Site": "same-origin", ...extra };
}

afterEach(() => vi.unstubAllGlobals());

describe("same-origin private TUS relay", () => {
  it("keeps creation closed before auth, database, or provider access when the feature flag is off", async () => {
    const authenticate = vi.fn(async () => ({ id: 7 }));
    const database = vi.fn();
    const createSession = vi.fn();
    await withServer({ mediaReady: () => false, authenticate, database: database as never, createSession: createSession as never }, async origin => {
      const response = await fetch(`${origin}/api/network/uploads`, { method: "POST", headers: tusHeaders() });
      expect(response.status).toBe(503);
      expect(response.headers.get("cache-control")).toBe("private, no-store");
      expect(authenticate).not.toHaveBeenCalled();
      expect(database).not.toHaveBeenCalled();
      expect(createSession).not.toHaveBeenCalled();
    });
  });

  it("rejects cross-site browser fetches before authentication", async () => {
    const authenticate = vi.fn(async () => ({ id: 7 }));
    await withServer({ mediaReady: () => true, authenticate }, async origin => {
      const response = await fetch(`${origin}/api/network/uploads`, { method: "POST", headers: tusHeaders({ "Sec-Fetch-Site": "cross-site" }) });
      expect(response.status).toBe(403);
      expect(authenticate).not.toHaveBeenCalled();
    });
  });

  it("stores the provider session server-side and returns only an opaque same-origin Location", async () => {
    const row = makeRow({ tusSessionUrl: null });
    const database = makeDatabase(row);
    const createSession = vi.fn(async () => sessionUrl);
    await withServer({ mediaReady: () => true, authenticate: async () => ({ id: 7 }), database: (async () => database) as never, createSession }, async origin => {
      const response = await fetch(`${origin}/api/network/uploads`, {
        method: "POST",
        headers: tusHeaders({
          "Upload-Length": String(byteLength),
          "Upload-Metadata": `uploadId ${Buffer.from(uploadId).toString("base64")}`,
        }),
      });
      expect(response.status).toBe(201);
      expect(response.headers.get("location")).toBe(`/api/network/uploads/${uploadId}`);
      expect(response.headers.get("upload-offset")).toBe("0");
      expect(response.headers.get("tus-resumable")).toBe("1.0.0");
      expect(await response.text()).toBe("");
      expect(row.tusSessionUrl).toBe(sessionUrl);
      expect(String(response.headers)).not.toContain("supabase");
      expect(createSession).toHaveBeenCalledWith(row.storageKey, "video/mp4", byteLength);
    });
  });

  it("accepts the 20 MiB TUS maximum and rejects larger reservations before external access", async () => {
    const row = makeRow({ byteLength: MAX_TUS_FILE_BYTES, tusSessionUrl: null });
    const database = makeDatabase(row);
    const createSession = vi.fn(async () => sessionUrl);
    await withServer({ mediaReady: () => true, authenticate: async () => ({ id: 7 }), database: (async () => database) as never, createSession }, async origin => {
      const response = await fetch(`${origin}/api/network/uploads`, {
        method: "POST",
        headers: tusHeaders({
          "Upload-Length": String(MAX_TUS_FILE_BYTES),
          "Upload-Metadata": `uploadId ${Buffer.from(uploadId).toString("base64")}`,
        }),
      });
      expect(response.status).toBe(201);
      expect(createSession).toHaveBeenCalledWith(row.storageKey, "video/mp4", MAX_TUS_FILE_BYTES);
    });

    const authenticate = vi.fn();
    const getDatabase = vi.fn();
    const oversizedSession = vi.fn();
    await withServer({ mediaReady: () => true, authenticate, database: getDatabase as never, createSession: oversizedSession as never }, async origin => {
      const response = await fetch(`${origin}/api/network/uploads`, {
        method: "POST",
        headers: tusHeaders({
          "Upload-Length": String(MAX_TUS_FILE_BYTES + 1),
          "Upload-Metadata": `uploadId ${Buffer.from(uploadId).toString("base64")}`,
        }),
      });
      expect(response.status).toBe(400);
      expect(authenticate).not.toHaveBeenCalled();
      expect(getDatabase).not.toHaveBeenCalled();
      expect(oversizedSession).not.toHaveBeenCalled();
    });
  });

  it("reports authenticated progress and relays a fixed 6 MiB first chunk only after signature validation", async () => {
    const row = makeRow();
    const database = makeDatabase(row);
    const progress = { offset: 0, length: byteLength };
    const getProgress = vi.fn(async () => ({ ...progress }));
    const patch = vi.fn(async (_url: string, offset: number, bytes: Uint8Array) => {
      progress.offset = offset + bytes.byteLength;
      return { status: 204 as const, offset: progress.offset };
    });
    await withServer({ mediaReady: () => true, authenticate: async () => ({ id: 7 }), database: (async () => database) as never, progress: getProgress, patch: patch as never }, async origin => {
      const head = await fetch(`${origin}/api/network/uploads/${uploadId}`, { method: "HEAD", headers: tusHeaders() });
      expect(head.status).toBe(200);
      expect(head.headers.get("upload-length")).toBe(String(byteLength));
      expect(head.headers.get("upload-offset")).toBe("0");

      const response = await fetch(`${origin}/api/network/uploads/${uploadId}`, {
        method: "PATCH",
        headers: tusHeaders({ "Content-Type": "application/offset+octet-stream", "Upload-Offset": "0" }),
        body: new Blob([firstMp4Chunk().buffer as ArrayBuffer]),
      });
      expect(response.status).toBe(204);
      expect(response.headers.get("upload-offset")).toBe(String(SUPABASE_TUS_CHUNK_BYTES));
      expect(patch).toHaveBeenCalledTimes(1);
      expect(patch.mock.calls[0]?.[1]).toBe(0);
      expect(patch.mock.calls[0]?.[2].byteLength).toBe(SUPABASE_TUS_CHUNK_BYTES);
      expect(row.tusSignatureVerified).toBe(true);
      expect(row.tusFirstChunkSha256).toMatch(/^[0-9a-f]{64}$/);
    });
  });

  it("rejects a different retry at offset zero and never patches an invalid video signature", async () => {
    const row = makeRow({ tusSignatureVerified: true, tusFirstChunkSha256: "a".repeat(64) });
    const database = makeDatabase(row);
    const progress = vi.fn(async () => ({ offset: 0, length: byteLength }));
    const patch = vi.fn();
    const validButDifferent = firstMp4Chunk();
    validButDifferent[30] = 1;
    await withServer({ mediaReady: () => true, authenticate: async () => ({ id: 7 }), database: (async () => database) as never, progress, patch: patch as never }, async origin => {
      const response = await fetch(`${origin}/api/network/uploads/${uploadId}`, {
        method: "PATCH",
        headers: tusHeaders({ "Content-Type": "application/offset+octet-stream", "Upload-Offset": "0" }),
        body: new Blob([validButDifferent.buffer as ArrayBuffer]),
      });
      expect(response.status).toBe(409);
      expect(patch).not.toHaveBeenCalled();
    });
  });

  it("does not reveal an upload session to a different signed-in member", async () => {
    const row = makeRow();
    const database = makeDatabase(row, false);
    const patch = vi.fn();
    await withServer({ mediaReady: () => true, authenticate: async () => ({ id: 99 }), database: (async () => database) as never, patch: patch as never }, async origin => {
      const response = await fetch(`${origin}/api/network/uploads/${uploadId}`, {
        method: "PATCH",
        headers: tusHeaders({ "Content-Type": "application/offset+octet-stream", "Upload-Offset": "0" }),
        body: new Blob(["unknown"]),
      });
      expect(response.status).toBe(404);
      expect(patch).not.toHaveBeenCalled();
      expect(await response.text()).not.toContain(sessionUrl);
    });
  });
});
