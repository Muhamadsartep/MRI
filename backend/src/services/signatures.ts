import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { config } from "../config.js";

/** Largest accepted signature / stamp image. */
export const MAX_SIGNATURE_BYTES = 2 * 1024 * 1024;

export type SignatureExt = "png" | "jpg";

/**
 * Identifies the image from its first bytes (never from the client-supplied name or MIME type), so only genuine
 * PNG and JPEG files are ever stored.
 */
export function sniffSignatureExt(buf: Buffer): SignatureExt | null {
  if (buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    return "png";
  }
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "jpg";
  return null;
}

/** Only names produced by `storeSignature` are ever read back: no separators, no dots except the extension. */
const SAFE_NAME = /^[A-Za-z0-9_-]+\.(png|jpg)$/;

export function isSafeSignatureName(name: string): boolean {
  return SAFE_NAME.test(name);
}

export function signatureFile(name: string): string {
  if (!isSafeSignatureName(name)) throw new Error("Unsafe signature file name");
  return path.join(config.signaturesDir, name);
}

/** Writes the image atomically and returns its stored file name (`<userId>-<version>.<ext>`). */
export async function storeSignature(userId: string, buf: Buffer, ext: SignatureExt): Promise<string> {
  await mkdir(config.signaturesDir, { recursive: true });
  const name = `${userId}-${Date.now().toString(36)}.${ext}`;
  const target = signatureFile(name);
  const tmp = `${target}.${process.pid}.tmp`;
  await writeFile(tmp, buf);
  await rename(tmp, target);
  return name;
}

/** Best effort: a leftover file is harmless, so failures are only logged. */
export async function removeSignatureFile(name: string | null): Promise<void> {
  if (!name || !isSafeSignatureName(name)) return;
  try {
    await rm(signatureFile(name), { force: true });
  } catch (err) {
    console.error(`[signatures] could not delete ${name}:`, err instanceof Error ? err.message : err);
  }
}
