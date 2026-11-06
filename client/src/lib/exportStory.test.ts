// Run with: pnpm exec tsx client/src/lib/exportStory.test.ts
// These are API mocks, not an end-to-end browser or codec test.
import assert from "node:assert/strict";
import { exportStory, shareExport, type ExportClip } from "./exportStory";

type Scenario = {
  mp4?: boolean;
  audio?: boolean;
  playFails?: boolean;
  recorderFails?: boolean;
  empty?: boolean;
  earlyEnd?: boolean;
  tainted?: boolean;
};

function setup(options: Scenario = {}) {
  const stats = {
    created: [] as string[], revoked: [] as string[], stopped: 0, closed: 0,
    paused: 0, resumed: 0, played: 0, connected: 0, downloaded: 0,
    draws: [] as number[][], recorders: [] as FakeRecorder[],
  };
  let videoNumber = 0;
  class FakeTrack extends EventTarget {
    readyState = "live";
    constructor(public kind: string) { super(); }
    stop() { if (this.readyState === "live") { this.readyState = "ended"; stats.stopped++; } }
  }
  class FakeStream {
    constructor(public tracks: FakeTrack[] = []) {}
    getTracks() { return this.tracks; }
    getVideoTracks() { return this.tracks.filter(t => t.kind === "video"); }
    getAudioTracks() { return this.tracks.filter(t => t.kind === "audio"); }
  }
  class FakeVideo extends EventTarget {
    preload = ""; playsInline = false; muted = false; src = ""; readyState = 0;
    seeking = false; duration = 10; error = null; videoWidth: number; videoHeight: number;
    private time = 0; private started = 0; private playing = false;
    constructor() {
      super();
      this.videoWidth = videoNumber % 2 ? 360 : 640;
      this.videoHeight = videoNumber++ % 2 ? 640 : 360;
    }
    get currentTime() { return this.playing ? this.time + (performance.now() - this.started) / 1000 : this.time; }
    set currentTime(value: number) { this.time = value; }
    get ended() { return !!options.earlyEnd || this.currentTime >= this.duration; }
    load() { if (this.src) { this.readyState = 2; this.dispatchEvent(new Event("loadedmetadata")); } }
    removeAttribute(name: string) { if (name === "src") this.src = ""; }
    play() {
      stats.played++;
      if (options.playFails) return Promise.reject(new Error("NotAllowedError"));
      this.playing = true; this.started = performance.now();
      return Promise.resolve();
    }
    pause() { if (this.playing) { this.time = this.currentTime; this.playing = false; } }
  }
  class FakeCanvas {
    width = 0; height = 0;
    getContext() {
      return {
        fillStyle: "", fillRect() {},
        drawImage: (_video: unknown, ...rect: number[]) => stats.draws.push(rect),
        getImageData: () => { if (options.tainted) throw new Error("SecurityError"); return {}; },
      };
    }
    captureStream() { return new FakeStream([new FakeTrack("video")]); }
  }
  class FakeRecorder extends EventTarget {
    static isTypeSupported(type: string) { return options.mp4 ? type.startsWith("video/mp4") : type.startsWith("video/webm"); }
    state = "inactive"; mimeType: string;
    constructor(_stream: FakeStream, config?: { mimeType?: string }) {
      super(); this.mimeType = config?.mimeType ?? (options.mp4 ? "video/mp4" : "video/webm");
      stats.recorders.push(this);
    }
    start() {
      this.state = "recording";
      queueMicrotask(() => {
        if (options.recorderFails) {
          const event = new Event("error");
          Object.defineProperty(event, "error", { value: new Error("encoder error") });
          this.dispatchEvent(event);
        } else this.dispatchEvent(new Event("start"));
      });
    }
    pause() { this.state = "paused"; stats.paused++; queueMicrotask(() => this.dispatchEvent(new Event("pause"))); }
    resume() { this.state = "recording"; stats.resumed++; queueMicrotask(() => this.dispatchEvent(new Event("resume"))); }
    stop() {
      this.state = "inactive";
      queueMicrotask(() => {
        const event = new Event("dataavailable");
        Object.defineProperty(event, "data", { value: new Blob(options.empty ? [] : ["encoded"], { type: this.mimeType }) });
        this.dispatchEvent(event);
        this.dispatchEvent(new Event("stop"));
      });
    }
  }
  class FakeAudioContext extends EventTarget {
    state = "running";
    resume() { this.state = "running"; return Promise.resolve(); }
    close() { this.state = "closed"; stats.closed++; return Promise.resolve(); }
    createMediaStreamDestination() { return { stream: new FakeStream([new FakeTrack("audio")]) }; }
    createMediaElementSource() { return { connect() { stats.connected++; }, disconnect() {} }; }
  }
  class FakeDocument extends EventTarget {
    visibilityState = "visible";
    body = { appendChild() {} };
    createElement(tag: string) {
      if (tag === "video") return new FakeVideo();
      if (tag === "canvas") return new FakeCanvas();
      if (tag === "a") return { href: "", download: "", style: {}, click() { stats.downloaded++; }, remove() {} };
      throw new Error(`Unexpected element ${tag}`);
    }
  }
  Object.defineProperty(globalThis, "window", { configurable: true, value: options.audio ? { AudioContext: FakeAudioContext } : {} });
  Object.defineProperty(globalThis, "document", { configurable: true, value: new FakeDocument() });
  Object.defineProperty(globalThis, "MediaStream", { configurable: true, value: FakeStream });
  Object.defineProperty(globalThis, "MediaRecorder", { configurable: true, value: FakeRecorder });
  URL.createObjectURL = () => { const url = `blob:mock-${stats.created.length}`; stats.created.push(url); return url; };
  URL.revokeObjectURL = (url: string) => { stats.revoked.push(url); };
  return stats;
}

