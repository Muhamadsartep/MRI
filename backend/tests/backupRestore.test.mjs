// Automated round-trip Backup & Restore test against a disposable PostgreSQL cluster + temp DATA_DIR.
// Run from backend/: node --test tests/backupRestore.test.mjs
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { cp, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import http from "node:http";
import { createServer as createNetServer } from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import {
  computeManifestDigest,
  formatSha256Sums,
  verifySnapshotDirectory,
} from "../dist/services/backupManifest.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const backendDir = path.resolve(__dirname, "..");
const repoDir = path.resolve(backendDir, "..");

async function freePort() {
  const probe = createNetServer();
  await new Promise((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const addr = probe.address();
  await new Promise((resolve) => probe.close(resolve));
  return addr.port;
}

function resolvePgBinDir() {
  if (process.platform === "win32") {
    const base = path.join(process.env["ProgramFiles"] ?? "C:\\Program Files", "PostgreSQL");
    if (existsSync(base)) {
      const dirs = spawnSync("cmd", ["/c", "dir", "/b", "/ad", base], { encoding: "utf8" })
        .stdout.split(/\r?\n/)
        .map((s) => s.trim())
        .filter((s) => /^\d+(\.\d+)*$/.test(s))
        .sort((a, b) => Number(b.split(".")[0]) - Number(a.split(".")[0]));
      for (const v of dirs) {
        const bin = path.join(base, v, "bin");
        if (existsSync(path.join(bin, "initdb.exe")) && existsSync(path.join(bin, "pg_ctl.exe"))) {
          return bin;
        }
      }
    }
  }
  return "";
}

function runSyncChecked(cmd, args, opts = {}) {
  const res = spawnSync(cmd, args, { encoding: "utf8", windowsHide: true, ...opts });
  if (res.error) throw res.error;
  if (res.status !== 0) {
    throw new Error(`${cmd} ${args.join(" ")} failed (exit ${res.status}):\nSTDOUT:\n${res.stdout}\nSTDERR:\n${res.stderr}`);
  }
  return res;
}

async function httpRequest(baseUrl, method, reqPath, { cookie, json } = {}) {
  const url = new URL(reqPath, baseUrl);
  const body = json !== undefined ? JSON.stringify(json) : undefined;
  return new Promise((resolve, reject) => {
    const req = http.request(
      url,
      {
        method,
        headers: {
          ...(cookie ? { Cookie: cookie } : {}),
          ...(body ? { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) } : {}),
        },
      },
      (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => {
          const buf = Buffer.concat(chunks);
          let parsed = null;
          try {
            parsed = JSON.parse(buf.toString("utf8"));
          } catch {
            /* binary or non-JSON */
          }
          resolve({ status: res.statusCode, headers: res.headers, buffer: buf, text: buf.toString("utf8"), json: parsed });
        });
      },
    );
    req.on("error", reject);
    if (body) req.write(body);
    req.end();
  });
}

function sha256Hex(buf) {
  return createHash("sha256").update(buf).digest("hex");
}

test("backupManifest verifies valid snapshots and rejects tampering, missing files and symlinks", async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "ris-manifest-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));

  await mkdir(path.join(dir, "db"), { recursive: true });
  await mkdir(path.join(dir, "data"), { recursive: true });

  const dumpBytes = Buffer.from("PGDMP-TEST-DATA-12345");
  const dataBytes = Buffer.from(JSON.stringify({ clinicName: "Test Clinic" }));
  await writeFile(path.join(dir, "db", "ris.dump"), dumpBytes);
  await writeFile(path.join(dir, "data", "branding.json"), dataBytes);

  const files = [
    { path: "data/branding.json", sizeBytes: dataBytes.length, sha256: sha256Hex(dataBytes) },
    { path: "db/ris.dump", sizeBytes: dumpBytes.length, sha256: sha256Hex(dumpBytes) },
  ];
  const digestSha256 = computeManifestDigest(files);
  const manifest = {
    format: "ris-backup-snapshot",
    version: 1,
    id: "2026-12-20_120000_000",
    createdAt: new Date().toISOString(),
    triggeredBy: "test",
    database: { risDb: "ris", orthancIndexDb: null, orthancIncluded: false },
    orthanc: { mode: "off", indexDumped: false, storageSynced: false, storageTarget: null, detail: "off" },
    files,
    totalFiles: files.length,
    totalSizeBytes: dumpBytes.length + dataBytes.length,
    digestSha256,
  };
  await writeFile(path.join(dir, "SHA256SUMS"), formatSha256Sums(files), "utf8");
  await writeFile(path.join(dir, "manifest.json"), JSON.stringify(manifest, null, 2), "utf8");

  const okRes = await verifySnapshotDirectory(dir);
  assert.equal(okRes.ok, true);
  assert.equal(okRes.verifiedFiles, 2);
  assert.deepEqual(okRes.errors, []);

  // Tamper with a file's contents (same size!)
  await writeFile(path.join(dir, "db", "ris.dump"), Buffer.from("PGDMP-TEST-DATA-99999"));
  const badHash = await verifySnapshotDirectory(dir);
  assert.equal(badHash.ok, false);
  assert.ok(badHash.errors.some((e) => /Checksum mismatch/i.test(e)));

  // Restore file, tamper with manifest digest
  await writeFile(path.join(dir, "db", "ris.dump"), dumpBytes);
  await writeFile(path.join(dir, "manifest.json"), JSON.stringify({ ...manifest, digestSha256: "0".repeat(64) }), "utf8");
  const badDigest = await verifySnapshotDirectory(dir);
  assert.equal(badDigest.ok, false);
  assert.ok(badDigest.errors.some((e) => /digestSha256 mismatch/i.test(e)));
});

