import { useState, useEffect, useCallback } from "react";
import { MediaSessionInfo, TrackColorTheme } from "../types";
import { tauriBridge } from "../services/tauriBridge";
import { albumArtService } from "../services/albumArtService";
import { resolveOptimisticPlaying, type OptimisticPlayState } from "../services/notchFormatters";

export interface MediaSessionState {
  liveMedia: MediaSessionInfo | null;
  dynamicTheme: TrackColorTheme | null;
  isPlaying: boolean;
  currentSec: number;
  durationSec: number;
  progressPercent: number;
  hasLiveMedia: boolean;
}

export interface MediaProgressState {
  isPlaying: boolean;
  currentSec: number;
  durationSec: number;
  progressPercent: number;
  hasLiveMedia: boolean;
}

const DEFAULT_STATE: MediaSessionState = {
  liveMedia: null,
  dynamicTheme: null,
  isPlaying: false,
  currentSec: 0,
  durationSec: 0,
  progressPercent: 0,
  hasLiveMedia: false,
};

let currentState: MediaSessionState = DEFAULT_STATE;
const listeners = new Set<(state: MediaSessionState) => void>();
const progressListeners = new Set<(state: MediaProgressState) => void>();
let pollTimer: number | null = null;
let progressTimer: number | null = null;
let unlistenMediaEvents: (() => void) | null = null;

let anchorPositionSec = 0;
let anchorTimestamp = performance.now();
let lastReportedPosition: number | undefined;
let optimisticPlayState: OptimisticPlayState | null = null;


let disconnectGraceTimer: number | null = null;
const DISCONNECT_GRACE_MS = 3200;

let lastKnownTrack: MediaSessionInfo | null = null;
let lastKnownArt: { key: string; url: string } | null = null;
let activeArtFetchKey = "";
let artFetchAbortCtrl: AbortController | null = null;
let mediaFetchInFlight = false;

// Only labels/state use this timer. The scrubber reads the playback clock on
// each animation frame without rendering the whole island.
const PROGRESS_TICK_MS = 250;

export function getMediaPlaybackPosition(): number {
  const elapsed = currentState.isPlaying ? (performance.now() - anchorTimestamp) / 1000 : 0;
  const position = Math.max(0, anchorPositionSec + elapsed);
  return currentState.durationSec > 0 ? Math.min(currentState.durationSec, position) : position;
}

const GENERIC_NAMES = new Set([
  "spotify", "chrome", "google chrome", "edge", "microsoft edge",
  "brave", "firefox", "opera", "vivaldi", "arc", "vlc", "vlc media player",
  "media player", "windows media player", "movies & tv", "local media"
]);

function isGenericTitle(title?: string): boolean {
  if (!title || !title.trim()) return true;
  return GENERIC_NAMES.has(title.trim().toLowerCase());
}

function isGenericArtist(artist?: string): boolean {
  if (!artist || !artist.trim()) return true;
  return GENERIC_NAMES.has(artist.trim().toLowerCase()) || artist.trim().toLowerCase() === "youtube";
}

function normaliseTrackPart(value: string): string {
  return value.normalize("NFKC").trim().toLocaleLowerCase();
}

function trackKey(title: string, artist: string): string {
  return normaliseTrackPart(title) + "__" + normaliseTrackPart(artist);
}

function triggerBackgroundArtFetch(title: string, artist: string) {
  if (!title || isGenericTitle(title)) return;
  const key = trackKey(title, artist);
  if (activeArtFetchKey === key) return;

  activeArtFetchKey = key;
  if (artFetchAbortCtrl) {
    artFetchAbortCtrl.abort();
  }
  artFetchAbortCtrl = new AbortController();
  const signal = artFetchAbortCtrl.signal;

  albumArtService.fetchAlbumArt(title, artist, signal)
    .then((fetchedArt) => {
      if (!fetchedArt || signal.aborted) return;

      const liveKey = currentState.liveMedia
        ? trackKey(currentState.liveMedia.title, currentState.liveMedia.artist)
        : "";

      // An artwork response can arrive after a track change. Only attach it to
      // the exact active track; matching the title alone is not sufficient for
      // covers, remixes, and similarly named songs.
      if (currentState.liveMedia && liveKey === key && !currentState.liveMedia.album_art_base64) {
        lastKnownArt = { key, url: fetchedArt };
        const updatedMedia: MediaSessionInfo = {
          ...currentState.liveMedia,
          album_art_base64: fetchedArt,
        };
        if (lastKnownTrack && trackKey(lastKnownTrack.title, lastKnownTrack.artist) === key) {
          lastKnownTrack = { ...lastKnownTrack, album_art_base64: fetchedArt };
        }
        currentState = {
          ...currentState,
          liveMedia: updatedMedia,
          dynamicTheme: albumArtService.getColorTheme(title, artist, fetchedArt),
        };
        notifyListeners();
      }
    })
    .catch(() => undefined)
    .finally(() => {
      // Keep the request deduplicated while it is active, but let the service's
      // bounded negative cache decide when a failed lookup may be retried.
      if (activeArtFetchKey === key) {
        activeArtFetchKey = "";
      }
    });
}

