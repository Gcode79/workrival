import { useEffect, useRef, useState, type FormEvent } from "react";
import { ArrowLeft, ArrowRight, FileText, Flag, Trophy } from "lucide-react";
import { Upload as TusUpload } from "tus-js-client";
import { trpc } from "@/lib/trpc";
import { previewAuthHeaders } from "@/lib/sessionHeaders";
import { exportStory, EXPORT_STORY_NOTICE, shareExport } from "@/lib/exportStory";
import StoryEditor, { type StoryDraft } from "./StoryEditor";
import { StoryPlayer } from "./StoryPlayer";
import SocialShare from "./SocialShare";
import MemberOverview from "./MemberOverview";

export type NetworkAuth = { isAuthenticated: boolean; loading: boolean; userName?: string | null; userId?: number; error?: boolean; onRetry: () => void; onSignIn: () => void };
type Navigate = (path: string) => void;
const message = (error: unknown) => error instanceof Error ? error.message : "Something went wrong. Please try again.";
const link = (type: "project" | "challenge", id: number) => `${window.location.origin}/${type}/${id}`;
const validId = (id: string) => /^\d+$/.test(id) && Number(id) > 0 && Number(id) <= 2147483647;

function Notice({ children, error = false }: { children: React.ReactNode; error?: boolean }) {
  return <div className={`network-notice ${error ? "is-error" : ""}`} role={error ? "alert" : "status"}>{children}</div>;
}
export function AuthenticityDisclosure({ creatorAuthenticityAttested }: { creatorAuthenticityAttested: boolean }) {
  return <section className="story-context" aria-label="Creator footage attestation"><p className="eyebrow">CREATOR FOOTAGE ATTESTATION</p><p>{creatorAuthenticityAttested ? "The creator attests that the footage shows real work performed by the credited person, is not AI-generated, and has not been visually altered to misrepresent the work or result. Ordinary truthful trims and captions are allowed." : "No creator footage attestation is on record for this story."}</p><p>Footage is not independently verified. Nobody can reliably determine from video alone whether it is AI-generated or accurately represents the work. Sign in and use Report for suspected fabricated or misleading work.</p></section>;
}
function SignInPrompt({ auth, text }: { auth: NetworkAuth; text: string }) {
  return <div className="sign-in-banner"><div><strong>{auth.loading ? "Checking your session…" : auth.error ? "Unable to check your session." : "Sign in to take part."}</strong><p>{auth.error ? "Check your connection and try again." : text}</p></div>{!auth.loading && (auth.error ? <button className="button-dark" type="button" onClick={auth.onRetry}>Try again</button> : <button className="button-dark" type="button" onClick={auth.onSignIn}>Sign in <ArrowRight size={16} /></button>)}</div>;
}
function ReportContent({ auth, target }: { auth: NetworkAuth; target: { profileUserId: number } | { challengeId: number } }) {
  const report = trpc.network.reports.create.useMutation();
  const [open, setOpen] = useState(false);
  const [status, setStatus] = useState("");
  const label = "profileUserId" in target ? "profile" : "challenge";

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    setStatus("");
    try {
      await report.mutateAsync({ ...target, reason: String(data.get("reason") ?? ""), details: String(data.get("details") ?? "") });
      setOpen(false);
      setStatus("Report submitted. Thank you.");
    } catch (error) { setStatus(message(error)); }
  }

  return <section aria-label={`Report ${label}`}>
    <button type="button" className="button-outline" aria-expanded={open} onClick={() => {
      if (!auth.isAuthenticated) { if (auth.error) auth.onRetry(); else auth.onSignIn(); return; }
      setStatus("");
      setOpen(value => !value);
    }}><Flag size={16} /> Report {label}</button>
    {open && <form className="network-form report-form" onSubmit={event => void submit(event)}>
      <Field label="Reason *"><input name="reason" required maxLength={200} /></Field>
      <Field label="Details (optional)"><textarea name="details" maxLength={2000} rows={3} /></Field>
      <button type="submit" className="button-dark" disabled={report.isPending}>{report.isPending ? "Sending…" : "Send report"}</button>
    </form>}
    {status && <p className="field-note" role="status">{status}</p>}
  </section>;
}

function toBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("Could not read the selected file."));
    reader.onload = () => typeof reader.result === "string" && reader.result.includes(",") ? resolve(reader.result.split(",")[1]) : reject(new Error("Could not read the selected file."));
    reader.readAsDataURL(file);
  });
}

