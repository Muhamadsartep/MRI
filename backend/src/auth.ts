import type { CookieOptions, Request, RequestHandler, Response } from "express";
import jwt from "jsonwebtoken";
import { z } from "zod";
import { config } from "./config.js";
import { prisma } from "./db.js";
import { isRole, signatureUrlFor, type Role } from "./domain.js";
import { HttpError } from "./errors.js";
import { useSecureCookie } from "./services/securityHeaders.js";

export const AUTH_COOKIE = "ris_token";
const TOKEN_TTL = "7d";
const COOKIE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

export interface AuthUser {
  id: string;
  username: string;
  fullName: string;
  role: Role;
  /** Printed under the signature (e.g. "Consultant Radiologist"). */
  medicalTitle: string | null;
  /** URL of the user's own signature/stamp image, or null when none is uploaded. */
  signatureUrl: string | null;
}

/** Maps a `User` row to the session user (shared by login and every authenticated request). */
export function toAuthUser(user: {
  id: string;
  username: string;
  fullName: string;
  role: Role;
  medicalTitle: string | null;
  signaturePath: string | null;
}): AuthUser {
  return {
    id: user.id,
    username: user.username,
    fullName: user.fullName,
    role: user.role,
    medicalTitle: user.medicalTitle,
    signatureUrl: signatureUrlFor(user.id, user.signaturePath),
  };
}

declare module "express-serve-static-core" {
  interface Request {
    /** Set by `requireAuth` / `requireRole`. */
    user?: AuthUser;
  }
}

const tokenPayloadSchema = z.object({ sub: z.string().min(1), tv: z.number().int() });

/** `tv` ties the token to the user's `tokenVersion`, so a password reset or role change revokes old cookies. */
export function signToken(user: { id: string; tokenVersion: number }): string {
  return jwt.sign({ tv: user.tokenVersion }, config.jwtSecret, {
    subject: user.id,
    expiresIn: TOKEN_TTL,
    algorithm: "HS256",
  });
}

/**
 * Always `HttpOnly` (scripts cannot read the session) and `SameSite=Lax` (not sent on cross-site POST/PUT/DELETE,
 * which is the CSRF defence; Strict would also drop the cookie when a clinician follows a link to a viewer or
 * worklist URL from a chat or e-mail). `Secure` follows COOKIE_SECURE: by default exactly when the browser reached
 * us over HTTPS (directly, or through a TLS-terminating proxy), because a Secure cookie is dropped by the browser on
 * plain `http://<lan-ip>:3001`; `COOKIE_SECURE=true` forces it for HTTPS-only deployments.
 * The same options are used to set and to clear the cookie, otherwise the browser would not remove it.
 */
function cookieOptions(req: Request): CookieOptions {
  return { httpOnly: true, sameSite: "lax", secure: useSecureCookie(config.cookieSecure, req), path: "/" };
}

export function setAuthCookie(req: Request, res: Response, token: string): void {
  res.cookie(AUTH_COOKIE, token, { ...cookieOptions(req), maxAge: COOKIE_MAX_AGE_MS });
}

export function clearAuthCookie(req: Request, res: Response): void {
  res.clearCookie(AUTH_COOKIE, cookieOptions(req));
}

/**
 * Resolves the user behind the auth cookie. Looks the user up on every request, so a deleted
 * account or a changed role takes effect immediately instead of when the token expires.
 */
export async function userFromToken(token: unknown): Promise<AuthUser | null> {
  if (typeof token !== "string" || token === "") return null;
  let payload: unknown;
  try {
    payload = jwt.verify(token, config.jwtSecret, { algorithms: ["HS256"] });
  } catch {
    return null;
  }
  const parsed = tokenPayloadSchema.safeParse(payload);
  if (!parsed.success) return null;

  const user = await prisma.user.findUnique({ where: { id: parsed.data.sub } });
  if (!user || !user.active || user.tokenVersion !== parsed.data.tv || !isRole(user.role)) return null;
  return toAuthUser({ ...user, role: user.role });
}

async function authenticate(req: Request): Promise<AuthUser> {
  if (req.user) return req.user;
  const cookies = req.cookies as Record<string, unknown> | undefined;
  const user = await userFromToken(cookies?.[AUTH_COOKIE]);
  if (!user) throw new HttpError(401, "Authentication required. Please sign in.");
  req.user = user;
  return user;
}

/** 401 unless a valid auth cookie is present. */
export const requireAuth: RequestHandler = async (req, _res, next) => {
  await authenticate(req);
  next();
};

/** 401 if not signed in, 403 if the signed-in user's role is not allowed. */
export function requireRole(...roles: Role[]): RequestHandler {
  return async (req, _res, next) => {
    const user = await authenticate(req);
    if (!roles.includes(user.role)) {
      throw new HttpError(403, "You do not have permission to perform this action.");
    }
    next();
  };
}
