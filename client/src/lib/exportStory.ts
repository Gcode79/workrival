/** A portion of an original local video. Stages are metadata, not overlaid on the video. */
export type ExportClip = {
  file: File;
  start: number;
  end: number;
  stage: "before" | "process" | "after";
};

/** Suitable for showing beside the export button; audio cannot be guaranteed on every browser. */
export const EXPORT_STORY_NOTICE =
  "Export creates a re-encoded video; your original files stay unchanged. " +
  "Browser support and audio vary, and some exports may be silent. " +
  "Keep this tab visible until export finishes. Cuts are approximate, not frame-accurate.";

const MAX_LONG_SIDE = 1280;
const FRAME_RATE = 30;
const OPERATION_TIMEOUT = 30_000;

type AudioWindow = Window & { webkitAudioContext?: typeof AudioContext };
type AudioSetup = {
  context: AudioContext;
  destination: MediaStreamAudioDestinationNode;
};
type PreparedClip = {
  video: HTMLVideoElement;
  dispose: () => void;
};

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function abortReason(signal: AbortSignal): Error {
  return signal.reason instanceof Error
    ? signal.reason
    : new Error("Video export was interrupted.");
}

/** Wait for an operation, while propagating recorder failures and avoiding hanging forever. */
function guarded<T>(
  operation: Promise<T>,
  signal: AbortSignal,
  timeoutMs: number,
  timeoutMessage: string,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
      fn();
    };
    const onAbort = () => finish(() => reject(abortReason(signal)));
    const timer = setTimeout(() => finish(() => reject(new Error(timeoutMessage))), timeoutMs);
    signal.addEventListener("abort", onAbort, { once: true });
    if (signal.aborted) onAbort();
    operation.then(
      value => finish(() => resolve(value)),
      error => finish(() => reject(error)),
    );
  });
}

function waitForMedia(
  video: HTMLVideoElement,
  events: string[],
  ready: () => boolean,
  signal: AbortSignal,
  trigger?: () => void,
): Promise<void> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const cleanup = () => {
      clearTimeout(timer);
      for (const event of events) video.removeEventListener(event, check);
      video.removeEventListener("error", onError);
      signal.removeEventListener("abort", onAbort);
    };
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (error) reject(error);
      else resolve();
    };
    const onError = () =>
      finish(new Error(`Could not decode the selected video${video.error?.message ? `: ${video.error.message}` : "."}`));
    const onAbort = () => finish(abortReason(signal));
    const check = () => {
      if (video.error) onError();
      else if (ready()) finish();
    };
    const timer = setTimeout(
      () => finish(new Error("Timed out loading or seeking a video. Check that the file is supported and try again.")),
      OPERATION_TIMEOUT,
    );
    for (const event of events) video.addEventListener(event, check);
    video.addEventListener("error", onError);
    signal.addEventListener("abort", onAbort, { once: true });
    if (signal.aborted) {
      onAbort();
      return;
    }
    try {
      trigger?.();
      check();
    } catch (error) {
      finish(new Error(`Could not load or seek the video: ${errorMessage(error)}`));
    }
  });
}

function waitForRecorderEvent(
  recorder: MediaRecorder,
  event: "start" | "pause" | "resume" | "stop",
  signal: AbortSignal,
  action: () => void,
): Promise<void> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const cleanup = () => {
      clearTimeout(timer);
      recorder.removeEventListener(event, onEvent);
      signal.removeEventListener("abort", onAbort);
    };
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (error) reject(error);
      else resolve();
    };
    const onEvent = () => finish();
    const onAbort = () => finish(abortReason(signal));
    const timer = setTimeout(
      () => finish(new Error(`The browser did not ${event} the video recorder.`)),
      OPERATION_TIMEOUT,
    );
    recorder.addEventListener(event, onEvent, { once: true });
    signal.addEventListener("abort", onAbort, { once: true });
    if (signal.aborted) {
      onAbort();
      return;
    }
    try {
      action();
    } catch (error) {
      finish(new Error(`Could not ${event} the video recorder: ${errorMessage(error)}`));
    }
  });
}

