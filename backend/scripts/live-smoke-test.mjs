#!/usr/bin/env node
/**
 * Live smoke test for a RUNNING RIS/PACS stack (backend + real PostgreSQL + real Orthanc).
 *
 * Read-only by default. It never creates, edits or deletes cases, patients, users or files. The only server-side
 * trace is what any login/read leaves in the audit log: one LOGIN entry per run (plus one STUDY_DOWNLOADED entry
 * if you opt in with --archive).
 *
 * Configuration (environment variables, or the CLI flags in brackets). Nothing is hardcoded and nothing is read
 * from any .env file:
 *   SMOKE_BASE_URL   [--base-url]   default http://localhost:3001
 *   SMOKE_USERNAME   [--username]   an ADMIN account
 *   SMOKE_PASSWORD   [--password]   prefer the environment, or leave it unset to be prompted (hidden input);
 *                                   a --password flag stays in your shell history and process list
 * Optional: --archive (SMOKE_ARCHIVE=1)  also test the study ZIP download (adds one audit entry)
 *           --timeout-ms (SMOKE_TIMEOUT_MS)  per-request limit, default 15000
 *           --tmp-dir (SMOKE_TMP_DIR)  folder to inspect, default <os.tmpdir()>/ris-uploads
 *           --zip-max-age-min (SMOKE_ZIP_MAX_AGE_MIN)  a .zip older than this is "stuck", default 15
 *           --allow-insecure  permit sending the password over plain http to a non-local host
 * Exit code: 0 when nothing FAILed, 1 otherwise (2 for a usage error).
 */
import { readdir, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { createInterface } from "node:readline";
import { Writable } from "node:stream";

// ── Options ──────────────────────────────────────────────────────────────────────────────────────────

function parseArgs(argv) {
  const out = { flags: new Set(), values: {} };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith("--")) throw new Error(`Unexpected argument: ${arg}`);
    const [key, inline] = arg.slice(2).split(/=(.*)/s, 2);
    if (["archive", "help", "allow-insecure"].includes(key)) {
      out.flags.add(key);
    } else if (["base-url", "username", "password", "timeout-ms", "tmp-dir", "zip-max-age-min"].includes(key)) {
      const value = inline ?? argv[++i];
      if (value === undefined) throw new Error(`--${key} needs a value`);
      out.values[key] = value;
    } else {
      throw new Error(`Unknown option: --${key}`);
    }
  }
  return out;
}

const HELP = `Live smoke test for a running RIS/PACS stack (read-only by default).

  $env:SMOKE_USERNAME = "admin"; npm run smoke:live          (prompts for the password; nothing is stored)
  SMOKE_BASE_URL=http://localhost:3001 SMOKE_USERNAME=admin SMOKE_PASSWORD=... npm run smoke:live

Options: --base-url --username --password --archive --timeout-ms --tmp-dir --zip-max-age-min --allow-insecure
See the header of scripts/live-smoke-test.mjs for details.`;

let args;
try {
  args = parseArgs(process.argv.slice(2));
} catch (err) {
  console.error(`${err.message}\n\n${HELP}`);
  process.exit(2);
}
if (args.flags.has("help")) {
  console.log(HELP);
  process.exit(0);
}

const major = Number(process.versions.node.split(".")[0]);
if (major < 20) {
  console.error(`Node.js 20 or newer is required (found ${process.version}).`);
  process.exit(2);
}

const positive = (value, fallback) => (Number.isFinite(Number(value)) && Number(value) > 0 ? Number(value) : fallback);
const BASE = (args.values["base-url"] ?? process.env.SMOKE_BASE_URL ?? "http://localhost:3001").replace(/\/+$/, "");
const TIMEOUT_MS = positive(args.values["timeout-ms"] ?? process.env.SMOKE_TIMEOUT_MS, 15_000);
const TMP_DIR = args.values["tmp-dir"] ?? process.env.SMOKE_TMP_DIR ?? path.join(os.tmpdir(), "ris-uploads");
const ZIP_MAX_AGE_MIN = positive(args.values["zip-max-age-min"] ?? process.env.SMOKE_ZIP_MAX_AGE_MIN, 15);
const WITH_ARCHIVE = args.flags.has("archive") || process.env.SMOKE_ARCHIVE === "1";

