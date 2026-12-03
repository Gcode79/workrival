import "dotenv/config";
import express from "express";
import { createServer } from "http";
import { createExpressMiddleware } from "@trpc/server/adapters/express";
import { registerOAuthRoutes } from "./oauth";
import { publicPlatformScript } from "./publicConfig";
import { appRouter } from "../routers";
import { createContext } from "./context";
import { parseTrustedOrigins, privateNoStore, trpcRequestSecurity } from "./csrf";
import { trpcBodyLimits } from "./bodyLimits";
import { registerPrivateMediaRoutes } from "./mediaRoutes";
import { registerTusRoutes } from "./tusRoutes";
import { registerSocialOAuthRoutes } from "./socialRoutes";
import { startPrivateMediaDeletionWorker } from "../privateMediaDeletion";
import { registerReadinessRoute } from "./readiness";
import { serveStatic, setupVite } from "./vite";

async function startServer() {
  const app = express();
  const server = createServer(app);
  // Preview may have a different public origin from the production site. Only
  // enable strict Origin checks when all served app origins are configured.
  app.use("/api/trpc", trpcRequestSecurity(parseTrustedOrigins(process.env.TRPC_TRUSTED_ORIGINS)));
  app.use("/api/trpc", trpcBodyLimits);
  app.use("/api/oauth/callback", privateNoStore);
  app.use("/api/social/callback", privateNoStore);
  app.get("/api/health", (_req, res) => res.json({ status: "ok" }));
  registerReadinessRoute(app);
  app.get("/api/platform/config.js", (_req, res) => {
    res.set("Cache-Control", "no-store").type("application/javascript").send(publicPlatformScript());
  });
  registerPrivateMediaRoutes(app);
  registerTusRoutes(app);
  registerSocialOAuthRoutes(app);
  registerOAuthRoutes(app);
  startPrivateMediaDeletionWorker();
  // tRPC API
  app.use(
    "/api/trpc",
    createExpressMiddleware({
      router: appRouter,
      createContext,
    })
  );
  // development mode uses Vite, production mode uses static files
  if (process.env.NODE_ENV === "development") {
    await setupVite(app, server);
  } else {
    serveStatic(app);
  }

  const port = Number(process.env.PORT || "3000");
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Invalid PORT");
  server.on("error", error => { console.error("Server failed:", error.message); process.exit(1); });
  server.listen(port, "0.0.0.0", () => console.log(`Server listening on port ${port}`));
}

startServer().catch(error => { console.error(error); process.exit(1); });
