import { createHash, timingSafeEqual } from "node:crypto";
import { Router, type Request } from "express";
import { z } from "zod";
import { logAudit } from "../audit.js";
import { config } from "../config.js";
import { prisma } from "../db.js";
import { cleanDicomName, mapDicomModality, newReportToken, normalizePhone } from "../domain.js";
import { HttpError, isUniqueViolation, RateLimitError } from "../errors.js";
import { requestKey } from "../services/clientIp.js";
import { examPrice, matchExam } from "../services/exams.js";
import { isOrthancId } from "../services/ids.js";
import { FailureLimiter } from "../services/rateLimit.js";

export const AUTO_PUSH_ACTOR = { id: null, name: "Orthanc DICOM Auto-Push", role: null } as const;

/** Constant-time comparison (hashing first makes the buffers equal-length). */
function secretMatches(provided: unknown): boolean {
  if (typeof provided !== "string" || provided === "") return false;
  const a = createHash("sha256").update(provided).digest();
  const b = createHash("sha256").update(config.orthancWebhookSecret).digest();
  return timingSafeEqual(a, b);
}

const text = (max: number) =>
  z.preprocess((v) => (v === null || v === undefined ? undefined : String(v)), z.string().trim().max(max).optional());
const count = z.preprocess(
  (v) => (v === null || v === undefined || v === "" ? undefined : v),
  z.coerce.number().int().min(0).optional(),
);

const webhookSchema = z.object({
  studyInstanceUid: z.string().trim().min(1).max(128),
  /** Interpolated into Orthanc REST paths later (download, delete), so only a genuine Orthanc id is accepted. */
  orthancStudyId: text(100).refine((v) => v === undefined || isOrthancId(v), "orthancStudyId is not a valid Orthanc id"),
  patientName: text(300),
  patientId: text(100),
  patientAge: count,
  patientGender: text(30),
  patientPhone: text(50),
  /** DICOM code (MR, CT, CR, DX) or an already-mapped RIS modality (MRI, CT, XRAY). */
  modality: text(30),
  bodyPart: text(100),
  studyDescription: text(500),
  referringDoctor: text(300),
  seriesCount: count,
  instanceCount: count,
  /** Optional radiologist to route the study to (a User id); omitted/unknown = unassigned pool. */
  assignedDoctorId: text(60),
});

function titleCase(v: string): string {
  return v.toLowerCase().replace(/(^|[\s_-])(\p{L})/gu, (_m, sep: string, ch: string) => sep + ch.toUpperCase());
}

function normalizeGender(v: string | undefined): string | undefined {
  switch ((v ?? "").trim().toUpperCase()) {
    case "M":
    case "MALE":
      return "Male";
    case "F":
    case "FEMALE":
      return "Female";
    case "O":
    case "OTHER":
      return "Other";
    default:
      return undefined;
  }
}

/** Wrong-secret attempts: 10 per minute per address, then that address is refused for a minute. Correct calls never count. */
const badSecrets = new FailureLimiter(10, 60_000);

function requireWebhookSecret(req: Request): void {
  const address = requestKey(req);
  const blocked = badSecrets.check(address);
  if (blocked.limited) throw new RateLimitError("Too many invalid webhook attempts.", blocked.retryAfterSec);
  if (!secretMatches(req.get("x-webhook-secret"))) {
    badSecrets.fail(address);
    throw new HttpError(401, "Invalid or missing X-Webhook-Secret.");
  }
}

export const dicomRouter: Router = Router();

/**
 * Called by Orthanc's Lua script (OnStableStudy) once a study has stopped receiving instances.
 * Not behind a login: it is authenticated by the shared X-Webhook-Secret instead.
 * Idempotent: the same StudyInstanceUID always maps to exactly one Case.
 */
