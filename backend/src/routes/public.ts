import { Router, type Request } from "express";
import { letterheadVersion, readBranding, toPublicBranding } from "../branding.js";
import { prisma } from "../db.js";
import { isPlausibleReportToken, signerFrom } from "../domain.js";
import { HttpError } from "../errors.js";
import { isLetterheadKind, isSafeLetterheadName, letterheadFile, letterheadMime } from "../services/letterhead.js";
import { isSafeSignatureName, signatureFile } from "../services/signatures.js";

export const publicRouter: Router = Router();

// Anyone holding a QR link can call this, so keep token-guessing impractical: a small per-IP budget on top of the
// 192-bit tokens. (In memory: fine for a single-process deployment.)
const WINDOW_MS = 60_000;
const MAX_REQUESTS = 60;
const hits = new Map<string, { count: number; resetAt: number }>();

function rateLimited(req: Request): boolean {
  const now = Date.now();
  const key = req.ip ?? "unknown";
  const entry = hits.get(key);
  if (!entry || entry.resetAt <= now) {
    if (hits.size > 5000) for (const [k, v] of hits) if (v.resetAt <= now) hits.delete(k);
    hits.set(key, { count: 1, resetAt: now + WINDOW_MS });
    return false;
  }
  entry.count += 1;
  return entry.count > MAX_REQUESTS;
}

/**
 * Read-only report verification for the QR code printed on a report. Unauthenticated, so it returns only what the
 * patient-facing page needs: never prices, user ids, internal ids or any DICOM/viewer access.
 * Reports that are not signed yet are indistinguishable from unknown tokens (404).
 */
publicRouter.get("/reports/:token", async (req, res) => {
  if (rateLimited(req)) throw new HttpError(429, "Too many requests. Please try again in a minute.");

  const token = req.params["token"];
  if (typeof token !== "string" || !isPlausibleReportToken(token)) throw new HttpError(404, "Report not found.");

  const found = await prisma.case.findUnique({
    where: { reportToken: token },
    select: {
      id: true,
      clinicalNotes: true,
      referringDoctor: true,
      patientName: true,
      patientAge: true,
      patientGender: true,
      patientCode: true,
      modality: true,
      bodyPart: true,
      studyDescription: true,
      reportText: true,
      doctorName: true,
      lockedAt: true,
      createdAt: true,
      addendums: { orderBy: { createdAt: "asc" }, select: { text: true, doctorName: true, createdAt: true } },
      signedBy: { select: { id: true, fullName: true, medicalTitle: true, signaturePath: true } },
    },
  });
  if (!found || !found.lockedAt || !found.reportText) throw new HttpError(404, "Report not found.");

  const branding = toPublicBranding(await readBranding());
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Robots-Tag", "noindex, nofollow");
  res.json({
    branding,
    patientName: found.patientName,
    patientAge: found.patientAge,
    patientSex: found.patientGender,
    patientCode: found.patientCode,
    // Same accession number that is printed on the A4 report: patient code, else the last 8 characters of the case id.
    accession: found.patientCode?.trim() || found.id.slice(-8).toUpperCase(),
    referringDoctor: found.referringDoctor,
    clinicalHistory: found.clinicalNotes,
    modality: found.modality,
    bodyPart: found.bodyPart,
    studyDescription: found.studyDescription,
    reportText: found.reportText,
    addendums: found.addendums,
    signedBy: found.doctorName,
    // Name, medical title and signature/stamp image URL of the signing radiologist (no user id is needed to show them,
    // but the image URL contains it; it is not a secret and reveals nothing else).
    signer: signerFrom(found.signedBy),
    lockedAt: found.lockedAt,
    createdAt: found.createdAt,
  });
});

/**
 * Signature / stamp image of a radiologist, for the A4 print view and the public QR report page. Read-only and
 * unauthenticated by design (the image is printed on every report anyway); it never lists users and serves a file
 * only when the user exists and has one. The `?v=` value is the version baked into the stored file name: when it
 * matches, the image is immutable and cached for a year; otherwise browsers must revalidate (ETag / 304).
 */
publicRouter.get("/signatures/:userId", async (req, res) => {
  if (rateLimited(req)) throw new HttpError(429, "Too many requests. Please try again in a minute.");

  const userId = req.params["userId"];
  if (typeof userId !== "string" || !/^[A-Za-z0-9_-]{8,64}$/.test(userId)) throw new HttpError(404, "Signature not found.");

  const user = await prisma.user.findUnique({ where: { id: userId }, select: { signaturePath: true } });
  const name = user?.signaturePath;
  if (!name || !isSafeSignatureName(name)) throw new HttpError(404, "Signature not found.");

  const version = name.replace(/\.[A-Za-z0-9]+$/, "");
  const immutable = req.query["v"] === version;
  res.setHeader("Cache-Control", immutable ? "public, max-age=31536000, immutable" : "public, no-cache");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Robots-Tag", "noindex, nofollow");
  res.type(name.endsWith(".png") ? "image/png" : "image/jpeg");
  res.sendFile(signatureFile(name), { cacheControl: false, dotfiles: "deny" }, (err) => {
    if (!err || res.headersSent) return;
    res.removeHeader("Cache-Control");
    const missing = (err as NodeJS.ErrnoException).code === "ENOENT";
    res.status(missing ? 404 : 500).json({ error: missing ? "Signature not found." : "Could not read the signature." });
  });
});

/**
 * Hospital letterhead image (`header` or `footer`) for the A4 print view and the public QR report page. Read-only and
 * unauthenticated by design (it is printed on every report). Serves the single file branding.json points at; the
 * client never supplies a file name. The `?v=` value is the upload time baked into the branding payload: when it
 * matches, the image is immutable and cached for a year; otherwise browsers must revalidate (ETag / 304).
 */
publicRouter.get("/branding/:kind", async (req, res) => {
  if (rateLimited(req)) throw new HttpError(429, "Too many requests. Please try again in a minute.");

  const kind = req.params["kind"];
  if (!isLetterheadKind(kind)) throw new HttpError(404, "Letterhead image not found.");

  const branding = await readBranding();
  const name = kind === "header" ? branding.headerImagePath : branding.footerImagePath;
  if (!name || !isSafeLetterheadName(name, kind)) throw new HttpError(404, "Letterhead image not found.");

  const version = letterheadVersion(kind === "header" ? branding.headerUpdatedAt : branding.footerUpdatedAt);
  const immutable = version !== null && req.query["v"] === version;
  res.setHeader("Cache-Control", immutable ? "public, max-age=31536000, immutable" : "public, no-cache");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Robots-Tag", "noindex, nofollow");
  res.type(letterheadMime(name));
  res.sendFile(letterheadFile(name), { cacheControl: false, dotfiles: "deny" }, (err) => {
    if (!err || res.headersSent) return;
    res.removeHeader("Cache-Control");
    const missing = (err as NodeJS.ErrnoException).code === "ENOENT";
    res.status(missing ? 404 : 500).json({ error: missing ? "Letterhead image not found." : "Could not read the letterhead image." });
  });
});
