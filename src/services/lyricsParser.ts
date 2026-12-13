import { extractArtistTokens, isGenericArtist, normaliseSearchText, stripTrackTitleExtras } from "./mediaMetadata.ts";

export interface LyricWord {
  timeSec: number;
  endSec: number;
  text: string;
}

export interface LyricLine {
  timeSec: number;
  endSec?: number;
  text: string;
  words?: LyricWord[];
}

export type LyricsSource = "lrclib" | "ytm" | "lyrics.ovh";

export interface LyricsTrackResult {
  trackName: string;
  artistName: string;
  albumName: string;
  durationSec: number;
  instrumental: boolean;
  syncedLines: LyricLine[];
  plainLines: string[];
  source: LyricsSource;
}

export interface LrclibRecord {
  id?: unknown;
  trackName?: unknown;
  artistName?: unknown;
  albumName?: unknown;
  duration?: unknown;
  instrumental?: unknown;
  plainLyrics?: unknown;
  syncedLyrics?: unknown;
}

const LRC_TAG_PATTERN = /\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]/g;
const ENHANCED_WORD_PATTERN = /<(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?>/g;
const LRC_OFFSET_PATTERN = /^\s*\[offset:\s*([+-]?\d+)\s*\]\s*$/i;

function roundMs(seconds: number): number {
  return Math.max(0, Math.round(seconds * 1000) / 1000);
}

function parseTimestampMatch(minStr: string, secStr: string, fracStr: string | undefined, offsetSec: number): number | null {
  const minutes = Number(minStr);
  const seconds = Number(secStr);
  const frac = fracStr ? Number(`0.${fracStr}`) : 0;
  if (!Number.isFinite(minutes) || !Number.isFinite(seconds) || !Number.isFinite(frac)) {
    return null;
  }
  return roundMs(minutes * 60 + seconds + frac - offsetSec);
}

function distributeWords(tokens: string[], start: number, end: number): LyricWord[] {
  // Bound the weights so short words remain readable in spans without individual cues.
  const weights = tokens.map((token) => 1 + 0.16 * Math.min(7, token.replace(/[^\p{L}\p{N}]/gu, "").length));
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  let cursor = start;
  return tokens.map((text, i) => {
    const timeSec = roundMs(cursor);
    cursor += (end - start) * weights[i] / total;
    return { timeSec, endSec: roundMs(cursor), text };
  });
}

function parseEnhancedWords(body: string, lineStart: number, offsetSec: number): LyricWord[] | undefined {
  ENHANCED_WORD_PATTERN.lastIndex = 0;
  const matches = [{ index: 0, end: 0, timeSec: lineStart }];
  let match: RegExpExecArray | null;
  while ((match = ENHANCED_WORD_PATTERN.exec(body)) !== null) {
    const timeSec = parseTimestampMatch(match[1], match[2], match[3], offsetSec);
    if (timeSec !== null) {
      if (matches.length > 1 && timeSec < matches[matches.length - 1].timeSec) return undefined;
      matches.push({ index: match.index, end: match.index + match[0].length, timeSec });
    }
  }
  if (matches.length === 1) return undefined;

  const words: LyricWord[] = [];
  for (let i = 0; i < matches.length; i += 1) {
    const start = matches[i].end;
    const stop = i + 1 < matches.length ? matches[i + 1].index : body.length;
    const chunk = body.slice(start, stop).trim();
    if (!chunk) continue;
    // A timestamp shared by several words is a phrase cue, not a word onset.
    if (/\s/.test(chunk)) return undefined;
    const timeSec = matches[i].timeSec;
    const endSec = matches[i + 1]?.timeSec ?? roundMs(timeSec + 0.6);
    if (endSec <= timeSec) return undefined;
    words.push({ text: chunk, timeSec, endSec });
  }
  if (words.length === 0) return undefined;
  return words;
}

export function parseLrc(raw: string): LyricLine[] {
  if (!raw || !raw.trim()) return [];
  const rawLines = raw.split(/\r?\n/);
  const offsetLine = rawLines.find((line) => LRC_OFFSET_PATTERN.test(line));
  const offsetSec = Number(offsetLine?.match(LRC_OFFSET_PATTERN)?.[1] ?? 0) / 1000;
  const parsed: LyricLine[] = [];

  for (const rawLine of rawLines) {
    const timestamps: number[] = [];
    LRC_TAG_PATTERN.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = LRC_TAG_PATTERN.exec(rawLine)) !== null) {
      const timeSec = parseTimestampMatch(match[1], match[2], match[3], offsetSec);
      if (timeSec !== null) timestamps.push(timeSec);
    }

    if (timestamps.length === 0) continue;
    const body = rawLine.replace(LRC_TAG_PATTERN, "").trim();
    const words = parseEnhancedWords(body, timestamps[0], offsetSec);
    const text = body.replace(ENHANCED_WORD_PATTERN, "").replace(/\s{2,}/g, " ").trim();
    if (!text) continue;

    for (const timeSec of timestamps) {
      const shift = timeSec - timestamps[0];
      const lineWords = shift === 0 ? words : words?.map((word) => ({
        ...word, timeSec: roundMs(word.timeSec + shift), endSec: roundMs(word.endSec + shift),
      }));
      parsed.push(lineWords ? { timeSec, text, words: lineWords } : { timeSec, text });
    }
  }

  parsed.sort((a, b) => a.timeSec - b.timeSec);
  return parsed;
}

