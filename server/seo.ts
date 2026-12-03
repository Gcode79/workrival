import { and, desc, eq } from "drizzle-orm";
import { challenges, profiles, projectClips, projects, uploads } from "../drizzle/schema";
import { getDb } from "./db";

const HOME_TITLE = "WorkRival — Show the work";
const HOME_DESCRIPTION = "Discover hands-on work on WorkRival, from the first steps through the process to the finished result.";
const SITE_NAME = "WorkRival";
const BRAND_IMAGE = "https://files.manuscdn.com/user_upload_by_module/session_file/310519664052931885/irzMWbfGgPTPCRAT.jpg";
const MAX_ID = 2147483647;
const LIST_LIMIT = 20;

export type PublicProject = {
  id: number;
  title: string;
  description: string;
  profession: string;
  workType: "client" | "practice";
  challengeId: number | null;
  authorName: string | null;
};
export type PublicChallenge = { id: number; title: string; description: string; profession: string; isExample: boolean };
type PublicClip = { stage: "before" | "process" | "after"; caption: string };

/** Only fields already available in the public app are selected; private tables are never read. */
export interface SeoRepository {
  listProjects(challengeId?: number): Promise<PublicProject[]>;
  project(id: number): Promise<PublicProject | undefined>;
  clips(projectId: number): Promise<PublicClip[]>;
  listChallenges(): Promise<PublicChallenge[]>;
  challenge(id: number): Promise<PublicChallenge | undefined>;
  sitemapIds(): Promise<{ projects: number[]; challenges: number[] }>;
}

async function requireDb() {
  const db = await getDb();
  if (!db) throw new Error("Database unavailable");
  return db;
}

const projectFields = {
  id: projects.id,
  title: projects.title,
  description: projects.description,
  profession: projects.profession,
  workType: projects.workType,
  challengeId: projects.challengeId,
  authorName: profiles.displayName,
};
const challengeFields = {
  id: challenges.id,
  title: challenges.title,
  description: challenges.description,
  profession: challenges.profession,
  isExample: challenges.isExample,
};

export const publicRepository: SeoRepository = {
  async listProjects(challengeId) {
    const db = await requireDb();
    const visible = eq(projects.visibility, "public");
    return db.select(projectFields).from(projects)
      .leftJoin(profiles, and(eq(profiles.userId, projects.userId), eq(profiles.isPublic, true), eq(profiles.moderationHidden, false)))
      .where(challengeId === undefined ? visible : and(visible, eq(projects.challengeId, challengeId)))
      .orderBy(desc(projects.id)).limit(LIST_LIMIT);
  },
  async project(id) {
    const db = await requireDb();
    const rows = await db.select(projectFields).from(projects)
      .leftJoin(profiles, and(eq(profiles.userId, projects.userId), eq(profiles.isPublic, true), eq(profiles.moderationHidden, false)))
      .where(and(eq(projects.id, id), eq(projects.visibility, "public"))).limit(1);
    return rows[0];
  },
  async clips(projectId) {
    const db = await requireDb();
    // Match the app's public clip projection: only clips associated with registered uploads.
    return db.select({ stage: projectClips.stage, caption: projectClips.caption }).from(projectClips)
      .innerJoin(uploads, eq(projectClips.storageKey, uploads.storageKey))
      .innerJoin(projects, eq(projectClips.projectId, projects.id))
      .where(and(eq(projectClips.projectId, projectId), eq(projects.visibility, "public"))).orderBy(projectClips.position);
  },
  async listChallenges() {
    const db = await requireDb();
    return db.select(challengeFields).from(challenges).where(eq(challenges.visibility, "public"))
      .orderBy(desc(challenges.id)).limit(LIST_LIMIT);
  },
  async challenge(id) {
    const db = await requireDb();
    const rows = await db.select(challengeFields).from(challenges)
      .where(and(eq(challenges.id, id), eq(challenges.visibility, "public"))).limit(1);
    return rows[0];
  },
  async sitemapIds() {
    const db = await requireDb();
    // A single sitemap is limited to 50,000 URLs including the home page.
    const [ps, cs] = await Promise.all([
      db.select({ id: projects.id }).from(projects).where(eq(projects.visibility, "public")).orderBy(desc(projects.id)).limit(50000),
      db.select({ id: challenges.id }).from(challenges).where(eq(challenges.visibility, "public")).orderBy(desc(challenges.id)).limit(50000),
    ]);
    if (ps.length + cs.length > 49999) throw new Error("Sitemap exceeds the single-file URL limit");
    return { projects: ps.map(row => row.id), challenges: cs.map(row => row.id) };
  },
};

