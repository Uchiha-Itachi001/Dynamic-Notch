import { notchStorage } from "../services/notchStorage.ts";
import { useEffect, useState } from "react";

const STORAGE_KEY = "notch_focus_timer_v1";
export const FOCUS_PRESETS = [5, 15, 25, 50] as const;
export const MIN_FOCUS_MINUTES = 1;
export const MAX_FOCUS_MINUTES = 180;
export const FOCUS_COMPLETE_DURATION_MS = 5_000;

export function getCompletionRemainingMs(finishedAt: number, now = Date.now()): number {
  return Math.max(0, finishedAt + FOCUS_COMPLETE_DURATION_MS - now);
}

export function normalizeFocusMinutes(value: unknown): number | null {
  const num = typeof value === "number" ? value : typeof value === "string" && value.trim() !== "" ? Number(value) : Number.NaN;
  if (!Number.isFinite(num) || num < MIN_FOCUS_MINUTES) return null;
  return Math.min(MAX_FOCUS_MINUTES, Math.round(num));
}

export type FocusPhase = "idle" | "running" | "paused" | "complete";

export function formatFocusRulerLabel(tick: number): string {
  // Show cyclic 120-min wrap labels to the left of 0 so idle dials keep symmetrical markings.
  if (tick < 0) {
    const wrapped = ((tick % 125) + 125) % 125;
    return String(wrapped);
  }
  const totalSec = Math.round(tick * 60);
  if (totalSec % 60 === 0) return String(totalSec / 60);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${mins}:${String(secs).padStart(2, "0")}`;
}

export function resolveFocusRulerMinute(startMinute: number, deltaPx: number, stepPx = 8): number {
  const safeStep = stepPx > 0 ? stepPx : 8;
  const candidate = Math.round(startMinute - deltaPx / safeStep);
  return Math.min(MAX_FOCUS_MINUTES, Math.max(MIN_FOCUS_MINUTES, candidate));
}

export type FocusRulerScale = {
  minMinute: number;
  maxMinute: number;
  minutePx: number;
  subdivisions: number;
  labelSeconds: number;
};

export function resolveFocusRulerScale(totalMinutes: number, active: boolean): FocusRulerScale {
  if (!active) {
    return { minMinute: -20, maxMinute: MAX_FOCUS_MINUTES, minutePx: 8, subdivisions: 1, labelSeconds: 300 };
  }
  const maxMinute = Math.min(MAX_FOCUS_MINUTES, Math.max(MIN_FOCUS_MINUTES, Math.round(totalMinutes)));
  // Zoom to 1-second ticks (6px/s) bounded strictly to [0..maxMinute] so ticks visibly advance each second.
  return { minMinute: 0, maxMinute, minutePx: 360, subdivisions: 60, labelSeconds: 10 };
}

export function resolveDetachedFocusSlot(input: {
  phase: FocusPhase;
  hasExpandedCard: boolean;
  isCompactFocus: boolean;
  showingOSD: boolean;
  isPeekActive: boolean;
  showPrivacyPill: boolean;
  rightSlotOccupied: boolean;
}): { visible: boolean; side: "left" | "right" } {
  if (input.phase === "idle" || input.hasExpandedCard || input.isCompactFocus || input.showingOSD || input.isPeekActive) {
    return { visible: false, side: "left" };
  }
  if (!input.showPrivacyPill) return { visible: true, side: "left" };
  // Respect the Win32 3-region cap (main + left privacy + right secondary) before adding a detached pill.
  if (!input.rightSlotOccupied) return { visible: true, side: "right" };
  return { visible: false, side: "left" };
}

type Session = {
  minutes: number;
  pomodoro?: boolean;
  breakMinutes?: number;
  stats?: { day: string; minutes: number; sessions: number; rounds: number };
} & (
  | { phase: "idle" }
  | { phase: "running"; endAt: number }
  | { phase: "paused"; remainingMs: number }
  | { phase: "complete"; finishedAt: number }
);

function dailyStats(session: Session, time: number) {
  const day = new Date(time).toDateString();
  return session.stats?.day === day ? session.stats : { day, minutes: 0, sessions: 0, rounds: 0 };
}

function idle({ minutes, pomodoro, stats }: Session): Session {
  return { phase: "idle", minutes, pomodoro, stats };
}

// The deadline and its credit are saved together so a reload cannot double count.
export function advanceFocus(session: Session, now: number, live = false): Session {
  if (session.phase === "complete" && getCompletionRemainingMs(session.finishedAt, now) === 0) return idle(session);
  if (session.phase !== "running" || session.endAt > now) return session;
  const finishedAt = session.endAt;
  const next = idle(session);
  if (!session.breakMinutes) {
    const today = dailyStats(session, finishedAt);
    const rounds = today.rounds + Number(!!session.pomodoro);
    next.stats = { day: today.day, minutes: today.minutes + session.minutes, sessions: today.sessions + 1, rounds };
    if (session.pomodoro) {
      const breakMinutes = rounds % 4 === 0 ? 15 : 5;
      return advanceFocus({ ...next, phase: "running", breakMinutes, endAt: finishedAt + breakMinutes * 60_000 }, now, live);
    }
  }
  // A throttled WebView can wake after the five-second completion window.
  // Show the full preview on the first live tick, but don't replay it on startup.
  const previewStart = live ? now : finishedAt;
  return getCompletionRemainingMs(previewStart, now) > 0
    ? { ...next, phase: "complete", finishedAt: previewStart, breakMinutes: session.breakMinutes }
    : next;
}

function readSession(): Session {
  try {
    const data = JSON.parse(notchStorage.getItem(STORAGE_KEY) ?? "null");
    const minutes = normalizeFocusMinutes(data?.minutes);
    if (minutes !== null) {
      const now = Date.now();
      const base: Session = { phase: "idle", minutes, pomodoro: data.pomodoro === true || undefined };
      const stats = data.stats;
      if (typeof stats?.day === "string" && [stats.minutes, stats.sessions, stats.rounds].every(n => Number.isSafeInteger(n) && n >= 0)) {
        base.stats = stats;
      }
      const breakMinutes = base.pomodoro && [5, 15].includes(data.breakMinutes) ? data.breakMinutes : undefined;
      const duration = (breakMinutes ?? minutes) * 60_000;
      if (data.phase === "running" && Number.isFinite(data.endAt) && data.endAt <= now + duration) {
        return advanceFocus({ ...base, phase: "running", breakMinutes, endAt: data.endAt }, now);
      }
      if (data.phase === "paused" && Number.isFinite(data.remainingMs) && data.remainingMs > 0 && data.remainingMs <= duration) {
        return { ...base, phase: "paused", breakMinutes, remainingMs: data.remainingMs };
      }
      if (data.phase === "complete" && Number.isFinite(data.finishedAt) && data.finishedAt <= now) {
        return advanceFocus({ ...base, phase: "complete", breakMinutes, finishedAt: data.finishedAt }, now);
      }
      return base;
    }
  } catch { /* Fall back to the default duration. */ }
  return { phase: "idle", minutes: 25 };
}

export function useFocusTimer() {
  const [session, setSession] = useState<Session>(readSession);
  const [now, setNow] = useState(Date.now);
  const [dismissed, setDismissed] = useState(false);

  useEffect(() => {
    try { notchStorage.setItem(STORAGE_KEY, JSON.stringify(session)); } catch {}
    setDismissed(false);
    let timer = 0;
    function tick() {
      const time = Date.now();
      setNow(time);
      const next = advanceFocus(session, time, true);
      if (next !== session) {
        setSession(next);
        return;
      }
      const midnight = new Date(time).setHours(24, 0, 0, 0);
      const wait = session.phase === "running" ? ((session.endAt - time) % 1000 || 1000)
        : session.phase === "complete" ? getCompletionRemainingMs(session.finishedAt, time)
        : midnight - time;
      timer = window.setTimeout(tick, wait);
    }
    tick();
    return () => window.clearTimeout(timer);
  }, [session]);

  const duration = (session.breakMinutes ?? session.minutes) * 60_000;
  const remainingMs = session.phase === "running" ? Math.max(0, session.endAt - now)
    : session.phase === "paused" ? session.remainingMs
    : session.phase === "complete" ? 0 : duration;
  return {
    phase: session.phase,
    minutes: session.minutes,
    remaining: Math.ceil(remainingMs / 1000),
    progress: Math.min(1, remainingMs / duration),
    pomodoro: !!session.pomodoro,
    breakMinutes: session.breakMinutes,
    today: dailyStats(session, now),
    toggleMode: () => setSession(current => current.breakMinutes ? current : { ...current, pomodoro: !current.pomodoro }),
    showCompletion: session.phase === "complete" && !dismissed,
    dismissCompletion: () => setDismissed(true),
    select: (minutes: number) => {
      const valid = normalizeFocusMinutes(minutes);
      if (valid !== null) setSession(current => ({ ...idle(current), minutes: valid }));
    },
    toggle: () => {
      const time = Date.now();
      setNow(time);
      setSession((current) => {
        const base = idle(current);
        if (current.phase === "running") {
          return current.endAt <= time ? advanceFocus(current, time, true)
            : { ...base, phase: "paused", breakMinutes: current.breakMinutes, remainingMs: current.endAt - time };
        }
        const paused = current.phase === "paused";
        const timeToRun = paused ? current.remainingMs : current.minutes * 60_000;
        return { ...base, phase: "running", breakMinutes: paused ? current.breakMinutes : undefined, endAt: time + timeToRun };
      });
    },
    reset: () => setSession(idle),
  };
}

export type FocusTimerState = ReturnType<typeof useFocusTimer>;
