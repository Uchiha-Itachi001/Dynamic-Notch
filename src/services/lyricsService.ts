import { notchStorage } from "./notchStorage.ts";
import { tauriBridge } from "./tauriBridge.ts";
import {
  cleanArtistName,
  cleanTrackTitleForSearch,
  normaliseSearchText,
  splitArtistAndTitle,
  splitCollaborators,
  stripTrackTitleExtras,
} from "./mediaMetadata.ts";
import {
  LrclibRecord,
  LyricsTrackResult,
  parsePlainLyrics,
  selectBestLyricsMatch,
  toLyricsResult,
} from "./lyricsParser.ts";

export type LyricsLookupResponse =
  | { status: "found"; lyrics: LyricsTrackResult }
  | { status: "not_found" }
  | { status: "error" };

const LRCLIB_BASE = "https://lrclib.net/api";
const LYRICS_OVH_BASE = "https://api.lyrics.ovh/v1";
const REQUEST_TIMEOUT_MS = 6_500;
const MAX_MEM_CACHE = 60;
const MAX_PERSISTED_ENTRIES = 25;
const STORAGE_KEY = "notch_lyrics_cache_v2";
const STORAGE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const FAILURE_CACHE_TTL_MS = 2 * 60 * 1000;

const memoryCache = new Map<string, LyricsTrackResult>();
const restoredCache = new Map<string, LyricsTrackResult>();
const legacyLineFallbacks = new Map<string, LyricsTrackResult>();
const failedRequestsUntil = new Map<string, number>();
const inFlightRequests = new Map<string, { promise: Promise<LyricsLookupResponse>; signal?: AbortSignal }>();

function trimMap<T>(map: Map<string, T>, maxEntries: number): void {
  while (map.size > maxEntries) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) return;
    map.delete(oldest);
  }
}

export function makeLyricsCacheKey(title: string, artist: string): string {
  const parsed = splitArtistAndTitle(title, artist);
  const cleanTitle = normaliseSearchText(stripTrackTitleExtras(parsed.title));
  const cleanArtist = normaliseSearchText(parsed.artist);
  return `${cleanTitle}__${cleanArtist}`;
}

function isValidLyricsResult(value: unknown): value is LyricsTrackResult {
  if (!value || typeof value !== "object") return false;
  const record = value as Record<string, unknown>;
  return Array.isArray(record.syncedLines)
    && Array.isArray(record.plainLines)
    && typeof record.instrumental === "boolean"
    && (record.source === "lrclib" || record.source === "ytm" || record.source === "lyrics.ovh");
}

function persistLyrics(key: string, lyrics: LyricsTrackResult): void {
  try {
    const raw = notchStorage.getItem(STORAGE_KEY);
    const data: Record<string, { lyrics: LyricsTrackResult; time: number; verifiedWordCues?: boolean }> = raw ? JSON.parse(raw) : {};
    data[key] = { lyrics, time: Date.now(), verifiedWordCues: true };
    const entries = Object.entries(data)
      .filter(([, item]) => item && Number.isFinite(item.time) && isValidLyricsResult(item.lyrics))
      .sort((a, b) => b[1].time - a[1].time)
      .slice(0, MAX_PERSISTED_ENTRIES);
    notchStorage.setItem(STORAGE_KEY, JSON.stringify(Object.fromEntries(entries)));
  } catch {
    // Storage persistence is optional; memory cache stays active.
  }
}

function restorePersistedCache(): void {
  try {
    const raw = notchStorage.getItem(STORAGE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw) as Record<string, { lyrics?: unknown; time?: unknown; verifiedWordCues?: boolean }>;
    const now = Date.now();
    for (const [key, item] of Object.entries(parsed)) {
      if (
        item
        && typeof item.time === "number"
        && item.time <= now
        && now - item.time < STORAGE_TTL_MS
        && isValidLyricsResult(item.lyrics)
      ) {
        // Older caches also stored interpolated words. Keep their lines available until a fresh lookup.
        if (item.verifiedWordCues !== true && item.lyrics.syncedLines.some((line) => line.words?.length)) {
          legacyLineFallbacks.set(key, {
            ...item.lyrics,
            syncedLines: item.lyrics.syncedLines.map(({ words: _words, ...line }) => line),
          });
          trimMap(legacyLineFallbacks, MAX_PERSISTED_ENTRIES);
          continue;
        }
        restoredCache.set(key, item.lyrics);
        trimMap(restoredCache, MAX_PERSISTED_ENTRIES);
      }
    }
  } catch {
    // Ignore corrupted storage cache entries.
  }
}