let baseUrl;
try {
  baseUrl = new URL(BASE);
  if (!["http:", "https:"].includes(baseUrl.protocol)) throw new Error("not http(s)");
} catch {
  console.error(`SMOKE_BASE_URL is not a valid http(s) URL: ${BASE}`);
  process.exit(2);
}
const isLocalHost = ["localhost", "127.0.0.1", "[::1]", "::1"].includes(baseUrl.hostname);
if (baseUrl.protocol === "http:" && !isLocalHost && !args.flags.has("allow-insecure")) {
  console.error(`Refusing to send a password over plain http to ${baseUrl.hostname}. Use https, or pass --allow-insecure.`);
  process.exit(2);
}

// ── Output helpers ───────────────────────────────────────────────────────────────────────────────────

const useColor = process.stdout.isTTY && !process.env.NO_COLOR;
const paint = (code, text) => (useColor ? `\x1b[${code}m${text}\x1b[0m` : text);
const COLORS = { PASS: "32", FAIL: "31", WARN: "33", SKIP: "90" };
const results = [];

function report(status, ms, name, detail) {
  results.push(status);
  const latency = ms === null ? "      -" : `${String(Math.round(ms)).padStart(5)} ms`;
  console.log(`${paint(COLORS[status], status.padEnd(4))}  ${latency}  ${name}${detail ? ` — ${detail}` : ""}`);
}
const group = (title) => console.log(`\n${paint("1", title)}`);

/** Thrown inside a check to report something other than PASS (e.g. SKIP). */
class Outcome extends Error {
  constructor(status, detail) {
    super(detail);
    this.status = status;
  }
}

function describeFailure(err) {
  if (err instanceof Outcome) return err.message;
  if (err?.name === "TimeoutError") return `timed out after ${TIMEOUT_MS} ms`;
  const code = err?.cause?.code ?? err?.code;
  if (err instanceof TypeError && code) return `cannot reach the server (${code})`;
  return String(err?.message ?? err).slice(0, 300);
}

/**
 * Runs one check and prints PASS/FAIL (+ latency). `fn` returns a short detail string, or throws. `slowMs` turns a slow
 * PASS into a WARN. A check can throw `new Outcome("SKIP", "why")`.
 */
async function check(name, fn, { slowMs } = {}) {
  const started = performance.now();
  try {
    const detail = await fn();
    const ms = performance.now() - started;
    if (slowMs && ms > slowMs) report("WARN", ms, name, `${detail ?? "ok"} (slower than ${slowMs} ms)`);
    else report("PASS", ms, name, detail);
    return true;
  } catch (err) {
    const ms = performance.now() - started;
    if (err instanceof Outcome) report(err.status, err.status === "SKIP" ? null : ms, name, err.message);
    else report("FAIL", ms, name, describeFailure(err));
    return false;
  }
}

// ── HTTP helpers ─────────────────────────────────────────────────────────────────────────────────────

let cookie = "";

/** fetch with a hard time limit and the session cookie. Never follows redirects unless asked. */
function http(pathAndQuery, { method = "GET", headers = {}, body, auth = true, redirect = "manual", timeoutMs = TIMEOUT_MS } = {}) {
  return fetch(`${BASE}${pathAndQuery}`, {
    method,
    body,
    redirect,
    headers: { ...(auth && cookie ? { Cookie: cookie } : {}), ...headers },
    signal: AbortSignal.timeout(timeoutMs),
  });
}

async function getJson(pathAndQuery, options) {
  const res = await http(pathAndQuery, { ...options, headers: { Accept: "application/json", ...options?.headers } });
  const text = await res.text();
  let body = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    /* not JSON: reported by the caller via `body === null` */
  }
  return { res, body };
}

function errorText(body) {
  return body && typeof body.error === "string" ? `: ${body.error.slice(0, 160)}` : "";
}

function expectStatus(res, body, wanted = 200) {
  if (res.status !== wanted) throw new Error(`HTTP ${res.status}${errorText(body)} (expected ${wanted})`);
}

