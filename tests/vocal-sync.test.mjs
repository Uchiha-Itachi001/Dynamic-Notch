import test from "node:test";
import assert from "node:assert/strict";
import { resolveLineWordTimings } from "../src/services/lyricsParser.ts";
import { applyVocalFrameToWordNodes, VocalSyncEngine } from "../src/services/vocalSyncEngine.ts";

function makeWords(lineText, startSec, nextSec) {
  return resolveLineWordTimings(
    [
      { timeSec: startSec, text: lineText },
      { timeSec: nextSec, text: "Next line" },
    ],
    0,
    120,
  );
}

const SILENT_BANDS = [0, 0, 0, 0, 0, 0];
const VOCAL_BANDS = [0.25, 0.28, 0.45, 0.72, 0.62, 0.25];
const BASS_ONLY_BANDS = [0.78, 0.66, 0.24, 0.08, 0.06, 0.09];

test("VocalSyncEngine holds focus on 'I' across a 0.5s vocal gap and shifts to 'am' on vocal onset", () => {
  const words = makeWords("Hello I am here", 10.0, 14.2);
  const engine = new VocalSyncEngine();
  const lineKey = "track__0";

  // Simulate 30ms frames:
  // 10.00 - 10.42: singing "Hello"
  // 10.42 - 10.50: brief word separation dip
  // 10.50 - 10.80: singing "I"
  // 10.80 - 11.35: 0.55s vocal gap (silence / bass beat only)
  // 11.35 - 12.10: singing "am"
  // 12.10 - 13.20: singing "here"
  let activeDuringHello = -1;
  const statesDuringGap = [];
  let activeAfterAmOnset = -1;
  let activeAtEnd = -1;

  for (let ms = 10000; ms <= 13500; ms += 30) {
    const sec = ms / 1000;
    const isBreak = (sec >= 10.42 && sec < 10.50) || (sec >= 10.80 && sec < 11.35);
    const bands = isBreak ? BASS_ONLY_BANDS : VOCAL_BANDS;
    engine.ingestBands(bands, ms);

    const frame = engine.evaluateLine({
      lineKey,
      words,
      hasExplicitWordTimings: false,
      posSec: sec,
      nowMs: ms,
      isPlaying: true,
      audioEnabled: true,
    });

    assert.equal(frame.usingAudioSync, true);

    if (sec >= 10.15 && sec <= 10.35) {
      activeDuringHello = frame.activeWordIndex;
    }
    if (sec >= 10.95 && sec < 11.33) {
      statesDuringGap.push(frame.activeWordIndex);
    }
    if (sec >= 11.42 && sec <= 11.65) {
      activeAfterAmOnset = frame.activeWordIndex;
    }
    if (sec >= 13.10) {
      activeAtEnd = frame.activeWordIndex;
    }
  }

  assert.equal(activeDuringHello, 0, "expected focus on 'Hello' while Hello plays");
  assert.ok(statesDuringGap.length > 0);
  assert.ok(
    statesDuringGap.every((idx) => idx === 1),
    `expected focus to stay on 'I' (index 1) across 0.5s gap, got [${statesDuringGap.join(",")}]`,
  );
  assert.equal(activeAfterAmOnset, 2, "expected focus to shift to 'am' (index 2) once vocal resumes");
  assert.equal(activeAtEnd, 3, "expected focus to finish on 'here' (index 3)");
});

