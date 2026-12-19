import type { RequestHandler } from "express";
import { createProxyMiddleware } from "http-proxy-middleware";
import type { ServerResponse } from "node:http";
import { AUTH_COOKIE, requireRole } from "./auth.js";
import { config } from "./config.js";
import { HttpError } from "./errors.js";
import { checkProxyRequest } from "./services/proxyPolicy.js";
import { formatError } from "./services/safeLog.js";
import { hardenUpstreamHeaders } from "./services/securityHeaders.js";

/** URL prefixes served by Orthanc (OHIF viewer + DICOMweb + WADO) through this server. */
export const ORTHANC_PROXY_PREFIXES = ["/ohif", "/dicom-web", "/wado"] as const;

function isProxied(pathname: string): boolean {
  return ORTHANC_PROXY_PREFIXES.some((p) => pathname === p || pathname.startsWith(`${p}/`));
}

/** Removes our session cookie from the Cookie header before it is forwarded to Orthanc. */
function stripSessionCookie(header: string): string {
  return header
    .split(";")
    .map((c) => c.trim())
    .filter((c) => c !== "" && !c.startsWith(`${AUTH_COOKIE}=`))
    .join("; ");
}

/**
 * Forwards the viewer traffic to Orthanc so the whole app is reachable on a single origin
 * (e.g. through one Cloudflare tunnel).
 *
 * Every request must carry a valid login cookie (STAFF, DOCTOR or ADMIN): the OHIF page, its web workers
 * and its DICOMweb/WADO fetches are same-origin, so the browser attaches the cookie automatically.
 * Requires `cookie-parser` before it, and must be mounted BEFORE any body parser (the request body must
 * stay an unread stream for the proxy to forward).
 */
export function orthancProxy(): RequestHandler {
  const authorize = requireRole("STAFF", "DOCTOR", "ADMIN");

  const proxy = createProxyMiddleware({
    target: config.orthancUrl,
    changeOrigin: true,
    // Idle limit towards Orthanc: a hung PACS ends the request with a 502 instead of holding the browser's
    // connection (and ours) open forever. Large studies keep streaming because bytes keep flowing.
    proxyTimeout: Math.min(config.orthancTransferTimeoutMs, 120_000),
    on: {
      // Orthanc doesn't need our session token; don't leak it upstream.
      proxyReq: (proxyReq, req) => {
        const cookie = req.headers.cookie;
        if (cookie === undefined) return;
        const rest = stripSessionCookie(cookie);
        if (rest === "") proxyReq.removeHeader("cookie");
        else proxyReq.setHeader("cookie", rest);
      },
      proxyRes: (proxyRes, req) => {
        // The proxy copies Orthanc's headers over ours: drop the ones we own (CSP for /ohif, nosniff, framing,
        // referrer, HSTS) plus `Server`/`X-Powered-By`, which would reveal the PACS software.
        hardenUpstreamHeaders(proxyRes.headers, new URL(req.url ?? "/", "http://placeholder").pathname);
        // Keep redirects on our origin instead of leaking http://localhost:8042.
        const location = proxyRes.headers["location"];
        if (typeof location === "string" && location.startsWith(config.orthancUrl)) {
          proxyRes.headers["location"] = location.slice(config.orthancUrl.length) || "/";
        }
        // Medical imaging must not be stored by shared/intermediate caches.
        proxyRes.headers["cache-control"] ??= "private, no-cache";
      },
      error: (err, _req, res) => {
        console.error(`[proxy] Orthanc request failed: ${formatError(err)}`);
        if (typeof (res as ServerResponse).writeHead !== "function") return; // raw socket (WebSocket upgrade)
        const out = res as ServerResponse;
        if (out.destroyed || out.writableEnded) return; // the browser already left
        if (out.headersSent) {
          out.destroy(); // truncated body: cut the connection so the browser sees a failed load, not a short one
          return;
        }
        out.writeHead(502, { "Content-Type": "application/json" });
        out.end(JSON.stringify({ error: "Imaging server (Orthanc) is unreachable or not responding." }));
      },
    },
  });

  return (req, res, next) => {
    // Matched on the full path (not via app.use(prefix), which would strip it before proxying).
    if (!isProxied(req.path)) {
      next();
      return;
    }
    // `authorize` rejects with an HttpError (401/403); hand that to the error handler.
    Promise.resolve(
      authorize(req, res, (err?: unknown) => {
        if (err) {
          next(err);
          return;
        }
        // Signed in with an allowed role: now confine WHAT may be asked of Orthanc (services/proxyPolicy.ts).
        const verdict = checkProxyRequest(req.method, req.url, req.user?.role ?? "");
        if (!verdict.ok) {
          if (verdict.allow) res.setHeader("Allow", verdict.allow);
          next(new HttpError(verdict.status, verdict.message));
          return;
        }
        Promise.resolve(proxy(req, res, next)).catch(next);
      }),
    ).catch(next);
  };
}
