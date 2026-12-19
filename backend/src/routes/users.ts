import bcrypt from "bcryptjs";
import { Router, type Request } from "express";
import { z } from "zod";
import { logAudit } from "../audit.js";
import { setAuthCookie, signToken } from "../auth.js";
import { prisma } from "../db.js";
import { ROLES, signatureUrlFor } from "../domain.js";
import { HttpError, RateLimitError } from "../errors.js";
import { requestKey } from "../services/clientIp.js";
import { requireId } from "../services/ids.js";
import { RateLimiter } from "../services/rateLimit.js";
import type { User } from "../generated/prisma/client.js";

const roleSchema = z.enum(ROLES);
const passwordSchema = z.string().min(8, "Password must be at least 8 characters").max(200);

const createUserSchema = z.object({
  username: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9._-]{3,50}$/, "Username must be 3-50 characters: letters, digits, dot, dash or underscore"),
  fullName: z.string().trim().min(1, "Full name is required").max(200),
  role: roleSchema,
  password: passwordSchema,
});

const updateUserSchema = z
  .object({
    fullName: z.string().trim().min(1).max(200),
    role: roleSchema,
    active: z.boolean(),
    /** Printed under the signature, e.g. "Consultant Radiologist". Empty / null clears it. */
    medicalTitle: z.preprocess(
      (v) => (typeof v === "string" && v.trim() === "" ? null : v),
      z.string().trim().max(100).nullable(),
    ),
    /** Admin-initiated password reset. */
    password: passwordSchema,
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, "Nothing to update");

/** Never expose password hashes or token versions. */
function publicUser(u: User) {
  return {
    id: u.id,
    username: u.username,
    fullName: u.fullName,
    role: u.role,
    active: u.active,
    createdAt: u.createdAt,
    medicalTitle: u.medicalTitle,
    signatureUrl: signatureUrlFor(u.id, u.signaturePath),
  };
}

/**
 * Setting a password (creating an account or resetting one) costs a bcrypt hash and is the most sensitive admin action,
 * so it gets a budget per signed-in admin: 20 per 15 minutes. Far above any real clinic workflow, but it stops a
 * hijacked admin session or a script from mass-resetting passwords or burning CPU. Other edits are not limited.
 */
const passwordChanges = new RateLimiter(20, 15 * 60_000);

function limitPasswordChanges(req: Request): void {
  const decision = passwordChanges.consume(req.user?.id ?? requestKey(req));
  if (decision.limited) {
    throw new RateLimitError("Too many password changes. Please try again later.", decision.retryAfterSec);
  }
}

function userId(req: Request): string {
  return requireId(req.params["id"], "Invalid user id");
}

/** Mounted behind `requireRole("ADMIN")`. */
export const usersRouter: Router = Router();

usersRouter.get("/", async (_req, res) => {
  const users = await prisma.user.findMany({ orderBy: [{ active: "desc" }, { createdAt: "asc" }] });
  res.json(users.map(publicUser));
});

usersRouter.post("/", async (req, res) => {
  const data = createUserSchema.parse(req.body);
  limitPasswordChanges(req);
  if (await prisma.user.findUnique({ where: { username: data.username }, select: { id: true } })) {
    throw new HttpError(409, `Username "${data.username}" is already taken.`);
  }

  const created = await prisma.user.create({
    data: {
      username: data.username,
      fullName: data.fullName,
      role: data.role,
      passwordHash: await bcrypt.hash(data.password, 10),
    },
  });
  await logAudit(req, {
    action: "USER_CREATED",
    targetType: "User",
    targetId: created.id,
    details: { username: created.username, fullName: created.fullName, role: created.role },
  });
  res.status(201).json(publicUser(created));
});

usersRouter.patch("/:id", async (req, res) => {
  const actor = req.user;
  if (!actor) throw new HttpError(401, "Authentication required. Please sign in.");
  const body = updateUserSchema.parse(req.body);

  const existing = await prisma.user.findUnique({ where: { id: userId(req) } });
  if (!existing) throw new HttpError(404, "User not found");

  const isSelf = existing.id === actor.id;
  // An admin can't lock themselves out (or demote themselves), so there is always one working admin.
  if (isSelf && body.active === false) throw new HttpError(409, "You cannot deactivate your own account.");
  if (isSelf && body.role !== undefined && body.role !== existing.role) {
    throw new HttpError(409, "You cannot change your own role.");
  }

  const changes: Record<string, unknown> = {};
  const data: {
    fullName?: string;
    role?: string;
    active?: boolean;
    medicalTitle?: string | null;
    passwordHash?: string;
    tokenVersion?: { increment: 1 };
  } = {};

  if (body.fullName !== undefined && body.fullName !== existing.fullName) {
    data.fullName = body.fullName;
    changes["fullName"] = { from: existing.fullName, to: body.fullName };
  }
  if (body.role !== undefined && body.role !== existing.role) {
    data.role = body.role;
    changes["role"] = { from: existing.role, to: body.role };
  }
  if (body.active !== undefined && body.active !== existing.active) {
    data.active = body.active;
    changes["active"] = { from: existing.active, to: body.active };
  }
  if (body.medicalTitle !== undefined && body.medicalTitle !== existing.medicalTitle) {
    data.medicalTitle = body.medicalTitle;
    changes["medicalTitle"] = { from: existing.medicalTitle, to: body.medicalTitle };
  }
  if (body.password !== undefined) {
    limitPasswordChanges(req);
    data.passwordHash = await bcrypt.hash(body.password, 10);
    changes["passwordReset"] = true; // the password itself is never logged
  }
  if (Object.keys(changes).length === 0) {
    res.json(publicUser(existing));
    return;
  }

  // Password, role and activation changes revoke the user's existing login cookies.
  if (data.passwordHash !== undefined || data.role !== undefined || data.active !== undefined) {
    data.tokenVersion = { increment: 1 };
  }

  const updated = await prisma.user.update({ where: { id: existing.id }, data });
  if (isSelf && data.tokenVersion) setAuthCookie(req, res, signToken(updated)); // keep the admin signed in
  await logAudit(req, {
    action: "USER_UPDATED",
    targetType: "User",
    targetId: existing.id,
    details: { username: existing.username, changes },
  });
  res.json(publicUser(updated));
});
