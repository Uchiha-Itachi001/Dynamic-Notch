import { useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode, type WheelEvent as ReactWheelEvent } from "react";
import { Check, ClipboardList, Coffee, Folder, House, CalendarDays, LayoutDashboard, NotebookPen, Pause, Repeat, RotateCcw, Timer, Volume2 } from "lucide-react";
import {
  FOCUS_PRESETS,
  formatFocusRulerLabel,
  MAX_FOCUS_MINUTES,
  MIN_FOCUS_MINUTES,
  resolveFocusRulerMinute,
  resolveFocusRulerScale,
  type FocusTimerState,
} from "../hooks/useFocusTimer";
import { buildDotMatrix, countLitSegments } from "../services/dashboardModel";
import { formatCompactDate, formatTime } from "../services/notchFormatters";
import type { Agenda } from "../hooks/useAgenda";
import { CalendarPanel } from "./CalendarPanel";
import "../styles/notch-tools.css";

export const TOOL_PAGES = ["home", "focus", "capture", "clipboard", "files"] as const;
export type ToolPage = typeof TOOL_PAGES[number];
export type Tool = Exclude<ToolPage, "home">;
export type CompactTool = "calendar" | Tool;
export type ToolBadgePage = CompactTool | "dashboard";

const PAGE_LABELS: Record<ToolPage | "calendar", string> = {
  home: "Home",
  calendar: "Calendar",
  focus: "Focus timer",
  capture: "Quick capture",
  clipboard: "Clipboard",
  files: "File Hub",
};

export function ToolBadge({
  page,
  size = "sm",
  focusPaused = false,
  focusBreak = false,
  focusComplete = false,
}: {
  page: ToolBadgePage;
  size?: "sm" | "md";
  focusProgress?: number;
  focusActive?: boolean;
  focusPaused?: boolean;
  focusBreak?: boolean;
  focusComplete?: boolean;
}) {
  const iconSize = 12;
  const focusState = page === "focus"
    ? focusComplete
      ? " notch-tool-badge--focus-complete"
      : focusPaused
        ? " notch-tool-badge--focus-paused"
        : focusBreak
          ? " notch-tool-badge--focus-break"
          : ""
    : "";
  return (
    <span className={`notch-tool-badge notch-tool-badge--${page}${focusState} notch-tool-badge--${size}`} aria-hidden="true">
      {page === "files" ? <Folder size={iconSize} /> : page === "focus" ? (
        focusComplete ? (
          <Check size={iconSize} strokeWidth={2.7} color="#ffffff" />
        ) : focusPaused ? (
          <Pause size={10.5} fill="#ffffff" strokeWidth={0} />
        ) : focusBreak ? (
          <Coffee size={iconSize - 0.5} strokeWidth={2.4} color="#ffffff" />
        ) : (
          <Timer size={iconSize} strokeWidth={2.4} color="#ffffff" />
        )
      ) : page === "calendar" ? (
        <CalendarDays size={iconSize} strokeWidth={2.4} color="#ffffff" />
      ) : page === "dashboard" ? (
        <LayoutDashboard size={iconSize} strokeWidth={2.4} color="#ffffff" />
      ) : page === "clipboard" ? (
        <ClipboardList size={iconSize} strokeWidth={2.4} color="#ffffff" />
      ) : (
        <NotebookPen size={iconSize} strokeWidth={2.4} color="#ffffff" />
      )}
    </span>
  );
}

