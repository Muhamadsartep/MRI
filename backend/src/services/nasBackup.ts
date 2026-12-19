/**
 * Automated NAS backup & disaster-recovery runner.
 *
 * One run (`runNasBackup`) writes, under `NAS_BACKUP_DIR`:
 *   db/<ris>_<stamp>.dump                    pg_dump -Fc of the RIS database
 *   db/<orthanc_index>_<stamp>.dump          pg_dump -Fc of Orthanc's index database
 *   orthanc-db/                              incremental copy of ORTHANC_STORAGE_DIR (the DICOM files)
 *   data/                                    incremental copy of DATA_DIR (branding, signatures, attachments)
 *   .ris-recovery-ready                      published only after both dumps and mirrors succeed
 *
 * Properties that matter:
 *  - Runs never overlap (a module-level lock; the second caller gets `NasBackupBusyError`).
 *  - A run never throws and never crashes the server: every problem ends up in the persisted state
 *    (`DATA_DIR/last-backup.json`) and the audit log (`NAS_BACKUP_COMPLETED` / `NAS_BACKUP_FAILED`).
 *  - The DICOM mirror is additive: robocopy /E or rsync WITHOUT delete, so an archived study survives even if it is
 *    removed from the clinic PC. `NAS_BACKUP_MIRROR_DELETE=true` opts into true mirroring (and is refused when the
 *    source folder is empty, so a wrong mount can never wipe the archive).
 *  - Database dumps older than the retention window are pruned, but only after both dumps of this run succeeded.
 *  - The database password reaches pg_dump through the PGPASSWORD environment variable, never on a command line,
 *    and never appears in the state file, the audit log or the API.
 */
import { spawn } from "node:child_process";
import { lstat, mkdir, readdir, readFile, rename, rm, stat, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { logSystemAudit } from "../audit.js";
import { config } from "../config.js";
import { nextCronRun, parseCron, type CronSpec } from "./cron.js";
import {
  EXCLUDE_FILE_GLOBS, EXCLUDE_FILE_NAMES, NasTargetError, hasMirrorPayload, openNasTarget,
  type NasTargetStatus, type OpenNasTarget,
} from "./nasTarget.js";

// ── Types & state file ────────────────────────────────────────────────────────────────────────────────

export type NasBackupStatus = "SUCCESS" | "FAILED";

export interface NasBackupStep {
  name: string;
  ok: boolean;
  detail: string;
}

/** Persisted as `${DATA_DIR}/last-backup.json`. */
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
  targetDir: string | null;
  /** `scheduler` or `admin:<full name>`. */
  triggeredBy: string | null;
  error: string | null;
  steps: NasBackupStep[];
}

const EMPTY_STATE: NasBackupState = {
  lastRunAt: null,
  finishedAt: null,
  lastSuccessAt: null,
  status: null,
  durationMs: null,
  dbBackupSizeBytes: null,
  targetDir: null,
  triggeredBy: null,
  error: null,
  steps: [],
};

const stateFile = path.join(config.dataDir, "last-backup.json");
let latestState: NasBackupState | null = null;

export async function readNasBackupState(): Promise<NasBackupState> {
  if (latestState) return latestState;
  try {
    const parsed = JSON.parse(await readFile(stateFile, "utf8")) as Partial<NasBackupState>;
    return { ...EMPTY_STATE, ...parsed, steps: Array.isArray(parsed.steps) ? parsed.steps : [] };
  } catch {
    return { ...EMPTY_STATE };
  }
}

async function writeState(state: NasBackupState): Promise<void> {
  await mkdir(config.dataDir, { recursive: true });
  const tmp = `${stateFile}.tmp`;
  await writeFile(tmp, JSON.stringify(state, null, 2), "utf8");
  await rename(tmp, stateFile);
}

// ── Errors, small helpers ─────────────────────────────────────────────────────────────────────────────

export class NasBackupBusyError extends Error {
  constructor() {
    super("A NAS backup is already running");
    this.name = "NasBackupBusyError";
  }
}

/** An expected failure with a message that is safe and useful to show to an administrator. */
class NasBackupError extends Error {}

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

/** Server local time; include milliseconds to avoid replacing a recent manual or scheduled dump. */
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
const RECOVERY_MARKER = ".ris-recovery-ready";
const PROBE_INTERVAL_MS = 30_000;
let targetStatus: NasTargetStatus = {
  state: config.nasBackupDir ? "checking" : "disabled", mounted: null, reachable: null, checkedAt: null, error: null,
};
let statusProbe: Promise<void> | null = null;
let statusGeneration = 0;
let failedRunProbe: Promise<void> | null = null;

