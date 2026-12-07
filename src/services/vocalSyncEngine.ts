import type { LyricWord } from "./lyricsParser.ts";

export type WordVisualState = "past" | "active" | "upcoming";

export interface VocalSyncInput {
  trackKey?: string;
  lineKey: string;
  words: readonly LyricWord[];
  hasExplicitWordTimings: boolean;
  posSec: number;
  nowMs: number;
  isPlaying: boolean;
  audioEnabled: boolean;
}

export interface VocalSyncFrame {
  activeWordIndex: number;
  activeWordProgress: number;
  vocalActive: boolean;
  usingAudioSync: boolean;
}

export interface WordDomTarget {
  style: {
    getPropertyValue(name: string): string;
    setProperty(name: string, value: string): void;
  };
  dataset: {
    wordState?: string;
  };
}

export function applyVocalFrameToWordNodes(
  nodes: ArrayLike<WordDomTarget | null | undefined>,
  count: number,
  frame: VocalSyncFrame,
): void {
  for (let i = 0; i < count; i += 1) {
    const node = nodes[i];
    if (!node) continue;
    const wordState: WordVisualState = frame.activeWordIndex < 0
      ? "upcoming"
      : i < frame.activeWordIndex
        ? "past"
        : i === frame.activeWordIndex
          ? "active"
          : "upcoming";
    const clamped = wordState === "past" ? 1 : wordState === "upcoming" ? 0 : frame.activeWordProgress;
    const nextValue = clamped <= 0 ? "0" : clamped >= 1 ? "1" : clamped.toFixed(3);
    if (node.style.getPropertyValue("--word-p") !== nextValue) {
      node.style.setProperty("--word-p", nextValue);
    }
    if (node.dataset.wordState !== wordState) {
      node.dataset.wordState = wordState;
    }
  }
}

const MIN_AUDIBLE_LEVEL = 0.015;
const MIN_VOCAL_GATE = 0.045;
const LIVE_AUDIO_STALE_MS = 2200;
const SILENCE_EXTRAPOLATE_AFTER_MS = 40;
const MAX_GAP_HOLD_SEC = 1.85;
const MIN_WORD_TAIL_SEC = 0.16;
const SOLO_RELAX_SEC = 0.45;
const SEEK_JUMP_THRESHOLD_SEC = 0.45;

function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

function expAlpha(dtSec: number, tauSec: number): number {
  if (tauSec <= 0) return 1;
  return 1 - Math.exp(-dtSec / tauSec);
}

function resolveClockCursor(words: readonly LyricWord[], posSec: number): number {
  const count = words.length;
  if (count === 0) return 0;
  if (posSec <= words[0].timeSec) return 0;
  const lastEnd = words[count - 1].endSec;
  if (posSec > lastEnd + SOLO_RELAX_SEC) return count;

  for (let i = 0; i < count; i += 1) {
    const word = words[i];
    if (posSec < word.timeSec) {
      return i;
    }
    const span = Math.max(0.08, word.endSec - word.timeSec);
    if (posSec <= word.endSec || i === count - 1) {
      const progress = clamp((posSec - word.timeSec) / span, 0, 1);
      return i === count - 1 ? count - 1 + Math.min(0.999, progress) : i + progress;
    }
    // Between word[i].endSec and word[i + 1].timeSec (e.g. Enhanced LRC gap): hold at end of word[i].
    if (posSec < words[i + 1].timeSec) {
      return i + 0.999;
    }
  }
  return count - 0.001;
}

function writeFrame(
  out: VocalSyncFrame,
  wordsCount: number,
  cursor: number,
  vocalActive: boolean,
  usingAudioSync: boolean,
): VocalSyncFrame {
  if (wordsCount <= 0) {
    out.activeWordIndex = -1;
    out.activeWordProgress = 0;
    out.vocalActive = vocalActive;
    out.usingAudioSync = usingAudioSync;
    return out;
  }
  if (cursor >= wordsCount) {
    out.activeWordIndex = wordsCount;
    out.activeWordProgress = 1;
    out.vocalActive = vocalActive;
    out.usingAudioSync = usingAudioSync;
    return out;
  }
  const clamped = clamp(cursor, 0, wordsCount - 0.0001);
  const index = Math.floor(clamped);
  const progress = clamp(clamped - index, 0, 1);
  out.activeWordIndex = index;
  out.activeWordProgress = progress >= 0.994 ? 1 : progress;
  out.vocalActive = vocalActive;
  out.usingAudioSync = usingAudioSync;
  return out;
}

