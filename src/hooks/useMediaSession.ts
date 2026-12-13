import { useState, useEffect, useCallback } from "react";
import { MediaSessionInfo, TrackColorTheme } from "../types";
import { tauriBridge } from "../services/tauriBridge";
import { albumArtService } from "../services/albumArtService";
import { resolveOptimisticPlaying, type OptimisticPlayState } from "../services/notchFormatters";

export interface MediaSessionState extends MediaProgressState {
  liveMedia: MediaSessionInfo | null;
  dynamicTheme: TrackColorTheme | null;
}

export interface MediaProgressState {
  isPlaying: boolean;
  currentSec: number;
  durationSec: number;
  progressPercent: number;
  hasLiveMedia: boolean;
  hasPosition: boolean;
}

const DEFAULT_STATE: MediaSessionState = {
  liveMedia: null,
  dynamicTheme: null,
  isPlaying: false,
  currentSec: 0,
  durationSec: 0,
  progressPercent: 0,
  hasLiveMedia: false,
  hasPosition: false,
};

let currentState: MediaSessionState = DEFAULT_STATE;
const listeners = new Set<(state: MediaSessionState) => void>();
const progressListeners = new Set<(state: MediaProgressState) => void>();
type PlaybackAnchorListener = (positionChanged: boolean) => void;
const anchorListeners = new Set<PlaybackAnchorListener>();
let pollTimer: number | null = null;
let progressTimer: number | null = null;
let unlistenMediaEvents: (() => void) | null = null;

let anchorPositionSec = 0;
let anchorTimestamp = performance.now();
let lastReportedPosition: number | undefined;
let optimisticPlayState: OptimisticPlayState | null = null;
let pendingSeek: { expiresAt: number } | null = null;
let confirmationTimer: number | null = null;
// The Windows watcher may wait 1.5 seconds after a paused snapshot.
const COMMAND_SETTLE_MS = 1800;
const SEEK_SETTLE_MS = 2000;

let disconnectGraceTimer: number | null = null;
const DISCONNECT_GRACE_MS = 3200;

let lastKnownTrack: MediaSessionInfo | null = null;
let lastKnownArt: { key: string; url: string } | null = null;
let activeArtFetch: { key: string; controller: AbortController } | null = null;
let mediaFetchRevision: number | null = null;
let refreshAfterFetch = false;
let mediaRevision = 0;
let subscribing = false;
let latestSampleTime = 0;

// Only labels/state use this timer. The scrubber reads the playback clock on
// each animation frame without rendering the whole island.
const MEDIA_RECOVERY_MS = 30_000;
const MEDIA_FALLBACK_MS = 6_000;

export function getMediaPlaybackPosition(): number {
  const elapsed = currentState.isPlaying && currentState.hasPosition
    ? (performance.now() - anchorTimestamp) * playbackClockRate() / 1000 : 0;
  const position = Math.max(0, anchorPositionSec + elapsed);
  return currentState.durationSec > 0 ? Math.min(currentState.durationSec, position) : position;
}

export function isMediaPlaying(): boolean {
  return currentState.isPlaying;
}

export function subscribePlaybackAnchor(listener: PlaybackAnchorListener): () => void {
  anchorListeners.add(listener);
  return () => {
    anchorListeners.delete(listener);
  };
}

function playbackClockRate(rate = currentState.liveMedia?.playback_rate ?? 1) {
  return rate === 0 && optimisticPlayState?.target ? 1 : rate;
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

function cancelArtFetch() {
  activeArtFetch?.controller.abort();
  activeArtFetch = null;
}

function triggerCoverColorExtraction(title: string, artist: string, artwork: string | undefined, key: string) {
  if (!artwork) return;
  albumArtService.resolveColorTheme(title, artist, artwork)
    .then((theme) => {
      if (!theme || !currentState.liveMedia) return;
      const liveKey = trackKey(currentState.liveMedia.title, currentState.liveMedia.artist);
      if (liveKey !== key) return;
      if (currentState.dynamicTheme?.waveColor === theme.waveColor) return;
      currentState = { ...currentState, dynamicTheme: theme };
      notifyListeners();
    })
    .catch(() => undefined);
}

function triggerBackgroundArtFetch(title: string, artist: string, key: string) {
  if (activeArtFetch?.key === key) return;

  cancelArtFetch();
  const request = { key, controller: new AbortController() };
  activeArtFetch = request;
  const { signal } = request.controller;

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
        triggerCoverColorExtraction(title, artist, fetchedArt, key);
      }
    })
    .catch(() => undefined)
    .finally(() => {
      // Keep the request deduplicated while it is active, but let the service's
      // bounded negative cache decide when a failed lookup may be retried.
      if (activeArtFetch === request) activeArtFetch = null;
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
    hasPosition: currentState.hasPosition,
  };
  progressListeners.forEach((fn) => fn(progress));
}

