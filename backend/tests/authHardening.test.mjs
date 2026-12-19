// Route-level authentication hardening against the real built server. It needs a migrated, disposable PostgreSQL:
//   RIS_TEST_DATABASE_URL=postgresql://user@127.0.0.1:5432/ris_test node --test tests/authHardening.test.mjs
// Two backend instances run from dist/ (TRUST_PROXY=1 and TRUST_PROXY unset), each with an isolated DATA_DIR; no real
// .env is read. Throttle state is per process, and every scenario uses its own usernames / client addresses.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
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
async function until(check, label) {
  for (let i = 0; i < 150; i++) {
    if (await check().catch(() => false)) return;
    await wait(100);
  }
  throw new Error(`Timed out: ${label}`);
}

test("authentication hardening: throttling, audit trail, client IP, public and admin limits", { skip }, async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "ris-auth-hardening-"));
  const tag = randomBytes(3).toString("hex");
  const secrets = {
    jwt: randomBytes(32).toString("hex"),
    webhook: randomBytes(24).toString("hex"),
  };
  const baseEnv = {
    ...process.env,
    DOTENV_CONFIG_PATH: path.join(root, "unused.env"),
    DATABASE_URL: databaseUrl,
    ORTHANC_URL: `http://127.0.0.1:${await freePort()}`, // nothing listens: PACS routes answer 502
    JWT_SECRET: secrets.jwt,
    ORTHANC_WEBHOOK_SECRET: secrets.webhook,
    DATA_DIR: path.join(root, "data"),
    NAS_BACKUP_DIR: "",
    NODE_ENV: "production",
    TMPDIR: root, TMP: root, TEMP: root,
  };
  delete baseEnv.TRUST_PROXY;
  Object.assign(process.env, { DOTENV_CONFIG_PATH: baseEnv.DOTENV_CONFIG_PATH, DATABASE_URL: databaseUrl, JWT_SECRET: secrets.jwt,
    ORTHANC_WEBHOOK_SECRET: secrets.webhook, DATA_DIR: baseEnv.DATA_DIR, NODE_ENV: "production" });
  const { prisma } = await import("../dist/db.js");
  const bcrypt = (await import("bcryptjs")).default;

  const goodPassword = `Good-${randomBytes(9).toString("hex")}`;
  const hash = await bcrypt.hash(goodPassword, 10);
  const mkUser = (suffix, role) => prisma.user.create({
    data: { username: `h${tag}_${suffix}`, fullName: `Hardening ${suffix}`, role, passwordHash: hash },
  });
  const admin = await mkUser("admin", "ADMIN");
  const victim = await mkUser("victim", "STAFF");
  const nurse = await mkUser("nurse", "STAFF");
  const target = await mkUser("target", "STAFF"); // the account whose password the admin resets
  const created = [admin, victim, nurse, target];

  let logs = "";
  const spawnServer = async (extraEnv) => {
    const port = await freePort();
    const child = spawn(process.execPath, ["dist/index.js"], {
      env: { ...baseEnv, ...extraEnv, PORT: String(port) }, stdio: ["ignore", "pipe", "pipe"],
    });
    child.stdout.on("data", (d) => { logs += d; });
    child.stderr.on("data", (d) => { logs += d; });
    const base = `http://127.0.0.1:${port}`;
    await until(async () => (await fetch(`${base}/api/branding`)).ok, "backend startup");
    return { child, base };
  };
  const proxied = await spawnServer({ TRUST_PROXY: "1" }); // behind Nginx / Cloudflare Tunnel
  const direct = await spawnServer({}); // direct LAN: TRUST_PROXY unset

  t.after(async () => {
    for (const { child } of [proxied, direct]) {
      if (child.exitCode === null) await new Promise((resolve) => { child.once("exit", resolve); child.kill(); });
    }
    await prisma.auditLog.deleteMany({ where: { OR: [{ userName: { startsWith: `h${tag}_` } }, { userId: { in: created.map((u) => u.id) } }] } });
    await prisma.user.deleteMany({ where: { id: { in: created.map((u) => u.id) } } });
    await prisma.$disconnect();
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  });

  const login = (server, username, password, clientIp) => fetch(`${server.base}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(clientIp ? { "X-Forwarded-For": clientIp } : {}) },
    body: JSON.stringify({ username, password }),
  });
  const audit = (where) => prisma.auditLog.findMany({ where, orderBy: { createdAt: "asc" } });
  const wrong = (n) => `Wrong-${tag}-${n}-${randomBytes(4).toString("hex")}`;
  const sentPasswords = [];
  const attempt = async (server, username, clientIp) => {
    const password = wrong(sentPasswords.length);
    sentPasswords.push(password);
    return login(server, username, password, clientIp);
  };

  await t.test("(b) a valid login still works and returns a session", async () => {
    const res = await login(proxied, nurse.username, goodPassword, "198.51.100.10");
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.user.username, nurse.username);
    assert.ok(res.headers.getSetCookie().some((c) => c.startsWith("ris_token=")));
    const me = await fetch(`${proxied.base}/api/auth/me`, { headers: { Cookie: res.headers.getSetCookie()[0].split(";")[0] } });
    assert.equal(me.status, 200);
  });

  await t.test("(a) 5 consecutive failures lock the account: generic 401s, then 429 + Retry-After, even for the right password", async () => {
    const bodies = [];
    for (let i = 0; i < 5; i++) {
      const res = await attempt(proxied, victim.username, `198.51.100.${20 + i}`); // a new address each time
      assert.equal(res.status, 401, `attempt ${i + 1}`);
      bodies.push(await res.json());
    }
    assert.ok(bodies.every((b) => b.error === "Invalid username or password."), "generic message, nothing about the account");

    const blocked = await attempt(proxied, victim.username, "198.51.100.99");
    assert.equal(blocked.status, 429);
    assert.match(blocked.headers.get("content-type"), /application\/json/);
    const retryAfter = Number(blocked.headers.get("retry-after"));
    assert.ok(retryAfter > 800 && retryAfter <= 900, `Retry-After ${retryAfter}`);
    assert.match((await blocked.json()).error, /Too many failed sign-in attempts/);

    const rightPassword = await login(proxied, victim.username, goodPassword, "198.51.100.98");
    assert.equal(rightPassword.status, 429, "a locked account rejects even the correct password during the cooldown");

    // Other accounts keep working.
    assert.equal((await login(proxied, nurse.username, goodPassword, "198.51.100.97")).status, 200);
  });

  await t.test("an unknown username behaves exactly like a real one (no account enumeration)", async () => {
    const ghost = `h${tag}_ghost`;
    const known = await attempt(proxied, nurse.username, "198.51.100.30");
    const unknown = await attempt(proxied, ghost, "198.51.100.31");
    assert.equal(known.status, 401);
    assert.equal(unknown.status, 401);
    assert.deepEqual(await known.json(), await unknown.json(), "identical response bodies");
    for (let i = 0; i < 4; i++) assert.equal((await attempt(proxied, ghost, `198.51.100.${40 + i}`)).status, 401);
    const blocked = await attempt(proxied, ghost, "198.51.100.50");
    assert.equal(blocked.status, 429);
    assert.ok(Number(blocked.headers.get("retry-after")) > 0);
  });

  await t.test("(a) failures and lockouts are audited with the attempted username and real IP, and never the password", async () => {
    const failed = await audit({ action: "LOGIN_FAILED", userName: victim.username });
    assert.equal(failed.length, 5);
    assert.deepEqual([...new Set(failed.map((f) => f.ipAddress))].sort(), ["198.51.100.20", "198.51.100.21", "198.51.100.22", "198.51.100.23", "198.51.100.24"]);
    assert.ok(failed.every((f) => f.userId === victim.id && JSON.parse(f.details).reason === "wrong password"));

    const ghostRows = await audit({ action: "LOGIN_FAILED", userName: `h${tag}_ghost` });
    assert.equal(ghostRows.length, 5);
    assert.ok(ghostRows.every((r) => r.userId === null && JSON.parse(r.details).reason === "unknown username"));

    const blocked = await audit({ action: "LOGIN_BLOCKED", userName: victim.username });
    assert.equal(blocked.length, 1, "one entry per lockout, not one per rejected request");
    assert.equal(JSON.parse(blocked[0].details).scope, "username");

    // No password that was ever sent (wrong or right) appears anywhere in the audit table.
    const everything = JSON.stringify(await prisma.auditLog.findMany({ where: { createdAt: { gte: new Date(Date.now() - 3_600_000) } } }));
    for (const password of [...sentPasswords, goodPassword]) assert.ok(!everything.includes(password), "a password leaked into the audit log");
    assert.ok(!logs.includes(goodPassword) && sentPasswords.every((p) => !logs.includes(p)), "a password leaked into the server log");
  });

  await t.test("odd input in the username field is not written to the audit log", async () => {
    const weird = `p@ss w0rd ${tag} <script>`;
    const res = await login(proxied, weird, "whatever-password", "198.51.100.60");
    assert.equal(res.status, 401);
    const rows = await audit({ action: "LOGIN_FAILED", ipAddress: "198.51.100.60" });
    assert.equal(rows.length, 1);
    assert.equal(rows[0].userName, `[invalid username, ${weird.length} chars]`);
  });

  await t.test("(c) TRUST_PROXY=1: the audit IP is the client the proxy saw; a forged leftmost entry is ignored", async () => {
    const res = await login(proxied, nurse.username, goodPassword, "6.6.6.6, 198.51.100.70");
    assert.equal(res.status, 200);
    const rows = await audit({ action: "LOGIN", userId: nurse.id, ipAddress: "198.51.100.70" });
    assert.equal(rows.length, 1);
    assert.equal((await audit({ ipAddress: "6.6.6.6" })).length, 0, "the forged address was never recorded");
  });

  await t.test("(c) TRUST_PROXY unset: X-Forwarded-For is ignored, so spoofing cannot dodge the IP throttle or the audit trail", async () => {
    const first = await login(direct, nurse.username, goodPassword, "203.0.113.200");
    assert.equal(first.status, 200);
    // Recorded as the real socket address (IPv4-mapped form unwrapped), not the forged header value.
    const rows = await audit({ action: "LOGIN", userId: nurse.id, ipAddress: { in: ["127.0.0.1", "::1"] } });
    assert.equal(rows.length, 1);
    assert.equal((await audit({ ipAddress: "203.0.113.200" })).length, 0);

    // 10 failures with a different forged address (and username) each time still hit ONE bucket: the real address.
    for (let i = 0; i < 10; i++) {
      const res = await attempt(direct, `h${tag}_spray${i}`, `203.0.113.${i + 1}`);
      assert.equal(res.status, 401, `spray ${i + 1}`);
    }
    const blocked = await attempt(direct, `h${tag}_spray_next`, "203.0.113.250");
    assert.equal(blocked.status, 429, "the 11th failure from the same real address is refused");
    assert.match((await blocked.json()).error, /Too many failed sign-in attempts/);
    assert.ok(Number(blocked.headers.get("retry-after")) > 800);
    const blockedRows = await audit({ action: "LOGIN_BLOCKED" , userName: `h${tag}_spray9` });
    assert.equal(blockedRows.length, 1);
    assert.equal(JSON.parse(blockedRows[0].details).scope, "ip address");
  });

  await t.test("public report lookups: guessing tokens is cut off with 429, images and normal pages are unaffected", async () => {
    const guess = () => fetch(`${proxied.base}/api/public/reports/${randomBytes(24).toString("base64url")}`, { headers: { "X-Forwarded-For": "198.51.100.80" } });
    for (let i = 0; i < 15; i++) assert.equal((await guess()).status, 404, `miss ${i + 1}`);
    const limited = await guess();
    assert.equal(limited.status, 429);
    assert.ok(Number(limited.headers.get("retry-after")) >= 1);
    // The same address can still load report images, and other addresses are not affected.
    const image = await fetch(`${proxied.base}/api/public/branding/header`, { headers: { "X-Forwarded-For": "198.51.100.80" } });
    assert.equal(image.status, 404, "a missing letterhead image is a 404, not throttled");
    const other = await fetch(`${proxied.base}/api/public/reports/${randomBytes(24).toString("base64url")}`, { headers: { "X-Forwarded-For": "198.51.100.81" } });
    assert.equal(other.status, 404);
  });

  await t.test("normal worklist, session and viewer traffic is never throttled", async () => {
    const session = (await login(proxied, nurse.username, goodPassword, "198.51.100.90")).headers.getSetCookie()[0].split(";")[0];
    const headers = { Cookie: session, "X-Forwarded-For": "198.51.100.90" };
    const statuses = new Set();
    for (let i = 0; i < 150; i++) {
      statuses.add((await fetch(`${proxied.base}/api/cases?limit=5&view=counts`, { headers })).status);
      statuses.add((await fetch(`${proxied.base}/api/auth/me`, { headers })).status);
    }
    assert.deepEqual([...statuses], [200]);
    // The viewer/DICOMweb proxy has no limiter: with Orthanc absent every call is a 502 (never a 429).
    const proxyStatuses = new Set();
    for (let i = 0; i < 120; i++) proxyStatuses.add((await fetch(`${proxied.base}/dicom-web/studies`, { headers })).status);
    assert.deepEqual([...proxyStatuses], [502]);
  });

  await t.test("password changes are limited per admin (20 per 15 minutes); other admin actions are not", async () => {
    const session = (await login(proxied, admin.username, goodPassword, "198.51.100.91")).headers.getSetCookie()[0].split(";")[0];
    const patch = (body) => fetch(`${proxied.base}/api/users/${target.id}`, {
      method: "PATCH", headers: { Cookie: session, "Content-Type": "application/json", "X-Forwarded-For": "198.51.100.91" }, body: JSON.stringify(body),
    });
    for (let i = 0; i < 20; i++) assert.equal((await patch({ password: `New-password-${tag}-${i}` })).status, 200, `reset ${i + 1}`);
    const limited = await patch({ password: `New-password-${tag}-over` });
    assert.equal(limited.status, 429);
    assert.ok(Number(limited.headers.get("retry-after")) > 0);
    assert.equal((await patch({ fullName: "Hardening target renamed" })).status, 200, "non-password edits are not limited");
  });

  await t.test("wrong webhook secrets are limited (10 per minute per address); the right secret is never counted", async () => {
    const call = (secret) => fetch(`${proxied.base}/api/dicom/webhook`, {
      method: "POST", headers: { "Content-Type": "application/json", "X-Webhook-Secret": secret, "X-Forwarded-For": "198.51.100.92" }, body: "{}",
    });
    for (let i = 0; i < 10; i++) assert.equal((await call(`bad-${i}`)).status, 401);
    const limited = await call("bad-next");
    assert.equal(limited.status, 429);
    assert.ok(Number(limited.headers.get("retry-after")) > 0);
    // A different address with the right secret gets past authentication (the empty body then fails validation).
    const ok = await fetch(`${proxied.base}/api/dicom/webhook`, {
      method: "POST", headers: { "Content-Type": "application/json", "X-Webhook-Secret": secrets.webhook, "X-Forwarded-For": "198.51.100.93" }, body: "{}",
    });
    assert.equal(ok.status, 400);
  });

  await t.test("no secret reached the server log", () => {
    for (const secret of [secrets.jwt, secrets.webhook, goodPassword]) assert.ok(!logs.includes(secret));
  });
});