/**
 * Tracks 6-band equalizer spectrum energy to pace lyric words with actual singing
 * and hold focus across mid-line vocal gaps while preserving strict line bounds.
 */
export class VocalSyncEngine {
  private prevSampleMs = 0;
  private decayClockMs = 0;
  private lastAudibleMs = -Infinity;
  private fastEnv = 0;
  private midEnv = 0;
  private quietFloor = 0.05;
  private vocalPeak = 0.2;
  private latestVocalRaw = 0;
  private activeThreshold = MIN_VOCAL_GATE;
  private vocalActive = false;
  private onsetPending = false;

  private activeTrackKey: string | undefined = undefined;
  private lineKey = "";
  private cursor = 0;
  private lastPosSec = 0;
  private wordEnteredPosSec = 0;
  private wordHadVocalSec = 0;
  private gapHeldSec = 0;
  private dipDurationSec = 0;
  private deepDipDurationSec = 0;
  private lastOnsetSnapPosSec = -Infinity;
  private monotonicClockPos = 0;
  private monotonicClockKey = "";
  private wasPlaying = false;
  private pausedAtMs = 0;
  private resumeGraceUntilSec = -Infinity;

  resetAudio(): void {
    this.prevSampleMs = 0;
    this.decayClockMs = 0;
    this.lastAudibleMs = -Infinity;
    this.fastEnv = 0;
    this.midEnv = 0;
    this.quietFloor = 0.05;
    this.vocalPeak = 0.2;
    this.latestVocalRaw = 0;
    this.activeThreshold = MIN_VOCAL_GATE;
    this.vocalActive = false;
    this.onsetPending = false;
    this.pausedAtMs = 0;
    this.resumeGraceUntilSec = -Infinity;
  }

  resetLine(): void {
    this.lineKey = "";
    this.cursor = 0;
    this.lastPosSec = 0;
    this.wordEnteredPosSec = 0;
    this.wordHadVocalSec = 0;
    this.gapHeldSec = 0;
    this.dipDurationSec = 0;
    this.deepDipDurationSec = 0;
    this.lastOnsetSnapPosSec = -Infinity;
    this.monotonicClockPos = 0;
    this.monotonicClockKey = "";
    this.wasPlaying = false;
    this.pausedAtMs = 0;
    this.resumeGraceUntilSec = -Infinity;
  }

