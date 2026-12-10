import { notchStorage } from "./notchStorage.ts";
import { cleanTrackTitleForSearch, isGenericArtist, normaliseSearchText } from "./mediaMetadata.ts";
import { pickDominantThemeFromRgba } from "./coverColor.ts";
import { TrackColorTheme } from "../types";

export { cleanTrackTitleForSearch };

const MAX_MEM_CACHE = 80;
const MAX_ART_CHARACTERS = 12_000_000;
const MAX_PERSISTED_ENTRIES = 50;
const STORAGE_KEY = "notch_album_art_cache_v1";
const STORAGE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const FAILURE_CACHE_TTL_MS = 2 * 60 * 1000;
const MAX_DATA_ART_LENGTH = 6_000_000;
const ART_REQUEST_TIMEOUT_MS = 5_500;

const artCache = new Map<string, string>();
const restoredUrls = new Map<string, string>();
const colorCache = new Map<string, TrackColorTheme>();
const extractedArtworkColorCache = new Map<string, TrackColorTheme>();
const inFlightColorRequests = new Map<string, Promise<TrackColorTheme | null>>();
const inFlightRequests = new Map<string, { promise: Promise<string | null>; signal?: AbortSignal }>();
const failedRequestsUntil = new Map<string, number>();
function makeCacheKey(title: string, artist: string): string {
  return `${normaliseSearchText(cleanTrackTitleForSearch(title))}__${normaliseSearchText(artist)}`;
}

function isAllowedArtworkUrl(value: string): boolean {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:") return false;
    const host = url.hostname.toLocaleLowerCase();
    return host === "mzstatic.com" || host.endsWith(".mzstatic.com")
      || host === "dzcdn.net" || host.endsWith(".dzcdn.net");
  } catch {
    return false;
  }
}

function isAllowedArtwork(value: string): boolean {
  if (!/^data:/i.test(value)) return isAllowedArtworkUrl(value);
  return value.length <= MAX_DATA_ART_LENGTH
    && /^data:image\/(?:jpeg|jpg|png|webp);base64,[a-z0-9+/=\s]+$/i.test(value);
}

function trimCache<T>(cache: Map<string, T>, maxEntries: number): void {
  while (cache.size > maxEntries) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) return;
    cache.delete(oldest);
  }
}

// Embedded covers can be several megabytes, including when used as a theme lookup key.
function trimArtworkCache<T>(cache: Map<string, T>, lengthOf: (key: string, value: T) => number): void {
  trimCache(cache, MAX_MEM_CACHE);
  let characters = 0;
  for (const [key, value] of cache) characters += lengthOf(key, value);
  for (const [key, value] of cache) {
    if (characters <= MAX_ART_CHARACTERS) break;
    cache.delete(key);
    characters -= lengthOf(key, value);
  }
}

function cacheTrackTheme(key: string, theme: TrackColorTheme): void {
  colorCache.set(key, theme);
  trimCache(colorCache, MAX_MEM_CACHE);
}

function persistToStorage(key: string, url: string): void {
  if (!isAllowedArtworkUrl(url)) return;

  try {
    const raw = notchStorage.getItem(STORAGE_KEY);
    const data: Record<string, { url: string; time: number }> = raw ? JSON.parse(raw) : {};
    data[key] = { url, time: Date.now() };

    const entries = Object.entries(data)
      .filter(([, item]) => Number.isFinite(item.time) && isAllowedArtworkUrl(item.url))
      .sort((a, b) => b[1].time - a[1].time)
      .slice(0, MAX_PERSISTED_ENTRIES);

    notchStorage.setItem(STORAGE_KEY, JSON.stringify(Object.fromEntries(entries)));
  } catch {
    // Storage is an optional optimization. The in-memory cache remains usable.
  }
}

function cacheArtwork(key: string, artwork: string): void {
  if (artCache.get(key) === artwork) {
    artCache.delete(key);
    artCache.set(key, artwork);
    return;
  }
  if (!isAllowedArtwork(artwork)) return;
  artCache.delete(key);
  artCache.set(key, artwork);
  trimArtworkCache(artCache, (_key, value) => value.length);

  if (artwork.startsWith("https://")) {
    persistToStorage(key, artwork);
  }
}