test("VocalSyncEngine holds focus on 'I' in legato singing followed by a 0.5s gap", () => {
  const words = makeWords("Hello I am here", 10.0, 14.2);
  const engine = new VocalSyncEngine();
  const lineKey = "legato__0";

  // Smooth legato "Hello I" across 10.00..11.75, then 0.55s pause 11.75..12.30 before "am"
  const statesDuringGap = [];
  let activeAfterAm = -1;

  for (let ms = 10000; ms <= 13600; ms += 30) {
    const sec = ms / 1000;
    const isGap = sec >= 11.75 && sec < 12.30;
    engine.ingestBands(isGap ? SILENT_BANDS : VOCAL_BANDS, ms);

    const frame = engine.evaluateLine({
      lineKey,
      words,
      hasExplicitWordTimings: false,
      posSec: sec,
      nowMs: ms,
      isPlaying: true,
      audioEnabled: true,
    });

    if (sec >= 11.88 && sec < 12.28) {
      statesDuringGap.push(frame.activeWordIndex);
    }
    if (sec >= 12.36 && sec <= 12.55) {
      activeAfterAm = frame.activeWordIndex;
    }
  }

  assert.ok(statesDuringGap.length > 0);
  assert.ok(
    statesDuringGap.every((idx) => idx === 1),
    `expected legato hold on 'I' (index 1), got [${statesDuringGap.join(",")}]`,
  );
  assert.equal(activeAfterAm, 2);
});

test("VocalSyncEngine falls back to clock progression when muted or audio is unavailable", () => {
  const words = makeWords("Hello I am here", 10.0, 14.0);
  const engine = new VocalSyncEngine();

  const frameStart = engine.evaluateLine({
    lineKey: "muted__0",
    words,
    hasExplicitWordTimings: false,
    posSec: 10.2,
    nowMs: 10200,
    isPlaying: true,
    audioEnabled: false,
  });
  assert.equal(frameStart.usingAudioSync, false);
  assert.equal(frameStart.activeWordIndex, 0);

  const frameMid = engine.evaluateLine({
    lineKey: "muted__0",
    words,
    hasExplicitWordTimings: false,
    posSec: 12.1,
    nowMs: 12100,
    isPlaying: true,
    audioEnabled: false,
  });
  assert.equal(frameMid.usingAudioSync, false);
  assert.equal(frameMid.activeWordIndex, 2);

  // Even when audioEnabled is true, if only silent [0..] frames arrived (e.g. non-default device), stay on clock fallback.
  const silentEngine = new VocalSyncEngine();
  silentEngine.ingestBands(SILENT_BANDS, 20000);
  const frameSilent = silentEngine.evaluateLine({
    lineKey: "silent__0",
    words,
    hasExplicitWordTimings: false,
    posSec: 12.1,
    nowMs: 20030,
    isPlaying: true,
    audioEnabled: true,
  });
  assert.equal(frameSilent.usingAudioSync, false);
  assert.equal(frameSilent.activeWordIndex, 2);
});

test("VocalSyncEngine catch-up bound ensures words finish before next line even during long silence", () => {
  const words = makeWords("Hello I am here", 10.0, 13.8);
  const engine = new VocalSyncEngine();
  const lineKey = "catchup__0";

  // Establish live audio briefly at start of line, then drop to silence for the rest of the line.
  engine.ingestBands(VOCAL_BANDS, 10000);
  engine.evaluateLine({
    lineKey,
    words,
    hasExplicitWordTimings: false,
    posSec: 10.0,
    nowMs: 10000,
    isPlaying: true,
    audioEnabled: true,
  });

  let lastSungFrame = null;
  let finalFrame = null;
  for (let ms = 10030; ms <= 13650; ms += 30) {
    engine.ingestBands(SILENT_BANDS, ms);
    finalFrame = engine.evaluateLine({
      lineKey,
      words,
      hasExplicitWordTimings: false,
      posSec: ms / 1000,
      nowMs: ms,
      isPlaying: true,
      audioEnabled: true,
    });
    if (ms / 1000 < words.at(-1).endSec) lastSungFrame = finalFrame;
  }

  assert.equal(lastSungFrame.activeWordIndex, 3);
  assert.ok(lastSungFrame.activeWordProgress > 0.7);
  assert.equal(finalFrame.completedWordCount, words.length);
  assert.equal(finalFrame.activeWordIndex, -1);
});

