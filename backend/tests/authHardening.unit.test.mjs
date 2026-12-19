// Login throttling, rate-limit primitives, client-IP handling and TRUST_PROXY parsing. DB-free: loads compiled modules.
//   npm run build; node --test tests/authHardening.unit.test.mjs
import assert from "node:assert/strict";
import { createServer } from "node:http";
import test from "node:test";
import express from "express";
import { clientIp, normalizeIp, rateLimitKey } from "../dist/services/clientIp.js";
import { LoginThrottle } from "../dist/services/loginThrottle.js";
import { FailureLimiter, RateLimiter, WindowCounter } from "../dist/services/rateLimit.js";
import { parseTrustProxy } from "../dist/services/trustProxy.js";

/** A controllable clock. */
function clock(start = 1_000_000) {
  let t = start;
  const now = () => t;
  now.advance = (ms) => { t += ms; };
  return now;
}
const MIN = 60_000;

test("parseTrustProxy: safe default, hop counts, lists, and loud failures", () => {
  for (const off of [undefined, "", "  ", "false", "FALSE", "0", "no", "off"]) assert.equal(parseTrustProxy(off), false, `${off}`);
  assert.equal(parseTrustProxy("true"), true);
  assert.equal(parseTrustProxy("1"), 1);
  assert.equal(parseTrustProxy(" 2 "), 2);
  assert.equal(parseTrustProxy("loopback"), "loopback");
  assert.equal(parseTrustProxy("Loopback, 10.0.0.0/8"), "loopback,10.0.0.0/8");
  assert.equal(parseTrustProxy("127.0.0.1,::1"), "127.0.0.1,::1");
  for (const bad of ["maybe", "999", "1.2.3", "10.0.0.0/99", "loopback;drop", "300.1.1.1", "::1/200"]) {
    assert.throws(() => parseTrustProxy(bad), /TRUST_PROXY/, `${bad} must be rejected`);
  }
});

test("normalizeIp / rateLimitKey: only real addresses survive; IPv6 is keyed by /64", () => {
  assert.equal(normalizeIp("::ffff:192.168.1.5"), "192.168.1.5");
  assert.equal(normalizeIp("::FFFF:10.0.0.1"), "10.0.0.1");
  assert.equal(normalizeIp("2001:DB8::1"), "2001:db8::1");
  assert.equal(normalizeIp("fe80::1%eth0"), "fe80::1");
  for (const junk of [undefined, null, "", "   ", "not-an-ip", "1.2.3.4, 5.6.7.8", "<script>", "a".repeat(200), "999.1.1.1"]) {
    assert.equal(normalizeIp(junk), null, `${junk}`);
  }
  assert.equal(clientIp({ ip: "garbage", socket: { remoteAddress: "::ffff:10.1.1.1" } }), "10.1.1.1");
  assert.equal(clientIp({}), null);
  assert.equal(rateLimitKey("203.0.113.9"), "203.0.113.9");
  assert.equal(rateLimitKey(null), "unknown");
  // Two addresses inside one /64 share a key; a different /64 does not.
  assert.equal(rateLimitKey("2001:db8:1:2:aaaa::1"), rateLimitKey("2001:db8:1:2:bbbb:cccc:dddd:eeee"));
  assert.notEqual(rateLimitKey("2001:db8:1:2::1"), rateLimitKey("2001:db8:1:3::1"));
  assert.equal(rateLimitKey("::1"), "0:0:0:0::/64");
});

test("WindowCounter stays bounded when an attacker invents keys", () => {
  const counter = new WindowCounter(MIN, 100);
  for (let i = 0; i < 5000; i++) counter.hit(`key-${i}`);
  assert.ok(counter.size <= 100, `size ${counter.size}`);
});

test("RateLimiter: allows `max`, then limits with a Retry-After, then recovers", () => {
  const now = clock();
  const limiter = new RateLimiter(3, MIN, 1000, now);
  for (let i = 0; i < 3; i++) assert.equal(limiter.consume("a").limited, false);
  const over = limiter.consume("a");
  assert.equal(over.limited, true);
  assert.ok(over.retryAfterSec >= 1 && over.retryAfterSec <= 60);
  assert.equal(limiter.consume("b").limited, false, "other keys are independent");
  now.advance(MIN + 1);
  assert.equal(limiter.consume("a").limited, false, "the window passed");
});

test("FailureLimiter: only reported failures count; the cooldown starts when the budget is used up", () => {
  const now = clock();
  const limiter = new FailureLimiter(3, MIN, 5 * MIN, 1000, now);
  assert.equal(limiter.check("k").limited, false);
  assert.equal(limiter.fail("k"), false);
  assert.equal(limiter.fail("k"), false);
  assert.equal(limiter.check("k").limited, false, "two failures are within budget");
  assert.equal(limiter.fail("k"), true, "the third failure trips it");
  const blocked = limiter.check("k");
  assert.equal(blocked.limited, true);
  assert.equal(blocked.retryAfterSec, 300);
  now.advance(5 * MIN + 1);
  assert.equal(limiter.check("k").limited, false);
});

