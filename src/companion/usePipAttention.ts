import { useEffect, useRef, useState, type RefObject } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { tauriBridge, type PipAttentionSample } from "../services/tauriBridge";
import { createAttentionTracker, INITIAL_ATTENTION } from "./attention";

export function usePipAttention(face: RefObject<HTMLSpanElement | null>) {
  const attention = useRef(INITIAL_ATTENTION);
  const [sleeping, setSleeping] = useState(false);

  useEffect(() => {
    const now = () => performance.now();
    const track = createAttentionTracker(now());
    const native = isTauri();
    let mounted = true;
    let timer = 0;
    let fallback: PipAttentionSample | null = null;

    const rememberPointer = (event: PointerEvent) => {
      const scale = window.devicePixelRatio || 1;
      fallback = { pointer: { x: event.clientX * scale, y: event.clientY * scale }, caret: null, origin: { x: 0, y: 0 } };
    };

    const sample = async () => {
      let reading = fallback;
      if (native && !document.hidden) {
        try {
          const current = attention.current;
          reading = (await tauriBridge.getPipAttention(!current.sleeping && current.pointerActivity < 0.85)) ?? fallback;
        } catch {
          // Local pointer input still works in browser previews.
        }
      }
      if (!mounted) return;
      const next = track(now(), reading);
      const previous = attention.current;
      attention.current = next;
      if (previous.sleeping !== next.sleeping) setSleeping(next.sleeping);

      const element = face.current;
      if (element) {
        const box = element.getBoundingClientRect();
        const scale = window.devicePixelRatio || 1;
        const dx = next.target ? (next.target.x - next.origin.x) / scale - (box.left + box.width / 2) : 0;
        const dy = next.target ? (next.target.y - next.origin.y) / scale - (box.top + box.height / 2) : 0;
        element.style.setProperty("--pip-gaze-x", `${(Math.tanh(dx / 265) * 23).toFixed(2)}px`);
        element.style.setProperty("--pip-gaze-y", `${(Math.tanh(dy / 260) * 3).toFixed(2)}px`);
        element.dataset.gazeSource = next.source;
      }
      timer = window.setTimeout(sample, next.sleeping ? 170 : 105);
    };

    window.addEventListener("pointermove", rememberPointer, { passive: true });
    void sample();
    return () => {
      mounted = false;
      window.clearTimeout(timer);
      window.removeEventListener("pointermove", rememberPointer);
    };
  }, [face]);

  return { attention, sleeping };
}