test("VocalSyncEngine respects explicit Enhanced LRC word timings and seek jumps cleanly", () => {
  const explicitWords = [
    { timeSec: 10.0, endSec: 10.5, text: "Hello" },
    { timeSec: 10.5, endSec: 11.3, text: "I" },
    { timeSec: 11.3, endSec: 11.9, text: "am" },
    { timeSec: 11.9, endSec: 12.6, text: "here" },
  ];
  const engine = new VocalSyncEngine();
  engine.ingestBands(VOCAL_BANDS, 11000);

  const duringGap = engine.evaluateLine({
    lineKey: "enhanced__0",
    words: explicitWords,
    hasExplicitWordTimings: true,
    posSec: 11.0,
    nowMs: 11000,
    isPlaying: true,
    audioEnabled: true,
  });
  assert.equal(duringGap.activeWordIndex, 1);

  // Seek backward cleanly resets cursor to word 0
  const words = makeWords("Hello I am here", 10.0, 14.0);
  engine.evaluateLine({
    lineKey: "seek__0",
    words,
    hasExplicitWordTimings: false,
    posSec: 12.6,
    nowMs: 12600,
    isPlaying: true,
    audioEnabled: true,
  });
  const afterSeekBack = engine.evaluateLine({
    lineKey: "seek__0",
    words,
    hasExplicitWordTimings: false,
    posSec: 10.2,
    nowMs: 12630,
    isPlaying: true,
    audioEnabled: true,
  });
  assert.equal(afterSeekBack.activeWordIndex, 0);
});

test("VocalSyncEngine distinguishes loud accompaniment bed vs active singing dip", () => {
  const words = makeWords("Hello I am here", 10.0, 14.2);
  const engine = new VocalSyncEngine();
  const lineKey = "rock__0";

  // Loud backing instruments during gap (non-zero midrange bed, yet well below singing peak)
  const loudBackingBed = [0.65, 0.58, 0.25, 0.16, 0.14, 0.30];
  const loudSinging = [0.65, 0.58, 0.48, 0.78, 0.68, 0.35];

  let heldOnI = true;
  let reachedAm = false;

  for (let ms = 10000; ms <= 12800; ms += 30) {
    const sec = ms / 1000;
    const isGap = (sec >= 10.42 && sec < 10.50) || (sec >= 10.85 && sec < 11.40);
    engine.ingestBands(isGap ? loudBackingBed : loudSinging, ms);

    const frame = engine.evaluateLine({
      lineKey,
      words,
      hasExplicitWordTimings: false,
      posSec: sec,
      nowMs: ms,
      isPlaying: true,
      audioEnabled: true,
    });

    if (sec >= 11.00 && sec < 11.35 && frame.activeWordIndex !== 1) {
      heldOnI = false;
    }
    if (sec >= 11.48 && sec <= 11.70 && frame.activeWordIndex === 2) {
      reachedAm = true;
    }
  }

  assert.equal(heldOnI, true, "expected hold on 'I' even with loud backing instruments during vocal gap");
  assert.equal(reachedAm, true, "expected shift to 'am' when singing resumes above backing bed");
});

