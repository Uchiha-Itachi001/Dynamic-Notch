import type { PrivacyAccessState } from "../types";

export type PrivacySensor = "camera" | "mic" | "location";

export const EMPTY_PRIVACY_STATE: PrivacyAccessState = {
  camera_active: false,
  mic_active: false,
  location_active: false,
  camera_apps: [],
  mic_apps: [],
  location_apps: [],
};

function cleanApps(apps: unknown): string[] {
  if (!Array.isArray(apps)) return [];
  const unique = new Set<string>();
  for (const item of apps) {
    if (typeof item !== "string") continue;
    const trimmed = item.trim();
    if (trimmed) unique.add(trimmed);
  }
  return Array.from(unique);
}

function sameStringList(left: string[], right: string[]): boolean {
  return left.length === right.length && left.every((val, idx) => val === right[idx]);
}

export function normalizePrivacyState(raw: Partial<PrivacyAccessState> | null | undefined): PrivacyAccessState {
  const camera_apps = cleanApps(raw?.camera_apps);
  const mic_apps = cleanApps(raw?.mic_apps);
  const location_apps = cleanApps(raw?.location_apps);
  return {
    camera_active: Boolean(raw?.camera_active) || camera_apps.length > 0,
    mic_active: Boolean(raw?.mic_active) || mic_apps.length > 0,
    location_active: Boolean(raw?.location_active) || location_apps.length > 0,
    camera_apps,
    mic_apps,
    location_apps,
  };
}

export function isPrivacyEqual(left: PrivacyAccessState, right: PrivacyAccessState): boolean {
  return left.camera_active === right.camera_active
    && left.mic_active === right.mic_active
    && left.location_active === right.location_active
    && sameStringList(left.camera_apps, right.camera_apps)
    && sameStringList(left.mic_apps, right.mic_apps)
    && sameStringList(left.location_apps, right.location_apps);
}

export function activePrivacySensors(state: PrivacyAccessState): PrivacySensor[] {
  const sensors: PrivacySensor[] = [];
  if (state.camera_active) sensors.push("camera");
  if (state.mic_active) sensors.push("mic");
  if (state.location_active) sensors.push("location");
  return sensors;
}

export function detectPrivacyActivation(
  prev: PrivacyAccessState,
  next: PrivacyAccessState,
): PrivacySensor[] | null {
  const sensors: PrivacySensor[] = [];
  if (!prev.camera_active && next.camera_active) sensors.push("camera");
  if (!prev.mic_active && next.mic_active) sensors.push("mic");
  if (!prev.location_active && next.location_active) sensors.push("location");
  return sensors.length > 0 ? sensors : null;
}

export function formatAppList(apps: string[], fallback: string): string {
  if (apps.length === 0) return fallback;
  if (apps.length === 1) return apps[0];
  if (apps.length === 2) return `${apps[0]} & ${apps[1]}`;
  return `${apps[0]}, ${apps[1]} +${apps.length - 2}`;
}

export function formatPrivacyAlertCopy(
  state: PrivacyAccessState,
  activated: PrivacySensor[],
  micMuted: boolean,
): { title: string; subtitle: string; badge: string } {
  const sensors = activePrivacySensors(state);
  const shown = sensors.length > 0 ? sensors : activated;
  const hasCam = shown.includes("camera");
  const hasMic = shown.includes("mic");
  const hasLoc = shown.includes("location");

  const apps = cleanApps([
    ...(hasCam ? state.camera_apps : []),
    ...(hasMic ? state.mic_apps : []),
    ...(hasLoc ? state.location_apps : []),
  ]);

  if (hasCam && hasMic && hasLoc) {
    return {
      title: "Camera, Mic & Location",
      subtitle: formatAppList(apps, "Sensors in active use"),
      badge: "LIVE",
    };
  }
  if (hasCam && hasMic) {
    return {
      title: "Camera & Mic On",
      subtitle: formatAppList(apps, "Camera and microphone active"),
      badge: "LIVE",
    };
  }
  if (hasCam && hasLoc) {
    return {
      title: "Camera & Location",
      subtitle: formatAppList(apps, "Camera and location active"),
      badge: "LIVE",
    };
  }
  if (hasMic && hasLoc) {
    return {
      title: "Mic & Location",
      subtitle: formatAppList(apps, "Microphone and location active"),
      badge: micMuted ? "MUTED" : "LIVE",
    };
  }
  if (hasCam) {
    return {
      title: "Camera On",
      subtitle: formatAppList(state.camera_apps, "An app is using your camera"),
      badge: "CAM",
    };
  }
  if (hasMic) {
    return {
      title: micMuted ? "Mic Accessed (Muted)" : "Microphone On",
      subtitle: formatAppList(state.mic_apps, "An app is using your microphone"),
      badge: micMuted ? "MUTED" : "MIC",
    };
  }
  return {
    title: "Location Accessed",
    subtitle: formatAppList(state.location_apps, "An app checked your location"),
    badge: "LOC",
  };
}

export function summarizePrivacyLabel(state: PrivacyAccessState, micMuted: boolean): string {
  const parts: string[] = [];
  if (state.camera_active) {
    parts.push(`Camera: ${formatAppList(state.camera_apps, "Active")}`);
  }
  if (state.mic_active) {
    const micDesc = formatAppList(state.mic_apps, "Active");
    parts.push(`Microphone${micMuted ? " (Muted)" : ""}: ${micDesc}`);
  }
  if (state.location_active) {
    parts.push(`Location: ${formatAppList(state.location_apps, "Accessed")}`);
  }
  return parts.join(" | ");
}
