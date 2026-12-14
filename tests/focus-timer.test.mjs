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

test("formatFocusRulerLabel formats positive minutes, sub-minute seconds, and cyclic negative wrap ticks", async () => {
  const mod = await import("../src/hooks/useFocusTimer.ts");
  assert.equal(typeof mod.formatFocusRulerLabel, "function");
  assert.equal(mod.formatFocusRulerLabel(0), "0");
  assert.equal(mod.formatFocusRulerLabel(5), "5");
  assert.equal(mod.formatFocusRulerLabel(25), "25");
  assert.equal(mod.formatFocusRulerLabel(120), "120");
  assert.equal(mod.formatFocusRulerLabel(4 + 50 / 60), "4:50");
  assert.equal(mod.formatFocusRulerLabel(4.5), "4:30");
  assert.equal(mod.formatFocusRulerLabel(-5), "120");
  assert.equal(mod.formatFocusRulerLabel(-10), "115");
  assert.equal(mod.formatFocusRulerLabel(-15), "110");
});

test("resolveFocusRulerMinute converts horizontal drag delta to clamped integer minutes", async () => {
  const mod = await import("../src/hooks/useFocusTimer.ts");
  assert.equal(typeof mod.resolveFocusRulerMinute, "function");
  assert.equal(mod.resolveFocusRulerMinute(12, -24, 8), 15);
  assert.equal(mod.resolveFocusRulerMinute(12, 32, 8), 8);
  assert.equal(mod.resolveFocusRulerMinute(5, 80, 8), 1);
  assert.equal(mod.resolveFocusRulerMinute(175, -160, 8), 180);
});

test("resolveDetachedFocusSlot places active Focus pill on left within 3-region cap", async () => {
  const mod = await import("../src/hooks/useFocusTimer.ts");
  assert.equal(typeof mod.resolveDetachedFocusSlot, "function");
  assert.deepEqual(
    mod.resolveDetachedFocusSlot({
      phase: "running",
      hasExpandedCard: false,
      isCompactFocus: false,
      showingOSD: false,
      isPeekActive: false,
      showPrivacyPill: false,
      rightSlotOccupied: false,
    }),
    { visible: true, side: "left" },
  );
  assert.deepEqual(
    mod.resolveDetachedFocusSlot({
      phase: "paused",
      hasExpandedCard: false,
      isCompactFocus: false,
      showingOSD: false,
      isPeekActive: false,
      showPrivacyPill: true,
      rightSlotOccupied: false,
    }),
    { visible: true, side: "right" },
  );
  assert.deepEqual(
    mod.resolveDetachedFocusSlot({
      phase: "running",
      hasExpandedCard: false,
      isCompactFocus: false,
      showingOSD: false,
      isPeekActive: false,
      showPrivacyPill: true,
      rightSlotOccupied: true,
    }),
    { visible: false, side: "left" },
  );
  assert.deepEqual(
    mod.resolveDetachedFocusSlot({
      phase: "idle",
      hasExpandedCard: false,
      isCompactFocus: false,
      showingOSD: false,
      isPeekActive: false,
      showPrivacyPill: false,
      rightSlotOccupied: false,
    }),
    { visible: false, side: "left" },
  );
  assert.deepEqual(
    mod.resolveDetachedFocusSlot({
      phase: "running",
      hasExpandedCard: false,
      isCompactFocus: true,
      showingOSD: false,
      isPeekActive: false,
      showPrivacyPill: false,
      rightSlotOccupied: false,
    }),
    { visible: false, side: "left" },
  );
});

test("resolveFocusRulerScale bounds active timer wheel to session max and expands to 1s ticks", async () => {
  const mod = await import("../src/hooks/useFocusTimer.ts");
  assert.equal(typeof mod.resolveFocusRulerScale, "function");

  assert.deepEqual(mod.resolveFocusRulerScale(5, false), {
    minMinute: -20,
    maxMinute: 180,
    minutePx: 8,
    subdivisions: 1,
    labelSeconds: 300,
  });

  assert.deepEqual(mod.resolveFocusRulerScale(5, true), {
    minMinute: 0,
    maxMinute: 5,
    minutePx: 360,
    subdivisions: 60,
    labelSeconds: 10,
  });

  assert.deepEqual(mod.resolveFocusRulerScale(25, true), {
    minMinute: 0,
    maxMinute: 25,
    minutePx: 360,
    subdivisions: 60,
    labelSeconds: 10,
  });

  assert.deepEqual(mod.resolveFocusRulerScale(50, true), {
    minMinute: 0,
    maxMinute: 50,
    minutePx: 360,
    subdivisions: 60,
    labelSeconds: 10,
  });
});
