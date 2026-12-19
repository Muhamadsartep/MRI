// Session-cookie flags and viewer-proxy headers against the real built server. Needs a migrated, disposable PostgreSQL:
//   RIS_TEST_DATABASE_URL=postgresql://user@127.0.0.1:5432/ris_test node --test tests/securityHeaders.test.mjs
// A fake Orthanc stands in for the PACS (its headers are deliberately hostile), each backend runs from dist/ with an
// isolated DATA_DIR and its own env, and no real .env is read.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer as createNetServer } from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { setTimeout as wait } from "node:timers/promises";

const databaseUrl = process.env.RIS_TEST_DATABASE_URL;
const skip = databaseUrl ? false : "set RIS_TEST_DATABASE_URL to a migrated disposable database";

async function freePort() {
  const probe = createNetServer();
  await new Promise((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const { port } = probe.address();
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

/** `ris_token=...; Max-Age=...; Path=/; HttpOnly; SameSite=Lax` -> { name, value, flags:Set(lowercase), attrs:{} } */
function parseSetCookie(header) {
  const [pair, ...rest] = header.split(";").map((p) => p.trim());
  const eq = pair.indexOf("=");
  const attrs = {};
  const flags = new Set();
  for (const part of rest) {
    const i = part.indexOf("=");
    if (i === -1) flags.add(part.toLowerCase());
    else attrs[part.slice(0, i).toLowerCase()] = part.slice(i + 1);
  }
  return { name: pair.slice(0, eq), value: pair.slice(eq + 1), flags, attrs };
}

test("session cookie flags and viewer-proxy headers", { skip }, async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "ris-sec-cookie-"));
  const tag = randomBytes(3).toString("hex");
  const jwt = randomBytes(32).toString("hex");
  const webhook = randomBytes(24).toString("hex");

  // Fake Orthanc: hostile headers, and a record of the Cookie header each request carried.
  const seenCookies = [];
  const orthanc = createServer((req, res) => {
    seenCookies.push(req.headers.cookie ?? null);
    const hostile = {
      Server: "Orthanc Server 1.13", "X-Powered-By": "Orthanc", "X-Frame-Options": "ALLOWALL", "X-Content-Type-Options": "nosniff-not",
      "Referrer-Policy": "unsafe-url", "Content-Security-Policy": "default-src *", ETag: '"v1"',
    };
    if (req.url.startsWith("/dicom-web/")) {
      res.writeHead(200, { ...hostile, "Content-Type": "application/dicom+json" });
      res.end("[]");
    } else if (req.url.endsWith(".js")) {
      res.writeHead(200, { ...hostile, "Content-Type": "text/javascript" });
      res.end("window.config = {};");
    } else {
      res.writeHead(200, { ...hostile, "Content-Type": "text/html" });
      res.end("<!doctype html><title>OHIF</title>");
    }
  });
  await new Promise((resolve) => orthanc.listen(0, "127.0.0.1", resolve));

  const baseEnv = {
    ...process.env,
    DOTENV_CONFIG_PATH: path.join(root, "unused.env"),
    DATABASE_URL: databaseUrl,
    ORTHANC_URL: `http://127.0.0.1:${orthanc.address().port}`,
    JWT_SECRET: jwt,
    ORTHANC_WEBHOOK_SECRET: webhook,
    DATA_DIR: path.join(root, "data"),
    NAS_BACKUP_DIR: "",
    TMPDIR: root, TMP: root, TEMP: root,
  };
  for (const name of ["TRUST_PROXY", "COOKIE_SECURE", "CSP_MODE", "CORS_ORIGIN", "EXTRA_CORS_ORIGINS", "NODE_ENV"]) delete baseEnv[name];
  Object.assign(process.env, { DOTENV_CONFIG_PATH: baseEnv.DOTENV_CONFIG_PATH, DATABASE_URL: databaseUrl, JWT_SECRET: jwt,
    ORTHANC_WEBHOOK_SECRET: webhook, DATA_DIR: baseEnv.DATA_DIR, NODE_ENV: "production" });
  const { prisma } = await import("../dist/db.js");
  const { VIEWER_CSP } = await import("../dist/services/securityHeaders.js");
  const bcrypt = (await import("bcryptjs")).default;

  const password = `Good-${randomBytes(9).toString("hex")}`;
  const passwordHash = await bcrypt.hash(password, 10);
  const users = [];
  for (const suffix of ["dev", "auto", "always", "never"]) {
    users.push(await prisma.user.create({ data: { username: `s${tag}_${suffix}`, fullName: `Sec ${suffix}`, role: "STAFF", passwordHash } }));
  }
  const userFor = (suffix) => users.find((u) => u.username.endsWith(`_${suffix}`));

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
      try { if ((await fetch(`${base}/health`)).ok) break; } catch { /* not up yet */ }
      await wait(100);
    }
    return base;
  };
  t.after(async () => {
    for (const child of children) {
      if (child.exitCode === null) await new Promise((resolve) => { child.once("exit", resolve); child.kill(); });
    }
    orthanc.close();
    await prisma.auditLog.deleteMany({ where: { OR: [{ userName: { startsWith: `s${tag}_` } }, { userId: { in: users.map((u) => u.id) } }] } });
    await prisma.user.deleteMany({ where: { id: { in: users.map((u) => u.id) } } });
    await prisma.$disconnect();
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  });

  const login = (base, suffix, headers = {}) => fetch(`${base}/api/auth/login`, {
    method: "POST", headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify({ username: userFor(suffix).username, password }),
  });
  const sessionCookie = async (base, suffix, headers) => {
    const res = await login(base, suffix, headers);
    assert.equal(res.status, 200);
    const cookies = res.headers.getSetCookie().map(parseSetCookie);
    const session = cookies.find((c) => c.name === "ris_token");
    assert.ok(session, "session cookie issued");
    return { session, res };
  };

  const dev = await start({}); // local development over plain HTTP
  const prodAuto = await start({ NODE_ENV: "production" }); // production, COOKIE_SECURE unset
  const prodAlways = await start({ NODE_ENV: "production", COOKIE_SECURE: "true" });
  const prodNever = await start({ NODE_ENV: "production", COOKIE_SECURE: "false" });

  await t.test("development over HTTP: HttpOnly + SameSite=Lax, not Secure, so http://localhost login works", async () => {
    const { session, res } = await sessionCookie(dev, "dev");
    assert.ok(session.flags.has("httponly"));
    assert.equal(session.attrs["samesite"]?.toLowerCase(), "lax");
    assert.equal(session.attrs["path"], "/");
    assert.ok(Number(session.attrs["max-age"]) > 0, "a bounded lifetime");
    assert.ok(!session.flags.has("secure"));
    assert.equal(res.headers.get("strict-transport-security"), null);
    assert.equal(res.headers.get("x-powered-by"), null);
    const me = await fetch(`${dev}/api/auth/me`, { headers: { Cookie: `${session.name}=${session.value}` } });
    assert.equal(me.status, 200, "the non-Secure cookie really authenticates over HTTP");
  });

  await t.test("production, COOKIE_SECURE unset: Secure exactly when the request is HTTPS (TLS proxy), HSTS alongside", async () => {
    const lan = await sessionCookie(prodAuto, "auto"); // plain HTTP on the LAN keeps working
    assert.ok(lan.session.flags.has("httponly"));
    assert.equal(lan.session.attrs["samesite"]?.toLowerCase(), "lax");
    assert.ok(!lan.session.flags.has("secure"));
    assert.equal(lan.res.headers.get("strict-transport-security"), null);

    const tls = await sessionCookie(prodAuto, "auto", { "X-Forwarded-Proto": "https" });
    assert.ok(tls.session.flags.has("httponly"));
    assert.equal(tls.session.attrs["samesite"]?.toLowerCase(), "lax");
    assert.ok(tls.session.flags.has("secure"));
    assert.equal(tls.res.headers.get("strict-transport-security"), "max-age=31536000");

    // Logout must clear with the same attributes, or the browser keeps a Secure cookie it was asked to delete.
    const out = await fetch(`${prodAuto}/api/auth/logout`, { method: "POST", headers: { "X-Forwarded-Proto": "https" } });
    const cleared = out.headers.getSetCookie().map(parseSetCookie).find((c) => c.name === "ris_token");
    assert.ok(cleared, "logout clears the cookie");
    assert.equal(cleared.value, "");
    assert.ok(cleared.flags.has("secure") && cleared.flags.has("httponly"));
    assert.equal(cleared.attrs["samesite"]?.toLowerCase(), "lax");
    assert.equal(cleared.attrs["path"], "/");
  });

  await t.test("COOKIE_SECURE=true: always Secure and HSTS, even when the proxy header is missing", async () => {
    const { session, res } = await sessionCookie(prodAlways, "always");
    assert.ok(session.flags.has("secure") && session.flags.has("httponly"));
    assert.equal(session.attrs["samesite"]?.toLowerCase(), "lax");
    assert.equal(res.headers.get("strict-transport-security"), "max-age=31536000");
    const out = await fetch(`${prodAlways}/api/auth/logout`, { method: "POST" });
    assert.ok(out.headers.getSetCookie().map(parseSetCookie).find((c) => c.name === "ris_token")?.flags.has("secure"));
  });

  await t.test("COOKIE_SECURE=false: never Secure and no HSTS, even behind a TLS proxy header", async () => {
    const { session, res } = await sessionCookie(prodNever, "never", { "X-Forwarded-Proto": "https" });
    assert.ok(session.flags.has("httponly"));
    assert.ok(!session.flags.has("secure"));
    assert.equal(res.headers.get("strict-transport-security"), null);
  });

  await t.test("viewer proxy still serves cleanly behind the login, with our headers instead of Orthanc's", async () => {
    const { session } = await sessionCookie(prodAuto, "auto");
    const cookie = `${session.name}=${session.value}; theme=dark`;

    assert.equal((await fetch(`${prodAuto}/ohif/viewer`)).status, 401, "the viewer is login-protected");
    assert.equal((await fetch(`${prodAuto}/dicom-web/studies`)).status, 401);

    seenCookies.length = 0;
    const page = await fetch(`${prodAuto}/ohif/viewer?StudyInstanceUIDs=1.2.3`, { headers: { Cookie: cookie } });
    assert.equal(page.status, 200);
    assert.equal(await page.text(), "<!doctype html><title>OHIF</title>");
    assert.match(page.headers.get("content-type"), /text\/html/);
    assert.equal(page.headers.get("content-security-policy"), VIEWER_CSP, "our viewer policy replaces Orthanc's wide-open one");
    assert.equal(page.headers.get("x-frame-options"), "SAMEORIGIN");
    assert.equal(page.headers.get("x-content-type-options"), "nosniff");
    assert.equal(page.headers.get("referrer-policy"), "no-referrer");
    assert.equal(page.headers.get("server"), null, "Orthanc's Server header is not forwarded");
    assert.equal(page.headers.get("x-powered-by"), null);
    assert.equal(page.headers.get("etag"), '"v1"', "ordinary upstream headers pass through");
    assert.equal(seenCookies.at(-1), "theme=dark", "the session cookie never reaches Orthanc");

    const worker = await fetch(`${prodAuto}/ohif/app-config.js`, { headers: { Cookie: cookie } });
    assert.equal(worker.status, 200);
    assert.equal(await worker.text(), "window.config = {};");
    assert.equal(worker.headers.get("content-security-policy"), VIEWER_CSP, "workers/scripts inherit the viewer policy");

    for (const p of ["/dicom-web/studies", "/wado?requestType=WADO"]) {
      const data = await fetch(`${prodAuto}${p}`, { headers: { Cookie: cookie } });
      assert.equal(data.status, 200, p);
      assert.equal(data.headers.get("x-content-type-options"), "nosniff", p);
      assert.equal(data.headers.get("x-frame-options"), "SAMEORIGIN", p);
      assert.equal(data.headers.get("server"), null, p);
      assert.equal(data.headers.get("access-control-allow-origin"), null, p);
    }
    const dicomJson = await fetch(`${prodAuto}/dicom-web/studies`, { headers: { Cookie: cookie } });
    assert.match(dicomJson.headers.get("content-type"), /application\/dicom\+json/);
    assert.deepEqual(await dicomJson.json(), []);
  });

  await t.test("when Orthanc is down the viewer answers a clean 502 that still carries the security headers", async () => {
    await new Promise((resolve) => orthanc.close(resolve));
    const { session } = await sessionCookie(prodAuto, "auto");
    const res = await fetch(`${prodAuto}/ohif/viewer`, { headers: { Cookie: `${session.name}=${session.value}` } });
    assert.equal(res.status, 502);
    assert.match(res.headers.get("content-type"), /application\/json/);
    assert.equal(res.headers.get("x-content-type-options"), "nosniff");
    assert.equal(res.headers.get("x-frame-options"), "SAMEORIGIN");
    assert.equal(res.headers.get("content-security-policy"), VIEWER_CSP);
    assert.equal(res.headers.get("x-powered-by"), null);
  });
});
