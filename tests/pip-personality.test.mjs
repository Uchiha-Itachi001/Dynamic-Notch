import test from "node:test";
import assert from "node:assert/strict";
import { createAttentionTracker, INITIAL_ATTENTION, PIP_SLEEP_AFTER_MS } from "../src/companion/attention.ts";
import { createPipBehavior } from "../src/companion/behavior.ts";
import { resolvePipTheme } from "../src/services/companionSettings.ts";

test("attention tracker detects gaze jump, petting reversals, and pre-sleep drowsiness", () => {
  const track = createAttentionTracker(0);

  const start = track(100, {
    pointer: { x: 400, y: 80 },
    pointerIdleMs: 0,
    caret: null,
    origin: { x: 0, y: 0 },
  });
  assert.equal(start.sleeping, false);
  assert.equal(start.petting, 0);
  assert.equal(start.drowsiness, 0);

  // Sudden large jump across screen should register high gazeJump.
  const jumped = track(220, {
    pointer: { x: 1100, y: 500 },
    pointerIdleMs: 0,
    caret: null,
    origin: { x: 0, y: 0 },
  });
  assert(jumped.gazeJump > 0.5, `expected gazeJump > 0.5, got ${jumped.gazeJump}`);

  // Back-and-forth horizontal sweeps near the top notch area should build petting warmth.
  const xs = [600, 645, 595, 650, 590, 648];
  let petted = jumped;
  xs.forEach((x, index) => {
    petted = track(1000 + index * 110, {
      pointer: { x, y: 24 },
      pointerIdleMs: 0,
      caret: null,
      origin: { x: 0, y: 0 },
    });
  });
  assert(petted.petting > 0.35, `expected petting > 0.35, got ${petted.petting}`);

  // Near 50s idle, Pip should be drowsy before sleeping at 60s.
  const drowsy = track(52_000, {
    pointer: { x: 648, y: 24 },
    pointerIdleMs: 51_000,
    caret: null,
    origin: { x: 0, y: 0 },
  });
  assert.equal(drowsy.sleeping, false);
  assert(drowsy.drowsiness > 0.4, `expected drowsiness > 0.4, got ${drowsy.drowsiness}`);

  const asleep = track(62_000, {
    pointer: { x: 648, y: 24 },
    pointerIdleMs: PIP_SLEEP_AFTER_MS + 100,
    caret: null,
    origin: { x: 0, y: 0 },
  });
  assert.equal(asleep.sleeping, true);
});

function makeRng(seedInit = 219) {
  let seed = seedInit;
  return () => {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    return seed / 2 ** 32;
  };
}

test("behavior engine creates varied autonomous beats, moods, and natural reactions", () => {
  const decide = createPipBehavior(makeRng(219));

  // Simulate 35s of quiet idle time and verify rich non-repetitive gestures and varied pauses.
  let now = 0;
  const beats = [];
  while (now < 35_000) {
    const beat = decide(now, false, { ...INITIAL_ATTENTION, idle: now / 60_000 }, false);
    beats.push(beat);
    now += beat.waitMs;
  }
  const animatedActions = new Set(beats.filter((b) => b.action !== "observe").map((b) => b.action));
  assert(animatedActions.size >= 4, `expected >= 4 distinct actions, got ${[...animatedActions]}`);
  const pauseBuckets = new Set(beats.map((b) => Math.round(b.waitMs / 50)));
  assert(pauseBuckets.size >= 5, `expected >= 5 varied timing buckets, got ${pauseBuckets.size}`);

  // Petting shifts mood to playful and uses happy without getting stuck in a single-action loop.
  const petActions = [];
  for (let i = 0; i < 6; i++) {
    const beat = decide(40_000 + i * 800, true, { ...INITIAL_ATTENTION, petting: 0.85, pointerActivity: 0.7 }, false);
    petActions.push(beat);
  }
  assert(petActions.some((b) => b.mood === "playful"), "expected playful mood during petting");
  assert(petActions.some((b) => b.action === "happy"), "expected happy reaction during petting");
  assert(new Set(petActions.map((b) => b.action)).size >= 2, "expected habituation variety instead of canned repeat");

  // High drowsiness triggers drowsy mood and sleepy gestures before sleep.
  const drowsyBeats = [];
  for (let i = 0; i < 6; i++) {
    drowsyBeats.push(decide(50_000 + i * 1500, false, { ...INITIAL_ATTENTION, idle: 0.88, drowsiness: 0.76 }, false));
  }
  assert(drowsyBeats.every((b) => b.mood === "drowsy"), "expected drowsy mood near sleep");
  assert(drowsyBeats.some((b) => b.action === "squint" || b.action === "blink"), "expected drowsy squint/blink");

  // Drag-over triggers immediate eager wide eyes; charging rising edge triggers happy; wake keeps perk + waking.
  const dragBeat = decide(60_000, false, INITIAL_ATTENTION, false, { dragOver: true });
  assert.equal(dragBeat.action, "wide");

  const unpluggedBeat = decide(60_500, false, INITIAL_ATTENTION, false, { charging: false });
  assert.notEqual(unpluggedBeat.action, undefined);
  const chargeBeat = decide(61_000, false, INITIAL_ATTENTION, false, { charging: true });
  assert.equal(chargeBeat.action, "happy");

  // Fresh tracker starting already plugged in should not falsely fire plug-in celebration.
  const alreadyPlugged = createPipBehavior(makeRng(7))(1000, false, INITIAL_ATTENTION, false, { charging: true });
  assert.notEqual(alreadyPlugged.action, "happy");

  const wakeBeat = decide(62_000, false, INITIAL_ATTENTION, true);
  assert.equal(wakeBeat.action, "perk");
  assert.equal(wakeBeat.waking, true);
});

