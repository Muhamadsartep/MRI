import bcrypt from "bcryptjs";
import { Router } from "express";
import { z } from "zod";
import { clearAuthCookie, requireAuth, requireRole, setAuthCookie, signToken, toAuthUser, type AuthUser } from "../auth.js";
import { logAudit } from "../audit.js";
import { getShowShiftSummaryToStaff } from "../branding.js";
import { prisma } from "../db.js";
import { isRole } from "../domain.js";
import { HttpError, RateLimitError } from "../errors.js";
import { requestKey } from "../services/clientIp.js";
import { LoginThrottle } from "../services/loginThrottle.js";

const loginSchema = z.object({
  username: z.string().trim().min(1, "Username is required").max(100),
  password: z.string().min(1, "Password is required").max(200),
});

/**
 * Compared against when the username does not exist, so response time doesn't reveal valid usernames. Same cost
 * factor (10) as the real hashes in routes/users.ts.
 */
const DUMMY_HASH = bcrypt.hashSync("not-a-real-password", 10);

/** Brute-force protection (services/loginThrottle.ts): flood, per-address and per-username guards; in memory. */
export const loginThrottle = new LoginThrottle();

/**
 * What the audit log shows for the attempted username. Only strings that could be a username are kept (a real
 * account name has this shape); anything else is replaced by a placeholder, so odd input (for example a password typed
 * into the wrong field, or injected text) is never written to the log. The password field itself is never logged.
 */
export function auditUsername(attempted: string): string {
  const name = attempted.trim();
  return /^[A-Za-z0-9._-]{1,50}$/.test(name) ? name.toLowerCase() : `[invalid username, ${name.length} chars]`;
}

const minutes = (seconds: number) => Math.max(1, Math.ceil(seconds / 60));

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
  const address = requestKey(req);

  // Guards run before any database or bcrypt work, so a flood cannot burn CPU. The answer is the same whether or not
  // the username exists (a lock on an unknown name is indistinguishable from one on a real account).
  const decision = loginThrottle.check(address, username);
  if (decision.blocked) {
    throw new RateLimitError(
      decision.scope === "flood"
        ? "Too many sign-in requests. Please slow down and try again shortly."
        : `Too many failed sign-in attempts. Please try again in ${minutes(decision.retryAfterSec)} minute(s).`,
      decision.retryAfterSec,
    );
  }

  const user = await prisma.user.findUnique({ where: { username: username.toLowerCase() } });
  // Always one bcrypt comparison (a dummy hash for unknown names), so timing doesn't reveal which usernames exist.
  const valid = await bcrypt.compare(password, user?.passwordHash ?? DUMMY_HASH);
  if (!user || !valid || !isRole(user.role)) {
    const { lockedNow } = loginThrottle.recordFailure(address, username);
    const attempted = auditUsername(username);
    // Admin-only audit detail (the client always gets the same generic message): which kind of failure it was.
    await logAudit(req, {
      action: "LOGIN_FAILED",
      actor: { id: user?.id ?? null, name: attempted, role: user?.role ?? null },
      targetType: "User",
      targetId: user?.id,
      details: { reason: user ? "wrong password" : "unknown username" },
    });
    for (const scope of lockedNow) {
      await logAudit(req, {
        action: "LOGIN_BLOCKED",
        actor: { id: user?.id ?? null, name: attempted, role: user?.role ?? null },
        targetType: "User",
        targetId: user?.id,
        details: { scope: scope === "address" ? "ip address" : "username", cooldownMinutes: 15 },
      });
    }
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

  loginThrottle.recordSuccess(username);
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
