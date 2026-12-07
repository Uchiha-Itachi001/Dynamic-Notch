import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { LyricsStatus } from "../hooks/useLyrics";
import { getMediaPlaybackPosition, subscribePlaybackAnchor, useMediaProgress } from "../hooks/useMediaSession";
import { getLyricLineDepth, LyricsTrackResult, resolveLineWordTimings } from "../services/lyricsParser";
import { applyVocalFrameToWordNodes, type VocalSyncFrame, VocalSyncEngine } from "../services/vocalSyncEngine";

interface NotchLyricsPanelProps {
  status: LyricsStatus;
  lyrics: LyricsTrackResult | null;
  activeIndex: number;
  isPlaying: boolean;
  playbackRate?: number;
  durationSec: number;
  canSeek: boolean;
  trackKey?: string;
  vocalSync?: VocalSyncEngine;
  audioEnabled?: boolean;
  onSeek: (seconds: number) => void;
  onRetry: () => void;
}

const INTERLUDE_ONLY_PATTERN = /^[\s\u266A\u266B\u266C\u2669\u{1F3B5}\u{1F3B6}\u2022\u00B7]+$/u;
const INITIAL_SETTLE_MS = 620;
const BROWSE_HOLD_MS = 2600;

function isInterludeLine(text: string): boolean {
  return INTERLUDE_ONLY_PATTERN.test(text);
}

