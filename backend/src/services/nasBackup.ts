/**
 * Automated Backup & Disaster-Recovery runner (NAS share or local backup target).
 *
 * One run (`runNasBackup`) atomically writes a verified snapshot under `<target>/snapshots/<stamp>/`:
 *   db/<ris>.dump                            pg_dump -Fc of the RIS database
 *   db/<orthanc_index>.dump                  pg_dump -Fc of Orthanc's index database (when Orthanc sync runs)
 *   data/                                    point-in-time copy of DATA_DIR (branding, signatures, attachments)
 *   manifest.json                            SHA-256 checksums, sizes, Orthanc metadata, and canonical digestSha256
 *   SHA256SUMS                               standard sha256sum file matching manifest.json
 *
 * When Orthanc storage is configured/present (`BACKUP_ORTHANC_MODE=auto|always`), it also:
 *   <target>/orthanc-db/                     incremental mirror of ORTHANC_STORAGE_DIR (DICOM binaries)
 *
 * Atomic publishing & retention:
 *  - Each run stages into `snapshots/.staging-<stamp>/`, writes and hashes every file, writes `manifest.json` +
 *    `SHA256SUMS`, and only then atomically renames to `snapshots/<stamp>/` and updates `.ris-recovery-ready`.
 *  - Interrupted runs never overwrite or invalidate previous completed snapshots.
 *  - Retention pruning keeps the newest `NAS_BACKUP_RETENTION_COUNT` (default 14) completed snapshots.
 *  - Runs never overlap (`NasBackupBusyError`); `PGPASSWORD` is passed only via env to `pg_dump`, never logged.
 */
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { lstat, mkdir, mkdtemp, readdir, readFile, rename, rm, stat, unlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { logSystemAudit } from "../audit.js";
import { config } from "../config.js";
import { prisma } from "../db.js";
import {
  computeManifestDigest,
  copyFileWithSha256,
  formatSha256Sums,
  sha256File,
  sortManifestFiles,
  verifySnapshotDirectory,
  type BackupManifest,
  type BackupManifestFile,
} from "./backupManifest.js";
import { nextCronRun, parseCron, type CronSpec } from "./cron.js";
import {
  EXCLUDE_FILE_GLOBS,
  EXCLUDE_FILE_NAMES,
  NasTargetError,
  hasMirrorPayload,
  openLocalBackupTarget,
  openNasTarget,
  type NasTargetStatus,
  type OpenNasTarget,
} from "./nasTarget.js";

// ── Constants & types ─────────────────────────────────────────────────────────────────────────────────

export const SNAPSHOT_ID_PATTERN = /^\d{4}-\d{2}-\d{2}_\d{6}_\d{3}$/;
const MAX_HISTORY_ENTRIES = 50;
const SNAPSHOTS_DIR = "snapshots";
const RECOVERY_MARKER = ".ris-recovery-ready";
const PROBE_INTERVAL_MS = 30_000;

export type BackupTargetMode = "nas" | "local" | null;
export type NasBackupStatus = "SUCCESS" | "FAILED";

export interface NasBackupStep {
  name: string;
  ok: boolean;
  detail: string;
}

/** Persisted as `${DATA_DIR}/last-backup.json` and entries in `${DATA_DIR}/backup-history.json`. */
export interface NasBackupState {
  /** Start of the most recent run (ISO). `null` until a run has happened. */
  lastRunAt: string | null;
  finishedAt: string | null;
  /** Start of the most recent run that succeeded (kept across failed runs). */
  lastSuccessAt: string | null;
  status: NasBackupStatus | null;
  durationMs: number | null;
  /** Combined size of the database dumps written by the last run. */
  dbBackupSizeBytes: number | null;
  /** Total size of the snapshot payload (DB dump(s) + DATA_DIR files). */
  totalBackupSizeBytes: number | null;
  /** Completed snapshot ID (`YYYY-MM-DD_HHmmss_mmm`), or null on failure. */
  snapshotId: string | null;
  /** Canonical SHA-256 digest of the snapshot's manifest file list. */
  digestSha256: string | null;
  /** Whether Orthanc DB/storage was included in this run. */
  orthancIncluded: boolean;
  targetDir: string | null;
  /** `scheduler` or `admin:<full name>`. */
  triggeredBy: string | null;
  error: string | null;
  steps: NasBackupStep[];
}

export interface SnapshotSummary {
  id: string;
  createdAt: string;
  triggeredBy: string;
  totalFiles: number;
  totalSizeBytes: number;
  dbSizeBytes: number;
  dataSizeBytes: number;
  digestSha256: string;
  orthancIncluded: boolean;
  orthancStorageSynced: boolean;
}

export interface BackupHistoryResponse {
  configured: boolean;
  targetMode: BackupTargetMode;
  targetDir: string | null;
  retentionCount: number;
  snapshots: SnapshotSummary[];
  runs: NasBackupState[];
  snapshotScanError: string | null;
}

const EMPTY_STATE: NasBackupState = {
  lastRunAt: null,
  finishedAt: null,
  lastSuccessAt: null,
  status: null,
  durationMs: null,
  dbBackupSizeBytes: null,
  totalBackupSizeBytes: null,
  snapshotId: null,
  digestSha256: null,
  orthancIncluded: false,
  targetDir: null,
  triggeredBy: null,
  error: null,
  steps: [],
};

const stateFile = path.join(config.dataDir, "last-backup.json");
const historyFile = path.join(config.dataDir, "backup-history.json");
let latestState: NasBackupState | null = null;

function effectiveTarget(): { dir: string; mode: BackupTargetMode } {
  if (config.nasBackupDir) return { dir: config.nasBackupDir, mode: "nas" };
  if (config.backupDir) return { dir: config.backupDir, mode: "local" };
  return { dir: "", mode: null };
}

function normalizeState(parsed: Partial<NasBackupState>): NasBackupState {
  return {
    ...EMPTY_STATE,
    ...parsed,
    steps: Array.isArray(parsed.steps) ? parsed.steps : [],
  };
}

export async function readNasBackupState(): Promise<NasBackupState> {
  if (latestState) return latestState;
  try {
    const parsed = JSON.parse(await readFile(stateFile, "utf8")) as Partial<NasBackupState>;
    return normalizeState(parsed);
  } catch {
    return { ...EMPTY_STATE };
  }
}

async function readRunHistory(): Promise<NasBackupState[]> {
  try {
    const parsed = JSON.parse(await readFile(historyFile, "utf8")) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.map((item) => normalizeState((item ?? {}) as Partial<NasBackupState>));
  } catch {
    const last = await readNasBackupState();
    return last.lastRunAt ? [last] : [];
  }
}

async function atomicWriteJson(filePath: string, value: unknown): Promise<void> {
  await mkdir(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${randomUUID()}.tmp`;
  try {
    await writeFile(tmp, JSON.stringify(value, null, 2), "utf8");
    await rename(tmp, filePath);
  } finally {
    await rm(tmp, { force: true }).catch(() => undefined);
  }
}

async function writeStateAndHistory(state: NasBackupState): Promise<void> {
  await atomicWriteJson(stateFile, state);
  const previous = await readRunHistory();
  const nextHistory = [state, ...previous].slice(0, MAX_HISTORY_ENTRIES);
  await atomicWriteJson(historyFile, nextHistory);
}

// ── Errors, small helpers ─────────────────────────────────────────────────────────────────────────────

export class NasBackupBusyError extends Error {
  constructor() {
    super("A backup is already running");
    this.name = "NasBackupBusyError";
  }
}

/** An expected failure with a message that is safe and useful to show to an administrator. */
export class NasBackupError extends Error {}

function errorMessage(err: unknown): string {
  if (err instanceof Error) {
    const code = (err as NodeJS.ErrnoException).code;
    return code && !err.message.includes(code) ? `${err.message} (${code})` : err.message;
  }
  return String(err);
}

function pad(n: number, width = 2): string {
  return String(n).padStart(width, "0");
}

/** Server local time; includes milliseconds so sequential manual/scheduled snapshots never collide. */
function dumpStamp(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}_${pad(d.getMilliseconds(), 3)}`;
}

function tail(text: string, max = 600): string {
  const t = text.trim();
  return t.length > max ? `…${t.slice(-max)}` : t;
}

// ── Child processes ───────────────────────────────────────────────────────────────────────────────────

interface RunResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

/** Runs without a shell. On timeout hold the backup lock and mount descriptor until the writer exits. */
function run(command: string, args: string[], opts: { env?: NodeJS.ProcessEnv; timeoutMs: number }): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      env: { ...process.env, ...opts.env },
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    const cap = (current: string, chunk: Buffer): string => (current + chunk.toString("utf8")).slice(-8000);
    child.stdout.on("data", (c: Buffer) => (stdout = cap(stdout, c)));
    child.stderr.on("data", (c: Buffer) => (stderr = cap(stderr, c)));

    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, opts.timeoutMs);
    child.on("error", (err) => {
      if (child.pid === undefined) {
        clearTimeout(timer);
        reject(err);
      }
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (timedOut) reject(new NasBackupError(`${path.basename(command)} exceeded its time limit`));
      else resolve({ code, stdout, stderr });
    });
  });
}

