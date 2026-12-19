import { createHash } from "node:crypto";
import type { IncomingHttpHeaders } from "node:http";
import type { Request, RequestHandler } from "express";

/**
 * Browser-facing security policy: session-cookie `Secure` rule, HSTS, baseline headers and Content-Security-Policy.
 * Config-free on purpose (modes are passed in) so it can be unit-tested without a database or an .env file.
 */

// ── COOKIE_SECURE ────────────────────────────────────────────────────────────────────────────────────

/** `auto`: Secure exactly when the request came over HTTPS. `always` / `never`: forced by the operator. */
export type CookieSecureMode = "auto" | "always" | "never";

export function parseCookieSecure(raw: string | undefined): CookieSecureMode {
  const value = (raw ?? "").trim().toLowerCase();
  if (value === "" || value === "auto") return "auto";
  if (["true", "1", "yes", "on", "always"].includes(value)) return "always";
  if (["false", "0", "no", "off", "never"].includes(value)) return "never";
  throw new Error(`Invalid COOKIE_SECURE "${raw}". Use true, false or auto (default).`);
}

/**
 * True when the browser reached us over TLS: directly, or through a TLS-terminating proxy that says so with
 * X-Forwarded-Proto. Believing that header can only make things stricter (a Secure cookie, an HSTS header), so
 * a forged value is harmless: the worst a client can do is lock itself out over plain HTTP.
 */
export function requestIsHttps(req: Pick<Request, "secure" | "headers">): boolean {
  if (req.secure) return true;
  const forwarded = req.headers["x-forwarded-proto"];
  return typeof forwarded === "string" && forwarded.split(",")[0]?.trim().toLowerCase() === "https";
}

export function useSecureCookie(mode: CookieSecureMode, req: Pick<Request, "secure" | "headers">): boolean {
  return mode === "always" || (mode === "auto" && requestIsHttps(req));
}

/** HSTS follows the cookie rule: never promise HTTPS-only for a deployment the operator says is plain HTTP. */
export const shouldSendHsts = useSecureCookie;

// A year, without includeSubDomains/preload: this server must not decide for the clinic's other sub-domains.
export const HSTS_VALUE = "max-age=31536000";

// ── Content-Security-Policy ─────────────────────────────────────────────────────────────────────────

/** `enforce` blocks, `report-only` only logs violations in the browser console, `off` sends no CSP. */
export type CspMode = "enforce" | "report-only" | "off";

export function parseCspMode(raw: string | undefined): CspMode {
  const value = (raw ?? "").trim().toLowerCase();
  if (value === "" || value === "enforce") return "enforce";
  if (value === "report-only" || value === "report") return "report-only";
  if (["off", "false", "none", "disabled"].includes(value)) return "off";
  throw new Error(`Invalid CSP_MODE "${raw}". Use enforce (default), report-only or off.`);
}

/** CSP source expression for one inline script body, exactly as the browser hashes it. */
export function scriptHash(body: string): string {
  return `'sha256-${createHash("sha256").update(body, "utf8").digest("base64")}'`;
}

/** Hashes of every inline `<script>` (no `src`) in the built index.html, so script-src needs no 'unsafe-inline'. */
export function inlineScriptHashes(html: string): string[] {
  const hashes: string[] = [];
  const scripts = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
  for (let match = scripts.exec(html); match; match = scripts.exec(html)) {
    const attrs = match[1] ?? "";
    const body = match[2] ?? "";
    if (/\bsrc\s*=/i.test(attrs) || body.trim() === "") continue;
    const typeAttr = /\btype\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(attrs);
    const type = (typeAttr?.[1] ?? typeAttr?.[2] ?? typeAttr?.[3] ?? "").trim().toLowerCase();
    if (!["", "module", "text/javascript", "application/javascript"].includes(type)) continue; // data blocks do not run
    hashes.push(scriptHash(body));
  }
  return [...new Set(hashes)];
}

/**
 * Policy for the React app's HTML document (`index.html`). Derived from what the bundle really does:
 *  - scripts only from this origin plus the hashed theme bootstrap in index.html (no 'unsafe-inline' / eval);
 *  - styles allow 'unsafe-inline' for the React `style` props, the A4/print preview and letterhead backgrounds;
 *  - images: this origin, data: (letterhead logos, QR) and blob: (attachment image preview);
 *  - frames: this origin (the OHIF viewer under /ohif) and blob: (PDF attachment preview);
 *  - object-src allows blob: so the browser's PDF viewer plugin can render the blob: attachment preview (checked in
 *    Chromium against this exact policy);
 *  - connect-src 'self' covers the API; fonts are self-hosted (@fontsource) so no third-party origin is needed.
 * Never add `upgrade-insecure-requests`: it would break the plain-HTTP LAN deployment.
 */
