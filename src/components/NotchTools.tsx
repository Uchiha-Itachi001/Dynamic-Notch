import { useEffect, useRef, useState, type ReactNode } from "react";
import { Pin, Pencil, Folder, House, CalendarDays, Check, Clipboard, LayoutDashboard, NotebookPen, Timer, Trash2, Volume2 } from "lucide-react";
import { FOCUS_PRESETS, MAX_FOCUS_MINUTES, MIN_FOCUS_MINUTES, normalizeFocusMinutes, type FocusTimerState } from "../hooks/useFocusTimer";
import { CAPTURE_MAX_LENGTH, type QuickCaptureState } from "../hooks/useQuickCapture";
import { formatCompactDate, formatTime } from "../services/notchFormatters";
import type { ClipboardHistory } from "../hooks/useClipboardHistory";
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

function FocusStopwatchGlyph() {
  return (
    <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true">
      <rect x="9.5" y="2" width="5" height="2.2" rx="1.1" fill="#ffffff" />
      <rect x="17.2" y="4.2" width="2.4" height="3.2" rx="1" transform="rotate(38 18.4 5.8)" fill="#ffffff" />
      <circle cx="12" cy="13.5" r="7.8" fill="#ffffff" />
      <rect x="11.1" y="8.8" width="1.8" height="5.2" rx="0.9" fill="#4338ca" />
    </svg>
  );
}

