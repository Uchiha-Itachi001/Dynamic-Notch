import { useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode, type WheelEvent as ReactWheelEvent } from "react";
import { Folder, House, CalendarDays, LayoutDashboard, NotebookPen, Repeat, RotateCcw, Timer, Volume2 } from "lucide-react";
import {
  FOCUS_PRESETS,
  formatFocusRulerLabel,
  MAX_FOCUS_MINUTES,
  MIN_FOCUS_MINUTES,
  resolveFocusRulerMinute,
  resolveFocusRulerScale,
  type FocusTimerState,
} from "../hooks/useFocusTimer";
import { formatCompactDate, formatTime } from "../services/notchFormatters";
import type { Agenda } from "../hooks/useAgenda";
import { CalendarPanel } from "./CalendarPanel";
import "../styles/notch-tools.css";

export const TOOL_PAGES = ["home", "focus", "capture", "files"] as const;
export type ToolPage = typeof TOOL_PAGES[number];
export type Tool = Exclude<ToolPage, "home">;
export type CompactTool = "calendar" | Tool;
export type ToolBadgePage = CompactTool | "dashboard";

const PAGE_LABELS: Record<ToolPage | "calendar", string> = {
  home: "Home",
  calendar: "Calendar",
  focus: "Focus timer",
  capture: "Quick capture",
  files: "File Hub",
};

export function FocusDialGlyph({
  progress = 1,
  active = false,
  complete = false,
  size = 16,
}: {
  progress?: number;
  active?: boolean;
  complete?: boolean;
  size?: number;
}) {
  const clamped = Math.min(1, Math.max(0, progress));
  const arcProgress = active ? Math.max(0.05, clamped) : complete ? 1 : 0.25;
  return (
    <svg className="notch-focus-dial-glyph" viewBox="0 0 24 24" width={size} height={size} aria-hidden="true">
      <circle cx="12" cy="12" r="8.4" fill="none" stroke="rgba(234, 138, 51, 0.24)" strokeWidth="2.2" />
      <circle
        className="notch-focus-dial-glyph-arc"
        cx="12"
        cy="12"
        r="8.4"
        fill="none"
        stroke={complete ? "#fbbf24" : "#f59e0b"}
        strokeOpacity={active || complete ? 0.96 : 0.7}
        strokeWidth="2.2"
        strokeLinecap="round"
        pathLength="100"
        strokeDasharray="100"
        strokeDashoffset={100 * (1 - arcProgress)}
        transform="rotate(-90 12 12)"
      />
    </svg>
  );
}

export function ToolBadge({
  page,
  size = "sm",
  focusProgress = 1,
  focusActive = false,
  focusComplete = false,
}: {
  page: ToolBadgePage;
  size?: "sm" | "md";
  focusProgress?: number;
  focusActive?: boolean;
  focusComplete?: boolean;
}) {
  const iconSize = 12;
  return (
    <span className={`notch-tool-badge notch-tool-badge--${page} notch-tool-badge--${size}`} aria-hidden="true">
      {page === "files" ? <Folder size={iconSize} /> : page === "focus" ? (
        <FocusDialGlyph
          progress={focusProgress}
          active={focusActive}
          complete={focusComplete}
          size={size === "md" ? 17 : 15}
        />
      ) : page === "calendar" ? (
        <CalendarDays size={iconSize} strokeWidth={2.4} color="#ffffff" />
      ) : page === "dashboard" ? (
        <LayoutDashboard size={iconSize} strokeWidth={2.4} color="#ffffff" />
      ) : (
        <NotebookPen size={iconSize} strokeWidth={2.4} color="#ffffff" />
      )}
    </span>
  );
}

