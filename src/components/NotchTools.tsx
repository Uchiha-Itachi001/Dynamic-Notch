import { useState } from "react";
import { Check, Clipboard, NotebookPen, Timer, Trash2, Volume2 } from "lucide-react";
import { FOCUS_PRESETS, type FocusTimerState } from "../hooks/useFocusTimer";
import { CAPTURE_MAX_LENGTH, type QuickCaptureState } from "../hooks/useQuickCapture";
import { formatTime } from "../services/notchFormatters";
import "../styles/notch-tools.css";

export const TOOL_PAGES = ["home", "focus", "capture"] as const;
export type ToolPage = typeof TOOL_PAGES[number];
export type Tool = Exclude<ToolPage, "home">;

const PAGE_LABELS = {
  home: "Home",
  focus: "Focus timer",
  capture: "Quick capture",
};

function ToolHeader({ page, onNavigate }: { page: Tool; onNavigate: (page: ToolPage) => void }) {
  const nextTool = page === "focus" ? "capture" : "focus";
  return (
    <header className="notch-tool-header">
      <h2>{PAGE_LABELS[page]}</h2>
      <nav className="notch-tool-nav" aria-label="Notch pages">
        <button type="button" className="notch-tool-nav-button" onClick={() => onNavigate("home")}>Home</button>
        <button type="button" className="notch-tool-nav-button" onClick={() => onNavigate(nextTool)}>{PAGE_LABELS[nextTool]}</button>
      </nav>
    </header>
  );
}

function FocusRing({ progress }: { progress: number }) {
  return (
    <svg className="notch-focus-ring" viewBox="0 0 40 40" aria-hidden="true">
      <circle cx="20" cy="20" r="17" />
      <circle className="notch-focus-ring-fill" cx="20" cy="20" r="17" pathLength="100"
        strokeDasharray="100" strokeDashoffset={100 * (1 - progress)} />
    </svg>
  );
}

export function ToolPreview({ page, timer, notes, volume }: {
  page: Tool;
  timer: FocusTimerState;
  notes: number;
  volume: number | null;
}) {
  const complete = page === "focus" && timer.phase === "complete";
  return (
    <div className="notch-tool-preview" aria-label={volume !== null ? "Volume feedback" : PAGE_LABELS[page]}>
      <div className="notch-tool-preview-icon">
        {volume !== null ? <Volume2 size={13} /> : page === "capture" ? <NotebookPen size={13} /> : complete
          ? <span className="notch-focus-celebration" aria-hidden="true"><i /><i /></span>
          : <FocusRing progress={timer.progress} />}
      </div>
      <span>{volume !== null ? `Volume ${volume}%` : page === "capture" ? "Quick capture" : complete
        ? "Focus complete" : timer.phase === "idle" ? "Focus timer" : formatTime(timer.remaining)}</span>
      {volume === null && page === "capture" && notes > 0 && <small aria-label={`${notes} saved`}>{notes}</small>}
      <div className="notch-tool-dots" aria-hidden="true">
        {TOOL_PAGES.map((item) => <i key={item} data-active={item === page} />)}
      </div>
    </div>
  );
}

export function FocusCard({ timer, onNavigate }: { timer: FocusTimerState; onNavigate: (page: ToolPage) => void }) {
  const active = timer.phase === "running" || timer.phase === "paused";
  const label = timer.phase === "running" ? "Pause" : timer.phase === "paused" ? "Resume" : "Start focus";
  const status = timer.phase === "complete" ? "Session complete" : timer.phase === "running" ? "Focusing"
    : timer.phase === "paused" ? "Paused" : "Ready to focus";
  return (
    <section className="notch-tool-card notch-focus-card" aria-label="Focus timer">
      <ToolHeader page="focus" onNavigate={onNavigate} />
      <div className="notch-focus-main" data-phase={timer.phase}>
        <div className="notch-focus-readout">
          <span role="timer" aria-label="Time remaining">{formatTime(timer.remaining)}</span>
          <small role="status">{status}</small>
        </div>
        <div className="notch-focus-dial" aria-hidden="true">
          <FocusRing progress={timer.phase === "complete" ? 1 : timer.progress} />
          {timer.phase === "complete" ? <Check size={20} /> : <Timer size={19} />}
        </div>
      </div>
      <div className="notch-focus-footer">
        <div className="notch-focus-presets" role="group" aria-label="Duration">
          {FOCUS_PRESETS.map((minutes) => (
            <button key={minutes} type="button" disabled={active} aria-label={`${minutes} minutes`}
              aria-pressed={timer.minutes === minutes} onClick={() => timer.select(minutes)}>{minutes}m</button>
          ))}
        </div>
        <button type="button" className="notch-tool-button" aria-label="Reset focus timer"
          disabled={timer.phase === "idle"} onClick={timer.reset}>Reset</button>
        <button type="button" className="notch-tool-button notch-tool-button--primary" onClick={timer.toggle}>{label}</button>
      </div>
    </section>
  );
}

export function CaptureCard({ capture, onNavigate }: { capture: QuickCaptureState; onNavigate: (page: ToolPage) => void }) {
  const [showSaved, setShowSaved] = useState(false);
  return (
    <section className="notch-tool-card notch-capture-card" aria-label="Quick capture">
      <ToolHeader page="capture" onNavigate={onNavigate} />
      {showSaved ? (
        <div className="notch-capture-list" data-volume-gesture-ignore aria-label="Saved captures">
          {!capture.notes.length && <p className="notch-capture-empty">No saved captures yet.</p>}
          {capture.notes.map(({ id, text }) => (
            <div className="notch-capture-note" key={id}>
              <p>{text}</p>
              <div>
                <button type="button" onClick={() => void capture.copy(text)} aria-label="Copy capture" title="Copy"><Clipboard size={12} /></button>
                <button type="button" onClick={() => capture.remove(id)} aria-label="Remove capture" title="Remove"><Trash2 size={12} /></button>
              </div>
            </div>
          ))}
        </div>
      ) : (
        <textarea className="notch-capture-editor" aria-label="Capture text" placeholder="A thought, a link, or a task…"
          value={capture.draft} maxLength={CAPTURE_MAX_LENGTH} onChange={(event) => capture.edit(event.target.value)}
          onKeyDown={(event) => {
            if (event.ctrlKey && !event.nativeEvent.isComposing && event.key === "Enter") {
              event.preventDefault();
              capture.save();
            }
          }} />
      )}
      <div className="notch-capture-footer">
        <button type="button" className="notch-tool-button" onClick={() => setShowSaved((saved) => !saved)}>
          {showSaved ? "Write" : `Saved (${capture.notes.length})`}
        </button>
        <span role="status" className="notch-capture-status">{capture.message}</span>
        {showSaved ? capture.canUndo && <button type="button" className="notch-tool-button" onClick={capture.undoRemove}>Undo</button>
          : <button type="button" className="notch-tool-button notch-tool-button--primary" onClick={capture.save}
            disabled={!capture.draft.trim()} title="Save capture (Ctrl+Enter)">Save</button>}
      </div>
    </section>
  );
}