const makeClip = (name: string, start = 0, end = 0.06): ExportClip => ({
  file: new File(["original"], name, { type: "video/mp4" }), start, end, stage: "before",
});
const test = async (name: string, fn: () => Promise<void>) => {
  try { await fn(); console.log(`PASS ${name}`); }
  catch (error) { console.error(`FAIL ${name}`, error); process.exitCode = 1; }
};

await test("exports two clips in order, fits without cropping, retains audio, and cleans up", async () => {
  const stats = setup({ audio: true });
  const progress: number[] = [];
  const result = await exportStory([makeClip("landscape.mp4"), { ...makeClip("portrait.mp4"), stage: "after" }], p => progress.push(p));
  assert.equal(result.name, "work-story.webm");
  assert.equal(result.type, "video/webm");
  assert(result.size > 0);
  assert.equal(stats.played, 2);
  assert.equal(stats.paused, 1);
  assert.equal(stats.resumed, 1);
  assert.equal(stats.connected, 2);
  assert.equal(stats.closed, 1);
  assert.equal(stats.stopped, 2);
  assert.deepEqual(stats.revoked, stats.created);
  assert(stats.draws.some(([x, y, w, h]) => x > 0 && y === 0 && w < 640 && h === 360), "portrait should be fully fit inside the landscape canvas");
  assert.equal(progress[0], 0);
  assert.equal(progress.at(-1), 1);
  assert(progress.every((p, i) => p >= 0 && p <= 1 && (!i || p >= progress[i - 1])));
});

await test("chooses an MP4 filename and type when only MP4 is supported", async () => {
  setup({ mp4: true });
  const result = await exportStory([makeClip("input.mp4")]);
  assert.equal(result.name, "work-story.mp4");
  assert.equal(result.type, "video/mp4");
});

await test("rejects invalid, empty, and out-of-range trims", async () => {
  const stats = setup();
  await assert.rejects(() => exportStory([]), /at least one/);
  await assert.rejects(() => exportStory([makeClip("bad", 1, 1)]), /trim/);
  await assert.rejects(() => exportStory([makeClip("bad", 0, Infinity)]), /trim/);
  await assert.rejects(() => exportStory([makeClip("bad", 0, 11)]), /outside/);
  assert.deepEqual(stats.revoked, stats.created);
});

await test("rejects autoplay failure and releases the recorder, track, and object URL", async () => {
  const stats = setup({ audio: true, playFails: true });
  const progress: number[] = [];
  await assert.rejects(() => exportStory([makeClip("blocked")], p => progress.push(p)), /playback could not start/i);
  assert.deepEqual(stats.revoked, stats.created);
  assert.equal(stats.stopped, 2);
  assert.equal(stats.closed, 1);
  assert.equal(stats.recorders[0].state, "inactive");
  assert(!progress.includes(1));
});

await test("rejects recorder errors, premature ending, empty output, and tainted frames", async () => {
  for (const [options, message] of [
    [{ recorderFails: true }, /recording failed/i],
    [{ earlyEnd: true }, /ended before/i],
    [{ empty: true }, /non-empty/i],
    [{ tainted: true }, /capture the video frame/i],
  ] as [Scenario, RegExp][]) {
    const stats = setup(options);
    await assert.rejects(() => exportStory([makeClip("failure")]), message);
    assert.deepEqual(stats.revoked, stats.created);
  }
});

await test("uses native file sharing or starts a fallback download, never direct publishing", async () => {
  const stats = setup();
  const file = new File(["encoded"], "story.webm", { type: "video/webm" });
  let shared = false;
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: {
    canShare: ({ files }: { files: File[] }) => files[0] === file,
    share: async () => { shared = true; },
  } });
  assert.equal(await shareExport(file), "share-opened");
  assert(shared);
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: {} });
  const realSetTimeout = globalThis.setTimeout;
  globalThis.setTimeout = ((fn: () => void) => { fn(); return 0; }) as typeof setTimeout;
  try { assert.equal(await shareExport(file), "download-started"); }
  finally { globalThis.setTimeout = realSetTimeout; }
  assert.equal(stats.downloaded, 1);
  assert.deepEqual(stats.revoked, stats.created);
});