export function ToolNav({ page, onNavigate }: { page: Tool; onNavigate: (page: ToolPage) => void }) {
  const icons = { home: House, focus: Timer, capture: NotebookPen, files: Folder };
  return <nav className="notch-tool-nav" aria-label="Notch pages">
    {TOOL_PAGES.filter(destination => destination !== page).map(destination => {
      const Icon = icons[destination];
      return <button key={destination} type="button" className="notch-tool-nav-button" data-tooltip={PAGE_LABELS[destination]}
        aria-label={PAGE_LABELS[destination]} onClick={() => onNavigate(destination)}><Icon size={13} /></button>;
    })}
  </nav>;
}

export function SharedToolShell({
  page,
  expanded,
  volume,
  complete = false,
  compactText,
  compactTimer = false,
  centerTitle = false,
  badge,
  headerNav,
  children,
}: {
  page: CompactTool;
  expanded: boolean;
  volume: number | null;
  complete?: boolean;
  compactText: string;
  compactTimer?: boolean;
  centerTitle?: boolean;
  badge?: ReactNode;
  headerNav?: ReactNode;
  children: ReactNode;
}) {
  const label = PAGE_LABELS[page];
  const compactVolume = !expanded && volume !== null;
  const compactCelebrate = !expanded && complete && volume === null;
  const hideBadge = compactVolume || compactCelebrate;
  const glideTitle = centerTitle || compactText === label;
  const hasToolbar = page === "files" || page === "capture";
  const focusRowHidden = expanded && page === "focus";

  return (
    <section
      className={`notch-tool-card notch-${page}-card notch-tool-layout ${expanded ? "notch-tool-layout--expanded" : ""} ${compactVolume ? "notch-tool-layout--volume" : ""} ${compactCelebrate ? "notch-tool-layout--celebrate" : ""}`}
      aria-label={expanded ? label : undefined}
    >
      <div
        className="notch-tool-shared-row"
        hidden={expanded && hasToolbar}
        inert={focusRowHidden || undefined}
        aria-hidden={focusRowHidden || undefined}
        aria-label={expanded || focusRowHidden ? undefined : (compactVolume ? "Volume feedback" : label)}
      >
        <div className={`notch-tool-shared-badge-wrap ${hideBadge ? "notch-tool-shared-badge-wrap--hidden" : ""}`}>
          {badge ?? <ToolBadge page={page} size={expanded ? "md" : "sm"} />}
        </div>
        {(compactVolume || compactCelebrate) && (
          <div className="notch-tool-shared-icon-alt" aria-hidden="true">
            {compactVolume ? <Volume2 size={13} /> : <span className="notch-focus-celebration"><i /><i /></span>}
          </div>
        )}
        <div className={page === "calendar" ? undefined : "notch-tool-label-area"}>
        {glideTitle ? (
          <h2
            aria-hidden={!expanded}
            className={`notch-tool-shared-title ${centerTitle ? "notch-tool-shared-title--center" : ""} ${compactVolume ? "notch-tool-shared-title--hidden" : ""}`}
          >
            {compactText}
          </h2>
        ) : (
          <>
            <span className={`notch-tool-shared-compact-text ${compactTimer ? "notch-tool-preview-timer" : ""} ${expanded || compactVolume ? "notch-tool-shared-compact-text--hidden" : ""}`}>
              {compactText}
            </span>
            <h2
              aria-hidden={!expanded}
              className={`notch-tool-shared-title ${!expanded ? "notch-tool-shared-title--hidden" : ""}`}
            >
              {label}
            </h2>
          </>
        )}
        {compactVolume && (
          <span className="notch-tool-shared-compact-text">{`Volume ${volume}%`}</span>
        )}
        </div>
        {expanded && headerNav && (
          <div className="notch-tool-shared-nav" inert={!expanded} aria-hidden={!expanded}>
            {headerNav}
          </div>
        )}
      </div>
      <div className="notch-tool-details" inert={!expanded} aria-hidden={!expanded}>
        {children}
      </div>
    </section>
  );
}

export function CalendarCard({ expanded = true, volume = null, agenda }: { agenda: Agenda; expanded?: boolean; volume?: number | null }) {
  return (
    <SharedToolShell
      page="calendar"
      expanded={expanded}
      volume={volume}
      compactText={formatCompactDate()}
      centerTitle
    >
      <CalendarPanel showHeader={false} agenda={agenda} />
    </SharedToolShell>
  );
}

