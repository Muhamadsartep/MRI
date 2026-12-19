// Route-level resilience: a down, hung or stalling Orthanc must give clean 502/503 JSON on PACS routes, never crash the
// backend, and never affect login / worklist / admin. It needs a migrated, disposable PostgreSQL database:
//   RIS_TEST_DATABASE_URL=postgresql://user@127.0.0.1:5432/ris_test node --test tests/orthancResilience.test.mjs
// The backend is started from dist/ with short Orthanc timeouts, an isolated TMP/DATA_DIR and a mock Orthanc.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtemp, mkdir, readdir, rm } from "node:fs/promises";
import { createServer as createHttpServer } from "node:http";
import { createServer as createNetServer } from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { setTimeout as wait } from "node:timers/promises";

const databaseUrl = process.env.RIS_TEST_DATABASE_URL;
const skip = databaseUrl ? false : "set RIS_TEST_DATABASE_URL to a migrated disposable database";

const METADATA_MS = 1000;
const TRANSFER_MS = 1500;

async function freePort() {
  const probe = createNetServer();
  await new Promise((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const { port } = probe.address();
  await new Promise((resolve) => probe.close(resolve));
  return port;
}
async function until(check, label, tries = 150) {
  for (let i = 0; i < tries; i++) {
    const value = await check().catch(() => false);
    if (value) return value;
    await wait(100);
  }
  throw new Error(`Timed out: ${label}`);
}

/** Mock Orthanc: `mode` decides how it misbehaves. Sockets are tracked so the test can always tear it down. */
function mockOrthanc() {
  const state = { mode: "hang" };
  const sockets = new Set();
  const server = createHttpServer((req, res) => {
    req.resume();
    if (state.mode === "hang") return; // accepts the request and never answers
    if (state.mode === "stall-body" && req.url.endsWith("/archive")) {
      res.writeHead(200, { "Content-Type": "application/zip" });
      res.write(Buffer.alloc(1024, 1)); // a little data, then silence
      return;
    }
    if (state.mode === "unavailable") return res.writeHead(503, { "Content-Type": "application/json" }).end('{"Message":"busy"}');
    res.writeHead(404).end("{}");
  });
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });
  return {
    state,
    server,
    start: () => new Promise((resolve) => server.listen(0, "127.0.0.1", resolve)),
    stop: () => {
      for (const socket of sockets) socket.destroy();
      return new Promise((resolve) => server.close(resolve));
    },
  };
}

