import { beforeEach, describe, expect, it, vi } from "vitest";
import { MySqlDialect } from "drizzle-orm/mysql-core";

const state = vi.hoisted(() => ({ results: [] as any[][], conditions: [] as any[], projections: [] as any[], joins: [] as any[] }));
vi.mock("./db", () => ({ getDb: async () => {
  const builder = (rows: any[]) => {
    const b: any = {
      from: () => b,
      leftJoin: (_table: any, condition: any) => { state.joins.push(condition); return b; },
      innerJoin: () => b,
      where: (condition: any) => { state.conditions.push(condition); return b; },
      orderBy: () => b,
      limit: () => b,
      then: (resolve: any, reject: any) => Promise.resolve(rows).then(resolve, reject),
    };
    return b;
  };
  return { select: (projection: any) => { state.projections.push(projection); return builder(state.results.shift() ?? []); } };
} }));
import { loadSeoPage, publicOrigin, publicRepository, renderSeoHtml, robotsText, sitemapXml, type PublicChallenge, type PublicProject, type SeoRepository } from "./seo";

const fixtureProject: PublicProject = {
  id: 8, title: 'A <cabinet> & "door"', description: 'Built & fitted <script>alert("x")</script>',
  profession: "Carpentry", workType: "practice", challengeId: 9, authorName: "Taylor & Co",
};
const fixtureChallenge: PublicChallenge = {
  id: 9, title: 'Craft <challenge>', description: 'Show "before" & after.', profession: "Carpentry", isExample: true,
};
const repo: SeoRepository = {
  listProjects: vi.fn(async () => [fixtureProject]),
  project: vi.fn(async id => id === 8 ? fixtureProject : undefined),
  clips: vi.fn(async () => [{ stage: "process" as const, caption: '<img src=x onerror="alert(1)">' }]),
  listChallenges: vi.fn(async () => [fixtureChallenge]),
  challenge: vi.fn(async id => id === 9 ? fixtureChallenge : undefined),
  sitemapIds: vi.fn(async () => ({ projects: [8], challenges: [9] })),
};
const shell = '<!doctype html><html><head><meta name="description" content="old" /><title>Old</title><script type="module" src="/vite-client.js"></script></head><body><div id="root"></div><script src="/api/platform/config.js"></script></body></html>';
const origin = "https://craft-workrival.com"; // Test fixture, never configured as the site's origin.

beforeEach(() => { state.results = []; state.conditions = []; state.projections = []; state.joins = []; });