  /**
   * Feeds one 6-band spectrum sample from WASAPI loopback FFT (bands 0..5).
   * Vocal formants and presence live primarily in bands 2..4 (260-4200 Hz).
   */
  ingestBands(bands: readonly number[], nowMs: number): void {
    const b0 = clamp(Number.isFinite(bands[0]) ? bands[0] : 0, 0, 1);
    const b1 = clamp(Number.isFinite(bands[1]) ? bands[1] : 0, 0, 1);
    const b2 = clamp(Number.isFinite(bands[2]) ? bands[2] : 0, 0, 1);
    const b3 = clamp(Number.isFinite(bands[3]) ? bands[3] : 0, 0, 1);
    const b4 = clamp(Number.isFinite(bands[4]) ? bands[4] : 0, 0, 1);
    const b5 = clamp(Number.isFinite(bands[5]) ? bands[5] : 0, 0, 1);

    const bassRaw = 0.6 * b0 + 0.4 * b1;
    const coreVocal = 0.58 * b3 + 0.42 * b4;
    // Attenuate low-mid bleed when kick/bass dominates without vocal presence.
    const rawMix = 0.14 * b2 + 0.52 * b3 + 0.34 * b4;
    const vocalRaw = bassRaw > 0.45 && coreVocal < 0.12
      ? Math.min(rawMix, coreVocal * 1.45 + 0.03)
      : rawMix;

    const maxBand = Math.max(b0, b1, b2, b3, b4, b5);
    if (maxBand > MIN_AUDIBLE_LEVEL) {
      this.lastAudibleMs = nowMs;
    }

    const dtSec = this.prevSampleMs > 0
      ? clamp((nowMs - this.prevSampleMs) / 1000, 0.005, 0.12)
      : 0.03;
    this.prevSampleMs = nowMs;
    this.decayClockMs = nowMs;
    this.latestVocalRaw = vocalRaw;

    this.fastEnv += (vocalRaw - this.fastEnv) * expAlpha(dtSec, vocalRaw >= this.fastEnv ? 0.024 : 0.038);
    this.midEnv += (vocalRaw - this.midEnv) * expAlpha(dtSec, 0.22);

    if (this.fastEnv < this.quietFloor) {
      this.quietFloor += (this.fastEnv - this.quietFloor) * expAlpha(dtSec, 0.2);
    } else {
      this.quietFloor += (this.fastEnv - this.quietFloor) * expAlpha(dtSec, 3.2);
    }

    if (vocalRaw > this.vocalPeak) {
      this.vocalPeak += (vocalRaw - this.vocalPeak) * expAlpha(dtSec, 0.06);
    } else {
      this.vocalPeak += (Math.max(0.18, vocalRaw) - this.vocalPeak) * expAlpha(dtSec, 1.8);
    }

    this.updateVocalThreshold(vocalRaw);
  }

  isLiveAudioFresh(nowMs: number): boolean {
    return nowMs - this.lastAudibleMs <= LIVE_AUDIO_STALE_MS;
  }

  evaluateLine(input: VocalSyncInput): VocalSyncFrame {
    return this.evaluateLineInto(input, {
      activeWordIndex: -1,
      activeWordProgress: 0,
      vocalActive: false,
      usingAudioSync: false,
    });
  }