function recordTarget(error?: unknown): void {
  targetStatus = error === undefined
    ? { state: "ready", mounted: process.platform === "linux" ? true : null, reachable: true, checkedAt: new Date().toISOString(), error: null }
    : {
        state: error instanceof NasTargetError ? error.state : "unreachable",
        mounted: error instanceof NasTargetError ? error.mounted : null,
        reachable: false,
        checkedAt: new Date().toISOString(),
        error: errorMessage(error),
      };
}

function targetProbe(ms: number, onTimeout: (pending: Promise<void>) => void): Promise<OpenNasTarget> {
  const controller = new AbortController();
  const raw = openNasTarget(config.nasBackupDir, SOURCE_DIRS, controller.signal).then(async (target) => {
    if (!controller.signal.aborted) return target;
    await target.close();
    throw controller.signal.reason;
  });
  const settled = raw.then(() => undefined, () => undefined);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      const error = new NasTargetError("NAS target did not respond. Check the NAS, network and mount before retrying.");
      controller.abort(error);
      onTimeout(settled);
      reject(error);
    }, ms);
    raw.then(resolve, reject).finally(() => clearTimeout(timer)).catch(() => undefined);
  });
}

/** Polling never waits on CIFS/UNC I/O and never queues additional probes behind a stuck syscall. */
function refreshTargetStatus(): void {
  if (!config.nasBackupDir || current || statusProbe || failedRunProbe) return;
  if (targetStatus.checkedAt && Date.now() - Date.parse(targetStatus.checkedAt) < PROBE_INTERVAL_MS) return;
  const generation = statusGeneration;
  let pending: Promise<void> | undefined;
  statusProbe = targetProbe(4_000, (p) => { pending = p; })
    .then(async (target) => {
      await target.close();
      if (generation === statusGeneration) recordTarget();
    })
    .catch((error: unknown) => { if (generation === statusGeneration) recordTarget(error); })
    .then(() => pending)
    .finally(() => { statusProbe = null; });
}

async function prepareTarget(): Promise<OpenNasTarget> {
  statusGeneration++;
  try {
    if (failedRunProbe) throw new NasTargetError("The previous NAS probe has not returned. Reconnect the share before retrying.");
    const target = await targetProbe(25_000, (pending) => {
      failedRunProbe = pending.finally(() => { failedRunProbe = null; });
    });
    recordTarget();
    return target;
  } catch (error) {
    recordTarget(error);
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
    throw new NasBackupError(`NAS ${name}/ must be a real directory on the same share, not a symlink or separate mount.`);
  }
  return directory;
}

// ── Database dumps ────────────────────────────────────────────────────────────────────────────────────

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

let pgDumpCache: string | null = null;

async function resolvePgDump(): Promise<string> {
  if (config.pgDumpPath) return config.pgDumpPath;
  if (pgDumpCache) return pgDumpCache;
  if (process.platform === "win32") {
    const base = path.join(process.env["ProgramFiles"] ?? "C:\\Program Files", "PostgreSQL");
    try {
      const versions = (await readdir(base)).filter((n) => /^\d+(\.\d+)*$/.test(n)).sort((a, b) => Number(b) - Number(a));
      for (const v of versions) {
        const exe = path.join(base, v, "bin", "pg_dump.exe");
        try {
          await stat(exe);
          pgDumpCache = exe;
          return exe;
        } catch {
          /* try the next installed version */
        }
      }
    } catch {
      /* no PostgreSQL folder: fall through to PATH */
    }
  }
  return "pg_dump";
}

async function dumpDatabase(conn: PgConnection, database: string, dbDir: string, stamp: string): Promise<{ file: string; bytes: number }> {
  const finalPath = path.join(dbDir, `${database}_${stamp}.dump`);
  const partial = `${finalPath}.partial`;
  const pgDump = await resolvePgDump();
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
    await rename(partial, finalPath);
    return { file: path.basename(finalPath), bytes };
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

/** Deletes dumps of the two databases whose file-name date is older than the retention window. */
async function pruneDumps(dbDir: string, databases: string[]): Promise<number> {
  const names = databases.map((d) => d.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
  const pattern = new RegExp(`^(?:${names})_(\\d{4})-(\\d{2})-(\\d{2})_(\\d{2})(\\d{2})(?:(\\d{2})_(\\d{3}))?\\.dump$`);
  const cutoff = Date.now() - config.nasBackupRetentionDays * 24 * 3600 * 1000;
  let removed = 0;
  for (const name of await readdir(dbDir)) {
    const m = pattern.exec(name);
    if (!m) continue;
    const created = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]),
      Number(m[4]), Number(m[5]), Number(m[6] ?? 0), Number(m[7] ?? 0)).getTime();
    if (created < cutoff) {
      await unlink(path.join(dbDir, name));
      removed += 1;
    }
  }
  return removed;
}

