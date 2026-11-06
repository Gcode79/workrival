// Browser-free component/hook harness: exercises the actual event handlers and
// effects with fake media elements and timers, not real browser media playback.
import * as React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  StoryPlayer,
  type StoryPlayerClip,
} from "../client/src/components/StoryPlayer";

const hookHarness = vi.hoisted(() => ({ current: null as any }));
vi.mock("react", async importOriginal => {
  const actual = await importOriginal<typeof import("react")>();
  return {
    ...actual,
    useState: (initial: unknown) => hookHarness.current.useState(initial),
    useRef: (initial: unknown) => hookHarness.current.useRef(initial),
    useEffect: (effect: () => unknown, deps?: unknown[]) =>
      hookHarness.current.useEffect(effect, deps),
  };
});

class FakeVideo {
  readyState = 0;
  duration = 10;
  currentTime = 0;
  paused = true;
  muted = false;
  volume = 1;
  load = vi.fn();
  pause = vi.fn(() => {
    this.paused = true;
  });
  play = vi.fn<() => Promise<void>>(() => Promise.resolve());
}

type Element = {
  type: unknown;
  key: string | null;
  props: Record<string, any>;
};
function find(
  node: any,
  predicate: (node: Element) => boolean
): Element | undefined {
  if (!node || typeof node !== "object") return;
  if (predicate(node)) return node;
  const children = node.props?.children;
  for (const child of Array.isArray(children) ? children : [children]) {
    const result = find(child, predicate);
    if (result) return result;
  }
}
function text(node: any): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(text).join("");
  return node?.props ? text(node.props.children) : "";
}

class PlayerHarness {
  slots: any[] = [];
  cursor = 0;
  pending: (() => void)[] = [];
  dirty = false;
  mounted = true;
  tree!: Element;
  video!: FakeVideo;
  videoNode!: Element;
  videoKey: string | null | undefined;
  constructor(public clips: StoryPlayerClip[]) {
    this.flush();
  }
  useState(initial: unknown) {
    const i = this.cursor++;
    if (!this.slots[i])
      this.slots[i] = {
        value:
          typeof initial === "function"
            ? (initial as () => unknown)()
            : initial,
      };
    return [
      this.slots[i].value,
      (next: any) => {
        const old = this.slots[i].value;
        const value = typeof next === "function" ? next(old) : next;
        if (!Object.is(value, old)) {
          this.slots[i].value = value;
          this.dirty = true;
        }
      },
    ];
  }
  useRef(initial: unknown) {
    const i = this.cursor++;
    if (!this.slots[i]) this.slots[i] = { current: initial };
    return this.slots[i];
  }
  useEffect(effect: () => any, deps?: unknown[]) {
    const i = this.cursor++;
    const prior = this.slots[i];
    if (
      !prior ||
      !deps ||
      deps.some((dep, index) => !Object.is(dep, prior.deps[index]))
    ) {
      this.pending.push(() => {
        prior?.cleanup?.();
        this.slots[i] = { deps, cleanup: effect() };
      });
    }
  }
  flush() {
    if (!this.mounted) throw new Error("Already unmounted");
    let iterations = 0;
    do {
      if (++iterations > 20) throw new Error("Excessive rerenders");
      this.dirty = false;
      this.cursor = 0;
      this.pending = [];
      hookHarness.current = this;
      this.tree = StoryPlayer({ clips: this.clips }) as Element;
      const videoNode = find(this.tree, node => node.type === "video");
      if (videoNode) {
        if (videoNode.key !== this.videoKey) this.video = new FakeVideo();
        this.videoKey = videoNode.key;
        this.videoNode = videoNode;
        videoNode.props.ref.current = this.video;
      }
      for (const effect of this.pending) effect();
    } while (this.dirty);
  }
  unmount() {
    this.mounted = false;
    for (const slot of this.slots) slot?.cleanup?.();
    if (this.videoNode) this.videoNode.props.ref.current = null;
  }
  button() {
    return find(this.tree, node => node.type === "button")!;
  }
  alert() {
    return find(this.tree, node => node.props.role === "alert");
  }
  status() {
    return find(this.tree, node => node.props.role === "status");
  }
  click() {
    this.button().props.onClick();
    this.flush();
  }
  event(name: string) {
    this.videoNode.props[name]({ currentTarget: this.video });
    this.flush();
  }
}