  /**
   * Mutates and returns `out` with zero heap allocations for 60fps UI loops.
   */
  evaluateLineInto(input: VocalSyncInput, out: VocalSyncFrame): VocalSyncFrame {
    const { trackKey, lineKey, words, hasExplicitWordTimings, posSec, nowMs, isPlaying, audioEnabled } = input;
    const count = words.length;
    if (count === 0) {
      return writeFrame(out, 0, 0, false, false);
    }

    // Synchronous track reset prevents stale audio peaks from bleeding into frame 1 of a new song.
    if (trackKey !== undefined && trackKey !== this.activeTrackKey) {
      this.activeTrackKey = trackKey;
      this.recalibrateForTrackSwitch(nowMs);
      this.resetLine();
    }

    const stabilizedPos = this.stabilizePosition(lineKey, posSec, isPlaying);

    // Preserve pause duration across live-audio freshness and prevent spurious pause-induced onset snaps.
    if (this.wasPlaying && !isPlaying) {
      this.pausedAtMs = nowMs;
    } else if (!this.wasPlaying && isPlaying && this.pausedAtMs > 0) {
      if (Number.isFinite(this.lastAudibleMs)) {
        const pauseDuration = Math.max(0, nowMs - this.pausedAtMs);
        this.lastAudibleMs = Math.max(
          this.lastAudibleMs + pauseDuration,
          nowMs - (LIVE_AUDIO_STALE_MS - 400),
        );
      }
      this.pausedAtMs = 0;
      this.prevSampleMs = 0;
      this.decayClockMs = 0;
      this.latestVocalRaw = 0;
      this.fastEnv = 0;
      this.midEnv = 0;
      this.vocalActive = false;
      this.wordHadVocalSec = 0;
      this.onsetPending = false;
      this.dipDurationSec = 0;
      this.deepDipDurationSec = 0;
      this.resumeGraceUntilSec = stabilizedPos + 0.18;
    }
    this.wasPlaying = isPlaying;

    const lineChanged = this.lineKey !== lineKey;
    const jumped = Math.abs(stabilizedPos - this.lastPosSec) > SEEK_JUMP_THRESHOLD_SEC
      || stabilizedPos < this.lastPosSec - 0.15;

    if (hasExplicitWordTimings || !audioEnabled) {
      this.syncLineAnchor(lineKey, words, stabilizedPos);
      return writeFrame(out, count, this.cursor, this.vocalActive, false);
    }

    const pausedFresh = !isPlaying && this.pausedAtMs > 0
      ? this.isLiveAudioFresh(this.pausedAtMs)
      : this.isLiveAudioFresh(nowMs);

    if (lineChanged || jumped) {
      this.syncLineAnchor(lineKey, words, stabilizedPos);
      return writeFrame(out, count, this.cursor, this.vocalActive, pausedFresh);
    }

    // Freeze vocal-synced cursor while paused so focus does not snap away from a vocal-held word.
    if (!isPlaying) {
      this.lastPosSec = stabilizedPos;
      return writeFrame(out, count, this.cursor, this.vocalActive, pausedFresh);
    }

    if (!this.isLiveAudioFresh(nowMs)) {
      this.syncLineAnchor(lineKey, words, stabilizedPos);
      return writeFrame(out, count, this.cursor, this.vocalActive, false);
    }

    // audio_levels.rs emits [0.; 6] only once on digital silence entry; extrapolate decay if packets stop.
    this.advanceSilenceDecay(nowMs);

    const dtSec = clamp(stabilizedPos - this.lastPosSec, 0, 0.25);
    this.lastPosSec = stabilizedPos;

    if (dtSec <= 0) {
      return writeFrame(out, count, this.cursor, this.vocalActive, true);
    }

    if (this.cursor >= count) {
      return writeFrame(out, count, count, this.vocalActive, true);
    }

    const w = Math.min(count - 1, Math.floor(this.cursor));
    const wordP = this.cursor - w;
    const word = words[w];
    const wordDur = Math.max(0.08, word.endSec - word.timeSec);
    const lineEndSec = words[count - 1].endSec;
    const timeInWord = Math.max(0, stabilizedPos - this.wordEnteredPosSec);
    const hasNextWord = w + 1 < count;

    if (stabilizedPos > lineEndSec + SOLO_RELAX_SEC && w === count - 1 && wordP >= 0.99) {
      this.cursor = count;
      return writeFrame(out, count, count, this.vocalActive, true);
    }

    // Track dips so brief mid-word consonants do not skip while real phrase breaks trigger cleanly.
    const inDip = this.latestVocalRaw < this.activeThreshold * 0.88;
    const inDeepDip = this.latestVocalRaw < this.activeThreshold * 0.72;
    if (inDip) {
      this.dipDurationSec += dtSec;
    }
    if (inDeepDip) {
      this.deepDipDurationSec += dtSec;
    }

    // Check fresh vocal onset after a mid-line gap to snap focus onto the newly sung word.
    const onsetFired = this.onsetPending;
    if (this.vocalActive) {
      this.onsetPending = false;
      this.wordHadVocalSec += dtSec;
      const minWordProgress = word.text.length >= 6 ? 0.48 : 0.3;
      const onsetConfirmed = onsetFired
        && this.dipDurationSec >= 0.055
        && this.wordHadVocalSec >= 0.06
        && (this.wordHadVocalSec >= 0.08 || wordP >= minWordProgress);
      const deepDipConfirmed = !onsetFired
        && this.deepDipDurationSec >= 0.085
        && this.wordHadVocalSec >= 0.08
        && wordP >= minWordProgress * 0.6;
      if (
        hasNextWord
        && !inDip
        && stabilizedPos >= this.resumeGraceUntilSec
        && (onsetConfirmed || deepDipConfirmed)
        && timeInWord >= 0.12
        && stabilizedPos - this.lastOnsetSnapPosSec >= 0.14
      ) {
        this.cursor = w + 1;
        this.wordEnteredPosSec = stabilizedPos;
        this.wordHadVocalSec = 0;
        this.lastOnsetSnapPosSec = stabilizedPos;
        this.gapHeldSec = 0;
        this.dipDurationSec = 0;
        this.deepDipDurationSec = 0;
        return writeFrame(out, count, this.cursor, true, true);
      }
      this.gapHeldSec = 0;
      if (!inDip) {
        this.dipDurationSec = 0;
        this.deepDipDurationSec = 0;
      }

      // Pace at exact 1.0x song clock during steady singing; only boost smoothly when catching up after a gap.
      const clockCursor = resolveClockCursor(words, stabilizedPos);
      const clockLag = clockCursor - this.cursor;
      let paceFactor = 1;
      if (clockLag > 0.025) {
        let remStatic = (1 - wordP) * wordDur;
        for (let i = w + 1; i < count; i += 1) {
          remStatic += Math.max(0.08, words[i].endSec - words[i].timeSec);
        }
        const remBudget = Math.max(0.18, lineEndSec - stabilizedPos);
        paceFactor = clamp(remStatic / remBudget, 1, 1.85);
      } else if (clockLag < -0.25) {
        // Gently ease only when well ahead of schedule after an early onset snap.
        paceFactor = 0.94;
      }
      const step = (dtSec / wordDur) * paceFactor;

      const rawNext = this.cursor + step;
      const boundaryCeiling = w + 0.995;
      const atBoundaryWithInstantDrop = hasNextWord
        && rawNext >= w + 0.985
        && this.latestVocalRaw < this.activeThreshold * 0.88;

      if (atBoundaryWithInstantDrop) {
        this.cursor = boundaryCeiling;
        this.gapHeldSec += dtSec;
      } else if (!hasNextWord) {
        this.cursor = Math.min(count - 0.001, rawNext);
      } else {
        this.cursor = rawNext;
        if (Math.floor(this.cursor) > w) {
          this.wordEnteredPosSec = stabilizedPos;
          this.wordHadVocalSec = 0;
        }
      }
      return writeFrame(out, count, this.cursor, true, true);
    }

    // During brief post-pause WASAPI startup (<180ms), advance active word at 1.0x unless parked at gap boundary.
    if (stabilizedPos < this.resumeGraceUntilSec) {
      if (wordP < 0.985) {
        const next = this.cursor + dtSec / wordDur;
        this.cursor = hasNextWord ? next : Math.min(count - 0.001, next);
      }
      return writeFrame(out, count, this.cursor, false, true);
    }

    // Vocal gap/silence regime: hold focus on the current word while respecting hard line catch-up bounds.
    this.dipDurationSec += dtSec;
    this.deepDipDurationSec += dtSec;
    const remWordsAfterCurrent = count - 1 - w;
    const minNeeded = remWordsAfterCurrent * MIN_WORD_TAIL_SEC + (wordP < 0.85 ? (1 - wordP) * 0.1 : 0);
    const mustAdvanceBy = lineEndSec - minNeeded;
    const forceCatchUp = stabilizedPos >= mustAdvanceBy || this.gapHeldSec >= MAX_GAP_HOLD_SEC;

    if (forceCatchUp) {
      const remBudget = Math.max(0.12, lineEndSec - stabilizedPos);
      const remUnits = Math.max(0.05, 1 - wordP) + remWordsAfterCurrent;
      const catchUpRate = clamp(remUnits / remBudget, 0.8, 5.5);
      const next = this.cursor + dtSec * catchUpRate;
      this.cursor = Math.min(count - 0.001, next);
      if (Math.floor(this.cursor) > w) {
        this.wordEnteredPosSec = stabilizedPos;
        this.wordHadVocalSec = 0;
        this.gapHeldSec = 0;
      }
      return writeFrame(out, count, this.cursor, false, true);
    }

    this.gapHeldSec += dtSec;
    if ((this.wordHadVocalSec >= 0.08 || wordP >= 0.22) && wordP < 0.995) {
      // Gently complete the tail of a word already spoken so it rests illuminated during the gap.
      const tailRate = Math.max(1 / wordDur, 1 / Math.max(0.22, wordDur * 0.45));
      this.cursor = Math.min(w + 0.995, this.cursor + dtSec * tailRate);
    }
    return writeFrame(out, count, this.cursor, false, true);
  }