// A composer is one in-memory draft. Once a publish has been attempted, an
// error may mean the response, not the commit, was lost. Never silently rotate
// the key or send edited content under it; let the member restore the draft.
export function createDraftPublishGuard(random: Pick<Crypto, "getRandomValues"> | undefined = globalThis.crypto) {
  let key: string | undefined;
  let attempted: { signature: string; files: File[] } | undefined;
  function snapshot(draft: StoryDraft) {
    return {
      signature: JSON.stringify([draft.title.trim(), draft.description.trim(), draft.profession.trim(), draft.workType,
        draft.clips.map(clip => [clip.stage, clip.start, clip.end, clip.caption.trim()]), draft.rightsAttested, draft.authenticityAttested]),
      files: draft.clips.map(clip => clip.file),
    };
  }
  function prepare(draft: StoryDraft): string {
    const next = snapshot(draft);
    if (attempted && (attempted.signature !== next.signature || attempted.files.length !== next.files.length || attempted.files.some((file, i) => file !== next.files[i]))) {
      throw new Error("The previous publish may have succeeded. Restore the exact draft to retry, or check your stories before starting a new one.");
    }
    if (!key) {
      try {
        if (typeof random?.getRandomValues !== "function") throw new Error("Secure randomness unavailable");
        const bytes = new Uint8Array(16);
        random.getRandomValues(bytes);
        key = Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
      } catch {
        throw new Error("Secure randomness is unavailable. Publishing is disabled; use a supported secure browser and try again.");
      }
    }
    return key;
  }
  return { prepare, markPublishStarted: (draft: StoryDraft) => { attempted = snapshot(draft); }, hasStarted: () => Boolean(attempted) };
}
function Field({ label, children }: { label: string; children: React.ReactNode }) { return <label className="network-field"><span>{label}</span>{children}</label>; }
function More({ hasMore, loading, onClick }: { hasMore?: boolean; loading: boolean; onClick: () => void }) {
  return hasMore ? <button className="button-outline more-button" type="button" disabled={loading} onClick={onClick}>{loading ? "Loading…" : "Load more"}</button> : null;
}