function isMissingProgram(err: unknown): boolean {
  return typeof err === "object" && err !== null && (err as NodeJS.ErrnoException).code === "ENOENT";
}

// ── Target folder ─────────────────────────────────────────────────────────────────────────────────────

const SOURCE_DIRS = [config.orthancStorageDir, config.dataDir] as const;
let targetStatus: NasTargetStatus = {
  state: effectiveTarget().dir ? "checking" : "disabled",
  mounted: null,
  reachable: null,
  checkedAt: null,
  error: null,
};
let statusProbe: Promise<void> | null = null;
let statusGeneration = 0;
let failedRunProbe: Promise<void> | null = null;

function recordTarget(mode: BackupTargetMode, error?: unknown): void {
  if (!mode) {
    targetStatus = { state: "disabled", mounted: null, reachable: null, checkedAt: null, error: null };
    return;
  }
  targetStatus =
    error === undefined
      ? {
          state: "ready",
          mounted: mode === "nas" && process.platform === "linux" ? true : null,
          reachable: true,
          checkedAt: new Date().toISOString(),
          error: null,
        }
      : {
          state: error instanceof NasTargetError ? error.state : "unreachable",
          mounted: error instanceof NasTargetError ? error.mounted : null,
          reachable: false,
          checkedAt: new Date().toISOString(),
          error: errorMessage(error),
        };
}

function targetProbe(ms: number, onTimeout: (pending: Promise<void>) => void): Promise<OpenNasTarget> {
  const { dir, mode } = effectiveTarget();
  const controller = new AbortController();
  const opener =
    mode === "nas"
      ? openNasTarget(dir, SOURCE_DIRS, controller.signal)
      : openLocalBackupTarget(dir, SOURCE_DIRS, controller.signal);
  const raw = opener.then(async (target) => {
    if (!controller.signal.aborted) return target;
    await target.close();
    throw controller.signal.reason;
  });
  const settled = raw.then(
    () => undefined,
    () => undefined,
  );
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      const error = new NasTargetError("Backup target did not respond. Check storage, network and permissions before retrying.");
      controller.abort(error);
      onTimeout(settled);
      reject(error);
    }, ms);
    raw
      .then(resolve, reject)
      .finally(() => clearTimeout(timer))
      .catch(() => undefined);
  });
}

/** Polling never waits on CIFS/UNC I/O and never queues additional probes behind a stuck syscall. */
function refreshTargetStatus(): void {
  const { dir, mode } = effectiveTarget();
  if (!dir || current || statusProbe || failedRunProbe) return;
  if (targetStatus.checkedAt && Date.now() - Date.parse(targetStatus.checkedAt) < PROBE_INTERVAL_MS) return;
  const generation = statusGeneration;
  let pending: Promise<void> | undefined;
  statusProbe = targetProbe(4_000, (p) => {
    pending = p;
  })
    .then(async (target) => {
      await target.close();
      if (generation === statusGeneration) recordTarget(mode);
    })
    .catch((error: unknown) => {
      if (generation === statusGeneration) recordTarget(mode, error);
    })
    .then(() => pending)
    .finally(() => {
      statusProbe = null;
    });
}

