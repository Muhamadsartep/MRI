import axios from "axios";
import { Router, type Response } from "express";
import multer from "multer";
import { createReadStream } from "node:fs";
import { readdir, stat, statfs } from "node:fs/promises";
import { once } from "node:events";
import os from "node:os";
import path from "node:path";
import { z } from "zod";
import { logAudit } from "../audit.js";
import {
  clearLetterheadImage,
  getShowShiftSummaryToStaff,
  readBranding,
  replaceLetterheadImage,
  setShowShiftSummaryToStaff,
} from "../branding.js";
import { config } from "../config.js";
import { prisma } from "../db.js";
import { HttpError } from "../errors.js";
import { defaultCredentialsActive } from "../services/defaultCredentials.js";
import { LETTERHEAD_KINDS, MAX_LETTERHEAD_BYTES, sniffLetterheadExt } from "../services/letterhead.js";
import { brandingResponse } from "./branding.js";
import {
  NasBackupError,
  SNAPSHOT_ID_PATTERN,
  createOnDemandBackupArchive,
  getBackupHistory,
  getNasBackupStatus,
  nasBackupRunning,
  packageSnapshotArchive,
  runNasBackup,
  type PackagedArchive,
} from "../services/nasBackup.js";
import { NasTargetError } from "../services/nasTarget.js";

/** Mounted behind requireRole("ADMIN") in index.ts. */
export const adminRouter: Router = Router();

const startedAt = new Date();
const BATCH = 500;

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

// ── Private application settings ────────────────────────────────────────────────────────────────────

const settingsSchema = z.strictObject({ showShiftSummaryToStaff: z.boolean() });

adminRouter.get("/settings", async (_req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.json({ showShiftSummaryToStaff: await getShowShiftSummaryToStaff() });
});

adminRouter.put("/settings", async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const { showShiftSummaryToStaff } = settingsSchema.parse(req.body);
  const previousShowShiftSummaryToStaff = await setShowShiftSummaryToStaff(showShiftSummaryToStaff);
  if (previousShowShiftSummaryToStaff !== showShiftSummaryToStaff) {
    await logAudit(req, {
      action: "BRANDING_UPDATED",
      targetType: "Settings",
      details: { previousShowShiftSummaryToStaff, showShiftSummaryToStaff },
    });
  }
  res.json({ showShiftSummaryToStaff });
});

// ── System health & storage ────────────────────────────────────────────────────────────────────────

type Probe<T> = ({ ok: true; latencyMs: number } & T) | { ok: false; error: string };

async function probeDatabase(): Promise<Probe<{ version: string; sizeBytes: number | null }>> {
  const t0 = Date.now();
  try {
    const rows = await prisma.$queryRaw<{ version: string; size: bigint | null }[]>`
      SELECT version() AS version, pg_database_size(current_database()) AS size`;
    const row = rows[0];
    return {
      ok: true,
      latencyMs: Date.now() - t0,
      // "PostgreSQL 17.2 on x86_64-pc-linux-gnu, compiled by ..." -> "PostgreSQL 17.2"
      version: (row?.version ?? "").split(" on ")[0] ?? "",
      sizeBytes: row?.size != null ? Number(row.size) : null,
    };
  } catch (err) {
    return { ok: false, error: errorMessage(err) };
  }
}

interface OrthancStats {
  CountPatients?: number;
  CountStudies?: number;
  CountSeries?: number;
  CountInstances?: number;
  /** Orthanc's own figures, in MB. */
  TotalDiskSizeMB?: number;
  TotalUncompressedSizeMB?: number;
}

async function probeOrthanc(): Promise<
  Probe<{ version: string | null; studies: number; series: number; instances: number; reportedDiskBytes: number | null }>
> {
  const t0 = Date.now();
  try {
    const [system, stats] = await Promise.all([
      axios.get<Record<string, unknown>>(`${config.orthancUrl}/system`, {
        timeout: 3000,
        signal: AbortSignal.timeout(3000),
      }),
      axios.get<OrthancStats>(`${config.orthancUrl}/statistics`, {
        timeout: 5000,
        signal: AbortSignal.timeout(5000),
      }),
    ]);
    const version = system.data["Version"];
    return {
      ok: true,
      latencyMs: Date.now() - t0,
      version: typeof version === "string" ? version : null,
      studies: stats.data.CountStudies ?? 0,
      series: stats.data.CountSeries ?? 0,
      instances: stats.data.CountInstances ?? 0,
      reportedDiskBytes:
        typeof stats.data.TotalDiskSizeMB === "number" ? Math.round(stats.data.TotalDiskSizeMB * 1024 * 1024) : null,
    };
  } catch (err) {
    return { ok: false, error: errorMessage(err) };
  }
}