function notifyListeners() {
  listeners.forEach((fn) => fn(currentState));
}

function notifyProgressListeners() {
  const progress: MediaProgressState = {
    isPlaying: currentState.isPlaying,
    currentSec: currentState.currentSec,
    durationSec: currentState.durationSec,
    progressPercent: currentState.progressPercent,
    hasLiveMedia: currentState.hasLiveMedia,
  };
  progressListeners.forEach((fn) => fn(progress));
}

function updatePlaybackTicker() {
  if (progressListeners.size > 0 && currentState.isPlaying && currentState.hasLiveMedia && currentState.durationSec > 0) {
    if (progressTimer === null) {
      progressTimer = window.setInterval(() => {
        if (!currentState.isPlaying || !currentState.hasLiveMedia || currentState.durationSec <= 0) {
          if (progressTimer !== null) {
            clearInterval(progressTimer);
            progressTimer = null;
          }
          return;
        }

        const duration = currentState.durationSec;
        const exactSec = getMediaPlaybackPosition();
        const pct = duration > 0 ? Math.min(100, Math.max(0, (exactSec / duration) * 100)) : 0;

        if (Math.floor(exactSec) === currentState.currentSec) return;
        currentState = {
          ...currentState,
          currentSec: Math.floor(exactSec),
          progressPercent: pct,
        };
        notifyProgressListeners();

      }, PROGRESS_TICK_MS);
    }
  } else {
    if (progressTimer !== null) {
      clearInterval(progressTimer);
      progressTimer = null;
    }
  }
}

