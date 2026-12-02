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

type Session =
  | { phase: "idle"; minutes: number }
  | { phase: "running"; minutes: number; endAt: number }
  | { phase: "paused"; minutes: number; remainingMs: number }
  | { phase: "complete"; minutes: number; finishedAt: number };

function readSession(): Session {
  try {
    const value = JSON.parse(notchStorage.getItem(STORAGE_KEY) ?? "null");
    const minutes = normalizeFocusMinutes(value?.minutes);
    if (minutes !== null) {
      if (value.phase === "running" && Number.isFinite(value.endAt)) {
        const left = value.endAt - Date.now();
        if (left <= 0) return { phase: "complete", minutes, finishedAt: value.endAt };
        return left <= minutes * 60_000 ? { phase: "running", minutes, endAt: value.endAt } : { phase: "idle", minutes };
      }
      if (value.phase === "paused" && Number.isFinite(value.remainingMs)
        && value.remainingMs > 0 && value.remainingMs <= minutes * 60_000) {
        return { phase: "paused", minutes, remainingMs: value.remainingMs };
      }
      if (value.phase === "complete" && Number.isFinite(value.finishedAt) && value.finishedAt <= Date.now()) {
        return getCompletionRemainingMs(value.finishedAt) > 0
          ? { phase: "complete", minutes, finishedAt: value.finishedAt }
          : { phase: "idle", minutes };
      }
      return { phase: "idle", minutes };
    }
  } catch {
    // The timer can still run for this app session if storage is unavailable.
  }
  return { phase: "idle", minutes: 25 };
}

export function useFocusTimer() {
  const [session, setSession] = useState<Session>(readSession);
  const [now, setNow] = useState(Date.now);
  const [showCompletion, setShowCompletion] = useState(false);

  useEffect(() => {
    try { notchStorage.setItem(STORAGE_KEY, JSON.stringify(session)); } catch {}
  }, [session]);

  useEffect(() => {
    if (session.phase !== "running") return;
    let timer = 0;
    const update = () => {
      const currentTime = Date.now();
      setNow(currentTime);
      const left = session.endAt - currentTime;
      if (left <= 0) {
        setSession({ phase: "complete", minutes: session.minutes, finishedAt: currentTime });
      } else {
        timer = window.setTimeout(update, left % 1000 || 1000);
      }
    };
    update();
    return () => window.clearTimeout(timer);
  }, [session]);

  useEffect(() => {
    if (session.phase !== "complete") {
      setShowCompletion(false);
      return;
    }
    const left = getCompletionRemainingMs(session.finishedAt);
    const resetCompleted = () => {
      setShowCompletion(false);
      setSession((current) => current.phase === "complete" ? { phase: "idle", minutes: current.minutes } : current);
    };
    if (left <= 0) {
      resetCompleted();
      return;
    }
    setShowCompletion(true);
    const timer = window.setTimeout(resetCompleted, left);
    return () => window.clearTimeout(timer);
  }, [session]);

  const remainingMs = session.phase === "running" ? Math.max(0, session.endAt - now)
    : session.phase === "paused" ? session.remainingMs
    : session.phase === "complete" ? 0 : session.minutes * 60_000;
  const seconds = Math.ceil(remainingMs / 1000);

  return {
    phase: session.phase,
    minutes: session.minutes,
    remaining: seconds,
    progress: Math.min(1, remainingMs / (session.minutes * 60_000)),
    showCompletion,
    dismissCompletion: () => setShowCompletion(false),
    select: (minutes: number) => {
      const valid = normalizeFocusMinutes(minutes);
      if (valid !== null) setSession({ phase: "idle", minutes: valid });
    },
    toggle: () => {
      const time = Date.now();
      setNow(time);
      setSession((current) => {
        if (current.phase === "running") {
          const left = current.endAt - time;
          return left > 0 ? { phase: "paused", minutes: current.minutes, remainingMs: left }
            : { phase: "complete", minutes: current.minutes, finishedAt: time };
        }
        const timeToRun = current.phase === "paused" ? current.remainingMs : current.minutes * 60_000;
        return { phase: "running", minutes: current.minutes, endAt: time + timeToRun };
      });
    },
    reset: () => setSession((current) => ({ phase: "idle", minutes: current.minutes })),
  };
}

export type FocusTimerState = ReturnType<typeof useFocusTimer>;