describe("public SEO pages", () => {
  it("renders meaningful home content with crawlable actual-record links and preserved scripts", async () => {
    const page = await loadSeoPage("/", repo);
    const html = renderSeoHtml(shell, page);
    expect(page.status).toBe(200);
    expect(html).toContain('<a href="/project/8">A &lt;cabinet&gt; &amp; &quot;door&quot;</a>');
    expect(html).toContain('<a href="/challenge/9">Craft &lt;challenge&gt;</a>');
    expect(html).toContain("created from a suggestion");
    expect(html).toContain("/vite-client.js");
    expect(html).toContain("/api/platform/config.js");
    expect(html).not.toContain('rel="canonical"');
    expect(html).not.toContain('property="og:url"');
    expect(html).toContain('property="og:image" content="https://files.manuscdn.com/user_upload_by_module/session_file/310519664052931885/irzMWbfGgPTPCRAT.jpg"');
    expect(html).toContain('property="og:image:type" content="image/jpeg"');
    expect(html).toContain('property="og:image:width" content="1080"');
    expect(html).toContain('property="og:image:height" content="793"');
    expect(html).toContain('name="twitter:image" content="https://files.manuscdn.com/user_upload_by_module/session_file/310519664052931885/irzMWbfGgPTPCRAT.jpg"');
    expect(html).toContain('property="og:image:alt" content="WorkRival logo with the tagline Real Skill. Real Competition."');
    expect(html).toContain('name="twitter:image:alt" content="WorkRival logo with the tagline Real Skill. Real Competition."');
    expect((html.match(/<title>/g) ?? []).length).toBe(1);
    expect((html.match(/name="description"/g) ?? []).length).toBe(1);
  });

  it("renders escaped work details and captions with matching metadata and links", async () => {
    const page = await loadSeoPage("/project/8", repo);
    const html = renderSeoHtml(shell, page, origin);
    expect(page.status).toBe(200);
    expect(html).toContain('<title>A &lt;cabinet&gt; &amp; &quot;door&quot; | Work story — WorkRival</title>');
    expect(html).toContain('content="Built &amp; fitted &lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;"');
    expect(html).toContain('&lt;img src=x onerror=&quot;alert(1)&quot;&gt;');
    expect(html).not.toContain('<script>alert');
    expect(html).toContain('href="/challenge/9"');
    expect(html).toContain(`rel="canonical" href="${origin}/project/8"`);
    expect(html).toContain(`property="og:url" content="${origin}/project/8"`);
    expect(html).toContain('property="og:type" content="article"');
    expect(html).toContain('name="twitter:title"');
  });

  it("renders a real challenge, correctly labels its origin, and links public entries", async () => {
    const page = await loadSeoPage("/challenge/9", repo);
    const html = renderSeoHtml(shell, page, origin);
    expect(html).toContain('<h1>Craft &lt;challenge&gt;</h1>');
    expect(html).toContain("Created from a suggestion");
    expect(html).toContain('<a href="/project/8">');
    expect(html).toContain(`rel="canonical" href="${origin}/challenge/9"`);
  });

  it("preserves literal JavaScript replacement-pattern characters in titles and body text", async () => {
    const dollarProject = { ...fixtureProject, title: "Parts $& $'", description: "Price: $& $`", challengeId: null };
    const page = await loadSeoPage("/project/8", { ...repo, project: async () => dollarProject });
    const html = renderSeoHtml(shell, page);
    expect(html).toContain("Parts $&amp; $&#39;");
    expect(html).toContain("Price: $&amp; $`");
    expect((html.match(/<head>/g) ?? []).length).toBe(1);
    expect((html.match(/id="root"/g) ?? []).length).toBe(1);
  });

  it("provides a 404 and noindex for missing, malformed, and unknown paths without claiming missing content", async () => {
    for (const path of ["/project/99", "/challenge/99", "/project/0", "/project/9999999999999999999", "/project/a", "/no-such-page", "/404"]) {
      const page = await loadSeoPage(path, repo);
      const html = renderSeoHtml(shell, page, origin);
      expect(page.status).toBe(404);
      expect(html).toContain('name="robots" content="noindex, nofollow"');
      expect(html).not.toContain('rel="canonical"');
    }
  });

  it("does not turn an unavailable database into an empty success or missing record", async () => {
    const failed = { ...repo, project: async () => { throw new Error("DB offline"); } };
    await expect(loadSeoPage("/project/8", failed)).rejects.toThrow("DB offline");
  });

  it("only queries public rows, uses the public profile join, and never selects private account fields", async () => {
    const dialect = new MySqlDialect();
    await publicRepository.listProjects();
    await publicRepository.project(8);
    await publicRepository.clips(8);
    await publicRepository.listChallenges();
    await publicRepository.challenge(9);
    await publicRepository.sitemapIds();
    for (const condition of state.conditions) {
      const sql = dialect.sqlToQuery(condition);
      expect(sql.sql).toContain("visibility");
      expect(sql.params).toContain("public");
    }
    for (const condition of state.joins) {
      const sql = dialect.sqlToQuery(condition);
      expect(sql.sql).toContain("isPublic");
      expect(sql.params).toContain(true);
    }
    for (const projection of state.projections) {
      expect(Object.keys(projection)).not.toEqual(expect.arrayContaining(["email"]));
      expect(Object.keys(projection)).not.toEqual(expect.arrayContaining(["contentBase64"]));
      expect(Object.keys(projection)).not.toEqual(expect.arrayContaining(["openToWork"]));
    }
  });
});

describe("public origin and crawler documents", () => {
  it("rejects insecure, private, internal preview, malformed and non-origin values", () => {
    for (const url of [undefined, "", "http://craft-workrival.com", "https://localhost", "https://127.0.0.1", "https://[::1]", "https://192.168.1.1", "https://app.internal", "https://sample.test", "https://example.com", "https://3000-abc.manus.computer", "https://user:pass@craft-workrival.com", "https://craft-workrival.com/path", "https://craft-workrival.com/?tracking=1", " https://craft-workrival.com"]) {
      expect(publicOrigin(url)).toBeUndefined();
    }
    expect(publicOrigin(`${origin}/`)).toBe(origin);
  });
  it("omits a sitemap and sitemap link without an explicitly valid public origin", async () => {
    expect(await sitemapXml(undefined, repo)).toBeUndefined();
    expect(robotsText()).not.toContain("Sitemap:");
    expect(robotsText()).toContain("Disallow: /api/*");
    expect(robotsText()).toContain("Disallow: /profile");
    expect(robotsText()).toContain("Disallow: /account");
  });
  it("includes only public repository URLs when the public origin is configured", async () => {
    const xml = await sitemapXml(origin, repo);
    expect(xml).toContain(`<loc>${origin}/</loc>`);
    expect(xml).toContain(`<loc>${origin}/project/8</loc>`);
    expect(xml).toContain(`<loc>${origin}/challenge/9</loc>`);
    expect(xml).not.toContain("/profile");
    expect(xml).not.toContain("resume");
    expect(robotsText(origin)).toContain(`Sitemap: ${origin}/sitemap.xml`);
  });
});
