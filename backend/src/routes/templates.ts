import { Router, type Request } from "express";
import { z } from "zod";
import { prisma } from "../db.js";
import { modalitySchema } from "../domain.js";
import { HttpError } from "../errors.js";

const templateBodySchema = z.object({
  title: z.string().trim().min(1, "title is required").max(200),
  modality: modalitySchema,
  content: z.string().trim().min(1, "content is required").max(50_000),
});

const templatePatchSchema = templateBodySchema.partial().refine((v) => Object.keys(v).length > 0, "Nothing to update");

function templateId(req: Request): string {
  const id = req.params["id"];
  if (typeof id !== "string" || id === "") throw new HttpError(400, "Invalid template id");
  return id;
}

async function assertExists(id: string): Promise<void> {
  const found = await prisma.reportTemplate.findUnique({ where: { id }, select: { id: true } });
  if (!found) throw new HttpError(404, `Template ${id} not found`);
}

/**
 * Clinical report templates (`ReportTemplate`). Mounted on `/api/report-templates` behind
 * `requireRole("DOCTOR", "ADMIN")`: radiologists and admins can list, create, edit and delete them.
 */
export const templatesRouter: Router = Router();

templatesRouter.get("/", async (_req, res) => {
  const templates = await prisma.reportTemplate.findMany({
    orderBy: [{ modality: "asc" }, { title: "asc" }],
  });
  res.json(templates);
});

templatesRouter.post("/", async (req, res) => {
  const data = templateBodySchema.parse(req.body);
  const created = await prisma.reportTemplate.create({ data });
  res.status(201).json(created);
});

/** Full replacement (kept for existing clients); `PATCH` below accepts a partial body. */
templatesRouter.put("/:id", async (req, res) => {
  const data = templateBodySchema.parse(req.body);
  const id = templateId(req);
  await assertExists(id);
  res.json(await prisma.reportTemplate.update({ where: { id }, data }));
});

templatesRouter.patch("/:id", async (req, res) => {
  const data = templatePatchSchema.parse(req.body);
  const id = templateId(req);
  await assertExists(id);
  res.json(await prisma.reportTemplate.update({ where: { id }, data }));
});

templatesRouter.delete("/:id", async (req, res) => {
  const id = templateId(req);
  await assertExists(id);
  await prisma.reportTemplate.delete({ where: { id } });
  res.status(204).end();
});
