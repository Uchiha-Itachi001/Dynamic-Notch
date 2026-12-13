import { ChevronLeft, ChevronRight, Plus, Trash2, Upload, X } from "lucide-react";
import { useRef, useState } from "react";
import { leads, meetingTime, type Agenda, type Meeting } from "../hooks/useAgenda";
import { formatCompactDate } from "../services/notchFormatters";
import { ToolBadge } from "./NotchTools";
import { chooseFiles } from "../services/filePicker";

const weekdayLabels = ["S", "M", "T", "W", "T", "F", "S"];
const monthFormatter = new Intl.DateTimeFormat(undefined, { month: "long", year: "numeric" });
const dayFormatter = new Intl.DateTimeFormat(undefined, { weekday: "long", month: "long", day: "numeric" });

function startOfDay(date: Date) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

function sameDay(left: Date, right: Date) {
  return startOfDay(left).getTime() === startOfDay(right).getTime();
}

function getCalendarDays(month: Date) {
  const firstDay = new Date(month.getFullYear(), month.getMonth(), 1);
  const gridStart = new Date(month.getFullYear(), month.getMonth(), 1 - firstDay.getDay());
  return Array.from({ length: 42 }, (_, index) => new Date(gridStart.getFullYear(), gridStart.getMonth(), gridStart.getDate() + index));
}

function inputDate(date: Date) {
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60000);
  return local.toISOString().slice(0, 16);
}

function parseCalendar(file: File) {
  return new Promise<{ meetings: Meeting[]; skipped: number }>((resolve, reject) => {
    const worker = new Worker(new URL("../services/calendarWorker.ts", import.meta.url), { type: "module" });
    const stop = () => { worker.terminate(); window.clearTimeout(timeout); };
    const timeout = window.setTimeout(() => { stop(); reject(); }, 6000);
    worker.onerror = () => { stop(); reject(); };
    worker.onmessage = ({ data }) => { stop(); if (data) resolve(data); else reject(); };
    file.text().then(text => worker.postMessage(text), () => { stop(); reject(); });
  });
}