function processIncomingSession(session: MediaSessionInfo | null) {
  if (session && (session.title?.trim() || session.artist?.trim() || session.is_playing)) {
    if (disconnectGraceTimer !== null) {
      window.clearTimeout(disconnectGraceTimer);
      disconnectGraceTimer = null;
    }

    const incomingTitle = session.title?.trim() || "";
    const incomingArtist = session.artist?.trim() || "";
    let title = incomingTitle;
    let artist = incomingArtist;
    let art: string | undefined = session.album_art_base64 || undefined;

    // If incoming title is generic (e.g. app name on pause), restore last known valid title/artist
    if (isGenericTitle(title) && lastKnownTrack && !isGenericTitle(lastKnownTrack.title)) {
      title = lastKnownTrack.title;
      if (isGenericArtist(artist)) {
        artist = lastKnownTrack.artist;
      }
    }

    // Some players keep the title but briefly drop the artist while pausing or
    // changing tracks. Restore it only when the title still identifies the
    // same track; never borrow metadata from a different song.
    if (
      lastKnownTrack
      && !isGenericTitle(title)
      && isGenericArtist(artist)
      && normaliseTrackPart(title) === normaliseTrackPart(lastKnownTrack.title)
    ) {
      artist = lastKnownTrack.artist;
    }

    const isSameTrack = Boolean(
      lastKnownTrack &&
      !isGenericTitle(title) &&
      !isGenericTitle(lastKnownTrack.title) &&
      trackKey(lastKnownTrack.title, lastKnownTrack.artist) === trackKey(title, artist)
    );

    // If incoming art is missing (e.g. stream dropped on pause), restore last known art only for same track
    if (!art && isSameTrack && lastKnownTrack) {
      const sameTrackArt = trackKey(title, artist) === lastKnownArt?.key ? lastKnownArt.url : undefined;
      art = lastKnownTrack.album_art_base64 || sameTrackArt;
    }

    // Check high-speed albumArtService cache if still missing
    if (!art && title) {
      const cached = albumArtService.getCached(title, artist);
      if (cached) {
        art = cached;
      }
    }

    if (art) {
      lastKnownArt = { key: trackKey(title, artist), url: art };
      albumArtService.setCached(title, artist, art);
    } else if (!isGenericTitle(title)) {
      triggerBackgroundArtFetch(title, artist);
    }

    let duration = 0;
    if (typeof session.duration_ms === "number" && Number.isFinite(session.duration_ms) && session.duration_ms > 0) {
      duration = session.duration_ms / 1000;
    } else if (typeof session.duration_sec === "number" && session.duration_sec > 0) {
      duration = session.duration_sec;
    } else if (isSameTrack && lastKnownTrack && (lastKnownTrack.duration_sec ?? 0) > 0) {
      duration = lastKnownTrack.duration_sec ?? 0;
    }

    let currentSec = 0;
    if (typeof session.position_ms === "number" && Number.isFinite(session.position_ms)) {
      currentSec = session.position_ms / 1000;
    } else if (typeof session.current_sec === "number") {
      currentSec = session.current_sec;
    } else if (isSameTrack && lastKnownTrack && typeof lastKnownTrack.current_sec === "number") {
      currentSec = lastKnownTrack.current_sec;
    }

    // Strictly clamp currentSec to [0, duration]
    if (duration > 0) {
      currentSec = Math.min(duration, Math.max(0, currentSec));
    } else {
      currentSec = Math.max(0, currentSec);
    }

    const mergedSession: MediaSessionInfo = {
      ...session,
      title,
      artist,
      album_art_base64: art || undefined,
      duration_sec: duration,
      current_sec: currentSec,
    };

    if (!isGenericTitle(title)) {
      lastKnownTrack = mergedSession;
    }

    const resolvedPlay = resolveOptimisticPlaying(session.is_playing, optimisticPlayState, performance.now());
    optimisticPlayState = resolvedPlay.nextOptimistic;
    const isPlaying = resolvedPlay.isPlaying;

    const predictedPosition = getMediaPlaybackPosition();
    const playbackChanged = isPlaying !== currentState.isPlaying;
    const sameClockTrack = currentState.hasLiveMedia
      && currentState.liveMedia?.title === title && currentState.liveMedia?.artist === artist;
    const reportedNewPosition = currentSec !== lastReportedPosition;
    lastReportedPosition = currentSec;
    if (optimisticPlayState && isSameTrack) currentSec = predictedPosition;
    // Compare reports to the running clock, not its old starting position.
    // Whole-second metadata must not rewind the cursor on every native poll.
    if (!sameClockTrack || playbackChanged || (!isPlaying && reportedNewPosition)
      || (reportedNewPosition && Math.abs(currentSec - predictedPosition) > 1.25)) {
      anchorPositionSec = currentSec;
      anchorTimestamp = performance.now();
    } else {
      currentSec = Math.min(duration > 0 ? duration : Infinity, predictedPosition);
    }
    const progressPercent = duration > 0 ? Math.min(100, (currentSec / duration) * 100) : 0;

    const theme = albumArtService.getColorTheme(title, artist, art || undefined);

    // Performance Optimization: Deduplicate state updates if nothing changed
    if (
      currentState.hasLiveMedia &&
      currentState.liveMedia?.title === title &&
      currentState.liveMedia?.artist === artist &&
      currentState.liveMedia?.album_art_base64 === art &&
      currentState.liveMedia?.fallback_art_base64 === mergedSession.fallback_art_base64 &&
      currentState.isPlaying === isPlaying &&
      (isPlaying
        ? Math.abs(currentState.currentSec - currentSec) < 1
        : currentState.currentSec === currentSec) &&
      currentState.durationSec === duration
    ) {
      return;
    }

    currentState = {
      liveMedia: mergedSession,
      dynamicTheme: theme,
      isPlaying,
      currentSec,
      durationSec: duration,
      progressPercent,
      hasLiveMedia: true,
    };

    notifyProgressListeners();
    notifyListeners();
    updatePlaybackTicker();
    return;
  }

  // Incoming session is null, closed, or has no track details.
  // Hold current media state in grace period (3.2s) so next track buffering never drops to clock/battery!
  if (currentState.hasLiveMedia) {
    if (disconnectGraceTimer === null) {
      disconnectGraceTimer = window.setTimeout(() => {
        disconnectGraceTimer = null;
        lastKnownTrack = null;
        lastKnownArt = null;
        activeArtFetchKey = "";
        artFetchAbortCtrl?.abort();
        artFetchAbortCtrl = null;
        if (currentState.hasLiveMedia) {
          anchorPositionSec = 0;
          anchorTimestamp = performance.now();
          currentState = DEFAULT_STATE;
          notifyProgressListeners();
          notifyListeners();
          updatePlaybackTicker();
        }
      }, DISCONNECT_GRACE_MS);
    }
    return;
  }

  lastKnownTrack = null;
  lastKnownArt = null;
}

async function fetchAndUpdate() {
  if (listeners.size === 0 || mediaFetchInFlight) {
    stopPolling();
    return;
  }

  mediaFetchInFlight = true;
  try {
    const session = await tauriBridge.getMediaSessionInfo();
    processIncomingSession(session);
  } catch (err) {
    console.error("Error polling media session:", err);
  } finally {
    mediaFetchInFlight = false;
  }
}