interface DirUsage {
  path: string;
  exists: boolean;
  bytes: number | null;
  files: number;
  /** True when the time budget ran out: `bytes` is then a lower bound. */
  partial: boolean;
}

const DIR_SCAN_BUDGET_MS = 8000;
const DIR_CACHE_MS = 60_000;
let dirCache: { at: number; value: DirUsage } | null = null;

/** Total size of every file below `root` (cached for a minute: a PACS folder can hold many thousands of files). */
async function directoryUsage(root: string): Promise<DirUsage> {
  if (dirCache && Date.now() - dirCache.at < DIR_CACHE_MS && dirCache.value.path === root) return dirCache.value;

  const deadline = Date.now() + DIR_SCAN_BUDGET_MS;
  let bytes = 0;
  let files = 0;
  let partial = false;
  try {
    if (!(await stat(root)).isDirectory()) throw new Error("not a directory");
  } catch {
    return { path: root, exists: false, bytes: null, files: 0, partial: false };
  }

  const pending = [root];
  while (pending.length > 0) {
    if (Date.now() > deadline) {
      partial = true;
      break;
    }
    const dir = pending.pop() as string;
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      continue; // unreadable subfolder: skip it
    }
    const sizes = await Promise.all(
      entries.map(async (e) => {
        const full = path.join(dir, e.name);
        if (e.isDirectory()) {
          pending.push(full);
          return 0;
        }
        if (!e.isFile()) return 0;
        try {
          files += 1;
          return (await stat(full)).size;
        } catch {
          return 0;
        }
      }),
    );
    bytes += sizes.reduce((a, b) => a + b, 0);
  }

  const value: DirUsage = { path: root, exists: true, bytes, files, partial };
  dirCache = { at: Date.now(), value };
  return value;
}

/** Free / total space of the volume holding `target` (or the nearest existing parent). */
async function diskSpace(target: string): Promise<{ path: string; freeBytes: number; totalBytes: number } | null> {
  let dir = target;
  for (let i = 0; i < 8; i += 1) {
    try {
      const s = await statfs(dir);
      return { path: dir, freeBytes: s.bavail * s.bsize, totalBytes: s.blocks * s.bsize };
    } catch {
      const parent = path.dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  }
  return null;
}

adminRouter.get("/system-stats", async (_req, res) => {
  const [database, orthanc, storage, defaultsActive] = await Promise.all([
    probeDatabase(),
    probeOrthanc(),
    directoryUsage(config.orthancStorageDir),
    defaultCredentialsActive(),
  ]);
  const disk = await diskSpace(storage.exists ? storage.path : config.dataDir);
  const mem = process.memoryUsage();

  res.setHeader("Cache-Control", "no-store");
  res.json({
    generatedAt: new Date().toISOString(),
    defaultCredentialsActive: defaultsActive,
    database,
    orthanc,
    storage: {
      ...storage,
      // Orthanc may run elsewhere (the folder is then not visible here): fall back to what it reports itself.
      effectiveBytes: storage.bytes ?? (orthanc.ok ? orthanc.reportedDiskBytes : null),
    },
    disk,
    app: {
      startedAt: startedAt.toISOString(),
      uptimeSeconds: Math.round(process.uptime()),
      node: process.version,
      platform: `${os.type()} ${os.release()}`,
      memoryRssBytes: mem.rss,
      environment: config.isProduction ? "production" : "development",
    },
  });
});

// ── Hospital letterhead images (header / footer) ─────────────────────────────────────────────────────

const letterheadUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_LETTERHEAD_BYTES, files: 1 },
});

for (const kind of LETTERHEAD_KINDS) {
  // Admin only (the router is mounted behind requireRole("ADMIN")). multer's size limit answers 413 via the error handler.
  adminRouter.post(`/branding/${kind}`, letterheadUpload.single("file"), async (req, res) => {
    const file = req.file;
    if (!file) throw new HttpError(400, 'Upload the image in the multipart field "file".');
    const ext = sniffLetterheadExt(file.buffer);
    if (!ext) throw new HttpError(400, "The file is not a valid PNG, JPG or WebP image.");

    const stored = await replaceLetterheadImage(kind, file.buffer, ext);
    await logAudit(req, {
      action: "BRANDING_UPDATED",
      targetType: "Branding",
      details: { letterhead: kind, change: "uploaded", format: ext, bytes: file.size },
    });
    res.status(201).json(brandingResponse(stored));
  });

  adminRouter.delete(`/branding/${kind}`, async (req, res) => {
    const { stored, hadImage } = await clearLetterheadImage(kind);
    if (hadImage) {
      await logAudit(req, {
        action: "BRANDING_UPDATED",
        targetType: "Branding",
        details: { letterhead: kind, change: "removed" },
      });
    }
    res.json(brandingResponse(stored));
  });
}

