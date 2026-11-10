import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildSocialAuthorizationUrl, exchangeSocialAuthorizationCode } from "./socialProviders";

const envKeys = [
  "SOCIAL_CALLBACK_ORIGIN", "SOCIAL_TOKEN_ENCRYPTION_KEY", "META_GRAPH_API_VERSION",
  "INSTAGRAM_APP_ID", "INSTAGRAM_APP_SECRET", "FACEBOOK_APP_ID", "FACEBOOK_APP_SECRET",
  "TIKTOK_CLIENT_KEY", "TIKTOK_CLIENT_SECRET", "GOOGLE_YOUTUBE_CLIENT_ID", "GOOGLE_YOUTUBE_CLIENT_SECRET",
];
const savedEnv = new Map(envKeys.map(key => [key, process.env[key]]));
const callbackOrigin = "https://workrival.example";

function configureEnv() {
  process.env.SOCIAL_CALLBACK_ORIGIN = callbackOrigin;
  process.env.SOCIAL_TOKEN_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64");
  process.env.META_GRAPH_API_VERSION = "v26.0";
  process.env.INSTAGRAM_APP_ID = "instagram-app";
  process.env.INSTAGRAM_APP_SECRET = "instagram-secret";
  process.env.FACEBOOK_APP_ID = "facebook-app";
  process.env.FACEBOOK_APP_SECRET = "facebook-secret";
  process.env.TIKTOK_CLIENT_KEY = "tiktok-client";
  process.env.TIKTOK_CLIENT_SECRET = "tiktok-secret";
  process.env.GOOGLE_YOUTUBE_CLIENT_ID = "youtube-client";
  process.env.GOOGLE_YOUTUBE_CLIENT_SECRET = "youtube-secret";
}

beforeEach(configureEnv);
afterEach(() => {
  for (const [key, value] of savedEnv) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  vi.unstubAllGlobals();
});

describe("provider account-link authorization", () => {
  it.each([
    ["instagram", "www.instagram.com", "instagram_business_basic"],
    ["facebook", "www.facebook.com", "public_profile"],
    ["tiktok", "www.tiktok.com", "user.info.basic"],
    ["youtube", "accounts.google.com", "https://www.googleapis.com/auth/youtube.readonly"],
  ] as const)("uses the fixed callback and minimum current scope for %s", (provider, host, scope) => {
    const url = new URL(buildSocialAuthorizationUrl(provider, "a".repeat(64)));
    expect(url.protocol).toBe("https:");
    expect(url.hostname).toBe(host);
    expect(url.searchParams.get("redirect_uri")).toBe(`${callbackOrigin}/api/social/callback/${provider}`);
    expect(url.searchParams.get("state")).toBe("a".repeat(64));
    expect(url.searchParams.get("scope")).toBe(scope);
    expect(scope).not.toMatch(/upload|publish|write/i);
    if (provider === "tiktok") {
      expect(url.searchParams.get("client_key")).toBe("tiktok-client");
      expect(url.searchParams.get("client_id")).toBeNull();
    }
  });

  it("parses TikTok's documented data envelope and matches returned account identity", async () => {
    const responses = [
      {
        data: {
          access_token: "test-access-token",
          expires_in: 86_400,
          open_id: "tiktok-open-id",
          refresh_token: "test-refresh-token",
          refresh_expires_in: 300_000,
          scope: "user.info.basic",
        },
        error: { code: "ok", message: "success" },
      },
      {
        data: { user: { open_id: "tiktok-open-id", display_name: "Work Rival Test" } },
        error: { code: "ok", message: "success" },
      },
    ];
    const mockFetch = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => {
      const payload = responses.shift();
      if (!payload) throw new Error("Unexpected provider request");
      return new Response(JSON.stringify(payload), { status: 200, headers: { "content-type": "application/json" } });
    });
    vi.stubGlobal("fetch", mockFetch);

    const identity = await exchangeSocialAuthorizationCode(
      "tiktok",
      "one-time-code",
      `${callbackOrigin}/api/social/callback/tiktok`,
    );

    expect(identity).toMatchObject({
      providerAccountId: "tiktok-open-id",
      displayName: "Work Rival Test",
      credentials: { accessToken: "test-access-token", refreshToken: "test-refresh-token", scopes: ["user.info.basic"] },
    });
    expect(identity.accessTokenExpiresAt?.getTime()).toBeGreaterThan(Date.now());
    expect(identity.refreshTokenExpiresAt?.getTime()).toBeGreaterThan(Date.now());
    expect(mockFetch).toHaveBeenCalledTimes(2);
    const [tokenUrl, tokenInit] = mockFetch.mock.calls[0]!;
    expect(String(tokenUrl)).toBe("https://open.tiktokapis.com/v2/oauth/token/");
    expect(String(tokenInit?.body)).toContain("grant_type=authorization_code");
    const [, profileInit] = mockFetch.mock.calls[1]!;
    expect(new Headers(profileInit?.headers).get("authorization")).toBe("Bearer test-access-token");
  });

  it("rejects a TikTok profile that does not match the authorized open_id", async () => {
    const responses = [
      { data: { access_token: "test-access-token", expires_in: 86_400, open_id: "authorized-id", scope: "user.info.basic" }, error: { code: "ok" } },
      { data: { user: { open_id: "different-id", display_name: "Other account" } }, error: { code: "ok" } },
    ];
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(responses.shift()), { status: 200 })));
    await expect(exchangeSocialAuthorizationCode("tiktok", "one-time-code", `${callbackOrigin}/api/social/callback/tiktok`))
      .rejects.toThrow("Provider account did not match");
  });
});
