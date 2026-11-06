import express, { type Express, type Request, type Response, type NextFunction } from "express";
import fs from "fs";
import { type Server } from "http";
import { nanoid } from "nanoid";
import path from "path";
import { createServer as createViteServer } from "vite";
import viteConfig from "../../vite.config";
import { loadSeoPage, renderSeoHtml, robotsText, sitemapXml, type SeoPage } from "../seo";

function registerSeoDocuments(app: Express) {
  app.get("/robots.txt", (_req, res) => {
    res.set("Cache-Control", "no-store").type("text/plain").send(robotsText(process.env.PUBLIC_SITE_URL));
  });
  app.get("/sitemap.xml", async (_req, res) => {
    try {
      const xml = await sitemapXml(process.env.PUBLIC_SITE_URL);
      if (!xml) {
        res.set({ "Cache-Control": "no-store", "X-Robots-Tag": "noindex" }).status(404).type("text/plain").send("Sitemap unavailable until a public HTTPS origin is configured.\n");
        return;
      }
      res.set("Cache-Control", "no-store").type("application/xml").send(xml);
    } catch (error) {
      console.error("[SEO] Could not generate sitemap:", error);
      res.set({ "Cache-Control": "no-store", "Retry-After": "60", "X-Robots-Tag": "noindex" }).status(503).type("text/plain").send("Sitemap temporarily unavailable.\n");
    }
  });
  // Avoid serving the raw shell as a second, unoptimized public URL.
  app.get("/index.html", (_req, res) => res.redirect(301, "/"));
}

const unavailablePage: SeoPage = {
  status: 404,
  path: "",
  title: "Temporarily unavailable | WorkRival",
  description: "WorkRival is temporarily unable to load public content.",
  type: "website",
  body: '<main><h1>Temporarily unavailable</h1><p>Public content could not be loaded. Please try again later.</p><p><a href="/">Back to WorkRival</a></p></main>',
};

async function sendPage(req: Request, res: Response, next: NextFunction, template: () => Promise<string>) {
  let html: string;
  try {
    html = await template();
  } catch (error) {
    next(error);
    return;
  }
  try {
    const page = await loadSeoPage(req.path);
    res.status(page.status).set({ "Content-Type": "text/html", "Cache-Control": "no-store", ...(page.noindex ? { "X-Robots-Tag": "noindex, nofollow" } : {}) }).send(renderSeoHtml(html, page, process.env.PUBLIC_SITE_URL));
  } catch (error) {
    console.error("[SEO] Could not load or render public page:", error);
    try {
      res.status(503).set({ "Content-Type": "text/html", "Cache-Control": "no-store", "Retry-After": "60" }).send(renderSeoHtml(html, unavailablePage));
    } catch (renderError) {
      next(renderError);
    }
  }
}

export async function setupVite(app: Express, server: Server) {
  const serverOptions = {
    middlewareMode: true,
    hmr: { server },
    allowedHosts: true as const,
  };

  const vite = await createViteServer({
    ...viteConfig,
    configFile: false,
    server: serverOptions,
    appType: "custom",
  });

  registerSeoDocuments(app);
  app.use(vite.middlewares);
  app.get("*", (req, res, next) => {
    void sendPage(req, res, next, async () => {
      try {
        const clientTemplate = path.resolve(import.meta.dirname, "../..", "client", "index.html");
        // Always reload the shell in development so Vite hot updates keep working.
        let template = await fs.promises.readFile(clientTemplate, "utf-8");
        template = template.replace(`src="/src/main.tsx"`, `src="/src/main.tsx?v=${nanoid()}"`);
        return await vite.transformIndexHtml(req.originalUrl, template);
      } catch (error) {
        vite.ssrFixStacktrace(error as Error);
        throw error;
      }
    });
  });
}

export function serveStatic(app: Express) {
  const distPath = process.env.NODE_ENV === "development"
    ? path.resolve(import.meta.dirname, "../..", "dist", "public")
    : path.resolve(import.meta.dirname, "public");
  if (!fs.existsSync(distPath)) {
    console.error(`Could not find the build directory: ${distPath}, make sure to build the client first`);
  }

  registerSeoDocuments(app);
  // Disable the static middleware's automatic index response so / is rendered with live content.
  app.use(express.static(distPath, { index: false }));
  app.get("*", (req, res, next) => {
    void sendPage(req, res, next, () => fs.promises.readFile(path.resolve(distPath, "index.html"), "utf-8"));
  });
}