export function resolveLineWordTimings(
  lines: readonly LyricLine[],
  lineIndex: number,
  trackDurationSec?: number,
): LyricWord[] {
  const line = lines[lineIndex];
  if (!line || !line.text.trim()) return [];
  if (line.words && line.words.length > 0) return line.words;

  const tokens = line.text.trim().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return [];

  const tStart = line.timeSec;
  const hasNext = lineIndex + 1 < lines.length;
  if (line.endSec !== undefined && Number.isFinite(line.endSec) && line.endSec > tStart) {
    const end = Math.min(line.endSec, lines[lineIndex + 1]?.timeSec ?? Infinity);
    return distributeWords(tokens, tStart, end);
  }
  const rawGap = hasNext
    ? Math.max(0, lines[lineIndex + 1].timeSec - tStart)
    : trackDurationSec && trackDurationSec > tStart
      ? Math.min(8, trackDurationSec - tStart)
      : Math.max(1.5, tokens.length * 0.45);

  // Only cap genuine long instrumental breaks (>6.5s); normal lines fill their natural bar smoothly.
  const soloThreshold = Math.max(6.5, tokens.length * 0.95);
  const soloCap = Math.max(2.2, tokens.length * 0.65);
  const vocalSpan = hasNext
    ? (rawGap > soloThreshold ? Math.min(rawGap * 0.92, soloCap) : rawGap * 0.92)
    : Math.min(rawGap, Math.max(1.8, tokens.length * 0.5));

  return distributeWords(tokens, tStart, tStart + vocalSpan);
}

export function parsePlainLyrics(raw: string): string[] {
  if (!raw || !raw.trim()) return [];
  const lines: string[] = [];
  for (const rawLine of raw.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed) {
      if (lines.length > 0 && lines[lines.length - 1] !== "") {
        lines.push("");
      }
      continue;
    }
    lines.push(trimmed);
  }
  while (lines.length > 0 && lines[lines.length - 1] === "") {
    lines.pop();
  }
  return lines;
}

export type LyricLineRole = "past" | "active" | "upcoming";

export interface LyricLineDepth {
  role: LyricLineRole;
  distance: number;
}

const MAX_LYRIC_BLUR_DISTANCE = 4;

/** Classifies a lyric line's temporal role and clamped distance tier for depth-of-field blur. */
export function getLyricLineDepth(index: number, activeIndex: number): LyricLineDepth {
  if (activeIndex < 0) {
    return {
      role: "upcoming",
      distance: Math.min(MAX_LYRIC_BLUR_DISTANCE, Math.max(0, index)),
    };
  }
  const delta = index - activeIndex;
  if (delta === 0) {
    return { role: "active", distance: 0 };
  }
  return {
    role: delta < 0 ? "past" : "upcoming",
    distance: Math.min(MAX_LYRIC_BLUR_DISTANCE, Math.abs(delta)),
  };
}

