import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { config } from "../config.js";

/** Largest accepted letterhead image (a 2480 px wide PNG/JPG banner is usually well below 1 MB). */
export const MAX_LETTERHEAD_BYTES = 3 * 1024 * 1024;

export const LETTERHEAD_KINDS = ["header", "footer"] as const;
export type LetterheadKind = (typeof LETTERHEAD_KINDS)[number];

export function isLetterheadKind(value: unknown): value is LetterheadKind {
  return value === "header" || value === "footer";
}

export type LetterheadExt = "png" | "jpg" | "webp";

/**
 * Identifies the image from its first bytes (never from the client-supplied name or MIME type), so only genuine
 * PNG, JPEG and WebP files are ever stored.
 */
export function sniffLetterheadExt(buf: Buffer): LetterheadExt | null {
  if (buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    return "png";
  }
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "jpg";
  // WebP: "RIFF" <size> "WEBP"
  if (buf.length >= 12 && buf.toString("latin1", 0, 4) === "RIFF" && buf.toString("latin1", 8, 12) === "WEBP") {
    return "webp";
  }
  return null;
}

/** Only names produced by `storeLetterhead` are ever read back: no separators, no dots except the extension. */
const SAFE_NAME = /^(header|footer)-[a-z0-9]+\.(png|jpg|webp)$/;

export function isSafeLetterheadName(name: string, kind?: LetterheadKind): boolean {
  return SAFE_NAME.test(name) && (kind === undefined || name.startsWith(`${kind}-`));
}

export function letterheadFile(name: string): string {
  if (!isSafeLetterheadName(name)) throw new Error("Unsafe letterhead file name");
  return path.join(config.brandingDir, name);
}

export function letterheadMime(name: string): string {
  if (name.endsWith(".png")) return "image/png";
  if (name.endsWith(".webp")) return "image/webp";
  return "image/jpeg";
}

/** Writes the image atomically and returns its stored file name (`<kind>-<version>.<ext>`). */
export async function storeLetterhead(kind: LetterheadKind, buf: Buffer, ext: LetterheadExt): Promise<string> {
  await mkdir(config.brandingDir, { recursive: true });
  const name = `${kind}-${Date.now().toString(36)}.${ext}`;
  const target = letterheadFile(name);
  const tmp = `${target}.${process.pid}.tmp`;
  await writeFile(tmp, buf);
  await rename(tmp, target);
  return name;
}

/** Best effort: a leftover file is harmless, so failures are only logged. */
export async function removeLetterheadFile(name: string | null): Promise<void> {
  if (!name || !isSafeLetterheadName(name)) return;
  try {
    await rm(letterheadFile(name), { force: true });
  } catch (err) {
    console.error(`[branding] could not delete ${name}:`, err instanceof Error ? err.message : err);
  }
}
