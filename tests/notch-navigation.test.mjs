import test from "node:test";
import assert from "node:assert/strict";
import {
  COMPACT_AUTO_RETURN_MS,
  isHorizontalSwipeCommit,
  resolveCompactAutoReturnTarget,
  shouldCaptureSwipe,
  stepCompactSwipePage,
  stepExpandedSwipePage,
} from "../src/hooks/useNotchPageSwipe.ts";
import { formatCompactDate, resolveOptimisticPlaying } from "../src/services/notchFormatters.ts";

test("expanded swipe includes dashboard and calendar when media session is active", () => {
  const forward = [];
  let card = "media";
  for (let i = 0; i < 6; i += 1) {
    card = stepExpandedSwipePage(card, 1, true);
    forward.push(card);
  }
  assert.deepEqual(forward, ["settings", "calendar", "focus", "capture", "files", "media"]);

  const backward = [];
  for (let i = 0; i < 6; i += 1) {
    card = stepExpandedSwipePage(card, -1, true);
    backward.push(card);
  }
  assert.deepEqual(backward, ["files", "capture", "focus", "calendar", "settings", "media"]);

  assert.equal(stepExpandedSwipePage("calendar", 1, true), "focus");
  assert.equal(stepExpandedSwipePage("calendar", -1, true), "settings");
  assert.equal(stepExpandedSwipePage("bluetooth", 1, true), "settings");
  assert.equal(stepExpandedSwipePage("bluetooth", -1, true), "files");
});

test("expanded swipe includes calendar without media session", () => {
  assert.equal(stepExpandedSwipePage("settings", 1, false), "calendar");
  assert.equal(stepExpandedSwipePage("calendar", 1, false), "focus");
  assert.equal(stepExpandedSwipePage("focus", 1, false), "capture");
  assert.equal(stepExpandedSwipePage("capture", 1, false), "files");
  assert.equal(stepExpandedSwipePage("settings", -1, false), "files");
  assert.equal(stepExpandedSwipePage("capture", -1, false), "focus");
  assert.equal(stepExpandedSwipePage("focus", -1, false), "calendar");
  assert.equal(stepExpandedSwipePage("calendar", -1, false), "home");
});

test("compact swipe includes default inactive and calendar views", () => {
  const forwardMedia = [];
  let page = "home";
  for (let i = 0; i < 6; i += 1) {
    page = stepCompactSwipePage(page, 1, true);
    forwardMedia.push(page);
  }
  assert.deepEqual(forwardMedia, ["idle", "calendar", "focus", "capture", "files", "home"]);

  const backwardMedia = [];
  for (let i = 0; i < 6; i += 1) {
    page = stepCompactSwipePage(page, -1, true);
    backwardMedia.push(page);
  }
  assert.deepEqual(backwardMedia, ["files", "capture", "focus", "calendar", "idle", "home"]);

  const forwardDefault = [];
  page = "home";
  for (let i = 0; i < 5; i += 1) {
    page = stepCompactSwipePage(page, 1, false);
    forwardDefault.push(page);
  }
  assert.deepEqual(forwardDefault, ["calendar", "focus", "capture", "files", "home"]);
  assert.equal(stepCompactSwipePage("idle", 1, false), "calendar");
});

test("compact inactive pages auto-switch after 5s to media when playing or default notch otherwise", () => {
  assert.equal(COMPACT_AUTO_RETURN_MS, 5000);
  // Playing media returns all inactive compact views to "home" (media) except active running timer.
  assert.equal(resolveCompactAutoReturnTarget("idle", false, true, true), "home");
  assert.equal(resolveCompactAutoReturnTarget("calendar", false, true, true), "home");
  assert.equal(resolveCompactAutoReturnTarget("capture", false, true, true), "home");
  assert.equal(resolveCompactAutoReturnTarget("focus", false, true, true), "home");
  assert.equal(resolveCompactAutoReturnTarget("focus", true, true, true), null);
  assert.equal(resolveCompactAutoReturnTarget("home", false, true, true), null);

  // When paused (session exists, not playing), other pages return to default inactive "idle" notch.
  assert.equal(resolveCompactAutoReturnTarget("calendar", false, true, false), "idle");
  assert.equal(resolveCompactAutoReturnTarget("capture", false, true, false), "idle");
  assert.equal(resolveCompactAutoReturnTarget("focus", false, true, false), "idle");
  assert.equal(resolveCompactAutoReturnTarget("idle", false, true, false), null);

  // When no media session exists, other pages return to "home" (default dashboard notch).
  assert.equal(resolveCompactAutoReturnTarget("calendar", false, false, false), "home");
  assert.equal(resolveCompactAutoReturnTarget("capture", false, false, false), "home");
  assert.equal(resolveCompactAutoReturnTarget("focus", false, false, false), "home");
  assert.equal(resolveCompactAutoReturnTarget("focus", true, false, false), null);
  assert.equal(resolveCompactAutoReturnTarget("home", false, false, false), null);
});

test("formatCompactDate outputs compact readable date containing day number", () => {
  const sample = new Date(2026, 11, 2);
  const label = formatCompactDate(sample);
  assert(label.length > 0 && label.length <= 16, `unexpected compact date length: ${label}`);
  assert(label.includes("2"), `expected day number in compact date, got ${label}`);
});

test("swipe pointer capture allows normal jitter on control buttons without blocking drags", () => {
  assert.equal(shouldCaptureSwipe(18, 2, true), false);
  assert.equal(shouldCaptureSwipe(18, 2, false), true);
  assert.equal(shouldCaptureSwipe(33, 2, true), true);
  assert.equal(isHorizontalSwipeCommit(55, 2), true);
  assert.equal(isHorizontalSwipeCommit(25, 2), false);
});

test("resolveOptimisticPlaying confirms a pause and protects resume through transient status reports", () => {
  const pending = { target: false, expiresAt: 2000 };
  assert.deepEqual(resolveOptimisticPlaying(true, pending, 1500), {
    isPlaying: false,
    nextOptimistic: pending,
  });
  assert.deepEqual(resolveOptimisticPlaying(false, pending, 1120), {
    isPlaying: false,
    nextOptimistic: null,
  });
  assert.deepEqual(resolveOptimisticPlaying(true, pending, 2001), {
    isPlaying: true,
    nextOptimistic: null,
  });
  const resume = { target: true, expiresAt: 3000 };
  for (const reportedStatus of [true, false, undefined]) {
    assert.deepEqual(resolveOptimisticPlaying(reportedStatus, resume, 2800), {
      isPlaying: true,
      nextOptimistic: resume,
    });
  }
  assert.deepEqual(resolveOptimisticPlaying(false, resume, 3000), {
    isPlaying: false,
    nextOptimistic: null,
  });
});