function beginAudioAttempt(): { context: AudioContext; resumed: Promise<boolean> } | undefined {
  const AudioContextClass = window.AudioContext || (window as AudioWindow).webkitAudioContext;
  if (!AudioContextClass) return undefined;
  let context: AudioContext | undefined;
  try {
    // Do this before the first await, while the initiating tap may still be active.
    context = new AudioContextClass();
    const resumed = context.state === "running"
      ? Promise.resolve(true)
      : context.resume().then(() => true, () => false);
    return { context, resumed };
  } catch {
    if (context) void context.close().catch(() => {});
    return undefined;
  }
}

async function prepareClip(clip: ExportClip, signal: AbortSignal): Promise<PreparedClip> {
  const video = document.createElement("video");
  video.preload = "auto";
  video.playsInline = true;
  const url = URL.createObjectURL(clip.file);
  let disposed = false;
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    try {
      video.pause();
      video.removeAttribute("src");
      // Release the decoder before revoking the URL.
      video.load();
    } catch {
      // Continue cleanup even if the browser has already released the decoder.
    } finally {
      URL.revokeObjectURL(url);
    }
  };
  try {
    await waitForMedia(video, ["loadedmetadata", "durationchange"], () => video.readyState >= 1, signal, () => {
      video.src = url;
      video.load();
    });
    if (!Number.isFinite(video.duration) || video.duration <= 0 || !video.videoWidth || !video.videoHeight) {
      throw new Error("The file does not contain a playable video with a known duration.");
    }
    if (clip.start >= video.duration || clip.end > video.duration) {
      throw new Error(`The selected trim is outside the video duration (${video.duration.toFixed(2)} seconds).`);
    }
    if (clip.start !== 0) {
      await waitForMedia(video, ["seeked"], () => !video.seeking && Math.abs(video.currentTime - clip.start) < 0.05, signal, () => {
        video.currentTime = clip.start;
      });
    }
    await waitForMedia(video, ["loadeddata", "canplay", "seeked"], () => video.readyState >= 2 && !video.seeking, signal);
    return { video, dispose };
  } catch (error) {
    dispose();
    throw error;
  }
}

function canvasSize(video: HTMLVideoElement): [number, number] {
  const scale = Math.min(1, MAX_LONG_SIDE / Math.max(video.videoWidth, video.videoHeight));
  // Most encoders require even dimensions; fitting below preserves the entire image.
  const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);
  return [even(video.videoWidth * scale), even(video.videoHeight * scale)];
}

function drawFrame(ctx: CanvasRenderingContext2D, video: HTMLVideoElement, canvas: HTMLCanvasElement, checkPixels: boolean): void {
  const scale = Math.min(canvas.width / video.videoWidth, canvas.height / video.videoHeight);
  const width = video.videoWidth * scale;
  const height = video.videoHeight * scale;
  try {
    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(video, (canvas.width - width) / 2, (canvas.height - height) / 2, width, height);
    // Fail rather than return a blank or security-tainted capture.
    if (checkPixels) ctx.getImageData(0, 0, 1, 1);
  } catch (error) {
    throw new Error(`Could not capture the video frame (the file may be inaccessible or blocked by browser security): ${errorMessage(error)}`);
  }
}

function createRecorder(stream: MediaStream, withAudio: boolean): { recorder: MediaRecorder; requestedType: string } {
  const candidates = withAudio
    ? ["video/webm;codecs=vp8,opus", "video/webm;codecs=vp9,opus", "video/webm", "video/mp4;codecs=avc1.42E01E,mp4a.40.2", "video/mp4"]
    : ["video/webm;codecs=vp8", "video/webm;codecs=vp9", "video/webm", "video/mp4;codecs=avc1.42E01E", "video/mp4"];
  for (const mimeType of candidates) {
    try {
      if (typeof MediaRecorder.isTypeSupported === "function" && !MediaRecorder.isTypeSupported(mimeType)) continue;
      return { recorder: new MediaRecorder(stream, { mimeType }), requestedType: mimeType };
    } catch {
      // A browser may report a type as supported but reject it for this stream.
    }
  }
  try {
    // Some browsers only expose their default encoder; verify its actual type after recording.
    return { recorder: new MediaRecorder(stream), requestedType: "" };
  } catch {
    throw new Error("This browser cannot record a WebM or MP4 video from a canvas. Try a supported browser or device.");
  }
}

