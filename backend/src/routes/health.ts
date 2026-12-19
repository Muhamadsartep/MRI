import axios, { isAxiosError } from "axios";
import { Router } from "express";
import { config } from "../config.js";
import { prisma } from "../db.js";

/** Public and unauthenticated: only "up or down" and a coarse reason, never versions, ports or raw error text. */
type ServiceStatus = { ok: true } | { ok: false; error: string };

interface HealthResponse {
  status: "ok" | "degraded";
  timestamp: string;
  services: {
    api: ServiceStatus;
    database: ServiceStatus;
    orthanc: ServiceStatus;
  };
}

/**
 * Raw errors mention hosts, ports, database and user names, so they must not leave the server through a public
 * endpoint. The signed-in admin gets the detailed probe from `GET /api/admin/system-stats`.
 */
function reason(service: string, err: unknown): string {
  const code = isAxiosError(err) ? err.code : (err as NodeJS.ErrnoException | undefined)?.code;
  if (code === "ECONNABORTED" || code === "ETIMEDOUT" || code === "ERR_CANCELED") return `${service} did not respond in time`;
  if (isAxiosError(err) && err.response) return `${service} returned an error`;
  return `${service} is unreachable`;
}

async function checkOrthanc(): Promise<ServiceStatus> {
  try {
    await axios.get(`${config.orthancUrl}/system`, {
      timeout: 3000,
      signal: AbortSignal.timeout(3000), // hard wall-clock cap, even if Orthanc trickles bytes
    });
    return { ok: true };
  } catch (err) {
    return { ok: false, error: reason("Orthanc", err) };
  }
}

async function checkDatabase(): Promise<ServiceStatus> {
  try {
    await prisma.$queryRaw`SELECT 1`;
    return { ok: true };
  } catch (err) {
    return { ok: false, error: reason("Database", err) };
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
