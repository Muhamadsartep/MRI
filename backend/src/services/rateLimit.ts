/**
 * Small in-memory rate-limit primitives (single-process deployment, like the rest of this app). Config-free so unit
 * tests can load it from dist/. The state is bounded: an attacker inventing keys cannot grow memory without limit.
 */

export interface WindowEntry {
  count: number;
  /** Epoch ms when this entry stops counting. Callers may extend it (e.g. to start a cooldown). */
  resetAt: number;
}

export class WindowCounter {
  private readonly entries = new Map<string, WindowEntry>();

  constructor(
    readonly windowMs: number,
    private readonly maxKeys = 10_000,
    private readonly now: () => number = Date.now,
  ) {}

  /** The live entry for `key`, or undefined when absent or expired. */
  get(key: string): WindowEntry | undefined {
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    if (entry.resetAt <= this.now()) {
      this.entries.delete(key);
      return undefined;
    }
    return entry;
  }

  /** Counts one more event for `key` (starting a new window when needed) and returns the live entry. */
  hit(key: string): WindowEntry {
    const existing = this.get(key);
    if (existing) {
      existing.count += 1;
      return existing;
    }
    this.makeRoom();
    const entry = { count: 1, resetAt: this.now() + this.windowMs };
    this.entries.set(key, entry);
    return entry;
  }

  delete(key: string): void {
    this.entries.delete(key);
  }

  get size(): number {
    return this.entries.size;
  }

  private makeRoom(): void {
    if (this.entries.size < this.maxKeys) return;
    const now = this.now();
    for (const [key, entry] of this.entries) if (entry.resetAt <= now) this.entries.delete(key);
    // Still full of live entries: drop the oldest tenth (Map keeps insertion order).
    if (this.entries.size >= this.maxKeys) {
      let drop = Math.max(1, Math.floor(this.maxKeys / 10));
      for (const key of this.entries.keys()) {
        if (drop-- <= 0) break;
        this.entries.delete(key);
      }
    }
  }
}

export interface LimitDecision {
  limited: boolean;
  /** Whole seconds until the caller may retry (>= 1 when limited, else 0). */
  retryAfterSec: number;
}

/** Milliseconds rounded up to whole seconds, never below 1 (the value for a `Retry-After` header). */
export const secondsUntil = (ms: number): number => Math.max(1, Math.ceil(ms / 1000));

const OK: LimitDecision = { limited: false, retryAfterSec: 0 };

/** "At most `max` events per `windowMs` per key": `consume` counts the event and says whether it is over the limit. */
export class RateLimiter {
  private readonly counter: WindowCounter;

  constructor(
    private readonly max: number,
    windowMs: number,
    maxKeys = 10_000,
    private readonly now: () => number = Date.now,
  ) {
    this.counter = new WindowCounter(windowMs, maxKeys, now);
  }

  /** Counts one event. Rejected events still count, but the window never extends, so a client recovers on schedule. */
  consume(key: string): LimitDecision {
    const entry = this.counter.hit(key);
    return entry.count > this.max ? { limited: true, retryAfterSec: secondsUntil(entry.resetAt - this.now()) } : OK;
  }
}

/**
 * Counts only the failures you report and tells whether a key is already over its budget, so a correct request is
 * never counted against the caller. Reaching the budget starts a cooldown of `cooldownMs` (default: the window).
 */
export class FailureLimiter {
  private readonly counter: WindowCounter;

  constructor(
    private readonly maxFailures: number,
    windowMs: number,
    private readonly cooldownMs: number = windowMs,
    maxKeys = 10_000,
    private readonly now: () => number = Date.now,
  ) {
    this.counter = new WindowCounter(windowMs, maxKeys, now);
  }

  /** Is `key` currently blocked? Counts nothing. */
  check(key: string): LimitDecision {
    const entry = this.counter.get(key);
    return entry && entry.count >= this.maxFailures
      ? { limited: true, retryAfterSec: secondsUntil(entry.resetAt - this.now()) }
      : OK;
  }

  /** Records one failure. Returns true when this failure just used up the budget (the cooldown starts now). */
  fail(key: string): boolean {
    const entry = this.counter.hit(key);
    if (entry.count !== this.maxFailures) return false;
    entry.resetAt = this.now() + this.cooldownMs;
    return true;
  }

  /** Forgets the key (e.g. after a successful login). */
  clear(key: string): void {
    this.counter.delete(key);
  }
}
