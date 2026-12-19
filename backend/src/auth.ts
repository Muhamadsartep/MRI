import type { CookieOptions, Request, RequestHandler, Response } from "express";
import jwt from "jsonwebtoken";
import { z } from "zod";
import { config } from "./config.js";
import { prisma } from "./db.js";
import { isRole, signatureUrlFor, type Role } from "./domain.js";
import { HttpError } from "./errors.js";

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
 * `Secure` only when the browser reached us over HTTPS (directly, or via a TLS-terminating proxy such
 * as a Cloudflare tunnel). A Secure cookie would be dropped on plain http://localhost:3001.
 */
function cookieOptions(req: Request): CookieOptions {
  const forwardedProto = req.headers["x-forwarded-proto"];
  const viaHttps =
    req.secure || (typeof forwardedProto === "string" && forwardedProto.split(",")[0]?.trim() === "https");
  return { httpOnly: true, sameSite: "lax", secure: viaHttps, path: "/" };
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
