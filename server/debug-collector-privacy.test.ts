import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { build, createServer, preview } from "vite";

const projectRoot = path.resolve(import.meta.dirname, "..");
let fixtureRoot: string;
let configFile: string;

// Each test gets its own real configuration, HTML, collector, cache, and build
// output. Even a broken collector is kept away from existing project logs.
beforeEach(async () => {
  fixtureRoot = await fs.promises.mkdtemp(path.join(os.tmpdir(), "workstory-debug-privacy-"));
  configFile = path.join(fixtureRoot, "vite.config.ts");
  await fs.promises.mkdir(path.join(fixtureRoot, "server/_core"), { recursive: true });
  await fs.promises.mkdir(path.join(fixtureRoot, "client/public/__manus__"), { recursive: true });
  await fs.promises.mkdir(path.join(fixtureRoot, "client/src"), { recursive: true });
  for (const relativePath of [
    "vite.config.ts",
    "server/_core/publicConfig.ts",
    "client/index.html",
    "client/public/__manus__/debug-collector.js",
  ]) {
    await fs.promises.copyFile(path.join(projectRoot, relativePath), path.join(fixtureRoot, relativePath));
  }
  await fs.promises.writeFile(path.join(fixtureRoot, "package.json"), '{"type":"module"}\n');
  await fs.promises.writeFile(path.join(fixtureRoot, "client/src/main.tsx"), "export {};\n");
  await fs.promises.symlink(path.join(projectRoot, "node_modules"), path.join(fixtureRoot, "node_modules"), "dir");
  for (const name of ["MANUS_PROJECT_ID", "MANUS_OAUTH_PORTAL_URL", "MANUS_API_URL", "MANUS_API_BROWSER_KEY"]) {
    vi.stubEnv(name, "");
  }
}, 30_000);

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  // Never remove a directory in which a regression might have created logs.
  if (fixtureRoot && !fs.existsSync(path.join(fixtureRoot, ".manus-logs"))) {
    // Vite may finish deleting an optimizer temp file just after server.close().
    // Retry only this known transient filesystem race; keep the privacy guard.
    await fs.promises.rm(fixtureRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
  fixtureRoot = "";
});

function localUrl(server: { address(): string | AddressInfo | null }): string {
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Vite did not bind a local TCP port");
  return `http://127.0.0.1:${address.port}`;
}

function isDiagnosticLogPath(file: fs.PathOrFileDescriptor): boolean {
  if (typeof file === "number") return false;
  if (file instanceof URL && file.protocol !== "file:") return false;
  const filename = file instanceof URL ? fileURLToPath(file) : file.toString();
  return path.resolve(filename).split(path.sep).includes(".manus-logs");
}

function blockDiagnosticWrites() {
  const originalAppend = fs.appendFileSync;
  const originalWrite = fs.writeFileSync;
  const attempts: fs.PathOrFileDescriptor[] = [];
  const block = (file: fs.PathOrFileDescriptor) => {
    if (isDiagnosticLogPath(file)) {
      attempts.push(file);
      throw new Error("Test blocked a debug log write");
    }
  };
  // Only intercept diagnostic paths; Vite's optimizer and unrelated concurrent
  // work are allowed to write normally. The legacy writer uses these sync APIs.
  const append = vi.spyOn(fs, "appendFileSync").mockImplementation((file, data, options) => {
    block(file);
    return originalAppend(file, data, options);
  });
  const write = vi.spyOn(fs, "writeFileSync").mockImplementation((file, data, options) => {
    block(file);
    return originalWrite(file, data, options);
  });
  return {
    attempts,
    restore() {
      append.mockRestore();
      write.mockRestore();
    },
  };
}

