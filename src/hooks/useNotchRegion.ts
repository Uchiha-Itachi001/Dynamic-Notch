import { RefObject, useLayoutEffect, useRef } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { NotchRegion, tauriBridge } from "../services/tauriBridge";

export function useNotchRegion(wrapper: RefObject<HTMLDivElement | null>, stateKey: string) {
  const pending = useRef<NotchRegion[] | null>(null);
  const sending = useRef(false);
  const lastSent = useRef("");

  useLayoutEffect(() => {
    const element = wrapper.current;
    if (!element || !isTauri()) return;
    let frame = 0;
    let disposed = false;
    let animateUntil = performance.now() + 560;

    const flush = async () => {
      if (sending.current) return;
      sending.current = true;
      try {
        while (pending.current) {
          const regions = pending.current;
          pending.current = null;
          await tauriBridge.setNotchRegion(regions);
        }
      } catch (error) {
        lastSent.current = "";
        console.error("Could not update notch interaction region:", error);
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
      const signature = JSON.stringify(regions);
      if (signature !== lastSent.current) {
        lastSent.current = signature;
        pending.current = regions;
        void flush();
      }
      if (performance.now() < animateUntil) frame = requestAnimationFrame(measure);
    };
    const schedule = () => {
      animateUntil = performance.now() + 560;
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
