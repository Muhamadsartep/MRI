// Authorization / IDOR / public-endpoint audit against the real built server. Needs a migrated, disposable PostgreSQL:
//   RIS_TEST_DATABASE_URL=postgresql://user@127.0.0.1:5432/ris_test node --test tests/accessControl.test.mjs
// A fake Orthanc records every request that reaches it, the backend runs from dist/ with an isolated DATA_DIR and
// its own throwaway secrets, and no real .env is read. Every account and case is created (and removed) by the test.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import http, { createServer } from "node:http";
import { createServer as createNetServer } from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { setTimeout as wait } from "node:timers/promises";

const databaseUrl = process.env.RIS_TEST_DATABASE_URL;
const skip = databaseUrl ? false : "set RIS_TEST_DATABASE_URL to a migrated disposable database";

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), randomBytes(64)]);
const ORTHANC_ID = "aaaaaaaa-bbbbbbbb-cccccccc-dddddddd-eeeeeeee";

async function freePort() {
  const probe = createNetServer();
  await new Promise((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const { port } = probe.address();
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

test("authorization, IDOR and public-endpoint safety", { skip }, async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "ris-acl-"));
  const tag = randomBytes(3).toString("hex");
  const jwt = randomBytes(32).toString("hex");
  const webhook = randomBytes(24).toString("hex");

  const orthancSeen = [];
  const orthanc = createServer((req, res) => {
    orthancSeen.push(`${req.method} ${req.url}`);
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end("[]");
  });
  await new Promise((resolve) => orthanc.listen(0, "127.0.0.1", resolve));

  const dataDir = path.join(root, "data");
  const baseEnv = {
    ...process.env,
    DOTENV_CONFIG_PATH: path.join(root, "unused.env"),
    DATABASE_URL: databaseUrl,
    ORTHANC_URL: `http://127.0.0.1:${orthanc.address().port}`,
    JWT_SECRET: jwt,
    ORTHANC_WEBHOOK_SECRET: webhook,
    DATA_DIR: dataDir,
    NAS_BACKUP_DIR: "",
    TMPDIR: root, TMP: root, TEMP: root,
  };
  for (const name of ["TRUST_PROXY", "COOKIE_SECURE", "CSP_MODE", "CORS_ORIGIN", "EXTRA_CORS_ORIGINS", "NODE_ENV"]) delete baseEnv[name];
  Object.assign(process.env, { DOTENV_CONFIG_PATH: baseEnv.DOTENV_CONFIG_PATH, DATABASE_URL: databaseUrl, JWT_SECRET: jwt,
    ORTHANC_WEBHOOK_SECRET: webhook, DATA_DIR: dataDir, NODE_ENV: "production" });
  const { prisma } = await import("../dist/db.js");
  const bcrypt = (await import("bcryptjs")).default;

  const password = `Good-${randomBytes(9).toString("hex")}`;
  const passwordHash = await bcrypt.hash(password, 10);
  const mkUser = (suffix, role, extra = {}) =>
    prisma.user.create({ data: { username: `a${tag}_${suffix}`, fullName: `Acl ${suffix}`, role, passwordHash, ...extra } });
  const admin = await mkUser("admin", "ADMIN");
  const staff = await mkUser("staff", "STAFF");
  const docA = await mkUser("doca", "DOCTOR", { medicalTitle: "Consultant Radiologist" });
  const docB = await mkUser("docb", "DOCTOR");
  const users = [admin, staff, docA, docB];

  const caseIds = [];
  const mkCase = async (data) => {
    const row = await prisma.case.create({
      data: { patientName: "Test Patient", modality: "MRI", bodyPart: "Brain", price: 50000, finalPrice: 50000,
        patientPhone: "07701234567", orthancStudyId: ORTHANC_ID, ...data },
    });
    caseIds.push(row.id);
    return row;
  };

  const port = await freePort();
  const child = spawn(process.execPath, ["dist/index.js"], {
    env: { ...baseEnv, PORT: String(port), NODE_ENV: "production" }, stdio: ["ignore", "ignore", "ignore"],
  });
  const base = `http://127.0.0.1:${port}`;
  const webhookStudyPrefix = `1.2.826.0.1.${Date.now()}`;

  t.after(async () => {
    if (child.exitCode === null) await new Promise((resolve) => { child.once("exit", resolve); child.kill(); });
    orthanc.close();
    const mine = { OR: [{ id: { in: caseIds } }, { studyInstanceUid: { startsWith: webhookStudyPrefix } }] };
    const all = await prisma.case.findMany({ where: mine, select: { id: true } });
    const ids = all.map((c) => c.id);
    await prisma.caseAttachment.deleteMany({ where: { caseId: { in: ids } } });
    await prisma.caseAddendum.deleteMany({ where: { caseId: { in: ids } } });
    await prisma.case.deleteMany({ where: { id: { in: ids } } });
    await prisma.auditLog.deleteMany({
      where: { OR: [{ userName: { startsWith: `a${tag}_` } }, { userId: { in: users.map((u) => u.id) } }, { targetId: { in: ids } }] },
    });
    await prisma.user.deleteMany({ where: { id: { in: users.map((u) => u.id) } } });
    await prisma.$disconnect();
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  });

  for (let i = 0; ; i++) {
    if (i > 150) throw new Error("backend did not start");
    try { if ((await fetch(`${base}/health`)).ok) break; } catch { /* not up yet */ }
    await wait(100);
  }

  /** Raw HTTP so that `..`, `%2e%2e` and backslashes reach the server exactly as written (fetch would normalise them). */
  const call = (method, rawPath, { cookie, json, headers = {} } = {}) => new Promise((resolve, reject) => {
    const payload = json === undefined ? null : Buffer.from(JSON.stringify(json));
    const req = http.request({
      host: "127.0.0.1", port, method, path: rawPath,
      headers: { ...(cookie ? { Cookie: cookie } : {}), ...(payload ? { "Content-Type": "application/json", "Content-Length": payload.length } : {}), ...headers },
    }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => {
        const raw = Buffer.concat(chunks);
        resolve({ status: res.statusCode, headers: res.headers, raw, text: raw.toString("utf8"),
          get json() { return JSON.parse(raw.toString("utf8")); } });
      });
    });
    req.on("error", reject);
    if (payload) req.write(payload);
    req.end();
  });

  const login = async (user) => {
    const res = await fetch(`${base}/api/auth/login`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ username: user.username, password }),
    });
    assert.equal(res.status, 200, `login ${user.username}`);
    const raw = res.headers.getSetCookie().find((c) => c.startsWith("ris_token="));
    assert.ok(raw);
    return raw.split(";")[0];
  };
  const cAdmin = await login(admin);
  const cStaff = await login(staff);
  const cA = await login(docA);
  const cB = await login(docB);

  const png = (name = "stamp.png") => {
    const form = new FormData();
    form.set("file", new Blob([PNG], { type: "image/png" }), name);
    return form;
  };
  const upload = (cookie, userId) => fetch(`${base}/api/users/${userId}/signature`, { method: "POST", headers: { Cookie: cookie }, body: png() });

  // Seed. Doctor A owns a stamp so the public report can show it.
  assert.equal((await upload(cA, docA.id)).status, 201);
  const caseA = await mkCase({ assignedDoctorId: docA.id, clinicalNotes: "Headache for two weeks" });
  const caseB = await mkCase({ assignedDoctorId: docB.id });
  const caseSigned = await mkCase({
    assignedDoctorId: docA.id, status: "REPORTED", reportText: "Normal MRI of the brain.", doctorName: "Dr A", lockedAt: new Date(),
    reportedAt: new Date(), reportToken: randomBytes(24).toString("base64url"), signedById: docA.id, patientCode: "PC-1",
    clinicalNotes: "Headache for two weeks", referringDoctor: "Dr Ref", patientAge: 41, patientGender: "Female",
  });
  await prisma.caseAddendum.create({ data: { caseId: caseSigned.id, text: "Late note", doctorId: docA.id, doctorName: "Dr A" } });
  const caseUnsignedWithToken = await mkCase({ assignedDoctorId: docA.id, reportToken: randomBytes(24).toString("base64url") });
  const caseBadStudy = await mkCase({ assignedDoctorId: docA.id, orthancStudyId: "../patients" });
  const caseSignDoc = await mkCase({ assignedDoctorId: docA.id });

  const attach = async (cookie, caseId, name = "scan.png") => {
    const form = new FormData();
    form.append("files", new Blob([PNG], { type: "image/png" }), name);
    return fetch(`${base}/api/cases/${caseId}/attachments`, { method: "POST", headers: { Cookie: cookie }, body: form });
  };
  const uploaded = await attach(cStaff, caseA.id);
  assert.equal(uploaded.status, 201);
  const attachmentId = (await uploaded.json()).items[0].id;

  const reportBody = { reportText: "Findings: none.", doctorName: "Dr A - Radiologist" };
  const id = { A: caseA.id, B: caseB.id, S: caseSigned.id };

  await t.test("unauthenticated requests get 401 on every protected route family", async () => {
    const routes = [
      ["GET", "/api/auth/me"], ["GET", "/api/auth/shift-summary"],
      ["GET", "/api/cases"], ["POST", "/api/cases/upload"], ["GET", `/api/cases/${id.A}`], ["PATCH", `/api/cases/${id.A}`],
      ["DELETE", `/api/cases/${id.A}`], ["GET", `/api/cases/${id.A}/priors`], ["GET", `/api/cases/${id.A}/download`],
      ["PATCH", `/api/cases/${id.A}/report`], ["PUT", `/api/cases/${id.A}/report`], ["POST", `/api/cases/${id.A}/addendums`],
      ["PATCH", `/api/cases/${id.A}/print`],
      ["GET", `/api/cases/${id.A}/attachments`], ["POST", `/api/cases/${id.A}/attachments`],
      ["GET", `/api/cases/${id.A}/attachments/${attachmentId}/file`], ["DELETE", `/api/cases/${id.A}/attachments/${attachmentId}`],
      ["GET", "/api/doctors"], ["GET", "/api/exam-catalog"], ["POST", "/api/exam-catalog"], ["PATCH", "/api/exam-catalog/abcdefgh"],
      ["DELETE", "/api/exam-catalog/abcdefgh"], ["GET", "/api/report-templates"], ["POST", "/api/report-templates"],
      ["PUT", "/api/report-templates/abcdefgh"], ["DELETE", "/api/report-templates/abcdefgh"],
      ["GET", "/api/accounting"], ["GET", "/api/accounting/summary"], ["GET", "/api/audit-logs"],
      ["GET", "/api/users"], ["POST", "/api/users"], ["PATCH", `/api/users/${docA.id}`],
      ["POST", `/api/users/${docA.id}/signature`], ["DELETE", `/api/users/${docA.id}/signature`],
      ["GET", "/api/admin/settings"], ["PUT", "/api/admin/settings"], ["GET", "/api/admin/system-stats"], ["GET", "/api/admin/backup"],
      ["GET", "/api/admin/backup/archive"], ["GET", "/api/admin/nas-backup/status"], ["GET", "/api/admin/nas-backup/history"],
      ["POST", "/api/admin/nas-backup/run"], ["GET", "/api/admin/nas-backup/snapshots/2026-12-20_000000_000/download"],
      ["POST", "/api/admin/branding/header"], ["DELETE", "/api/admin/branding/footer"], ["PUT", "/api/branding"],
      ["GET", `/api/public/signatures/${docA.id}`],
      ["GET", "/ohif/viewer"], ["GET", "/dicom-web/studies"], ["GET", "/wado?requestType=WADO"], ["POST", "/dicom-web/studies"],
      ["DELETE", "/dicom-web/studies/1.2.3"], ["GET", "/ohif/../studies"],
    ];
    const before = orthancSeen.length;
    for (const [method, url] of routes) {
      const res = await call(method, url);
      assert.equal(res.status, 401, `${method} ${url} -> ${res.status} ${res.text.slice(0, 80)}`);
    }
    assert.equal(orthancSeen.length, before, "nothing reached Orthanc without a login");

    // A forged / expired / wrong-secret cookie is no better than none.
    const forged = await call("GET", "/api/cases", { cookie: "ris_token=not.a.jwt" });
    assert.equal(forged.status, 401);
    const { default: jsonwebtoken } = await import("jsonwebtoken");
    const wrongKey = jsonwebtoken.sign({ sub: admin.id, role: "ADMIN" }, "x".repeat(40));
    assert.equal((await call("GET", "/api/users", { cookie: `ris_token=${wrongKey}` })).status, 401);
  });

  await t.test("STAFF cannot sign, addend, download, view priors, or reach admin / accounting / user management (403)", async () => {
    const addendum = { text: "x" };
    const routes = [
      ["GET", `/api/cases/${id.A}/priors`], ["GET", `/api/cases/${id.A}/download`],
      ["PATCH", `/api/cases/${id.A}/report`, reportBody], ["PUT", `/api/cases/${id.A}/report`, reportBody],
      ["POST", `/api/cases/${id.S}/addendums`, addendum],
      ["GET", "/api/report-templates"], ["POST", "/api/report-templates", { name: "x", body: "y" }],
      ["GET", "/api/accounting"], ["GET", "/api/audit-logs"],
      ["GET", "/api/users"], ["POST", "/api/users", {}], ["PATCH", `/api/users/${docA.id}`, { active: false }],
      ["POST", `/api/users/${docA.id}/signature`], ["DELETE", `/api/users/${docA.id}/signature`],
      ["GET", "/api/admin/settings"], ["PUT", "/api/admin/settings", {}], ["GET", "/api/admin/system-stats"], ["GET", "/api/admin/backup"],
      ["GET", "/api/admin/backup/archive"], ["GET", "/api/admin/nas-backup/status"], ["GET", "/api/admin/nas-backup/history"],
      ["POST", "/api/admin/nas-backup/run"], ["GET", "/api/admin/nas-backup/snapshots/2026-12-20_000000_000/download"],
      ["POST", "/api/admin/branding/header"], ["DELETE", "/api/admin/branding/header"], ["PUT", "/api/branding", {}],
      ["POST", "/api/exam-catalog", {}], ["PATCH", "/api/exam-catalog/abcdefgh", {}], ["DELETE", "/api/exam-catalog/abcdefgh"],
    ];
    for (const [method, url, json] of routes) {
      const res = await call(method, url, { cookie: cStaff, json });
      assert.equal(res.status, 403, `${method} ${url} -> ${res.status} ${res.text.slice(0, 80)}`);
    }
    // The case was not signed by the attempts above.
    const row = await prisma.case.findUnique({ where: { id: id.A } });
    assert.equal(row.lockedAt, null);
    assert.equal(row.status, "PENDING");
  });

  await t.test("STAFF cannot delete a finalized case or its attachments; DOCTOR cannot delete or edit cases at all", async () => {
    const att = await prisma.caseAttachment.create({
      data: { caseId: id.S, originalName: "x.png", mimeType: "image/png", sizeBytes: 10, storedName: `${randomBytes(16).toString("hex")}.png` },
    });
    assert.equal((await call("DELETE", `/api/cases/${id.S}/attachments/${att.id}`, { cookie: cStaff })).status, 403);
    assert.equal((await call("DELETE", `/api/cases/${id.S}`, { cookie: cStaff })).status, 403);
    assert.ok(await prisma.case.findUnique({ where: { id: id.S } }), "the signed case survived");
    assert.ok(await prisma.caseAttachment.findUnique({ where: { id: att.id } }), "its attachment survived");
    await prisma.caseAttachment.delete({ where: { id: att.id } });

    for (const [method, url, json] of [
      ["POST", "/api/cases/upload"], ["PATCH", `/api/cases/${id.A}`, { price: 1 }], ["DELETE", `/api/cases/${id.A}`],
      ["PATCH", `/api/cases/${id.A}/print`], ["DELETE", `/api/cases/${id.A}/attachments/${attachmentId}`],
      ["GET", "/api/accounting"], ["GET", "/api/accounting/summary"], ["GET", "/api/audit-logs"], ["GET", "/api/users"],
      ["GET", "/api/admin/settings"], ["GET", "/api/admin/backup"], ["GET", "/api/admin/backup/archive"],
      ["GET", "/api/admin/nas-backup/history"], ["POST", "/api/admin/nas-backup/run"], ["PUT", "/api/branding", {}],
      ["POST", "/api/exam-catalog", {}], ["GET", "/api/auth/shift-summary"],
    ]) {
      const res = await call(method, url, { cookie: cA, json });
      assert.equal(res.status, 403, `${method} ${url} -> ${res.status}`);
    }
    assert.ok(await prisma.case.findUnique({ where: { id: id.A } }));
  });

  await t.test("a DOCTOR cannot read, sign, addend, download or attach to another radiologist's case (403)", async () => {
    for (const [method, url, json] of [
      ["GET", `/api/cases/${id.B}`], ["GET", `/api/cases/${id.B}/priors`], ["GET", `/api/cases/${id.B}/download`],
      ["PATCH", `/api/cases/${id.B}/report`, reportBody], ["PUT", `/api/cases/${id.B}/report`, reportBody],
      ["POST", `/api/cases/${id.B}/addendums`, { text: "hijack" }],
      ["GET", `/api/cases/${id.B}/attachments`], ["GET", `/api/cases/${id.B}/attachments/${attachmentId}/file`],
    ]) {
      const res = await call(method, url, { cookie: cA, json });
      assert.equal(res.status, 403, `${method} ${url} -> ${res.status} ${res.text.slice(0, 80)}`);
    }
    const form = new FormData();
    form.append("files", new Blob([PNG], { type: "image/png" }), "x.png");
    assert.equal((await fetch(`${base}/api/cases/${id.B}/attachments`, { method: "POST", headers: { Cookie: cA }, body: form })).status, 403);
    assert.equal((await prisma.case.findUnique({ where: { id: id.B } })).lockedAt, null);
    assert.equal(await prisma.caseAttachment.count({ where: { caseId: id.B } }), 0);

    // And the other way round: B cannot touch A's attachments either (the attachment id belongs to case A).
    assert.equal((await call("GET", `/api/cases/${id.A}/attachments/${attachmentId}/file`, { cookie: cB })).status, 403);
    // An attachment id of one case is not reachable through another case the caller may open.
    assert.equal((await call("GET", `/api/cases/${id.B}/attachments/${attachmentId}/file`, { cookie: cAdmin })).status, 404);
  });

  await t.test("a DOCTOR may only change their own signature; ADMIN may change a radiologist's; staff accounts have none", async () => {
    assert.equal((await upload(cB, docA.id)).status, 403, "B cannot replace A's stamp");
    assert.equal((await call("DELETE", `/api/users/${docA.id}/signature`, { cookie: cB })).status, 403, "B cannot delete A's stamp");
    assert.equal((await call("DELETE", `/api/users/${admin.id}/signature`, { cookie: cA })).status, 403);
    assert.ok((await prisma.user.findUnique({ where: { id: docA.id } })).signaturePath, "A's stamp is intact");

    assert.equal((await upload(cB, docB.id)).status, 201, "own signature is fine");
    assert.equal((await upload(cAdmin, docA.id)).status, 201, "ADMIN may manage any radiologist's stamp");
    assert.equal((await upload(cAdmin, staff.id)).status, 400, "a reception account cannot carry a stamp");
    assert.equal((await upload(cAdmin, "ckdoesnotexist0000")).status, 404);
    assert.equal((await call("DELETE", `/api/users/${docB.id}/signature`, { cookie: cB })).status, 200);
  });

  await t.test("signing: the assigned doctor signs once; the report is then locked and only addenda follow", async () => {
    const res = await call("PATCH", `/api/cases/${caseSignDoc.id}/report`, { cookie: cA, json: reportBody });
    assert.equal(res.status, 200);
    const signed = await prisma.case.findUnique({ where: { id: caseSignDoc.id } });
    assert.equal(signed.signedById, docA.id);
    assert.ok(signed.lockedAt);
    assert.equal((await call("PUT", `/api/cases/${caseSignDoc.id}/report`, { cookie: cA, json: reportBody })).status, 403, "no second signature");
    assert.equal((await call("PATCH", `/api/cases/${caseSignDoc.id}`, { cookie: cStaff, json: { reportText: "x" } })).status, 403);
    assert.equal((await call("POST", `/api/cases/${caseSignDoc.id}/addendums`, { cookie: cB, json: { text: "no" } })).status, 403);
    assert.equal((await call("POST", `/api/cases/${caseSignDoc.id}/addendums`, { cookie: cA, json: { text: "ok" } })).status, 201);
    // A generated token is 192 bits of URL-safe randomness and unique per case.
    assert.match(signed.reportToken, /^[A-Za-z0-9_-]{32}$/);
    assert.notEqual(signed.reportToken, caseSigned.reportToken);
    const other = await call("PATCH", `/api/cases/${id.A}/report`, { cookie: cA, json: reportBody });
    assert.equal(other.status, 200);
    const second = await prisma.case.findUnique({ where: { id: id.A }, select: { reportToken: true } });
    assert.notEqual(second.reportToken, signed.reportToken);
  });

  await t.test("DOCTOR payloads carry no billing, phone or report-token data; STAFF still gets them", async () => {
    const hidden = ["price", "discount", "finalPrice", "paymentStatus", "paidAmount", "patientPhone", "reportToken"];
    const one = await call("GET", `/api/cases/${id.S}`, { cookie: cA });
    assert.equal(one.status, 200);
    for (const field of hidden) assert.equal(field in one.json, false, `doctor GET /:id leaks ${field}`);
    assert.equal(one.json.reportText, "Normal MRI of the brain.");

    const list = await call("GET", "/api/cases?pageSize=50", { cookie: cA });
    assert.equal(list.status, 200);
    const rows = list.json.items;
    assert.ok(rows.length > 0);
    for (const row of rows) for (const field of hidden) assert.equal(field in row, false, `doctor list leaks ${field}`);
    assert.ok(!rows.some((row) => row.id === id.B), "doctor A's worklist excludes doctor B's case");

    const addendum = await call("POST", `/api/cases/${caseSignDoc.id}/addendums`, { cookie: cA, json: { text: "second" } });
    assert.equal(addendum.status, 201);
    for (const field of hidden) assert.equal(field in addendum.json, false, `doctor addendum response leaks ${field}`);

    const staffView = await call("GET", `/api/cases/${id.S}`, { cookie: cStaff });
    assert.equal(staffView.status, 200);
    assert.equal(staffView.json.price, 50000);
    assert.equal(staffView.json.patientPhone, "07701234567");
    assert.equal(staffView.json.reportToken, caseSigned.reportToken);
  });

  await t.test("malformed ids are rejected cleanly (400/404, never a 500) and never reach the database", async () => {
    const bad = ["%00", "..%2f..%2fetc%2fpasswd", "a%5Cb", "%E2%80%AE", "x".repeat(200), "a%20b", "%"];
    for (const value of bad) {
      for (const [method, url, expect] of [
        ["GET", `/api/cases/${value}`, 400], ["PATCH", `/api/cases/${value}/report`, 400], ["DELETE", `/api/cases/${value}`, 400],
        ["GET", `/api/cases/${id.A}/attachments/${value}/file`, 404], ["DELETE", `/api/cases/${id.A}/attachments/${value}`, 404],
      ]) {
        const res = await call(method, url, { cookie: cAdmin, json: method === "PATCH" ? reportBody : undefined });
        assert.ok(res.status === expect || (value === "%" && res.status === 400), `${method} ${url} -> ${res.status}`);
      }
      assert.equal((await call("PATCH", `/api/users/${value}`, { cookie: cAdmin, json: { active: true } })).status, 400, `users/${value}`);
      assert.equal((await call("DELETE", `/api/users/${value}/signature`, { cookie: cAdmin })).status, 400, `signature/${value}`);
      const pub = (await call("GET", `/api/public/signatures/${value}`, { cookie: cStaff })).status;
      assert.ok(pub === 404 || (value === "%" && pub === 400), `public signature ${value} -> ${pub}`);
    }
    assert.equal((await call("DELETE", "/api/exam-catalog/%00", { cookie: cAdmin })).status, 400);
    assert.equal((await call("DELETE", "/api/report-templates/%00", { cookie: cA })).status, 400);
  });

  await t.test("stored file names are never trusted: a tampered database row cannot read or serve files outside the data dirs", async () => {
    const hostile = await prisma.caseAttachment.create({
      data: { caseId: id.A, originalName: "passwd.png", mimeType: "image/png", sizeBytes: 10, storedName: "../../../../etc/passwd" },
    });
    const res = await call("GET", `/api/cases/${id.A}/attachments/${hostile.id}/file`, { cookie: cAdmin });
    assert.ok([404, 410, 500].includes(res.status) && res.status !== 200, `status ${res.status}`);
    assert.ok(!/root:|\[extensions\]|\[fonts\]/i.test(res.text), "no system file content");
    await prisma.caseAttachment.delete({ where: { id: hostile.id } });

    // Real attachment still downloads, with the hardening headers.
    const good = await call("GET", `/api/cases/${id.A}/attachments/${attachmentId}/file`, { cookie: cStaff });
    assert.equal(good.status, 200);
    assert.deepEqual(good.raw, PNG);
    assert.equal(good.headers["x-content-type-options"], "nosniff");
    assert.match(good.headers["cache-control"], /no-store/);

    const victim = await prisma.user.create({ data: { username: `a${tag}_victim`, fullName: "Victim", role: "DOCTOR", passwordHash, signaturePath: "../../../../etc/passwd" } });
    users.push(victim);
    const stamp = await call("GET", `/api/public/signatures/${victim.id}`, { cookie: cStaff });
    assert.equal(stamp.status, 404);
    for (const kind of ["..%2f..%2fetc%2fpasswd", "%2e%2e", "header%00", "HEADER", "header/../footer", "x"]) {
      assert.equal((await call("GET", `/api/public/branding/${kind}`)).status, 404, kind);
    }
    assert.equal((await call("POST", "/api/admin/branding/..%2fx", { cookie: cAdmin })).status, 404);
  });

  await t.test("deleting a case never forwards a tampered Orthanc study reference to Orthanc", async () => {
    const before = orthancSeen.length;
    const res = await call("DELETE", `/api/cases/${caseBadStudy.id}`, { cookie: cAdmin });
    assert.equal(res.status, 200);
    assert.equal(res.json.orthancDeleted, false);
    assert.deepEqual(orthancSeen.slice(before), [], "no request was made to Orthanc");

    const dl = await prisma.case.create({ data: { patientName: "Bad Study", modality: "MRI", bodyPart: "Brain", assignedDoctorId: docA.id, orthancStudyId: "../system" } });
    caseIds.push(dl.id);
    const download = await call("GET", `/api/cases/${dl.id}/download`, { cookie: cA });
    assert.equal(download.status, 404);
    assert.deepEqual(orthancSeen.slice(before), [], "download did not reach Orthanc either");
  });

  await t.test("public report: unguessable tokens, exact minimal payload, no internal identifiers", async () => {
    const token = caseSigned.reportToken;
    const res = await call("GET", `/api/public/reports/${token}`);
    assert.equal(res.status, 200);
    assert.equal(res.headers["cache-control"], "no-store");
    assert.match(res.headers["x-robots-tag"], /noindex/);
    const body = res.json;
    assert.deepEqual(Object.keys(body).sort(), [
      "accession", "addendums", "bodyPart", "branding", "clinicalHistory", "createdAt", "lockedAt", "modality", "patientAge", "patientCode",
      "patientName", "patientSex", "referringDoctor", "reportText", "signedBy", "signer", "studyDescription",
    ].sort());
    assert.deepEqual(Object.keys(body.signer).sort(), ["fullName", "medicalTitle", "signatureUrl"]);
    assert.deepEqual(Object.keys(body.addendums[0]).sort(), ["createdAt", "doctorName", "text"]);
    assert.equal(body.signer.fullName, docA.fullName);
    assert.equal(body.signer.medicalTitle, "Consultant Radiologist");
    assert.equal(body.signedBy, "Dr A");
    assert.equal(body.reportText, "Normal MRI of the brain.");

    const dump = res.text;
    for (const secret of [
      docA.id, docA.username, caseSigned.id, ORTHANC_ID, "07701234567", "50000", "passwordHash", passwordHash, "$2a$", "$2b$",
      "orthancStudyId", "reportToken", "signedById", "assignedDoctorId", "paymentStatus", "uploadedById", "signaturePath",
    ]) assert.ok(!dump.includes(secret), `public payload leaks ${secret}`);
    assert.ok(!dump.includes(`"id"`), "no id fields at all");

    // The stamp is served by report token, never by user id, and only as a PNG/JPG.
    assert.ok(body.signer.signatureUrl.startsWith(`/api/public/reports/${token}/signature`));
    const stamp = await call("GET", body.signer.signatureUrl);
    assert.equal(stamp.status, 200);
    assert.equal(stamp.headers["content-type"], "image/png");
    assert.equal(stamp.headers["x-content-type-options"], "nosniff");
    assert.match(stamp.headers["cache-control"], /private/);
    assert.equal(stamp.raw.subarray(0, 4).toString("hex"), "89504e47");

    // Unsigned report (even with a token), unknown, malformed and hostile tokens are all the same plain 404.
    const unsigned = await call("GET", `/api/public/reports/${caseUnsignedWithToken.reportToken}`);
    const unknown = await call("GET", `/api/public/reports/${randomBytes(24).toString("base64url")}`);
    assert.equal(unsigned.status, 404);
    assert.equal(unknown.status, 404);
    assert.equal(unsigned.text, unknown.text, "unsigned and unknown are indistinguishable");
    for (const bad of ["short", "x".repeat(300), "..%2f..%2fetc", "%00", encodeURIComponent("' OR 1=1 --"), caseSigned.id]) {
      assert.equal((await call("GET", `/api/public/reports/${bad}`)).status, 404, bad);
    }
    assert.equal((await call("GET", `/api/public/reports/${caseUnsignedWithToken.reportToken}/signature`)).status, 404);
    assert.equal((await call("GET", `/api/public/reports/${randomBytes(24).toString("base64url")}/signature`)).status, 404);

    // Writes are impossible and listing is not offered.
    for (const method of ["POST", "PUT", "PATCH", "DELETE"]) assert.equal((await call(method, `/api/public/reports/${token}`)).status, 404, method);
    assert.equal((await call("GET", "/api/public/reports")).status, 404);
    assert.equal((await call("GET", "/api/public/reports/")).status, 404);
  });

  await t.test("the signature-by-user-id route is login-only (401 anonymous, 200 signed-in)", async () => {
    assert.equal((await call("GET", `/api/public/signatures/${docA.id}`)).status, 401);
    const ok = await call("GET", `/api/public/signatures/${docA.id}`, { cookie: cStaff });
    assert.equal(ok.status, 200);
    assert.match(ok.headers["cache-control"], /private/);
    assert.equal((await call("GET", `/api/public/signatures/${staff.id}`, { cookie: cStaff })).status, 404, "no stamp on file");
  });

  await t.test("viewer proxy: traversal and Orthanc path injection never reach Orthanc; read-only; STOW only for radiologists", async () => {
    const before = orthancSeen.length;
    const evil = [
      "/ohif/../studies/" + ORTHANC_ID, "/ohif/..", "/dicom-web/../patients", "/wado/../instances", "/ohif/%2e%2e/system",
      "/ohif/%2E%2E/studies", "/ohif/..%2fstudies", "/ohif/a%2fb", "/ohif/a%5cb", "/ohif/a%00b", "/ohif//studies", "/ohif/%zz",
    ];
    for (const who of [cStaff, cA, cAdmin]) {
      for (const url of evil) {
        const res = await call("GET", url, { cookie: who });
        assert.equal(res.status, 400, `${url} -> ${res.status}`);
      }
    }
    // Absolute-form request target (as a proxy client would send it).
    for (const target of [`http://127.0.0.1:${orthanc.address().port}/system`, `http://127.0.0.1:${port}/ohif/viewer`]) {
      const absolute = await call("GET", target, { cookie: cStaff });
      assert.ok(absolute.status < 500, `absolute-form -> ${absolute.status}`);
      assert.ok(!absolute.headers["content-type"]?.includes("dicom"), "never proxied");
    }
    assert.deepEqual(orthancSeen.slice(before), [], "no traversal attempt reached Orthanc");

    for (const who of [cStaff, cA, cAdmin]) {
      for (const method of ["DELETE", "PUT", "PATCH"]) {
        const res = await call(method, `/dicom-web/studies/1.2.3`, { cookie: who });
        assert.equal(res.status, 405, `${method} -> ${res.status}`);
        assert.equal(res.headers["allow"], "GET, HEAD");
      }
      assert.equal((await call("POST", `/ohif/viewer`, { cookie: who })).status, 405);
      assert.equal((await call("POST", `/wado`, { cookie: who })).status, 405);
    }
    assert.deepEqual(orthancSeen.slice(before), [], "no write method reached Orthanc");

    assert.equal((await call("POST", "/dicom-web/studies", { cookie: cStaff })).status, 403, "reception cannot STOW");
    assert.deepEqual(orthancSeen.slice(before), []);
    assert.equal((await call("POST", "/dicom-web/studies", { cookie: cA })).status, 200, "a radiologist can store a viewer report");
    assert.equal((await call("GET", "/dicom-web/studies?limit=1", { cookie: cStaff })).status, 200, "normal reads still work");
    assert.deepEqual(orthancSeen.slice(before), ["POST /dicom-web/studies", "GET /dicom-web/studies?limit=1"]);
  });

  await t.test("Orthanc webhook: the shared secret is mandatory; a missing, empty or wrong secret is 401", async () => {
    const uid = (n) => `${webhookStudyPrefix}.${n}`;
    const payload = (n, extra = {}) => ({ studyInstanceUid: uid(n), orthancStudyId: ORTHANC_ID, patientName: "ACL^TEST", modality: "MR", ...extra });

    // Correct secret first (a rejected attempt budget is per address, so keep the bad ones below it).
    const created = await call("POST", "/api/dicom/webhook", { json: payload(1), headers: { "X-Webhook-Secret": webhook } });
    assert.equal(created.status, 201);
    assert.equal(created.json.created, true);
    const row = await prisma.case.findUnique({ where: { id: created.json.caseId } });
    assert.equal(row.orthancStudyId, ORTHANC_ID);

    const invalid = await call("POST", "/api/dicom/webhook", { json: payload(2, { orthancStudyId: "../patients" }), headers: { "X-Webhook-Secret": webhook } });
    assert.equal(invalid.status, 400, "an Orthanc id that is not an Orthanc id is refused");
    const invalid2 = await call("POST", "/api/dicom/webhook", { json: payload(3, { orthancStudyId: `${ORTHANC_ID}/../..` }), headers: { "X-Webhook-Secret": webhook } });
    assert.equal(invalid2.status, 400);
    assert.equal(await prisma.case.count({ where: { studyInstanceUid: { in: [uid(2), uid(3)] } } }), 0, "nothing was stored");

    const attempts = [
      { headers: {} },
      { headers: { "X-Webhook-Secret": "" } },
      { headers: { "X-Webhook-Secret": "wrong-" + webhook } },
      { headers: { "X-Webhook-Secret": webhook.slice(0, -1) } },
      { headers: { Authorization: `Bearer ${webhook}` } },
      { headers: {}, query: `?secret=${webhook}&webhookSecret=${webhook}` },
      { headers: { Cookie: cAdmin }, note: "a logged-in admin session is not the shared secret" },
    ];
    for (const attempt of attempts) {
      const res = await call("POST", `/api/dicom/webhook${attempt.query ?? ""}`, { json: { ...payload(9), webhookSecret: webhook }, headers: attempt.headers });
      assert.equal(res.status, 401, JSON.stringify(attempt.headers).replace(webhook, "<secret>"));
    }
    assert.equal(await prisma.case.count({ where: { studyInstanceUid: uid(9) } }), 0, "rejected calls stored nothing");
    assert.equal((await call("GET", "/api/dicom/webhook")).status, 404);
  });

  await t.test("public /health exposes only up/down, never versions, ports, hosts or raw errors", async () => {
    const res = await call("GET", "/health");
    assert.ok([200, 503].includes(res.status));
    const body = res.json;
    assert.deepEqual(Object.keys(body).sort(), ["services", "status", "timestamp"]);
    assert.deepEqual(Object.keys(body.services).sort(), ["api", "database", "orthanc"]);
    for (const service of Object.values(body.services)) {
      assert.ok(Object.keys(service).every((k) => ["ok", "error"].includes(k)), JSON.stringify(service));
    }
    assert.ok(!/details|version|dicomAet|127\.0\.0\.1|localhost|postgres|ECONN|prisma/i.test(res.text), res.text);
    assert.ok(existsSync(dataDir), "sanity: isolated data dir in use");
  });
});