// ── Automated NAS / snapshot backup (services/nasBackup.ts) ─────────────────────────────────────────

adminRouter.get("/nas-backup/status", async (_req, res) => {
  // Target health is read from the cache; a sleeping or disconnected share cannot block this request.
  res.setHeader("Cache-Control", "no-store");
  res.json(await getNasBackupStatus());
});

adminRouter.get("/nas-backup/history", async (_req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.json(await getBackupHistory());
});

// The run can take a long time (DICOM copy), so it is started in the background: 202 now, progress via /status.
adminRouter.post("/nas-backup/run", async (req, res) => {
  if (!config.nasBackupDir && !config.backupDir) {
    throw new HttpError(400, "Backup target is not configured: set NAS_BACKUP_DIR or BACKUP_DIR in backend/.env and restart the server");
  }
  if (nasBackupRunning()) {
    throw new HttpError(409, "A backup is already running");
  }
  const actor = req.user ? { id: req.user.id, name: req.user.fullName, role: req.user.role } : undefined;
  // runNasBackup claims the lock synchronously, so two simultaneous requests cannot both get past the check above.
  runNasBackup(`admin:${req.user?.fullName ?? "unknown"}`, actor).catch((err: unknown) => {
    console.error("[backup] manual run failed to start:", errorMessage(err));
  });
  res.setHeader("Cache-Control", "no-store");
  res.status(202).json(await getNasBackupStatus());
});

async function streamPackagedArchive(res: Response, archive: PackagedArchive): Promise<void> {
  res.setHeader("Content-Type", "application/gzip");
  res.setHeader("Content-Disposition", `attachment; filename="${archive.filename}"`);
  res.setHeader("Content-Length", String(archive.archiveSizeBytes));
  res.setHeader("X-Backup-Sha256", archive.archiveSha256);
  res.setHeader("X-Backup-Manifest-Sha256", archive.digestSha256);
  res.setHeader("Cache-Control", "no-store");

  const stream = createReadStream(archive.archivePath);
  const cleanup = () => {
    stream.destroy();
    void archive.cleanup();
  };
  res.once("close", cleanup);
  stream.once("error", (err) => {
    console.error("[backup] archive stream error:", errorMessage(err));
    if (!res.headersSent) res.status(500).json({ error: "Failed to stream backup archive" });
    else res.destroy();
    void archive.cleanup();
  });
  stream.pipe(res);
}

adminRouter.get("/nas-backup/snapshots/:id/download", async (req, res) => {
  const snapshotId = req.params.id ?? "";
  if (!SNAPSHOT_ID_PATTERN.test(snapshotId)) {
    throw new HttpError(400, "Invalid snapshot id");
  }
  let archive: PackagedArchive;
  try {
    archive = await packageSnapshotArchive(snapshotId);
  } catch (err) {
    if (err instanceof NasBackupError || err instanceof NasTargetError) {
      const status = /not configured/i.test(err.message) ? 400 : /ENOENT|no such file|cannot read/i.test(err.message) ? 404 : 502;
      throw new HttpError(status, err.message);
    }
    throw err;
  }
  await logAudit(req, {
    action: "BACKUP_DOWNLOADED",
    targetType: "Backup",
    targetId: archive.snapshotId,
    details: {
      format: "tar.gz",
      source: "snapshot",
      filename: archive.filename,
      archiveSizeBytes: archive.archiveSizeBytes,
      archiveSha256: archive.archiveSha256,
      manifestDigestSha256: archive.digestSha256,
    },
  });
  await streamPackagedArchive(res, archive);
});

let onDemandArchiveBusy = false;

adminRouter.get("/backup/archive", async (req, res) => {
  if (onDemandArchiveBusy) {
    throw new HttpError(409, "An on-demand backup archive is already being prepared. Please try again shortly.");
  }
  onDemandArchiveBusy = true;
  const actorLabel = `admin:${req.user?.fullName ?? "unknown"}`;
  let archive: PackagedArchive;
  try {
    archive = await createOnDemandBackupArchive(actorLabel);
  } catch (err) {
    if (err instanceof NasBackupError) {
      throw new HttpError(500, err.message);
    }
    throw err;
  } finally {
    onDemandArchiveBusy = false;
  }
  await logAudit(req, {
    action: "BACKUP_DOWNLOADED",
    targetType: "Backup",
    targetId: archive.snapshotId,
    details: {
      format: "tar.gz",
      source: "on-demand",
      filename: archive.filename,
      archiveSizeBytes: archive.archiveSizeBytes,
      archiveSha256: archive.archiveSha256,
      manifestDigestSha256: archive.digestSha256,
      totalFiles: archive.totalFiles,
    },
  });
  await streamPackagedArchive(res, archive);
});

