import { Router, type Response } from "express";
import { requireAuth } from "../auth.js";
import { letterheadVersion, readBranding, toPublicBranding } from "../branding.js";
import { prisma } from "../db.js";
import { isPlausibleReportToken } from "../domain.js";
import { HttpError, RateLimitError } from "../errors.js";
import { requestKey } from "../services/clientIp.js";
import { isPlausibleId } from "../services/ids.js";
import { FailureLimiter, RateLimiter, type LimitDecision } from "../services/rateLimit.js";
import { isLetterheadKind, isSafeLetterheadName, letterheadFile, letterheadMime } from "../services/letterhead.js";
import { isSafeSignatureName, signatureFile } from "../services/signatures.js";

export const publicRouter: Router = Router();

// Anyone holding a QR link can call these, so token guessing is kept impractical on top of the 192-bit tokens:
//  - report lookups: 60 per minute per address, and at most 15 lookups per minute that find nothing (a guesser mostly
//    misses; a patient opening a real link never does);
//  - the signature / letterhead images a report page loads: a separate, generous budget so viewing reports is never
//    starved by the lookup limit.
// In memory (single process). The address is the real client when TRUST_PROXY is set correctly (see .env.example).
const lookups = new RateLimiter(60, 60_000);
const misses = new FailureLimiter(15, 60_000);
const assets = new RateLimiter(300, 60_000);

const TOO_MANY = "Too many requests. Please try again in a minute.";

function enforce(decision: LimitDecision): void {
  if (decision.limited) throw new RateLimitError(TOO_MANY, decision.retryAfterSec);
}

/** A lookup that found nothing counts towards the guessing budget of that address. */
function missFor(address: string, message: string): HttpError {
  misses.fail(address);
  return new HttpError(404, message);
}

/** The base name (`<userId>-<stamp>`) is the cache version inside the app; the public page must not carry the user id. */
const fileVersion = (name: string): string => name.replace(/\.[A-Za-z0-9]+$/, "");
const publicVersion = (name: string): string => fileVersion(name).split("-").pop() ?? "";

function sendSignature(res: Response, name: string, requestedVersion: unknown, version: string, scope: "public" | "private"): void {
  const immutable = requestedVersion === version;
  res.setHeader("Cache-Control", immutable ? `${scope}, max-age=31536000, immutable` : `${scope}, no-cache`);
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Robots-Tag", "noindex, nofollow");
  res.type(name.endsWith(".png") ? "image/png" : "image/jpeg");
  res.sendFile(signatureFile(name), { cacheControl: false, dotfiles: "deny" }, (err) => {
    if (!err || res.headersSent) return;
    res.removeHeader("Cache-Control");
    const missing = (err as NodeJS.ErrnoException).code === "ENOENT";
    res.status(missing ? 404 : 500).json({ error: missing ? "Signature not found." : "Could not read the signature." });
  });
}
/**
 * Read-only report verification for the QR code printed on a report. Unauthenticated, so it returns only what the
 * patient-facing page needs: never prices, user ids, internal ids or any DICOM/viewer access.
 * Reports that are not signed yet are indistinguishable from unknown tokens (404).
 */
publicRouter.get("/reports/:token", async (req, res) => {
  const address = requestKey(req);
  enforce(misses.check(address)); // a guesser is cut off before any database work
  enforce(lookups.consume(address));
  const notFound = () => missFor(address, "Report not found.");

  const token = req.params["token"];
  if (typeof token !== "string" || !isPlausibleReportToken(token)) throw notFound();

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
      signedBy: { select: { fullName: true, medicalTitle: true, signaturePath: true } },
    },
  });
  if (!found || !found.lockedAt || !found.reportText) throw notFound();
  const signaturePath = found.signedBy?.signaturePath ?? null;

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
    // Name, medical title and signature/stamp URL of the signing radiologist. No user id: the image is addressed by
    // the report token (`/reports/:token/signature`), so nothing here identifies an account.
    signer: found.signedBy
      ? {
          fullName: found.signedBy.fullName,
          medicalTitle: found.signedBy.medicalTitle,
          signatureUrl: signaturePath && isSafeSignatureName(signaturePath)
            ? `/api/public/reports/${encodeURIComponent(token)}/signature?v=${encodeURIComponent(publicVersion(signaturePath))}`
            : null,
        }
      : null,
    lockedAt: found.lockedAt,
    createdAt: found.createdAt,
  });
});

/**
 * Signature / stamp image of the radiologist who signed the report behind `:token`, for the public QR report page.
 * Addressed by the report token (never by a user id), with the same rules as the report itself: unknown tokens and
 * reports that are not signed yet are indistinguishable 404s, and misses count against the guessing budget.
 */
publicRouter.get("/reports/:token/signature", async (req, res) => {
  const address = requestKey(req);
  enforce(misses.check(address));
  enforce(assets.consume(address));

  const token = req.params["token"];
  if (typeof token !== "string" || !isPlausibleReportToken(token)) throw missFor(address, "Signature not found.");
  const found = await prisma.case.findUnique({
    where: { reportToken: token },
    select: { lockedAt: true, reportText: true, signedBy: { select: { signaturePath: true } } },
  });
  const name = found?.lockedAt && found.reportText ? found.signedBy?.signaturePath : null;
  if (!name || !isSafeSignatureName(name)) throw missFor(address, "Signature not found.");
  sendSignature(res, name, req.query["v"], publicVersion(name), "private");
});

/**
 * Signature / stamp image of a radiologist by user id, for the A4 print view and the signature settings inside the
 * app. REQUIRES A LOGIN (any role): the image is a forgery-sensitive stamp and the id is an internal identifier, so
 * neither is served to anonymous callers. The public QR page uses `/reports/:token/signature` instead. It never lists
 * users and serves a file only when the user exists and has one. The `?v=` value is the version baked into the stored
 * file name: when it matches, the image is immutable and cached for a year (privately); otherwise browsers revalidate.
 */
publicRouter.get("/signatures/:userId", requireAuth, async (req, res) => {
  enforce(assets.consume(requestKey(req)));

  const userId = req.params["userId"];
  if (!isPlausibleId(userId) || userId.length < 8) throw new HttpError(404, "Signature not found.");

  const user = await prisma.user.findUnique({ where: { id: userId }, select: { signaturePath: true } });
  const name = user?.signaturePath;
  if (!name || !isSafeSignatureName(name)) throw new HttpError(404, "Signature not found.");
  sendSignature(res, name, req.query["v"], fileVersion(name), "private");
});
/**
 * Hospital letterhead image (`header` or `footer`) for the A4 print view and the public QR report page. Read-only and
 * unauthenticated by design (it is printed on every report). Serves the single file branding.json points at; the
 * client never supplies a file name. The `?v=` value is the upload time baked into the branding payload: when it
 * matches, the image is immutable and cached for a year; otherwise browsers must revalidate (ETag / 304).
 */
publicRouter.get("/branding/:kind", async (req, res) => {
  enforce(assets.consume(requestKey(req)));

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
