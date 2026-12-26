import assert from "node:assert/strict";
import test from "node:test";
import {
  formatFocusRulerLabel,
  MAX_FOCUS_MINUTES,
  MIN_FOCUS_MINUTES,
  resolveDetachedFocusSlot,
  resolveFocusRulerMinute,
  resolveFocusRulerScale,
} from "./useFocusTimer.ts";

test("formatFocusRulerLabel omits out-of-range ghost labels and formats minutes", () => {
  assert.equal(formatFocusRulerLabel(-5), "");
  assert.equal(formatFocusRulerLabel(MAX_FOCUS_MINUTES + 5), "");
  assert.equal(formatFocusRulerLabel(0), "0");
  assert.equal(formatFocusRulerLabel(25), "25");
  assert.equal(formatFocusRulerLabel(180), "180");
  assert.equal(formatFocusRulerLabel(2.5), "2:30");
});

test("resolveFocusRulerScale provides symmetric idle tick padding around 1..180", () => {
  const idle = resolveFocusRulerScale(25, false);
  assert.ok(idle.minMinute < 0);
  assert.ok(idle.maxMinute > MAX_FOCUS_MINUTES);
  assert.equal(idle.subdivisions, 1);

  const clamped = resolveFocusRulerMinute(MAX_FOCUS_MINUTES, -200, 8);
  assert.equal(clamped, MAX_FOCUS_MINUTES);
  assert.equal(resolveFocusRulerMinute(MIN_FOCUS_MINUTES, 200, 8), MIN_FOCUS_MINUTES);
});

test("resolveDetachedFocusSlot hides while idle or on compact/expanded focus", () => {
  assert.deepEqual(
    resolveDetachedFocusSlot({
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
    resolveDetachedFocusSlot({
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
});