async function prepareTarget(): Promise<OpenNasTarget> {
  const { mode } = effectiveTarget();
  statusGeneration++;
  try {
    if (failedRunProbe) throw new NasTargetError("The previous backup probe has not returned. Reconnect the share before retrying.");
    const target = await targetProbe(25_000, (pending) => {
      failedRunProbe = pending.finally(() => {
        failedRunProbe = null;
      });
    });
    recordTarget(mode);
    return target;
  } catch (error) {
    recordTarget(mode, error);
    throw error;
  }
}

async function targetSubdirectory(target: OpenNasTarget, name: string): Promise<string> {
  const directory = path.join(target.directory, name);
  await mkdir(directory).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "EEXIST") throw error;
  });
  const entry = await lstat(directory);
  if (!entry.isDirectory() || (target.device !== null && entry.dev !== target.device)) {
    throw new NasBackupError(`Backup ${name}/ must be a real directory on the target, not a symlink or separate mount.`);
  }
  return directory;
}

// ── PostgreSQL tools & dumps ──────────────────────────────────────────────────────────────────────────

interface PgConnection {
  host: string;
  port: string;
  user: string;
  password: string;
  database: string;
}

function parseDatabaseUrl(): PgConnection {
  let url: URL;
  try {
    url = new URL(config.databaseUrl);
  } catch {
    throw new NasBackupError("DATABASE_URL could not be parsed");
  }
  try {
    const database = decodeURIComponent(url.pathname.replace(/^\//, ""));
    if (!["postgresql:", "postgres:"].includes(url.protocol) || !url.username) throw new Error();
    return {
      host: url.hostname.replace(/^\[|\]$/g, "") || "localhost",
      port: url.port || "5432",
      user: decodeURIComponent(url.username),
      password: decodeURIComponent(url.password),
      database,
    };
  } catch {
    throw new NasBackupError("DATABASE_URL must be a PostgreSQL connection URL with a database user.");
  }
}

const pgToolCache = new Map<string, string>();

async function resolvePgTool(tool: "pg_dump" | "pg_restore"): Promise<string> {
  if (tool === "pg_dump" && config.pgDumpPath) return config.pgDumpPath;
  if (tool === "pg_restore" && config.pgDumpPath) {
    const sibling = path.join(path.dirname(config.pgDumpPath), process.platform === "win32" ? "pg_restore.exe" : "pg_restore");
    try {
      await stat(sibling);
      return sibling;
    } catch {
      /* fall through to auto-detection */
    }
  }
  const cached = pgToolCache.get(tool);
  if (cached) return cached;

  if (process.platform === "win32") {
    const base = path.join(process.env["ProgramFiles"] ?? "C:\\Program Files", "PostgreSQL");
    try {
      const versions = (await readdir(base)).filter((n) => /^\d+(\.\d+)*$/.test(n)).sort((a, b) => Number(b) - Number(a));
      for (const v of versions) {
        const exe = path.join(base, v, "bin", `${tool}.exe`);
        try {
          await stat(exe);
          pgToolCache.set(tool, exe);
          return exe;
        } catch {
          /* try next installed version */
        }
      }
    } catch {
      /* fall through to PATH */
    }
  }
  return tool;
}

async function dumpDatabase(
  conn: PgConnection,
  database: string,
  dbDir: string,
): Promise<{ file: string; bytes: number; sha256: string }> {
  const finalPath = path.join(dbDir, `${database}.dump`);
  const partial = `${finalPath}.partial`;
  const pgDump = await resolvePgTool("pg_dump");
  const pgRestore = await resolvePgTool("pg_restore");
  try {
    const result = await run(
      pgDump,
      ["--host", conn.host, "--port", conn.port, "--username", conn.user, "--dbname", database, "-Fc", "--no-password", "--file", partial],
      { env: { PGPASSWORD: conn.password, PGCONNECT_TIMEOUT: "15" }, timeoutMs: 60 * 60_000 },
    );
    if (result.code !== 0) {
      throw new NasBackupError(`pg_dump of "${database}" failed (exit ${result.code}): ${tail(result.stderr) || "no output"}`);
    }
    const bytes = (await stat(partial)).size;
    if (bytes === 0) throw new NasBackupError(`pg_dump of "${database}" produced an empty file`);

    // Verify the custom-format archive TOC before committing it.
    try {
      const toc = await run(pgRestore, ["--list", partial], { timeoutMs: 60_000 });
      if (toc.code !== 0) {
        throw new NasBackupError(`pg_restore --list rejected "${database}" dump: ${tail(toc.stderr) || "corrupt archive"}`);
      }
    } catch (err) {
      if (!isMissingProgram(err)) throw err;
    }

    await rename(partial, finalPath);
    const { sha256 } = await sha256File(finalPath);
    return { file: path.basename(finalPath), bytes, sha256 };
  } catch (err) {
    await rm(partial, { force: true }).catch(() => undefined);
    if (isMissingProgram(err)) {
      throw new NasBackupError(
        `pg_dump was not found (${pgDump}). Install the PostgreSQL client tools or set PG_DUMP_PATH in backend/.env`,
      );
    }
    throw err;
  }
}

async function databaseExists(database: string): Promise<boolean> {
  try {
    const rows = await prisma.$queryRaw<{ exists: boolean }[]>`
      SELECT EXISTS (SELECT 1 FROM pg_database WHERE datname = ${database}) AS exists`;
    return rows[0]?.exists === true;
  } catch {
    return false;
  }
}

async function directoryExists(dir: string): Promise<boolean> {
  try {
    return (await stat(dir)).isDirectory();
  } catch {
    return false;
  }
}

// ── Snapshot file copy (DATA_DIR) & Orthanc incremental mirror ────────────────────────────────────────

const EXCLUDED_NAMES_SET = new Set(EXCLUDE_FILE_NAMES);

async function copyDataDirWithHashes(
  srcRoot: string,
  dstRoot: string,
): Promise<{ files: BackupManifestFile[]; totalBytes: number }> {
  await mkdir(dstRoot, { recursive: true });
  const files: BackupManifestFile[] = [];
  let totalBytes = 0;

  if (!(await directoryExists(srcRoot))) {
    return { files, totalBytes };
  }

  const walk = async (srcDir: string, dstDir: string, relPrefix: string): Promise<void> => {
    const entries = await readdir(srcDir, { withFileTypes: true });
    for (const entry of entries) {
      if (EXCLUDED_NAMES_SET.has(entry.name) || entry.name.endsWith(".tmp")) continue;
      const srcPath = path.join(srcDir, entry.name);
      const dstPath = path.join(dstDir, entry.name);
      const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;

      const info = await lstat(srcPath);
      if (info.isSymbolicLink()) continue;
      if (info.isDirectory()) {
        await mkdir(dstPath, { recursive: true });
        await walk(srcPath, dstPath, rel);
      } else if (info.isFile()) {
        const { sha256, sizeBytes } = await copyFileWithSha256(srcPath, dstPath);
        files.push({ path: `data/${rel}`, sizeBytes, sha256 });
        totalBytes += sizeBytes;
      }
    }
  };

  await walk(srcRoot, dstRoot, "");
  return { files, totalBytes };
}

/** Incremental mirror for Orthanc's potentially multi-gigabyte DICOM tree. */
async function mirrorFolder(label: string, src: string, dst: string): Promise<string> {
  const del = config.nasBackupMirrorDelete;
  try {
    if (!(await stat(src)).isDirectory()) throw new Error();
    if (del && !(await hasMirrorPayload(src))) {
      throw new NasBackupError(`${label}: source has no backup files and NAS_BACKUP_MIRROR_DELETE=true: refusing to purge the archive`);
    }
  } catch (error) {
    if (error instanceof NasBackupError) throw error;
    throw new NasBackupError(`${label}: source folder not found or unreadable (${src})`);
  }

  try {
    if (process.platform === "win32") {
      const result = await run(
        "robocopy",
        [src, dst, del ? "/MIR" : "/E", "/R:2", "/W:5", "/FFT", "/MT:8", "/XJ", "/NP", "/NFL", "/NDL", "/XF", ...EXCLUDE_FILE_NAMES, ...EXCLUDE_FILE_GLOBS],
        { timeoutMs: 12 * 3600_000 },
      );
      if (result.code === null || result.code >= 8) {
        throw new NasBackupError(`${label}: robocopy failed (exit ${result.code}): ${tail(result.stdout) || tail(result.stderr)}`);
      }
      return (result.code & 1) !== 0 ? "new/changed files copied (robocopy)" : "already up to date (robocopy)";
    }
    const result = await run(
      "rsync",
      [
        "-rlt",
        "--no-perms",
        "--no-owner",
        "--no-group",
        "--modify-window=2",
        ...(del ? ["--delete-delay"] : []),
        ...[...EXCLUDE_FILE_NAMES, ...EXCLUDE_FILE_GLOBS].flatMap((p) => ["--exclude", p]),
        "--",
        `${src}/`,
        `${dst}/`,
      ],
      { timeoutMs: 12 * 3600_000 },
    );
    if (result.code !== 0 && (result.code !== 24 || del)) {
      throw new NasBackupError(`${label}: rsync failed (exit ${result.code}): ${tail(result.stderr)}`);
    }
    return "incremental copy finished (rsync)";
  } catch (err) {
    if (!isMissingProgram(err)) throw err;
    throw new NasBackupError(
      process.platform === "win32"
        ? `${label}: robocopy is not available on the backend service PATH.`
        : `${label}: install rsync on the backend host (sudo apt-get install rsync).`,
    );
  }
}

// ── Retention cleanup ─────────────────────────────────────────────────────────────────────────────────

/** Keeps the newest `retentionCount` completed snapshots in `<target>/snapshots/`. */
async function pruneOldSnapshots(snapshotsRoot: string, retentionCount: number): Promise<number> {
  const entries = await readdir(snapshotsRoot, { withFileTypes: true });
  const completed: string[] = [];
  for (const entry of entries) {
    if (entry.isDirectory() && entry.name.startsWith(".staging-")) {
      await rm(path.join(snapshotsRoot, entry.name), { recursive: true, force: true }).catch(() => undefined);
      continue;
    }
    if (!entry.isDirectory() || !SNAPSHOT_ID_PATTERN.test(entry.name)) continue;
    try {
      await stat(path.join(snapshotsRoot, entry.name, "manifest.json"));
      completed.push(entry.name);
    } catch {
      /* incomplete or non-snapshot directory */
    }
  }
  completed.sort((a, b) => (a > b ? -1 : a < b ? 1 : 0));
  let removed = 0;
  for (const oldId of completed.slice(retentionCount)) {
    await rm(path.join(snapshotsRoot, oldId), { recursive: true, force: true });
    removed += 1;
  }
  return removed;
}

/** Legacy flat dump cleanup when `<target>/db/` exists from earlier versions. */
async function pruneLegacyDumps(targetDir: string, databases: string[]): Promise<number> {
  const dbDir = path.join(targetDir, "db");
  if (!(await directoryExists(dbDir))) return 0;
  const names = databases.map((d) => d.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
  const pattern = new RegExp(`^(?:${names})_(\\d{4})-(\\d{2})-(\\d{2})_(\\d{2})(\\d{2})(?:(\\d{2})_(\\d{3}))?\\.dump$`);
  const cutoff = Date.now() - config.nasBackupRetentionDays * 24 * 3600 * 1000;
  let removed = 0;
  for (const name of await readdir(dbDir)) {
    const m = pattern.exec(name);
    if (!m) continue;
    const created = new Date(
      Number(m[1]),
      Number(m[2]) - 1,
      Number(m[3]),
      Number(m[4]),
      Number(m[5]),
      Number(m[6] ?? 0),
      Number(m[7] ?? 0),
    ).getTime();
    if (created < cutoff) {
      await unlink(path.join(dbDir, name));
      removed += 1;
    }
  }
  return removed;
}

// ── Orchestration ─────────────────────────────────────────────────────────────────────────────────────

export interface NasBackupActor {
  id: string | null;
  name: string;
  role: string | null;
}

const SCHEDULER_ACTOR: NasBackupActor = { id: null, name: "Backup Scheduler", role: null };

let current: { startedAt: Date; triggeredBy: string } | null = null;

export function nasBackupRunning(): { startedAt: string; triggeredBy: string } | null {
  return current ? { startedAt: current.startedAt.toISOString(), triggeredBy: current.triggeredBy } : null;
}

async function execute(
  steps: NasBackupStep[],
  startedAt: Date,
  triggeredBy: string,
): Promise<{
  dbBytes: number | null;
  totalBytes: number | null;
  snapshotId: string | null;
  digestSha256: string | null;
  orthancIncluded: boolean;
  errors: string[];
}> {
  const { dir: configuredTarget } = effectiveTarget();
  if (!configuredTarget) {
    throw new NasBackupError("No backup target is configured (set NAS_BACKUP_DIR or BACKUP_DIR in backend/.env)");
  }

  const errors: string[] = [];
  const step = async (name: string, fn: () => Promise<string>): Promise<boolean> => {
    try {
      steps.push({ name, ok: true, detail: await fn() });
      return true;
    } catch (err) {
      const message = errorMessage(err);
      steps.push({ name, ok: false, detail: message });
      errors.push(message);
      return false;
    }
  };

  const conn = parseDatabaseUrl();
  if (conn.database === config.orthancIndexDb) {
    throw new NasBackupError("RIS and Orthanc databases must have distinct names.");
  }
  if (!/^[a-zA-Z0-9_][a-zA-Z0-9_.-]*$/.test(conn.database) || !/^[a-zA-Z0-9_][a-zA-Z0-9_.-]*$/.test(config.orthancIndexDb)) {
    throw new NasBackupError("Database names may contain only letters, digits, dot, underscore or hyphen.");
  }

  const target = await prepareTarget().catch((error: unknown) => {
    steps.push({ name: "Backup target", ok: false, detail: errorMessage(error) });
    throw error;
  });

  const stamp = dumpStamp(startedAt);
  let stagingDir: string | null = null;
  try {
    steps.push({ name: "Backup target", ok: true, detail: "Writable backup target verified" });

    const snapshotsRoot = await targetSubdirectory(target, SNAPSHOTS_DIR);
    // Clean any leftover staging folders from an interrupted run while we hold the run lock.
    for (const entry of await readdir(snapshotsRoot, { withFileTypes: true })) {
      if (entry.isDirectory() && entry.name.startsWith(".staging-")) {
        await rm(path.join(snapshotsRoot, entry.name), { recursive: true, force: true }).catch(() => undefined);
      }
    }

    stagingDir = path.join(snapshotsRoot, `.staging-${stamp}`);
    const stageDbDir = path.join(stagingDir, "db");
    const stageDataDir = path.join(stagingDir, "data");
    await mkdir(stageDbDir, { recursive: true });
    await mkdir(stageDataDir, { recursive: true });

    const manifestFiles: BackupManifestFile[] = [];
    let dbBytes = 0;
    let totalBytes = 0;

    // 1) RIS PostgreSQL custom-format dump (-Fc)
    const risDumped = await step(`pg_dump ${conn.database}`, async () => {
      const dump = await dumpDatabase(conn, conn.database, stageDbDir);
      dbBytes += dump.bytes;
      totalBytes += dump.bytes;
      manifestFiles.push({ path: `db/${dump.file}`, sizeBytes: dump.bytes, sha256: dump.sha256 });
      return `${dump.file} (${dump.bytes} bytes, sha256:${dump.sha256.slice(0, 12)}…)`;
    });

    // 2) Optional Orthanc sync (index DB dump + orthanc-db incremental mirror)
    let orthancIndexDumped = false;
    let orthancStorageSynced = false;
    let orthancDetail = "Skipped (disabled)";
    if (config.backupOrthancMode === "off") {
      steps.push({ name: "Orthanc sync", ok: true, detail: "Skipped (BACKUP_ORTHANC_MODE=off)" });
    } else {
      const storageExists = await directoryExists(config.orthancStorageDir);
      const storageHasFiles = storageExists ? await hasMirrorPayload(config.orthancStorageDir) : false;
      const indexDbExists = await databaseExists(config.orthancIndexDb);
      const shouldRun =
        config.backupOrthancMode === "always" || indexDbExists || storageHasFiles;

      if (!shouldRun) {
        orthancDetail = "Skipped (no Orthanc storage or index DB detected)";
        steps.push({ name: "Orthanc sync", ok: true, detail: orthancDetail });
      } else {
        if (indexDbExists || config.backupOrthancMode === "always") {
          orthancIndexDumped = await step(`pg_dump ${config.orthancIndexDb}`, async () => {
            const dump = await dumpDatabase(conn, config.orthancIndexDb, stageDbDir);
            dbBytes += dump.bytes;
            totalBytes += dump.bytes;
            manifestFiles.push({ path: `db/${dump.file}`, sizeBytes: dump.bytes, sha256: dump.sha256 });
            return `${dump.file} (${dump.bytes} bytes, sha256:${dump.sha256.slice(0, 12)}…)`;
          });
        }
        if (storageExists || config.backupOrthancMode === "always") {
          orthancStorageSynced = await step("DICOM files", async () => {
            const detail = await mirrorFolder(
              "DICOM files",
              config.orthancStorageDir,
              await targetSubdirectory(target, "orthanc-db"),
            );
            orthancDetail = detail;
            return detail;
          });
        } else {
          orthancDetail = "Index DB dumped; orthanc-db directory absent";
        }
      }
    }

    // 3) Copy DATA_DIR (attachments, signatures, branding) with per-file SHA-256 hashing
    const dataCopied = await step("App data (DATA_DIR)", async () => {
      const copied = await copyDataDirWithHashes(config.dataDir, stageDataDir);
      manifestFiles.push(...copied.files);
      totalBytes += copied.totalBytes;
      return `${copied.files.length} file(s), ${copied.totalBytes} bytes`;
    });

    if (!risDumped || !dataCopied || errors.length > 0) {
      return {
        dbBytes: dbBytes > 0 ? dbBytes : null,
        totalBytes: totalBytes > 0 ? totalBytes : null,
        snapshotId: null,
        digestSha256: null,
        orthancIncluded: orthancIndexDumped || orthancStorageSynced,
        errors,
      };
    }

    // 4) Write SHA256SUMS + manifest.json and atomically publish the snapshot
    const sortedFiles = sortManifestFiles(manifestFiles);
    const digestSha256 = computeManifestDigest(sortedFiles);
    const manifest: BackupManifest = {
      format: "ris-backup-snapshot",
      version: 1,
      id: stamp,
      createdAt: startedAt.toISOString(),
      triggeredBy,
      database: {
        risDb: conn.database,
        orthancIndexDb: orthancIndexDumped ? config.orthancIndexDb : null,
        orthancIncluded: orthancIndexDumped,
      },
      orthanc: {
        mode: config.backupOrthancMode,
        indexDumped: orthancIndexDumped,
        storageSynced: orthancStorageSynced,
        storageTarget: orthancStorageSynced ? "orthanc-db" : null,
        detail: orthancDetail,
      },
      files: sortedFiles,
      totalFiles: sortedFiles.length,
      totalSizeBytes: totalBytes,
      digestSha256,
    };

    const finalSnapshotDir = path.join(snapshotsRoot, stamp);
    const published = await step("Manifest & atomic publish", async () => {
      await writeFile(path.join(stagingDir!, "SHA256SUMS"), formatSha256Sums(sortedFiles), { encoding: "utf8", mode: 0o600 });
      await writeFile(path.join(stagingDir!, "manifest.json"), JSON.stringify(manifest, null, 2), { encoding: "utf8", mode: 0o600 });
      await rename(stagingDir!, finalSnapshotDir);
      stagingDir = null;

      // Update quick recovery pointer file atomically.
      const marker = path.join(target.directory, RECOVERY_MARKER);
      const markerTmp = `${marker}.${stamp}.tmp`;
      try {
        await writeFile(markerTmp, `${stamp}\nsnapshots/${stamp}/manifest.json\nsha256:${digestSha256}\n`, {
          flag: "wx",
          mode: 0o600,
        });
        await rename(markerTmp, marker);
      } finally {
        await rm(markerTmp, { force: true }).catch(() => undefined);
      }
      return `Snapshot ${stamp} published (sha256:${digestSha256.slice(0, 12)}…)`;
    });

    if (published) {
      await step("Retention cleanup", async () => {
        const removed = await pruneOldSnapshots(snapshotsRoot, config.nasBackupRetentionCount);
        const legacyRemoved = await pruneLegacyDumps(target.directory, [conn.database, config.orthancIndexDb]);
        return `${removed} old snapshot(s) removed (keeping last ${config.nasBackupRetentionCount})${
          legacyRemoved > 0 ? `, ${legacyRemoved} legacy dump(s) pruned` : ""
        }`;
      });
    }

    return {
      dbBytes,
      totalBytes,
      snapshotId: published ? stamp : null,
      digestSha256: published ? digestSha256 : null,
      orthancIncluded: orthancIndexDumped || orthancStorageSynced,
      errors,
    };
  } finally {
    if (stagingDir) {
      await rm(stagingDir, { recursive: true, force: true }).catch(() => undefined);
    }
    await target.close();
  }
}

/**
 * Runs one backup. Never rejects because of a backup problem (those are recorded in the returned state);
 * throws `NasBackupBusyError` only when another run is in progress.
 */
export async function runNasBackup(triggeredBy: string, actor: NasBackupActor = SCHEDULER_ACTOR): Promise<NasBackupState> {
  if (current) throw new NasBackupBusyError();
  const startedAt = new Date();
  current = { startedAt, triggeredBy };

  const steps: NasBackupStep[] = [];
  let dbBytes: number | null = null;
  let totalBytes: number | null = null;
  let snapshotId: string | null = null;
  let digestSha256: string | null = null;
  let orthancIncluded = false;
  let errors: string[] = [];
  try {
    const result = await execute(steps, startedAt, triggeredBy);
    dbBytes = result.dbBytes;
    totalBytes = result.totalBytes;
    snapshotId = result.snapshotId;
    digestSha256 = result.digestSha256;
    orthancIncluded = result.orthancIncluded;
    errors = result.errors;
  } catch (err) {
    errors = [errorMessage(err)];
    if (!(err instanceof NasBackupError || err instanceof NasTargetError)) {
      console.error("[backup] unexpected error:", err);
    }
  }

  try {
    const finished = new Date();
    const previous = await readNasBackupState();
    const ok = errors.length === 0;
    const { dir: configuredTarget } = effectiveTarget();
    const state: NasBackupState = {
      lastRunAt: startedAt.toISOString(),
      finishedAt: finished.toISOString(),
      lastSuccessAt: ok ? startedAt.toISOString() : previous.lastSuccessAt,
      status: ok ? "SUCCESS" : "FAILED",
      durationMs: finished.getTime() - startedAt.getTime(),
      dbBackupSizeBytes: dbBytes,
      totalBackupSizeBytes: totalBytes,
      snapshotId,
      digestSha256,
      orthancIncluded,
      targetDir: configuredTarget || null,
      triggeredBy,
      error: ok ? null : errors.join(" | "),
      steps,
    };

    latestState = state;
    try {
      await writeStateAndHistory(state);
    } catch (err) {
      console.error("[backup] could not write backup state/history:", errorMessage(err));
    }
    await logSystemAudit(actor, {
      action: ok ? "NAS_BACKUP_COMPLETED" : "NAS_BACKUP_FAILED",
      targetType: "Backup",
      targetId: snapshotId ?? undefined,
      details: {
        triggeredBy,
        targetDir: state.targetDir,
        snapshotId,
        digestSha256,
        durationMs: state.durationMs,
        dbBackupSizeBytes: state.dbBackupSizeBytes,
        totalBackupSizeBytes: state.totalBackupSizeBytes,
        orthancIncluded,
        ...(ok ? {} : { error: state.error }),
      },
    });
    console.log(`[backup] ${state.status} in ${state.durationMs} ms (${triggeredBy})${ok ? "" : `: ${state.error}`}`);
    return state;
  } finally {
    current = null;
  }
}

// ── History & archive download helpers ────────────────────────────────────────────────────────────────

function summarizeManifest(manifest: BackupManifest): SnapshotSummary {
  let dbSizeBytes = 0;
  let dataSizeBytes = 0;
  for (const f of manifest.files) {
    if (f.path.startsWith("db/")) dbSizeBytes += f.sizeBytes;
    else if (f.path.startsWith("data/")) dataSizeBytes += f.sizeBytes;
  }
  return {
    id: manifest.id,
    createdAt: manifest.createdAt,
    triggeredBy: manifest.triggeredBy,
    totalFiles: manifest.totalFiles,
    totalSizeBytes: manifest.totalSizeBytes,
    dbSizeBytes,
    dataSizeBytes,
    digestSha256: manifest.digestSha256,
    orthancIncluded: manifest.database.orthancIncluded || manifest.orthanc.storageSynced,
    orthancStorageSynced: manifest.orthanc.storageSynced,
  };
}

async function scanSnapshotsFromTarget(): Promise<{ snapshots: SnapshotSummary[]; error: string | null }> {
  const { dir } = effectiveTarget();
  if (!dir) return { snapshots: [], error: null };
  let target: OpenNasTarget | null = null;
  let pending: Promise<void> | undefined;
  try {
    target = await targetProbe(4_000, (p) => {
      pending = p;
    });
    const snapshotsRoot = path.join(target.directory, SNAPSHOTS_DIR);
    if (!(await directoryExists(snapshotsRoot))) return { snapshots: [], error: null };
    const entries = await readdir(snapshotsRoot, { withFileTypes: true });
    const ids = entries
      .filter((e) => e.isDirectory() && SNAPSHOT_ID_PATTERN.test(e.name))
      .map((e) => e.name)
      .sort((a, b) => (a > b ? -1 : a < b ? 1 : 0));

    const summaries: SnapshotSummary[] = [];
    for (const id of ids) {
      try {
        const raw = await readFile(path.join(snapshotsRoot, id, "manifest.json"), "utf8");
        const parsed = JSON.parse(raw) as BackupManifest;
        if (parsed?.format === "ris-backup-snapshot" && parsed.version === 1 && Array.isArray(parsed.files)) {
          summaries.push(summarizeManifest(parsed));
        }
      } catch {
        /* ignore incomplete snapshot */
      }
    }
    return { snapshots: summaries, error: null };
  } catch (err) {
    return { snapshots: [], error: errorMessage(err) };
  } finally {
    await target?.close().catch(() => undefined);
    await pending?.catch(() => undefined);
  }
}

export async function getBackupHistory(): Promise<BackupHistoryResponse> {
  const { dir, mode } = effectiveTarget();
  const [runs, scanned] = await Promise.all([readRunHistory(), scanSnapshotsFromTarget()]);
  return {
    configured: dir !== "",
    targetMode: mode,
    targetDir: dir || null,
    retentionCount: config.nasBackupRetentionCount,
    snapshots: scanned.snapshots,
    runs,
    snapshotScanError: scanned.error,
  };
}

export interface PackagedArchive {
  archivePath: string;
  filename: string;
  snapshotId: string;
  digestSha256: string;
  archiveSha256: string;
  archiveSizeBytes: number;
  totalFiles: number;
  cleanup: () => Promise<void>;
}

async function createTarGz(parentDir: string, folderName: string, archivePath: string): Promise<{ sha256: string; sizeBytes: number }> {
  const res = await run("tar", ["-czf", archivePath, "-C", parentDir, folderName], { timeoutMs: 30 * 60_000 });
  if (res.code !== 0) {
    throw new NasBackupError(`Failed to create tar.gz archive (exit ${res.code}): ${tail(res.stderr) || tail(res.stdout)}`);
  }
  return sha256File(archivePath);
}

/** Packages an existing completed snapshot on the backup target into a verified `.tar.gz` archive. */
export async function packageSnapshotArchive(snapshotId: string): Promise<PackagedArchive> {
  if (!SNAPSHOT_ID_PATTERN.test(snapshotId)) {
    throw new NasBackupError("Invalid snapshot id.");
  }
  const { dir } = effectiveTarget();
  if (!dir) {
    throw new NasBackupError("No backup target is configured.");
  }

  const target = await prepareTarget();
  const tmpRoot = await mkdtemp(path.join(os.tmpdir(), "ris-snapshot-dl-"));
  try {
    const snapshotDir = path.join(target.directory, SNAPSHOTS_DIR, snapshotId);
    const verified = await verifySnapshotDirectory(snapshotDir);
    if (!verified.ok || !verified.manifest) {
      throw new NasBackupError(`Snapshot verification failed: ${verified.errors.join("; ")}`);
    }
    const folderName = `ris-snapshot-${snapshotId}`;
    const filename = `${folderName}.tar.gz`;
    const archivePath = path.join(tmpRoot, filename);

    // Copy snapshot locally first if on a network share so tar runs against reliable local files,
    // or tar directly from snapshot parent after verification. Using tar on parent with explicit folder name:
    const res = await run("tar", ["-czf", archivePath, "-C", path.join(target.directory, SNAPSHOTS_DIR), snapshotId], {
      timeoutMs: 30 * 60_000,
    });
    if (res.code !== 0) {
      throw new NasBackupError(`Failed to package snapshot (exit ${res.code}): ${tail(res.stderr) || tail(res.stdout)}`);
    }
    const { sha256: archiveSha256, sizeBytes: archiveSizeBytes } = await sha256File(archivePath);
    return {
      archivePath,
      filename,
      snapshotId,
      digestSha256: verified.manifest.digestSha256,
      archiveSha256,
      archiveSizeBytes,
      totalFiles: verified.manifest.totalFiles,
      cleanup: () => rm(tmpRoot, { recursive: true, force: true }).catch(() => undefined),
    };
  } catch (err) {
    await rm(tmpRoot, { recursive: true, force: true }).catch(() => undefined);
    throw err;
  } finally {
    await target.close();
  }
}

/** Creates an on-demand DB (`pg_dump -Fc`) + `DATA_DIR` `.tar.gz` archive with `manifest.json`. */
export async function createOnDemandBackupArchive(triggeredBy: string): Promise<PackagedArchive> {
  const now = new Date();
  const stamp = dumpStamp(now);
  const conn = parseDatabaseUrl();
  const tmpRoot = await mkdtemp(path.join(os.tmpdir(), "ris-archive-dl-"));
  const folderName = `ris-backup-${stamp}`;
  const stageDir = path.join(tmpRoot, folderName);
  const stageDbDir = path.join(stageDir, "db");
  const stageDataDir = path.join(stageDir, "data");

  try {
    await mkdir(stageDbDir, { recursive: true });
    await mkdir(stageDataDir, { recursive: true });

    const manifestFiles: BackupManifestFile[] = [];
    let totalBytes = 0;

    const risDump = await dumpDatabase(conn, conn.database, stageDbDir);
    totalBytes += risDump.bytes;
    manifestFiles.push({ path: `db/${risDump.file}`, sizeBytes: risDump.bytes, sha256: risDump.sha256 });

    const copied = await copyDataDirWithHashes(config.dataDir, stageDataDir);
    manifestFiles.push(...copied.files);
    totalBytes += copied.totalBytes;

    const sortedFiles = sortManifestFiles(manifestFiles);
    const digestSha256 = computeManifestDigest(sortedFiles);
    const manifest: BackupManifest = {
      format: "ris-backup-snapshot",
      version: 1,
      id: stamp,
      createdAt: now.toISOString(),
      triggeredBy,
      database: {
        risDb: conn.database,
        orthancIndexDb: null,
        orthancIncluded: false,
      },
      orthanc: {
        mode: "off",
        indexDumped: false,
        storageSynced: false,
        storageTarget: null,
        detail: "On-demand DB + app data download archive",
      },
      files: sortedFiles,
      totalFiles: sortedFiles.length,
      totalSizeBytes: totalBytes,
      digestSha256,
    };

    await writeFile(path.join(stageDir, "SHA256SUMS"), formatSha256Sums(sortedFiles), { encoding: "utf8", mode: 0o600 });
    await writeFile(path.join(stageDir, "manifest.json"), JSON.stringify(manifest, null, 2), { encoding: "utf8", mode: 0o600 });

    const filename = `${folderName}.tar.gz`;
    const archivePath = path.join(tmpRoot, filename);
    const { sha256: archiveSha256, sizeBytes: archiveSizeBytes } = await createTarGz(tmpRoot, folderName, archivePath);
    await rm(stageDir, { recursive: true, force: true }).catch(() => undefined);

    return {
      archivePath,
      filename,
      snapshotId: stamp,
      digestSha256,
      archiveSha256,
      archiveSizeBytes,
      totalFiles: sortedFiles.length,
      cleanup: () => rm(tmpRoot, { recursive: true, force: true }).catch(() => undefined),
    };
  } catch (err) {
    await rm(tmpRoot, { recursive: true, force: true }).catch(() => undefined);
    throw err;
  }
}

// ── Scheduler ─────────────────────────────────────────────────────────────────────────────────────────

let timer: NodeJS.Timeout | null = null;
let spec: CronSpec | null = null;
let nextRunAt: Date | null = null;
/** setTimeout cannot exceed ~24.8 days; waking up every few hours also keeps the schedule right after clock changes. */
const MAX_TIMER_MS = 6 * 3600_000;

function arm(): void {
  if (!spec) return;
  nextRunAt ??= nextCronRun(spec, new Date());
  if (!nextRunAt) {
    console.error("[backup] the cron expression never fires; the schedule is disabled");
    return;
  }
  const due = nextRunAt;
  timer = setTimeout(() => {
    if (Date.now() < due.getTime()) {
      arm();
      return;
    }
    nextRunAt = null;
    runNasBackup("scheduler").catch((err: unknown) => {
      console.log(`[backup] scheduled run skipped: ${errorMessage(err)}`);
    });
    arm();
  }, Math.min(Math.max(due.getTime() - Date.now(), 1000), MAX_TIMER_MS));
  timer.unref();
}

/** Starts the daily schedule when NAS_BACKUP_DIR or BACKUP_DIR is configured. Safe to call once at startup. */
export function startNasBackupScheduler(): void {
  const { dir, mode } = effectiveTarget();
  if (!dir) {
    console.log("[backup] NAS_BACKUP_DIR / BACKUP_DIR is not set: automatic backup is disabled.");
    return;
  }
  try {
    spec = parseCron(config.nasBackupCron);
  } catch (err) {
    console.error(`[backup] invalid NAS_BACKUP_CRON "${config.nasBackupCron}": ${errorMessage(err)}. Schedule disabled.`);
    return;
  }
  nextRunAt = null;
  arm();
  console.log(
    `[backup] scheduled (${mode}) "${config.nasBackupCron}" -> ${dir}` +
      (nextRunAt ? ` (next run ${(nextRunAt as Date).toISOString()})` : ""),
  );
}

export function stopNasBackupScheduler(): void {
  if (timer) clearTimeout(timer);
  timer = null;
}

// ── Status for the admin API ──────────────────────────────────────────────────────────────────────────

export interface NasBackupStatusResponse {
  configured: boolean;
  targetMode: BackupTargetMode;
  targetDir: string | null;
  cron: string;
  scheduleActive: boolean;
  nextRunAt: string | null;
  retentionCount: number;
  retentionDays: number;
  orthancMode: "auto" | "always" | "off";
  mirrorDelete: boolean;
  running: boolean;
  runningSince: string | null;
  runningTriggeredBy: string | null;
  target: NasTargetStatus;
  last: NasBackupState | null;
}

export async function getNasBackupStatus(): Promise<NasBackupStatusResponse> {
  refreshTargetStatus();
  const { dir, mode } = effectiveTarget();
  const state = await readNasBackupState();
  const running = nasBackupRunning();
  return {
    configured: dir !== "",
    targetMode: mode,
    targetDir: dir || null,
    cron: config.nasBackupCron,
    scheduleActive: timer !== null,
    nextRunAt: timer !== null && nextRunAt ? nextRunAt.toISOString() : null,
    retentionCount: config.nasBackupRetentionCount,
    retentionDays: config.nasBackupRetentionDays,
    orthancMode: config.backupOrthancMode,
    mirrorDelete: config.nasBackupMirrorDelete,
    running: running !== null,
    runningSince: running?.startedAt ?? null,
    runningTriggeredBy: running?.triggeredBy ?? null,
    target: targetStatus,
    last: state.lastRunAt ? state : null,
  };
}
