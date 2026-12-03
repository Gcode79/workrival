import type { Express, Request, Response } from "express";
import { ENV } from "./env";
import { exchangeSocialAuthorizationCode, parseSocialProvider, socialCallbackUrl } from "../socialProviders";
import { consumeSocialOAuthState, requestSessionHash, saveSocialConnection } from "../socialStore";

function finish(res: Response, result: "connected" | "cancelled" | "error", provider: string) {
  const safeProvider = encodeURIComponent(provider);
  res.redirect(302, `/?social=${result}&provider=${safeProvider}`);
}

function noStore(res: Response) {
  res.setHeader("Cache-Control", "private, no-store");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("X-Content-Type-Options", "nosniff");
}

export function registerSocialOAuthRoutes(app: Express) {
  app.get("/api/social/callback/:provider", async (req: Request, res: Response) => {
    noStore(res);
    const provider = parseSocialProvider(req.params.provider ?? "");
    if (!provider) { res.status(404).send("Not found"); return; }

    if (!ENV.socialLinkingEnabled) { finish(res, "error", provider); return; }
    const redirectUri = socialCallbackUrl(provider);
    const stateValue = typeof req.query.state === "string" ? req.query.state : "";
    let state: Awaited<ReturnType<typeof consumeSocialOAuthState>> = null;
    try {
      if (!redirectUri || stateValue.length !== 64) { finish(res, "error", provider); return; }
      state = await consumeSocialOAuthState({ state: stateValue, provider });
      if (!state || !/^[a-f0-9]{64}$/.test(state.sessionHash)) { finish(res, "error", provider); return; }
      const callbackSessionHash = requestSessionHash(req);
      if (!callbackSessionHash || callbackSessionHash !== state.sessionHash) { finish(res, "error", provider); return; }
      if (typeof req.query.error === "string" || typeof req.query.error_reason === "string") { finish(res, "cancelled", provider); return; }
      const code = typeof req.query.code === "string" ? req.query.code : "";
      if (!code || code.length > 2048) { finish(res, "error", provider); return; }
      const identity = await exchangeSocialAuthorizationCode(provider, code, redirectUri);
      await saveSocialConnection(state.userId, provider, identity);
      finish(res, "connected", provider);
    } catch {
      // Do not log OAuth codes, state, tokens, provider response bodies, or credentials.
      finish(res, "error", provider);
    }
  });
}
