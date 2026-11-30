export const COMPANION_DELAY_KEY = "notch_companion_delay";
export const COMPANION_DELAYS = [0, 15, 30, 60, 120, 300] as const;

export function parseCompanionDelay(value: unknown) {
  return COMPANION_DELAYS.find((delay) => value === delay || value === String(delay));
}

export function readCompanionDelay() {
  try {
    return parseCompanionDelay(localStorage.getItem(COMPANION_DELAY_KEY)) ?? 30;
  } catch {
    return 30;
  }
}