async function playClip(
  video: HTMLVideoElement,
  clip: ExportClip,
  ctx: CanvasRenderingContext2D,
  canvas: HTMLCanvasElement,
  signal: AbortSignal,
  report: (position: number) => void,
): Promise<void> {
  try {
    await guarded(
      Promise.resolve(video.play()),
      signal,
      OPERATION_TIMEOUT,
      "Video playback did not start. Try again from a tap and allow playback.",
    );
  } catch (error) {
    if (signal.aborted) throw abortReason(signal);
    throw new Error(`Video playback could not start. Try again from a tap and allow playback: ${errorMessage(error)}`);
  }

  await new Promise<void>((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let settled = false;
    let lastTime = video.currentTime;
    let lastAdvance = performance.now();
    const cleanup = () => {
      if (timer) clearTimeout(timer);
      video.removeEventListener("ended", tick);
      video.removeEventListener("timeupdate", tick);
      video.removeEventListener("error", onError);
      signal.removeEventListener("abort", onAbort);
    };
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      video.pause();
      cleanup();
      if (error) reject(error);
      else resolve();
    };
    const onAbort = () => finish(abortReason(signal));
    const onError = () => finish(new Error(`Video playback failed${video.error?.message ? `: ${video.error.message}` : "."}`));
    const tick = () => {
      if (settled) return;
      if (timer) clearTimeout(timer);
      if (signal.aborted) return onAbort();
      if (video.error) return onError();
      const position = video.currentTime;
      if (video.ended && position + 0.05 < clip.end) {
        return finish(new Error("The video ended before the selected trim endpoint."));
      }
      if (position >= clip.end || video.ended) {
        report(clip.end);
        return finish();
      }
      const now = performance.now();
      if (position > lastTime + 0.001) {
        lastTime = position;
        lastAdvance = now;
      } else if (now - lastAdvance > 10_000) {
        return finish(new Error("Video playback stalled while exporting. Try a different browser or file."));
      }
      try {
        drawFrame(ctx, video, canvas, false);
        report(position);
      } catch (error) {
        return finish(error instanceof Error ? error : new Error(errorMessage(error)));
      }
      // Keep the trim endpoint close even if timeupdate events are infrequent.
      timer = setTimeout(tick, Math.max(1, Math.min(20, (clip.end - position) * 1000)));
    };
    video.addEventListener("ended", tick);
    video.addEventListener("timeupdate", tick);
    video.addEventListener("error", onError);
    signal.addEventListener("abort", onAbort, { once: true });
    tick();
  });
}

/**
 * Re-encode local clips in the supplied order, in real time, without modifying the originals.
 * The output uses the first clip's aspect ratio, capped at 1280px on its longest side;
 * other clips are fitted in full with black letterboxing. No labels, captions or filters
 * are added. Trims are approximate to browser playback/timer precision, not frame-exact.
 *
 * Audio is routed through Web Audio where possible. If audio capture is unavailable, the
 * resulting file may be silent. Browser codec support, audio and autoplay policies vary;
 * call this from a user gesture and keep the tab visible. This is not direct publishing.
 */
