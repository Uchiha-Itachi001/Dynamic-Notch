import { RefObject, useEffect } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { tauriBridge } from "../services/tauriBridge";

// Update inherited CSS variables without rendering the whole island at 30 Hz.
// The five bars show a short history of real output peaks, not synthetic beats.
export function useAudioLevels(root: RefObject<HTMLDivElement | null>, playing: boolean) {
  useEffect(() => {
    const element = root.current;
    if (!element) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    let staleTimer: number | undefined;
    const history = [0, 0, 0, 0, 0];
    const paint = () => history.forEach((level, index) => {
      element.style.setProperty(`--audio-bar-${index}`, String(0.18 + level * 0.82));
    });
    const reset = () => { history.fill(0); paint(); };
    reset();
    if (!playing || !isTauri()) return;

    void tauriBridge.onAudioOutputLevel((sample) => {
      if (disposed) return;
      const peak = Number.isFinite(sample) ? Math.min(1, Math.max(0, sample)) : 0;
      // A small noise floor avoids twitching on digital silence. Square-root
      // compression keeps quieter passages visible without inventing motion.
      const level = peak < 0.002 ? 0 : Math.sqrt(peak);
      history.shift();
      history.push(level);
      paint();
      window.clearTimeout(staleTimer);
      staleTimer = window.setTimeout(reset, 220);
    }).then((stop) => {
      if (disposed) stop();
      else unlisten = stop;
    }).catch(() => { if (!disposed) reset(); });

    return () => {
      disposed = true;
      unlisten?.();
      window.clearTimeout(staleTimer);
      reset();
    };
  }, [root, playing]);
}
