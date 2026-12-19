// HTTP security headers, CSP, HSTS/cookie policy parsing and CORS lockdown. DB-free: loads the compiled modules and
// starts the built server (dist/index.js) against an unreachable database, with isolated env vars and no real .env.
//   npm run build; node --test tests/securityHeaders.unit.test.mjs
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer as createNetServer } from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { normalizeOrigin, resolveCorsOrigins } from "../dist/services/corsOrigins.js";
import {
  buildAppCsp, hardenUpstreamHeaders, inlineScriptHashes, parseCookieSecure, parseCspMode, requestIsHttps,
  scriptHash, useSecureCookie, VIEWER_CSP,
} from "../dist/services/securityHeaders.js";

const frontendIndex = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../frontend/dist/index.html");
const haveFrontend = existsSync(frontendIndex);

const req = (secure, forwardedProto) => ({
  secure, headers: forwardedProto === undefined ? {} : { "x-forwarded-proto": forwardedProto },
});
const directive = (csp, name) => csp.split(";").map((d) => d.trim()).find((d) => d.startsWith(`${name} `) || d === name);

// ── pure policy ─────────────────────────────────────────────────────────────────────────────────────

test("COOKIE_SECURE / CSP_MODE parsing: safe defaults, loud failures", () => {
  for (const auto of [undefined, "", " ", "auto", "AUTO"]) assert.equal(parseCookieSecure(auto), "auto");
  for (const yes of ["true", "TRUE", "1", "yes", "on"]) assert.equal(parseCookieSecure(yes), "always");
  for (const no of ["false", "0", "no", "off"]) assert.equal(parseCookieSecure(no), "never");
  assert.throws(() => parseCookieSecure("maybe"), /COOKIE_SECURE/);
  assert.equal(parseCspMode(undefined), "enforce");
  assert.equal(parseCspMode("Report-Only"), "report-only");
  assert.equal(parseCspMode("off"), "off");
  assert.throws(() => parseCspMode("lax"), /CSP_MODE/);
});

test("Secure cookie / HSTS rule: auto follows HTTPS, always and never override it", () => {
  assert.equal(requestIsHttps(req(false)), false);
  assert.equal(requestIsHttps(req(true)), true);
  assert.equal(requestIsHttps(req(false, "https")), true);
  assert.equal(requestIsHttps(req(false, "HTTPS, http")), true);
  assert.equal(requestIsHttps(req(false, "http, https")), false); // only the client-facing hop counts
  assert.equal(requestIsHttps(req(false, "wss")), false);
  assert.equal(useSecureCookie("auto", req(false)), false, "plain-HTTP LAN login must keep working");
  assert.equal(useSecureCookie("auto", req(false, "https")), true);
  assert.equal(useSecureCookie("always", req(false)), true);
  assert.equal(useSecureCookie("never", req(true)), false);
  assert.equal(useSecureCookie("never", req(false, "https")), false);
});

test("inline script hashes: only executable inline scripts, hashed exactly as the browser does", () => {
  const inline = "\n  (function(){ document.documentElement.className = 'x'; })();\n";
  const html = `<html><head>
    <script>${inline}</script>
    <script type="module" crossorigin src="/assets/index.js"></script>
    <script type="application/json" id="data">{"a":1}</script>
    <script type="module">import "/x.js";</script>
    <script></script>
  </head></html>`;
  const hashes = inlineScriptHashes(html);
  const expected = `'sha256-${createHash("sha256").update(inline, "utf8").digest("base64")}'`;
  assert.equal(scriptHash(inline), expected);
  assert.deepEqual(hashes, [expected, scriptHash('import "/x.js";')]);
});

