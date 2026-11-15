import { useAuth } from "@/_core/hooks/useAuth";
import { startLogin } from "@/const";
import { trpc } from "@/lib/trpc";
import { useLocation, useRoute } from "wouter";
import { ChallengeControls, ChallengeDetail, Composer, ProfileScreen, ProjectDetail } from "@/components/NetworkViews";
import { SocialConnectionsPanel } from "@/components/SocialConnections";
import { ModerationPanel } from "@/components/ModerationPanel";
import * as Dialog from "@radix-ui/react-dialog";
import {
  ArrowDownRight,
  ArrowRight,
  Bookmark,
  Check,
  CircleHelp,
  Compass,
  FileText,
  LogOut,
  Menu,
  Plus,
  ShieldCheck,
  Trophy,
  UserRound,
  X,
} from "lucide-react";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import * as React from "react";

export type AppTab = "discover" | "challenges" | "create" | "profile";
export type CraftCategory = "All" | "Automotive" | "Barbering" | "Carpentry";

// These view models are intentionally independent of the in-progress API contract.
export type ProjectSummary = {
  id: string | number;
  title: string;
  category: string;
  profession?: string | null;
  location?: string | null;
  description?: string | null;
  coverUrl?: string | null;
  videoUrl?: string | null;
  authorName?: string | null;
  workType?: string | null;
};
export type ChallengeSummary = {
  id: string | number;
  title: string;
  profession: string;
  description?: string | null;
  isExample?: boolean;
};
export type ProfileSummary = {
  name?: string | null;
  profession?: string | null;
  location?: string | null;
  openToWork?: boolean;
  hasResume?: boolean;
};
export type HomeProps = {
  // Undefined means not connected; an empty array means the real query returned no records.
  projects?: ProjectSummary[];
  challenges?: ChallengeSummary[];
  profile?: ProfileSummary | null;
  editor?: ReactNode;
  onOpenProject?: (project: ProjectSummary) => void;
  onOpenChallenge?: (challenge: ChallengeSummary) => void;
  onOpenToWorkChange?: (value: boolean) => void | Promise<void>;
  // Resolve only after the private PDF upload succeeds; reject on failure.
  onResumeUpload?: (file: File) => void | Promise<void>;
};

const categories: { name: Exclude<CraftCategory, "All">; image: string; label: string }[] = [
  { name: "Automotive", image: "/auto.jpg", label: "Auto" },
  { name: "Barbering", image: "/barber.jpg", label: "Barbering" },
  { name: "Carpentry", image: "/carpenter.jpg", label: "Carpentry" },
];

const navigation: { id: AppTab; label: string; icon: typeof Compass }[] = [
  { id: "discover", label: "Discover", icon: Compass },
  { id: "challenges", label: "Challenges", icon: Trophy },
  { id: "create", label: "Create", icon: Plus },
  { id: "profile", label: "Profile", icon: UserRound },
];

function Brand({ onClick }: { onClick: () => void }) {
  return (
    <button className="brand" type="button" onClick={onClick} aria-label="WorkRival — Real skill. Real competition. Go to Discover">
      <img className="brand-mark" src="/workrival-mark.svg" alt="" aria-hidden="true" />
      <span className="brand-copy">
        <span className="brand-wordmark">Work<span className="brand-rival">Rival</span></span>
        <span className="brand-tagline">REAL SKILL. REAL COMPETITION.</span>
      </span>
    </button>
  );
}

function Navigation({ tab, setTab, mobile = false }: { tab: AppTab; setTab: (tab: AppTab) => void; mobile?: boolean }) {
  return (
    <nav className={mobile ? "bottom-nav" : "side-nav"} aria-label={mobile ? "Mobile navigation" : "Main navigation"}>
      {navigation.map(({ id, label, icon: Icon }) => (
        <button
          key={id}
          type="button"
          className={`nav-item ${tab === id ? "is-active" : ""} ${id === "create" ? "nav-create" : ""}`}
          aria-current={tab === id ? "page" : undefined}
          onClick={() => setTab(id)}
        >
          <span className="nav-icon"><Icon size={mobile ? 21 : 20} strokeWidth={1.8} aria-hidden="true" /></span>
          <span>{label}</span>
        </button>
      ))}
    </nav>
  );
}

