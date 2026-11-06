import { useEffect, useRef, useState } from "react";
import { Pause, Play, RotateCcw } from "lucide-react";
import type { StageName } from "./StoryEditor";
import "./StoryEditor.css";

export interface StoryPlayerClip {
  stage: StageName;
  url: string;
  start: number;
  end: number;
  caption?: string | null;
}

export interface StoryPlayerProps {
  /** Clips play in the order supplied; start and end are seconds in the original video. */
  clips: StoryPlayerClip[];
}

const stageLabel: Record<StageName, string> = {
  before: "Before",
  process: "Process",
  after: "After",
};

type PlayerStatus =
  | "ready"
  | "loading"
  | "playing"
  | "paused"
  | "ended"
  | "error";

// Allow time for a slow mobile connection without leaving controls disabled forever.
const LOAD_TIMEOUT_MS = 30_000;

/** Plays the selected portions of the originals without producing an exported video. */
export function StoryPlayer({ clips }: StoryPlayerProps) {
  const [index, setIndex] = useState(0);
  const [status, setStatus] = useState<PlayerStatus>("ready");
  const [error, setError] = useState("");
  const [retryCount, setRetryCount] = useState(0);
  const videoRef = useRef<HTMLVideoElement>(null);
  const frameRef = useRef<number | null>(null);
  const loadingTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const playRequestRef = useRef(0);
  const ignoreMediaRef = useRef(false);
  const continueRef = useRef(false);
  const transitioningRef = useRef(false);
  const volumeRef = useRef(1);
  const mutedRef = useRef(false);
  const clip = clips[index];

  // A stable key prevents a newly allocated clips array from interrupting playback.
  const timelineKey = JSON.stringify(
    clips.map(({ stage, url, start, end, caption }) => [
      stage,
      url,
      start,
      end,
      caption,
    ])
  );

  function stopClock() {
    if (frameRef.current !== null) cancelAnimationFrame(frameRef.current);
    frameRef.current = null;
  }

  function stopLoadingTimer() {
    if (loadingTimerRef.current !== null) clearTimeout(loadingTimerRef.current);
    loadingTimerRef.current = null;
  }

  function fail(message: string) {
    stopClock();
    stopLoadingTimer();
    playRequestRef.current++;
    ignoreMediaRef.current = true;
    continueRef.current = false;
    transitioningRef.current = false;
    videoRef.current?.pause();
    setStatus("error");
    setError(message);
  }

  useEffect(() => {
    stopClock();
    stopLoadingTimer();
    playRequestRef.current++;
    ignoreMediaRef.current = false;
    continueRef.current = false;
    transitioningRef.current = false;
    const video = videoRef.current;
    video?.pause();
    if (index === 0 && video && video.readyState >= 1 && clips[0]) {
      try {
        video.currentTime = clips[0].start;
      } catch {
        // The next playback attempt will cue the first clip.
      }
    }
    setIndex(0);
    setStatus("ready");
    setError("");
    return () => {
      stopClock();
      stopLoadingTimer();
      playRequestRef.current++;
      ignoreMediaRef.current = true;
    };
    // Reset only when the actual timeline changes, not when its array identity changes.
  }, [timelineKey]);

  useEffect(() => {
    if (status !== "loading") return;
    const timer = setTimeout(() => {
      if (loadingTimerRef.current !== timer) return;
      fail(
        "This video is taking too long to load. Check your connection and tap Retry clip."
      );
    }, LOAD_TIMEOUT_MS);
    loadingTimerRef.current = timer;
    return () => {
      clearTimeout(timer);
      if (loadingTimerRef.current === timer) loadingTimerRef.current = null;
    };
  }, [status, index, timelineKey, retryCount]);

  // A retry gets a fresh element, so late events from the failed load cannot
  // interfere with the new attempt. Explicitly restart its resource selection.
  useEffect(() => {
    if (retryCount === 0) return;
    const video = videoRef.current;
    if (!video) return;
    ignoreMediaRef.current = false;
    try {
      video.load();
    } catch {
      fail(
        "This video could not be loaded. Check the file or connection and try again."
      );
    }
  }, [retryCount]);

  function tryPlay(video: HTMLVideoElement) {
    const request = ++playRequestRef.current;
    const onRejected = () => {
      if (
        request !== playRequestRef.current ||
        videoRef.current !== video ||
        ignoreMediaRef.current
      )
        return;
      stopLoadingTimer();
      continueRef.current = false;
      transitioningRef.current = false;
      setStatus("paused");
      setError("Playback was paused by your browser. Tap play to continue.");
    };
    try {
      video.play()?.catch(onRejected);
    } catch {
      onRejected();
    }
  }

  function finishClip() {
    if (transitioningRef.current) return;
    transitioningRef.current = true;
    stopClock();
    stopLoadingTimer();
    playRequestRef.current++;
    const video = videoRef.current;
    if (video) {
      video.pause();
      if (clip && Number.isFinite(clip.end)) {
        try {
          video.currentTime = Math.min(clip.end, video.duration || clip.end);
        } catch {
          /* Browser may not be ready to seek. */
        }
      }
    }
    if (index < clips.length - 1) {
      continueRef.current = true;
      setStatus("loading");
      setIndex(index + 1);
    } else {
      continueRef.current = false;
      setStatus("ended");
    }
  }

  function watchEnd() {
    stopClock();
    const tick = () => {
      const video = videoRef.current;
      if (!video || video.paused || !clip) return;
      if (video.currentTime >= clip.end) {
        finishClip();
        return;
      }
      frameRef.current = requestAnimationFrame(tick);
    };
    frameRef.current = requestAnimationFrame(tick);
  }

  function handleMetadata(video: HTMLVideoElement) {
    if (!clip) return;
    video.muted = mutedRef.current;
    video.volume = volumeRef.current;
    const valid =
      Number.isFinite(clip.start) &&
      Number.isFinite(clip.end) &&
      clip.start >= 0 &&
      clip.end > clip.start;
    // Allow tiny container-duration rounding differences; never silently accept a materially invalid trim.
    if (
      !valid ||
      !Number.isFinite(video.duration) ||
      clip.start >= video.duration ||
      clip.end > video.duration + 0.05
    ) {
      fail(
        "This clip's trim points are not available in the video. Please check the original file and edit."
      );
      return;
    }
    try {
      video.currentTime = clip.start;
    } catch {
      fail("This video could not be positioned at the selected start time.");
      return;
    }
    transitioningRef.current = false;
    if (continueRef.current) {
      continueRef.current = false;
      tryPlay(video);
    }
  }

  function togglePlayback() {
    const video = videoRef.current;
    if (!video || !clip) return;
    setError("");
    if (!video.paused && status === "playing") {
      video.pause();
      return;
    }
    if (status === "ended" && index !== 0) {
      continueRef.current = true;
      transitioningRef.current = true;
      setStatus("loading");
      setIndex(0);
      return;
    }
    transitioningRef.current = false;
    if (status === "error") {
      // Keep ignoring old-element events until the fresh element is committed.
      ignoreMediaRef.current = true;
      continueRef.current = true;
      setStatus("loading");
      setRetryCount(count => count + 1);
      return;
    }
    if (video.readyState < 1) {
      continueRef.current = true;
      setStatus("loading");
      try {
        video.load();
      } catch {
        fail(
          "This video could not be loaded. Check the file or connection and try again."
        );
      }
      return;
    }
    if (
      video.currentTime < clip.start ||
      video.currentTime >= clip.end ||
      status === "ended" ||
      status === "ready"
    ) {
      try {
        video.currentTime = clip.start;
      } catch {
        /* The metadata handler will cue it. */
      }
    }
    setStatus("loading");
    tryPlay(video);
  }

  if (!clips.length || !clip) {
    return (
      <div className="ws-player ws-player-empty">
        Add a playable clip to preview your story.
      </div>
    );
  }

  return (
    <div className="ws-player">
      <div className="ws-player-topline">
        <span className="ws-player-stage">{stageLabel[clip.stage]}</span>
        <span>
          {index + 1} / {clips.length}
        </span>
      </div>
      <div className="ws-player-screen">
        <video
          key={`${index}:${clip.url}:${retryCount}`}
          ref={videoRef}
          src={clip.url}
          controls
          playsInline
          preload="metadata"
          aria-label={`${stageLabel[clip.stage]} video segment`}
          style={{ objectFit: "contain" }}
          onLoadedMetadata={event => {
            if (
              event.currentTarget === videoRef.current &&
              !ignoreMediaRef.current
            )
              handleMetadata(event.currentTarget);
          }}
          onVolumeChange={event => {
            if (event.currentTarget !== videoRef.current) return;
            mutedRef.current = event.currentTarget.muted;
            volumeRef.current = event.currentTarget.volume;
          }}
          onPlay={event => {
            const video = event.currentTarget;
            if (
              video !== videoRef.current ||
              ignoreMediaRef.current ||
              transitioningRef.current
            ) {
              video.pause();
              return;
            }
            if (
              !Number.isFinite(clip.start) ||
              !Number.isFinite(clip.end) ||
              clip.start < 0 ||
              clip.end <= clip.start ||
              !Number.isFinite(video.duration) ||
              clip.start >= video.duration ||
              clip.end > video.duration + 0.05
            ) {
              fail("This clip's trim points are not available in the video.");
              return;
            }
            if (
              video.currentTime < clip.start ||
              video.currentTime >= clip.end
            ) {
              try {
                video.currentTime = clip.start;
              } catch {
                fail(
                  "This video could not be positioned at the selected start time."
                );
                return;
              }
            }
            stopLoadingTimer();
            playRequestRef.current++;
            continueRef.current = false;
            transitioningRef.current = false;
            setStatus("playing");
            setError("");
            watchEnd();
          }}
          onPause={event => {
            if (event.currentTarget !== videoRef.current) return;
            stopClock();
            if (!transitioningRef.current)
              setStatus(previous =>
                previous === "error" ||
                previous === "ended" ||
                previous === "loading"
                  ? previous
                  : "paused"
              );
          }}
          onSeeking={event => {
            const video = event.currentTarget;
            if (video !== videoRef.current || ignoreMediaRef.current) return;
            if (
              !Number.isFinite(clip.start) ||
              !Number.isFinite(clip.end) ||
              clip.end <= clip.start
            )
              return;
            if (video.currentTime < clip.start) video.currentTime = clip.start;
            if (video.currentTime > clip.end) video.currentTime = clip.end;
          }}
          onTimeUpdate={event => {
            if (
              event.currentTarget === videoRef.current &&
              !ignoreMediaRef.current &&
              !event.currentTarget.paused &&
              event.currentTarget.currentTime >= clip.end
            )
              finishClip();
          }}
          onEnded={event => {
            if (
              event.currentTarget === videoRef.current &&
              !ignoreMediaRef.current
            )
              finishClip();
          }}
          onError={event => {
            if (
              event.currentTarget !== videoRef.current ||
              ignoreMediaRef.current
            )
              return;
            fail(
              "This video could not be loaded. Check the file or connection and try again."
            );
          }}
        />
      </div>
      {clip.caption && <p className="ws-player-caption">{clip.caption}</p>}
      <div className="ws-player-controls">
        <button
          type="button"
          className="ws-player-play"
          onClick={togglePlayback}
          disabled={status === "loading"}
        >
          {status === "playing" ? (
            <Pause size={17} aria-hidden="true" />
          ) : status === "ended" ? (
            <RotateCcw size={17} aria-hidden="true" />
          ) : (
            <Play size={17} aria-hidden="true" />
          )}
          {status === "playing"
            ? "Pause story"
            : status === "loading"
              ? "Loading…"
              : status === "ended"
                ? "Replay story"
                : status === "error"
                  ? "Retry clip"
                  : status === "paused"
                    ? "Continue story"
                    : "Play story"}
        </button>
        <span className="ws-player-sound" role="status" aria-live="polite">
          {status === "loading"
            ? "Loading video…"
            : "Original sound · Tap to play"}
        </span>
      </div>
      {error && (
        <p className="ws-player-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

export default StoryPlayer;