test("VocalSyncEngine preserves post-seek onset snapping after backward seek and short scrub", () => {
  const wordsLater = makeWords("Later chorus line here", 50.0, 54.0);
  const wordsEarlier = makeWords("Hello I am here", 10.0, 14.2);
  const engine = new VocalSyncEngine();

  // Trigger an onset snap at ~50.5s, then seek backward to 10.0s (same track replay).
  for (let ms = 50000; ms <= 50600; ms += 30) {
    const s = ms / 1000;
    const isBreak = s >= 50.35 && s < 50.48;
    engine.ingestBands(isBreak ? SILENT_BANDS : VOCAL_BANDS, ms);
    engine.evaluateLine({
      lineKey: "song__5",
      words: wordsLater,
      hasExplicitWordTimings: false,
      posSec: s,
      nowMs: ms,
      isPlaying: true,
      audioEnabled: true,
    });
  }

  let shiftedAfterSeek = -1;
  for (let ms = 10000; ms <= 10700; ms += 30) {
    const s = ms / 1000;
    const isBreak = s >= 10.40 && s < 10.52;
    engine.ingestBands(isBreak ? SILENT_BANDS : VOCAL_BANDS, ms + 42000);
    const frame = engine.evaluateLine({
      lineKey: "song__0",
      words: wordsEarlier,
      hasExplicitWordTimings: false,
      posSec: s,
      nowMs: ms + 42000,
      isPlaying: true,
      audioEnabled: true,
    });
    if (s >= 10.55 && s <= 10.68) {
      shiftedAfterSeek = frame.activeWordIndex;
    }
  }
  assert.equal(shiftedAfterSeek, 1, "expected onset snapping to keep working after backward seek");

  // Short 0.45s backward scrub within same line must re-anchor rather than get swallowed.
  engine.ingestBands(VOCAL_BANDS, 60000);
  const beforeScrub = engine.evaluateLine({
    lineKey: "scrub__0",
    words: wordsEarlier,
    hasExplicitWordTimings: false,
    posSec: 12.2,
    nowMs: 60000,
    isPlaying: true,
    audioEnabled: true,
  });
  assert.equal(beforeScrub.activeWordIndex, 2);

  engine.ingestBands(VOCAL_BANDS, 60030);
  const afterShortScrub = engine.evaluateLine({
    lineKey: "scrub__0",
    words: wordsEarlier,
    hasExplicitWordTimings: false,
    posSec: 11.75,
    nowMs: 60030,
    isPlaying: true,
    audioEnabled: true,
  });
  assert.equal(afterShortScrub.activeWordIndex, 1, "expected 0.45s backward scrub to re-anchor cursor");
});

test("VocalSyncEngine completes fast sung word (<22% static progress) across 0.5s gap and waits on lead-in silence", () => {
  const words = makeWords("Hello I am here", 10.0, 14.5);
  const engine = new VocalSyncEngine();

  // Case A: Lead-in silence for 0.25s before first word starts should keep word 0 near 0%.
  let leadInProgress = -1;
  for (let ms = 10000; ms <= 10240; ms += 30) {
    const s = ms / 1000;
    engine.ingestBands(ms === 10000 ? VOCAL_BANDS : SILENT_BANDS, ms);
    const frame = engine.evaluateLine({
      lineKey: "leadin__0",
      words,
      hasExplicitWordTimings: false,
      posSec: s,
      nowMs: ms,
      isPlaying: true,
      audioEnabled: true,
    });
    leadInProgress = frame.activeWordProgress;
  }
  assert.ok(leadInProgress < 0.15, `expected pre-word silence to hold near 0%, got ${leadInProgress}`);

  // Case B: Fast 0.16s first word (<22% of 1.26s static slot), then 0.5s gap, then second word.
  const fastEngine = new VocalSyncEngine();
  let duringGapProgress = 0;
  let heldIndexInGap = -1;
  let shiftedToI = -1;

  for (let ms = 10000; ms <= 10850; ms += 30) {
    const s = ms / 1000;
    const isGap = s >= 10.16 && s < 10.68;
    fastEngine.ingestBands(isGap ? SILENT_BANDS : VOCAL_BANDS, ms);
    const frame = fastEngine.evaluateLine({
      lineKey: "fast__0",
      words,
      hasExplicitWordTimings: false,
      posSec: s,
      nowMs: ms,
      isPlaying: true,
      audioEnabled: true,
    });
    if (s >= 10.55 && s < 10.66) {
      heldIndexInGap = frame.activeWordIndex;
      duringGapProgress = frame.activeWordProgress;
    }
    if (s >= 10.72) {
      shiftedToI = frame.activeWordIndex;
    }
  }
  assert.equal(heldIndexInGap, 0, "expected focus to stay on fast first word during 0.5s gap");
  assert.ok(duringGapProgress > 0.7, `expected fast sung word tail to illuminate during gap, got ${duringGapProgress}`);
  assert.equal(shiftedToI, 1, "expected focus to shift to 'I' when singing resumes after fast first word");
});