test("LoginThrottle: 5 consecutive failures lock the username for 15 minutes (known or unknown names alike)", () => {
  const now = clock();
  const throttle = new LoginThrottle({ now });
  for (const name of ["realuser", "no-such-user"]) {
    for (let i = 0; i < 5; i++) {
      const address = `10.0.0.${i + 1}`; // a different address each time: only the username guard can stop this
      assert.equal(throttle.check(address, name).blocked, false, `${name} attempt ${i + 1}`);
      const { lockedNow } = throttle.recordFailure(address, name);
      assert.deepEqual(lockedNow, i === 4 ? ["username"] : []);
    }
    const sixth = throttle.check("10.0.0.99", name);
    assert.equal(sixth.blocked, true);
    assert.equal(sixth.scope, "username");
    assert.equal(sixth.retryAfterSec, 900);
  }
  assert.equal(throttle.check("10.0.0.99", "ReAlUsEr ").blocked, true, "names are matched case-insensitively");
  assert.equal(throttle.check("10.0.0.99", "someone-else").blocked, false, "other usernames are unaffected");
  now.advance(15 * MIN + 1);
  assert.equal(throttle.check("10.0.0.99", "realuser").blocked, false, "the cooldown ended");
});

test("LoginThrottle: a successful login clears the username run but successes never count against an address", () => {
  const throttle = new LoginThrottle({ now: clock() });
  for (let i = 0; i < 4; i++) throttle.recordFailure("1.1.1.1", "nurse");
  throttle.recordSuccess("nurse");
  for (let i = 0; i < 4; i++) {
    assert.equal(throttle.check("1.1.1.1", "nurse").blocked, false);
    throttle.recordFailure("1.1.1.1", "nurse");
  }
  assert.equal(throttle.check("1.1.1.1", "nurse").blocked, false, "4 failures after the reset are still allowed");

  // A whole clinic behind one address can log in many times without being locked out.
  const shared = new LoginThrottle({ now: clock(), floodPerMinute: 1000 });
  for (let i = 0; i < 200; i++) {
    assert.equal(shared.check("5.5.5.5", `user${i}`).blocked, false);
    shared.recordSuccess(`user${i}`);
  }
});

test("LoginThrottle: 10 failures from one address block that address for every username", () => {
  const now = clock();
  const throttle = new LoginThrottle({ now });
  for (let i = 0; i < 10; i++) {
    assert.equal(throttle.check("9.9.9.9", `victim${i}`).blocked, false);
    const { lockedNow } = throttle.recordFailure("9.9.9.9", `victim${i}`);
    assert.deepEqual(lockedNow, i === 9 ? ["address"] : []);
  }
  const blocked = throttle.check("9.9.9.9", "a-brand-new-name");
  assert.equal(blocked.blocked, true);
  assert.equal(blocked.scope, "address");
  assert.equal(blocked.retryAfterSec, 900);
  assert.equal(throttle.check("8.8.8.8", "a-brand-new-name").blocked, false, "other addresses are unaffected");
  now.advance(15 * MIN + 1);
  assert.equal(throttle.check("9.9.9.9", "a-brand-new-name").blocked, false);
});

test("LoginThrottle: a request flood from one address is stopped before it does any work", () => {
  const now = clock();
  const throttle = new LoginThrottle({ now, floodPerMinute: 30 });
  for (let i = 0; i < 30; i++) assert.equal(throttle.check("7.7.7.7", "x").blocked, false);
  const flooded = throttle.check("7.7.7.7", "x");
  assert.equal(flooded.blocked, true);
  assert.equal(flooded.scope, "flood");
  now.advance(MIN + 1);
  assert.equal(throttle.check("7.7.7.7", "x").blocked, false);
});

/** Starts a tiny Express app with the given trust proxy setting that answers with req.ip. */
async function ipServer(setting) {
  const app = express();
  app.set("trust proxy", setting);
  app.get("/ip", (req, res) => res.json({ ip: req.ip, clean: clientIp(req) }));
  const server = createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const ask = async (xff) => {
    const res = await fetch(`http://127.0.0.1:${port}/ip`, { headers: xff === undefined ? {} : { "X-Forwarded-For": xff } });
    return res.json();
  };
  return { ask, close: () => new Promise((resolve) => server.close(resolve)) };
}

test("TRUST_PROXY resolves req.ip safely: ignored when off, hop-counted when on, forged entries never win", async () => {
  const off = await ipServer(parseTrustProxy(undefined));
  const one = await ipServer(parseTrustProxy("1"));
  const loop = await ipServer(parseTrustProxy("loopback"));
  const two = await ipServer(parseTrustProxy("2"));
  try {
    // Off (default, direct LAN): the header is ignored completely, however it is forged.
    assert.equal((await off.ask()).clean, "127.0.0.1");
    assert.equal((await off.ask("6.6.6.6")).clean, "127.0.0.1");
    assert.equal((await off.ask("6.6.6.6, 7.7.7.7")).clean, "127.0.0.1");
    assert.equal((await off.ask("not-an-ip")).clean, "127.0.0.1");

    // One trusted hop (Nginx / Cloudflare Tunnel): the address the proxy appended wins; a forged leftmost entry is ignored.
    assert.equal((await one.ask("203.0.113.9")).clean, "203.0.113.9");
    assert.equal((await one.ask("6.6.6.6, 203.0.113.9")).clean, "203.0.113.9");
    assert.equal((await one.ask()).clean, "127.0.0.1", "no header: the socket address");

    // The loopback keyword trusts hops from 127.0.0.1/::1 only, with the same result for the proxied request.
    assert.equal((await loop.ask("6.6.6.6, 203.0.113.9")).clean, "203.0.113.9");

    // Two hops (CDN -> Nginx -> app): the second-to-last entry is the client.
    assert.equal((await two.ask("6.6.6.6, 198.51.100.7, 10.0.0.2")).clean, "198.51.100.7");

    // Garbage in the trusted position is rejected by clientIp() instead of reaching the log.
    assert.equal((await one.ask("<script>alert(1)</script>")).clean, "127.0.0.1");
  } finally {
    await Promise.all([off.close(), one.close(), loop.close(), two.close()]);
  }
});