function notifyAnchorListeners(positionChanged = false) {
  anchorListeners.forEach((fn) => fn(positionChanged));
}

function showPlaybackState(isPlaying: boolean) {
  if (currentState.isPlaying === isPlaying) return;
  const position = getMediaPlaybackPosition();
  anchorPositionSec = position;
  anchorTimestamp = performance.now();
  currentState = {
    ...currentState,
    isPlaying,
    currentSec: position,
    progressPercent: currentState.durationSec > 0 ? position / currentState.durationSec * 100 : 0,
  };
  notifyProgressListeners();
  notifyAnchorListeners();
  notifyListeners();
  updatePlaybackTicker();
}

function updatePlaybackTicker() {
  if (progressTimer !== null) window.clearTimeout(progressTimer);
  progressTimer = null;
  if (!progressListeners.size || document.hidden || !currentState.isPlaying || !currentState.hasPosition) return;

  const duration = currentState.durationSec;
  const rate = playbackClockRate();
  const position = getMediaPlaybackPosition();
  const second = Math.floor(position);
  const ended = duration > 0 && position >= duration;
  if (second !== currentState.currentSec || (ended && currentState.progressPercent < 100)) {
    currentState = {
      ...currentState,
      currentSec: second,
      progressPercent: duration > 0 ? position / duration * 100 : 0,
    };
    notifyProgressListeners();
  }
  if (ended || !Number.isFinite(rate) || rate <= 0) return;

  const nextSecond = duration > 0 ? Math.min(duration, second + 1) : second + 1;
  progressTimer = window.setTimeout(updatePlaybackTicker, Math.max(16, Math.ceil((nextSecond - position) / rate * 1000)));
}

