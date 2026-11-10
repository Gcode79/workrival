import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MySqlDialect, QueryBuilder } from "drizzle-orm/mysql-core";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { MemberOverviewContent } from "../client/src/components/MemberOverview";
import { Composer } from "../client/src/components/NetworkViews";
import { projects } from "../drizzle/schema";
import type { TrpcContext } from "./_core/context";

const state = vi.hoisted(() => ({ db: null as any, where: [] as any[], projections: [] as any[], tables: [] as any[], failure: null as Error | null, override: null as any }));
const composer = vi.hoisted(() => ({ submit: null as null | ((draft: any) => Promise<void>), upload: vi.fn(), reserve: vi.fn(), resume: vi.fn(), complete: vi.fn(), publish: vi.fn(), invalidate: vi.fn() }));
vi.mock("./db", () => ({ getDb: async () => state.db }));
vi.mock("@/lib/trpc", () => ({ trpc: {
  useUtils: () => ({ network: { projects: { list: { invalidate: composer.invalidate } }, challenges: { entries: { invalidate: composer.invalidate } } } }),
  network: { clips: {
    upload: { useMutation: () => ({ mutateAsync: composer.upload }) },
    reserve: { useMutation: () => ({ mutateAsync: composer.reserve }) },
    resume: { fetch: composer.resume },
    complete: { useMutation: () => ({ mutateAsync: composer.complete }) },
  }, projects: { publish: { useMutation: () => ({ mutateAsync: composer.publish }) } } },
} }));
vi.mock("../client/src/components/StoryEditor", () => ({ default: (props: { onPublish: (draft: any) => Promise<void> }) => { composer.submit = props.onPublish; return null; } }));
import { appRouter } from "./routers";

const dialect = new MySqlDialect();
type Story = { id: number; userId: number; visibility: "public" | "hidden"; challengeId: number | null };
type Vote = { projectId: number };
const sampleStories: Story[] = [
  { id: 1, userId: 7, visibility: "public", challengeId: 10 },
  { id: 2, userId: 7, visibility: "public", challengeId: null },
  { id: 3, userId: 7, visibility: "hidden", challengeId: 10 },
  // The challenge itself may be hidden; story visibility is independent.
  { id: 4, userId: 7, visibility: "public", challengeId: 11 },
  { id: 5, userId: 8, visibility: "public", challengeId: 10 },
];
const sampleVotes: Vote[] = [1, 1, 3, 3, 3, 4, 5, 5, 5, 5].map(projectId => ({ projectId }));

// Synthetic in-memory adapter: no real DB, accounts, or writes. SQL structure is
// asserted separately; this model exercises owner and visibility examples.
function fakeDb(stories: Story[], votes: Vote[]) {
  return {
    select(projection: any) {
      state.projections.push(projection);
      return { from(table: any) {
        state.tables.push(table);
        return { where(condition: any) {
          state.where.push(condition);
          if (state.failure) return Promise.reject(state.failure);
          if (state.override !== null) return Promise.resolve(state.override);
          const { params } = dialect.sqlToQuery(condition);
          const ownedPublic = stories.filter(story => story.userId === params[0] && story.visibility === params[1]);
          return Promise.resolve([{
            publicStories: ownedPublic.length,
            publicChallengeEntries: ownedPublic.filter(story => story.challengeId !== null).length,
            communityChoiceVotes: votes.filter(vote => ownedPublic.some(story => story.id === vote.projectId)).length,
          }]);
        } };
      } };
    },
  };
}
function context(userId: number | null = 7): TrpcContext {
  return {
    user: userId === null ? null : { id: userId, openId: "synthetic", email: null, name: "Test", loginMethod: "test", role: "user", createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date() },
    req: {} as TrpcContext["req"],
    res: { setHeader: vi.fn() } as unknown as TrpcContext["res"],
  };
}

beforeEach(() => {
  state.where = [];
  state.projections = [];
  state.tables = [];
  state.failure = null;
  state.override = null;
  state.db = fakeDb(sampleStories.map(story => ({ ...story })), sampleVotes);
});

