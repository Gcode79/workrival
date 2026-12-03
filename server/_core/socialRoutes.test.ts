import type { Express, Request, RequestHandler, Response } from "express";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  parseProvider: vi.fn(),
  callbackUrl: vi.fn(),
  exchange: vi.fn(),
  consume: vi.fn(),
  requestSessionHash: vi.fn(),
  save: vi.fn(),
}));
vi.mock("../socialProviders", () => ({
  parseSocialProvider: mocks.parseProvider,
  socialCallbackUrl: mocks.callbackUrl,
  exchangeSocialAuthorizationCode: mocks.exchange,
}));
vi.mock("../socialStore", () => ({
  consumeSocialOAuthState: mocks.consume,
  requestSessionHash: mocks.requestSessionHash,
  saveSocialConnection: mocks.save,
}));
import { registerSocialOAuthRoutes } from "./socialRoutes";

const state = "a".repeat(64);
const sessionHash = "b".repeat(64);
let handler: RequestHandler;

function setup() {
  const app = {
    get: (_path: string, callback: RequestHandler) => { handler = callback; return app; },
  } as unknown as Express;
  registerSocialOAuthRoutes(app);
}

async function invoke(query: Record<string, string>) {
  const response: any = {
    setHeader: vi.fn(),
    status: vi.fn(),
    send: vi.fn(),
    redirect: vi.fn(),
  };
  response.status.mockReturnValue(response);
  const request = {
    params: { provider: "instagram" },
    query,
    headers: { cookie: "workrival-session=fixture" },
  } as unknown as Request;
  await handler(request, response as Response, vi.fn() as never);
  return response as Response & { setHeader: ReturnType<typeof vi.fn>; redirect: ReturnType<typeof vi.fn> };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("SOCIAL_LINKING_ENABLED", "true");
  mocks.parseProvider.mockImplementation((value: string) => value === "instagram" ? "instagram" : null);
  mocks.callbackUrl.mockReturnValue("https://workrival.example/api/social/callback/instagram");
  mocks.consume.mockResolvedValue({ userId: 7, sessionHash });
  mocks.requestSessionHash.mockReturnValue(sessionHash);
  mocks.exchange.mockResolvedValue({
    providerAccountId: "provider-account",
    displayName: "Fixture account",
    credentials: { accessToken: "not-a-real-token", refreshToken: null, scopes: ["instagram_business_basic"] },
    accessTokenExpiresAt: new Date(Date.now() + 60_000),
    refreshTokenExpiresAt: null,
  });
  mocks.save.mockResolvedValue(undefined);
  setup();
});

afterEach(() => vi.unstubAllEnvs());

describe("provider OAuth callback", () => {
  it("keeps linking off by default even with configured provider credentials", async () => {
    vi.stubEnv("SOCIAL_LINKING_ENABLED", undefined);
    const response = await invoke({ state, code: "one-time-code" });
    expect(response.redirect).toHaveBeenCalledWith(302, "/?social=error&provider=instagram");
    expect(mocks.consume).not.toHaveBeenCalled();
    expect(mocks.exchange).not.toHaveBeenCalled();
  });

  it.each([null, "c".repeat(64)])("refuses a missing or mismatched initiating session", async callbackSession => {
    mocks.requestSessionHash.mockReturnValue(callbackSession);
    const response = await invoke({ state, code: "one-time-code" });
    expect(response.setHeader).toHaveBeenCalledWith("Cache-Control", "private, no-store");
    expect(response.setHeader).toHaveBeenCalledWith("Referrer-Policy", "no-referrer");
    expect(response.redirect).toHaveBeenCalledWith(302, "/?social=error&provider=instagram");
    expect(mocks.exchange).not.toHaveBeenCalled();
    expect(mocks.save).not.toHaveBeenCalled();
  });

  it("exchanges and saves only after consuming state for the matching member session", async () => {
    const response = await invoke({ state, code: "one-time-code" });
    expect(mocks.consume).toHaveBeenCalledWith({ state, provider: "instagram" });
    expect(mocks.exchange).toHaveBeenCalledWith("instagram", "one-time-code", "https://workrival.example/api/social/callback/instagram");
    expect(mocks.save).toHaveBeenCalledWith(7, "instagram", expect.objectContaining({ providerAccountId: "provider-account" }));
    expect(response.redirect).toHaveBeenCalledWith(302, "/?social=connected&provider=instagram");
    expect(response.redirect.mock.calls[0]?.[1]).not.toContain("one-time-code");
    expect(response.redirect.mock.calls[0]?.[1]).not.toContain(state);
  });

  it("does not exchange a code when the member cancels provider consent", async () => {
    const response = await invoke({ state, error: "access_denied" });
    expect(response.redirect).toHaveBeenCalledWith(302, "/?social=cancelled&provider=instagram");
    expect(mocks.exchange).not.toHaveBeenCalled();
    expect(mocks.save).not.toHaveBeenCalled();
  });

  it("does not accept absent, malformed, or replayed state", async () => {
    const malformed = await invoke({ state: "invalid", code: "one-time-code" });
    expect(malformed.redirect).toHaveBeenCalledWith(302, "/?social=error&provider=instagram");
    expect(mocks.consume).not.toHaveBeenCalled();
    mocks.consume.mockResolvedValueOnce(null);
    const replay = await invoke({ state, code: "one-time-code" });
    expect(replay.redirect).toHaveBeenCalledWith(302, "/?social=error&provider=instagram");
    expect(mocks.exchange).not.toHaveBeenCalled();
    expect(mocks.save).not.toHaveBeenCalled();
  });
});