function processIncomingSession(session: MediaSessionInfo | null) {
  if (session && (session.session_id || session.title?.trim() || session.artist?.trim() || session.is_playing)) {
    const sampledAt = session.sampled_at_ms ?? 0;
    if (sampledAt > 0) {
      if (sampledAt < latestSampleTime) return;
      latestSampleTime = sampledAt;
    }
    if (disconnectGraceTimer !== null) {
      window.clearTimeout(disconnectGraceTimer);
      disconnectGraceTimer = null;
    }

    const incomingTitle = session.title?.trim() || "";
    const incomingArtist = session.artist?.trim() || "";
    let title = incomingTitle;
    let artist = incomingArtist;
    let art: string | undefined = session.album_art_base64 || undefined;
    if (lastKnownTrack?.session_id !== session.session_id) {
      lastKnownTrack = null;
    }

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
      // The persistent cache stores remote URLs. Embedded covers work offline.
      if (cached && (navigator.onLine || !cached.startsWith("https://"))) {
        art = cached;
      }
    }

    const key = trackKey(title, artist);
    if (art || activeArtFetch?.key !== key) cancelArtFetch();
    if (art) {
      lastKnownArt = { key, url: art };
      albumArtService.setCached(title, artist, art);
    } else if (navigator.onLine && !document.hidden && !isGenericTitle(title) && !session.session_id?.startsWith("window:")) {
      // Window-only players supply a filename rather than verified album metadata.
      triggerBackgroundArtFetch(title, artist, key);
    }

    const previous = currentState.liveMedia;
    const sameClockTrack = previous !== null && previous.session_id === session.session_id
      && previous.title === title && previous.artist === artist;
    const predictedPosition = getMediaPlaybackPosition();
    let reportedDuration = 0;
    if (typeof session.duration_ms === "number" && Number.isFinite(session.duration_ms) && session.duration_ms > 0) {
      reportedDuration = session.duration_ms / 1000;
    } else if (Number.isFinite(session.duration_sec) && session.duration_sec > 0) {
      reportedDuration = session.duration_sec;
    }
    const duration = reportedDuration || (sameClockTrack ? currentState.durationSec : 0);

    const { position_ms: positionMs, current_sec: wholeSeconds } = session;
    const hasPrecisePosition = typeof positionMs === "number" && Number.isFinite(positionMs);
    // Window-only players report whole-second labels even in the millisecond field.
    const fineTimeline = hasPrecisePosition && !session.session_id?.startsWith("window:");
    // Native snapshots use null for an absent timeline and zero in the legacy field.
    const hasWholePosition = Number.isFinite(wholeSeconds)
      && (wholeSeconds > 0 || (positionMs === undefined && reportedDuration > 0));
    const reportedPosition = hasPrecisePosition || hasWholePosition;
    const hasPosition = reportedPosition || (sameClockTrack && currentState.hasPosition);
    let currentSec = sameClockTrack ? predictedPosition : 0;
    if (hasPrecisePosition) {
      currentSec = positionMs / 1000;
    } else if (hasWholePosition) {
      currentSec = wholeSeconds;
    }
    if (reportedPosition && session.is_playing && sampledAt > 0) {
      currentSec += Math.max(0, Date.now() - sampledAt) * (session.playback_rate ?? 1) / 1000;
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

    if (!sameClockTrack) {
      optimisticPlayState = null;
      pendingSeek = null;
      lastReportedPosition = undefined;
    }
    const now = performance.now();
    const nativePlaying = session.playback_state_known === false ? undefined : session.is_playing;
    const resolvedPlay = resolveOptimisticPlaying(nativePlaying, optimisticPlayState, now);
    optimisticPlayState = resolvedPlay.nextOptimistic;
    const isPlaying = resolvedPlay.isPlaying;
    const holdingPlayback = optimisticPlayState !== null && nativePlaying !== isPlaying;
    if (holdingPlayback) mergedSession.playback_rate = previous?.playback_rate;

    const playbackChanged = isPlaying !== currentState.isPlaying;
    const rateChanged = playbackClockRate(previous?.playback_rate ?? 1) !== playbackClockRate(mergedSession.playback_rate ?? 1);
    const reportedNewPosition = reportedPosition && currentSec !== lastReportedPosition;
    if (reportedPosition) lastReportedPosition = currentSec;
    const seekExpired = pendingSeek !== null && reportedPosition && now >= pendingSeek.expiresAt;
    const seekConfirmed = pendingSeek !== null && Number.isFinite(pendingSeek.expiresAt) && reportedPosition
      && Math.abs(currentSec - predictedPosition) < 1;
    if (seekExpired || seekConfirmed) pendingSeek = null;
    if (holdingPlayback || pendingSeek || (seekConfirmed && !fineTimeline)) currentSec = predictedPosition;
    let reanchored = false;
    const driftSec = Math.abs(currentSec - predictedPosition);
    const positionChanged = (!isPlaying && !playbackChanged && reportedNewPosition)
      || (fineTimeline ? driftSec > 0.016 : reportedNewPosition && driftSec > 1.25);
    // Compare reports to the running clock, not its old starting position.
    // Whole-second metadata must not rewind the cursor on every native poll.
    if (!sameClockTrack || playbackChanged || rateChanged || seekExpired || hasPosition !== currentState.hasPosition
      || positionChanged) {
      anchorPositionSec = currentSec;
      anchorTimestamp = now;
      reanchored = true;
    } else {
      currentSec = Math.min(duration > 0 ? duration : Infinity, predictedPosition);
    }
    const progressPercent = duration > 0 ? Math.min(100, (currentSec / duration) * 100) : 0;

    const mediaChanged = !sameClockTrack || previous?.album_art_base64 !== art
      || previous?.fallback_art_base64 !== session.fallback_art_base64
      || previous?.can_seek !== session.can_seek
      || previous?.can_toggle_play_pause !== session.can_toggle_play_pause
      || previous?.playback_state_known !== session.playback_state_known
      || previous?.album_title !== session.album_title
      || currentState.durationSec !== duration || hasPosition !== currentState.hasPosition || playbackChanged || rateChanged;
    if (!reanchored && !mediaChanged && currentState.currentSec === currentSec && previous?.is_playing === session.is_playing) return;

    const themeArt = art || session.fallback_art_base64;
    currentState = {
      liveMedia: mergedSession,
      dynamicTheme: mediaChanged ? albumArtService.getColorTheme(title, artist, themeArt) : currentState.dynamicTheme,
      isPlaying,
      currentSec,
      durationSec: duration,
      progressPercent,
      hasLiveMedia: true,
      hasPosition,
    };

    notifyProgressListeners();
    if (reanchored) notifyAnchorListeners(positionChanged && currentSec !== predictedPosition);
    if (mediaChanged) {
      notifyListeners();
      triggerCoverColorExtraction(title, artist, themeArt, key);
    }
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
        cancelArtFetch();
        if (currentState.hasLiveMedia) {
          anchorPositionSec = 0;
          anchorTimestamp = performance.now();
          lastReportedPosition = undefined;
          latestSampleTime = 0;
          optimisticPlayState = null;
          pendingSeek = null;
          currentState = DEFAULT_STATE;
          notifyProgressListeners();
          notifyAnchorListeners();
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
  if (listeners.size === 0) return;
  if (mediaFetchRevision !== null) {
    refreshAfterFetch ||= mediaFetchRevision !== mediaRevision;
    return;
  }

  const revision = mediaRevision;
  mediaFetchRevision = revision;
  try {
    const session = await tauriBridge.getMediaSessionInfo();
    if (listeners.size > 0 && revision === mediaRevision) processIncomingSession(session);
  } catch (err) {
    console.error("Error polling media session:", err);
  } finally {
    mediaFetchRevision = null;
    if (refreshAfterFetch) {
      refreshAfterFetch = false;
      void fetchAndUpdate();
    }
  }
}

function scheduleMediaPoll() {
  if (pollTimer !== null) window.clearTimeout(pollTimer);
  pollTimer = null;
  if (!listeners.size || document.hidden) return;
  // Windows publishes media changes. This read is for recovery after missed events.
  pollTimer = window.setTimeout(() => {
    void fetchAndUpdate();
    void subscribeMediaEvents();
    scheduleMediaPoll();
  }, unlistenMediaEvents ? MEDIA_RECOVERY_MS : MEDIA_FALLBACK_MS);
}

async function subscribeMediaEvents() {
  if (listeners.size === 0 || subscribing || unlistenMediaEvents) return;
  subscribing = true;
  try {
    const unlisten = await tauriBridge.onMediaSessionUpdated((session) => {
      if (listeners.size > 0) {
        mediaRevision++;
        processIncomingSession(session);
      }
    });
    if (listeners.size === 0) {
      unlisten();
      return;
    }
    unlistenMediaEvents = unlisten;
  } catch (err) {
    console.error("Failed to subscribe to media events:", err);
  } finally {
    subscribing = false;
  }
  void fetchAndUpdate();
  scheduleMediaPoll();
}

function onMediaVisibilityChange() {
  scheduleMediaPoll();
  updatePlaybackTicker();
  if (document.hidden) {
    cancelArtFetch();
    return;
  }
  if (unlistenMediaEvents) void fetchAndUpdate();
  else void subscribeMediaEvents();
}

function onMediaOnline() {
  albumArtService.clearFailedLookups();
  if (!document.hidden) void fetchAndUpdate();
}

function stopPolling() {
  if (listeners.size === 0) {
    mediaRevision++;
    document.removeEventListener("visibilitychange", onMediaVisibilityChange);
    window.removeEventListener("offline", cancelArtFetch);
    window.removeEventListener("online", onMediaOnline);
    cancelArtFetch();
    if (confirmationTimer !== null) {
      clearTimeout(confirmationTimer);
      confirmationTimer = null;
    }
    if (pollTimer !== null) {
      window.clearTimeout(pollTimer);
      pollTimer = null;
    }
    if (progressTimer !== null) {
      window.clearTimeout(progressTimer);
      progressTimer = null;
    }
    if (unlistenMediaEvents) {
      unlistenMediaEvents();
      unlistenMediaEvents = null;
    }
  }
}

// Commands settle in input order. A queued click from an old card must never
// operate on the player or file that replaced it.
let transportQueue: Promise<void> = Promise.resolve();

function runTransportCommand(action: (isCurrent: () => boolean) => Promise<void>, settleMs = COMMAND_SETTLE_MS) {
  const target = currentState.liveMedia;
  if (!target) return;
  const isCurrent = () => {
    const media = currentState.liveMedia;
    return media !== null && media.session_id === target.session_id
      && media.title === target.title && media.artist === target.artist;
  };
  transportQueue = transportQueue.then(async () => {
    if (!isCurrent()) return;
    mediaRevision++;
    await action(isCurrent);
    if (!isCurrent()) return;
    mediaRevision++;
    if (confirmationTimer !== null) clearTimeout(confirmationTimer);
    confirmationTimer = window.setTimeout(() => {
      confirmationTimer = null;
      void fetchAndUpdate();
    }, settleMs + 50);
  }).catch((error) => {
    console.error("Media command failed:", error);
    void fetchAndUpdate();
  });
}

export function useMediaSession(enabled: boolean = true) {
  const [state, setState] = useState<MediaSessionState>(currentState);

  useEffect(() => {
    if (!enabled) return;

    listeners.add(setState);
    setState(currentState);
    if (listeners.size === 1) {
      document.addEventListener("visibilitychange", onMediaVisibilityChange);
      window.addEventListener("offline", cancelArtFetch);
      window.addEventListener("online", onMediaOnline);
      scheduleMediaPoll();
      void subscribeMediaEvents();
    }

    return () => {
      listeners.delete(setState);
      stopPolling();
    };
  }, [enabled]);

  const togglePlay = useCallback((e?: React.MouseEvent) => {
    e?.stopPropagation();
    if (currentState.liveMedia?.can_toggle_play_pause === false) return;
    runTransportCommand(async (isCurrent) => {
      const media = currentState.liveMedia;
      if (!media || media.can_toggle_play_pause === false) return;
      const request = media.playback_state_known !== false
        ? { target: !currentState.isPlaying, expiresAt: performance.now() + COMMAND_SETTLE_MS }
        : null;
      if (request) {
        optimisticPlayState = request;
        showPlaybackState(request.target);
      }
      try {
        await tauriBridge.toggleMediaPlayPause(media.session_id);
      } catch (error) {
        if (request && optimisticPlayState === request && isCurrent()) {
          optimisticPlayState = null;
          const latest = currentState.liveMedia;
          showPlaybackState(latest?.playback_state_known !== false && latest?.is_playing === true);
        }
        throw error;
      }
      if (request && optimisticPlayState === request && isCurrent()) {
        request.expiresAt = performance.now() + COMMAND_SETTLE_MS;
      }
    });
  }, []);

  const nextTrack = useCallback((e?: React.MouseEvent) => {
    if (e) e.stopPropagation();
    tauriBridge.mediaNextTrack(currentState.liveMedia?.session_id).catch(console.error);
    setTimeout(fetchAndUpdate, 500);
  }, []);

  const prevTrack = useCallback((e?: React.MouseEvent) => {
    if (e) e.stopPropagation();
    tauriBridge.mediaPrevTrack(currentState.liveMedia?.session_id).catch(console.error);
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
    const { liveMedia, durationSec } = currentState;
    if (!liveMedia || liveMedia.can_seek === false || durationSec <= 0 || !Number.isFinite(sec)) return;
    const boundedSec = Math.min(durationSec, Math.max(0, sec));
    const seek = { expiresAt: Infinity };
    pendingSeek = seek;
    mediaRevision++;
    // Keep the scrubber on the selected position while the player applies it.
    anchorPositionSec = boundedSec;
    anchorTimestamp = performance.now();
    currentState = { ...currentState, currentSec: boundedSec, progressPercent: boundedSec / durationSec * 100, hasPosition: true };
    notifyProgressListeners();
    notifyAnchorListeners(true);
    updatePlaybackTicker();

    runTransportCommand(async (isCurrent) => {
      if (pendingSeek !== seek) return;
      try {
        if (currentState.liveMedia?.can_seek !== false && currentState.durationSec > 0) {
          await tauriBridge.mediaSeek(Math.min(currentState.durationSec, boundedSec), liveMedia.session_id);
        }
        if (isCurrent() && pendingSeek === seek) seek.expiresAt = performance.now() + SEEK_SETTLE_MS;
      } catch (error) {
        if (isCurrent() && pendingSeek === seek) seek.expiresAt = performance.now();
        throw error;
      }
    }, SEEK_SETTLE_MS);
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
    hasPosition: currentState.hasPosition,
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
      hasPosition: currentState.hasPosition,
    });
    return () => {
      progressListeners.delete(setProgress);
      updatePlaybackTicker();
    };
  }, [active]);

  return progress;
}
