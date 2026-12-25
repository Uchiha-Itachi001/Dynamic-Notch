import { useRef, type PointerEvent, type WheelEvent } from "react";

const REGION = "[data-notch-surface]";
const DRAG_CONTROLS = "input, select, [draggable=true], [contenteditable], .notch-scrubber-track, .notch-focus-ruler, .notch-bottom-dock";
const THRESHOLD = 40;

export type CompactSwipePage = "home" | "idle" | "calendar" | "focus" | "capture" | "clipboard" | "files";
export type ExpandedSwipeCard = "media" | "settings" | "calendar" | "bluetooth" | "privacy" | "focus" | "capture" | "clipboard" | "files";

const EXPANDED_MEDIA_SWIPE_PAGES: readonly ("media" | "settings" | "calendar" | "focus" | "capture" | "clipboard" | "files")[] = [
  "media",
  "settings",
  "calendar",
  "focus",
  "capture",
  "clipboard",
  "files",
];
const EXPANDED_DEFAULT_SWIPE_PAGES: readonly ("home" | "calendar" | "focus" | "capture" | "clipboard" | "files")[] = [
  "home",
  "calendar",
  "focus",
  "capture",
  "clipboard",
  "files",
];
const COMPACT_MEDIA_SWIPE_PAGES: readonly CompactSwipePage[] = [
  "home",
  "idle",
  "calendar",
  "focus",
  "capture",
  "clipboard",
  "files",
];
const COMPACT_DEFAULT_SWIPE_PAGES: readonly CompactSwipePage[] = [
  "home",
  "calendar",
  "focus",
  "capture",
  "clipboard",
  "files",
];

export function stepExpandedSwipePage(
  current: ExpandedSwipeCard,
  direction: -1 | 1,
  hasMediaSession: boolean,
): "home" | "media" | "settings" | "calendar" | "focus" | "capture" | "clipboard" | "files" {
  if (hasMediaSession) {
    const rawIdx = EXPANDED_MEDIA_SWIPE_PAGES.indexOf(
      current as (typeof EXPANDED_MEDIA_SWIPE_PAGES)[number],
    );
    const idx = rawIdx >= 0 ? rawIdx : 0;
    const nextIdx = (idx + direction + EXPANDED_MEDIA_SWIPE_PAGES.length) % EXPANDED_MEDIA_SWIPE_PAGES.length;
    return EXPANDED_MEDIA_SWIPE_PAGES[nextIdx];
  }
  const slot: "home" | "calendar" | "focus" | "capture" | "clipboard" | "files" =
    current === "calendar" || current === "focus" || current === "capture" || current === "clipboard" || current === "files" ? current : "home";
  const idx = EXPANDED_DEFAULT_SWIPE_PAGES.indexOf(slot);
  const nextIdx = (idx + direction + EXPANDED_DEFAULT_SWIPE_PAGES.length) % EXPANDED_DEFAULT_SWIPE_PAGES.length;
  return EXPANDED_DEFAULT_SWIPE_PAGES[nextIdx];
}

export function stepCompactSwipePage(
  current: CompactSwipePage,
  direction: -1 | 1,
  hasMediaSession: boolean,
): CompactSwipePage {
  const pages = hasMediaSession ? COMPACT_MEDIA_SWIPE_PAGES : COMPACT_DEFAULT_SWIPE_PAGES;
  const idx = Math.max(0, pages.indexOf(current));
  return pages[(idx + direction + pages.length) % pages.length];
}

export const COMPACT_AUTO_RETURN_MS = 5000;

export function resolveCompactAutoReturnTarget(
  page: CompactSwipePage,
  focusRunning: boolean,
  hasMediaSession: boolean,
  isPlaying: boolean,
): CompactSwipePage | null {
  if (hasMediaSession && isPlaying) {
    if (page === "home") return null;
    if (page === "focus" && focusRunning) return null;
    return "home";
  }
  if (page === "home" || page === "idle") return null;
  if (page === "focus" && focusRunning) return null;
  return hasMediaSession ? "idle" : "home";
}