test("app CSP: strict scripts, no wildcard / plaintext hosts, everything the bundle needs is allowed", () => {
  const csp = buildAppCsp([scriptHash("a()")]);
  const script = directive(csp, "script-src");
  assert.match(script, /^script-src 'self' 'sha256-[A-Za-z0-9+/=]+'$/);
  assert.doesNotMatch(csp, /unsafe-eval/);
  assert.doesNotMatch(script, /unsafe-inline/);
  assert.doesNotMatch(csp, /(^|[ ;])\*([ ;]|$)/, "no wildcard source");
  assert.doesNotMatch(csp, /https?:/, "no third-party origin");
  assert.doesNotMatch(csp, /upgrade-insecure-requests/, "would break plain-HTTP LAN deployments");
  assert.match(directive(csp, "img-src"), /'self' data: blob:/); // letterhead/QR data URLs, attachment previews
  assert.match(directive(csp, "frame-src"), /'self' blob:/); // OHIF iframe, blob: PDF preview
  assert.match(directive(csp, "object-src"), /blob:/); // Chrome renders blob: PDFs through its plugin
  assert.match(directive(csp, "style-src"), /'unsafe-inline'/); // React style props, print preview
  assert.match(directive(csp, "font-src"), /'self'/);
  assert.equal(directive(csp, "frame-ancestors"), "frame-ancestors 'self'");
  assert.equal(directive(csp, "base-uri"), "base-uri 'self'");
  assert.equal(directive(csp, "form-action"), "form-action 'self'");
});

test("viewer CSP: workers, wasm codecs and blob/data images work; no outside origin, no plugins, no foreign framing", () => {
  assert.match(directive(VIEWER_CSP, "worker-src"), /'self' blob:/);
  assert.match(directive(VIEWER_CSP, "script-src"), /'wasm-unsafe-eval'/);
  assert.match(directive(VIEWER_CSP, "img-src"), /data: blob:/);
  assert.match(directive(VIEWER_CSP, "connect-src"), /'self' data: blob:/);
  assert.equal(directive(VIEWER_CSP, "object-src"), "object-src 'none'");
  assert.equal(directive(VIEWER_CSP, "frame-ancestors"), "frame-ancestors 'self'");
  assert.doesNotMatch(VIEWER_CSP, /https?:|(^|[ ;])\*([ ;]|$)/, "the viewer may not talk to any other origin");
});

test("hardenUpstreamHeaders: Orthanc cannot override our headers or advertise itself; its CSP only matters for /ohif", () => {
  const upstream = () => ({
    server: "Orthanc Server", "x-powered-by": "Orthanc", "x-frame-options": "ALLOWALL", "x-content-type-options": "sniff",
    "referrer-policy": "unsafe-url", "strict-transport-security": "max-age=0", "content-security-policy": "default-src *",
    "content-type": "text/html", etag: '"1"',
  });
  const viewer = upstream();
  hardenUpstreamHeaders(viewer, "/ohif/viewer");
  assert.deepEqual(viewer, { "content-type": "text/html", etag: '"1"' });
  const data = upstream();
  hardenUpstreamHeaders(data, "/dicom-web/studies");
  assert.equal(data["content-security-policy"], "default-src *", "data endpoints are left as Orthanc sends them");
  for (const gone of ["server", "x-powered-by", "x-frame-options", "x-content-type-options", "referrer-policy", "strict-transport-security"]) {
    assert.equal(gone in data, false, gone);
  }
});

