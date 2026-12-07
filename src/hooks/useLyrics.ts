import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { MediaSessionInfo } from "../types";
import { getMediaPlaybackPosition, isMediaPlaying, subscribePlaybackAnchor } from "./useMediaSession";
import { findActiveLyricIndex, LyricsTrackResult } from "../services/lyricsParser";
import { lyricsService, makeLyricsCacheKey } from "../services/lyricsService";

export type LyricsStatus = "idle" | "loading" | "ready" | "empty" | "error";

export interface UseLyricsResult {
  status: LyricsStatus;
  lyrics: LyricsTrackResult | null;
  activeIndex: number;
  retry: () => void;
}

const GENERIC_TITLES = new Set([
  "",
  "spotify",
  "chrome",
  "google chrome",
  "edge",
  "microsoft edge",
  "brave",
  "firefox",
  "opera",
  "vivaldi",
  "arc",
  "vlc",
  "vlc media player",
  "media player",
  "windows media player",
  "movies & tv",
  "local media",
  "connecting audio...",
  "no media playing",
]);

function isValidTrackTitle(title?: string): boolean {
  if (!title) return false;
  const trimmed = title.trim().toLowerCase();
  return Boolean(trimmed) && !GENERIC_TITLES.has(trimmed);
}

export function useLyrics(
  liveMedia: MediaSessionInfo | null,
  prefetchEnabled: boolean,
  activeSync: boolean,
): UseLyricsResult {
  const title = liveMedia?.title?.trim() ?? "";
  const artist = liveMedia?.artist?.trim() ?? "";
  const album = liveMedia?.album_title?.trim() ?? "";
  const durationSec = liveMedia?.duration_sec ?? 0;
  const validTrack = isValidTrackTitle(title);
  const trackKey = validTrack ? makeLyricsCacheKey(title, artist) : "";

  const [state, setState] = useState<{
    key: string;
    status: LyricsStatus;
    lyrics: LyricsTrackResult | null;
  }>({
    key: "",
    status: "idle",
    lyrics: null,
  });
  const [retryToken, setRetryToken] = useState(0);
  const [activeIndex, setActiveIndex] = useState(-1);
  const activeIndexRef = useRef(-1);

  const retry = useCallback(() => {
    if (!validTrack) return;
    lyricsService.clearFailedLookup(title, artist);
    setRetryToken((n) => n + 1);
  }, [validTrack, title, artist]);

  useEffect(() => {
    if (!validTrack || !trackKey) {
      setState({ key: "", status: "idle", lyrics: null });
      activeIndexRef.current = -1;
      setActiveIndex(-1);
      return;
    }

    const cached = lyricsService.getCached(title, artist);
    if (cached && retryToken === 0) {
      setState({ key: trackKey, status: "ready", lyrics: cached });
      return;
    }

    if (!prefetchEnabled) {
      setState((prev) => (prev.key === trackKey ? prev : { key: trackKey, status: "idle", lyrics: null }));
      return;
    }

    const controller = new AbortController();
    setState({ key: trackKey, status: "loading", lyrics: null });

    lyricsService
      .fetchLyrics(
        {
          title,
          artist,
          album,
          durationSec,
          force: retryToken > 0,
        },
        controller.signal,
      )
      .then((response) => {
        if (controller.signal.aborted) return;
        if (response.status === "found") {
          setState({ key: trackKey, status: "ready", lyrics: response.lyrics });
        } else if (response.status === "error") {
          setState({ key: trackKey, status: "error", lyrics: null });
        } else {
          setState({ key: trackKey, status: "empty", lyrics: null });
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setState({ key: trackKey, status: "error", lyrics: null });
        }
      });

    return () => {
      controller.abort();
    };
  }, [validTrack, trackKey, title, artist, album, durationSec, prefetchEnabled, retryToken]);

  const activeLyrics = state.key === trackKey ? state.lyrics : null;
  const syncedLines = activeLyrics?.syncedLines ?? [];

  const updateIndex = useCallback(() => {
    if (!activeSync || syncedLines.length === 0) {
      if (activeIndexRef.current !== -1) {
        activeIndexRef.current = -1;
        setActiveIndex(-1);
      }
      return;
    }
    const next = findActiveLyricIndex(syncedLines, getMediaPlaybackPosition());
    if (next !== activeIndexRef.current) {
      activeIndexRef.current = next;
      setActiveIndex(next);
    }
  }, [activeSync, syncedLines]);

  useLayoutEffect(() => {
    updateIndex();
  }, [updateIndex, trackKey]);

  // Sleep until the exact next lyric boundary and re-arm only on anchor jumps (seek/play/pause/rate).
  useEffect(() => {
    if (!activeSync || syncedLines.length === 0) return;
    let timer = 0;

    const armNextLine = () => {
      window.clearTimeout(timer);
      if (document.hidden) return;
      updateIndex();
      if (!isMediaPlaying()) return;
      const nextIdx = activeIndexRef.current + 1;
      if (nextIdx >= syncedLines.length) return;
      const rawRate = liveMedia?.playback_rate ?? 1;
      const rate = Number.isFinite(rawRate) && rawRate > 0 ? rawRate : 1;
      const pos = getMediaPlaybackPosition();
      const delayMs = Math.min(60_000, Math.max(8, Math.ceil(((syncedLines[nextIdx].timeSec - pos) / rate) * 1000)));
      timer = window.setTimeout(armNextLine, delayMs);
    };

    const syncVisibility = () => {
      window.clearTimeout(timer);
      if (!document.hidden) {
        armNextLine();
      }
    };
    const unsubscribeAnchor = subscribePlaybackAnchor(syncVisibility);
    syncVisibility();
    document.addEventListener("visibilitychange", syncVisibility);
    return () => {
      unsubscribeAnchor();
      document.removeEventListener("visibilitychange", syncVisibility);
      window.clearTimeout(timer);
    };
  }, [activeSync, syncedLines, liveMedia?.playback_rate, updateIndex]);

  return {
    status: state.key === trackKey ? state.status : validTrack && prefetchEnabled ? "loading" : "idle",
    lyrics: activeLyrics,
    activeIndex,
    retry,
  };
}
