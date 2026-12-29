import { Router, type Request, type RequestHandler } from "express";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import multer from "multer";
import { z } from "zod";
import {
  cleanDicomName,
  modalitySchema,
  normalizeName,
  newReportToken,
  normalizePhone,
  paymentStatusSchema,
  resolvePaidAmount,
  urgencySchema,
  withOhifUrl,
} from "../domain.js";
import { logAudit } from "../audit.js";
import { requireRole } from "../auth.js";
import { caseWorklistQuery } from "../caseWorklist.js";
import { prisma } from "../db.js";
import { HttpError, isUniqueViolation } from "../errors.js";
import type { ExamCatalog, Prisma } from "../generated/prisma/client.js";
import { examPrice } from "../services/exams.js";
import { requireId } from "../services/ids.js";
import { lockAttachmentCase, removeAttachmentFile } from "../services/caseAttachments.js";
import { deleteStudyFromOrthanc, openStudyArchive, uploadZipToOrthanc } from "../services/orthanc.js";
import { sanitizeReportContent, visibleReportText } from "../services/reportSanitizer.js";
import { ensureUploadDir, removeTempFile, uploadDir } from "../services/tempFiles.js";

const MAX_UPLOAD_BYTES = 500 * 1024 * 1024; // 500 MB

const upload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => {
      ensureUploadDir().then((dir) => cb(null, dir), (err: Error) => cb(err, uploadDir));
    },
    filename: (_req, _file, cb) => cb(null, `${Date.now()}-${Math.round(Math.random() * 1e9)}.zip`),
  }),
  limits: { fileSize: MAX_UPLOAD_BYTES, files: 1 },
  fileFilter: (_req, file, cb) => {
    if (path.extname(file.originalname).toLowerCase() === ".zip") {
      cb(null, true);
    } else {
      cb(new HttpError(400, "Only .zip files are accepted (field name: 'file')."));
    }
  },
});

/** Treats empty form strings as "not provided". */
const emptyToUndefined = (v: unknown): unknown => (typeof v === "string" && v.trim() === "" ? undefined : v);

const optionalText = (max: number) => z.preprocess(emptyToUndefined, z.string().trim().max(max).optional());

const MAX_IQD = 1_000_000_000;

const uploadFieldsSchema = z.object({
  patientName: z.string().trim().min(1, "patientName is required").max(200),
  patientAge: z.preprocess(emptyToUndefined, z.coerce.number().int().min(0).max(130).optional()),
  patientGender: optionalText(20),
  modality: modalitySchema,
  bodyPart: z.string().trim().min(1, "bodyPart is required").max(100),
  urgency: z.preprocess(emptyToUndefined, urgencySchema.default("ROUTINE")),
  clinicalNotes: optionalText(5000),
  referringDoctor: optionalText(200),
  /** Absolute discount in IQD. */
  discount: z.preprocess(emptyToUndefined, z.coerce.number().finite().min(0).max(MAX_IQD).optional()),
  paymentStatus: z.preprocess(emptyToUndefined, paymentStatusSchema.default("PAID")),
  /** Amount collected so far; only used when paymentStatus is PARTIAL (clamped to 0..final price). */
  paidAmount: z.preprocess(emptyToUndefined, z.coerce.number().finite().min(0).max(MAX_IQD).optional()),
  /** Picks an ExamCatalog entry; its default price is used unless `price` overrides it. */
  examCatalogId: optionalText(60),
  /** Manual price override in IQD (otherwise the exam's / modality's default price). */
  price: z.preprocess(emptyToUndefined, z.coerce.number().finite().min(0).max(MAX_IQD).optional()),
  patientCode: optionalText(100),
  patientPhone: optionalText(50),
  /** Radiologist the study is assigned to; empty = unassigned pool. */
  assignedDoctorId: optionalText(60),
});

