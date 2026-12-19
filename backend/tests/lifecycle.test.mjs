// Graceful shutdown, process-level safety nets and secret-safe logging. DB-free: loads the compiled modules from dist/.
//   npm run build; node --test tests/lifecycle.test.mjs
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { createServer } from "node:http";
import { connect } from "node:net";
import test from "node:test";
import { createShutdown, installProcessHandlers } from "../dist/services/lifecycle.js";
import { formatError, passwordFromUrl, redact, registerSecrets } from "../dist/services/safeLog.js";

/** A server stub whose close() callback fires after `closeDelayMs` (or never). */
function stubServer({ listening = true, closeDelayMs = 0, calls = [] } = {}) {
  return {
    listening,
    close(cb) {
      calls.push("close");
      if (closeDelayMs !== null) setTimeout(() => cb(), closeDelayMs);
    },
    closeIdleConnections: () => calls.push("closeIdle"),
    closeAllConnections: () => calls.push("closeAll"),
  };
}
const quiet = () => undefined;

test("shutdown stops timers, closes the server, disconnects the database, then exits 0", async () => {
  const order = [];
  const exits = [];
  const shutdown = createShutdown({
    server: stubServer({ calls: order }),
    stopTasks: [
      { name: "sweep", run: () => order.push("stop sweep") },
      { name: "nas", run: () => order.push("stop nas") },
    ],
    afterClose: [{ name: "prisma", run: async () => order.push("disconnect") }],
    exit: (code) => exits.push(code),
    log: quiet,
  });
  await shutdown("SIGTERM received");
  assert.deepEqual(order.filter((s) => s !== "closeIdle"), ["stop sweep", "stop nas", "close", "disconnect"]);
  assert.deepEqual(exits, [0]);
});

test("a failing step is logged and the remaining steps still run", async () => {
  const order = [];
  const logs = [];
  const exits = [];
  const shutdown = createShutdown({
    server: stubServer(),
    stopTasks: [{ name: "nas", run: () => { throw new Error("boom password=hunter2hunter2"); } }],
    afterClose: [
      { name: "first", run: async () => { throw new Error("disconnect failed"); } },
      { name: "second", run: () => order.push("second ran") },
    ],
    exit: (code) => exits.push(code),
    log: (m) => logs.push(m),
  });
  await shutdown("SIGINT received");
  assert.deepEqual(order, ["second ran"]);
  assert.deepEqual(exits, [0]);
  assert.ok(logs.some((m) => m.includes('"nas" failed')));
  assert.ok(!logs.join("\n").includes("hunter2hunter2"), "secrets must not reach the log");
});

test("a second shutdown request is a no-op", async () => {
  const exits = [];
  const disconnects = [];
  const shutdown = createShutdown({
    server: stubServer({ closeDelayMs: 30 }),
    afterClose: [{ name: "db", run: () => disconnects.push(1) }],
    exit: (code) => exits.push(code),
    log: quiet,
  });
  const first = shutdown("SIGTERM received");
  const second = shutdown("SIGINT received");
  assert.equal(first, second);
  await first;
  assert.deepEqual(exits, [0]);
  assert.equal(disconnects.length, 1);
});

test("a hung step is cut by the hard timeout and exits with code 1", async () => {
  const exits = [];
  const calls = [];
  const shutdown = createShutdown({
    server: stubServer({ closeDelayMs: null, calls }), // close() never completes
    afterClose: [{ name: "db", run: () => new Promise(() => undefined) }], // never settles
    hardTimeoutMs: 300,
    drainTimeoutMs: 50,
    exit: (code) => exits.push(code),
    log: quiet,
  });
  void shutdown("SIGTERM received");
  const started = Date.now();
  while (exits.length === 0 && Date.now() - started < 3000) await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(exits, [1]);
  assert.ok(Date.now() - started < 1500, "the fallback must fire close to the hard timeout");
  assert.ok(calls.includes("closeAll"), "stuck connections are cut after the drain window");
});