/** An operator must configure the actual public origin; a syntactically valid value cannot prove ownership. */
export function publicOrigin(value: string | undefined): string | undefined {
  if (!value || value.trim() !== value) return undefined;
  try {
    const url = new URL(value);
    const hostname = url.hostname.toLowerCase();
    if (url.protocol !== "https:" || url.username || url.password || url.pathname !== "/" || url.search || url.hash) return undefined;
    if (hostname.length > 253 || !hostname.includes(".") || hostname.endsWith(".")) return undefined;
    if (/^(?:\d+\.)+\d+$/.test(hostname) || hostname.includes(":")) return undefined;
    if (/(?:^|\.)(?:localhost|local|internal|invalid|test|example)$/.test(hostname)) return undefined;
    if (/(?:^|\.)example\.(?:com|net|org)$/.test(hostname) || /(?:^|\.)manus\.computer$/.test(hostname)) return undefined;
    const labels = hostname.split(".");
    if (labels.some(label => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)) || !/[a-z]/.test(labels[labels.length - 1]!)) return undefined;
    return url.origin;
  } catch {
    return undefined;
  }
}

export function escapeHtml(value: string | number): string {
  return String(value).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

function summary(value: string, fallback: string): string {
  const text = value.replace(/\s+/g, " ").trim() || fallback;
  const chars = Array.from(text);
  return chars.length > 155 ? `${chars.slice(0, 152).join("").trimEnd()}…` : text;
}

export type SeoPage = {
  status: 200 | 404;
  path: string;
  title: string;
  description: string;
  body: string;
  type: "website" | "article";
  noindex?: boolean;
};

const notFound = (): SeoPage => ({
  status: 404,
  path: "",
  title: "Page not found | WorkRival",
  description: "This page or public story could not be found.",
  body: '<main><h1>Page not found</h1><p>This page or public story could not be found.</p><p><a href="/">Back to WorkRival</a></p></main>',
  type: "website",
  noindex: true,
});

function projectLink(p: PublicProject): string {
  return `<li><a href="/project/${p.id}">${escapeHtml(p.title)}</a> — ${escapeHtml(p.profession)}<p>${escapeHtml(p.description)}</p></li>`;
}
function challengeLink(c: PublicChallenge): string {
  return `<li><a href="/challenge/${c.id}">${escapeHtml(c.title)}</a> — ${escapeHtml(c.profession)}${c.isExample ? " (created from a suggestion)" : ""}<p>${escapeHtml(c.description)}</p></li>`;
}

/** Resolve status and public content before rendering the HTML shell. */
export async function loadSeoPage(pathname: string, repo: SeoRepository = publicRepository): Promise<SeoPage> {
  if (pathname === "/") {
    const [work, contests] = await Promise.all([repo.listProjects(), repo.listChallenges()]);
    return {
      status: 200, path: "/", title: HOME_TITLE, description: HOME_DESCRIPTION, type: "website",
      body: `<main><h1>Good work deserves to be seen.</h1><p>A place to share the craft, the process, and the pride behind it.</p><h2>Work stories</h2>${work.length ? `<ul>${work.map(projectLink).join("")}</ul>` : "<p>When members share their work, it will appear here.</p>"}<h2>Community challenges</h2><p>Profession-specific challenges are optional. Community choice is recognition, not a qualification.</p>${contests.length ? `<ul>${contests.map(challengeLink).join("")}</ul>` : "<p>There are no public challenges to show yet.</p>"}</main>`,
    };
  }
  const match = /^\/(project|challenge)\/(\d+)\/?$/.exec(pathname);
  if (!match) return notFound();
  const id = Number(match[2]);
  if (!Number.isSafeInteger(id) || id < 1 || id > MAX_ID) return notFound();
  if (match[1] === "project") {
    const p = await repo.project(id);
    if (!p) return notFound();
    const [clips, challenge] = await Promise.all([repo.clips(p.id), p.challengeId ? repo.challenge(p.challengeId) : Promise.resolve(undefined)]);
    const clipText = clips.length ? `<h2>Before, process and after</h2><ul>${clips.map(clip => `<li>${escapeHtml(clip.stage)}${clip.caption ? `: ${escapeHtml(clip.caption)}` : ""}</li>`).join("")}</ul>` : "";
    const challengeText = challenge ? `<p>Challenge: <a href="/challenge/${challenge.id}">${escapeHtml(challenge.title)}</a></p>` : "";
    return {
      status: 200, path: `/project/${p.id}`, title: `${p.title} | Work story — WorkRival`,
      description: summary(p.description, `A ${p.profession} work story on WorkRival.`), type: "article",
      body: `<main><p><a href="/">WorkRival</a></p><h1>${escapeHtml(p.title)}</h1><p>${escapeHtml(p.profession)} · ${p.workType === "client" ? "Client work" : "Practice"} · By ${escapeHtml(p.authorName || "Member")}</p><h2>The story behind the work</h2><p>${escapeHtml(p.description)}</p>${clipText}${challengeText}<p>Cuts and captions can leave out context; footage edited before upload cannot be verified.</p></main>`,
    };
  }
  const c = await repo.challenge(id);
  if (!c) return notFound();
  const entries = await repo.listProjects(c.id);
  return {
    status: 200, path: `/challenge/${c.id}`, title: `${c.title} | Community challenge — WorkRival`,
    description: summary(c.description, `A ${c.profession} community challenge on WorkRival.`), type: "website",
    body: `<main><p><a href="/">WorkRival</a></p><h1>${escapeHtml(c.title)}</h1><p>${escapeHtml(c.profession)} · ${c.isExample ? "Created from a suggestion" : "Community challenge"}</p><p>${escapeHtml(c.description)}</p><h2>Community choice</h2><p>Recognition, not a qualification. Participation is optional.</p><h2>Entries</h2>${entries.length ? `<ul>${entries.map(projectLink).join("")}</ul>` : "<p>No public entries yet.</p>"}</main>`,
  };
}

export function renderSeoHtml(template: string, page: SeoPage, configuredOrigin?: string): string {
  const origin = publicOrigin(configuredOrigin);
  const absoluteUrl = origin && page.status === 200 ? `${origin}${page.path}` : undefined;
  const title = escapeHtml(page.title);
  const description = escapeHtml(page.description);
  const tags = [
    `<title>${title}</title>`,
    `<meta name="description" content="${description}" />`,
    ...(page.noindex ? ['<meta name="robots" content="noindex, nofollow" />'] : []),
    `<meta property="og:type" content="${page.type}" />`,
    `<meta property="og:site_name" content="${SITE_NAME}" />`,
    `<meta property="og:title" content="${title}" />`,
    `<meta property="og:description" content="${description}" />`,
    ...(page.status === 200 ? [`<meta property="og:image" content="${BRAND_IMAGE}" />`, '<meta property="og:image:type" content="image/jpeg" />', '<meta property="og:image:width" content="1080" />', '<meta property="og:image:height" content="793" />', '<meta property="og:image:alt" content="WorkRival logo with the tagline Real Skill. Real Competition." />'] : []),
    '<meta name="twitter:card" content="summary" />',
    `<meta name="twitter:title" content="${title}" />`,
    `<meta name="twitter:description" content="${description}" />`,
    ...(page.status === 200 ? [`<meta name="twitter:image" content="${BRAND_IMAGE}" />`, '<meta name="twitter:image:alt" content="WorkRival logo with the tagline Real Skill. Real Competition." />'] : []),
    ...(absoluteUrl ? [`<link rel="canonical" href="${escapeHtml(absoluteUrl)}" />`, `<meta property="og:url" content="${escapeHtml(absoluteUrl)}" />`] : []),
  ].join("\n    ");
  // Keep Vite's transformed scripts, CSS and platform injection intact, but remove the shell defaults.
  const withoutDefaults = template.replace(/<title\b[^>]*>[\s\S]*?<\/title\s*>/i, "")
    .replace(/<meta\s+name=["']description["'][^>]*\/?\s*>/i, "");
  if (!/<\/head\s*>/i.test(withoutDefaults) || !/<div\s+id=["']root["']\s*>\s*<\/div\s*>/i.test(withoutDefaults)) throw new Error("Unexpected HTML shell structure");
  return withoutDefaults.replace(/<\/head\s*>/i, () => `${tags}\n  </head>`)
    .replace(/<div\s+id=["']root["']\s*>\s*<\/div\s*>/i, () => `<div id="root">${page.body}</div>`);
}

export function robotsText(configuredOrigin?: string): string {
  const origin = publicOrigin(configuredOrigin);
  return ["User-agent: *", "Allow: /", "Disallow: /api/", "Disallow: /api/*", "Disallow: /account", "Disallow: /profile", "Disallow: /settings", "Disallow: /create", "Disallow: /resume", ...(origin ? [`Sitemap: ${origin}/sitemap.xml`] : []), ""].join("\n");
}

export async function sitemapXml(configuredOrigin: string | undefined, repo: SeoRepository = publicRepository): Promise<string | undefined> {
  const origin = publicOrigin(configuredOrigin);
  if (!origin) return undefined;
  const ids = await repo.sitemapIds();
  const urls = ["/", ...ids.projects.map(id => `/project/${id}`), ...ids.challenges.map(id => `/challenge/${id}`)];
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.map(url => `  <url><loc>${escapeHtml(origin + url)}</loc></url>`).join("\n")}\n</urlset>\n`;
}