export const NotchLyricsPanel: React.FC<NotchLyricsPanelProps> = ({
  status,
  lyrics,
  activeIndex,
  isPlaying,
  playbackRate = 1,
  durationSec,
  canSeek,
  trackKey,
  vocalSync,
  audioEnabled = false,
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
  const [fallbackSync] = useState(() => new VocalSyncEngine());
  const syncEngine = vocalSync ?? fallbackSync;
  const wordFrameRef = useRef<VocalSyncFrame>({
    activeWordIndex: -1,
    activeWordProgress: 0,
    vocalActive: false,
    usingAudioSync: false,
  });

  const syncedLines = lyrics?.syncedLines ?? [];
  const plainLines = lyrics?.plainLines ?? [];
  const hasSynced = syncedLines.length > 0;
  const hasPlain = !hasSynced && plainLines.length > 0;
  const trackSignature = trackKey || (lyrics ? `${lyrics.trackName}__${lyrics.artistName}` : "");
  lineRefs.current.length = syncedLines.length;

  const pausedProgress = useMediaProgress(hasSynced && activeIndex >= 0 && !isPlaying);
  const activeLine = hasSynced && activeIndex >= 0 ? syncedLines[activeIndex] : undefined;
  const hasExplicitWordTimings = Boolean(activeLine?.words && activeLine.words.length > 0);

  const activeWords = useMemo(() => {
    if (!activeLine || isInterludeLine(activeLine.text)) return [];
    return resolveLineWordTimings(syncedLines, activeIndex, durationSec || lyrics?.durationSec);
  }, [activeLine, activeIndex, syncedLines, durationSec, lyrics?.durationSec]);
  wordRefs.current.length = activeWords.length;

  const paintWords = useCallback((positionSec: number, nowMs = performance.now()): VocalSyncFrame => {
    if (!activeWords.length) {
      wordFrameRef.current.activeWordIndex = -1;
      wordFrameRef.current.activeWordProgress = 0;
      return wordFrameRef.current;
    }
    const frame = syncEngine.evaluateLineInto({
      trackKey: trackSignature,
      lineKey: `${trackSignature}__${activeIndex}`,
      words: activeWords,
      hasExplicitWordTimings,
      posSec: positionSec,
      nowMs,
      isPlaying,
      audioEnabled,
    }, wordFrameRef.current);
    applyVocalFrameToWordNodes(wordRefs.current, activeWords.length, frame);
    return frame;
  }, [activeWords, activeIndex, trackSignature, hasExplicitWordTimings, isPlaying, audioEnabled, syncEngine]);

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
    const step = (now: number) => {
      const el = scrollRef.current;
      if (!el) {
        scrollRafRef.current = 0;
        return;
      }
      const dt = Math.min(0.05, Math.max(0.004, (now - lastTime) / 1000));
      lastTime = now;
      const target = scrollTargetRef.current;
      const diff = target - el.scrollTop;
      if (Math.abs(diff) <= 0.6) {
        el.scrollTop = target;
        scrollRafRef.current = 0;
        return;
      }
      const factor = 1 - Math.exp(-10.5 * dt);
      el.scrollTop += diff * factor;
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

  // Paint current word fill immediately on line switch, pause, or seek.
  useLayoutEffect(() => {
    if (!activeWords.length) return;
    paintWords(getMediaPlaybackPosition());
  }, [activeWords, activeIndex, isPlaying, pausedProgress.currentSec, paintWords]);

  // 60fps-capped word-by-word fill via CSS vars; idles on solo tails and reduced-motion.
  useEffect(() => {
    if (!isPlaying || !activeWords.length) return;
    let frame = 0;
    let idleTimer = 0;
    let lastPaintMs = 0;
    const rate = Number.isFinite(playbackRate) && playbackRate > 0 ? playbackRate : 1;
    const reduceMotion = typeof window !== "undefined"
      && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

    const scheduleReducedStep = () => {
      window.clearTimeout(idleTimer);
      if (document.hidden) return;
      const pos = getMediaPlaybackPosition();
      const painted = paintWords(pos, performance.now());
      const nextIdx = painted.activeWordIndex + 1;
      if (nextIdx >= 0 && nextIdx < activeWords.length) {
        const deltaSec = activeWords[nextIdx].timeSec - pos;
        const delay = deltaSec > 0
          ? Math.min(10_000, Math.max(16, Math.ceil((deltaSec / rate) * 1000)))
          : 160;
        idleTimer = window.setTimeout(scheduleReducedStep, delay);
      } else {
        idleTimer = window.setTimeout(scheduleReducedStep, 220);
      }
    };

    const pollIdleTail = () => {
      idleTimer = window.setTimeout(() => {
        if (document.hidden) return;
        const check = paintWords(getMediaPlaybackPosition(), performance.now());
        if (check.activeWordIndex < activeWords.length) {
          lastPaintMs = 0;
          frame = requestAnimationFrame(tick);
        } else {
          pollIdleTail();
        }
      }, 160);
    };

    const tick = (now: number) => {
      if (document.hidden) return;
      // Gate below 16.6ms so 60Hz displays never skip jittery frames while 120Hz+ halves writes.
      if (lastPaintMs === 0 || now - lastPaintMs >= 12) {
        lastPaintMs = now;
        const painted = paintWords(getMediaPlaybackPosition(), now);
        if (painted.activeWordIndex >= activeWords.length) {
          frame = 0;
          pollIdleTail();
          return;
        }
      }
      frame = requestAnimationFrame(tick);
    };

    const syncVisibility = () => {
      cancelAnimationFrame(frame);
      window.clearTimeout(idleTimer);
      frame = 0;
      if (document.hidden) return;
      if (reduceMotion) {
        scheduleReducedStep();
      } else {
        lastPaintMs = 0;
        paintWords(getMediaPlaybackPosition(), performance.now());
        frame = requestAnimationFrame(tick);
      }
    };
    const unsubAnchor = reduceMotion ? subscribePlaybackAnchor(scheduleReducedStep) : undefined;
    syncVisibility();
    document.addEventListener("visibilitychange", syncVisibility);
    return () => {
      unsubAnchor?.();
      document.removeEventListener("visibilitychange", syncVisibility);
      cancelAnimationFrame(frame);
      window.clearTimeout(idleTimer);
    };
  }, [isPlaying, playbackRate, activeWords, paintWords]);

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
