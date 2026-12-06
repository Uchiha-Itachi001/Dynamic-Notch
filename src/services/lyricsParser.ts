import { extractArtistTokens, isGenericArtist, normaliseSearchText, stripTrackTitleExtras } from "./mediaMetadata.ts";

export interface LyricLine {
  timeSec: number;
  text: string;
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
const LRC_OFFSET_PATTERN = /^\s*\[offset:\s*([+-]?\d+)\s*\]\s*$/i;

export function parseLrc(raw: string): LyricLine[] {
  if (!raw || !raw.trim()) return [];
  let offsetSec = 0;
  const parsed: LyricLine[] = [];

  for (const rawLine of raw.split(/\r?\n/)) {
    const offsetMatch = rawLine.match(LRC_OFFSET_PATTERN);
    if (offsetMatch) {
      const offsetMs = Number(offsetMatch[1]);
      if (Number.isFinite(offsetMs)) offsetSec = offsetMs / 1000;
      continue;
    }

    const timestamps: number[] = [];
    LRC_TAG_PATTERN.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = LRC_TAG_PATTERN.exec(rawLine)) !== null) {
      const minutes = Number(match[1]);
      const seconds = Number(match[2]);
      const frac = match[3] ? Number(`0.${match[3]}`) : 0;
      if (Number.isFinite(minutes) && Number.isFinite(seconds) && Number.isFinite(frac)) {
        timestamps.push(Math.max(0, Math.round((minutes * 60 + seconds + frac - offsetSec) * 1000) / 1000));
      }
    }

    if (timestamps.length === 0) continue;
    const text = rawLine.replace(LRC_TAG_PATTERN, "").trim();
    if (!text) continue;

    for (const timeSec of timestamps) {
      parsed.push({ timeSec, text });
    }
  }

  parsed.sort((a, b) => a.timeSec - b.timeSec);
  return parsed;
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
    if (!best || score > best.score) {
      best = { result: parsed, score };
    }
  }
  return best?.result ?? null;
}