export function findActiveLyricIndex(lines: readonly LyricLine[], positionSec: number): number {
  if (lines.length === 0 || !Number.isFinite(positionSec) || positionSec < lines[0].timeSec) {
    return -1;
  }

  let low = 0;
  let high = lines.length - 1;
  let result = 0;

  while (low <= high) {
    const mid = (low + high) >> 1;
    if (lines[mid].timeSec <= positionSec) {
      result = mid;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }
  return result;
}

export function toLyricsResult(record: LrclibRecord, source: LyricsSource = "lrclib"): LyricsTrackResult | null {
  const syncedRaw = typeof record.syncedLyrics === "string" ? record.syncedLyrics : "";
  const plainRaw = typeof record.plainLyrics === "string" ? record.plainLyrics : "";
  const syncedLines = parseLrc(syncedRaw);
  const plainLines = parsePlainLyrics(plainRaw);
  const instrumental = record.instrumental === true;

  if (!instrumental && syncedLines.length === 0 && plainLines.length === 0) {
    return null;
  }

  return {
    trackName: typeof record.trackName === "string" ? record.trackName.trim() : "",
    artistName: typeof record.artistName === "string" ? record.artistName.trim() : "",
    albumName: typeof record.albumName === "string" ? record.albumName.trim() : "",
    durationSec: typeof record.duration === "number" && Number.isFinite(record.duration)
      ? Math.max(0, Math.round(record.duration))
      : 0,
    instrumental,
    syncedLines,
    plainLines,
    source,
  };
}

function scoreArtistMatch(wantedArtist: string, candidateArtist: string): number {
  const wantedTokens = extractArtistTokens(wantedArtist);
  if (wantedTokens.length === 0) return 0;

  const candidateTokens = extractArtistTokens(candidateArtist);
  if (candidateTokens.length === 0) return 0;

  const normWanted = normaliseSearchText(wantedTokens.join(""));
  const normCandidate = normaliseSearchText(candidateTokens.join(""));
  if (normWanted && normWanted === normCandidate) return 8;

  const candidateSet = new Set(candidateTokens);
  let overlap = 0;
  for (const token of wantedTokens) {
    if (candidateSet.has(token)) overlap += 1;
  }

  if (overlap === 0) return -1;
  if (overlap === wantedTokens.length || overlap === candidateTokens.length) return 6;
  return overlap >= 2 ? 4 : 2;
}

function scoreLyricsCandidate(
  candidate: LrclibRecord,
  parsed: LyricsTrackResult,
  wantedTitle: string,
  wantedArtist: string,
  durationSec?: number,
): number {
  const normWantedTitle = normaliseSearchText(stripTrackTitleExtras(wantedTitle));
  const normCandidateTitle = normaliseSearchText(stripTrackTitleExtras(parsed.trackName));
  if (!normWantedTitle || !normCandidateTitle) return -1;

  let titleScore = 0;
  if (normWantedTitle === normCandidateTitle) {
    titleScore = 10;
  } else if (normWantedTitle.includes(normCandidateTitle) || normCandidateTitle.includes(normWantedTitle)) {
    titleScore = 5;
  } else {
    return -1;
  }

  let score = titleScore;
  if (!isGenericArtist(wantedArtist)) {
    const artistScore = scoreArtistMatch(wantedArtist, parsed.artistName);
    if (artistScore < 0) return -1;
    score += artistScore;
  }

  const candidateDuration = typeof candidate.duration === "number" && Number.isFinite(candidate.duration)
    ? candidate.duration
    : 0;
  if (durationSec && durationSec > 0 && candidateDuration > 0) {
    const diff = Math.abs(candidateDuration - durationSec);
    if (diff <= 3) score += 5;
    else if (diff <= 8) score += 3;
    else if (diff <= 20) score += 1;
    else if (diff > 35) score -= 4;
  }

  if (parsed.syncedLines.length > 0) score += 4;
  else if (parsed.plainLines.length > 0) score += 1;

  return score;
}

export function selectBestLyricsMatch(
  candidates: readonly LrclibRecord[],
  title: string,
  artist: string,
  durationSec?: number,
): LyricsTrackResult | null {
  let best: { result: LyricsTrackResult; score: number } | null = null;
  for (const candidate of candidates) {
    const parsed = toLyricsResult(candidate);
    if (!parsed) continue;
    const score = scoreLyricsCandidate(candidate, parsed, title, artist, durationSec);
    if (score < 5) continue;
    const preferWordCues = best && score === best.score && parsed.syncedLines.some((line) => line.words?.length)
      && !best.result.syncedLines.some((line) => line.words?.length);
    if (!best || score > best.score || preferWordCues) {
      best = { result: parsed, score };
    }
  }
  return best?.result ?? null;
}