test("CORS origins: exact origins only, never a wildcard, nothing implicit in production", () => {
  assert.equal(normalizeOrigin("https://RIS.example.com/", "X"), "https://ris.example.com");
  assert.equal(normalizeOrigin(" http://10.0.0.5:8080 ", "X"), "http://10.0.0.5:8080");
  for (const bad of ["*", "https://*.example.com", "null", "ris.example.com", "ftp://x.example", "https://x.example/app", "https://u:p@x.example", "https://x.example?a=1"]) {
    assert.throws(() => normalizeOrigin(bad, "CORS_ORIGIN"), /CORS_ORIGIN/, bad);
  }
  assert.deepEqual(resolveCorsOrigins(undefined, undefined, false).origins, ["http://localhost:5173"]);
  assert.deepEqual(resolveCorsOrigins("https://a.example", "https://b.example/, https://a.example", false).origins,
    ["http://localhost:5173", "https://a.example", "https://b.example"]);
  assert.deepEqual(resolveCorsOrigins(undefined, undefined, true).origins, [], "single-origin production allows no cross-origin caller");
  assert.deepEqual(resolveCorsOrigins("https://a.example", undefined, true).origins, ["https://a.example"]);
  assert.deepEqual(resolveCorsOrigins("http://localhost:5173", undefined, true).localOrigins, ["http://localhost:5173"]);
  assert.throws(() => resolveCorsOrigins("https://ok.example", "*", true), /EXTRA_CORS_ORIGINS/);
});

// ── the real server ─────────────────────────────────────────────────────────────────────────────────

