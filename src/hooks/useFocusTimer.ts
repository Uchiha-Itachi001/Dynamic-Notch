import { useEffect, useState } from "react";

const STORAGE_KEY = "notch_focus_timer_v1";
export const FOCUS_PRESETS = [5, 15, 25, 50] as const;
type Minutes = typeof FOCUS_PRESETS[number];

type Session =
  | { phase: "idle"; minutes: Minutes }
  | { phase: "running"; minutes: Minutes; endAt: number }
  | { phase: "paused"; minutes: Minutes; remainingMs: number }
  | { phase: "complete"; minutes: Minutes; finishedAt: number };

function readSession(): Session {
  try {
    const value = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "null");
    const minutes = FOCUS_PRESETS.find((preset) => preset === value?.minutes);
    if (minutes !== undefined) {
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
        return { phase: "complete", minutes, finishedAt: value.finishedAt };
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
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(session)); } catch {}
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
    const left = session.finishedAt + 5_000 - Date.now();
    setShowCompletion(left > 0);
    if (left > 0) {
      const timer = window.setTimeout(() => setShowCompletion(false), left);
      return () => window.clearTimeout(timer);
    }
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
    select: (minutes: Minutes) => setSession({ phase: "idle", minutes }),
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