test("VocalSyncEngine ignores 60ms mid-word dips and recovers cleanly after stale audio", () => {
  const words = makeWords("Remembering everything", 10.0, 14.0);
  const engine = new VocalSyncEngine();

  // 60ms consonant dip (10.50, 10.53) inside a 2.0s first word must NOT skip prematurely to word 1.
  let indexAfterMicroDip = -1;
  for (let ms = 10000; ms <= 10700; ms += 30) {
    const s = ms / 1000;
    const microDip = s >= 10.5 && s < 10.56;
    engine.ingestBands(microDip ? BASS_ONLY_BANDS : VOCAL_BANDS, ms);
    const frame = engine.evaluateLine({
      lineKey: "micro__0",
      words,
      hasExplicitWordTimings: false,
      posSec: s,
      nowMs: ms,
      isPlaying: true,
      audioEnabled: true,
    });
    if (ms >= 10600) {
      indexAfterMicroDip = frame.activeWordIndex;
    }
  }
  assert.equal(indexAfterMicroDip, 0, "60ms mid-word dip must not skip to next word");

  // Stale audio (> 2200ms without audible frames) falls back to clock, then recovers when audio returns.
  engine.ingestBands(VOCAL_BANDS, 20000);
  const staleFrame = engine.evaluateLine({
    lineKey: "stale__0",
    words,
    hasExplicitWordTimings: false,
    posSec: 12.6,
    nowMs: 22500,
    isPlaying: true,
    audioEnabled: true,
  });
  assert.equal(staleFrame.usingAudioSync, false);
  assert.equal(staleFrame.activeWordIndex, 1);

  engine.ingestBands(VOCAL_BANDS, 22530);
  const recoveredFrame = engine.evaluateLine({
    lineKey: "stale__0",
    words,
    hasExplicitWordTimings: false,
    posSec: 12.63,
    nowMs: 22530,
    isPlaying: true,
    audioEnabled: true,
  });
  assert.equal(recoveredFrame.usingAudioSync, true);
});

test("applyVocalFrameToWordNodes writes --word-p and data-word-state accurately for past, active, and upcoming words", () => {
  const makeNode = () => {
    const props = new Map();
    return {
      style: {
        getPropertyValue: (k) => props.get(k) ?? "",
        setProperty: (k, v) => props.set(k, v),
      },
      dataset: {},
    };
  };
  const nodes = [makeNode(), makeNode(), makeNode(), makeNode()];

  applyVocalFrameToWordNodes(nodes, nodes.length, {
    completedWordCount: 1,
    activeWordIndex: 1,
    activeWordProgress: 0.625,
    vocalActive: false,
    usingAudioSync: true,
  });

  assert.equal(nodes[0].dataset.wordState, "past");
  assert.equal(nodes[0].style.getPropertyValue("--word-p"), "1");
  assert.equal(nodes[1].dataset.wordState, "active");
  assert.equal(nodes[1].style.getPropertyValue("--word-p"), "0.625");
  assert.equal(nodes[2].dataset.wordState, "upcoming");
  assert.equal(nodes[2].style.getPropertyValue("--word-p"), "0");
  assert.equal(nodes[3].dataset.wordState, "upcoming");
  assert.equal(nodes[3].style.getPropertyValue("--word-p"), "0");

  applyVocalFrameToWordNodes(nodes, nodes.length, {
    completedWordCount: 2, activeWordIndex: -1, activeWordProgress: 0, vocalActive: false, usingAudioSync: false,
  });
  assert.deepEqual(nodes.map((node) => node.dataset.wordState), ["past", "past", "upcoming", "upcoming"]);
});

test("word cues activate at their start, release at their end and follow small seeks", () => {
  const words = [
    { text: "Hello", timeSec: 10.1, endSec: 10.6 },
    { text: "my", timeSec: 10.75, endSec: 10.79 },
    { text: "friend", timeSec: 10.79, endSec: 11.25 },
  ];
  const engine = new VocalSyncEngine();
  let nowMs = 1000;
  for (const [posSec, index, completed, progress] of [
    [10.099, -1, 0, 0], [10.1, 0, 0, 0], [10.35, 0, 0, 0.5],
    [10.6, -1, 1, 0], [10.749, -1, 1, 0], [10.75, 1, 1, 0], [10.77, 1, 1, 0.5],
    [10.79, 2, 2, 0], [10.74, -1, 1, 0], [11.25, -1, 3, 0], [11.22, 2, 2, 0.935],
  ]) {
    nowMs += 16;
    engine.ingestBands(VOCAL_BANDS, nowMs);
    const frame = engine.evaluateLine({ lineKey: "song", words, hasExplicitWordTimings: true,
      posSec, nowMs, isPlaying: true, audioEnabled: true });
    assert.equal(frame.activeWordIndex, index, String(posSec));
    assert.equal(frame.completedWordCount, completed);
    assert.ok(Math.abs(frame.activeWordProgress - progress) < 0.001);
  }
});