  private advanceSilenceDecay(nowMs: number): void {
    if (this.prevSampleMs <= 0 || nowMs - this.prevSampleMs <= SILENCE_EXTRAPOLATE_AFTER_MS) {
      return;
    }
    const baseMs = this.decayClockMs > 0 ? this.decayClockMs : this.prevSampleMs;
    const dtSec = clamp((nowMs - baseMs) / 1000, 0, 0.25);
    this.decayClockMs = nowMs;
    if (dtSec <= 0) return;

    this.latestVocalRaw *= Math.exp(-dtSec / 0.025);
    this.fastEnv *= Math.exp(-dtSec / 0.038);
    this.midEnv *= Math.exp(-dtSec / 0.22);
    this.vocalPeak += (Math.max(0.18, this.latestVocalRaw) - this.vocalPeak) * expAlpha(dtSec, 1.8);
    this.updateVocalThreshold(this.latestVocalRaw);
  }

  private updateVocalThreshold(vocalRaw: number): void {
    const dynamicRange = Math.max(0.08, this.vocalPeak - this.quietFloor);
    this.activeThreshold = Math.max(
      MIN_VOCAL_GATE,
      this.quietFloor + dynamicRange * 0.28,
      this.vocalPeak * 0.44,
    );

    const wasActive = this.vocalActive;
    const spikeOnset = vocalRaw >= this.activeThreshold * 1.1
      && (vocalRaw - this.midEnv) > Math.max(0.055, dynamicRange * 0.18);
    if (wasActive) {
      this.vocalActive = this.fastEnv >= this.activeThreshold * 0.84 && this.fastEnv >= MIN_VOCAL_GATE;
    } else {
      this.vocalActive = this.fastEnv >= this.activeThreshold || spikeOnset;
    }

    if (!wasActive && this.vocalActive) {
      this.onsetPending = true;
    }
  }

