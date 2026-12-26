import { notchStorage } from "../services/notchStorage.ts";
import { APPEARANCE_KEY, appearanceStyle, parseAppearance, readAppearance } from "../services/appearance";
import React, { useState, useEffect, useLayoutEffect, useRef, useCallback } from "react";
import { listen } from "@tauri-apps/api/event";
import { Check, Coffee, Pause, Timer, ArrowUpRight, Volume2, VolumeX } from "lucide-react";
import { usePowerStatus, useSystemMetrics } from "../hooks/useSystemMetrics";
import { getMediaPlaybackPosition, useMediaProgress, useMediaSession } from "../hooks/useMediaSession";
import { useLyrics } from "../hooks/useLyrics";
import { useBluetooth } from "../hooks/useBluetooth";
import { useOSDEvents } from "../hooks/useOSDEvents";
import { useSystemEvents } from "../hooks/useSystemEvents";
import { tauriBridge } from "../services/tauriBridge";
import { formatTime, getBatteryColor, getTrackColor } from "../services/notchFormatters";
import { DashboardPanel } from "./DashboardPanel";
import { useMinuteClock } from "../hooks/useMinuteClock";
import { NotchOsd } from "./NotchOsd";
import { NotchContent, type PageSlide } from "./NotchContent";
import { isInterludeLine, NotchLyricsPanel } from "./NotchLyricsPanel";
import { ImmersiveLyrics, LyricsTools, MusicSource, MusicMenu, MusicPane, PlaybackControls, type MusicMenuPage } from "./MusicControls";
import { MUSIC_PREFS, readMusicPreferences, songId, toggleSong, type Song } from "../services/musicPreferences";
import { MediaTimelineWave } from "./MediaTimelineWave";
import { useNotchRegion } from "../hooks/useNotchRegion";
import { useAudioLevels } from "../hooks/useAudioLevels";
import { VocalSyncEngine } from "../services/vocalSyncEngine";
import { IdleCompanion } from "./IdleCompanion";
import { SharedToolShell, CalendarCard, FocusCard, TOOL_PAGES, type CompactTool, type ToolPage } from "./NotchTools";
import { NotchDock } from "./NotchDock";
import {
  getDockItems,
  resolveActiveDockIndex,
  resolveDockSlideFrom,
  resolveDockTarget,
  shouldShowNotchDock,
  type DockPage,
} from "../services/notchDockModel";
import type { ShelfView } from "./ShelfToolbar";
import { CaptureCard, ClipboardCard } from "./CaptureCard";
import { PrivacyBadgeStack, PrivacyExpandedCard } from "./PrivacyBadge";
import { resolveDetachedFocusSlot, useFocusTimer } from "../hooks/useFocusTimer";
import { useAgenda } from "../hooks/useAgenda";
import { filePickerOpen } from "../services/filePicker";
import { useClipboardHistory } from "../hooks/useClipboardHistory";
import { useQuickCapture } from "../hooks/useQuickCapture";
import { usePrivacyAccess } from "../hooks/usePrivacyAccess";
import { activePrivacySensors, summarizePrivacyLabel } from "../services/privacyMonitor";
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
import "../styles/music.css";
import "../styles/productivity.css";

const ART_PLACEHOLDER = "/albumcover-placeholder.png";
type HomeCard = "media" | "settings" | "calendar" | "bluetooth" | "privacy";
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
    const value = String(ratio);
    const style = trackRef.current?.style;
    if (style && style.getPropertyValue("--media-progress") !== value) style.setProperty("--media-progress", value);
    return ratio;
  }, [duration, preview]);

  // Paint seeks/pauses before the browser displays the next frame.
  useLayoutEffect(() => { if (active && !document.hidden) paintProgress(); }, [paintProgress, progress.progressPercent, progress.isPlaying, active]);
  const clockRunning = active && progress.isPlaying && progress.hasPosition &&
    duration > 0 && progress.progressPercent < 100 && preview === null;
  useEffect(() => {
    if (!active) return;
    let frame = 0;
    const tick = () => {
      frame = paintProgress() < 1 ? requestAnimationFrame(tick) : 0;
    };
    const syncVisibility = () => {
      cancelAnimationFrame(frame);
      if (document.hidden) frame = 0;
      else frame = paintProgress() < 1 && clockRunning ? requestAnimationFrame(tick) : 0;
    };
    syncVisibility();
    document.addEventListener("visibilitychange", syncVisibility);
    return () => {
      document.removeEventListener("visibilitychange", syncVisibility);
      cancelAnimationFrame(frame);
    };
  }, [active, clockRunning, paintProgress]);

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
        {active && positionVisible && <MediaTimelineWave playing={progress.isPlaying} />}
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
  const currentTime = useMinuteClock().toLocaleTimeString([], { hour: "numeric", minute: "2-digit", hour12: true });
  const match = currentTime.match(/^(.*?)\s*([A-Za-z]{2,})$/);
  const timeDigits = match ? match[1] : currentTime;
  const timePeriod = match ? match[2] : "";
  return (
    <div className="notch-compact-clock-widget">
      <div className="notch-compact-digits-wrapper">
        <span className="notch-compact-digits" data-notch-status="time">{timeDigits}</span>
        {timePeriod && <span className="notch-compact-period" data-notch-status="period">{timePeriod}</span>}
      </div>
    </div>
  );
});