async function startPolling() {
  if (listeners.size === 0) return;

  if (!unlistenMediaEvents) {
    try {
      const unlisten = await tauriBridge.onMediaSessionUpdated((session) => {
        processIncomingSession(session);
      });
      unlistenMediaEvents = unlisten;
    } catch (err) {
      console.error("Failed to subscribe to media events:", err);
    }
  }

  fetchAndUpdate();

  if (pollTimer === null) {
    pollTimer = window.setInterval(fetchAndUpdate, 6000);
  }
}

function stopPolling() {
  if (listeners.size === 0) {
    if (pollTimer !== null) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
    if (progressTimer !== null) {
      clearInterval(progressTimer);
      progressTimer = null;
    }
    if (unlistenMediaEvents) {
      unlistenMediaEvents();
      unlistenMediaEvents = null;
    }
  }
}

export function useMediaSession(enabled: boolean = true) {
  const [state, setState] = useState<MediaSessionState>(currentState);

  useEffect(() => {
    if (!enabled) return;

    listeners.add(setState);
    startPolling();

    return () => {
      listeners.delete(setState);
      stopPolling();
    };
  }, [enabled]);

  const togglePlay = useCallback((e?: React.MouseEvent) => {
    if (e) e.stopPropagation();
    const nextPlaying = !currentState.isPlaying;
    const position = getMediaPlaybackPosition();
    optimisticPlayState = {
      target: nextPlaying,
      expiresAt: performance.now() + 1200,
    };
    anchorPositionSec = position;
    anchorTimestamp = performance.now();
    currentState = {
      ...currentState,
      isPlaying: nextPlaying,
      currentSec: Math.floor(position),
      progressPercent: currentState.durationSec > 0 ? position / currentState.durationSec * 100 : 0,
    };
    notifyProgressListeners();
    notifyListeners();
    updatePlaybackTicker();
    tauriBridge.toggleMediaPlayPause().catch(console.error);
  }, []);

  const nextTrack = useCallback((e?: React.MouseEvent) => {
    if (e) e.stopPropagation();
    tauriBridge.mediaNextTrack().catch(console.error);
    setTimeout(fetchAndUpdate, 500);
  }, []);

  const prevTrack = useCallback((e?: React.MouseEvent) => {
    if (e) e.stopPropagation();
    tauriBridge.mediaPrevTrack().catch(console.error);
    setTimeout(fetchAndUpdate, 500);
  }, []);

  const toggleMute = useCallback((e?: React.MouseEvent) => {
    if (e) e.stopPropagation();
    tauriBridge.mediaVolumeMute().catch(console.error);
  }, []);

  const volumeUp = useCallback(() => {
    tauriBridge.mediaVolumeUp().catch(console.error);
  }, []);

  const volumeDown = useCallback(() => {
    tauriBridge.mediaVolumeDown().catch(console.error);
  }, []);

  const seekTrack = useCallback((sec: number) => {
    const duration = currentState.durationSec;
    const boundedSec = duration > 0 ? Math.max(0, Math.min(duration, sec)) : Math.max(0, sec);
    const pct = duration > 0 ? Math.min(100, Math.max(0, (boundedSec / duration) * 100)) : 0;
    anchorPositionSec = boundedSec;
    anchorTimestamp = performance.now();
    currentState = {
      ...currentState,
      currentSec: boundedSec,
      progressPercent: pct,
    };
    notifyProgressListeners();
    notifyListeners();
    tauriBridge.mediaSeek(boundedSec).catch(console.error);
  }, []);

  const focusMediaApp = useCallback((e?: React.MouseEvent) => {
    if (e) e.stopPropagation();
    tauriBridge.focusMediaApp().catch(console.error);
  }, []);

  return {
    ...state,
    togglePlay,
    nextTrack,
    prevTrack,
    toggleMute,
    volumeUp,
    volumeDown,
    seekTrack,
    focusMediaApp,
  };
}

export function useMediaProgress(active: boolean): MediaProgressState {
  const [progress, setProgress] = useState<MediaProgressState>({
    isPlaying: currentState.isPlaying,
    currentSec: currentState.currentSec,
    durationSec: currentState.durationSec,
    progressPercent: currentState.progressPercent,
    hasLiveMedia: currentState.hasLiveMedia,
  });

  useEffect(() => {
    if (!active) return;
    progressListeners.add(setProgress);
    updatePlaybackTicker();
    const position = getMediaPlaybackPosition();
    setProgress({
      isPlaying: currentState.isPlaying,
      currentSec: position,
      durationSec: currentState.durationSec,
      progressPercent: currentState.durationSec > 0 ? position / currentState.durationSec * 100 : 0,
      hasLiveMedia: currentState.hasLiveMedia,
    });
    return () => {
      progressListeners.delete(setProgress);
      updatePlaybackTicker();
    };
  }, [active]);

  return progress;
}
