import type { RequestHandler } from "express";

/**
 * Optional defense in depth for deployments that know every app origin.
 * Set TRPC_TRUSTED_ORIGINS to a comma-separated list of exact HTTPS origins,
 * including the HTTPS Preview origin if the same deployment serves Preview.
 * Leave unset if Preview's origin is not known: the JSON-only rule and denied
 * CORS preflights still prevent browser-simple cross-site form submissions.
 * Never derive trust from Host, X-Forwarded-Host, req.secure, or Origin itself.
 */
export function parseTrustedOrigins(value: string | undefined): ReadonlySet<string> {
  const origins = new Set<string>();
  if (!value?.trim()) return origins;
  for (const part of value.split(",")) {
    const raw = part.trim();
    let url: URL;
    try {
      url = new URL(raw);
    } catch {
      throw new Error("TRPC_TRUSTED_ORIGINS must contain exact HTTPS origins");
    }
    if (
      url.protocol !== "https:" || !url.hostname || url.username || url.password ||
      url.pathname !== "/" || url.search || url.hash || raw.includes("*")
    ) {
      throw new Error("TRPC_TRUSTED_ORIGINS must contain exact HTTPS origins");
    }
    origins.add(url.origin);
  }
  return origins;
}

export const privateNoStore: RequestHandler = (_req, res, next) => {
  res.setHeader("Cache-Control", "private, no-store");
  next();
};

/** Mount before all body parsers and the tRPC adapter, on /api/trpc. */
export function trpcRequestSecurity(trustedOrigins: ReadonlySet<string>): RequestHandler {
  return (req, res, next) => {
    // A batch may mix public and authenticated procedures. Do not cache any of it.
    res.setHeader("Cache-Control", "private, no-store");

    // This app has no cross-origin tRPC clients. Do not authorize preflights,
    // including for otherwise trusted origins; those origins are for checking
    // same-origin requests, not a credentialed CORS allowlist.
    if (req.method === "OPTIONS") {
      res.status(403).json({ error: "Cross-origin preflight is not allowed" });
      return;
    }

    if (req.method !== "GET" && req.method !== "HEAD" && req.method !== "POST") {
      res.setHeader("Allow", "GET, HEAD, POST");
      res.status(405).json({ error: "Method not allowed" });
      return;
    }

    if (req.method === "POST") {
      // application/json is not CORS-safelisted. A cross-origin HTML form
      // cannot submit it; browser fetch needs a preflight, which is denied.
      const contentType = req.headers["content-type"]?.split(";", 1)[0]?.trim().toLowerCase();
      if (contentType !== "application/json") {
        res.status(415).json({ error: "tRPC POST requests require application/json" });
        return;
      }
      if (trustedOrigins.size > 0 && !trustedOrigins.has(req.headers.origin ?? "")) {
        res.status(403).json({ error: "Untrusted request origin" });
        return;
      }
    }
    next();
  };
}
