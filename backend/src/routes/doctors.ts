import { Router } from "express";
import { requireRole } from "../auth.js";
import { prisma } from "../db.js";

export const doctorsRouter: Router = Router();

/** Active radiologists, for the "Assigned Radiologist" pickers. Only id and name are exposed. */
doctorsRouter.get("/", requireRole("STAFF", "DOCTOR", "ADMIN"), async (_req, res) => {
  const doctors = await prisma.user.findMany({
    where: { role: "DOCTOR", active: true },
    select: { id: true, fullName: true },
    orderBy: { fullName: "asc" },
  });
  res.json(doctors);
});