/** Reads ONLY the first chunk of a streaming response, then cancels it so the connection is dropped cleanly. */
async function readFirstChunkThenAbort(res) {
  if (!res.body) throw new Error("the response has no body");
  const reader = res.body.getReader();
  try {
    const { value, done } = await reader.read();
    return { bytes: value ?? new Uint8Array(), done };
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}

async function promptHidden(label) {
  const sink = new Writable({
    write(chunk, encoding, callback) {
      if (!sink.silent) process.stdout.write(chunk, encoding);
      callback();
    },
  });
  const rl = createInterface({ input: process.stdin, output: sink, terminal: true });
  process.stdout.write(label);
  sink.silent = true;
  const answer = await new Promise((resolve) => rl.question("", resolve));
  rl.close();
  process.stdout.write("\n");
  return answer;
}

async function promptVisible(label) {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const answer = await new Promise((resolve) => rl.question(label, resolve));
  rl.close();
  return answer;
}

// ── The checks ───────────────────────────────────────────────────────────────────────────────────────

async function main() {
  let username = args.values.username ?? process.env.SMOKE_USERNAME ?? "";
  let password = args.values.password ?? process.env.SMOKE_PASSWORD ?? "";
  if ((!username || !password) && process.stdin.isTTY) {
    if (!username) username = (await promptVisible("Username: ")).trim();
    if (!password) password = await promptHidden("Password (hidden): ");
  }
  if (!username || !password) {
    console.error("Set SMOKE_USERNAME and SMOKE_PASSWORD (or run in an interactive terminal to be prompted).\n\n" + HELP);
    return 2;
  }

  console.log(`RIS live smoke test  ${new Date().toISOString()}`);
  console.log(`Target: ${BASE}   user: ${username}   mode: ${WITH_ARCHIVE ? "read-only + study download (--archive)" : "read-only"}`);

  // 1 ── Health
  group("1. Health");
  await check("GET /health", async () => {
    const { res, body } = await getJson("/health", { auth: false });
    const services = body?.services;
    if (!services) throw new Error(`HTTP ${res.status}: unexpected response`);
    const parts = [];
    if (!services.database?.ok) parts.push(`database DOWN (${services.database?.error ?? "unknown"})`);
    if (!services.orthanc?.ok) parts.push(`Orthanc UNREACHABLE (${services.orthanc?.error ?? "unknown"})`);
    if (res.status !== 200 || parts.length > 0) {
      throw new Error(`HTTP ${res.status}${parts.length ? `; ${parts.join("; ")}` : ""}`);
    }
    const version = services.orthanc.details?.version;
    return `HTTP 200, database OK, Orthanc OK${version ? ` (v${version})` : ""}`;
  }, { slowMs: 3000 });

  // 2 ── Auth
  group("2. Authentication");
  let role = null;
  const loggedIn = await check("POST /api/auth/login", async () => {
    const res = await http("/api/auth/login", {
      method: "POST", auth: false,
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ username, password }),
    });
    const body = await res.json().catch(() => null);
    if (res.status === 401) throw new Error("login rejected (wrong username or password)");
    if (res.status === 429) throw new Error("login temporarily blocked by the brute-force limiter (wait ~15 min)");
    expectStatus(res, body);
    const setCookies = res.headers.getSetCookie?.() ?? [];
    const session = setCookies.map((c) => c.split(";")[0]).find((c) => c.startsWith("ris_token="));
    if (!session) throw new Error("login succeeded but no session cookie was issued");
    cookie = session; // kept in memory only; never printed
    role = body?.user?.role ?? null;
    return `HTTP 200, session cookie issued, role ${role ?? "unknown"}`;
  });
  if (!loggedIn) {
    for (const name of ["GET /api/auth/me", "Unauthenticated request is rejected", "Worklist, audit, admin and Orthanc checks"]) {
      report("SKIP", null, name, "login failed");
    }
    return 1;
  }
  await check("GET /api/auth/me (session works)", async () => {
    const { res, body } = await getJson("/api/auth/me");
    expectStatus(res, body);
    if (body?.user?.username?.toLowerCase() !== username.toLowerCase()) throw new Error("the session belongs to a different user");
    return `HTTP 200, signed in as role ${body.user.role}`;
  });
  await check("Unauthenticated GET /api/cases is rejected", async () => {
    const { res } = await getJson("/api/cases?limit=1", { auth: false });
    if (res.status !== 401) throw new Error(`expected 401, got HTTP ${res.status}`);
    return "HTTP 401 without a session";
  });

  // 3 ── Worklist
  group("3. Worklist performance & pagination");
  let firstCases = [];
  await check("Page 1: GET /api/cases?limit=20", async () => {
    const { res, body } = await getJson("/api/cases?datePreset=all&view=summary&page=1&limit=20");
    expectStatus(res, body);
    if (!Array.isArray(body?.cases) || typeof body.total !== "number" || !body.statusCounts) {
      throw new Error("unexpected response shape (cases/total/statusCounts)");
    }
    if (body.page !== 1) throw new Error(`page is ${body.page}, expected 1`);
    if (body.cases.length > 20 || body.pageSize !== 20) throw new Error(`returned ${body.cases.length} rows, pageSize ${body.pageSize} (limit was 20)`);
    firstCases = body.cases;
    return `${body.cases.length} of ${body.total} case(s), pageSize ${body.pageSize}, ${body.totalPages} page(s)`;
  }, { slowMs: 2000 });

  await check("Search returns a known patient", async () => {
    const term = (firstCases[0]?.patientName ?? "").split(/\s+/).find((w) => w.length >= 2);
    if (!term) throw new Outcome("SKIP", "the worklist is empty, nothing to search for");
    const { res, body } = await getJson(`/api/cases?datePreset=all&view=summary&limit=20&search=${encodeURIComponent(term)}`);
    expectStatus(res, body);
    if (!(body.total >= 1) || body.cases.length < 1) throw new Error("a search for an existing patient found nothing");
    return `term of ${term.length} chars matched ${body.total} case(s)`; // the term itself is patient data: not printed
  }, { slowMs: 2000 });

  await check("Search for a nonsense term returns nothing", async () => {
    const { res, body } = await getJson(`/api/cases?datePreset=all&view=summary&limit=20&search=zz-no-such-patient-${Date.now()}`);
    expectStatus(res, body);
    if (body.total !== 0 || body.cases.length !== 0) throw new Error(`expected 0 results, got ${body.total}`);
    return "0 results";
  }, { slowMs: 2000 });

  await check("limit=500 is capped at <= 100", async () => {
    const { res, body } = await getJson("/api/cases?datePreset=all&view=summary&page=1&limit=500");
    expectStatus(res, body);
    if (!(body.pageSize <= 100) || !(body.limit <= 100)) throw new Error(`pageSize ${body.pageSize} / limit ${body.limit} exceeds 100`);
    if (body.cases.length > 100) throw new Error(`returned ${body.cases.length} rows`);
    return `pageSize ${body.pageSize}, returned ${body.cases.length} row(s)`;
  }, { slowMs: 3000 });

  // 4 ── Audit log & admin
  group("4. Audit log & admin status");
  const isAdmin = role === "ADMIN";
  const needAdmin = () => {
    if (!isAdmin) throw new Outcome("SKIP", `needs an ADMIN account (signed in as ${role})`);
  };
  await check("GET /api/audit-logs (page 1)", async () => {
    needAdmin();
    const { res, body } = await getJson("/api/audit-logs?page=1&pageSize=25");
    expectStatus(res, body);
    if (!Array.isArray(body?.items) || typeof body.total !== "number") throw new Error("unexpected response shape (items/total)");
    if (body.items.length > 25) throw new Error(`returned ${body.items.length} rows for pageSize 25`);
    return `${body.items.length} of ${body.total} entries, ${body.actions?.length ?? 0} action types`;
  }, { slowMs: 2000 });

  await check("GET /api/admin/system-stats (storage, database, Orthanc)", async () => {
    needAdmin();
    const { res, body } = await getJson("/api/admin/system-stats", { timeoutMs: Math.max(TIMEOUT_MS, 30_000) });
    expectStatus(res, body);
    if (!body?.database || !body?.orthanc || !body?.storage) throw new Error("unexpected response shape");
    const problems = [];
    if (!body.database.ok) problems.push("database probe failed");
    if (!body.orthanc.ok) problems.push("Orthanc probe failed");
    if (problems.length) throw new Error(problems.join("; "));
    const freeGb = typeof body.disk?.freeBytes === "number" ? `${(body.disk.freeBytes / 1024 ** 3).toFixed(1)} GB free` : "disk figure n/a";
    const studies = body.orthanc.studies ?? "?";
    if (body.defaultCredentialsActive) throw new Outcome("WARN", `reachable, but default credentials are still active! (${studies} studies, ${freeGb})`);
    return `database + Orthanc OK, ${studies} studies, ${freeGb}`;
  }, { slowMs: 15_000 });

  await check("GET /api/admin/nas-backup/status", async () => {
    needAdmin();
    const { res, body } = await getJson("/api/admin/nas-backup/status");
    expectStatus(res, body);
    if (typeof body?.configured !== "boolean") throw new Error("unexpected response shape");
    if (!body.configured) return "NAS backup is not configured (disabled)";
    const last = body.last?.status ?? "no run yet";
    if (body.last?.status === "FAILED") throw new Outcome("WARN", "the most recent NAS backup FAILED");
    if (["unmounted", "unreachable"].includes(body.target?.state)) {
      throw new Outcome("WARN", `NAS target not reachable (${body.target.state}); last run: ${last}`);
    }
    return `configured, schedule ${body.scheduleActive ? "active" : "inactive"}, last run: ${last}`;
  }, { slowMs: 3000 });

  // 5 ── Orthanc / study
  group("5. Real Orthanc / study check");
  await check("OHIF viewer page (GET /ohif/)", async () => {
    const res = await http("/ohif/", { redirect: "follow", headers: { Accept: "text/html" } });
    const type = res.headers.get("content-type") ?? "";
    await res.arrayBuffer().catch(() => undefined);
    if (res.status !== 200) throw new Error(`HTTP ${res.status}`);
    if (!type.includes("text/html")) throw new Error(`unexpected content-type "${type}"`);
    return "HTTP 200 text/html (through the login-protected proxy)";
  });

  let study = null;
  const resolved = await check("Resolve a study from the worklist", async () => {
    if (firstCases.length === 0) throw new Outcome("SKIP", "the worklist has no cases");
    for (const item of firstCases.slice(0, 5)) {
      const { res, body } = await getJson(`/api/cases/${encodeURIComponent(item.id)}`);
      if (res.status === 200 && body?.studyInstanceUid && body?.orthancStudyId) {
        study = { caseId: item.id, uid: body.studyInstanceUid };
        return `case …${item.id.slice(-8)} has a linked study`;
      }
    }
    throw new Outcome("SKIP", "none of the first cases has an imaging study linked");
  });

  if (resolved && study) {
    await check("QIDO study lookup (/dicom-web/studies?StudyInstanceUID=…)", async () => {
      const res = await http(`/dicom-web/studies?StudyInstanceUID=${encodeURIComponent(study.uid)}`, {
        headers: { Accept: "application/dicom+json, application/json" },
      });
      const type = res.headers.get("content-type") ?? "";
      const text = await res.text();
      if (res.status !== 200) throw new Error(`HTTP ${res.status}${text.includes("unreachable") ? " (Orthanc unreachable)" : ""}`);
      if (!/json/i.test(type)) throw new Error(`unexpected content-type "${type}"`);
      const list = JSON.parse(text);
      const found = Array.isArray(list) && list.some((s) => s?.["0020000D"]?.Value?.[0] === study.uid);
      if (!found) throw new Error("Orthanc does not know the study that the worklist links to");
      return `HTTP 200 ${type.split(";")[0]}, study present in Orthanc`;
    });

    let instance = null;
    await check("QIDO instance lookup (limit=1)", async () => {
      const res = await http(`/dicom-web/studies/${encodeURIComponent(study.uid)}/instances?limit=1`, {
        headers: { Accept: "application/dicom+json, application/json" },
      });
      const text = await res.text();
      if (res.status !== 200) throw new Error(`HTTP ${res.status}`);
      const first = JSON.parse(text)?.[0];
      const series = first?.["0020000E"]?.Value?.[0];
      const sop = first?.["00080018"]?.Value?.[0];
      if (!series || !sop) throw new Error("no instances returned for the study");
      instance = { series, sop };
      return "found an instance";
    });

    if (instance) {
      await check("WADO-RS first chunk, then abort (stream stays fast)", async () => {
        const res = await http(
          `/dicom-web/studies/${encodeURIComponent(study.uid)}/series/${encodeURIComponent(instance.series)}/instances/${encodeURIComponent(instance.sop)}`,
          { headers: { Accept: 'multipart/related; type="application/dicom"' } },
        );
        const type = res.headers.get("content-type") ?? "";
        if (res.status !== 200) {
          await res.body?.cancel().catch(() => undefined);
          throw new Error(`HTTP ${res.status}`);
        }
        if (!/multipart|dicom|octet-stream/i.test(type)) {
          await res.body?.cancel().catch(() => undefined);
          throw new Error(`unexpected content-type "${type}"`);
        }
        const { bytes } = await readFirstChunkThenAbort(res);
        if (bytes.length === 0) throw new Error("the stream returned no data");
        return `HTTP 200 ${type.split(";")[0]}, first chunk ${bytes.length} bytes, stream aborted`;
      }, { slowMs: 5000 });
    }

    if (WITH_ARCHIVE) {
      await check("Study ZIP archive first chunk, then abort (--archive; adds 1 audit entry)", async () => {
        needAdmin();
        const res = await http(`/api/cases/${encodeURIComponent(study.caseId)}/download`, { timeoutMs: Math.max(TIMEOUT_MS, 60_000) });
        const type = res.headers.get("content-type") ?? "";
        const disposition = res.headers.get("content-disposition") ?? "";
        if (res.status !== 200) {
          const body = await res.json().catch(() => null);
          throw new Error(`HTTP ${res.status}${errorText(body)}`);
        }
        if (!type.includes("application/zip")) throw new Error(`unexpected content-type "${type}"`);
        if (!/attachment/i.test(disposition)) throw new Error("missing Content-Disposition: attachment");
        const { bytes } = await readFirstChunkThenAbort(res);
        if (!(bytes[0] === 0x50 && bytes[1] === 0x4b)) throw new Error("the stream does not start with a ZIP signature (PK)");
        return `HTTP 200 application/zip, first chunk ${bytes.length} bytes, stream aborted`;
      }, { slowMs: 10_000 });
    }
  } else if (!WITH_ARCHIVE) {
    report("SKIP", null, "QIDO / WADO-RS study checks", "no study available");
  }

  // 6 ── Temp folder
  group("6. Temporary upload folder");
  await check(`No stuck .zip files in ${TMP_DIR}`, async () => {
    let entries;
    try {
      entries = await readdir(TMP_DIR, { withFileTypes: true });
    } catch (err) {
      if (err?.code === "ENOENT") return "folder does not exist (nothing is left over)";
      throw new Error(`cannot read the folder (${err?.code ?? err?.message})`);
    }
    const now = Date.now();
    const stuck = [];
    const recent = [];
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.toLowerCase().endsWith(".zip")) continue;
      const info = await stat(path.join(TMP_DIR, entry.name)).catch(() => null);
      if (!info) continue; // deleted while we looked: the happy path
      const ageMin = (now - info.mtimeMs) / 60_000;
      (ageMin > ZIP_MAX_AGE_MIN ? stuck : recent).push(`${entry.name} (${Math.round(ageMin)} min old)`);
    }
    if (stuck.length > 0) throw new Error(`${stuck.length} stuck file(s): ${stuck.slice(0, 5).join(", ")}`);
    if (recent.length > 0) throw new Outcome("WARN", `${recent.length} recent .zip file(s), probably an upload in progress: ${recent.slice(0, 3).join(", ")}`);
    return "no .zip files left";
  });
  console.log(paint("90", "      (this checks the machine running the script; a backend running as a Windows service uses its own temp folder: pass --tmp-dir)"));

  return 0;
}

const code = await main().catch((err) => {
  console.error(`\nUnexpected error: ${describeFailure(err)}`);
  return 1;
});

const count = (status) => results.filter((r) => r === status).length;
if (code === 2) {
  process.exitCode = 2; // usage error: nothing was tested
} else {
  const failed = count("FAIL") > 0 || code === 1;
  console.log(
    `\n${paint(failed ? "31" : "32", failed ? "RESULT: FAIL" : "RESULT: OK")}  ` +
      `${count("PASS")} passed, ${count("FAIL")} failed, ${count("WARN")} warning(s), ${count("SKIP")} skipped`,
  );
  process.exitCode = failed ? 1 : 0;
}
