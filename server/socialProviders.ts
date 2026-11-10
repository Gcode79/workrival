import type { socialProvider } from "../drizzle/schema";
import { ENV } from "./_core/env";
import { isSocialTokenEncryptionReady } from "./socialTokenCrypto";

export type SocialProvider = typeof socialProvider[number];
export type ProviderCredentials = {
  accessToken: string;
  refreshToken: string | null;
  scopes: string[];
};
export type ProviderIdentity = {
  providerAccountId: string;
  displayName: string;
  credentials: ProviderCredentials;
  accessTokenExpiresAt: Date | null;
  refreshTokenExpiresAt: Date | null;
};

const validProvider = new Set<SocialProvider>(["instagram", "facebook", "tiktok", "youtube"]);
const INSTAGRAM_SCOPE = "instagram_business_basic";
const FACEBOOK_SCOPE = "public_profile";
const TIKTOK_SCOPE = "user.info.basic";
const YOUTUBE_SCOPE = "https://www.googleapis.com/auth/youtube.readonly";

export function parseSocialProvider(value: string): SocialProvider | null {
  return validProvider.has(value as SocialProvider) ? value as SocialProvider : null;
}

function callbackOrigin(): string | null {
  try {
    const input = ENV.socialCallbackOrigin;
    const url = new URL(input);
    if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash || url.pathname !== "/") return null;
    return url.origin;
  } catch { return null; }
}

function credentials(provider: SocialProvider) {
  const origin = callbackOrigin();
  const encryptionReady = isSocialTokenEncryptionReady();
  switch (provider) {
    case "instagram":
      return origin && encryptionReady && ENV.instagramAppId && ENV.instagramAppSecret
        ? { clientId: ENV.instagramAppId, clientSecret: ENV.instagramAppSecret, callbackUrl: `${origin}/api/social/callback/instagram` }
        : null;
    case "facebook":
      return origin && encryptionReady && ENV.facebookAppId && ENV.facebookAppSecret && /^v\d{1,3}\.\d{1,2}$/.test(ENV.metaGraphApiVersion)
        ? { clientId: ENV.facebookAppId, clientSecret: ENV.facebookAppSecret, callbackUrl: `${origin}/api/social/callback/facebook`, graphVersion: ENV.metaGraphApiVersion }
        : null;
    case "tiktok":
      return origin && encryptionReady && ENV.tiktokClientKey && ENV.tiktokClientSecret
        ? { clientId: ENV.tiktokClientKey, clientSecret: ENV.tiktokClientSecret, callbackUrl: `${origin}/api/social/callback/tiktok` }
        : null;
    case "youtube":
      return origin && encryptionReady && ENV.youtubeClientId && ENV.youtubeClientSecret
        ? { clientId: ENV.youtubeClientId, clientSecret: ENV.youtubeClientSecret, callbackUrl: `${origin}/api/social/callback/youtube` }
        : null;
  }
}

export function socialProviderStatuses() {
  return Object.fromEntries((Array.from(validProvider) as SocialProvider[]).map(provider => [provider, { configured: Boolean(credentials(provider)) }])) as Record<SocialProvider, { configured: boolean }>;
}

export function socialCallbackUrl(provider: SocialProvider): string | null {
  return credentials(provider)?.callbackUrl ?? null;
}

export function buildSocialAuthorizationUrl(provider: SocialProvider, state: string): string {
  const config = credentials(provider);
  if (!config) throw new Error("Social provider is not configured");
  const url = provider === "instagram"
    ? new URL("https://www.instagram.com/oauth/authorize")
    : provider === "facebook"
      ? new URL(`https://www.facebook.com/${config.graphVersion}/dialog/oauth`)
      : provider === "tiktok"
        ? new URL("https://www.tiktok.com/v2/auth/authorize/")
        : new URL("https://accounts.google.com/o/oauth2/v2/auth");
  url.searchParams.set("client_id", config.clientId);
  url.searchParams.set("redirect_uri", config.callbackUrl);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("state", state);
  if (provider === "instagram") {
    url.searchParams.set("scope", INSTAGRAM_SCOPE);
    url.searchParams.set("enable_fb_login", "false");
    url.searchParams.set("force_reauth", "false");
  } else if (provider === "facebook") {
    url.searchParams.set("scope", FACEBOOK_SCOPE);
  } else if (provider === "tiktok") {
    url.searchParams.set("client_key", config.clientId);
    url.searchParams.delete("client_id");
    url.searchParams.set("scope", TIKTOK_SCOPE);
  } else {
    url.searchParams.set("scope", YOUTUBE_SCOPE);
    url.searchParams.set("access_type", "offline");
    url.searchParams.set("include_granted_scopes", "true");
    url.searchParams.set("prompt", "consent");
  }
  return url.toString();
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Provider response was invalid");
  return value as Record<string, unknown>;
}
function stringField(record: Record<string, unknown>, key: string, max = 8192): string {
  const value = record[key];
  if (typeof value !== "string" || !value || value.length > max) throw new Error("Provider response was invalid");
  return value;
}
function optionalString(record: Record<string, unknown>, key: string, max = 8192): string | null {
  const value = record[key];
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string" || value.length > max) throw new Error("Provider response was invalid");
  return value;
}
function expiration(seconds: unknown): Date | null {
  if (typeof seconds !== "number" || !Number.isFinite(seconds) || seconds < 1 || seconds > 31_536_000) return null;
  return new Date(Date.now() + Math.floor(seconds) * 1000);
}
function scopes(value: unknown, fallback: string[]): string[] {
  const parsed = typeof value === "string" ? value.split(/[ ,]+/).filter(Boolean) : fallback;
  if (parsed.length > 32 || parsed.some(scope => scope.length > 200)) throw new Error("Provider response was invalid");
  return [...new Set(parsed)];
}

