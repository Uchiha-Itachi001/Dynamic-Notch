import test from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_APPEARANCE, appearanceStyle, parseAppearance, readAppearance } from "../src/services/appearance.ts";

test("appearance restores valid fields while rejecting malformed preferences", () => {
  assert.deepEqual(readAppearance("broken JSON"), DEFAULT_APPEARANCE);
  assert.deepEqual(parseAppearance(null), DEFAULT_APPEARANCE);
  assert.deepEqual(parseAppearance({ position: "bottom", opacity: 0, corners: 150, size: 128 }), DEFAULT_APPEARANCE);
  assert.deepEqual(parseAppearance({ position: "right", size: "105" }), { ...DEFAULT_APPEARANCE, position: "right" });
  const settings = { position: "left", size: 125, opacity: 65, corners: 35 };
  assert.deepEqual(readAppearance(JSON.stringify(settings)), settings);
  assert.deepEqual(appearanceStyle(settings), {
    "--notch-position": "25%", "--notch-scale": 1.25, "--notch-alpha": .65, "--notch-roundness": .35,
  });
});

