import express, { Router } from "express";
import { logAudit } from "../audit.js";
import { requireRole } from "../auth.js";
import { brandingSchema, readBranding, toPublicBranding, writeBranding, type StoredBranding } from "../branding.js";

export const brandingRouter: Router = Router();

/** Public branding plus when an admin last saved it (null = still the defaults). File names never leave the server. */
export function brandingResponse(stored: StoredBranding) {
  return { ...toPublicBranding(stored), updatedAt: stored.updatedAt };
}

/** Public: the login screen shows the clinic logo and name before anyone is signed in. */
brandingRouter.get("/", async (_req, res) => {
  res.setHeader("Cache-Control", "no-cache");
  res.json(brandingResponse(await readBranding()));
});

// Logos are base64 data URLs, so this route accepts a bigger JSON body (2 MB) than the rest of the
// API. The role check comes first so anonymous callers can't make the server buffer large bodies.
// Letterhead *images* are uploaded through POST /api/admin/branding/header|footer (multipart), not here.
brandingRouter.put("/", requireRole("ADMIN"), express.json({ limit: "2mb" }), async (req, res) => {
  const data = brandingSchema.parse(req.body);
  const stored = await writeBranding(data);
  await logAudit(req, {
    action: "BRANDING_UPDATED",
    targetType: "Branding",
    details: {
      clinicName: stored.clinicName,
      subtitle: stored.subtitle,
      hasLogo: stored.logoDataUrl !== null,
      letterheadMode: stored.letterheadMode,
      headerHeightMm: stored.headerHeightMm,
      footerHeightMm: stored.footerHeightMm,
    },
  });
  res.json(brandingResponse(stored));
});