async function providerJson(url: URL, init: RequestInit = {}): Promise<Record<string, unknown>> {
  const response = await fetch(url, { ...init, redirect: "error", signal: AbortSignal.timeout(12_000) });
  const declaredSize = Number(response.headers.get("content-length") ?? 0);
  if (declaredSize > 64 * 1024) throw new Error("Provider response was too large");
  const text = await response.text();
  if (text.length > 64 * 1024 || !response.ok) throw new Error("Provider request failed");
  let parsed: unknown;
  try { parsed = JSON.parse(text); } catch { throw new Error("Provider response was invalid"); }
  const result = object(parsed);
  const providerError = result.error;
  const tiktokSuccess = providerError && typeof providerError === "object" && !Array.isArray(providerError) && (providerError as Record<string, unknown>).code === "ok";
  if ((providerError && !tiktokSuccess) || result.error_description) throw new Error("Provider request failed");
  return result;
}

function bearer(accessToken: string): HeadersInit {
  return { Authorization: `Bearer ${accessToken}`, Accept: "application/json" };
}

function accessTokenFields(value: Record<string, unknown>, fallbackScopes: string[]): ProviderCredentials {
  return {
    accessToken: stringField(value, "access_token"),
    refreshToken: optionalString(value, "refresh_token"),
    scopes: scopes(value.scope, fallbackScopes),
  };
}

