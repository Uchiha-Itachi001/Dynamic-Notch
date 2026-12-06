import React, { useCallback, useEffect, useLayoutEffect, useRef } from "react";
import { LyricsStatus } from "../hooks/useLyrics";
import { LyricsTrackResult } from "../services/lyricsParser";

interface NotchLyricsPanelProps {
  status: LyricsStatus;
  lyrics: LyricsTrackResult | null;
  activeIndex: number;
  canSeek: boolean;
  onSeek: (seconds: number) => void;
  onRetry: () => void;
}

const INTERLUDE_ONLY_PATTERN = /^[\s\u266A\u266B\u266C\u2669\u{1F3B5}\u{1F3B6}\u2022\u00B7]+$/u;
const INITIAL_SETTLE_MS = 620;

function isInterludeLine(text: string): boolean {
  return INTERLUDE_ONLY_PATTERN.test(text);
}

export const NotchLyricsPanel: React.FC<NotchLyricsPanelProps> = ({
  status,
  lyrics,
  activeIndex,
  canSeek,
  onSeek,
  onRetry,
}) => {
  const scrollRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const lineRefs = useRef<(HTMLButtonElement | HTMLDivElement | null)[]>([]);
  const manualScrollUntilRef = useRef(0);
  const settleUntilRef = useRef(performance.now() + INITIAL_SETTLE_MS);
  const scrollRafRef = useRef(0);
  const scrollTargetRef = useRef(0);
  const lastTrackRef = useRef("");
  const lastCenteredIndexRef = useRef(-1);

  const syncedLines = lyrics?.syncedLines ?? [];
  const plainLines = lyrics?.plainLines ?? [];
  const hasSynced = syncedLines.length > 0;
  const hasPlain = !hasSynced && plainLines.length > 0;
  const trackSignature = lyrics ? `${lyrics.trackName}__${lyrics.artistName}` : "";
  lineRefs.current.length = syncedLines.length;

  const stopScrollAnimation = useCallback(() => {
    if (scrollRafRef.current) {
      cancelAnimationFrame(scrollRafRef.current);
      scrollRafRef.current = 0;
    }
  }, []);

  const centerActiveLine = useCallback((immediate: boolean) => {
    if (!hasSynced || activeIndex < 0) return;
    if (!immediate && performance.now() < manualScrollUntilRef.current) return;
    const container = scrollRef.current;
    const activeNode = lineRefs.current[activeIndex];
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
  }, [hasSynced, activeIndex, stopScrollAnimation]);

  useEffect(() => {
    settleUntilRef.current = performance.now() + INITIAL_SETTLE_MS;
    lastCenteredIndexRef.current = -1;
    return stopScrollAnimation;
  }, [stopScrollAnimation]);

  useEffect(() => {
    if (lastTrackRef.current === trackSignature) return;
    lastTrackRef.current = trackSignature;
    manualScrollUntilRef.current = 0;
    settleUntilRef.current = performance.now() + INITIAL_SETTLE_MS;
    lastCenteredIndexRef.current = -1;
    stopScrollAnimation();
    if (scrollRef.current) {
      scrollRef.current.scrollTop = 0;
    }
  }, [trackSignature, stopScrollAnimation]);

  // Snap synchronously while the notch widens (348px -> 584px) or first positions a song,
  // then glide with damped spring motion on subsequent lyric line switches.
  useLayoutEffect(() => {
    if (!hasSynced || activeIndex < 0) return;
    const isInitialPosition = lastCenteredIndexRef.current < 0;
    const isExpanding = performance.now() < settleUntilRef.current;
    lastCenteredIndexRef.current = activeIndex;
    centerActiveLine(isInitialPosition || isExpanding);
  }, [hasSynced, activeIndex, trackSignature, centerActiveLine]);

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

  const pauseAutoScroll = () => {
    manualScrollUntilRef.current = performance.now() + 2600;
    stopScrollAnimation();
  };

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
          <div ref={listRef} className="notch-lyrics-list notch-lyrics-list--synced" role="list">
            {syncedLines.map((line, index) => {
              const distance = activeIndex < 0 ? 1 : Math.abs(index - activeIndex);
              const stateClass = activeIndex < 0
                ? "notch-lyrics-line--upcoming"
                : index === activeIndex
                  ? "notch-lyrics-line--active"
                  : index < activeIndex
                    ? (distance === 1 ? "notch-lyrics-line--past notch-lyrics-line--near" : "notch-lyrics-line--past")
                    : (distance === 1 ? "notch-lyrics-line--upcoming notch-lyrics-line--near" : "notch-lyrics-line--upcoming");

              const interlude = isInterludeLine(line.text);
              const content = interlude ? (
                <span className="notch-lyrics-interlude" aria-label="Instrumental interlude">
                  <i /><i /><i />
                </span>
              ) : line.text;

              return canSeek ? (
                <button
                  key={`${line.timeSec}-${index}`}
                  ref={(node) => { lineRefs.current[index] = node; }}
                  type="button"
                  aria-label={interlude ? "Instrumental break" : undefined}
                  className={`notch-lyrics-line ${stateClass}`}
                  onClick={(event) => {
                    event.stopPropagation();
                    manualScrollUntilRef.current = 0;
                    onSeek(line.timeSec);
                  }}
                >
                  {content}
                </button>
              ) : (
                <div
                  key={`${line.timeSec}-${index}`}
                  ref={(node) => { lineRefs.current[index] = node; }}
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
