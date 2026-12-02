import { notchStorage } from "./notchStorage.ts";
export const COMPANION_DELAY_KEY = "notch_companion_delay";
export const COMPANION_DELAYS = [0, 15, 30, 60, 120, 300] as const;

export type PipTheme = "ios" | "emo";

export function resolvePipTheme(
  displayStyle: "notch" | "island",
  islandTheme: "ios" | "oneui",
): PipTheme {
  return displayStyle === "island" && islandTheme === "oneui" ? "emo" : "ios";
}

export function parseCompanionDelay(value: unknown) {
  return COMPANION_DELAYS.find((delay) => value === delay || value === String(delay));
}

export function readCompanionDelay() {
  try {
    return parseCompanionDelay(notchStorage.getItem(COMPANION_DELAY_KEY)) ?? 30;
  } catch {
    return 30;
  }
}
