import { TRPCError } from "@trpc/server";
import { ENV } from "./_core/env";
import { router, protectedProcedure } from "./_core/trpc";
import { socialProvider } from "../drizzle/schema";
import { decryptSocialCredentials, isSocialTokenEncryptionReady } from "./socialTokenCrypto";
import { buildSocialAuthorizationUrl, revokeSocialAuthorization, socialProviderStatuses, type SocialProvider } from "./socialProviders";
import { createSocialOAuthState, listSocialConnections, removeSocialConnection, requestSessionHash } from "./socialStore";

function privateResponse(res: { setHeader(name: string, value: string): unknown }) {
  res.setHeader("Cache-Control", "private, no-store");
  res.setHeader("Referrer-Policy", "no-referrer");
}

function requireMemberId(user: { id: number }) {
  if (!Number.isSafeInteger(user.id) || user.id <= 0) throw new TRPCError({ code: "UNAUTHORIZED", message: "Sign in with a member account to connect a provider." });
  return user.id;
}

function providerRoutes(provider: SocialProvider) {
  return router({
    connect: protectedProcedure.mutation(async ({ ctx }) => {
      privateResponse(ctx.res);
      const userId = requireMemberId(ctx.user);
      if (!ENV.socialLinkingEnabled || !isSocialTokenEncryptionReady() || !socialProviderStatuses()[provider].configured) {
        throw new TRPCError({ code: "PRECONDITION_FAILED", message: `${provider} account connection is not configured yet.` });
      }
      const sessionHash = requestSessionHash(ctx.req);
      if (!sessionHash) throw new TRPCError({ code: "UNAUTHORIZED", message: "Your sign-in session could not be verified. Sign in again and retry." });
      try {
        const state = await createSocialOAuthState({ userId, provider, sessionHash });
        return { authorizationUrl: buildSocialAuthorizationUrl(provider, state) };
      } catch {
        throw new TRPCError({ code: "SERVICE_UNAVAILABLE", message: "Could not start the provider connection. Try again later." });
      }
    }),

    disconnect: protectedProcedure.mutation(async ({ ctx }) => {
      privateResponse(ctx.res);
      const userId = requireMemberId(ctx.user);
      let connection;
      try { connection = await removeSocialConnection(userId, provider); }
      catch { throw new TRPCError({ code: "SERVICE_UNAVAILABLE", message: "Could not remove the provider connection. Try again later." }); }
      if (!connection) return { success: true as const, providerRevoked: false, manualRevocationRequired: false };
      let providerRevoked = false;
      try {
        const credentials = decryptSocialCredentials<{ accessToken: string; refreshToken: string | null; scopes: string[] }>(connection.credentialCiphertext);
        providerRevoked = await revokeSocialAuthorization(provider, connection.providerAccountId, credentials);
      } catch { /* Local token deletion still succeeds; never echo credential or provider errors. */ }
      return { success: true as const, providerRevoked, manualRevocationRequired: !providerRevoked };
    }),
  });
}

export const socialRouter = router({
  status: protectedProcedure.query(async ({ ctx }) => {
    privateResponse(ctx.res);
    const userId = requireMemberId(ctx.user);
    try {
      const rows = await listSocialConnections(userId);
      const byProvider = new Map(rows.map(row => [row.provider, row]));
      const configured = socialProviderStatuses();
      const now = Date.now();
      return Object.fromEntries(socialProvider.map(provider => {
        const row = byProvider.get(provider);
        const expiresAt = row?.accessTokenExpiresAt ?? null;
        const expired = Boolean(expiresAt && expiresAt.getTime() <= now);
        return [provider, {
          configured: ENV.socialLinkingEnabled && configured[provider].configured,
          connected: Boolean(row),
          displayName: row?.displayName ?? null,
          expiresAt,
          expired,
          needsReconnect: Boolean(row && expired),
        }];
      })) as Record<SocialProvider, { configured: boolean; connected: boolean; displayName: string | null; expiresAt: Date | null; expired: boolean; needsReconnect: boolean }>;
    } catch {
      throw new TRPCError({ code: "SERVICE_UNAVAILABLE", message: "Social account status is unavailable. Try again later." });
    }
  }),
  instagram: providerRoutes("instagram"),
  facebook: providerRoutes("facebook"),
  tiktok: providerRoutes("tiktok"),
  youtube: providerRoutes("youtube"),
});

export type SocialProviderConnection = typeof socialProvider[number];