dicomRouter.post("/webhook", async (req, res) => {
  requireWebhookSecret(req);
  const body = webhookSchema.parse(req.body);

  const modality = mapDicomModality(body.modality);
  if (!modality) {
    // Not an error for Orthanc (it would only retry): this study type just isn't reported here (US, PT, SR, ...).
    res.status(202).json({ ignored: true, reason: `Unsupported modality "${body.modality ?? ""}"` });
    return;
  }

  const patientName = cleanDicomName(body.patientName) || "Unknown Patient";
  const referringDoctor = cleanDicomName(body.referringDoctor) || undefined;
  const patientCode = body.patientId?.trim() || undefined;
  const patientPhone = normalizePhone(body.patientPhone) || undefined;
  const bodyPart = body.bodyPart ? titleCase(body.bodyPart) : "Unspecified";
  const studyDescription = body.studyDescription || undefined;

  // An unknown / inactive / non-doctor id is ignored (not an error: Orthanc would just retry) and the study
  // lands in the unassigned pool.
  const assignee = body.assignedDoctorId
    ? await prisma.user.findFirst({
        where: { id: body.assignedDoctorId, role: "DOCTOR", active: true },
        select: { id: true },
      })
    : null;
  const assignedDoctorId = assignee?.id ?? null;

  const metadata = {
    ...(body.orthancStudyId ? { orthancStudyId: body.orthancStudyId } : {}),
    ...(studyDescription ? { studyDescription } : {}),
    ...(body.seriesCount !== undefined ? { seriesCount: body.seriesCount } : {}),
    ...(body.instanceCount !== undefined ? { instanceCount: body.instanceCount } : {}),
  };

  async function refreshExisting(id: string) {
    const existing = await prisma.case.findUniqueOrThrow({ where: { id } });
    const updated = await prisma.case.update({
      where: { id },
      data: {
        ...metadata,
        // Only fill gaps: never overwrite what staff typed in.
        ...(!existing.patientCode && patientCode ? { patientCode } : {}),
        ...(!existing.patientPhone && patientPhone ? { patientPhone } : {}),
        ...(!existing.referringDoctor && referringDoctor ? { referringDoctor } : {}),
        ...(!existing.assignedDoctorId && assignedDoctorId ? { assignedDoctorId } : {}),
      },
    });
    await logAudit(req, {
      action: "CASE_UPDATED",
      targetType: "Case",
      targetId: updated.id,
      actor: AUTO_PUSH_ACTOR,
      details: {
        reason: "Additional DICOM data received",
        seriesCount: updated.seriesCount,
        instanceCount: updated.instanceCount,
      },
    });
    res.status(200).json({ created: false, caseId: updated.id });
  }

  const existing = await prisma.case.findUnique({
    where: { studyInstanceUid: body.studyInstanceUid },
    select: { id: true },
  });
  if (existing) {
    await refreshExisting(existing.id);
    return;
  }

  const exam = await matchExam(studyDescription, modality);
  const price = examPrice(exam, modality);

  try {
    const created = await prisma.case.create({
      data: {
        patientName,
        patientAge: body.patientAge ?? null,
        patientGender: normalizeGender(body.patientGender) ?? null,
        modality,
        bodyPart,
        urgency: "ROUTINE",
        status: "PENDING",
        paymentStatus: "UNPAID",
        source: "DICOM_PUSH",
        reportToken: newReportToken(),
        studyInstanceUid: body.studyInstanceUid,
        ...metadata,
        patientCode: patientCode ?? null,
        patientPhone: patientPhone ?? null,
        referringDoctor: referringDoctor ?? null,
        examCatalogId: exam?.id ?? null,
        assignedDoctorId,
        price,
        discount: 0,
        finalPrice: price,
      },
    });
    await logAudit(req, {
      action: "CASE_CREATED",
      targetType: "Case",
      targetId: created.id,
      actor: AUTO_PUSH_ACTOR,
      details: {
        source: "DICOM_PUSH",
        patientName: created.patientName,
        modality: created.modality,
        studyDescription: created.studyDescription,
        exam: exam?.name ?? null,
        assignedDoctorId,
        finalPrice: created.finalPrice,
        paymentStatus: created.paymentStatus,
      },
    });
    res.status(201).json({ created: true, caseId: created.id, exam: exam?.name ?? null });
  } catch (err) {
    if (!isUniqueViolation(err)) throw err;
    // A staff ZIP upload (or a second push) of the same study won the race: treat it as an update.
    const winner = await prisma.case.findUniqueOrThrow({
      where: { studyInstanceUid: body.studyInstanceUid },
      select: { id: true },
    });
    await refreshExisting(winner.id);
  }
});