test("VocalSyncEngine preserves vocal-held word across pause/resume and prevents mid-line lead-in skip", () => {
  const words = makeWords("Hello I am here", 10.0, 14.2);
  const engine = new VocalSyncEngine();

  // Sing "Hello", shift to "I", pause during the 0.5s vocal gap, stay paused for 5 seconds, then resume.
  let heldIndexBeforePause = -1;
  for (let ms = 10000; ms <= 11100; ms += 30) {
    const s = ms / 1000;
    const isBreak = (s >= 10.42 && s < 10.50) || s >= 10.80;
    engine.ingestBands(isBreak ? BASS_ONLY_BANDS : VOCAL_BANDS, ms);
    const frame = engine.evaluateLine({
      lineKey: "pause__0",
      words,
      hasExplicitWordTimings: false,
      posSec: s,
      nowMs: ms,
      isPlaying: true,
      audioEnabled: true,
    });
    heldIndexBeforePause = frame.activeWordIndex;
  }
  assert.equal(heldIndexBeforePause, 1);

  // Pause at 11.10s and simulate useAudioLevels emitting SILENT_BANDS while paused for 5000ms.
  engine.ingestBands(SILENT_BANDS, 11120);
  const pausedEarly = engine.evaluateLine({
    lineKey: "pause__0",
    words,
    hasExplicitWordTimings: false,
    posSec: 11.10,
    nowMs: 11120,
    isPlaying: false,
    audioEnabled: true,
  });
  const pausedLong = engine.evaluateLine({
    lineKey: "pause__0",
    words,
    hasExplicitWordTimings: false,
    posSec: 11.10,
    nowMs: 16120,
    isPlaying: false,
    audioEnabled: true,
  });
  assert.equal(pausedEarly.activeWordIndex, 1, "pausing must freeze focus on 'I'");
  assert.equal(pausedLong.activeWordIndex, 1, "long pause must keep focus frozen on 'I'");
  assert.equal(pausedLong.usingAudioSync, true);

  // Resume at 16150ms: first frame before WASAPI re-emits must keep word 1 without spurious jump.
  const resumedFrame = engine.evaluateLine({
    lineKey: "pause__0",
    words,
    hasExplicitWordTimings: false,
    posSec: 11.13,
    nowMs: 16150,
    isPlaying: true,
    audioEnabled: true,
  });
  assert.equal(resumedFrame.activeWordIndex, 1, "resuming must keep 'I' before next vocal onset");
  assert.equal(resumedFrame.usingAudioSync, true);

  // Mid-line entry during lead-in silence (wordP >= 0.3 with zero vocal heard on word 0 yet) must NOT skip word 0 on first vocal frame.
  const leadEngine = new VocalSyncEngine();
  leadEngine.ingestBands(SILENT_BANDS, 20000);
  // Warm up audio freshness just before line enters at 10.40s
  leadEngine.ingestBands(VOCAL_BANDS, 19900);
  leadEngine.ingestBands(SILENT_BANDS, 20000);
  leadEngine.evaluateLine({
    lineKey: "midlead__0",
    words,
    hasExplicitWordTimings: false,
    posSec: 10.42,
    nowMs: 20000,
    isPlaying: true,
    audioEnabled: true,
  });
  for (let ms = 20030; ms <= 20150; ms += 30) {
    leadEngine.ingestBands(SILENT_BANDS, ms);
    leadEngine.evaluateLine({
      lineKey: "midlead__0",
      words,
      hasExplicitWordTimings: false,
      posSec: 10.42 + (ms - 20000) / 1000,
      nowMs: ms,
      isPlaying: true,
      audioEnabled: true,
    });
  }
  leadEngine.ingestBands(VOCAL_BANDS, 20180);
  const firstVocalFrame = leadEngine.evaluateLine({
    lineKey: "midlead__0",
    words,
    hasExplicitWordTimings: false,
    posSec: 10.60,
    nowMs: 20180,
    isPlaying: true,
    audioEnabled: true,
  });
  assert.equal(firstVocalFrame.activeWordIndex, 0, "first vocal onset after mid-line lead-in silence must play word 0, not skip to word 1");
});

