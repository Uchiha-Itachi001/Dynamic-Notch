import assert from "node:assert/strict";
import test from "node:test";
import { computeTooltipPlacement, resolveTooltipBounds } from "./tooltipLayout.ts";

test("resolveTooltipBounds prefers containing large surface, else main expanded card", () => {
  const large = { left: 610, top: 9, right: 1310, bottom: 245, width: 700, height: 236 };
  const smallDock = { left: 860, top: 252, right: 1060, bottom: 284, width: 200, height: 32 };
  const tinyPill = { left: 840, top: 9, right: 870, bottom: 39, width: 30, height: 30 };
  const viewport = { width: 1920, height: 1080 };

  assert.deepEqual(resolveTooltipBounds(large, null, viewport), {
    left: 620, top: 19, right: 1300, bottom: 235, insideSurface: true,
  });
  assert.deepEqual(resolveTooltipBounds(smallDock, large, viewport), {
    left: 620, top: 19, right: 1300, bottom: 235, insideSurface: true,
  });
  assert.deepEqual(resolveTooltipBounds(tinyPill, null, viewport), {
    left: 8, top: 8, right: 1912, bottom: 1072, insideSurface: false,
  });
});

test("computeTooltipPlacement clamps right-edge and bottom-edge tooltips inside Notch", () => {
  const bounds = { left: 620, top: 19, right: 1300, bottom: 235, insideSurface: true };
  // Clear unpinned trash icon near top-right of Clipboard card.
  const trashAnchor = { left: 1268, top: 21, bottom: 47, width: 26 };
  const trashTip = computeTooltipPlacement(trashAnchor, { width: 146, height: 27 }, bounds);
  assert.ok(trashTip.left + 146 <= bounds.right, `right overflow: ${trashTip.left + 146} > ${bounds.right}`);
  assert.ok(trashTip.left >= bounds.left);
  assert.ok(trashTip.top >= bounds.top);
  assert.ok(trashTip.top + 27 <= bounds.bottom);
  assert.equal(trashTip.left, 1154);
  assert.equal(trashTip.top, 55);

  // Long tooltip on Images button near right edge must stay completely inside.
  const imagesAnchor = { left: 1236, top: 21, bottom: 47, width: 26 };
  const imagesTip = computeTooltipPlacement(imagesAnchor, { width: 224, height: 27 }, bounds);
  assert.ok(imagesTip.left + 224 <= bounds.right);
  assert.equal(imagesTip.left, 1076);

  // Bottom dock button clamps cleanly above the bottom edge of the main card.
  const dockAnchor = { left: 940, top: 254, bottom: 280, width: 26 };
  const dockTip = computeTooltipPlacement(dockAnchor, { width: 88, height: 27 }, bounds);
  assert.equal(dockTip.top, 208);
  assert.ok(dockTip.top + 27 <= bounds.bottom);
});

test("computeTooltipPlacement clamps left-edge tooltips inside Notch", () => {
  const bounds = { left: 620, top: 19, right: 1300, bottom: 235, insideSurface: true };
  const leftAnchor = { left: 626, top: 21, bottom: 47, width: 26 };
  const tip = computeTooltipPlacement(leftAnchor, { width: 120, height: 27 }, bounds);
  assert.equal(tip.left, 620);
});
