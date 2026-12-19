/**
 * Parses the TRUST_PROXY setting for Express's `trust proxy`. Config-free so unit tests can load it from dist/.
 *
 * Why it matters: `req.ip` (login throttling, audit log) comes from the `X-Forwarded-For` header ONLY for hops you
 * declare as trusted proxies. When the server is reachable directly (LAN), any client can send a forged header, so the
 * default is `false`: req.ip is the real socket address and the header is ignored.
 *
 *   unset / false / 0 / no / off   no proxy: the socket address is the client (direct LAN). DEFAULT.
 *   1, 2, 3 …                      trust exactly that many proxy hops in front of the server (1 = Nginx or a
 *                                  Cloudflare Tunnel on the same machine). The client is the address the nearest
 *                                  trusted proxy saw, so a forged leftmost X-Forwarded-For entry is ignored.
 *   loopback / linklocal / uniquelocal, an IP or a CIDR, or a comma-separated list of those
 *                                  trust any hop coming from those addresses (e.g. "loopback" or "10.0.0.0/8").
 *   true                           trust every hop. The client address is then the LEFTMOST header entry, which a client
 *                                  can forge. Only safe when the app can never be reached except through your proxy.
 */
import { isIP } from "node:net";

export type TrustProxySetting = boolean | number | string;

const KEYWORDS = new Set(["loopback", "linklocal", "uniquelocal"]);
const OFF = new Set(["", "false", "0", "no", "off"]);

function validEntry(entry: string): boolean {
  if (KEYWORDS.has(entry)) return true;
  const [address, prefix, ...rest] = entry.split("/");
  if (rest.length > 0 || !address) return false;
  const version = isIP(address);
  if (version === 0) return false;
  if (prefix === undefined) return true;
  if (!/^\d{1,3}$/.test(prefix)) return false;
  return Number(prefix) <= (version === 4 ? 32 : 128);
}

/** Throws a readable error for an unusable value, so a typo can never silently weaken (or break) IP handling. */
export function parseTrustProxy(raw: string | undefined): TrustProxySetting {
  const value = (raw ?? "").trim().toLowerCase();
  if (OFF.has(value)) return false;
  if (value === "true" || value === "yes" || value === "on") return true;
  if (/^\d+$/.test(value)) {
    const hops = Number(value);
    if (hops > 10) throw new Error(`TRUST_PROXY hop count ${hops} is not plausible (use 1 for one proxy).`);
    return hops;
  }
  const entries = value.split(",").map((e) => e.trim());
  if (entries.every(validEntry)) return entries.join(",");
  throw new Error(
    `Invalid TRUST_PROXY "${raw}". Use false, a hop count such as 1, loopback, an IP/CIDR list, or true.`,
  );
}
