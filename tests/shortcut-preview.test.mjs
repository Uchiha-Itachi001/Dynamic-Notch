import test from "node:test";
import assert from "node:assert/strict";
import {
  clampAspectRatio,
  createTapDispatcher,
  createThumbnailCache,
  createThumbnailQueue,
  distributeMasonryColumns,
  estimateMasonryCardHeight,
  formatFileSize,
  formatPreviewDate,
  stepPreviewIndex,
} from "../src/services/shortcutPreview.ts";

test("thumbnail cache enforces entry and byte LRU bounds and invalidation", () => {
  const cache = createThumbnailCache(3, 20);
  cache.set("a", "12345678", 96);
  cache.set("b", "12345678", 96);
  // Touch "a" so "b" becomes least-recently-used.
  assert.equal(cache.get("a")?.src, "12345678");
  assert.equal(cache.get("a")?.size, 96);
  cache.set("c", "12345678", 224); // total 24 > 20 -> evicts "b"
  assert.equal(cache.get("b"), undefined);
  assert.equal(cache.get("a")?.src, "12345678");
  assert.equal(cache.get("c")?.size, 224);

  // Negative cache entry (null) is preserved and invalidatable.
  cache.set("missing", null, 96);
  assert.deepEqual(cache.get("missing"), { src: null, size: 96 });
  cache.invalidate("missing");
  assert.equal(cache.get("missing"), undefined);
});

test("thumbnail queue limits concurrency, deduplicates, and cancels queued offscreen work", async () => {
  const started = [];
  const resolvers = new Map();
  const queue = createThumbnailQueue((path, size) => {
    const key = `${size}:${path}`;
    started.push(key);
    return new Promise((resolve) => {
      resolvers.set(key, resolve);
    });
  }, 2);

  const p1 = queue.load("f1", 96);
  const p2 = queue.load("f2", 224);
  const p1Dup = queue.load("f1", 96);
  const p3 = queue.load("f3", 224);
  const p4 = queue.load("f4", 224);

  assert.deepEqual(started, ["96:f1", "224:f2"]);
  // Cancel queued f3 before it starts; f4 should run next when f1 resolves.
  assert.equal(queue.cancel("f3", 224), true);
  assert.equal(queue.cancel("f1", 96), false);
  assert.equal(await p3, null);

  resolvers.get("96:f1")("img1");
  assert.equal(await p1, "img1");
  assert.equal(await p1Dup, "img1");
  assert.deepEqual(started, ["96:f1", "224:f2", "224:f4"]);

  resolvers.get("224:f2")(null);
  resolvers.get("224:f4")("img4");
  assert.equal(await p2, null);
  assert.equal(await p4, "img4");
});

test("masonry distribution balances shortest columns while keeping top row order", () => {
  const items = [
    { id: "wide", h: 80 },
    { id: "tall", h: 150 },
    { id: "med", h: 110 },
    { id: "next1", h: 90 },
    { id: "next2", h: 70 },
  ];
  const cols = distributeMasonryColumns(items, 4, (item) => item.h);
  // Row 1 places items left-to-right: [wide(80), tall(150), med(110), next1(90)]
  // next2(70) -> col 0 (80 is shortest -> 150)
  assert.deepEqual(cols.map((col) => col.map((item) => item.id)), [
    ["wide", "next2"],
    ["tall"],
    ["med"],
    ["next1"],
  ]);

  assert.equal(clampAspectRatio(1920, 1080).toFixed(2), "1.78");
  assert.equal(clampAspectRatio(200, 1000), 0.68);
  assert.equal(clampAspectRatio(5000, 100), 1.85);
  assert.ok(estimateMasonryCardHeight("PDFs") > estimateMasonryCardHeight("Code"));
});

test("preview metadata formatters and cycling handle edge cases", () => {
  assert.equal(formatFileSize(0), "0 B");
  assert.equal(formatFileSize(512), "512 B");
  assert.equal(formatFileSize(1536), "1.5 KB");
  assert.equal(formatFileSize(2 * 1024 * 1024), "2.0 MB");

  assert.equal(formatPreviewDate(null), "");
  assert.ok(formatPreviewDate(Date.UTC(2026, 5, 15, 12, 0, 0)).length > 0);

  assert.equal(stepPreviewIndex(0, -1, 4), 3);
  assert.equal(stepPreviewIndex(3, 1, 4), 0);
  assert.equal(stepPreviewIndex(0, 1, 1), 0);
  assert.equal(stepPreviewIndex(0, 1, 0), -1);
});

test("tap dispatcher triggers preview on single tap and open on double tap", async () => {
  const singles = [];
  const doubles = [];
  const dispatcher = createTapDispatcher(
    (path) => singles.push(path),
    (path) => doubles.push(path),
    40,
  );

  // Double tap on same file within delay window opens without previewing.
  dispatcher.tap("photo.png", 1);
  dispatcher.tap("photo.png", 2);
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.deepEqual(doubles, ["photo.png"]);
  assert.deepEqual(singles, []);

  // Single tap fires preview after delay window.
  dispatcher.tap("notes.txt", 1);
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.deepEqual(singles, ["notes.txt"]);

  // Keyboard activation (detail === 0) opens preview immediately.
  dispatcher.tap("sheet.xlsx", 0);
  assert.deepEqual(singles, ["notes.txt", "sheet.xlsx"]);

  // Cancel prevents pending single-tap preview.
  dispatcher.tap("video.mp4", 1);
  dispatcher.cancel("video.mp4");
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.deepEqual(singles, ["notes.txt", "sheet.xlsx"]);
});