describe("member overview aggregates", () => {
  it("requires authentication and refuses caller-supplied scope", async () => {
    await expect(appRouter.createCaller(context(null)).dashboard.overview()).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    await expect(appRouter.createCaller(context()).dashboard.overview({ userId: 8 } as never)).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(state.projections).toHaveLength(0);
  });

  it("uses one SQL aggregate scoped to the authenticated owner and currently public stories", async () => {
    const ctx = context(7);
    const result = await appRouter.createCaller(ctx).dashboard.overview();
    expect(result).toEqual({ publicStories: 3, publicChallengeEntries: 2, communityChoiceVotes: 3 });
    expect(ctx.res.setHeader).toHaveBeenCalledWith("Cache-Control", "private, no-store");
    expect(state.tables).toEqual([projects]);
    expect(state.projections).toHaveLength(1);
    const condition = dialect.sqlToQuery(state.where[0]);
    expect(condition.sql).toContain("`network_projects`.`userId`");
    expect(condition.sql).toContain("`network_projects`.`visibility`");
    expect(condition.params).toEqual([7, "public"]);
    const projection = state.projections[0];
    expect(dialect.sqlToQuery(projection.publicStories).sql).toMatch(/count\(\*\)/i);
    expect(dialect.sqlToQuery(projection.publicChallengeEntries).sql).toMatch(/count\(`network_projects`\.`challengeId`\)/i);
    const votes = dialect.sqlToQuery(projection.communityChoiceVotes).sql;
    expect(votes).toMatch(/sum\(\(select count\(\*\)/i);
    expect(votes).toContain("`network_challenge_votes`");
    expect(votes).toContain("`network_challenge_votes`.`projectId` = `network_projects`.`id`");
    expect(votes).not.toContain("network_challenges");
  });

  it("compiles the vote subquery with qualified correlation in the complete single-table SELECT", async () => {
    await appRouter.createCaller(context(7)).dashboard.overview();

    // Compiling just the projection misses MySQL's single-table SELECT rewrite,
    // which can strip qualifiers and bind `id` to the vote row, not the project.
    const compiled = new QueryBuilder().select(state.projections[0])
      .from(state.tables[0]).where(state.where[0]).toSQL();
    expect(compiled.sql).toContain("from `network_challenge_votes` where `network_challenge_votes`.`projectId` = `network_projects`.`id`))");
    expect(compiled.sql).toContain("from `network_projects` where");
    expect(compiled.params).toEqual([7, "public"]);
    // All-time: no dates or challenge visibility constraints limit the vote count.
    expect(compiled.sql).not.toContain("network_challenges");
    expect(compiled.sql).not.toContain("createdAt");
  });

  it("separates owners, excludes hidden stories and votes, and includes publicly visible stories linked to hidden challenges", async () => {
    const stories = sampleStories.map(story => ({ ...story }));
    state.db = fakeDb(stories, sampleVotes);
    const owner = appRouter.createCaller(context(7));
    const other = appRouter.createCaller(context(8));
    expect(await other.dashboard.overview()).toEqual({ publicStories: 1, publicChallengeEntries: 1, communityChoiceVotes: 4 });
    expect(await appRouter.createCaller(context(9)).dashboard.overview()).toEqual({ publicStories: 0, publicChallengeEntries: 0, communityChoiceVotes: 0 });
    expect(await owner.dashboard.overview()).toEqual({ publicStories: 3, publicChallengeEntries: 2, communityChoiceVotes: 3 });
    stories.find(story => story.id === 4)!.visibility = "hidden";
    expect(await owner.dashboard.overview()).toEqual({ publicStories: 2, publicChallengeEntries: 1, communityChoiceVotes: 2 });
  });

  it("fails closed instead of reporting invented zeros on missing DB, query failure, or invalid aggregate", async () => {
    const ctx = context();
    const caller = appRouter.createCaller(ctx);
    state.db = null;
    await expect(caller.dashboard.overview()).rejects.toMatchObject({ code: "SERVICE_UNAVAILABLE" });
    expect(ctx.res.setHeader).toHaveBeenCalledWith("Cache-Control", "private, no-store");
    state.db = fakeDb([], []);
    state.failure = new Error("synthetic database failure");
    await expect(caller.dashboard.overview()).rejects.toThrow();
    state.failure = null;
    for (const bad of [[], [{ publicStories: NaN, publicChallengeEntries: 0, communityChoiceVotes: 0 }], [{ publicStories: 1, publicChallengeEntries: 2, communityChoiceVotes: 0 }], [{ publicStories: 0, publicChallengeEntries: 0, communityChoiceVotes: -1 }]]) {
      state.override = bad;
      await expect(caller.dashboard.overview()).rejects.toMatchObject({ code: "SERVICE_UNAVAILABLE" });
    }
  });
});

const retry = () => {};
const profile = (data: { isPublic: boolean; openToWork: boolean } | null | undefined, loading = false, error = false) => ({ data, loading, error, retry });
const overview = (data: { publicStories: number; publicChallengeEntries: number; communityChoiceVotes: number } | undefined, loading = false, error = false) => ({ data, loading, error, retry });
function render(overviewState: ReturnType<typeof overview>, profileState: ReturnType<typeof profile>) {
  return renderToStaticMarkup(React.createElement(MemberOverviewContent, { overview: overviewState, profile: profileState }));
}

describe("member overview presentation", () => {
  beforeAll(() => vi.stubGlobal("React", React));
  afterAll(() => vi.unstubAllGlobals());

  it("documents the definitions and shows only saved public settings", () => {
    const html = render(overview({ publicStories: 3, publicChallengeEntries: 2, communityChoiceVotes: 4 }), profile({ isPublic: true, openToWork: true }));
    expect(html).toContain("Public stories");
    expect(html).toContain("Public challenge entries");
    expect(html).toContain("all-time");
    expect(html).toContain("including hidden challenges");
    expect(html).toContain("hidden stories and their votes are excluded");
    expect(html).toContain("appreciation, not skill certification");
    expect(html).toContain("Details can appear on your public stories");
    expect(html).toContain("Open to work");
    expect(html).toContain("not unsaved changes below");
    expect(html).toContain('href="#your-public-stories"');
    expect(html).toContain('href="#profile-details"');
  });

  it("distinguishes private profile and availability, unsaved profile, and zero public stories", () => {
    const noStories = overview({ publicStories: 0, publicChallengeEntries: 0, communityChoiceVotes: 0 });
    const privateOpen = render(noStories, profile({ isPublic: false, openToWork: true }));
    expect(privateOpen).toContain("No public stories yet");
    expect(privateOpen).toContain("Details are private; stories can still be public");
    expect(privateOpen).toContain("Open to work");
    expect(privateOpen).toContain("Not visible while your profile is private");
    expect(privateOpen).not.toContain('href="#your-public-stories"');
    expect(render(noStories, profile({ isPublic: false, openToWork: false }))).toContain("Not open to work");
    expect(render(noStories, profile({ isPublic: true, openToWork: false }))).toContain("No availability badge is shown");
    const notSaved = render(noStories, profile(null));
    expect(notSaved).toContain("Profile not set up yet");
    expect(notSaved).toContain("Availability has not been set");
    expect(notSaved).not.toContain("Not open to work");
  });

  it("does not show stale numbers or settings during loading and errors", () => {
    const cached = { publicStories: 56, publicChallengeEntries: 21, communityChoiceVotes: 17 };
    const saved = { isPublic: true, openToWork: true };
    const loading = render(overview(cached, true), profile(saved, true));
    expect(loading).toContain("Loading your overview");
    expect(loading).toContain("Loading saved settings");
    expect(loading).not.toContain(">56<");
    expect(loading).not.toContain("Open to work");
    const error = render(overview(cached, false, true), profile(saved, false, true));
    expect(error).toContain("Couldn’t load your story counts");
    expect(error).toContain("Couldn’t load your saved profile settings");
    expect(error.match(/Try again/g)).toHaveLength(2);
    expect(error).not.toContain(">56<");
    expect(error).not.toContain("Open to work");
  });
});

describe("composer account binding", () => {
  beforeAll(() => {
    vi.stubGlobal("React", React);
    vi.stubGlobal("FileReader", class {
      result = "data:video/mp4;base64,YQ==";
      onload?: () => void;
      readAsDataURL() { this.onload?.(); }
    });
  });
  afterAll(() => vi.unstubAllGlobals());

  it("keeps the original account ID for both upload and publish after a session change", async () => {
    composer.upload.mockReset().mockResolvedValue({ uploadId: "1d4a26df-0a7e-4c17-a295-3d1c0863d260" });
    composer.publish.mockReset().mockResolvedValue({ id: 10 });
    composer.invalidate.mockReset().mockResolvedValue(undefined);
    const auth = { isAuthenticated: true, loading: false, userId: 7, onRetry: () => {}, onSignIn: () => {} };
    const html = renderToStaticMarkup(React.createElement(Composer, { auth, onBack: () => {}, navigate: () => {} }));
    expect(html).toContain("Video publishing is paused.");
    expect(html).toContain("Uploads and story publishing stay disabled until the private bucket");
    expect(html).toContain("may still expose original videos");
    const submit = composer.submit!;
    auth.userId = 8; // Simulate a new session after the draft was created.
    await submit({ title: "Test", description: "Test", profession: "Test", workType: "practice", rightsAttested: true, authenticityAttested: true, clips: [{ file: { name: "test.mp4", type: "video/mp4", size: 1 }, start: 0, end: 1, stage: "before", caption: "" }] });
    expect(composer.upload).toHaveBeenCalledWith(expect.objectContaining({ expectedUserId: 7 }));
    expect(composer.publish).toHaveBeenCalledWith(expect.objectContaining({ expectedUserId: 7 }));
  });

  it("refuses to start a write if the originating user ID is missing", async () => {
    composer.upload.mockReset();
    composer.publish.mockReset();
    const auth = { isAuthenticated: true, loading: false, onRetry: () => {}, onSignIn: () => {} };
    renderToStaticMarkup(React.createElement(Composer, { auth, onBack: () => {}, navigate: () => {} }));
    await expect(composer.submit!({})).rejects.toThrow("original account could not be confirmed");
    expect(composer.upload).not.toHaveBeenCalled();
    expect(composer.publish).not.toHaveBeenCalled();
  });
});
