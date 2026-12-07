import { RefObject, useEffect, useLayoutEffect, useRef } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { tauriBridge } from "../services/tauriBridge";

const SILENT_BANDS: readonly number[] = [0, 0, 0, 0, 0, 0];

// Keep frequent Windows audio updates inside the meter's six-bar subtree.
export function useAudioLevels(
  meter: RefObject<HTMLDivElement | null>,
  playing: boolean,
  onBands?: (bands: readonly number[], nowMs: number) => void,
) {
  const onBandsRef = useRef(onBands);
  useLayoutEffect(() => {
    onBandsRef.current = onBands;
  }, [onBands]);

  useEffect(() => {
    const element = meter.current;
    if (!isTauri() || !playing || !element) {
      onBandsRef.current?.(SILENT_BANDS, performance.now());
      return;
    }
    let stopCapture: (() => void) | undefined;
    const levels = [0, 0, 0, 0, 0, 0];
    const rawSample = [0, 0, 0, 0, 0, 0];
    const paintBand = (index: number, level: number) => {
      if (levels[index] === level) return;
      levels[index] = level;
      const property = `--audio-bar-${index}`;
      if (level === 0) element.style.removeProperty(property);
      else element.style.setProperty(property, String(0.2 + level * 0.8));
    };
    const reset = () => {
      levels.forEach((_, index) => paintBand(index, 0));
      onBandsRef.current?.(SILENT_BANDS, performance.now());
    };

    const syncVisibility = () => {
      if (document.hidden) {
        stopCapture?.();
        stopCapture = undefined;
        return;
      }
      if (stopCapture) return;
      let disposed = false;
      let unlisten: (() => void) | undefined;
      let staleTimer: number | undefined;
      let staleAt = 0;
      const checkStaleness = () => {
        const remaining = staleAt - performance.now();
        staleTimer = remaining > 0 ? window.setTimeout(checkStaleness, Math.ceil(remaining)) : undefined;
        if (staleTimer === undefined) reset();
      };

      stopCapture = () => {
        disposed = true;
        if (unlisten) {
          unlisten();
          void invoke("set_equalizer_active", { active: false }).catch(console.error);
        }
        window.clearTimeout(staleTimer);
        reset();
      };
      void tauriBridge.onAudioOutputBands((sample) => {
        if (disposed) return;
        let audible = false;
        for (let i = 0; i < levels.length; i++) {
          const level = Number.isFinite(sample[i]) ? Math.min(1, Math.max(0, sample[i])) : 0;
          rawSample[i] = level;
          paintBand(i, level);
          audible ||= level > 0;
        }
        onBandsRef.current?.(rawSample, performance.now());
        if (audible) {
          staleAt = performance.now() + 220;
          staleTimer ??= window.setTimeout(checkStaleness, 220);
        } else if (staleTimer !== undefined) {
          // Pull stale reset in promptly when a single zero packet signals digital silence.
          const now = performance.now();
          if (now + 70 < staleAt) {
            staleAt = now + 70;
            window.clearTimeout(staleTimer);
            staleTimer = window.setTimeout(checkStaleness, 70);
          }
        }
      }).then((stop) => {
        if (disposed) stop();
        else {
          unlisten = stop;
          void invoke("set_equalizer_active", { active: true }).catch(console.error);
        }
      }).catch(() => { if (!disposed) reset(); });
    };

    syncVisibility();
    document.addEventListener("visibilitychange", syncVisibility);
    return () => {
      document.removeEventListener("visibilitychange", syncVisibility);
      stopCapture?.();
    };
  }, [meter, playing]);
}
