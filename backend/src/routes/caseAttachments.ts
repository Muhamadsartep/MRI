import { randomUUID } from "node:crypto";
import { mkdir, rename } from "node:fs/promises";
import { Router, type Request } from "express";
import multer from "multer";
import { logAudit } from "../audit.js";
import { requireRole } from "../auth.js";
import { prisma } from "../db.js";
import { HttpError } from "../errors.js";
import {
  attachmentPath, attachmentSelect, attachmentsDir, inspectAttachment, lockAttachmentCase,
  MAX_ATTACHMENT_BYTES, MAX_ATTACHMENTS, readableAttachment, removeAttachmentFile,
} from "../services/caseAttachments.js";
import { removeTempFile } from "../services/tempFiles.js";
import { assertDoctorAccess, caseId } from "./cases.js";

export const caseAttachmentsRouter: Router = Router({ mergeParams: true });

const access = requireRole("STAFF", "DOCTOR", "ADMIN");
const receive = multer({
  defParamCharset: "utf8", // Browser multipart filenames can be Arabic/Kurdish as well as ASCII.
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => {
      mkdir(attachmentsDir, { recursive: true, mode: 0o700 }).then(
        () => cb(null, attachmentsDir), (err: Error) => cb(err, attachmentsDir),
      );
    },
    // The NAS skips *.tmp. Incomplete uploads never have a served file name.
    filename: (_req, _file, cb) => cb(null, `${randomUUID()}.tmp`),
  }),
  limits: { fileSize: MAX_ATTACHMENT_BYTES + 1, files: MAX_ATTACHMENTS, fields: 0, parts: MAX_ATTACHMENTS + 1 },
}).array("files", MAX_ATTACHMENTS);

function attachmentId(req: Request): string {
  const id = req.params["attachmentId"];
  if (typeof id !== "string" || !id) throw new HttpError(404, "Attachment not found.");
  return id;
}

caseAttachmentsRouter.post("/", access, async (req, _res, next) => {
  // Authorize before buffering any request body to disk. Check again under the write lock.
  const record = await prisma.case.findUnique({ where: { id: caseId(req) }, select: { assignedDoctorId: true } });
  if (!record) throw new HttpError(404, "Case not found.");
  assertDoctorAccess(req, record);
  next();
}, receive, async (req, res) => {
  const files = Array.isArray(req.files) ? req.files : [];
  const id = caseId(req);
  const moved: string[] = [];
  try {
    if (!files.length) throw new HttpError(400, 'Upload at least one attachment in the multipart field "files".');
    const records: { originalName: string; mimeType: string; sizeBytes: number; storedName: string }[] = [];
    for (const file of files) {
      if (file.size > MAX_ATTACHMENT_BYTES) throw new HttpError(413, "Each attachment must be 10 MB or smaller.");
      const { originalName, ext, mimeType } = await inspectAttachment(file);
      records.push({ originalName, mimeType, sizeBytes: file.size, storedName: `${randomUUID()}.${ext}` });
    }

    const items = await prisma.$transaction(async (tx) => {
      assertDoctorAccess(req, await lockAttachmentCase(tx, id));
      const count = await tx.caseAttachment.count({ where: { caseId: id } });
      if (count + records.length > MAX_ATTACHMENTS) throw new HttpError(409, "A case can have at most 10 attachments.");
      for (const [i, record] of records.entries()) {
        await rename(files[i]!.path, attachmentPath(record.storedName)!);
        moved.push(record.storedName);
      }
      return tx.caseAttachment.createManyAndReturn({
        data: records.map((record) => ({ ...record, caseId: id, uploadedById: req.user?.id ?? null })),
        select: attachmentSelect,
      });
    });
    await Promise.all(items.map((item) => logAudit(req, {
      action: "ATTACHMENT_UPLOADED",
      targetType: "CaseAttachment",
      targetId: item.id,
      details: { caseId: id, mimeType: item.mimeType, sizeBytes: item.sizeBytes },
    })));
    res.setHeader("Cache-Control", "private, no-store");
    res.status(201).json({ items });
  } catch (error) {
    if (moved.length) {
      // If the connection dropped at commit, do not remove files now referenced by committed rows.
      try {
        const kept = await prisma.caseAttachment.findMany({
          where: { storedName: { in: moved } }, select: { storedName: true },
        });
        const names = new Set(kept.map((row) => row.storedName));
        await Promise.all(moved.filter((name) => !names.has(name)).map(removeAttachmentFile));
      } catch {
        console.error("[attachments] could not reconcile files after an interrupted upload", id);
      }
    }
    throw error;
  } finally {
    // Renamed files are already gone; anything rejected or left behind is removed (never throws).
    await Promise.all(files.map((file) => removeTempFile(file.path)));
  }
});