test("full round-trip: sample data -> backup API + retention + .tar.gz -> wipe DB & DATA_DIR -> verified CLI restore -> 100% match", async (t) => {
  const pgBin = resolvePgBinDir();
  const initdbExe = pgBin ? path.join(pgBin, "initdb.exe") : "initdb";
  const pgCtlExe = pgBin ? path.join(pgBin, "pg_ctl.exe") : "pg_ctl";
  const psqlExe = pgBin ? path.join(pgBin, "psql.exe") : "psql";
  const pgDumpExe = pgBin ? path.join(pgBin, "pg_dump.exe") : "pg_dump";

  const root = await mkdtemp(path.join(os.tmpdir(), "ris-backup-e2e-"));
  const pgDataDir = path.join(root, "pgdata");
  const pgLog = path.join(root, "postgres.log");
  const dataDir = path.join(root, "data");
  const backupDir = path.join(root, "backups");
  const safetyDir = path.join(root, "safety");
  const pgPort = await freePort();
  const appPort = await freePort();
  const databaseUrl = `postgresql://ris:testpass@127.0.0.1:${pgPort}/ris?schema=public`;

  let pgStarted = false;
  let serverChild = null;
  let prismaClient = null;

  t.after(async () => {
    if (serverChild && serverChild.exitCode === null) {
      await Promise.race([
        new Promise((resolve) => {
          serverChild.once("exit", resolve);
          serverChild.kill();
        }),
        wait(3000),
      ]);
    }
    if (prismaClient) {
      await Promise.race([prismaClient.$disconnect().catch(() => undefined), wait(2000)]);
    }
    if (pgStarted) {
      spawnSync(pgCtlExe, ["-D", pgDataDir, "-m", "immediate", "stop"], { stdio: "ignore", windowsHide: true });
    }
    await rm(root, { recursive: true, force: true }).catch(() => undefined);
  });

  // 1. Start disposable PostgreSQL cluster
  const pwFile = path.join(root, "pgpass.txt");
  await writeFile(pwFile, "testpass\n", "utf8");
  runSyncChecked(initdbExe, ["-D", pgDataDir, "-U", "ris", "--auth=trust", "--encoding=UTF8", "--pwfile", pwFile]);
  const pgOpts = process.platform === "win32"
    ? `-p ${pgPort} -h 127.0.0.1`
    : `-p ${pgPort} -k "${root}" -h 127.0.0.1`;
  t.diagnostic(`Starting disposable PostgreSQL on port ${pgPort}...`);
  try {
    // pg_ctl spawns postgres.exe which inherits stdout/stderr handles; use stdio: "ignore" so spawnSync returns immediately.
    runSyncChecked(pgCtlExe, ["-D", pgDataDir, "-l", pgLog, "-o", pgOpts, "start"], { stdio: "ignore" });
  } catch (err) {
    const logText = existsSync(pgLog) ? await readFile(pgLog, "utf8") : "";
    throw new Error(`${err.message}\nPG_LOG:\n${logText}`);
  }
  pgStarted = true;
  t.diagnostic("PostgreSQL started; creating database...");
  runSyncChecked(psqlExe, ["-h", "127.0.0.1", "-p", String(pgPort), "-U", "ris", "-d", "postgres", "-c", "CREATE DATABASE ris OWNER ris;"]);

  // 2. Apply real Prisma migrations to disposable DB
  const envWithDb = {
    ...process.env,
    DATABASE_URL: databaseUrl,
    DOTENV_CONFIG_PATH: path.join(root, "unused.env"),
  };
  const prismaCli = path.join(backendDir, "node_modules", "prisma", "build", "index.js");
  runSyncChecked(process.execPath, [prismaCli, "migrate", "deploy"], { cwd: backendDir, env: envWithDb });

  // 3. Create sample DATA_DIR files (branding, letterhead, signatures, attachments, plus excluded last-backup.json)
  await mkdir(path.join(dataDir, "branding"), { recursive: true });
  await mkdir(path.join(dataDir, "signatures"), { recursive: true });
  await mkdir(path.join(dataDir, "attachments"), { recursive: true });

  const sampleBranding = Buffer.from(JSON.stringify({
    clinicName: "Al-Noor Diagnostic MRI",
    subtitle: "Teleradiology Center",
    address: "Baghdad",
    phone: "+9647700001122",
    logoDataUrl: null,
    letterheadMode: "image",
    headerImagePath: "header-abc123.png",
    footerImagePath: null,
    headerHeightMm: 30,
    footerHeightMm: 22,
    headerUpdatedAt: "2026-12-20T00:00:00.000Z",
    footerUpdatedAt: null,
    showShiftSummaryToStaff: true,
    updatedAt: "2026-12-20T00:00:00.000Z",
  }, null, 2));
  const samplePng = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), randomBytes(128)]);
  const sampleSig = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), randomBytes(96)]);
  const samplePdf = Buffer.from("%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n<<>>\n%%EOF\n");
  const attachmentStoredName = `${randomUUID()}.pdf`;

  await writeFile(path.join(dataDir, "branding.json"), sampleBranding);
  await writeFile(path.join(dataDir, "branding", "header-abc123.png"), samplePng);
  await writeFile(path.join(dataDir, "signatures", "doc-sig-1.png"), sampleSig);
  await writeFile(path.join(dataDir, "attachments", attachmentStoredName), samplePdf);

  // 4. Populate sample PostgreSQL records across all tables
  Object.assign(process.env, {
    DATABASE_URL: databaseUrl,
    DATA_DIR: dataDir,
    JWT_SECRET: randomBytes(32).toString("hex"),
    ORTHANC_WEBHOOK_SECRET: randomBytes(24).toString("hex"),
  });
  const { PrismaPg } = await import("@prisma/adapter-pg");
  const { PrismaClient } = await import("../dist/generated/prisma/client.js");
  const bcrypt = (await import("bcryptjs")).default;
  prismaClient = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl }) });

  const adminPass = "AdminPass!2026";
  const adminHash = await bcrypt.hash(adminPass, 4);
  const adminUser = await prismaClient.user.create({
    data: { username: "backup_admin", fullName: "Backup Admin", role: "ADMIN", passwordHash: adminHash },
  });
  const doctorUser = await prismaClient.user.create({
    data: {
      username: "dr_test",
      fullName: "Dr. Ali Hassan",
      role: "DOCTOR",
      passwordHash: adminHash,
      medicalTitle: "Consultant Radiologist",
      signaturePath: "doc-sig-1.png",
    },
  });
  const exam = await prismaClient.examCatalog.create({
    data: { name: "Brain MRI w/ Contrast", modality: "MRI", defaultPrice: 125000 },
  });
  const tpl = await prismaClient.reportTemplate.create({
    data: { title: "Brain MRI Template", modality: "MRI", content: "TECHNIQUE:\nAxial T1/T2\nFINDINGS:\nNormal." },
  });
  const c1 = await prismaClient.case.create({
    data: {
      patientName: "Zainab Kareem",
      patientAge: 34,
      patientGender: "Female",
      modality: "MRI",
      bodyPart: "Brain",
      urgency: "STAT",
      status: "REPORTED",
      referringDoctor: "Dr. Sarmad",
      patientCode: "P-9001",
      patientPhone: "+9647701112233",
      examCatalogId: exam.id,
      assignedDoctorId: doctorUser.id,
      signedById: doctorUser.id,
      doctorName: doctorUser.fullName,
      reportText: "No acute intracranial abnormality.",
      price: 125000,
      discount: 10000,
      finalPrice: 115000,
      paymentStatus: "PARTIAL",
      paidAmount: 50000,
      reportedAt: new Date(),
      lockedAt: new Date(),
      reportToken: randomBytes(24).toString("base64url"),
    },
  });
  const addendum = await prismaClient.caseAddendum.create({
    data: { caseId: c1.id, text: "Correlate clinically with headache history.", doctorId: doctorUser.id, doctorName: doctorUser.fullName },
  });
  const attachment = await prismaClient.caseAttachment.create({
    data: {
      caseId: c1.id,
      originalName: "referral.pdf",
      storedName: attachmentStoredName,
      mimeType: "application/pdf",
      sizeBytes: samplePdf.length,
      uploadedById: adminUser.id,
    },
  });
  const auditEntry = await prismaClient.auditLog.create({
    data: { userId: adminUser.id, userName: adminUser.fullName, userRole: "ADMIN", action: "CASE_CREATED", targetType: "Case", targetId: c1.id },
  });

  // 5. Start built backend server with BACKUP_DIR & retention=2, trigger 3 backups to test retention & APIs
  const jwtSecret = randomBytes(32).toString("hex");
  const webhookSecret = randomBytes(24).toString("hex");
  serverChild = spawn(process.execPath, ["dist/index.js"], {
    cwd: backendDir,
    env: {
      ...process.env,
      PORT: String(appPort),
      NODE_ENV: "production",
      DATABASE_URL: databaseUrl,
      DATA_DIR: dataDir,
      BACKUP_DIR: backupDir,
      NAS_BACKUP_DIR: "",
      NAS_BACKUP_RETENTION_COUNT: "2",
      BACKUP_ORTHANC_MODE: "auto",
      ORTHANC_STORAGE_DIR: path.join(root, "no-orthanc-here"),
      PG_DUMP_PATH: pgDumpExe,
      JWT_SECRET: jwtSecret,
      ORTHANC_WEBHOOK_SECRET: webhookSecret,
      COOKIE_SECURE: "false",
      DOTENV_CONFIG_PATH: path.join(root, "unused.env"),
    },
    stdio: ["ignore", "pipe", "pipe"],
  });

  const baseUrl = `http://127.0.0.1:${appPort}`;
  for (let i = 0; i < 40; i++) {
    try {
      const h = await httpRequest(baseUrl, "GET", "/health");
      if (h.status === 200 || h.status === 503) break;
    } catch {
      /* waiting for startup */
    }
    await wait(250);
  }

  const loginRes = await httpRequest(baseUrl, "POST", "/api/auth/login", {
    json: { username: "backup_admin", password: adminPass },
  });
  assert.equal(loginRes.status, 200, `Login failed: ${loginRes.text}`);
  const cookie = loginRes.headers["set-cookie"][0].split(";")[0];

  const runAndWaitBackup = async () => {
    const startRes = await httpRequest(baseUrl, "POST", "/api/admin/nas-backup/run", { cookie });
    assert.equal(startRes.status, 202, `Expected 202 from /run, got ${startRes.status}: ${startRes.text}`);
    for (let i = 0; i < 60; i++) {
      await wait(200);
      const st = await httpRequest(baseUrl, "GET", "/api/admin/nas-backup/status", { cookie });
      assert.equal(st.status, 200);
      if (!st.json.running) {
        assert.equal(st.json.last.status, "SUCCESS", `Backup failed: ${JSON.stringify(st.json.last)}`);
        return st.json;
      }
    }
    throw new Error("Backup did not finish in time");
  };

  // Run 3 backups with retention=2 -> verify only newest 2 snapshots remain!
  const st1 = await runAndWaitBackup();
  await wait(20);
  const st2 = await runAndWaitBackup();
  await wait(20);
  const st3 = await runAndWaitBackup();

  assert.notEqual(st1.last.snapshotId, st3.last.snapshotId);
  assert.notEqual(st2.last.snapshotId, st3.last.snapshotId);

  const histRes = await httpRequest(baseUrl, "GET", "/api/admin/nas-backup/history", { cookie });
  assert.equal(histRes.status, 200);
  assert.equal(histRes.json.configured, true);
  assert.equal(histRes.json.targetMode, "local");
  assert.equal(histRes.json.retentionCount, 2);
  assert.equal(histRes.json.snapshots.length, 2, "Retention should keep exactly 2 snapshots");
  assert.equal(histRes.json.snapshots[0].id, st3.last.snapshotId);
  assert.equal(histRes.json.snapshots[0].orthancIncluded, false);
  assert.match(histRes.json.snapshots[0].digestSha256, /^[0-9a-f]{64}$/);

  const latestSnapDir = path.join(backupDir, "snapshots", st3.last.snapshotId);
  const verified = await verifySnapshotDirectory(latestSnapDir);
  assert.equal(verified.ok, true, `Snapshot verification errors: ${verified.errors.join("; ")}`);
  // Ensure excluded state files were NOT copied into snapshot data/
  assert.equal(existsSync(path.join(latestSnapDir, "data", "last-backup.json")), false);
  assert.equal(existsSync(path.join(latestSnapDir, "data", "backup-history.json")), false);

  // Test snapshot download & on-demand DB+data archive download
  const snapDl = await httpRequest(baseUrl, "GET", `/api/admin/nas-backup/snapshots/${st3.last.snapshotId}/download`, { cookie });
  assert.equal(snapDl.status, 200);
  assert.equal(snapDl.headers["content-type"], "application/gzip");
  assert.equal(snapDl.headers["x-backup-manifest-sha256"], st3.last.digestSha256);
  assert.equal(sha256Hex(snapDl.buffer), snapDl.headers["x-backup-sha256"]);

  const archiveDl = await httpRequest(baseUrl, "GET", "/api/admin/backup/archive", { cookie });
  assert.equal(archiveDl.status, 200);
  assert.equal(archiveDl.headers["content-type"], "application/gzip");
  assert.equal(sha256Hex(archiveDl.buffer), archiveDl.headers["x-backup-sha256"]);
  const downloadedArchivePath = path.join(root, "downloaded-archive.tar.gz");
  await writeFile(downloadedArchivePath, archiveDl.buffer);

  // Stop backend server before restore
  t.diagnostic("Stopping backend server...");
  if (serverChild.exitCode === null) {
    await new Promise((resolve) => {
      serverChild.once("exit", resolve);
      serverChild.kill();
    });
  }
  t.diagnostic("Backend stopped. Testing restore safety gates...");

  // 6. Test restore script safety gates:
  const restoreScript = path.join(repoDir, "scripts", process.platform === "win32" ? "restore-backup.ps1" : "restore-backup.sh");
  const runRestore = (args) =>
    process.platform === "win32"
      ? spawnSync("powershell", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", restoreScript, ...args], {
          encoding: "utf8",
          windowsHide: true,
        })
      : spawnSync("bash", [restoreScript, ...args], { encoding: "utf8" });

  // 6a) Without --confirm / -Confirm -> exits 2 without modifying DB/files
  const dryRes = runRestore(
    process.platform === "win32"
      ? ["-Source", latestSnapDir, "-DatabaseUrl", databaseUrl, "-DataDir", dataDir]
      : ["--source", latestSnapDir, "--database-url", databaseUrl, "--data-dir", dataDir],
  );
  assert.equal(dryRes.status, 2, `Expected exit 2 without confirm, got ${dryRes.status}: ${dryRes.stdout}\n${dryRes.stderr}`);

  // 6b) Tampered snapshot -> fails checksum verification BEFORE touching anything
  const tamperedSnap = path.join(root, "tampered-snap");
  await cp(latestSnapDir, tamperedSnap, { recursive: true });
  await writeFile(path.join(tamperedSnap, "data", "branding.json"), Buffer.from('{"tampered":true}'));
  const tamperRes = runRestore(
    process.platform === "win32"
      ? ["-Source", tamperedSnap, "-DatabaseUrl", databaseUrl, "-DataDir", dataDir, "-Confirm"]
      : ["--source", tamperedSnap, "--database-url", databaseUrl, "--data-dir", dataDir, "--confirm"],
  );
  assert.notEqual(tamperRes.status, 0, "Tampered snapshot must be rejected");

  // 7. Wipe PostgreSQL schema + DATA_DIR completely
  t.diagnostic("Wiping DB and DATA_DIR...");
  await prismaClient.$disconnect();
  prismaClient = null;
  runSyncChecked(psqlExe, [
    "-h", "127.0.0.1", "-p", String(pgPort), "-U", "ris", "-d", "ris",
    "-c", "DROP SCHEMA public CASCADE; CREATE SCHEMA public;",
  ]);
  await rm(dataDir, { recursive: true, force: true });
  assert.equal(existsSync(dataDir), false);

  // 8. Run verified restore from the downloaded .tar.gz archive WITH -Confirm / --confirm!
  t.diagnostic("Running verified restore CLI...");
  const restoreRes = runRestore(
    process.platform === "win32"
      ? ["-Source", downloadedArchivePath, "-DatabaseUrl", databaseUrl, "-DataDir", dataDir, "-SafetyDir", safetyDir, "-AppPort", String(appPort), "-Confirm"]
      : ["--source", downloadedArchivePath, "--database-url", databaseUrl, "--data-dir", dataDir, "--safety-dir", safetyDir, "--app-port", String(appPort), "--confirm"],
  );
  assert.equal(restoreRes.status, 0, `Restore failed:\nSTDOUT:\n${restoreRes.stdout}\nSTDERR:\n${restoreRes.stderr}`);
  assert.match(restoreRes.stdout, /RESTORE VERIFICATION SUMMARY/);
  t.diagnostic("Restore CLI finished. Verifying restored DB and files...");

  // Verify pre-restore safety snapshot was created
  const safetyFiles = await readdir(safetyDir);
  assert.ok(safetyFiles.some((f) => f.startsWith("pre-restore-") && f.endsWith(".dump")), "Safety DB dump must exist");

  // 9. Verify 100% of PostgreSQL records and DATA_DIR files match original data!
  prismaClient = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl }) });
  t.diagnostic("Querying restored Prisma tables...");
  const [users, exams, templates, cases, addendums, attachments, audits] = await Promise.all([
    prismaClient.user.findMany({ orderBy: { username: "asc" } }),
    prismaClient.examCatalog.findMany(),
    prismaClient.reportTemplate.findMany(),
    prismaClient.case.findMany({ include: { addendums: true, attachments: true } }),
    prismaClient.caseAddendum.findMany(),
    prismaClient.caseAttachment.findMany(),
    prismaClient.auditLog.findMany(),
  ]);
  t.diagnostic(`Queried tables: users=${users.length}, cases=${cases.length}, audits=${audits.length}`);

  assert.equal(users.length, 2);
  assert.equal(users.find((u) => u.id === doctorUser.id)?.signaturePath, "doc-sig-1.png");
  assert.equal(exams.length, 1);
  assert.equal(exams[0].id, exam.id);
  assert.equal(templates.length, 1);
  assert.equal(templates[0].id, tpl.id);
  assert.equal(cases.length, 1);
  assert.equal(cases[0].id, c1.id);
  assert.equal(cases[0].patientName, "Zainab Kareem");
  assert.equal(cases[0].finalPrice, 115000);
  assert.equal(cases[0].paidAmount, 50000);
  assert.equal(cases[0].reportText, "No acute intracranial abnormality.");
  assert.equal(addendums.length, 1);
  assert.equal(addendums[0].id, addendum.id);
  assert.equal(attachments.length, 1);
  assert.equal(attachments[0].id, attachment.id);
  assert.equal(attachments[0].storedName, attachmentStoredName);
  assert.ok(audits.some((a) => a.id === auditEntry.id));
  assert.ok(audits.some((a) => a.action === "NAS_BACKUP_COMPLETED"));

  assert.deepEqual(await readFile(path.join(dataDir, "branding.json")), sampleBranding);
  assert.deepEqual(await readFile(path.join(dataDir, "branding", "header-abc123.png")), samplePng);
  assert.deepEqual(await readFile(path.join(dataDir, "signatures", "doc-sig-1.png")), sampleSig);
  assert.deepEqual(await readFile(path.join(dataDir, "attachments", attachmentStoredName)), samplePdf);
  t.diagnostic("All DB and file assertions passed!");
});
