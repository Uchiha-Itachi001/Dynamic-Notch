import { RefObject, useLayoutEffect, useRef } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { NotchRegion, tauriBridge } from "../services/tauriBridge";

type RegionUpdate = { regions: NotchRegion[]; scaleFactor: number; signature: string };

export function useNotchRegion(wrapper: RefObject<HTMLDivElement | null>, stateKey: string) {
  const pending = useRef<RegionUpdate | null>(null);
  const sending = useRef(false);
  const lastSent = useRef("");

  useLayoutEffect(() => {
    const element = wrapper.current;
    if (!element || !isTauri()) return;
    let frame = 0;
    let disposed = false;
    const animateUntil = performance.now() + 560;

    const flush = async () => {
      if (sending.current) return;
      sending.current = true;
      try {
        while (pending.current) {
          const update = pending.current;
          pending.current = null;
          try {
            await tauriBridge.setNotchRegion(update.regions, update.scaleFactor);
          } catch (error) {
            // A failed frame must not strand the native clip at the old size.
            if (pending.current) continue;
            try {
              await tauriBridge.setNotchRegion(update.regions, update.scaleFactor);
            } catch {
              if (lastSent.current === update.signature) lastSent.current = "";
              console.error("Could not update notch interaction region:", error);
            }
          }
        }
      } finally { sending.current = false; }
    };

    const measure = () => {
      frame = 0;
      if (disposed) return;
      const regions = Array.from(element.querySelectorAll<HTMLElement>("[data-notch-surface]")).map((surface) => {
        const rect = surface.getBoundingClientRect();
        const css = getComputedStyle(surface);
        const ear = surface.querySelector<HTMLElement>(".notch-ear");
        const earSize = ear && getComputedStyle(ear).display !== "none" ? ear.getBoundingClientRect().width : 0;
        const topRadius = parseFloat(css.borderTopLeftRadius) || 0;
        const bottomRadius = parseFloat(css.borderBottomLeftRadius) || 0;
        // CSS scales intersecting corner radii together. Attached notches can
        // have a bottom radius larger than half their height (top radius = 0).
        const radiusScale = Math.min(1, rect.width / (2 * Math.max(topRadius, bottomRadius) || 1),
          rect.height / (topRadius + bottomRadius || 1));
        const round = (value: number) => Math.round(value * 100) / 100;
        return {
          x: round(rect.x), y: round(rect.y), width: round(rect.width), height: round(rect.height),
          topRadius: round(topRadius * radiusScale),
          bottomRadius: round(bottomRadius * radiusScale), earSize: round(earSize),
        };
      });
      const scaleFactor = window.devicePixelRatio;
      const signature = JSON.stringify([scaleFactor, regions]);
      if (signature !== lastSent.current) {
        lastSent.current = signature;
        pending.current = { regions, scaleFactor, signature };
        void flush();
      }
      if (performance.now() < animateUntil) frame = requestAnimationFrame(measure);
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(measure);
    };
    const observer = new ResizeObserver(schedule);
    observer.observe(element);
    element.querySelectorAll("[data-notch-surface]").forEach((surface) => observer.observe(surface));
    window.addEventListener("resize", schedule, { passive: true });
    // Layout effects report the starting shape before the first painted frame.
    measure();
    return () => {
      disposed = true;
      cancelAnimationFrame(frame);
      observer.disconnect();
      window.removeEventListener("resize", schedule);
    };
  }, [wrapper, stateKey]);
}