export function shouldAutoReturnCompactPage(
  page: CompactSwipePage,
  focusRunning: boolean,
  hasMediaSession: boolean,
  isPlaying: boolean,
): boolean {
  return resolveCompactAutoReturnTarget(page, focusRunning, hasMediaSession, isPlaying) !== null;
}

const BUTTON_CAPTURE_THRESHOLD = 28;

export function shouldCaptureSwipe(dx: number, dy: number, onControl: boolean): boolean {
  const minDx = onControl ? BUTTON_CAPTURE_THRESHOLD : 12;
  return Math.abs(dx) > minDx && Math.abs(dx) > Math.abs(dy) * 1.2;
}

export function isHorizontalSwipeCommit(dx: number, dy: number): boolean {
  return Math.abs(dx) >= THRESHOLD && Math.abs(dx) > Math.abs(dy) * 1.2;
}

export function useNotchPageSwipe(enabled: boolean, changePage: (direction: -1 | 1) => void) {
  const start = useRef<{ id: number; x: number; y: number; onControl: boolean } | null>(null);
  const wheel = useRef({ distance: 0, lastAt: -Infinity, magnitude: 0, changedAt: -Infinity });
  const suppressClick = useRef(false);

  return {
    down: (event: PointerEvent<HTMLDivElement>) => {
      if (!event.isPrimary) return;
      start.current = null;
      suppressClick.current = false;
      if (!enabled || event.button !== 0 || !(event.target instanceof Element)
        || !event.target.closest(REGION) || event.target.closest(DRAG_CONTROLS)
        || (event.pointerType === "mouse" && event.target.closest("textarea") === document.activeElement)) return;
      start.current = {
        id: event.pointerId,
        x: event.clientX,
        y: event.clientY,
        onControl: Boolean(event.target.closest("button, a")),
      };
    },
    move: (event: PointerEvent<HTMLDivElement>) => {
      const point = start.current;
      if (!point || point.id !== event.pointerId) return;
      const dx = event.clientX - point.x;
      const dy = event.clientY - point.y;
      if (Math.abs(dy) > 16 && Math.abs(dy) > Math.abs(dx)) start.current = null;
      else if (shouldCaptureSwipe(dx, dy, point.onControl)) {
        suppressClick.current = true;
        if (!event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.setPointerCapture(event.pointerId);
        event.preventDefault();
      }
    },
    up: (event: PointerEvent<HTMLDivElement>) => {
      const point = start.current;
      if (!point || point.id !== event.pointerId || !enabled) return;
      start.current = null;
      const dx = event.clientX - point.x;
      const dy = event.clientY - point.y;
      if (isHorizontalSwipeCommit(dx, dy)) {
        suppressClick.current = true;
        changePage(dx < 0 ? 1 : -1);
      }
    },
    cancel: () => { start.current = null; },
    suppressClick: () => {
      const suppressed = suppressClick.current;
      suppressClick.current = false;
      return suppressed;
    },
    scroll: (event: WheelEvent) => {
      if (event.deltaX === 0 || Math.abs(event.deltaX) <= Math.abs(event.deltaY)) return false;
      if (!enabled || event.ctrlKey) return true;
      const at = performance.now();
      const current = wheel.current;
      const delta = event.deltaX * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? 160 : 1);
      const magnitude = Math.abs(delta);
      // Trackpad momentum decays. A pause, reversal, or fresh acceleration
      // gives the next swipe its own threshold even before the slide settles.
      if (at - current.lastAt > 85 || Math.sign(delta) !== Math.sign(current.distance)
        || (magnitude >= 22 && magnitude >= current.magnitude * 2 && at - current.changedAt > 75)) {
        current.distance = 0;
        current.changedAt = -Infinity;
      }
      current.lastAt = at;
      current.magnitude = magnitude;
      if (current.changedAt !== -Infinity) return true;
      current.distance += delta;
      if (Math.abs(current.distance) >= THRESHOLD) {
        current.changedAt = at;
        changePage(current.distance > 0 ? 1 : -1);
      }
      return true;
    },
  };
}