// ── Database backup ────────────────────────────────────────────────────────────────────────────────

async function send(res: Response, chunk: string): Promise<void> {
  if (res.destroyed) throw new Error("Client disconnected");
  if (!res.write(chunk)) await once(res, "drain");
}

/** Streams `"name": [ ...rows... ]`, pulling rows in id-ordered batches so memory stays flat. */
async function streamTable<T extends { id: string }>(
  res: Response,
  name: string,
  fetchBatch: (afterId: string | undefined) => Promise<T[]>,
): Promise<void> {
  await send(res, `${JSON.stringify(name)}:[`);
  let cursor: string | undefined;
  let first = true;
  for (;;) {
    const rows = await fetchBatch(cursor);
    if (rows.length === 0) break;
    await send(res, (first ? "" : ",") + rows.map((r) => JSON.stringify(r)).join(","));
    first = false;
    cursor = rows[rows.length - 1]?.id;
    if (rows.length < BATCH) break;
  }
  await send(res, "]");
}

function timestamp(d: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

// A JSON snapshot of the clinical data and settings. Password hashes are never included.
adminRouter.get("/backup", async (req, res) => {
  const now = new Date();
  const filename = `ris-backup-${timestamp(now)}.json`;

  // Recorded before anything is counted or sent: the snapshot then contains its own audit entry, and even an
  // interrupted download leaves a trace.
  await logAudit(req, { action: "BACKUP_DOWNLOADED", details: { filename } });

  const [users, exams, cases, addendums, attachments, audit, templates] = await Promise.all([
    prisma.user.count(),
    prisma.examCatalog.count(),
    prisma.case.count(),
    prisma.caseAddendum.count(),
    prisma.caseAttachment.count(),
    prisma.auditLog.count(),
    prisma.reportTemplate.count(),
  ]);
  const counts = { users, examCatalog: exams, cases, caseAddendums: addendums, caseAttachments: attachments, auditLogs: audit, reportTemplates: templates };

  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
  res.setHeader("Cache-Control", "no-store");

  try {
    await send(
      res,
      `{"meta":${JSON.stringify({
        format: "ris-backup",
        version: 1,
        createdAt: now.toISOString(),
        createdBy: req.user?.fullName ?? null,
        counts,
        note: "Password hashes and session counters are intentionally excluded from users.",
      })},`,
    );

    await streamTable(res, "users", (after) =>
      prisma.user.findMany({
        select: {
          id: true,
          username: true,
          fullName: true,
          role: true,
          active: true,
          createdAt: true,
          medicalTitle: true,
          signaturePath: true,
        },
        orderBy: { id: "asc" },
        take: BATCH,
        ...(after ? { cursor: { id: after }, skip: 1 } : {}),
      }),
    );
    await send(res, ",");
    await streamTable(res, "examCatalog", (after) =>
      prisma.examCatalog.findMany({ orderBy: { id: "asc" }, take: BATCH, ...(after ? { cursor: { id: after }, skip: 1 } : {}) }),
    );
    await send(res, ",");
    await streamTable(res, "reportTemplates", (after) =>
      prisma.reportTemplate.findMany({ orderBy: { id: "asc" }, take: BATCH, ...(after ? { cursor: { id: after }, skip: 1 } : {}) }),
    );
    await send(res, ",");
    await streamTable(res, "cases", (after) =>
      prisma.case.findMany({ orderBy: { id: "asc" }, take: BATCH, ...(after ? { cursor: { id: after }, skip: 1 } : {}) }),
    );
    await send(res, ",");
    await streamTable(res, "caseAddendums", (after) =>
      prisma.caseAddendum.findMany({ orderBy: { id: "asc" }, take: BATCH, ...(after ? { cursor: { id: after }, skip: 1 } : {}) }),
    );
    await send(res, ",");
    await streamTable(res, "caseAttachments", (after) =>
      prisma.caseAttachment.findMany({ orderBy: { id: "asc" }, take: BATCH, ...(after ? { cursor: { id: after }, skip: 1 } : {}) }),
    );
    await send(res, ",");
    await streamTable(res, "auditLogs", (after) =>
      prisma.auditLog.findMany({ orderBy: { id: "asc" }, take: BATCH, ...(after ? { cursor: { id: after }, skip: 1 } : {}) }),
    );
    await send(res, `,"branding":${JSON.stringify(await readBranding())}}`);
    res.end();
  } catch (err) {
    // Headers are out, so the body can only be cut short: an invalid (truncated) JSON file signals the failure.
    console.error("[backup] aborted:", errorMessage(err));
    res.destroy();
  }
});