// ── Incremental mirror (robocopy / rsync) ──────────────────────────────────────────────────────────────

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
      // robocopy: 0-7 = success (bit 1: files copied, 2: extra files, 4: mismatches), 8+ = failures.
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
    // In additive mode, files disappearing from a live source need not stop archival copies.
    if (result.code !== 0 && (result.code !== 24 || del)) {
      throw new NasBackupError(`${label}: rsync failed (exit ${result.code}): ${tail(result.stderr)}`);
    }
    return "incremental copy finished (rsync)";
  } catch (err) {
    if (!isMissingProgram(err)) throw err;
    throw new NasBackupError(process.platform === "win32"
      ? `${label}: robocopy is not available on the backend service PATH.`
      : `${label}: install rsync on the backend host (sudo apt-get install rsync).`);
  }
}

// ── Orchestration ─────────────────────────────────────────────────────────────────────────────────────

export interface NasBackupActor {
  id: string | null;
  name: string;
  role: string | null;
}

const SCHEDULER_ACTOR: NasBackupActor = { id: null, name: "NAS Backup Scheduler", role: null };

let current: { startedAt: Date; triggeredBy: string } | null = null;

export function nasBackupRunning(): { startedAt: string; triggeredBy: string } | null {
  return current ? { startedAt: current.startedAt.toISOString(), triggeredBy: current.triggeredBy } : null;
}

