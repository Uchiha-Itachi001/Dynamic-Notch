import { RefObject, useEffect } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { tauriBridge } from "../services/tauriBridge";

// Update inherited CSS variables without rendering the whole island at 30 Hz.
// Each bar represents a frequency band of the current Windows output mix.
export function useAudioLevels(root: RefObject<HTMLDivElement | null>, playing: boolean) {
  useEffect(() => {
    const element = root.current;
    if (!element) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    let staleTimer: number | undefined;
    const levels = [0, 0, 0, 0, 0, 0];
    const paint = () => levels.forEach((level, index) => {
      element.style.setProperty(`--audio-bar-${index}`, String(0.2 + level * 0.8));
    });
    const reset = () => { levels.fill(0); paint(); };
    if (!isTauri()) return;
    if (!playing) {
      void invoke("set_equalizer_active", { active: false }).catch(console.error);
      return;
    }
    reset();

    void tauriBridge.onAudioOutputBands((sample) => {
      if (disposed) return;
      for (let i = 0; i < levels.length; i++) {
        levels[i] = Number.isFinite(sample[i]) ? Math.min(1, Math.max(0, sample[i])) : 0;
      }
      paint();
      window.clearTimeout(staleTimer);
      staleTimer = window.setTimeout(reset, 220);
    }).then((stop) => {
      if (disposed) stop();
      else {
        unlisten = stop;
        void invoke("set_equalizer_active", { active: true }).catch(console.error);
      }
    }).catch(() => { if (!disposed) reset(); });

    return () => {
      disposed = true;
      unlisten?.();
      void invoke("set_equalizer_active", { active: false }).catch(console.error);
      window.clearTimeout(staleTimer);
      reset();
    };
  }, [root, playing]);
}