restorePersistedCache();

function cacheLyrics(key: string, lyrics: LyricsTrackResult): void {
  memoryCache.delete(key);
  memoryCache.set(key, lyrics);
  trimMap(memoryCache, MAX_MEM_CACHE);
  restoredCache.delete(key);
  legacyLineFallbacks.delete(key);
  persistLyrics(key, lyrics);
}

type FetchOutcome =
  | { ok: true; data: unknown }
  | { ok: false; notFound: boolean; aborted: boolean };

async function fetchJson(url: string, signal?: AbortSignal): Promise<FetchOutcome> {
  if (signal?.aborted) return { ok: false, notFound: false, aborted: true };
  const controller = new AbortController();
  const abort = () => controller.abort();
  const timer = window.setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  signal?.addEventListener("abort", abort, { once: true });

  try {
    const response = await fetch(url, {
      signal: controller.signal,
      credentials: "omit",
      cache: "force-cache",
      headers: { Accept: "application/json" },
    });
    if (response.status === 404) {
      return { ok: false, notFound: true, aborted: false };
    }
    if (!response.ok) {
      return { ok: false, notFound: false, aborted: false };
    }
    return { ok: true, data: await response.json() as unknown };
  } catch {
    return { ok: false, notFound: false, aborted: Boolean(signal?.aborted) };
  } finally {
    window.clearTimeout(timer);
    signal?.removeEventListener("abort", abort);
  }
}

type QueryOutcome = { result: LyricsTrackResult | null; hadNetworkError: boolean };

async function queryGetEndpoint(
  trackName: string,
  artistName: string,
  albumName: string,
  durationSec: number,
  signal?: AbortSignal,
): Promise<QueryOutcome> {
  const params = new URLSearchParams({
    track_name: trackName,
    artist_name: artistName,
  });
  if (albumName) params.set("album_name", albumName);
  if (durationSec > 0) params.set("duration", String(Math.round(durationSec)));

  const res = await fetchJson(`${LRCLIB_BASE}/get?${params.toString()}`, signal);
  if (!res.ok) {
    return { result: null, hadNetworkError: !res.notFound && !res.aborted };
  }
  const parsed = res.data && typeof res.data === "object" ? toLyricsResult(res.data as LrclibRecord) : null;
  return { result: parsed, hadNetworkError: false };
}

async function querySearchEndpoint(
  params: URLSearchParams,
  wantedTitle: string,
  wantedArtist: string,
  durationSec: number,
  signal?: AbortSignal,
): Promise<QueryOutcome> {
  const res = await fetchJson(`${LRCLIB_BASE}/search?${params.toString()}`, signal);
  if (!res.ok) {
    return { result: null, hadNetworkError: !res.notFound && !res.aborted };
  }
  if (!Array.isArray(res.data)) {
    return { result: null, hadNetworkError: false };
  }
  return {
    result: selectBestLyricsMatch(res.data as LrclibRecord[], wantedTitle, wantedArtist, durationSec),
    hadNetworkError: false,
  };
}

async function queryYtmFallback(
  title: string,
  artist: string,
  durationSec: number,
  signal?: AbortSignal,
): Promise<LyricsTrackResult | null> {
  if (signal?.aborted) return null;
  const payload = await tauriBridge.fetchYtmLyrics(title, artist);
  if (!payload || signal?.aborted) return null;

  const syncedLines = (payload.synced_lines ?? [])
    .filter((line) => Number.isFinite(line.time_sec) && line.text.trim().length > 0)
    .map((line) => ({ timeSec: line.time_sec, endSec: line.end_sec ?? undefined, text: line.text.trim() }))
    .sort((a, b) => a.timeSec - b.timeSec);
  const plainLines = parsePlainLyrics(payload.plain_lyrics ?? "");

  if (syncedLines.length === 0 && plainLines.length === 0) return null;
  return {
    trackName: payload.track_name || title,
    artistName: payload.artist_name || artist,
    albumName: "",
    durationSec: durationSec > 0 ? Math.round(durationSec) : 0,
    instrumental: false,
    syncedLines,
    plainLines,
    source: "ytm",
  };
}