const RULER_STEP_PX = 8;
const RULER_HALF_WIDTH_PX = 224;

function FocusRuler({
  minutes,
  totalMinutes,
  remaining,
  locked,
  onSelect,
}: {
  minutes: number;
  totalMinutes: number;
  remaining: number;
  locked: boolean;
  onSelect: (minutes: number) => void;
}) {
  const [dragMinute, setDragMinute] = useState<number | null>(null);
  const dragRef = useRef<{
    pointerId: number;
    startX: number;
    startMinute: number;
    lastCommitted: number;
    moved: boolean;
  } | null>(null);
  const wheelAccRef = useRef(0);
  const lastDragMovedRef = useRef(false);

  const scale = resolveFocusRulerScale(totalMinutes, locked);
  const displayMinute = locked ? Math.min(scale.maxMinute, Math.max(0, remaining / 60)) : (dragMinute ?? minutes);
  const subStepPx = scale.minutePx / scale.subdivisions;
  const halfSpanSteps = Math.ceil(RULER_HALF_WIDTH_PX / subStepPx);
  const minStepIndex = scale.minMinute * scale.subdivisions;
  const maxStepIndex = scale.maxMinute * scale.subdivisions;
  const anchorStep = Math.floor(displayMinute * scale.subdivisions);
  const steps: number[] = [];
  for (
    let step = Math.max(minStepIndex, anchorStep - halfSpanSteps);
    step <= Math.min(maxStepIndex, anchorStep + halfSpanSteps);
    step += 1
  ) {
    steps.push(step);
  }

  const handlePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    event.stopPropagation();
    lastDragMovedRef.current = false;
    if (locked || event.button !== 0) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startMinute: minutes,
      lastCommitted: minutes,
      moved: false,
    };
    setDragMinute(minutes);
  };

  const handlePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    event.stopPropagation();
    const dx = event.clientX - drag.startX;
    if (Math.abs(dx) >= 3) {
      drag.moved = true;
      lastDragMovedRef.current = true;
    }
    const raw = Math.min(MAX_FOCUS_MINUTES, Math.max(MIN_FOCUS_MINUTES, drag.startMinute - dx / RULER_STEP_PX));
    setDragMinute(raw);
    const snapped = resolveFocusRulerMinute(drag.startMinute, dx, RULER_STEP_PX);
    if (drag.moved && snapped !== drag.lastCommitted) {
      drag.lastCommitted = snapped;
      onSelect(snapped);
    }
  };

  const finishDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    event.stopPropagation();
    lastDragMovedRef.current = drag.moved;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    dragRef.current = null;
    setDragMinute(null);
  };

  const handleWheel = (event: ReactWheelEvent<HTMLDivElement>) => {
    if (locked) return;
    event.preventDefault();
    event.stopPropagation();
    const unitScale = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? 120 : 1;
    const rawDelta = (Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY) * unitScale;
    wheelAccRef.current += rawDelta;
    const steps = Math.trunc(wheelAccRef.current / 18);
    if (steps === 0) return;
    wheelAccRef.current -= steps * 18;
    const next = Math.min(MAX_FOCUS_MINUTES, Math.max(MIN_FOCUS_MINUTES, minutes + steps));
    if (next !== minutes) onSelect(next);
  };

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (locked) return;
    const step = event.shiftKey ? 5 : 1;
    let next: number | null = null;
    if (event.key === "ArrowRight" || event.key === "ArrowUp") next = minutes + step;
    else if (event.key === "ArrowLeft" || event.key === "ArrowDown") next = minutes - step;
    else if (event.key === "Home") next = MIN_FOCUS_MINUTES;
    else if (event.key === "End") next = MAX_FOCUS_MINUTES;
    if (next === null) return;
    event.preventDefault();
    const clamped = Math.min(MAX_FOCUS_MINUTES, Math.max(MIN_FOCUS_MINUTES, next));
    if (clamped !== minutes) onSelect(clamped);
  };

  return (
    <div
      className="notch-focus-ruler"
      role="slider"
      tabIndex={locked ? -1 : 0}
      aria-label="Focus duration minutes"
      aria-valuemin={locked ? 0 : MIN_FOCUS_MINUTES}
      aria-valuemax={scale.maxMinute}
      aria-valuenow={locked ? Math.ceil(remaining / 60) : minutes}
      aria-disabled={locked || undefined}
      data-locked={locked ? "true" : "false"}
      data-dragging={dragMinute !== null ? "true" : "false"}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={finishDrag}
      onPointerCancel={finishDrag}
      onWheel={handleWheel}
      onKeyDown={handleKeyDown}
    >
      <div className="notch-focus-ruler-viewport">
        {steps.map((step) => {
          const stepSec = Math.round(60 / scale.subdivisions);
          const sec = step * stepSec;
          const minuteValue = step / scale.subdivisions;
          const wholeMinute = sec % 60 === 0;
          const endpoint = locked && step === maxStepIndex;
          const labeled = sec % scale.labelSeconds === 0 || endpoint;
          const medium = !labeled && locked && sec % 5 === 0;
          const major = labeled && (wholeMinute || !locked || endpoint);
          const ghost = !locked && minuteValue < MIN_FOCUS_MINUTES;
          const deltaX = (minuteValue - displayMinute) * scale.minutePx;
          return (
            <div
              key={wholeMinute ? `m-${Math.round(minuteValue)}` : `s-${sec}`}
              className={`notch-focus-tick ${major ? "notch-focus-tick--major" : medium ? "notch-focus-tick--medium" : ""} ${ghost ? "notch-focus-tick--ghost" : ""}`}
              style={{ transform: `translate3d(${deltaX.toFixed(2)}px, 0, 0) translateX(-50%)` }}
              onClick={() => {
                const dragged = lastDragMovedRef.current;
                lastDragMovedRef.current = false;
                if (!locked && !dragged && minuteValue >= MIN_FOCUS_MINUTES) onSelect(Math.round(minuteValue));
              }}
            >
              {labeled && <span className="notch-focus-tick-label">{formatFocusRulerLabel(minuteValue)}</span>}
              <span className="notch-focus-tick-line" />
            </div>
          );
        })}
      </div>
      <div className="notch-focus-needle" aria-hidden="true">
        <span className="notch-focus-needle-bar" />
        <svg className="notch-focus-needle-tip" viewBox="0 0 10 6" width="10" height="6">
          <polygon points="5,0 10,6 0,6" />
        </svg>
      </div>
    </div>
  );
}