export function Composer({ auth, challenge, onBack, navigate }: { auth: NetworkAuth; challenge?: { id: number; title: string; profession: string }; onBack: () => void; navigate: Navigate }) {
  const utils = trpc.useUtils();
  const upload = trpc.network.clips.upload.useMutation();
  const reserveTus = trpc.network.clips.reserve.useMutation();
  const completeTus = trpc.network.clips.complete.useMutation();
  const publish = trpc.network.projects.publish.useMutation();
  const cache = useRef(new Map<File, string>());
  const publishGuard = useRef<ReturnType<typeof createDraftPublishGuard> | null>(null);
  // Keep the originating account even if the session changes during a draft.
  const originatingUserId = useRef(auth.userId).current;
  const [published, setPublished] = useState<{ id: number; draft: StoryDraft } | null>(null);
  const [exportFile, setExportFile] = useState<File | null>(null);
  const [exportBusy, setExportBusy] = useState(false);
  const [transferStatus, setTransferStatus] = useState("");
  const [progress, setProgress] = useState(0);
  const [exportStatus, setExportStatus] = useState("");
  if (!auth.isAuthenticated) return <div className="single-page"><div className="page-heading"><p className="eyebrow">YOUR WORK, YOUR STORY</p><h1>Show the work<span className="orange">.</span></h1><p className="page-deck">Bring people along for the whole process.</p></div><SignInPrompt auth={auth} text="A real account is needed to upload or publish." /></div>;
  function transferLargeVideo(file: File, uploadId: string, index: number, total: number) {
    const endpoint = new URL("/api/network/uploads", window.location.origin).toString();
    return new Promise<void>((resolve, reject) => {
      const task = new TusUpload(file, {
        endpoint,
        chunkSize: 6 * 1024 * 1024,
        retryDelays: [0, 3000, 5000, 10000, 20000],
        uploadDataDuringCreation: false,
        removeFingerprintOnSuccess: true,
        storeFingerprintForResuming: true,
        fingerprint: async selected => `workrival:${uploadId}:${selected.size}:${selected.type}:${selected.lastModified}`,
        headers: previewAuthHeaders(),
        metadata: { uploadId },
        onProgress: (sent, size) => {
          const percent = size > 0 ? Math.floor((sent / size) * 100) : 0;
          setTransferStatus(`Uploading video ${index + 1} of ${total} · ${percent}%`);
        },
        onError: () => reject(new Error("Large video upload stopped. Retry with the unchanged story draft.")),
        onSuccess: () => resolve(),
      });
      let started = false;
      const start = () => { if (!started) { started = true; task.start(); } };
      void task.findPreviousUploads().then(previous => {
        const prior = previous.find(item => item.metadata?.uploadId === uploadId && item.size === file.size);
        if (prior) task.resumeFromPreviousUpload(prior);
        start();
      }).catch(start);
    });
  }
  async function submit(draft: StoryDraft) {
    if (typeof originatingUserId !== "number" || !Number.isSafeInteger(originatingUserId) || originatingUserId <= 0) throw new Error("Your original account could not be confirmed. Reopen the composer and try again.");
    if (!draft.rightsAttested) throw new Error("Confirm permission and truthful representation before uploading.");
    if (!draft.authenticityAttested) throw new Error("Confirm the separate footage attestation before uploading.");
    const guard = publishGuard.current ??= createDraftPublishGuard();
    const idempotencyKey = guard.prepare(draft);
    const clips: { stage: "before" | "process" | "after"; uploadId: string; start: number; end: number; caption: string }[] = [];
    let result: { id: number; hidden?: true };
    try {
      for (const [index, clip] of draft.clips.entries()) {
        const mime = clip.file.type;
        if (mime !== "video/mp4" && mime !== "video/webm" && mime !== "video/quicktime") throw new Error("Choose an MP4, MOV or WebM video.");
        if (!clip.file.size || clip.file.size > 20 * 1024 * 1024) throw new Error("Each video must be non-empty and no larger than 20 MB.");
        let uploadId = cache.current.get(clip.file);
        if (clip.file.size > 6 * 1024 * 1024) {
          if (!uploadId) {
            setTransferStatus(`Preparing large video ${index + 1} of ${draft.clips.length}…`);
            const reserved = await reserveTus.mutateAsync({ expectedUserId: originatingUserId, filename: clip.file.name, mimeType: mime, byteLength: clip.file.size });
            uploadId = reserved.uploadId;
            cache.current.set(clip.file, uploadId);
          }
          const resume = await utils.network.clips.resume.fetch({ expectedUserId: originatingUserId, uploadId, byteLength: clip.file.size, mimeType: mime });
          if (!resume.completed) {
            await transferLargeVideo(clip.file, uploadId, index, draft.clips.length);
            await completeTus.mutateAsync({ expectedUserId: originatingUserId, uploadId });
          }
        } else if (!uploadId) {
          const result = await upload.mutateAsync({ expectedUserId: originatingUserId, filename: clip.file.name, mimeType: mime, base64: await toBase64(clip.file) });
          uploadId = result.uploadId;
          cache.current.set(clip.file, uploadId);
        }
        if (!uploadId) throw new Error("Video upload could not be confirmed.");
        clips.push({ stage: clip.stage, uploadId, start: clip.start, end: clip.end, caption: clip.caption });
      }
      setTransferStatus("Publishing your story…");
      guard.markPublishStarted(draft);
      result = await publish.mutateAsync({ expectedUserId: originatingUserId, idempotencyKey, title: draft.title, description: draft.description, profession: draft.profession, workType: draft.workType, clips, challengeId: challenge?.id ?? null, rightsConsent: true, truthfulWork: true, authenticityAttestation: draft.authenticityAttested });
      if (!Number.isSafeInteger(result?.id) || result.id <= 0) throw new Error("Publication could not be confirmed.");
    } catch (error) {
      setTransferStatus("");
      const retry = guard.hasStarted() ? " The publish may have succeeded. Retry the unchanged draft here or check your stories before leaving; leaving discards this draft's retry key." : " An upload response may have been lost; its reserved capacity and original may remain even if you retry.";
      throw new Error(`${message(error)}${retry}`);
    }
    setTransferStatus("");
    if (result.hidden) throw new Error(`Story ${result.id} was previously published and is now hidden. It has not been republished. Start a new story only if you intend to publish again.`);
    setPublished({ id: result.id, draft });
    void utils.network.projects.list.invalidate();
    if (challenge) void utils.network.challenges.entries.invalidate({ challengeId: challenge.id });
  }
  async function doExport() {
    if (!published) return;
    setExportBusy(true); setExportStatus(""); setExportFile(null);
    try {
      const file = await exportStory(published.draft.clips.map(({ file, start, end, stage }) => ({ file, start, end, stage })), setProgress);
      setExportFile(file); setExportStatus("Export ready. Captions are not included; check the video and audio before sharing.");
    } catch (error) { setExportStatus(message(error)); }
    finally { setExportBusy(false); }
  }
  async function doShareExport() {
    if (!exportFile) return;
    try { const result = await shareExport(exportFile); setExportStatus(result === "share-opened" ? "Share dialog closed; this does not confirm a post was published." : "Download started."); }
    catch (error) { setExportStatus(error instanceof Error && error.name === "AbortError" ? "Sharing cancelled." : message(error)); }
  }
  return <div className="single-page"><div className="network-notice" role="status"><strong>Video publishing is paused.</strong> Private-storage and deletion code is not enabled until live behavior is validated.</div><div className="network-notice"><strong>Why this is paused:</strong> New private-bucket operations have not been verified against live Storage. Older direct storage links may still expose original videos, including footage trimmed from a story. Do not upload sensitive client footage.</div>{challenge && <p className="field-note">One currently public entry per account per challenge. To enter again, open your previous story and select Hide story first. Hiding blocks new WorkRival playback; older direct storage links may still work.</p>}{transferStatus && <Notice>{transferStatus}</Notice>}<StoryEditor onPublish={submit} onCancel={onBack} defaultProfession={challenge?.profession} challengeTitle={challenge?.title} /><p className="field-note publish-privacy-note">Uploads and story publishing stay disabled until the private bucket, access checks and deletion behavior pass live validation.</p>{published && <section className="network-panel export-panel"><p className="eyebrow">YOUR STORY IS LIVE</p><h2>Take it with you.</h2><p>Open your story to share its link, or make an optional video file from the selected clips.</p><div className="network-actions"><button type="button" className="button-dark" onClick={() => navigate(`/project/${published.id}`)}>View your story <ArrowRight size={16} /></button><button type="button" className="button-outline" disabled={exportBusy} onClick={() => void doExport()}>{exportBusy ? `Exporting ${Math.round(progress * 100)}%` : "Export video"}</button>{exportFile && <button type="button" className="button-outline" onClick={() => void doShareExport()}>Share or download file</button>}</div><p className="field-note">{EXPORT_STORY_NOTICE} Captions are not included. This does not publish to a social account.</p>{exportStatus && <p className="field-note" role="status">{exportStatus}</p>}</section>}</div>;
}