test("Orthanc down, hung or stalling never crashes the backend or touches non-PACS routes", { skip }, async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "ris-resilience-"));
  const tmp = path.join(root, "tmp");
  const uploads = path.join(tmp, "ris-uploads");
  await mkdir(uploads, { recursive: true });

  const orthanc = mockOrthanc();
  await orthanc.start();
  const deadPort = await freePort(); // nothing listens here: "connection refused"
  const port = await freePort();
  const password = randomBytes(12).toString("hex");
  const env = {
    ...process.env,
    DOTENV_CONFIG_PATH: path.join(root, "unused.env"),
    DATABASE_URL: databaseUrl,
    ORTHANC_URL: `http://127.0.0.1:${orthanc.server.address().port}`,
    ORTHANC_METADATA_TIMEOUT_MS: String(METADATA_MS),
    ORTHANC_TRANSFER_TIMEOUT_MS: String(TRANSFER_MS),
    JWT_SECRET: randomBytes(32).toString("hex"),
    ORTHANC_WEBHOOK_SECRET: randomBytes(24).toString("hex"),
    DATA_DIR: path.join(root, "data"),
    NAS_BACKUP_DIR: "",
    NODE_ENV: "production",
    PORT: String(port),
    TMPDIR: tmp, TMP: tmp, TEMP: tmp,
  };
  Object.assign(process.env, { DOTENV_CONFIG_PATH: env.DOTENV_CONFIG_PATH, DATABASE_URL: databaseUrl, JWT_SECRET: env.JWT_SECRET,
    ORTHANC_WEBHOOK_SECRET: env.ORTHANC_WEBHOOK_SECRET, DATA_DIR: env.DATA_DIR, NODE_ENV: "production" });
  const { prisma } = await import("../dist/db.js");
  const bcrypt = (await import("bcryptjs")).default;
  const username = `resilience_${randomBytes(4).toString("hex")}`;
  const user = await prisma.user.create({
    data: { username, fullName: "Resilience Test", role: "ADMIN", passwordHash: await bcrypt.hash(password, 10) },
  });
  const linked = await prisma.case.create({
    data: { patientName: "Resilience Patient", modality: "MRI", bodyPart: "Brain", orthancStudyId: "aaaaaaaa-bbbbbbbb-cccccccc-dddddddd-eeeeeeee" },
  });

  let logs = "";
  const start = (extraEnv = {}, listenPort = port) => {
    const child = spawn(process.execPath, ["dist/index.js"], {
      env: { ...env, ...extraEnv, PORT: String(listenPort) }, stdio: ["ignore", "pipe", "pipe"],
    });
    child.stdout.on("data", (d) => { logs += d; });
    child.stderr.on("data", (d) => { logs += d; });
    return child;
  };
  const server = start();
  t.after(async () => {
    if (server.exitCode === null) await new Promise((resolve) => { server.once("exit", resolve); server.kill(); });
    await orthanc.stop();
    await prisma.case.deleteMany({ where: { patientName: { startsWith: "Resilience Patient" } } });
    await prisma.auditLog.deleteMany({ where: { userId: user.id } });
    await prisma.user.delete({ where: { id: user.id } });
    await prisma.$disconnect();
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  });

  const base = `http://127.0.0.1:${port}`;
  await until(async () => (await fetch(`${base}/api/branding`)).ok, "backend startup");
  const login = await fetch(`${base}/api/auth/login`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ username, password }),
  });
  assert.equal(login.status, 200);
  const cookie = login.headers.get("set-cookie").split(";")[0];
  const get = (p, init = {}) => fetch(`${base}${p}`, { ...init, headers: { Cookie: cookie, ...init.headers } });
  const upload = () => {
    const form = new FormData();
    form.set("patientName", "Resilience Patient Upload");
    form.set("modality", "MRI");
    form.set("bodyPart", "Brain");
    form.set("file", new Blob([randomBytes(2048)], { type: "application/zip" }), "study.zip");
    return fetch(`${base}/api/cases/upload`, { method: "POST", headers: { Cookie: cookie }, body: form });
  };
  /** Runs `fn`, returns its result and how long it took. */
  const timed = async (fn) => {
    const started = Date.now();
    const value = await fn();
    return { value, ms: Date.now() - started };
  };
  const expectJsonError = async (response, statuses, label) => {
    assert.ok(statuses.includes(response.status), `${label}: expected ${statuses}, got ${response.status}`);
    assert.match(response.headers.get("content-type") ?? "", /application\/json/, `${label}: JSON body`);
    const body = await response.json();
    assert.equal(typeof body.error, "string", `${label}: error message`);
    assert.ok(!body.error.includes("127.0.0.1"), `${label}: internal Orthanc address must not reach the client`);
    return body;
  };
  const stillHealthy = async (label) => {
    assert.equal(server.exitCode, null, `${label}: the backend process must still be running`);
    const worklist = await get("/api/cases?limit=5&view=counts");
    assert.equal(worklist.status, 200, `${label}: worklist`);
    const doctors = await get("/api/doctors");
    assert.equal(doctors.status, 200, `${label}: doctors`);
    const audit = await get("/api/audit-logs?limit=5");
    assert.equal(audit.status, 200, `${label}: audit log`);
    const fresh = await fetch(`${base}/api/auth/login`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ username, password }),
    });
    assert.equal(fresh.status, 200, `${label}: login`);
  };

  await t.test("hung Orthanc: PACS routes fail fast with clean 502/503 JSON, other routes keep working", async () => {
    orthanc.state.mode = "hang";

    const up = await timed(upload);
    await expectJsonError(up.value, [502], "upload");
    assert.ok(up.ms < TRANSFER_MS + 3000, `upload answered in ${up.ms} ms (limit ${TRANSFER_MS} ms + slack)`);
    assert.deepEqual(await readdir(uploads), [], "temporary ZIP removed after the timeout");

    const dl = await timed(() => get(`/api/cases/${linked.id}/download`));
    await expectJsonError(dl.value, [502], "download");
    assert.ok(dl.ms < TRANSFER_MS + 3000, `download answered in ${dl.ms} ms`);

    const viewer = await timed(() => get("/dicom-web/studies"));
    await expectJsonError(viewer.value, [502], "viewer proxy");
    assert.ok(viewer.ms < TRANSFER_MS + 3000, `viewer proxy answered in ${viewer.ms} ms`);

    const health = await timed(() => fetch(`${base}/health`));
    assert.equal(health.value.status, 503);
    const healthBody = await health.value.json();
    assert.equal(healthBody.status, "degraded");
    assert.equal(healthBody.services.database.ok, true);
    assert.equal(healthBody.services.orthanc.ok, false);
    assert.ok(health.ms < 5000, `health answered in ${health.ms} ms`);

    const stats = await timed(() => get("/api/admin/system-stats"));
    assert.equal(stats.value.status, 200, "admin system stats still answers");
    assert.ok(stats.ms < 15000, `system stats answered in ${stats.ms} ms`);

    await stillHealthy("while Orthanc hangs");
  });

  await t.test("Orthanc answering 503 is reported as a clean 502 and the ZIP is removed", async () => {
    orthanc.state.mode = "unavailable";
    await expectJsonError(await upload(), [502], "upload against 503");
    assert.deepEqual(await readdir(uploads), []);
    await expectJsonError(await get(`/api/cases/${linked.id}/download`), [502], "download against 503");
    await stillHealthy("while Orthanc answers 503");
  });

  await t.test("a download that stalls mid-stream is cut by the idle timeout; the server survives", async () => {
    orthanc.state.mode = "stall-body";
    const started = Date.now();
    let outcome = "completed";
    try {
      const response = await get(`/api/cases/${linked.id}/download`);
      assert.equal(response.status, 200);
      await response.arrayBuffer(); // must fail (connection cut) rather than wait forever
    } catch {
      outcome = "cut";
    }
    assert.equal(outcome, "cut", "the stalled download must be aborted, not left hanging");
    assert.ok(Date.now() - started < TRANSFER_MS + 5000, `stalled download ended after ${Date.now() - started} ms`);
    await stillHealthy("after a stalled download");
  });

  await t.test("Orthanc stopped entirely: connection refused gives 502/503 immediately", async () => {
    await orthanc.stop();
    const up = await timed(upload);
    await expectJsonError(up.value, [502], "upload (refused)");
    assert.ok(up.ms < 2000, `refused upload answered in ${up.ms} ms`);
    assert.deepEqual(await readdir(uploads), []);
    await expectJsonError(await get("/ohif/"), [502], "OHIF proxy (refused)");
    await expectJsonError(await get(`/api/cases/${linked.id}/download`), [502], "download (refused)");
    const health = await fetch(`${base}/health`);
    assert.equal(health.status, 503);
    await stillHealthy("with Orthanc stopped");
  });

  await t.test("the log contains no secrets", () => {
    assert.ok(!logs.includes(env.JWT_SECRET));
    assert.ok(!logs.includes(env.ORTHANC_WEBHOOK_SECRET));
    assert.ok(!logs.includes(password));
  });

  await t.test("a second instance on a busy port exits with code 1 instead of becoming a zombie", async () => {
    const duplicate = start({ ORTHANC_URL: `http://127.0.0.1:${deadPort}` }, port);
    const code = await Promise.race([
      new Promise((resolve) => duplicate.once("exit", resolve)),
      wait(8000).then(() => "still running"),
    ]);
    if (code === "still running") duplicate.kill();
    assert.equal(code, 1, "EADDRINUSE must end the process with a non-zero exit code");
    assert.equal(server.exitCode, null, "the first instance is unaffected");
  });
});