async function freePort() {
  const probe = createNetServer();
  await new Promise((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const { port } = probe.address();
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

test("built server: headers on every kind of response, CSP bound to the real index.html, CORS lockdown", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "ris-sec-headers-"));
  const baseEnv = {
    ...process.env,
    DOTENV_CONFIG_PATH: path.join(root, "unused.env"),
    DATABASE_URL: `postgresql://nobody:${randomBytes(6).toString("hex")}@127.0.0.1:${await freePort()}/none?schema=public`,
    ORTHANC_URL: `http://127.0.0.1:${await freePort()}`,
    JWT_SECRET: randomBytes(32).toString("hex"),
    ORTHANC_WEBHOOK_SECRET: randomBytes(24).toString("hex"),
    DATA_DIR: path.join(root, "data"),
    NAS_BACKUP_DIR: "",
    TMPDIR: root, TMP: root, TEMP: root,
  };
  for (const name of ["TRUST_PROXY", "COOKIE_SECURE", "CSP_MODE", "CORS_ORIGIN", "EXTRA_CORS_ORIGINS", "NODE_ENV"]) delete baseEnv[name];

  const children = [];
  const start = async (extraEnv) => {
    const port = await freePort();
    const child = spawn(process.execPath, ["dist/index.js"], {
      env: { ...baseEnv, ...extraEnv, PORT: String(port) }, stdio: ["ignore", "ignore", "ignore"],
    });
    children.push(child);
    const base = `http://127.0.0.1:${port}`;
    for (let i = 0; ; i++) {
      if (i > 150) throw new Error("backend did not start");
      if (child.exitCode !== null) throw new Error(`backend exited with ${child.exitCode}`);
      try { await fetch(`${base}/health`); break; } catch { await wait(100); }
    }
    return base;
  };
  const exitCodeOf = (extraEnv) => new Promise((resolve) => {
    const child = spawn(process.execPath, ["dist/index.js"], {
      env: { ...baseEnv, ...extraEnv, PORT: String(0) }, stdio: ["ignore", "ignore", "ignore"],
    });
    const timer = setTimeout(() => { child.kill(); resolve("still running"); }, 6000);
    child.once("exit", (code) => { clearTimeout(timer); resolve(code); });
  });
  t.after(async () => {
    for (const child of children) {
      if (child.exitCode === null) await new Promise((resolve) => { child.once("exit", resolve); child.kill(); });
    }
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  });

  const prod = await start({ NODE_ENV: "production", CORS_ORIGIN: "https://ris.example.com" });
  const get = (base, p, headers = {}, method = "GET") => fetch(`${base}${p}`, { method, headers, redirect: "manual" });

  await t.test("baseline headers are present and X-Powered-By is absent on API, 401, 404, health, assets and SPA routes", async () => {
    const paths = ["/api/auth/me", "/api/nope", "/health", "/ohif/viewer", "/dicom-web/studies", "/wado"];
    if (haveFrontend) paths.push("/", "/login", "/doctor", "/report/abc", "/index.html");
    for (const p of paths) {
      const res = await get(prod, p);
      await res.arrayBuffer();
      assert.equal(res.headers.get("x-powered-by"), null, `${p}: X-Powered-By`);
      assert.equal(res.headers.get("x-content-type-options"), "nosniff", `${p}: nosniff`);
      assert.equal(res.headers.get("referrer-policy"), "no-referrer", `${p}: Referrer-Policy`);
      assert.equal(res.headers.get("x-frame-options"), "SAMEORIGIN", `${p}: X-Frame-Options`);
      assert.match(res.headers.get("permissions-policy"), /camera=\(\)/, `${p}: Permissions-Policy`);
    }
  });

  await t.test("HSTS only for HTTPS deployments: absent on plain HTTP, present behind a TLS proxy", async () => {
    const plain = await get(prod, "/api/auth/me");
    assert.equal(plain.headers.get("strict-transport-security"), null);
    const tls = await get(prod, "/api/auth/me", { "X-Forwarded-Proto": "https" });
    assert.equal(tls.headers.get("strict-transport-security"), "max-age=31536000");
    const forced = await start({ NODE_ENV: "production", COOKIE_SECURE: "true" });
    assert.equal((await get(forced, "/api/auth/me")).headers.get("strict-transport-security"), "max-age=31536000");
    const off = await start({ NODE_ENV: "production", COOKIE_SECURE: "false" });
    assert.equal((await get(off, "/api/auth/me", { "X-Forwarded-Proto": "https" })).headers.get("strict-transport-security"), null);
  });

  await t.test("the viewer CSP is on /ohif only (including its 401), never on API or data routes", async () => {
    const viewer = await get(prod, "/ohif/viewer");
    assert.equal(viewer.status, 401, "viewer stays behind the login");
    assert.equal(viewer.headers.get("content-security-policy"), VIEWER_CSP);
    assert.equal((await get(prod, "/ohif")).headers.get("content-security-policy"), VIEWER_CSP);
    for (const p of ["/api/auth/me", "/dicom-web/studies", "/wado"]) {
      assert.equal((await get(prod, p)).headers.get("content-security-policy"), null, p);
    }
    // A look-alike prefix is a plain SPA route and must get the app policy, not the tolerant viewer one.
    if (haveFrontend) assert.notEqual((await get(prod, "/ohifx")).headers.get("content-security-policy"), VIEWER_CSP);
  });

  await t.test("the app CSP is served with the SPA document and matches its real inline script", { skip: !haveFrontend && "frontend/dist not built" }, async () => {
    const built = readFileSync(frontendIndex, "utf8");
    assert.ok(inlineScriptHashes(built).length >= 1, "index.html has the inline theme bootstrap");
    for (const p of ["/", "/login", "/doctor", "/staff/worklist", "/report/some-token", "/index.html"]) {
      const res = await get(prod, p);
      const body = await res.text();
      assert.equal(res.status, 200, p);
      const csp = res.headers.get("content-security-policy");
      assert.ok(csp, `${p}: CSP header`);
      assert.equal(res.headers.get("content-security-policy-report-only"), null);
      for (const hash of inlineScriptHashes(body)) assert.ok(csp.includes(hash), `${p}: inline script hash ${hash} is allowed`);
      assert.doesNotMatch(directive(csp, "script-src"), /unsafe-inline|unsafe-eval/);
    }
    const asset = await get(prod, "/assets/" + readFileSync(frontendIndex, "utf8").match(/assets\/(index-[^"]+\.js)/)[1]);
    assert.equal(asset.status, 200);
    await asset.arrayBuffer();
    assert.equal(asset.headers.get("content-security-policy"), null, "scripts themselves carry no document policy");
    assert.equal(asset.headers.get("x-content-type-options"), "nosniff");
  });

  await t.test("CSP_MODE=report-only sends the report-only header; off sends none", { skip: !haveFrontend && "frontend/dist not built" }, async () => {
    const report = await start({ NODE_ENV: "production", CSP_MODE: "report-only" });
    for (const p of ["/login", "/ohif/viewer"]) {
      const res = await get(report, p);
      assert.equal(res.headers.get("content-security-policy"), null, p);
      assert.ok(res.headers.get("content-security-policy-report-only"), p);
    }
    const off = await start({ NODE_ENV: "production", CSP_MODE: "off" });
    for (const p of ["/login", "/ohif/viewer"]) {
      const res = await get(off, p);
      assert.equal(res.headers.get("content-security-policy"), null, p);
      assert.equal(res.headers.get("content-security-policy-report-only"), null, p);
      assert.equal(res.headers.get("x-frame-options"), "SAMEORIGIN", "baseline headers stay on");
    }
  });

  await t.test("CORS: only configured origins, credentials never with a wildcard, nothing implicit in production", async () => {
    const allowed = { Origin: "https://ris.example.com" };
    const ok = await get(prod, "/api/auth/me", allowed);
    assert.equal(ok.headers.get("access-control-allow-origin"), "https://ris.example.com");
    assert.equal(ok.headers.get("access-control-allow-credentials"), "true");
    assert.match(ok.headers.get("vary") ?? "", /Origin/i);

    for (const origin of ["https://evil.example", "http://ris.example.com", "https://ris.example.com.evil.example", "null", "http://localhost:5173"]) {
      const res = await get(prod, "/api/auth/me", { Origin: origin });
      assert.equal(res.headers.get("access-control-allow-origin"), null, `${origin} must not be allowed in production`);
      assert.equal(res.headers.get("access-control-allow-credentials"), null, origin);
    }
    const preflight = (origin) => get(prod, "/api/cases", {
      Origin: origin, "Access-Control-Request-Method": "DELETE", "Access-Control-Request-Headers": "content-type",
    }, "OPTIONS");
    const good = await preflight("https://ris.example.com");
    assert.equal(good.headers.get("access-control-allow-origin"), "https://ris.example.com");
    const bad = await preflight("https://evil.example");
    assert.equal(bad.headers.get("access-control-allow-origin"), null);
    assert.notEqual(bad.headers.get("access-control-allow-origin"), "*");

    // The viewer proxy is same-origin only: it never answers with CORS headers, even for an allowed origin.
    assert.equal((await get(prod, "/dicom-web/studies", allowed)).headers.get("access-control-allow-origin"), null);

    const dev = await start({}); // development: the Vite dev server origin is allowed, others are not
    assert.equal((await get(dev, "/api/auth/me", { Origin: "http://localhost:5173" })).headers.get("access-control-allow-origin"), "http://localhost:5173");
    assert.equal((await get(dev, "/api/auth/me", { Origin: "https://evil.example" })).headers.get("access-control-allow-origin"), null);
    const noCors = await start({ NODE_ENV: "production" }); // production without CORS_ORIGIN: no cross-origin caller at all
    assert.equal((await get(noCors, "/api/auth/me", { Origin: "http://localhost:5173" })).headers.get("access-control-allow-origin"), null);
  });

  await t.test("a wildcard or malformed CORS / COOKIE_SECURE / CSP_MODE value stops the server at startup", async () => {
    for (const bad of [{ CORS_ORIGIN: "*" }, { EXTRA_CORS_ORIGINS: "https://ok.example,*" }, { CORS_ORIGIN: "ris.example.com" },
      { COOKIE_SECURE: "sometimes" }, { CSP_MODE: "lax" }]) {
      assert.notEqual(await exitCodeOf({ NODE_ENV: "production", ...bad }), "still running", JSON.stringify(bad));
      assert.notEqual(await exitCodeOf({ NODE_ENV: "production", ...bad }), 0, JSON.stringify(bad));
    }
  });
});
