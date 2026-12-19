/**
 * Brute-force protection for POST /api/auth/login. Config-free so unit tests can load it from dist/.
 *
 * Three independent guards, checked BEFORE any password hashing (so a flood cannot burn CPU either):
 *  - flood:    at most `floodPerMinute` attempts of any kind per address per minute;
 *  - address:  `ipFailures` failed logins from one address (any usernames) start a `cooldownMs` block for that address.
 *              Only FAILURES count: a clinic behind one shared address (NAT, or a proxy while TRUST_PROXY is off) must
 *              not be locked out by its own successful logins;
 *  - username: `usernameFailures` consecutive failures for one username (from anywhere) lock that username for
 *              `cooldownMs`. Applied identically to names that do not exist, so the 429 reveals nothing about accounts.
 *              A successful login clears the counter. Existing sessions are unaffected.
 * "Address" is the throttle key from `rateLimitKey` (IPv6 grouped by /64).
 */
import { FailureLimiter, RateLimiter } from "./rateLimit.js";

export interface LoginThrottleOptions {
  ipFailures?: number;
  usernameFailures?: number;
  cooldownMs?: number;
  floodPerMinute?: number;
  maxKeys?: number;
  now?: () => number;
}

export type ThrottleScope = "flood" | "address" | "username";

export type ThrottleDecision = { blocked: false } | { blocked: true; scope: ThrottleScope; retryAfterSec: number };

const normalizeName = (username: string) => username.trim().toLowerCase().slice(0, 100);

export class LoginThrottle {
  private readonly flood: RateLimiter;
  private readonly byAddress: FailureLimiter;
  private readonly byUsername: FailureLimiter;

  constructor(options: LoginThrottleOptions = {}) {
    const {
      ipFailures = 10,
      usernameFailures = 5,
      cooldownMs = 15 * 60_000,
      floodPerMinute = 30,
      maxKeys = 10_000,
      now = Date.now,
    } = options;
    this.flood = new RateLimiter(floodPerMinute, 60_000, maxKeys, now);
    this.byAddress = new FailureLimiter(ipFailures, cooldownMs, cooldownMs, maxKeys, now);
    this.byUsername = new FailureLimiter(usernameFailures, cooldownMs, cooldownMs, maxKeys, now);
  }

  /** Call for every login attempt before doing any work. Counts the attempt towards the flood limit. */
  check(addressKey: string, username: string): ThrottleDecision {
    const flood = this.flood.consume(addressKey);
    if (flood.limited) return { blocked: true, scope: "flood", retryAfterSec: flood.retryAfterSec };
    const address = this.byAddress.check(addressKey);
    if (address.limited) return { blocked: true, scope: "address", retryAfterSec: address.retryAfterSec };
    const name = this.byUsername.check(normalizeName(username));
    if (name.limited) return { blocked: true, scope: "username", retryAfterSec: name.retryAfterSec };
    return { blocked: false };
  }

  /** Records a failed login. Returns which guard this failure just tripped (for auditing), if any. */
  recordFailure(addressKey: string, username: string): { lockedNow: ThrottleScope[] } {
    const lockedNow: ThrottleScope[] = [];
    if (this.byAddress.fail(addressKey)) lockedNow.push("address");
    if (this.byUsername.fail(normalizeName(username))) lockedNow.push("username");
    return { lockedNow };
  }

  /** A correct password ends the consecutive-failure run for the username (the address counter is kept on purpose). */
  recordSuccess(username: string): void {
    this.byUsername.clear(normalizeName(username));
  }
}