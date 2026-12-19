import assert from "node:assert/strict";
import { setTimeout as wait } from "node:timers/promises";
import { test } from "node:test";
import { createLoadingChannel } from "../src/lib/loading.ts";

test("quick work, including a double release, never shows global feedback", async () => {
  const channel = createLoadingChannel();
  const updates = [];
  const unsubscribe = channel.subscribe(() => updates.push(channel.getSnapshot()));
  const finish = channel.begin("Fast");
  finish();
  finish();
  await wait(245);
  assert.deepEqual(updates, []);
  unsubscribe();
});

test("slow overlapping work stays visible; the minimum dwell also applies after failure", async () => {
  const channel = createLoadingChannel();
  const shown = new Promise((resolve) => {
    const unsubscribe = channel.subscribe(() => { unsubscribe(); resolve(performance.now()); });
  });
  const endFirst = channel.begin("First");
  const endSecond = channel.begin("Second");
  assert.equal(channel.getSnapshot(), null);
  const shownAt = await shown;
  assert.equal(channel.getSnapshot(), "Second");
  endSecond();
  assert.equal(channel.getSnapshot(), "First");
  assert.throws(() => {
    try { throw new Error("Request failed"); }
    finally { endFirst(); }
  }, /Request failed/);
  assert.equal(channel.getSnapshot(), "First");
  const hidden = new Promise((resolve) => {
    const unsubscribe = channel.subscribe(() => { unsubscribe(); resolve(); });
  });
  await hidden;
  assert.ok(performance.now() - shownAt >= 315, "visibility respects the dwell window");
  assert.equal(channel.getSnapshot(), null);
});

test("new work cancels a pending hide", async () => {
  const channel = createLoadingChannel();
  const shown = new Promise((resolve) => {
    const unsubscribe = channel.subscribe(() => { unsubscribe(); resolve(); });
  });
  const done = channel.begin();
  await shown;
  done();
  const doneNext = channel.begin();
  await wait(380);
  assert.equal(channel.getSnapshot(), "Loading…");
  doneNext();
  assert.equal(channel.getSnapshot(), null);
});