try {
  const stored = notchStorage.getItem(STORAGE_KEY);
  if (stored) {
    const parsed = JSON.parse(stored) as Record<string, { url?: unknown; time?: unknown }>;
    const now = Date.now();
    for (const [key, item] of Object.entries(parsed)) {
      if (
        typeof item.url === "string"
        && typeof item.time === "number"
        && item.time <= now
        && now - item.time < STORAGE_TTL_MS
        && isAllowedArtworkUrl(item.url)
      ) {
        // A persisted URL can outlive the browser's image cache.
        restoredUrls.set(key, item.url);
        trimCache(restoredUrls, MAX_PERSISTED_ENTRIES);
      }
    }
  }
} catch {
  // Start with an empty cache if a previous version left invalid storage behind.
}

// Track title cleaning is shared via ./mediaMetadata.ts

interface ItunesResult {
  artworkUrl100?: unknown;
  trackName?: unknown;
  artistName?: unknown;
}

interface DeezerResult {
  title?: unknown;
  artist?: { name?: unknown };
  album?: { cover_big?: unknown; cover_medium?: unknown };
}

function matchScore(candidateTitle: unknown, candidateArtist: unknown, title: string, artist: string): number {
  const wantedTitle = normaliseSearchText(cleanTrackTitleForSearch(title));
  const resultTitle = typeof candidateTitle === "string"
    ? normaliseSearchText(cleanTrackTitleForSearch(candidateTitle))
    : "";
  const wantedArtist = isGenericArtist(artist) ? "" : normaliseSearchText(artist);
  const resultArtist = typeof candidateArtist === "string" ? normaliseSearchText(candidateArtist) : "";

  let score = 0;
  if (wantedTitle && resultTitle) {
    score += wantedTitle === resultTitle ? 8 : (wantedTitle.includes(resultTitle) || resultTitle.includes(wantedTitle) ? 4 : 0);
  }
  if (score === 0) return 0;
  if (wantedArtist && resultArtist) {
    score += wantedArtist === resultArtist ? 4 : (wantedArtist.includes(resultArtist) || resultArtist.includes(wantedArtist) ? 2 : 0);
  }
  return score;
}

function selectArtwork<T>(
  results: T[],
  title: string,
  artist: string,
  getTitle: (result: T) => unknown,
  getArtist: (result: T) => unknown,
  getArtwork: (result: T) => unknown,
): string | null {
  let best: { artwork: string; score: number } | null = null;
  const minimumScore = normaliseSearchText(cleanTrackTitleForSearch(title)) ? 4 : 0;
  for (const result of results) {
    const artwork = getArtwork(result);
    if (typeof artwork !== "string" || !isAllowedArtworkUrl(artwork)) continue;
    const score = matchScore(getTitle(result), getArtist(result), title, artist);
    if (score < minimumScore) continue;
    if (!best || score > best.score) best = { artwork, score };
  }
  return best?.artwork ?? null;
}

async function fetchJson(url: string, signal?: AbortSignal): Promise<unknown | null> {
  if (signal?.aborted) return null;
  const controller = new AbortController();
  const abort = () => controller.abort();
  const timeout = window.setTimeout(() => controller.abort(), ART_REQUEST_TIMEOUT_MS);
  signal?.addEventListener("abort", abort, { once: true });

  try {
    const response = await fetch(url, {
      signal: controller.signal,
      credentials: "omit",
      cache: "force-cache",
      headers: { Accept: "application/json" },
    });
    if (!response.ok) return null;
    return await response.json() as unknown;
  } catch {
    return null;
  } finally {
    window.clearTimeout(timeout);
    signal?.removeEventListener("abort", abort);
  }
}

