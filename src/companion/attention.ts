import type { DesktopPoint, PipAttentionSample } from "../services/tauriBridge";

export const PIP_SLEEP_AFTER_MS = 60_000;

export interface PipAttention {
  sleeping: boolean;
  pointerActivity: number;
  caretActivity: number;
  idle: number;
  drowsiness: number;
  gazeJump: number;
  petting: number;
  source: "mouse" | "caret" | "none";
  target: DesktopPoint | null;
  origin: DesktopPoint;
}

export const INITIAL_ATTENTION: PipAttention = {
  sleeping: false, pointerActivity: 0, caretActivity: 0, idle: 0,
  drowsiness: 0, gazeJump: 0, petting: 0,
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
  let lastTarget: DesktopPoint | null = null;
  let lastSampleAt = startedAt;
  let lastMoveDir = 0;
  let jumpEnergy = 0;
  let pettingEnergy = 0;

  return (now: number, sample: PipAttentionSample | null): PipAttention => {
    const dt = Math.max(0, now - lastSampleAt);
    lastSampleAt = now;
    jumpEnergy *= Math.exp(-dt / 650);
    pettingEnergy *= Math.exp(-dt / 2200);

    if (sample) {
      if (typeof sample.pointerIdleMs === "number" && Number.isFinite(sample.pointerIdleMs) && sample.pointerIdleMs >= 0) {
        pointerAt = now - sample.pointerIdleMs;
      } else if (changed(sample.pointer, pointer)) {
        pointerAt = now;
      }
      if (sample.caret && changed(sample.caret, caret) && now - pointerAt >= 250) caretAt = now;
      if (!sample.caret) caretAt = -Infinity;

      // Detect gentle back-and-forth sweeps near the top bar as "petting".
      if (pointer) {
        const dx = sample.pointer.x - pointer.x;
        const dy = Math.abs(sample.pointer.y - pointer.y);
        const nearTop = sample.pointer.y - sample.origin.y <= 240;
        if (nearTop && dy <= 48 && Math.abs(dx) >= 4 && Math.abs(dx) <= 240) {
          const dir = Math.sign(dx);
          if (lastMoveDir !== 0 && dir !== lastMoveDir) {
            pettingEnergy = Math.min(1, pettingEnergy + 0.34);
          }
          lastMoveDir = dir;
        } else if (!nearTop) {
          lastMoveDir = 0;
        }
      }

      pointer = sample.pointer;
      caret = sample.caret;
      origin = sample.origin;
    }

    const mouseIdle = now - pointerAt;
    const sleeping = mouseIdle >= PIP_SLEEP_AFTER_MS;
    const watchingCaret = !sleeping && caret !== null && caretAt > pointerAt;
    const target = sleeping ? null : watchingCaret ? caret : pointer;

    if (target && lastTarget) {
      const dist = Math.hypot(target.x - lastTarget.x, target.y - lastTarget.y);
      if (dist > 140) {
        jumpEnergy = Math.min(1, Math.max(jumpEnergy, Math.min(1, dist / 650)));
      }
    }
    lastTarget = target;

    const idle = Math.min(1, Math.max(0, (now - Math.max(pointerAt, caretAt)) / PIP_SLEEP_AFTER_MS));
    const drowsiness = sleeping ? 1 : Math.min(1, Math.max(0, (idle - 0.5) / 0.5));

    return {
      sleeping,
      pointerActivity: clampDecay(mouseIdle, 1600),
      caretActivity: watchingCaret ? clampDecay(now - caretAt, 2700) : 0,
      idle,
      drowsiness,
      gazeJump: sleeping ? 0 : Number(jumpEnergy.toFixed(3)),
      petting: sleeping ? 0 : Number(pettingEnergy.toFixed(3)),
      source: sleeping ? "none" : watchingCaret ? "caret" : pointer ? "mouse" : "none",
      target,
      origin,
    };
  };
}

function clampDecay(elapsed: number, time: number) {
  return Math.exp(-Math.max(0, elapsed) / time);
}

export function computePipGaze(
  now: number,
  attention: PipAttention,
  center: DesktopPoint,
  scale: number,
) {
  if (attention.sleeping) {
    return { x: 0, y: 0, tiltDeg: 0 };
  }
  const safeScale = scale > 0 ? scale : 1;
  const dx = attention.target ? (attention.target.x - attention.origin.x) / safeScale - center.x : 0;
  const dy = attention.target ? (attention.target.y - attention.origin.y) / safeScale - center.y : 0;

  // Irrational frequencies prevent visible loop patterns during quiet daydreaming.
  const quietWeight = attention.source !== "caret"
    ? Math.max(0, 1 - attention.pointerActivity * 2.2) * Math.min(1, attention.idle * 2.4 + 0.25) * (1 - attention.drowsiness * 0.5)
    : 0;
  const driftX = quietWeight * (Math.sin(now * 0.00073) * 2.6 + Math.sin(now * 0.00119) * 1.5);
  const driftY = quietWeight * Math.sin(now * 0.00059) * 1.1;

  const x = Math.max(-23, Math.min(23, Math.tanh(dx / 265) * 23 + driftX));
  const y = Math.max(-3.5, Math.min(3.5, Math.tanh(dy / 260) * 3 + driftY));
  const tiltDeg = Math.tanh((dx + driftX * 14) / 360) * 3.2;

  return { x, y, tiltDeg };
}