test("computePipGaze tracks target with tilt and adds subtle organic drift when idle", async () => {
  const mod = await import("../src/companion/attention.ts");
  assert.equal(typeof mod.computePipGaze, "function");

  const center = { x: 640, y: 18 };
  const right = mod.computePipGaze(1000, {
    ...INITIAL_ATTENTION,
    source: "mouse",
    pointerActivity: 0.9,
    target: { x: 1040, y: 350 },
    origin: { x: 0, y: 0 },
  }, center, 1);
  assert(right.x > 10, `expected right gaze > 10, got ${right.x}`);
  assert(right.tiltDeg > 0.5, `expected positive tilt toward right gaze, got ${right.tiltDeg}`);

  // When idle with no rapid mouse/caret activity, gaze drifts gently over time instead of freezing.
  const idleAttention = {
    ...INITIAL_ATTENTION,
    idle: 0.45,
    source: "mouse",
    pointerActivity: 0.05,
    target: { x: 640, y: 18 },
    origin: { x: 0, y: 0 },
  };
  const sampleA = mod.computePipGaze(1200, idleAttention, center, 1);
  const sampleB = mod.computePipGaze(3900, idleAttention, center, 1);
  assert(Math.abs(sampleA.x - sampleB.x) > 0.4, "expected subtle organic idle drift");
  assert(Math.abs(sampleA.x) <= 5 && Math.abs(sampleB.x) <= 5, "drift must stay subtle");
});

test("unplugging plays the complete power-off sequence even when Pip is drowsy", () => {
  const decide = createPipBehavior(makeRng(99));

  // Starting unplugged should not falsely trigger disconnection animation.
  const initialUnplugged = decide(1000, false, INITIAL_ATTENTION, false, { charging: false });
  assert.notEqual(initialUnplugged.action, "unplugged");

  // Plugging in then unplugging must trigger unplugged reaction.
  decide(2000, false, INITIAL_ATTENTION, false, { charging: true });
  const unplugged = decide(3000, false, { ...INITIAL_ATTENTION, drowsiness: 0.8 }, false, { charging: false });
  assert.equal(unplugged.action, "unplugged");
  assert.equal(unplugged.motionMs, 5520);
  assert(unplugged.waitMs >= unplugged.motionMs);
});

test("resolvePipTheme switches Pip to EMO eyes whenever Squircle (One UI) shape is active", () => {
  assert.equal(resolvePipTheme("island", "oneui"), "emo");
  assert.equal(resolvePipTheme("island", "ios"), "ios");
  assert.equal(resolvePipTheme("notch", "ios"), "ios");
  assert.equal(resolvePipTheme("notch", "oneui"), "emo");
});
