import axios from "axios";
import { Router } from "express";
import { config } from "../config.js";
import { prisma } from "../db.js";

type ServiceStatus =
  | { ok: true; details?: Record<string, unknown> }
  | { ok: false; error: string };

interface HealthResponse {
  status: "ok" | "degraded";
  timestamp: string;
  services: {
    api: ServiceStatus;
    database: ServiceStatus;
    orthanc: ServiceStatus;
  };
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

async function checkOrthanc(): Promise<ServiceStatus> {
  try {
    const { data } = await axios.get<Record<string, unknown>>(`${config.orthancUrl}/system`, {
      timeout: 3000,
      signal: AbortSignal.timeout(3000), // hard wall-clock cap, even if Orthanc trickles bytes
    });
    return {
      ok: true,
      details: {
        name: data["Name"],
        version: data["Version"],
        dicomAet: data["DicomAet"],
        dicomPort: data["DicomPort"],
      },
    };
  } catch (err) {
    return { ok: false, error: errorMessage(err) };
  }
}

async function checkDatabase(): Promise<ServiceStatus> {
  try {
    await prisma.$queryRaw`SELECT 1`;
    return { ok: true };
  } catch (err) {
    return { ok: false, error: errorMessage(err) };
  }
}

export const healthRouter: Router = Router();

healthRouter.get("/health", async (_req, res) => {
  const [orthanc, database] = await Promise.all([checkOrthanc(), checkDatabase()]);
  const allOk = orthanc.ok && database.ok;

  const body: HealthResponse = {
    status: allOk ? "ok" : "degraded",
    timestamp: new Date().toISOString(),
    services: { api: { ok: true }, database, orthanc },
  };

  res.status(allOk ? 200 : 503).json(body);
});
