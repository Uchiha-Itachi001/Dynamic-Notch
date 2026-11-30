import type { PipAttention } from "./attention";

const GESTURES = {
  observe: { motion: [0, 0], pause: [1600, 6600] },
  blink: { motion: [150, 260], pause: [1400, 5200] },
  glance: { motion: [740, 1800], pause: [2000, 6800] },
  perk: { motion: [450, 860], pause: [2100, 5300] },
  wink: { motion: [260, 520], pause: [2400, 7200] },
  hop: { motion: [380, 720], pause: [2600, 8200] },
  shake: { motion: [490, 760], pause: [2900, 7500] },
} as const;

type Action = keyof typeof GESTURES;
type Choice = readonly [action: Action, weight: number];

const WATCH_TYPING: readonly Choice[] = [["observe", 8], ["blink", 2]];
const WATCH_MOUSE: readonly Choice[] = [["observe", 5], ["blink", 3], ["perk", 1]];
const NEARBY: readonly Choice[] = [["observe", 2], ["blink", 3], ["perk", 2], ["glance", 1], ["wink", 2], ["hop", 1]];
const QUIET: readonly Choice[] = [["observe", 2], ["blink", 3], ["glance", 4], ["perk", 1], ["wink", 1], ["hop", 1]];
const STILL: readonly Choice[] = [["observe", 5], ["blink", 4], ["glance", 2], ["shake", 2]];
const SHAKE_COOLDOWN_MS = 17_000;

export interface PipBeat {
  action: Action;
  direction: -1 | 1;
  reach: number;
  motionMs: number;
  waitMs: number;
  waking: boolean;
  sequence: number;
}

export const INITIAL_BEAT: PipBeat = {
  action: "observe", direction: 1, reach: 0, motionMs: 0,
  waitMs: 0, waking: false, sequence: 0,
};

function availableGestures(hovered: boolean, attention: PipAttention): readonly Choice[] {
  if (attention.source === "caret" && attention.caretActivity > 0.25) return WATCH_TYPING;
  if (attention.pointerActivity > 0.45) return WATCH_MOUSE;
  if (hovered) return NEARBY;
  return attention.idle >= 0.32 ? STILL : QUIET;
}

export function createPipBehavior(random = Math.random) {
  let lastShake = -Infinity;
  let recent: Action[] = [];
  let sequence = 0;
  const range = ([min, max]: readonly [number, number]) => Math.round(min + random() * (max - min));

  function pick(now: number, hovered: boolean, attention: PipAttention): Action {
    const choices = availableGestures(hovered, attention)
      .filter(([action]) => action === "observe" || (action !== recent[0]
        && (action !== "shake" || now - lastShake >= SHAKE_COOLDOWN_MS)))
      .map(([action, weight]) => [action, action !== "observe" && recent.includes(action) ? weight / 3 : weight] as const);
    let ticket = random() * choices.reduce((sum, [, weight]) => sum + weight, 0);
    for (const [action, weight] of choices) {
      ticket -= weight;
      if (ticket < 0) return action;
    }
    return "observe";
  }

  return (now: number, hovered: boolean, attention: PipAttention, waking: boolean): PipBeat => {
    const action = waking ? "perk" : pick(now, hovered, attention);
    recent = [action, ...recent].slice(0, 3);
    if (action === "shake" || waking) lastShake = now;

    const gesture = GESTURES[action];
    const motionMs = waking ? range([560, 750]) : range(gesture.motion);
    return {
      action,
      direction: random() < 0.5 ? -1 : 1,
      reach: range([5, 10]),
      motionMs,
      waitMs: motionMs + range(gesture.pause),
      waking,
      sequence: ++sequence,
    };
  };
}