export function ToolNav({ page, onNavigate }: { page: Tool; onNavigate: (page: ToolPage) => void }) {
  const icons = { home: House, focus: Timer, capture: NotebookPen, clipboard: ClipboardList, files: Folder };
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
  compactText,
  compactTimer = false,
  centerTitle = false,
  dataPhase,
  dataBreak,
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
  dataPhase?: string;
  dataBreak?: boolean;
  badge?: ReactNode;
  headerNav?: ReactNode;
  children: ReactNode;
}) {
  const label = PAGE_LABELS[page];
  const compactVolume = !expanded && volume !== null;
  const hideBadge = compactVolume;
  const glideTitle = centerTitle || compactText === label;
  const hasToolbar = page === "files" || page === "capture" || page === "clipboard";
  const focusRowHidden = expanded && page === "focus";

  return (
    <section
      className={`notch-tool-card notch-${page}-card notch-tool-layout ${expanded ? "notch-tool-layout--expanded" : ""} ${compactVolume ? "notch-tool-layout--volume" : ""}`}
      data-phase={dataPhase}
      data-break={dataBreak ? "true" : undefined}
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
        {compactVolume && (
          <div className="notch-tool-shared-icon-alt" aria-hidden="true">
            <Volume2 size={13} />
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
          const ghost = !locked && (minuteValue < MIN_FOCUS_MINUTES || minuteValue > MAX_FOCUS_MINUTES);
          const labeled = !ghost && (sec % scale.labelSeconds === 0 || endpoint);
          const medium = !labeled && !ghost && locked && sec % 5 === 0;
          const major = labeled && (wholeMinute || !locked || endpoint);
          const near = !ghost && Math.abs(minuteValue - displayMinute) <= 5;
          const deltaX = (minuteValue - displayMinute) * scale.minutePx;
          return (
            <div
              key={wholeMinute ? `m-${Math.round(minuteValue)}` : `s-${sec}`}
              className={`notch-focus-tick ${major ? "notch-focus-tick--major" : medium ? "notch-focus-tick--medium" : ""} ${ghost ? "notch-focus-tick--ghost" : ""} ${near ? "notch-focus-tick--near" : ""}`}
              style={{ transform: `translate3d(${deltaX.toFixed(2)}px, 0, 0) translateX(-50%)` }}
              onClick={() => {
                const dragged = lastDragMovedRef.current;
                lastDragMovedRef.current = false;
                if (!locked && !dragged && !ghost) onSelect(Math.round(minuteValue));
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

const FOCUS_PROGRESS_SEGMENTS = 28;
const endClockFormat = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });

function FocusDotTime({ value, size = "sm", tone = "focus" }: {
  value: string;
  size?: "sm" | "lg";
  tone?: "focus" | "break" | "paused" | "complete";
}) {
  const matrix = useMemo(() => buildDotMatrix(value), [value]);
  const cols = Math.max(1, matrix.cols);
  return (
    <span
      role="timer"
      aria-label={`Time remaining ${value}`}
      className={`nf-dot-time nf-dot-time--${size}`}
      data-tone={tone}
    >
      <svg
        viewBox={`0 0 ${cols} ${matrix.rows}`}
        preserveAspectRatio={size === "lg" ? "xMidYMid meet" : "xMinYMid meet"}
        aria-hidden="true"
      >
        {matrix.dots.map((dot, idx) => (
          <circle
            key={idx}
            cx={dot.x + 0.5}
            cy={dot.y + 0.5}
            r={0.39}
            className={
              dot.lit
                ? dot.accent
                  ? "nf-dot nf-dot--accent"
                  : "nf-dot nf-dot--lit"
                : "nf-dot nf-dot--off"
            }
          />
        ))}
      </svg>
    </span>
  );
}

export function FocusCard({
  timer,
  expanded = true,
  volume = null,
}: {
  timer: FocusTimerState;
  expanded?: boolean;
  volume?: number | null;
}) {
  const isBreak = Boolean(timer.breakMinutes);
  const running = timer.phase === "running";
  const paused = timer.phase === "paused";
  const complete = timer.phase === "complete";
  const active = running || paused;
  const sessionView = active || complete;
  const formattedTime = formatTime(timer.remaining);

  const ctaAriaLabel = running ? "Pause" : paused ? "Resume" : complete ? "Start focus" : "Start focus";
  const ctaText = running ? "Pause" : paused ? "Resume" : complete ? "New session" : "Start";
  const heading = isBreak ? "BREAK" : "FOCUS";
  const phaseTag = isBreak
    ? (complete ? "DONE" : paused ? "PAUSED" : timer.breakMinutes === 15 ? "LONG" : "SHORT")
    : complete ? "DONE" : running ? "LIVE" : paused ? "PAUSED" : "READY";

  const compactText = isBreak
    ? (complete ? "Break over" : `${paused ? "Paused " : ""}${formattedTime}`)
    : complete ? "Focus done" : timer.phase === "idle" ? `Focus ${timer.minutes}m` : formattedTime;

  const endsAtText = running
    ? `ENDS ${endClockFormat.format(new Date(Date.now() + timer.remaining * 1000)).toUpperCase()}`
    : paused ? "PAUSED"
    : complete ? (isBreak ? "BREAK COMPLETE" : "SESSION COMPLETE")
    : "";
  const statsText = timer.today.sessions > 0
    ? `${timer.today.sessions}X ${timer.today.minutes}M TODAY`
    : "0 SESSIONS TODAY";
  const tone = complete ? "complete" : isBreak ? "break" : paused ? "paused" : "focus";
  const elapsedPct = complete ? 100 : (1 - timer.progress) * 100;
  const litSegments = countLitSegments(elapsedPct, FOCUS_PROGRESS_SEGMENTS);

  return (
    <SharedToolShell
      page="focus"
      expanded={expanded}
      volume={volume}
      complete={complete}
      compactText={compactText}
      compactTimer={active && volume === null}
      dataPhase={timer.phase}
      dataBreak={isBreak}
      badge={
        <ToolBadge
          page="focus"
          size={expanded ? "md" : "sm"}
          focusProgress={complete ? 1 : timer.progress}
          focusActive={active}
          focusPaused={paused}
          focusBreak={isBreak}
          focusComplete={complete}
        />
      }
    >
      <header className="nf-topbar">
        <div className="nf-heading">
          <ToolBadge
            page="focus"
            size="md"
            focusProgress={complete ? 1 : timer.progress}
            focusActive={active}
            focusPaused={paused}
            focusBreak={isBreak}
            focusComplete={complete}
          />
          <h2>{heading}</h2>
          <span className="nf-phase-tag" data-phase={timer.phase} data-break={isBreak ? "true" : undefined}>
            <i aria-hidden="true" />
            {phaseTag}
          </span>
        </div>

        <div className="nf-actions">
          <button
            type="button"
            className={`nf-pomo-btn ${timer.pomodoro ? "nf-pomo-btn--active" : ""}`}
            aria-label="Pomodoro mode"
            aria-pressed={timer.pomodoro}
            disabled={isBreak}
            data-tooltip={timer.pomodoro ? "Pomodoro 25/5 breaks on" : "Enable 5m/15m Pomodoro breaks"}
            onClick={timer.toggleMode}
          >
            <Repeat size={11} aria-hidden="true" />
            <span>POMO</span>
          </button>
          <button
            type="button"
            className="nf-icon-btn"
            aria-label={isBreak ? "Skip break" : "Reset focus timer"}
            disabled={timer.phase === "idle"}
            data-tooltip={isBreak ? "Skip break" : "Reset"}
            onClick={timer.reset}
          >
            <RotateCcw size={12} aria-hidden="true" />
          </button>
        </div>
      </header>

      {sessionView ? (
        <div className="nf-session" data-phase={timer.phase} data-break={isBreak ? "true" : undefined}>
          <div className="nf-session-hero">
            <FocusDotTime value={formattedTime} size="lg" tone={tone} />
            <div className="nf-session-meta">
              <strong role={complete ? "status" : undefined}>{endsAtText}</strong>
              <i aria-hidden="true" />
              <span>
                {timer.pomodoro && !isBreak
                  ? `ROUND ${(timer.today.rounds % 4) + 1} / 4`
                  : `${Math.round(elapsedPct)}% DONE`}
              </span>
            </div>
          </div>
          <div
            className="nf-progress-bar"
            data-tone={tone}
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(elapsedPct)}
            aria-label="Session progress"
          >
            {Array.from({ length: FOCUS_PROGRESS_SEGMENTS }, (_, idx) => (
              <span key={idx} className={idx < litSegments ? "is-lit" : undefined} />
            ))}
          </div>
        </div>
      ) : (
        <FocusRuler
          minutes={timer.minutes}
          totalMinutes={timer.breakMinutes ?? timer.minutes}
          remaining={timer.remaining}
          locked={false}
          onSelect={timer.select}
        />
      )}

      <footer className={`nf-footer ${sessionView ? "nf-footer--session" : "nf-footer--idle"}`}>
        {sessionView ? (
          <>
            <span className="nf-foot-stat">{isBreak ? `BREAK ${timer.breakMinutes}M` : statsText}</span>
            <div className="nf-foot-controls">
              {(paused || isBreak || complete) && (
                <button
                  type="button"
                  className="nf-secondary-btn"
                  onClick={timer.reset}
                >
                  {isBreak ? "Skip" : complete ? "Clear" : "Reset"}
                </button>
              )}
              <button
                type="button"
                className={`nf-cta nf-cta--${timer.phase}`}
                data-break={isBreak ? "true" : undefined}
                aria-label={ctaAriaLabel}
                onClick={timer.toggle}
              >
                {complete && <Check size={12} strokeWidth={2.6} aria-hidden="true" />}
                {ctaText}
              </button>
            </div>
          </>
        ) : (
          <>
            <FocusDotTime value={formattedTime} size="sm" tone="focus" />

            <div className="nf-presets" role="group" aria-label="Duration">
              {FOCUS_PRESETS.map((preset) => (
                <button
                  key={preset}
                  type="button"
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
              className="nf-cta nf-cta--idle"
              aria-label={ctaAriaLabel}
              onClick={timer.toggle}
            >
              {ctaText}
            </button>
          </>
        )}
      </footer>
    </SharedToolShell>
  );
}