async function queryLyricsOvhFallback(
  title: string,
  artists: string[],
  durationSec: number,
  signal?: AbortSignal,
): Promise<QueryOutcome> {
  let hadNetworkError = false;
  for (const artist of artists) {
    if (!artist || signal?.aborted) continue;
    const url = `${LYRICS_OVH_BASE}/${encodeURIComponent(artist)}/${encodeURIComponent(title)}`;
    const res = await fetchJson(url, signal);
    if (!res.ok) {
      if (!res.notFound && !res.aborted) hadNetworkError = true;
      continue;
    }
    const rawLyrics = res.data && typeof res.data === "object"
      ? (res.data as { lyrics?: unknown }).lyrics
      : undefined;
    if (typeof rawLyrics === "string" && rawLyrics.trim()) {
      const plainLines = parsePlainLyrics(rawLyrics);
      if (plainLines.length > 0) {
        return {
          result: {
            trackName: title,
            artistName: artist,
            albumName: "",
            durationSec: durationSec > 0 ? Math.round(durationSec) : 0,
            instrumental: false,
            syncedLines: [],
            plainLines,
            source: "lyrics.ovh",
          },
          hadNetworkError: false,
        };
      }
    }
  }
  return { result: null, hadNetworkError };
}

export const lyricsService = {
  getCached(title: string, artist: string): LyricsTrackResult | null {
    if (!title.trim()) return null;
    const key = makeLyricsCacheKey(title, artist);
    const inMem = memoryCache.get(key);
    if (inMem) {
      memoryCache.delete(key);
      memoryCache.set(key, inMem);
      return inMem;
    }
    const restored = restoredCache.get(key);
    if (restored) {
      memoryCache.set(key, restored);
      trimMap(memoryCache, MAX_MEM_CACHE);
      restoredCache.delete(key);
      return restored;
    }
    if (typeof navigator !== "undefined" && !navigator.onLine) return legacyLineFallbacks.get(key) ?? null;
    return null;
  },

  clearFailedLookup(title: string, artist: string): void {
    failedRequestsUntil.delete(makeLyricsCacheKey(title, artist));
  },

  async fetchLyrics(
    params: {
      title: string;
      artist: string;
      album?: string;
      durationSec?: number;
      force?: boolean;
    },
    signal?: AbortSignal,
  ): Promise<LyricsLookupResponse> {
    const rawTitle = params.title.trim();
    const rawArtist = params.artist.trim();
    const album = params.album?.trim() ?? "";
    const durationSec = params.durationSec && Number.isFinite(params.durationSec) ? params.durationSec : 0;

    if (!rawTitle || signal?.aborted) return { status: "not_found" };

    const key = makeLyricsCacheKey(rawTitle, rawArtist);
    if (!params.force) {
      const cached = this.getCached(rawTitle, rawArtist);
      if (cached) return { status: "found", lyrics: cached };

      const retryAt = failedRequestsUntil.get(key);
      if (retryAt && retryAt > Date.now()) return { status: "not_found" };
    } else {
      failedRequestsUntil.delete(key);
    }

    if (typeof navigator !== "undefined" && !navigator.onLine) {
      return { status: "error" };
    }

    const existingInFlight = inFlightRequests.get(key);
    if (existingInFlight && !existingInFlight.signal?.aborted) {
      return existingInFlight.promise;
    }

    const parsed = splitArtistAndTitle(rawTitle, rawArtist);
    const strippedTitle = stripTrackTitleExtras(parsed.title) || parsed.title;
    const cleanedRawTitle = cleanTrackTitleForSearch(rawTitle);
    const fullArtist = cleanArtistName(parsed.artist);
    const collaborators = splitCollaborators(fullArtist);
    const primaryArtist = collaborators[0] ?? fullArtist;

    const runLookup = async (): Promise<LyricsLookupResponse> => {
      let fallbackResult: LyricsTrackResult | null = null;
      let anyNetworkError = false;
      let anySuccessResponse = false;

      const acceptOutcome = (outcome: QueryOutcome): LyricsTrackResult | null => {
        if (outcome.hadNetworkError) anyNetworkError = true;
        else anySuccessResponse = true;
        if (!outcome.result) return null;
        if (outcome.result.syncedLines.length > 0) {
          cacheLyrics(key, outcome.result);
          failedRequestsUntil.delete(key);
          return outcome.result;
        }
        fallbackResult ??= outcome.result;
        return null;
      };

      const steps: Array<() => Promise<QueryOutcome>> = [];
      if (parsed.title && fullArtist) {
        steps.push(() => queryGetEndpoint(parsed.title, fullArtist, album, durationSec, signal));
      }
      if (strippedTitle && primaryArtist && (primaryArtist !== fullArtist || strippedTitle !== parsed.title)) {
        steps.push(() => queryGetEndpoint(strippedTitle, primaryArtist, "", durationSec, signal));
      }
      if (strippedTitle && primaryArtist) {
        steps.push(
          () => querySearchEndpoint(
            new URLSearchParams({ track_name: strippedTitle, artist_name: primaryArtist }),
            strippedTitle,
            fullArtist,
            durationSec,
            signal,
          ),
          () => querySearchEndpoint(
            new URLSearchParams({ q: `${primaryArtist} ${strippedTitle}` }),
            strippedTitle,
            fullArtist,
            durationSec,
            signal,
          ),
        );
      }
      if (strippedTitle) {
        steps.push(
          () => querySearchEndpoint(
            new URLSearchParams({ track_name: strippedTitle }),
            strippedTitle,
            fullArtist,
            durationSec,
            signal,
          ),
          () => querySearchEndpoint(
            new URLSearchParams({ q: strippedTitle }),
            strippedTitle,
            fullArtist,
            durationSec,
            signal,
          ),
        );
      }
      if (fullArtist && cleanedRawTitle && cleanedRawTitle !== strippedTitle) {
        const rawStripped = stripTrackTitleExtras(cleanedRawTitle) || cleanedRawTitle;
        steps.push(() => querySearchEndpoint(
          new URLSearchParams({ q: rawStripped }),
          rawStripped,
          "",
          durationSec,
          signal,
        ));
      }

      for (const step of steps) {
        const outcome = await step();
        if (signal?.aborted) return { status: "not_found" };
        const synced = acceptOutcome(outcome);
        if (synced) return { status: "found", lyrics: synced };
      }

      const cachedLines = legacyLineFallbacks.get(key);
      if (cachedLines) {
        memoryCache.set(key, cachedLines);
        trimMap(memoryCache, MAX_MEM_CACHE);
        return { status: "found", lyrics: cachedLines };
      }
      if (fallbackResult) {
        cacheLyrics(key, fallbackResult);
        failedRequestsUntil.delete(key);
        return { status: "found", lyrics: fallbackResult };
      }

      // Stage 2: YouTube Music InnerTube fallback via native Tauri backend.
      const ytmResult = await queryYtmFallback(strippedTitle || parsed.title, primaryArtist || fullArtist, durationSec, signal);
      if (signal?.aborted) return { status: "not_found" };
      if (ytmResult) {
        cacheLyrics(key, ytmResult);
        failedRequestsUntil.delete(key);
        return { status: "found", lyrics: ytmResult };
      }

      // Stage 3: Lyrics.ovh plain-lyrics fallback.
      const artistCandidates = Array.from(new Set([primaryArtist, fullArtist].filter(Boolean)));
      if (strippedTitle && artistCandidates.length > 0) {
        const ovhOutcome = await queryLyricsOvhFallback(strippedTitle, artistCandidates, durationSec, signal);
        if (signal?.aborted) return { status: "not_found" };
        if (ovhOutcome.hadNetworkError) anyNetworkError = true;
        else anySuccessResponse = true;
        if (ovhOutcome.result) {
          cacheLyrics(key, ovhOutcome.result);
          failedRequestsUntil.delete(key);
          return { status: "found", lyrics: ovhOutcome.result };
        }
      }

      if (!signal?.aborted) {
        if (anyNetworkError && !anySuccessResponse) {
          return { status: "error" };
        }
        failedRequestsUntil.set(key, Date.now() + FAILURE_CACHE_TTL_MS);
        trimMap(failedRequestsUntil, MAX_MEM_CACHE);
      }
      return { status: "not_found" };
    };

    const request = runLookup();
    const entry = { promise: request, signal };
    inFlightRequests.set(key, entry);
    try {
      return await request;
    } finally {
      if (inFlightRequests.get(key) === entry) {
        inFlightRequests.delete(key);
      }
    }
  },
};
