import test from "node:test";
import assert from "node:assert/strict";
import {
  EMPTY_PRIVACY_STATE,
  activePrivacySensors,
  detectPrivacyActivation,
  formatAppList,
  formatPrivacyAlertCopy,
  isPrivacyEqual,
  normalizePrivacyState,
  summarizePrivacyLabel,
} from "../src/services/privacyMonitor.ts";

test("normalizePrivacyState trusts the activity flags and clears stale app names", () => {
  const normalized = normalizePrivacyState({
    camera_active: false,
    mic_active: true,
    location_active: true,
    camera_apps: [" Chrome ", "Chrome", ""],
    mic_apps: ["Zoom", " Discord ", "Zoom"],
    location_apps: [" Edge ", "Weather", "Edge"],
  });
  assert.deepEqual(normalized, {
    camera_active: false,
    mic_active: true,
    location_active: true,
    camera_apps: [],
    mic_apps: ["Zoom", "Discord"],
    location_apps: ["Edge", "Weather"],
  });
  assert.deepEqual(activePrivacySensors(normalized), ["mic", "location"]);
  assert.deepEqual(normalizePrivacyState({ camera_apps: ["Camera"], mic_apps: ["Zoom"], location_apps: ["Edge"] }), EMPTY_PRIVACY_STATE);
  assert.equal(isPrivacyEqual(normalizePrivacyState(null), EMPTY_PRIVACY_STATE), true);
});

test("detectPrivacyActivation returns only newly turned-on sensors", () => {
  const camOnly = normalizePrivacyState({ camera_active: true, camera_apps: ["Camera"] });
  const micAndLoc = normalizePrivacyState({
    camera_active: true,
    mic_active: true,
    location_active: true,
    camera_apps: ["Camera"],
    mic_apps: ["Discord"],
    location_apps: ["Edge"],
  });

  assert.equal(detectPrivacyActivation(EMPTY_PRIVACY_STATE, EMPTY_PRIVACY_STATE), null);
  assert.deepEqual(detectPrivacyActivation(EMPTY_PRIVACY_STATE, camOnly), ["camera"]);
  assert.deepEqual(detectPrivacyActivation(camOnly, micAndLoc), ["mic", "location"]);
  assert.equal(detectPrivacyActivation(micAndLoc, camOnly), null);
  assert.equal(detectPrivacyActivation(micAndLoc, micAndLoc), null);
});

test("formatPrivacyAlertCopy and summarizePrivacyLabel cover camera, mic, location, and mute states", () => {
  assert.equal(formatAppList([], "Fallback"), "Fallback");
  assert.equal(formatAppList(["Chrome"], "Fallback"), "Chrome");
  assert.equal(formatAppList(["Chrome", "Zoom"], "Fallback"), "Chrome & Zoom");
  assert.equal(formatAppList(["Chrome", "Zoom", "OBS Studio"], "Fallback"), "Chrome, Zoom +1");

  const allThree = formatPrivacyAlertCopy(
    normalizePrivacyState({
      camera_active: true,
      mic_active: true,
      location_active: true,
      camera_apps: ["Chrome"],
      mic_apps: ["Zoom"],
      location_apps: ["Edge"],
    }),
    ["camera", "mic", "location"],
    false,
  );
  assert.deepEqual(allThree, {
    title: "Camera, Mic & Location",
    subtitle: "Chrome, Zoom +1",
    badge: "LIVE",
  });

  const locOnly = formatPrivacyAlertCopy(
    normalizePrivacyState({ location_active: true, location_apps: ["Weather"] }),
    ["location"],
    false,
  );
  assert.deepEqual(locOnly, {
    title: "Location Accessed",
    subtitle: "Weather",
    badge: "LOC",
  });

  const mutedMic = formatPrivacyAlertCopy(
    normalizePrivacyState({ mic_active: true, mic_apps: [] }),
    ["mic"],
    true,
  );
  assert.deepEqual(mutedMic, {
    title: "Mic Accessed (Muted)",
    subtitle: "An app is using your microphone",
    badge: "MUTED",
  });

  assert.equal(
    summarizePrivacyLabel(
      normalizePrivacyState({
        camera_active: true,
        mic_active: true,
        location_active: true,
        camera_apps: ["Chrome"],
        mic_apps: ["Discord"],
        location_apps: ["Weather"],
      }),
      true,
    ),
    "Camera: Chrome | Microphone (Muted): Discord | Location: Weather",
  );
});