export function FocusCard({
  timer,
  expanded = true,
  volume = null,
  onNavigate,
}: {
  timer: FocusTimerState;
  expanded?: boolean;
  volume?: number | null;
  onNavigate: (page: ToolPage) => void;
}) {
  const active = timer.phase === "running" || timer.phase === "paused";
  const complete = timer.phase === "complete";
  const ctaAriaLabel = timer.phase === "running" ? "Pause" : timer.phase === "paused" ? "Resume" : "Start focus";
  const ctaText = timer.phase === "running" ? "Pause" : timer.phase === "paused" ? "Resume" : "Start timer";
  const status = timer.breakMinutes
    ? (complete ? "Break complete" : (timer.phase === "paused" ? "Break paused" : timer.breakMinutes === 15 ? "Long break" : "Short break"))
    : complete ? "Session complete"
      : timer.phase === "running" ? "Focusing"
        : timer.phase === "paused" ? "Paused"
          : "Ready";
  const compactText = timer.breakMinutes
    ? (complete ? "Break over" : "Break " + formatTime(timer.remaining))
    : complete ? "Focus complete" : timer.phase === "idle" ? "Focus timer" : formatTime(timer.remaining);
  const showStatusPill = active || complete || !!timer.breakMinutes || timer.today.sessions > 0;
  const statusLabel = active || complete || !!timer.breakMinutes
    ? status
    : `${timer.today.sessions}x ${timer.today.minutes}m today`;

  return (
    <SharedToolShell
      page="focus"
      expanded={expanded}
      volume={volume}
      complete={complete}
      compactText={compactText}
      compactTimer={timer.phase === "running" && volume === null}
      badge={
        <ToolBadge
          page="focus"
          size={expanded ? "md" : "sm"}
          focusProgress={complete ? 1 : timer.progress}
          focusActive={active}
          focusComplete={complete}
        />
      }
      headerNav={<ToolNav page="focus" onNavigate={onNavigate} />}
    >
      <div className="notch-focus-topbar">
        <nav className="notch-focus-nav" aria-label="Notch pages">
          <button type="button" className="notch-focus-nav-pill" data-tooltip="Home" aria-label="Home" onClick={() => onNavigate("home")}>
            <House size={13} />
          </button>
          <button type="button" className="notch-focus-nav-pill" data-tooltip="Quick capture" aria-label="Quick capture" onClick={() => onNavigate("capture")}>
            <NotebookPen size={13} />
          </button>
          <button type="button" className="notch-focus-nav-pill" data-tooltip="File Hub" aria-label="File Hub" onClick={() => onNavigate("files")}>
            <Folder size={13} />
          </button>
          <span className="notch-focus-nav-pill notch-focus-nav-pill--current" aria-current="page" title="Focus timer">
            <Timer size={13} />
          </span>
        </nav>

        <div className="notch-focus-status" data-phase={timer.phase}>
          {showStatusPill && (
            <span className="notch-focus-status-pill">
              {(active || complete) && <i aria-hidden="true" />}
              <span role={complete ? "status" : undefined}>{statusLabel}</span>
            </span>
          )}
        </div>

        <div className="notch-focus-actions">
          <button
            type="button"
            className={`notch-focus-icon-btn ${timer.pomodoro ? "notch-focus-icon-btn--active" : ""}`}
            aria-label="Pomodoro mode"
            aria-pressed={timer.pomodoro}
            disabled={!!timer.breakMinutes}
            data-tooltip={timer.pomodoro ? "Pomodoro 25/5 on" : "Auto-start 5m and 15m breaks"}
            onClick={timer.toggleMode}
          >
            <Repeat size={13} />
          </button>
          <button
            type="button"
            className="notch-focus-icon-btn"
            aria-label={timer.breakMinutes ? "Skip break" : "Reset focus timer"}
            disabled={timer.phase === "idle"}
            data-tooltip={timer.breakMinutes ? "Skip break" : "Reset"}
            onClick={timer.reset}
          >
            <RotateCcw size={13} />
          </button>
        </div>
      </div>

      <FocusRuler
        minutes={timer.minutes}
        totalMinutes={timer.breakMinutes ?? timer.minutes}
        remaining={timer.remaining}
        locked={active}
        onSelect={timer.select}
      />

      <div className="notch-focus-footer">
        <strong role="timer" aria-label="Time remaining" className="notch-focus-readout-time">
          {formatTime(timer.remaining)}
        </strong>

        <div className="notch-focus-presets" role="group" aria-label="Duration">
          {FOCUS_PRESETS.map((preset) => (
            <button
              key={preset}
              type="button"
              disabled={active}
              aria-label={`${preset} minutes`}
              aria-pressed={timer.minutes === preset}
              onClick={() => timer.select(preset)}
            >
              {preset}m
            </button>
          ))}
        </div>

        <button
          type="button"
          className={`notch-focus-cta ${timer.phase === "running" ? "notch-focus-cta--running" : ""}`}
          aria-label={ctaAriaLabel}
          onClick={timer.toggle}
        >
          {ctaText}
        </button>
      </div>
    </SharedToolShell>
  );
}