async function queryItunesArtwork(title: string, artist: string, signal?: AbortSignal): Promise<string | null> {
  try {
    const query = isGenericArtist(artist) ? title : `${artist} ${title}`;
    const url = `https://itunes.apple.com/search?term=${encodeURIComponent(query)}&entity=song&limit=5`;
    const data = await fetchJson(url, signal) as { results?: unknown } | null;
    if (!data) return null;
    if (!Array.isArray(data.results)) return null;

    return selectArtwork(
      data.results as ItunesResult[],
      title,
      artist,
      (result) => result.trackName,
      (result) => result.artistName,
      (result) => typeof result.artworkUrl100 === "string"
        ? result.artworkUrl100.replace("100x100bb", "600x600bb")
        : undefined,
    );
  } catch {
    return null;
  }
}

async function queryDeezerArtwork(title: string, artist: string, signal?: AbortSignal): Promise<string | null> {
  try {
    const query = isGenericArtist(artist) ? title : `${artist} ${title}`;
    const url = `https://api.deezer.com/search?q=${encodeURIComponent(query)}&limit=5`;
    const data = await fetchJson(url, signal) as { data?: unknown } | null;
    if (!data) return null;
    if (!Array.isArray(data.data)) return null;

    return selectArtwork(
      data.data as DeezerResult[],
      title,
      artist,
      (result) => result.title,
      (result) => result.artist?.name,
      (result) => result.album?.cover_big ?? result.album?.cover_medium,
    );
  } catch {
    return null;
  }
}

async function preloadImage(url: string, signal?: AbortSignal, timeoutMs = 4_000): Promise<boolean> {
  if (!isAllowedArtworkUrl(url) || signal?.aborted) return false;

  return new Promise((resolve) => {
    const image = new Image();
    let settled = false;
    const complete = (loaded: boolean) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      resolve(loaded);
    };
    const onAbort = () => complete(false);
    const timer = window.setTimeout(() => complete(false), timeoutMs);

    image.onload = () => complete(true);
    image.onerror = () => complete(false);
    signal?.addEventListener("abort", onAbort, { once: true });
    image.decoding = "async";
    image.referrerPolicy = "no-referrer";
    image.src = url;
  });
}

export function getFallbackTrackTheme(title: string, artist: string): TrackColorTheme {
  let hash = 0;
  const value = `${title}__${artist}`;
  for (let index = 0; index < value.length; index += 1) {
    hash = (hash << 5) - hash + value.charCodeAt(index);
    hash |= 0;
  }
  const hue = Math.abs(hash) % 360;
  const topColor = `hsl(${hue}, 90%, 82%)`;
  const bottomColor = `hsl(${hue}, 85%, 46%)`;
  return {
    waveColor: `hsl(${hue}, 88%, 58%)`,
    waveGradient: `linear-gradient(180deg, ${topColor} 0%, ${bottomColor} 100%)`,
    waveGradientTop: topColor,
    waveGradientBottom: bottomColor,
    glowColor: `hsla(${hue}, 88%, 58%, 0.45)`,
  };
}

