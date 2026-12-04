import { notchStorage } from "../services/notchStorage.ts";
import React, { useState, useEffect, useLayoutEffect, useRef, useCallback } from "react";
import { listen } from "@tauri-apps/api/event";
import { Volume2, VolumeX } from "lucide-react";
import { usePowerStatus, useSystemMetrics } from "../hooks/useSystemMetrics";
import { getMediaPlaybackPosition, useMediaProgress, useMediaSession } from "../hooks/useMediaSession";
import { useBluetooth } from "../hooks/useBluetooth";
import { useOSDEvents } from "../hooks/useOSDEvents";
import { useSystemEvents } from "../hooks/useSystemEvents";
import { tauriBridge } from "../services/tauriBridge";
import { calcNetPercent, formatBytes, formatRate, formatTime, getBatteryColor, getTrackColor } from "../services/notchFormatters";
import { NotchOsd } from "./NotchOsd";
import { NotchContent, type PageSlide } from "./NotchContent";
import { useNotchRegion } from "../hooks/useNotchRegion";
import { useAudioLevels } from "../hooks/useAudioLevels";
import { IdleCompanion } from "./IdleCompanion";
import { SharedToolShell, ToolNav, CalendarCard, CaptureCard, FocusCard, ToolBadge, TOOL_PAGES, type CompactTool, type ToolPage } from "./NotchTools";
import { useFocusTimer } from "../hooks/useFocusTimer";
import { useQuickCapture } from "../hooks/useQuickCapture";
import {
  COMPACT_AUTO_RETURN_MS,
  resolveCompactAutoReturnTarget,
  stepCompactSwipePage,
  stepExpandedSwipePage,
  useNotchPageSwipe,
  type CompactSwipePage,
} from "../hooks/useNotchPageSwipe";
import { parseCompanionDelay, readCompanionDelay, resolvePipTheme } from "../services/companionSettings";
import { extractSafeDroppedText, hasSafeDroppableText } from "../services/captureSanitizer";
import "../styles/island.css";
import "../styles/notch-surface.css";

const ART_PLACEHOLDER = "/albumcover-placeholder.png";
type HomeCard = "media" | "settings" | "calendar" | "bluetooth";
type ExpandedCard = HomeCard | CompactTool;

function handleArtworkError(event: React.SyntheticEvent<HTMLImageElement>, fallback?: string) {
  const image = event.currentTarget;
  if (fallback && image.getAttribute("src") !== fallback && image.getAttribute("src") !== ART_PLACEHOLDER) {
    image.src = fallback;
  } else if (image.getAttribute("src") !== ART_PLACEHOLDER) {
    image.src = ART_PLACEHOLDER;
  }
}

function NotchRim({ dropTarget = false }: { dropTarget?: boolean }) {
  return (
    <span className={dropTarget ? "notch-rim notch-rim--drop-target" : "notch-rim"} aria-hidden="true">
      <span className="notch-rim-line" />
      <span className="notch-rim-curve notch-rim-curve--left" />
      <span className="notch-rim-curve notch-rim-curve--right" />
    </span>
  );
}

/* ─── Priority ordering for OSD states ──────────────────────────────────────
   Higher priority states take over the notch, lower ones queue/dismiss.
   call_incoming > recording > mic_muted > timer > download >
   notification > volume > brightness > dnd > (media/settings)
   ────────────────────────────────────────────────────────────────────────── */

