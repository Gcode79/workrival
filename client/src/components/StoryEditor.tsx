import { useEffect, useId, useRef, useState } from "react";
import {
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  Check,
  Film,
  Info,
  Scissors,
  Trash2,
  Upload,
} from "lucide-react";
import { exportStory, shareExport, EXPORT_STORY_NOTICE, type ExportClip } from "@/lib/exportStory";
import { StoryPlayer } from "./StoryPlayer";
import "./StoryEditor.css";

export type StageName = "before" | "process" | "after";

export interface StageDraft {
  stage: StageName;
  file: File;
  /** Seconds from the start of the original file. */
  start: number;
  end: number;
  /** Duration of the original file in seconds, not the trimmed duration. */
  duration: number;
  caption: string;
}

export interface StoryDraft {
  title: string;
  description: string;
  profession: string;
  workType: "client" | "practice";
  /** The intended playback order. Each stage can occur at most once. */
  clips: StageDraft[];
  rightsAttested: boolean;
  authenticityAttested: boolean;
}

export interface StoryEditorProps {
  onPublish: (draft: StoryDraft) => Promise<void>;
  onCancel: () => void;
  defaultProfession?: string;
  challengeTitle?: string;
}

interface ClipSlot {
  stage: StageName;
  file: File | null;
  url: string;
  duration: number | null;
  startInput: string;
  endInput: string;
  caption: string;
  error: string;
}

const STAGES: { stage: StageName; description: string }[] = [
  { stage: "before", description: "Where the work started" },
  { stage: "process", description: "The work in progress" },
  { stage: "after", description: "The finished result" },
];
const PROFESSIONS = [
  "Automotive technician",
  "Barber",
  "Carpenter",
  "Electrician",
  "Hair stylist",
  "Landscaper",
  "Mason",
  "Plumber",
  "Welder",
  "Other",
];
const MAX_BYTES = 20 * 1024 * 1024;
const MAX_TRIM_SECONDS = 86400;
// Keep the picker broad, but give an immediate, clear error for formats the current upload API cannot store.
const UPLOAD_VIDEO_TYPES = new Set([
  "video/mp4",
  "video/webm",
  "video/quicktime",
]);
const labelFor = (stage: StageName) =>
  stage.charAt(0).toUpperCase() + stage.slice(1);
const emptySlot = (stage: StageName): ClipSlot => ({
  stage,
  file: null,
  url: "",
  duration: null,
  startInput: "0",
  endInput: "",
  caption: "",
  error: "",
});

function trimValues(slot: ClipSlot): { start: number; end: number } | null {
  if (
    !slot.file ||
    slot.duration === null ||
    !slot.startInput.trim() ||
    !slot.endInput.trim()
  )
    return null;
  const start = Number(slot.startInput);
  const end = Number(slot.endInput);
  if (
    !Number.isFinite(start) ||
    !Number.isFinite(end) ||
    start < 0 ||
    end <= start ||
    end > Math.min(slot.duration, MAX_TRIM_SECONDS)
  )
    return null;
  return { start, end };
}

function displayTime(seconds: number) {
  if (!Number.isFinite(seconds)) return "—";
  const minutes = Math.floor(seconds / 60);
  const remainder = (seconds - minutes * 60).toFixed(1).padStart(4, "0");
  return `${minutes}:${remainder}`;
}

interface ClipVideoProps {
  slot: ClipSlot;
  onMetadata: (url: string, duration: number) => void;
  onError: (url: string) => void;
}