export async function exportStory(clips: ExportClip[], onProgress?: (progress: number) => void): Promise<File> {
  if (typeof window === "undefined" || typeof document === "undefined" || typeof MediaRecorder === "undefined" || typeof MediaStream === "undefined") {
    throw new Error("Video export requires a browser with MediaRecorder and canvas capture support.");
  }
  if (!Array.isArray(clips) || clips.length === 0) throw new Error("Select at least one video clip to export.");
  for (const clip of clips) {
    if (!clip || !(clip.file instanceof File) || !["before", "process", "after"].includes(clip.stage)) {
      throw new Error("Each clip must have a local File and a valid stage.");
    }
    if (!Number.isFinite(clip.start) || !Number.isFinite(clip.end) || clip.start < 0 || clip.end <= clip.start) {
      throw new Error("Each trim must have a finite start and end, with 0 ≤ start < end.");
    }
  }
  const total = clips.reduce((sum, clip) => sum + clip.end - clip.start, 0);
  if (!Number.isFinite(total)) throw new Error("The total selected duration is too long to export.");
  if (document.visibilityState === "hidden") throw new Error("Keep this tab visible while exporting video.");
  const report = (progress: number) => {
    try { onProgress?.(Math.max(0, Math.min(1, progress))); } catch { /* UI callbacks must not corrupt an export. */ }
  };
  report(0);

  const controller = new AbortController();
  const signal = controller.signal;
  let cleaning = false;
  let finishing = false;
  let current: PreparedClip | undefined;
  let source: MediaElementAudioSourceNode | undefined;
  let audio: AudioSetup | undefined;
  let canvasStream: MediaStream | undefined;
  let stream: MediaStream | undefined;
  let recorder: MediaRecorder | undefined;
  const chunks: Blob[] = [];
  const attempt = beginAudioAttempt();
  const fail = (message: string) => {
    if (!cleaning && !signal.aborted) controller.abort(new Error(message));
  };
  const onVisibility = () => {
    if (document.visibilityState === "hidden") fail("The tab was hidden during export. Keep it visible and try again.");
  };
  document.addEventListener("visibilitychange", onVisibility);

  try {
    current = await prepareClip(clips[0], signal);
    const canvas = document.createElement("canvas");
    [canvas.width, canvas.height] = canvasSize(current.video);
    const ctx = canvas.getContext("2d");
    if (!ctx || typeof canvas.captureStream !== "function") {
      throw new Error("This browser does not support video export from a canvas.");
    }
    drawFrame(ctx, current.video, canvas, true);

    if (attempt) {
      // A suspended context may never resolve without another user gesture; fall back to silent video.
      const resumed = await guarded(attempt.resumed, signal, 2_000, "Audio capture is unavailable.").catch(error => {
        if (signal.aborted) throw error;
        return false;
      });
      if (resumed && attempt.context.state === "running") {
        let destination: MediaStreamAudioDestinationNode | undefined;
        try {
          destination = attempt.context.createMediaStreamDestination();
          source = attempt.context.createMediaElementSource(current.video);
          source.connect(destination);
          if (!destination.stream.getAudioTracks().some(track => track.readyState === "live")) throw new Error("Audio track unavailable");
          audio = { context: attempt.context, destination };
        } catch {
          source?.disconnect();
          source = undefined;
          destination?.stream.getTracks().forEach(track => track.stop());
        }
      }
    }
    current.video.muted = !audio;
    canvasStream = canvas.captureStream(FRAME_RATE);
    const videoTrack = canvasStream.getVideoTracks()[0];
    if (!videoTrack || videoTrack.readyState !== "live") throw new Error("The browser could not capture the video canvas.");
    const tracks = [videoTrack, ...(audio ? audio.destination.stream.getAudioTracks() : [])];
    stream = new MediaStream(tracks);
    for (const track of tracks) track.addEventListener("ended", () => fail("A recording track stopped unexpectedly."));
    if (audio) audio.context.addEventListener("statechange", () => {
      if (audio && audio.context.state !== "running") fail("Audio capture was interrupted during export.");
    });
    const created = createRecorder(stream, !!audio);
    recorder = created.recorder;
    recorder.addEventListener("dataavailable", event => {
      if (event.data && event.data.size > 0) chunks.push(event.data);
    });
    recorder.addEventListener("error", event => {
      const detail = (event as Event & { error?: DOMException }).error;
      fail(`Video recording failed${detail?.message ? `: ${detail.message}` : "."}`);
    });
    recorder.addEventListener("stop", () => {
      if (!finishing) fail("The video recorder stopped unexpectedly.");
    });
    if (typeof recorder.pause !== "function" || typeof recorder.resume !== "function") {
      throw new Error("This browser cannot pause recording between clips. Try a supported browser.");
    }
    await waitForRecorderEvent(recorder, "start", signal, () => recorder!.start(250));

    let completed = 0;
    for (let index = 0; index < clips.length; index++) {
      const clip = clips[index];
      if (index > 0) {
        current = await prepareClip(clip, signal);
        current.video.muted = !audio;
        if (audio) {
          try {
            source = audio.context.createMediaElementSource(current.video);
            source.connect(audio.destination);
          } catch (error) {
            throw new Error(`Could not capture this clip's audio: ${errorMessage(error)}`);
          }
        }
        drawFrame(ctx, current.video, canvas, true);
        await waitForRecorderEvent(recorder, "resume", signal, () => recorder!.resume());
      }
      if (!current) throw new Error("The selected video could not be prepared.");
      await playClip(current.video, clip, ctx, canvas, signal, position => {
        report(Math.min(0.99, (completed + Math.max(0, Math.min(clip.end - clip.start, position - clip.start))) / total));
      });
      completed += clip.end - clip.start;
      if (index < clips.length - 1) {
        await waitForRecorderEvent(recorder, "pause", signal, () => recorder!.pause());
        source?.disconnect();
        source = undefined;
        current.dispose();
        current = undefined;
      }
    }
    finishing = true;
    await waitForRecorderEvent(recorder, "stop", signal, () => recorder!.stop());
    if (signal.aborted) throw abortReason(signal);
    const actualType = recorder.mimeType || chunks.find(chunk => chunk.type)?.type || created.requestedType;
    const container = actualType.toLowerCase().split(";")[0].trim();
    if ((container !== "video/webm" && container !== "video/mp4") || chunks.length === 0) {
      throw new Error("The browser did not produce a supported, non-empty WebM or MP4 video.");
    }
    const output = new File(chunks, `work-story.${container === "video/mp4" ? "mp4" : "webm"}`, { type: container });
    if (!output.size) throw new Error("The browser produced an empty video. Try another browser.");
    report(1);
    return output;
  } catch (error) {
    throw error instanceof Error ? error : new Error(`Video export failed: ${errorMessage(error)}`);
  } finally {
    cleaning = true;
    document.removeEventListener("visibilitychange", onVisibility);
    if (recorder && recorder.state !== "inactive") {
      try { recorder.stop(); } catch { /* Already stopped or failed. */ }
    }
    try { source?.disconnect(); } catch { /* Continue releasing other resources. */ }
    try { current?.dispose(); } catch { /* Continue releasing other resources. */ }
    for (const track of [...(stream?.getTracks() || []), ...(canvasStream?.getTracks() || []), ...(audio?.destination.stream.getTracks() || [])]) {
      try { track.stop(); } catch { /* Continue releasing other resources. */ }
    }
    if (attempt && attempt.context.state !== "closed") {
      try { void attempt.context.close().catch(() => {}); } catch { /* Already closed. */ }
    }
  }
}

/** Opens the native file-share sheet where supported, otherwise starts a download. Not direct publishing. */
export async function shareExport(file: File): Promise<"share-opened" | "download-started"> {
  if (typeof navigator !== "undefined" && typeof navigator.share === "function" && typeof navigator.canShare === "function") {
    const data: ShareData = { files: [file], title: "Work story" };
    try {
      if (navigator.canShare(data)) {
        await navigator.share(data);
        return "share-opened";
      }
    } catch (error) {
      // Cancelling a share is intentional; do not unexpectedly download instead.
      if (error instanceof Error && error.name === "AbortError") throw error;
    }
  }
  if (typeof document === "undefined") throw new Error("Downloading a video requires a browser.");
  const url = URL.createObjectURL(file);
  try {
    const link = document.createElement("a");
    link.href = url;
    link.download = file.name;
    link.style.display = "none";
    document.body.appendChild(link);
    try { link.click(); } finally { link.remove(); }
  } catch (error) {
    URL.revokeObjectURL(url);
    throw new Error(`Could not start the download: ${errorMessage(error)}`);
  }
  // Give the browser time to consume the URL before releasing it.
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
  return "download-started";
}