async function execute(steps: NasBackupStep[], startedAt: Date): Promise<{ dbBytes: number | null; errors: string[] }> {
  if (!config.nasBackupDir) {
    throw new NasBackupError("NAS_BACKUP_DIR is not configured (set it in backend/.env and restart the server)");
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
  const databases = [conn.database, config.orthancIndexDb];
  if (conn.database === config.orthancIndexDb || databases.some((name) => !/^[a-zA-Z0-9_][a-zA-Z0-9_.-]*$/.test(name))) {
    throw new NasBackupError("The RIS and Orthanc backup database names must be distinct and contain only letters, digits, dot, underscore or hyphen.");
  }
  const target = await prepareTarget().catch((error: unknown) => {
    steps.push({ name: "NAS target", ok: false, detail: errorMessage(error) });
    throw error;
  });
  try {
    steps.push({ name: "NAS target", ok: true, detail: "Writable network target verified" });
    const marker = path.join(target.directory, RECOVERY_MARKER);
    // Both file mirrors are mutable, so an interrupted update must never be treated as a restorable set.
    const invalidated = await step("Recovery marker", async () => {
      await rm(marker, { force: true });
      return "Previous marker cleared before updating the backup";
    });
    if (!invalidated) return { dbBytes: null, errors };

    const stamp = dumpStamp(startedAt);
    let dbBytes = 0;
    let dbDir: string | undefined;
    const dumps: string[] = [];
    await step("db folder", async () => {
      dbDir = await targetSubdirectory(target, "db");
      return "Database dump directory verified";
    });
    const dumpDirectory = dbDir;
    if (dumpDirectory) {
      for (const database of databases) {
        await step(`pg_dump ${database}`, async () => {
          const { file, bytes } = await dumpDatabase(conn, database, dumpDirectory, stamp);
          dbBytes += bytes;
          dumps.push(file);
          return `${file} (${bytes} bytes)`;
        });
      }
    }
    await step("DICOM files", async () => mirrorFolder("DICOM files", config.orthancStorageDir, await targetSubdirectory(target, "orthanc-db")));
    await step("app data", async () => mirrorFolder("App data", config.dataDir, await targetSubdirectory(target, "data")));

    if (dumpDirectory && errors.length === 0 && dumps.length === 2) {
      const published = await step("Publish recovery set", async () => {
        const partial = `${marker}.${stamp}.tmp`;
        try {
          await writeFile(partial, [stamp, ...dumps, ""].join("\n"), { flag: "wx", mode: 0o600 });
          await rename(partial, marker);
        } finally {
          await rm(partial, { force: true }).catch(() => undefined);
        }
        return "Both dumps and mirrors marked complete";
      });
      if (published) {
        await step("prune old dumps", async () => {
          const removed = await pruneDumps(dumpDirectory, databases);
          return `${removed} dump(s) older than ${config.nasBackupRetentionDays} days removed`;
        });
      }
    }
    return { dbBytes: dbBytes > 0 ? dbBytes : null, errors };
  } finally {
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
  let errors: string[] = [];
  try {
    const result = await execute(steps, startedAt);
    dbBytes = result.dbBytes;
    errors = result.errors;
  } catch (err) {
    errors = [errorMessage(err)];
    if (!(err instanceof NasBackupError || err instanceof NasTargetError)) console.error("[nas-backup] unexpected error:", err);
  }

  try {
    const finished = new Date();
    const previous = await readNasBackupState();
    const ok = errors.length === 0;
    const state: NasBackupState = {
      lastRunAt: startedAt.toISOString(),
      finishedAt: finished.toISOString(),
      lastSuccessAt: ok ? startedAt.toISOString() : previous.lastSuccessAt,
      status: ok ? "SUCCESS" : "FAILED",
      durationMs: finished.getTime() - startedAt.getTime(),
      dbBackupSizeBytes: dbBytes,
      targetDir: config.nasBackupDir || null,
      triggeredBy,
      error: ok ? null : errors.join(" | "),
      steps,
    };

    latestState = state;
    try {
      await writeState(state);
    } catch (err) {
      console.error("[nas-backup] could not write last-backup.json:", errorMessage(err));
    }
    await logSystemAudit(actor, {
      action: ok ? "NAS_BACKUP_COMPLETED" : "NAS_BACKUP_FAILED",
      targetType: "Backup",
      details: {
        triggeredBy,
        targetDir: state.targetDir,
        durationMs: state.durationMs,
        dbBackupSizeBytes: state.dbBackupSizeBytes,
        ...(ok ? {} : { error: state.error }),
      },
    });
    console.log(`[nas-backup] ${state.status} in ${state.durationMs} ms (${triggeredBy})${ok ? "" : `: ${state.error}`}`);
    return state;
  } finally {
    current = null;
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
    console.error("[nas-backup] the cron expression never fires; the schedule is disabled");
    return;
  }
  const due = nextRunAt;
  timer = setTimeout(() => {
    if (Date.now() < due.getTime()) {
      arm(); // woke up early (long delay was chunked): keep waiting for the same run
      return;
    }
    nextRunAt = null;
    runNasBackup("scheduler").catch((err: unknown) => {
      console.log(`[nas-backup] scheduled run skipped: ${errorMessage(err)}`);
    });
    arm();
  }, Math.min(Math.max(due.getTime() - Date.now(), 1000), MAX_TIMER_MS));
  timer.unref();
}

/** Starts the daily schedule when NAS_BACKUP_DIR is configured. Safe to call once at startup. */
export function startNasBackupScheduler(): void {
  if (!config.nasBackupDir) {
    console.log("[nas-backup] NAS_BACKUP_DIR is not set: automatic NAS backup is disabled.");
    return;
  }
  try {
    spec = parseCron(config.nasBackupCron);
  } catch (err) {
    console.error(`[nas-backup] invalid NAS_BACKUP_CRON "${config.nasBackupCron}": ${errorMessage(err)}. Schedule disabled.`);
    return;
  }
  nextRunAt = null;
  arm();
  console.log(
    `[nas-backup] scheduled "${config.nasBackupCron}" -> ${config.nasBackupDir}` +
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
  targetDir: string | null;
  cron: string;
  scheduleActive: boolean;
  nextRunAt: string | null;
  retentionDays: number;
  mirrorDelete: boolean;
  running: boolean;
  runningSince: string | null;
  runningTriggeredBy: string | null;
  target: NasTargetStatus;
  last: NasBackupState | null;
}

export async function getNasBackupStatus(): Promise<NasBackupStatusResponse> {
  refreshTargetStatus();
  const state = await readNasBackupState();
  const running = nasBackupRunning();
  return {
    configured: config.nasBackupDir !== "",
    targetDir: config.nasBackupDir || null,
    cron: config.nasBackupCron,
    scheduleActive: timer !== null,
    nextRunAt: timer !== null && nextRunAt ? nextRunAt.toISOString() : null,
    retentionDays: config.nasBackupRetentionDays,
    mirrorDelete: config.nasBackupMirrorDelete,
    running: running !== null,
    runningSince: running?.startedAt ?? null,
    runningTriggeredBy: running?.triggeredBy ?? null,
    target: targetStatus,
    last: state.lastRunAt ? state : null,
  };
}