export function ProfileScreen({ auth, navigate }: { auth: NetworkAuth; navigate: Navigate }) {
  const utils = trpc.useUtils();
  const originatingUserId = useRef(auth.userId).current;
  const profile = trpc.network.profile.me.useQuery(undefined, { enabled: auth.isAuthenticated, retry: false, refetchOnWindowFocus: false });
  const resume = trpc.network.profile.getResume.useQuery(undefined, { enabled: auth.isAuthenticated, retry: false, refetchOnWindowFocus: false });
  const stories = trpc.network.projects.list.useInfiniteQuery({ limit: 20, userId: auth.userId }, { enabled: auth.isAuthenticated && !!auth.userId, getNextPageParam: last => last.nextCursor ?? undefined });
  const save = trpc.network.profile.upsert.useMutation();
  const upload = trpc.network.profile.uploadResume.useMutation();
  const remove = trpc.network.profile.deleteResume.useMutation();
  const [form, setForm] = useState({ displayName: "", profession: "", location: "", bio: "", isPublic: true, openToWork: false });
  const [status, setStatus] = useState("");
  const [resumeStatus, setResumeStatus] = useState("");
  useEffect(() => {
    if (!profile.isSuccess) return;
    const p = profile.data;
    setForm({ displayName: p?.displayName ?? auth.userName ?? "", profession: p?.profession ?? "", location: p?.location ?? "", bio: p?.bio ?? "", isPublic: p?.isPublic ?? true, openToWork: p?.openToWork ?? false });
  }, [profile.isSuccess, profile.data, auth.userName]);
  async function saveProfile(event: FormEvent) {
    event.preventDefault(); setStatus("");
    try { await save.mutateAsync({ ...form, displayName: form.displayName.trim(), profession: form.profession.trim(), location: form.location.trim() || null, bio: form.bio.trim() || null }); await utils.network.profile.me.invalidate(); setStatus("Profile saved."); }
    catch (error) { setStatus(message(error)); }
  }
  async function uploadPdf(file?: File) {
    if (!file) return;
    setResumeStatus("");
    if (typeof originatingUserId !== "number" || !Number.isSafeInteger(originatingUserId) || originatingUserId <= 0) { setResumeStatus("Your original account could not be confirmed. Reopen your profile and try again."); return; }
    if (!/\.pdf$/i.test(file.name) || (file.type && file.type !== "application/pdf")) { setResumeStatus("Choose a PDF file."); return; }
    if (!file.size || file.size > 2 * 1024 * 1024) { setResumeStatus("The PDF must be non-empty and no larger than 2 MB."); return; }
    try { await upload.mutateAsync({ expectedUserId: originatingUserId, filename: file.name, base64: await toBase64(file) }); await resume.refetch(); setResumeStatus("Résumé saved privately."); }
    catch (error) { setResumeStatus(message(error)); }
  }
  function downloadPdf() {
    if (!resume.data) return;
    try {
      const bytes = Uint8Array.from(atob(resume.data.contentBase64), c => c.charCodeAt(0));
      const url = URL.createObjectURL(new Blob([bytes], { type: "application/pdf" }));
      const a = document.createElement("a"); a.href = url; a.download = resume.data.filename; a.click(); setTimeout(() => URL.revokeObjectURL(url), 60000);
    } catch { setResumeStatus("Could not open this PDF on your device."); }
  }
  const items = stories.data?.pages.flatMap(page => page.items) ?? [];
  return <div className="single-page profile-page"><div className="page-heading"><p className="eyebrow"><span className="orange-dot" /> YOUR CORNER OF THE WORKSHOP</p><h1>Make it<br /><em>yours.</em></h1><p className="page-deck">Your craft is the headline. Share as much or as little as you like.</p></div>
    {auth.isAuthenticated && <MemberOverview profile={{ data: profile.data, loading: profile.isLoading || profile.isFetching, error: profile.isError, retry: () => { void profile.refetch(); } }} />}
    {!auth.isAuthenticated ? <SignInPrompt auth={auth} text="Sign in to save your profile, share stories and manage your private résumé." /> : (profile.isLoading || profile.isFetching) ? <Notice>Loading your profile…</Notice> : profile.isError ? <Notice error>Couldn’t load your profile. Please try again in a moment. <button type="button" className="text-link" onClick={() => void profile.refetch()}>Try again</button></Notice> : <>
      <section className="content-section" id="profile-details"><div className="section-label"><span>PERSONAL DETAILS</span><span className="section-label-trailing">YOUR PROFILE</span></div><form className="network-form" onSubmit={saveProfile}>
        <div className="network-form-grid"><Field label="Display name *"><input required maxLength={80} value={form.displayName} onChange={e => setForm({ ...form, displayName: e.target.value })} /></Field><Field label="Profession *"><input required maxLength={100} value={form.profession} onChange={e => setForm({ ...form, profession: e.target.value })} placeholder="e.g. Carpenter" /></Field><Field label="General location"><input maxLength={150} value={form.location} onChange={e => setForm({ ...form, location: e.target.value })} placeholder="City or region" /></Field><Field label="Experience / about you"><textarea rows={4} maxLength={3000} value={form.bio} onChange={e => setForm({ ...form, bio: e.target.value })} /></Field></div>
        <div className="network-checks"><label><input type="checkbox" checked={form.isPublic} onChange={e => setForm({ ...form, isPublic: e.target.checked })} /><span><strong>Public profile</strong><small>Show your profile details on your public stories. Stories remain public separately.</small></span></label><label><input type="checkbox" checked={form.openToWork} onChange={e => setForm({ ...form, openToWork: e.target.checked })} /><span><strong>Open to work</strong><small>Optional and off by default. Visible only when your profile is public.</small></span></label></div>
        <button type="submit" className="button-dark" disabled={save.isPending}>{save.isPending ? "Saving…" : "Save profile"}</button>{status && <p className="field-note" role="status">{status}</p>}
      </form>{profile.data?.moderationHidden && <Notice>A moderator hid this profile from public view.</Notice>}</section>
      <section className="content-section"><div className="section-label"><span>OPTIONAL RÉSUMÉ</span><span className="section-label-trailing">PRIVATE</span></div><div className="resume-row"><div className="resume-icon"><FileText size={21} /></div><div className="resume-copy"><h3>For your eyes only</h3><p>Optional PDF, up to 2 MB. Only you can access it; being open to work does not share it.</p></div></div>{(resume.isLoading || resume.isFetching) ? <p className="field-note">Checking your résumé…</p> : resume.isError ? <Notice error>Couldn’t load résumé status. Please try again in a moment. <button type="button" className="text-link" onClick={() => void resume.refetch()}>Try again</button></Notice> : <><p className="field-note">{resume.data ? `On file: ${resume.data.filename}` : "No résumé on file."}</p><div className="network-actions"><label className={`button-outline upload-label ${upload.isPending ? "is-disabled" : ""}`}>{upload.isPending ? "Uploading…" : resume.data ? "Replace PDF" : "Upload PDF"}<input type="file" accept="application/pdf,.pdf" disabled={upload.isPending} onChange={e => { void uploadPdf(e.target.files?.[0]); e.target.value = ""; }} /></label>{resume.data && <><button type="button" className="button-outline" onClick={downloadPdf}>Download my PDF</button><button type="button" className="button-outline" disabled={remove.isPending} onClick={() => { if (window.confirm("Remove your private résumé?")) void remove.mutateAsync().then(() => resume.refetch()).then(() => setResumeStatus("Résumé removed.")).catch(error => setResumeStatus(message(error))); }}>Remove</button></>}</div></>}{resumeStatus && <p className="field-note" role="status">{resumeStatus}</p>}</section>
      <section className="content-section" id="your-public-stories"><div className="section-label"><span>YOUR PUBLIC STORIES</span></div>{stories.isLoading ? <Notice>Loading your stories…</Notice> : stories.isError ? <Notice error>Couldn’t load your stories. Please try again in a moment.</Notice> : !items.length ? <Notice>No public stories yet.</Notice> : <div className="challenge-list">{items.map(item => <article className="challenge-item" key={item.id}><div><span className="eyebrow">{item.profession}</span><h3>{item.title}</h3></div><button className="icon-button" type="button" aria-label={`Open ${item.title}`} onClick={() => navigate(`/project/${item.id}`)}><ArrowRight size={20} /></button></article>)}</div>}<More hasMore={stories.hasNextPage} loading={stories.isFetchingNextPage} onClick={() => void stories.fetchNextPage()} /></section>
    </>}
  </div>;
}

