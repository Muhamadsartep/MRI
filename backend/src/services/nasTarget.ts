import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, open, opendir, readFile, readlink, realpath, unlink, writeFile, type FileHandle } from "node:fs/promises";
import path from "node:path";

export type NasTargetState = "disabled" | "checking" | "ready" | "unmounted" | "unreachable";

export interface NasTargetStatus {
  state: NasTargetState;
  /** null = no result yet, or not reliably known; Windows does not require a separate mount. */
  mounted: boolean | null;
  reachable: boolean | null;
  checkedAt: string | null;
  error: string | null;
}

export class NasTargetError extends Error {
  constructor(message: string, readonly state: "unmounted" | "unreachable" = "unreachable", readonly mounted: boolean | null = null) {
    super(message);
  }
}

export interface OpenNasTarget {
  /** On Linux, paths MUST remain relative to this pinned directory, not the configured mount path. */
  directory: string;
  device: number | null;
  close: () => Promise<void>;
}

const remoteTypes = new Set(["cifs", "smb3", "nfs", "nfs4"]);
export const EXCLUDE_FILE_NAMES = ["last-backup.json", "backup-history.json"];
export const EXCLUDE_FILE_GLOBS = ["*.tmp"];

/** Empty scaffolding, state files, temp files and links do not count as a payload safe to mirror-delete from. */
export async function hasMirrorPayload(root: string): Promise<boolean> {
  const pending = [root];
  while (pending.length) {
    const directory = pending.pop()!;
    for await (const entry of await opendir(directory)) {
      if (EXCLUDE_FILE_NAMES.includes(entry.name) || entry.name.endsWith(".tmp")) continue;
      if (entry.isFile()) return true;
      if (entry.isDirectory()) pending.push(path.join(directory, entry.name));
    }
  }
  return false;
}

/** Match by the opened directory's mount ID, not path or device number (bind and stacked mounts can share both). */
export function nasMountType(fdinfo: string, mountinfo: string): string | null {
  const id = /^mnt_id:\s*(\d+)\s*$/m.exec(fdinfo)?.[1];
  if (!id) return null;
  const line = mountinfo.split("\n").find((entry) => entry.startsWith(`${id} `));
  const separator = line?.indexOf(" - ") ?? -1;
  return separator < 0 ? null : line!.slice(separator + 3).split(" ", 1)[0] ?? null;
}

export function isNetworkMount(type: string | null): boolean {
  return type !== null && remoteTypes.has(type);
}

export function pathsOverlap(a: string, b: string): boolean {
  const inside = (child: string, parent: string) => {
    const difference = path.relative(parent, child);
    return difference !== ".." && !difference.startsWith(`..${path.sep}`) && !path.isAbsolute(difference);
  };
  return inside(a, b) || inside(b, a);
}

function assertSeparateTarget(target: string, sources: readonly string[]) {
  for (const source of sources) {
    if (pathsOverlap(target, source)) {
      throw new NasTargetError(`NAS_BACKUP_DIR must not overlap a backup source folder (${source}).`);
    }
  }
}

/** Validate and write-probe an existing network target. Never create the configured target path. */
export async function openNasTarget(target: string, sources: readonly string[], signal: AbortSignal): Promise<OpenNasTarget> {
  const linux = process.platform === "linux";
  const windows = process.platform === "win32";
  if (linux ? !path.isAbsolute(target) : !windows || !/^\\\\[^\\.?\s][^\\/:]*\\[^\\/:]+(?:\\|$)/.test(target)) {
    throw new NasTargetError("Set NAS_BACKUP_DIR to an absolute mounted NAS path on Linux or a UNC share on Windows.");
  }
  const resolved = path.resolve(target);
  assertSeparateTarget(resolved, sources);
  let handle: FileHandle | undefined;
  let mounted: boolean | null = null;
  let success = false;
  try {
    let directory = resolved;
    let device: number | null = null;
    if (linux) {
      // The trailing /. traverses x-systemd.automount. Opening is read-only and cannot create anything locally.
      handle = await open(`${resolved}/.`, constants.O_RDONLY | constants.O_DIRECTORY);
      signal.throwIfAborted();
      const fd = handle.fd;
      directory = `/proc/${process.pid}/fd/${fd}`;
      const [fdinfo, mountinfo] = await Promise.all([
        readFile(`/proc/self/fdinfo/${fd}`, "utf8"),
        readFile("/proc/self/mountinfo", "utf8"),
      ]);
      if (!isNetworkMount(nasMountType(fdinfo, mountinfo))) {
        throw new NasTargetError(
          "NAS_BACKUP_DIR is not on an active SMB/NFS mount. Reconnect the share and verify it with findmnt; no backup files were written.",
          "unmounted", false,
        );
      }
      mounted = true;
      assertSeparateTarget(await readlink(directory), sources);
      device = (await handle.stat()).dev;
    } else {
      const info = await lstat(directory);
      if (!info.isDirectory() || info.isSymbolicLink()) throw new NasTargetError("NAS_BACKUP_DIR must be a UNC directory, not a link.");
      // Keep using the UNC path (no mapped drives); reject a resolved alias if it overlaps a source.
      assertSeparateTarget(await realpath(directory), sources);
    }
    // Missing source directories are handled by their individual backup steps. Real paths catch source aliases.
    const realSources: string[] = [];
    for (const source of sources) {
      signal.throwIfAborted();
      try {
        realSources.push(await realpath(source));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
    }
    assertSeparateTarget(linux ? await readlink(directory) : directory, realSources);
    signal.throwIfAborted();
    const probe = path.join(directory, `.ris-write-test-${randomUUID()}.tmp`);
    await writeFile(probe, "", { flag: "wx", mode: 0o600 });
    await unlink(probe);
    signal.throwIfAborted();
    success = true;
    return { directory, device, close: async () => { await handle?.close(); } };
  } catch (error) {
    if (error instanceof NasTargetError) throw error;
    const code = (error as NodeJS.ErrnoException).code;
    throw new NasTargetError(
      `NAS target could not be opened or written${code ? ` (${code})` : ""}. ${
        linux ? "Check findmnt, network connectivity and the backend service user's mount permissions."
          : "Check the UNC share, network connectivity and SMB permissions for the backend service account."
      }`,
      "unreachable", mounted,
    );
  } finally {
    if (!success) await handle?.close();
  }
}

/** Validate and write-probe a local backup directory (used when BACKUP_DIR is configured instead of NAS_BACKUP_DIR). */
export async function openLocalBackupTarget(target: string, sources: readonly string[], signal: AbortSignal): Promise<OpenNasTarget> {
  if (!target.trim()) {
    throw new NasTargetError("BACKUP_DIR is empty.");
  }
  const resolved = path.resolve(target);
  assertSeparateTarget(resolved, sources);
  signal.throwIfAborted();
  await mkdir(resolved, { recursive: true });
  const info = await lstat(resolved);
  if (!info.isDirectory() || info.isSymbolicLink()) {
    throw new NasTargetError("BACKUP_DIR must be a real directory, not a symlink.");
  }
  assertSeparateTarget(await realpath(resolved), sources);
  const realSources: string[] = [];
  for (const source of sources) {
    signal.throwIfAborted();
    try {
      realSources.push(await realpath(source));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  assertSeparateTarget(await realpath(resolved), realSources);
  signal.throwIfAborted();
  const probe = path.join(resolved, `.ris-write-test-${randomUUID()}.tmp`);
  await writeFile(probe, "", { flag: "wx", mode: 0o600 });
  await unlink(probe);
  signal.throwIfAborted();
  return { directory: resolved, device: null, close: async () => {} };
}
