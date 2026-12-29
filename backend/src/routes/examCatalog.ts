import { Router } from "express";
import { z } from "zod";
import { logAudit } from "../audit.js";
import { requireRole } from "../auth.js";
import { prisma } from "../db.js";
import { modalitySchema } from "../domain.js";
import { HttpError, isUniqueViolation } from "../errors.js";
import { requireId } from "../services/ids.js";

const createSchema = z.object({
  name: z.string().trim().min(1, "name is required").max(200),
  modality: modalitySchema,
  defaultPrice: z.coerce.number().int("defaultPrice must be a whole IQD amount").min(0).max(1_000_000_000),
  active: z.boolean().default(true),
});

const updateSchema = createSchema.partial().refine((v) => Object.keys(v).length > 0, "Nothing to update");

const listQuerySchema = z.object({
  /** ADMIN only: include deactivated exams (used by the catalog editor). */
  includeInactive: z.enum(["true", "false"]).optional(),
});

function examId(raw: unknown): string {
  return requireId(raw, "Invalid exam id");
}

export const examCatalogRouter: Router = Router();

examCatalogRouter.get("/", requireRole("STAFF", "DOCTOR", "ADMIN"), async (req, res) => {
  const { includeInactive } = listQuerySchema.parse(req.query);
  const all = includeInactive === "true" && req.user?.role === "ADMIN";
  const exams = await prisma.examCatalog.findMany({
    where: all ? undefined : { active: true },
    orderBy: [{ modality: "asc" }, { name: "asc" }],
  });
  res.json(exams);
});

examCatalogRouter.post("/", requireRole("ADMIN"), async (req, res) => {
  const body = createSchema.parse(req.body);
  try {
    const created = await prisma.examCatalog.create({ data: body });
    await logAudit(req, {
      action: "EXAM_CREATED",
      targetType: "ExamCatalog",
      targetId: created.id,
      details: { name: created.name, modality: created.modality, defaultPrice: created.defaultPrice },
    });
    res.status(201).json(created);
  } catch (err) {
    if (isUniqueViolation(err)) {
      throw new HttpError(409, `An exam named "${body.name}" already exists for ${body.modality}.`);
    }
    throw err;
  }
});

examCatalogRouter.patch("/:id", requireRole("ADMIN"), async (req, res) => {
  const id = examId(req.params["id"]);
  const body = updateSchema.parse(req.body);
  try {
    const updated = await prisma.examCatalog.update({ where: { id }, data: body });
    await logAudit(req, {
      action: "EXAM_UPDATED",
      targetType: "ExamCatalog",
      targetId: updated.id,
      details: { name: updated.name, changes: body },
    });
    res.json(updated);
  } catch (err) {
    if (isUniqueViolation(err)) throw new HttpError(409, "Another exam with this name and modality already exists.");
    if (typeof err === "object" && err !== null && "code" in err && (err as { code: unknown }).code === "P2025") {
      throw new HttpError(404, "Exam not found");
    }
    throw err;
  }
});

/** Cases keep their own price snapshot, so deleting an exam only detaches it (examCatalogId becomes null). */
examCatalogRouter.delete("/:id", requireRole("ADMIN"), async (req, res) => {
  const id = examId(req.params["id"]);
  const existing = await prisma.examCatalog.findUnique({ where: { id } });
  if (!existing) throw new HttpError(404, "Exam not found");
  await prisma.examCatalog.delete({ where: { id } });
  await logAudit(req, {
    action: "EXAM_DELETED",
    targetType: "ExamCatalog",
    targetId: id,
    details: { name: existing.name, modality: existing.modality },
  });
  res.status(204).end();
});
