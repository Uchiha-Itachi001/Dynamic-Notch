import { useEffect, useRef, useState, type RefObject } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { tauriBridge, type DesktopPoint, type PipAttentionSample } from "../services/tauriBridge";
import { computePipGaze, createAttentionTracker, INITIAL_ATTENTION } from "./attention";

export function usePipAttention(face: RefObject<HTMLSpanElement | null>) {
  const attention = useRef(INITIAL_ATTENTION);
  const [sleeping, setSleeping] = useState(false);

  useEffect(() => {
    const now = () => performance.now();
    const track = createAttentionTracker(now());
    const native = isTauri();
    let mounted = true;
    let sampling = false;
    let timer = 0;
    let fallback: PipAttentionSample | null = null;
    let cachedCenter: DesktopPoint | null = null;
    let boxDirty = true;
    let lastSource = "";
    let sampleCount = 0;
    const cachedVars: Record<string, string> = {};

    const syncCssVar = (el: HTMLElement, name: string, value: string) => {
      if (cachedVars[name] === value) return;
      el.style.setProperty(name, value);
      cachedVars[name] = value;
    };

    const markDirty = () => {
      boxDirty = true;
    };

    const rememberPointer = (event: PointerEvent) => {
      const scale = window.devicePixelRatio || 1;
      fallback = { pointer: { x: event.clientX * scale, y: event.clientY * scale }, caret: null, origin: { x: 0, y: 0 } };
    };

    const element = face.current;
    const resizeObserver = element && typeof ResizeObserver !== "undefined"
      ? new ResizeObserver(markDirty)
      : null;
    if (element && resizeObserver) resizeObserver.observe(element);
    window.addEventListener("resize", markDirty, { passive: true });
    if (!native) window.addEventListener("pointermove", rememberPointer, { passive: true });

    const sample = async () => {
      timer = 0;
      if (sampling || document.hidden) return;
      sampling = true;
      let reading = fallback;
      if (native) {
        try {
          const current = attention.current;
          reading = (await tauriBridge.getPipAttention(!current.sleeping && current.pointerActivity < 0.85)) ?? fallback;
        } catch {
          // Local pointer input still works in browser previews.
        }
      }
      sampling = false;
      if (!mounted || document.hidden) return;
      const sampleNow = now();
      const next = track(sampleNow, reading);
      const previous = attention.current;
      attention.current = next;
      if (previous.sleeping !== next.sleeping) setSleeping(next.sleeping);

      const targetEl = face.current;
      if (targetEl) {
        if (next.sleeping) {
          // Skip layout reads while asleep; reset gaze once on entry.
          if (lastSource !== "none") {
            targetEl.dataset.gazeSource = "none";
            lastSource = "none";
          }
          syncCssVar(targetEl, "--pip-gaze-x", "0.00px");
          syncCssVar(targetEl, "--pip-gaze-y", "0.00px");
          syncCssVar(targetEl, "--pip-gaze-tilt", "0.00deg");
        } else {
          if (boxDirty || !cachedCenter || (!resizeObserver && sampleCount % 20 === 0)) {
            const box = targetEl.getBoundingClientRect();
            cachedCenter = { x: box.left + box.width / 2, y: box.top + box.height / 2 };
            boxDirty = false;
          }
          sampleCount += 1;
          const gaze = computePipGaze(sampleNow, next, cachedCenter, window.devicePixelRatio || 1);
          syncCssVar(targetEl, "--pip-gaze-x", `${gaze.x.toFixed(2)}px`);
          syncCssVar(targetEl, "--pip-gaze-y", `${gaze.y.toFixed(2)}px`);
          syncCssVar(targetEl, "--pip-gaze-tilt", `${gaze.tiltDeg.toFixed(2)}deg`);
          if (next.source !== lastSource) {
            targetEl.dataset.gazeSource = next.source;
            lastSource = next.source;
          }
        }
      }
      timer = window.setTimeout(sample, next.sleeping ? 320 : 130);
    };

    const updateVisibility = () => {
      window.clearTimeout(timer);
      timer = 0;
      if (!document.hidden) {
        markDirty();
        void sample();
      }
    };
    document.addEventListener("visibilitychange", updateVisibility);
    void sample();
    return () => {
      mounted = false;
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", updateVisibility);
      resizeObserver?.disconnect();
      window.removeEventListener("resize", markDirty);
      if (!native) window.removeEventListener("pointermove", rememberPointer);
    };
  }, [face]);

  return { attention, sleeping };
}
