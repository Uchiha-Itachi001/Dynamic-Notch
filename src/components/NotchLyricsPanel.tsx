import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { LyricsStatus } from "../hooks/useLyrics";
import { getMediaPlaybackPosition, isMediaPlaying, subscribePlaybackAnchor } from "../hooks/useMediaSession";
import { getLyricLineDepth, LyricsTrackResult, resolveLineWordTimings } from "../services/lyricsParser";
import { applyVocalFrameToWordNodes, type VocalSyncEngine, type VocalSyncFrame } from "../services/vocalSyncEngine";

interface NotchLyricsPanelProps {
  status: LyricsStatus;
  lyrics: LyricsTrackResult | null;
  activeIndex: number;
  playbackRate?: number;
  durationSec: number;
  canSeek: boolean;
  trackKey?: string;
  vocalSync: VocalSyncEngine;
  audioEnabled: boolean;
  onSeek: (seconds: number) => void;
  onRetry: () => void;
}

const INTERLUDE_ONLY_PATTERN = /^[\s\u266A\u266B\u266C\u2669\u{1F3B5}\u{1F3B6}\u2022\u00B7]+$/u;
const INITIAL_SETTLE_MS = 620;
const BROWSE_HOLD_MS = 2600;

export function isInterludeLine(text: string): boolean {
  return INTERLUDE_ONLY_PATTERN.test(text);
}

