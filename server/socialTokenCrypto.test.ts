import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { decryptSocialCredentials, encryptSocialCredentials, isSocialTokenEncryptionReady } from "./socialTokenCrypto";

const originalKey = process.env.SOCIAL_TOKEN_ENCRYPTION_KEY;
const validKey = Buffer.alloc(32, 9).toString("base64");

beforeEach(() => { process.env.SOCIAL_TOKEN_ENCRYPTION_KEY = validKey; });
afterEach(() => {
  if (originalKey === undefined) delete process.env.SOCIAL_TOKEN_ENCRYPTION_KEY;
  else process.env.SOCIAL_TOKEN_ENCRYPTION_KEY = originalKey;
});

describe("social token encryption", () => {
  it("encrypts and decrypts provider credentials with an authenticated ciphertext envelope", () => {
    const credentials = { accessToken: "fake-access", refreshToken: "fake-refresh", scopes: ["user.info.basic"] };
    const encrypted = encryptSocialCredentials(credentials);
    expect(encrypted).toMatch(/^v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
    expect(encrypted).not.toContain(credentials.accessToken);
    expect(encrypted).not.toContain(credentials.refreshToken);
    expect(decryptSocialCredentials<typeof credentials>(encrypted)).toEqual(credentials);
  });

  it("rejects tampered ciphertext and reports missing or malformed keys as not ready", () => {
    const encrypted = encryptSocialCredentials({ accessToken: "fake" });
    const parts = encrypted.split(".");
    parts[2] = "AAAAAAAAAAAAAAAAAAAAAA";
    expect(() => decryptSocialCredentials(parts.join("."))).toThrow();

    process.env.SOCIAL_TOKEN_ENCRYPTION_KEY = "";
    expect(isSocialTokenEncryptionReady()).toBe(false);
    process.env.SOCIAL_TOKEN_ENCRYPTION_KEY = "not-base64-key";
    expect(isSocialTokenEncryptionReady()).toBe(false);
  });
});