const FileHub = React.lazy(() => import("./Shortcuts"));

export const DynamicNotch: React.FC = () => {
  const [appearance, setAppearance] = useState(() => readAppearance());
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
  const wrapperRef = useRef<HTMLDivElement>(null);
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

  useLayoutEffect(() => {
    if (stylePhase === "idle") return;
    clearSurfaceTimers();
    let finished = false;
    let timer: number | undefined;
    const advance = () => {
      if (finished) return;
      finished = true;
      window.clearTimeout(timer);
      if (stylePhase === "shrink") {
        setDisplayStyle(requestedStyleRef.current);
        setStylePhase("travel");
      } else {
        setStylePhase(stylePhase === "travel" ? "expand" : "idle");
      }
    };

    const wrapper = wrapperRef.current;
    const target = stylePhase === "travel" ? wrapper : wrapper?.querySelector(".notch-surface");
    const properties = stylePhase === "travel" ? ["transform"] : ["width", "height", "border-bottom-left-radius"];
    const transitions = target?.getAnimations().filter((animation) => "transitionProperty" in animation
      && typeof animation.transitionProperty === "string" && properties.includes(animation.transitionProperty)) ?? [];
    if (transitions.length) {
      const end = Math.max(...transitions.map((animation) => Number(animation.effect?.getComputedTiming().endTime ?? 0)));
      timer = window.setTimeout(advance, end + 120);
      void Promise.allSettled(transitions.map((animation) => animation.finished)).then(advance);
    } else {
      advance();
    }
    return () => { finished = true; window.clearTimeout(timer); };
  }, [stylePhase]);

  useEffect(() => {
    const handleStorage = (e: StorageEvent) => {
      if (e.key === APPEARANCE_KEY) setAppearance(readAppearance(e.newValue));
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
  const [immersive, setImmersive] = useState(false);
  const [musicMenu, setMusicMenu] = useState<MusicMenuPage | null>(null);
  const [music, setMusic] = useState(readMusicPreferences);
  const saveMusic = (next: typeof music) => {
    setMusic(next);
    notchStorage.setItem(MUSIC_PREFS, JSON.stringify(next));
  };
  const toggleFavourite = (song: Song) => saveMusic({ ...music, favourites: toggleSong(music.favourites, song) });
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
    hasPosition,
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
    showNotification,
    setVolumeMuted,
    setMicMuted,
    dismissCall,
    pauseResumeTimer,
    cancelTimer,
    showPrivacyAlert,
    syncPrivacyOSD,
    dismissOSD,
    formatTimer,
  } = useOSDEvents();

  // Wire Windows state into the island. No OSD is shown without native input.
  useSystemEvents({
    showVolume,
    setVolumeMuted,
    setMicMuted,
  });

  const privacy = usePrivacyAccess(
    (sensors, state) => showPrivacyAlert({ sensors, state }),
    syncPrivacyOSD,
  );

  const handleToggleMicMute = useCallback(async () => {
    const nextMuted = !osd.isMicMuted;
    if (await tauriBridge.setMicrophoneMuted(nextMuted)) {
      setMicMuted(nextMuted, false);
    }
  }, [osd.isMicMuted, setMicMuted]);

  const [compactPage, setCompactPage] = useState<CompactSwipePage>("home");
  const [pageSlide, setPageSlide] = useState<PageSlide | null>(null);
  const previousHomeCard = useRef<HomeCard | null>(null);
  const focusTimer = useFocusTimer();
  const [hubFiles, setHubFiles] = useState<File[] | null>(null);
  const [shelfView, setShelfView] = useState<ShelfView>("notes");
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
  const clipboard = useClipboardHistory();
  const agenda = useAgenda(showNotification);
  const [isTextDragOver, setIsTextDragOver] = useState(false);
  const [splitViewMode, setSplitViewMode] = useState<"media_main" | "bt_main">("media_main");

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
    let disposed = false;
    let unlistenPeek: (() => void) | null = null;
    let unlistenHover: (() => void) | null = null;

    tauriBridge.onNotchPeekChanged((peek) => {
      if (disposed) return;
      setIsPeekActive(peek);
      if (peek) {
        // Instantly kill pending hover timer so the card never expands while peeking
        if (hoverTimeoutRef.current) {
          window.clearTimeout(hoverTimeoutRef.current);
          hoverTimeoutRef.current = null;
        }
      }
    }).then((un) => {
      if (disposed) un(); else unlistenPeek = un;
    }).catch(console.error);

    tauriBridge.onNotchHoverState((hovered) => {
      if (disposed) return;
      setIsNotchHovered(hovered);
      if (!hovered) {
        if (hoverTimeoutRef.current) {
          window.clearTimeout(hoverTimeoutRef.current);
          hoverTimeoutRef.current = null;
        }
      }
    }).then((un) => {
      if (disposed) un(); else unlistenHover = un;
    }).catch(console.error);

    return () => {
      disposed = true;
      if (unlistenPeek) unlistenPeek();
      if (unlistenHover) unlistenHover();
    };
  }, []);

  // Sync settings when modified from the dedicated Settings window.
  // Keep latest parsers/setters in a ref so Vite HMR never leaves a stale listener closure.
  const onSettingUpdateRef = useRef<(key: string, value: unknown) => void>(() => {});
  onSettingUpdateRef.current = (key, value) => {
    if (key === "appearance") setAppearance(parseAppearance(value));
    if (key === "companionDelay") {
      const delay = parseCompanionDelay(value);
      if (delay !== undefined && typeof value === "number") setCompanionDelay(delay);
    }
    if (key === "expandOnHover" && typeof value === "boolean") setExpandOnHover(value);
    if (key === "peekKey" && (value === "Shift" || value === "Control")) setPeekKey(value);
    if (key === "mediaBgMode" && (value === "cover" || value === "tint" || value === "plain")) setMediaBgMode(value);
    if (key === "displayStyle" && (value === "notch" || value === "island")) transitionToStyle(value);
    if (key === "islandTheme" && (value === "ios" || value === "oneui")) setIslandTheme(value);
  };
  useEffect(() => {
    let disposed = false;
    let unlistenSettings: (() => void) | null = null;
    listen<{ key: string; value: unknown }>("notch-settings-updated", (event) => {
      if (disposed) return;
      onSettingUpdateRef.current(event.payload.key, event.payload.value);
    }).then((un) => {
      if (disposed) un(); else unlistenSettings = un;
    }).catch(console.error);

    return () => {
      disposed = true;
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
    clearSurfaceTimers();
    setPageSlide(null);
    setIsHoverExpanded(false);
    tauriBridge.setNotchExpanded(true);
    setExpandedType("media");
  };

  const handleExpandSettings = (e?: React.MouseEvent) => {
    if (e) e.stopPropagation();
    clearSurfaceTimers();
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
    clearSurfaceTimers();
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
    if (filePickerOpen()) return;
    if (e) e.stopPropagation();
    if (collapseTimeoutRef.current) { window.clearTimeout(collapseTimeoutRef.current); collapseTimeoutRef.current = null; }
    if (hoverTimeoutRef.current) { window.clearTimeout(hoverTimeoutRef.current); hoverTimeoutRef.current = null; }
    hoverTargetRef.current = null;
    setPageSlide(null);
    setIsHoverExpanded(false);
    setIsPeekActive(false);
    setMusicMenu(null);
    setImmersive(false);
    setExpandedType(null);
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
    if (expandedType !== "media") {
      setMusicMenu(null);
      setImmersive(false);
    }
  }, [expandedType]);

  useEffect(() => {
    if (
      (!hasMediaSession && expandedType === "media")
      || (!isBtConnected && expandedType === "bluetooth")
      || (!(privacy.camera_active || privacy.mic_active || privacy.location_active) && expandedType === "privacy")
    ) {
      handleCollapse();
    }
    if (!isBtConnected) setSplitViewMode("media_main");
  }, [hasMediaSession, isBtConnected, privacy.camera_active, privacy.mic_active, privacy.location_active, expandedType]);

  const hoverTargetRef = useRef<ExpandedCard | null>(null);

  const scheduleHoverExpand = (target?: ExpandedCard) => {
    if (stylePhase !== "idle") return;
    setIsNotchHovered(true);
    tauriBridge.setNotchHoverActive(true, peekKey);
    if (target) {
      hoverTargetRef.current = target;
    }
    if (collapseTimeoutRef.current) { window.clearTimeout(collapseTimeoutRef.current); collapseTimeoutRef.current = null; }
    if (expandOnHover && expandedType === null && (osd.type === null || (osd.type === "notification" && osd.notification?.app !== "Calendar")) && !isPeekActive) {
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
    if (stylePhase === "idle" && isHoverExpanded && expandedType !== null && !isPeekActive) {
      if (collapseTimeoutRef.current) window.clearTimeout(collapseTimeoutRef.current);
      collapseTimeoutRef.current = window.setTimeout(() => handleCollapse(), 280);
    }
  };

  useEffect(() => {
    if (stylePhase === "idle" && isHoverExpanded && !isPeekActive && !wrapperRef.current?.matches(":hover")) {
      handleMouseLeave();
    }
  }, [stylePhase]);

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
  const activeToolPage: ToolPage = expandedType === "focus" || expandedType === "capture" || expandedType === "clipboard" || expandedType === "files" ? expandedType
    : expandedType === null && (activeCompactPage === "focus" || activeCompactPage === "capture" || activeCompactPage === "clipboard" || activeCompactPage === "files") ? activeCompactPage : "home";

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
    if (page === "home") setShelfView("notes");
    setPageSlide({ from: from ?? (TOOL_PAGES.indexOf(page) > TOOL_PAGES.indexOf(activeToolPage) ? "right" : "left") });
    setCompactPage(page);
    focusTimer.dismissCompletion();
    clearSurfaceTimers();
    if (expandedType === null) return;
    setIsHoverExpanded(false);
    if (expandedType !== "focus" && expandedType !== "files" && expandedType !== "capture" && expandedType !== "clipboard" && expandedType !== "calendar") {
      previousHomeCard.current = expandedType;
    }
    setExpandedType(page === "home" ? resolveHomeCard() : page);
  };

  const handleDockNavigate = (page: DockPage) => {
    const target = resolveDockTarget(page, hasMediaSession);
    if (page === "files") {
      if (expandedType === "files" && shelfView === "library") return;
      setShelfView("library");
    } else if (target === expandedType) {
      return;
    } else {
      setShelfView("notes");
    }
    const dockList = getDockItems(hasMediaSession);
    const slideFrom = resolveDockSlideFrom(expandedType, target, dockList);
    setPageSlide(slideFrom ? { from: slideFrom } : null);
    setCompactPage(target === "calendar" || target === "focus" || target === "capture" || target === "clipboard" || target === "files" ? target : "home");
    focusTimer.dismissCompletion();
    clearSurfaceTimers();
    setIsHoverExpanded(false);
    if (target === "media" || target === "settings") previousHomeCard.current = target;
    setExpandedType(target);
  };

  const showShelf = (view: ShelfView) => {
    setShelfView(view);
    navigatePage(view === "notes" ? "capture" : view === "clipboard" ? "clipboard" : "files");
  };

  const pageSwipe = useNotchPageSwipe(!immersive && !musicMenu && !isPeekActive && stylePhase === "idle" && (expandedType !== null || osd.type === null || osd.type === "notification"), (direction) => {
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
    setShelfView("notes");
    clearSurfaceTimers();
    setPageSlide({ from: slideFrom });
    setCompactPage(next === "calendar" || next === "focus" || next === "capture" || next === "clipboard" || next === "files" ? next : "home");
    focusTimer.dismissCompletion();
    setIsHoverExpanded(false);
    if (expandedType !== "focus" && expandedType !== "files" && expandedType !== "capture" && expandedType !== "clipboard" && expandedType !== "calendar") {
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
      handleCollapse();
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

      if (isTargetPeekKey && !immersive) {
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
        if (immersive) setImmersive(false);
        else if (musicMenu) setMusicMenu(null);
        else handleCollapse();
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
  }, [hasMediaSession, handleTogglePlay, handleNextTrack, handlePrevTrack, triggerVolumeStep, toggleMute, seekTrack, activeDuration, peekKey, immersive, musicMenu]);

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
        data-notch-status={powerStatus?.has_battery && !volumeFeedbackVisible ? "battery" : undefined}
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
          key={liveMedia?.session_id || activeTitle}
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

  // Whether we should show an OSD card overtaking the main notch
  const showingOSD = osd.type !== null && expandedType === null && !isPeekActive;

  // ── Determine base idle state ─────────────────────────────────────────────
  const compactTool: CompactTool | null = expandedType === null && !showingOSD
    && (activeCompactPage === "calendar" || activeCompactPage === "focus" || activeCompactPage === "capture" || activeCompactPage === "clipboard" || activeCompactPage === "files")
    ? activeCompactPage
    : null;
  const openCompactTool = (tool: CompactTool) => {
    setShelfView("notes");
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
  const activeSensors = activePrivacySensors(privacy);
  const privacyCount = activeSensors.length;
  const privacyActive = privacyCount > 0;
  const openPrivacyCard = () => {
    clearSurfaceTimers();
    dismissOSD();
    setPageSlide(null);
    setIsHoverExpanded(false);
    tauriBridge.setNotchExpanded(true);
    setExpandedType("privacy");
  };
  const showPrivacyPill = privacyActive && expandedType === null && osd.type !== "privacy" && !isPeekActive;
  const showDetachedBluetooth = !showMultiSplit && isBtConnected && activeBtDevice !== null
    && (showDualSplit || (compactTool !== null && !showingOSD && expandedType === null));
  const detachedFocusSlot = resolveDetachedFocusSlot({
    phase: focusTimer.phase,
    hasExpandedCard: expandedType !== null,
    isCompactFocus: compactTool === "focus",
    showingOSD,
    isPeekActive,
    showPrivacyPill,
    rightSlotOccupied: showMultiSplit || showDetachedBluetooth,
  });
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
  const lyricsVisible = mediaExpanded && !musicMenu;
  const fullscreen = lyricsVisible && immersive;
  const song = { title: liveMedia?.title?.trim() || "", artist: liveMedia?.artist?.trim() || "" };
  const songKey = songId(song);
  const compactSync = music.compact && showMediaSurface && !mediaExpanded && hasPosition;
  const lyricsState = useLyrics(liveMedia, (mediaExpanded || compactSync) && hasLiveMedia,
    (lyricsVisible || compactSync) && hasPosition);
  const lyric = compactSync && lyricsState.lyrics?.syncedLines[lyricsState.activeIndex]?.text.trim();
  const compactLyric = lyric && !isInterludeLine(lyric) ? lyric : null;
  const displayTitle = compactLyric ?? activeTitle;
  const titleMeasureRef = useRef<HTMLSpanElement>(null);
  const [titleWidth, setTitleWidth] = useState(0);
  useLayoutEffect(() => {
    // Measure the compact font independently of the animated player header.
    if (!showMediaSurface) {
      setTitleWidth((current) => (current === 0 ? current : 0));
      return;
    }
    if (titleMeasureRef.current) setTitleWidth(titleMeasureRef.current.offsetWidth);
  }, [displayTitle, displayStyle, islandTheme, showMediaSurface, isMultiActivity]);

  const showMediaBackdrop = showMediaSurface && mediaBgMode !== "plain" && Boolean(liveMedia?.album_art_base64);
  const [retainMediaBackdrop, setRetainMediaBackdrop] = useState(false);
  useEffect(() => {
    if (showMediaBackdrop) {
      if (!retainMediaBackdrop) setRetainMediaBackdrop(true);
    } else if (retainMediaBackdrop) {
      // Keep the filtered artwork only long enough to finish the opacity transition.
      const timer = window.setTimeout(() => setRetainMediaBackdrop(false), 180);
      return () => window.clearTimeout(timer);
    }
  }, [showMediaBackdrop, retainMediaBackdrop]);
  const sharedTool: CompactTool | null = expandedType === "calendar" || expandedType === "focus" || expandedType === "capture" || expandedType === "clipboard" || expandedType === "files"
    ? expandedType
    : compactTool;
  const toolExpanded = expandedType === "calendar" || expandedType === "focus" || expandedType === "capture" || expandedType === "clipboard" || expandedType === "files";

  const surfaceKey = expandedType ?? (showingOSD ? `osd-${osd.type}` : compactTool ? `compact-${compactTool}` : showMultiSplit ? `split-${splitViewMode}` : showDualSplit ? "split-idle" : showMediaCompact ? "activity" : "compact");
  const surfaceClass = dropReceipt ? "dynamic-notch--osd dynamic-notch--notification notch-drop-active"
    : expandedType === "media" ? "dynamic-notch--expanded"
    : expandedType === "calendar" ? "dynamic-notch--ios-active dynamic-notch--calendar"
    : expandedType === "settings" ? "dynamic-notch--ios-active dynamic-notch--dashboard"
    : expandedType === "bluetooth" ? "dynamic-notch--bluetooth-expanded"
    : expandedType === "privacy" ? `dynamic-notch--ios-active dynamic-notch--privacy-expanded dynamic-notch--privacy-${privacyCount >= 3 ? "triple" : privacyCount === 2 ? "dual" : "single"}`
    : expandedType === "files" ? "dynamic-notch--ios-active dynamic-notch--tool dynamic-notch--files"
    : expandedType === "capture" ? "dynamic-notch--ios-active dynamic-notch--tool dynamic-notch--capture"
    : expandedType === "clipboard" ? "dynamic-notch--ios-active dynamic-notch--tool dynamic-notch--clipboard"
    : expandedType === "focus" ? "dynamic-notch--ios-active dynamic-notch--tool dynamic-notch--focus"
    : showingOSD ? `dynamic-notch--osd dynamic-notch--${osd.type === "call_incoming" ? "call" : osd.type === "mic_muted" ? "mic" : osd.type}`
    : showMultiSplit ? `notch-split-main notch-split-main--${splitViewMode === "media_main" ? "media" : "bluetooth"}`
    : showDualSplit ? "notch-split-main notch-split-main--default"
    : compactTool ? "dynamic-notch--compact dynamic-notch--compact-tool"
    : showMediaCompact ? "dynamic-notch--activity" : "dynamic-notch--compact";
  const equalizerRef = useRef<HTMLDivElement>(null);
  const [vocalSync] = useState(() => new VocalSyncEngine());
  const audioEnabled = showMediaSurface && hasLiveMedia && !osd.isVolumeMuted;
  const audioReactive = audioEnabled && activeIsPlaying;
  const mediaSyncKey = `${liveMedia?.title?.trim() ?? ""}__${liveMedia?.artist?.trim() ?? ""}`;
  const handleAudioBands = useCallback((bands: readonly number[], nowMs: number) => {
    if (mediaExpanded) vocalSync.ingestBands(bands, nowMs);
  }, [mediaExpanded, vocalSync]);
  useAudioLevels(equalizerRef, audioReactive, handleAudioBands);
  const openMusicMenu = (page: MusicMenuPage) => {
    setIsHoverExpanded(false);
    setMusicMenu(open => open === page ? null : page);
  };
  const scrubber = (
    <MediaScrubber key={JSON.stringify([liveMedia?.session_id, activeTitle, activeArtist])}
      active={mediaExpanded} canSeek={liveMedia?.can_seek !== false} onSeek={seekTrack} />
  );
  const lyricsTools = lyricsVisible && (
    <LyricsTools compact={music.compact} onCompact={() => saveMusic({ ...music, compact: !music.compact })}
      fullscreen={fullscreen} onFullscreen={() => setImmersive(!fullscreen)} />
  );
  const lyricsPanel = lyricsVisible && (
    <NotchLyricsPanel status={lyricsState.status} lyrics={lyricsState.lyrics} activeIndex={lyricsState.activeIndex}
      playbackRate={liveMedia?.playback_rate} durationSec={activeDuration}
      canSeek={liveMedia?.can_seek !== false} trackKey={mediaSyncKey} vocalSync={vocalSync}
      audioEnabled={audioEnabled} onSeek={seekTrack} onRetry={lyricsState.retry} />
  );
  const showDock = shouldShowNotchDock({
    expanded: expandedType !== null,
    fullscreen,
    styleIdle: stylePhase === "idle",
    peekActive: isPeekActive,
  });
  const dockItems = getDockItems(hasMediaSession);
  const activeDockIndex = resolveActiveDockIndex(expandedType, dockItems);
  const geometryKey = `${appearance.position}-${appearance.size}-${appearance.corners}-${titleWidth}-${fullscreen}-${!!musicMenu}-${!!compactLyric}-${showDock}-${dockItems.length}`;
  useNotchRegion(wrapperRef, `${surfaceKey}-${displayStyle}-${islandTheme}-${volumeFeedbackVisible}-${stylePhase}-${showDetachedBluetooth}-${showPrivacyPill}-${privacyCount}-${detachedFocusSlot.visible}-${detachedFocusSlot.side}-${lyricsVisible}-${geometryKey}`);

  return (
    <>
      <div
        ref={wrapperRef}
        style={{
          ...appearanceStyle(appearance),
          ["--wave-color" as string]: trackTheme.waveColor,
          ["--wave-gradient" as string]: trackTheme.waveGradient,
          ["--wave-gradient-top" as string]: trackTheme.waveGradientTop,
          ["--wave-gradient-bottom" as string]: trackTheme.waveGradientBottom,
          ["--wave-glow" as string]: trackTheme.glowColor,
        }}
        data-style-phase={stylePhase}
        data-expanded={expandedType !== null}
        data-immersive={fullscreen}
        data-music-menu={!!musicMenu}
        data-translucent={appearance.opacity < 100}
        data-surface={appearance.surface ?? "classic"}
        data-dock-surface={appearance.dockSurface ?? "classic"}
        inert={stylePhase !== "idle"}
        className={`dynamic-notch-wrapper notch-continuous ${displayStyle === "island" ? "dynamic-notch-wrapper--island" : ""} ${displayStyle === "island" && islandTheme === "oneui" ? "dynamic-notch-wrapper--oneui" : ""} ${isPeekActive ? "dynamic-notch-wrapper--peek-through" : ""} ${isNotchHovered ? "dynamic-notch-wrapper--hovered" : ""} ${isTextDragOver ? "dynamic-notch-wrapper--drop-target" : ""}`}
        onMouseEnter={() => {
          setCompanionHovered(true);
          handleMouseEnter();
        }}
        onMouseLeave={() => { setCompanionHovered(false); handleMouseLeave(); }}
        onDragEnter={(event) => {
          if (fullscreen || stylePhase !== "idle" || isPeekActive || event.target instanceof HTMLTextAreaElement) return;
          if (!(event.target instanceof Element) || !event.target.closest("[data-notch-surface]")) return;
          if (!event.dataTransfer.types.includes("Files") && !hasSafeDroppableText(event.dataTransfer)) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = "copy";
          setIsTextDragOver(true);
        }}
        onDragOver={(event) => {
          if (fullscreen || stylePhase !== "idle" || isPeekActive || event.target instanceof HTMLTextAreaElement) return;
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
        onDropCapture={() => setIsTextDragOver(false)}
        onDrop={(event) => {
          if (fullscreen || stylePhase !== "idle" || isPeekActive || event.target instanceof HTMLTextAreaElement) return;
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
        onPointerDownCapture={(event) => {
          setCompanionReady(false);
          if (toolExpanded) setIsHoverExpanded(false);
          pageSwipe.down(event);
        }}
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
          data-notch-surface={fullscreen ? undefined : ""}
          data-compact-lyric={!!compactLyric}
          inert={fullscreen}
          role={compactTool ? "button" : undefined}
          tabIndex={compactTool ? 0 : undefined}
          aria-label={compactTool === "focus" ? "Open focus timer" : compactTool === "capture" ? "Open quick capture" : compactTool === "clipboard" ? "Open clipboard" : compactTool === "files" ? "Open File Hub" : compactTool === "calendar" ? "Open calendar" : undefined}
          className={`dynamic-notch notch-surface ${surfaceClass}`}
          onKeyDown={(event) => {
            if (!compactTool || event.target !== event.currentTarget || isPeekActive
              || (event.key !== " " && event.key !== "Enter")) return;
            event.preventDefault();
            openCompactTool(compactTool);
          }}
          onClick={(event) => {
            if (showingOSD && osd.type === "privacy") {
              event.stopPropagation();
              openPrivacyCard();
              return;
            }
            if (showingOSD && osd.type === "notification") {
              event.stopPropagation();
              const isQuickCapture = osd.notification?.app === "Quick Capture";
              dismissOSD();
              if (osd.notification?.app === "Calendar") {
                agenda.dismiss();
                openCompactTool("calendar");
              } else if (isQuickCapture) {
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
            ["--compact-title-width" as string]: `${showMediaSurface ? titleWidth : 0}px`,
          }}
        >
          <div className="notch-ear notch-ear--left" /><div className="notch-ear notch-ear--right" />
          {expandedType !== "files" && expandedType !== "capture" && expandedType !== "clipboard" && renderLightBorder()}
          {renderNotchBgCover(showMediaBackdrop, retainMediaBackdrop)}
          {showMediaSurface && (
            <span ref={titleMeasureRef} className="notch-title-measure" aria-hidden="true"
              data-split={isMultiActivity}>{displayTitle}</span>
          )}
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
          {agenda.alert && expandedType !== null && <div className="meeting-alert" role="status">
            <button onClick={event => {
              event.stopPropagation();
              agenda.dismiss();
              dismissOSD();
              openCompactTool("calendar");
            }}>{agenda.alert.body} · {agenda.alert.title}</button>
            <button aria-label="Dismiss reminder" onClick={event => {
              event.stopPropagation();
              agenda.dismiss();
              dismissOSD();
            }}>×</button>
          </div>}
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
          volume={!toolExpanded && volumeFeedbackVisible ? inlineVolumePct : null}>
          {toolExpanded && <React.Suspense fallback={null}>
            <FileHub initialFiles={hubFiles} view={shelfView === "pocket" ? "pocket" : "library"}
              onView={showShelf} onHome={() => navigatePage("home")} />
          </React.Suspense>}
        </SharedToolShell>}
        {sharedTool === "focus" && (
          <FocusCard
            timer={focusTimer}
            expanded={toolExpanded}
            volume={!toolExpanded && volumeFeedbackVisible ? inlineVolumePct : null}
          />
        )}
        {sharedTool === "capture" && (
          <CaptureCard
            capture={capture}
            expanded={toolExpanded}
            volume={!toolExpanded && volumeFeedbackVisible ? inlineVolumePct : null}
          />
        )}
        {sharedTool === "clipboard" && (
          <ClipboardCard
            capture={capture}
            clipboard={clipboard}
            expanded={toolExpanded}
            volume={!toolExpanded && volumeFeedbackVisible ? inlineVolumePct : null}
          />
        )}
        {sharedTool === "calendar" && (
          <CalendarCard
            agenda={agenda}
            expanded={toolExpanded}
            volume={!toolExpanded && volumeFeedbackVisible ? inlineVolumePct : null}
          />
        )}
        <NotchOsd
          osd={osd}
          showing={showingOSD}
          renderSliderBar={renderSliderBar}
          formatTimer={formatTimer}
          dismissCall={dismissCall}
          pauseResumeTimer={pauseResumeTimer}
          cancelTimer={cancelTimer}
          onNotificationClick={() => {
            const isQuickCapture = osd.notification?.app === "Quick Capture";
            dismissOSD();
            if (osd.notification?.app === "Calendar") {
              agenda.dismiss();
              openCompactTool("calendar");
            } else if (isQuickCapture) openCompactTool("capture");
          }}
          onPrivacyClick={openPrivacyCard}
          onToggleMicMute={() => void handleToggleMicMute()}
        />

        {/* ════════════════════════════════════════════════════════════════════
            EXPANDED CARDS (persistent, user-invoked)
            ════════════════════════════════════════════════════════════════════ */}

        {/* One media header persists through compact, split and expanded layouts. */}
        {showMediaSurface && (
          <>
            <div
              className={`notch-media-layout ${mediaExpanded ? "notch-media-layout--expanded" : volumeFeedbackVisible ? "notch-media-layout--volume" : ""} ${lyricsVisible ? "notch-media-layout--lyrics" : ""}`}
              aria-label={activeTitle}
            >
              <div className="notch-card-top-row">
                <div className="notch-card-media-left">
                  <div className="notch-card-art">
                    <img
                      key={liveMedia?.session_id || activeTitle}
                      src={liveMedia?.album_art_base64 || liveMedia?.fallback_art_base64 || ART_PLACEHOLDER}
                      alt="Album Art"
                      className="notch-track-art-fade"
                      onError={(e) => handleArtworkError(e, liveMedia?.fallback_art_base64)}
                    />
                    {mediaExpanded && <button type="button" onClick={focusMediaApp} title="Open playing app"
                      aria-label="Open Playing App"><ArrowUpRight size={22} /></button>}
                  </div>
                  <div className={`notch-card-text ${!mediaExpanded && volumeFeedbackVisible ? "notch-card-text--volume" : ""}`}>
                    <span key={displayTitle} className="notch-card-title notch-track-text-fade" title={displayTitle}>{displayTitle}</span>
                    <span key={activeArtist} className="notch-card-artist notch-track-text-fade" aria-hidden={!mediaExpanded}>{activeArtist}</span>
                    <div className="notch-media-volume" aria-hidden={mediaExpanded || !volumeFeedbackVisible}>
                      <Volume2 size={11} strokeWidth={2.4} />
                      <div className="notch-inline-volume-bar"><div className="notch-inline-volume-fill" style={{ width: `${inlineVolumePct}%` }} /></div>
                      <span>{inlineVolumePct}%</span>
                    </div>
                  </div>
                </div>
                <MusicSource expanded={mediaExpanded} open={musicMenu === "players"} onPlayers={() => openMusicMenu("players")}>
                  <div className="notch-card-wave-right" data-muted={!mediaExpanded && osd.isVolumeMuted}>
                    <div ref={equalizerRef} className={`notch-equalizer-wave ${!activeIsPlaying ? "notch-equalizer-wave--paused" : ""}`}>
                      <span className="notch-wave-bar" /><span className="notch-wave-bar" /><span className="notch-wave-bar" />
                      <span className="notch-wave-bar" /><span className="notch-wave-bar" /><span className="notch-wave-bar" />
                    </div>
                    <span className="notch-media-mute-icon" aria-label="Audio muted" aria-hidden={mediaExpanded || !osd.isVolumeMuted}>
                      <VolumeX size={13} strokeWidth={2.4} />
                    </span>
                  </div>
                </MusicSource>
              </div>
              <div className="notch-media-details" inert={!mediaExpanded} aria-hidden={!mediaExpanded}>
                {!fullscreen && scrubber}
                <PlaybackControls playing={activeIsPlaying} known={liveMedia?.playback_state_known !== false}
                  disabled={liveMedia?.can_toggle_play_pause === false}
                  onPrevious={handlePrevTrack} onToggle={handleTogglePlay} onNext={handleNextTrack}
                  outputOpen={musicMenu === "outputs"} onOutput={() => openMusicMenu("outputs")}
                  canSave={!!song.title} saved={music.favourites.some(item => songId(item) === songKey)}
                  onSave={() => toggleFavourite(song)} />
              </div>
              {!fullscreen && <div className="music-side">
                <MusicPane kind="lyrics">
                  {lyricsVisible && <>{lyricsTools}{lyricsPanel}</>}
                </MusicPane>
                <MusicPane kind="options">
                  {mediaExpanded && musicMenu && <MusicMenu page={musicMenu} onPage={setMusicMenu}
                    currentSong={song} artwork={liveMedia?.album_art_base64}
                    favourites={music.favourites} onRemove={toggleFavourite} onClose={() => setMusicMenu(null)} />}
                </MusicPane>
              </div>}
            </div>
          </>
        )}

        {expandedType === "settings" && (
          <DashboardPanel metrics={systemMetrics} powerStatus={powerStatus} expandOnHover={expandOnHover}
            onToggleHover={() => setExpandOnHover((enabled) => {
              const nextVal = !enabled;
              notchStorage.setItem("notch_expand_on_hover", JSON.stringify(nextVal));
              void tauriBridge.broadcastSettingChange("expandOnHover", nextVal);
              return nextVal;
            })}
            onSettings={handleOpenSettingsWindow}
            onExit={() => void tauriBridge.exitApp()} />
        )}

        {expandedType === "privacy" && privacyActive && (
          <PrivacyExpandedCard
            privacy={privacy}
            micMuted={osd.isMicMuted}
            onToggleMicMute={() => void handleToggleMicMute()}
          />
        )}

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
                <span className="notch-bt-ring-text" data-tooltip={bluetoothBattery == null ? "Battery level unavailable" : undefined}>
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
            cpuHot={systemMetrics.cpu_percent >= 80}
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
        {fullscreen && <ImmersiveLyrics song={{ title: activeTitle, artist: activeArtist }}
          artwork={liveMedia?.album_art_base64 || liveMedia?.fallback_art_base64 || ART_PLACEHOLDER}
          scrubber={scrubber} disabled={liveMedia?.can_toggle_play_pause === false}
          playing={activeIsPlaying} onPrevious={handlePrevTrack} onToggle={handleTogglePlay}
          onNext={handleNextTrack} tools={lyricsTools}>{lyricsPanel}</ImmersiveLyrics>}
        {showPrivacyPill && (
          <button
            type="button"
            data-notch-surface
            className="dynamic-notch notch-split-secondary--privacy"
            onClick={openPrivacyCard}
            onMouseEnter={() => scheduleHoverExpand("privacy")}
            aria-label={summarizePrivacyLabel(privacy, osd.isMicMuted)}
          >
            <span className="notch-ear notch-ear--left" /><span className="notch-ear notch-ear--right" />
            <PrivacyBadgeStack privacy={privacy} micMuted={osd.isMicMuted} size="pill" />
          </button>
        )}
        {detachedFocusSlot.visible && (() => {
          const isComplete = focusTimer.phase === "complete";
          const isPaused = focusTimer.phase === "paused";
          const elapsed = isComplete ? 1 : Math.min(1, Math.max(0, 1 - focusTimer.progress));
          const ringOffset = 100 * (1 - elapsed);
          return (
            <button
              type="button"
              data-notch-surface
              className={`dynamic-notch notch-split-secondary--focus ${detachedFocusSlot.side === "right" ? "notch-split-secondary--focus-right" : ""}`}
              data-phase={focusTimer.phase}
              data-break={focusTimer.breakMinutes ? "true" : undefined}
              data-tooltip={
                isComplete
                  ? (focusTimer.breakMinutes ? "Break over" : "Focus complete")
                  : `${focusTimer.breakMinutes ? "Break" : isPaused ? "Paused" : "Focus"} ${formatTime(focusTimer.remaining)}`
              }
              onClick={() => openCompactTool("focus")}
              onMouseEnter={() => scheduleHoverExpand("focus")}
              aria-label={
                isComplete
                  ? "Focus complete, open focus timer"
                  : `${focusTimer.breakMinutes ? "Break" : isPaused ? "Focus paused" : "Focus"} ${formatTime(focusTimer.remaining)} remaining`
              }
            >
              <span className="notch-ear notch-ear--left" /><span className="notch-ear notch-ear--right" />
              <span className="notch-focus-pill-ring" aria-hidden="true">
                <svg viewBox="0 0 24 24" width="21" height="21">
                  <circle cx="12" cy="12" r="9.5" fill="none" stroke="rgba(255, 255, 255, 0.16)" strokeWidth="2" />
                  <circle
                    cx="12"
                    cy="12"
                    r="9.5"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    pathLength="100"
                    strokeDasharray="100"
                    strokeDashoffset={ringOffset}
                    transform="rotate(-90 12 12)"
                  />
                </svg>
                {isPaused ? (
                  <Pause size={9} fill="currentColor" strokeWidth={0} />
                ) : isComplete ? (
                  <Check size={10} strokeWidth={2.7} />
                ) : focusTimer.breakMinutes ? (
                  <Coffee size={9.5} strokeWidth={2.4} />
                ) : (
                  <Timer size={9.5} strokeWidth={2.4} />
                )}
              </span>
            </button>
          );
        })()}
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
                    key={liveMedia?.session_id || activeTitle}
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
        {showDock && (
          <NotchDock
            items={dockItems}
            activeIndex={activeDockIndex}
            onSelect={handleDockNavigate}
            onClose={handleCollapse}
            onMouseEnter={() => scheduleHoverExpand(expandedType ?? undefined)}
          />
        )}
      </div>
    </>
  );
};