  private recalibrateForTrackSwitch(nowMs: number): void {
    const stalePacket = this.prevSampleMs <= 0 || nowMs - this.prevSampleMs > 5;
    if (stalePacket) {
      this.prevSampleMs = 0;
      this.decayClockMs = 0;
      this.latestVocalRaw = 0;
      this.fastEnv = 0;
      this.midEnv = 0;
    } else {
      this.fastEnv = this.latestVocalRaw;
      this.midEnv = this.latestVocalRaw;
    }
    this.quietFloor = 0.05;
    this.vocalPeak = 0.2;
    this.vocalActive = false;
    this.onsetPending = false;
    this.updateVocalThreshold(this.latestVocalRaw);
  }

  private stabilizePosition(lineKey: string, posSec: number, isPlaying: boolean): number {
    const backwardScrub = posSec < this.monotonicClockPos - 0.18;
    const forwardJump = posSec - this.monotonicClockPos > SEEK_JUMP_THRESHOLD_SEC;
    if (!isPlaying || this.monotonicClockKey !== lineKey || backwardScrub || forwardJump) {
      this.monotonicClockKey = lineKey;
      this.monotonicClockPos = posSec;
      return posSec;
    }
    this.monotonicClockPos = Math.max(posSec, this.monotonicClockPos);
    return this.monotonicClockPos;
  }

  private syncLineAnchor(lineKey: string, words: readonly LyricWord[], posSec: number): void {
    this.lineKey = lineKey;
    this.cursor = resolveClockCursor(words, posSec);
    this.lastPosSec = posSec;
    this.wordEnteredPosSec = posSec;
    this.wordHadVocalSec = 0;
    this.gapHeldSec = 0;
    this.dipDurationSec = 0;
    this.deepDipDurationSec = 0;
    this.lastOnsetSnapPosSec = -Infinity;
    this.onsetPending = false;
  }
}