export const NotchLyricsPanel: React.FC<NotchLyricsPanelProps> = ({
  status,
  lyrics,
  activeIndex,
  playbackRate = 1,
  durationSec,
  canSeek,
  trackKey,
  vocalSync,
  audioEnabled,
  onSeek,
  onRetry,
}) => {
  const scrollRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const lineRefs = useRef<(HTMLButtonElement | HTMLDivElement | null)[]>([]);
  const wordRefs = useRef<(HTMLSpanElement | null)[]>([]);
  const manualScrollUntilRef = useRef(0);
  const browseTimeoutRef = useRef(0);
  const [isManualScrolling, setIsManualScrolling] = useState(false);
  const settleUntilRef = useRef(performance.now() + INITIAL_SETTLE_MS);
  const scrollRafRef = useRef(0);
  const scrollTargetRef = useRef(0);
  const lastTrackRef = useRef("");
  const lastCenteredIndexRef = useRef(-1);
  const activeIndexRef = useRef(activeIndex);
  activeIndexRef.current = activeIndex;

  const syncedLines = lyrics?.syncedLines ?? [];
  const plainLines = lyrics?.plainLines ?? [];
  const hasSynced = syncedLines.length > 0;
  const hasPlain = !hasSynced && plainLines.length > 0;
  const trackSignature = trackKey || (lyrics ? `${lyrics.trackName}__${lyrics.artistName}` : "");
  lineRefs.current.length = syncedLines.length;

  const activeLine = hasSynced && activeIndex >= 0 ? syncedLines[activeIndex] : undefined;
  const activeWords = useMemo(() => {
    if (!activeLine || isInterludeLine(activeLine.text)) return [];
    // A lone line timestamp is not a word cue. Keep line-only LRC intact,
    // including old offline entries with unverified word data removed.
    if (!activeLine.words?.length && activeLine.endSec == null) return [];
    return resolveLineWordTimings(syncedLines, activeIndex, durationSec || lyrics?.durationSec);
  }, [activeLine, syncedLines, activeIndex, durationSec, lyrics?.durationSec]);
  const hasExplicitWordTimings = Boolean(activeLine?.words?.length);
  const lineEndSec = Math.min(activeLine?.endSec ?? Infinity, durationSec > 0 ? durationSec : Infinity);
  wordRefs.current.length = activeWords.length;

  const stopScrollAnimation = useCallback(() => {
    if (scrollRafRef.current) {
      cancelAnimationFrame(scrollRafRef.current);
      scrollRafRef.current = 0;
    }
  }, []);

  const centerActiveLine = useCallback((immediate: boolean) => {
    const idx = activeIndexRef.current;
    if (!hasSynced || idx < 0) return;
    if (!immediate && performance.now() < manualScrollUntilRef.current) return;
    const container = scrollRef.current;
    const activeNode = lineRefs.current[idx];
    if (!container || !activeNode || container.clientHeight <= 0) return;

    const maxScroll = Math.max(0, container.scrollHeight - container.clientHeight);
    const targetTop = Math.max(
      0,
      Math.min(
        maxScroll,
        activeNode.offsetTop - container.clientHeight / 2 + activeNode.offsetHeight / 2,
      ),
    );
    scrollTargetRef.current = targetTop;

    const reduceMotion = typeof window !== "undefined"
      && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    if (immediate || reduceMotion) {
      stopScrollAnimation();
      container.scrollTop = targetTop;
      return;
    }

    if (Math.abs(container.scrollTop - targetTop) < 0.75) {
      container.scrollTop = targetTop;
      return;
    }

    if (scrollRafRef.current) return;
    let lastTime = performance.now();
    // WebView2 can round scrollTop writes to a device pixel. Accumulate the
    // fractional position so the last few pixels still settle at high refresh rates.
    let position = container.scrollTop;
    const step = (now: number) => {
      const el = scrollRef.current;
      if (!el) {
        scrollRafRef.current = 0;
        return;
      }
      const dt = Math.min(0.05, Math.max(0.004, (now - lastTime) / 1000));
      lastTime = now;
      const target = scrollTargetRef.current;
      const diff = target - position;
      if (Math.abs(diff) <= 0.6) {
        el.scrollTop = target;
        scrollRafRef.current = 0;
        return;
      }
      const factor = 1 - Math.exp(-10.5 * dt);
      position += diff * factor;
      el.scrollTop = position;
      scrollRafRef.current = requestAnimationFrame(step);
    };
    scrollRafRef.current = requestAnimationFrame(step);
  }, [hasSynced, stopScrollAnimation]);

  const clearManualBrowse = useCallback(() => {
    manualScrollUntilRef.current = 0;
    window.clearTimeout(browseTimeoutRef.current);
    browseTimeoutRef.current = 0;
    setIsManualScrolling(false);
  }, []);

  useEffect(() => {
    settleUntilRef.current = performance.now() + INITIAL_SETTLE_MS;
    lastCenteredIndexRef.current = -1;
    return () => {
      stopScrollAnimation();
      window.clearTimeout(browseTimeoutRef.current);
    };
  }, [stopScrollAnimation]);

  useEffect(() => {
    if (lastTrackRef.current === trackSignature) return;
    lastTrackRef.current = trackSignature;
    clearManualBrowse();
    settleUntilRef.current = performance.now() + INITIAL_SETTLE_MS;
    lastCenteredIndexRef.current = -1;
    stopScrollAnimation();
    if (scrollRef.current) {
      scrollRef.current.scrollTop = 0;
    }
  }, [trackSignature, clearManualBrowse, stopScrollAnimation]);

  // Snap synchronously while the notch widens (348px -> 584px) or first positions a song,
  // then glide with damped spring motion on subsequent lyric line switches.
  useLayoutEffect(() => {
    if (!hasSynced || activeIndex < 0) return;
    const isInitialPosition = lastCenteredIndexRef.current < 0;
    const isExpanding = performance.now() < settleUntilRef.current;
    lastCenteredIndexRef.current = activeIndex;
    centerActiveLine(isInitialPosition || isExpanding);
  }, [hasSynced, activeIndex, trackSignature, centerActiveLine]);

  useLayoutEffect(() => {
    if (!activeWords.length) return;
    let raf = 0;
    let idleTimer = 0;
    const rate = Number.isFinite(playbackRate) && playbackRate > 0 ? playbackRate : 1;
    const motionPreference = window.matchMedia("(prefers-reduced-motion: reduce)");
    const input = {
      trackKey: trackSignature, lineKey: `${trackSignature}__${activeIndex}`, words: activeWords,
      hasExplicitWordTimings, lineEndSec, audioEnabled, posSec: 0, nowMs: 0, isPlaying: false,
    };
    const frame: VocalSyncFrame = {
      completedWordCount: 0, activeWordIndex: -1, activeWordProgress: 0, vocalActive: false, usingAudioSync: false,
    };

    const paint = () => {
      if (document.hidden) return;
      input.posSec = getMediaPlaybackPosition();
      input.nowMs = performance.now();
      input.isPlaying = isMediaPlaying();
      vocalSync.evaluateLineInto(input, frame);
      applyVocalFrameToWordNodes(wordRefs.current, activeWords.length, frame);
      if (!input.isPlaying || frame.completedWordCount === activeWords.length) return;

      // Clock-driven rests and reduced-motion text only change at a cue boundary.
      if ((hasExplicitWordTimings || !audioEnabled) && (motionPreference.matches || frame.activeWordIndex < 0)) {
        const index = frame.completedWordCount;
        const wordBoundary = frame.activeWordIndex < 0 ? activeWords[index].timeSec
          : Math.min(activeWords[index].endSec, activeWords[index + 1]?.timeSec ?? Infinity);
        const boundary = Math.min(wordBoundary, lineEndSec);
        idleTimer = window.setTimeout(paint, Math.max(1, Math.ceil((boundary - input.posSec) * 1000 / rate)));
        return;
      }
      raf = requestAnimationFrame(paint);
    };

    const syncPlayback = () => {
      cancelAnimationFrame(raf);
      window.clearTimeout(idleTimer);
      paint();
    };
    const unsubAnchor = subscribePlaybackAnchor((positionChanged) => {
      if (positionChanged) vocalSync.resetLine();
      syncPlayback();
    });
    syncPlayback();
    motionPreference.addEventListener("change", syncPlayback);
    document.addEventListener("visibilitychange", syncPlayback);
    return () => {
      unsubAnchor();
      motionPreference.removeEventListener("change", syncPlayback);
      document.removeEventListener("visibilitychange", syncPlayback);
      cancelAnimationFrame(raf);
      window.clearTimeout(idleTimer);
    };
  }, [activeIndex, activeWords, audioEnabled, hasExplicitWordTimings, lineEndSec, playbackRate, trackSignature, vocalSync]);

  // Re-pin the active line whenever the widening notch changes line-wrapping heights.
  useEffect(() => {
    const container = scrollRef.current;
    const list = listRef.current;
    if (!container || !hasSynced || typeof ResizeObserver === "undefined") return;

    const observer = new ResizeObserver(() => {
      if (performance.now() < manualScrollUntilRef.current) return;
      centerActiveLine(performance.now() < settleUntilRef.current);
    });
    observer.observe(container);
    if (list) observer.observe(list);
    return () => observer.disconnect();
  }, [hasSynced, centerActiveLine]);

  const pauseAutoScroll = useCallback(() => {
    manualScrollUntilRef.current = performance.now() + BROWSE_HOLD_MS;
    stopScrollAnimation();
    setIsManualScrolling(true);
    window.clearTimeout(browseTimeoutRef.current);
    browseTimeoutRef.current = window.setTimeout(() => {
      browseTimeoutRef.current = 0;
      manualScrollUntilRef.current = 0;
      setIsManualScrolling(false);
      centerActiveLine(false);
    }, BROWSE_HOLD_MS);
  }, [stopScrollAnimation, centerActiveLine]);

  return (
    <div
      className="notch-lyrics-panel"
      data-volume-gesture-ignore
      onClick={(event) => event.stopPropagation()}
    >
      {hasPlain && <span className="notch-lyrics-pill">Plain</span>}

      <div
        ref={scrollRef}
        className="notch-lyrics-viewport"
        onWheel={pauseAutoScroll}
        onTouchStart={pauseAutoScroll}
      >
        {status === "loading" && (
          <div className="notch-lyrics-skeleton" aria-label="Loading lyrics">
            <span className="notch-lyrics-skel-line notch-lyrics-skel-line--mid" />
            <span className="notch-lyrics-skel-line notch-lyrics-skel-line--wide" />
            <span className="notch-lyrics-skel-line notch-lyrics-skel-line--mid" />
            <span className="notch-lyrics-skel-line notch-lyrics-skel-line--short" />
          </div>
        )}

        {status === "error" && (
          <div className="notch-lyrics-empty">
            <span>Could not load lyrics</span>
            <button
              type="button"
              className="notch-lyrics-retry"
              onClick={(event) => {
                event.stopPropagation();
                onRetry();
              }}
            >
              Retry
            </button>
          </div>
        )}

        {(status === "empty" || status === "idle") && (
          <div className="notch-lyrics-empty">
            <span>{status === "idle" ? "Waiting for track metadata" : "No lyrics found"}</span>
          </div>
        )}

        {status === "ready" && lyrics?.instrumental && !hasSynced && !hasPlain && (
          <div className="notch-lyrics-empty">
            <span>Instrumental track</span>
          </div>
        )}

        {hasSynced && (
          <div
            ref={listRef}
            className="notch-lyrics-list notch-lyrics-list--synced"
            data-browsing={isManualScrolling ? "true" : undefined}
            role="list"
          >
            {syncedLines.map((line, index) => {
              const depth = getLyricLineDepth(index, activeIndex);
              const isActive = depth.role === "active";
              const stateClass = isActive
                ? "notch-lyrics-line--active"
                : depth.distance === 1
                  ? `notch-lyrics-line--${depth.role} notch-lyrics-line--near`
                  : `notch-lyrics-line--${depth.role}`;

              const interlude = isInterludeLine(line.text);
              const content = interlude ? (
                <span className="notch-lyrics-interlude" aria-label="Instrumental interlude">
                  <i /><i /><i />
                </span>
              ) : isActive && activeWords.length > 0 ? (
                activeWords.map((word, wi) => (
                  <React.Fragment key={wi}>
                    {wi > 0 ? " " : ""}
                    <span
                      ref={(node) => { wordRefs.current[wi] = node; }}
                      className="notch-lyric-word"
                    >
                      {word.text}
                    </span>
                  </React.Fragment>
                ))
              ) : line.text;

              return canSeek ? (
                <button
                  key={`${line.timeSec}-${index}`}
                  ref={(node) => { lineRefs.current[index] = node; }}
                  type="button"
                  data-distance={depth.distance}
                  aria-label={interlude ? "Instrumental break" : undefined}
                  className={`notch-lyrics-line ${stateClass}`}
                  onClick={(event) => {
                    event.stopPropagation();
                    clearManualBrowse();
                    onSeek(line.timeSec);
                  }}
                >
                  {content}
                </button>
              ) : (
                <div
                  key={`${line.timeSec}-${index}`}
                  ref={(node) => { lineRefs.current[index] = node; }}
                  data-distance={depth.distance}
                  className={`notch-lyrics-line ${stateClass}`}
                >
                  {content}
                </div>
              );
            })}
          </div>
        )}

        {hasPlain && (
          <div ref={listRef} className="notch-lyrics-list notch-lyrics-list--plain" role="list">
            {plainLines.map((line, index) => (
              line ? (
                <div key={`plain-${index}`} className="notch-lyrics-line notch-lyrics-line--plain">
                  {line}
                </div>
              ) : (
                <div key={`gap-${index}`} className="notch-lyrics-gap" aria-hidden="true" />
              )
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