test("VocalSyncEngine decays single-shot WASAPI silence and keeps steady 1.0x clock precision without loudness drift", () => {
  const words = makeWords("Hello I am here", 10.0, 14.2);
  const engine = new VocalSyncEngine();

  // Single-shot silence: emit SILENT_BANDS only ONCE at gap entry (10.80s), then no packets until 11.35s.
  const gapStates = [];
  let shiftedToAm = -1;
  for (let ms = 10000; ms <= 11800; ms += 30) {
    const s = ms / 1000;
    if (s < 10.42) {
      engine.ingestBands(VOCAL_BANDS, ms);
    } else if (ms === 10420) {
      engine.ingestBands(SILENT_BANDS, ms);
    } else if (s >= 10.50 && s < 10.80) {
      engine.ingestBands(VOCAL_BANDS, ms);
    } else if (ms === 10800) {
      // Single silent packet emitted by audio_levels.rs at digital silence transition
      engine.ingestBands(SILENT_BANDS, ms);
    } else if (s >= 11.35) {
      engine.ingestBands(VOCAL_BANDS, ms);
    }

    const frame = engine.evaluateLine({
      trackKey: "singleshot",
      lineKey: "singleshot__0",
      words,
      hasExplicitWordTimings: false,
      posSec: s,
      nowMs: ms,
      isPlaying: true,
      audioEnabled: true,
    });
    if (s >= 10.90 && s < 11.33) {
      gapStates.push(frame.activeWordIndex);
    }
    if (s >= 11.40 && s <= 11.60) {
      shiftedToAm = frame.activeWordIndex;
    }
  }
  assert.ok(gapStates.length > 0 && gapStates.every((idx) => idx === 1),
    `expected single-shot silence to hold 'I' (1), got [${gapStates.join(",")}]`);
  assert.equal(shiftedToAm, 2, "expected single-shot silence recovery to shift cleanly to 'am'");

  // Continuous loud singing must track exact clock timing without +6%/-8% loudness drift.
  const clockEngine = new VocalSyncEngine();
  const maxLoudBands = [0.2, 0.3, 0.8, 0.95, 0.9, 0.4];
  let driftFrame = null;
  for (let ms = 10000; ms <= 12500; ms += 16) {
    const s = ms / 1000;
    if (ms % 32 === 0) clockEngine.ingestBands(maxLoudBands, ms);
    driftFrame = clockEngine.evaluateLine({
      trackKey: "steady",
      lineKey: "steady__0",
      words,
      hasExplicitWordTimings: false,
      posSec: s,
      nowMs: ms,
      isPlaying: true,
      audioEnabled: true,
    });
  }
  // At 12.50s in "Hello I am here" (10.0..14.2), word 2 ("am") is 11.93..12.79 -> progress ~ 0.66
  assert.equal(driftFrame.activeWordIndex, 2);
  assert.ok(
    Math.abs(driftFrame.activeWordProgress - 0.66) < 0.08,
    `expected steady 1.0x progress ~0.66 without loudness wobble, got ${driftFrame.activeWordProgress.toFixed(3)}`,
  );

  // Track switch via trackKey synchronously resets prior loud peak before frame 1 paints.
  const quietVocal = [0.05, 0.05, 0.14, 0.22, 0.18, 0.05];
  clockEngine.ingestBands(quietVocal, 20000);
  const newTrackFrame = clockEngine.evaluateLine({
    trackKey: "new-ballad",
    lineKey: "new-ballad__0",
    words,
    hasExplicitWordTimings: false,
    posSec: 10.02,
    nowMs: 20000,
    isPlaying: true,
    audioEnabled: true,
  });
  assert.equal(newTrackFrame.vocalActive, true, "synchronous trackKey reset must clear prior loud vocalPeak");

  // Zero-allocation evaluateLineInto matches evaluateLine cleanly.
  const out = { activeWordIndex: -1, activeWordProgress: 0, vocalActive: false, usingAudioSync: false };
  const ret = clockEngine.evaluateLineInto({
    trackKey: "new-ballad",
    lineKey: "new-ballad__0",
    words,
    hasExplicitWordTimings: false,
    posSec: 10.1,
    nowMs: 20080,
    isPlaying: true,
    audioEnabled: true,
  }, out);
  assert.equal(ret, out);
  assert.equal(out.activeWordIndex, 0);

  // Delayed track switch (>5ms after old track packet) clears stale latestVocalRaw and peak to 0.2.
  const switchEngine = new VocalSyncEngine();
  switchEngine.ingestBands(maxLoudBands, 30000);
  switchEngine.evaluateLine({
    trackKey: "loud-rock",
    lineKey: "loud-rock__0",
    words,
    hasExplicitWordTimings: false,
    posSec: 10.05,
    nowMs: 30000,
    isPlaying: true,
    audioEnabled: true,
  });
  const delayedFrame = switchEngine.evaluateLine({
    trackKey: "quiet-folk",
    lineKey: "quiet-folk__0",
    words,
    hasExplicitWordTimings: false,
    posSec: 10.02,
    nowMs: 30080,
    isPlaying: true,
    audioEnabled: true,
  });
  assert.equal(delayedFrame.vocalActive, false, "stale pre-switch packet must clear on delayed track switch");
  switchEngine.ingestBands(quietVocal, 30110);
  const newQuietFrame = switchEngine.evaluateLine({
    trackKey: "quiet-folk",
    lineKey: "quiet-folk__0",
    words,
    hasExplicitWordTimings: false,
    posSec: 10.05,
    nowMs: 30110,
    isPlaying: true,
    audioEnabled: true,
  });
  assert.equal(newQuietFrame.vocalActive, true, "quiet song vocals must activate immediately after track switch");

  // Post-pause WASAPI startup delay (120ms silent packets after resume) must not skip word prematurely.
  const resumeEngine = new VocalSyncEngine();
  for (let ms = 40000; ms <= 40300; ms += 30) {
    resumeEngine.ingestBands(VOCAL_BANDS, ms);
    resumeEngine.evaluateLine({
      trackKey: "resume-lag",
      lineKey: "resume-lag__0",
      words,
      hasExplicitWordTimings: false,
      posSec: 10 + (ms - 40000) / 1000,
      nowMs: ms,
      isPlaying: true,
      audioEnabled: true,
    });
  }
  resumeEngine.ingestBands(SILENT_BANDS, 40320);
  resumeEngine.evaluateLine({
    trackKey: "resume-lag",
    lineKey: "resume-lag__0",
    words,
    hasExplicitWordTimings: false,
    posSec: 10.30,
    nowMs: 40320,
    isPlaying: false,
    audioEnabled: true,
  });
  // Resume with 120ms WASAPI startup silence before singing resumes
  let resumedIdx = -1;
  for (let ms = 45000; ms <= 45180; ms += 30) {
    const s = 10.30 + (ms - 45000) / 1000;
    if (ms >= 45120) resumeEngine.ingestBands(VOCAL_BANDS, ms);
    const f = resumeEngine.evaluateLine({
      trackKey: "resume-lag",
      lineKey: "resume-lag__0",
      words,
      hasExplicitWordTimings: false,
      posSec: s,
      nowMs: ms,
      isPlaying: true,
      audioEnabled: true,
    });
    resumedIdx = f.activeWordIndex;
  }
  assert.equal(resumedIdx, 0, "post-pause WASAPI startup lag must not falsely skip to next word on resume");
});