function ClipVideo({ slot, onMetadata, onError }: ClipVideoProps) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const frameRef = useRef<number | null>(null);
  const trim = trimValues(slot);
  const start = trim?.start;
  const end = trim?.end;

  function stopClock() {
    if (frameRef.current !== null) cancelAnimationFrame(frameRef.current);
    frameRef.current = null;
  }

  useEffect(() => () => stopClock(), []);
  useEffect(() => {
    const video = videoRef.current;
    stopClock();
    if (!video) return;
    if (start === undefined || end === undefined) {
      video.pause();
      return;
    }
    if (video.readyState < 1) return;
    if (video.currentTime < start || video.currentTime >= end) {
      video.pause();
      try {
        video.currentTime = start;
      } catch {
        /* The browser is still loading. */
      }
    } else if (!video.paused) watchEnd();
  }, [start, end]);

  function watchEnd() {
    stopClock();
    const tick = () => {
      const video = videoRef.current;
      if (!video || video.paused || end === undefined) return;
      if (video.currentTime >= end) {
        video.pause();
        try {
          video.currentTime = end;
        } catch {
          /* No further action is needed. */
        }
        return;
      }
      frameRef.current = requestAnimationFrame(tick);
    };
    frameRef.current = requestAnimationFrame(tick);
  }

  return (
    <video
      ref={videoRef}
      src={slot.url}
      controls
      playsInline
      preload="metadata"
      aria-label={`${labelFor(slot.stage)} clip preview`}
      style={{ objectFit: "contain" }}
      onLoadedMetadata={event =>
        onMetadata(slot.url, event.currentTarget.duration)
      }
      onError={() => onError(slot.url)}
      onPlay={event => {
        const video = event.currentTarget;
        if (start === undefined || end === undefined) {
          video.pause();
          return;
        }
        if (video.currentTime < start || video.currentTime >= end) {
          try {
            video.currentTime = start;
          } catch {
            video.pause();
            return;
          }
        }
        watchEnd();
      }}
      onPause={stopClock}
      onSeeking={event => {
        if (start === undefined || end === undefined) return;
        if (event.currentTarget.currentTime < start)
          event.currentTarget.currentTime = start;
        if (event.currentTarget.currentTime > end)
          event.currentTarget.currentTime = end;
      }}
      onTimeUpdate={event => {
        const video = event.currentTarget;
        if (!video.paused && end !== undefined && video.currentTime >= end) {
          video.pause();
          try {
            video.currentTime = end;
          } catch {
            /* No further action is needed. */
          }
        }
      }}
    />
  );
}