export function ChallengeControls({ auth, navigate }: { auth: NetworkAuth; navigate: Navigate }) {
  const examples = trpc.network.challenges.examples.useQuery(undefined, { retry: false });
  const create = trpc.network.challenges.create.useMutation();
  const utils = trpc.useUtils();
  const [form, setForm] = useState({ title: "", profession: "", description: "" });
  const [error, setError] = useState("");
  async function start(input: { title: string; profession: string; description: string } | { exampleId: 1 | 2 }) {
    setError("");
    try { const result = await create.mutateAsync(input); void utils.network.challenges.list.invalidate(); navigate(`/challenge/${result.id}`); }
    catch (e) { setError(message(e)); }
  }
  return <><section className="content-section"><div className="section-label"><span>START A CHALLENGE</span><span className="section-label-trailing">YOUR IDEA</span></div>{!auth.isAuthenticated ? <SignInPrompt auth={auth} text="Sign in to create a real challenge from your own idea or a suggestion." /> : <form className="network-form" onSubmit={e => { e.preventDefault(); void start({ title: form.title.trim(), profession: form.profession.trim(), description: form.description.trim() }); }}><div className="network-form-grid"><Field label="Challenge title *"><input required maxLength={160} value={form.title} onChange={e => setForm({ ...form, title: e.target.value })} /></Field><Field label="Profession *"><input required maxLength={100} value={form.profession} onChange={e => setForm({ ...form, profession: e.target.value })} /></Field><Field label="What should people show? *"><textarea required maxLength={3000} rows={3} value={form.description} onChange={e => setForm({ ...form, description: e.target.value })} /></Field></div><button className="button-dark" type="submit" disabled={create.isPending}>{create.isPending ? "Creating…" : "Create challenge"}</button></form>}{error && <Notice error>{error}</Notice>}</section>
  <section className="content-section"><div className="section-label"><span>NEED AN IDEA?</span><span className="section-label-trailing">SUGGESTIONS, NOT LIVE CHALLENGES</span></div>{examples.isLoading ? <Notice>Loading suggestions…</Notice> : examples.isError ? <Notice error>Couldn’t load suggestions. Please try again in a moment.</Notice> : examples.data?.map(example => <article className="challenge-item" key={example.exampleId}><div><p className="eyebrow">SUGGESTION · {example.profession}</p><h3>{example.title}</h3><p>{example.description}</p></div><button className="button-outline" type="button" disabled={create.isPending} onClick={() => { if (!auth.isAuthenticated) { if (auth.error) auth.onRetry(); else auth.onSignIn(); return; } if (example.exampleId === 1 || example.exampleId === 2) void start({ exampleId: example.exampleId }); }}>Create</button></article>)}</section></>;
}