function SettingsSheet({ isAuthenticated, isAdmin, loading, sessionError, signingOut, onSignOut }: { isAuthenticated: boolean; isAdmin: boolean; loading: boolean; sessionError: boolean; signingOut: boolean; onSignOut: () => Promise<void> }) {
  const [signOutMessage, setSignOutMessage] = useState<{ text: string; error: boolean } | null>(null);
  const [showModeration, setShowModeration] = useState(false);
  const ownerAccess = trpc.moderation.ownerAccess.useQuery(undefined, { enabled: isAdmin, retry: false, refetchOnMount: "always" });
  const canOpenReports = isAdmin && !ownerAccess.isFetching && !ownerAccess.isError && ownerAccess.data === true;
  useEffect(() => { if (!canOpenReports) setShowModeration(false); }, [canOpenReports]);
  useEffect(() => {
    if (isAuthenticated) setSignOutMessage(previous => previous && !previous.error ? null : previous);
  }, [isAuthenticated]);
  async function signOut() {
    setSignOutMessage(null);
    try {
      await onSignOut();
      setSignOutMessage({ text: "Signed out.", error: false });
    } catch {
      setSignOutMessage({ text: "Couldn’t confirm sign-out. You may still be signed in; please try again.", error: true });
    }
  }
  return (
    <Dialog.Root>
      <Dialog.Trigger asChild>
        <button className="icon-button menu-button" type="button" aria-label="Open settings and connections"><Menu size={22} strokeWidth={1.8} /></button>
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="sheet-overlay" />
        <Dialog.Content className="settings-sheet">
          <div className="sheet-topline"><span className="eyebrow">THE DETAILS</span><Dialog.Close asChild><button type="button" className="icon-button" aria-label="Close settings"><X size={22} /></button></Dialog.Close></div>
          <Dialog.Title className="sheet-title">Settings &<br />connections<span className="orange">.</span></Dialog.Title>
          <Dialog.Description className="sheet-intro">A straightforward look at what is and isn’t connected.</Dialog.Description>
          <section aria-labelledby="account-settings-heading">
            <p className="eyebrow" id="account-settings-heading">ACCOUNT</p>
            <div className="connection-row">
              <div><strong>{signingOut ? "Signing out…" : loading ? "Checking session…" : sessionError ? "Session unavailable" : isAuthenticated ? "Signed in" : "Not signed in"}</strong><p>Use sign out when you’re finished on a shared device.</p></div>
              {(isAuthenticated || signingOut || sessionError) && <button type="button" className="button-outline" disabled={signingOut} aria-busy={signingOut} onClick={() => void signOut()}><LogOut size={16} aria-hidden="true" />{signingOut ? "Signing out…" : "Sign out"}</button>}
            </div>
            {signOutMessage && <p className="field-note" role={signOutMessage.error ? "alert" : "status"}>{signOutMessage.text}</p>}
          </section>
          {canOpenReports && <section aria-label="Admin tools"><div className="connection-row"><div><strong>Reports</strong><p>Private admin tools for reports.</p></div><button type="button" className="button-outline" aria-expanded={showModeration} aria-controls={showModeration ? "moderation-reports" : undefined} onClick={() => setShowModeration(value => !value)}>{showModeration ? "Close reports" : "Open reports"}</button></div>{showModeration && <ModerationPanel />}</section>}
          <div className="connection-list">
            <div className="connection-row"><div><strong>Social sign-in</strong><p>Not connected to social providers.</p></div><span>NOT CONNECTED</span></div>
            <div className="connection-row"><div><strong>Video import</strong><p>Importing your own videos from social accounts is not connected.</p></div><span>NOT CONNECTED</span></div>
            <div className="connection-row"><div><strong>Direct publishing</strong><p>Publishing videos to connected accounts is not connected.</p></div><span>NOT CONNECTED</span></div>
          </div>
          <p className="eyebrow provider-heading">REQUESTED PROVIDERS</p>
          <div className="provider-grid" aria-label="Providers not connected">
            {["Instagram", "Facebook", "TikTok", "YouTube"].map(provider => <button type="button" key={provider} disabled aria-label={`${provider}: not connected`}>{provider}<span>Not connected</span></button>)}
          </div>
          <p className="sheet-note"><strong>WorkRival</strong> is the selected name. A public domain has not been connected.</p>
          <p className="sheet-note">Provider capabilities vary. Account setup, credentials, permissions and approvals are needed. No paid integrations are enabled.</p>
          <div className="share-explainer"><CircleHelp size={19} aria-hidden="true" /><p>Sharing a link through your device is not the same as directly publishing a video.</p></div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function SectionLabel({ children, trailing }: { children: ReactNode; trailing?: ReactNode }) {
  return <div className="section-label"><span>{children}</span>{trailing && <span className="section-label-trailing">{trailing}</span>}</div>;
}

function ProjectCard({ project, onOpen }: { project: ProjectSummary; onOpen?: (project: ProjectSummary) => void }) {
  const content = <>
    <div className={`project-image ${!project.coverUrl ? "project-image-empty" : ""}`}>
      {project.coverUrl ? <img src={project.coverUrl} alt="" /> : project.videoUrl ? <video src={project.videoUrl} muted playsInline preload="metadata" aria-hidden="true" /> : <span>BEFORE <b>/</b> PROCESS <b>/</b> AFTER</span>}
    </div>
    <div className="project-details"><div className="project-meta">{project.profession || project.category}{project.authorName ? ` · ${project.authorName}` : ""}{project.location ? ` · ${project.location}` : ""}</div><h3>{project.title}</h3>{project.description && <p>{project.description}</p>}{project.workType && <span className="work-type">{project.workType}</span>}</div>
  </>;
  return <article className="project-card">{onOpen ? <button className="project-card-button" type="button" onClick={() => onOpen(project)}>{content}</button> : content}</article>;
}

export function DiscoverView({ projects, onOpenProject, onNavigate, loading, error, hasMore, loadingMore, onMore, onRetry }: Pick<HomeProps, "projects" | "onOpenProject"> & { onNavigate: (tab: AppTab) => void; loading?: boolean; error?: string; hasMore?: boolean; loadingMore?: boolean; onMore?: () => void; onRetry?: () => void }) {
  const [category, setCategory] = useState<CraftCategory>("All");
  const filtered = projects?.filter(project => category === "All" || project.category.toLowerCase() === category.toLowerCase());
  return (
    <div className="page-layout discover-layout">
      <div className="main-column">
        <div className="page-heading discover-heading"><div><p className="eyebrow"><span className="orange-dot" /> THE WORK SPEAKS</p><h1>Good work<br />deserves to be <em>seen.</em></h1><p className="page-deck">Show the transformation from first step to finished work. Share it for the craft—no job search or competition required.</p><div className="discover-actions"><button type="button" className="button-primary" onClick={() => onNavigate("create")}>Create a story <ArrowRight size={18} aria-hidden="true" /></button><span>Before / Process / After</span></div></div><span className="heading-stamp" aria-hidden="true"><ArrowDownRight size={27} strokeWidth={1.5} /></span></div>
        <section className="craft-section" aria-labelledby="craft-heading">
          <SectionLabel trailing="PHOTOS ARE EXAMPLES"><span id="craft-heading">EXPLORE THE CRAFT</span></SectionLabel>
          <div className="craft-grid">
            {categories.map(item => <button type="button" key={item.name} className={`craft-card ${category === item.name ? "is-selected" : ""}`} aria-pressed={category === item.name} onClick={() => setCategory(item.name)}>
              <img src={item.image} alt="" /><span className="craft-gradient" /><span className="craft-name">{item.label}<ArrowRight size={17} aria-hidden="true" /></span>
            </button>)}
          </div>
        </section>
        <section className="stories-section" aria-labelledby="stories-heading">
          <div className="stories-heading"><div><p className="eyebrow">FROM THE COMMUNITY</p><h2 id="stories-heading">The work<span className="orange">.</span></h2></div><span className="stories-caption">REAL WORK. REAL STORIES.</span></div>
          <div className="filter-list" aria-label="Filter stories by craft">
            {(["All", "Automotive", "Barbering", "Carpentry"] as CraftCategory[]).map(item => <button type="button" key={item} className={`filter-pill ${category === item ? "is-active" : ""}`} aria-pressed={category === item} onClick={() => setCategory(item)}>{item}</button>)}
          </div>
          {error ? <div className="empty-feed" role="alert"><div><h3>Couldn’t load stories.</h3><p>Please try again in a moment.</p><button type="button" className="text-link" onClick={onRetry}>Try again</button></div></div> : loading ? <div className="empty-feed" role="status"><div><h3>Loading stories…</h3></div></div> : filtered === undefined ? <div className="empty-feed"><div><h3>Stories unavailable.</h3></div></div> : filtered.length === 0 ? <div className="empty-feed"><div className="empty-icon"><Bookmark size={20} strokeWidth={1.5} /></div><div><h3>No stories here yet.</h3><p>{category === "All" ? "When members share their work, it will appear here." : `No ${category.toLowerCase()} stories in the loaded results. Try another craft${hasMore ? " or load more stories" : ""}.`}</p></div></div> : <div className="project-list">{filtered.map(project => <ProjectCard key={project.id} project={project} onOpen={onOpenProject} />)}</div>}
          {hasMore && <button className="button-outline more-button" disabled={loadingMore} type="button" onClick={onMore}>{loadingMore ? "Loading…" : "Load more stories"}</button>}
        </section>
      </div>
      <aside className="desktop-aside"><SectionLabel>IN THE WORKSHOP</SectionLabel><div className="aside-challenge"><div className="aside-icon"><Trophy size={24} strokeWidth={1.5} /></div><p className="eyebrow">THE CHALLENGE</p><h2>Bring your<br />best work<span className="orange">.</span></h2><p>Take part in a challenge, or just follow along. It’s always your call.</p><button type="button" className="text-link" onClick={() => onNavigate("challenges")}>Explore challenges <ArrowRight size={17} /></button></div><div className="aside-footer"><span>BEFORE</span><i /><span>PROCESS</span><i /><span>AFTER</span></div><p className="aside-small">Every project has a story.<br />Show us yours.</p></aside>
    </div>
  );
}

export function ChallengesView({ challenges, onOpenChallenge, loading, error, hasMore, loadingMore, onMore, onRetry, children }: Pick<HomeProps, "challenges" | "onOpenChallenge"> & { loading?: boolean; error?: string; hasMore?: boolean; loadingMore?: boolean; onMore?: () => void; onRetry?: () => void; children?: ReactNode }) {
  return <div className="single-page"><div className="page-heading"><p className="eyebrow"><span className="orange-dot" /> YOUR CRAFT, YOUR CALL</p><h1>Bring your best<br /><em>to the challenge.</em></h1><p className="page-deck">Profession-specific challenges are a chance to share your work and celebrate each other. Joining in is always optional.</p></div>
    <div className="challenge-feature"><div className="challenge-feature-icon"><Trophy size={28} strokeWidth={1.4} /></div><div><p className="eyebrow">COMMUNITY CHOICE</p><h2>Recognition, not a ranking.</h2><p>Community choice is a way to appreciate work, not an objective measure of skill or a professional qualification.</p></div></div>
    <section className="content-section"><SectionLabel>CHALLENGES</SectionLabel>{error ? <div className="empty-feed" role="alert"><div><h3>Couldn’t load challenges.</h3><p>Please try again in a moment.</p><button type="button" className="text-link" onClick={onRetry}>Try again</button></div></div> : loading ? <div className="empty-feed" role="status"><div><h3>Loading challenges…</h3></div></div> : challenges === undefined ? <div className="empty-feed"><div><h3>Challenges unavailable.</h3></div></div> : challenges.length === 0 ? <div className="empty-feed"><div className="empty-icon"><Trophy size={20} strokeWidth={1.5} /></div><div><h3>No challenges to show.</h3><p>Check back when there are challenges from the community.</p></div></div> : <div className="challenge-list">{challenges.map(challenge => <article className="challenge-item" key={challenge.id}><div><span className="eyebrow">{challenge.profession}{challenge.isExample ? " · CREATED FROM A SUGGESTION" : ""}</span><h3>{challenge.title}</h3>{challenge.description && <p>{challenge.description}</p>}</div>{onOpenChallenge && <button type="button" className="icon-button" aria-label={`Open ${challenge.title}`} onClick={() => onOpenChallenge(challenge)}><ArrowRight size={20} /></button>}</article>)}</div>}{hasMore && <button type="button" className="button-outline more-button" disabled={loadingMore} onClick={onMore}>{loadingMore ? "Loading…" : "Load more challenges"}</button>}</section>{children}
  </div>;
}

export function CreateView({ editor }: Pick<HomeProps, "editor">) {
  return <div className="single-page"><div className="page-heading"><p className="eyebrow"><span className="orange-dot" /> YOUR WORK, YOUR STORY</p><h1>Show the work<span className="orange">.</span></h1><p className="page-deck">Every finish has a beginning. Bring people along for the whole process.</p></div>{editor ?? <div className="editor-placeholder"><div className="editor-placeholder-top"><div className="editor-symbol"><Plus size={28} strokeWidth={1.4} /></div><p className="eyebrow">THE STORY EDITOR</p><h2>One project.<br />Three parts.</h2><p>The editor will appear here once it’s connected.</p></div><div className="stage-row"><div><span>01</span><strong>Before</strong></div><div><span>02</span><strong>Process</strong></div><div><span>03</span><strong>After</strong></div></div></div>}<div className="honesty-note"><ShieldCheck size={20} strokeWidth={1.5} /><p>Share work you have permission to post. Cuts and captions can leave out context, and footage edited before upload can’t be verified.</p></div></div>;
}

export function ProfileView({ profile, onOpenToWorkChange, onResumeUpload, userName, isAuthenticated, loading, onSignIn }: Pick<HomeProps, "profile" | "onOpenToWorkChange" | "onResumeUpload"> & { userName?: string | null; isAuthenticated: boolean; loading: boolean; onSignIn: () => void }) {
  const [resumeStatus, setResumeStatus] = useState("");
  const [resumeBusy, setResumeBusy] = useState(false);
  const [availabilityStatus, setAvailabilityStatus] = useState("");
  const [availabilityBusy, setAvailabilityBusy] = useState(false);
  const connected = profile !== undefined;
  const openToWork = profile?.openToWork ?? false;
  async function uploadResume(file?: File) {
    if (!file || !onResumeUpload) return;
    if (file.type !== "application/pdf" && !file.name.toLowerCase().endsWith(".pdf")) { setResumeStatus("Please choose a PDF file."); return; }
    setResumeBusy(true); setResumeStatus("");
    try { await onResumeUpload(file); setResumeStatus("Résumé uploaded privately."); } catch { setResumeStatus("Couldn’t upload the résumé. Please try again."); } finally { setResumeBusy(false); }
  }
  async function changeAvailability() {
    if (!onOpenToWorkChange) return;
    setAvailabilityBusy(true); setAvailabilityStatus("");
    try { await onOpenToWorkChange(!openToWork); } catch { setAvailabilityStatus("Couldn’t update this setting. Please try again."); } finally { setAvailabilityBusy(false); }
  }
  return <div className="single-page profile-page"><div className="page-heading"><p className="eyebrow"><span className="orange-dot" /> YOUR CORNER OF THE WORKSHOP</p><h1>Make it<br /><em>yours.</em></h1><p className="page-deck">Your craft is the headline. Share as much or as little as you like.</p></div>
    {!loading && !isAuthenticated && <div className="sign-in-banner"><div><strong>Make space for your work.</strong><p>Sign in to build your profile and share stories.</p></div><button type="button" className="button-dark" onClick={onSignIn}>Sign in <ArrowRight size={16} /></button></div>}
    <section className="profile-section"><SectionLabel>PERSONAL DETAILS</SectionLabel><div className="profile-details"><div><span>Name</span><strong>{profile?.name || userName || (loading ? "Checking session…" : "Not added")}</strong></div><div><span>Profession</span><strong>{profile?.profession || (connected ? "Not added" : "Not connected yet")}</strong></div><div><span>General location</span><strong>{profile?.location || (connected ? "Not added" : "Not connected yet")}</strong></div></div></section>
    <section className="profile-section"><SectionLabel>WORK OPPORTUNITIES</SectionLabel><div className="availability-row"><div><h3>Open to work</h3><p>Let others know you’re open to opportunities. This is optional and off by default.</p></div><button type="button" role="switch" aria-checked={openToWork} aria-label="Open to work" disabled={!isAuthenticated || !onOpenToWorkChange || availabilityBusy} onClick={changeAvailability} className={`switch ${openToWork ? "is-on" : ""}`}><span /></button></div><p className="field-note">{!onOpenToWorkChange ? "Profile settings aren’t connected yet." : openToWork ? "On" : "Off"}</p>{availabilityStatus && <p className="field-note" role="status">{availabilityStatus}</p>}</section>
    {isAuthenticated && <SocialConnectionsPanel />}
    <section className="profile-section resume-section"><SectionLabel>OPTIONAL RÉSUMÉ</SectionLabel><div className="resume-row"><div className="resume-icon"><FileText size={21} strokeWidth={1.6} /></div><div className="resume-copy"><h3>Optional résumé</h3><p>Upload a PDF if you want to. Your résumé is private by default and is never automatically public.</p>{profile?.hasResume && <p className="field-note"><Check size={14} /> A résumé is on file.</p>}</div></div><label className={`button-outline upload-label ${!isAuthenticated || !onResumeUpload || resumeBusy ? "is-disabled" : ""}`}> {resumeBusy ? "Uploading…" : "Upload PDF"}<input type="file" accept="application/pdf,.pdf" aria-label="Optional résumé, PDF upload" disabled={!isAuthenticated || !onResumeUpload || resumeBusy} onChange={event => { void uploadResume(event.target.files?.[0]); event.target.value = ""; }} /></label>{!onResumeUpload && <p className="field-note">PDF upload isn’t connected yet.</p>}<p className="field-note" role="status">{resumeStatus}</p></section>
  </div>;
}

export default function Home() {
  const [tab, setTab] = useState<AppTab>("discover");
  const [loginError, setLoginError] = useState("");
  const { user, retainedUser, identityKey, conceal, isAuthenticated, loading, error, refresh, logout, signingOut } = useAuth();
  const [location, setLocation] = useLocation();
  const [routeTitle, setRouteTitle] = useState<{ path: string; title: string } | null>(null);
  const onTitle = useCallback((title: string) => setRouteTitle({ path: location, title }), [location]);
  useEffect(() => { if (new URLSearchParams(window.location.search).has("social")) setTab("profile"); }, []);
  useEffect(() => { document.title = routeTitle?.path === location ? routeTitle.title : "WorkRival — Show the work"; }, [location, routeTitle]);
  const [projectMatch, projectParams] = useRoute("/project/:id");
  const [challengeMatch, challengeParams] = useRoute("/challenge/:id");
  const feed = trpc.network.projects.list.useInfiniteQuery({ limit: 20 }, { getNextPageParam: last => last.nextCursor ?? undefined, retry: false });
  const challenges = trpc.network.challenges.list.useInfiniteQuery({ limit: 20 }, { getNextPageParam: last => last.nextCursor ?? undefined, retry: false });
  const navigatePath = (path: string) => { if (path === "/") setTab("discover"); setLocation(path); window.scrollTo({ top: 0, behavior: "auto" }); };
  const navigate = (next: AppTab) => { setTab(next); if (projectMatch || challengeMatch) setLocation("/"); window.scrollTo({ top: 0, behavior: "auto" }); };
  const signIn = () => {
    setLoginError("");
    try {
      try { sessionStorage.setItem("workstory-login-return", JSON.stringify({ path: location, tab })); } catch { /* Storage is optional. */ }
      startLogin();
    } catch {
      try { sessionStorage.removeItem("workstory-login-return"); } catch { /* Storage is optional. */ }
      setLoginError("Sign-in is unavailable right now. Please try again later.");
    }
  };
  useEffect(() => {
    if (!isAuthenticated) return;
    try {
      const raw = sessionStorage.getItem("workstory-login-return");
      if (!raw) return;
      sessionStorage.removeItem("workstory-login-return");
      const saved = JSON.parse(raw) as { path?: string; tab?: AppTab };
      if (["discover", "challenges", "create", "profile"].includes(saved.tab ?? "")) setTab(saved.tab!);
      if (saved.path && (saved.path === "/" || /^\/(project|challenge)\/\d+$/.test(saved.path))) setLocation(saved.path);
    } catch { /* Login still works if session storage is unavailable. */ }
  }, [isAuthenticated, setLocation]);
  // During revalidation retain the old component tree and its draft, but only
  // inside the hidden, inert boundary below. A confirmed identity change uses
  // a new key and destroys that tree before it can be shown to the new user.
  const viewUser = conceal ? retainedUser : user;
  const auth = { userName: viewUser?.name, userId: viewUser?.id, isAuthenticated: conceal ? !!viewUser : isAuthenticated, loading, error: !!error, onRetry: () => { void refresh(); }, onSignIn: signIn };
  const items: ProjectSummary[] | undefined = feed.data?.pages.flatMap(page => page.items).map(project => {
    const profession = project.profession.toLowerCase();
    const category = /auto|mechanic/.test(profession) ? "Automotive" : /barber/.test(profession) ? "Barbering" : /carpent|woodwork/.test(profession) ? "Carpentry" : project.profession;
    return { id: project.id, title: project.title, category, profession: project.profession, description: project.description, authorName: project.author.displayName, videoUrl: project.clips[0]?.url, workType: project.workType === "client" ? "Client work" : "Practice" };
  });
  const realChallenges: ChallengeSummary[] | undefined = challenges.data?.pages.flatMap(page => page.items);
  const activeTab: AppTab = challengeMatch ? "challenges" : projectMatch ? "discover" : tab;
  return <div className="app-shell"><aside className="side-rail"><Brand onClick={() => navigate("discover")} /><div className="rail-kicker">THE HOME OF HANDS-ON WORK</div><Navigation tab={activeTab} setTab={navigate} /><div className="rail-bottom"><span className="rail-rule" /><p>Made for the<br /><strong>work behind the work.</strong></p><span>BEFORE / PROCESS / AFTER</span></div></aside>
    <div className="app-content"><header className="top-bar"><div className="mobile-brand"><Brand onClick={() => navigate("discover")} /></div><div className="top-context"><span className="top-context-dot" /> ONE NETWORK. ALL CRAFT.</div><div className="top-actions">{!loading && !isAuthenticated && !error && <button type="button" className="header-signin" onClick={signIn}>Sign in <ArrowRight size={15} /></button>}{isAuthenticated && <button type="button" className="header-profile" onClick={() => navigate("profile")} aria-label="Go to your profile"><UserRound size={18} /><span>My profile</span></button>}<SettingsSheet isAuthenticated={isAuthenticated} isAdmin={isAuthenticated && user?.role === "admin"} loading={loading} sessionError={!!error} signingOut={signingOut} onSignOut={logout} /></div></header>
      {loginError && <div className="inline-alert" role="alert">{loginError}</div>}{error && <div className="inline-alert" role="status">Unable to check your session right now. <button type="button" className="text-link" onClick={() => { void refresh(); }}>Try again</button></div>}
      <main id="main-content" className="content-wrap">{loading && <div className="network-notice" role="status">Checking your session…</div>}<div hidden={conceal} inert={conceal} aria-hidden={conceal} style={conceal ? { display: "none" } : undefined}>{projectMatch && projectParams ? <ProjectDetail key={`${projectParams.id}-${identityKey}`} id={projectParams.id} auth={auth} navigate={navigatePath} onTitle={onTitle} /> : challengeMatch && challengeParams ? <ChallengeDetail key={`${challengeParams.id}-${identityKey}`} id={challengeParams.id} auth={auth} navigate={navigatePath} onTitle={onTitle} /> : tab === "discover" ? <DiscoverView projects={items} onOpenProject={project => navigatePath(`/project/${project.id}`)} onNavigate={navigate} loading={feed.isLoading} error={feed.error?.message} hasMore={feed.hasNextPage} loadingMore={feed.isFetchingNextPage} onMore={() => void feed.fetchNextPage()} onRetry={() => void feed.refetch()} /> : tab === "challenges" ? <ChallengesView challenges={realChallenges} onOpenChallenge={challenge => navigatePath(`/challenge/${challenge.id}`)} loading={challenges.isLoading} error={challenges.error?.message} hasMore={challenges.hasNextPage} loadingMore={challenges.isFetchingNextPage} onMore={() => void challenges.fetchNextPage()} onRetry={() => void challenges.refetch()}><ChallengeControls key={identityKey} auth={auth} navigate={navigatePath} /></ChallengesView> : tab === "create" ? <Composer key={identityKey} auth={auth} onBack={() => navigate("discover")} navigate={navigatePath} /> : <ProfileScreen key={identityKey} auth={auth} navigate={navigatePath} />}</div></main>
      <footer className="app-footer"><span>WORKRIVAL</span><span>THE WORK IS THE STORY.</span></footer>
    </div><Navigation tab={activeTab} setTab={navigate} mobile /></div>;
}
