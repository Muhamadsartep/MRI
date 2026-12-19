import { Router } from "express";
import { z } from "zod";
import { AUDIT_ACTIONS } from "../audit.js";
import { prisma } from "../db.js";
import type { Prisma } from "../generated/prisma/client.js";

const querySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
  action: z.string().trim().min(1).max(100).optional(),
  /** Matches the user's display name (case-insensitive, partial) or exact user id. */
  user: z.string().trim().min(1).max(200).optional(),
});

/** Mounted behind `requireRole("ADMIN")`. */
export const auditRouter: Router = Router();

auditRouter.get("/", async (req, res) => {
  const { page, pageSize, action, user } = querySchema.parse(req.query);

  const where: Prisma.AuditLogWhereInput = {
    ...(action ? { action } : {}),
    ...(user ? { OR: [{ userName: { contains: user, mode: "insensitive" } }, { userId: user }] } : {}),
  };

  const result = await prisma.$transaction(async (tx) => {
    const total = await tx.auditLog.count({ where });
    const items = page <= Math.ceil(total / pageSize) ? await tx.auditLog.findMany({
      where,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      skip: (page - 1) * pageSize,
      take: pageSize,
    }) : [];

    // The full audit row (including details) is displayed. For the filter menu, jump
    // between distinct action values using the action-leading index, rather than
    // grouping every historical event. Preserve unknown/legacy action labels.
    const seen = await tx.$queryRaw<{ action: string }[]>`
      WITH RECURSIVE actions(action) AS (
        (SELECT "action" FROM "AuditLog" ORDER BY "action" LIMIT 1)
        UNION ALL
        SELECT next."action"
        FROM actions
        CROSS JOIN LATERAL (
          SELECT "action" FROM "AuditLog"
          WHERE "action" > actions.action ORDER BY "action" LIMIT 1
        ) AS next
      )
      SELECT action FROM actions
    `;
    const actions = [...new Set<string>([...AUDIT_ACTIONS, ...seen.map((s) => s.action)])].sort();
    return { items, total, page, pageSize, actions };
  }, { isolationLevel: "RepeatableRead" });
  res.json(result);
});