export function ChallengeDetail({ id: rawId, auth, navigate, onTitle }: { id: string; auth: NetworkAuth; navigate: Navigate; onTitle: (title: string) => void }) {
  const id = Number(rawId);
  const valid = validId(rawId);
  const challengeQuery = trpc.network.challenges.get.useQuery({ id: valid ? id : 1 }, { enabled: valid, retry: false });
  const entries = trpc.network.challenges.entries.useInfiniteQuery({ challengeId: valid ? id : 1, limit: 20 }, { enabled: Boolean(challengeQuery.data), getNextPageParam: last => last.nextCursor ?? undefined, retry: false });
  const vote = trpc.network.challenges.vote.useMutation();
  const [entering, setEntering] = useState(false);
  const [voteStatus, setVoteStatus] = useState("");
  const [voted, setVoted] = useState(false);
  const challenge = challengeQuery.data;
  useEffect(() => { if (challenge) onTitle(`${challenge.title} | Community challenge — WorkRival`); }, [challenge?.title, onTitle]);
  if (!valid) return <div className="single-page"><Notice error>Invalid challenge link.</Notice></div>;
  if (challengeQuery.isError || entries.isError) return <div className="single-page"><button className="back-link" onClick={() => navigate("/")}><ArrowLeft size={16} /> Back to Discover</button><Notice error>Couldn’t load this challenge. Please try again in a moment.</Notice></div>;
  if (challengeQuery.isLoading) return <div className="single-page"><Notice>Loading challenge…</Notice></div>;
  if (!challenge) return <div className="single-page"><Notice error>Challenge not found.</Notice></div>;
  if (entering) return <Composer key={id} auth={auth} challenge={challenge} onBack={() => setEntering(false)} navigate={navigate} />;
  const items = entries.data?.pages.flatMap(page => page.items) ?? [];
  async function castVote(projectId: number) {
    if (!auth.isAuthenticated) { if (auth.error) auth.onRetry(); else auth.onSignIn(); return; }
    setVoteStatus("");
    try { await vote.mutateAsync({ challengeId: id, projectId }); setVoted(true); setVoteStatus("Your community choice vote was recorded."); await entries.refetch(); }
    catch (error) { setVoteStatus(message(error)); }
  }
  return <div className="single-page"><button className="back-link" type="button" onClick={() => navigate("/")}><ArrowLeft size={16} /> Back to Discover</button><div className="page-heading detail-heading"><p className="eyebrow"><span className="orange-dot" /> {challenge.profession} · {challenge.isExample ? "CREATED FROM A SUGGESTION" : "COMMUNITY CHALLENGE"}</p><h1>{challenge.title}<span className="orange">.</span></h1><p className="page-deck">{challenge.description}</p></div><ReportContent key={challenge.id} auth={auth} target={{ challengeId: challenge.id }} /><div className="network-actions"><button type="button" className="button-dark" onClick={() => setEntering(true)}>Enter with a story <ArrowRight size={16} /></button><SocialShare title={challenge.title} url={link("challenge", id)} label="Share challenge" /></div><p className="field-note">One currently public entry per account per challenge. To enter again, open your previous story and select Hide story first. Hiding does not delete the original files, which may still be accessible via storage links.</p><div className="challenge-feature detail-feature"><div className="challenge-feature-icon"><Trophy size={26} /></div><div><p className="eyebrow">COMMUNITY CHOICE</p><h2>Recognition, not a qualification.</h2><p>Each signed-in member can vote once per challenge. A vote is appreciation, not proof of skill or a hiring score.</p></div></div><section className="content-section"><div className="section-label"><span>THE ENTRIES</span><span className="section-label-trailing">COMMUNITY STORIES</span></div>{entries.isLoading ? <Notice>Loading entries…</Notice> : !items.length ? <Notice>No entries yet. Be the first to share your work.</Notice> : <div className="entry-list">{items.map(item => <article className="entry-item" key={item.id}><button className="entry-story" type="button" onClick={() => navigate(`/project/${item.id}`)}><span className="eyebrow">{item.profession} · {item.author.displayName}</span><h3>{item.title}</h3><p>{item.description}</p><span className="entry-link">View story <ArrowRight size={15} /></span></button><div className="entry-vote"><span>{item.voteCount} {item.voteCount === 1 ? "vote" : "votes"}</span><button className="button-outline" type="button" disabled={vote.isPending || voted} onClick={() => void castVote(item.id)}>{voted ? "Vote recorded" : "Vote"}</button></div></article>)}</div>}<p className="field-note" role="status">{voteStatus}</p><More hasMore={entries.hasNextPage} loading={entries.isFetchingNextPage} onClick={() => void entries.fetchNextPage()} /></section></div>;
}