const MediaScrubber: React.FC<{
  active: boolean;
  canSeek: boolean;
  onSeek: (seconds: number) => void;
}> = ({ active, canSeek, onSeek }) => {
  const progress = useMediaProgress(active);
  const duration = progress.durationSec;
  const enabled = active && canSeek && duration > 0;
  const [preview, setPreview] = useState<number | null>(null);
  const dragging = useRef(false);
  const positionVisible = progress.hasPosition || preview !== null;
  const currentSec = Math.min(duration, Math.max(0, preview ?? progress.currentSec));
  const trackRef = useRef<HTMLDivElement>(null);
  const paintProgress = useCallback(() => {
    const position = preview ?? getMediaPlaybackPosition();
    const ratio = duration > 0 ? Math.min(1, Math.max(0, position / duration)) : 0;
    trackRef.current?.style.setProperty("--media-progress", String(ratio));
  }, [duration, preview]);

  // Paint seeks/pauses before the browser displays the next frame.
  useLayoutEffect(() => { if (active) paintProgress(); }, [paintProgress, progress.progressPercent, progress.isPlaying, active]);
  useEffect(() => {
    if (!active || !progress.isPlaying || duration <= 0 || preview !== null) return;
    let frame = 0;
    const tick = () => {
      paintProgress();
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [active, progress.isPlaying, duration, paintProgress, preview]);

  const endDrag = () => {
    dragging.current = false;
    setPreview(null);
  };
  useEffect(() => {
    if (!enabled) endDrag();
  }, [enabled]);

  if (duration <= 0) {
    return (
      <div className="notch-card-scrubber-row">
        {progress.hasPosition && <span className="notch-time-label">{formatTime(progress.currentSec)}</span>}
        <span className="notch-time-note">{progress.hasPosition ? "Duration unavailable" : "Playback timing unavailable"}</span>
      </div>
    );
  }

  return (
    <div className="notch-card-scrubber-row">
      <span className="notch-time-label">{positionVisible ? formatTime(currentSec) : "—"}</span>
      <div ref={trackRef} className="notch-scrubber-track notch-scrubber-track--continuous" data-seekable={enabled}
        data-position-known={positionVisible}>
        <div className="notch-scrubber-fill" />
        <div className="notch-scrubber-marker">
          <div className="notch-scrubber-thumb" />
        </div>
        <input type="range" className="notch-seek-input" aria-label="Playback position"
          aria-valuetext={positionVisible ? `${formatTime(currentSec)} of ${formatTime(duration)}` : "Position unavailable"}
          disabled={!enabled} min={0} max={duration} step={duration < 1 ? duration / 100 : 1}
          value={duration < 1 ? currentSec : Math.floor(currentSec)}
          onPointerDown={(event) => {
            if (!event.isPrimary || event.button !== 0) return;
            dragging.current = true;
            setPreview(event.currentTarget.valueAsNumber);
            event.currentTarget.setPointerCapture(event.pointerId);
          }}
          onChange={(event) => {
            const seconds = event.currentTarget.valueAsNumber;
            if (dragging.current) setPreview(seconds);
            else onSeek(seconds);
          }}
          onPointerUp={(event) => {
            if (!event.isPrimary || !dragging.current) return;
            onSeek(event.currentTarget.valueAsNumber);
            endDrag();
          }}
          onLostPointerCapture={endDrag} onPointerCancel={endDrag}
          onClick={(event) => event.stopPropagation()}
        />
      </div>
      <span className="notch-time-label">{formatTime(duration)}</span>
    </div>
  );
};

// Isolated minute-aligned clock so DynamicNotch avoids 1-second root re-renders.
const CompactClock: React.FC = React.memo(() => {
  const [currentTime, setCurrentTime] = useState(() =>
    new Date().toLocaleTimeString([], { hour: "numeric", minute: "2-digit", hour12: true }),
  );

  useEffect(() => {
    let timer = 0;
    const scheduleNext = () => {
      const now = new Date();
      const delay = Math.max(1000, (60 - now.getSeconds()) * 1000 - now.getMilliseconds() + 50);
      timer = window.setTimeout(() => {
        setCurrentTime(new Date().toLocaleTimeString([], { hour: "numeric", minute: "2-digit", hour12: true }));
        scheduleNext();
      }, delay);
    };
    scheduleNext();
    return () => window.clearTimeout(timer);
  }, []);

  const match = currentTime.match(/^(.*?)\s*([A-Za-z]{2,})$/);
  const timeDigits = match ? match[1] : currentTime;
  const timePeriod = match ? match[2] : "";
  return (
    <div className="notch-compact-clock-widget">
      <div className="notch-compact-digits-wrapper">
        <span className="notch-compact-digits">{timeDigits}</span>
        {timePeriod && <span className="notch-compact-period">{timePeriod}</span>}
      </div>
    </div>
  );
});

const FileHub = React.lazy(() => import("./Shortcuts"));

export const DynamicNotch: React.FC = () => {
  const [companionDelay, setCompanionDelay] = useState(readCompanionDelay);
  const [companionReady, setCompanionReady] = useState(false);
  const [companionHovered, setCompanionHovered] = useState(false);
  const showBattery = true;
  const [mediaBgMode, setMediaBgMode] = useState<"cover" | "tint" | "plain">(() => {
    try {
      const saved = notchStorage.getItem("notch_media_background");
      if (saved === "black") return "plain";
      return saved === "tint" || saved === "plain" || saved === "cover" ? saved : "cover";
    } catch {
      return "plain";
    }
  });

  const [displayStyle, setDisplayStyle] = useState<"notch" | "island">(() => {
    try {
      const saved = notchStorage.getItem("notch_display_style");
      return saved === "notch" ? "notch" : "island";
    } catch {
      return "island";
    }
  });

  const [islandTheme, setIslandTheme] = useState<"ios" | "oneui">(() => {
    try {
      const saved = notchStorage.getItem("notch_island_theme");
      return saved === "oneui" ? "oneui" : "ios";
    } catch {
      return "ios";
    }
  });

  const [requestedStyle, transitionToStyle] = useState<"notch" | "island">(displayStyle);
  const [stylePhase, setStylePhase] = useState<"idle" | "shrink" | "travel" | "expand">("idle");
  const requestedStyleRef = useRef(requestedStyle);
  useLayoutEffect(() => { requestedStyleRef.current = requestedStyle; }, [requestedStyle]);

  useEffect(() => {
    if (stylePhase !== "idle" || requestedStyle === displayStyle) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      setDisplayStyle(requestedStyle);
    } else {
      setStylePhase("shrink");
    }
  }, [requestedStyle, displayStyle, stylePhase]);

  useEffect(() => {
    if (stylePhase === "idle") return;
    const durations = { shrink: 230, travel: 260, expand: 500 };
    const timer = window.setTimeout(() => {
      if (stylePhase === "shrink") {
        setDisplayStyle(requestedStyleRef.current);
        setStylePhase("travel");
      } else {
        setStylePhase(stylePhase === "travel" ? "expand" : "idle");
      }
    }, durations[stylePhase]);
    return () => window.clearTimeout(timer);
  }, [stylePhase]);

  useEffect(() => {
    const handleStorage = (e: StorageEvent) => {
      if (e.key === "notch_display_style") {
        const next = e.newValue === "notch" ? "notch" : "island";
        transitionToStyle(next);
      }
      if (e.key === "notch_island_theme") {
        setIslandTheme(e.newValue === "oneui" ? "oneui" : "ios");
      }
    };
    window.addEventListener("storage", handleStorage);
    return () => window.removeEventListener("storage", handleStorage);
  }, [transitionToStyle]);

  // Core expanded-card state (persistent, user-invoked)
  const [expandedType, setExpandedType] = useState<ExpandedCard | null>(null);
  const systemMetrics = useSystemMetrics(expandedType === "settings");
  const powerStatus = usePowerStatus();
  const batteryPercent = powerStatus?.battery_percent ?? 100;
  const chargingStatus = powerStatus?.is_charging;
  const isCharging = chargingStatus ?? false;

  const { activeDevice: activeBtDevice, isConnected: isBtConnected } = useBluetooth();

  const {
    liveMedia,
    dynamicTheme,
    isPlaying: activeIsPlaying,
    durationSec: activeDuration,
    hasLiveMedia,
    togglePlay: handleTogglePlay,
    nextTrack: handleNextTrack,
    prevTrack: handlePrevTrack,
    volumeUp,
    volumeDown,
    toggleMute,
    seekTrack,
    focusMediaApp,
  } = useMediaSession(true);

  const {
    osd,
    showVolume,
    toggleVolumeMuteState,
    setVolumeMuted,
    setMicMuted,
    dismissCall,
    pauseResumeTimer,
    cancelTimer,
    showDownload,
    dismissDownload,
    dismissOSD,
    formatTimer,
  } = useOSDEvents();

  // Wire Windows state into the island. No OSD is shown without native input.
  useSystemEvents({
    showVolume,
    setVolumeMuted,
    setMicMuted,
    showDownload,
    dismissDownload,
  });

  const [compactPage, setCompactPage] = useState<CompactSwipePage>("home");
  const [pageSlide, setPageSlide] = useState<PageSlide | null>(null);
  const previousHomeCard = useRef<HomeCard | null>(null);
  const focusTimer = useFocusTimer();
  const [hubFiles, setHubFiles] = useState<File[] | null>(null);
  const [dropReceipt, setDropReceipt] = useState<{ destination: string; detail: string } | null>(null);
  useEffect(() => {
    if (!dropReceipt) return;
    const timer = window.setTimeout(() => setDropReceipt(null), 2000);
    return () => window.clearTimeout(timer);
  }, [dropReceipt]);
  const openHub = (files: File[]) => {
    setDropReceipt(null);
    clearSurfaceTimers();
    setIsHoverExpanded(false);
    setExpandedType("files");
    setCompactPage("files");
    setHubFiles(files);
  };
  useEffect(() => { if (expandedType !== "files") setHubFiles(null); }, [expandedType]);
  const capture = useQuickCapture();
  const [isTextDragOver, setIsTextDragOver] = useState(false);
  const [splitViewMode, setSplitViewMode] = useState<"media_main" | "bt_main">("media_main");
  const [hoveredMetric, setHoveredMetric] = useState<"cpu" | "ram" | "down" | "up" | null>(null);

  const [expandOnHover, setExpandOnHover] = useState<boolean>(() => {
    try {
      const saved = notchStorage.getItem("notch_expand_on_hover");
      return saved !== null ? JSON.parse(saved) : true;
    } catch {
      return true;
    }
  });
  const [peekKey, setPeekKey] = useState<"Shift" | "Control">(() => {
    try {
      const saved = notchStorage.getItem("notch_peek_key");
      return saved === "Control" ? "Control" : "Shift";
    } catch {
      return "Shift";
    }
  });

  useEffect(() => {
    const clearDrag = () => setIsTextDragOver(false);
    window.addEventListener("dragend", clearDrag);
    return () => window.removeEventListener("dragend", clearDrag);
  }, []);

  useEffect(() => {
    try {
      notchStorage.setItem("notch_expand_on_hover", JSON.stringify(expandOnHover));
    } catch {}
  }, [expandOnHover]);

  useEffect(() => {
    try {
      notchStorage.setItem("notch_media_background", mediaBgMode);
      notchStorage.setItem("notch_peek_key", peekKey);
    } catch {}
  }, [mediaBgMode, peekKey]);

  const hoverTimeoutRef = useRef<number | null>(null);
  const collapseTimeoutRef = useRef<number | null>(null);
  const [isHoverExpanded, setIsHoverExpanded] = useState<boolean>(false);
  const [isNotchHovered, setIsNotchHovered] = useState(false);
  const [isPeekActive, setIsPeekActive] = useState<boolean>(false);

  // Subscribe to native Rust global peek state and hover tracking
  useEffect(() => {
    let unlistenPeek: (() => void) | null = null;
    let unlistenHover: (() => void) | null = null;

    tauriBridge.onNotchPeekChanged((peek) => {
      setIsPeekActive(peek);
      if (peek) {
        // Instantly kill pending hover timer so the card never expands while peeking
        if (hoverTimeoutRef.current) {
          window.clearTimeout(hoverTimeoutRef.current);
          hoverTimeoutRef.current = null;
        }
      }
    }).then((un) => {
      unlistenPeek = un;
    });

    tauriBridge.onNotchHoverState((hovered) => {
      setIsNotchHovered(hovered);
      if (!hovered) {
        if (hoverTimeoutRef.current) {
          window.clearTimeout(hoverTimeoutRef.current);
          hoverTimeoutRef.current = null;
        }
      }
    }).then((un) => {
      unlistenHover = un;
    });

    return () => {
      if (unlistenPeek) unlistenPeek();
      if (unlistenHover) unlistenHover();
    };
  }, []);

  // Sync settings when modified from the dedicated Settings window
  useEffect(() => {
    let unlistenSettings: (() => void) | null = null;
    listen<{ key: string; value: unknown }>("notch-settings-updated", (event) => {
      const { key, value } = event.payload;
      if (key === "companionDelay") {
        const delay = parseCompanionDelay(value);
        if (delay !== undefined && typeof value === "number") setCompanionDelay(delay);
      }
      if (key === "expandOnHover" && typeof value === "boolean") setExpandOnHover(value);
      if (key === "peekKey" && (value === "Shift" || value === "Control")) setPeekKey(value);
      if (key === "mediaBgMode" && (value === "cover" || value === "tint" || value === "plain")) setMediaBgMode(value);
      if (key === "displayStyle" && (value === "notch" || value === "island")) transitionToStyle(value);
      if (key === "islandTheme" && (value === "ios" || value === "oneui")) setIslandTheme(value);
    }).then((un) => {
      unlistenSettings = un;
    });

    return () => {
      if (unlistenSettings) unlistenSettings();
    };
  }, []);

  useEffect(() => {
    tauriBridge.setNotchExpanded(expandedType !== null);
    if (expandedType !== null) tauriBridge.setNotchHoverActive(true, peekKey);
  }, [expandedType, peekKey]);

  const hasMediaSession = hasLiveMedia;
  const isMultiActivity = hasMediaSession && isBtConnected && activeBtDevice !== null;
  const bluetoothBattery = activeBtDevice?.battery_percent;

  const activeTitle = liveMedia?.title?.trim() || (hasLiveMedia ? "Connecting Audio..." : "No Media Playing");
  const activeArtist = liveMedia?.artist?.trim() || (hasLiveMedia ? "Resolving Stream..." : "Ready to play");
  // ── Expand/Collapse handlers ──────────────────────────────────────────────
  const handleExpandMedia = (e?: React.MouseEvent) => {
    if (e) e.stopPropagation();
    if (collapseTimeoutRef.current) { window.clearTimeout(collapseTimeoutRef.current); collapseTimeoutRef.current = null; }
    setPageSlide(null);
    setIsHoverExpanded(false);
    tauriBridge.setNotchExpanded(true);
    setExpandedType("media");
  };

  const handleExpandSettings = (e?: React.MouseEvent) => {
    if (e) e.stopPropagation();
    if (collapseTimeoutRef.current) { window.clearTimeout(collapseTimeoutRef.current); collapseTimeoutRef.current = null; }
    setPageSlide(null);
    setIsHoverExpanded(false);
    tauriBridge.setNotchExpanded(true);
    setExpandedType("settings");
  };

  const handleOpenSettingsWindow = (e?: React.MouseEvent) => {
    if (e) e.stopPropagation();
    handleCollapse();
    tauriBridge.openSettingsWindow().catch(console.error);
  };

  const handleExpandBluetooth = (e?: React.MouseEvent) => {
    if (e) e.stopPropagation();
    if (collapseTimeoutRef.current) { window.clearTimeout(collapseTimeoutRef.current); collapseTimeoutRef.current = null; }
    setPageSlide(null);
    setIsHoverExpanded(false);
    tauriBridge.setNotchExpanded(true);
    setExpandedType("bluetooth");
  };

  const handleMainPillClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (splitViewMode === "media_main") handleExpandMedia(e);
    else handleExpandBluetooth(e);
  };

  const handleSecondaryPillClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    setSplitViewMode((prev) => (prev === "media_main" ? "bt_main" : "media_main"));
  };

  const handleCollapse = (e?: React.MouseEvent | React.PointerEvent) => {
    if (e) e.stopPropagation();
    if (collapseTimeoutRef.current) { window.clearTimeout(collapseTimeoutRef.current); collapseTimeoutRef.current = null; }
    if (hoverTimeoutRef.current) { window.clearTimeout(hoverTimeoutRef.current); hoverTimeoutRef.current = null; }
    hoverTargetRef.current = null;
    setPageSlide(null);
    setIsHoverExpanded(false);
    setIsPeekActive(false);
    setExpandedType(null);
    setHoveredMetric(null);
    tauriBridge.setNotchExpanded(false);
    tauriBridge.setNotchPeek(false);
    tauriBridge.setNotchHoverActive(false, peekKey);
  };

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    tauriBridge.onNotchOutsidePointerDown(() => handleCollapse()).then((stop) => {
      if (disposed) stop(); else unlisten = stop;
    });
    return () => { disposed = true; unlisten?.(); };
  }, [peekKey]);

  useEffect(() => {
    if (isPeekActive && collapseTimeoutRef.current) {
      window.clearTimeout(collapseTimeoutRef.current);
      collapseTimeoutRef.current = null;
    }
  }, [isPeekActive]);

  useEffect(() => {
    if ((!hasMediaSession && expandedType === "media") || (!isBtConnected && expandedType === "bluetooth")) {
      handleCollapse();
    }
    if (!isBtConnected) setSplitViewMode("media_main");
  }, [hasMediaSession, isBtConnected, expandedType]);

  const hoverTargetRef = useRef<ExpandedCard | null>(null);

  const scheduleHoverExpand = (target?: ExpandedCard) => {
    setIsNotchHovered(true);
    tauriBridge.setNotchHoverActive(true, peekKey);
    if (target) {
      hoverTargetRef.current = target;
    }
    if (collapseTimeoutRef.current) { window.clearTimeout(collapseTimeoutRef.current); collapseTimeoutRef.current = null; }
    if (expandOnHover && expandedType === null && (osd.type === null || osd.type === "notification") && !isPeekActive) {
      if (hoverTimeoutRef.current) window.clearTimeout(hoverTimeoutRef.current);
      hoverTimeoutRef.current = window.setTimeout(() => {
        if (osd.type === "notification") dismissOSD();
        setPageSlide(null);
        tauriBridge.setNotchExpanded(true);
        const resolvedTarget = hoverTargetRef.current ?? (hasMediaSession ? "media" : "settings");
        setExpandedType(resolvedTarget);
        setIsHoverExpanded(true);
      }, 70);
    }
  };

  const handleMouseEnter = () => {
    scheduleHoverExpand();
  };

  const handleMouseLeave = () => {
    if (!isPeekActive) {
      setIsNotchHovered(false);
      tauriBridge.setNotchHoverActive(false, peekKey);
    }
    hoverTargetRef.current = null;
    if (hoverTimeoutRef.current) { window.clearTimeout(hoverTimeoutRef.current); hoverTimeoutRef.current = null; }
    if (isHoverExpanded && expandedType !== null && !isPeekActive) {
      if (collapseTimeoutRef.current) window.clearTimeout(collapseTimeoutRef.current);
      collapseTimeoutRef.current = window.setTimeout(() => handleCollapse(), 280);
    }
  };

  const [volumeFeedbackVisible, setVolumeFeedbackVisible] = useState(false);
  const [inlineVolumePct, setInlineVolumePct] = useState<number>(() => osd.volumePct);
  const inlineVolumeRef = useRef(osd.volumePct);
  const volumeFeedbackTimerRef = useRef<number | null>(null);
  const lastVolumeRef = useRef(osd.volumePct);

  const showInlineVolumeFeedback = useCallback((pct: number) => {
    inlineVolumeRef.current = pct;
    setInlineVolumePct(pct);
    setVolumeFeedbackVisible(true);
    if (volumeFeedbackTimerRef.current) {
      window.clearTimeout(volumeFeedbackTimerRef.current);
    }
    volumeFeedbackTimerRef.current = window.setTimeout(() => {
      setVolumeFeedbackVisible(false);
    }, 1400);
  }, []);

  const triggerVolumeStep = useCallback((direction: number) => {
    const next = Math.max(0, Math.min(100, inlineVolumeRef.current + direction * 2));
    if (direction > 0) volumeUp();
    else if (direction < 0) volumeDown();
    showInlineVolumeFeedback(next);
  }, [volumeUp, volumeDown, showInlineVolumeFeedback]);

  useEffect(() => {
    if (lastVolumeRef.current === osd.volumePct) return;
    lastVolumeRef.current = osd.volumePct;
    showInlineVolumeFeedback(osd.volumePct);
  }, [osd.volumePct, showInlineVolumeFeedback]);

  const wheelAccumulatorRef = useRef<number>(0);
  const lastWheelTimeRef = useRef<number>(0);
  const finishingPreview = focusTimer.showCompletion && compactPage === "home" && expandedType === null && !volumeFeedbackVisible;
  const activeCompactPage: CompactSwipePage = finishingPreview ? "focus" : compactPage;
  const activeToolPage: ToolPage = expandedType === "focus" || expandedType === "capture" || expandedType === "files" ? expandedType
    : expandedType === null && (activeCompactPage === "focus" || activeCompactPage === "capture" || activeCompactPage === "files") ? activeCompactPage : "home";

  // Clear compact idle override when the active media session ends.
  useEffect(() => {
    if (!hasMediaSession && compactPage === "idle") {
      setCompactPage("home");
    }
  }, [hasMediaSession, compactPage]);

  // Return inactive compact tool/calendar/idle pills after 5s: Media when playing, default notch/island otherwise.
  useEffect(() => {
    const target = resolveCompactAutoReturnTarget(
      compactPage,
      focusTimer.phase === "running",
      hasMediaSession,
      activeIsPlaying,
    );
    if (!target || expandedType !== null || osd.type !== null || volumeFeedbackVisible || isNotchHovered || isTextDragOver || stylePhase !== "idle") {
      return;
    }
    const timer = window.setTimeout(() => {
      setPageSlide({ from: "left" });
      setCompactPage(target);
    }, COMPACT_AUTO_RETURN_MS);
    return () => window.clearTimeout(timer);
  }, [compactPage, focusTimer.phase, hasMediaSession, activeIsPlaying, expandedType, osd.type, volumeFeedbackVisible, isNotchHovered, isTextDragOver, stylePhase]);

  const clearSurfaceTimers = () => {
    if (hoverTimeoutRef.current !== null) {
      window.clearTimeout(hoverTimeoutRef.current);
      hoverTimeoutRef.current = null;
    }
    if (collapseTimeoutRef.current !== null) {
      window.clearTimeout(collapseTimeoutRef.current);
      collapseTimeoutRef.current = null;
    }
  };

  const resolveHomeCard = (): HomeCard => {
    const previous = previousHomeCard.current;
    const available = previous && (previous !== "media" || hasMediaSession) && (previous !== "bluetooth" || isBtConnected);
    return available ? previous : hasMediaSession ? "media" : "settings";
  };

  const navigatePage = (page: ToolPage, from?: PageSlide["from"]) => {
    if (page === activeToolPage && !(expandedType === null && (activeCompactPage === "idle" || activeCompactPage === "calendar"))) return;
    setPageSlide({ from: from ?? (TOOL_PAGES.indexOf(page) > TOOL_PAGES.indexOf(activeToolPage) ? "right" : "left") });
    setCompactPage(page);
    focusTimer.dismissCompletion();
    clearSurfaceTimers();
    if (expandedType === null) return;
    setIsHoverExpanded(false);
    if (expandedType !== "focus" && expandedType !== "files" && expandedType !== "capture" && expandedType !== "calendar") {
      previousHomeCard.current = expandedType;
    }
    setExpandedType(page === "home" ? resolveHomeCard() : page);
  };

  const pageSwipe = useNotchPageSwipe(!isPeekActive && stylePhase === "idle" && (expandedType !== null || osd.type === null || osd.type === "notification"), (direction) => {
    if (osd.type === "notification") dismissOSD();
    const slideFrom: PageSlide["from"] = direction > 0 ? "right" : "left";
    if (expandedType === null) {
      const next = stepCompactSwipePage(activeCompactPage, direction, hasMediaSession);
      if (next === activeCompactPage) return;
      clearSurfaceTimers();
      setPageSlide({ from: slideFrom });
      setCompactPage(next);
      focusTimer.dismissCompletion();
      return;
    }
    const next = stepExpandedSwipePage(expandedType, direction, hasMediaSession);
    if (next === expandedType) return;
    clearSurfaceTimers();
    setPageSlide({ from: slideFrom });
    setCompactPage(next === "calendar" || next === "focus" || next === "capture" || next === "files" ? next : "home");
    focusTimer.dismissCompletion();
    setIsHoverExpanded(false);
    if (expandedType !== "focus" && expandedType !== "files" && expandedType !== "capture" && expandedType !== "calendar") {
      previousHomeCard.current = expandedType;
    }
    setExpandedType(next === "home" ? resolveHomeCard() : next);
  });

  const handleWheel = (e: React.WheelEvent) => {
    e.stopPropagation();
    if (pageSwipe.scroll(e)) return;
    if (e.target instanceof Element && e.target.closest("textarea, [data-volume-gesture-ignore]")) return;

    // If hover-expansion timeout is pending, cancel it so scroll-to-volume takes priority
    if (hoverTimeoutRef.current) {
      window.clearTimeout(hoverTimeoutRef.current);
      hoverTimeoutRef.current = null;
    }
    if (isHoverExpanded) {
      setPageSlide(null);
      setIsHoverExpanded(false);
      setExpandedType(null);
    }

    const now = performance.now();
    if (now - lastWheelTimeRef.current > 300) {
      wheelAccumulatorRef.current = 0;
    }
    lastWheelTimeRef.current = now;

    wheelAccumulatorRef.current += e.deltaY;
    const threshold = 40;

    if (wheelAccumulatorRef.current <= -threshold) {
      const steps = Math.min(5, Math.max(1, Math.floor(Math.abs(wheelAccumulatorRef.current) / 80)));
      for (let i = 0; i < steps; i++) {
        volumeUp();
      }
      const next = Math.min(100, inlineVolumeRef.current + steps * 2);
      showInlineVolumeFeedback(next);
      wheelAccumulatorRef.current = 0;
    } else if (wheelAccumulatorRef.current >= threshold) {
      const steps = Math.min(5, Math.max(1, Math.floor(Math.abs(wheelAccumulatorRef.current) / 80)));
      for (let i = 0; i < steps; i++) {
        volumeDown();
      }
      const next = Math.max(0, inlineVolumeRef.current - steps * 2);
      showInlineVolumeFeedback(next);
      wheelAccumulatorRef.current = 0;
    }
  };

  // ── Keyboard Shortcuts (Media controls & navigation) ───────────────────────
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const target = e.target instanceof Element ? e.target : null;
      if (e.defaultPrevented || (e.key !== "Escape" && target?.closest("textarea, input, select, [contenteditable]"))) return;
      const isTargetPeekKey = e.key === peekKey
        || (peekKey === "Control" && e.key === "Control")
        || (peekKey === "Shift" && e.key === "Shift");

      if (isTargetPeekKey) {
        if (hoverTimeoutRef.current) {
          window.clearTimeout(hoverTimeoutRef.current);
          hoverTimeoutRef.current = null;
        }
        setIsPeekActive(true);
        tauriBridge.setNotchPeek(true);
        e.preventDefault();
        return;
      }
      if (e.key === "Escape") {
        handleCollapse();
        return;
      }

      // Active media keyboard shortcuts
      if (hasMediaSession) {
        if (e.code === "Space" || e.key === " " || e.key === "k" || e.key === "K") {
          if ((e.code === "Space" || e.key === " ") && target?.closest("button, a")) return;
          e.preventDefault();
          handleTogglePlay();
          return;
        }

        if (e.key === "ArrowRight") {
          e.preventDefault();
          if (e.shiftKey) {
            seekTrack(Math.min(activeDuration, Math.floor(getMediaPlaybackPosition()) + 5));
          } else {
            handleNextTrack();
          }
          return;
        }

        if (e.key === "ArrowLeft") {
          e.preventDefault();
          if (e.shiftKey) {
            seekTrack(Math.max(0, Math.floor(getMediaPlaybackPosition()) - 5));
          } else {
            handlePrevTrack();
          }
          return;
        }

        if (e.key === "ArrowUp") {
          e.preventDefault();
          triggerVolumeStep(1);
          return;
        }

        if (e.key === "ArrowDown") {
          e.preventDefault();
          triggerVolumeStep(-1);
          return;
        }

        if (e.key === "m" || e.key === "M") {
          e.preventDefault();
          toggleMute();
          return;
        }

        if (e.key === "j" || e.key === "J") {
          e.preventDefault();
          seekTrack(Math.max(0, Math.floor(getMediaPlaybackPosition()) - 5));
          return;
        }

        if (e.key === "l" || e.key === "L") {
          e.preventDefault();
          seekTrack(Math.min(activeDuration, Math.floor(getMediaPlaybackPosition()) + 5));
          return;
        }
      }
    };

    const handleKeyUp = (e: KeyboardEvent) => {
      const isTargetPeekKey = e.key === peekKey
        || (peekKey === "Control" && e.key === "Control")
        || (peekKey === "Shift" && e.key === "Shift");

      if (isTargetPeekKey) {
        setIsPeekActive(false);
        tauriBridge.setNotchPeek(false);
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    window.addEventListener("keyup", handleKeyUp);

    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("keyup", handleKeyUp);
    };
  }, [hasMediaSession, handleTogglePlay, handleNextTrack, handlePrevTrack, triggerVolumeStep, toggleMute, seekTrack, activeDuration, peekKey]);

  // ── Theme helpers ─────────────────────────────────────────────────────────
  const fallbackTheme = getTrackColor(activeTitle, activeArtist);
  const trackTheme = {
    waveColor: dynamicTheme?.waveColor || fallbackTheme.waveColor,
    waveGradient: dynamicTheme?.waveGradient || fallbackTheme.waveGradient,
    waveGradientTop: dynamicTheme?.waveGradientTop || fallbackTheme.waveGradientTop,
    waveGradientBottom: dynamicTheme?.waveGradientBottom || fallbackTheme.waveGradientBottom,
    glowColor: dynamicTheme?.glowColor || fallbackTheme.glowColor,
  };

  // ── Shared sub-renders ────────────────────────────────────────────────────
  const renderCompactBattery = () => {
    const safePct = Math.min(100, Math.max(0, Math.round(batteryPercent)));
    const color = getBatteryColor(safePct, isCharging);
    const radius = 7.4;
    const circumference = 2 * Math.PI * radius;
    const strokeDashoffset = circumference - (safePct / 100) * circumference;
    const fillWidth = Math.max(0.6, (safePct / 100) * 6.2);
    return (
      <div
        className={`notch-compact-battery-widget ${isCharging ? "notch-compact-battery-widget--charging" : ""}`}
        aria-label={`Battery: ${safePct}%${isCharging ? " (Charging)" : ""}`}
      >
        <div className="notch-battery-gauge-wrapper">
          <svg width="18" height="18" viewBox="0 0 18 18" className="notch-battery-ring-svg">
            <circle cx="9" cy="9" r={radius} fill="none" stroke="rgba(255, 255, 255, 0.16)" strokeWidth="1.6" />
            <circle
              cx="9" cy="9" r={radius} fill="none" stroke={color} strokeWidth="1.6" strokeLinecap="round"
              strokeDasharray={circumference} strokeDashoffset={strokeDashoffset} transform="rotate(-90 9 9)"
              style={{ transition: "stroke-dashoffset 0.6s cubic-bezier(0.16, 1, 0.3, 1), stroke 0.3s ease" }}
            />
            {isCharging ? (
              <polygon points="9.8 4.2 6.8 9.2 8.8 9.2 8.2 13.8 11.4 8.8 9.4 8.8" fill={color}
                className="notch-battery-bolt" style={{ filter: `drop-shadow(0 0 3px ${color}88)` }} />
            ) : (
              <g>
                <rect x="4.6" y="6.6" width="7.8" height="4.8" rx="1.0" fill="rgba(0,0,0,0.55)" stroke={color} strokeWidth="1.0"
                  style={{ transition: "stroke 0.3s ease" }} />
                <path d="M 12.8 7.8 C 13.3 7.8 13.6 8.1 13.6 8.5 L 13.6 9.5 C 13.6 9.9 13.3 10.2 12.8 10.2 Z" fill={color}
                  style={{ transition: "fill 0.3s ease" }} />
                <rect x="5.3" y="7.3" width={fillWidth} height="3.4" rx="0.5" fill={color}
                  style={{ transition: "width 0.6s cubic-bezier(0.16, 1, 0.3, 1), fill 0.3s ease" }} />
              </g>
            )}
          </svg>
        </div>
        <span className="notch-compact-battery-text" style={{ color }}>{safePct}%</span>
      </div>
    );
  };

  const renderLightBorder = () => (
    <div className="notch-light-border" aria-hidden="true">
      <div className="notch-stream-half notch-stream--left"><div className="notch-stream-comet" /></div>
      <div className="notch-stream-half notch-stream--right"><div className="notch-stream-comet" /></div>
    </div>
  );

  const renderNotchBgCover = (isMedia: boolean, keepMounted = false) => {
    if (mediaBgMode === "plain" || !liveMedia?.album_art_base64 || (!isMedia && !keepMounted)) return null;
    return (
      <div className={"notch-bg-cover notch-bg-cover--media notch-bg-cover--" + mediaBgMode}
        data-visible={isMedia} aria-hidden="true">
        <img
          key={liveMedia?.album_art_base64 || activeTitle}
          src={liveMedia?.album_art_base64}
          alt=""
          className="notch-media-thumbnail-bg notch-track-bg-fade"
          draggable={false}
        />
        <div className="notch-media-thumbnail-overlay" />
      </div>
    );
  };

  // OSD bar: volume/brightness
  const renderSliderBar = (pct: number, color: string) => (
    <div className="osd-slider-track">
      <div className="osd-slider-fill" style={{ width: `${pct}%`, background: color }} />
      <div className="osd-slider-thumb" style={{ left: `${pct}%`, background: color }} />
    </div>
  );

  // ── System Stats helpers ──────────────────────────────────────────────────
  const cpuPct = Math.min(100, Math.max(0, Math.round(systemMetrics?.cpu_percent ?? 12)));
  const ramPct = Math.min(100, Math.max(0, Math.round(systemMetrics?.ram_percent ?? 45)));
  const usedRamGb = ((systemMetrics?.used_ram_mb ?? 5529) / 1024).toFixed(1);

  const dlPct = calcNetPercent(systemMetrics?.net_recv_speed_bps ?? 388000);
  const ulPct = calcNetPercent(systemMetrics?.net_sent_speed_bps ?? 9200);

  const rCpu = 34, cCpu = 2 * Math.PI * rCpu, cpuOffset = cCpu - (cpuPct / 100) * cCpu;
  const rRam = 27, cRam = 2 * Math.PI * rRam, ramOffset = cRam - (ramPct / 100) * cRam;
  const rDown = 20, cDown = 2 * Math.PI * rDown, downOffset = cDown - (dlPct / 100) * cDown;
  const rUp = 13, cUp = 2 * Math.PI * rUp, upOffset = cUp - (ulPct / 100) * cUp;

  // ── Determine which "OSD card" to show ────────────────────────────────────
  // Priority: call > recording > mic > timer > download > notification > brightness > dnd
  const activeOSD = osd.type;

  // Whether we should show an OSD card overtaking the main notch
  const showingOSD = activeOSD !== null && expandedType === null && !isPeekActive;

  // ── Determine base idle state ─────────────────────────────────────────────
  const compactTool: CompactTool | null = expandedType === null && !showingOSD
    && (activeCompactPage === "calendar" || activeCompactPage === "focus" || activeCompactPage === "capture" || activeCompactPage === "files")
    ? activeCompactPage
    : null;
  const openCompactTool = (tool: CompactTool) => {
    if (hoverTimeoutRef.current !== null) window.clearTimeout(hoverTimeoutRef.current);
    hoverTimeoutRef.current = null;
    previousHomeCard.current = null;
    setPageSlide(null);
    setIsHoverExpanded(false);
    setExpandedType(tool);
    setCompactPage(tool);
    focusTimer.dismissCompletion();
  };
  const showCompactDefault = expandedType === null && !showingOSD && activeCompactPage === "idle";
  const showHomeCompact = expandedType === null && !showingOSD && !compactTool && !showCompactDefault;
  const showIdleCompact = showCompactDefault || (showHomeCompact && !isMultiActivity && !hasMediaSession && (!isBtConnected || activeBtDevice === null));
  const showMediaCompact = showHomeCompact && !isMultiActivity && hasMediaSession;
  const showDualSplit = showHomeCompact && !isMultiActivity && !hasMediaSession && isBtConnected && activeBtDevice !== null;
  const showMultiSplit = showHomeCompact && isMultiActivity;
  const showDetachedBluetooth = !showMultiSplit && isBtConnected && activeBtDevice !== null
    && (showDualSplit || (compactTool !== null && !showingOSD && expandedType === null));
  const companionEligible = (showIdleCompact || showDualSplit) && !volumeFeedbackVisible && !isPeekActive && companionDelay > 0;
  const companionVisible = companionEligible && companionReady;
  const [pipPowerFlash, setPipPowerFlash] = useState<{ id: number; pluggedIn: boolean } | null>(null);
  const prevPipChargingRef = useRef<boolean | undefined>(undefined);
  const pipPowerSequence = useRef(0);

  useEffect(() => {
    const previous = prevPipChargingRef.current;
    prevPipChargingRef.current = chargingStatus;
    if (!companionVisible) setPipPowerFlash(null);
    else if (previous !== undefined && chargingStatus !== undefined && previous !== chargingStatus) {
      setPipPowerFlash({ id: ++pipPowerSequence.current, pluggedIn: chargingStatus });
    }
  }, [chargingStatus, companionVisible]);

  useEffect(() => { setCompanionReady(false); }, [companionDelay, companionEligible]);
  useEffect(() => {
    if (!companionEligible || companionHovered || isNotchHovered || companionReady) return;
    const timer = window.setTimeout(() => setCompanionReady(true), companionDelay * 1000);
    return () => window.clearTimeout(timer);
  }, [companionDelay, companionEligible, companionHovered, isNotchHovered, companionReady]);
  const showMediaSurface = expandedType === "media" || showMediaCompact || (showMultiSplit && splitViewMode === "media_main");
  const mediaExpanded = expandedType === "media";
  const sharedTool: CompactTool | null = expandedType === "calendar" || expandedType === "focus" || expandedType === "capture" || expandedType === "files"
    ? expandedType
    : compactTool;
  const toolExpanded = expandedType === "calendar" || expandedType === "focus" || expandedType === "capture" || expandedType === "files";

  const surfaceKey = expandedType ?? (showingOSD ? `osd-${activeOSD}` : compactTool ? `compact-${compactTool}` : showMultiSplit ? `split-${splitViewMode}` : showDualSplit ? "split-idle" : showMediaCompact ? "activity" : "compact");
  const surfaceClass = dropReceipt ? "dynamic-notch--osd dynamic-notch--notification notch-drop-active" : expandedType === "media" ? "dynamic-notch--expanded"
    : expandedType === "calendar" ? "dynamic-notch--ios-active dynamic-notch--calendar"
    : expandedType === "settings" ? "dynamic-notch--ios-active"
    : expandedType === "bluetooth" ? "dynamic-notch--bluetooth-expanded"
    : expandedType === "files" ? "dynamic-notch--ios-active dynamic-notch--tool dynamic-notch--files"
    : expandedType === "capture" ? "dynamic-notch--ios-active dynamic-notch--tool dynamic-notch--capture"
    : expandedType === "focus" ? "dynamic-notch--ios-active dynamic-notch--tool"
    : showingOSD ? `dynamic-notch--osd dynamic-notch--${activeOSD === "call_incoming" ? "call" : activeOSD === "mic_muted" ? "mic" : activeOSD}`
    : showMultiSplit ? `notch-split-main notch-split-main--${splitViewMode === "media_main" ? "media" : "bluetooth"}`
    : showDualSplit ? "notch-split-main notch-split-main--default"
    : compactTool ? "dynamic-notch--compact dynamic-notch--compact-tool"
    : showMediaCompact ? "dynamic-notch--activity" : "dynamic-notch--compact";
  const wrapperRef = useRef<HTMLDivElement>(null);
  useAudioLevels(wrapperRef, showMediaSurface && hasLiveMedia && activeIsPlaying);
  useNotchRegion(wrapperRef, `${surfaceKey}-${displayStyle}-${islandTheme}-${volumeFeedbackVisible}-${stylePhase}-${showDetachedBluetooth}`);

  return (
    <>
      <div
        ref={wrapperRef}
        data-style-phase={stylePhase}
        inert={stylePhase !== "idle"}
        className={`dynamic-notch-wrapper notch-continuous ${displayStyle === "island" ? "dynamic-notch-wrapper--island" : ""} ${displayStyle === "island" && islandTheme === "oneui" ? "dynamic-notch-wrapper--oneui" : ""} ${isPeekActive ? "dynamic-notch-wrapper--peek-through" : ""} ${isNotchHovered ? "dynamic-notch-wrapper--hovered" : ""} ${isTextDragOver ? "dynamic-notch-wrapper--drop-target" : ""}`}
        onMouseEnter={() => { setCompanionHovered(true); handleMouseEnter(); }}
        onMouseLeave={() => { setCompanionHovered(false); handleMouseLeave(); }}
        onDragEnter={(event) => {
          if (stylePhase !== "idle" || isPeekActive || event.target instanceof HTMLTextAreaElement) return;
          if (!(event.target instanceof Element) || !event.target.closest("[data-notch-surface]")) return;
          if (!event.dataTransfer.types.includes("Files") && !hasSafeDroppableText(event.dataTransfer)) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = "copy";
          setIsTextDragOver(true);
        }}
        onDragOver={(event) => {
          if (stylePhase !== "idle" || isPeekActive || event.target instanceof HTMLTextAreaElement) return;
          if (!(event.target instanceof Element) || !event.target.closest("[data-notch-surface]")) return;
          if (!event.dataTransfer.types.includes("Files") && !hasSafeDroppableText(event.dataTransfer)) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = "copy";
          if (!isTextDragOver) setIsTextDragOver(true);
        }}
        onDragLeave={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
            setIsTextDragOver(false);
          }
        }}
        onDrop={(event) => {
          setIsTextDragOver(false);
          if (stylePhase !== "idle" || isPeekActive || event.target instanceof HTMLTextAreaElement) return;
          if (!(event.target instanceof Element) || !event.target.closest("[data-notch-surface]")) return;
          if (event.dataTransfer.files.length) {
            event.preventDefault(); event.stopPropagation();
            openHub(Array.from(event.dataTransfer.files));
            return;
          }
          const dropped = extractSafeDroppedText(event.dataTransfer);
          if (!dropped) return;
          event.preventDefault();
          event.stopPropagation();
          if (!capture.saveText(dropped)) return;
          clearSurfaceTimers();
          openCompactTool("capture");
          setDropReceipt({ destination: "Quick Capture", detail: dropped.trim().replace(/\s+/g, " ") });
        }}
        onPointerDownCapture={(event) => { setCompanionReady(false); pageSwipe.down(event); }}
        onPointerMoveCapture={pageSwipe.move}
        onPointerUpCapture={pageSwipe.up}
        onPointerCancel={pageSwipe.cancel}
        onClickCapture={(event) => {
          if (event.detail === 0 || !pageSwipe.suppressClick()) return;
          event.preventDefault();
          event.stopPropagation();
        }}
        onWheel={handleWheel}
      >

        <div
          data-notch-surface
          role={compactTool ? "button" : undefined}
          tabIndex={compactTool ? 0 : undefined}
          aria-label={compactTool === "focus" ? "Open focus timer" : compactTool === "capture" ? "Open quick capture" : compactTool === "files" ? "Open File Hub" : compactTool === "calendar" ? "Open calendar" : undefined}
          className={`dynamic-notch notch-surface ${surfaceClass}`}
          onKeyDown={(event) => {
            if (!compactTool || event.target !== event.currentTarget || isPeekActive
              || (event.key !== " " && event.key !== "Enter")) return;
            event.preventDefault();
            openCompactTool(compactTool);
          }}
          onClick={(event) => {
            if (showingOSD && activeOSD === "notification") {
              event.stopPropagation();
              const isQuickCapture = osd.notification?.app === "Quick Capture";
              dismissOSD();
              if (isQuickCapture) {
                openCompactTool("capture");
              } else if (showMultiSplit) {
                handleMainPillClick(event);
              } else if (showMediaCompact) {
                handleExpandMedia(event);
              } else {
                handleExpandSettings(event);
              }
              return;
            }
            if (expandedType !== null || showingOSD || isPeekActive) return;
            if (compactTool) {
              openCompactTool(compactTool);
              return;
            }
            if (showMultiSplit) handleMainPillClick(event);
            else if (showMediaCompact) handleExpandMedia(event);
            else handleExpandSettings(event);
          }}
          onMouseEnter={() => scheduleHoverExpand(compactTool ?? (showMultiSplit ? (splitViewMode === "media_main" ? "media" : "bluetooth") : showMediaCompact ? "media" : "settings"))}
          style={{
            ["--wave-color" as string]: trackTheme.waveColor,
            ["--wave-gradient" as string]: trackTheme.waveGradient,
            ["--wave-gradient-top" as string]: trackTheme.waveGradientTop,
            ["--wave-gradient-bottom" as string]: trackTheme.waveGradientBottom,
            ["--wave-glow" as string]: trackTheme.glowColor,
          }}
        >
          <div className="notch-ear notch-ear--left" /><div className="notch-ear notch-ear--right" />
          {renderLightBorder()}
          {renderNotchBgCover(showMediaSurface, true)}
          {companionVisible && pipPowerFlash && (
            <div key={`pip-power-${pipPowerFlash.id}`} className="notch-pip-power-bg"
              data-power-change={pipPowerFlash.pluggedIn ? "plugged" : "unplugged"} aria-hidden="true"
              onAnimationEnd={(event) => {
                if (event.animationName === "pip-power-glow") {
                  setPipPowerFlash((current) => current?.id === pipPowerFlash.id ? null : current);
                }
              }}>
              <span className="notch-pip-power-body" />
              <NotchRim />
            </div>
          )}
          {isTextDragOver && <NotchRim dropTarget />}
          {dropReceipt && <div className="notch-drop-receipt" role="status">
            <span aria-hidden="true">&#10003;</span><div><strong>Saved to {dropReceipt.destination}</strong><small>{dropReceipt.detail}</small></div>
          </div>}
          <NotchContent
            stateKey={showMediaSurface ? "media" : sharedTool ? `tool-${sharedTool}` : surfaceKey}
            sharedMedia={showMediaSurface}
            sharedLayout={sharedTool !== null}
            slide={pageSlide}
          >
        {sharedTool === "files" && <SharedToolShell page="files" expanded={toolExpanded} compactText="File Hub"
          volume={!toolExpanded && volumeFeedbackVisible ? inlineVolumePct : null}
          headerNav={<ToolNav page="files" onNavigate={navigatePage} />}>
          {toolExpanded && <React.Suspense fallback={null}><FileHub initialFiles={hubFiles} /></React.Suspense>}
        </SharedToolShell>}
        {sharedTool === "focus" && (
          <FocusCard
            timer={focusTimer}
            expanded={toolExpanded}
            volume={!toolExpanded && volumeFeedbackVisible ? inlineVolumePct : null}
            onNavigate={navigatePage}
          />
        )}
        {sharedTool === "capture" && (
          <CaptureCard
            capture={capture}
            expanded={toolExpanded}
            volume={!toolExpanded && volumeFeedbackVisible ? inlineVolumePct : null}
          />
        )}
        {sharedTool === "calendar" && (
          <CalendarCard
            expanded={toolExpanded}
            volume={!toolExpanded && volumeFeedbackVisible ? inlineVolumePct : null}
          />
        )}
        <NotchOsd
          osd={osd}
          showing={showingOSD}
          renderSliderBar={renderSliderBar}
          formatTimer={formatTimer}
          formatBytes={formatBytes}
          formatRate={formatRate}
          dismissCall={dismissCall}
          pauseResumeTimer={pauseResumeTimer}
          cancelTimer={cancelTimer}
          dismissDownload={dismissDownload}
          onNotificationClick={() => {
            const isQuickCapture = osd.notification?.app === "Quick Capture";
            dismissOSD();
            if (isQuickCapture) openCompactTool("capture");
          }}
        />

        {/* ════════════════════════════════════════════════════════════════════
            EXPANDED CARDS (persistent, user-invoked)
            ════════════════════════════════════════════════════════════════════ */}

        {/* One media header persists through compact, split and expanded layouts. */}
        {showMediaSurface && (
          <>
            <div className={`notch-media-layout ${mediaExpanded ? "notch-media-layout--expanded" : volumeFeedbackVisible ? "notch-media-layout--volume" : ""}`} aria-label={activeTitle}>
              <div className="notch-card-top-row">
                <div className="notch-card-media-left">
                  <div className="notch-card-art">
                    <img
                      key={liveMedia?.album_art_base64 || activeTitle}
                      src={liveMedia?.album_art_base64 || liveMedia?.fallback_art_base64 || ART_PLACEHOLDER}
                      alt="Album Art"
                      className="notch-track-art-fade"
                      onError={(e) => handleArtworkError(e, liveMedia?.fallback_art_base64)}
                    />
                  </div>
                  <div className={`notch-card-text ${!mediaExpanded && volumeFeedbackVisible ? "notch-card-text--volume" : ""}`}>
                    <span key={activeTitle} className="notch-card-title notch-track-text-fade">{activeTitle}</span>
                    <span key={activeArtist} className="notch-card-artist notch-track-text-fade" aria-hidden={!mediaExpanded}>{activeArtist}</span>
                    <div className="notch-media-volume" aria-hidden={mediaExpanded || !volumeFeedbackVisible}>
                      <Volume2 size={11} strokeWidth={2.4} />
                      <div className="notch-inline-volume-bar"><div className="notch-inline-volume-fill" style={{ width: `${inlineVolumePct}%` }} /></div>
                      <span>{inlineVolumePct}%</span>
                    </div>
                  </div>
                </div>
                <div className="notch-card-wave-right" data-muted={!mediaExpanded && osd.isVolumeMuted}>
                  <div className={`notch-equalizer-wave ${!activeIsPlaying ? "notch-equalizer-wave--paused" : ""}`}>
                    <span className="notch-wave-bar" /><span className="notch-wave-bar" /><span className="notch-wave-bar" />
                    <span className="notch-wave-bar" /><span className="notch-wave-bar" /><span className="notch-wave-bar" />
                  </div>
                  <span className="notch-media-mute-icon" aria-label="Audio muted" aria-hidden={mediaExpanded || !osd.isVolumeMuted}>
                    <VolumeX size={13} strokeWidth={2.4} />
                  </span>
                </div>
              </div>
              <div className="notch-media-details" inert={!mediaExpanded} aria-hidden={!mediaExpanded}>
              <MediaScrubber key={JSON.stringify([liveMedia?.session_id, activeTitle, activeArtist])}
                active={mediaExpanded} canSeek={liveMedia?.can_seek !== false} onSeek={seekTrack} />
              <div className="notch-card-controls-row">
                <button type="button" className="notch-btn-icon" onClick={focusMediaApp} aria-label="Open Playing App">
                  <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
                    <polyline points="15 3 21 3 21 9" /><line x1="10" y1="14" x2="21" y2="3" />
                  </svg>
                </button>
                <button type="button" className="notch-btn-icon" onClick={handlePrevTrack} aria-label="Previous">
                  <svg viewBox="0 0 24 24" width="22" height="22" fill="currentColor">
                    <path d="M22 5.5a1.2 1.2 0 0 0-1.85-.98L13.3 9.7a1.2 1.2 0 0 0 0 1.96l6.85 5.18A1.2 1.2 0 0 0 22 15.86V5.5zm-11 0a1.2 1.2 0 0 0-1.85-.98L2.3 9.7a1.2 1.2 0 0 0 0 1.96l6.85 5.18A1.2 1.2 0 0 0 11 15.86V5.5z" />
                  </svg>
                </button>
                <button type="button" className="notch-btn-icon notch-btn-icon--play" onClick={handleTogglePlay}
                  disabled={liveMedia?.can_toggle_play_pause === false}
                  aria-label={liveMedia?.playback_state_known === false ? "Play or pause" : activeIsPlaying ? "Pause" : "Play"}>
                  {liveMedia?.playback_state_known === false ? (
                    <svg viewBox="0 0 24 24" width="26" height="26" fill="currentColor" aria-hidden="true">
                      <path d="M3 4.5v15l10-7.5zM15 5h2.5v14H15zm4.5 0H22v14h-2.5z" />
                    </svg>
                  ) : activeIsPlaying ? (
                    <svg viewBox="0 0 24 24" width="26" height="26" fill="currentColor">
                      <rect x="5.5" y="3.5" width="4.5" height="17" rx="1.8" /><rect x="14" y="3.5" width="4.5" height="17" rx="1.8" />
                    </svg>
                  ) : (
                    <svg viewBox="0 0 24 24" width="26" height="26" fill="currentColor">
                      <path d="M6 4.5a1.5 1.5 0 0 1 2.3-1.28l12 7.5a1.5 1.5 0 0 1 0 2.56l-12 7.5A1.5 1.5 0 0 1 6 19.5V4.5z" />
                    </svg>
                  )}
                </button>
                <button type="button" className="notch-btn-icon" onClick={handleNextTrack} aria-label="Next">
                  <svg viewBox="0 0 24 24" width="22" height="22" fill="currentColor">
                    <path d="M2 5.5a1.2 1.2 0 0 1 1.85-.98L10.7 9.7a1.2 1.2 0 0 1 0 1.96l-6.85 5.18A1.2 1.2 0 0 1 2 15.86V5.5zm11 0a1.2 1.2 0 0 1 1.85-.98L21.7 9.7a1.2 1.2 0 0 1 0 1.96l-6.85 5.18A1.2 1.2 0 0 1 13 15.86V5.5z" />
                  </svg>
                </button>
                <button
                  type="button"
                  className={`notch-btn-icon notch-btn-icon--mute ${osd.isVolumeMuted ? "notch-btn-icon--muted" : ""}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    toggleMute(e);
                    toggleVolumeMuteState();
                  }}
                  aria-label={osd.isVolumeMuted ? "Unmute" : "Mute"}
                  aria-pressed={osd.isVolumeMuted}
                >
                  {osd.isVolumeMuted ? <VolumeX size={18} strokeWidth={2.2} /> : <Volume2 size={18} strokeWidth={2.2} />}
                </button>
              </div>
              </div>
            </div>
          </>
        )}

        {/* ── CASE 2: Expanded System Stats / Dashboard ── */}
        {expandedType === "settings" && (() => {
          const netType = systemMetrics?.net_type?.toLowerCase() ?? "wifi";
          const isDisconnected = netType === "disconnected" || netType === "none";
          const isEthernet = netType === "ethernet";

          return (
            <>
              <div className="notch-expanded-settings-card" onPointerDown={(e) => e.stopPropagation()} onClick={(e) => e.stopPropagation()}>
                <div className="apple-full-header">
                  <div className="apple-full-actions">
                    <div className="apple-header-nav">
                      <ToolBadge page="dashboard" size="md" />
                      <button type="button" className="notch-tool-nav-button" onClick={() => navigatePage("focus")}>Tools</button>
                    </div>
                    <div className="apple-header-controls">
                    <button type="button" className="apple-action-icon apple-settings-action" onClick={handleOpenSettingsWindow} data-tooltip="Settings" aria-label="Settings">
                      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                        <circle cx="12" cy="12" r="3" />
                        <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a2 2 0 0 1 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z" />
                      </svg>
                    </button>
                    <button type="button" className={`apple-action-pill ${expandOnHover ? "apple-action-pill--on" : ""}`}
                      onClick={() => setExpandOnHover((p) => !p)} aria-label="Hover Expand">
                      <span className="apple-action-dot" /><span>HOVER</span>
                    </button>
                    <button type="button" className="apple-exit-icon" onClick={() => tauriBridge.exitApp()} data-tooltip="Exit App" aria-label="Exit App">
                      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
                        <path d="M18.36 6.64a9 9 0 1 1-12.73 0" /><line x1="12" y1="2" x2="12" y2="12" />
                      </svg>
                    </button>
                    </div>
                  </div>
                </div>
                {/* Body: Concentric Rings + Telemetry Cards */}
                <div className="apple-full-body">
                  <div className="apple-rings-large-wrap">
                    <div className={`apple-full-status apple-full-status--center apple-full-status--${isDisconnected ? "offline" : isEthernet ? "ethernet" : "wifi"}`}>
                      <span className="apple-net-icon" aria-label={isDisconnected ? "No Internet" : isEthernet ? "Ethernet Connected" : "Wi-Fi Connected"}>
                        {isDisconnected ? (
                          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.3" strokeLinecap="round" strokeLinejoin="round" className="apple-wifi-offline-svg">
                            <line x1="2" y1="2" x2="22" y2="22" stroke="#ff453a" strokeWidth="2.4" />
                            <path d="M2.5 8.5C4.8 6.2 7.8 4.8 11 4.2" stroke="rgba(255,69,58,0.7)" />
                            <path d="M16.5 4.8C18.6 5.8 20.3 7.1 21.5 8.5" stroke="rgba(255,69,58,0.7)" />
                            <path d="M6 12C7.8 10.2 10 9.2 12.2 8.9" stroke="rgba(255,69,58,0.7)" />
                            <path d="M15.5 9.8C16.8 10.6 18 11.5 19 12" stroke="rgba(255,69,58,0.7)" />
                            <circle cx="12" cy="19.2" r="1.3" fill="#ff453a" />
                          </svg>
                        ) : isEthernet ? (
                          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="apple-eth-svg">
                            <rect x="2" y="3" width="20" height="13" rx="2" />
                            <path d="M6 16v3M10 16v3M14 16v3M18 16v3" />
                            <line x1="2" y1="21" x2="22" y2="21" />
                          </svg>
                        ) : (
                          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" className="apple-wifi-svg">
                            <path className="apple-wifi-arc apple-wifi-arc--3" d="M2.5 8.5C8 3 16 3 21.5 8.5" stroke="currentColor" strokeWidth="2.3" strokeLinecap="round" />
                            <path className="apple-wifi-arc apple-wifi-arc--2" d="M6 12C9.5 8.5 14.5 8.5 18 12" stroke="currentColor" strokeWidth="2.3" strokeLinecap="round" />
                            <path className="apple-wifi-arc apple-wifi-arc--1" d="M9.5 15.5C11 14 13 14 14.5 15.5" stroke="currentColor" strokeWidth="2.3" strokeLinecap="round" />
                            <circle className="apple-wifi-dot" cx="12" cy="19.2" r="1.3" fill="currentColor" />
                          </svg>
                        )}
                      </span>
                    </div>
                    <svg width="78" height="78" viewBox="0 0 78 78" className="apple-rings-large-svg">
                      <defs>
                        <linearGradient id="appleLgRingCpu" x1="0%" y1="0%" x2="100%" y2="100%">
                          <stop offset="0%" stopColor="#ff453a" /><stop offset="100%" stopColor="#ff9f0a" />
                        </linearGradient>
                        <linearGradient id="appleLgRingRam" x1="0%" y1="0%" x2="100%" y2="100%">
                          <stop offset="0%" stopColor="#bf5af2" /><stop offset="100%" stopColor="#e879f9" />
                        </linearGradient>
                        <linearGradient id="appleLgRingDown" x1="0%" y1="0%" x2="100%" y2="100%">
                          <stop offset="0%" stopColor="#30d158" /><stop offset="100%" stopColor="#34d399" />
                        </linearGradient>
                        <linearGradient id="appleLgRingUp" x1="0%" y1="0%" x2="100%" y2="100%">
                          <stop offset="0%" stopColor="#0a84ff" /><stop offset="100%" stopColor="#38bdf8" />
                        </linearGradient>
                      </defs>

                      {/* Ring 1: Processor (CPU) */}
                      <g
                        className="apple-ring-interactive"
                        onPointerEnter={() => setHoveredMetric("cpu")}
                        onPointerLeave={() => setHoveredMetric(null)}
                        style={{
                          cursor: "pointer",
                          opacity: hoveredMetric === null || hoveredMetric === "cpu" ? 1 : 0.28,
                          transition: "opacity 0.22s ease",
                        }}
                      >
                        <circle cx="39" cy="39" r={rCpu} fill="none" stroke="rgba(255,69,58,0.16)" strokeWidth={hoveredMetric === "cpu" ? "4.1" : "3.4"} />
                        <circle cx="39" cy="39" r={rCpu} fill="none" stroke="url(#appleLgRingCpu)"
                          strokeWidth={hoveredMetric === "cpu" ? "4.1" : "3.4"} strokeLinecap="round"
                          strokeDasharray={cCpu} strokeDashoffset={cpuOffset} transform="rotate(-90 39 39)"
                          style={{
                            transition: "stroke-dashoffset 0.6s cubic-bezier(0.16,1,0.3,1), stroke-width 0.2s ease, filter 0.2s ease",
                            filter: hoveredMetric === "cpu"
                              ? "drop-shadow(0 0 7px rgba(255,69,58,0.95))"
                              : "drop-shadow(0 0 4px rgba(255,69,58,0.6))",
                          }} />
                        <circle cx="39" cy="39" r={rCpu} fill="none" stroke="transparent" strokeWidth="7" style={{ pointerEvents: "stroke" }} />
                      </g>

                      {/* Ring 2: Memory (RAM) */}
                      <g
                        className="apple-ring-interactive"
                        onPointerEnter={() => setHoveredMetric("ram")}
                        onPointerLeave={() => setHoveredMetric(null)}
                        style={{
                          cursor: "pointer",
                          opacity: hoveredMetric === null || hoveredMetric === "ram" ? 1 : 0.28,
                          transition: "opacity 0.22s ease",
                        }}
                      >
                        <circle cx="39" cy="39" r={rRam} fill="none" stroke="rgba(191,90,242,0.16)" strokeWidth={hoveredMetric === "ram" ? "4.1" : "3.4"} />
                        <circle cx="39" cy="39" r={rRam} fill="none" stroke="url(#appleLgRingRam)"
                          strokeWidth={hoveredMetric === "ram" ? "4.1" : "3.4"} strokeLinecap="round"
                          strokeDasharray={cRam} strokeDashoffset={ramOffset} transform="rotate(-90 39 39)"
                          style={{
                            transition: "stroke-dashoffset 0.6s cubic-bezier(0.16,1,0.3,1), stroke-width 0.2s ease, filter 0.2s ease",
                            filter: hoveredMetric === "ram"
                              ? "drop-shadow(0 0 7px rgba(191,90,242,0.95))"
                              : "drop-shadow(0 0 4px rgba(191,90,242,0.6))",
                          }} />
                        <circle cx="39" cy="39" r={rRam} fill="none" stroke="transparent" strokeWidth="7" style={{ pointerEvents: "stroke" }} />
                      </g>

                      {/* Ring 3: Download */}
                      <g
                        className="apple-ring-interactive"
                        onPointerEnter={() => setHoveredMetric("down")}
                        onPointerLeave={() => setHoveredMetric(null)}
                        style={{
                          cursor: "pointer",
                          opacity: hoveredMetric === null || hoveredMetric === "down" ? 1 : 0.28,
                          transition: "opacity 0.22s ease",
                        }}
                      >
                        <circle cx="39" cy="39" r={rDown} fill="none" stroke="rgba(48,209,88,0.16)" strokeWidth={hoveredMetric === "down" ? "4.1" : "3.4"} />
                        <circle cx="39" cy="39" r={rDown} fill="none" stroke="url(#appleLgRingDown)"
                          strokeWidth={hoveredMetric === "down" ? "4.1" : "3.4"} strokeLinecap="round"
                          strokeDasharray={cDown} strokeDashoffset={downOffset} transform="rotate(-90 39 39)"
                          style={{
                            transition: "stroke-dashoffset 0.6s cubic-bezier(0.16,1,0.3,1), stroke-width 0.2s ease, filter 0.2s ease",
                            filter: hoveredMetric === "down"
                              ? "drop-shadow(0 0 7px rgba(48,209,88,0.95))"
                              : "drop-shadow(0 0 4px rgba(48,209,88,0.6))",
                          }} />
                        <circle cx="39" cy="39" r={rDown} fill="none" stroke="transparent" strokeWidth="7" style={{ pointerEvents: "stroke" }} />
                      </g>

                      {/* Ring 4: Upload */}
                      <g
                        className="apple-ring-interactive"
                        onPointerEnter={() => setHoveredMetric("up")}
                        onPointerLeave={() => setHoveredMetric(null)}
                        style={{
                          cursor: "pointer",
                          opacity: hoveredMetric === null || hoveredMetric === "up" ? 1 : 0.28,
                          transition: "opacity 0.22s ease",
                        }}
                      >
                        <circle cx="39" cy="39" r={rUp} fill="none" stroke="rgba(56,189,248,0.16)" strokeWidth={hoveredMetric === "up" ? "4.1" : "3.4"} />
                        <circle cx="39" cy="39" r={rUp} fill="none" stroke="url(#appleLgRingUp)"
                          strokeWidth={hoveredMetric === "up" ? "4.1" : "3.4"} strokeLinecap="round"
                          strokeDasharray={cUp} strokeDashoffset={upOffset} transform="rotate(-90 39 39)"
                          style={{
                            transition: "stroke-dashoffset 0.6s cubic-bezier(0.16,1,0.3,1), stroke-width 0.2s ease, filter 0.2s ease",
                            filter: hoveredMetric === "up"
                              ? "drop-shadow(0 0 7px rgba(56,189,248,0.95))"
                              : "drop-shadow(0 0 4px rgba(56,189,248,0.6))",
                          }} />
                        <circle cx="39" cy="39" r={rUp} fill="none" stroke="transparent" strokeWidth="7" style={{ pointerEvents: "stroke" }} />
                      </g>
                    </svg>
                  </div>
                  <div className="apple-rings-large-divider" />
                  <div className="apple-telemetry-cards">
                    <div
                      className={`apple-tel-card ${hoveredMetric === "cpu" ? "apple-tel-card--active-cpu" : ""}`}
                      onPointerEnter={() => setHoveredMetric("cpu")}
                      onPointerLeave={() => setHoveredMetric(null)}
                    >
                      <div className="apple-tel-card-header">
                        <span className="apple-vital-dot apple-vital-dot--cpu" />
                        <span className="apple-tel-card-title">Processor</span>
                      </div>
                      <div className="apple-tel-card-val-row">
                        <span className="apple-tel-card-val">{cpuPct}%</span>
                        <span className="apple-tel-card-sub">Active Load</span>
                      </div>
                    </div>
                    <div
                      className={`apple-tel-card ${hoveredMetric === "ram" ? "apple-tel-card--active-ram" : ""}`}
                      onPointerEnter={() => setHoveredMetric("ram")}
                      onPointerLeave={() => setHoveredMetric(null)}
                    >
                      <div className="apple-tel-card-header">
                        <span className="apple-vital-dot apple-vital-dot--ram" />
                        <span className="apple-tel-card-title">Memory</span>
                      </div>
                      <div className="apple-tel-card-val-row">
                        <span className="apple-tel-card-val">{ramPct}%</span>
                        <span className="apple-tel-card-sub">{usedRamGb} GB</span>
                      </div>
                    </div>
                    <div
                      className={`apple-tel-card ${hoveredMetric === "down" ? "apple-tel-card--active-down" : ""}`}
                      onPointerEnter={() => setHoveredMetric("down")}
                      onPointerLeave={() => setHoveredMetric(null)}
                    >
                      <div className="apple-tel-card-header">
                        <span className="apple-vital-dot apple-vital-dot--net" />
                        <span className="apple-tel-card-title">Download</span>
                      </div>
                      <div className="apple-tel-card-val-row">
                        <span className="apple-tel-card-val apple-tel-card-val--down">↓ {systemMetrics?.net_recv_formatted ?? "0 B/s"}</span>
                      </div>
                    </div>
                    <div
                      className={`apple-tel-card ${hoveredMetric === "up" ? "apple-tel-card--active-up" : ""}`}
                      onPointerEnter={() => setHoveredMetric("up")}
                      onPointerLeave={() => setHoveredMetric(null)}
                    >
                      <div className="apple-tel-card-header">
                        <span className="apple-vital-dot apple-vital-dot--up" />
                        <span className="apple-tel-card-title">Upload</span>
                      </div>
                      <div className="apple-tel-card-val-row">
                        <span className="apple-tel-card-val apple-tel-card-val--up">↑ {systemMetrics?.net_sent_formatted ?? "0 B/s"}</span>
                      </div>
                    </div>
                  </div>
                </div>

                {false && (
                <div className="apple-full-footer">
                  <button type="button" className="apple-settings-link" onClick={() => tauriBridge.openWindowsSettings()} aria-label="Windows Settings">
                    <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                      <circle cx="12" cy="12" r="3" />
                      <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z" />
                    </svg>
                    <span>Settings</span>
                  </button>
                </div>
                )}

              </div>
            </>
          );
        })()}

        {/* ── CASE 3: Expanded Bluetooth Card ── */}
        {expandedType === "bluetooth" && (
          <>
            <div className="notch-bluetooth-expanded-card">
              <div className="notch-bt-badge">
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#e2e8f0" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                  <polyline points="6.5 6.5 17.5 17.5 12 23 12 1 17.5 6.5 6.5 17.5" />
                  <line x1="1" y1="12" x2="4" y2="12" stroke="#94a3b8" strokeWidth="2" />
                  <line x1="20" y1="12" x2="23" y2="12" stroke="#94a3b8" strokeWidth="2" />
                </svg>
              </div>
              <div className="notch-bt-info">
                <span className="notch-bt-status">Connected</span>
                <span className="notch-bt-name">{activeBtDevice?.name || "Bluetooth Device"}</span>
              </div>
              <div className="notch-bt-battery-ring-container">
                <svg className="notch-bt-ring-svg" width="36" height="36" viewBox="0 0 36 36">
                  <circle cx="18" cy="18" r={14.5} fill="none" stroke="rgba(255,255,255,0.12)" strokeWidth="2.4" />
                  <circle cx="18" cy="18" r={14.5} fill="none" stroke="#22c55e" strokeWidth="2.4" strokeLinecap="round"
                    strokeDasharray={2 * Math.PI * 14.5}
                    strokeDashoffset={2 * Math.PI * 14.5 * (1 - (bluetoothBattery ?? 0) / 100)}
                    transform="rotate(-90 18 18)"
                    style={{ transition: "stroke-dashoffset 0.6s cubic-bezier(0.16, 1, 0.3, 1)" }} />
                </svg>
                <span className="notch-bt-ring-text" title={bluetoothBattery == null ? "Battery level unavailable" : undefined}>
                  {bluetoothBattery != null ? `${bluetoothBattery}%` : "–"}
                </span>
              </div>
            </div>
          </>
        )}

        {/* ════════════════════════════════════════════════════════════════════
            COMPACT / IDLE STATES
            ════════════════════════════════════════════════════════════════════ */}

        {/* ── CASE 4: Multi-Activity Split (Media + BT both active) ── */}
        {showMultiSplit && splitViewMode === "bt_main" && (
            <>
                <div className="notch-split-bt-layout">
                  <div className="notch-split-bt-icon">
                    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="#22c55e" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                      <polyline points="6.5 6.5 17.5 17.5 12 23 12 1 17.5 6.5 6.5 17.5" />
                    </svg>
                  </div>
                  {volumeFeedbackVisible ? (
                    <div className="notch-split-inline-volume">
                      <Volume2 size={11} strokeWidth={2.4} color="#38bdf8" />
                      <div className="notch-inline-volume-bar" style={{ height: "3.5px" }}>
                        <div className="notch-inline-volume-fill" style={{ width: `${inlineVolumePct}%` }} />
                      </div>
                      <span className="notch-split-volume-text">{inlineVolumePct}%</span>
                    </div>
                  ) : (
                    <div className="notch-split-bt-name">{activeBtDevice?.name || "Bluetooth"}</div>
                  )}
                  <div className="notch-mini-battery-ring">
                    <svg width="13" height="13" viewBox="0 0 13 13">
                      <circle cx="6.5" cy="6.5" r={4.8} fill="none" stroke="rgba(255,255,255,0.18)" strokeWidth="1.8" />
                      <circle cx="6.5" cy="6.5" r={4.8} fill="none" stroke="#22c55e" strokeWidth="1.8" strokeLinecap="round"
                        strokeDasharray={2 * Math.PI * 4.8}
                        strokeDashoffset={2 * Math.PI * 4.8 * (1 - (bluetoothBattery ?? 0) / 100)}
                        transform="rotate(-90 6.5 6.5)" />
                    </svg>
                  </div>
                </div>
            </>
        )}

        {/* -- CASE 5, 6 & 7: Compact Idle / Dual Split (Clock/Battery <-> Pip Companion) -- */}
        {(showIdleCompact || showDualSplit) && (companionEligible && companionReady ? (
          <IdleCompanion
            hovered={companionHovered || isNotchHovered}
            dragOver={isTextDragOver}
            charging={isCharging}
            cpuHot={cpuPct >= 80}
            theme={resolvePipTheme(displayStyle, islandTheme)}
          />
        ) : (
          <>
              <div key="compact-layout" className="notch-compact-layout">
                <div className="notch-compact-left"><CompactClock /></div>
                <div className="notch-compact-right-morph">
                  <div className={`notch-swap-layer-compact ${volumeFeedbackVisible ? "notch-swap-layer-compact--hidden" : "notch-swap-layer-compact--active"}`}>
                    {showBattery && renderCompactBattery()}
                  </div>
                  <div className={`notch-swap-layer-compact ${volumeFeedbackVisible ? "notch-swap-layer-compact--active" : "notch-swap-layer-compact--hidden"}`}>
                    <div className="notch-compact-volume">
                      <svg viewBox="0 0 24 24" width="11" height="11" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round">
                        <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" fill="currentColor" />
                        {inlineVolumePct > 0 && <path d="M15.54 8.46a5 5 0 0 1 0 7.07" />}
                      </svg>
                      <span>{inlineVolumePct}%</span>
                    </div>
                  </div>
                </div>
              </div>
          </>
        ))}

          </NotchContent>
        </div>
        {showMultiSplit && (<div data-notch-surface className="dynamic-notch notch-split-secondary" onClick={handleSecondaryPillClick}
              onMouseEnter={() => scheduleHoverExpand(splitViewMode === "media_main" ? "bluetooth" : "media")}
              style={{
                ["--wave-color" as any]: splitViewMode === "media_main" ? "#22c55e" : trackTheme.waveColor,
                ["--wave-glow" as any]: splitViewMode === "media_main" ? "rgba(34,197,94,0.45)" : trackTheme.glowColor,
              }} aria-label={splitViewMode === "media_main" ? "Switch active card" : activeTitle}>
              <div className="notch-ear notch-ear--left" /><div className="notch-ear notch-ear--right" />
              {renderLightBorder()}{renderNotchBgCover(splitViewMode !== "media_main")}
              {splitViewMode === "media_main" ? (
                <div className="notch-mini-battery-ring">
                  <svg width="13" height="13" viewBox="0 0 13 13">
                    <circle cx="6.5" cy="6.5" r={4.8} fill="none" stroke="rgba(255,255,255,0.18)" strokeWidth="1.8" />
                    <circle cx="6.5" cy="6.5" r={4.8} fill="none" stroke="#22c55e" strokeWidth="1.8" strokeLinecap="round"
                      strokeDasharray={2 * Math.PI * 4.8}
                      strokeDashoffset={2 * Math.PI * 4.8 * (1 - (bluetoothBattery ?? 0) / 100)}
                      transform="rotate(-90 6.5 6.5)" />
                  </svg>
                </div>
              ) : (
                <div className="notch-album-thumb notch-album-thumb--mini">
                  <img
                    key={liveMedia?.album_art_base64 || activeTitle}
                    src={liveMedia?.album_art_base64 || liveMedia?.fallback_art_base64 || ART_PLACEHOLDER}
                    alt="Album Art"
                    className="notch-track-art-fade"
                    onError={(e) => handleArtworkError(e, liveMedia?.fallback_art_base64)}
                  />
                </div>
              )}
            </div>)}
        {showDetachedBluetooth && (<div data-notch-surface className={`dynamic-notch notch-split-secondary ${volumeFeedbackVisible ? "notch-split-secondary--volume" : ""}`}
              onClick={handleExpandBluetooth}
              onMouseEnter={() => scheduleHoverExpand("bluetooth")}
              style={{ ["--wave-color" as any]: "#22c55e", ["--wave-glow" as any]: "rgba(34,197,94,0.45)", cursor: "pointer" }}
              aria-label={`Bluetooth: ${activeBtDevice?.name}${bluetoothBattery == null ? "" : ` (${bluetoothBattery}%)`}`}>
              <div className="notch-ear notch-ear--left" /><div className="notch-ear notch-ear--right" />
              {renderLightBorder()}{renderNotchBgCover(false)}
              {volumeFeedbackVisible ? (
                <div className="notch-compact-volume" style={{ padding: "0 4px" }}>
                  <Volume2 size={11} strokeWidth={2.4} color="#38bdf8" />
                  <span>{inlineVolumePct}%</span>
                </div>
              ) : (
                <div className="notch-mini-battery-ring">
                  <svg width="13" height="13" viewBox="0 0 13 13">
                    <circle cx="6.5" cy="6.5" r={4.8} fill="none" stroke="rgba(255,255,255,0.18)" strokeWidth="1.8" />
                    <circle cx="6.5" cy="6.5" r={4.8} fill="none" stroke="#22c55e" strokeWidth="1.8" strokeLinecap="round"
                      strokeDasharray={2 * Math.PI * 4.8}
                      strokeDashoffset={2 * Math.PI * 4.8 * (1 - (bluetoothBattery ?? 0) / 100)}
                      transform="rotate(-90 6.5 6.5)" />
                  </svg>
                </div>
              )}
            </div>)}
      </div>
    </>
  );
};
