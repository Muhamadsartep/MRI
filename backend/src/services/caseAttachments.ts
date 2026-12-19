import { lstat, open, rm } from "node:fs/promises";
import path from "node:path";
import { config } from "../config.js";
import { HttpError } from "../errors.js";
import type { Prisma } from "../generated/prisma/client.js";

export const attachmentsDir = path.join(config.dataDir, "attachments");
export const MAX_ATTACHMENTS = 10;
export const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;
const storedNamePattern = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\.(?:png|jpg|webp|pdf)$/;

const mimeByExt = { png: "image/png", jpg: "image/jpeg", webp: "image/webp", pdf: "application/pdf" } as const;
type Extension = keyof typeof mimeByExt;

export const attachmentSelect = {
  id: true,
  caseId: true,
  originalName: true,
  mimeType: true,
  sizeBytes: true,
  uploadedById: true,
  createdAt: true,
} as const satisfies Prisma.CaseAttachmentSelect;

const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const jpeg = Buffer.from([0xff, 0xd8, 0xff]);

function sniff(bytes: Buffer): Extension | undefined {
  if (bytes.subarray(0, 8).equals(png)) return "png";
  if (bytes.subarray(0, 3).equals(jpeg)) return "jpg";
  if (bytes.toString("latin1", 0, 4) === "RIFF" && bytes.toString("latin1", 8, 12) === "WEBP" &&
      ["VP8 ", "VP8L", "VP8X"].includes(bytes.toString("latin1", 12, 16))) return "webp";
  if (/^%PDF-[12]\.[0-9](?:\r|\n)/.test(bytes.toString("latin1"))) return "pdf";
}

/** Ignore both the declared MIME and path information in the submitted name. */
export async function inspectAttachment(file: Express.Multer.File) {
  const base = path.win32.basename(file.originalname)
    .replace(/[\p{Cc}\p{Cf}]/gu, "").trim();
  const supplied = path.extname(base).toLowerCase();
  const extension = supplied === ".jpeg" ? ".jpg" : supplied;
  const handle = await open(file.path, "r");
  let actual: Extension | undefined;
  try {
    const header = Buffer.alloc(16);
    const { bytesRead } = await handle.read(header, 0, header.length, 0);
    actual = sniff(header.subarray(0, bytesRead));
  } finally {
    await handle.close();
  }
  if (!actual || extension !== `.${actual}`) {
    throw new HttpError(400, "Only genuine JPG, PNG, WebP and PDF files with matching extensions are allowed.");
  }
  const stem = [...base.slice(0, -supplied.length)].slice(0, 190).join("").trim() || "attachment";
  return { originalName: `${stem}${supplied}`, ext: actual, mimeType: mimeByExt[actual] };
}

export function attachmentPath(name: string): string | null {
  return storedNamePattern.test(name) ? path.join(attachmentsDir, name) : null;
}

export async function readableAttachment(name: string, mimeType: string): Promise<string> {
  const file = attachmentPath(name);
  const ext = path.extname(name).slice(1) as Extension;
  if (!file || mimeByExt[ext] !== mimeType) throw new HttpError(404, "Attachment file not found.");
  const stat = await lstat(file).catch((err: NodeJS.ErrnoException) => {
    if (err.code === "ENOENT") return null;
    throw err;
  });
  if (!stat?.isFile()) throw new HttpError(404, "Attachment file not found.");
  return file;
}

interface AttachmentCase {
  id: string;
  assignedDoctorId: string | null;
  status: string;
  lockedAt: Date | null;
}

/** Serialize writes/count checks for one case, including case deletion and concurrent sign-off. */
export async function lockAttachmentCase(tx: Prisma.TransactionClient, caseId: string): Promise<AttachmentCase> {
  const [record] = await tx.$queryRaw<AttachmentCase[]>`
    SELECT "id", "assignedDoctorId", "status", "lockedAt" FROM "Case" WHERE "id" = ${caseId} FOR UPDATE
  `;
  if (!record) throw new HttpError(404, "Case not found.");
  return record;
}

export async function removeAttachmentFile(storedName: string): Promise<boolean> {
  const file = attachmentPath(storedName);
  if (!file) return false;
  try {
    await rm(file, { force: true });
    return true;
  } catch (error) {
    console.error("[attachments] could not remove file", storedName, (error as NodeJS.ErrnoException).code);
    return false;
  }
}