export function ProjectDetail({ id: rawId, auth, navigate, onTitle }: { id: string; auth: NetworkAuth; navigate: Navigate; onTitle: (title: string) => void }) {
  const id = Number(rawId), valid = validId(rawId);
  const project = trpc.network.projects.get.useQuery({ id: valid ? id : 1 }, { enabled: valid, retry: false });
  const author = trpc.network.profile.get.useQuery({ userId: project.data?.userId ?? 1 }, { enabled: !!project.data?.userId, retry: false });
  const hide = trpc.network.projects.hide.useMutation();
  const report = trpc.network.reports.create.useMutation();
  const utils = trpc.useUtils();
  const [hidden, setHidden] = useState(false);
  const [hideCleanup, setHideCleanup] = useState<{ enabled: boolean; deleted: number; pending: number; retainedShared: number } | null>(null);
  const [status, setStatus] = useState("");
  const [reporting, setReporting] = useState(false);
  const [reason, setReason] = useState("");
  const [details, setDetails] = useState("");
  useEffect(() => { if (hidden) onTitle("WorkRival — Show the work"); else if (project.data) onTitle(`${project.data.title} | Work story — WorkRival`); }, [project.data?.title, hidden, onTitle]);
  if (!valid) return <div className="single-page"><Notice error>Invalid project link.</Notice></div>;
  if (hidden) return <div className="single-page"><Notice>{!hideCleanup?.enabled ? "Story hidden from public listings. Private-media cleanup is not enabled yet; older direct storage links may still work." : hideCleanup.pending ? "Story hidden. New playback requests are blocked; physical media deletion is pending and will be retried." : hideCleanup.retainedShared ? "Story hidden. Its video remains stored because another public story still uses it." : hideCleanup.deleted ? "Story hidden. Unshared original media was deleted." : "Story hidden. No unshared media required deletion."}</Notice><button className="button-outline" type="button" onClick={() => navigate("/")}>Back to Discover</button></div>;
  if (project.isLoading) return <div className="single-page"><Notice>Loading story…</Notice></div>;
  if (project.isError || !project.data) return <div className="single-page"><Notice error>Couldn’t load this story. Please try again in a moment.</Notice><button className="button-outline" type="button" onClick={() => navigate("/")}>Back to Discover</button></div>;
  const p = project.data;
  async function submitReport(event: FormEvent) {
    event.preventDefault(); setStatus("");
    try { await report.mutateAsync({ projectId: id, reason: reason.trim(), details: details.trim() || null }); setReporting(false); setStatus("Report submitted. Thank you."); }
    catch (error) { setStatus(message(error)); }
  }
  async function hideStory() {
    if (!window.confirm("Hide this story from public listings? Older direct storage links may remain accessible; the app will not claim that original files were deleted until private-media cleanup is enabled.")) return;
    try { const result = await hide.mutateAsync({ id }); setHideCleanup(result.cleanup); setHidden(true); void utils.network.projects.list.invalidate(); void utils.network.challenges.entries.invalidate(); }
    catch (error) { setStatus(message(error)); }
  }
  return <div className="single-page"><button className="back-link" type="button" onClick={() => navigate("/")}><ArrowLeft size={16} /> Back to Discover</button><div className="page-heading detail-heading"><p className="eyebrow"><span className="orange-dot" /> {p.profession} · {p.workType === "client" ? "CLIENT WORK" : "PRACTICE"}</p><h1>{p.title}<span className="orange">.</span></h1><p className="page-deck">By {p.author.displayName}{author.data?.location ? ` · ${author.data.location}` : ""}</p>{author.data?.openToWork && <p className="availability-badge">OPEN TO WORK</p>}</div><StoryPlayer clips={p.clips.map(clip => ({ stage: clip.stage, url: clip.url, start: clip.start, end: clip.end, caption: clip.caption }))} /><AuthenticityDisclosure creatorAuthenticityAttested={p.creatorAuthenticityAttested} /><section className="story-context"><p className="eyebrow">THE STORY BEHIND THE WORK</p><p>{p.description}</p>{author.data?.bio && <><p className="eyebrow">ABOUT THE MAKER</p><p>{author.data.bio}</p></>}{author.data && <ReportContent key={author.data.userId} auth={auth} target={{ profileUserId: author.data.userId }} />}</section><div className="network-actions"><SocialShare title={p.title} url={link("project", id)} label="Share story" />{p.challengeId && <button className="button-outline" type="button" onClick={() => navigate(`/challenge/${p.challengeId}`)}>View challenge</button>}{auth.userId === p.userId && <button className="button-outline" type="button" disabled={hide.isPending} onClick={() => void hideStory()}>{hide.isPending ? "Hiding…" : "Hide story"}</button>}<button className="button-outline" type="button" onClick={() => { if (!auth.isAuthenticated) { if (auth.error) auth.onRetry(); else auth.onSignIn(); return; } setReporting(!reporting); }}><Flag size={16} /> Report suspected fabricated or misleading work</button></div><p className="field-note">Cuts and captions can leave out context. Footage edited before upload can’t be verified. Sharing a link is not direct video publishing.</p>{reporting && <form className="network-form report-form" onSubmit={e => void submitReport(e)}><Field label="Reason *"><input required maxLength={200} placeholder="e.g. suspected fabricated or misleading work" value={reason} onChange={e => setReason(e.target.value)} /></Field><Field label="Details (optional)"><textarea maxLength={2000} rows={3} value={details} onChange={e => setDetails(e.target.value)} /></Field><button className="button-dark" type="submit" disabled={report.isPending}>{report.isPending ? "Sending…" : "Send report"}</button></form>}{status && <p className="field-note" role="status">{status}</p>}</div>;
}