export const albumArtService = {
  clearFailedLookups(): void {
    failedRequestsUntil.clear();
  },

  getCached(title: string, artist: string): string | null {
    if (!title && !artist) return null;
    const key = makeCacheKey(title, artist);
    const artwork = artCache.get(key);
    if (!artwork) return null;

    // Refresh insertion order so frequently used covers are not evicted first.
    artCache.delete(key);
    artCache.set(key, artwork);
    return artwork;
  },

  setCached(title: string, artist: string, urlOrBase64: string): void {
    if (!title && !artist) return;
    cacheArtwork(makeCacheKey(title, artist), urlOrBase64);
  },

  async fetchAlbumArt(title: string, artist: string, signal?: AbortSignal): Promise<string | null> {
    const cleanTitle = cleanTrackTitleForSearch(title);
    const cleanArtist = artist.trim();
    if (!cleanTitle || signal?.aborted) return null;

    const cacheKey = makeCacheKey(title, artist);
    const existing = artCache.get(cacheKey);
    if (existing) return existing;

    const retryAt = failedRequestsUntil.get(cacheKey);
    if (retryAt && retryAt > Date.now()) return null;

    const inFlight = inFlightRequests.get(cacheKey);
    if (inFlight && !inFlight.signal?.aborted) return inFlight.promise;

    const request = (async () => {
      const restored = restoredUrls.get(cacheKey);
      if (restored && await preloadImage(restored, signal)) {
        cacheArtwork(cacheKey, restored);
        restoredUrls.delete(cacheKey);
        return restored;
      }
      let artwork = await queryItunesArtwork(cleanTitle, cleanArtist, signal);
      if (!artwork && !signal?.aborted) {
        artwork = await queryDeezerArtwork(cleanTitle, cleanArtist, signal);
      }
      // Browser artist metadata can be a playlist or channel name.
      if (!artwork && !isGenericArtist(cleanArtist) && !signal?.aborted) {
        artwork = await queryItunesArtwork(cleanTitle, "", signal);
      }

      if (artwork && await preloadImage(artwork, signal)) {
        cacheArtwork(cacheKey, artwork);
        failedRequestsUntil.delete(cacheKey);
        return artwork;
      }

      if (!signal?.aborted) {
        failedRequestsUntil.set(cacheKey, Date.now() + FAILURE_CACHE_TTL_MS);
        trimCache(failedRequestsUntil, MAX_MEM_CACHE);
      }
      return null;
    })();

    const entry = { promise: request, signal };
    inFlightRequests.set(cacheKey, entry);
    try {
      return await request;
    } finally {
      if (inFlightRequests.get(cacheKey) === entry) inFlightRequests.delete(cacheKey);
    }
  },

  getColorTheme(title: string, artist: string, artwork?: string): TrackColorTheme {
    const key = makeCacheKey(title, artist);
    if (artwork) {
      const extracted = extractedArtworkColorCache.get(artwork);
      if (extracted) {
        cacheTrackTheme(key, extracted);
        return extracted;
      }
    }
    const cached = colorCache.get(key);
    if (cached) return cached;

    const theme = getFallbackTrackTheme(title, artist);
    cacheTrackTheme(key, theme);
    return theme;
  },

  async resolveColorTheme(title: string, artist: string, artwork?: string): Promise<TrackColorTheme | null> {
    if (!artwork || artwork.startsWith("data:image/svg")) return null;
    const key = makeCacheKey(title, artist);
    const cachedArt = extractedArtworkColorCache.get(artwork);
    if (cachedArt) {
      cacheTrackTheme(key, cachedArt);
      return cachedArt;
    }

    const existing = inFlightColorRequests.get(artwork);
    if (existing) return existing;

    const promise = (async (): Promise<TrackColorTheme | null> => {
      if (typeof document === "undefined" || typeof Image === "undefined") return null;
      return new Promise((resolve) => {
        const image = new Image();
        let settled = false;
        const finish = (theme: TrackColorTheme | null) => {
          if (settled) return;
          settled = true;
          window.clearTimeout(timer);
          if (theme) {
            extractedArtworkColorCache.set(artwork, theme);
            trimArtworkCache(extractedArtworkColorCache, (url) => url.length);
            cacheTrackTheme(key, theme);
          }
          resolve(theme);
        };
        const timer = window.setTimeout(() => finish(null), 2_500);
        if (!artwork.startsWith("data:")) {
          image.crossOrigin = "anonymous";
        }
        image.decoding = "async";
        image.referrerPolicy = "no-referrer";
        image.onload = () => {
          try {
            const canvas = document.createElement("canvas");
            canvas.width = 24;
            canvas.height = 24;
            const ctx = canvas.getContext("2d", { willReadFrequently: true });
            if (!ctx) return finish(null);
            ctx.drawImage(image, 0, 0, 24, 24);
            const data = ctx.getImageData(0, 0, 24, 24).data;
            finish(pickDominantThemeFromRgba(data));
          } catch {
            finish(null);
          }
        };
        image.onerror = () => finish(null);
        image.src = artwork;
      });
    })();

    inFlightColorRequests.set(artwork, promise);
    try {
      return await promise;
    } finally {
      if (inFlightColorRequests.get(artwork) === promise) {
        inFlightColorRequests.delete(artwork);
      }
    }
  },
};
