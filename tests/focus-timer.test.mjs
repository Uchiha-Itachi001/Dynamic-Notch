import test from "node:test";
import assert from "node:assert/strict";
import { FOCUS_PRESETS } from "../src/hooks/useFocusTimer.ts";

test("normalizeFocusMinutes validates and clamps custom focus durations", async () => {
  const mod = await import("../src/hooks/useFocusTimer.ts");
  assert.equal(typeof mod.normalizeFocusMinutes, "function");
  assert.deepEqual([...FOCUS_PRESETS], [5, 15, 25, 50]);

  assert.equal(mod.normalizeFocusMinutes(1), 1);
  assert.equal(mod.normalizeFocusMinutes(37), 37);
  assert.equal(mod.normalizeFocusMinutes("42"), 42);
  assert.equal(mod.normalizeFocusMinutes(180), 180);
  assert.equal(mod.normalizeFocusMinutes(240), 180);
  assert.equal(mod.normalizeFocusMinutes(0), null);
  assert.equal(mod.normalizeFocusMinutes(-10), null);
  assert.equal(mod.normalizeFocusMinutes(Number.NaN), null);
});

test("getCompletionRemainingMs expires after 5 seconds so completed session resets", async () => {
  const mod = await import("../src/hooks/useFocusTimer.ts");
  assert.equal(typeof mod.getCompletionRemainingMs, "function");

  assert.equal(mod.getCompletionRemainingMs(10_000, 10_000), 5_000);
  assert.equal(mod.getCompletionRemainingMs(10_000, 12_500), 2_500);
  assert.equal(mod.getCompletionRemainingMs(10_000, 15_000), 0);
  assert.equal(mod.getCompletionRemainingMs(10_000, 20_000), 0);
});
