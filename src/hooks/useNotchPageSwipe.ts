import { useRef, type PointerEvent, type WheelEvent } from "react";

const REGION = "[data-notch-surface]";
const DRAG_CONTROLS = "input, select, [contenteditable], .notch-scrubber-track";
const THRESHOLD = 40;

export function useNotchPageSwipe(enabled: boolean, changePage: (direction: -1 | 1) => void) {
  const start = useRef<{ id: number; x: number; y: number } | null>(null);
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
      start.current = { id: event.pointerId, x: event.clientX, y: event.clientY };
    },
    move: (event: PointerEvent<HTMLDivElement>) => {
      const point = start.current;
      if (!point || point.id !== event.pointerId) return;
      const dx = Math.abs(event.clientX - point.x);
      const dy = Math.abs(event.clientY - point.y);
      if (dy > 16 && dy > dx) start.current = null;
      else if (dx > 12 && dx > dy * 1.2) {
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
      const dy = Math.abs(event.clientY - point.y);
      if (Math.abs(dx) >= THRESHOLD && Math.abs(dx) > dy * 1.2) {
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
