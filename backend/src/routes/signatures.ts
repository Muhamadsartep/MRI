import { Router, type Request, type RequestHandler } from "express";
import multer from "multer";
import { logAudit } from "../audit.js";
import { requireRole } from "../auth.js";
import { prisma } from "../db.js";
import { signatureUrlFor } from "../domain.js";
import { HttpError } from "../errors.js";
import {
  MAX_SIGNATURE_BYTES,
  removeSignatureFile,
  sniffSignatureExt,
  storeSignature,
} from "../services/signatures.js";

/** Roles that sign reports, so the only accounts that can carry a signature / stamp. */
const SIGNING_ROLES = ["DOCTOR", "ADMIN"];

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_SIGNATURE_BYTES, files: 1 },
});

function targetId(req: Request): string {
  const id = req.params["id"];
  if (typeof id !== "string" || id === "") throw new HttpError(400, "Invalid user id");
  return id;
}

/** ADMIN: any radiologist. DOCTOR: only their own profile. Runs before the upload is parsed. */
const authorize: RequestHandler = (req, _res, next) => {
  const actor = req.user;
  if (!actor) throw new HttpError(401, "Authentication required. Please sign in.");
  if (actor.role === "DOCTOR" && actor.id !== targetId(req)) {
    throw new HttpError(403, "You can only change your own signature.");
  }
  next();
};

async function loadSigner(id: string) {
  const user = await prisma.user.findUnique({ where: { id } });
  if (!user) throw new HttpError(404, "User not found");
  if (!SIGNING_ROLES.includes(user.role)) {
    throw new HttpError(400, "Only radiologists (and administrators who sign reports) can have a signature.");
  }
  return user;
}

/**
 * Mounted on `/api/users` BEFORE the admin-only users router: these two routes are open to a DOCTOR on their own
 * profile as well as to an ADMIN. Every other `/api/users/*` request falls through to the admin router.
 */
export const signaturesRouter: Router = Router();

signaturesRouter.post(
  "/:id/signature",
  requireRole("ADMIN", "DOCTOR"),
  authorize,
  upload.single("file"),
  async (req, res) => {
    const file = req.file;
    if (!file) throw new HttpError(400, "Choose a PNG or JPG image (form field name: 'file').");
    const ext = sniffSignatureExt(file.buffer);
    if (!ext) throw new HttpError(400, "The signature must be a PNG or JPG image.");

    const user = await loadSigner(targetId(req));
    const previous = user.signaturePath;
    const stored = await storeSignature(user.id, file.buffer, ext);
    let updated;
    try {
      updated = await prisma.user.update({ where: { id: user.id }, data: { signaturePath: stored } });
    } catch (err) {
      await removeSignatureFile(stored);
      throw err;
    }
    if (previous && previous !== stored) await removeSignatureFile(previous);

    await logAudit(req, {
      action: "SIGNATURE_UPDATED",
      targetType: "User",
      targetId: user.id,
      details: { username: user.username, format: ext, bytes: file.size },
    });
    res.status(201).json({
      id: updated.id,
      medicalTitle: updated.medicalTitle,
      signatureUrl: signatureUrlFor(updated.id, updated.signaturePath),
    });
  },
);

signaturesRouter.delete("/:id/signature", requireRole("ADMIN", "DOCTOR"), authorize, async (req, res) => {
  const user = await loadSigner(targetId(req));
  const previous = user.signaturePath;
  if (previous) {
    await prisma.user.update({ where: { id: user.id }, data: { signaturePath: null } });
    await removeSignatureFile(previous);
    await logAudit(req, {
      action: "SIGNATURE_REMOVED",
      targetType: "User",
      targetId: user.id,
      details: { username: user.username },
    });
  }
  res.json({ id: user.id, medicalTitle: user.medicalTitle, signatureUrl: null });
});
