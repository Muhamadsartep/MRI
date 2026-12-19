import type { Request } from "express";
import { prisma } from "./db.js";
import { clientIp } from "./services/clientIp.js";

/** Actions written to the audit trail (the column is free text; this list drives the admin filter). */
export const AUDIT_ACTIONS = [
  "LOGIN",
  "LOGIN_FAILED",
  /** An address or username was locked out by the brute-force protection (written once per lockout). */
  "LOGIN_BLOCKED",
  "CASE_CREATED",
  "REPORT_SIGNED",
  "ADDENDUM_ADDED",
  "CASE_UPDATED",
  "CASE_PRINTED",
  "CASE_DELETED",
  "EXAM_CREATED",
  "EXAM_UPDATED",
  "EXAM_DELETED",
  "STUDY_DOWNLOADED",
  "ATTACHMENT_UPLOADED",
  "ATTACHMENT_DELETED",
  "USER_CREATED",
  "USER_UPDATED",
  "SIGNATURE_UPDATED",
  "SIGNATURE_REMOVED",
  "BRANDING_UPDATED",
  "BACKUP_DOWNLOADED",
  "NAS_BACKUP_COMPLETED",
  "NAS_BACKUP_FAILED",
] as const;

export type AuditAction = (typeof AUDIT_ACTIONS)[number];

interface AuditEvent {
  action: AuditAction;
  targetType?: string;
  targetId?: string;
  /** JSON-serialised into the log. Never put secrets (passwords, tokens) in here. */
  details?: Record<string, unknown>;
  /** Overrides the signed-in user, e.g. for sign-in events that happen before `req.user` is set. */
  actor?: { id: string | null; name: string; role: string | null };
}

/**
 * Appends an entry to the audit trail. Best effort: a failure to write the log is reported on the
 * server console but never fails the clinical operation that triggered it.
 */
export async function logAudit(req: Request, event: AuditEvent): Promise<void> {
  const actor = event.actor ?? (req.user ? { id: req.user.id, name: req.user.fullName, role: req.user.role } : null);
  // `req.ip` follows the TRUST_PROXY setting; clientIp() makes it safe to store (a real IP, IPv4-mapped form unwrapped).
  await writeAudit(actor, clientIp(req), event);
}

/** Same as {@link logAudit} for events that have no HTTP request (scheduled jobs). */
export async function logSystemAudit(
  actor: NonNullable<AuditEvent["actor"]>,
  event: Omit<AuditEvent, "actor">,
): Promise<void> {
  await writeAudit(actor, null, event);
}

async function writeAudit(
  actor: { id: string | null; name: string; role: string | null } | null,
  ipAddress: string | null,
  event: AuditEvent,
): Promise<void> {
  try {
    await prisma.auditLog.create({
      data: {
        userId: actor?.id ?? null,
        userName: actor?.name ?? "anonymous",
        userRole: actor?.role ?? null,
        action: event.action,
        targetType: event.targetType ?? null,
        targetId: event.targetId ?? null,
        details: event.details ? JSON.stringify(event.details) : null,
        ipAddress,
      },
    });
  } catch (err) {
    console.error(`[audit] failed to record ${event.action}:`, err instanceof Error ? err.message : err);
  }
}
