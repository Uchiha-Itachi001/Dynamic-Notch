import test from "node:test";
import assert from "node:assert/strict";
import { pickDominantThemeFromRgba } from "../src/services/coverColor.ts";

function makeSolidRgba(r, g, b, a = 255, count = 16) {
  const arr = new Uint8ClampedArray(count * 4);
  for (let i = 0; i < count; i += 1) {
    arr[i * 4] = r;
    arr[i * 4 + 1] = g;
    arr[i * 4 + 2] = b;
    arr[i * 4 + 3] = a;
  }
  return arr;
}

test("pickDominantThemeFromRgba extracts vibrant warm red/orange hue from red cover pixels", () => {
  const pixels = makeSolidRgba(230, 58, 46, 255, 24);
  const theme = pickDominantThemeFromRgba(pixels);
  assert.ok(theme);
  const hueMatch = theme.waveColor.match(/hsl\((\d+),/);
  assert.ok(hueMatch);
  const hue = Number(hueMatch[1]);
  assert(hue <= 20 || hue >= 345, `expected red hue near 0/360, got ${hue}`);
  assert(theme.waveGradientTop.includes("hsl("));
  assert(theme.glowColor.includes("hsla("));
});

test("pickDominantThemeFromRgba prefers vibrant accent pixels over neutral gray background", () => {
  const combined = new Uint8ClampedArray(20 * 4);
  // 14 dark gray pixels + 6 bright blue pixels
  for (let i = 0; i < 14; i += 1) {
    combined.set([28, 30, 34, 255], i * 4);
  }
  for (let i = 14; i < 20; i += 1) {
    combined.set([38, 152, 245, 255], i * 4);
  }
  const theme = pickDominantThemeFromRgba(combined);
  assert.ok(theme);
  const hue = Number(theme.waveColor.match(/hsl\((\d+),/)?.[1]);
  assert(hue >= 190 && hue <= 230, `expected blue hue around 207, got ${hue}`);
});

test("pickDominantThemeFromRgba returns null when image has only transparent or monochrome pixels", () => {
  assert.equal(pickDominantThemeFromRgba(new Uint8ClampedArray(0)), null);
  assert.equal(pickDominantThemeFromRgba(makeSolidRgba(20, 20, 20, 255, 16)), null);
  assert.equal(pickDominantThemeFromRgba(makeSolidRgba(250, 250, 250, 255, 16)), null);
});
