import assert from "node:assert/strict";
import { mkdtemp, mkdir, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { hasMirrorPayload, isNetworkMount, nasMountType, openNasTarget, pathsOverlap } from "../dist/services/nasTarget.js";

test("Linux mount verification uses the opened descriptor rather than the path or an autofs stub", () => {
  const mounts = [
    "12 1 8:1 / / rw - ext4 /dev/example rw",
    "34 12 0:18 / /mnt/clinic\\040backup rw - autofs systemd-1 rw",
    "345 34 0:33 / /mnt/clinic\\040backup rw - cifs //example/share rw",
  ].join("\n");
  assert.equal(nasMountType("pos:\t0\nmnt_id:\t345\n", mounts), "cifs");
  assert.equal(isNetworkMount(nasMountType("mnt_id:\t345\n", mounts)), true);
  for (const id of [12, 34, 999]) assert.equal(isNetworkMount(nasMountType(`mnt_id:\t${id}`, mounts)), false);
  assert.equal(nasMountType("pos:\t0", mounts), null);
});

test("a local target is rejected without creating or changing files", { skip: !["linux", "win32"].includes(process.platform) }, async (t) => {
  const temp = await mkdtemp(path.join(os.tmpdir(), "ris-nas-target-"));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const signal = new AbortController().signal;
  await assert.rejects(openNasTarget(temp, [], signal), process.platform === "linux" ? /not on an active SMB\/NFS mount/ : /UNC share/);
  await assert.rejects(openNasTarget(path.join(temp, "missing"), [], signal));
  assert.deepEqual(await readdir(temp), []);
});

test("mirror-delete guard rejects trees containing only scaffolding and excluded files", async (t) => {
  const temp = await mkdtemp(path.join(os.tmpdir(), "ris-nas-payload-"));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const nested = path.join(temp, "sub");
  await mkdir(nested);
  await writeFile(path.join(temp, "last-backup.json"), "{}");
  await writeFile(path.join(nested, "staged.tmp"), "test");
  assert.equal(await hasMirrorPayload(temp), false);
  await writeFile(path.join(nested, "sample.dcm"), "fixture");
  assert.equal(await hasMirrorPayload(temp), true);
});

test("target/source overlap includes ancestors but not neighboring folders", () => {
  const data = path.resolve("app-data");
  assert.equal(pathsOverlap(data, data), true);
  assert.equal(pathsOverlap(data, path.join(data, "nas")), true);
  assert.equal(pathsOverlap(path.join(data, "attachments"), data), true);
  assert.equal(pathsOverlap(data, `${data}-nas`), false);
});