/** Billing / identity fields staff may correct after a case exists (including auto-pushed DICOM cases). */
const updateCaseSchema = z
  .object({
    paymentStatus: paymentStatusSchema,
    /** Only meaningful for PARTIAL; PAID/UNPAID derive it from the final price. */
    paidAmount: z.coerce.number().finite().min(0).max(MAX_IQD),
    discount: z.coerce.number().finite().min(0).max(MAX_IQD),
    referringDoctor: z.string().trim().max(200).nullable(),
    patientCode: z.string().trim().max(100).nullable(),
    patientPhone: z.string().trim().max(50).nullable(),
    examCatalogId: z.string().trim().min(1).nullable(),
    price: z.coerce.number().finite().min(0).max(MAX_IQD),
    /** `null` moves the case back to the unassigned pool. */
    assignedDoctorId: z.string().trim().min(1).nullable(),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, "Nothing to update");

/** Radiologists may only open studies assigned to them or sitting in the unassigned pool. */
export function assertDoctorAccess(req: Request, c: { assignedDoctorId: string | null }): void {
  if (req.user?.role === "DOCTOR" && c.assignedDoctorId !== null && c.assignedDoctorId !== req.user.id) {
    throw new HttpError(403, "This study is assigned to another radiologist.");
  }
}

/** `null`/undefined = unassigned. Anything else must be an active radiologist. */
async function resolveAssignee(id: string | null | undefined): Promise<string | null> {
  if (!id) return null;
  const doctor = await prisma.user.findUnique({ where: { id }, select: { id: true, role: true, active: true } });
  if (!doctor || doctor.role !== "DOCTOR" || !doctor.active) {
    throw new HttpError(400, "The selected radiologist is not an active doctor.");
  }
  return doctor.id;
}

const reportBodySchema = z.object({
  reportText: z.string().trim().min(1, "reportText is required"),
  doctorName: z.string().trim().min(1, "doctorName is required").max(200),
});

/**
 * Addenda always come back oldest first, so a report reads chronologically. `signedBy` is turned into the
 * `signer` block (name, medical title, signature URL) by `withOhifUrl`; the stored file name never leaves the server.
 */
const withAddendums = {
  addendums: { orderBy: { createdAt: "asc" } },
  signedBy: { select: { id: true, fullName: true, medicalTitle: true, signaturePath: true } },
} as const satisfies Prisma.CaseInclude;

const withAttachmentCount = {
  ...withAddendums,
  _count: { select: { attachments: true } },
} as const satisfies Prisma.CaseInclude;

function serializeCaseWithAttachmentCount({ _count, ...record }: Prisma.CaseGetPayload<{ include: typeof withAttachmentCount }>) {
  return { ...withOhifUrl(record), attachmentCount: _count.attachments };
}

// Shared by the Staff and Doctor tables, Staff billing/details and receipts. Clinical text,
// addenda, viewer location and signer are only needed when opening or printing a case.
const worklistSelect = {
  id: true, patientName: true, patientAge: true, patientGender: true, modality: true, bodyPart: true, urgency: true, status: true,
  referringDoctor: true, patientCode: true, patientPhone: true, source: true,
  studyDescription: true, seriesCount: true, instanceCount: true, examCatalogId: true,
  price: true, discount: true, finalPrice: true, paymentStatus: true, paidAmount: true,
  createdAt: true, lockedAt: true, reportToken: true, assignedDoctorId: true,
  _count: withAttachmentCount._count,
} as const satisfies Prisma.CaseSelect;

const LOCKED_MESSAGE = "Report is signed and locked. Add an addendum instead.";

const addendumBodySchema = z.object({
  text: z.string().trim().min(1, "text is required").max(10_000),
});

async function getCaseOr404(id: string) {
  const found = await prisma.case.findUnique({ where: { id }, include: withAddendums });
  if (!found) throw new HttpError(404, `Case ${id} not found`);
  return found;
}

/** The `:id` route parameter (typed loosely because a middleware precedes the handler), shape-checked before any query. */
export function caseId(req: Request): string {
  return requireId(req.params["id"], "Invalid case id");
}

/**
 * Reception and billing data (prices, payment state, patient phone, the public report token) is not part of reading
 * a study. A radiologist never receives it, even though the same case record serves the reception screens.
 */
const DOCTOR_HIDDEN_FIELDS = ["price", "discount", "finalPrice", "paymentStatus", "paidAmount", "patientPhone", "reportToken"] as const;

export function forRole<T extends object>(user: { role: string } | undefined, record: T): T {
  if (user?.role !== "DOCTOR") return record;
  const copy = { ...record } as Record<string, unknown>;
  for (const field of DOCTOR_HIDDEN_FIELDS) delete copy[field];
  return copy as T;
}

export const casesRouter: Router = Router();

casesRouter.post("/upload", requireRole("STAFF", "ADMIN"), upload.single("file"), async (req, res) => {
  const file = req.file;
  if (!file) throw new HttpError(400, "A .zip file is required (multipart field name: 'file').");

  try {
    const fields = uploadFieldsSchema.parse(req.body);

    let exam: ExamCatalog | null = null;
    if (fields.examCatalogId) {
      exam = await prisma.examCatalog.findUnique({ where: { id: fields.examCatalogId } });
      if (!exam || !exam.active) throw new HttpError(400, "The selected exam is not in the active catalog.");
      if (exam.modality !== fields.modality) {
        throw new HttpError(400, `The exam "${exam.name}" is a ${exam.modality} exam, not ${fields.modality}.`);
      }
    }
    const price = Math.round(fields.price ?? examPrice(exam, fields.modality));
    const discount = Math.round(fields.discount ?? 0);
    if (discount > price) throw new HttpError(400, `Discount cannot exceed the exam price (${price}).`);

    const assignedDoctorId = await resolveAssignee(fields.assignedDoctorId);

    const study = await uploadZipToOrthanc(file.path, file.size);
    const patientName = cleanDicomName(fields.patientName) || fields.patientName;
    const referringDoctor = cleanDicomName(fields.referringDoctor) || null;
    const patientPhone = normalizePhone(fields.patientPhone) || null;

    const studyData = {
      orthancStudyId: study.orthancStudyId,
      studyDescription: study.studyDescription,
      seriesCount: study.seriesCount,
      instanceCount: study.instanceCount,
    };
    const staffData = {
      patientName,
      patientAge: fields.patientAge ?? null,
      patientGender: fields.patientGender ?? null,
      modality: fields.modality,
      bodyPart: fields.bodyPart,
      urgency: fields.urgency,
      clinicalNotes: fields.clinicalNotes ?? null,
      referringDoctor,
      patientCode: fields.patientCode ?? null,
      patientPhone,
      examCatalogId: exam?.id ?? null,
      assignedDoctorId,
      price,
      discount,
      finalPrice: price - discount,
      paymentStatus: fields.paymentStatus,
      paidAmount: resolvePaidAmount(fields.paymentStatus, price - discount, fields.paidAmount),
    };

    // One case per StudyInstanceUID. A study that already arrived (Orthanc auto-push, or an earlier upload)
    // is updated instead of duplicated; a signed/printed case keeps its clinical + billing data.
    const existing = await prisma.case.findUnique({ where: { studyInstanceUid: study.studyInstanceUid } });
    // When merging, blank form fields must not wipe values the scanner already supplied (age, patient id, ...).
    const providedStaffData = Object.fromEntries(Object.entries(staffData).filter(([, v]) => v !== null));
    let saved;
    let created: boolean;
    let existingCase: {
      id: string;
      patientName: string;
      accessionNumber: string;
      status: string;
      createdAt: string;
    } | null = null;

    const toExistingSummary = (c: { id: string; patientName: string; patientCode: string | null; status: string; createdAt: Date }) => ({
      id: c.id,
      patientName: c.patientName,
      accessionNumber: c.patientCode?.trim() || c.id.slice(-8).toUpperCase(),
      status: c.status,
      createdAt: c.createdAt.toISOString(),
    });

    if (existing) {
      created = false;
      existingCase = toExistingSummary(existing);
      saved = await prisma.case.update({
        where: { id: existing.id },
        data: existing.status === "PENDING" ? { ...studyData, ...providedStaffData } : studyData,
      });
    } else {
      try {
        saved = await prisma.case.create({
          data: {
            ...studyData,
            ...staffData,
            studyInstanceUid: study.studyInstanceUid,
            source: "ZIP_UPLOAD",
            reportToken: newReportToken(),
          },
        });
        created = true;
      } catch (err) {
        if (!isUniqueViolation(err)) throw err;
        // Raced with an auto-push of the very same study: merge into the row that won.
        created = false;
        const winner = await prisma.case.findUnique({ where: { studyInstanceUid: study.studyInstanceUid } });
        if (winner) existingCase = toExistingSummary(winner);
        saved = await prisma.case.update({
          where: { studyInstanceUid: study.studyInstanceUid },
          data: winner && winner.status !== "PENDING" ? studyData : { ...studyData, ...providedStaffData },
        });
      }
    }

    await logAudit(req, {
      action: created ? "CASE_CREATED" : "CASE_UPDATED",
      targetType: "Case",
      targetId: saved.id,
      details: {
        source: "ZIP_UPLOAD",
        ...(created ? {} : { reason: "Study already existed; merged into the existing case", existingPatientName: existingCase?.patientName ?? saved.patientName }),
        patientName: saved.patientName,
        modality: saved.modality,
        bodyPart: saved.bodyPart,
        urgency: saved.urgency,
        exam: exam?.name ?? null,
        assignedDoctorId: saved.assignedDoctorId,
        finalPrice: saved.finalPrice,
        paymentStatus: saved.paymentStatus,
        paidAmount: saved.paidAmount,
      },
    });

    res.status(created ? 201 : 200).json({
      ...withOhifUrl(saved),
      deduplicated: !created,
      merged: !created,
      ...(existingCase ? { existingCase } : {}),
    });
  } finally {
    // Always runs (validation error, Orthanc failure, client disconnect) and never throws over the real outcome.
    await removeTempFile(file.path);
  }
});

casesRouter.get("/", requireRole("STAFF", "DOCTOR", "ADMIN"), async (req, res) => {
  const { where, statusCountsWhere, status, orderBy, page, pageSize, view } = caseWorklistQuery(req.query, req.user);
  const result = await prisma.$transaction(async (tx) => {
    // One aggregation supplies both the status badges and the filtered total.
    const grouped = await tx.case.groupBy({
      by: ["status"], where: statusCountsWhere, _count: { _all: true },
    });
    const statusCounts = { PENDING: 0, REPORTED: 0, PRINTED: 0 };
    let total = 0;
    for (const g of grouped) {
      if (g.status === "PENDING" || g.status === "REPORTED" || g.status === "PRINTED") statusCounts[g.status] = g._count._all;
      if (!status || status.some((s) => s === g.status)) total += g._count._all;
    }
    const totalPages = Math.max(1, Math.ceil(total / pageSize));
    const meta = { total, statusCounts, page, pageSize, totalPages };
    if (view === "counts" || total === 0 || page > totalPages) return { ...meta, items: [] };
    const paging = { where, orderBy, skip: (page - 1) * pageSize, take: pageSize };
    if (view === "summary") {
      const rows = await tx.case.findMany({ ...paging, select: worklistSelect });
      return { ...meta, items: rows.map(({ _count, ...row }) => ({ ...row, attachmentCount: _count.attachments })) };
    }
    const rows = await tx.case.findMany({ ...paging, include: withAttachmentCount });
    return { ...meta, items: rows.map(serializeCaseWithAttachmentCount) };
  }, { isolationLevel: "RepeatableRead" });

  const items = result.items.map((row) => forRole(req.user, row));
  res.json({ ...result, items, cases: items, limit: result.pageSize });
});

casesRouter.get("/:id", requireRole("STAFF", "DOCTOR", "ADMIN"), async (req, res) => {
  const id = caseId(req);
  const found = await prisma.case.findUnique({ where: { id }, include: withAttachmentCount });
  if (!found) throw new HttpError(404, `Case ${id} not found`);
  assertDoctorAccess(req, found);
  res.json(forRole(req.user, serializeCaseWithAttachmentCount(found)));
});

// Staff corrections: billing and identity fields, including on cases that arrived by DICOM auto-push.
casesRouter.patch("/:id", requireRole("STAFF", "ADMIN"), async (req, res) => {
  const existing = await getCaseOr404(caseId(req));
  // The report text is never editable through this route; once signed it is locked for everyone.
  if (req.body && typeof req.body === "object" && "reportText" in req.body) {
    throw existing.lockedAt
      ? new HttpError(403, LOCKED_MESSAGE)
      : new HttpError(400, "Report text is written by the reporting doctor via /report.");
  }
  const body = updateCaseSchema.parse(req.body);

  let exam: ExamCatalog | null | undefined; // undefined = unchanged
  if (body.examCatalogId !== undefined) {
    if (body.examCatalogId === null) {
      exam = null;
    } else {
      exam = await prisma.examCatalog.findUnique({ where: { id: body.examCatalogId } });
      if (!exam || (!exam.active && exam.id !== existing.examCatalogId)) {
        throw new HttpError(400, "The selected exam is not in the active catalog.");
      }
      if (exam.modality !== existing.modality) {
        throw new HttpError(400, `The exam "${exam.name}" is a ${exam.modality} exam, not ${existing.modality}.`);
      }
    }
  }

  const assignedDoctorId =
    body.assignedDoctorId === undefined ? undefined : await resolveAssignee(body.assignedDoctorId);

  const price = Math.round(body.price ?? (exam ? examPrice(exam, modalitySchema.parse(existing.modality)) : existing.price));
  const discount = Math.round(body.discount ?? existing.discount);
  if (discount > price) throw new HttpError(400, `Discount cannot exceed the exam price (${price}).`);

  // Payment status and collected amount always move together (see resolvePaidAmount). Switching to PARTIAL
  // without an amount starts from 0 rather than silently keeping a "fully paid" figure.
  const paymentStatus = paymentStatusSchema.parse(body.paymentStatus ?? existing.paymentStatus);
  const paidAmount = resolvePaidAmount(
    paymentStatus,
    price - discount,
    body.paidAmount ?? (existing.paymentStatus === "PARTIAL" ? existing.paidAmount : 0),
  );

  const data = {
    paymentStatus,
    paidAmount,
    ...(body.referringDoctor !== undefined ? { referringDoctor: cleanDicomName(body.referringDoctor) || null } : {}),
    ...(body.patientCode !== undefined ? { patientCode: body.patientCode?.trim() || null } : {}),
    ...(body.patientPhone !== undefined ? { patientPhone: normalizePhone(body.patientPhone) || null } : {}),
    ...(exam !== undefined ? { examCatalogId: exam?.id ?? null } : {}),
    ...(assignedDoctorId !== undefined ? { assignedDoctorId } : {}),
    price,
    discount,
    finalPrice: price - discount,
  };
  const updated = await prisma.case.update({ where: { id: existing.id }, data, include: withAddendums });
  await logAudit(req, {
    action: "CASE_UPDATED",
    targetType: "Case",
    targetId: updated.id,
    details: {
      patientName: updated.patientName,
      fields: Object.keys(body),
      ...(assignedDoctorId !== undefined ? { assignedDoctorId } : {}),
      source: updated.source,
      paymentStatus: updated.paymentStatus,
      paidAmount: updated.paidAmount,
    },
  });
  res.json(withOhifUrl(updated));
});

// Removes a case (and its study from Orthanc when nothing else uses it). Finalized reports are protected:
// only an administrator may delete a case that is locked or no longer PENDING.
casesRouter.delete("/:id", requireRole("STAFF", "ADMIN"), async (req, res) => {
  const id = caseId(req);
  const isAdmin = req.user?.role === "ADMIN";
  const existing = await prisma.$transaction(async (tx) => {
    // Shares the parent lock with attachment uploads/deletes and excludes concurrent report sign-off.
    const record = await lockAttachmentCase(tx, id);
    if (!isAdmin && (record.lockedAt !== null || record.status !== "PENDING")) {
      throw new HttpError(403, "A finalized report cannot be deleted.");
    }
    const saved = await tx.case.findUniqueOrThrow({
      where: { id },
      include: { attachments: { select: { id: true, storedName: true } } },
    });
    await tx.case.delete({ where: { id } }); // Addenda and attachment metadata cascade.
    return saved;
  });
  await Promise.all(existing.attachments.map(async (attachment) => {
    const fileRemoved = await removeAttachmentFile(attachment.storedName);
    await logAudit(req, {
      action: "ATTACHMENT_DELETED",
      targetType: "CaseAttachment",
      targetId: attachment.id,
      details: { caseId: id, fileRemoved, reason: "Case deleted" },
    });
  }));

  let orthancDeleted = false;
  if (existing.orthancStudyId) {
    const stillUsed = await prisma.case.count({ where: { orthancStudyId: existing.orthancStudyId } });
    if (stillUsed === 0) orthancDeleted = await deleteStudyFromOrthanc(existing.orthancStudyId);
  }

  await logAudit(req, {
    action: "CASE_DELETED",
    targetType: "Case",
    targetId: existing.id,
    details: {
      patientName: existing.patientName,
      modality: existing.modality,
      bodyPart: existing.bodyPart,
      status: existing.status,
      source: existing.source,
      orthancStudyId: existing.orthancStudyId,
      orthancDeleted,
    },
  });
  res.json({ deleted: true, id: existing.id, orthancDeleted });
});

// Earlier studies of the same patient: same non-empty patient code, or exact (normalised) name + phone.
casesRouter.get("/:id/priors", requireRole("DOCTOR", "ADMIN"), async (req, res) => {
  const current = await getCaseOr404(caseId(req));
  assertDoctorAccess(req, current);
  const code = current.patientCode?.trim() ?? "";
  const phone = normalizePhone(current.patientPhone);
  const name = normalizeName(current.patientName);

  const or: Prisma.CaseWhereInput[] = [];
  if (code) or.push({ patientCode: code });
  if (phone && name) or.push({ patientPhone: phone });
  if (or.length === 0) {
    res.json([]);
    return;
  }

  const candidates = await prisma.case.findMany({
    where: {
      id: { not: current.id },
      OR: or,
      ...(req.user?.role === "DOCTOR"
        ? { AND: [{ OR: [{ assignedDoctorId: req.user.id }, { assignedDoctorId: null }] }] }
        : {}),
    },
    orderBy: { createdAt: "desc" },
    take: 200,
  });
  const priors = candidates.filter(
    (c) => (code !== "" && c.patientCode?.trim() === code) || (phone !== "" && normalizeName(c.patientName) === name),
  );
  res.json(priors.map((prior) => forRole(req.user, withOhifUrl(prior))));
});

/** Makes a string safe for use inside a quoted Content-Disposition filename. */
function safeFilenamePart(value: string): string {
  const cleaned = value
    .normalize("NFKD")
    .replace(/[^\w.-]+/g, "_") // ASCII-only: spaces, quotes, slashes, CR/LF and non-Latin letters become "_"
    .replace(/_+/g, "_")
    .replace(/^[_.]+|[_.]+$/g, "");
  return cleaned || "patient";
}

// One-click raw DICOM download (for radiologists who prefer a desktop viewer such as RadiAnt).
casesRouter.get("/:id/download", requireRole("DOCTOR", "ADMIN"), async (req, res) => {
  const found = await getCaseOr404(caseId(req));
  assertDoctorAccess(req, found);
  if (!found.orthancStudyId) {
    throw new HttpError(404, "No imaging study is linked to this case.");
  }

  const archive = await openStudyArchive(found.orthancStudyId);
  try {
    await logAudit(req, {
      action: "STUDY_DOWNLOADED",
      targetType: "Case",
      targetId: found.id,
      details: { patientName: found.patientName, modality: found.modality },
    });
  } catch (err) {
    archive.destroy(); // nobody will read this stream: release the Orthanc connection instead of leaking it
    throw err;
  }

  const asciiName = `${safeFilenamePart(found.patientName)}_${found.modality}.zip`;
  const utf8Name = encodeURIComponent(`${found.patientName.replace(/[\r\n"\\/]+/g, " ").trim()}_${found.modality}.zip`);
  res.setHeader("Content-Type", "application/zip");
  res.setHeader("Content-Disposition", `attachment; filename="${asciiName}"; filename*=UTF-8''${utf8Name}`);

  try {
    await pipeline(archive, res); // also tears down the Orthanc stream if the client disconnects
  } catch (err) {
    // Headers are already sent, so the response can only be cut short (the browser shows a failed download).
    if (!res.headersSent) throw err;
    console.error(`Download of case ${found.id} aborted:`, err instanceof Error ? err.message : err);
    res.destroy();
  }
});

// Signing a report locks it in the same step: from then on only addendums can be added.
const signReport: RequestHandler = async (req, res) => {
  const body = reportBodySchema.parse(req.body);
  const reportText = sanitizeReportContent(body.reportText);
  if (visibleReportText(reportText) === "") {
    throw new HttpError(400, "reportText is required");
  }
  const existing = await getCaseOr404(caseId(req));
  assertDoctorAccess(req, existing);
  if (existing.lockedAt || existing.status !== "PENDING") throw new HttpError(403, LOCKED_MESSAGE);

  const now = new Date();
  // Conditional update: if two sign requests race, exactly one wins and the other is told the report is locked.
  const { count } = await prisma.case.updateMany({
    where: { id: existing.id, lockedAt: null },
    data: {
      reportText,
      doctorName: body.doctorName,
      status: "REPORTED",
      reportedAt: now,
      lockedAt: now,
      signedById: req.user?.id ?? null,
      ...(existing.reportToken ? {} : { reportToken: newReportToken() }),
    },
  });
  if (count === 0) throw new HttpError(403, LOCKED_MESSAGE);

  const updated = await getCaseOr404(existing.id);
  await logAudit(req, {
    action: "REPORT_SIGNED",
    targetType: "Case",
    targetId: updated.id,
    details: { patientName: updated.patientName, doctorName: updated.doctorName, lockedAt: now.toISOString() },
  });
  res.json(forRole(req.user, withOhifUrl(updated)));
};
casesRouter.patch("/:id/report", requireRole("DOCTOR", "ADMIN"), signReport);
casesRouter.put("/:id/report", requireRole("DOCTOR", "ADMIN"), signReport);

casesRouter.post("/:id/addendums", requireRole("DOCTOR", "ADMIN"), async (req, res) => {
  const body = addendumBodySchema.parse(req.body);
  const existing = await getCaseOr404(caseId(req));
  assertDoctorAccess(req, existing);
  if (!existing.lockedAt) {
    throw new HttpError(409, "The report is not signed yet. Sign it first; addendums can only follow a signed report.");
  }
  const user = req.user;
  if (!user) throw new HttpError(401, "Not authenticated");

  const addendum = await prisma.caseAddendum.create({
    data: { caseId: existing.id, text: body.text, doctorId: user.id, doctorName: user.fullName },
  });
  await logAudit(req, {
    action: "ADDENDUM_ADDED",
    targetType: "Case",
    targetId: existing.id,
    details: { patientName: existing.patientName, addendumId: addendum.id, characters: body.text.length },
  });
  res.status(201).json(forRole(req.user, withOhifUrl(await getCaseOr404(existing.id))));
});

casesRouter.patch("/:id/print", requireRole("STAFF", "ADMIN"), async (req, res) => {
  const existing = await getCaseOr404(caseId(req));
  if (existing.status === "PENDING") {
    throw new HttpError(409, "Case has no report yet; it cannot be printed.");
  }

  const updated = await prisma.case.update({
    where: { id: existing.id },
    data: { status: "PRINTED", lockedAt: existing.lockedAt ?? new Date() },
    include: withAddendums,
  });
  await logAudit(req, {
    action: "CASE_PRINTED",
    targetType: "Case",
    targetId: updated.id,
    details: { patientName: updated.patientName },
  });
  res.json(withOhifUrl(updated));
});
