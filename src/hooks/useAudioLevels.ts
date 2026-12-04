import { RefObject, useEffect } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { tauriBridge } from "../services/tauriBridge";

// Keep these frequent style updates inside the meter's six-bar subtree.
// Each bar represents a frequency band of the current Windows output mix.
export function useAudioLevels(meter: RefObject<HTMLDivElement | null>, playing: boolean) {
  useEffect(() => {
    const element = meter.current;
    if (!isTauri() || !playing || !element) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    let staleTimer: number | undefined;
    const levels = [0, 0, 0, 0, 0, 0];
    const paintBand = (index: number, level: number) => {
      if (levels[index] === level) return;
      levels[index] = level;
      const property = `--audio-bar-${index}`;
      if (level === 0) element.style.removeProperty(property);
      else element.style.setProperty(property, String(0.2 + level * 0.8));
    };
    const reset = () => levels.forEach((_, index) => paintBand(index, 0));

    void tauriBridge.onAudioOutputBands((sample) => {
      if (disposed) return;
      for (let i = 0; i < levels.length; i++) {
        const level = Number.isFinite(sample[i]) ? Math.min(1, Math.max(0, sample[i])) : 0;
        paintBand(i, level);
      }
      window.clearTimeout(staleTimer);
      if (levels.some((level) => level > 0)) staleTimer = window.setTimeout(reset, 220);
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
  }, [meter, playing]);
}
