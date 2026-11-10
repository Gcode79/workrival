import { COOKIE_NAME } from "@shared/const";
import { TRPCError } from "@trpc/server";
import { getSessionCookieOptions } from "./_core/cookies";
import { InvalidSessionCredentialError, sdk } from "./_core/sdk";
import { systemRouter } from "./_core/systemRouter";
import { publicProcedure, router } from "./_core/trpc";
import { networkRouter } from "./networkRouter";
import { moderationRouter } from "./moderationRouter";
import { dashboardRouter } from "./dashboardRouter";
import { socialRouter } from "./socialRouter";

export const appRouter = router({
    // if you need to use socket.io, read and register route in server/_core/index.ts, all api should start with '/api/' so that the gateway can route correctly
  system: systemRouter,
  auth: router({
    me: publicProcedure.query(opts => opts.ctx.user),
    logout: publicProcedure.mutation(async ({ ctx }) => {
      try {
        // Do not trust ctx.user alone: it may be null when auth's DB check
        // failed. Revoke the same cookie-first credential auth would choose.
        await sdk.revokeRequestSession(ctx.req);
      } catch (error) {
        if (error instanceof InvalidSessionCredentialError) {
          throw new TRPCError({ code: "UNAUTHORIZED", message: "The selected session is invalid or expired. Sign in again.", cause: error });
        }
        throw new TRPCError({ code: "SERVICE_UNAVAILABLE", message: "Unable to sign out securely. Please try again.", cause: error });
      }
      const cookieOptions = getSessionCookieOptions(ctx.req);
      ctx.res.clearCookie(COOKIE_NAME, { ...cookieOptions, maxAge: -1 });
      return {
        success: true,
      } as const;
    }),
  }),

  network: networkRouter,
  moderation: moderationRouter,
  dashboard: dashboardRouter,
  social: socialRouter,
});

export type AppRouter = typeof appRouter;