test("shutdown works when the server never started listening", async () => {
  const exits = [];
  const shutdown = createShutdown({ server: stubServer({ listening: false }), exit: (c) => exits.push(c), log: quiet });
  await shutdown("listen failed", 1);
  assert.deepEqual(exits, [1]);
});

test("real HTTP server: idle keep-alive sockets do not delay shutdown, a stuck request is cut after the drain", async () => {
  const server = createServer((req, res) => {
    if (req.url === "/hang") return; // never answers
    res.end("ok");
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  /** Opens a raw keep-alive connection and sends one request; resolves once answered (or after 200 ms if unanswered). */
  const agentless = (path) => new Promise((resolve) => {
    const socket = connect(port, "127.0.0.1", () => socket.write(`GET ${path} HTTP/1.1\r\nHost: x\r\nConnection: keep-alive\r\n\r\n`));
    socket.on("error", () => resolve(socket)); // a cut connection is expected for /hang
    socket.once("data", () => resolve(socket));
    socket.once("close", () => resolve(socket));
    setTimeout(() => resolve(socket), 200);
  });
  const idle = await agentless("/ok"); // answered, connection stays open (idle keep-alive)
  const stuck = await agentless("/hang"); // in flight
  const exits = [];
  const started = Date.now();
  const shutdown = createShutdown({ server, drainTimeoutMs: 400, hardTimeoutMs: 5000, exit: (c) => exits.push(c), log: quiet });
  await shutdown("SIGTERM received");
  assert.deepEqual(exits, [0]);
  assert.ok(Date.now() - started < 3000);
  assert.equal(server.listening, false);
  idle.destroy();
  stuck.destroy();
});

test("process handlers: signals exit cleanly, fatal errors shut down with code 1 and a secret-free log", async () => {
  registerSecrets(["super-secret-jwt-value-123"]);
  const proc = new EventEmitter();
  const logs = [];
  const calls = [];
  installProcessHandlers((reason, code) => { calls.push([reason, code ?? 0]); return Promise.resolve(); }, proc, (m) => logs.push(m));

  proc.emit("SIGTERM");
  proc.emit("SIGINT");
  const rejection = new Error("db down postgresql://ris:super-secret-jwt-value-123@localhost/ris");
  proc.emit("unhandledRejection", rejection);
  proc.emit("uncaughtException", new TypeError("kaboom token=abcdef123456"), "uncaughtException");
  proc.emit("unhandledRejection", { notAnError: true });

  assert.deepEqual(calls, [
    ["SIGTERM received", 0],
    ["SIGINT received", 0],
    ["unhandled rejection", 1],
    ["uncaught exception", 1],
    ["unhandled rejection", 1],
  ]);
  const text = logs.join("\n");
  assert.ok(text.includes("[fatal]"));
  assert.ok(!text.includes("super-secret-jwt-value-123"));
  assert.ok(!text.includes("abcdef123456"));
  assert.ok(text.includes("Non-error value thrown"));
});

test("formatError never prints request config, credentials or tokens", () => {
  registerSecrets([passwordFromUrl("postgresql://ris:s3cr3t-db-pass@localhost:5432/ris")]);
  const axiosLike = Object.assign(new Error("Request failed"), {
    code: "ECONNRESET",
    config: { headers: { "X-Webhook-Secret": "webhook-value-999" }, auth: { password: "p4ssw0rd-xyz" } },
  });
  const out = formatError(axiosLike);
  assert.ok(out.includes("ECONNRESET"));
  assert.ok(!out.includes("webhook-value-999") && !out.includes("p4ssw0rd-xyz"), "config must not be printed");

  const redacted = redact(
    "connect failed postgresql://ris:s3cr3t-db-pass@db/ris Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abc cookie=ris_session=aaa",
  );
  assert.ok(!redacted.includes("s3cr3t-db-pass"));
  assert.ok(!redacted.includes("eyJhbGci"));
  assert.ok(!redacted.includes("ris_session=aaa"));
});
