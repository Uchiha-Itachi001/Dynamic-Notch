import type { PipAttention } from "./attention";

export const PIP_UNPLUG_TIMING = { crossMs: 3000, blankMs: 2000, reopenMs: 520 } as const;
const UNPLUG_MOTION_MS = PIP_UNPLUG_TIMING.crossMs + PIP_UNPLUG_TIMING.blankMs + PIP_UNPLUG_TIMING.reopenMs;

const GESTURES = {
  observe: { motion: [0, 0], pause: [1100, 4800] },
  blink: { motion: [150, 260], pause: [1100, 4300] },
  double_blink: { motion: [380, 520], pause: [1500, 5000] },
  glance: { motion: [720, 1620], pause: [1400, 5100] },
  curious: { motion: [620, 1220], pause: [1700, 5000] },
  perk: { motion: [440, 820], pause: [1600, 4600] },
  wink: { motion: [280, 520], pause: [2000, 6000] },
  hop: { motion: [380, 700], pause: [2100, 6400] },
  happy: { motion: [640, 1040], pause: [1800, 5200] },
  squint: { motion: [760, 1420], pause: [1800, 5400] },
  nod: { motion: [420, 720], pause: [1500, 4600] },
  wide: { motion: [460, 820], pause: [1100, 3000] },
  unplugged: { motion: [UNPLUG_MOTION_MS, UNPLUG_MOTION_MS], pause: [140, 240] },
  shake: { motion: [490, 760], pause: [2800, 6800] },
} as const;

export type PipAction = keyof typeof GESTURES;
export type PipMood = "calm" | "curious" | "playful" | "drowsy" | "alert";

export interface PipContext {
  dragOver?: boolean;
  charging?: boolean;
  cpuHot?: boolean;
}

type Choice = readonly [action: PipAction, weight: number];

const WATCH_TYPING: readonly Choice[] = [["observe", 6], ["blink", 3], ["double_blink", 1], ["nod", 1], ["curious", 1]];
const WATCH_MOUSE: readonly Choice[] = [["observe", 4], ["blink", 3], ["curious", 2], ["perk", 1], ["nod", 1]];
const PLAYFUL: readonly Choice[] = [["happy", 4], ["curious", 2], ["wink", 2], ["hop", 2], ["nod", 2], ["perk", 2], ["blink", 2], ["observe", 1]];
const DROWSY: readonly Choice[] = [["squint", 4], ["blink", 4], ["observe", 3], ["nod", 2], ["glance", 1]];
const ALERT: readonly Choice[] = [["wide", 3], ["curious", 3], ["double_blink", 2], ["glance", 2], ["shake", 1], ["observe", 1]];
const QUIET: readonly Choice[] = [
  ["observe", 2], ["blink", 3], ["double_blink", 2], ["glance", 4],
  ["curious", 3], ["perk", 1], ["wink", 2], ["hop", 1], ["nod", 2],
];
const STILL: readonly Choice[] = [
  ["observe", 4], ["blink", 3], ["double_blink", 2], ["glance", 3],
  ["curious", 2], ["squint", 2], ["nod", 1], ["shake", 1],
];
const SHAKE_COOLDOWN_MS = 17_000;

export interface PipBeat {
  action: PipAction;
  mood: PipMood;
  direction: -1 | 1;
  reach: number;
  tiltDeg: number;
  motionMs: number;
  waitMs: number;
  waking: boolean;
  sequence: number;
}

export const INITIAL_BEAT: PipBeat = {
  action: "observe", mood: "calm", direction: 1, reach: 0, tiltDeg: 0,
  motionMs: 0, waitMs: 0, waking: false, sequence: 0,
};

function resolveMood(hovered: boolean, attention: PipAttention, waking: boolean, context?: PipContext): PipMood {
  if (waking || context?.dragOver || context?.cpuHot || attention.gazeJump > 0.65) return "alert";
  if (attention.drowsiness > 0.35) return "drowsy";
  if (attention.petting > 0.35 || hovered) return "playful";
  if (attention.source === "caret" || attention.pointerActivity > 0.35 || attention.gazeJump > 0.25) return "curious";
  return "calm";
}

function availableGestures(mood: PipMood, hovered: boolean, attention: PipAttention): readonly Choice[] {
  if (mood === "drowsy") return DROWSY;
  if (mood === "playful") return PLAYFUL;
  if (mood === "alert") return ALERT;
  if (attention.source === "caret" && attention.caretActivity > 0.25) return WATCH_TYPING;
  if (attention.pointerActivity > 0.45) return WATCH_MOUSE;
  if (hovered) return PLAYFUL;
  return attention.idle >= 0.32 ? STILL : QUIET;
}