async function assertNoLogEndpoint(baseUrl: string) {
  // Block the old synchronous writer before it can persist even synthetic data.
  // A separately checked attempt and non-404 response both expose a regression.
  const guard = blockDiagnosticWrites();
  try {
    const fakePayload = JSON.stringify({
      networkRequests: [{ request: { headers: { authorization: "synthetic-value" }, body: "synthetic-body" }, response: { body: "synthetic-document-prefix" } }],
      consoleLogs: [{ message: "synthetic-console" }],
      sessionEvents: [{ value: "synthetic-input" }],
    });
    for (const endpoint of ["/__manus__/logs", "/__manus__/logs?test=1", "/__manus__/logs/nested"]) {
      const response = await fetch(`${baseUrl}${endpoint}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: fakePayload,
      });
      expect(response.status, endpoint).toBe(404);
    }
    expect(guard.attempts).toEqual([]);
    expect(fs.existsSync(path.join(fixtureRoot, ".manus-logs"))).toBe(false);
  } finally {
    guard.restore();
  }
}

async function assertCollectorIsInert(source: string) {
  for (const mutableFlag of [false, true]) {
    const readHeaders = vi.fn(() => ({ authorization: "synthetic-token", cookie: "synthetic-cookie" }));
    const readRequestBody = vi.fn(() => "synthetic-request-body");
    const readResponseBody = vi.fn(() => "synthetic-response-body");
    const request = {
      url: "/private-resource",
      get headers() { return readHeaders(); },
      get body() { return readRequestBody(); },
    };
    const response = {
      get body() { return readResponseBody(); },
      clone: vi.fn(),
      text: vi.fn(),
      json: vi.fn(),
    };
    const fetchSpy = vi.fn(async (_request: unknown) => response);
    const beaconSpy = vi.fn();
    const timerSpy = vi.fn();
    const windowListener = vi.fn();
    const documentListener = vi.fn();
    class FakeXHR {
      open(_method: string, _url: string) {}
      setRequestHeader(_name: string, _value: string) {}
      send(_body: string) {}
    }
    const open = FakeXHR.prototype.open;
    const setRequestHeader = FakeXHR.prototype.setRequestHeader;
    const send = FakeXHR.prototype.send;
    const window = { fetch: fetchSpy, XMLHttpRequest: FakeXHR, addEventListener: windowListener, __MANUS_DEBUG_COLLECTOR__: mutableFlag };
    const consoleMethods = { log: vi.fn(), debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const originalConsoleMethods = { ...consoleMethods };
    vm.runInNewContext(source, {
      window,
      document: { addEventListener: documentListener },
      navigator: { sendBeacon: beaconSpy },
      XMLHttpRequest: FakeXHR,
      console: consoleMethods,
      setInterval: timerSpy,
    }, { timeout: 1_000 });
    expect(window.fetch).toBe(fetchSpy);
    expect(window.__MANUS_DEBUG_COLLECTOR__).toBe(mutableFlag);
    expect(FakeXHR.prototype.open).toBe(open);
    expect(FakeXHR.prototype.setRequestHeader).toBe(setRequestHeader);
    expect(FakeXHR.prototype.send).toBe(send);
    expect(consoleMethods).toEqual(originalConsoleMethods);
    for (const spy of [fetchSpy, beaconSpy, timerSpy, windowListener, documentListener]) expect(spy).not.toHaveBeenCalled();

    // Exercise realistic sensitive requests, rather than merely searching the
    // script text. A collector must not inspect or transmit their data.
    expect(await window.fetch(request)).toBe(response);
    const xhr = new FakeXHR();
    xhr.open("POST", "/private-resource");
    xhr.setRequestHeader("Authorization", "synthetic-token");
    xhr.send("synthetic-xhr-body");
    await Promise.resolve();
    expect(fetchSpy).toHaveBeenCalledOnce();
    expect(fetchSpy.mock.calls[0][0]).toBe(request);
    for (const spy of [readHeaders, readRequestBody, readResponseBody, response.clone, response.text, response.json, beaconSpy, timerSpy, windowListener, documentListener]) {
      expect(spy).not.toHaveBeenCalled();
    }
  }
}

describe("debug collector privacy", () => {
  it("blocks diagnostic writes but allows Vite cache writes", async () => {
    const cacheFile = path.join(fixtureRoot, ".vite-cache", "package.json");
    const logFile = path.join(fixtureRoot, ".manus-logs", "networkRequests.log");
    await fs.promises.mkdir(path.dirname(cacheFile), { recursive: true });
    const guard = blockDiagnosticWrites();
    try {
      fs.writeFileSync(cacheFile, '{"type":"module"}');
      expect(fs.readFileSync(cacheFile, "utf8")).toBe('{"type":"module"}');
      expect(() => fs.appendFileSync(logFile, "synthetic data")).toThrow("Test blocked a debug log write");
      expect(() => fs.writeFileSync(new URL(`file://${logFile}`), "synthetic data")).toThrow("Test blocked a debug log write");
      expect(guard.attempts).toHaveLength(2);
      expect(fs.existsSync(path.join(fixtureRoot, ".manus-logs"))).toBe(false);
    } finally {
      guard.restore();
    }
  });

  it.each([
    ["development", "development"],
    ["production", "development"],
    ["development", "preview"],
  ])("does not inject or accept logs with NODE_ENV=%s and Vite mode=%s", async (nodeEnv, mode) => {
    vi.stubEnv("NODE_ENV", nodeEnv);
    const server = await createServer({
      configFile,
      mode,
      logLevel: "silent",
      cacheDir: path.join(fixtureRoot, ".vite-cache"),
      server: { host: "127.0.0.1", port: 0, hmr: false },
    });
    try {
      await server.listen();
      if (!server.httpServer) throw new Error("No Vite HTTP server");
      const baseUrl = localUrl(server.httpServer);
      const page = await fetch(`${baseUrl}/`);
      expect(page.status).toBe(200);
      const html = await page.text();
      expect(html).toContain("/@vite/client");
      expect(html).not.toContain("debug-collector.js");
      const platformConfig = await fetch(`${baseUrl}/api/platform/config.js`);
      expect(platformConfig.status).toBe(200);
      expect(platformConfig.headers.get("content-type")).toContain("javascript");
      expect(await platformConfig.text()).toContain("window.__MANUS_CONFIG__=");
      const collector = await fetch(`${baseUrl}/__manus__/debug-collector.js`);
      expect(collector.status).toBe(200);
      await assertCollectorIsInert(await collector.text());
      await assertNoLogEndpoint(baseUrl);
    } finally {
      await server.close();
    }
  }, 30_000);

  it("keeps a built Preview free of the collector and log endpoint even with NODE_ENV=development", async () => {
    vi.stubEnv("NODE_ENV", "development");
    await build({ configFile, mode: "preview", logLevel: "silent", cacheDir: path.join(fixtureRoot, ".vite-cache") });
    const server = await preview({
      configFile,
      mode: "preview",
      logLevel: "silent",
      cacheDir: path.join(fixtureRoot, ".vite-cache"),
      preview: { host: "127.0.0.1", port: 0 },
    });
    try {
      const baseUrl = localUrl(server.httpServer);
      const page = await fetch(`${baseUrl}/`);
      expect(page.status).toBe(200);
      expect(await page.text()).not.toContain("debug-collector.js");
      const collector = await fetch(`${baseUrl}/__manus__/debug-collector.js`);
      expect(collector.status).toBe(200);
      await assertCollectorIsInert(await collector.text());
      const platformConfig = await fetch(`${baseUrl}/api/platform/config.js`);
      expect(platformConfig.status).toBe(200);
      expect(await platformConfig.text()).toContain("window.__MANUS_CONFIG__=");
      await assertNoLogEndpoint(baseUrl);
    } finally {
      await new Promise<void>((resolve, reject) => server.httpServer.close(error => error ? reject(error) : resolve()));
    }
  }, 30_000);
});
