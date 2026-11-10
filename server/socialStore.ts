import { createHash, randomBytes } from "node:crypto";
import { and, eq, gt, lt } from "drizzle-orm";
import { parse as parseCookieHeader } from "cookie";
import type { Request } from "express";
import { COOKIE_NAME } from "@shared/const";
import { socialConnections, socialOAuthStates } from "../drizzle/schema";
import type { SocialProvider, ProviderIdentity } from "./socialProviders";
import { encryptSocialCredentials, decryptSocialCredentials } from "./socialTokenCrypto";
import * as db from "./db";

export type StoredProviderCredentials = {
  accessToken: string;
  refreshToken: string | null;
  scopes: string[];
};

export class ProviderAccountAlreadyLinkedError extends Error {}

export function requestSessionHash(req: Pick<Request, "headers">): string | null {
  const cookieToken = parseCookieHeader(req.headers.cookie ?? "")[COOKIE_NAME];
  const authorization = req.headers.authorization;
  const bearer = typeof authorization === "string" && authorization.startsWith("Bearer ") ? authorization.slice(7) : undefined;
  const token = cookieToken || bearer;
  return token ? createHash("sha256").update(token).digest("hex") : null;
}

export async function createSocialOAuthState(input: { userId: number; provider: SocialProvider; sessionHash: string }) {
  const database = await db.getDb();
  if (!database) throw new Error("Social account storage is unavailable");
  const now = new Date();
  await database.delete(socialOAuthStates).where(lt(socialOAuthStates.expiresAt, now));
  const state = randomBytes(32).toString("hex");
  const stateHash = createHash("sha256").update(state).digest("hex");
  await database.insert(socialOAuthStates).values({
    stateHash,
    userId: input.userId,
    sessionHash: input.sessionHash,
    provider: input.provider,
    pkceVerifierCiphertext: null,
    expiresAt: new Date(now.getTime() + 10 * 60 * 1000),
  });
  return state;
}

export async function consumeSocialOAuthState(input: { state: string; provider: SocialProvider }) {
  if (!/^[0-9a-f]{64}$/.test(input.state)) return null;
  const database = await db.getDb();
  if (!database) throw new Error("Social account storage is unavailable");
  const stateHash = createHash("sha256").update(input.state).digest("hex");
  const now = new Date();
  return database.transaction(async tx => {
    const rows = await tx.select({ userId: socialOAuthStates.userId, sessionHash: socialOAuthStates.sessionHash })
      .from(socialOAuthStates)
      .where(and(eq(socialOAuthStates.stateHash, stateHash), eq(socialOAuthStates.provider, input.provider), gt(socialOAuthStates.expiresAt, now)))
      .for("update")
      .limit(1);
    const row = rows[0];
    if (!row) return null;
    await tx.delete(socialOAuthStates).where(eq(socialOAuthStates.stateHash, stateHash));
    return row;
  });
}

export async function saveSocialConnection(userId: number, provider: SocialProvider, identity: ProviderIdentity) {
  const database = await db.getDb();
  if (!database) throw new Error("Social account storage is unavailable");
  const displayName = identity.displayName.normalize("NFC").replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 255);
  const scopes = [...new Set(identity.credentials.scopes)].join(" ").slice(0, 1000);
  if (!identity.providerAccountId || identity.providerAccountId.length > 255 || !displayName || !scopes) throw new Error("Provider identity was invalid");
  return database.transaction(async tx => {
    const currentRows = await tx.select().from(socialConnections)
      .where(and(eq(socialConnections.userId, userId), eq(socialConnections.provider, provider)))
      .for("update").limit(1);
    const current = currentRows[0];
    const ownerRows = await tx.select({ userId: socialConnections.userId }).from(socialConnections)
      .where(and(eq(socialConnections.provider, provider), eq(socialConnections.providerAccountId, identity.providerAccountId)))
      .for("update").limit(1);
    if (ownerRows[0] && ownerRows[0].userId !== userId) throw new ProviderAccountAlreadyLinkedError("Provider account is already linked");

    let credentials = identity.credentials;
    if (current?.providerAccountId === identity.providerAccountId && !credentials.refreshToken) {
      try {
        const prior = decryptSocialCredentials<StoredProviderCredentials>(current.credentialCiphertext);
        if (prior.refreshToken) credentials = { ...credentials, refreshToken: prior.refreshToken };
      } catch { /* A fresh authorization can safely replace an undecryptable old record. */ }
    }
    const values = {
      userId,
      provider,
      providerAccountId: identity.providerAccountId,
      displayName,
      scopes,
      credentialCiphertext: encryptSocialCredentials(credentials),
      accessTokenExpiresAt: identity.accessTokenExpiresAt,
      refreshTokenExpiresAt: identity.refreshTokenExpiresAt,
      updatedAt: new Date(),
    };
    if (current) {
      await tx.update(socialConnections).set(values).where(eq(socialConnections.id, current.id));
    } else {
      await tx.insert(socialConnections).values(values);
    }
  });
}

export async function listSocialConnections(userId: number) {
  const database = await db.getDb();
  if (!database) throw new Error("Social account storage is unavailable");
  return database.select({
    provider: socialConnections.provider,
    providerAccountId: socialConnections.providerAccountId,
    displayName: socialConnections.displayName,
    scopes: socialConnections.scopes,
    accessTokenExpiresAt: socialConnections.accessTokenExpiresAt,
    refreshTokenExpiresAt: socialConnections.refreshTokenExpiresAt,
  }).from(socialConnections).where(eq(socialConnections.userId, userId));
}

export async function removeSocialConnection(userId: number, provider: SocialProvider) {
  const database = await db.getDb();
  if (!database) throw new Error("Social account storage is unavailable");
  return database.transaction(async tx => {
    const rows = await tx.select().from(socialConnections)
      .where(and(eq(socialConnections.userId, userId), eq(socialConnections.provider, provider)))
      .for("update").limit(1);
    const connection = rows[0];
    if (!connection) return null;
    await tx.delete(socialConnections).where(and(eq(socialConnections.id, connection.id), eq(socialConnections.userId, userId)));
    return connection;
  });
}
