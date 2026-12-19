import "dotenv/config";
import path from "node:path";

function required(name: string, fallback?: string): string {
  const value = process.env[name] ?? fallback;
  if (value === undefined || value === "") {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
}

const isProduction = process.env["NODE_ENV"] === "production";

const DEV_JWT_SECRET = "dev-only-insecure-secret-change-me";
const jwtSecret = isProduction ? required("JWT_SECRET") : required("JWT_SECRET", DEV_JWT_SECRET);
if (isProduction && jwtSecret.length < 32) {
  throw new Error("JWT_SECRET must be at least 32 characters in production.");
}
if (jwtSecret === DEV_JWT_SECRET) {
  console.warn("[config] JWT_SECRET is not set: using an insecure development secret.");
}

/** Same default as docker-compose.yml, so local development works without any extra setup. */
const DEV_WEBHOOK_SECRET = "ris-dev-webhook-secret-change-me";
const orthancWebhookSecret = isProduction
  ? required("ORTHANC_WEBHOOK_SECRET")
  : required("ORTHANC_WEBHOOK_SECRET", DEV_WEBHOOK_SECRET);
if (isProduction && (orthancWebhookSecret === DEV_WEBHOOK_SECRET || orthancWebhookSecret.length < 16)) {
  throw new Error("ORTHANC_WEBHOOK_SECRET must be a non-default secret of at least 16 characters in production.");
}

const corsOrigin = required("CORS_ORIGIN", "http://localhost:5173");
const extraOrigins = (process.env["EXTRA_CORS_ORIGINS"] ?? "")
  .split(",")
  .map((o) => o.trim())
  .filter(Boolean);

const corsOrigins: string[] = [...new Set(["http://localhost:5173", corsOrigin, ...extraOrigins])];
const nasRetention = Number(process.env["NAS_BACKUP_RETENTION_DAYS"]);

/** Whole-millisecond env value inside [min, max]; anything else (unset, junk, out of range) falls back safely. */
function boundedMs(name: string, fallback: number, min: number, max: number): number {
  const value = Number(process.env[name]);
  return Number.isSafeInteger(value) && value >= min && value <= max ? value : fallback;
}

export const config = {
  port: Number(required("PORT", "3001")),
  databaseUrl: required("DATABASE_URL", "postgresql://ris:ris_dev_password@localhost:5432/ris?schema=public"),
  /** Writable folder for small runtime files (branding.json, signatures/, last-backup.json). */
  dataDir: path.resolve(process.cwd(), required("DATA_DIR", "data")),
  /** Radiologist signature / stamp images: `${DATA_DIR}/signatures/<userId>-<version>.(png|jpg)`. */
  signaturesDir: path.join(path.resolve(process.cwd(), required("DATA_DIR", "data")), "signatures"),
  /** Uploaded hospital letterhead images (header/footer): `${DATA_DIR}/branding/<kind>-<version>.(png|jpg|webp)`. */
  brandingDir: path.join(path.resolve(process.cwd(), required("DATA_DIR", "data")), "branding"),
  orthancUrl: required("ORTHANC_URL", "http://localhost:8042"),
  /** Deadline for small Orthanc calls (study lookup, statistics, health): a hung PACS must not hold requests open. */
  orthancMetadataTimeoutMs: boundedMs("ORTHANC_METADATA_TIMEOUT_MS", 10_000, 500, 120_000),
  /** Deadline for big Orthanc transfers (ZIP upload) and the idle limit while a study archive streams. */
  orthancTransferTimeoutMs: boundedMs("ORTHANC_TRANSFER_TIMEOUT_MS", 600_000, 1_000, 3_600_000),
  /** Where Orthanc keeps its files (docker-compose mounts ./orthanc-db). Only used for the disk-usage readout. */
  orthancStorageDir: path.resolve(process.cwd(), required("ORTHANC_STORAGE_DIR", "../orthanc-db")),
  /**
   * Automated NAS backup target (UNC share on Windows, existing SMB/NFS directory on Linux).
   * Empty disables backups. The service never creates this path.
   */
  nasBackupDir: (process.env["NAS_BACKUP_DIR"] ?? "").trim(),
  /** Standard 5-field cron expression (server local time) for the automatic NAS backup. Default: 02:00 daily. */
  nasBackupCron: (process.env["NAS_BACKUP_CRON"] ?? "").trim() || "0 2 * * *",
  /** Database dumps older than this many days are pruned from `${NAS_BACKUP_DIR}/db`. */
  nasBackupRetentionDays: Number.isSafeInteger(nasRetention) && nasRetention >= 1 ? nasRetention : 30,
  /** When "true", the NAS copies of orthanc-db/ and data/ also lose files deleted at the source (robocopy /MIR, rsync --delete). */
  nasBackupMirrorDelete: (process.env["NAS_BACKUP_MIRROR_DELETE"] ?? "").trim().toLowerCase() === "true",
  /** Optional absolute path to pg_dump (otherwise auto-detected on Windows, or taken from PATH). */
  pgDumpPath: (process.env["PG_DUMP_PATH"] ?? "").trim(),
  /** Orthanc's index database (same variable name as the root .env used by docker-compose.yml). */
  orthancIndexDb: (process.env["ORTHANC_PG_DB"] ?? "").trim() || "orthanc_index",
  /** Shared secret Orthanc sends in the X-Webhook-Secret header when it pushes a stable study. */
  orthancWebhookSecret,
  corsOrigin,
  /** Browser origins allowed to call the API with credentials. */
  corsOrigins,
  jwtSecret,
  isProduction,
} as const;
