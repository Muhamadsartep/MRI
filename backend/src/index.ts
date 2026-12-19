import compression from "compression";
import cookieParser from "cookie-parser";
import cors from "cors";
import express from "express";
import { existsSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { requireRole } from "./auth.js";
import { config } from "./config.js";
import { prisma } from "./db.js";
import { newReportToken } from "./domain.js";
import { errorHandler, notFoundHandler } from "./errors.js";
import { orthancProxy, ORTHANC_PROXY_PREFIXES } from "./proxy.js";
import { accountingRouter } from "./routes/accounting.js";
import { adminRouter } from "./routes/admin.js";
import { auditRouter } from "./routes/audit.js";
import { authRouter } from "./routes/auth.js";
import { brandingRouter } from "./routes/branding.js";
import { caseAttachmentsRouter } from "./routes/caseAttachments.js";
import { casesRouter } from "./routes/cases.js";
import { dicomRouter } from "./routes/dicom.js";
import { doctorsRouter } from "./routes/doctors.js";
import { examCatalogRouter } from "./routes/examCatalog.js";
import { healthRouter } from "./routes/health.js";
import { publicRouter } from "./routes/public.js";
import { signaturesRouter } from "./routes/signatures.js";
import { templatesRouter } from "./routes/templates.js";
import { usersRouter } from "./routes/users.js";
import { attachmentsDir } from "./services/caseAttachments.js";
import { createShutdown, installProcessHandlers } from "./services/lifecycle.js";
import { startNasBackupScheduler, stopNasBackupScheduler } from "./services/nasBackup.js";
import { formatError, passwordFromUrl, registerSecrets } from "./services/safeLog.js";
import { buildAppCsp, cspHeader, inlineScriptHashes, securityHeaders } from "./services/securityHeaders.js";
import {
  ATTACHMENT_TMP_PATTERN, startTempCleanup, stopTempCleanup, UPLOAD_ZIP_PATTERN, uploadDir,
} from "./services/tempFiles.js";

// Anything that reaches the log is scrubbed of these values.
registerSecrets([config.jwtSecret, config.orthancWebhookSecret, passwordFromUrl(config.databaseUrl)]);

const app = express();

// Do not advertise the framework (Express would otherwise send `X-Powered-By: Express`).
app.disable("x-powered-by");

// Which proxies may tell us the client address (X-Forwarded-For / -Proto). Default false = direct LAN: req.ip is the
// socket address and a forged header changes nothing. Set TRUST_PROXY=1 behind Nginx or a Cloudflare Tunnel so req.ip,
// the login throttle and the audit-log IP see the real client (see .env.example and services/trustProxy.ts).
app.set("trust proxy", config.trustProxy);
if (config.trustProxy === true) {
  console.warn(
    "[security] TRUST_PROXY=true trusts every X-Forwarded-For hop, so clients can forge their address. " +
      "Prefer TRUST_PROXY=1 (or the proxy's IP) unless this server is reachable ONLY through your proxy.",
  );
}
if (config.trustProxy === false) {
  // One-time hint for the common misconfiguration: running behind a proxy without telling the server.
  let warned = false;
  app.use((req, _res, next) => {
    if (!warned && req.headers["x-forwarded-for"] !== undefined) {
      warned = true;
      console.warn(
        "[security] X-Forwarded-For received while TRUST_PROXY is off: every client looks like the proxy's address " +
          "(shared login/rate-limit budgets, proxy IP in the audit log). Behind Nginx/Cloudflare Tunnel set TRUST_PROXY=1.",
      );
    }
    next();
  });
}

// Baseline security headers on EVERY response, including the proxied viewer traffic and error replies: nosniff,
// Referrer-Policy: no-referrer, X-Frame-Options: SAMEORIGIN, Permissions-Policy, HSTS (HTTPS deployments only) and the
// viewer CSP for /ohif. See services/securityHeaders.ts.
app.use(securityHeaders({ cookieSecure: config.cookieSecure, csp: config.cspMode }));

// gzip text responses over 1 KB (JS bundles, JSON, DICOMweb metadata, proxied OHIF assets). Mounted before the
// proxy and static files so they are covered; already-compressed or binary payloads (pixel data, ZIPs,
// images) are skipped by the default content-type filter, and responses Orthanc already encoded are left alone.
app.use(compression({ threshold: 1024 }));

// The proxy checks the login cookie, so cookies are parsed first (cookie-parser never reads the body).
app.use(cookieParser());

// Viewer traffic (login required) goes straight to Orthanc. This must stay BEFORE every body parser below.
app.use(orthancProxy());

// Exact-origin allow-list (never `*`; see services/corsOrigins.ts). The viewer proxy above is same-origin only and
// never receives CORS headers.
// Requests from any other origin get no CORS headers at all (not even Allow-Credentials), so browsers block them.
const corsForAllowedOrigins = cors({ origin: config.corsOrigins, credentials: true });
app.use((req, res, next) => {
  res.vary("Origin");
  const origin = req.headers.origin;
  if (origin === undefined || config.corsOrigins.includes(origin)) corsForAllowedOrigins(req, res, next);
  else next();
});

// Has its own (2 MB) JSON parser for base64 logos, so it is mounted before the default one.
app.use("/api/branding", brandingRouter);

app.use(express.json());

// Public: the login screen needs the health probe.
app.use(healthRouter);

app.use("/api/auth", authRouter);
// Unauthenticated, read-only: QR report verification (token-guarded).
app.use("/api/public", publicRouter);
// Role checks live next to each route (cases) or are applied per router (below).
app.use("/api/cases/:id/attachments", caseAttachmentsRouter);
app.use("/api/cases", casesRouter);
app.use("/api/doctors", doctorsRouter);
app.use("/api/exam-catalog", examCatalogRouter);
// Public but authenticated by the shared X-Webhook-Secret header (called by the Orthanc Lua script).
app.use("/api/dicom", dicomRouter);
app.use("/api/report-templates", requireRole("DOCTOR", "ADMIN"), templatesRouter);
// Each accounting route sets its own role (payouts: ADMIN; summary: STAFF + ADMIN).
app.use("/api/accounting", accountingRouter);
app.use("/api/admin", requireRole("ADMIN"), adminRouter);
// `POST|DELETE /api/users/:id/signature` are open to a DOCTOR (own profile) and ADMIN, so they are mounted first;
// everything else under /api/users stays ADMIN-only.
app.use("/api/users", signaturesRouter);
app.use("/api/users", requireRole("ADMIN"), usersRouter);
app.use("/api/audit-logs", requireRole("ADMIN"), auditRouter);

// ── Built frontend (single-origin deployment) ─────────────────────────────────────────────────────
const distDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../frontend/dist");
const indexHtml = path.join(distDir, "index.html");

if (existsSync(indexHtml)) {
  // The app's CSP is bound to the built index.html: its inline theme script is allowed by hash, not by `unsafe-inline`.
  const appCsp = cspHeader(config.cspMode, buildAppCsp(inlineScriptHashes(readFileSync(indexHtml, "utf8"))));
  app.use(
    express.static(distDir, {
      index: false,
      setHeaders: (res, filePath) => {
        if (appCsp && filePath === indexHtml) res.setHeader(appCsp[0], appCsp[1]);
        // Vite fingerprints everything under /assets, so it can be cached forever; the rest must revalidate.
        const hashed = filePath.includes(`${path.sep}assets${path.sep}`);
        res.setHeader("Cache-Control", hashed ? "public, max-age=31536000, immutable" : "no-cache");
      },
    }),
  );

  const nonSpaPrefixes = ["/api", "/health", ...ORTHANC_PROXY_PREFIXES];
  // SPA fallback: client-side routes (/login, /doctor, …) get index.html on a hard refresh.
  app.use((req, res, next) => {
    if (req.method !== "GET" && req.method !== "HEAD") return next();
    if (nonSpaPrefixes.some((p) => req.path === p || req.path.startsWith(`${p}/`))) return next();
    if (path.extname(req.path) !== "") return next(); // a missing asset should 404, not return HTML
    res.setHeader("Cache-Control", "no-cache");
    if (appCsp) res.setHeader(appCsp[0], appCsp[1]);
    if (req.path.startsWith("/report/")) {
      // QR verification links: keep them out of search engines (Referrer-Policy: no-referrer is global).
      res.setHeader("X-Robots-Tag", "noindex, nofollow");
    }
    res.sendFile(indexHtml, (err) => (err ? next(err) : undefined));
  });
} else {
  const hint = `${distDir} not found: run "npm run build" in /frontend to serve the UI from this port.`;
  if (config.isProduction) console.error(`[server] ${hint} The API works, but every page request will 404.`);
  else console.warn(`[server] ${hint}`);
}

app.use(notFoundHandler);
app.use(errorHandler);

/** Safety net behind the migration backfill: any case without a QR token (e.g. created by an older build) gets one. */
async function ensureReportTokens(): Promise<void> {
  const missing = await prisma.case.findMany({ where: { reportToken: null }, select: { id: true } });
  for (const { id } of missing) {
    await prisma.case.update({ where: { id }, data: { reportToken: newReportToken() } });
  }
  if (missing.length > 0) console.log(`[startup] generated report tokens for ${missing.length} case(s).`);
}
ensureReportTokens().catch((err: unknown) => {
  console.error(`[startup] could not backfill report tokens: ${formatError(err)}`);
});

const server = createServer(app);

// Connection limits. Node's 5 s keep-alive is shorter than most reverse proxies / Cloudflare tunnels keep idle
// connections, which causes sporadic 502s on reused sockets; stay above them. `requestTimeout` bounds how long a
// client may take to send one whole request (Node's 5-minute default would cut a 500 MB ZIP on a slow link).
server.keepAliveTimeout = 65_000;
server.headersTimeout = 66_000;
server.requestTimeout = 30 * 60_000;

const shutdown = createShutdown({
  server,
  stopTasks: [
    { name: "temp-file sweep", run: stopTempCleanup },
    { name: "NAS backup scheduler", run: stopNasBackupScheduler },
  ],
  afterClose: [{ name: "database disconnect", run: () => prisma.$disconnect() }],
});
installProcessHandlers(shutdown);

// A failed listen (EADDRINUSE, EACCES) must end the process: a half-started server with live timers and a database
// pool is a zombie that a supervisor cannot detect. (Express 5 also hands the error to the listen callback.)
server.once("error", (err: NodeJS.ErrnoException) => {
  console.error(`[server] cannot listen on port ${config.port}: ${formatError(err)}`);
  void shutdown("listen failed", 1);
});

server.listen(config.port, () => {
  console.log(`Server listening on http://localhost:${config.port}`);
  startNasBackupScheduler();
  // Crash/restart safety: remove ZIP and attachment staging files abandoned for more than two hours.
  startTempCleanup([
    { dir: uploadDir, pattern: UPLOAD_ZIP_PATTERN },
    { dir: attachmentsDir, pattern: ATTACHMENT_TMP_PATTERN },
  ]);
});