export function buildAppCsp(scriptHashes: readonly string[]): string {
  return [
    "default-src 'self'",
    `script-src 'self' ${scriptHashes.join(" ")}`.trim(),
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    "connect-src 'self' blob:",
    "frame-src 'self' blob:",
    "worker-src 'self' blob:",
    "object-src 'self' blob:",
    "media-src 'self' blob: data:",
    "manifest-src 'self'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'self'",
  ].join("; ");
}

/**
 * Policy for the OHIF viewer pages and workers that Orthanc serves under /ohif. The viewer is a third-party bundle
 * inside the (floating-tag) Orthanc image, so its script rules are deliberately tolerant: the value is in what it
 * forbids, which is talking to or loading from any other origin (patient data cannot be sent elsewhere), plugins,
 * <base> hijacking and embedding by other sites. 'wasm-unsafe-eval' / 'unsafe-eval' cover the WebAssembly image
 * codecs (JPEG 2000, JPEG-LS), `blob:` covers its web workers.
 */
export const VIEWER_CSP = [
  "default-src 'self' data: blob:",
  "script-src 'self' 'unsafe-inline' 'unsafe-eval' 'wasm-unsafe-eval' blob:",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self' data: blob:",
  "worker-src 'self' blob:",
  "media-src 'self' data: blob:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'self'",
].join("; ");

/** Header name and value for a policy, or null when CSP is switched off. */
export function cspHeader(mode: CspMode, policy: string): [name: string, value: string] | null {
  if (mode === "off") return null;
  return [mode === "enforce" ? "Content-Security-Policy" : "Content-Security-Policy-Report-Only", policy];
}

// ── Headers on every response ────────────────────────────────────────────────────────────────────────

const VIEWER_PREFIX = "/ohif";

export function isViewerPath(pathname: string): boolean {
  return pathname === VIEWER_PREFIX || pathname.startsWith(`${VIEWER_PREFIX}/`);
}

export interface SecurityHeaderOptions {
  cookieSecure: CookieSecureMode;
  csp: CspMode;
}

/**
 * Baseline headers for every response (API, static files, proxied viewer traffic):
 *  - X-Content-Type-Options: nosniff, so an upload can never be reinterpreted as script or HTML;
 *  - Referrer-Policy: no-referrer, so report URLs/QR tokens and study UIDs never leave in a Referer header;
 *  - X-Frame-Options: SAMEORIGIN (plus CSP frame-ancestors 'self'): our own page may frame the viewer, nobody else
 *    may frame us;
 *  - Permissions-Policy: nothing here needs camera, microphone, location, payments or USB (fullscreen and
 *    clipboard stay untouched because OHIF's frame asks for them);
 *  - Strict-Transport-Security only for HTTPS deployments (see shouldSendHsts).
 * The viewer pages additionally get VIEWER_CSP; the app's own CSP is added where index.html is served.
 */
export function securityHeaders(options: SecurityHeaderOptions): RequestHandler {
  const viewerCsp = cspHeader(options.csp, VIEWER_CSP);
  return (req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("X-Frame-Options", "SAMEORIGIN");
    res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=(), payment=(), usb=()");
    if (shouldSendHsts(options.cookieSecure, req)) res.setHeader("Strict-Transport-Security", HSTS_VALUE);
    if (viewerCsp && isViewerPath(req.path)) res.setHeader(viewerCsp[0], viewerCsp[1]);
    next();
  };
}

/** Headers Orthanc may send that must never override ours or advertise the PACS software. */
const UPSTREAM_HEADERS_TO_DROP = [
  "x-powered-by",
  "server",
  "x-frame-options",
  "x-content-type-options",
  "referrer-policy",
  "permissions-policy",
  "strict-transport-security",
  "content-security-policy",
  "content-security-policy-report-only",
];

/**
 * Applied to Orthanc's response headers inside the proxy: the proxy copies upstream headers over the ones set by
 * `securityHeaders`, so anything we assert has to be removed from the upstream set first. Orthanc's own CSP is
 * dropped for /ohif (VIEWER_CSP replaces it) and kept for the data endpoints, which have none worth overriding.
 */
export function hardenUpstreamHeaders(headers: IncomingHttpHeaders, pathname: string): void {
  for (const name of UPSTREAM_HEADERS_TO_DROP) {
    if (name.startsWith("content-security-policy") && !isViewerPath(pathname)) continue;
    delete headers[name];
  }
}