export async function exchangeSocialAuthorizationCode(provider: SocialProvider, code: string, redirectUri: string): Promise<ProviderIdentity> {
  if (code.length > 2048 || !code || redirectUri !== socialCallbackUrl(provider)) throw new Error("Provider authorization response was invalid");
  const config = credentials(provider);
  if (!config) throw new Error("Social provider is not configured");
  const form = new URLSearchParams();

  if (provider === "instagram") {
    form.set("client_id", config.clientId);
    form.set("client_secret", config.clientSecret);
    form.set("grant_type", "authorization_code");
    form.set("redirect_uri", config.callbackUrl);
    form.set("code", code);
    const raw = await providerJson(new URL("https://api.instagram.com/oauth/access_token"), { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" }, body: form });
    const first = Array.isArray(raw.data) ? object(raw.data[0]) : raw;
    const shortToken = stringField(first, "access_token");
    const providerId = String(first.user_id ?? "");
    if (!/^\d{1,32}$/.test(providerId)) throw new Error("Provider response was invalid");
    const longUrl = new URL("https://graph.instagram.com/access_token");
    longUrl.searchParams.set("grant_type", "ig_exchange_token");
    longUrl.searchParams.set("client_secret", config.clientSecret);
    longUrl.searchParams.set("access_token", shortToken);
    const longToken = await providerJson(longUrl);
    const token = accessTokenFields(longToken, [INSTAGRAM_SCOPE]);
    const profileUrl = new URL("https://graph.instagram.com/me");
    profileUrl.searchParams.set("fields", "id,username");
    const profile = await providerJson(profileUrl, { headers: bearer(token.accessToken) });
    const accountId = stringField(profile, "id", 64);
    if (accountId !== providerId) throw new Error("Provider account did not match the authorization response");
    return { providerAccountId: accountId, displayName: stringField(profile, "username", 255), credentials: token, accessTokenExpiresAt: expiration(longToken.expires_in) ?? new Date(Date.now() + 60 * 24 * 60 * 60 * 1000), refreshTokenExpiresAt: null };
  }

  if (provider === "facebook") {
    const codeUrl = new URL(`https://graph.facebook.com/${config.graphVersion}/oauth/access_token`);
    codeUrl.searchParams.set("client_id", config.clientId);
    codeUrl.searchParams.set("client_secret", config.clientSecret);
    codeUrl.searchParams.set("redirect_uri", config.callbackUrl);
    codeUrl.searchParams.set("code", code);
    const shortToken = await providerJson(codeUrl);
    const exchangeUrl = new URL(`https://graph.facebook.com/${config.graphVersion}/oauth/access_token`);
    exchangeUrl.searchParams.set("grant_type", "fb_exchange_token");
    exchangeUrl.searchParams.set("client_id", config.clientId);
    exchangeUrl.searchParams.set("client_secret", config.clientSecret);
    exchangeUrl.searchParams.set("fb_exchange_token", stringField(shortToken, "access_token"));
    const longToken = await providerJson(exchangeUrl);
    const token = accessTokenFields(longToken, [FACEBOOK_SCOPE]);
    const profile = await providerJson(new URL(`https://graph.facebook.com/${config.graphVersion}/me?fields=id,name`), { headers: bearer(token.accessToken) });
    return { providerAccountId: stringField(profile, "id", 64), displayName: stringField(profile, "name", 255), credentials: token, accessTokenExpiresAt: expiration(longToken.expires_in), refreshTokenExpiresAt: null };
  }

  if (provider === "tiktok") {
    form.set("client_key", config.clientId);
    form.set("client_secret", config.clientSecret);
    form.set("code", code);
    form.set("grant_type", "authorization_code");
    form.set("redirect_uri", config.callbackUrl);
    const tokenResponse = await providerJson(new URL("https://open.tiktokapis.com/v2/oauth/token/"), { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json", "Cache-Control": "no-cache" }, body: form });
    const data = object(tokenResponse.data ?? tokenResponse);
    const token = accessTokenFields(data, [TIKTOK_SCOPE]);
    const openId = stringField(data, "open_id", 255);
    const profileUrl = new URL("https://open.tiktokapis.com/v2/user/info/");
    profileUrl.searchParams.set("fields", "open_id,display_name");
    const profileResponse = await providerJson(profileUrl, { headers: bearer(token.accessToken) });
    const profile = object(object(profileResponse.data).user);
    if (stringField(profile, "open_id", 255) !== openId) throw new Error("Provider account did not match the authorization response");
    return { providerAccountId: openId, displayName: stringField(profile, "display_name", 255), credentials: token, accessTokenExpiresAt: expiration(data.expires_in), refreshTokenExpiresAt: expiration(data.refresh_expires_in) };
  }

  form.set("code", code);
  form.set("client_id", config.clientId);
  form.set("client_secret", config.clientSecret);
  form.set("redirect_uri", config.callbackUrl);
  form.set("grant_type", "authorization_code");
  const tokenResponse = await providerJson(new URL("https://oauth2.googleapis.com/token"), { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" }, body: form });
  const token = accessTokenFields(tokenResponse, [YOUTUBE_SCOPE]);
  if (!token.scopes.includes(YOUTUBE_SCOPE)) throw new Error("Required YouTube channel access was not granted");
  const channelsUrl = new URL("https://www.googleapis.com/youtube/v3/channels");
  channelsUrl.searchParams.set("part", "snippet");
  channelsUrl.searchParams.set("mine", "true");
  channelsUrl.searchParams.set("maxResults", "50");
  const channelsResponse = await providerJson(channelsUrl, { headers: bearer(token.accessToken) });
  if (!Array.isArray(channelsResponse.items) || channelsResponse.items.length === 0 || channelsResponse.items.length > 50) throw new Error("No eligible YouTube channel was found");
  if (channelsResponse.items.length !== 1) throw new Error("Select a single YouTube channel before connecting");
  const channel = object(channelsResponse.items[0]);
  const snippet = object(channel.snippet);
  return { providerAccountId: stringField(channel, "id", 64), displayName: stringField(snippet, "title", 255), credentials: token, accessTokenExpiresAt: expiration(tokenResponse.expires_in), refreshTokenExpiresAt: null };
}

export async function revokeSocialAuthorization(provider: SocialProvider, accountId: string, token: ProviderCredentials): Promise<boolean> {
  const config = credentials(provider);
  if (!config) return false;
  try {
    if (provider === "instagram") return false; // The current Instagram Login token endpoint documents deletion as unsupported.
    if (provider === "facebook") {
      const response = await fetch(new URL(`https://graph.facebook.com/${config.graphVersion}/${encodeURIComponent(accountId)}/permissions`), { method: "DELETE", headers: bearer(token.accessToken), redirect: "error", signal: AbortSignal.timeout(12_000) });
      return response.ok;
    }
    if (provider === "tiktok") {
      const form = new URLSearchParams({ client_key: config.clientId, client_secret: config.clientSecret, token: token.accessToken });
      const response = await fetch("https://open.tiktokapis.com/v2/oauth/revoke/", { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded", "Cache-Control": "no-cache" }, body: form, redirect: "error", signal: AbortSignal.timeout(12_000) });
      return response.ok;
    }
    const form = new URLSearchParams({ token: token.refreshToken ?? token.accessToken });
    const response = await fetch("https://oauth2.googleapis.com/revoke", { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: form, redirect: "error", signal: AbortSignal.timeout(12_000) });
    return response.ok;
  } catch { return false; }
}