const clips: StoryPlayerClip[] = [
  {
    stage: "before",
    url: "first.mp4",
    start: 2,
    end: 5,
    caption: "Original first caption",
  },
  {
    stage: "after",
    url: "second.mp4",
    start: 1,
    end: 4,
    caption: "Original second caption",
  },
];
let player: PlayerHarness | undefined;

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("React", React); // Vitest uses the classic JSX transform in this project.
  vi.stubGlobal(
    "requestAnimationFrame",
    vi.fn(() => 1)
  );
  vi.stubGlobal("cancelAnimationFrame", vi.fn());
});
afterEach(() => {
  if (player?.mounted) player.unmount();
  player = undefined;
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("StoryPlayer bounded loading", () => {
  it("times out once, exposes an accessible retry, and retries with a fresh media element", () => {
    player = new PlayerHarness([clips[0]]);
    player.click();
    const oldVideo = player.video;
    const oldNode = player.videoNode;
    expect(oldVideo.load).toHaveBeenCalledTimes(1);
    expect(player.button().props.disabled).toBe(true);
    expect(text(player.status())).toContain("Loading video");
    player.event("onPause"); // load() may cause a pause; it must not cancel the deadline.
    vi.advanceTimersByTime(29_999);
    player.flush();
    expect(player.button().props.disabled).toBe(true);
    vi.advanceTimersByTime(1);
    player.flush();
    expect(text(player.alert())).toContain("taking too long");
    expect(text(player.button())).toContain("Retry clip");
    expect(player.button().props.disabled).toBe(false);
    expect(text(player.tree)).toContain("Original first caption");
    expect(oldVideo.load).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);

    player.click();
    expect(player.video).not.toBe(oldVideo);
    expect(player.video.load).toHaveBeenCalledTimes(1);
    oldNode.props.onError({ currentTarget: oldVideo });
    oldNode.props.onEnded({ currentTarget: oldVideo });
    oldNode.props.onPlay({ currentTarget: oldVideo });
    player.flush();
    expect(player.button().props.disabled).toBe(true);
    player.video.readyState = 1;
    player.event("onLoadedMetadata");
    expect(player.video.currentTime).toBe(2);
    expect(player.video.play).toHaveBeenCalledTimes(1);
    player.video.paused = false;
    player.event("onPlay");
    expect(text(player.button())).toContain("Pause story");
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(30_000);
    player.flush();
    expect(player.alert()).toBeUndefined();
  });

  it("keeps the deadline after metadata until a play event occurs", () => {
    player = new PlayerHarness([clips[0]]);
    player.click();
    player.video.readyState = 1;
    player.event("onLoadedMetadata");
    expect(player.video.play).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(30_000);
    player.flush();
    expect(text(player.alert())).toContain("taking too long");
    player.event("onPlay");
    expect(text(player.button())).toContain("Retry clip");
    expect(player.video.pause).toHaveBeenCalled();
  });

  it("gives an automatic next clip its own deadline and keeps its trim and caption", () => {
    player = new PlayerHarness(clips);
    player.click();
    vi.advanceTimersByTime(20_000);
    player.flush();
    player.video.readyState = 1;
    player.event("onLoadedMetadata");
    player.video.paused = false;
    player.event("onPlay");
    player.video.currentTime = 5;
    const outgoing = player.videoNode;
    outgoing.props.onTimeUpdate({ currentTarget: player.video });
    outgoing.props.onPlay({ currentTarget: player.video });
    player.flush();
    expect(text(player.tree)).toContain("Original second caption");
    expect(player.button().props.disabled).toBe(true);
    vi.advanceTimersByTime(29_999);
    player.flush();
    expect(player.button().props.disabled).toBe(true);
    vi.advanceTimersByTime(1);
    player.flush();
    expect(text(player.button())).toContain("Retry clip");
    player.click();
    player.video.readyState = 1;
    player.event("onLoadedMetadata");
    expect(player.video.currentTime).toBe(1);
    expect(player.video.play).toHaveBeenCalledTimes(1);
    expect(text(player.tree)).toContain("Original second caption");
  });

  it("clears the timer on timeline changes and unmount", () => {
    player = new PlayerHarness([clips[0]]);
    player.click();
    expect(vi.getTimerCount()).toBe(1);
    vi.advanceTimersByTime(10_000);
    player.flush();
    player.clips = [{ ...clips[0] }];
    player.flush();
    vi.advanceTimersByTime(19_999);
    player.flush();
    expect(player.button().props.disabled).toBe(true);
    expect(vi.getTimerCount()).toBe(1);
    vi.advanceTimersByTime(1);
    player.flush();
    expect(text(player.button())).toContain("Retry clip");
    player.click();
    expect(vi.getTimerCount()).toBe(1);
    player.clips = [clips[1]];
    player.flush();
    expect(vi.getTimerCount()).toBe(0);
    expect(text(player.button())).toContain("Play story");
    vi.advanceTimersByTime(30_000);
    player.flush();
    expect(player.alert()).toBeUndefined();
    player.click();
    expect(vi.getTimerCount()).toBe(1);
    player.unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("ignores a pending play rejection after unmount", async () => {
    player = new PlayerHarness([clips[0]]);
    let reject!: (reason: Error) => void;
    player.video.readyState = 1;
    player.video.play.mockReturnValueOnce(
      new Promise<void>((_, fail) => {
        reject = fail;
      })
    );
    player.click();
    expect(vi.getTimerCount()).toBe(1);
    player.dirty = false;
    player.unmount();
    reject(new Error("late rejection"));
    await Promise.resolve();
    expect(player.dirty).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("clears the timer for media and invalid-trim errors", () => {
    player = new PlayerHarness([clips[0]]);
    player.click();
    player.event("onError");
    expect(text(player.alert())).toContain("could not be loaded");
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(30_000);
    player.flush();
    expect(text(player.alert())).toContain("could not be loaded");
    player.click();
    player.video.readyState = 1;
    player.video.duration = 3;
    player.event("onLoadedMetadata");
    expect(text(player.alert())).toContain("trim points");
    expect(player.video.play).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("handles rejected play requests and ignores a rejection from an expired attempt", async () => {
    player = new PlayerHarness([clips[0]]);
    let reject!: (reason: Error) => void;
    player.video.readyState = 1;
    player.video.play.mockReturnValueOnce(
      new Promise<void>((_, fail) => {
        reject = fail;
      })
    );
    player.click();
    expect(player.button().props.disabled).toBe(true);
    vi.advanceTimersByTime(30_000);
    player.flush();
    reject(new Error("late rejection"));
    await Promise.resolve();
    player.flush();
    expect(text(player.alert())).toContain("taking too long");
    expect(text(player.button())).toContain("Retry clip");
    player.click();
    player.video.play.mockRejectedValueOnce(new Error("autoplay denied"));
    player.video.readyState = 1;
    player.event("onLoadedMetadata");
    await Promise.resolve();
    player.flush();
    expect(text(player.alert())).toContain("paused by your browser");
    expect(text(player.button())).toContain("Continue story");
    expect(vi.getTimerCount()).toBe(0);
  });
});