caseAttachmentsRouter.get("/", access, async (req, res) => {
  const record = await prisma.case.findUnique({
    where: { id: caseId(req) },
    select: {
      assignedDoctorId: true,
      attachments: { select: attachmentSelect, orderBy: [{ createdAt: "desc" }, { id: "desc" }] },
    },
  });
  if (!record) throw new HttpError(404, "Case not found.");
  assertDoctorAccess(req, record);
  res.setHeader("Cache-Control", "private, no-store");
  res.json({ items: record.attachments });
});

caseAttachmentsRouter.get("/:attachmentId/file", access, async (req, res, next) => {
  const record = await prisma.case.findUnique({
    where: { id: caseId(req) },
    select: {
      assignedDoctorId: true,
      attachments: {
        where: { id: attachmentId(req) },
        select: { originalName: true, storedName: true, mimeType: true },
      },
    },
  });
  if (!record) throw new HttpError(404, "Case not found.");
  assertDoctorAccess(req, record);
  const file = record.attachments[0];
  if (!file) throw new HttpError(404, "Attachment not found.");
  const full = await readableAttachment(file.storedName, file.mimeType);
  const ascii = file.originalName.replace(/[^A-Za-z0-9 ._-]/g, "_") || "attachment";
  const encoded = encodeURIComponent(file.originalName).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  res.set({
    "Content-Type": file.mimeType,
    "Content-Disposition": `inline; filename="${ascii}"; filename*=UTF-8''${encoded}`,
    "X-Content-Type-Options": "nosniff",
    "Cache-Control": "private, no-store",
    "Referrer-Policy": "no-referrer",
  });
  res.sendFile(full, { cacheControl: false, lastModified: false, dotfiles: "deny" }, (err) => {
    if (!err || res.destroyed) return;
    if (res.headersSent) { res.destroy(); return; }
    res.removeHeader("Content-Disposition");
    res.removeHeader("Content-Type");
    const missing = (err as NodeJS.ErrnoException).code === "ENOENT" || ("status" in err && err.status === 404);
    next(missing ? new HttpError(404, "Attachment file not found.") : err);
  });
});

caseAttachmentsRouter.delete("/:attachmentId", requireRole("STAFF", "ADMIN"), async (req, res) => {
  const id = caseId(req);
  const item = await prisma.$transaction(async (tx) => {
    const record = await lockAttachmentCase(tx, id);
    if (req.user?.role === "STAFF" && (record.lockedAt !== null || record.status !== "PENDING")) {
      throw new HttpError(403, "Only an administrator can delete attachments on a finalized case.");
    }
    const found = await tx.caseAttachment.findFirst({ where: { id: attachmentId(req), caseId: id } });
    if (!found) throw new HttpError(404, "Attachment not found.");
    await tx.caseAttachment.delete({ where: { id: found.id } });
    return found;
  });
  const fileRemoved = await removeAttachmentFile(item.storedName);
  await logAudit(req, {
    action: "ATTACHMENT_DELETED",
    targetType: "CaseAttachment",
    targetId: item.id,
    details: { caseId: id, fileRemoved },
  });
  res.sendStatus(204);
});
