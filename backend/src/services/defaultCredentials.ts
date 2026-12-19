import bcrypt from "bcryptjs";
import { config } from "../config.js";
import { prisma } from "../db.js";

const SEED_PASSWORDS = ["admin123", "doctor123", "staff123"];
let checkedHashes = new Map<string, boolean>();
let inFlight: Promise<boolean | null> | undefined;

async function scan(): Promise<boolean | null> {
  try {
    // Include disabled users: activating one must not silently reintroduce a default password.
    const users = await prisma.user.findMany({ select: { passwordHash: true } });
    const currentHashes = new Map<string, boolean>();
    let active = false;
    for (const { passwordHash } of users) {
      let weak = currentHashes.get(passwordHash) ?? checkedHashes.get(passwordHash);
      if (weak === undefined) {
        weak = false;
        // Run comparisons sequentially and only for new hashes to bound CPU pressure.
        for (const seed of SEED_PASSWORDS) {
          if (await bcrypt.compare(seed, passwordHash)) {
            weak = true;
            break;
          }
        }
      }
      currentHashes.set(passwordHash, weak);
      if (weak) active = true;
    }
    checkedHashes = currentHashes;
    return active;
  } catch {
    // Report "not checked" without returning or logging credential material.
    return null;
  }
}

export async function defaultCredentialsActive(): Promise<boolean | null> {
  if (config.databaseUrl.includes("ris_dev_password")) return true;
  inFlight ??= scan().finally(() => { inFlight = undefined; });
  return inFlight;
}
