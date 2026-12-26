import assert from "node:assert/strict";
import test from "node:test";
import {
  buildDotMatrix,
  buildNetworkMatrix,
  clampPercent,
  countLitSegments,
  formatStorageSummary,
  normalizeConnection,
  pushSpeedSample,
  splitSpeed,
} from "./dashboardModel.ts";

test("clampPercent bounds numeric values and rejects invalid input", () => {
  assert.equal(clampPercent(42.6), 43);
  assert.equal(clampPercent(-5), 0);
  assert.equal(clampPercent(145), 100);
  assert.equal(clampPercent(null), null);
  assert.equal(clampPercent(undefined), null);
  assert.equal(clampPercent(Number.NaN), null);
  assert.equal(clampPercent(Number.POSITIVE_INFINITY), null);
});

test("countLitSegments lights at least one segment for nonzero percentages", () => {
  assert.equal(countLitSegments(null, 20), 0);
  assert.equal(countLitSegments(0, 20), 0);
  assert.equal(countLitSegments(1, 20), 1);
  assert.equal(countLitSegments(50, 20), 10);
  assert.equal(countLitSegments(100, 20), 20);
  assert.equal(countLitSegments(150, 12), 12);
});

test("buildDotMatrix renders Nothing-style 5x7 clock digits with accented colon", () => {
  const matrix = buildDotMatrix("12:41");
  assert.equal(matrix.rows, 7);
  assert.equal(matrix.cols, 25);
  assert.equal(matrix.dots.length, 21 * 7);
  assert.equal(matrix.dots.filter((dot) => dot.accent && dot.lit).length, 2);
  assert.ok(matrix.dots.filter((dot) => dot.lit && !dot.accent).length > 40);

  const short = buildDotMatrix("9:41");
  assert.equal(short.cols, 19);
});

test("splitSpeed formats value and unit across B/s to GB/s without NaN", () => {
  assert.deepEqual(splitSpeed(0), { value: "0", unit: "B/s" });
  assert.deepEqual(splitSpeed(-100), { value: "0", unit: "B/s" });
  assert.deepEqual(splitSpeed(Number.NaN), { value: "0", unit: "B/s" });
  assert.deepEqual(splitSpeed(512), { value: "512", unit: "B/s" });
  assert.deepEqual(splitSpeed(1024), { value: "1", unit: "KB/s" });
  assert.deepEqual(splitSpeed(245760), { value: "240", unit: "KB/s" });
  assert.deepEqual(splitSpeed(1.4 * 1024 * 1024), { value: "1.4", unit: "MB/s" });
  assert.deepEqual(splitSpeed(12.6 * 1024 * 1024), { value: "13", unit: "MB/s" });
  assert.deepEqual(splitSpeed(1.25 * 1024 * 1024 * 1024), { value: "1.3", unit: "GB/s" });
});

test("normalizeConnection maps raw Windows net_type labels", () => {
  assert.equal(normalizeConnection("WiFi"), "wifi");
  assert.equal(normalizeConnection("ethernet"), "ethernet");
  assert.equal(normalizeConnection("disconnected"), "offline");
  assert.equal(normalizeConnection("none"), "offline");
  assert.equal(normalizeConnection("limited"), "limited");
  assert.equal(normalizeConnection("other"), "other");
  assert.equal(normalizeConnection("weird"), "unknown");
  assert.equal(normalizeConnection(undefined), "unknown");
});

test("pushSpeedSample keeps a bounded sanitized ring history", () => {
  let history = [];
  for (let i = 1; i <= 6; i += 1) {
    history = pushSpeedSample(history, i * 100, i * 50, 4);
  }
  assert.equal(history.length, 4);
  assert.deepEqual(history, [
    { recv: 300, sent: 150 },
    { recv: 400, sent: 200 },
    { recv: 500, sent: 250 },
    { recv: 600, sent: 300 },
  ]);
  history = pushSpeedSample(history, -10, Number.NaN, 4);
  assert.deepEqual(history[3], { recv: 0, sent: 0 });
});

test("buildNetworkMatrix right-aligns history into mirrored LED dot columns", () => {
  const idle = buildNetworkMatrix([], 18, 4, 2);
  assert.equal(idle.peakBps, 0);
  assert.equal(idle.cols.length, 18);
  assert.ok(idle.cols.every((col) => col.downLit === 0 && col.upLit === 0));

  const active = buildNetworkMatrix(
    [
      { recv: 0, sent: 0 },
      { recv: 1024 * 1024, sent: 256 * 1024 },
    ],
    18,
    4,
    2,
  );
  assert.equal(active.peakBps, 1024 * 1024);
  assert.equal(active.cols[0].downLit, 0);
  assert.equal(active.cols[16].downLit, 0);
  assert.equal(active.cols[17].downLit, 4);
  assert.ok(active.cols[17].upLit >= 1);
});

test("formatStorageSummary computes clamped percentage and handles missing totals", () => {
  assert.deepEqual(formatStorageSummary(220, 512), { percent: 43, label: "C: 43%" });
  assert.deepEqual(formatStorageSummary(600, 512), { percent: 100, label: "C: 100%" });
  assert.equal(formatStorageSummary(100, 0), null);
  assert.equal(formatStorageSummary(undefined, 512), null);
});
