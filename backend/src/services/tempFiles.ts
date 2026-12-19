import { mkdir, lstat, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

/** Where multer stages ZIP uploads before they are streamed to Orthanc. */
export const uploadDir = path.join(tmpdir(), "ris-uploads");
/** `<Date.now()>-<random>.zip`, as named by the upload route. */
export const UPLOAD_ZIP_PATTERN = /^\d+-\d+\.zip$/;
/** `<uuid>.tmp`, as named by the attachment upload route before it validates and renames a file. */
export const ATTACHMENT_TMP_PATTERN = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\.tmp$/;

/** Never touch a file an upload could still be writing or streaming (a long Orthanc upload can take 10 minutes). */
export const ORPHAN_MIN_AGE_MS = 2 * 60 * 60 * 1000;
export const CLEANUP_INTERVAL_MS = 6 * 60 * 60 * 1000;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const code = (error: unknown) => (error as NodeJS.ErrnoException).code ?? "unknown";

/** Create the staging folder on demand, so a tmp cleaner deleting it while the server runs cannot break uploads. */
export async function ensureUploadDir(): Promise<string> {
  await mkdir(uploadDir, { recursive: true, mode: 0o700 });
  return uploadDir;
}

/**
 * Removes a temporary file and never throws, so cleanup in a `finally` cannot replace the real error or response.
 * Windows reports EBUSY/EPERM while a just-destroyed read stream still holds the file, so those are retried.
 */
export async function removeTempFile(file: string, retries = 4): Promise<boolean> {
  for (let attempt = 0; ; attempt++) {
    try {
      await rm(file, { force: true });
      return true;
    } catch (error) {
      const transient = ["EBUSY", "EPERM", "EACCES"].includes(code(error));
      if (!transient || attempt >= retries) {
        console.error(`[temp-files] could not remove ${path.basename(file)} (${code(error)})`);
        return false;
      }
      await sleep(50 * 2 ** attempt);
    }
  }
}

export interface SweepResult {
  removed: number;
  failed: number;
}

/**
 * Deletes regular files in one directory whose names match `pattern` and which were last modified more than
 * `maxAgeMs` ago. Subfolders, links and differently named files are never touched. Never throws.
 */
export async function sweepOrphans(
  dir: string,
  pattern: RegExp,
  maxAgeMs = ORPHAN_MIN_AGE_MS,
  now = Date.now(),
): Promise<SweepResult> {
  const result: SweepResult = { removed: 0, failed: 0 };
  try {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (!entry.isFile() || !pattern.test(entry.name)) continue;
      const file = path.join(dir, entry.name);
      try {
        const info = await lstat(file);
        if (!info.isFile() || now - info.mtimeMs <= maxAgeMs) continue;
        // Retries are for transient Windows locks; a recent file is never reached.
        if (await removeTempFile(file, 1)) result.removed += 1;
        else result.failed += 1;
      } catch (error) {
        // The file finished (or was removed) between readdir and lstat: that is normal for a live upload folder.
        if (code(error) === "ENOENT") continue;
        result.failed += 1;
        console.error(`[temp-files] could not inspect ${entry.name} (${code(error)})`);
      }
    }
  } catch (error) {
    if (code(error) !== "ENOENT") console.error(`[temp-files] could not scan ${path.basename(dir)} (${code(error)})`);
  }
  return result;
}

export interface CleanupTarget {
  dir: string;
  pattern: RegExp;
}

let timer: NodeJS.Timeout | null = null;
let running = false;

/** One pass over every target. Overlapping passes are skipped. */
export async function runTempCleanup(targets: readonly CleanupTarget[]): Promise<void> {
  if (running) return;
  running = true;
  try {
    for (const target of targets) {
      const { removed, failed } = await sweepOrphans(target.dir, target.pattern);
      if (removed > 0 || failed > 0) {
        console.log(`[temp-files] ${path.basename(target.dir)}: removed ${removed} orphaned file(s)${failed ? `, ${failed} failed` : ""}`);
      }
    }
  } catch (error) {
    console.error("[temp-files] cleanup failed:", error instanceof Error ? error.message : error);
  } finally {
    running = false;
  }
}

/** Runs once now (without delaying startup) and then every 6 hours. The timer never keeps the process alive. */
export function startTempCleanup(targets: readonly CleanupTarget[], intervalMs = CLEANUP_INTERVAL_MS): void {
  stopTempCleanup();
  void runTempCleanup(targets);
  timer = setInterval(() => void runTempCleanup(targets), intervalMs);
  timer.unref();
}

export function stopTempCleanup(): void {
  if (timer) clearInterval(timer);
  timer = null;
}
