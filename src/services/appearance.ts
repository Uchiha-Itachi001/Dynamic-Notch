import type { CSSProperties } from "react";
import { notchStorage } from "./notchStorage.ts";

export const APPEARANCE_KEY = "notch_appearance_v1";
export const POSITIONS = ["left", "center", "right"] as const;
export const SURFACE_STYLES = ["classic", "glass", "liquid"] as const;
export type SurfaceStyle = typeof SURFACE_STYLES[number];
export const APPEARANCE_RANGES = {
  size: { label: "Size", min: 90, max: 125 },
  opacity: { label: "Background opacity", min: 65, max: 100 },
  corners: { label: "Corner roundness", min: 35, max: 100 },
};

export type Appearance = Record<keyof typeof APPEARANCE_RANGES, number> & {
  position: typeof POSITIONS[number];
  surface: SurfaceStyle;
  dockSurface: SurfaceStyle;
};

export const DEFAULT_APPEARANCE: Appearance = {
  size: 100,
  opacity: 100,
  corners: 100,
  position: "center",
  surface: "classic",
  dockSurface: "classic",
};

export function parseAppearance(value: unknown): Appearance {
  const result = { ...DEFAULT_APPEARANCE };
  if (!value || typeof value !== "object") return result;
  const saved = value as Partial<Appearance>;
  if (saved.position && POSITIONS.includes(saved.position)) result.position = saved.position;
  if (saved.surface && SURFACE_STYLES.includes(saved.surface)) result.surface = saved.surface;
  if (saved.dockSurface && SURFACE_STYLES.includes(saved.dockSurface)) result.dockSurface = saved.dockSurface;
  for (const key of Object.keys(APPEARANCE_RANGES) as Array<keyof typeof APPEARANCE_RANGES>) {
    const n = saved[key];
    const { min, max } = APPEARANCE_RANGES[key];
    if (typeof n === "number" && Number.isInteger(n) && n >= min && n <= max) result[key] = n;
  }
  return result;
}

export function readAppearance(raw?: string | null): Appearance {
  try {
    const data = raw === undefined ? notchStorage.getItem(APPEARANCE_KEY) : raw;
    return parseAppearance(JSON.parse(data ?? "null"));
  }
  catch { return DEFAULT_APPEARANCE; }
}

export function appearanceStyle(settings: Appearance): CSSProperties {
  return {
    "--notch-scale": settings.size / 100,
    "--notch-alpha": settings.opacity / 100,
    "--notch-roundness": settings.corners / 100,
    "--notch-position": { left: "25%", center: "50%", right: "75%" }[settings.position],
  } as CSSProperties;
}
