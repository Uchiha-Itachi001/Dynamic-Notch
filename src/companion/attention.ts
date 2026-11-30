import type { DesktopPoint, PipAttentionSample } from "../services/tauriBridge";

export const PIP_SLEEP_AFTER_MS = 60_000;

export interface PipAttention {
  sleeping: boolean;
  pointerActivity: number;
  caretActivity: number;
  idle: number;
  source: "mouse" | "caret" | "none";
  target: DesktopPoint | null;
  origin: DesktopPoint;
}

export const INITIAL_ATTENTION: PipAttention = {
  sleeping: false, pointerActivity: 0, caretActivity: 0, idle: 0,
  source: "none", target: null, origin: { x: 0, y: 0 },
};

function changed(next: DesktopPoint, previous: DesktopPoint | null) {
  return !previous || Math.abs(next.x - previous.x) > 0.5 || Math.abs(next.y - previous.y) > 0.5;
}

export function createAttentionTracker(startedAt: number) {
  let pointer: DesktopPoint | null = null;
  let caret: DesktopPoint | null = null;
  let origin = INITIAL_ATTENTION.origin;
  let pointerAt = startedAt;
  let caretAt = -Infinity;

  return (now: number, sample: PipAttentionSample | null): PipAttention => {
    if (sample) {
      if (typeof sample.pointerIdleMs === "number" && Number.isFinite(sample.pointerIdleMs) && sample.pointerIdleMs >= 0) {
        pointerAt = now - sample.pointerIdleMs;
      } else if (changed(sample.pointer, pointer)) {
        pointerAt = now;
      }
      if (sample.caret && changed(sample.caret, caret) && now - pointerAt >= 250) caretAt = now;
      if (!sample.caret) caretAt = -Infinity;
      pointer = sample.pointer;
      caret = sample.caret;
      origin = sample.origin;
    }
    const mouseIdle = now - pointerAt;
    const sleeping = mouseIdle >= PIP_SLEEP_AFTER_MS;
    const watchingCaret = !sleeping && caret !== null && caretAt > pointerAt;
    return {
      sleeping,
      pointerActivity: clampDecay(mouseIdle, 1600),
      caretActivity: watchingCaret ? clampDecay(now - caretAt, 2700) : 0,
      idle: Math.min(1, Math.max(0, (now - Math.max(pointerAt, caretAt)) / PIP_SLEEP_AFTER_MS)),
      source: sleeping ? "none" : watchingCaret ? "caret" : pointer ? "mouse" : "none",
      target: sleeping ? null : watchingCaret ? caret : pointer,
      origin,
    };
  };
}

function clampDecay(elapsed: number, time: number) {
  return Math.exp(-Math.max(0, elapsed) / time);
}