export function createPipBehavior(random = Math.random) {
  let lastShake = -Infinity;
  let recent: PipAction[] = [];
  let sequence = 0;
  let hasSeenContext = false;
  let wasCharging = false;
  let wasDragOver = false;
  let pendingChain: { action: PipAction; direction?: -1 | 1 } | null = null;

  // Soft blended random keeps pause timing organic instead of uniform metronome steps.
  const organic = () => (random() + random()) * 0.5;
  const range = ([min, max]: readonly [number, number]) => Math.round(min + organic() * (max - min));

  function pick(now: number, mood: PipMood, hovered: boolean, attention: PipAttention): PipAction {
    const choices = availableGestures(mood, hovered, attention)
      .filter(([action]) => action === "observe" || (action !== recent[0]
        && (action !== "shake" || now - lastShake >= SHAKE_COOLDOWN_MS)))
      .map(([action, weight]) => {
        const repeatPenalty = action !== "observe" && recent.includes(action) ? 4 : 1;
        return [action, weight / repeatPenalty] as const;
      });
    let ticket = random() * choices.reduce((sum, [, weight]) => sum + weight, 0);
    for (const [action, weight] of choices) {
      ticket -= weight;
      if (ticket < 0) return action;
    }
    return "observe";
  }

  function queueFollowUp(action: PipAction, mood: PipMood, direction: -1 | 1) {
    if (action === "glance" && random() < 0.48) {
      pendingChain = { action: random() < 0.62 ? "curious" : "double_blink", direction };
    } else if (action === "wide" && random() < 0.55) {
      pendingChain = { action: "curious", direction };
    } else if (action === "perk" && mood === "playful" && random() < 0.45) {
      pendingChain = { action: "happy", direction };
    }
  }

  function pickTilt(action: PipAction, direction: -1 | 1): number {
    if (action === "curious") return direction * range([5, 9]);
    if (action === "glance") return direction * range([3, 6]);
    if (action === "happy" || action === "hop") return direction * range([2, 4]);
    return 0;
  }

  return (
    now: number,
    hovered: boolean,
    attention: PipAttention,
    waking: boolean,
    context?: PipContext,
  ): PipBeat => {
    const dragNow = Boolean(context?.dragOver);
    const chargeNow = Boolean(context?.charging);
    if (!hasSeenContext) {
      hasSeenContext = true;
      wasCharging = chargeNow;
    }
    const dragJustEntered = dragNow && !wasDragOver;
    const chargeJustPlugged = chargeNow && !wasCharging;
    const chargeJustUnplugged = !chargeNow && wasCharging;
    wasDragOver = dragNow;
    wasCharging = chargeNow;

    const mood = resolveMood(hovered, attention, waking, context);
    let action: PipAction;
    let direction: -1 | 1 = random() < 0.5 ? -1 : 1;

    if (waking) {
      action = "perk";
      pendingChain = attention.gazeJump > 0.35 ? { action: "curious", direction } : { action: "double_blink" };
    } else if (chargeJustPlugged) {
      action = "happy";
      pendingChain = { action: "nod", direction };
    } else if (chargeJustUnplugged) {
      action = "unplugged";
      pendingChain = null;
    } else if (dragJustEntered) {
      action = "wide";
      pendingChain = { action: "curious", direction };
    } else if (pendingChain && pendingChain.action !== recent[0]) {
      action = pendingChain.action;
      if (pendingChain.direction) direction = pendingChain.direction;
      pendingChain = null;
    } else {
      pendingChain = null;
      if (attention.gazeJump > 0.55 && recent[0] !== "double_blink" && random() < 0.6) {
        action = random() < 0.55 ? "double_blink" : "curious";
      } else {
        action = pick(now, mood, hovered, attention);
      }
      queueFollowUp(action, mood, direction);
    }

    recent = [action, ...recent].slice(0, 3);
    if (action === "shake" || waking) lastShake = now;

    const gesture = GESTURES[action];
    const paceScale = mood === "drowsy" ? 1 + attention.drowsiness * 0.35 : mood === "alert" ? 0.86 : 1;
    const baseMotion = waking ? range([560, 750]) : range(gesture.motion);
    const motionMs = action === "unplugged" ? UNPLUG_MOTION_MS : Math.round(baseMotion * paceScale);
    const pauseMs = Math.round(range(gesture.pause) * (dragNow ? 0.55 : paceScale));

    return {
      action,
      mood,
      direction,
      reach: range([5, 10]),
      tiltDeg: pickTilt(action, direction),
      motionMs,
      waitMs: motionMs + pauseMs,
      waking,
      sequence: ++sequence,
    };
  };
}
