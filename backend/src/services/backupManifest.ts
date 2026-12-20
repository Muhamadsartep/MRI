import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { lstat, mkdir, readFile } from "node:fs/promises";
import path from "node:path";

export interface BackupManifestFile {
  /** Forward-slash relative path within the snapshot directory (e.g. "db/ris.dump", "data/branding.json"). */
  path: string;
  sizeBytes: number;
  sha256: string;
}

export interface BackupManifest {
  format: "ris-backup-snapshot";
  version: 1;
  id: string;
  createdAt: string;
  triggeredBy: string;
  database: {
    risDb: string;
    orthancIndexDb: string | null;
    orthancIncluded: boolean;
  };
  orthanc: {
    mode: "auto" | "always" | "off";
    indexDumped: boolean;
    storageSynced: boolean;
    storageTarget: string | null;
    detail: string;
  };
  files: BackupManifestFile[];
  totalFiles: number;
  totalSizeBytes: number;
  /** SHA-256 of the canonical sorted SHA256SUMS lines for `files`. */
  digestSha256: string;
}

export function sha256Text(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

export function sha256File(filePath: string): Promise<{ sha256: string; sizeBytes: number }> {
  return new Promise((resolve, reject) => {
    const hash = createHash("sha256");
    let sizeBytes = 0;
    const stream = createReadStream(filePath);
    stream.on("data", (chunk: Buffer) => {
      sizeBytes += chunk.length;
      hash.update(chunk);
    });
    stream.on("error", reject);
    stream.on("end", () => resolve({ sha256: hash.digest("hex"), sizeBytes }));
  });
}

export async function copyFileWithSha256(src: string, dst: string): Promise<{ sha256: string; sizeBytes: number }> {
  await mkdir(path.dirname(dst), { recursive: true });
  return new Promise((resolve, reject) => {
    const hash = createHash("sha256");
    let sizeBytes = 0;
    const rs = createReadStream(src);
    const ws = createWriteStream(dst, { flags: "w", mode: 0o600 });
    let settled = false;
    const fail = (err: unknown) => {
      if (settled) return;
      settled = true;
      rs.destroy();
      ws.destroy();
      reject(err);
    };
    rs.on("error", fail);
    ws.on("error", fail);
    rs.on("data", (chunk: Buffer) => {
      sizeBytes += chunk.length;
      hash.update(chunk);
    });
    ws.on("finish", () => {
      if (settled) return;
      settled = true;
      resolve({ sha256: hash.digest("hex"), sizeBytes });
    });
    rs.pipe(ws);
  });
}

function compareRelPaths(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function sortManifestFiles(files: readonly BackupManifestFile[]): BackupManifestFile[] {
  return [...files].sort((a, b) => compareRelPaths(a.path, b.path));
}

export function formatSha256Sums(files: readonly BackupManifestFile[]): string {
  return sortManifestFiles(files)
    .map((f) => `${f.sha256}  ${f.path}\n`)
    .join("");
}

export function computeManifestDigest(files: readonly BackupManifestFile[]): string {
  return sha256Text(formatSha256Sums(files));
}

export function isSafeRelativeManifestPath(rel: string): boolean {
  if (!rel || rel.startsWith("/") || rel.startsWith("\\") || /^[a-zA-Z]:/.test(rel)) return false;
  if (rel.includes("\\") || rel.includes("\0")) return false;
  const parts = rel.split("/");
  return parts.every((p) => p !== "" && p !== "." && p !== "..");
}

export interface VerifySnapshotResult {
  ok: boolean;
  manifest: BackupManifest | null;
  verifiedFiles: number;
  errors: string[];
}

export async function verifySnapshotDirectory(snapshotDir: string): Promise<VerifySnapshotResult> {
  const errors: string[] = [];
  const manifestPath = path.join(snapshotDir, "manifest.json");
  let parsed: BackupManifest;
  try {
    const raw = await readFile(manifestPath, "utf8");
    parsed = JSON.parse(raw) as BackupManifest;
  } catch (err) {
    return {
      ok: false,
      manifest: null,
      verifiedFiles: 0,
      errors: [`Cannot read or parse manifest.json: ${err instanceof Error ? err.message : String(err)}`],
    };
  }

  if (parsed?.format !== "ris-backup-snapshot" || parsed?.version !== 1 || !Array.isArray(parsed.files)) {
    return { ok: false, manifest: null, verifiedFiles: 0, errors: ["Invalid manifest.json format or version."] };
  }

  const expectedDigest = computeManifestDigest(parsed.files);
  if (parsed.digestSha256 !== expectedDigest) {
    errors.push(`manifest digestSha256 mismatch (expected ${expectedDigest}, found ${String(parsed.digestSha256)})`);
  }

  try {
    const sums = await readFile(path.join(snapshotDir, "SHA256SUMS"), "utf8");
    if (sums !== formatSha256Sums(parsed.files)) {
      errors.push("SHA256SUMS does not match manifest.json file list.");
    }
  } catch {
    // SHA256SUMS is optional for backwards compatibility if omitted, though we always write it.
  }

  const resolvedRoot = path.resolve(snapshotDir);
  let verifiedFiles = 0;
  for (const entry of parsed.files) {
    if (!isSafeRelativeManifestPath(entry.path)) {
      errors.push(`Unsafe file path in manifest: ${entry.path}`);
      continue;
    }
    if (!/^[0-9a-f]{64}$/.test(entry.sha256)) {
      errors.push(`Invalid SHA-256 format for ${entry.path}`);
      continue;
    }
    const targetFile = path.resolve(resolvedRoot, ...entry.path.split("/"));
    if (!targetFile.startsWith(`${resolvedRoot}${path.sep}`)) {
      errors.push(`Path escapes snapshot directory: ${entry.path}`);
      continue;
    }
    try {
      const info = await lstat(targetFile);
      if (info.isSymbolicLink() || !info.isFile()) {
        errors.push(`Not a regular file: ${entry.path}`);
        continue;
      }
      const actual = await sha256File(targetFile);
      if (actual.sizeBytes !== entry.sizeBytes) {
        errors.push(`Size mismatch for ${entry.path} (expected ${entry.sizeBytes}, got ${actual.sizeBytes})`);
        continue;
      }
      if (actual.sha256 !== entry.sha256) {
        errors.push(`Checksum mismatch for ${entry.path}`);
        continue;
      }
      verifiedFiles += 1;
    } catch (err) {
      errors.push(`Missing or unreadable file ${entry.path}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  return {
    ok: errors.length === 0,
    manifest: parsed,
    verifiedFiles,
    errors,
  };
}
