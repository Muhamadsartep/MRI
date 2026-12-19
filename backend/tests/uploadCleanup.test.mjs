// End-to-end temp-file lifecycle for POST /api/cases/upload. It needs a migrated, disposable PostgreSQL database:
//   RIS_TEST_DATABASE_URL=postgresql://user@127.0.0.1:5432/ris_test node --test tests/uploadCleanup.test.mjs
// The backend is started from dist/ with an isolated temp folder, DATA_DIR and a mock Orthanc; no real .env is read.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtemp, mkdir, readdir, rm, utimes, writeFile } from "node:fs/promises";
import { createServer as createHttpServer } from "node:http";
import { createServer as createNetServer, connect } from "node:net";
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
  for (let i = 0; i < 100; i++) {
    const value = await check().catch(() => false);
    if (value) return value;
    await wait(100);
  }
  throw new Error(`Timed out: ${label}`);
}

test("ZIP upload temp-file lifecycle", { skip }, async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "ris-upload-lifecycle-"));
  const tmp = path.join(root, "tmp");
  const uploads = path.join(tmp, "ris-uploads");
  await mkdir(uploads, { recursive: true });
  const now = Date.now();
  const stale = path.join(uploads, "1700000000000-1.zip");
  const fresh = path.join(uploads, "1700000000001-2.zip");
  await writeFile(stale, "orphan");
  await writeFile(fresh, "in progress");
  await utimes(stale, new Date(now - 3 * 3_600_000), new Date(now - 3 * 3_600_000));
  await utimes(fresh, new Date(now - 10 * 60_000), new Date(now - 10 * 60_000));

  let orthancMode = "ok";
  const orthanc = createHttpServer((req, res) => {
    req.resume();
    req.on("end", () => {
      res.setHeader("Content-Type", "application/json");
      if (req.method === "POST" && req.url === "/instances") {
        if (orthancMode === "fail") return res.writeHead(500).end(JSON.stringify({ Message: "mock failure" }));
        return res.end(JSON.stringify([{ ID: "instance-1", ParentStudy: "aaaaaaaa-bbbbbbbb-cccccccc-dddddddd-eeeeeeee" }]));
      }
      if (req.url === "/studies/aaaaaaaa-bbbbbbbb-cccccccc-dddddddd-eeeeeeee") {
        return res.end(JSON.stringify({
          ID: "aaaaaaaa-bbbbbbbb-cccccccc-dddddddd-eeeeeeee",
          MainDicomTags: { StudyInstanceUID: `1.2.826.${randomBytes(6).readUIntBE(0, 6)}`, StudyDescription: "Mock" },
        }));
      }
      if (req.url === "/studies/aaaaaaaa-bbbbbbbb-cccccccc-dddddddd-eeeeeeee/statistics") return res.end(JSON.stringify({ CountSeries: 1, CountInstances: 1 }));
      res.writeHead(404).end("{}");
    });
  });
  await new Promise((resolve) => orthanc.listen(0, "127.0.0.1", resolve));

  const port = await freePort();
  const password = randomBytes(12).toString("hex");
  const env = {
    ...process.env,
    DOTENV_CONFIG_PATH: path.join(root, "unused.env"),
    DATABASE_URL: databaseUrl,
    ORTHANC_URL: `http://127.0.0.1:${orthanc.address().port}`,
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
  const username = `cleanup_${randomBytes(4).toString("hex")}`;
  const user = await prisma.user.create({
    data: { username, fullName: "Cleanup Test", role: "STAFF", passwordHash: await bcrypt.hash(password, 10) },
  });
  const server = spawn(process.execPath, ["dist/index.js"], { env, stdio: ["ignore", "ignore", "inherit"] });
  t.after(async () => {
    if (server.exitCode === null) await new Promise((resolve) => { server.once("exit", resolve); server.kill(); });
    orthanc.close();
    await prisma.case.deleteMany({ where: { patientName: { startsWith: "Cleanup Patient" } } });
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

  await t.test("startup cleanup removes the orphaned ZIP and keeps the recent one", async () => {
    await until(async () => !(await readdir(uploads)).includes(path.basename(stale)), "orphan removal");
    assert.deepEqual(await readdir(uploads), [path.basename(fresh)]);
  });
  await rm(fresh);

  const upload = (fields) => {
    const form = new FormData();
    for (const [key, value] of Object.entries(fields)) form.set(key, value);
    form.set("file", new Blob([randomBytes(2048)], { type: "application/zip" }), "study.zip");
    return fetch(`${base}/api/cases/upload`, { method: "POST", headers: { Cookie: cookie }, body: form });
  };
  const valid = { patientName: "Cleanup Patient", modality: "MRI", bodyPart: "Brain" };

  await t.test("a successful upload deletes its temporary ZIP", async () => {
    const response = await upload(valid);
    assert.equal(response.status, 201, await response.text());
    assert.deepEqual(await readdir(uploads), []);
  });
  await t.test("an Orthanc failure answers 502 and deletes the temporary ZIP", async () => {
    orthancMode = "fail";
    const response = await upload({ ...valid, patientName: "Cleanup Patient 2" });
    assert.equal(response.status, 502);
    assert.deepEqual(await readdir(uploads), []);
    orthancMode = "ok";
  });
  await t.test("a validation failure deletes the temporary ZIP", async () => {
    const response = await upload({ modality: "MRI", bodyPart: "Brain" });
    assert.equal(response.status, 400);
    assert.deepEqual(await readdir(uploads), []);
  });
  await t.test("a client that disconnects mid-upload leaves no temporary ZIP", async () => {
    const boundary = "----cleanup";
    const head = `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="study.zip"\r\n` +
      "Content-Type: application/zip\r\n\r\n";
    const socket = connect(port, "127.0.0.1");
    await new Promise((resolve) => socket.once("connect", resolve));
    socket.write(`POST /api/cases/upload HTTP/1.1\r\nHost: localhost\r\nCookie: ${cookie}\r\n` +
      `Content-Type: multipart/form-data; boundary=${boundary}\r\nContent-Length: 5000000\r\n\r\n${head}`);
    socket.write(randomBytes(4096));
    await until(async () => (await readdir(uploads)).length === 1, "partial file written");
    socket.destroy();
    await until(async () => (await readdir(uploads)).length === 0, "partial file removed");
  });
});
