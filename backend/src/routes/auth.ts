import bcrypt from "bcryptjs";
import { Router } from "express";
import { z } from "zod";
import { clearAuthCookie, requireAuth, requireRole, setAuthCookie, signToken, toAuthUser, type AuthUser } from "../auth.js";
import { logAudit } from "../audit.js";
import { getShowShiftSummaryToStaff } from "../branding.js";
import { prisma } from "../db.js";
import { isRole } from "../domain.js";
import { HttpError } from "../errors.js";

const loginSchema = z.object({
  username: z.string().trim().min(1, "Username is required").max(100),
  password: z.string().min(1, "Password is required").max(200),
});

/** Compared against when the username does not exist, so response time doesn't reveal valid usernames. */
const DUMMY_HASH = bcrypt.hashSync("not-a-real-password", 10);

// Minimal in-memory brute-force protection: 10 failed attempts per IP+username in 15 minutes.
const MAX_FAILURES = 10;
const WINDOW_MS = 15 * 60 * 1000;
const failures = new Map<string, { count: number; resetAt: number }>();

function failureKey(ip: string | undefined, username: string): string {
  return `${ip ?? "?"}|${username.toLowerCase()}`;
}

function assertNotLocked(key: string): void {
  const entry = failures.get(key);
  if (!entry) return;
  if (entry.resetAt <= Date.now()) {
    failures.delete(key);
    return;
  }
  if (entry.count >= MAX_FAILURES) {
    throw new HttpError(429, "Too many failed sign-in attempts. Please try again in a few minutes.");
  }
}

function recordFailure(key: string): void {
  const now = Date.now();
  const entry = failures.get(key);
  if (!entry || entry.resetAt <= now) failures.set(key, { count: 1, resetAt: now + WINDOW_MS });
  else entry.count += 1;
}

function publicUser(u: AuthUser): AuthUser {
  return {
    id: u.id,
    username: u.username,
    fullName: u.fullName,
    role: u.role,
    medicalTitle: u.medicalTitle,
    signatureUrl: u.signatureUrl,
  };
}

export const authRouter: Router = Router();

authRouter.post("/login", async (req, res) => {
  const { username, password } = loginSchema.parse(req.body);
  const key = failureKey(req.ip, username);
  assertNotLocked(key);

  const user = await prisma.user.findUnique({ where: { username: username.toLowerCase() } });
  const valid = await bcrypt.compare(password, user?.passwordHash ?? DUMMY_HASH);
  if (!user || !valid || !isRole(user.role)) {
    recordFailure(key);
    await logAudit(req, {
      action: "LOGIN_FAILED",
      actor: { id: user?.id ?? null, name: username, role: user?.role ?? null },
      targetType: "User",
      targetId: user?.id,
    });
    throw new HttpError(401, "Invalid username or password.");
  }
  if (!user.active) {
    // Only revealed after the correct password, so it doesn't disclose which usernames exist.
    await logAudit(req, {
      action: "LOGIN_FAILED",
      actor: { id: user.id, name: user.fullName, role: user.role },
      targetType: "User",
      targetId: user.id,
      details: { reason: "account disabled" },
    });
    throw new HttpError(403, "This account has been disabled. Please contact the administrator.");
  }

  failures.delete(key);
  setAuthCookie(req, res, signToken(user));
  await logAudit(req, {
    action: "LOGIN",
    actor: { id: user.id, name: user.fullName, role: user.role },
    targetType: "User",
    targetId: user.id,
  });
  res.json({ user: publicUser(toAuthUser({ ...user, role: user.role })) });
});

authRouter.post("/logout", (req, res) => {
  clearAuthCookie(req, res);
  res.status(204).end();
});

authRouter.get("/me", requireAuth, (req, res) => {
  if (!req.user) throw new HttpError(401, "Authentication required. Please sign in.");
  res.json({ user: publicUser(req.user) });
});

authRouter.get("/shift-summary", requireRole("STAFF", "ADMIN"), async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.json({ showShiftSummaryToStaff: req.user?.role === "ADMIN" || (await getShowShiftSummaryToStaff()) });
});
