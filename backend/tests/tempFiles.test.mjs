import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, rm, symlink, utimes, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  ATTACHMENT_TMP_PATTERN, ORPHAN_MIN_AGE_MS, removeTempFile, sweepOrphans, UPLOAD_ZIP_PATTERN,
} from "../dist/services/tempFiles.js";

const HOUR = 3_600_000;
async function fixture(run) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "ris-temp-sweep-"));
  try { await run(dir); } finally { await rm(dir, { recursive: true, force: true }); }
}
async function touch(dir, name, ageMs) {
  const file = path.join(dir, name);
  await writeFile(file, "x");
  const when = new Date(Date.now() - ageMs);
  await utimes(file, when, when);
}

test("orphan cleanup removes only old matching ZIPs and keeps recent uploads", () => fixture(async (dir) => {
  await touch(dir, "1700000000000-111.zip", 3 * HOUR);   // orphaned by a crash
  await touch(dir, "1700000000001-222.zip", 30 * 60_000); // upload possibly still running
  await touch(dir, "1700000000002-333.zip", ORPHAN_MIN_AGE_MS - 60_000); // just inside the window
  await touch(dir, "notes.txt", 5 * HOUR);               // not ours
  await touch(dir, "1700000000003-444.zip.bak", 5 * HOUR);
  await mkdir(path.join(dir, "9-9.zip"));                 // a directory with a matching name
  assert.deepEqual(await sweepOrphans(dir, UPLOAD_ZIP_PATTERN), { removed: 1, failed: 0 });
  assert.deepEqual((await readdir(dir)).sort(), [
    "1700000000001-222.zip", "1700000000002-333.zip", "1700000000003-444.zip.bak", "9-9.zip", "notes.txt",
  ]);
}));

test("attachment staging files use the same age rule and never touch stored attachments", () => fixture(async (dir) => {
  const old = "0f8fad5b-d9cb-469f-a165-70867728950e";
  await touch(dir, `${old}.tmp`, 3 * HOUR);
  await touch(dir, "1f8fad5b-d9cb-469f-a165-70867728950e.tmp", HOUR / 2);
  await touch(dir, `${old}.pdf`, 9 * HOUR);
  assert.deepEqual(await sweepOrphans(dir, ATTACHMENT_TMP_PATTERN), { removed: 1, failed: 0 });
  assert.deepEqual((await readdir(dir)).sort(), [`${old}.pdf`, "1f8fad5b-d9cb-469f-a165-70867728950e.tmp"]);
}));

test("cleanup is safe when the folder is absent, a file vanishes or a link is present", () => fixture(async (dir) => {
  assert.deepEqual(await sweepOrphans(path.join(dir, "missing"), UPLOAD_ZIP_PATTERN), { removed: 0, failed: 0 });
  assert.equal(await removeTempFile(path.join(dir, "1-1.zip")), true);
  const target = path.join(dir, "target.txt");
  await touch(dir, "target.txt", 10 * HOUR);
  try { await symlink(target, path.join(dir, "2-2.zip")); } catch { return; } // links may need privileges on Windows
  assert.deepEqual(await sweepOrphans(dir, UPLOAD_ZIP_PATTERN), { removed: 0, failed: 0 });
  assert.ok((await readdir(dir)).includes("target.txt"));
}));