export function ToolBadge({ page, size = "sm" }: { page: ToolBadgePage; size?: "sm" | "md" }) {
  const iconSize = 12;
  return (
    <span className={`notch-tool-badge notch-tool-badge--${page} notch-tool-badge--${size}`} aria-hidden="true">
      {page === "files" ? <Folder size={iconSize} /> : page === "focus" ? (
        <FocusStopwatchGlyph />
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

function FocusRing({ progress }: { progress: number }) {
  return (
    <svg className="notch-focus-ring" viewBox="0 0 40 40" aria-hidden="true">
      <circle cx="20" cy="20" r="17" />
      <circle className="notch-focus-ring-fill" cx="20" cy="20" r="17" pathLength="100"
        strokeDasharray="100" strokeDashoffset={100 * (1 - progress)} />
    </svg>
  );
}

export function SharedToolShell({
  page,
  expanded,
  volume,
  complete = false,
  compactText,
  compactTimer = false,
  centerTitle = false,
  hideBadgeExpanded = false,
  expandedLeft,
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
  hideBadgeExpanded?: boolean;
  expandedLeft?: ReactNode;
  headerNav?: ReactNode;
  children: ReactNode;
}) {
  const label = PAGE_LABELS[page];
  const compactVolume = !expanded && volume !== null;
  const compactCelebrate = !expanded && complete && volume === null;
  const hideBadge = compactVolume || compactCelebrate || (expanded && hideBadgeExpanded);
  const glideTitle = !expandedLeft && (centerTitle || compactText === label);

  return (
    <section
      className={`notch-tool-card notch-${page}-card notch-tool-layout ${expanded ? "notch-tool-layout--expanded" : ""} ${compactVolume ? "notch-tool-layout--volume" : ""} ${compactCelebrate ? "notch-tool-layout--celebrate" : ""}`}
      aria-label={expanded ? label : undefined}
    >
      <div
        className="notch-tool-shared-row"
        aria-label={expanded ? undefined : (compactVolume ? "Volume feedback" : label)}
      >
        <div className={`notch-tool-shared-badge-wrap ${hideBadge ? "notch-tool-shared-badge-wrap--hidden" : ""}`}>
          <ToolBadge page={page} size={expanded ? "md" : "sm"} />
        </div>
        {(compactVolume || compactCelebrate) && (
          <div className="notch-tool-shared-icon-alt" aria-hidden="true">
            {compactVolume ? <Volume2 size={13} /> : <span className="notch-focus-celebration"><i /><i /></span>}
          </div>
        )}
        <div className={page === "calendar" ? undefined : "notch-tool-label-area"}>
        {expanded && expandedLeft ? (
          <div className="notch-tool-shared-expanded-left">{expandedLeft}</div>
        ) : glideTitle ? (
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
  const [editingCustom, setEditingCustom] = useState(false);
  const [draftMinutes, setDraftMinutes] = useState(String(timer.minutes));
  const isCustomPreset = !(FOCUS_PRESETS as readonly number[]).includes(timer.minutes);
  const label = timer.phase === "running" ? "Pause" : timer.phase === "paused" ? "Resume" : "Start focus";
  const status = timer.breakMinutes ? (complete ? "Break complete" : (timer.phase === "paused" ? "Break paused" : timer.breakMinutes === 15 ? "Long break" : "Short break")) : complete ? "Session complete" : timer.phase === "running" ? "Focusing"
    : timer.phase === "paused" ? "Paused" : "Ready to focus";
  const compactText = timer.breakMinutes ? (complete ? "Break over" : "Break " + formatTime(timer.remaining)) : complete ? "Focus complete" : timer.phase === "idle" ? "Focus timer" : formatTime(timer.remaining);

  useEffect(() => {
    if (active) setEditingCustom(false);
  }, [active]);

  const openCustomEditor = () => {
    if (active) return;
    setDraftMinutes(String(timer.minutes));
    setEditingCustom(true);
  };

  const applyCustomMinutes = (nextValue: unknown = draftMinutes) => {
    const valid = normalizeFocusMinutes(nextValue);
    if (valid !== null) timer.select(valid);
    setEditingCustom(false);
  };

  const stepDraft = (delta: number) => {
    const base = normalizeFocusMinutes(draftMinutes) ?? timer.minutes;
    const next = Math.min(MAX_FOCUS_MINUTES, Math.max(MIN_FOCUS_MINUTES, base + delta));
    setDraftMinutes(String(next));
    timer.select(next);
  };

  return (
    <SharedToolShell
      page="focus"
      expanded={expanded}
      volume={volume}
      complete={complete}
      compactText={compactText}
      compactTimer={timer.phase === "running" && volume === null}
      headerNav={<ToolNav page="focus" onNavigate={onNavigate} />}
    >
      <div className="notch-focus-main" data-phase={timer.phase}>
        <div className="notch-focus-readout">
          <span
            role="timer"
            aria-label="Time remaining"
            className={!active ? "notch-focus-timer--editable" : undefined}
            onClick={() => { if (!active) openCustomEditor(); }}
          >
            {formatTime(timer.remaining)}
          </span>
          <small role="status">{status}</small>
        </div>
        <div className="notch-focus-dial" aria-hidden="true">
          <FocusRing progress={timer.phase === "complete" ? 1 : timer.progress} />
          {timer.phase === "complete" ? <Check size={20} /> : <Timer size={19} />}
        </div>
      </div>
      <div className="notch-focus-footer">
        {editingCustom && !active ? (
          <div className="notch-focus-custom" data-volume-gesture-ignore role="group" aria-label="Custom duration">
            <button type="button" className="notch-focus-step" aria-label="Decrease minutes" onClick={() => stepDraft(-1)}>-</button>
            <input
              type="number"
              className="notch-focus-input"
              min={MIN_FOCUS_MINUTES}
              max={MAX_FOCUS_MINUTES}
              value={draftMinutes}
              autoFocus
              aria-label="Custom minutes"
              onFocus={(e) => e.currentTarget.select()}
              onChange={(e) => setDraftMinutes(e.target.value)}
              onWheel={(e) => {
                e.preventDefault();
                e.stopPropagation();
                stepDraft(e.deltaY < 0 ? 1 : -1);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  applyCustomMinutes();
                } else if (e.key === "Escape") {
                  e.preventDefault();
                  e.stopPropagation();
                  setEditingCustom(false);
                }
              }}
            />
            <span className="notch-focus-unit">m</span>
            <button type="button" className="notch-focus-step" aria-label="Increase minutes" onClick={() => stepDraft(1)}>+</button>
            <button type="button" className="notch-focus-apply" aria-label="Set custom duration" onClick={() => applyCustomMinutes()}>Set</button>
          </div>
        ) : (
          <div className="notch-focus-presets" role="group" aria-label="Duration">
            {FOCUS_PRESETS.map((minutes) => (
              <button key={minutes} type="button" disabled={active} aria-label={`${minutes} minutes`}
                aria-pressed={timer.minutes === minutes} onClick={() => timer.select(minutes)}>{minutes}m</button>
            ))}
            <button
              type="button"
              className="notch-focus-custom-trigger"
              disabled={active}
              aria-label="Custom focus duration"
              aria-pressed={isCustomPreset}
              onClick={openCustomEditor}
            >
              Custom
            </button>
          </div>
        )}
        <button type="button" className="notch-tool-button" aria-label={timer.breakMinutes ? "Skip break" : "Reset focus timer"}
          disabled={timer.phase === "idle"} onClick={timer.reset}>{timer.breakMinutes ? "Skip" : "Reset"}</button>
        <button type="button" className="notch-tool-button notch-tool-button--primary" onClick={() => {
          if (editingCustom) applyCustomMinutes();
          timer.toggle();
        }}>{label}</button>
      </div>
      <div className="focus-stats">
        <button className="productivity-toggle" aria-pressed={timer.pomodoro} disabled={!!timer.breakMinutes}
          onClick={timer.toggleMode} data-tooltip="Auto-start 5 min breaks, 15 min every fourth round">
          <i /> Pomodoro
        </button>
        <span>Today · {timer.today.minutes} min · {timer.today.sessions} {timer.today.sessions === 1 ? "session" : "sessions"}</span>
      </div>
    </SharedToolShell>
  );
}

function summarizeCapture(text: string): { title: string; subtitle: string } {
  const lines = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  try {
    const url = new URL(text.trim());
    if (/^https?:$/.test(url.protocol)) return { title: url.hostname, subtitle: url.pathname === "/" ? "Web link" : url.pathname };
  } catch { /* Plain text capture. */ }
  const title = lines[0] || "Empty capture";
  const subtitle = lines[1] || `${text.length} chars`;
  return { title, subtitle };
}

export function CaptureCard({
  capture, clipboard, expanded = true, volume = null,
}: {
  capture: QuickCaptureState;
  clipboard: ClipboardHistory;
  expanded?: boolean;
  volume?: number | null;
}) {
  const [mode, setMode] = useState<"notes" | "clipboard" | "new" | "edit">("notes");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [edited, setEdited] = useState("");
  const [copyResult, setCopyResult] = useState("");
  const copiedTimerRef = useRef<number | undefined>(undefined);
  const history = mode === "clipboard";
  const editing = mode === "edit";
  const composing = mode === "new" || editing;
  const text = editing ? edited : capture.draft;
  const all = history ? clipboard.items : capture.notes;
  const list = all.filter(note => note.text.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));
  const active = list.find(note => note.id === selectedId) ?? list[0];
  const source = history ? clipboard : capture;
  const noun = history ? "clipboard item" : "capture";

  useEffect(() => () => window.clearTimeout(copiedTimerRef.current), []);

  function showList(next: "notes" | "clipboard", id: string | null = null) {
    setQuery("");
    setSelectedId(id);
    setMode(next);
    setCopyResult("");
  }

  function save() {
    if (editing) {
      if (selectedId && capture.update(selectedId, edited)) showList("notes", selectedId);
    } else {
      const saved = capture.save();
      if (saved) showList("notes", saved.id);
    }
  }

  async function copy() {
    const ok = await capture.copy(active.text);
    setCopyResult(ok ? "Copied" : "Copy failed");
    window.clearTimeout(copiedTimerRef.current);
    copiedTimerRef.current = window.setTimeout(() => setCopyResult(""), 1500);
  }

  const actions = !composing && (
    <div className="capture-actions">
      <button aria-pressed={!history} onClick={() => showList("notes")}>Notes</button>
      <button aria-pressed={history} aria-label="Clipboard history" onClick={() => showList("clipboard")}>Clipboard</button>
      <button className="notch-tool-nav-button notch-tool-nav-button--accent"
        onClick={() => setMode("new")} aria-label="New capture" data-tooltip="New capture"><NotebookPen size={14} /></button>
    </div>
  );

  return (
    <SharedToolShell page="capture" expanded={expanded} volume={volume} compactText="Quick capture" headerNav={actions}>
      {composing ? (
        <>
          <textarea className="notch-capture-editor" aria-label="Capture text" placeholder="A thought, a link, or drop text onto the island…"
            autoFocus value={text} maxLength={CAPTURE_MAX_LENGTH}
            onChange={event => editing ? setEdited(event.target.value) : capture.edit(event.target.value)}
            onKeyDown={event => {
              if (event.ctrlKey && !event.nativeEvent.isComposing && event.key === "Enter") {
                event.preventDefault();
                save();
              } else if (editing && event.key === "Escape") {
                event.stopPropagation();
                setMode("notes");
              }
            }} />
          <div className="notch-capture-footer">
            <button className="notch-tool-button" onClick={() => setMode("notes")}>
              {editing ? "Cancel" : `Saved (${capture.notes.length})`}
            </button>
            <span role="status" className="notch-capture-status">{capture.message}</span>
            <button className="notch-tool-button notch-tool-button--primary" onClick={save}
              disabled={!text.trim()} data-tooltip="Save capture (Ctrl+Enter)">{editing ? "Save changes" : "Save"}</button>
          </div>
        </>
      ) : (
        <>
          <div className="capture-search">
            <input type="search" className="productivity-input" aria-label={history ? "Search clipboard" : "Search captures"}
              placeholder={history ? "Search clipboard" : "Search notes"} value={query} onChange={e => setQuery(e.target.value)} />
            {history && <>
              <button className="productivity-toggle" aria-pressed={clipboard.enabled} onClick={clipboard.toggle}>
                <i /> {clipboard.enabled ? "Recording" : "Enable history"}
              </button>
              <button className="notch-tool-button" disabled={!all.some(item => !item.pinned)} onClick={clipboard.clear}>Clear unpinned</button>
            </>}
          </div>
          <div className="notch-capture-split" data-volume-gesture-ignore>
            <div className="notch-capture-capsules" role="listbox" aria-label={history ? "Clipboard items" : "Saved captures"}>
              {!list.length && <p className="notch-capture-empty">{all.length ? "No matches." : history ? "No clips yet." : "No saved captures yet."}</p>}
              {list.map(note => {
                const selected = active?.id === note.id;
                const { title, subtitle } = summarizeCapture(note.text);
                return <button key={note.id} role="option" aria-selected={selected}
                  className={`notch-capture-capsule ${selected ? "notch-capture-capsule--active" : ""}`}
                  onClick={() => { setSelectedId(note.id); setCopyResult(""); }}>
                  <span className="notch-capture-capsule-title">{note.pinned && <Pin size={10} fill="currentColor" />} {title}</span>
                  <span className="notch-capture-capsule-meta">{subtitle}</span>
                </button>;
              })}
            </div>
            <div className="notch-capture-detail">
              {active ? (
                <>
                  <div key={active.id} className="notch-capture-detail-body">{active.text}</div>
                  <div className="notch-capture-detail-actions">
                    <span className="notch-capture-detail-meta">{active.text.length} chars</span>
                    <div className="notch-capture-detail-btns">
                      <button onClick={() => { setSelectedId(active.id); source.pin(active.id); }}
                        aria-label={(active.pinned ? "Unpin " : "Pin ") + noun} aria-pressed={!!active.pinned}
                        data-tooltip={active.pinned ? "Unpin" : "Pin"}><Pin size={12} /></button>
                      {!history && <button onClick={() => { setSelectedId(active.id); setEdited(active.text); setMode("edit"); }}
                        aria-label="Edit capture" data-tooltip="Edit"><Pencil size={12} /></button>}
                      <button onClick={copy} aria-label={"Copy " + noun} data-tooltip="Copy">
                        {copyResult === "Copied" ? <Check size={12} /> : <Clipboard size={12} />} {copyResult || "Copy"}
                      </button>
                      <button onClick={() => source.remove(active.id)} aria-label={"Delete " + noun} data-tooltip="Delete"><Trash2 size={12} /></button>
                    </div>
                  </div>
                </>
              ) : (
                <p className="notch-capture-empty">{history ? clipboard.error || "When enabled, the last 40 copied texts are saved in plain text on this PC. Pause before copying sensitive information."
                  : all.length ? "Try another search." : "Create a note or drop text onto the notch."}</p>
              )}
            </div>
          </div>
        </>
      )}
    </SharedToolShell>
  );
}
