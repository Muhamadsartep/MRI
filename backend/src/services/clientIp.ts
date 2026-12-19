/**
 * Client address helpers for rate limiting and the audit log. Config-free so unit tests can load it from dist/.
 * `req.ip` already honours the `trust proxy` setting; these helpers only make the value safe to store and to key on.
 */
import { isIP } from "node:net";

/** Request fields used here (so tests can pass a plain object). */
export interface IpSource {
  ip?: string | undefined;
  socket?: { remoteAddress?: string | undefined } | undefined;
}

/**
 * A clean address or null: IPv4-mapped IPv6 (::ffff:1.2.3.4) becomes IPv4, zone ids are dropped, and anything that is
 * not a real IP (a forged header value, garbage, huge strings) is rejected so it can never reach the log or a key.
 */
export function normalizeIp(raw: string | undefined | null): string | null {
  if (typeof raw !== "string") return null;
  let value = raw.trim();
  if (value === "" || value.length > 64) return null;
  const zone = value.indexOf("%");
  if (zone !== -1) value = value.slice(0, zone);
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(value);
  if (mapped?.[1] && isIP(mapped[1]) === 4) value = mapped[1];
  return isIP(value) === 0 ? null : value.toLowerCase();
}

/** The caller's address as Express resolved it; falls back to the socket address, then null. */
export function clientIp(req: IpSource): string | null {
  return normalizeIp(req.ip) ?? normalizeIp(req.socket?.remoteAddress);
}

function expandIPv6(address: string): number[] | null {
  let text = address;
  const v4 = /^(.*:)(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(text);
  if (v4?.[1]) {
    const [a, b, c, d] = [v4[2], v4[3], v4[4], v4[5]].map(Number) as [number, number, number, number];
    text = `${v4[1]}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const halves = text.split("::");
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(":") : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const fill = halves.length === 2 ? 8 - head.length - tail.length : 0;
  if (fill < 0 || head.length + tail.length + fill !== 8) return null;
  const groups = [...head, ...Array<string>(fill).fill("0"), ...tail].map((g) => parseInt(g, 16));
  return groups.some((g) => Number.isNaN(g)) ? null : groups;
}

/**
 * The key throttles use for an address. IPv4 is used as is. A single IPv6 subscriber normally owns a whole /64, so
 * limiting individual IPv6 addresses would let an attacker rotate through billions of them: key on the /64 instead.
 */
export function rateLimitKey(ip: string | null): string {
  if (!ip) return "unknown";
  if (isIP(ip) !== 6) return ip;
  const groups = expandIPv6(ip);
  if (!groups) return ip;
  return `${groups.slice(0, 4).map((g) => g.toString(16)).join(":")}::/64`;
}

/** Shorthand: throttle key for a request. */
export function requestKey(req: IpSource): string {
  return rateLimitKey(clientIp(req));
}