export default function StoryEditor({
  onPublish,
  onCancel,
  defaultProfession,
  challengeTitle,
}: StoryEditorProps) {
  const id = useId();
  const [slots, setSlots] = useState<ClipSlot[]>(() =>
    STAGES.map(({ stage }) => emptySlot(stage))
  );
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [professionChoice, setProfessionChoice] = useState(
    defaultProfession?.trim() || ""
  );
  const [otherProfession, setOtherProfession] = useState("");
  const [workType, setWorkType] = useState<"client" | "practice">("client");
  const [rightsAttested, setRightsAttested] = useState(false);
  const [authenticityAttested, setAuthenticityAttested] = useState(false);
  const [pending, setPending] = useState(false);
  const [published, setPublished] = useState(false);
  const [publishError, setPublishError] = useState("");
  const [exporting, setExporting] = useState(false);
  const [exportProgress, setExportProgress] = useState(0);
  const [exportedFile, setExportedFile] = useState<File | null>(null);
  const [exportMessage, setExportMessage] = useState("");
  const pendingRef = useRef(false);
  const urlsRef = useRef(new Map<StageName, string>());

  useEffect(() => {
    if (defaultProfession?.trim())
      setProfessionChoice(current => current || defaultProfession.trim());
  }, [defaultProfession]);

  useEffect(
    () => () => {
      urlsRef.current.forEach(url => URL.revokeObjectURL(url));
      urlsRef.current.clear();
    },
    []
  );

  // Any change to the edit makes a previously prepared export out of date.
  useEffect(() => {
    setExportedFile(null);
    setExportMessage("");
  }, [slots]);

  const profession =
    professionChoice === "Other"
      ? otherProfession.trim()
      : professionChoice.trim();
  const selected = slots.filter(slot => slot.file);
  const invalidClip = selected.some(slot => !trimValues(slot));
  const clipError = slots.some(slot => Boolean(slot.error));
  const requirements: string[] = [];
  if (!selected.length) requirements.push("add at least one video");
  if (invalidClip) requirements.push("check video loading and trim points");
  if (clipError) requirements.push("resolve video errors");
  if (!title.trim()) requirements.push("add a title");
  if (!description.trim()) requirements.push("add a description");
  if (!profession) requirements.push("choose a profession");
  if (!rightsAttested)
    requirements.push("confirm your permission, consent to share full originals, and truthful representation");
  if (!authenticityAttested)
    requirements.push("confirm the separate footage attestation");
  const canPublish = requirements.length === 0 && !pending && !published && !exporting;

  async function prepareVideo() {
    if (exporting || pending || invalidClip || !selected.length) return;
    const clips: ExportClip[] = [];
    for (const slot of slots) {
      if (!slot.file) continue;
      const trim = trimValues(slot);
      if (!trim) return;
      clips.push({ stage: slot.stage, file: slot.file, ...trim });
    }
    setExporting(true);
    setExportedFile(null);
    setExportMessage("");
    setExportProgress(0);
    try {
      const file = await exportStory(clips, setExportProgress);
      setExportedFile(file);
      setExportMessage("Video ready. Check the sound and timing before sharing.");
    } catch (error) {
      setExportMessage(error instanceof Error ? error.message : "Video export is unavailable on this device.");
    } finally {
      setExporting(false);
    }
  }

  async function shareVideo() {
    if (!exportedFile) return;
    try {
      const result = await shareExport(exportedFile);
      setExportMessage(result === "download-started" ? "Download started. You can upload it from your device." : "Share dialog closed. This does not confirm a post was published.");
    } catch (error) {
      setExportMessage(error instanceof Error && error.name === "AbortError" ? "Sharing canceled." : "Unable to share this video on this device.");
    }
  }

  function updateSlot(
    stage: StageName,
    updates: Partial<ClipSlot>,
    expectedUrl?: string
  ) {
    setSlots(current =>
      current.map(slot =>
        slot.stage === stage &&
        (expectedUrl === undefined || slot.url === expectedUrl)
          ? { ...slot, ...updates }
          : slot
      )
    );
  }

  function selectFile(stage: StageName, file: File | undefined) {
    if (!file) return;
    let error = "";
    if (!file.type.startsWith("video/"))
      error = "Choose a video file (video/*).";
    else if (!UPLOAD_VIDEO_TYPES.has(file.type))
      error = "For publishing, choose an MP4, MOV or WebM video.";
    else if (file.size > MAX_BYTES)
      error = "This file is over the 20 MB limit. Choose a smaller video.";
    else if (file.size === 0)
      error = "This video file is empty. Choose another file.";
    else if (file.name.length > 180 || /[\\/\x00-\x1f\x7f]/.test(file.name))
      error =
        "Use a filename of 180 characters or fewer without path separators or control characters.";
    if (error) {
      updateSlot(stage, { error });
      return;
    }
    let url: string;
    try {
      url = URL.createObjectURL(file);
    } catch {
      updateSlot(stage, {
        error: "This file could not be opened on your device.",
      });
      return;
    }
    const previousUrl = urlsRef.current.get(stage);
    if (previousUrl) URL.revokeObjectURL(previousUrl);
    urlsRef.current.set(stage, url);
    updateSlot(stage, {
      file,
      url,
      duration: null,
      startInput: "0",
      endInput: "",
      caption: "",
      error: "",
    });
    setPublishError("");
  }

  function removeFile(stage: StageName) {
    const url = urlsRef.current.get(stage);
    if (url) URL.revokeObjectURL(url);
    urlsRef.current.delete(stage);
    setSlots(current =>
      current.map(slot => (slot.stage === stage ? emptySlot(stage) : slot))
    );
  }

  function moveStage(index: number, delta: number) {
    setSlots(current => {
      const target = index + delta;
      if (target < 0 || target >= current.length) return current;
      const next = [...current];
      [next[index], next[target]] = [next[target], next[index]];
      return next;
    });
  }

  function metadataLoaded(stage: StageName, url: string, duration: number) {
    if (!Number.isFinite(duration) || duration <= 0) {
      updateSlot(
        stage,
        {
          duration: null,
          error:
            "We couldn't read this video's duration. Try a different video.",
        },
        url
      );
      return;
    }
    updateSlot(
      stage,
      {
        duration,
        startInput: "0",
        endInput: String(Math.min(duration, MAX_TRIM_SECONDS)),
        // A previous selection error must be resolved by replacing or removing
        // the clip, not by a late metadata event from the retained file.
      },
      url
    );
  }

  async function publish(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canPublish || pendingRef.current) return;
    const clips: StageDraft[] = [];
    for (const slot of slots) {
      if (!slot.file) continue;
      const trim = trimValues(slot);
      if (!trim || slot.duration === null) return;
      clips.push({
        stage: slot.stage,
        file: slot.file,
        start: trim.start,
        end: trim.end,
        duration: slot.duration,
        caption: slot.caption.trim(),
      });
    }
    pendingRef.current = true;
    setPending(true);
    setPublishError("");
    try {
      await onPublish({
        title: title.trim(),
        description: description.trim(),
        profession,
        workType,
        clips,
        rightsAttested,
        authenticityAttested,
      });
      setPublished(true);
    } catch (error) {
      setPublishError(
        error instanceof Error && error.message
          ? error.message
          : "We couldn't publish your story. Please try again."
      );
    } finally {
      pendingRef.current = false;
      setPending(false);
    }
  }

  const previewClips = slots.flatMap(slot => {
    const trim = trimValues(slot);
    return trim && slot.url
      ? [
          {
            stage: slot.stage,
            url: slot.url,
            start: trim.start,
            end: trim.end,
            caption: slot.caption,
          },
        ]
      : [];
  });
  const extraProfession =
    professionChoice &&
    professionChoice !== "Other" &&
    !PROFESSIONS.includes(professionChoice)
      ? professionChoice
      : null;

  return (
    <form className="ws-editor" onSubmit={publish} noValidate>
      <header className="ws-editor-header">
        <button
          type="button"
          className="ws-editor-back"
          onClick={onCancel}
          disabled={pending || exporting}
        >
          <ArrowLeft size={17} aria-hidden="true" /> Back
        </button>
        <p className="ws-eyebrow">Create a work story</p>
        <h1>Show the work.</h1>
        <p className="ws-editor-lede">
          Bring people along from the first step to the finished result.
        </p>
        {challengeTitle && (
          <p className="ws-editor-challenge">
            Creating for: <strong>{challengeTitle}</strong>
          </p>
        )}
      </header>

      <fieldset className="ws-editor-fieldset" disabled={pending || published || exporting}>
        <section
          className="ws-editor-section"
          aria-labelledby={`${id}-footage`}
        >
          <div className="ws-section-heading">
            <span className="ws-section-number">01</span>
            <div>
              <p className="ws-eyebrow">Your footage</p>
              <h2 id={`${id}-footage`}>Build your story</h2>
            </div>
          </div>
          <p className="ws-section-copy">
            Add one to three original MP4, MOV or WebM videos, up to 20 MB each.
            Assign each clip to the stage it honestly shows.
          </p>
          <div className="ws-editor-note">
            <Info size={19} aria-hidden="true" />
            <span>
              Original footage stays unfiltered and uncropped. Your cuts and
              captions may leave out context; footage edited before upload
              cannot be verified.
              <br /><br />
              <strong>Before publishing:</strong> Complete original clips are
              uploaded. Anyone with their storage URLs can access them,
              including video and audio trimmed out of playback. Trimming does
              not remove that material, and hiding a story does not delete the
              original files.
            </span>
          </div>
          <div className="ws-stage-list">
            {slots.map((slot, index) => {
              const trim = trimValues(slot);
              const hint = STAGES.find(
                item => item.stage === slot.stage
              )?.description;
              const inputId = `${id}-${slot.stage}-file`;
              return (
                <article
                  className={`ws-stage-card ${slot.file ? "has-video" : ""}`}
                  key={slot.stage}
                >
                  <div className="ws-stage-heading">
                    <div className="ws-stage-title">
                      <span className="ws-stage-index">0{index + 1}</span>
                      <div>
                        <h3>{labelFor(slot.stage)}</h3>
                        <p>{hint}</p>
                      </div>
                    </div>
                    <div
                      className="ws-stage-order"
                      aria-label={`${labelFor(slot.stage)} order`}
                    >
                      <button
                        type="button"
                        onClick={() => moveStage(index, -1)}
                        disabled={index === 0}
                        aria-label={`Move ${labelFor(slot.stage)} earlier`}
                        title="Move earlier"
                      >
                        <ArrowUp size={16} aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        onClick={() => moveStage(index, 1)}
                        disabled={index === slots.length - 1}
                        aria-label={`Move ${labelFor(slot.stage)} later`}
                        title="Move later"
                      >
                        <ArrowDown size={16} aria-hidden="true" />
                      </button>
                    </div>
                  </div>
                  {slot.file ? (
                    <div className="ws-stage-content">
                      <div className="ws-clip-preview">
                        <ClipVideo
                          key={slot.url}
                          slot={slot}
                          onMetadata={(url, duration) =>
                            metadataLoaded(slot.stage, url, duration)
                          }
                          onError={url =>
                            updateSlot(
                              slot.stage,
                              {
                                duration: null,
                                error:
                                  "This video could not be loaded. Try a different file or format.",
                              },
                              url
                            )
                          }
                        />
                      </div>
                      <div className="ws-file-row">
                        <div>
                          <span className="ws-file-name">{slot.file.name}</span>
                          <span className="ws-file-meta">
                            {slot.duration === null
                              ? "Loading video…"
                              : `Original ${displayTime(slot.duration)}`}
                          </span>
                        </div>
                        <button
                          className="ws-icon-text"
                          type="button"
                          onClick={() => removeFile(slot.stage)}
                        >
                          <Trash2 size={16} aria-hidden="true" /> Remove
                        </button>
                      </div>
                      {slot.duration !== null && (
                        <>
                          <div className="ws-trim-heading">
                            <Scissors size={16} aria-hidden="true" />
                            <strong>Trim clip</strong>
                            <span>
                              {trim
                                ? `${displayTime(trim.end - trim.start)} selected`
                                : "Check your trim"}
                            </span>
                          </div>
                          <div className="ws-trim-inputs">
                            <label>
                              Start <span>(seconds)</span>
                              <input
                                type="number"
                                inputMode="decimal"
                                min="0"
                                max={Math.min(slot.duration, MAX_TRIM_SECONDS)}
                                step="any"
                                value={slot.startInput}
                                onChange={event =>
                                  updateSlot(slot.stage, {
                                    startInput: event.target.value,
                                  })
                                }
                                aria-label={`${labelFor(slot.stage)} start in seconds`}
                              />
                            </label>
                            <label>
                              End <span>(seconds)</span>
                              <input
                                type="number"
                                inputMode="decimal"
                                min="0"
                                max={Math.min(slot.duration, MAX_TRIM_SECONDS)}
                                step="any"
                                value={slot.endInput}
                                onChange={event =>
                                  updateSlot(slot.stage, {
                                    endInput: event.target.value,
                                  })
                                }
                                aria-label={`${labelFor(slot.stage)} end in seconds`}
                              />
                            </label>
                          </div>
                          {!trim && (
                            <p className="ws-inline-error">
                              Start must be at least 0 and before the end; end
                              cannot exceed{" "}
                              {Math.min(slot.duration, MAX_TRIM_SECONDS)}{" "}
                              seconds.
                            </p>
                          )}
                          <p className="ws-field-hint">
                            Use the video controls above to preview your
                            selected portion.
                          </p>
                        </>
                      )}
                      <label className="ws-field">
                        Caption <span className="ws-optional">optional</span>
                        <input
                          type="text"
                          maxLength={300}
                          value={slot.caption}
                          placeholder="Add context for this moment"
                          onChange={event =>
                            updateSlot(slot.stage, {
                              caption: event.target.value,
                            })
                          }
                        />
                      </label>
                      <label className="ws-replace-label" htmlFor={inputId}>
                        Replace video
                      </label>
                    </div>
                  ) : (
                    <label className="ws-upload" htmlFor={inputId}>
                      <span className="ws-upload-icon">
                        <Upload size={19} aria-hidden="true" />
                      </span>
                      <span>
                        <strong>
                          Add {labelFor(slot.stage).toLowerCase()} video
                        </strong>
                        <small>MP4, MOV or WebM · up to 20 MB</small>
                      </span>
                    </label>
                  )}
                  <input
                    className="ws-visually-hidden"
                    id={inputId}
                    type="file"
                    accept="video/*"
                    onChange={event => {
                      selectFile(slot.stage, event.currentTarget.files?.[0]);
                      event.currentTarget.value = "";
                    }}
                  />
                  {slot.error && (
                    <p className="ws-inline-error" role="alert">
                      {slot.error}
                    </p>
                  )}
                </article>
              );
            })}
          </div>
          <p className="ws-field-hint ws-order-hint">
            The clips play in the order shown. Before / Process / After is the
            usual order; only change it if it accurately tells your story.
          </p>
        </section>

        <section
          className="ws-editor-section"
          aria-labelledby={`${id}-preview`}
        >
          <div className="ws-section-heading">
            <span className="ws-section-number">02</span>
            <div>
              <p className="ws-eyebrow">Take a look</p>
              <h2 id={`${id}-preview`}>Preview your story</h2>
            </div>
          </div>
          <p className="ws-section-copy">
            Your selected portions play one after another, with their original
            sound.
          </p>
          {invalidClip && (
            <p className="ws-preview-warning">
              Clips still loading or with invalid trim points are not included
              in this preview.
            </p>
          )}
          <StoryPlayer clips={previewClips} />
          <p className="ws-field-hint ws-preview-hint">
            <Film size={15} aria-hidden="true" /> This is an in-app timeline,
            not an exported video file.
          </p>
          <div className="ws-export">
            <h3>Save a video for sharing</h3>
            <p>{EXPORT_STORY_NOTICE} Captions appear in the app, not in the exported file.</p>
            <button type="button" className="ws-export-button" disabled={!selected.length || invalidClip || exporting} onClick={() => void prepareVideo()}>
              {exporting ? `Preparing… ${Math.round(exportProgress * 100)}%` : "Prepare video"}
            </button>
            {exportedFile && <button type="button" className="ws-export-button ws-export-share" onClick={() => void shareVideo()}>Share or download video</button>}
            <p className="ws-field-hint" role="status">{exportMessage}</p>
          </div>
        </section>

        <section
          className="ws-editor-section"
          aria-labelledby={`${id}-details`}
        >
          <div className="ws-section-heading">
            <span className="ws-section-number">03</span>
            <div>
              <p className="ws-eyebrow">The details</p>
              <h2 id={`${id}-details`}>Give it some context</h2>
            </div>
          </div>
          <div className="ws-details-grid">
            <label className="ws-field ws-full">
              Story title <span className="ws-required">required</span>
              <input
                type="text"
                required
                maxLength={160}
                value={title}
                placeholder="What did you work on?"
                onChange={event => setTitle(event.target.value)}
              />
            </label>
            <label className="ws-field">
              Profession <span className="ws-required">required</span>
              <select
                value={professionChoice}
                required
                onChange={event => setProfessionChoice(event.target.value)}
              >
                <option value="">Choose a profession</option>
                {extraProfession && (
                  <option value={extraProfession}>{extraProfession}</option>
                )}
                {PROFESSIONS.map(item => (
                  <option key={item} value={item}>
                    {item}
                  </option>
                ))}
              </select>
            </label>
            {professionChoice === "Other" && (
              <label className="ws-field">
                Your profession <span className="ws-required">required</span>
                <input
                  type="text"
                  maxLength={100}
                  value={otherProfession}
                  placeholder="Enter your profession"
                  onChange={event => setOtherProfession(event.target.value)}
                />
              </label>
            )}
            <div className="ws-field ws-work-type">
              <span>Type of work</span>
              <div className="ws-radio-row">
                <label>
                  <input
                    type="radio"
                    name={`${id}-work-type`}
                    value="client"
                    checked={workType === "client"}
                    onChange={() => setWorkType("client")}
                  />{" "}
                  Client work
                </label>
                <label>
                  <input
                    type="radio"
                    name={`${id}-work-type`}
                    value="practice"
                    checked={workType === "practice"}
                    onChange={() => setWorkType("practice")}
                  />{" "}
                  Practice
                </label>
              </div>
            </div>
            <label className="ws-field ws-full">
              Description <span className="ws-required">required</span>
              <textarea
                rows={4}
                required
                maxLength={2000}
                value={description}
                placeholder="Tell us about the work, your role and any details worth sharing."
                onChange={event => setDescription(event.target.value)}
              />
            </label>
          </div>
        </section>

        <section
          className="ws-editor-section ws-attestation"
          aria-labelledby={`${id}-attestation`}
        >
          <p className="ws-eyebrow">Keep it real</p>
          <h2 id={`${id}-attestation`}>Permission matters.</h2>
          <p>
            Only share work you have the right to post. Respect the privacy of
            clients and anyone appearing in your footage.
          </p>
          <label className="ws-attest-check">
            <input
              type="checkbox"
              required
              checked={rightsAttested}
              onChange={event => setRightsAttested(event.target.checked)}
            />
            <span>
              I have the rights and any necessary consent to share this footage,
              and I have represented the work truthfully.
              I consent to sharing the full original videos, including
              trimmed-out video and audio.
            </span>
          </label>
          <label className="ws-attest-check">
            <input
              type="checkbox"
              required
              checked={authenticityAttested}
              onChange={event => setAuthenticityAttested(event.target.checked)}
            />
            <span>
              I attest that this footage shows real work performed by the credited
              person, is not AI-generated, and has not been visually altered to
              misrepresent the work or result. Ordinary truthful trims and
              captions are allowed.
            </span>
          </label>
          <p>
            This is a creator statement, not independent verification. Nobody
            can reliably determine from video alone whether footage is
            AI-generated or accurately represents the work.
          </p>
        </section>
      </fieldset>

      <div className="ws-editor-actions">
        {requirements.length > 0 && !published && (
          <p className="ws-requirements">
            To publish: {requirements.join("; ")}.
          </p>
        )}
        {publishError && (
          <p className="ws-publish-error" role="alert">
            {publishError}
          </p>
        )}
        {published && (
          <p className="ws-published" role="status">
            <Check size={16} aria-hidden="true" /> Story published.
          </p>
        )}
        <button
          className="ws-publish-button"
          type="submit"
          disabled={!canPublish}
        >
          {pending ? "Publishing…" : published ? "Published" : "Publish story"}
        </button>
        <button
          className="ws-cancel-button"
          type="button"
          onClick={onCancel}
          disabled={pending || exporting}
        >
          Cancel
        </button>
      </div>
    </form>
  );
}