export function CalendarPanel({ showHeader = true, agenda }: { showHeader?: boolean; agenda: Agenda }) {
  const today = startOfDay(new Date());
  const [visibleMonth, setVisibleMonth] = useState(() => new Date(today.getFullYear(), today.getMonth(), 1));
  const [selectedDay, setSelectedDay] = useState(today);
  const days = getCalendarDays(visibleMonth);
  const [upcoming, setUpcoming] = useState(true);
  const [creating, setCreating] = useState(false);
  const [title, setTitle] = useState("");
  const [date, setDate] = useState("");
  const [lead, setLead] = useState("10");
  const [status, setStatus] = useState("");
  const fileInput = useRef<HTMLInputElement>(null);
  const markedDays = new Set(agenda.meetings.map(item => new Date(item.start).toDateString()));
  const visible = agenda.meetings.filter(item => upcoming
    ? item.start + (item.allDay ? 86400000 : 60000) > agenda.now : sameDay(new Date(item.start), selectedDay));

  async function importFile(file: File) {
    if (file.size > 5 * 1024 * 1024) { setStatus("Choose a calendar under 5 MB."); return; }
    setStatus("Reading calendar…");
    try {
      const { meetings, skipped } = await parseCalendar(file);
      agenda.add(meetings);
      setUpcoming(true);
      setStatus((meetings.length ? "Imported " + meetings.length + (meetings.length === 1 ? " event." : " events.") : "No upcoming events.") + (skipped ? " Some events skipped." : ""));
    } catch { setStatus("Could not read this calendar."); }
  }

  function newMeeting() {
    const start = new Date(selectedDay);
    start.setHours(9);
    setDate(inputDate(start.getTime() <= Date.now() ? new Date(Date.now() + 30 * 60_000) : start));
    setStatus("");
    setCreating(true);
  }

  const reminderOptions = <>
    <option value="">Off</option>
    {leads.map(minutes => <option key={minutes} value={minutes}>{minutes ? minutes + " min" : "At start"}</option>)}
  </>;

  const moveMonth = (offset: number) => {
    setVisibleMonth((current) => new Date(current.getFullYear(), current.getMonth() + offset, 1));
  };

  const selectDay = (day: Date) => {
    setSelectedDay(day);
    setUpcoming(false);
    setStatus("");
    if (creating) setDate(inputDate(day).slice(0, 10) + date.slice(10));
    if (day.getMonth() !== visibleMonth.getMonth()) setVisibleMonth(new Date(day.getFullYear(), day.getMonth(), 1));
  };

  return (
    <div className="calendar-panel" onClick={(event) => event.stopPropagation()}>
      {showHeader && (
        <header className="calendar-panel-top">
          <ToolBadge page="calendar" size="md" />
          <span className="calendar-panel-current-date">{formatCompactDate(today)}</span>
        </header>
      )}
      <div className="calendar-panel-body">
        <section className="calendar-month-view" aria-label="Month calendar">
          <div className="calendar-month-toolbar">
            <strong>{monthFormatter.format(visibleMonth)}</strong>
            <div className="calendar-month-actions">
              <button type="button" onClick={() => moveMonth(-1)} data-tooltip="Previous month" aria-label="Previous month"><ChevronLeft size={13} /></button>
              <button type="button" onClick={() => { setVisibleMonth(new Date(today.getFullYear(), today.getMonth(), 1)); selectDay(today); }} className="calendar-today-button">Today</button>
              <button type="button" onClick={() => moveMonth(1)} data-tooltip="Next month" aria-label="Next month"><ChevronRight size={13} /></button>
            </div>
          </div>
          <div className="calendar-weekdays">{weekdayLabels.map((label, index) => <span key={`${label}-${index}`}>{label}</span>)}</div>
          <div className="calendar-grid">
            {days.map((day) => {
              const isCurrentMonth = day.getMonth() === visibleMonth.getMonth();
              const isSelected = sameDay(day, selectedDay);
              return <button type="button" key={day.toISOString()} data-event={markedDays.has(day.toDateString())} className={`calendar-day ${isCurrentMonth ? "" : "calendar-day--muted"} ${isSelected ? "calendar-day--selected" : ""} ${sameDay(day, today) ? "calendar-day--today" : ""}`} onClick={() => selectDay(day)} aria-label={dayFormatter.format(day)} aria-pressed={isSelected}><span>{day.getDate()}</span></button>;
            })}
          </div>
        </section>
        <section className="agenda" aria-label="Agenda" data-volume-gesture-ignore>
          <div className="agenda-toolbar">
            <strong>{creating ? "New meeting" : upcoming ? "Upcoming" : selectedDay.toLocaleDateString(undefined, { month: "short", day: "numeric" })}</strong>
            {creating ? <button aria-label="Cancel meeting" onClick={() => setCreating(false)}><X size={13} /></button> : <>
              {!upcoming && <button onClick={() => { setUpcoming(true); setStatus(""); }}>Upcoming</button>}
              <button aria-label="Import calendar" data-tooltip="Import .ics · recurring events for 90 days" onClick={() => chooseFiles(fileInput.current)}><Upload size={13} /> .ics</button>
              <input type="file" hidden ref={fileInput} accept=".ics,text/calendar" onChange={event => {
                const file = event.target.files?.[0];
                if (file) void importFile(file);
                event.target.value = "";
              }} />
              <button aria-label="Add meeting" data-tooltip="Add meeting" onClick={newMeeting}><Plus size={14} /></button>
            </>}
          </div>
          {creating ? (
            <form className="agenda-form" onSubmit={event => {
              event.preventDefault();
              const start = new Date(date).getTime();
              if (!Number.isFinite(start) || start <= Date.now()) { setStatus("Choose a future time."); return; }
              agenda.add([{ id: crypto.randomUUID(), title: title.trim(), start, lead: lead === "" ? null : Number(lead) }]);
              setTitle("");
              setCreating(false);
              setUpcoming(true);
              setStatus("");
            }}>
              <input className="productivity-input" autoFocus aria-label="Meeting title" placeholder="Meeting title" required maxLength={160}
                value={title} onChange={e => setTitle(e.target.value)} />
              <input className="productivity-input" type="datetime-local" required aria-label="Meeting time" value={date} onChange={e => setDate(e.target.value)} />
              <div><label>Remind <select aria-label="Remind me" value={lead} onChange={e => setLead(e.target.value)}>{reminderOptions}</select></label>
                <button className="notch-tool-button notch-tool-button--primary" disabled={!title.trim()}>Save</button>
              </div>
            </form>
          ) : (
            <div className="agenda-list">
              {!visible.length && <div className="agenda-empty">
                <span>{upcoming ? "No upcoming meetings" : "No meetings this day"}</span>
                <button onClick={newMeeting}>Add a meeting</button>
              </div>}
              {visible.map(item => (
                <div className="agenda-event" key={item.id}>
                  <div><strong title={item.title}>{item.title}</strong>
                    <small>{upcoming && new Date(item.start).toLocaleDateString(undefined, { month: "short", day: "numeric" }) + " · "}
                      {item.allDay ? "All day" : meetingTime.format(item.start)}</small>
                  </div>
                  {!item.allDay && <select aria-label={"Reminder for " + item.title} value={item.lead ?? ""} title="Reminder before meeting"
                    onChange={e => agenda.remind(item.id, e.target.value === "" ? null : Number(e.target.value))}>{reminderOptions}</select>}
                  <button aria-label={"Remove " + item.title} data-tooltip="Remove from Notch" onClick={() => agenda.remove(item.id)}><Trash2 size={12} /></button>
                </div>
              ))}
            </div>
          )}
          {status && <small role="status">{status}</small>}
        </section>
      </div>
    </div>
  );
}
